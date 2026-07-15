import crypto from "node:crypto";

export function defaultMediaDetection(enabled = false) {
  return {
    status: enabled ? "pending" : "disabled",
    candidates: [],
    ranges: []
  };
}

export function buildMediaCandidates({ diarization = {}, participantCount = 0 } = {}) {
  const timeline = normalizeTimeline(
    Array.isArray(diarization.regularSegments) && diarization.regularSegments.length
      ? diarization.regularSegments
      : diarization.segments
  );
  if (!timeline.length) return [];

  const bySpeaker = speakerStatistics(timeline);
  const ranked = [...bySpeaker.values()].sort((left, right) => right.totalDuration - left.totalDuration);
  const requestedParticipants = Math.max(0, Number(participantCount) || 0);
  const mainCount = requestedParticipants || Math.min(3, Math.max(1, ranked.length));
  const mainSpeakers = new Set(ranked.slice(0, mainCount).map((item) => item.speaker));
  const clusters = clusterTimeline(timeline.filter((item) => !mainSpeakers.has(item.speaker)), 6);

  const candidates = clusters.flatMap((cluster) => {
    const speakers = [...new Set(cluster.items.map((item) => item.speaker))];
    const nonMain = speakers;
    const span = cluster.end - cluster.start;
    const activeDuration = cluster.items.reduce((sum, item) => sum + item.end - item.start, 0);
    const switches = countSpeakerSwitches(cluster.items);
    const overlapSeconds = secondaryMainOverlapSeconds(cluster.items, timeline, mainSpeakers);
    const recurrent = nonMain.filter((speaker) => (bySpeaker.get(speaker)?.clusterCount || 0) >= 2);
    let score = 0;
    const signals = [];

    if (speakers.length >= 2) { score += 2; signals.push("multiple_labels"); }
    if (switches >= 3) { score += 2; signals.push("dense_switching"); }
    if (nonMain.length >= 1) { score += 1; signals.push("outside_participant_set"); }
    if (activeDuration >= 8 && span <= 120) { score += 2; signals.push("short_term_concentration"); }
    if (overlapSeconds >= 1) { score += 2; signals.push("overlaps_main_participants"); }
    if (recurrent.length) { score += 1; signals.push("speaker_recurrence"); }
    if (nonMain.length === 1 && activeDuration >= 12) { score += 3; signals.push("sustained_secondary_voice"); }
    if (score < 4 || span < 2) return [];

    return [{
      start: round(Math.max(0, cluster.start - 1)),
      end: round(cluster.end + 1),
      status: "pending",
      score,
      confidence: score >= 7 ? "high" : score >= 5 ? "medium" : "low",
      signals,
      speakerIds: speakers,
      mainSpeakerIds: speakers.filter((speaker) => mainSpeakers.has(speaker)),
      suggestedLabel: "疑似播放内容"
    }];
  });

  return mergeCandidates(candidates).map((candidate, index) => ({
    candidateId: `media-candidate-${String(index + 1).padStart(3, "0")}`,
    ...candidate
  }));
}

export function createMediaRange(value = {}, existing = []) {
  const range = normalizeRange(value);
  const suppliedId = String(value.rangeId || "").trim();
  const rangeId = suppliedId || `media-range-${crypto.randomUUID()}`;
  if ((existing || []).some((item) => item.rangeId === rangeId)) {
    throw new Error("媒体范围标识已经存在。");
  }
  return {
    rangeId,
    start: range.start,
    end: range.end,
    label: String(value.label || "媒体内容").trim() || "媒体内容",
    source: value.source === "candidate" ? "candidate" : "manual",
    candidateId: String(value.candidateId || "").trim() || null,
    createdAt: value.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

export function updateMediaRange(current, patch = {}) {
  const range = normalizeRange({
    start: patch.start ?? current.start,
    end: patch.end ?? current.end
  });
  return {
    ...current,
    start: range.start,
    end: range.end,
    label: patch.label === undefined ? current.label : String(patch.label || "媒体内容").trim() || "媒体内容",
    updatedAt: new Date().toISOString()
  };
}

export function applyMediaRangesToSegments(segments = [], ranges = []) {
  const confirmedRanges = (ranges || []).map((range) => ({
    ...range,
    start: Number(range.start),
    end: Number(range.end)
  })).filter((range) => range.rangeId && Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start)
    .sort((left, right) => left.start - right.start);

  return (segments || []).map((segment) => {
    const sourceTurns = (segment.preMediaSpeakerTurns || segment.speakerTurns || []).map(clearMediaState);
    const speakerTurns = sourceTurns.flatMap((turn) => applyRangesToTurn(turn, confirmedRanges));
    return {
      ...segment,
      preMediaSpeakerTurns: segment.preMediaSpeakerTurns || (segment.speakerTurns || []).map(clearMediaState),
      speakerTurns,
      result: {
        ...(segment.result || {}),
        transcript: speakerTurns.length
          ? speakerTurns.map((turn) => String(turn.text || "")).filter(Boolean).join("\n")
          : String(segment.result?.transcript || "")
      }
    };
  });
}

export function mediaParticipantSpeakerIds(segments = []) {
  const ids = new Set();
  for (const segment of segments || []) {
    for (const turn of segment.speakerTurns || []) {
      if (turn.sourceType === "media" || !turn.speaker) continue;
      ids.add(turn.speaker);
    }
  }
  return [...ids];
}

function applyRangesToTurn(turn, ranges) {
  const words = Array.isArray(turn.words) ? turn.words : [];
  const wordText = words.map((word) => String(word.text || "")).join("");
  const bodyMatches = lexicalBody(wordText) === lexicalBody(turn.text);
  const timedWords = bodyMatches ? redistributeTurnText(words, String(turn.text || "")) : words;
  const reliableWords = words.length > 0 && bodyMatches && timedWords.map((word) => String(word.text || "")).join("") === String(turn.text || "") && timedWords.every((word) => (
    Number.isFinite(Number(word.start)) && Number.isFinite(Number(word.end)) && Number(word.end) >= Number(word.start) && !word.estimated
  ));

  if (!reliableWords) {
    const matching = ranges.filter((range) => overlapSeconds(turn, range) > 0);
    const duration = Math.max(0.01, Number(turn.end || 0) - Number(turn.start || 0));
    const overlap = unionOverlapSeconds(turn, matching);
    if (overlap / duration >= 0.6) return [mediaTurn(turn, matching)];
    if (overlap > 0) {
      return [{
        ...turn,
        sourceType: "unknown",
        mediaRangeIds: matching.map((range) => range.rangeId),
        mediaReviewStatus: "pending",
        originalLabel: turn.originalLabel || turn.label
      }];
    }
    return [participantTurn(turn)];
  }

  const groups = [];
  for (const word of timedWords) {
    const center = (Number(word.start) + Number(word.end)) / 2;
    const matching = ranges.filter((range) => center >= range.start && center < range.end);
    const key = matching.map((range) => range.rangeId).join("|");
    const previous = groups.at(-1);
    if (previous?.key === key) previous.words.push(word);
    else groups.push({ key, ranges: matching, words: [word] });
  }

  return groups.map((group, index) => {
    const first = group.words[0];
    const last = group.words.at(-1);
    const next = {
      ...turn,
      turnId: groups.length > 1 ? `${turn.turnId || "turn"}-media-${index + 1}` : turn.turnId,
      start: Number(first.start),
      end: Number(last.end),
      text: group.words.map((word) => String(word.text || "")).join(""),
      words: group.words
    };
    return group.ranges.length ? mediaTurn(next, group.ranges) : participantTurn(next);
  });
}

function redistributeTurnText(words, text) {
  const output = words.map((word) => ({ ...word, text: "" }));
  const counts = words.map((word) => [...String(word.text || "")].filter(isLexicalCharacter).length);
  let wordIndex = 0;
  let remaining = counts[0] || 0;
  for (const character of String(text || "")) {
    if (isLexicalCharacter(character)) {
      while (wordIndex < output.length - 1 && remaining <= 0) {
        wordIndex += 1;
        remaining = counts[wordIndex] || 0;
      }
      output[wordIndex].text += character;
      remaining -= 1;
    } else {
      output[Math.min(wordIndex, output.length - 1)].text += character;
    }
  }
  return output;
}

function lexicalBody(value) {
  return [...String(value || "")].filter(isLexicalCharacter).join("");
}

function isLexicalCharacter(character) {
  return !/[\s\p{P}\p{S}]/u.test(character);
}

function participantTurn(turn) {
  return {
    ...turn,
    label: turn.originalLabel || turn.label,
    sourceType: turn.speaker ? "participant" : "unknown",
    mediaRangeIds: [],
    mediaReviewStatus: null
  };
}

function mediaTurn(turn, ranges) {
  return {
    ...turn,
    originalLabel: turn.originalLabel || turn.label,
    label: "媒体内容",
    sourceType: "media",
    mediaRangeIds: ranges.map((range) => range.rangeId),
    mediaReviewStatus: "confirmed"
  };
}

function clearMediaState(turn) {
  const {
    sourceType: _sourceType,
    mediaRangeIds: _mediaRangeIds,
    mediaReviewStatus: _mediaReviewStatus,
    ...rest
  } = turn || {};
  return {
    ...rest,
    label: turn?.originalLabel || turn?.label,
    sourceType: turn?.speaker ? "participant" : "unknown",
    mediaRangeIds: []
  };
}

function normalizeTimeline(value) {
  return (Array.isArray(value) ? value : []).map((item) => ({
    ...item,
    start: Number(item.start),
    end: Number(item.end),
    speaker: String(item.speaker || "").trim()
  })).filter((item) => item.speaker && Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
    .sort((left, right) => left.start - right.start || left.end - right.end);
}

function speakerStatistics(timeline) {
  const result = new Map();
  const clustersBySpeaker = new Map();
  for (const item of timeline) {
    const current = result.get(item.speaker) || {
      speaker: item.speaker,
      totalDuration: 0,
      firstStart: item.start,
      lastEnd: item.end,
      activitySpan: 0,
      clusterCount: 0
    };
    current.totalDuration += item.end - item.start;
    current.firstStart = Math.min(current.firstStart, item.start);
    current.lastEnd = Math.max(current.lastEnd, item.end);
    current.activitySpan = current.lastEnd - current.firstStart;
    result.set(item.speaker, current);

    const clusters = clustersBySpeaker.get(item.speaker) || [];
    if (!clusters.length || item.start - clusters.at(-1).end > 20) clusters.push({ start: item.start, end: item.end });
    else clusters.at(-1).end = Math.max(clusters.at(-1).end, item.end);
    clustersBySpeaker.set(item.speaker, clusters);
  }
  for (const [speaker, clusters] of clustersBySpeaker) result.get(speaker).clusterCount = clusters.length;
  return result;
}

function clusterTimeline(timeline, maxGap) {
  const clusters = [];
  for (const item of timeline) {
    const previous = clusters.at(-1);
    if (previous && item.start - previous.end <= maxGap) {
      previous.end = Math.max(previous.end, item.end);
      previous.items.push(item);
    } else {
      clusters.push({ start: item.start, end: item.end, items: [item] });
    }
  }
  return clusters;
}

function countSpeakerSwitches(items) {
  let count = 0;
  for (let index = 1; index < items.length; index += 1) {
    if (items[index].speaker !== items[index - 1].speaker) count += 1;
  }
  return count;
}

function secondaryMainOverlapSeconds(items, timeline, mainSpeakers) {
  let total = 0;
  for (const secondary of items) {
    for (const main of timeline) {
      if (!mainSpeakers.has(main.speaker)) continue;
      if (main.end <= secondary.start) continue;
      if (main.start >= secondary.end) break;
      total += overlapSeconds(secondary, main);
    }
  }
  return total;
}

function mergeCandidates(candidates) {
  const merged = [];
  for (const candidate of candidates.sort((left, right) => left.start - right.start)) {
    const previous = merged.at(-1);
    if (previous && candidate.start <= previous.end + 3) {
      previous.end = Math.max(previous.end, candidate.end);
      previous.score = Math.max(previous.score, candidate.score);
      previous.signals = [...new Set([...previous.signals, ...candidate.signals])];
      previous.speakerIds = [...new Set([...previous.speakerIds, ...candidate.speakerIds])];
      previous.mainSpeakerIds = [...new Set([...previous.mainSpeakerIds, ...candidate.mainSpeakerIds])];
      previous.confidence = previous.score >= 7 ? "high" : previous.score >= 5 ? "medium" : "low";
    } else {
      merged.push({ ...candidate });
    }
  }
  return merged;
}

function normalizeRange(value) {
  const start = Number(value.start);
  const end = Number(value.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    const error = new Error("媒体范围需要有效的开始和结束时间。");
    error.status = 400;
    throw error;
  }
  return { start: round(start), end: round(end) };
}

function unionOverlapSeconds(turn, ranges) {
  const intervals = ranges.map((range) => ({
    start: Math.max(Number(turn.start || 0), range.start),
    end: Math.min(Number(turn.end || 0), range.end)
  })).filter((range) => range.end > range.start).sort((left, right) => left.start - right.start);
  let total = 0;
  let current = null;
  for (const interval of intervals) {
    if (!current || interval.start > current.end) {
      if (current) total += current.end - current.start;
      current = { ...interval };
    } else {
      current.end = Math.max(current.end, interval.end);
    }
  }
  if (current) total += current.end - current.start;
  return total;
}

function overlapSeconds(left, right) {
  return Math.max(0, Math.min(Number(left.end) || 0, Number(right.end) || 0) - Math.max(Number(left.start) || 0, Number(right.start) || 0));
}

function round(value) {
  return Math.round(Number(value || 0) * 1000) / 1000;
}
