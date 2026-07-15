import test from "node:test";
import assert from "node:assert/strict";
import { citationsFor, findRelevantTurns, normalizeContexts, promptForAssistant } from "../src/assistantStore.js";

const job = { id: "test", updatedAt: "2026-07-10T00:00:00Z", segments: [{ index: 0, timeRange: "00:00:00-00:01:00", speakerTurns: [{ turnId: "turn_1", start: 0, end: 12, speaker: "S1", text: "李明负责整理方案。" }, { turnId: "turn_2", start: 14, end: 28, speaker: "S2", text: "下周提交，时间待确认。" }], result: {} }], speakerAliases: { S1: "李明", S2: "张总" } };

test("助手上下文保存有效主题并限制未知主题", () => {
  const contexts = normalizeContexts([{ type: "topic", topicId: "topic_1" }, { type: "topic", topicId: "bad" }], [{ topicId: "topic_1", title: "方案", start: 0, end: 28, turnIds: ["turn_1", "turn_2"], speakerIds: ["S1", "S2"] }]);
  assert.equal(contexts.length, 1); assert.equal(contexts[0].turnCount, 2);
});

test("检索和引用只使用实际转写行", () => {
  const turns = findRelevantTurns(job, "谁负责方案？", [], []); const citations = citationsFor(turns);
  assert.ok(turns.some((turn) => turn.turnId === "turn_1")); assert.ok(citations.every((citation) => ["turn_1", "turn_2"].includes(citation.turnId)));
});

test("模型提示词只提供会议原文和有限历史", () => {
  const turns = findRelevantTurns(job, "负责人是谁？", [], []); const prompt = promptForAssistant("负责人是谁？", turns, [], [{ role: "user", content: "前一个问题" }]);
  assert.match(prompt, /只能依据/); assert.match(prompt, /turn_1/); assert.match(prompt, /负责人是谁/);
});
