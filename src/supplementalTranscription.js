const DEFAULT_MAX_CANDIDATES = 8;

export function selectSupplementalTranscriptionCandidates({ segments = [], maxCandidates } = {}) {
  const limit = normalizeCandidateLimit(maxCandidates, segments.length);
  const candidates = [];

  for (const segment of segments) {
    const range = parseTimeRange(segment.timeRange);
    const transcript = String(segment.result?.transcript || "").trim();
    const speakerSegments = Array.isArray(segment.speakerSegments) ? segment.speakerSegments : [];

    if (!transcript && speakerSegments.length) {
      const activeStart = Math.max(range.start, Math.min(...speakerSegments.map((item) => Number(item.start) || range.start)) - 0.3);
      const activeEnd = Math.min(range.end, Math.max(...speakerSegments.map((item) => Number(item.end) || range.end)) + 0.3);
      const primary = primarySpeaker(speakerSegments);
      if (activeEnd - activeStart >= 0.3) {
        candidates.push(candidateFor({
          segment,
          start: activeStart,
          end: activeEnd,
          reason: "empty_text",
          priority: 100,
          speaker: primary?.speaker || null,
          label: primary?.label || "说话人未定"
        }));
      }
      continue;
    }

    for (const turn of segment.speakerTurns || []) {
      const start = Number(turn.start);
      const end = Number(turn.end);
      const duration = end - start;
      if (!Number.isFinite(start) || !Number.isFinite(end) || duration < 0.3) continue;

      const text = String(turn.text || "").trim();
      const textDensity = characterCount(text) / Math.max(0.1, duration);
      let reason = null;
      let priority = 0;

      if (!text) {
        reason = "empty_text";
        priority = 95;
      } else if (turn.unresolved && duration >= 1) {
        reason = "time_conflict";
        priority = 80;
      } else if (turn.estimated && duration >= 4 && textDensity < 0.4) {
        reason = "time_conflict";
        priority = 75;
      } else if (turn.overlap && duration >= 1.2) {
        reason = "clear_overlap";
        priority = 60;
      }

      if (!reason) continue;
      candidates.push(candidateFor({
        segment,
        turn,
        start: Math.max(range.start, start - 0.25),
        end: Math.min(range.end, end + 0.25),
        reason,
        priority,
        speaker: turn.speaker || null,
        label: turn.label || "说话人未定"
      }));
    }
  }

  return candidates
    .sort((left, right) => right.priority - left.priority || left.start - right.start)
    .slice(0, limit)
    .map(({ priority, ...candidate }) => candidate);
}

export function applySupplementalTranscript(segments = [], candidate, transcript) {
  const text = String(transcript || "").replace(/\s+/g, " ").trim();
  if (!text || !candidate) return segments;

  return segments.map((segment) => {
    if (Number(segment.index) !== Number(candidate.segmentIndex)) return segment;

    const turns = Array.isArray(segment.speakerTurns) ? segment.speakerTurns.map((turn) => ({ ...turn })) : [];
    const turnIndex = candidate.turnId
      ? turns.findIndex((turn) => turn.turnId === candidate.turnId)
      : -1;

    if (turnIndex >= 0) {
      const previous = turns[turnIndex];
      const originalText = String(previous.text || "").trim();
      turns[turnIndex] = originalText
        ? {
            ...previous,
            text: previous.text,
            supplementalText: text,
            supplementalReason: candidate.reason,
            supplementalStatus: "reference_only",
            confidence: previous.confidence || (previous.overlap ? "low" : "medium")
          }
        : {
            ...previous,
            text,
            supplementalText: text,
            supplementalReason: candidate.reason,
            supplementalStatus: "filled_empty_text",
            words: [],
            source: "supplemental_asr",
            confidence: previous.overlap ? "low" : "medium",
            estimated: false,
            unresolved: !previous.speaker
          };
    } else {
      turns.push({
        turnId: `segment-${candidate.segmentIndex}-supplemental-000`,
        start: candidate.start,
        end: candidate.end,
        speaker: candidate.speaker || null,
        label: candidate.label || "说话人未定",
        text,
        words: [],
        speakers: candidate.speaker ? [{ speaker: candidate.speaker, label: candidate.label }] : [],
        overlapSpeakerIds: [],
        overlap: candidate.reason === "clear_overlap",
        source: "supplemental_asr",
        confidence: candidate.reason === "clear_overlap" ? "low" : "medium",
        estimated: false,
        unresolved: !candidate.speaker,
        separationStatus: "not_requested",
        supplementalText: text,
        supplementalReason: candidate.reason,
        supplementalStatus: "filled_empty_text"
      });
      turns.sort((left, right) => Number(left.start || 0) - Number(right.start || 0));
    }

    return {
      ...segment,
      speakerTurns: turns,
      result: {
        ...(segment.result || {}),
        transcript: turns.map((turn) => String(turn.text || "").trim()).filter(Boolean).join("\n") || text
      }
    };
  });
}

function candidateFor({ segment, turn = null, start, end, reason, priority, speaker, label }) {
  return {
    candidateId: `segment-${segment.index}-${turn?.turnId || reason}`,
    segmentIndex: Number(segment.index),
    turnId: turn?.turnId || null,
    start: roundTime(start),
    end: roundTime(end),
    reason,
    priority,
    speaker,
    label
  };
}

function primarySpeaker(segments = []) {
  const durations = new Map();
  for (const segment of segments) {
    if (!segment.speaker) continue;
    const duration = Math.max(0, Number(segment.end) - Number(segment.start));
    const previous = durations.get(segment.speaker) || { speaker: segment.speaker, label: segment.label, duration: 0 };
    previous.duration += duration;
    durations.set(segment.speaker, previous);
  }
  return [...durations.values()].sort((left, right) => right.duration - left.duration)[0] || null;
}

function normalizeCandidateLimit(value, segmentCount) {
  const requested = Number(value);
  if (Number.isFinite(requested)) return Math.max(0, Math.min(DEFAULT_MAX_CANDIDATES, Math.floor(requested)));
  return Math.min(DEFAULT_MAX_CANDIDATES, Math.max(2, Math.ceil(Math.max(1, segmentCount) * 0.1)));
}

function characterCount(value) {
  return [...String(value || "").replace(/\s+/g, "")].length;
}

function parseTimeRange(value = "") {
  const [start, end] = String(value).split("-");
  return { start: parseTimestamp(start), end: parseTimestamp(end) };
}

function parseTimestamp(value = "") {
  const parts = String(value).trim().split(":").map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return 0;
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function roundTime(value) {
  return Math.round((Number(value) || 0) * 1000) / 1000;
}
