import fs from "node:fs/promises";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { appRoot, rootDir } from "./storage.js";

const execFileAsync = promisify(execFile);

export async function detectCapabilities({ settings = {}, localAsr = null } = {}) {
  const appleSilicon = process.platform === "darwin" && process.arch === "arm64";
  const nvidia = await detectNvidia();
  const pyannoteScript = await fileExists(`${appRoot}/scripts/diarization/pyannote_diarize.py`);
  let localStatus = null;
  if (localAsr) {
    localStatus = await localAsr.getStatus().catch((error) => ({ status: "unavailable", error: error.message }));
  }
  const pyannote = await detectPyannote({ scriptAvailable: pyannoteScript, localStatus });

  const recommendedProvider = appleSilicon
    ? "local_qwen_mlx"
    : nvidia.available
      ? "local_qwen_transformers"
      : "openrouter";
  return {
    platform: {
      os: process.platform,
      arch: process.arch,
      memoryBytes: os.totalmem(),
      cpuCount: os.cpus().length,
      appleSilicon,
      nvidia
    },
    providers: {
      openrouter: {
        available: Boolean(settings.apiKey || process.env.OPENROUTER_API_KEY),
        sendsAudioToThirdParty: true
      },
      local_qwen_mlx: {
        available: appleSilicon,
        service: localStatus
      },
      local_qwen_transformers: {
        available: nvidia.available,
        implemented: true,
        managedDownload: false
      },
      pyannote: {
        ...pyannote
      }
    },
    profiles: {
      recommended: "fast",
      fast: { model: "Qwen/Qwen3-ASR-0.6B", maxSegmentMinutes: 4 },
      quality: { model: "Qwen/Qwen3-ASR-1.7B", maxSegmentMinutes: 4 }
    },
    recommendedProvider
  };
}

async function detectPyannote({ scriptAvailable, localStatus }) {
  const candidates = [...new Set([
    process.env.DIARIZATION_PYTHON,
    localStatus?.runtimePython,
    `${rootDir}/.venv-pyannote/bin/python`,
    `${rootDir}/.venv/bin/python`,
    "python3"
  ].filter(Boolean))];
  for (const python of candidates) {
    try {
      await execFileAsync(python, ["-c", "import pyannote.audio"], { timeout: 5000 });
      return { available: Boolean(scriptAvailable), runtimeReady: true, python };
    } catch {
      // Continue checking other installed Python environments.
    }
  }
  return { available: false, runtimeReady: false, scriptAvailable: Boolean(scriptAvailable) };
}

async function detectNvidia() {
  try {
    const { stdout } = await execFileAsync("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader"], { timeout: 3000 });
    return { available: Boolean(stdout.trim()), devices: stdout.trim().split("\n").filter(Boolean) };
  } catch {
    return { available: false, devices: [] };
  }
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}
