import test from "node:test";
import assert from "node:assert/strict";

import { initializeJobModel, recordRequest, setJobStage } from "../src/jobModel.js";

test("旧任务读取时补成 meeting-job.v2 且保留已有结果", () => {
  const job = initializeJobModel({
    id: "legacy",
    status: "done",
    createdAt: "2026-07-14T00:00:00.000Z",
    config: { diarizationProvider: "none" },
    files: { outputs: { sourceTranscript: "/tmp/source.md" } },
    segments: [{ result: { transcript: "原始稿" }, speakerTurns: [{ text: "原始稿" }] }],
    minutes: { title: "纪要" }
  });

  assert.equal(job.schemaVersion, "meeting-job.v2");
  assert.equal(job.availableResults.source, true);
  assert.equal(job.availableResults.minutes, true);
  assert.equal(job.stages.transcription.status, "done");
  assert.equal(job.stages.diarization.status, "disabled");
});

test("旧任务读取时补媒体默认值但不要求迁移文件", () => {
  const job = initializeJobModel({
    id: "legacy-media",
    createdAt: "2026-07-15T00:00:00.000Z",
    status: "done",
    config: {},
    files: { outputs: {} },
    segments: [{ speakerTurns: [{ speaker: "A", text: "正文" }] }]
  });
  assert.equal(job.config.containsPlayedMedia, false);
  assert.equal(job.config.participantCount, 0);
  assert.deepEqual(job.mediaDetection, { status: "disabled", candidates: [], ranges: [] });
  assert.equal(job.segments[0].speakerTurns[0].sourceType, "participant");
});

test("阶段记录处理数量、请求和重试", () => {
  const job = initializeJobModel({ id: "new", createdAt: new Date().toISOString(), config: {}, segments: [] });
  setJobStage(job, "transcription", "running", { total: 4, processed: 1 });
  recordRequest(job, "transcription");
  recordRequest(job, "transcription", { retry: true });
  setJobStage(job, "transcription", "done", { total: 4, processed: 4 });

  assert.equal(job.stages.transcription.processed, 4);
  assert.equal(job.stages.transcription.requests, 2);
  assert.equal(job.metrics.requests, 2);
  assert.equal(job.metrics.retries, 1);
});
