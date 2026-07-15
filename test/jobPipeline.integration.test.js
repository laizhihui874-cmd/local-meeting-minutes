import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("打包版主流程可用假 OpenRouter 完整跑完", { timeout: 20_000 }, async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "meeting-original-pipeline-"));
  const requests = [];
  let punctuationRequests = 0;
  const fakeModel = http.createServer(async (request, response) => {
    const body = await readJsonBody(request);
    requests.push({ url: request.url, model: body.model });
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/api/v1/audio/transcriptions") {
      response.end(JSON.stringify({
        text: "第一句。第二句。",
        words: [
          { word: "第一句", start: 0, end: 0.2 },
          { word: "第二句", start: 0.2, end: 0.4 }
        ],
        usage: { total_tokens: 8 }
      }));
      return;
    }

    if (request.url === "/api/v1/chat/completions" && body.model === "polish-model") {
      response.end(chatResponse({
        turns: [{
          parts: [{ turnId: "segment-0-turn-000", sourceText: "第一句。第二句。" }],
          speaker: "UNASSIGNED",
          text: "第一句。第二句。",
          confidence: "high",
          reviewStatus: "organized",
          reason: "punctuation_only"
        }],
        removedTurns: []
      }));
      return;
    }

    if (request.url === "/api/v1/chat/completions" && body.model === "punctuation-model") {
      punctuationRequests += 1;
      const prompt = body.messages?.at(-1)?.content || "";
      const input = JSON.parse(prompt.match(/输入：(\[.*\])$/s)?.[1] || "[]");
      response.end(chatResponse({
        items: punctuationRequests === 1 ? [] : input.map((item) => ({
          ...item,
          text: item.text === "第一句第二句" ? "第一句。第二句。" : (item.text.endsWith("。") ? item.text : `${item.text}。`)
        }))
      }));
      return;
    }

    if (request.url === "/api/v1/chat/completions" && body.model === "minutes-model") {
      response.end(chatResponse({
        title: "测试会议",
        overview: "测试正文已处理。",
        key_points: [],
        decisions: [],
        action_items: [],
        open_questions: [],
        risks: [],
        segment_summaries: []
      }));
      return;
    }

    response.statusCode = 400;
    response.end(JSON.stringify({ error: { message: `未处理的测试请求：${request.url} ${body.model}` } }));
  });

  await listen(fakeModel);
  const fakePort = fakeModel.address().port;
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      PORT: "0",
      NODE_ENV: "test",
      MEETING_MINUTES_HOME: tempHome,
      MEETING_MINUTES_APP_ROOT: projectRoot
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  try {
    const appUrl = await waitForServerUrl(child);
    const wav = makeSilentWav(0.4);
    const form = new FormData();
    form.append("audio", new Blob([wav], { type: "audio/wav" }), "test.wav");
    form.append("apiKey", "test-key");
    form.append("baseUrl", `http://127.0.0.1:${fakePort}/api/v1`);
    form.append("transcriptionModel", "asr-model");
    form.append("transcriptPolishModel", "polish-model");
    form.append("punctuationModel", "punctuation-model");
    form.append("punctuationModelEnabledSubmitted", "true");
    form.append("punctuationModelEnabled", "true");
    form.append("enableTranscriptOrganization", "true");
    form.append("minutesModel", "minutes-model");
    form.append("diarizationProvider", "none");
    form.append("segmentMinutes", "1");
    form.append("meetingTitle", "测试会议");

    const createdResponse = await fetch(`${appUrl}/api/jobs`, { method: "POST", body: form });
    const createdText = await createdResponse.text();
    assert.equal(createdResponse.status, 202, createdText);
    const created = JSON.parse(createdText);
    const completed = await waitForJob(appUrl, created.id);

    assert.equal(completed.status, "done");
    assert.equal(completed.phase, "done");
    assert.equal(completed.segments[0].speakerTurns[0].text, "第一句。第二句。");
    assert.equal(completed.segments[0].sourceSpeakerTurns[0].text, "第一句。第二句。");
    assert.equal(completed.transcriptOrganization.status, "done");
    assert.equal(completed.config.enableTranscriptOrganization, true);
    assert.equal(completed.punctuationProcessing.acceptedTurns, 1);
    assert.equal(completed.punctuationProcessing.requests, 2);
    assert.equal(completed.punctuationProcessing.retryBatches, 1);
    assert.equal(completed.punctuationProcessing.fallbackTurns, 0);
    assert.equal(completed.punctuationProcessing.reasoningTokens, 0);
    assert.equal(completed.files.sourceTranscript, "sourceTranscript");
    assert.equal(completed.minutes.title, "测试会议");
    assert.equal(completed.schemaVersion, "meeting-job.v2");
    assert.equal(completed.organizedTranscript.revisions.length, 1);
    assert.deepEqual(requests.map((item) => item.model), ["asr-model", "punctuation-model", "punctuation-model", "polish-model", "minutes-model"]);
    assert.equal(requests.some((item) => item.url.includes("forced")), false);

    const turnId = completed.segments[0].speakerTurns[0].turnId;
    const reviewResponse = await fetch(`${appUrl}/api/jobs/${created.id}/speaker-turns/${turnId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "confirm" })
    });
    assert.equal(reviewResponse.status, 200);
    const reviewed = await reviewResponse.json();
    assert.equal(reviewed.segments[0].speakerTurns[0].reviewStatus, "confirmed");

    const firstRevisionId = completed.organizedTranscript.activeRevisionId;
    const retryResponse = await fetch(`${appUrl}/api/jobs/${created.id}/stages/organization/retry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: "test-key" })
    });
    assert.equal(retryResponse.status, 202);
    const retried = await waitForJob(appUrl, created.id);
    assert.equal(retried.organizedTranscript.revisions.length, 2);
    assert.notEqual(retried.organizedTranscript.activeRevisionId, firstRevisionId);

    const revertResponse = await fetch(`${appUrl}/api/jobs/${created.id}/organized/revert`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revisionId: firstRevisionId })
    });
    assert.equal(revertResponse.status, 200);
    assert.equal((await revertResponse.json()).organizedTranscript.activeRevisionId, firstRevisionId);

    const mediaResponse = await fetch(`${appUrl}/api/jobs/${created.id}/media-ranges`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start: 0, end: 0.35 })
    });
    assert.equal(mediaResponse.status, 201);
    const mediaJob = await mediaResponse.json();
    assert.equal(mediaJob.mediaDetection.ranges.length, 1);
    assert.equal(mediaJob.segments[0].speakerTurns[0].sourceType, "media");
    const mediaRangeId = mediaJob.mediaDetection.ranges[0].rangeId;

    const editMediaResponse = await fetch(`${appUrl}/api/jobs/${created.id}/media-ranges/${mediaRangeId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start: 0.1, end: 0.2 })
    });
    assert.equal(editMediaResponse.status, 200);
    assert.equal((await editMediaResponse.json()).mediaDetection.ranges[0].start, 0.1);

    const deleteMediaResponse = await fetch(`${appUrl}/api/jobs/${created.id}/media-ranges/${mediaRangeId}`, { method: "DELETE" });
    assert.equal(deleteMediaResponse.status, 200);
    assert.equal((await deleteMediaResponse.json()).mediaDetection.ranges.length, 0);

    const rebuildMediaResponse = await fetch(`${appUrl}/api/jobs/${created.id}/media-detection/rebuild`, { method: "POST" });
    assert.equal(rebuildMediaResponse.status, 200);
    assert.equal((await rebuildMediaResponse.json()).mediaDetection.status, "ready");

    requests.length = 0;
    const skipForm = new FormData();
    skipForm.append("audio", new Blob([wav], { type: "audio/wav" }), "skip-organize.wav");
    skipForm.append("apiKey", "test-key");
    skipForm.append("baseUrl", `http://127.0.0.1:${fakePort}/api/v1`);
    skipForm.append("transcriptionModel", "asr-model");
    skipForm.append("transcriptPolishModel", "polish-model");
    skipForm.append("punctuationModel", "punctuation-model");
    skipForm.append("punctuationModelEnabledSubmitted", "true");
    skipForm.append("punctuationModelEnabled", "true");
    skipForm.append("minutesModel", "minutes-model");
    skipForm.append("diarizationProvider", "none");
    skipForm.append("segmentMinutes", "1");
    skipForm.append("meetingTitle", "跳过整理测试");

    const skipCreatedResponse = await fetch(`${appUrl}/api/jobs`, { method: "POST", body: skipForm });
    const skipCreatedText = await skipCreatedResponse.text();
    assert.equal(skipCreatedResponse.status, 202, skipCreatedText);
    const skipCompleted = await waitForJob(appUrl, JSON.parse(skipCreatedText).id);
    assert.equal(skipCompleted.status, "done");
    assert.equal(skipCompleted.config.skipTranscriptOrganization, true);
    assert.equal(skipCompleted.config.enableTranscriptOrganization, false);
    assert.equal(skipCompleted.stages.organization.status, "skipped");
    assert.equal(skipCompleted.transcriptOrganization.status, "skipped");
    assert.equal(skipCompleted.availableResults.organized, false);
    assert.equal(skipCompleted.minutes.title, "测试会议");
    assert.deepEqual(requests.map((item) => item.model), ["asr-model", "punctuation-model", "minutes-model"]);
  } finally {
    child.kill("SIGTERM");
    await closeServer(fakeModel);
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test("本地 Qwen3-ASR 负责转写，OpenRouter 只负责整理和纪要", { timeout: 20_000 }, async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "meeting-local-asr-pipeline-"));
  const localRequests = [];
  const openRouterRequests = [];
  const fakeLocalAsr = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    localRequests.push({
      url: request.url,
      authorization: request.headers.authorization,
      contentType: request.headers["content-type"],
      body: Buffer.concat(chunks).toString("utf8")
    });
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/v1/audio/transcriptions") {
      response.end(JSON.stringify({ text: "本地模型转写内容。" }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ detail: "not found" }));
  });
  const fakeOpenRouter = http.createServer(async (request, response) => {
    const body = await readJsonBody(request);
    openRouterRequests.push({ url: request.url, model: body.model });
    response.setHeader("Content-Type", "application/json");
    if (body.model === "polish-model") {
      response.end(chatResponse({
        turns: [{
          parts: [{ turnId: "segment-0-turn-000", sourceText: "本地模型转写内容。" }],
          speaker: "UNASSIGNED",
          text: "本地模型转写内容。",
          confidence: "high",
          reviewStatus: "organized",
          reason: "保持原文"
        }],
        removedTurns: []
      }));
      return;
    }
    if (body.model === "minutes-model") {
      response.end(chatResponse({
        title: "本地转写测试",
        overview: "本地ASR已接入。",
        key_points: [], decisions: [], action_items: [], open_questions: [], risks: [], segment_summaries: []
      }));
      return;
    }
    response.statusCode = 400;
    response.end(JSON.stringify({ error: { message: `不应调用的模型：${body.model}` } }));
  });

  await Promise.all([listen(fakeLocalAsr), listen(fakeOpenRouter)]);
  const localPort = fakeLocalAsr.address().port;
  const openRouterPort = fakeOpenRouter.address().port;
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      PORT: "0",
      NODE_ENV: "test",
      MEETING_MINUTES_HOME: tempHome,
      MEETING_MINUTES_APP_ROOT: projectRoot
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  try {
    const appUrl = await waitForServerUrl(child);
    const form = new FormData();
    form.append("audio", new Blob([makeSilentWav(0.4)], { type: "audio/wav" }), "local-test.wav");
    form.append("apiKey", "openrouter-test-key");
    form.append("baseUrl", `http://127.0.0.1:${openRouterPort}/api/v1`);
    form.append("transcriptionProvider", "local_qwen_mlx");
    form.append("localQwenAsrBaseUrl", `http://127.0.0.1:${localPort}/v1`);
    form.append("localQwenAsrModel", "Qwen/Qwen3-ASR-0.6B");
    form.append("localQwenAsrApiKey", "local-test-key");
    form.append("transcriptPolishModel", "polish-model");
    form.append("punctuationModelEnabledSubmitted", "true");
    form.append("enableTranscriptOrganization", "true");
    form.append("minutesModel", "minutes-model");
    form.append("diarizationProvider", "none");
    form.append("segmentMinutes", "1");

    const createdResponse = await fetch(`${appUrl}/api/jobs`, { method: "POST", body: form });
    const createdText = await createdResponse.text();
    assert.equal(createdResponse.status, 202, createdText);
    const completed = await waitForJob(appUrl, JSON.parse(createdText).id);

    assert.equal(completed.status, "done");
    assert.equal(completed.config.transcriptionProvider, "local_qwen_mlx");
    assert.equal(completed.config.localQwenAsrModel, "Qwen/Qwen3-ASR-0.6B");
    assert.equal(completed.config.localQwenAsrApiKey, undefined);
    assert.equal(completed.segments[0].sourceSpeakerTurns[0].text, "本地模型转写内容。");
    assert.equal(localRequests.length, 1);
    assert.equal(localRequests[0].authorization, "Bearer local-test-key");
    assert.match(localRequests[0].contentType, /^multipart\/form-data;/);
    assert.deepEqual(openRouterRequests.map((item) => item.model), ["polish-model", "minutes-model"]);
  } finally {
    child.kill("SIGTERM");
    await Promise.all([closeServer(fakeLocalAsr), closeServer(fakeOpenRouter)]);
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test("WorkTrace 可用 Token 创建不依赖 OpenRouter 的本地转写任务", { timeout: 20_000 }, async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "meeting-worktrace-pipeline-"));
  let localRequestCount = 0;
  const fakeLocalAsr = http.createServer(async (request, response) => {
    for await (const _chunk of request) {
      // Consume multipart body.
    }
    localRequestCount += 1;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({
      text: "WorkTrace 本地转写。",
      words: [
        { word: "WorkTrace", start: 0, end: 0.2 },
        { word: "本地转写。", start: 0.2, end: 0.4 }
      ]
    }));
  });
  await listen(fakeLocalAsr);
  const localPort = fakeLocalAsr.address().port;
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      PORT: "0",
      NODE_ENV: "test",
      MEETING_INTEGRATION_TOKEN: "worktrace-token",
      MEETING_MINUTES_HOME: tempHome,
      MEETING_MINUTES_APP_ROOT: projectRoot
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  try {
    const appUrl = await waitForServerUrl(child);
    const unauthorized = await fetch(`${appUrl}/api/integrations/v1/transcriptions`);
    assert.equal(unauthorized.status, 401);

    const form = new FormData();
    form.append("audio", new Blob([makeSilentWav(0.4)], { type: "audio/wav" }), "worktrace.wav");
    form.append("transcriptionProvider", "local_qwen_mlx");
    form.append("localQwenAsrBaseUrl", `http://127.0.0.1:${localPort}/v1`);
    form.append("localQwenAsrApiKey", "local-token");
    form.append("diarizationProvider", "none");

    const createdResponse = await fetch(`${appUrl}/api/integrations/v1/transcriptions`, {
      method: "POST",
      headers: { Authorization: "Bearer worktrace-token" },
      body: form
    });
    const createdText = await createdResponse.text();
    assert.equal(createdResponse.status, 202, createdText);
    const created = JSON.parse(createdText);
    const completed = await waitForJob(appUrl, created.id);

    assert.equal(completed.status, "done");
    assert.equal(completed.config.processingMode, "transcription_only");
    assert.equal(completed.minutes, null);
    assert.equal(completed.stages.organization.status, "disabled");
    assert.equal(completed.stages.minutes.status, "disabled");
    assert.equal(localRequestCount, 1);

    const resultResponse = await fetch(`${appUrl}/api/integrations/v1/transcriptions/${created.id}`, {
      headers: { Authorization: "Bearer worktrace-token" }
    });
    const result = await resultResponse.json();
    assert.equal(result.schemaVersion, "meeting-transcript.v1");
    assert.equal(result.job.id, created.id);
    assert.equal(result.job.processingMode, "transcription_only");
    assert.ok(Array.isArray(result.speakers));
    assert.equal(result.turns[0].text, "WorkTrace 本地转写。");
    assert.match(result.artifacts.audio, /\/audio$/);
    assert.match(result.artifacts.transcript, /\/files\/sourceTranscript$/);
    assert.equal(result.availableResults.source, true);
    assert.equal(result.source.segments[0].turns[0].text, "WorkTrace 本地转写。");
  } finally {
    child.kill("SIGTERM");
    await closeServer(fakeLocalAsr);
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

function chatResponse(payload) {
  return JSON.stringify({
    choices: [{ message: { content: JSON.stringify(payload) } }],
    usage: {
      total_tokens: 4,
      prompt_tokens: 1,
      completion_tokens: 3,
      completion_tokens_details: { reasoning_tokens: 0 },
      cost: 0.001
    }
  });
}

async function readJsonBody(request) {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text ? JSON.parse(text) : {};
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

function waitForServerUrl(child) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => reject(new Error(`服务启动超时：${stderr || stdout}`)), 8_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      const match = stdout.match(/Local meeting minutes app: (http:\/\/127\.0\.0\.1:\d+)/);
      if (!match) return;
      clearTimeout(timeout);
      resolve(match[1]);
    });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`服务提前退出：${code} ${stderr || stdout}`));
    });
  });
}

async function waitForJob(appUrl, jobId) {
  const deadline = Date.now() + 12_000;
  let lastJob = null;
  while (Date.now() < deadline) {
    const response = await fetch(`${appUrl}/api/jobs/${jobId}`);
    const job = await response.json();
    lastJob = job;
    if (job.status === "done") return job;
    if (job.status === "failed") throw new Error(job.error?.message || "测试任务失败");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`等待测试任务完成超时：${JSON.stringify({ status: lastJob?.status, phase: lastJob?.phase, error: lastJob?.error, stages: lastJob?.stages, log: lastJob?.log?.slice(-3) })}`);
}

function makeSilentWav(seconds, sampleRate = 16_000) {
  const samples = Math.max(1, Math.round(seconds * sampleRate));
  const dataLength = samples * 2;
  const buffer = Buffer.alloc(44 + dataLength);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataLength, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataLength, 40);
  return buffer;
}
