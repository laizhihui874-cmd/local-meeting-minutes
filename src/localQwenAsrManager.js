import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const MODEL_PROFILES = {
  fast: {
    modelId: "Qwen/Qwen3-ASR-0.6B",
    directory: "Qwen3-ASR-0.6B",
    expectedBytes: 1_880_000_000
  },
  quality: {
    modelId: "Qwen/Qwen3-ASR-1.7B",
    directory: "Qwen3-ASR-1.7B",
    expectedBytes: 4_500_000_000
  }
};

const ALIGNER_MODEL = {
  modelId: "Qwen/Qwen3-ForcedAligner-0.6B",
  directory: "Qwen3-ForcedAligner-0.6B",
  expectedBytes: 1_900_000_000
};

export class LocalQwenAsrManager {
  constructor({ rootDir, pythonCommand = "python3", ffmpegPath = "", serverScript = "", commandRunner = null, port = 8765, concurrency = 1, discoverExternalRuntime = true, externalRuntimePaths = [] }) {
    this.rootDir = rootDir;
    this.pythonCommand = pythonCommand;
    this.ffmpegPath = ffmpegPath;
    this.serverScript = serverScript;
    this.commandRunner = commandRunner;
    this.port = port;
    this.selectConcurrency(concurrency);
    this.discoverExternalRuntime = discoverExternalRuntime;
    this.externalRuntimePaths = externalRuntimePaths;
    this.runtimeDir = path.join(rootDir, "venv");
    this.modelsDir = path.join(rootDir, "models");
    this.alignerDir = path.join(this.modelsDir, ALIGNER_MODEL.directory);
    this.alignerMarker = path.join(this.alignerDir, ".download-complete");
    this.stateFile = path.join(rootDir, "state.json");
    this.logFile = path.join(rootDir, "manager.log");
    this.pidFile = path.join(rootDir, "server.pid");
    this.activeAction = null;
    this.selectProfile("fast");
  }

  get baseUrl() {
    return `http://127.0.0.1:${this.port}/v1`;
  }

  createAccessToken() {
    return `local-${crypto.randomBytes(18).toString("hex")}`;
  }

  selectProfile(profile = "fast") {
    this.profile = profile === "quality" ? "quality" : "fast";
    this.modelConfig = MODEL_PROFILES[this.profile];
    this.modelDir = path.join(this.modelsDir, this.modelConfig.directory);
    this.modelMarker = path.join(this.modelDir, ".download-complete");
    return this.profile;
  }

  selectConcurrency(value = 1) {
    this.concurrency = Math.min(2, Math.max(1, Math.floor(Number(value) || 1)));
    return this.concurrency;
  }

  async getStatus({ profile, concurrency } = {}) {
    if (profile) this.selectProfile(profile);
    if (concurrency !== undefined) this.selectConcurrency(concurrency);
    await fs.mkdir(this.rootDir, { recursive: true });
    const state = await this.readState();
    if (!profile && state.profile) this.selectProfile(state.profile);
    const pids = await this.readPids();
    const managedService = pids.length === this.concurrency && pids.every(isProcessAlive);
    const runtimeExecutable = await this.findRuntimeExecutable();
    const [asrModelReady, alignerReady, asrDownloadedBytes, alignerDownloadedBytes, workerReachable, logTail] = await Promise.all([
      exists(this.modelMarker),
      exists(this.alignerMarker),
      directorySize(this.modelDir),
      directorySize(this.alignerDir),
      Promise.all(Array.from({ length: this.concurrency }, (_, index) => checkHealth(this.port + index))),
      readTail(this.logFile, 3500)
    ]);
    const serviceReachable = workerReachable.every(Boolean);
    const modelReady = asrModelReady && alignerReady;
    const downloadedBytes = asrDownloadedBytes + alignerDownloadedBytes;
    const expectedModelBytes = this.modelConfig.expectedBytes + ALIGNER_MODEL.expectedBytes;
    const runtimeReady = Boolean(runtimeExecutable);
    const managedRuntime = runtimeExecutable === this.executable("mlx-qwen3-asr");
    const runtimePython = runtimeExecutable && await exists(path.join(path.dirname(runtimeExecutable), "python"))
      ? path.join(path.dirname(runtimeExecutable), "python")
      : null;
    const progress = state.phase === "downloading"
      ? Math.min(99, Math.round((downloadedBytes / expectedModelBytes) * 100))
      : state.progress ?? (runtimeReady && modelReady ? 100 : 0);
    return {
      status: serviceReachable ? "running" : state.status || (runtimeReady ? "ready" : "not_prepared"),
      phase: state.phase || null,
      progress,
      message: serviceReachable
        ? managedService ? `${this.concurrency} 个本地 Qwen3-ASR 进程正在运行。` : "检测到本地 ASR 服务。"
        : state.message || (runtimeReady
          ? managedRuntime ? "本地 Qwen3-ASR 运行环境已准备。" : "检测到已有 Qwen3-ASR 环境，可直接启动。"
          : "尚未准备本地模型。"),
      runtimeReady,
      runtimeSource: runtimeReady ? managedRuntime ? "managed" : "existing" : "missing",
      runtimePython,
      modelReady,
      asrModelReady,
      alignerReady,
      alignerModelId: ALIGNER_MODEL.modelId,
      aligner: alignerReady ? this.alignerDir : ALIGNER_MODEL.modelId,
      serviceReachable,
      managedService,
      busy: Boolean(this.activeAction),
      baseUrl: this.baseUrl,
      model: modelReady ? this.modelDir : this.modelConfig.modelId,
      modelId: this.modelConfig.modelId,
      profile: this.profile,
      concurrency: this.concurrency,
      downloadedBytes,
      expectedModelBytes,
      pid: pids[0] || null,
      pids,
      workers: workerReachable.map((reachable, index) => ({ port: this.port + index, reachable })),
      logTail
    };
  }

  async startPrepare({ profile = "fast" } = {}) {
    this.selectProfile(profile);
    const runtimeExecutable = await this.findRuntimeExecutable();
    if (runtimeExecutable && runtimeExecutable !== this.executable("mlx-qwen3-asr")) {
      if ((!await exists(this.modelMarker) || !await exists(this.alignerMarker)) && !this.activeAction) {
        await this.writeState({
          status: "installing",
          phase: "installing_model_tools",
          progress: 5,
          message: "已找到现有 Qwen3-ASR 环境，正在准备 ModelScope 模型下载。",
          profile: this.profile
        });
        this.activeAction = this.prepareModelWithExistingRuntime(runtimeExecutable)
          .catch(async (error) => {
            await this.writeState({ status: "error", phase: "prepare", progress: 0, message: error.message });
          })
          .finally(() => { this.activeAction = null; });
      }
      return this.getStatus();
    }
    if (!this.activeAction) {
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
    await fs.appendFile(this.logFile, `\n[${new Date().toISOString()}] 开始准备本地 ${this.modelConfig.modelId}\n`, "utf8");
    if (!await exists(this.executable("python"))) {
      await this.writeState({ status: "installing", phase: "creating_venv", progress: 5, message: "正在创建独立 Python 环境…" });
      await this.runCommand(this.pythonCommand, ["-m", "venv", this.runtimeDir]);
    }
    await this.writeState({ status: "installing", phase: "installing_runtime", progress: 15, message: "正在安装 MLX、ModelScope 和本地服务组件…" });
    await this.runCommand(this.executable("python"), ["-m", "pip", "install", "--upgrade", "pip"]);
    await this.runCommand(this.executable("python"), ["-m", "pip", "install", "--upgrade", "modelscope", "mlx-qwen3-asr[serve,aligner]"]);
    await this.linkBundledFfmpeg();
    await this.downloadLocalModels(this.executable("modelscope"));
    await this.writeState({ status: "ready", phase: "ready", progress: 100, message: "ASR 和词级时间模型已从 ModelScope 准备完成。", profile: this.profile });
  }

  async prepareModelWithExistingRuntime(runtimeExecutable) {
    const runtimeBin = path.dirname(runtimeExecutable);
    const python = path.join(runtimeBin, "python");
    if (!await exists(python)) throw new Error("现有 Qwen3-ASR 环境中没有找到 Python。");
    await fs.mkdir(this.rootDir, { recursive: true });
    await fs.appendFile(this.logFile, `\n[${new Date().toISOString()}] 复用现有环境准备 ${this.modelConfig.modelId}\n`, "utf8");
    await this.writeState({ status: "installing", phase: "installing_model_tools", progress: 10, message: "正在现有环境中准备 ModelScope 下载工具…" });
    await this.runCommand(python, ["-m", "pip", "install", "--upgrade", "modelscope"]);
    await this.downloadLocalModels(path.join(runtimeBin, "modelscope"));
    await this.writeState({ status: "ready", phase: "ready", progress: 100, message: "ASR 和词级时间模型已在现有环境中准备完成。", profile: this.profile });
  }

  async downloadLocalModels(modelscopeExecutable) {
    if (!await exists(this.modelMarker)) {
      await this.writeState({ status: "downloading", phase: "downloading", progress: 20, message: `正在从 ModelScope 下载 ${this.modelConfig.modelId}…`, profile: this.profile });
      await fs.mkdir(this.modelDir, { recursive: true });
      await this.runCommand(modelscopeExecutable, ["download", "--model", this.modelConfig.modelId, "--local_dir", this.modelDir]);
      await fs.writeFile(this.modelMarker, `${new Date().toISOString()}\n`, "utf8");
    }
    if (!await exists(this.alignerMarker)) {
      await this.writeState({ status: "downloading", phase: "downloading", progress: 55, message: `正在从 ModelScope 下载 ${ALIGNER_MODEL.modelId}…`, profile: this.profile });
      await fs.mkdir(this.alignerDir, { recursive: true });
      await this.runCommand(modelscopeExecutable, ["download", "--model", ALIGNER_MODEL.modelId, "--local_dir", this.alignerDir]);
      await fs.writeFile(this.alignerMarker, `${new Date().toISOString()}\n`, "utf8");
    }
  }

  async startService({ apiKey, profile = "fast", concurrency = 1 }) {
    this.selectProfile(profile);
    this.selectConcurrency(concurrency);
    if (!apiKey) throw new Error("缺少本地服务访问令牌。");
    const status = await this.getStatus();
    if (!status.runtimeReady) throw new Error(`请先准备 ${this.modelConfig.modelId} 的运行环境。`);
    if (!status.modelReady) throw new Error("请先通过 ModelScope 准备 ASR 和词级时间模型。");
    if (status.pids.length && !status.managedService) {
      await this.stopService();
      this.selectProfile(profile);
      this.selectConcurrency(concurrency);
    } else if (status.serviceReachable) {
      return status;
    }
    if (!this.activeAction) {
      await this.writeState({ status: "starting", phase: "starting", progress: 100, message: "正在读取本地模型并启动服务…" });
      this.activeAction = this.startServiceFlow(apiKey)
        .catch(async (error) => {
          await this.writeState({ status: "error", phase: "starting", progress: 100, message: error.message });
        })
        .finally(() => { this.activeAction = null; });
    }
    return this.getStatus();
  }

  async startServiceFlow(apiKey) {
    const runtimeExecutable = await this.findRuntimeExecutable();
    if (!runtimeExecutable) throw new Error("没有找到 mlx-qwen3-asr 可执行文件。");
    if (!await exists(this.modelMarker) || !await exists(this.alignerMarker)) throw new Error("本地模型文件不完整，请先从 ModelScope 下载。");
    const runtimePython = path.join(path.dirname(runtimeExecutable), "python");
    if (!this.serverScript || !await exists(this.serverScript)) throw new Error("没有找到项目内的本地 ASR 服务脚本。");
    if (!await exists(runtimePython)) throw new Error("现有 Qwen3-ASR 环境中没有找到 Python。");
    await this.writeState({ status: "starting", phase: "starting", progress: 100, message: "正在从本地目录读取 ASR 和词级时间模型…" });
    const logHandle = await fs.open(this.logFile, "a");
    const ports = Array.from({ length: this.concurrency }, (_, index) => this.port + index);
    const children = ports.map((port) => spawn(runtimePython, [
      this.serverScript, "--host", "127.0.0.1", "--port", String(port),
      "--model", this.modelDir, "--aligner", this.alignerDir
    ], {
      cwd: this.rootDir,
      detached: true,
      stdio: ["ignore", logHandle.fd, logHandle.fd],
      env: {
        ...process.env,
        LOCAL_ASR_API_KEY: apiKey,
        PATH: `${path.join(this.runtimeDir, "bin")}:${process.env.PATH || ""}`
      }
    }));
    await fs.writeFile(this.pidFile, `${JSON.stringify(children.map((child) => child.pid))}\n`, "utf8");
    children.forEach((child) => child.unref());
    await logHandle.close();
    for (let attempt = 0; attempt < 900; attempt += 1) {
      if ((await Promise.all(ports.map(checkHealth))).every(Boolean)) {
        await this.writeState({ status: "running", phase: "running", progress: 100, message: `${this.concurrency} 个本地 Qwen3-ASR 进程正在运行。` });
        return;
      }
      if (children.some((child) => !isProcessAlive(child.pid))) throw new Error("本地 Qwen3-ASR 进程启动后提前退出，请查看管理日志。");
      await sleep(1000);
    }
    throw new Error("本地 Qwen3-ASR 服务启动超时，请查看管理日志。");
  }

  async stopService() {
    const pids = await this.readPids();
    for (const pid of pids) {
      if (isProcessAlive(pid)) {
        try { process.kill(-pid, "SIGTERM"); } catch { process.kill(pid, "SIGTERM"); }
      }
    }
    for (const pid of pids) {
      for (let attempt = 0; attempt < 20 && isProcessAlive(pid); attempt += 1) await sleep(100);
      if (isProcessAlive(pid)) {
        try { process.kill(-pid, "SIGKILL"); } catch { process.kill(pid, "SIGKILL"); }
      }
    }
    await fs.rm(this.pidFile, { force: true });
    await this.writeState({ status: "stopped", phase: "stopped", progress: 100, message: "本地 Qwen3-ASR 服务已停止。" });
    return this.getStatus();
  }

  executable(name) {
    return path.join(this.runtimeDir, "bin", name);
  }

  async findRuntimeExecutable() {
    const managed = this.executable("mlx-qwen3-asr");
    if (await exists(managed)) return managed;
    if (!this.discoverExternalRuntime) return null;
    const candidates = [
      process.env.LOCAL_QWEN_ASR_EXECUTABLE,
      ...this.externalRuntimePaths,
      path.join(os.homedir(), ".local", "qwen3-asr-venv", "bin", "mlx-qwen3-asr"),
      path.join(os.homedir(), ".local", "bin", "mlx-qwen3-asr"),
      "/opt/homebrew/bin/mlx-qwen3-asr",
      "/usr/local/bin/mlx-qwen3-asr",
      ...String(process.env.PATH || "").split(path.delimiter).filter(Boolean).map((directory) => path.join(directory, "mlx-qwen3-asr"))
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (await exists(candidate)) return candidate;
    }
    return null;
  }

  async linkBundledFfmpeg() {
    if (!this.ffmpegPath || !await exists(this.ffmpegPath)) return;
    const target = this.executable("ffmpeg");
    if (!await exists(target)) await fs.symlink(this.ffmpegPath, target);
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
    await fs.writeFile(this.stateFile, `${JSON.stringify({ ...value, profile: value.profile || this.profile, updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
  }

  async readPids() {
    try {
      const text = (await fs.readFile(this.pidFile, "utf8")).trim();
      const parsed = text.startsWith("[") ? JSON.parse(text) : [Number(text)];
      return parsed.map(Number).filter((value) => Number.isInteger(value) && value > 0);
    } catch { return []; }
  }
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

async function checkHealth(port) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 800);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: controller.signal });
    return response.ok;
  } catch { return false; } finally { clearTimeout(timeout); }
}

function isProcessAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function readTail(filePath, maxChars) {
  try {
    const text = await fs.readFile(filePath, "utf8");
    return text.slice(-maxChars);
  } catch { return ""; }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
