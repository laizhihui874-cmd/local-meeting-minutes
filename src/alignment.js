export function buildAlignedSpeakerSegments({ segments = [], diarization = {}, words = [] }) {
  const rawExclusiveTimeline = Array.isArray(diarization.exclusiveSegments) && diarization.exclusiveSegments.length
    ? diarization.exclusiveSegments
    : Array.isArray(diarization.segments) ? diarization.segments : [];
  const regularTimeline = Array.isArray(diarization.regularSegments) && diarization.regularSegments.length
    ? diarization.regularSegments
    : Array.isArray(diarization.segments) ? diarization.segments : [];
  const exclusiveTimeline = stabilizeExclusiveTimeline(rawExclusiveTimeline);
  const overlapTimeline = buildSignificantOverlapTimeline(regularTimeline);
  const normalizedWords = normalizeAlignedWords(words);
  const speechTimeline = mergeSpeechIntervals([...exclusiveTimeline, ...regularTimeline]);

  return (segments || []).map((segment) => {
    const range = parseTimeRange(segment.timeRange);
    const segmentWords = wordsForRange(normalizedWords, range);
    const timingRepair = repairAlignedWordTimings(segmentWords, speechTimeline, range);
    const projection = projectTranscriptToTimeline({
      transcript: String(segment.result?.transcript || ""),
      words: timingRepair.words,
      range,
      speechTimeline,
      timingStats: timingRepair.stats
    });
    const timedItems = projection.items;
    const assigned = assignItemsToSpeakers(timedItems, exclusiveTimeline, overlapTimeline);
    const repairedGroupsResolved = resolveRepairedTimingGroups(assigned);
    const corrected = conservativelyCorrectSpeakerBoundaries(repairedGroupsResolved);
    const speakerTurns = groupAssignedItems(corrected, segment.index);
    const primarySegments = clipSpeakerTimeline(rawExclusiveTimeline, range);
    const regularSegments = clipSpeakerTimeline(regularTimeline, range);

    return {
      ...segment,
      alignmentQuality: projection.quality,
      speakers: [...new Set(primarySegments.map((item) => item.speaker).filter(Boolean))],
      speakerSegments: primarySegments,
      regularSpeakerSegments: regularSegments,
      speakerTurns: speakerTurns.length ? speakerTurns : fallbackAlignedTurn(segment, range),
      result: {
        ...(segment.result || {}),
        time_range: segment.timeRange
      }
    };
  });
}

export function buildDiarizedSpeakerSegments({
  segments = [],
  diarization = {},
  bufferSeconds = 0.35,
  mergeGapSeconds = 1.0,
  maxTurnSeconds = 45,
  minTurnSeconds = 0.5,
  minOverlapSeconds = 0.8
}) {
  const speakerTimeline = Array.isArray(diarization.segments) ? diarization.segments : [];

  return segments.map((segment) => {
    const range = parseTimeRange(segment.timeRange);
    const speakerSegments = speakerTimeline
      .filter((speakerSegment) => overlapSeconds(range, speakerSegment) > 0)
      .map((speakerSegment) => ({
        start: roundTimeMs(Math.max(range.start, Number(speakerSegment.start) || 0)),
        end: roundTimeMs(Math.min(range.end, Number(speakerSegment.end) || 0)),
        speaker: speakerSegment.speaker,
        label: speakerSegment.label
      }))
      .filter((speakerSegment) => speakerSegment.end - speakerSegment.start >= 0.05);

    const speakerTurns = buildSpeakerTurnsFromTimeline({
      range,
      speakerSegments,
      bufferSeconds,
      mergeGapSeconds,
      maxTurnSeconds,
      minTurnSeconds,
      minOverlapSeconds
    });

    return {
      ...segment,
      speakers: [...new Set(speakerSegments.map((item) => item.speaker).filter(Boolean))],
      speakerSegments,
      speakerTurns,
      result: {
        ...(segment.result || {}),
        time_range: segment.timeRange
      }
    };
  });
}

function normalizeAlignedWords(words) {
  return (Array.isArray(words) ? words : []).map((word) => {
    const text = String(word?.text ?? word?.word ?? "").trim();
    const start = Number(word?.start);
    const end = Number(word?.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
    return {
      text,
      start: roundTimeMs(start),
      end: roundTimeMs(Math.max(end, start + 0.01)),
      originalStart: Number.isFinite(Number(word.originalStart)) ? roundTimeMs(Number(word.originalStart)) : roundTimeMs(start),
      originalEnd: Number.isFinite(Number(word.originalEnd)) ? roundTimeMs(Number(word.originalEnd)) : roundTimeMs(end),
      estimated: Boolean(word.estimated),
      timingCorrectionReason: word.timingCorrectionReason || null,
      timingConfidence: word.timingConfidence || null,
      repairGroupId: word.repairGroupId || null
    };
  }).filter(Boolean).sort((a, b) => a.start - b.start);
}

export function repairAlignedWordTimings(words = [], speechSegments = [], range = null) {
  const source = normalizeAlignedWords(words);
  const speech = mergeSpeechIntervals(speechSegments);
  const reasons = source.map(() => new Set());
  const lexicalCounts = source.map((word) => [...word.text].filter(isLexicalCharacter).length);

  for (let index = 0; index < source.length; index += 1) {
    const word = source[index];
    const duration = word.originalEnd - word.originalStart;
    if (lexicalCounts[index] === 1 && duration > 0.8) reasons[index].add("long_single_character");
    if (distanceToSpeech(centerOf(word), speech) > 0.6) reasons[index].add("outside_speech");
    if (index > 0 && lexicalCounts[index] === 1 && lexicalCounts[index - 1] === 1) {
      const gap = word.originalStart - source[index - 1].originalEnd;
      if (gap > 1.2) {
        const previousAlreadyAnomalous = reasons[index - 1].size > 0;
        const currentAlreadyAnomalous = reasons[index].size > 0;
        if (previousAlreadyAnomalous || !currentAlreadyAnomalous) reasons[index - 1].add("adjacent_character_gap");
        if (currentAlreadyAnomalous || !previousAlreadyAnomalous) reasons[index].add("adjacent_character_gap");
      }
    }
  }
  markEvenlySpacedRuns(source, lexicalCounts, reasons);

  const groups = anomalyGroups(reasons);
  const output = source.map((word) => ({ ...word }));
  let repairedTimingCount = 0;
  let unrepairedTimingCount = 0;
  const reliableDurations = source.map((word, index) => reasons[index].size ? 0 : word.end - word.start)
    .filter((duration) => duration >= 0.02 && duration <= 0.8);
  const defaultDuration = Math.max(0.06, Math.min(0.35, median(reliableDurations) || 0.16));

  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const group = groups[groupIndex];
    const previous = group.start > 0 ? output[group.start - 1] : null;
    const next = group.end + 1 < output.length ? output[group.end + 1] : null;
    const groupRange = {
      start: previous ? previous.end : range?.start ?? output[group.start].originalStart - 2,
      end: next ? next.start : range?.end ?? output[group.end].originalEnd + 2
    };
    const candidates = clipSpeechIntervals(speech, groupRange);
    const repairGroupId = `timing-repair-${String(groupIndex + 1).padStart(4, "0")}`;
    const count = group.end - group.start + 1;
    const positions = distributeAcrossSpeech(candidates, count);

    for (let offset = 0; offset < count; offset += 1) {
      const index = group.start + offset;
      const reason = [...reasons[index]].sort().join("+");
      if (!Number.isFinite(positions[offset])) {
        output[index] = {
          ...output[index],
          timingCorrectionReason: reason,
          timingConfidence: "low",
          repairGroupId
        };
        unrepairedTimingCount += 1;
        continue;
      }
      const bounds = speechIntervalAt(positions[offset], candidates);
      const half = Math.min(defaultDuration / 2, Math.max(0.005, (bounds.end - bounds.start) / Math.max(2, count * 2)));
      const start = Math.max(bounds.start, positions[offset] - half);
      const end = Math.min(bounds.end, Math.max(start + 0.01, positions[offset] + half));
      output[index] = {
        ...output[index],
        start: roundTimeMs(start),
        end: roundTimeMs(Math.max(start + 0.01, end)),
        timingCorrectionReason: reason,
        timingConfidence: previous && next ? "high" : "medium",
        repairGroupId
      };
      repairedTimingCount += 1;
    }
  }

  enforceMonotonicTiming(output);
  return {
    words: output,
    stats: {
      speechCoverageRatio: speechCoverageRatio(output, speech),
      timingAnomalyCount: reasons.filter((reason) => reason.size > 0).length,
      repairedTimingCount,
      unrepairedTimingCount
    }
  };
}

function markEvenlySpacedRuns(words, lexicalCounts, reasons) {
  let start = 0;
  while (start < words.length - 2) {
    if (lexicalCounts[start] !== 1 || lexicalCounts[start + 1] !== 1) {
      start += 1;
      continue;
    }
    const firstGap = centerOf(words[start + 1]) - centerOf(words[start]);
    if (firstGap <= 1.2) {
      start += 1;
      continue;
    }
    let end = start + 1;
    const gaps = [firstGap];
    while (end + 1 < words.length && lexicalCounts[end + 1] === 1) {
      const gap = centerOf(words[end + 1]) - centerOf(words[end]);
      const typical = median(gaps);
      if (gap <= 1.2 || Math.abs(gap - typical) > Math.max(0.3, typical * 0.2)) break;
      gaps.push(gap);
      end += 1;
    }
    if (end - start + 1 >= 3) {
      for (let index = start; index <= end; index += 1) reasons[index].add("evenly_spaced_characters");
      start = end + 1;
    } else {
      start += 1;
    }
  }
}

function anomalyGroups(reasons) {
  const groups = [];
  let start = null;
  for (let index = 0; index <= reasons.length; index += 1) {
    if (index < reasons.length && reasons[index].size > 0) {
      if (start === null) start = index;
    } else if (start !== null) {
      groups.push({ start, end: index - 1 });
      start = null;
    }
  }
  return groups;
}

function distributeAcrossSpeech(intervals, count) {
  const total = intervals.reduce((sum, interval) => sum + interval.end - interval.start, 0);
  if (!intervals.length || total <= 0) return new Array(count).fill(null);
  return Array.from({ length: count }, (_, index) => {
    let target = ((index + 1) / (count + 1)) * total;
    for (const interval of intervals) {
      const duration = interval.end - interval.start;
      if (target <= duration) return interval.start + target;
      target -= duration;
    }
    return intervals.at(-1).end - 0.005;
  });
}

function speechIntervalAt(position, intervals) {
  return intervals.find((interval) => position >= interval.start && position <= interval.end) || intervals.at(-1) || { start: position, end: position + 0.01 };
}

function clipSpeechIntervals(intervals, range) {
  const start = Number(range.start);
  const end = Number(range.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  return intervals.map((interval) => ({
    start: Math.max(start, interval.start),
    end: Math.min(end, interval.end)
  })).filter((interval) => interval.end - interval.start >= 0.02);
}

function enforceMonotonicTiming(words) {
  let cursor = -Infinity;
  for (const word of words) {
    if (word.start < cursor) {
      const duration = Math.max(0.01, word.end - word.start);
      word.start = roundTimeMs(cursor);
      word.end = roundTimeMs(cursor + duration);
    }
    word.end = roundTimeMs(Math.max(word.start + 0.01, word.end));
    cursor = word.end;
  }
}

function mergeSpeechIntervals(segments = []) {
  const sorted = (segments || []).map((segment) => ({
    start: Number(segment.start),
    end: Number(segment.end)
  })).filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start)
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const merged = [];
  for (const segment of sorted) {
    const previous = merged.at(-1);
    if (previous && segment.start <= previous.end + 0.05) previous.end = Math.max(previous.end, segment.end);
    else merged.push({ ...segment });
  }
  return merged;
}

function distanceToSpeech(center, intervals) {
  let low = 0;
  let high = intervals.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const interval = intervals[middle];
    if (center < interval.start) high = middle - 1;
    else if (center > interval.end) low = middle + 1;
    else return 0;
  }
  const previous = intervals[high];
  const next = intervals[low];
  return Math.min(
    previous ? Math.max(0, center - previous.end) : Infinity,
    next ? Math.max(0, next.start - center) : Infinity
  );
}

function speechCoverageRatio(items, speech) {
  if (!items.length) return 0;
  let covered = 0;
  for (const item of items) {
    if (distanceToSpeech(centerOf(item), speech) === 0) covered += 1;
  }
  return covered / items.length;
}

function centerOf(item) {
  return (Number(item.start) + Number(item.end)) / 2;
}

function wordsForRange(words, range) {
  let low = 0;
  let high = words.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (words[middle].end <= range.start) low = middle + 1;
    else high = middle;
  }
  const result = [];
  for (let index = low; index < words.length && words[index].start < range.end; index += 1) {
    if (overlapSeconds(range, words[index]) > 0) result.push(words[index]);
  }
  return result;
}

function projectTranscriptToTimeline({ transcript, words, range, speechTimeline = [], timingStats = {} }) {
  const text = String(transcript || "").trim();
  const sourceCharacters = [...text];
  const sourceLexical = sourceCharacters.filter(isLexicalCharacter).map(normalizeCharacter);
  const targetUnits = buildTimedCharacterUnits(words);
  const targetCharacters = targetUnits.map((unit) => unit.character);
  const mapping = alignSourceCharacters(sourceLexical, targetCharacters);
  const exactMatches = mapping.sourceToTarget.filter(Number.isInteger).length;
  const exactMatchRatio = exactMatches / Math.max(sourceLexical.length, 1);
  const lowQuality = !sourceLexical.length || !targetUnits.length || mapping.errorRate > 0.35 || exactMatchRatio < 0.5;

  if (!text) {
    return {
      items: [],
      quality: alignmentQuality({
        mode: "empty",
        sourceCharacters: 0,
        timedCharacters: targetUnits.length,
        exactMatches: 0,
        interpolatedCharacters: 0,
        editDistance: mapping.editDistance,
        errorRate: mapping.errorRate,
        bodyPreserved: true,
        ...timingStats
      })
    };
  }

  if (lowQuality) {
    const items = estimateTranscriptItems(text, range);
    return {
      items,
      quality: alignmentQuality({
        mode: "estimated_sentence",
        sourceCharacters: sourceLexical.length,
        timedCharacters: targetUnits.length,
        exactMatches,
        interpolatedCharacters: sourceLexical.length - exactMatches,
        editDistance: mapping.editDistance,
        errorRate: mapping.errorRate,
        bodyPreserved: items.map((item) => item.text).join("") === text,
        ...timingStats
      })
    };
  }

  const defaultDuration = median(targetUnits.map((unit) => unit.end - unit.start).filter((value) => value > 0)) || 0.01;
  const timedLexical = sourceLexical.map((_character, sourceIndex) => {
    const targetIndex = mapping.sourceToTarget[sourceIndex];
    const exact = Number.isInteger(targetIndex);
    const position = exact ? targetIndex : interpolateTargetPosition(sourceIndex, mapping.sourceToTarget, targetUnits.length);
    const timing = timingAtTargetPosition(position, targetUnits, defaultDuration, range);
    return {
      ...timing,
      estimated: !exact,
      interpolated: !exact
    };
  });
  const items = attachSourceTextToTimedCharacters(sourceCharacters, timedLexical);

  return {
    items,
    quality: alignmentQuality({
      mode: "character_projection",
      sourceCharacters: sourceLexical.length,
      timedCharacters: targetUnits.length,
      exactMatches,
      interpolatedCharacters: sourceLexical.length - exactMatches,
      editDistance: mapping.editDistance,
      errorRate: mapping.errorRate,
      bodyPreserved: items.map((item) => item.text).join("") === text,
      speechCoverageRatio: speechCoverageRatio(targetUnits, speechTimeline),
      ...timingStats
    })
  };
}

function buildTimedCharacterUnits(words) {
  return (words || []).flatMap((word) => {
    const characters = [...String(word.text || "")].filter(isLexicalCharacter);
    if (!characters.length) return [];
    const start = Number(word.start) || 0;
    const end = Math.max(start + 0.01, Number(word.end) || start);
    const duration = end - start;
    return characters.map((character, index) => ({
      character: normalizeCharacter(character),
      start: roundTimeMs(start + (index / characters.length) * duration),
      end: roundTimeMs(start + ((index + 1) / characters.length) * duration),
      originalStart: Number.isFinite(Number(word.originalStart)) ? Number(word.originalStart) : start,
      originalEnd: Number.isFinite(Number(word.originalEnd)) ? Number(word.originalEnd) : end,
      timingCorrectionReason: word.timingCorrectionReason || null,
      timingConfidence: word.timingConfidence || null,
      repairGroupId: word.repairGroupId || null
    }));
  });
}

function interpolateTargetPosition(sourceIndex, sourceToTarget, targetLength) {
  let previousSource = sourceIndex - 1;
  while (previousSource >= 0 && !Number.isInteger(sourceToTarget[previousSource])) previousSource -= 1;
  let nextSource = sourceIndex + 1;
  while (nextSource < sourceToTarget.length && !Number.isInteger(sourceToTarget[nextSource])) nextSource += 1;

  let position;
  if (previousSource >= 0 && nextSource < sourceToTarget.length) {
    const ratio = (sourceIndex - previousSource) / (nextSource - previousSource);
    position = sourceToTarget[previousSource] + (sourceToTarget[nextSource] - sourceToTarget[previousSource]) * ratio;
  } else if (previousSource >= 0) {
    position = sourceToTarget[previousSource] + (sourceIndex - previousSource);
  } else if (nextSource < sourceToTarget.length) {
    position = sourceToTarget[nextSource] - (nextSource - sourceIndex);
  } else {
    position = targetLength > 1 ? (sourceIndex / Math.max(1, sourceToTarget.length - 1)) * (targetLength - 1) : 0;
  }
  return Math.max(0, Math.min(Math.max(0, targetLength - 1), position));
}

function timingAtTargetPosition(position, targetUnits, defaultDuration, range) {
  if (!targetUnits.length) {
    return { start: range.start, end: Math.max(range.start + 0.01, range.end) };
  }
  const leftIndex = Math.max(0, Math.min(targetUnits.length - 1, Math.floor(position)));
  const rightIndex = Math.max(0, Math.min(targetUnits.length - 1, Math.ceil(position)));
  const left = targetUnits[leftIndex];
  const right = targetUnits[rightIndex];
  const ratio = Math.max(0, Math.min(1, position - leftIndex));
  const leftCenter = (left.start + left.end) / 2;
  const rightCenter = (right.start + right.end) / 2;
  const center = leftCenter + (rightCenter - leftCenter) * ratio;
  const duration = Math.max(0.001, Math.min(0.5, defaultDuration));
  const start = Math.max(range.start, center - duration / 2);
  const end = Math.min(range.end, Math.max(start + 0.001, center + duration / 2));
  const exactUnit = Number.isInteger(position) ? targetUnits[position] : null;
  return {
    start: roundTimeMs(start),
    end: roundTimeMs(Math.max(start + 0.001, end)),
    originalStart: exactUnit?.originalStart,
    originalEnd: exactUnit?.originalEnd,
    timingCorrectionReason: exactUnit?.timingCorrectionReason || null,
    timingConfidence: exactUnit?.timingConfidence || null,
    repairGroupId: exactUnit?.repairGroupId || null
  };
}

function attachSourceTextToTimedCharacters(sourceCharacters, timedLexical) {
  const items = [];
  let pending = "";
  let lexicalIndex = 0;
  for (const character of sourceCharacters) {
    if (!isLexicalCharacter(character)) {
      pending += character;
      continue;
    }
    const timing = timedLexical[lexicalIndex] || timedLexical.at(-1) || { start: 0, end: 0.01, estimated: true, interpolated: true };
    if (items.length) items.at(-1).text += pending;
    const text = items.length ? character : `${pending}${character}`;
    pending = "";
    items.push({ ...timing, text });
    lexicalIndex += 1;
  }
  if (items.length) {
    items.at(-1).text += pending;
  } else if (pending) {
    items.push({ text: pending, start: 0, end: 0.01, estimated: true, interpolated: true });
  }
  return items;
}

function alignmentQuality({
  mode,
  sourceCharacters,
  timedCharacters,
  exactMatches,
  interpolatedCharacters,
  editDistance,
  errorRate,
  bodyPreserved,
  speechCoverageRatio = 0,
  timingAnomalyCount = 0,
  repairedTimingCount = 0,
  unrepairedTimingCount = 0
}) {
  return {
    mode,
    sourceCharacterCount: Number(sourceCharacters || 0),
    timedCharacterCount: Number(timedCharacters || 0),
    exactMatchCount: Number(exactMatches || 0),
    interpolatedCharacterCount: Number(interpolatedCharacters || 0),
    editDistance: Number(editDistance || 0),
    errorRate: roundTimeMs(errorRate || 0),
    bodyPreserved: Boolean(bodyPreserved),
    speechCoverageRatio: roundTimeMs(speechCoverageRatio || 0),
    timingAnomalyCount: Number(timingAnomalyCount || 0),
    repairedTimingCount: Number(repairedTimingCount || 0),
    unrepairedTimingCount: Number(unrepairedTimingCount || 0)
  };
}

function alignSourceCharacters(source, target) {
  const rows = Array.from({ length: source.length + 1 }, () => new Uint16Array(target.length + 1));
  for (let sourceIndex = 0; sourceIndex <= source.length; sourceIndex += 1) rows[sourceIndex][0] = sourceIndex;
  for (let targetIndex = 0; targetIndex <= target.length; targetIndex += 1) rows[0][targetIndex] = targetIndex;
  for (let sourceIndex = 1; sourceIndex <= source.length; sourceIndex += 1) {
    for (let targetIndex = 1; targetIndex <= target.length; targetIndex += 1) {
      const substitution = rows[sourceIndex - 1][targetIndex - 1] + (source[sourceIndex - 1] === target[targetIndex - 1] ? 0 : 1);
      rows[sourceIndex][targetIndex] = Math.min(
        substitution,
        rows[sourceIndex - 1][targetIndex] + 1,
        rows[sourceIndex][targetIndex - 1] + 1
      );
    }
  }

  const sourceToTarget = new Array(source.length).fill(null);
  let sourceIndex = source.length;
  let targetIndex = target.length;
  while (sourceIndex > 0 || targetIndex > 0) {
    if (sourceIndex > 0 && targetIndex > 0) {
      const substitutionCost = source[sourceIndex - 1] === target[targetIndex - 1] ? 0 : 1;
      if (rows[sourceIndex][targetIndex] === rows[sourceIndex - 1][targetIndex - 1] + substitutionCost) {
        if (substitutionCost === 0) sourceToTarget[sourceIndex - 1] = targetIndex - 1;
        sourceIndex -= 1;
        targetIndex -= 1;
        continue;
      }
    }
    if (sourceIndex > 0 && rows[sourceIndex][targetIndex] === rows[sourceIndex - 1][targetIndex] + 1) {
      sourceIndex -= 1;
    } else {
      targetIndex -= 1;
    }
  }
  return {
    sourceToTarget,
    editDistance: rows[source.length][target.length],
    errorRate: rows[source.length][target.length] / Math.max(source.length, target.length, 1)
  };
}

function isLexicalCharacter(character) {
  return !/[\s\p{P}\p{S}]/u.test(character);
}

function normalizeCharacter(character) {
  return String(character || "").normalize("NFKC").toLowerCase();
}

function estimateTranscriptItems(transcript, range) {
  const sentences = splitTranscriptSentences(String(transcript || "").trim());
  const totalWeight = sentences.reduce((sum, text) => sum + [...text].length, 0) || 1;
  const duration = Math.max(0.1, range.end - range.start);
  let consumed = 0;
  return sentences.map((text) => {
    const start = range.start + (consumed / totalWeight) * duration;
    consumed += [...text].length;
    const end = range.start + (consumed / totalWeight) * duration;
    return {
      text,
      start: roundTimeMs(start),
      end: roundTimeMs(Math.max(start + 0.01, end)),
      estimated: true
    };
  }).filter((item) => item.text);
}

function splitTranscriptSentences(text) {
  const characters = [...String(text || "")];
  const sentences = [];
  let current = "";
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index];
    current += character;
    if (/\n/u.test(character)) {
      sentences.push(current);
      current = "";
      continue;
    }
    if (!/[。！？!?；;]/u.test(character)) continue;
    while (index + 1 < characters.length && /[\s”’」』）】》〉]/u.test(characters[index + 1])) {
      index += 1;
      current += characters[index];
    }
    sentences.push(current);
    current = "";
  }
  if (current) sentences.push(current);
  return sentences;
}

function assignSpeakerToItem(item, exclusiveTimeline, overlapTimeline) {
  const primary = bestSpeakerForRange(item, exclusiveTimeline);
  const activeOverlaps = (overlapTimeline || []).filter((overlap) => {
    const intersection = overlapSeconds(item, overlap);
    const itemDuration = Math.max(0.01, item.end - item.start);
    return overlap.speakers.includes(primary?.speaker) && intersection >= Math.min(0.08, itemDuration * 0.35);
  });
  const overlapSpeakers = uniqueSpeakers(activeOverlaps.flatMap((overlap) => overlap.items))
    .filter((speaker) => speaker.speaker && speaker.speaker !== primary?.speaker);
  const primarySpeaker = primary ? [{ speaker: primary.speaker, label: primary.label }] : [];
  const overlapRanges = activeOverlaps.map((overlap) => ({
    start: roundTimeMs(Math.max(item.start, overlap.start)),
    end: roundTimeMs(Math.min(item.end, overlap.end)),
    speakers: overlap.items.map((speaker) => speaker.speaker).filter(Boolean)
  })).filter((overlap) => overlap.end > overlap.start);
  return {
    ...item,
    speaker: primary?.speaker || null,
    label: primary?.label || "说话人未定",
    acousticSpeaker: primary?.acousticSpeaker || primary?.speaker || null,
    acousticLabel: primary?.acousticLabel || primary?.label || null,
    speakerRangeStart: Number.isFinite(Number(primary?.start)) ? Number(primary.start) : null,
    speakerRangeEnd: Number.isFinite(Number(primary?.end)) ? Number(primary.end) : null,
    speakerStabilized: Boolean(primary?.speakerStabilized),
    speakers: uniqueSpeakers([...primarySpeaker, ...overlapSpeakers]),
    overlapSpeakerIds: overlapSpeakers.map((speaker) => speaker.speaker),
    overlapRanges,
    overlap: overlapSpeakers.length > 0
  };
}

function assignItemsToSpeakers(items, exclusiveTimeline, overlapTimeline) {
  const primaryCursor = { index: 0 };
  const overlapCursor = { index: 0 };
  return (items || []).map((item) => {
    const primary = bestSpeakerForRangeIndexed(item, exclusiveTimeline, primaryCursor);
    const activeOverlaps = overlappingRangesIndexed(item, overlapTimeline, overlapCursor).filter((overlap) => {
      const intersection = overlapSeconds(item, overlap);
      const itemDuration = Math.max(0.01, item.end - item.start);
      return overlap.speakers.includes(primary?.speaker) && intersection >= Math.min(0.08, itemDuration * 0.35);
    });
    const overlapSpeakers = uniqueSpeakers(activeOverlaps.flatMap((overlap) => overlap.items))
      .filter((speaker) => speaker.speaker && speaker.speaker !== primary?.speaker);
    const primarySpeaker = primary ? [{ speaker: primary.speaker, label: primary.label }] : [];
    return {
      ...item,
      speaker: primary?.speaker || null,
      label: primary?.label || "说话人未定",
      acousticSpeaker: primary?.acousticSpeaker || primary?.speaker || null,
      acousticLabel: primary?.acousticLabel || primary?.label || null,
      speakerRangeStart: Number.isFinite(Number(primary?.start)) ? Number(primary.start) : null,
      speakerRangeEnd: Number.isFinite(Number(primary?.end)) ? Number(primary.end) : null,
      speakerStabilized: Boolean(primary?.speakerStabilized),
      speakers: uniqueSpeakers([...primarySpeaker, ...overlapSpeakers]),
      overlapSpeakerIds: overlapSpeakers.map((speaker) => speaker.speaker),
      overlapRanges: activeOverlaps.map((overlap) => ({
        start: roundTimeMs(Math.max(item.start, overlap.start)),
        end: roundTimeMs(Math.min(item.end, overlap.end)),
        speakers: overlap.items.map((speaker) => speaker.speaker).filter(Boolean)
      })).filter((overlap) => overlap.end > overlap.start),
      overlap: overlapSpeakers.length > 0
    };
  });
}

function bestSpeakerForRangeIndexed(item, timeline, cursor) {
  while (cursor.index < timeline.length && Number(timeline[cursor.index].end) <= item.start) cursor.index += 1;
  let best = null;
  let bestOverlap = 0;
  for (let index = Math.max(0, cursor.index - 1); index < timeline.length; index += 1) {
    const segment = timeline[index];
    if (Number(segment.start) >= item.end && bestOverlap > 0) break;
    if (Number(segment.start) > item.end + 0.6) break;
    const overlap = overlapSeconds(item, segment);
    if (overlap > bestOverlap) {
      best = segment;
      bestOverlap = overlap;
    }
  }
  if (best) return best;
  const center = centerOf(item);
  const nearby = [timeline[cursor.index - 1], timeline[cursor.index]].filter(Boolean);
  let nearest = null;
  let distance = Infinity;
  for (const segment of nearby) {
    const current = center < segment.start ? segment.start - center : center > segment.end ? center - segment.end : 0;
    if (current < distance) { nearest = segment; distance = current; }
  }
  return distance <= 0.6 ? nearest : null;
}

function overlappingRangesIndexed(item, timeline, cursor) {
  while (cursor.index < timeline.length && Number(timeline[cursor.index].end) <= item.start) cursor.index += 1;
  const matches = [];
  for (let index = cursor.index; index < timeline.length; index += 1) {
    if (Number(timeline[index].start) >= item.end) break;
    if (overlapSeconds(item, timeline[index]) > 0) matches.push(timeline[index]);
  }
  return matches;
}

function resolveRepairedTimingGroups(items) {
  const output = (items || []).map((item) => ({ ...item }));
  let index = 0;
  while (index < output.length) {
    const groupId = output[index].repairGroupId;
    if (!groupId) { index += 1; continue; }
    let end = index;
    while (end + 1 < output.length && output[end + 1].repairGroupId === groupId) end += 1;
    const leftItem = output[index - 1];
    const rightItem = output[end + 1];
    const left = leftItem?.speaker || null;
    const right = rightItem?.speaker || null;
    if (left && right && left !== right) {
      const leftGap = Math.max(0, Number(output[index].start) - Number(leftItem.end));
      const rightGap = Math.max(0, Number(rightItem.start) - Number(output[end].end));
      const onlyLeftContinuous = (leftGap <= 0.5 && rightGap > 0.5) || (leftGap <= 1.2 && leftGap + 0.4 < rightGap);
      const onlyRightContinuous = (rightGap <= 0.5 && leftGap > 0.5) || (rightGap <= 1.2 && rightGap + 0.4 < leftGap);
      if (onlyLeftContinuous || onlyRightContinuous) {
        const reference = onlyLeftContinuous ? leftItem : rightItem;
        for (let cursor = index; cursor <= end; cursor += 1) {
          output[cursor] = reassignSpeaker(output[cursor], reference, "timing_single_side");
        }
        index = end + 1;
        continue;
      }
      const boundaryOffset = output.slice(index, end + 1).findIndex((item) => containsSentenceBoundary(item.text));
      if (boundaryOffset >= 0) {
        const boundaryIndex = index + boundaryOffset;
        for (let cursor = index; cursor <= boundaryIndex; cursor += 1) {
          output[cursor] = reassignSpeaker(output[cursor], leftItem, "timing_sentence_split");
        }
        for (let cursor = boundaryIndex + 1; cursor <= end; cursor += 1) {
          output[cursor] = reassignSpeaker(output[cursor], rightItem, "timing_sentence_split");
        }
        index = end + 1;
        continue;
      }
    }
    const target = left && right && left !== right ? null : left || right || undefined;
    if (target !== undefined) {
      const reference = target ? [output[index - 1], output[end + 1]].find((item) => item?.speaker === target) : null;
      for (let cursor = index; cursor <= end; cursor += 1) {
        if (!target) {
          output[cursor] = {
            ...output[cursor],
            speaker: null,
            label: "说话人未定",
            speakers: [],
            overlap: false,
            overlapSpeakerIds: [],
            overlapRanges: [],
            speakerCorrectionReason: "timing_conflict"
          };
        } else {
          output[cursor] = reassignSpeaker(output[cursor], reference, "timing_single_side");
        }
      }
    }
    index = end + 1;
  }
  return output;
}

function conservativelyCorrectSpeakerBoundaries(items, {
  maxCharacters = 2,
  maxBoundarySeconds = 1.2,
  maxSilenceSeconds = 0.8
} = {}) {
  const corrected = (items || []).map((item) => ({
    ...item,
    speakers: Array.isArray(item.speakers) ? item.speakers.map((speaker) => ({ ...speaker })) : [],
    overlapRanges: Array.isArray(item.overlapRanges) ? item.overlapRanges.map((range) => ({ ...range })) : []
  }));

  for (let index = 1; index < corrected.length; index += 1) {
    correctSentenceTail(corrected, index, { maxCharacters, maxBoundarySeconds, maxSilenceSeconds });
  }
  for (let index = 1; index < corrected.length; index += 1) {
    correctSentenceHead(corrected, index, { maxCharacters, maxBoundarySeconds, maxSilenceSeconds });
  }
  return corrected;
}

function correctSentenceTail(items, index, { maxCharacters, maxBoundarySeconds, maxSilenceSeconds }) {
  const previous = items[index - 1];
  const current = items[index];
  if (!isCorrectableTransition(previous, current, maxSilenceSeconds)) return false;

  let boundaryIndex = -1;
  let characterCount = 0;
  for (let cursor = index; cursor < items.length; cursor += 1) {
    const item = items[cursor];
    if (item.speaker !== current.speaker || item.overlap) return false;
    characterCount += lexicalCharacterCount(item.text);
    if (characterCount > maxCharacters) return false;
    if (containsSentenceBoundary(item.text)) {
      boundaryIndex = cursor;
      break;
    }
  }
  if (boundaryIndex < index || characterCount < 1) return false;
  if (items[boundaryIndex].end - current.start > maxBoundarySeconds) return false;
  const continuationIndex = findNextLexicalItem(items, boundaryIndex + 1);
  if (continuationIndex < 0 || items[continuationIndex].speaker !== current.speaker) return false;
  if (items[continuationIndex].start - items[boundaryIndex].end > maxBoundarySeconds) return false;

  for (let cursor = index; cursor <= boundaryIndex; cursor += 1) {
    items[cursor] = reassignSpeaker(items[cursor], previous, "sentence_tail");
  }
  return true;
}

function correctSentenceHead(items, index, { maxCharacters, maxBoundarySeconds, maxSilenceSeconds }) {
  const previous = items[index - 1];
  const current = items[index];
  if (!isCorrectableTransition(previous, current, maxSilenceSeconds)) return false;

  let previousBoundary = -1;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (containsSentenceBoundary(items[cursor].text)) {
      previousBoundary = cursor;
      break;
    }
  }
  if (previousBoundary < 0 || previousBoundary >= index - 1) return false;
  const headStart = previousBoundary + 1;
  const headItems = items.slice(headStart, index);
  const characterCount = headItems.reduce((total, item) => total + lexicalCharacterCount(item.text), 0);
  if (characterCount < 1 || characterCount > maxCharacters) return false;
  if (headItems.some((item) => item.speaker !== previous.speaker || item.overlap || containsSentenceBoundary(item.text))) return false;
  if (current.start - headItems[0].start > maxBoundarySeconds) return false;
  const nextIndex = findNextLexicalItem(items, index + 1);
  if (nextIndex >= 0 && items[nextIndex].speaker !== current.speaker) return false;

  for (let cursor = headStart; cursor < index; cursor += 1) {
    items[cursor] = reassignSpeaker(items[cursor], current, "sentence_head");
  }
  return true;
}

function isCorrectableTransition(previous, current, maxSilenceSeconds) {
  if (!previous?.speaker || !current?.speaker || previous.speaker === current.speaker) return false;
  if (previous.overlap || current.overlap) return false;
  const hasAcousticBounds = previous.speakerRangeEnd !== null && previous.speakerRangeEnd !== undefined &&
    current.speakerRangeStart !== null && current.speakerRangeStart !== undefined;
  const acousticGap = Number(current.speakerRangeStart) - Number(previous.speakerRangeEnd);
  const textGap = Number(current.start || 0) - Number(previous.end || 0);
  const gap = hasAcousticBounds && Number.isFinite(acousticGap) ? acousticGap : textGap;
  return gap <= maxSilenceSeconds;
}

function reassignSpeaker(item, target, reason) {
  const secondary = (item.speakers || []).filter((speaker) => item.overlapSpeakerIds?.includes(speaker.speaker));
  return {
    ...item,
    speaker: target.speaker,
    label: target.label,
    speakers: uniqueSpeakers([{ speaker: target.speaker, label: target.label }, ...secondary]),
    speakerCorrectionReason: reason
  };
}

function findNextLexicalItem(items, startIndex) {
  for (let index = startIndex; index < items.length; index += 1) {
    if (lexicalCharacterCount(items[index].text) > 0) return index;
  }
  return -1;
}

function lexicalCharacterCount(text) {
  return [...String(text || "")].filter(isLexicalCharacter).length;
}

function containsSentenceBoundary(text) {
  return /[。！？!?；;\n]/u.test(String(text || ""));
}

function stabilizeExclusiveTimeline(timeline, {
  maxFragmentSeconds = 0.5,
  maxNeighborGapSeconds = 0.25
} = {}) {
  const source = (timeline || []).map((segment) => ({
    ...segment,
    start: Number(segment.start) || 0,
    end: Number(segment.end) || 0,
    acousticSpeaker: segment.speaker || null,
    acousticLabel: segment.label || null
  })).filter((segment) => segment.end > segment.start).sort((left, right) => left.start - right.start);

  for (let index = 0; index < source.length; index += 1) {
    const segment = source[index];
    if (segment.end - segment.start >= maxFragmentSeconds) continue;
    const previous = source[index - 1];
    const next = source[index + 1];
    const previousGap = previous ? Math.max(0, segment.start - previous.end) : Infinity;
    const nextGap = next ? Math.max(0, next.start - segment.end) : Infinity;
    const nearbyPrevious = previousGap <= maxNeighborGapSeconds ? previous : null;
    const nearbyNext = nextGap <= maxNeighborGapSeconds ? next : null;
    let replacement = null;

    if (nearbyPrevious?.speaker && nearbyPrevious.speaker === nearbyNext?.speaker) {
      replacement = nearbyPrevious;
    } else if (nearbyPrevious || nearbyNext) {
      replacement = previousGap === nextGap
        ? longerSegment(nearbyPrevious, nearbyNext)
        : previousGap < nextGap ? nearbyPrevious : nearbyNext;
    }

    if (!replacement?.speaker || replacement.speaker === segment.speaker) continue;
    segment.speaker = replacement.speaker;
    segment.label = replacement.label;
    segment.speakerStabilized = true;
  }
  return source;
}

function buildSignificantOverlapTimeline(timeline, minOverlapSeconds = 0.8) {
  const source = (timeline || []).map((segment) => ({
    ...segment,
    start: Number(segment.start) || 0,
    end: Number(segment.end) || 0
  })).filter((segment) => segment.speaker && segment.end > segment.start).sort((left, right) => left.start - right.start);
  const overlaps = [];

  for (let leftIndex = 0; leftIndex < source.length; leftIndex += 1) {
    const left = source[leftIndex];
    for (let rightIndex = leftIndex + 1; rightIndex < source.length; rightIndex += 1) {
      const right = source[rightIndex];
      if (right.start >= left.end) break;
      if (right.speaker === left.speaker) continue;
      const start = Math.max(left.start, right.start);
      const end = Math.min(left.end, right.end);
      if (end - start < minOverlapSeconds) continue;
      const items = uniqueSpeakers([left, right]);
      overlaps.push({
        start: roundTimeMs(start),
        end: roundTimeMs(end),
        speakers: items.map((entry) => entry.speaker),
        items
      });
    }
  }
  return overlaps;
}

function longerSegment(left, right) {
  if (!left) return right;
  if (!right) return left;
  return left.end - left.start >= right.end - right.start ? left : right;
}

function bestSpeakerForRange(item, timeline) {
  const matches = (timeline || []).map((segment) => ({
    segment,
    overlap: overlapSeconds(item, segment)
  })).filter((match) => match.overlap > 0).sort((a, b) => b.overlap - a.overlap);
  if (matches.length) return matches[0].segment;

  const center = (item.start + item.end) / 2;
  const nearest = (timeline || []).map((segment) => ({
    segment,
    distance: center < segment.start ? segment.start - center : center > segment.end ? center - segment.end : 0
  })).sort((a, b) => a.distance - b.distance)[0];
  return nearest?.distance <= 0.6 ? nearest.segment : null;
}

function groupAssignedItems(items, segmentIndex) {
  const turns = [];
  for (const item of items) {
    const previous = turns.at(-1);
    const sameSpeaker = previous && previous.speaker === item.speaker;
    const sameOverlapState = previous && previous.overlap === item.overlap;
    const sameRepairGroup = previous?.repairGroupId && previous.repairGroupId === item.repairGroupId;
    const bridgesOverlap = previous && previous.overlap !== item.overlap &&
      item.start - previous.end <= 0.5 &&
      !endsAtSentenceBoundary(previous.text);
    const canMerge = sameSpeaker &&
      (sameOverlapState || bridgesOverlap) &&
      (sameRepairGroup || item.start - previous.end <= 1.5) &&
      (sameRepairGroup || item.end - previous.start <= 60);
    if (canMerge) {
      previous.end = Math.max(previous.end, item.end);
      previous.words.push(alignedWord(item));
      previous.text += item.text;
      previous.overlapSpeakerIds = [...new Set([...previous.overlapSpeakerIds, ...item.overlapSpeakerIds])];
      previous.speakers = uniqueSpeakers([...previous.speakers, ...item.speakers]);
      previous.overlapRanges = mergeOverlapRanges([...(previous.overlapRanges || []), ...(item.overlapRanges || [])]);
      previous.overlap = previous.overlap || item.overlap;
      previous.estimated = previous.estimated || item.estimated;
      previous.acousticSpeakerIds = [...new Set([...previous.acousticSpeakerIds, item.acousticSpeaker].filter(Boolean))];
      previous.speakerStabilized = previous.speakerStabilized || Boolean(item.speakerStabilized);
      previous.speakerCorrectionReason = mergeCorrectionReason(previous.speakerCorrectionReason, item.speakerCorrectionReason);
      previous.repairGroupId = previous.repairGroupId || item.repairGroupId || null;
      if (previous.acousticSpeakerIds.length !== 1) {
        previous.rawSpeaker = null;
        previous.rawLabel = null;
      }
      previous.confidence = previous.estimated || previous.overlap ? "low" : "medium";
      continue;
    }

    const turnIndex = turns.length;
    turns.push({
      turnId: `segment-${segmentIndex}-turn-${String(turnIndex).padStart(3, "0")}`,
      start: item.start,
      end: item.end,
      speaker: item.speaker,
      label: item.label,
      rawSpeaker: item.acousticSpeaker || item.speaker,
      rawLabel: item.acousticLabel || item.label,
      acousticSpeakerIds: [item.acousticSpeaker].filter(Boolean),
      speakerStabilized: Boolean(item.speakerStabilized),
      text: item.text,
      words: [alignedWord(item)],
      speakers: item.speakers,
      overlapSpeakerIds: item.overlapSpeakerIds,
      overlapRanges: mergeOverlapRanges(item.overlapRanges || []),
      overlap: item.overlap,
      speakerCorrectionReason: item.speakerCorrectionReason || null,
      repairGroupId: item.repairGroupId || null,
      source: item.estimated ? "estimated_alignment" : "word_alignment",
      confidence: item.estimated || item.overlap ? "low" : "medium",
      estimated: Boolean(item.estimated),
      unresolved: !item.speaker,
      separationStatus: item.overlap ? "not_requested" : "not_needed"
    });
  }
  return turns;
}

function alignedWord(item) {
  return {
    text: item.text,
    start: item.start,
    end: item.end,
    originalStart: Number.isFinite(Number(item.originalStart)) ? Number(item.originalStart) : item.start,
    originalEnd: Number.isFinite(Number(item.originalEnd)) ? Number(item.originalEnd) : item.end,
    timingCorrectionReason: item.timingCorrectionReason || null,
    timingConfidence: item.timingConfidence || null,
    repairGroupId: item.repairGroupId || null,
    estimated: Boolean(item.estimated),
    interpolated: Boolean(item.interpolated)
  };
}

function mergeCorrectionReason(left, right) {
  if (!left) return right || null;
  if (!right || left === right) return left;
  return "sentence_boundary";
}

function endsAtSentenceBoundary(text) {
  return /[。！？!?；;][\s”’」』）】》〉]*$/u.test(String(text || ""));
}

function mergeOverlapRanges(ranges) {
  const sorted = (ranges || []).map((range) => ({
    start: Number(range.start) || 0,
    end: Number(range.end) || 0,
    speakers: [...new Set((range.speakers || []).filter(Boolean))].sort()
  })).filter((range) => range.end > range.start).sort((left, right) => left.start - right.start);
  const merged = [];
  for (const range of sorted) {
    const previous = merged.at(-1);
    if (previous && previous.speakers.join("|") === range.speakers.join("|") && range.start <= previous.end + 0.002) {
      previous.end = roundTimeMs(Math.max(previous.end, range.end));
    } else {
      merged.push({ ...range, start: roundTimeMs(range.start), end: roundTimeMs(range.end) });
    }
  }
  return merged;
}

function clipSpeakerTimeline(timeline, range) {
  return (timeline || []).filter((segment) => overlapSeconds(range, segment) > 0).map((segment) => ({
    ...segment,
    start: roundTimeMs(Math.max(range.start, Number(segment.start) || 0)),
    end: roundTimeMs(Math.min(range.end, Number(segment.end) || 0))
  }));
}

function fallbackAlignedTurn(segment, range) {
  const text = String(segment.result?.transcript || "").trim();
  if (!text) return [];
  return [{
    turnId: `segment-${segment.index}-turn-000`,
    start: range.start,
    end: range.end,
    speaker: null,
    label: "说话人未定",
    text,
    words: [],
    speakers: [],
    overlapSpeakerIds: [],
    overlap: false,
    source: "continuous_asr_fallback",
    confidence: "low",
    estimated: true,
    unresolved: true,
    separationStatus: "not_needed"
  }];
}

export function fallbackFailedSpeakerTurns(segment) {
  const turns = Array.isArray(segment?.speakerTurns) ? segment.speakerTurns : [];
  const failed = turns.filter((turn) => turn?.unresolved && !String(turn.text || "").trim());
  if (!failed.length) return segment;

  const fallbackText = String(segment?.result?.transcript || "").trim();
  if (!fallbackText || isAsrErrorText(fallbackText)) return segment;

  const range = parseTimeRange(segment.timeRange);
  return {
    ...segment,
    speakerTurns: [{
      start: range.start,
      end: range.end,
      audioStart: range.start,
      audioEnd: range.end,
      speaker: null,
      label: "说话人待确认",
      speakers: [],
      overlap: false,
      text: fallbackText,
      source: "continuous_asr_fallback",
      unresolved: true,
      separationStatus: "not_needed",
      error: `有 ${failed.length} 个说话人小段转写失败，已改用该批连续转写原文。`,
      reason: "speaker_audio_rate_limit_fallback"
    }]
  };
}

function isAsrErrorText(text = "") {
  return /rate\s*limit(?:ed)?|too many requests|请求过于频繁|请求频率|限流|service unavailable|服务繁忙|服务不可用/i.test(String(text).trim());
}

function buildSpeakerTurnsFromTimeline({
  range,
  speakerSegments,
  bufferSeconds,
  mergeGapSeconds,
  maxTurnSeconds,
  minTurnSeconds,
  minOverlapSeconds
}) {
  if (!speakerSegments.length) return [];

  const boundaries = [...new Set(
    speakerSegments.flatMap((segment) => [roundTimeMs(segment.start), roundTimeMs(segment.end)])
  )].sort((a, b) => a - b);

  const turns = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index];
    const end = boundaries[index + 1];
    if (end - start < 0.05) continue;

    const active = uniqueSpeakers(
      speakerSegments.filter((segment) => overlapSeconds({ start, end }, segment) >= 0.02)
    );
    if (!active.length) continue;

    const overlap = active.length > 1;
    const key = overlap
      ? `overlap:${active.map((speaker) => speaker.speaker).sort().join("+")}`
      : `speaker:${active[0].speaker}`;
    const previous = turns.at(-1);
    const canMerge = previous?.key === key &&
      !overlap &&
      !previous.overlap &&
      start - previous.end <= mergeGapSeconds &&
      end - previous.start <= maxTurnSeconds;

    if (canMerge) {
      previous.end = roundTimeMs(end);
      previous.audioEnd = bufferedEnd({ end, range, bufferSeconds });
      continue;
    }

    const speakers = active.map((speaker) => ({
      speaker: speaker.speaker,
      label: speaker.label || speakerLabelFromId(speaker.speaker)
    }));
    turns.push({
      key,
      start: roundTimeMs(start),
      end: roundTimeMs(end),
      audioStart: bufferedStart({ start, range, bufferSeconds }),
      audioEnd: bufferedEnd({ end, range, bufferSeconds }),
      speaker: overlap ? null : speakers[0].speaker,
      label: overlap ? `重叠说话：${speakers.map((speaker) => speaker.label || speaker.speaker).join(" / ")}` : speakers[0].label,
      speakers,
      overlap,
      text: "",
      source: overlap ? "overlap_pending" : "speaker_audio_pending",
      separationStatus: overlap ? "pending" : "not_needed",
      unresolved: false,
      overlapGroup: overlap ? `${roundTimeMs(start)}-${roundTimeMs(end)}-${key}` : null
    });
  }

  return compactSpeakerTurns(turns, {
    range,
    bufferSeconds,
    mergeGapSeconds,
    maxTurnSeconds,
    minTurnSeconds,
    minOverlapSeconds
  }).map(({ key, ...turn }) => turn);
}

function compactSpeakerTurns(turns, {
  range,
  bufferSeconds,
  mergeGapSeconds,
  maxTurnSeconds,
  minTurnSeconds,
  minOverlapSeconds
}) {
  const compacted = [];
  const source = turns.map((turn) => ({ ...turn }));

  for (let index = 0; index < source.length; index += 1) {
    const turn = source[index];
    const duration = turn.end - turn.start;
    const minimum = turn.overlap ? minOverlapSeconds : minTurnSeconds;

    if (duration < minimum) {
      const previous = compacted.at(-1);
      const next = source.slice(index + 1).find((item) => item.end - item.start >= minimum);
      const merged = absorbShortTurn({
        shortTurn: turn,
        previous,
        next,
        range,
        bufferSeconds,
        mergeGapSeconds
      });
      if (merged || duration < minimum) continue;
    }

    compacted.push(turn);
  }

  const merged = mergeAdjacentTurns(compacted, {
    range,
    bufferSeconds,
    mergeGapSeconds,
    maxTurnSeconds
  });
  return recomputeNonOverlappingAudioBounds(merged, { range, bufferSeconds });
}

function absorbShortTurn({ shortTurn, previous, next, range, bufferSeconds, mergeGapSeconds }) {
  if (shortTurn.overlap) {
    return true;
  }

  if (previous && canAbsorbIntoPrevious(shortTurn, previous, mergeGapSeconds)) {
    previous.end = roundTimeMs(Math.max(previous.end, shortTurn.end));
    previous.audioEnd = bufferedEnd({ end: previous.end, range, bufferSeconds });
    return true;
  }

  if (next && canAbsorbIntoNext(shortTurn, next, mergeGapSeconds)) {
    next.start = roundTimeMs(Math.min(next.start, shortTurn.start));
    next.audioStart = bufferedStart({ start: next.start, range, bufferSeconds });
    return true;
  }

  return shortTurn.overlap;
}

function canAbsorbIntoPrevious(shortTurn, previous, mergeGapSeconds) {
  if (!previous || previous.overlap) return false;
  if (shortTurn.start - previous.end > mergeGapSeconds) return false;
  return previous.speaker && previous.speaker === shortTurn.speaker;
}

function canAbsorbIntoNext(shortTurn, next, mergeGapSeconds) {
  if (!next || next.overlap) return false;
  if (next.start - shortTurn.end > mergeGapSeconds) return false;
  return next.speaker && next.speaker === shortTurn.speaker;
}

function mergeAdjacentTurns(turns, {
  range,
  bufferSeconds,
  mergeGapSeconds,
  maxTurnSeconds
}) {
  const merged = [];

  for (const turn of turns) {
    const previous = merged.at(-1);
    const canMerge = previous &&
      previous.key === turn.key &&
      !previous.overlap &&
      !turn.overlap &&
      turn.start - previous.end <= mergeGapSeconds &&
      turn.end - previous.start <= maxTurnSeconds;

    if (canMerge) {
      previous.end = roundTimeMs(turn.end);
      previous.audioEnd = bufferedEnd({ end: turn.end, range, bufferSeconds });
      continue;
    }

    merged.push({ ...turn });
  }

  return merged;
}

function recomputeNonOverlappingAudioBounds(turns, { range, bufferSeconds }) {
  return turns.map((turn, index) => {
    const previous = turns[index - 1];
    const next = turns[index + 1];
    const previousLimit = previous ? midpoint(previous.end, turn.start) : range.start;
    const nextLimit = next ? midpoint(turn.end, next.start) : range.end;
    const audioStart = Math.max(range.start, previousLimit, turn.start - bufferSeconds);
    const audioEnd = Math.min(range.end, nextLimit, turn.end + bufferSeconds);

    return {
      ...turn,
      audioStart: roundTimeMs(Math.min(audioStart, turn.start)),
      audioEnd: roundTimeMs(Math.max(audioEnd, turn.end))
    };
  });
}

function midpoint(left, right) {
  return roundTimeMs((Number(left) + Number(right)) / 2);
}

function bufferedStart({ start, range, bufferSeconds }) {
  return roundTimeMs(Math.max(range.start, start - bufferSeconds));
}

function bufferedEnd({ end, range, bufferSeconds }) {
  return roundTimeMs(Math.min(range.end, end + bufferSeconds));
}

export function parseOverlapFallback(parsed = {}, turn) {
  const lines = Array.isArray(parsed.lines) ? parsed.lines : [];
  const usableLines = lines
    .map((line) => ({
      speaker: String(line.speaker || "").trim() || null,
      label: String(line.label || "").trim() || speakerLabelFromId(line.speaker),
      text: String(line.text || line.transcript || "").trim()
    }))
    .filter((line) => line.text);

  const confidence = String(parsed.confidence || "").toLowerCase();
  const unresolved = Boolean(parsed.unresolved) || confidence === "low";
  if (usableLines.length && !unresolved) {
    return usableLines.map((line, index) => ({
      start: turn.start,
      end: turn.end,
      speaker: line.speaker,
      label: line.label || `重叠说话 ${index + 1}`,
      speakers: turn.speakers || [],
      overlap: true,
      text: line.text,
      source: "overlap_model_fallback",
      separationStatus: turn.separationStatus || "unavailable",
      confidence: confidence || "unknown",
      overlapGroup: turn.overlapGroup || turn.id || `${turn.start}-${turn.end}`
    }));
  }

  const text = String(parsed.transcript || parsed.text || "").trim() || turn.text || "";
  return [{
    ...turn,
    speaker: null,
    label: "未能拆分的重叠说话",
    text,
    source: "unresolved",
    unresolved: true,
    confidence: confidence || "unknown"
  }];
}

function uniqueSpeakers(items) {
  const bySpeaker = new Map();
  for (const item of items) {
    if (!bySpeaker.has(item.speaker)) {
      bySpeaker.set(item.speaker, {
        speaker: item.speaker,
        label: item.label || speakerLabelFromId(item.speaker)
      });
    }
  }
  return [...bySpeaker.values()].sort((a, b) => String(a.speaker).localeCompare(String(b.speaker)));
}

function speakerLabelFromId(speaker) {
  if (!speaker) return "";
  if (String(speaker).startsWith("说话人")) return String(speaker);
  return `说话人 ${speaker}`;
}

function parseTimeRange(timeRange = "") {
  const [start, end] = String(timeRange).split("-");
  return {
    start: parseTimestamp(start),
    end: parseTimestamp(end)
  };
}

function parseTimestamp(value = "") {
  const parts = String(value).trim().split(":").map((part) => Number(part));
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
    return 0;
  }
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function overlapSeconds(a, b) {
  const start = Math.max(Number(a.start) || 0, Number(b.start) || 0);
  const end = Math.min(Number(a.end) || 0, Number(b.end) || 0);
  return Math.max(0, end - start);
}

function roundTimeMs(value) {
  return Math.round((Number(value) || 0) * 1000) / 1000;
}

function median(values) {
  const sorted = (values || []).filter(Number.isFinite).sort((left, right) => left - right);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
