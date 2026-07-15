export function evaluateTranscript({ reference, candidate, label = "candidate" }) {
  const windows = normalizeWindows(reference?.windows);
  const referenceTurns = clipTurnsToWindows(normalizeReferenceTurns(reference), windows);
  const candidateData = normalizeCandidate(candidate, windows);
  const candidateTurns = candidateData.turns;
  const referenceText = joinTurnText(referenceTurns);
  const candidateText = joinTurnText(candidateTurns);
  const characterDistance = levenshtein([...normalizeText(referenceText)], [...normalizeText(candidateText)]);
  const referenceCharacters = [...normalizeText(referenceText)].length;
  const speaker = speakerMetrics(referenceTurns, candidateTurns);
  const timings = processingTimings(candidate);

  return {
    sampleId: String(reference.sampleId || reference.id || "sample"),
    label,
    profile: candidate.config?.profile || candidate.profile || null,
    durationSeconds: Number(reference.durationSeconds || windowsDuration(windows) || candidateData.durationSeconds || 0),
    referenceTurns: referenceTurns.length,
    candidateTurns: candidateTurns.length,
    characterErrorRate: ratio(characterDistance, referenceCharacters),
    blankTurnRate: ratio(candidateData.blankItems, candidateData.totalItems),
    speakerErrorRate: speaker.errorRate,
    speaker: speaker,
    timings,
    requests: Number(candidate.metrics?.requests || 0),
    retries: Number(candidate.metrics?.retries || 0)
  };
}

export function compareEvaluationRuns({ oldRuns = [], newRuns = [] }) {
  const oldAverage = averageRuns(oldRuns);
  const newAverage = averageRuns(newRuns);
  return {
    old: oldAverage,
    current: newAverage,
    speakerErrorRelativeImprovement: oldAverage.speakerErrorRate > 0
      ? (oldAverage.speakerErrorRate - newAverage.speakerErrorRate) / oldAverage.speakerErrorRate
      : null,
    totalTimeRelativeChange: oldAverage.timings.totalMs > 0
      ? (newAverage.timings.totalMs - oldAverage.timings.totalMs) / oldAverage.timings.totalMs
      : null
  };
}

function normalizeReferenceTurns(reference = {}) {
  const turns = Array.isArray(reference.turns) ? reference.turns : [];
  return turns.map(normalizeTurn).filter(validTurn).sort(byStart);
}

function normalizeCandidate(candidate = {}, windows = []) {
  const segments = Array.isArray(candidate.source?.segments)
    ? candidate.source.segments
    : Array.isArray(candidate.segments) ? candidate.segments : [];
  const turns = [];
  let blankItems = 0;
  let totalItems = 0;
  let durationSeconds = 0;

  for (const segment of segments) {
    const sourceTurns = Array.isArray(segment.sourceSpeakerTurns) && segment.sourceSpeakerTurns.length
      ? segment.sourceSpeakerTurns
      : Array.isArray(segment.turns) ? segment.turns
        : Array.isArray(segment.speakerTurns) ? segment.speakerTurns : [];
    if (sourceTurns.length) {
      for (const turn of sourceTurns) {
        const normalized = normalizeTurn(turn);
        if (windows.length && !overlapsWindows(normalized, windows)) continue;
        const clippedTurns = clipTurnsToWindows([normalized], windows);
        totalItems += 1;
        if (!normalized.text) blankItems += 1;
        for (const clipped of clippedTurns) {
          if (validTurn(clipped)) turns.push(clipped);
          durationSeconds = Math.max(durationSeconds, clipped.end || 0);
        }
      }
    } else {
      const text = String(segment.transcript ?? segment.result?.transcript ?? "").trim();
      const range = parseTimeRange(segment.timeRange);
      const rangeTurn = { start: range.start, end: range.end, speaker: null, text };
      if (windows.length && !overlapsWindows(rangeTurn, windows)) continue;
      totalItems += 1;
      if (!text) blankItems += 1;
      for (const clipped of clipTurnsToWindows([rangeTurn], windows)) {
        durationSeconds = Math.max(durationSeconds, clipped.end);
        if (text) turns.push(clipped);
      }
    }
  }
  return { turns: turns.sort(byStart), blankItems, totalItems, durationSeconds };
}

function normalizeWindows(values) {
  if (!Array.isArray(values)) return [];
  return values
    .map((window) => ({ start: Number(window?.start), end: Number(window?.end) }))
    .filter(validTurn)
    .sort(byStart);
}

function clipTurnsToWindows(turns, windows) {
  if (!windows.length) return turns;
  return turns.flatMap((turn) => windows.map((window) => ({
    ...turn,
    start: Math.max(turn.start, window.start),
    end: Math.min(turn.end, window.end)
  })).filter(validTurn));
}

function overlapsWindows(turn, windows) {
  return windows.some((window) => Math.min(turn.end, window.end) > Math.max(turn.start, window.start));
}

function windowsDuration(windows) {
  return windows.reduce((total, window) => total + Math.max(0, window.end - window.start), 0);
}

function normalizeTurn(turn = {}) {
  return {
    start: Number(turn.start || 0),
    end: Number(turn.end || 0),
    speaker: String(turn.speaker || turn.label || "").trim() || null,
    text: String(turn.text || "").trim()
  };
}

function validTurn(turn) {
  return Number.isFinite(turn.start) && Number.isFinite(turn.end) && turn.end > turn.start;
}

function speakerMetrics(referenceTurns, candidateTurns) {
  const referenceSpeech = unionDuration(referenceTurns);
  const candidateSpeech = unionDuration(candidateTurns);
  const overlapSpeech = intersectionDuration(referenceTurns, candidateTurns);
  const referenceSpeakers = uniqueSpeakers(referenceTurns);
  const candidateSpeakers = uniqueSpeakers(candidateTurns);
  const overlapMatrix = referenceSpeakers.map((referenceSpeaker) =>
    candidateSpeakers.map((candidateSpeaker) => intersectionDuration(
      referenceTurns.filter((turn) => turn.speaker === referenceSpeaker),
      candidateTurns.filter((turn) => turn.speaker === candidateSpeaker)
    ))
  );
  const matched = maximumSpeakerMatch(overlapMatrix);
  const missed = Math.max(0, referenceSpeech - overlapSpeech);
  const falseAlarm = Math.max(0, candidateSpeech - overlapSpeech);
  const confusion = Math.max(0, overlapSpeech - matched);
  return {
    errorRate: ratio(missed + falseAlarm + confusion, referenceSpeech),
    missedRate: ratio(missed, referenceSpeech),
    falseAlarmRate: ratio(falseAlarm, referenceSpeech),
    confusionRate: ratio(confusion, referenceSpeech),
    referenceSpeechSeconds: round(referenceSpeech),
    candidateSpeechSeconds: round(candidateSpeech),
    matchedSpeechSeconds: round(matched),
    referenceSpeakers: referenceSpeakers.length,
    candidateSpeakers: candidateSpeakers.length
  };
}

function maximumSpeakerMatch(matrix) {
  if (!matrix.length || !matrix[0]?.length) return 0;
  const candidateCount = matrix[0].length;
  const memo = new Map();
  const visit = (referenceIndex, usedMask) => {
    if (referenceIndex >= matrix.length) return 0;
    const key = `${referenceIndex}:${usedMask}`;
    if (memo.has(key)) return memo.get(key);
    let best = visit(referenceIndex + 1, usedMask);
    for (let candidateIndex = 0; candidateIndex < candidateCount; candidateIndex += 1) {
      if (usedMask & (1 << candidateIndex)) continue;
      best = Math.max(best, matrix[referenceIndex][candidateIndex] + visit(referenceIndex + 1, usedMask | (1 << candidateIndex)));
    }
    memo.set(key, best);
    return best;
  };
  return visit(0, 0);
}

function unionDuration(turns) {
  const ranges = turns.map((turn) => [turn.start, turn.end]).filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let current = null;
  for (const range of ranges) {
    if (!current || range[0] > current[1]) {
      if (current) total += current[1] - current[0];
      current = [...range];
    } else {
      current[1] = Math.max(current[1], range[1]);
    }
  }
  if (current) total += current[1] - current[0];
  return total;
}

function intersectionDuration(leftTurns, rightTurns) {
  let total = 0;
  for (const left of leftTurns) {
    for (const right of rightTurns) {
      total += Math.max(0, Math.min(left.end, right.end) - Math.max(left.start, right.start));
    }
  }
  return total;
}

function processingTimings(candidate = {}) {
  const startedAt = Date.parse(candidate.metrics?.startedAt || candidate.createdAt || "");
  const completedAt = Date.parse(candidate.metrics?.completedAt || candidate.updatedAt || "");
  const sourceCompletedAt = Math.max(
    Date.parse(candidate.stages?.transcription?.completedAt || "") || 0,
    Date.parse(candidate.stages?.diarization?.completedAt || "") || 0,
    Date.parse(candidate.stages?.alignment?.completedAt || "") || 0
  );
  return {
    sourceMs: startedAt && sourceCompletedAt ? Math.max(0, sourceCompletedAt - startedAt) : 0,
    totalMs: startedAt && completedAt ? Math.max(0, completedAt - startedAt) : 0,
    firstSourceMs: Number(candidate.metrics?.firstSourceMs || 0),
    stageDurationsMs: candidate.metrics?.stageDurationsMs || {}
  };
}

function averageRuns(runs) {
  const valid = runs.filter(Boolean);
  const average = (pick) => valid.length ? valid.reduce((sum, run) => sum + Number(pick(run) || 0), 0) / valid.length : 0;
  return {
    runs: valid.length,
    characterErrorRate: average((run) => run.characterErrorRate),
    blankTurnRate: average((run) => run.blankTurnRate),
    speakerErrorRate: average((run) => run.speakerErrorRate),
    timings: {
      firstSourceMs: average((run) => run.timings?.firstSourceMs),
      sourceMs: average((run) => run.timings?.sourceMs),
      totalMs: average((run) => run.timings?.totalMs)
    },
    requests: average((run) => run.requests),
    retries: average((run) => run.retries)
  };
}

function joinTurnText(turns) {
  return turns.map((turn) => turn.text).filter(Boolean).join(" ");
}

function normalizeText(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function levenshtein(left, right) {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    const current = [leftIndex];
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      current[rightIndex] = Math.min(
        current[rightIndex - 1] + 1,
        previous[rightIndex] + 1,
        previous[rightIndex - 1] + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1)
      );
    }
    previous.splice(0, previous.length, ...current);
  }
  return previous[right.length];
}

function uniqueSpeakers(turns) {
  return [...new Set(turns.map((turn) => turn.speaker).filter(Boolean))];
}

function parseTimeRange(value = "") {
  const [start, end] = String(value || "").split("-");
  return { start: parseTimestamp(start), end: parseTimestamp(end) };
}

function parseTimestamp(value = "") {
  const parts = String(value || "").trim().split(":").map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return 0;
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function byStart(left, right) {
  return left.start - right.start;
}

function ratio(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : 0;
}

function round(value) {
  return Math.round(Number(value || 0) * 1000) / 1000;
}
