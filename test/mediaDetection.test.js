import test from "node:test";
import assert from "node:assert/strict";

import {
  applyMediaRangesToSegments,
  buildMediaCandidates,
  createMediaRange,
  mediaParticipantSpeakerIds,
  updateMediaRange
} from "../src/mediaDetection.js";
import { toMeetingTranscriptV1 } from "../src/integrationResult.js";

test("媒体候选综合多标签切换、复现和主要参会人重叠信号", () => {
  const candidates = buildMediaCandidates({
    participantCount: 1,
    diarization: {
      regularSegments: [
        { start: 0, end: 100, speaker: "HOST" },
        { start: 20, end: 25, speaker: "MEDIA_A" },
        { start: 24, end: 29, speaker: "MEDIA_B" },
        { start: 28, end: 33, speaker: "MEDIA_A" },
        { start: 32, end: 37, speaker: "MEDIA_C" },
        { start: 36, end: 41, speaker: "MEDIA_B" },
        { start: 70, end: 75, speaker: "MEDIA_A" }
      ]
    }
  });

  assert.ok(candidates.length >= 1);
  assert.equal(candidates[0].status, "pending");
  assert.ok(candidates[0].signals.includes("dense_switching"));
  assert.ok(candidates[0].signals.includes("overlaps_main_participants"));
});

test("确认媒体范围后按可靠词中心切分且保持正文不变", () => {
  const segments = [{
    index: 0,
    result: { transcript: "现场播放内容继续" },
    speakerTurns: [{
      turnId: "turn-1",
      start: 0,
      end: 6,
      speaker: "VOICE_1",
      label: "说话人 A",
      text: "现场播放内容继续",
      words: [..."现场播放内容继续"].map((text, index) => ({ text, start: index * 0.75, end: (index + 1) * 0.75 }))
    }]
  }];
  const range = createMediaRange({ start: 1.5, end: 4.5, source: "manual" });
  const applied = applyMediaRangesToSegments(segments, [range]);
  const turns = applied[0].speakerTurns;

  assert.equal(turns.map((turn) => turn.text).join(""), "现场播放内容继续");
  assert.deepEqual(turns.map((turn) => turn.sourceType), ["participant", "media", "participant"]);
  assert.equal(turns[1].label, "媒体内容");
  assert.equal(turns[1].speaker, "VOICE_1");
  assert.deepEqual(turns[1].mediaRangeIds, [range.rangeId]);
});

test("没有可靠词时间时按六成重叠阈值标记或保留待确认", () => {
  const base = [{
    index: 0,
    result: { transcript: "没有词时间" },
    speakerTurns: [{ turnId: "turn", start: 0, end: 10, speaker: "A", label: "说话人 A", text: "没有词时间", words: [] }]
  }];
  const confirmed = createMediaRange({ start: 0, end: 6 });
  assert.equal(applyMediaRangesToSegments(base, [confirmed])[0].speakerTurns[0].sourceType, "media");

  const partial = createMediaRange({ start: 0, end: 5.9 });
  const pendingTurn = applyMediaRangesToSegments(base, [partial])[0].speakerTurns[0];
  assert.equal(pendingTurn.sourceType, "unknown");
  assert.equal(pendingTurn.mediaReviewStatus, "pending");
  assert.equal(pendingTurn.label, "说话人 A");
});

test("媒体范围可编辑和删除后重算，媒体声音不进入参会人统计", () => {
  const range = createMediaRange({ start: 1, end: 3, candidateId: "candidate-1", source: "candidate" });
  const edited = updateMediaRange(range, { start: 2, end: 4 });
  assert.deepEqual([edited.start, edited.end], [2, 4]);

  const segments = applyMediaRangesToSegments([{
    index: 0,
    result: { transcript: "现场媒体" },
    speakerTurns: [
      { turnId: "p", start: 0, end: 1, speaker: "P", label: "参会人", text: "现场", words: [] },
      { turnId: "m", start: 2, end: 4, speaker: "M", label: "声学 M", text: "媒体", words: [] }
    ]
  }], [edited]);
  assert.deepEqual(mediaParticipantSpeakerIds(segments), ["P"]);

  const integration = toMeetingTranscriptV1({
    id: "job",
    status: "done",
    phase: "done",
    progress: 100,
    config: {},
    files: { outputs: {} },
    segments
  });
  assert.deepEqual(integration.speakers.map((speaker) => speaker.id), ["P"]);

  const restored = applyMediaRangesToSegments(segments, []);
  assert.equal(restored[0].speakerTurns[1].sourceType, "participant");
  assert.equal(restored[0].speakerTurns[1].label, "声学 M");
});
