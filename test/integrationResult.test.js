import test from "node:test";
import assert from "node:assert/strict";
import { toMeetingTranscriptV1 } from "../src/integrationResult.js";

test("WorkTrace 结果同时提供任务、说话人、扁平逐句和文件地址", () => {
  const result = toMeetingTranscriptV1({
    id: "job 1",
    status: "done",
    phase: "done",
    progress: 100,
    createdAt: "2026-07-14T00:00:00.000Z",
    updatedAt: "2026-07-14T00:01:00.000Z",
    metrics: { completedAt: "2026-07-14T00:00:58.000Z" },
    config: { meetingTitle: "接口测试", processingMode: "transcription_only" },
    stages: {},
    availableResults: { source: true, organized: false, minutes: false },
    files: { outputs: { sourceTranscript: "/private/source.md", json: "/private/result.json" } },
    segments: [{
      index: 0,
      timeRange: "00:00:00-00:00:03",
      result: { transcript: "大家好。开始。" },
      sourceSpeakerTurns: [
        { turnId: "turn-1", start: 0, end: 1.2, speaker: "SPEAKER_00", label: "说话人 A", text: "大家好。" },
        { turnId: "turn-2", start: 1.3, end: 2.8, speaker: "SPEAKER_01", label: "说话人 B", text: "开始。", overlap: true }
      ]
    }]
  });

  assert.equal(result.job.id, "job 1");
  assert.equal(result.job.title, "接口测试");
  assert.equal(result.job.durationSeconds, 2.8);
  assert.deepEqual(result.speakers, [
    { id: "SPEAKER_00", label: "说话人 A" },
    { id: "SPEAKER_01", label: "说话人 B" }
  ]);
  assert.equal(result.turns[1].speakerId, "SPEAKER_01");
  assert.equal(result.turns[1].speakerLabel, "说话人 B");
  assert.equal(result.turns[1].reviewStatus, "source");
  assert.equal(result.artifacts.audio, "/api/integrations/v1/transcriptions/job%201/audio");
  assert.equal(result.artifacts.transcript, "/api/integrations/v1/transcriptions/job%201/files/sourceTranscript");
  assert.equal(result.artifacts.result, "/api/integrations/v1/transcriptions/job%201/files/json");
  assert.equal(result.source.segments[0].turns.length, 2);
});

test("WorkTrace 结果保留可选整理稿并继续兼容原有分段字段", () => {
  const sourceTurn = { turnId: "source-1", start: 0, end: 1, speaker: "SPEAKER_00", label: "说话人 A", text: "原始稿" };
  const organizedTurn = { ...sourceTurn, turnId: "organized-1", text: "整理稿", reviewStatus: "organized" };
  const result = toMeetingTranscriptV1({
    id: "job-2",
    status: "done",
    phase: "done",
    progress: 100,
    config: { processingMode: "full" },
    stages: {},
    availableResults: { source: true, organized: true, minutes: true },
    organizedTranscript: { activeRevisionId: "revision-2" },
    files: { outputs: {} },
    segments: [{ index: 0, sourceSpeakerTurns: [sourceTurn], speakerTurns: [organizedTurn] }]
  });

  assert.equal(result.turns[0].text, "原始稿");
  assert.equal(result.organized.revisionId, "revision-2");
  assert.equal(result.organized.segments[0].turns[0].text, "整理稿");
  assert.equal(result.id, "job-2");
});
