import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildAlignedSpeakerSegments, buildDiarizedSpeakerSegments, fallbackFailedSpeakerTurns, parseOverlapFallback, repairAlignedWordTimings } from "../src/alignment.js";
import { appConfig } from "../src/config.js";
import { buildExclusiveSegments, isCommunityModelAccessError } from "../src/diarization.js";
import { OpenRouterAdapter } from "../src/providers/openrouter.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("主流程使用分块 ASR 和词级说话人对齐", async () => {
  const source = await fs.readFile(path.join(projectRoot, "src/server.js"), "utf8");

  assert.match(source, /runContinuousAsr/);
  assert.match(source, /buildAlignedSpeakerSegments/);
  assert.match(source, /常规说话人片段没有重复转写/);
  assert.match(source, /runSupplementalTranscriptions/);
  assert.match(source, /localForcedAlignment/);
  assert.doesNotMatch(source, /buildTranscriptSource/);
  assert.doesNotMatch(source, /applySpeakerCorrections/);
  assert.doesNotMatch(source, /configureTaskPools/);
});

test("词级时间使用 exclusive 主说话人并保留 regular 重叠信息", () => {
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:06", result: { transcript: "你好世界" } }],
    words: [
      { text: "你好", start: 0.2, end: 1.2 },
      { text: "世界", start: 3.2, end: 4.2 }
    ],
    diarization: {
      exclusiveSegments: [
        { start: 0, end: 3, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 3, end: 6, speaker: "SPEAKER_01", label: "说话人 B" }
      ],
      regularSegments: [
        { start: 0, end: 3, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 3, end: 6, speaker: "SPEAKER_01", label: "说话人 B" },
        { start: 3.5, end: 4.5, speaker: "SPEAKER_00", label: "说话人 A" }
      ]
    }
  });

  assert.deepEqual(segment.speakerTurns.map((turn) => turn.speaker), ["SPEAKER_00", "SPEAKER_01"]);
  assert.deepEqual(segment.speakerTurns.map((turn) => turn.text), ["你好", "世界"]);
  assert.equal(segment.speakerTurns[1].overlap, true);
  assert.deepEqual(segment.speakerTurns[1].overlapSpeakerIds, ["SPEAKER_00"]);
  assert.deepEqual(segment.speakerTurns.map((turn) => turn.source), ["word_alignment", "word_alignment"]);
});

test("词时间跨过相邻说话人边界时不误报重叠", () => {
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:02", result: { transcript: "边界词" } }],
    words: [{ text: "边界词", start: 0.8, end: 1.2 }],
    diarization: {
      exclusiveSegments: [
        { start: 0, end: 1, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 1, end: 2, speaker: "SPEAKER_01", label: "说话人 B" }
      ],
      regularSegments: [
        { start: 0, end: 1, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 1, end: 2, speaker: "SPEAKER_01", label: "说话人 B" }
      ]
    }
  });

  assert.equal(segment.speakerTurns[0].overlap, false);
  assert.deepEqual(segment.speakerTurns[0].overlapSpeakerIds, []);
});

test("不足0.8秒的重叠保留在声学时间轴但不拆碎原始稿", () => {
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:03", result: { transcript: "短暂抢话" } }],
    words: [{ text: "短暂抢话", start: 1.1, end: 1.6 }],
    diarization: {
      exclusiveSegments: [{ start: 0, end: 3, speaker: "SPEAKER_00", label: "说话人 A" }],
      regularSegments: [
        { start: 0, end: 3, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 1, end: 1.6, speaker: "SPEAKER_01", label: "说话人 B" }
      ]
    }
  });

  assert.equal(segment.speakerTurns[0].overlap, false);
  assert.equal(segment.regularSpeakerSegments.length, 2);
});

test("夹在同一说话人之间的极短声学片段不会拆碎正文", () => {
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:02", result: { transcript: "完整一句" } }],
    words: [
      { text: "完整", start: 0.2, end: 0.8 },
      { text: "一", start: 1.02, end: 1.12 },
      { text: "句", start: 1.3, end: 1.8 }
    ],
    diarization: {
      exclusiveSegments: [
        { start: 0, end: 1, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 1, end: 1.2, speaker: "SPEAKER_01", label: "说话人 B" },
        { start: 1.2, end: 2, speaker: "SPEAKER_00", label: "说话人 A" }
      ],
      regularSegments: [
        { start: 0, end: 1, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 1, end: 1.2, speaker: "SPEAKER_01", label: "说话人 B" },
        { start: 1.2, end: 2, speaker: "SPEAKER_00", label: "说话人 A" }
      ]
    }
  });

  assert.equal(segment.speakerTurns.length, 1);
  assert.equal(segment.speakerTurns[0].speaker, "SPEAKER_00");
  assert.equal(segment.speakerTurns[0].text, "完整一句");
  assert.equal(segment.speakerTurns[0].speakerStabilized, true);
  assert.deepEqual(segment.speakerTurns[0].acousticSpeakerIds.sort(), ["SPEAKER_00", "SPEAKER_01"]);
});

test("词级对齐缺字时保留完整 ASR 原文并插值时间", () => {
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:05", result: { transcript: "你好，世界！这是测试。" } }],
    words: [
      { text: "你好", start: 0, end: 1 },
      { text: "世界", start: 1.1, end: 2 },
      { text: "这", start: 2.1, end: 2.5 },
      { text: "测试", start: 3, end: 4 }
    ],
    diarization: {
      exclusiveSegments: [{ start: 0, end: 5, speaker: "SPEAKER_00", label: "说话人 A" }],
      regularSegments: [{ start: 0, end: 5, speaker: "SPEAKER_00", label: "说话人 A" }]
    }
  });

  assert.equal(segment.speakerTurns[0].text, "你好，世界！这是测试。");
  assert.equal(segment.alignmentQuality.bodyPreserved, true);
  assert.equal(segment.alignmentQuality.interpolatedCharacterCount, 1);
});

test("原文与词级文字差异过大时估算句子时间但不替换正文", () => {
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:05", result: { transcript: "完全不相干，旧标点。" } }],
    words: [{ text: "真实内容", start: 0, end: 1 }],
    diarization: {
      exclusiveSegments: [{ start: 0, end: 5, speaker: "SPEAKER_00", label: "说话人 A" }],
      regularSegments: [{ start: 0, end: 5, speaker: "SPEAKER_00", label: "说话人 A" }]
    }
  });

  assert.equal(segment.speakerTurns[0].text, "完全不相干，旧标点。");
  assert.equal(segment.alignmentQuality.mode, "estimated_sentence");
  assert.equal(segment.alignmentQuality.bodyPreserved, true);
});

test("零时长词会扩展为最小时间片且正文不丢失", () => {
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:02", result: { transcript: "好。" } }],
    words: [{ text: "好", start: 0.5, end: 0.5 }],
    diarization: {
      exclusiveSegments: [{ start: 0, end: 2, speaker: "SPEAKER_00", label: "说话人 A" }],
      regularSegments: [{ start: 0, end: 2, speaker: "SPEAKER_00", label: "说话人 A" }]
    }
  });

  assert.equal(segment.speakerTurns[0].text, "好。");
  assert.ok(segment.speakerTurns[0].words[0].end > segment.speakerTurns[0].words[0].start);
  assert.equal(segment.alignmentQuality.bodyPreserved, true);
});

test("字符投影保留原文标点和空格", () => {
  const transcript = "Hello, world! 继续。";
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:04", result: { transcript } }],
    words: [
      { text: "Hello", start: 0, end: 1 },
      { text: "world", start: 1, end: 2 },
      { text: "继续", start: 2, end: 3 }
    ],
    diarization: {
      exclusiveSegments: [{ start: 0, end: 4, speaker: "SPEAKER_00", label: "说话人 A" }],
      regularSegments: [{ start: 0, end: 4, speaker: "SPEAKER_00", label: "说话人 A" }]
    }
  });

  assert.equal(segment.speakerTurns.map((turn) => turn.text).join(""), transcript);
  assert.equal(segment.alignmentQuality.bodyPreserved, true);
});

test("异常长单字和落在语音空档中的词时间会映射回语音区间", () => {
  const result = repairAlignedWordTimings([
    { text: "前", start: 0.1, end: 0.3 },
    { text: "然", start: 3, end: 4.2 },
    { text: "后", start: 5, end: 6.3 },
    { text: "呢", start: 7, end: 8.4 }
  ], [{ start: 0, end: 1.8, speaker: "A" }], { start: 0, end: 10 });

  assert.equal(result.stats.timingAnomalyCount, 3);
  assert.equal(result.stats.repairedTimingCount, 3);
  assert.equal(result.stats.unrepairedTimingCount, 0);
  assert.ok(result.words.slice(1).every((word) => word.start >= 0.3 && word.end <= 1.8));
  assert.equal(result.words[1].originalStart, 3);
  assert.match(result.words[1].timingCorrectionReason, /long_single_character|outside_speech/);
});

test("三个以上近似等间隔散落的字符会作为一组修复", () => {
  const result = repairAlignedWordTimings([
    { text: "一", start: 10, end: 10.1 },
    { text: "二", start: 14, end: 14.1 },
    { text: "三", start: 18, end: 18.1 },
    { text: "四", start: 22, end: 22.1 }
  ], [{ start: 30, end: 32, speaker: "A" }], { start: 0, end: 40 });

  assert.equal(result.stats.timingAnomalyCount, 4);
  assert.ok(result.words.every((word) => word.timingCorrectionReason.includes("evenly_spaced_characters")));
  assert.ok(result.words.every((word) => word.start >= 30 && word.end <= 32));
});

test("短异常串只有单侧正文说话人时附着该侧", () => {
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:10", result: { transcript: "前然后呢" } }],
    words: [
      { text: "前", start: 0.1, end: 0.3 },
      { text: "然", start: 3, end: 4.2 },
      { text: "后", start: 5, end: 6.2 },
      { text: "呢", start: 7, end: 8.2 }
    ],
    diarization: {
      exclusiveSegments: [{ start: 0, end: 2, speaker: "A", label: "说话人 A" }],
      regularSegments: [{ start: 0, end: 2, speaker: "A", label: "说话人 A" }]
    }
  });
  assert.equal(segment.speakerTurns.length, 1);
  assert.equal(segment.speakerTurns[0].speaker, "A");
  assert.equal(segment.speakerTurns[0].text, "前然后呢");
});

test("短异常串两侧说话人冲突时合并为一条说话人未定", () => {
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:10", result: { transcript: "甲然后呢乙" } }],
    words: [
      { text: "甲", start: 0.1, end: 0.3 },
      { text: "然", start: 3, end: 4.2 },
      { text: "后", start: 5, end: 6.2 },
      { text: "呢", start: 7, end: 8.2 },
      { text: "乙", start: 9, end: 9.2 }
    ],
    diarization: {
      exclusiveSegments: [
        { start: 0, end: 1.5, speaker: "A", label: "说话人 A" },
        { start: 8.5, end: 10, speaker: "B", label: "说话人 B" }
      ],
      regularSegments: [
        { start: 0, end: 1.5, speaker: "A", label: "说话人 A" },
        { start: 8.5, end: 10, speaker: "B", label: "说话人 B" }
      ]
    }
  });
  const unknown = segment.speakerTurns.filter((turn) => !turn.speaker);
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].text, "然后呢");
  assert.equal(unknown[0].label, "说话人未定");
});

test("句尾不超过两个字错分时保守归回上一说话人", () => {
  const transcript = "我十点才下班。哦，那行吧。";
  const words = [..."我十点才下班哦那行吧"].map((text, index) => ({
    text,
    start: index * 0.2,
    end: (index + 1) * 0.2
  }));
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:04", result: { transcript } }],
    words,
    diarization: {
      exclusiveSegments: [
        { start: 0, end: 1.05, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 1.05, end: 4, speaker: "SPEAKER_01", label: "说话人 B" }
      ],
      regularSegments: [
        { start: 0, end: 1.05, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 1.05, end: 4, speaker: "SPEAKER_01", label: "说话人 B" }
      ]
    }
  });

  assert.deepEqual(segment.speakerTurns.map((turn) => turn.text), ["我十点才下班。", "哦，那行吧。"]);
  assert.equal(segment.speakerTurns[0].speakerCorrectionReason, "sentence_tail");
  assert.deepEqual(segment.speakerTurns[0].acousticSpeakerIds.sort(), ["SPEAKER_00", "SPEAKER_01"]);
});

test("句首一个字错分时只把该字归给下一说话人", () => {
  const transcript = "好的。可以继续。";
  const words = [..."好的可以继续"].map((text, index) => ({
    text,
    start: index * 0.2,
    end: (index + 1) * 0.2
  }));
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:03", result: { transcript } }],
    words,
    diarization: {
      exclusiveSegments: [
        { start: 0, end: 0.5, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 0.5, end: 3, speaker: "SPEAKER_01", label: "说话人 B" }
      ],
      regularSegments: [
        { start: 0, end: 0.5, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 0.5, end: 3, speaker: "SPEAKER_01", label: "说话人 B" }
      ]
    }
  });

  assert.deepEqual(segment.speakerTurns.map((turn) => turn.text), ["好的。", "可以继续。"]);
  assert.equal(segment.speakerTurns[1].speakerCorrectionReason, "sentence_head");
});

test("同一主说话人的局部重叠不拆正文并记录重叠区间", () => {
  const transcript = "大家先看这个方案。";
  const [segment] = buildAlignedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:03", result: { transcript } }],
    words: [{ text: "大家先看这个方案", start: 0.2, end: 2.2 }],
    diarization: {
      exclusiveSegments: [{ start: 0, end: 3, speaker: "SPEAKER_00", label: "说话人 A" }],
      regularSegments: [
        { start: 0, end: 3, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 0.7, end: 1.7, speaker: "SPEAKER_01", label: "说话人 B" }
      ]
    }
  });

  assert.equal(segment.speakerTurns.length, 1);
  assert.equal(segment.speakerTurns[0].text, transcript);
  assert.ok(segment.speakerTurns[0].overlapRanges.length > 0);
  assert.deepEqual(segment.speakerTurns[0].overlapSpeakerIds, ["SPEAKER_01"]);
});

test("打包版按 pyannote 时间轴生成完整说话人音频片段", () => {
  const [segment] = buildDiarizedSpeakerSegments({
    segments: [{ index: 0, timeRange: "00:00:00-00:00:06", result: { transcript: "原始正文" } }],
    diarization: {
      segments: [
        { start: 0, end: 3, speaker: "SPEAKER_00", label: "说话人 A" },
        { start: 3, end: 6, speaker: "SPEAKER_01", label: "说话人 B" }
      ]
    }
  });

  assert.equal(segment.speakerTurns.length, 2);
  assert.deepEqual(segment.speakerTurns.map((turn) => turn.speaker), ["SPEAKER_00", "SPEAKER_01"]);
  assert.deepEqual(segment.speakerTurns.map((turn) => turn.source), ["speaker_audio_pending", "speaker_audio_pending"]);
  assert.deepEqual(segment.speakerTurns.map((turn) => [turn.start, turn.end]), [[0, 3], [3, 6]]);
});

test("说话人小段限流失败时使用连续转写原文且不把错误写进正文", () => {
  const segment = fallbackFailedSpeakerTurns({
    index: 0,
    timeRange: "00:00:00-00:05:00",
    result: { transcript: "这是连续 ASR 保留下来的原始正文。" },
    speakerTurns: [
      { start: 0, end: 2, text: "", unresolved: true, error: "Rate limit exceeded" },
      { start: 2, end: 4, text: "已有小段文字", unresolved: false }
    ]
  });

  assert.equal(segment.speakerTurns.length, 1);
  assert.equal(segment.speakerTurns[0].source, "continuous_asr_fallback");
  assert.equal(segment.speakerTurns[0].text, "这是连续 ASR 保留下来的原始正文。");
  assert.doesNotMatch(segment.speakerTurns[0].text, /Rate limit exceeded/);
});

test("重叠说话无法拆分时保留为待确认，不伪造说话人", () => {
  const [turn] = parseOverlapFallback({ confidence: "low", transcript: "两个人同时说话" }, {
    start: 1,
    end: 2,
    overlap: true,
    speakers: [{ speaker: "SPEAKER_00" }, { speaker: "SPEAKER_01" }]
  });

  assert.equal(turn.text, "两个人同时说话");
  assert.equal(turn.source, "unresolved");
  assert.equal(turn.unresolved, true);
  assert.equal(turn.speaker, null);
});

test("OpenRouter Qwen 仍是默认正文模型", () => {
  assert.equal(appConfig.openRouter.defaultTranscriptionModel, "qwen/qwen3-asr-flash-2026-02-10");
});

test("多人对话整理默认使用 Qwen3.7 Plus", () => {
  assert.equal(appConfig.openRouter.defaultTranscriptPolishModel, "qwen/qwen3.7-plus");
});

test("断句和标点默认使用小模型", () => {
  assert.equal(appConfig.openRouter.defaultPunctuationModel, "qwen/qwen3.6-flash");
});

test("整理和纪要分别使用各自配置的模型", async () => {
  const adapter = new OpenRouterAdapter({
    apiKey: "test-key",
    baseUrl: "http://127.0.0.1:1",
    transcriptionModel: "asr-model",
    transcriptPolishModel: "polish-model",
    punctuationModel: "punctuation-model",
    minutesModel: "minutes-model",
    appUrl: "http://127.0.0.1"
  });
  const calls = [];
  adapter.chat = async (_body, model) => {
    calls.push(model);
    return { parsed: {} };
  };

  await adapter.labelSpeakerTurns({ prompt: "整理" });
  await adapter.organizeSpeakerDialogue({ prompt: "多人对话整理" });
  await adapter.punctuateTranscript({ prompt: "补标点" });
  await adapter.mergeSegments({ prompt: "纪要" });
  assert.deepEqual(calls, ["polish-model", "polish-model", "punctuation-model", "minutes-model"]);
});

test("pyannote 只在 Community-1 权限错误时触发旧模型兼容", () => {
  assert.equal(isCommunityModelAccessError(new Error("speaker-diarization-community-1 403 not in the authorized list")), true);
  assert.equal(isCommunityModelAccessError(new Error("Pipeline.from_pretrained() got an unexpected keyword argument 'token'")), false);
});

test("pyannote 3.1 regular 时间轴会生成不重叠的主说话人时间轴", () => {
  const exclusive = buildExclusiveSegments([
    { start: 0, end: 4, rawSpeaker: "A", speaker: "SPEAKER_00", label: "说话人 A" },
    { start: 3, end: 7, rawSpeaker: "B", speaker: "SPEAKER_01", label: "说话人 B" }
  ]);

  assert.equal(exclusive[0].start, 0);
  assert.equal(exclusive.at(-1).end, 7);
  assert.equal(exclusive.some((current, index) => index > 0 && current.start < exclusive[index - 1].end), false);
  assert.equal(new Set(exclusive.map((segment) => segment.speaker)).size, 2);
});

test("强制对齐和说话人校正模块已退出运行源码", async () => {
  for (const file of ["forcedAlignment.js", "speakerPipeline.js", "taskScheduler.js", "localModelManager.js", "providers/dashscope.js"]) {
    await assert.rejects(fs.access(path.join(projectRoot, "src", file)));
  }
});
