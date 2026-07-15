import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { LocalQwenAsrManager } from "../src/localQwenAsrManager.js";

test("模型管理器只有收到准备操作后才安装并从 ModelScope 下载", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "local-asr-manager-"));
  const calls = [];
  const manager = new LocalQwenAsrManager({
    rootDir,
    port: 45679,
    discoverExternalRuntime: false,
    expectedModelBytes: 100,
    commandRunner: async ({ command, args, manager: current }) => {
      calls.push({ command, args });
      if (args.includes("venv")) {
        await fs.mkdir(path.join(current.runtimeDir, "bin"), { recursive: true });
        await fs.writeFile(current.executable("python"), "");
      }
      if (args.includes("mlx-qwen3-asr[serve,aligner]")) {
        await fs.writeFile(current.executable("mlx-qwen3-asr"), "");
        await fs.writeFile(current.executable("modelscope"), "");
      }
      if (args[0] === "download") {
        await fs.mkdir(current.modelDir, { recursive: true });
        await fs.writeFile(path.join(current.modelDir, "model.safetensors"), Buffer.alloc(100));
      }
    }
  });

  try {
    const initial = await manager.getStatus();
    assert.equal(initial.status, "not_prepared");
    assert.equal(calls.length, 0);

    await manager.startPrepare();
    const completed = await waitForStatus(manager, "ready");
    assert.equal(completed.runtimeReady, true);
    assert.equal(completed.modelReady, true);
    assert.equal(calls.some((call) => call.args.includes("modelscope")), true);
    const download = calls.find((call) => call.args[0] === "download");
    assert.deepEqual(download.args.slice(0, 3), ["download", "--model", "Qwen/Qwen3-ASR-0.6B"]);
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test("模型管理器可以按档位切换 0.6B 和 1.7B 下载目录", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "local-asr-profiles-"));
  const manager = new LocalQwenAsrManager({ rootDir, port: 45680, discoverExternalRuntime: false });
  try {
    manager.selectProfile("quality");
    const status = await manager.getStatus({ profile: "quality" });
    assert.equal(status.profile, "quality");
    assert.equal(status.modelId, "Qwen/Qwen3-ASR-1.7B");
    assert.match(status.model, /Qwen3-ASR-1\.7B$/);
    manager.selectProfile("fast");
    assert.match(manager.modelDir, /Qwen3-ASR-0\.6B$/);
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test("模型管理器会复用本机已有的 Qwen3-ASR 环境", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "local-asr-existing-manager-"));
  const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), "local-asr-existing-runtime-"));
  const executable = path.join(externalDir, "mlx-qwen3-asr");
  await fs.writeFile(executable, "#!/bin/sh\n", { mode: 0o755 });
  await fs.writeFile(path.join(externalDir, "python"), "#!/bin/sh\n", { mode: 0o755 });
  const calls = [];
  const manager = new LocalQwenAsrManager({
    rootDir,
    port: 45681,
    externalRuntimePaths: [executable],
    commandRunner: async ({ args, manager: current }) => {
      calls.push(args);
      if (args[0] === "download") {
        await fs.mkdir(current.modelDir, { recursive: true });
        await fs.writeFile(path.join(current.modelDir, "model.safetensors"), "model");
      }
    }
  });
  try {
    const status = await manager.getStatus();
    assert.equal(status.runtimeReady, true);
    assert.equal(status.runtimeSource, "existing");
    assert.equal(status.model, "Qwen/Qwen3-ASR-0.6B");
    await manager.startPrepare();
    const prepared = await waitForStatus(manager, "ready");
    assert.equal(prepared.modelReady, true);
    assert.equal(calls.some((args) => args.includes("modelscope")), true);
    assert.equal(calls.some((args) => args[0] === "download"), true);
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
    await fs.rm(externalDir, { recursive: true, force: true });
  }
});

async function waitForStatus(manager, expected) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const status = await manager.getStatus();
    if (status.status === expected && !status.busy) return status;
    if (status.status === "error") throw new Error(status.message);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`等待状态 ${expected} 超时`);
}
