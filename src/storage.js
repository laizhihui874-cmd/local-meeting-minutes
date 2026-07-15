import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { initializeJobModel, normalizeJobModel } from "./jobModel.js";

export const appRoot = path.resolve(process.env.MEETING_MINUTES_APP_ROOT || process.cwd());
export const rootDir = path.resolve(process.env.MEETING_MINUTES_HOME || process.cwd());
export const dataDir = path.join(rootDir, "data");
export const jobsDir = path.join(dataDir, "jobs");
export const tmpDir = path.join(dataDir, "tmp");
export const appSettingsFile = path.join(dataDir, "app-settings.json");
export const defaultRepositoryRoot = "data/meetings";
const jobLocks = new Map();
const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(200);

export async function ensureBaseDirs() {
  await fs.mkdir(jobsDir, { recursive: true });
  await fs.mkdir(tmpDir, { recursive: true });
}

export function createJobId() {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "");
  return `${stamp}-${crypto.randomBytes(4).toString("hex")}`;
}

export function jobDir(jobId) {
  return path.join(jobsDir, jobId);
}

export function jobFile(jobId) {
  return path.join(jobDir(jobId), "job.json");
}

export async function createJobRecord({ id, config, originalFile }) {
  const now = new Date().toISOString();
  const dir = jobDir(id);
  await fs.mkdir(path.join(dir, "segments"), { recursive: true });
  await fs.mkdir(path.join(dir, "raw-responses"), { recursive: true });
  await fs.mkdir(path.join(dir, "organized"), { recursive: true });

  const job = {
    id,
    status: "queued",
    phase: "queued",
    progress: 0,
    createdAt: now,
    updatedAt: now,
    config,
    files: {
      original: originalFile,
      outputs: {}
    },
    segments: [],
    usage: {
      totalTokens: 0,
      promptTokens: 0,
      completionTokens: 0,
      cost: 0
    },
    control: {
      pauseRequested: false
    },
    diarization: {
      provider: config.diarizationProvider || "none",
      model: null,
      speakers: [],
      segments: []
    },
    diarizationStatus: {
      enabled: Boolean(config.diarizationProvider && config.diarizationProvider !== "none"),
      status: config.diarizationProvider && config.diarizationProvider !== "none" ? "pending" : "disabled",
      mode: config.diarizationMode || "auto",
      phase: "pending",
      device: null,
      pid: null,
      startedAt: null,
      heartbeatAt: null,
      completedAt: null,
      elapsedSeconds: 0,
      timeoutSeconds: Number(config.diarizationTimeoutMinutes || 30) * 60,
      progress: null,
      message: "",
      error: null,
      logPath: null
    },
    sourceSeparation: {
      status: "not_checked",
      provider: "none",
      message: ""
    },
    mediaDetection: {
      status: config.containsPlayedMedia ? "pending" : "disabled",
      candidates: [],
      ranges: []
    },
    transcriptPolish: {
      enabled: true,
      status: "pending",
      batches: 0,
      polishedItems: 0,
      error: null
    },
    transcriptOrganization: {
      enabled: true,
      status: "pending",
      batches: 0,
      completedBatches: 0,
      fallbackBatches: 0,
      organizedTurns: 0,
      pendingTurns: 0,
      removedDuplicateTurns: 0,
      errors: []
    },
    minutes: null,
    minutesDraft: null,
    error: null,
    log: []
  };

  initializeJobModel(job);
  await writeJob(job);
  return job;
}

export async function readJob(jobId) {
  return normalizeJobModel(await readJsonFileWithRetry(jobFile(jobId)));
}

export async function writeJob(job) {
  initializeJobModel(job);
  job.metrics.peakRssBytes = Math.max(Number(job.metrics.peakRssBytes || 0), Number(process.memoryUsage().rss || 0));
  job.updatedAt = new Date().toISOString();
  await writeJsonFileAtomic(jobFile(job.id), job);
  await appendJobEvent(job.id, "job.updated", eventJobPayload(job));
  return job;
}

export async function appendJobEvent(jobId, event, payload = {}) {
  const entry = {
    id: `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
    event,
    at: new Date().toISOString(),
    payload
  };
  const filePath = path.join(jobDir(jobId), "events.jsonl");
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, "utf8");
  jobEvents.emit(jobId, entry);
  return entry;
}

export function subscribeJobEvents(jobId, listener) {
  jobEvents.on(jobId, listener);
  return () => jobEvents.off(jobId, listener);
}

export async function updateJob(jobId, updater) {
  const previous = jobLocks.get(jobId) || Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(async () => {
      const job = await readJob(jobId);
      const updated = await updater(job);
      return writeJob(updated || job);
    });

  const queued = next.finally(() => {
    if (jobLocks.get(jobId) === queued) {
      jobLocks.delete(jobId);
    }
  });
  jobLocks.set(jobId, queued);

  return next;
}

export function appendLog(job, message) {
  job.log = Array.isArray(job.log) ? job.log : [];
  job.log.push({
    at: new Date().toISOString(),
    message
  });
}

export function toPublicJob(job) {
  return {
    schemaVersion: job.schemaVersion,
    id: job.id,
    status: job.status,
    phase: job.phase,
    progress: job.progress,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    config: job.config,
    stages: job.stages || {},
    availableResults: job.availableResults || {},
    metrics: job.metrics || {},
    organizedTranscript: publicOrganizedTranscript(job.organizedTranscript),
    files: toPublicOutputFiles(job.files?.outputs),
    segments: (job.segments || []).map((segment) => ({
      index: segment.index,
      status: segment.status,
      timeRange: segment.timeRange,
      summary: segment.result?.summary || "",
      transcript: segment.result?.transcript || "",
      topics: segment.result?.topics || [],
      decisions: segment.result?.decisions || [],
      actionItems: segment.result?.action_items || [],
      openQuestions: segment.result?.open_questions || [],
      risks: segment.result?.risks || [],
      uncertainParts: segment.result?.uncertain_parts || [],
      alignmentQuality: segment.alignmentQuality || null,
      speakers: segment.speakers || [],
      speakerSegments: segment.speakerSegments || [],
      speakerTurns: segment.speakerTurns || [],
      sourceSpeakerTurns: segment.sourceSpeakerTurns || [],
      removedSpeakerTurns: segment.removedSpeakerTurns || [],
      error: segment.error?.message || ""
    })),
    control: job.control || { pauseRequested: false },
    diarization: job.diarization || {
      provider: "none",
      model: null,
      speakers: [],
      segments: []
    },
    diarizationStatus: job.diarizationStatus || {
      enabled: false,
      status: "disabled",
      phase: "disabled",
      elapsedSeconds: 0
    },
    sourceSeparation: job.sourceSeparation || {
      status: "not_checked",
      provider: "none",
      message: ""
    },
    transcriptPolish: job.transcriptPolish || {
      enabled: false,
      status: "not_started",
      batches: 0,
      polishedItems: 0,
      error: null
    },
    transcriptOrganization: job.transcriptOrganization || {
      enabled: false,
      status: "not_started",
      batches: 0,
      completedBatches: 0,
      fallbackBatches: 0,
      organizedTurns: 0,
      pendingTurns: 0,
      removedDuplicateTurns: 0,
      errors: []
    },
    punctuationProcessing: publicPunctuationProcessing(job.punctuationProcessing),
    mediaDetection: job.mediaDetection || { status: "disabled", candidates: [], ranges: [] },
    textRepository: job.textRepository || null,
    minutes: job.minutes || null,
    minutesDraft: job.minutesDraft || null,
    usage: job.usage,
    error: job.error,
    log: limitLog(job.log)
  };
}

export function toPublicJobSummary(job) {
  return {
    schemaVersion: job.schemaVersion,
    id: job.id,
    status: job.status,
    phase: job.phase,
    progress: job.progress,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    config: job.config,
    stages: job.stages || {},
    availableResults: job.availableResults || {},
    metrics: job.metrics || {},
    organizedTranscript: publicOrganizedTranscript(job.organizedTranscript),
    files: toPublicOutputFiles(job.files?.outputs),
    segments: (job.segments || []).map((segment) => ({
      index: segment.index,
      status: segment.status,
      timeRange: segment.timeRange,
      error: segment.error?.message || ""
    })),
    control: job.control || { pauseRequested: false },
    diarizationStatus: job.diarizationStatus || {
      enabled: false,
      status: "disabled",
      phase: "disabled",
      elapsedSeconds: 0
    },
    transcriptPolish: job.transcriptPolish || {
      enabled: false,
      status: "not_started",
      batches: 0,
      polishedItems: 0,
      error: null
    },
    transcriptOrganization: job.transcriptOrganization || {
      enabled: false,
      status: "not_started",
      batches: 0,
      completedBatches: 0,
      fallbackBatches: 0,
      organizedTurns: 0,
      pendingTurns: 0,
      removedDuplicateTurns: 0,
      errors: []
    },
    punctuationProcessing: publicPunctuationProcessing(job.punctuationProcessing),
    mediaDetection: job.mediaDetection || { status: "disabled", candidates: [], ranges: [] },
    textRepository: job.textRepository || null,
    minutes: null,
    minutesDraft: null,
    usage: job.usage,
    error: job.error,
    log: limitLog(job.log, 5)
  };
}

function toPublicOutputFiles(outputs = {}) {
  const publicFiles = {};
  for (const [key, value] of Object.entries(outputs || {})) {
    if (value) {
      publicFiles[key] = key;
    }
  }
  return publicFiles;
}

function publicOrganizedTranscript(value = {}) {
  return {
    activeRevisionId: value.activeRevisionId || null,
    revisions: (value.revisions || []).map((revision) => ({
      revisionId: revision.revisionId,
      createdAt: revision.createdAt,
      model: revision.model || null
    }))
  };
}

function publicPunctuationProcessing(value = {}) {
  if (!value || !Object.keys(value).length) {
    return {
      enabled: false,
      status: "not_started",
      ruleCleanedTurns: 0,
      mergedFragments: 0,
      acceptedTurns: 0,
      rejectedTurns: 0,
      failedBatches: 0
    };
  }
  const { rawResponses: _rawResponses, ...publicValue } = value || {};
  return {
    enabled: true,
    status: "pending",
    ruleCleanedTurns: 0,
    mergedFragments: 0,
    acceptedTurns: 0,
    rejectedTurns: 0,
    failedBatches: 0,
    ...publicValue
  };
}

function limitLog(log = [], maxEntries = 120) {
  return Array.isArray(log) ? log.slice(-maxEntries) : [];
}

function eventJobPayload(job) {
  return {
    id: job.id,
    status: job.status,
    phase: job.phase,
    progress: job.progress,
    stages: job.stages || {},
    availableResults: job.availableResults || {},
    updatedAt: job.updatedAt,
    error: job.error || null
  };
}

export async function listJobs() {
  await ensureBaseDirs();
  const entries = await fs.readdir(jobsDir, { withFileTypes: true });
  const jobs = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      jobs.push(await readJob(entry.name));
    } catch {
      // Ignore partial folders.
    }
  }

  return jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function deleteJob(jobId) {
  await ensureBaseDirs();
  const job = await readJob(jobId);
  if (isActiveJob(job)) {
    const error = new Error("任务正在处理，不能直接删除。请先暂停或等待完成。");
    error.status = 409;
    throw error;
  }

  await fs.rm(jobDir(jobId), { recursive: true, force: true });
  jobLocks.delete(jobId);
  return job;
}

export function isActiveJob(job) {
  return ["queued", "running", "pausing", "waiting_diarization"].includes(job?.status || "");
}

export async function readAppSettings() {
  await ensureBaseDirs();

  try {
    return normalizeAppSettings(await readJsonFileWithRetry(appSettingsFile));
  } catch (error) {
    if (error.code === "ENOENT") {
      return {};
    }
    throw error;
  }
}

export async function writeAppSettings(settings) {
  await ensureBaseDirs();
  const normalized = normalizeAppSettings(settings);
  await writeJsonFileAtomic(appSettingsFile, normalized);
  return normalized;
}

async function readJsonFileWithRetry(filePath, attempts = 5) {
  let lastError = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const raw = await fs.readFile(filePath, "utf8");
      return JSON.parse(raw);
    } catch (error) {
      if (error.code === "ENOENT" || error.name !== "SyntaxError" || attempt === attempts - 1) {
        throw error;
      }

      lastError = error;
      await sleep(25 * (attempt + 1));
    }
  }

  throw lastError;
}

async function writeJsonFileAtomic(filePath, value) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });

  const tempPath = path.join(
    dir,
    `${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
  );
  const payload = `${JSON.stringify(value, null, 2)}\n`;

  try {
    await fs.writeFile(tempPath, payload, "utf8");
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeAppSettings(settings = {}) {
  const normalized = {};

  for (const key of [
    "meetingTitle",
    "transcriptionProvider",
    "transcriptionModel",
    "transcriptPolishModel",
    "punctuationModel",
    "minutesModel",
    "minutesPrompt",
    "transcriptPolishPrompt",
    "baseUrl",
    "apiKey",
    "localQwenAsrBaseUrl",
    "localQwenAsrModel",
    "localQwenAsrApiKey",
    "repositoryRoot"
  ]) {
    if (typeof settings[key] === "string" && settings[key].trim()) {
      normalized[key] = settings[key].trim();
    }
  }

  if (typeof settings.outputLanguage === "string" && settings.outputLanguage.trim()) {
    normalized.outputLanguage = settings.outputLanguage.trim();
  }

  if (typeof settings.diarizationProvider === "string" && settings.diarizationProvider.trim()) {
    normalized.diarizationProvider = settings.diarizationProvider.trim();
  }

  if (typeof settings.diarizationMode === "string" && settings.diarizationMode.trim()) {
    normalized.diarizationMode = settings.diarizationMode.trim();
  }

  if (typeof settings.diarizationDevice === "string" && settings.diarizationDevice.trim()) {
    normalized.diarizationDevice = settings.diarizationDevice.trim();
  }

  if (typeof settings.profile === "string") {
    normalized.profile = settings.profile === "quality" ? "quality" : "fast";
  }

  if (typeof settings.processingMode === "string") {
    normalized.processingMode = settings.processingMode === "transcription_only" ? "transcription_only" : "full";
  }

  if (settings.segmentMinutes !== undefined && settings.segmentMinutes !== null && settings.segmentMinutes !== "") {
    normalized.segmentMinutes = clampSetting(Number(settings.segmentMinutes), 1, 4, 4);
  }

  if (settings.transcriptPolishConcurrency !== undefined && settings.transcriptPolishConcurrency !== null && settings.transcriptPolishConcurrency !== "") {
    normalized.transcriptPolishConcurrency = clampSetting(Number(settings.transcriptPolishConcurrency), 1, 8, 3);
  }

  if (settings.localQwenAsrConcurrency !== undefined && settings.localQwenAsrConcurrency !== null && settings.localQwenAsrConcurrency !== "") {
    normalized.localQwenAsrConcurrency = clampSetting(Number(settings.localQwenAsrConcurrency), 1, 2, 1);
  }

  if (settings.speakerCount !== undefined && settings.speakerCount !== null && settings.speakerCount !== "") {
    normalized.speakerCount = clampSetting(Number(settings.speakerCount), 0, 12, 0);
  }

  if (settings.diarizationTimeoutMinutes !== undefined && settings.diarizationTimeoutMinutes !== null && settings.diarizationTimeoutMinutes !== "") {
    normalized.diarizationTimeoutMinutes = clampSetting(Number(settings.diarizationTimeoutMinutes), 5, 120, 30);
  }

  normalized.repositoryRoot = normalized.repositoryRoot || defaultRepositoryRoot;
  normalized.enableTranscriptOrganization = booleanSetting(settings.enableTranscriptOrganization, false);
  normalized.punctuationModelEnabled = booleanSetting(settings.punctuationModelEnabled, true);
  normalized.keepIntermediateFiles = booleanSetting(settings.keepIntermediateFiles, false);
  normalized.autoWriteMarkdown = booleanSetting(settings.autoWriteMarkdown, true);
  normalized.defaultExportFormats = normalizeExportFormats(settings.defaultExportFormats);

  return normalized;
}

function clampSetting(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function booleanSetting(value, fallback) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (["true", "1", "yes", "on"].includes(value.toLowerCase())) return true;
    if (["false", "0", "no", "off"].includes(value.toLowerCase())) return false;
  }
  return fallback;
}

function normalizeExportFormats(value) {
  const allowed = new Set(["markdown", "json"]);
  const source = Array.isArray(value) ? value : String(value || "").split(",");
  const formats = source.map((item) => String(item || "").trim()).filter((item) => allowed.has(item));
  return formats.length ? [...new Set(formats)] : ["markdown", "json"];
}
