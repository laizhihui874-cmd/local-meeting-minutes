import test from "node:test";
import assert from "node:assert/strict";

import {
  applyPunctuationModelResult,
  buildPunctuationBatches,
  buildPunctuationRetryBatches,
  cleanAndMergeTranscriptSegments,
  cleanPunctuation,
  isPunctuationOnlyChange,
  stripEditablePunctuation
} from "../src/punctuationProcessor.js";

test("程序规则清理明显的连续标点", () => {
  assert.equal(cleanPunctuation("好的。，继续？，嗯。，结束！！"), "好的。继续？嗯。结束！");
  assert.equal(cleanPunctuation("价格是3.5，时间10:30。"), "价格是3.5，时间10:30。");
});

test("标点校验要求原文字、数字、字母和空格完全不变", () => {
  const input = stripEditablePunctuation("今天，讨论 API 3.5。don't 改字！");
  assert.equal(input, "今天讨论 API 3.5don't 改字");
  assert.equal(isPunctuationOnlyChange(input, "今天，讨论 API 3.5，don't 改字！"), true);
  assert.equal(isPunctuationOnlyChange(input, "今天，讨论新的 API 3.5，don't 改字！"), false);
  assert.equal(isPunctuationOnlyChange(input, "今天讨论API 3.5，don't 改字！"), false);
});

test("只合并相邻同说话人的单字或语气词", () => {
  const result = cleanAndMergeTranscriptSegments([{
    index: 0,
    result: { transcript: "" },
    speakerTurns: [
      { turnId: "a", speaker: "A", label: "说话人 A", start: 0, end: 1, text: "怎么完成这" },
      { turnId: "b", speaker: "A", label: "说话人 A", start: 1.1, end: 1.2, text: "个" },
      { turnId: "c", speaker: "B", label: "说话人 B", start: 1.3, end: 1.5, text: "嗯。，" },
      { turnId: "d", speaker: "B", label: "说话人 B", start: 1.6, end: 2.5, text: "可以继续" }
    ]
  }]);

  assert.equal(result.mergedFragments, 2);
  assert.deepEqual(result.segments[0].speakerTurns.map((turn) => [turn.speaker, turn.text]), [
    ["A", "怎么完成这个"],
    ["B", "嗯。可以继续"]
  ]);
});

test("小模型逐条校验，改字的结果回退且不调整说话人", () => {
  const segments = [{
    index: 0,
    result: { transcript: "" },
    speakerTurns: [
      { turnId: "a", speaker: "A", label: "说话人 A", text: "今天讨论方案" },
      { turnId: "b", speaker: "B", label: "说话人 B", text: "明天继续" }
    ]
  }];
  const [batch] = buildPunctuationBatches(segments);
  const applied = applyPunctuationModelResult(segments, batch, {
    items: [
      { id: "a", text: "今天，讨论方案。" },
      { id: "b", text: "后天继续。" }
    ]
  });

  assert.equal(applied.accepted, 1);
  assert.equal(applied.rejected, 1);
  assert.deepEqual(applied.rejectedItems.map((item) => item.id), ["b"]);
  assert.deepEqual(applied.segments[0].speakerTurns.map((turn) => [turn.speaker, turn.text]), [
    ["A", "今天，讨论方案。"],
    ["B", "明天继续"]
  ]);
});

test("标点首批最多32条1600字，失败条目每8条拆分重试", () => {
  const segments = [{
    index: 0,
    speakerTurns: Array.from({ length: 30 }, (_, index) => ({
      turnId: `turn-${index}`,
      speaker: "A",
      text: `第${index}条内容`
    }))
  }];
  const batches = buildPunctuationBatches(segments);
  assert.equal(batches.length, 1);
  assert.deepEqual(buildPunctuationRetryBatches(batches[0], { maxItems: 8 }).map((batch) => batch.length), [8, 8, 8, 6]);
});

test("四分钟边界同说话人内容在标点前拼成完整逻辑行", () => {
  const result = cleanAndMergeTranscriptSegments([
    {
      index: 0,
      result: { transcript: "那个是" },
      speakerTurns: [{ turnId: "left", speaker: "A", label: "说话人 A", start: 238, end: 239.8, text: "那个是", acousticSpeakerIds: ["A"] }]
    },
    {
      index: 1,
      result: { transcript: "一样的" },
      speakerTurns: [{ turnId: "right", speaker: "A", label: "说话人 A", start: 240, end: 241, text: "一样的", acousticSpeakerIds: ["A"] }]
    }
  ]);
  assert.equal(result.segments[0].speakerTurns[0].text, "那个是一样的");
  assert.deepEqual(result.segments[0].speakerTurns[0].sourceSegmentIndexes, [0, 1]);
  assert.deepEqual(result.segments[0].speakerTurns[0].mergedTurnIds, ["left", "right"]);
  assert.equal(result.segments[1].speakerTurns.length, 0);
});

test("跨块未定短片段只有一个候选说话人时先归属再拼接", () => {
  const result = cleanAndMergeTranscriptSegments([
    {
      index: 0,
      result: { transcript: "上次" },
      speakerTurns: [
        { turnId: "a", speaker: "A", label: "说话人 A", start: 238, end: 239, text: "上" },
        { turnId: "u", speaker: null, label: "说话人未定", unresolved: true, start: 239, end: 239.5, text: "次" }
      ]
    },
    {
      index: 1,
      result: { transcript: "上次继续" },
      speakerTurns: [{ turnId: "b", speaker: "A", label: "说话人 A", start: 240, end: 241, text: "上次继续" }]
    }
  ]);
  const turns = result.segments.flatMap((segment) => segment.speakerTurns);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].text, "上次上次继续");
  assert.equal(turns[0].speaker, "A");
});
