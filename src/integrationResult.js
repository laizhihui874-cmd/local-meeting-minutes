export function toMeetingTranscriptV1(job) {
  const sourceSegments = (job.segments || []).map((segment) => ({
    index: segment.index,
    timeRange: segment.timeRange,
    transcript: segment.result?.transcript || "",
    alignmentQuality: segment.alignmentQuality || null,
    turns: (segment.sourceSpeakerTurns?.length ? segment.sourceSpeakerTurns : segment.speakerTurns || []).map(toTurn)
  }));
  const organizedSegments = job.availableResults?.organized
    ? (job.segments || []).map((segment) => ({
        index: segment.index,
        timeRange: segment.timeRange,
        turns: (segment.speakerTurns || []).map(toTurn)
      }))
    : null;
  const turns = sourceSegments.flatMap((segment) => segment.turns);
  const speakers = collectSpeakers(turns);
  const files = integrationFiles(job);
  const completedAt = job.completedAt || job.metrics?.completedAt || job.stages?.export?.completedAt || null;
  const durationSeconds = turns.reduce((maximum, turn) => Math.max(maximum, Number(turn.end || 0)), 0);
  const title = job.config?.meetingTitle || job.title || "会议转写";
  return {
    schemaVersion: "meeting-transcript.v1",
    job: {
      id: job.id,
      title,
      status: job.status,
      phase: job.phase,
      progress: Number(job.progress || 0),
      processingMode: job.config?.processingMode || "full",
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      completedAt,
      durationSeconds
    },
    speakers,
    turns,
    artifacts: {
      transcript: files.sourceTranscript || files.transcript || null,
      organizedTranscript: files.transcript || null,
      audio: `/api/integrations/v1/transcriptions/${encodeURIComponent(job.id)}/audio`,
      result: files.json || null
    },
    id: job.id,
    status: job.status,
    phase: job.phase,
    progress: job.progress,
    processingMode: job.config?.processingMode || "full",
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    stages: job.stages || {},
    availableResults: job.availableResults || {},
    source: { segments: sourceSegments },
    organized: organizedSegments ? { revisionId: job.organizedTranscript?.activeRevisionId || null, segments: organizedSegments } : null,
    minutes: job.minutes || null,
    files,
    error: job.error || null
  };
}

function toTurn(turn, index) {
  const speaker = turn.speaker || null;
  const label = turn.label || "说话人未定";
  return {
    id: turn.turnId || `turn-${index}`,
    start: Number(turn.start || 0),
    end: Number(turn.end || 0),
    speaker,
    label,
    speakerId: speaker,
    speakerLabel: label,
    text: String(turn.text || ""),
    words: Array.isArray(turn.words) ? turn.words : [],
    overlap: Boolean(turn.overlap),
    overlapRanges: Array.isArray(turn.overlapRanges) ? turn.overlapRanges : [],
    rawSpeaker: turn.rawSpeaker || null,
    acousticSpeakerIds: Array.isArray(turn.acousticSpeakerIds) ? turn.acousticSpeakerIds : [],
    speakerCorrectionReason: turn.speakerCorrectionReason || null,
    reviewStatus: turn.reviewStatus || "source",
    sourceRefs: Array.isArray(turn.sourceParts) ? turn.sourceParts : [],
    unlinked: Boolean(turn.unlinked),
    sourceType: turn.sourceType || (speaker ? "participant" : "unknown"),
    mediaRangeIds: Array.isArray(turn.mediaRangeIds) ? turn.mediaRangeIds : []
  };
}

function collectSpeakers(turns) {
  const speakers = new Map();
  for (const turn of turns) {
    if (turn.sourceType === "media" || !turn.speakerId || speakers.has(turn.speakerId)) continue;
    speakers.set(turn.speakerId, {
      id: turn.speakerId,
      label: turn.speakerLabel || "说话人未定"
    });
  }
  return [...speakers.values()];
}

function integrationFiles(job) {
  return Object.fromEntries(Object.keys(job.files?.outputs || {}).map((key) => [
    key,
    `/api/integrations/v1/transcriptions/${encodeURIComponent(job.id)}/files/${encodeURIComponent(key)}`
  ]));
}
