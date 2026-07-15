import test from "node:test";
import assert from "node:assert/strict";

import {
  applyDialogueOrganizationResults,
  buildDialogueOrganizationBatches,
  buildFallbackOrganizationResult,
  collectKnownSpeakers,
  mapWithConcurrency,
  retryTransientTask,
  snapshotSourceSpeakerTurns,
  updateOrganizedSpeakerTurn,
  validateDialogueOrganization
} from "../src/dialogueOrganizer.js";
import { dialogueOrganizationPrompt } from "../src/prompts.js";

test("同一会议的整理批次按配置并发且结果保持原顺序", async () => {
  const items = Array.from({ length: 12 }, (_, index) => index);
  let active = 0;
  let maximumActive = 0;
  const completionOrder = [];

  const results = await mapWithConcurrency(items, 3, async (value) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, (12 - value) % 4));
    completionOrder.push(value);
    active -= 1;
    return `batch-${value}`;
  });

  assert.equal(maximumActive, 3);
  assert.notDeepEqual(completionOrder, items);
  assert.deepEqual(results, items.map((value) => `batch-${value}`));
});

test("临时限流按Retry-After重试且不会超过重试上限", async () => {
  let attempts = 0;
  const delays = [];
  const result = await retryTransientTask(async () => {
    attempts += 1;
    if (attempts === 1) {
      const error = new Error("rate limited");
      error.status = 429;
      error.retryAfterMs = 1500;
      throw error;
    }
    if (attempts === 2) {
      const error = new Error("service unavailable");
      error.status = 503;
      throw error;
    }
    return "ok";
  }, {
    maxRetries: 3,
    randomFn: () => 0,
    sleepFn: async (delayMs) => { delays.push(delayMs); }
  });

  assert.equal(result, "ok");
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [1500, 2000]);
});

test("整理结果格式错误不做网络重试", async () => {
  let attempts = 0;
  await assert.rejects(() => retryTransientTask(async () => {
    attempts += 1;
    throw new Error("模型返回的内容不是有效 JSON。");
  }, {
    sleepFn: async () => {}
  }), /不是有效 JSON/);
  assert.equal(attempts, 1);
});

test("模型可以按原文连续片段拆行并修改已有说话人", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_01", "150、150、1627、1501。", 30, 31)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);
  const knownSpeakers = collectKnownSpeakers(segments, diarization());
  const result = validateDialogueOrganization({
    batch,
    knownSpeakers,
    parsed: {
      turns: [
        organized(batch, 0, "150、", "SPEAKER_01", "150", "high"),
        organized(batch, 0, "150、", "SPEAKER_00", "150", "high"),
        organized(batch, 0, "1627、", "SPEAKER_01", "1627", "high"),
        organized(batch, 0, "1501。", "SPEAKER_00", "1501。", "high")
      ]
    }
  });

  assert.deepEqual(result.turns.map((item) => item.speaker), ["SPEAKER_01", "SPEAKER_00", "SPEAKER_01", "SPEAKER_00"]);
  assert.equal(result.turns.map((item) => item.sourceText).join(""), "150、150、1627、1501。");
});

test("整理模型可以自由修改和重新组合数字", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_01", "150、150、1627、1501。", 30, 31)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);

  const result = validateDialogueOrganization({
    batch,
    knownSpeakers: collectKnownSpeakers(segments, diarization()),
    parsed: {
      turns: [{
        parts: [{ turnId: batch.targets[0].turnId, sourceText: batch.targets[0].text }],
        speaker: "SPEAKER_00",
        text: "1501627、1501。",
        confidence: "high"
      }]
    }
  });

  assert.equal(result.turns[0].text, "1501627、1501。");
});

test("整理稿可以删除无关语气词和相邻口吃重复", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_00", "嗯，我我看。哦。", 0, 2)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);
  const result = validateDialogueOrganization({
    batch,
    knownSpeakers: collectKnownSpeakers(segments, diarization()),
    parsed: {
      turns: [{
        parts: [{ turnId: batch.targets[0].turnId, sourceText: batch.targets[0].text }],
        speaker: "SPEAKER_00",
        text: "我看。",
        confidence: "high"
      }]
    }
  });

  assert.equal(result.turns[0].text, "我看。");
  assert.deepEqual(result.turns[0].organizationRemovedText, ["嗯", "我", "哦"]);
});

test("旧版多人整理提示词会自动换成允许重写的新版", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_00", "嗯，我我看。", 0, 2)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);
  const prompt = dialogueOrganizationPrompt({
    meetingTitle: "测试",
    outputLanguage: "zh-CN",
    batch,
    speakers: [{ id: "SPEAKER_00", label: "说话人 A" }],
    promptTemplate: "旧规则，不允许删除。目标：{{targetsJson}}"
  });

  assert.match(prompt, /DIALOGUE_ORGANIZATION_V7/);
  assert.match(prompt, /可以拆分、合并或调整原始 turn/);
  assert.match(prompt, /可以沿用、互换或新增匿名 speaker/);
  assert.match(prompt, /parts 用于记录大致来源，可以引用多个原始 turn，也可以为空/);
  assert.match(prompt, /可以补充模型认为有助于表达连贯的省略内容/);
  assert.match(prompt, /输出只包含整理后的对话/);
  assert.doesNotMatch(prompt, /旧规则/);
});

test("相邻短词重复可以保留一份", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_00", "好的好的，我们开始。", 0, 2)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);
  const result = validateDialogueOrganization({
    batch,
    knownSpeakers: collectKnownSpeakers(segments, diarization()),
    parsed: {
      turns: [{
        parts: [{ turnId: batch.targets[0].turnId, sourceText: batch.targets[0].text }],
        speaker: "SPEAKER_00",
        text: "好的，我们开始。",
        confidence: "high"
      }]
    }
  });

  assert.equal(result.turns[0].text, "好的，我们开始。");
  assert.deepEqual(result.turns[0].organizationRemovedText, ["好的"]);
});

test("整理稿可以删除普通正文且不被程序自动标记待确认", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_00", "我今天正常上班。", 0, 2)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);

  const result = validateDialogueOrganization({
    batch,
    knownSpeakers: collectKnownSpeakers(segments, diarization()),
    parsed: {
      turns: [{
        parts: [{ turnId: batch.targets[0].turnId, sourceText: batch.targets[0].text }],
        speaker: "SPEAKER_00",
        text: "我正常上班。",
        confidence: "high"
      }]
    }
  });

  assert.equal(result.turns[0].text, "我正常上班。");
  assert.equal(result.turns[0].organizationChangeType, "substantive");
  assert.equal(result.turns[0].reviewStatus, "organized");
});

test("整理稿可以把口语改成更通畅的表达且不受编辑比例限制", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_00", "我今天正常上班，下午去仓库盘点。", 0, 3)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);

  const result = validateDialogueOrganization({
    batch,
    knownSpeakers: collectKnownSpeakers(segments, diarization()),
    parsed: {
      turns: [{
        parts: [{ turnId: batch.targets[0].turnId, sourceText: batch.targets[0].text }],
        speaker: "SPEAKER_00",
        text: "我今天照常上班，下午再去仓库盘点库存。",
        confidence: "high"
      }]
    }
  });

  assert.equal(result.turns[0].reviewStatus, "organized");
  assert.equal(result.turns[0].organizationChangeType, "substantive");
});

test("整理模型返回大幅扩写内容时也直接接受", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_00", "今天上班。", 0, 2)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);

  const result = validateDialogueOrganization({
    batch,
    knownSpeakers: collectKnownSpeakers(segments, diarization()),
    parsed: {
      turns: [{
        parts: [{ turnId: batch.targets[0].turnId, sourceText: batch.targets[0].text }],
        speaker: "SPEAKER_00",
        text: "这是一段异常扩写内容。".repeat(30),
        confidence: "high"
      }]
    }
  });

  assert.equal(result.turns[0].text, "这是一段异常扩写内容。".repeat(30));
});

test("整理模型可以删除不同时间的复述内容", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_00", "好的。", 0, 1),
    turn("SPEAKER_01", "好的。", 1.2, 2.2)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);

  const result = validateDialogueOrganization({
    batch,
    knownSpeakers: collectKnownSpeakers(segments, diarization()),
    parsed: {
      turns: [organized(batch, 0, "好的。", "SPEAKER_00", "好的。", "high")],
      removedTurns: [{ turnId: batch.targets[1].turnId, reason: "overlap_duplicate" }]
    }
  });

  assert.deepEqual(result.removedTurnIds, [batch.targets[1].turnId]);
});

test("整理模型可以创建没有原始引用的新说话人内容", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_00", "原始内容。", 0, 2)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);
  const result = validateDialogueOrganization({
    batch,
    knownSpeakers: collectKnownSpeakers(segments, diarization()),
    parsed: {
      turns: [{
        speaker: "HOST",
        label: "主持人",
        text: "整理后的新内容。",
        confidence: "high"
      }]
    }
  });

  assert.equal(result.turns[0].speaker, "HOST");
  assert.equal(result.turns[0].label, "主持人");
  assert.equal(result.turns[0].sourceText, "");
  assert.equal(result.turns[0].unlinked, true);
});

test("整理模型没有任何可显示文字时仍回退原稿", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_00", "原始内容。", 0, 2)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);

  assert.throws(() => validateDialogueOrganization({
    batch,
    knownSpeakers: collectKnownSpeakers(segments, diarization()),
    parsed: { turns: [{ text: "" }] }
  }), /没有返回可显示的文字/);
});

test("时间重合且文字相同的重叠整行可以删除", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    { ...turn("SPEAKER_00", "收到。", 5, 6), overlap: true },
    { ...turn("SPEAKER_01", "收到。", 5.1, 6), overlap: true }
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);
  const result = validateDialogueOrganization({
    batch,
    knownSpeakers: collectKnownSpeakers(segments, diarization()),
    parsed: {
      turns: [organized(batch, 0, "收到。", "SPEAKER_00", "收到。", "high")],
      removedTurns: [{ turnId: batch.targets[1].turnId, reason: "overlap_duplicate" }]
    }
  });

  assert.deepEqual(result.removedTurnIds, [batch.targets[1].turnId]);
  const applied = applyDialogueOrganizationResults(segments, [result]);
  assert.equal(applied[0].speakerTurns.length, 1);
  assert.equal(applied[0].removedSpeakerTurns.length, 1);
});

test("批次失败时完整回退原始说话人行", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_00", "投奔我干嘛？", 48, 49),
    turn("SPEAKER_01", "去你那里玩呗。", 49, 52)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);
  const fallback = buildFallbackOrganizationResult(batch, new Error("模型错误"));
  const applied = applyDialogueOrganizationResults(segments, [fallback]);

  assert.deepEqual(applied[0].speakerTurns.map((item) => item.text), ["投奔我干嘛？", "去你那里玩呗。"]);
  assert.equal(applied[0].speakerTurns[0].organizationStatus, "fallback");
  assert.equal(applied[0].sourceSpeakerTurns[0].text, "投奔我干嘛？");
});

test("人工改派覆盖整理标签，重置后恢复整理结果", () => {
  const segments = snapshotSourceSpeakerTurns([segmentWithTurns([
    turn("SPEAKER_00", "测试。", 0, 1)
  ])]);
  const [batch] = buildDialogueOrganizationBatches(segments);
  const knownSpeakers = collectKnownSpeakers(segments, diarization());
  const result = validateDialogueOrganization({
    batch,
    knownSpeakers,
    parsed: { turns: [organized(batch, 0, "测试。", "SPEAKER_00", "测试。", "high")] }
  });
  const applied = applyDialogueOrganizationResults(segments, [result]);
  const turnId = applied[0].speakerTurns[0].turnId;

  updateOrganizedSpeakerTurn(applied, turnId, "assign", "SPEAKER_01", knownSpeakers);
  assert.equal(applied[0].speakerTurns[0].speaker, "SPEAKER_01");
  assert.equal(applied[0].speakerTurns[0].reviewStatus, "confirmed");
  updateOrganizedSpeakerTurn(applied, turnId, "reset", null, knownSpeakers);
  assert.equal(applied[0].speakerTurns[0].speaker, "SPEAKER_00");
  assert.equal(applied[0].speakerTurns[0].reviewStatus, "organized");
});

function segmentWithTurns(speakerTurns) {
  return {
    index: 0,
    timeRange: "00:00:00-00:01:00",
    result: { transcript: speakerTurns.map((item) => item.text).join("") },
    speakerTurns
  };
}

function turn(speaker, text, start, end) {
  return {
    speaker,
    label: speaker === "SPEAKER_00" ? "说话人 A" : "说话人 B",
    text,
    start,
    end,
    overlap: false,
    source: "speaker_audio_transcription"
  };
}

function diarization() {
  return {
    speakers: [
      { speaker: "SPEAKER_00", label: "说话人 A" },
      { speaker: "SPEAKER_01", label: "说话人 B" }
    ]
  };
}

function organized(batch, targetIndex, sourceText, speaker, text, confidence) {
  return {
    parts: [{ turnId: batch.targets[targetIndex].turnId, sourceText }],
    speaker,
    text,
    confidence,
    reviewStatus: confidence === "low" ? "pending" : "organized",
    reason: "context_dialogue"
  };
}
