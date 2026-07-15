const SEPARATOR_PUNCTUATION = new Set(["，", "。", "！", "？", "；", "：", "、", ",", ".", "!", "?", ";", ":"]);
const EDITABLE_PUNCTUATION = new Set([
  ...SEPARATOR_PUNCTUATION,
  "…", "（", "）", "(", ")", "【", "】", "[", "]", "《", "》", "“", "”", "‘", "’", "\"", "'", "·"
]);
const FILLER_WORDS = new Set(["嗯", "呃", "额", "啊", "哦", "噢", "诶", "哎", "唉", "欸", "哈", "呵", "这个", "那个", "然后", "然后呢"]);

export function cleanPunctuation(text = "") {
  const source = String(text || "");
  let result = "";
  let run = "";

  const flush = () => {
    if (!run) return;
    result += choosePunctuation(run);
    run = "";
  };

  for (const character of source) {
    if (SEPARATOR_PUNCTUATION.has(character)) {
      run += character;
    } else {
      flush();
      result += character;
    }
  }
  flush();
  return result;
}

export function stripEditablePunctuation(text = "") {
  const characters = [...String(text || "")];
  return characters.filter((character, index) => {
    if (!EDITABLE_PUNCTUATION.has(character)) return true;
    const previous = characters[index - 1] || "";
    const next = characters[index + 1] || "";
    if ((character === "." || character === ":") && /\d/u.test(previous) && /\d/u.test(next)) return true;
    if ((character === "'" || character === "’") && /[A-Za-z]/u.test(previous) && /[A-Za-z]/u.test(next)) return true;
    return false;
  }).join("");
}

export function isPunctuationOnlyChange(input, output) {
  const source = String(input || "");
  const candidate = String(output || "");
  return Boolean(candidate) && stripEditablePunctuation(candidate) === source;
}

export function cleanAndMergeTranscriptSegments(segments = [], { maxGapSeconds = 2 } = {}) {
  let cleanedPunctuation = 0;
  let mergedFragments = 0;
  const preparedSegments = (segments || []).map((segment) => {
    const turns = (segment.speakerTurns || []).map((originalTurn) => {
      const originalText = String(originalTurn.text || "");
      const text = cleanPunctuation(originalText);
      if (text !== originalText) cleanedPunctuation += 1;
      return {
        ...originalTurn,
        text,
        sourceSegmentIndexes: [...new Set([...(originalTurn.sourceSegmentIndexes || []), segment.index])],
        mergedTurnIds: [...new Set(originalTurn.mergedTurnIds || [originalTurn.turnId].filter(Boolean))],
        originalAcousticLabels: [...new Set([...(originalTurn.originalAcousticLabels || []), originalTurn.rawLabel, originalTurn.label].filter(Boolean))]
      };
    });
    return {
      ...segment,
      speakerTurns: turns
    };
  });

  const sourceBody = stripEditablePunctuation(preparedSegments.map((segment) => String(segment.result?.transcript || "")).join(""))
    .replace(/\s+/gu, "");
  const flattened = preparedSegments.flatMap((segment) => segment.speakerTurns || []);
  assignShortUnresolvedFragments(flattened, sourceBody, maxGapSeconds);
  const stitched = [];
  for (const turn of flattened) {
    const previous = stitched.at(-1);
    const crossesSegment = previous && primarySegmentIndex(previous) !== primarySegmentIndex(turn);
    const canMerge = previous && (crossesSegment
      ? shouldMergeAcrossSegmentBoundary(previous, turn, maxGapSeconds)
      : shouldMergeFragment(previous, turn, maxGapSeconds));
    if (canMerge) {
      stitched[stitched.length - 1] = mergeTurns(previous, turn, { stripBoundaryPunctuation: crossesSegment });
      mergedFragments += 1;
    } else {
      stitched.push(turn);
    }
  }

  const turnsBySegment = new Map(preparedSegments.map((segment) => [segment.index, []]));
  for (const turn of stitched) {
    const index = primarySegmentIndex(turn);
    if (!turnsBySegment.has(index)) turnsBySegment.set(index, []);
    turnsBySegment.get(index).push(turn);
  }
  const nextSegments = preparedSegments.map((segment) => {
    const turns = turnsBySegment.get(segment.index) || [];
    return {
      ...segment,
      speakerTurns: turns,
      result: {
        ...(segment.result || {}),
        transcript: turns.length
          ? turns.map((turn) => String(turn.text || "")).filter(Boolean).join("\n")
          : ""
      }
    };
  });

  return { segments: nextSegments, cleanedPunctuation, mergedFragments };
}

export function buildPunctuationBatches(segments = [], { maxChars = 1600, maxItems = 32 } = {}) {
  const items = (segments || []).flatMap((segment) => (segment.speakerTurns || []).map((turn, turnIndex) => {
    const input = stripEditablePunctuation(String(turn.text || ""));
    return {
      id: String(turn.turnId || `segment-${segment.index}-punctuation-${turnIndex}`),
      segmentIndex: segment.index,
      turnIndex,
      input
    };
  })).filter((item) => item.input.trim());

  const batches = [];
  let current = [];
  let currentChars = 0;
  for (const item of items) {
    const itemChars = [...item.input].length;
    if (current.length && (current.length >= maxItems || currentChars + itemChars > maxChars)) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(item);
    currentChars += itemChars;
  }
  if (current.length) batches.push(current);
  return batches;
}

export function buildPunctuationRetryBatches(items = [], { maxItems = 8 } = {}) {
  const batches = [];
  for (let index = 0; index < items.length; index += maxItems) {
    batches.push(items.slice(index, index + maxItems));
  }
  return batches;
}

export function punctuationBatchCharacterCount(items = []) {
  return (items || []).reduce((total, item) => total + [...String(item.input || "")].length, 0);
}

export function punctuationPrompt(items = []) {
  return [
    "请为下面每段会议转写添加必要的逗号、句号、问号、感叹号、分号、冒号和引号，并判断合理的句子边界。",
    "只能添加标点：不得修改、增加、删除或移动任何原文字、数字、字母、空格和换行，不得调整说话人。",
    "每个 id 必须原样返回。只返回 JSON，不要解释。",
    '{"items":[{"id":"原 id","text":"只添加标点后的文字"}]}',
    `输入：${JSON.stringify(items.map((item) => ({ id: item.id, text: item.input })))}`
  ].join("\n");
}

export function applyPunctuationModelResult(segments = [], batch = [], parsed = {}) {
  const returned = new Map((Array.isArray(parsed?.items) ? parsed.items : []).map((item) => [String(item?.id || ""), String(item?.text || "")]));
  const accepted = new Map();
  const rejectedItems = [];
  for (const item of batch) {
    const output = returned.get(item.id) || "";
    if (isPunctuationOnlyChange(item.input, output)) accepted.set(item.id, cleanPunctuation(output));
    else rejectedItems.push(item);
  }

  const nextSegments = (segments || []).map((segment) => ({
    ...segment,
    speakerTurns: (segment.speakerTurns || []).map((turn, turnIndex) => {
      const id = String(turn.turnId || `segment-${segment.index}-punctuation-${turnIndex}`);
      return accepted.has(id)
        ? { ...turn, text: accepted.get(id), punctuationSource: "small_model" }
        : turn;
    })
  })).map((segment) => ({
    ...segment,
    result: {
      ...(segment.result || {}),
      transcript: segment.speakerTurns?.length
        ? segment.speakerTurns.map((turn) => String(turn.text || "")).filter(Boolean).join("\n")
        : String(segment.result?.transcript || "")
    }
  }));

  return {
    segments: nextSegments,
    accepted: accepted.size,
    rejected: rejectedItems.length,
    rejectedItems
  };
}

function choosePunctuation(run) {
  const categories = [
    ["？", "?"],
    ["！", "!"],
    ["。", "."],
    ["；", ";"],
    ["：", ":"],
    ["，", ","],
    ["、"]
  ];
  for (const category of categories) {
    for (const character of run) {
      if (category.includes(character)) return character;
    }
  }
  return run[0] || "";
}

function shouldMergeFragment(previous, current, maxGapSeconds) {
  if (!sameSpeaker(previous, current) || Boolean(previous.overlap) !== Boolean(current.overlap)) return false;
  if (speakerListKey(previous.overlapSpeakerIds) !== speakerListKey(current.overlapSpeakerIds)) return false;
  const gap = Number(current.start || 0) - Number(previous.end || 0);
  if (gap > maxGapSeconds) return false;
  return isFragment(previous.text) || isFragment(current.text);
}

function shouldMergeAcrossSegmentBoundary(previous, current, maxGapSeconds) {
  if (!sameSpeaker(previous, current)) return false;
  if (hasOverlapConflict(previous, current)) return false;
  const gap = Number(current.start || 0) - Number(previous.end || 0);
  return gap >= -0.25 && gap <= maxGapSeconds;
}

function hasOverlapConflict(previous, current) {
  if (Boolean(previous.overlap) !== Boolean(current.overlap)) return true;
  return speakerListKey(previous.overlapSpeakerIds) !== speakerListKey(current.overlapSpeakerIds);
}

function assignShortUnresolvedFragments(turns, sourceBody, maxGapSeconds) {
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    if (turn.speaker || !turn.unresolved || lexicalLength(turn.text) < 1 || lexicalLength(turn.text) > 3) continue;
    const previous = turns[index - 1];
    const next = turns[index + 1];
    const candidates = [
      previous && Number(turn.start || 0) - Number(previous.end || 0) <= maxGapSeconds ? previous : null,
      next && Number(next.start || 0) - Number(turn.end || 0) <= maxGapSeconds ? next : null
    ].filter((item) => item?.speaker && !item.overlap);
    const speakerIds = [...new Set(candidates.map((item) => item.speaker))];
    if (speakerIds.length !== 1 || !isContinuousInSource(previous, turn, next, sourceBody)) continue;
    const reference = candidates.find((item) => item.speaker === speakerIds[0]);
    turns[index] = {
      ...turn,
      speaker: reference.speaker,
      label: reference.label,
      speakers: [{ speaker: reference.speaker, label: reference.label }],
      unresolved: false,
      speakerCorrectionReason: turn.speakerCorrectionReason || "global_fragment_single_candidate"
    };
  }
}

function isContinuousInSource(previous, current, next, sourceBody) {
  const pieces = [previous, current, next].filter(Boolean).map((turn) => stripEditablePunctuation(String(turn.text || "")).replace(/\s+/gu, ""));
  const around = pieces.join("");
  if (around && sourceBody.includes(around)) return true;
  const withPrevious = pieces.slice(0, 2).join("");
  const withNext = pieces.slice(-2).join("");
  return Boolean((withPrevious && sourceBody.includes(withPrevious)) || (withNext && sourceBody.includes(withNext)));
}

function lexicalLength(text) {
  return [...stripEditablePunctuation(String(text || "")).replace(/\s+/gu, "")].length;
}

function primarySegmentIndex(turn) {
  return Number(turn.sourceSegmentIndexes?.[0] ?? 0);
}

function speakerListKey(value) {
  return (Array.isArray(value) ? value : []).map(String).sort().join("|");
}

function sameSpeaker(left, right) {
  const leftId = String(left.speaker || left.label || "");
  const rightId = String(right.speaker || right.label || "");
  return Boolean(leftId) && leftId === rightId;
}

function isFragment(text) {
  const lexical = stripEditablePunctuation(String(text || "")).replace(/\s+/gu, "");
  return [...lexical].length <= 1 || FILLER_WORDS.has(lexical);
}

function mergeTurns(previous, current, { stripBoundaryPunctuation = false } = {}) {
  const previousText = stripBoundaryPunctuation
    ? String(previous.text || "").replace(/[，。！？；：、,.!?;:\s]+$/gu, "")
    : String(previous.text || "");
  const currentText = stripBoundaryPunctuation
    ? String(current.text || "").replace(/^[，。！？；：、,.!?;:\s]+/gu, "")
    : String(current.text || "");
  return {
    ...previous,
    end: Math.max(Number(previous.end || 0), Number(current.end || 0)),
    text: `${previousText}${currentText}`,
    words: [...(previous.words || []), ...(current.words || [])],
    mergedTurnIds: [...new Set([...(previous.mergedTurnIds || [previous.turnId]), ...(current.mergedTurnIds || [current.turnId])].filter(Boolean))],
    sourceSegmentIndexes: [...new Set([...(previous.sourceSegmentIndexes || []), ...(current.sourceSegmentIndexes || [])])],
    originalAcousticLabels: [...new Set([...(previous.originalAcousticLabels || []), ...(current.originalAcousticLabels || []), previous.rawLabel, current.rawLabel].filter(Boolean))],
    acousticSpeakerIds: [...new Set([...(previous.acousticSpeakerIds || []), ...(current.acousticSpeakerIds || [])])],
    overlapRanges: [...(previous.overlapRanges || []), ...(current.overlapRanges || [])],
    speakerCorrectionReason: previous.speakerCorrectionReason || current.speakerCorrectionReason || null,
    speakerStabilized: Boolean(previous.speakerStabilized || current.speakerStabilized),
    estimated: Boolean(previous.estimated || current.estimated),
    punctuationSource: "program_rules"
  };
}
