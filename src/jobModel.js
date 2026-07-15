export const JOB_SCHEMA_VERSION = "meeting-job.v2";

export const JOB_STAGE_NAMES = [
  "audioPreparation",
  "transcription",
  "diarization",
  "alignment",
  "organization",
  "minutes",
  "export"
];

export function initializeJobModel(job) {
  const now = job.createdAt || new Date().toISOString();
  job.schemaVersion = JOB_SCHEMA_VERSION;
  job.config = job.config && typeof job.config === "object" ? job.config : {};
  job.config.containsPlayedMedia = Boolean(job.config.containsPlayedMedia);
  job.config.participantCount = Math.max(0, Number(job.config.participantCount || 0));
  job.mediaDetection = normalizeMediaDetection(job.mediaDetection, job.config.containsPlayedMedia);
  for (const segment of job.segments || []) {
    for (const listName of ["speakerTurns", "sourceSpeakerTurns", "preMediaSpeakerTurns"]) {
      for (const turn of segment[listName] || []) {
        turn.sourceType = turn.sourceType || (turn.speaker ? "participant" : "unknown");
        turn.mediaRangeIds = Array.isArray(turn.mediaRangeIds) ? turn.mediaRangeIds : [];
      }
    }
  }
  job.stages = job.stages && typeof job.stages === "object" ? job.stages : {};

  const inferred = inferLegacyStageStates(job);
  for (const name of JOB_STAGE_NAMES) {
    job.stages[name] = normalizeStage(job.stages[name], inferred[name], now);
  }

  const previousResults = job.availableResults || {};
  job.availableResults = {
    ...previousResults,
    source: Boolean(previousResults.source || hasSourceTranscript(job)),
    organized: Boolean(previousResults.organized || hasOrganizedTranscript(job)),
    minutes: Boolean(previousResults.minutes || job.minutes)
  };
  job.metrics = normalizeMetrics(job.metrics);
  job.organizedTranscript = normalizeOrganizedTranscript(job.organizedTranscript);
  return job;
}

function normalizeMediaDetection(value = {}, enabled = false) {
  return {
    status: enabled ? "pending" : "disabled",
    candidates: [],
    ranges: [],
    ...value,
    candidates: Array.isArray(value?.candidates) ? value.candidates : [],
    ranges: Array.isArray(value?.ranges) ? value.ranges : []
  };
}

export function normalizeJobModel(job) {
  return initializeJobModel(job);
}

export function setJobStage(job, stageName, status, details = {}) {
  initializeJobModel(job);
  if (!JOB_STAGE_NAMES.includes(stageName)) {
    throw new Error(`未知任务阶段：${stageName}`);
  }

  const now = new Date().toISOString();
  const previous = job.stages[stageName] || normalizeStage();
  const next = {
    ...previous,
    ...details,
    status,
    error: details.error === undefined ? previous.error : details.error
  };

  if (status === "running" && previous.status !== "running") {
    next.startedAt = details.startedAt || now;
    next.completedAt = null;
    next.elapsedMs = 0;
  } else if (status === "running" && !next.startedAt) {
    next.startedAt = now;
  }
  if (["done", "failed", "partial", "skipped", "disabled"].includes(status)) {
    next.completedAt = details.completedAt || now;
    next.elapsedMs = next.startedAt
      ? Math.max(0, new Date(next.completedAt).getTime() - new Date(next.startedAt).getTime())
      : Number(next.elapsedMs || 0);
  }
  if (status === "running" && previous.status === "failed") {
    next.retries = Number(previous.retries || 0) + 1;
    next.error = null;
  }

  job.stages[stageName] = next;
  job.metrics.stageDurationsMs[stageName] = Number(next.elapsedMs || 0);
  if (status === "failed" && next.error) {
    job.metrics.errors.push({
      stage: stageName,
      at: now,
      message: String(next.error.message || next.error).slice(0, 900)
    });
    job.metrics.errors = job.metrics.errors.slice(-100);
  }
  return next;
}

export function recordRequest(job, stageName, details = {}) {
  initializeJobModel(job);
  job.metrics.requests += 1;
  const stage = job.stages[stageName];
  if (stage) stage.requests = Number(stage.requests || 0) + 1;
  if (details.retry) {
    job.metrics.retries += 1;
    if (stage) stage.retries = Number(stage.retries || 0) + 1;
  }
}

function normalizeStage(stage = {}, inferred = {}, createdAt = null) {
  return {
    status: "pending",
    startedAt: null,
    completedAt: null,
    elapsedMs: 0,
    processed: 0,
    total: 0,
    requests: 0,
    retries: 0,
    model: null,
    message: "",
    error: null,
    ...inferred,
    ...stage,
    createdAt: stage.createdAt || createdAt || null
  };
}

function normalizeMetrics(metrics = {}) {
  return {
    startedAt: metrics.startedAt || null,
    firstSourceAt: metrics.firstSourceAt || null,
    firstSourceMs: Number(metrics.firstSourceMs || 0),
    completedAt: metrics.completedAt || null,
    requests: Number(metrics.requests || 0),
    retries: Number(metrics.retries || 0),
    peakRssBytes: Number(metrics.peakRssBytes || 0),
    jobDiskBytes: Number(metrics.jobDiskBytes || 0),
    errors: Array.isArray(metrics.errors) ? metrics.errors : [],
    stageDurationsMs: metrics.stageDurationsMs && typeof metrics.stageDurationsMs === "object"
      ? metrics.stageDurationsMs
      : {}
  };
}

function normalizeOrganizedTranscript(value = {}) {
  return {
    activeRevisionId: value.activeRevisionId || null,
    revisions: Array.isArray(value.revisions) ? value.revisions : []
  };
}

function inferLegacyStageStates(job) {
  const done = job.status === "done";
  const hasSegments = Array.isArray(job.segments) && job.segments.length > 0;
  const source = hasSourceTranscript(job);
  const organizedStatus = job.transcriptOrganization?.status;
  const diarizationEnabled = Boolean(job.config?.diarizationProvider && job.config.diarizationProvider !== "none");
  return {
    audioPreparation: stageFrom(done || hasSegments, job.phase === "splitting"),
    transcription: stageFrom(done || source, String(job.phase || "").includes("asr") || String(job.phase || "").includes("transcrib")),
    diarization: diarizationEnabled
      ? { status: normalizeLegacyStatus(job.diarizationStatus?.status) }
      : { status: "disabled" },
    alignment: stageFrom(done || hasSpeakerTurns(job), job.phase === "building_speaker_turns"),
    organization: organizedStatus
      ? { status: normalizeLegacyStatus(organizedStatus) }
      : stageFrom(done && source, job.phase === "organizing_dialogue"),
    minutes: stageFrom(Boolean(job.minutes), job.phase === "merging"),
    export: stageFrom(Boolean(job.files?.outputs?.json || job.files?.outputs?.sourceTranscript), false)
  };
}

function stageFrom(isDone, isRunning) {
  if (isDone) return { status: "done" };
  if (isRunning) return { status: "running" };
  return { status: "pending" };
}

function normalizeLegacyStatus(status) {
  if (["done", "partial", "failed", "running", "pending", "skipped", "disabled"].includes(status)) return status;
  if (status === "writing") return "running";
  if (status === "timeout") return "failed";
  return "pending";
}

function hasSourceTranscript(job) {
  return (job.segments || []).some((segment) =>
    String(segment.result?.transcript || "").trim() ||
    (segment.sourceSpeakerTurns || []).some((turn) => String(turn.text || "").trim())
  );
}

function hasOrganizedTranscript(job) {
  if (job.organizedTranscript?.activeRevisionId) return true;
  return (job.segments || []).some((segment) =>
    (segment.speakerTurns || []).some((turn) => turn.organizationStatus === "accepted")
  );
}

function hasSpeakerTurns(job) {
  return (job.segments || []).some((segment) => Array.isArray(segment.speakerTurns) && segment.speakerTurns.length > 0);
}
