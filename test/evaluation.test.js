import test from "node:test";
import assert from "node:assert/strict";

import { compareEvaluationRuns, evaluateTranscript } from "../src/evaluation.js";

test("评估时允许匿名说话人标签互换", () => {
  const result = evaluateTranscript({
    reference: {
      sampleId: "swap",
      turns: [
        { start: 0, end: 5, speaker: "REF_A", text: "你好" },
        { start: 5, end: 10, speaker: "REF_B", text: "再见" }
      ]
    },
    candidate: {
      segments: [{
        speakerTurns: [
          { start: 0, end: 5, speaker: "SPEAKER_01", text: "你好" },
          { start: 5, end: 10, speaker: "SPEAKER_00", text: "再见" }
        ]
      }]
    }
  });

  assert.equal(result.characterErrorRate, 0);
  assert.equal(result.speakerErrorRate, 0);
  assert.equal(result.blankTurnRate, 0);
});

test("评估会计算空白、漏字和说话人混淆", () => {
  const result = evaluateTranscript({
    reference: { turns: [{ start: 0, end: 10, speaker: "REF_A", text: "完整内容" }] },
    candidate: {
      source: { segments: [{ turns: [
        { start: 0, end: 5, speaker: "SPEAKER_00", text: "完整" },
        { start: 5, end: 10, speaker: "SPEAKER_01", text: "" }
      ] }] }
    }
  });

  assert.equal(result.blankTurnRate, 0.5);
  assert.equal(result.characterErrorRate, 0.5);
  assert.equal(result.speakerErrorRate, 0.5);
});

test("三次运行可以计算说话人错误相对变化", () => {
  const oldRuns = Array.from({ length: 3 }, () => ({ speakerErrorRate: 0.4, timings: { totalMs: 1000 } }));
  const newRuns = Array.from({ length: 3 }, () => ({ speakerErrorRate: 0.3, timings: { totalMs: 800 } }));
  const comparison = compareEvaluationRuns({ oldRuns, newRuns });

  assert.equal(comparison.old.runs, 3);
  assert.ok(Math.abs(comparison.speakerErrorRelativeImprovement - 0.25) < 1e-9);
  assert.equal(comparison.totalTimeRelativeChange, -0.2);
});

test("抽样窗口评估不会把窗口外的候选语音算成错误", () => {
  const result = evaluateTranscript({
    reference: {
      windows: [{ start: 20, end: 30 }],
      turns: [{ start: 20, end: 30, speaker: "REF_A", text: "窗口内正文" }]
    },
    candidate: {
      segments: [{ speakerTurns: [
        { start: 0, end: 20, speaker: "SPEAKER_01", text: "窗口外前段" },
        { start: 20, end: 30, speaker: "SPEAKER_00", text: "窗口内正文" },
        { start: 30, end: 100, speaker: "SPEAKER_02", text: "窗口外后段" }
      ] }]
    }
  });

  assert.equal(result.durationSeconds, 10);
  assert.equal(result.referenceTurns, 1);
  assert.equal(result.candidateTurns, 1);
  assert.equal(result.characterErrorRate, 0);
  assert.equal(result.speakerErrorRate, 0);
});
