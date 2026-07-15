import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { LocalDiarizationManager } from "../src/localDiarizationManager.js";

test("说话人管理器只通过 ModelScope 下载三个本地模型", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "local-diarization-manager-"));
  const runtimeDir = path.join(rootDir, "venv");
  const binDir = path.join(runtimeDir, "bin");
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(path.join(binDir, "python"), "");
  await fs.writeFile(path.join(binDir, "modelscope"), "");
  const calls = [];
  const manager = new LocalDiarizationManager({
    rootDir,
    runtimeDir,
    requirementsFile: path.join(rootDir, "requirements.txt"),
    commandRunner: async ({ args }) => {
      calls.push(args);
      if (args[0] !== "download") return;
      const modelId = args[1];
      const directory = args[args.indexOf("--local-dir") + 1];
      await fs.mkdir(directory, { recursive: true });
      const requiredFile = modelId.includes("speaker-diarization") ? "config.yaml" : "pytorch_model.bin";
      await fs.writeFile(path.join(directory, requiredFile), "test");
    }
  });

  try {
    await manager.startPrepare();
    const status = await waitForReady(manager);
    assert.equal(status.runtimeReady, true);
    assert.equal(status.modelsReady, true);
    assert.equal(status.modelSource, "ModelScope");
    assert.equal(status.offlineOnly, true);
    const downloads = calls.filter((args) => args[0] === "download");
    assert.deepEqual(downloads.map((args) => args[1]), [
      "pyannote/speaker-diarization-3.1",
      "pyannote/segmentation-3.0",
      "pyannote/wespeaker-voxceleb-resnet34-LM"
    ]);
    assert.equal(downloads.some((args) => args.some((value) => /huggingface/i.test(value))), false);
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

async function waitForReady(manager) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const status = await manager.getStatus();
    if (status.status === "ready") return status;
    if (status.status === "error") throw new Error(status.message);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("等待说话人模型准备完成超时");
}
