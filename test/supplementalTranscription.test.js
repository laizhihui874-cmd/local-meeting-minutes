import test from "node:test";
import assert from "node:assert/strict";

import {
  applySupplementalTranscript,
  selectSupplementalTranscriptionCandidates
} from "../src/supplementalTranscription.js";

test("补转写优先选择空白片段并限制请求数量", () => {
  const segments = [
    {
      index: 0,
      timeRange: "00:00:00-00:00:10",
      result: { transcript: "" },
      speakerSegments: [{ start: 1, end: 9, speaker: "SPEAKER_00", label: "说话人 A" }],
      speakerTurns: []
    },
    ...Array.from({ length: 10 }, (_, offset) => ({
      index: offset + 1,
      timeRange: `00:00:${String(offset + 10).padStart(2, "0")}-00:00:${String(offset + 20).padStart(2, "0")}`,
      result: { transcript: "重叠内容" },
      speakerSegments: [],
      speakerTurns: [{
        turnId: `turn-${offset}`,
        start: offset + 10,
        end: offset + 14,
        speaker: "SPEAKER_01",
        label: "说话人 B",
        text: "重叠内容",
        overlap: true
      }]
    }))
  ];

  const candidates = selectSupplementalTranscriptionCandidates({ segments, maxCandidates: 2 });

  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].reason, "empty_text");
  assert.equal(candidates[0].speaker, "SPEAKER_00");
  assert.deepEqual([candidates[0].start, candidates[0].end], [0.7, 9.3]);
});

test("补转写可以填入空白片段并保留声学说话人", () => {
  const segments = [{
    index: 3,
    timeRange: "00:01:00-00:01:10",
    result: { transcript: "" },
    speakerTurns: []
  }];
  const candidate = {
    segmentIndex: 3,
    turnId: null,
    start: 61,
    end: 69,
    reason: "empty_text",
    speaker: "SPEAKER_02",
    label: "说话人 C"
  };

  const [updated] = applySupplementalTranscript(segments, candidate, "补回来的内容。 ");

  assert.equal(updated.result.transcript, "补回来的内容。");
  assert.equal(updated.speakerTurns[0].speaker, "SPEAKER_02");
  assert.equal(updated.speakerTurns[0].source, "supplemental_asr");
  assert.equal(updated.speakerTurns[0].supplementalReason, "empty_text");
});

test("补转写不会覆盖非空原文，只保存为参考", () => {
  const segments = [{
    index: 1,
    timeRange: "00:00:10-00:00:20",
    result: { transcript: "旧内容" },
    speakerTurns: [{
      turnId: "turn-overlap",
      start: 12,
      end: 16,
      speaker: "SPEAKER_00",
      label: "说话人 A",
      text: "旧内容",
      overlap: true,
      unresolved: false
    }]
  }];

  const [updated] = applySupplementalTranscript(segments, {
    segmentIndex: 1,
    turnId: "turn-overlap",
    start: 12,
    end: 16,
    reason: "clear_overlap"
  }, "补转写内容");

  assert.equal(updated.speakerTurns[0].text, "旧内容");
  assert.equal(updated.speakerTurns[0].supplementalText, "补转写内容");
  assert.equal(updated.speakerTurns[0].supplementalStatus, "reference_only");
  assert.equal(updated.speakerTurns[0].confidence, "low");
});
