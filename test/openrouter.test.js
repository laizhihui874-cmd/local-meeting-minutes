import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OpenRouterAdapter } from "../src/providers/openrouter.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("OpenRouter 转写临时失败后重试一次并记录实际请求次数", async () => {
  let requests = 0;
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) {
      // 读完请求体，避免测试服务提前关闭连接。
    }
    requests += 1;
    response.setHeader("Content-Type", "application/json");
    if (requests === 1) {
      response.statusCode = 503;
      response.end(JSON.stringify({ error: { message: "temporary unavailable" } }));
      return;
    }
    response.end(JSON.stringify({ text: "重试后完成。" }));
  });
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "openrouter-retry-"));
  const audioPath = path.join(tempDir, "sample.mp3");
  await fs.writeFile(audioPath, Buffer.from("fake audio"));

  try {
    await listen(server);
    const adapter = createAdapter(server, {
      transcriptionRetries: 1,
      retryBaseMs: 0,
      randomFn: () => 0,
      sleepFn: async () => {}
    });
    const result = await adapter.transcribeSegment({ audioPath, audioFormat: "mp3", prompt: "" });

    assert.equal(result.parsed.transcript, "重试后完成。");
    assert.equal(result.raw.requestMeta.attempts, 2);
    assert.equal(result.raw.requestMeta.retries, 1);
    assert.equal(requests, 2);
  } finally {
    await close(server);
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("OpenRouter 模型请求超过设置时间后返回可识别的超时错误", async () => {
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) {
      // 读完请求体。
    }
    setTimeout(() => {
      if (response.destroyed) return;
      response.setHeader("Content-Type", "application/json");
      response.end(chatResponse({ title: "晚到的结果" }));
    }, 100);
  });

  try {
    await listen(server);
    const adapter = createAdapter(server, { chatTimeoutMs: 20 });
    await assert.rejects(
      adapter.chat({ messages: [{ role: "user", content: "测试" }] }, "minutes-model"),
      (error) => error.code === "OPENROUTER_TIMEOUT" && error.status === 408 && /请求超时/.test(error.message)
    );
  } finally {
    await close(server);
  }
});

test("会议助手停止生成时会中断 OpenRouter 请求", async () => {
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) {
      // 读完请求体。
    }
    setTimeout(() => {
      if (response.destroyed) return;
      response.setHeader("Content-Type", "application/json");
      response.end(chatResponse({ answer: "不应返回" }));
    }, 100);
  });

  try {
    await listen(server);
    const adapter = createAdapter(server, { chatTimeoutMs: 1000 });
    const controller = new AbortController();
    const pending = adapter.chat(
      { messages: [{ role: "user", content: "测试取消" }] },
      "minutes-model",
      { signal: controller.signal }
    );
    controller.abort();
    await assert.rejects(pending, (error) => error.name === "AbortError");
  } finally {
    await close(server);
  }
});

test("会议助手不再引用已经移除的任务调度函数", async () => {
  const source = await fs.readFile(path.join(projectRoot, "src", "server.js"), "utf8");
  assert.doesNotMatch(source, /\bscheduleTask\s*\(/);
});

test("Qwen3.6 Flash 标点请求关闭推理并按输入长度限制输出", async () => {
  let requestBody = null;
  const server = http.createServer(async (request, response) => {
    requestBody = await readJsonRequest(request);
    response.setHeader("Content-Type", "application/json");
    response.end(chatResponse({ items: [{ id: "a", text: "测试。" }] }));
  });

  try {
    await listen(server);
    const adapter = createAdapter(server, { punctuationModel: "qwen/qwen3.6-flash" });
    await adapter.punctuateTranscript({ prompt: "补标点", inputCharacters: 100 });
    assert.equal(requestBody.model, "qwen/qwen3.6-flash");
    assert.equal(requestBody.temperature, 0);
    assert.deepEqual(requestBody.reasoning, { effort: "none" });
    assert.equal(requestBody.max_tokens, 712);
    await adapter.punctuateTranscript({ prompt: "字".repeat(1000), inputCharacters: 100 });
    assert.equal(requestBody.max_tokens, 2512);
  } finally {
    await close(server);
  }
});

function createAdapter(server, overrides = {}) {
  return new OpenRouterAdapter({
    apiKey: "test-key",
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    transcriptionModel: "asr-model",
    transcriptPolishModel: "polish-model",
    minutesModel: "minutes-model",
    appUrl: "http://127.0.0.1",
    transcriptionTimeoutMs: 1000,
    chatTimeoutMs: 1000,
    transcriptionRetries: 0,
    ...overrides
  });
}

function chatResponse(parsed) {
  return JSON.stringify({
    choices: [{ message: { content: JSON.stringify(parsed) } }],
    usage: { total_tokens: 1 }
  });
}

async function readJsonRequest(request) {
  let text = "";
  for await (const chunk of request) text += chunk;
  return JSON.parse(text || "{}");
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
}

function close(server) {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(() => resolve()));
}
