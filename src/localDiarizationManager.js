import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const MODELS = [
  { id: "pyannote/speaker-diarization-3.1", directory: "speaker-diarization-3.1", requiredFile: "config.yaml" },
  { id: "pyannote/segmentation-3.0", directory: "segmentation-3.0", requiredFile: "pytorch_model.bin" },
  { id: "pyannote/wespeaker-voxceleb-resnet34-LM", directory: "wespeaker-voxceleb-resnet34-LM", requiredFile: "pytorch_model.bin" }
];

const EXPECTED_MODEL_BYTES = 45_000_000;

export class LocalDiarizationManager {
  constructor({ rootDir, runtimeDir, requirementsFile, bootstrapPython = "", commandRunner = null, modelScopePaths = [] }) {
    this.rootDir = rootDir;
    this.runtimeDir = runtimeDir;
    this.requirementsFile = requirementsFile;
    this.bootstrapPython = bootstrapPython;
    this.commandRunner = commandRunner;
    this.modelScopePaths = modelScopePaths;
    this.modelsDir = path.join(rootDir, "models");
    this.stateFile = path.join(rootDir, "state.json");
    this.logFile = path.join(rootDir, "manager.log");
    this.runtimeMarker = path.join(runtimeDir, ".pyannote-runtime-complete");
    this.activeAction = null;
  }

  get runtimePython() {
    return path.join(this.runtimeDir, "bin", "python");
  }

  async getStatus() {
    await fs.mkdir(this.rootDir, { recursive: true });
    const [state, runtimeReady, modelStates, downloadedBytes, logTail] = await Promise.all([
      this.readState(),
      this.isRuntimeReady(),
      Promise.all(MODELS.map(async (model) => ({
        id: model.id,
        directory: path.join(this.modelsDir, model.directory),
        ready: await exists(path.join(this.modelsDir, model.directory, model.requiredFile))
      }))),
      directorySize(this.modelsDir),
      readTail(this.logFile, 3500)
    ]);
    const modelsReady = modelStates.every((model) => model.ready);
    const ready = runtimeReady && modelsReady;
    const progress = state.phase === "downloading"
      ? Math.min(99, Math.max(20, Math.round((downloadedBytes / EXPECTED_MODEL_BYTES) * 100)))
      : state.progress ?? (ready ? 100 : 0);
    return {
      status: this.activeAction ? state.status || "preparing" : ready ? "ready" : state.status || "not_prepared",
      phase: state.phase || null,
      progress,
      message: ready
        ? "pyannote 运行环境和 ModelScope 模型已准备完成。"
        : state.message || "尚未准备本地说话人识别。",
      runtimeReady,
      modelsReady,
      modelStates,
      modelSource: "ModelScope",
      offlineOnly: true,
      busy: Boolean(this.activeAction),
      runtimePython: runtimeReady ? this.runtimePython : null,
      downloadedBytes,
      expectedModelBytes: EXPECTED_MODEL_BYTES,
      logTail
    };
  }

  async startPrepare() {
    const current = await this.getStatus();
    if (current.runtimeReady && current.modelsReady) return current;
    if (!this.activeAction) {
      await this.writeState({ status: "preparing", phase: "starting", progress: 2, message: "正在准备 pyannote 环境和 ModelScope 模型。" });
      this.activeAction = this.prepareFlow()
        .catch(async (error) => {
          await this.writeState({ status: "error", phase: "prepare", progress: 0, message: error.message });
        })
        .finally(() => { this.activeAction = null; });
    }
    return this.getStatus();
  }

  async prepareFlow() {
    await fs.mkdir(this.rootDir, { recursive: true });
    await fs.appendFile(this.logFile, `\n[${new Date().toISOString()}] 开始准备本地 pyannote\n`, "utf8");
    if (!await exists(this.runtimePython)) {
      const python = await this.findBootstrapPython();
      if (!python) throw new Error("没有找到 Python 3.11、3.12 或 3.13，无法安装 pyannote。");
      await this.writeState({ status: "installing", phase: "creating_venv", progress: 5, message: "正在创建独立的 pyannote Python 环境。" });
      await this.runCommand(python, ["-m", "venv", this.runtimeDir]);
    }

    if (!await this.isRuntimeReady()) {
      await this.writeState({ status: "installing", phase: "installing_runtime", progress: 10, message: "正在安装 pyannote、torch 和 ModelScope 下载工具。" });
      await this.runCommand(this.runtimePython, ["-m", "pip", "install", "--upgrade", "pip"]);
      await this.runCommand(this.runtimePython, ["-m", "pip", "install", "-r", this.requirementsFile, "modelscope"]);
      await this.runCommand(this.runtimePython, ["-c", "import pyannote.audio, torch, torchaudio"]);
      await fs.writeFile(this.runtimeMarker, `${new Date().toISOString()}\n`, "utf8");
    }

    const modelscope = await this.findModelScopeExecutable();
    if (!modelscope) throw new Error("没有找到 ModelScope 下载工具。");
    for (let index = 0; index < MODELS.length; index += 1) {
      const model = MODELS[index];
      const modelDir = path.join(this.modelsDir, model.directory);
      const required = path.join(modelDir, model.requiredFile);
      if (await exists(required)) continue;
      await this.writeState({
        status: "downloading",
        phase: "downloading",
        progress: 25 + index * 20,
        message: `正在从 ModelScope 下载 ${model.id}。`
      });
      await fs.mkdir(modelDir, { recursive: true });
      await this.runCommand(modelscope, ["download", model.id, "--local-dir", modelDir]);
      if (!await exists(required)) throw new Error(`${model.id} 下载结束但缺少 ${model.requiredFile}。`);
    }
    await this.writeState({ status: "ready", phase: "ready", progress: 100, message: "pyannote 和三个 ModelScope 模型已准备完成。" });
  }

  async isRuntimeReady() {
    if (!await exists(this.runtimePython)) return false;
    if (await exists(this.runtimeMarker)) return true;
    try {
      await this.runCommand(this.runtimePython, ["-c", "import pyannote.audio, torch, torchaudio"]);
      await fs.writeFile(this.runtimeMarker, `${new Date().toISOString()}\n`, "utf8");
      return true;
    } catch {
      return false;
    }
  }

  async findBootstrapPython() {
    const candidates = [
      this.bootstrapPython,
      process.env.PYANNOTE_BOOTSTRAP_PYTHON,
      "/Library/Frameworks/Python.framework/Versions/3.11/bin/python3.11",
      "/opt/homebrew/bin/python3.13",
      "/opt/homebrew/bin/python3.12",
      "/opt/homebrew/bin/python3.11",
      ...["python3.13", "python3.12", "python3.11"].flatMap((name) => pathCandidates(name))
    ].filter(Boolean);
    for (const candidate of candidates) if (await exists(candidate)) return candidate;
    return null;
  }

  async findModelScopeExecutable() {
    const candidates = [
      path.join(this.runtimeDir, "bin", "modelscope"),
      ...this.modelScopePaths,
      path.join(os.homedir(), ".local", "qwen3-asr-venv", "bin", "modelscope"),
      ...pathCandidates("modelscope")
    ];
    for (const candidate of candidates) if (await exists(candidate)) return candidate;
    return null;
  }

  async runCommand(command, args) {
    if (this.commandRunner) return this.commandRunner({ command, args, manager: this });
    await fs.mkdir(path.dirname(this.logFile), { recursive: true });
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd: this.rootDir, env: process.env });
      const append = (chunk) => fs.appendFile(this.logFile, chunk).catch(() => {});
      child.stdout?.on("data", append);
      child.stderr?.on("data", append);
      child.once("error", reject);
      child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${path.basename(command)} 执行失败，退出码 ${code}。`)));
    });
  }

  async readState() {
    try { return JSON.parse(await fs.readFile(this.stateFile, "utf8")); } catch { return {}; }
  }

  async writeState(value) {
    await fs.mkdir(this.rootDir, { recursive: true });
    await fs.writeFile(this.stateFile, `${JSON.stringify({ ...value, updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
  }
}

function pathCandidates(name) {
  return String(process.env.PATH || "").split(path.delimiter).filter(Boolean).map((directory) => path.join(directory, name));
}

async function exists(filePath) {
  try { await fs.access(filePath); return true; } catch { return false; }
}

async function directorySize(root) {
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    const sizes = await Promise.all(entries.map(async (entry) => {
      const target = path.join(root, entry.name);
      if (entry.isDirectory()) return directorySize(target);
      try { return (await fs.stat(target)).size; } catch { return 0; }
    }));
    return sizes.reduce((sum, size) => sum + size, 0);
  } catch { return 0; }
}

async function readTail(filePath, maxChars) {
  try { return (await fs.readFile(filePath, "utf8")).slice(-maxChars); } catch { return ""; }
}
