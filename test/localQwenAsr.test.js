import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { LocalQwenAsrAdapter } from "../src/providers/localQwenAsr.js";

test("本地 Qwen3-ASR 适配器上传音频并读取服务状态", async () => {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    requests.push({
      url: request.url,
      authorization: request.headers.authorization,
      contentType: request.headers["content-type"],
      body: body.toString("utf8")
    });
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/health") {
      response.end(JSON.stringify({ status: "ok", queue_depth: 0 }));
      return;
    }
    if (request.url === "/v1/models") {
      response.end(JSON.stringify({ data: [{ id: "Qwen/Qwen3-ASR-0.6B" }] }));
      return;
    }
    if (request.url === "/v1/audio/transcriptions") {
      response.end(JSON.stringify({
        text: "本地转写成功。",
        words: [
          { word: "本地", start: 0, end: 0.4 },
          { word: "哦", start: 0.4, end: 0.4 }
        ]
      }));
      return;
    }
    if (request.url === "/v1/audio/alignments") {
      response.end(JSON.stringify({
        text: "在线转写成功。",
        words: [{ word: "在线", start: 0.1, end: 0.5 }]
      }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ detail: "not found" }));
  });

  await listen(server);
  const port = server.address().port;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "local-qwen-asr-"));
  const audioPath = path.join(tempDir, "sample.wav");
  await fs.writeFile(audioPath, Buffer.from("RIFF-test-audio"));

  try {
    const adapter = new LocalQwenAsrAdapter({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "Qwen/Qwen3-ASR-0.6B",
      apiKey: "local-test-key"
    });
    const status = await adapter.checkStatus();
    const result = await adapter.transcribeContinuous({
      audioPath,
      audioFormat: "wav",
      prompt: "片段时间：00:00:00-00:00:01"
    });
    const alignment = await adapter.alignTranscript({
      audioPath,
      audioFormat: "wav",
      transcript: "在线转写成功。",
      language: "Chinese"
    });

    assert.equal(status.status, "ready");
    assert.equal(status.modelAvailable, true);
    assert.equal(result.parsed.transcript, "本地转写成功。");
    assert.equal(result.parsed.wordTimestampStatus, "available");
    assert.equal(result.parsed.words.length, 2);
    assert.equal(result.parsed.words[1].end, 0.41);
    assert.equal(alignment.wordTimestampStatus, "available");
    assert.equal(alignment.words[0].text, "在线");
    const transcriptionRequest = requests.find((item) => item.url === "/v1/audio/transcriptions");
    assert.equal(transcriptionRequest.authorization, "Bearer local-test-key");
    assert.match(transcriptionRequest.contentType, /^multipart\/form-data;/);
    assert.match(transcriptionRequest.body, /Qwen\/Qwen3-ASR-0\.6B/);
    assert.match(transcriptionRequest.body, /sample\.wav/);
    assert.match(transcriptionRequest.body, /verbose_json/);
    const alignmentRequest = requests.find((item) => item.url === "/v1/audio/alignments");
    assert.equal(alignmentRequest.authorization, "Bearer local-test-key");
    assert.match(alignmentRequest.body, /在线转写成功/);
    assert.match(alignmentRequest.body, /Chinese/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("本地 Qwen3-ASR 缺少服务令牌时给出明确错误", async () => {
  const adapter = new LocalQwenAsrAdapter({
    baseUrl: "http://127.0.0.1:8765/v1",
    model: "Qwen/Qwen3-ASR-0.6B",
    apiKey: ""
  });
  await assert.rejects(
    adapter.transcribeContinuous({ audioPath: "/tmp/missing.wav", audioFormat: "wav", prompt: "" }),
    /缺少本地 Qwen3-ASR 服务访问令牌/
  );
});

test("本地 Qwen3-ASR 将200响应中的限流文字视为失败并重试", async () => {
  let calls = 0;
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) {
      // 读取完 multipart 请求体后再响应。
    }
    calls += 1;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ text: calls === 1 ? "Rate limit exceeded" : "重试后转写成功。" }));
  });
  await listen(server);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "local-qwen-asr-retry-"));
  const audioPath = path.join(tempDir, "sample.wav");
  await fs.writeFile(audioPath, Buffer.from("RIFF-test-audio"));

  try {
    const adapter = new LocalQwenAsrAdapter({
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      model: "Qwen/Qwen3-ASR-0.6B",
      apiKey: "local-test-key",
      retryBaseMs: 0,
      randomFn: () => 0
    });
    const result = await adapter.transcribeContinuous({ audioPath, audioFormat: "wav", prompt: "" });
    assert.equal(calls, 2);
    assert.equal(result.parsed.transcript, "重试后转写成功。");
    assert.doesNotMatch(result.parsed.transcript, /Rate limit exceeded/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("多个本地 ASR 适配器共享并发为2的请求队列", async () => {
  let active = 0;
  let maxActive = 0;
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) {
      // 读取完 multipart 请求体后再响应。
    }
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 20));
    active -= 1;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ text: "本地转写成功。" }));
  });
  await listen(server);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "local-qwen-asr-queue-"));
  const audioPath = path.join(tempDir, "sample.wav");
  await fs.writeFile(audioPath, Buffer.from("RIFF-test-audio"));

  try {
    const options = {
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      workerBaseUrls: [
        `http://127.0.0.1:${server.address().port}/v1`,
        `http://127.0.0.1:${server.address().port}/v1`
      ],
      concurrency: 2,
      model: "Qwen/Qwen3-ASR-0.6B",
      apiKey: "local-test-key"
    };
    const first = new LocalQwenAsrAdapter(options);
    const second = new LocalQwenAsrAdapter(options);
    const third = new LocalQwenAsrAdapter(options);
    await Promise.all([
      first.transcribeContinuous({ audioPath, audioFormat: "wav", prompt: "" }),
      second.transcribeContinuous({ audioPath, audioFormat: "wav", prompt: "" }),
      third.transcribeContinuous({ audioPath, audioFormat: "wav", prompt: "" })
    ]);
    assert.equal(maxActive, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
}
