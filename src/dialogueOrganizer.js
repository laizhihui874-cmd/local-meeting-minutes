const UNASSIGNED_SPEAKER = "UNASSIGNED";

export async function mapWithConcurrency(items, concurrency, mapper) {
  const source = Array.from(items || []);
  if (!source.length) return [];

  const limit = Math.min(source.length, Math.max(1, Math.floor(Number(concurrency) || 1)));
  const results = new Array(source.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= source.length) return;
      results[index] = await mapper(source[index], index);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

export async function retryTransientTask(task, {
  maxRetries = 3,
  sleepFn = sleep,
  randomFn = Math.random,
  onRetry = null
} = {}) {
  let retryCount = 0;

  while (true) {
    try {
      return await task(retryCount);
    } catch (error) {
      if (retryCount >= maxRetries || !isTransientError(error)) throw error;
      const retryAfterMs = Number(error?.retryAfterMs);
      const baseDelayMs = Number.isFinite(retryAfterMs) && retryAfterMs >= 0
        ? retryAfterMs
        : 1000 * (2 ** retryCount);
      const delayMs = Math.round(baseDelayMs + Math.max(0, Number(randomFn()) || 0) * 250);
      retryCount += 1;
      await onRetry?.({ error, retryCount, delayMs });
      await sleepFn(delayMs);
    }
  }
}

function isTransientError(error) {
  const status = Number(error?.status);
  if ([408, 429].includes(status) || status >= 500) return true;
  if (error instanceof TypeError) return true;
  return /fetch failed|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(String(error?.message || ""));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function snapshotSourceSpeakerTurns(segments = []) {
  return (segments || []).map((segment, segmentPosition) => {
    const segmentIndex = Number.isFinite(Number(segment.index)) ? Number(segment.index) : segmentPosition;
    const existing = Array.isArray(segment.sourceSpeakerTurns) && segment.sourceSpeakerTurns.length
      ? segment.sourceSpeakerTurns
      : segment.speakerTurns || [];
    const sourceSpeakerTurns = existing
      .map((turn, turnIndex) => normalizeSourceTurn(turn, segmentIndex, turnIndex))
      .filter((turn) => turn.text.trim());

    return {
      ...segment,
      sourceSpeakerTurns
    };
  });
}

export function buildDialogueOrganizationBatches(segments = [], {
  maxItems = 80,
  maxChars = 12000,
  contextTurns = 3
} = {}) {
  const batches = [];

  for (const segment of segments || []) {
    const source = segment.sourceSpeakerTurns || [];
    let start = 0;
    let batchIndex = 0;
    while (start < source.length) {
      let end = start;
      let chars = 0;
      while (end < source.length && end - start < maxItems) {
        const nextChars = source[end].text.length + 80;
        if (end > start && chars + nextChars > maxChars) break;
        chars += nextChars;
        end += 1;
      }

      const targets = source.slice(start, end);
      batches.push({
        batchId: `segment-${segment.index}-batch-${String(batchIndex).padStart(3, "0")}`,
        segmentIndex: segment.index,
        batchIndex,
        targets,
        contextBefore: source.slice(Math.max(0, start - contextTurns), start),
        contextAfter: source.slice(end, Math.min(source.length, end + contextTurns))
      });
      start = end;
      batchIndex += 1;
    }
  }

  return batches;
}

export function collectKnownSpeakers(segments = [], diarization = {}) {
  const speakers = new Map([[UNASSIGNED_SPEAKER, {
    speaker: null,
    label: "说话人未定"
  }]]);

  for (const item of diarization.speakers || []) {
    const speaker = String(item.speaker || "").trim();
    if (!speaker) continue;
    speakers.set(speaker, {
      speaker,
      label: String(item.label || speakerLabel(speaker)).trim()
    });
  }

  for (const segment of segments || []) {
    for (const turn of segment.sourceSpeakerTurns || segment.speakerTurns || []) {
      const speaker = String(turn.speaker || "").trim();
      if (!speaker) continue;
      if (!speakers.has(speaker)) {
        speakers.set(speaker, {
          speaker,
          label: String(turn.label || speakerLabel(speaker)).trim()
        });
      }
    }
  }

  return speakers;
}

export function validateDialogueOrganization({ batch, parsed = {}, knownSpeakers }) {
  const rows = Array.isArray(parsed.turns) ? parsed.turns : [];
  if (!rows.length) {
    throw new Error("整理模型没有返回 turns。");
  }

  const targetMap = new Map(batch.targets.map((turn, index) => [turn.turnId, { turn, index }]));
  const organizedTurns = [];
  const referencedTurnIds = new Set();

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] || {};
    const displayText = String(row.text || "").trim();
    if (!displayText) continue;

    let parts = Array.isArray(row.parts) ? row.parts : [];
    parts = parts.filter((part) => targetMap.has(String(part?.turnId || "").trim()));
    const speakerKey = String(row.speaker || "").trim() || UNASSIGNED_SPEAKER;

    const normalizedParts = [];
    for (const part of parts) {
      const turnId = String(part.turnId || "").trim();
      const source = targetMap.get(turnId);
      if (!source) continue;
      const requestedSourceText = String(part.sourceText || "");
      const sourceText = requestedSourceText.trim() && normalizeQuote(source.turn.text).includes(normalizeQuote(requestedSourceText))
        ? requestedSourceText
        : source.turn.text;
      referencedTurnIds.add(turnId);
      normalizedParts.push({ turnId, sourceText });
    }
    const sourceText = normalizedParts.map((part) => part.sourceText).join("");
    const cleanup = analyzeAllowedCleanup(sourceText, displayText);

    const sourceTurns = normalizedParts.map((part) => targetMap.get(part.turnId).turn);
    const inferredTurn = batch.targets[Math.min(rowIndex, Math.max(0, batch.targets.length - 1))];
    const timingTurns = sourceTurns.length ? sourceTurns : inferredTurn ? [inferredTurn] : [];
    const knownSpeaker = knownSpeakers?.get?.(speakerKey);
    const speaker = knownSpeaker || {
      speaker: speakerKey === UNASSIGNED_SPEAKER ? null : speakerKey,
      label: String(row.label || (speakerKey === UNASSIGNED_SPEAKER ? "说话人未定" : speakerLabel(speakerKey))).trim()
    };
    const confidence = normalizeConfidence(row.confidence);
    const requestedPending = String(row.reviewStatus || "").toLowerCase() === "pending";
    const pending = requestedPending;

    organizedTurns.push({
      turnId: `${batch.batchId}-organized-${String(rowIndex).padStart(3, "0")}`,
      start: Number.isFinite(Number(row.start)) ? Number(row.start) : minimum(timingTurns.map((turn) => turn.start)),
      end: Number.isFinite(Number(row.end)) ? Number(row.end) : maximum(timingTurns.map((turn) => turn.end)),
      speaker: speaker.speaker,
      label: speaker.label,
      text: displayText,
      sourceText,
      sourceParts: normalizedParts,
      sourceRefs: normalizedParts,
      unlinked: normalizedParts.length === 0,
      sourceSpeakers: sourceTurns.map((turn) => ({
        turnId: turn.turnId,
        speaker: turn.speaker || null,
        label: turn.label || "说话人未定"
      })),
      organizedSpeaker: speaker.speaker,
      organizedLabel: speaker.label,
      originalReviewStatus: pending ? "pending" : "organized",
      reviewStatus: pending ? "pending" : "organized",
      organizationReason: String(row.reason || "context_organization").trim(),
      organizationConfidence: confidence,
      organizationRemovedText: cleanup.removedText,
      organizationEditRatio: cleanup.editRatio,
      organizationChangeType: cleanup.changeType,
      organizationStatus: "accepted",
      speakerSource: "dialogue_organization",
      source: "dialogue_organization",
      unresolved: pending,
      overlap: timingTurns.some((turn) => Boolean(turn.overlap)),
      speakers: mergeSpeakerLists(timingTurns)
    });
  }

  if (!organizedTurns.length) {
    throw new Error("整理模型没有返回可显示的文字。");
  }

  const requestedRemovedTurnIds = normalizeRemovedTurnIds(parsed.removedTurns)
    .filter((turnId) => targetMap.has(turnId));
  const omittedTurnIds = batch.targets
    .map((turn) => turn.turnId)
    .filter((turnId) => !referencedTurnIds.has(turnId));
  const removedTurnIds = [...new Set([...requestedRemovedTurnIds, ...omittedTurnIds])]
    .filter((turnId) => !referencedTurnIds.has(turnId));

  return {
    batchId: batch.batchId,
    segmentIndex: batch.segmentIndex,
    batchIndex: batch.batchIndex,
    status: "accepted",
    turns: organizedTurns,
    removedTurnIds,
    pendingCount: organizedTurns.filter((turn) => turn.reviewStatus === "pending").length
  };
}

export function buildFallbackOrganizationResult(batch, error) {
  return {
    batchId: batch.batchId,
    segmentIndex: batch.segmentIndex,
    batchIndex: batch.batchIndex,
    status: "fallback",
    error: String(error?.message || error || "整理失败"),
    removedTurnIds: [],
    pendingCount: 0,
    turns: batch.targets.map((turn) => ({
      ...turn,
      sourceText: turn.text,
      sourceParts: [{ turnId: turn.turnId, sourceText: turn.text }],
      sourceSpeakers: [{ turnId: turn.turnId, speaker: turn.speaker || null, label: turn.label || "说话人未定" }],
      organizedSpeaker: turn.speaker || null,
      organizedLabel: turn.label || "说话人未定",
      originalReviewStatus: turn.unresolved ? "pending" : "source",
      reviewStatus: turn.unresolved ? "pending" : "source",
      organizationReason: "batch_fallback",
      organizationStatus: "fallback",
      organizationError: String(error?.message || error || "整理失败"),
      speakerSource: "source_transcript",
      source: "organization_fallback"
    }))
  };
}

export function applyDialogueOrganizationResults(segments = [], results = []) {
  const bySegment = new Map();
  for (const result of results) {
    const list = bySegment.get(result.segmentIndex) || [];
    list.push(result);
    bySegment.set(result.segmentIndex, list);
  }

  return segments.map((segment) => {
    const segmentResults = (bySegment.get(segment.index) || []).sort((a, b) => a.batchIndex - b.batchIndex);
    if (!segmentResults.length) return segment;
    return {
      ...segment,
      speakerTurns: segmentResults.flatMap((result) => result.turns),
      removedSpeakerTurns: segmentResults.flatMap((result) => (
        result.removedTurnIds || []
      )).map((turnId) => segment.sourceSpeakerTurns.find((turn) => turn.turnId === turnId)).filter(Boolean)
    };
  });
}

export function updateOrganizedSpeakerTurn(segments = [], turnId, action, speakerId, knownSpeakers) {
  for (const segment of segments || []) {
    const turn = (segment.speakerTurns || []).find((item) => item.turnId === turnId);
    if (!turn) continue;

    if (action === "assign") {
      const speaker = knownSpeakers.get(String(speakerId || ""));
      if (!speaker || !speaker.speaker) throw new Error("请选择已有说话人。");
      turn.manualSpeaker = speaker.speaker;
      turn.manualLabel = speaker.label;
      turn.speaker = speaker.speaker;
      turn.label = speaker.label;
      turn.reviewStatus = "confirmed";
      turn.unresolved = false;
      turn.speakerSource = "manual";
      return turn;
    }

    if (action === "confirm") {
      turn.reviewStatus = "confirmed";
      turn.unresolved = false;
      turn.speakerSource = turn.manualSpeaker ? "manual" : "manual_confirmation";
      return turn;
    }

    if (action === "reset") {
      delete turn.manualSpeaker;
      delete turn.manualLabel;
      turn.speaker = turn.organizedSpeaker ?? null;
      turn.label = turn.organizedLabel || "说话人未定";
      turn.reviewStatus = turn.originalReviewStatus || "organized";
      turn.unresolved = turn.reviewStatus === "pending";
      turn.speakerSource = turn.organizationStatus === "accepted" ? "dialogue_organization" : "source_transcript";
      return turn;
    }

    throw new Error("未知的说话人操作。");
  }

  throw new Error("找不到要修改的整理行。");
}

export function speakerOptionsForPrompt(knownSpeakers) {
  return [...knownSpeakers.entries()].map(([id, item]) => ({
    id,
    label: item.label
  }));
}

function normalizeSourceTurn(turn, segmentIndex, turnIndex) {
  const turnId = String(turn.turnId || `segment-${segmentIndex}-turn-${String(turnIndex).padStart(3, "0")}`);
  return {
    ...turn,
    turnId,
    speaker: turn.speaker || null,
    label: turn.label || "说话人未定",
    text: String(turn.text || ""),
    rawSpeaker: turn.rawSpeaker ?? turn.speaker ?? null,
    rawLabel: turn.rawLabel || turn.label || "说话人未定",
    source: turn.source || "source_transcript"
  };
}

function normalizeRemovedTurnIds(value) {
  const source = Array.isArray(value) ? value : [];
  return [...new Set(source.map((item) => String(item?.turnId || item || "").trim()).filter(Boolean))];
}

function normalizeQuote(value) {
  return String(value || "").normalize("NFKC").replace(/\s+/gu, "");
}

function normalizeContent(value) {
  return String(value || "").normalize("NFKC").replace(/[\p{P}\p{Z}\s]/gu, "");
}

function analyzeAllowedCleanup(source, output) {
  const sourceContent = normalizeContent(source);
  const outputContent = normalizeContent(output);
  const sourceLength = [...sourceContent].length;
  const outputLength = [...outputContent].length;

  if (!sourceLength || !outputLength) {
    return {
      valid: sourceLength === outputLength,
      removedText: [],
      editRatio: sourceLength === outputLength ? 0 : 1,
      substantiveChange: sourceLength !== outputLength,
      changeType: sourceLength === outputLength ? "punctuation" : "substantive"
    };
  }

  const editRatio = levenshteinDistance([...sourceContent], [...outputContent]) / Math.max(sourceLength, outputLength);
  const simpleCleanup = analyzeSimpleCleanup(sourceContent, outputContent);
  const contentChanged = sourceContent !== outputContent;
  const maximumReasonableLength = Math.max(sourceLength * 4, sourceLength + 100);
  const valid = outputLength <= maximumReasonableLength;

  return {
    valid,
    removedText: simpleCleanup.valid ? simpleCleanup.removedText : [],
    editRatio: Number(editRatio.toFixed(4)),
    substantiveChange: contentChanged && !simpleCleanup.valid,
    changeType: !contentChanged ? "punctuation" : simpleCleanup.valid ? "cleanup" : "substantive"
  };
}

function analyzeSimpleCleanup(source, output) {
  const sourceChars = [...normalizeContent(source)];
  const outputChars = [...normalizeContent(output)];
  const keptIndices = [];
  let sourceIndex = 0;

  for (const outputChar of outputChars) {
    while (sourceIndex < sourceChars.length && sourceChars[sourceIndex] !== outputChar) {
      sourceIndex += 1;
    }
    if (sourceIndex >= sourceChars.length) {
      return { valid: false, removedText: [] };
    }
    keptIndices.push(sourceIndex);
    sourceIndex += 1;
  }

  const kept = new Set(keptIndices);
  const removedRanges = [];
  let rangeStart = null;
  for (let index = 0; index <= sourceChars.length; index += 1) {
    const removed = index < sourceChars.length && !kept.has(index);
    if (removed && rangeStart === null) rangeStart = index;
    if (!removed && rangeStart !== null) {
      removedRanges.push({
        start: rangeStart,
        end: index,
        text: sourceChars.slice(rangeStart, index).join("")
      });
      rangeStart = null;
    }
  }

  for (const range of removedRanges) {
    if (isFillerText(range.text)) continue;
    if (isRepeatedCopyRemoval(sourceChars, range, kept)) continue;
    return { valid: false, removedText: removedRanges.map((item) => item.text) };
  }

  return {
    valid: true,
    removedText: removedRanges.map((range) => range.text)
  };
}

function levenshteinDistance(left, right) {
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);

  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    const current = [leftIndex];
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const substitutionCost = left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1;
      current[rightIndex] = Math.min(
        current[rightIndex - 1] + 1,
        previous[rightIndex] + 1,
        previous[rightIndex - 1] + substitutionCost
      );
    }
    previous = current;
  }

  return previous[right.length];
}

function isFillerText(value) {
  const fillerCharacters = new Set(["嗯", "啊", "呃", "额", "哦", "哎", "唉", "诶", "欸", "哼", "哈", "嘿", "呵"]);
  const chars = [...String(value || "")];
  return chars.length > 0 && chars.every((char) => fillerCharacters.has(char));
}

function isRepeatedCopyRemoval(sourceChars, range, kept) {
  const removed = sourceChars.slice(range.start, range.end).join("");
  const maxUnitLength = Math.min(6, removed.length);
  for (let unitLength = 1; unitLength <= maxUnitLength; unitLength += 1) {
    if (removed.length % unitLength !== 0) continue;
    const unit = removed.slice(0, unitLength);
    if (unit.repeat(removed.length / unitLength) !== removed) continue;

    const previousStart = range.start - unitLength;
    const previous = previousStart >= 0
      ? sourceChars.slice(previousStart, range.start).join("")
      : "";
    if (previous === unit && rangeIsKept(previousStart, range.start, kept)) return true;

    const nextEnd = range.end + unitLength;
    const next = nextEnd <= sourceChars.length
      ? sourceChars.slice(range.end, nextEnd).join("")
      : "";
    if (next === unit && rangeIsKept(range.end, nextEnd, kept)) return true;
  }
  return false;
}

function rangeIsKept(start, end, kept) {
  for (let index = start; index < end; index += 1) {
    if (!kept.has(index)) return false;
  }
  return true;
}

function normalizeConfidence(value) {
  const normalized = String(value || "medium").toLowerCase();
  return ["high", "medium", "low"].includes(normalized) ? normalized : "medium";
}

function mergeSpeakerLists(turns) {
  const bySpeaker = new Map();
  for (const turn of turns) {
    for (const item of turn.speakers || []) {
      const key = item.speaker || item.label;
      if (key && !bySpeaker.has(key)) bySpeaker.set(key, item);
    }
  }
  return [...bySpeaker.values()];
}

function minimum(values) {
  const numbers = values.map(Number).filter(Number.isFinite);
  return numbers.length ? Math.min(...numbers) : 0;
}

function maximum(values) {
  const numbers = values.map(Number).filter(Number.isFinite);
  return numbers.length ? Math.max(...numbers) : 0;
}

function speakerLabel(speaker) {
  const match = String(speaker || "").match(/SPEAKER_(\d+)/i);
  if (!match) return String(speaker || "说话人未定");
  const index = Number(match[1]);
  return index < 26 ? `说话人 ${String.fromCharCode(65 + index)}` : `说话人 ${index + 1}`;
}
