import express from "express";
import multer from "multer";
import ffmpegPath from "ffmpeg-static";
import fs from "node:fs/promises";
import path from "node:path";
import { appConfig } from "./config.js";
import { splitAudio, assertSupportedAudio, cutAudioClip } from "./audio.js";
import { runDiarizationWithStatus } from "./diarization.js";
import { buildAlignedSpeakerSegments } from "./alignment.js";
import { applySupplementalTranscript, selectSupplementalTranscriptionCandidates } from "./supplementalTranscription.js";
import {
  applyPunctuationModelResult,
  buildPunctuationBatches,
  buildPunctuationRetryBatches,
  cleanAndMergeTranscriptSegments,
  punctuationBatchCharacterCount,
  punctuationPrompt
} from "./punctuationProcessor.js";
import { buildActionItemsMarkdown, buildMinutesMarkdown, buildTranscriptMarkdown } from "./markdown.js";
import {
  DEFAULT_TRANSCRIPT_POLISH_PROMPT_TEMPLATE,
  DEFAULT_MERGE_PROMPT_TEMPLATE,
  mergePrompt,
  segmentPrompt,
  dialogueOrganizationPrompt
} from "./prompts.js";
import {
  applyDialogueOrganizationResults,
  buildDialogueOrganizationBatches,
  buildFallbackOrganizationResult,
  collectKnownSpeakers,
  mapWithConcurrency,
  retryTransientTask,
  snapshotSourceSpeakerTurns,
  speakerOptionsForPrompt,
  updateOrganizedSpeakerTurn,
  validateDialogueOrganization
} from "./dialogueOrganizer.js";
import {
  appendLog,
  appendJobEvent,
  createJobId,
  createJobRecord,
  deleteJob,
  ensureBaseDirs,
  appRoot,
  dataDir,
  jobDir,
  listJobs,
  readAppSettings,
  readJob,
  subscribeJobEvents,
  toPublicJob,
  toPublicJobSummary,
  updateJob,
  tmpDir,
  writeAppSettings,
  writeJob
} from "./storage.js";
import { recordRequest, setJobStage } from "./jobModel.js";
import { applyOrganizedRevision, readTranscriptView, saveOrganizedRevision } from "./transcriptVersions.js";
import { detectCapabilities } from "./capabilities.js";
import { toMeetingTranscriptV1 } from "./integrationResult.js";
import { removeMeetingRepository, syncMeetingRepository } from "./textRepository.js";
import { OpenRouterAdapter } from "./providers/openrouter.js";
import { LocalQwenAsrAdapter } from "./providers/localQwenAsr.js";
import { LocalQwenAsrManager } from "./localQwenAsrManager.js";
import { LocalDiarizationManager } from "./localDiarizationManager.js";
import { partitionHybridTranscriptionSegments } from "./hybridTranscription.js";
import {
  applyMediaRangesToSegments,
  buildMediaCandidates,
  createMediaRange,
  updateMediaRange
} from "./mediaDetection.js";
import { citationsFor, clearConversation, createConversation, deleteConversation, findRelevantTurns, getActions, getConversation, getParticipants, getSearchIndex, getTopics, listConversations, normalizeContexts, promptForAssistant, rebuildTopics, renameConversation, saveConversation, updateAction, updateParticipant } from "./assistantStore.js";

await ensureBaseDirs();

const localQwenAsrManager = new LocalQwenAsrManager({
  rootDir: path.join(dataDir, "local-qwen-asr"),
  pythonCommand: process.env.PYTHON_PATH || "python3",
  ffmpegPath,
  serverScript: path.join(appRoot, "scripts", "local_asr_server.py")
});

const localDiarizationManager = new LocalDiarizationManager({
  rootDir: path.join(dataDir, "local-diarization"),
  runtimeDir: path.join(appRoot, ".venv-pyannote"),
  requirementsFile: path.join(appRoot, "scripts", "diarization", "requirements-pyannote.txt"),
  bootstrapPython: process.env.PYANNOTE_BOOTSTRAP_PYTHON || "",
  modelScopePaths: [path.join(dataDir, "local-qwen-asr", "venv", "bin", "modelscope")]
});

function sse(res, event, payload) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

const app = express();
const assistantRuns = new Map();
const isProduction = process.env.NODE_ENV === "production";
const clientDistDir = path.join(appRoot, "dist");
const hasClientDist = await pathExists(path.join(clientDistDir, "index.html"));
const upload = multer({
  dest: tmpDir,
  limits: {
    fileSize: 1024 * 1024 * 1024
  }
});

app.use(express.json({ limit: "1mb" }));

if (isProduction || hasClientDist) {
  app.use(express.static(clientDistDir));
}

app.get("/api/config", async (req, res, next) => {
  try {
    const settings = await readAppSettings();
    res.json(toPublicSettings(settings));
  } catch (error) {
    next(error);
  }
});

app.get("/api/capabilities", async (req, res, next) => {
  try {
    const settings = await readAppSettings();
    res.json(await detectCapabilities({ settings, localAsr: localQwenAsrManager }));
  } catch (error) {
    next(error);
  }
});

app.get("/api/settings", async (req, res, next) => {
  try {
    const settings = await readAppSettings();
    res.json(toPublicSettings(settings));
  } catch (error) {
    next(error);
  }
});

app.put("/api/settings", async (req, res, next) => {
  try {
    const current = await readAppSettings();
    const nextSettings = {
      ...current,
      meetingTitle: stringOrCurrent(req.body.meetingTitle, current.meetingTitle),
      transcriptionProvider: stringOrCurrent(req.body.transcriptionProvider, current.transcriptionProvider),
      transcriptionModel: stringOrCurrent(req.body.transcriptionModel, current.transcriptionModel),
      transcriptPolishModel: stringOrCurrent(req.body.transcriptPolishModel, current.transcriptPolishModel),
      punctuationModel: stringOrCurrent(req.body.punctuationModel, current.punctuationModel),
      minutesModel: stringOrCurrent(req.body.minutesModel, current.minutesModel),
      minutesPrompt: stringOrCurrent(req.body.minutesPrompt, current.minutesPrompt || DEFAULT_MERGE_PROMPT_TEMPLATE),
      transcriptPolishPrompt: stringOrCurrent(req.body.transcriptPolishPrompt, current.transcriptPolishPrompt || DEFAULT_TRANSCRIPT_POLISH_PROMPT_TEMPLATE),
      baseUrl: stringOrCurrent(req.body.baseUrl, current.baseUrl),
      localQwenAsrBaseUrl: stringOrCurrent(req.body.localQwenAsrBaseUrl, current.localQwenAsrBaseUrl),
      localQwenAsrModel: stringOrCurrent(req.body.localQwenAsrModel, current.localQwenAsrModel),
      localQwenAsrConcurrency: 1,
      outputLanguage: stringOrCurrent(req.body.outputLanguage, current.outputLanguage),
      diarizationProvider: stringOrCurrent(req.body.diarizationProvider, current.diarizationProvider),
      diarizationMode: stringOrCurrent(req.body.diarizationMode, current.diarizationMode),
      diarizationDevice: stringOrCurrent(req.body.diarizationDevice, current.diarizationDevice),
      profile: stringOrCurrent(req.body.profile, current.profile),
      processingMode: stringOrCurrent(req.body.processingMode, current.processingMode),
      enableTranscriptOrganization: booleanOrCurrent(req.body.enableTranscriptOrganization, current.enableTranscriptOrganization ?? false),
      punctuationModelEnabled: booleanOrCurrent(req.body.punctuationModelEnabled, current.punctuationModelEnabled ?? true),
      repositoryRoot: stringOrCurrent(req.body.repositoryRoot, current.repositoryRoot),
      keepIntermediateFiles: booleanOrCurrent(req.body.keepIntermediateFiles, current.keepIntermediateFiles),
      autoWriteMarkdown: booleanOrCurrent(req.body.autoWriteMarkdown, current.autoWriteMarkdown),
      defaultExportFormats: exportFormatsOrCurrent(req.body.defaultExportFormats, current.defaultExportFormats),
      segmentMinutes: req.body.segmentMinutes ?? current.segmentMinutes,
      transcriptPolishConcurrency: clamp(Number(req.body.transcriptPolishConcurrency ?? current.transcriptPolishConcurrency ?? appConfig.processing.transcriptPolishConcurrency), 1, 8),
      speakerCount: req.body.speakerCount ?? current.speakerCount,
      containsPlayedMedia: booleanOrCurrent(req.body.containsPlayedMedia, current.containsPlayedMedia ?? false),
      participantCount: clamp(Number(req.body.participantCount ?? current.participantCount ?? 0), 0, 20),
      diarizationTimeoutMinutes: req.body.diarizationTimeoutMinutes ?? current.diarizationTimeoutMinutes
    };
    nextSettings.localQwenAsrConcurrency = 1;

    if (req.body.clearApiKey) {
      delete nextSettings.apiKey;
    } else if (typeof req.body.apiKey === "string" && req.body.apiKey.trim()) {
      nextSettings.apiKey = req.body.apiKey.trim();
    }

    if (req.body.clearLocalQwenAsrApiKey) {
      delete nextSettings.localQwenAsrApiKey;
    } else if (typeof req.body.localQwenAsrApiKey === "string" && req.body.localQwenAsrApiKey.trim()) {
      nextSettings.localQwenAsrApiKey = req.body.localQwenAsrApiKey.trim();
    }

    const saved = await writeAppSettings(nextSettings);
    res.json(toPublicSettings(saved));
  } catch (error) {
    next(error);
  }
});

app.get("/api/local-asr/status", async (req, res) => {
  const settings = await readAppSettings();
  const adapter = new LocalQwenAsrAdapter({
    baseUrl: settings.localQwenAsrBaseUrl || appConfig.localQwenAsr.baseUrl,
    model: settings.localQwenAsrModel || appConfig.localQwenAsr.model,
    apiKey: settings.localQwenAsrApiKey || appConfig.localQwenAsr.apiKey
  });
  try {
    res.json(await adapter.checkStatus());
  } catch (error) {
    res.status(503).json({
      status: "unavailable",
      provider: "local_qwen_mlx",
      baseUrl: adapter.baseUrl,
      model: adapter.model,
      error: error.message || "本地 Qwen3-ASR 服务不可用。"
    });
  }
});

app.get("/api/local-asr/manager", async (req, res, next) => {
  try {
    const settings = await readAppSettings();
    res.json(await localQwenAsrManager.getStatus({ profile: String(req.query.profile || settings.profile || "fast"), concurrency: settings.localQwenAsrConcurrency || 1 }));
  } catch (error) {
    next(error);
  }
});

app.post("/api/local-asr/prepare", async (req, res, next) => {
  try {
    const settings = await readAppSettings();
    const profile = String(req.body?.profile || settings.profile || "fast") === "quality" ? "quality" : "fast";
    localQwenAsrManager.selectProfile(profile);
    const apiKey = settings.localQwenAsrApiKey || appConfig.localQwenAsr.apiKey || localQwenAsrManager.createAccessToken();
    const status = await localQwenAsrManager.startPrepare({ profile });
    await writeAppSettings({
      ...settings,
      transcriptionProvider: settings.transcriptionProvider === "hybrid_local_openrouter" ? "hybrid_local_openrouter" : "local_qwen_mlx",
      profile,
      localQwenAsrBaseUrl: localQwenAsrManager.baseUrl,
      localQwenAsrModel: status.model,
      localQwenAsrApiKey: apiKey
    });
    res.status(202).json(status);
  } catch (error) {
    next(error);
  }
});

app.post("/api/local-asr/start", async (req, res, next) => {
  try {
    const settings = await readAppSettings();
    const profile = String(req.body?.profile || settings.profile || "fast") === "quality" ? "quality" : "fast";
    localQwenAsrManager.selectProfile(profile);
    const apiKey = settings.localQwenAsrApiKey || appConfig.localQwenAsr.apiKey || localQwenAsrManager.createAccessToken();
    const concurrency = 1;
    const status = await localQwenAsrManager.startService({ apiKey, profile, concurrency });
    await writeAppSettings({
      ...settings,
      transcriptionProvider: settings.transcriptionProvider === "hybrid_local_openrouter" ? "hybrid_local_openrouter" : "local_qwen_mlx",
      profile,
      localQwenAsrBaseUrl: localQwenAsrManager.baseUrl,
      localQwenAsrModel: status.model,
      localQwenAsrConcurrency: concurrency,
      localQwenAsrApiKey: apiKey
    });
    res.status(202).json(status);
  } catch (error) {
    next(error);
  }
});

app.post("/api/local-asr/stop", async (req, res, next) => {
  try {
    res.json(await localQwenAsrManager.stopService());
  } catch (error) {
    next(error);
  }
});

app.get("/api/local-diarization/manager", async (req, res, next) => {
  try {
    res.json(await localDiarizationManager.getStatus());
  } catch (error) {
    next(error);
  }
});

app.post("/api/local-diarization/prepare", async (req, res, next) => {
  try {
    res.status(202).json(await localDiarizationManager.startPrepare());
  } catch (error) {
    next(error);
  }
});

app.get("/api/jobs", async (req, res, next) => {
  try {
    const jobs = await listJobs();
    res.json(jobs.slice(0, 20).map(toPublicJobSummary));
  } catch (error) {
    next(error);
  }
});

app.delete("/api/jobs", async (req, res, next) => {
  try {
    const jobIds = Array.isArray(req.body?.jobIds)
      ? [...new Set(req.body.jobIds.map((id) => String(id || "").trim()).filter(Boolean))]
      : [];

    if (!jobIds.length) {
      res.status(400).json({ error: "请选择要删除的会议任务。" });
      return;
    }

    const deletedJobIds = [];
    const failed = [];

    for (const jobId of jobIds) {
      try {
        const deletedJob = await deleteJob(jobId);
        await removeMeetingRepository(deletedJob);
        deletedJobIds.push(jobId);
      } catch (error) {
        failed.push({ id: jobId, error: error.message || "删除失败。" });
      }
    }

    res.json({ deletedJobIds, failed });
  } catch (error) {
    next(error);
  }
});

app.get("/api/jobs/:jobId", async (req, res, next) => {
  try {
    const job = await readJob(req.params.jobId);
    res.json(toPublicJob(job));
  } catch (error) {
    next(error);
  }
});

app.get("/api/jobs/:jobId/events", async (req, res, next) => {
  try {
    const job = await readJob(req.params.jobId);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    sse(res, "snapshot", toPublicJob(job));
    const unsubscribe = subscribeJobEvents(job.id, async () => {
      try {
        sse(res, "job.updated", toPublicJob(await readJob(job.id)));
      } catch {
        // The browser will receive the latest state after reconnecting.
      }
    });
    const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 15000);
    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/jobs/:jobId/transcripts", async (req, res, next) => {
  try {
    const job = await readJob(req.params.jobId);
    res.json(await readTranscriptView(job, String(req.query.view || "source"), String(req.query.revisionId || "")));
  } catch (error) {
    next(error);
  }
});

app.post("/api/jobs/:jobId/organized/revert", async (req, res, next) => {
  try {
    const job = await updateJob(req.params.jobId, async (current) => applyOrganizedRevision(current, String(req.body?.revisionId || "")));
    await refreshDiarizationOutputs(job.id);
    res.json(toPublicJob(job));
  } catch (error) {
    next(error);
  }
});

app.post("/api/jobs/:jobId/stages/:stage/retry", async (req, res, next) => {
  try {
    const accepted = await retryJobStage(req.params.jobId, req.params.stage, req.body || {});
    res.status(202).json(toPublicJob(accepted));
  } catch (error) {
    next(error);
  }
});

app.get("/api/jobs/:jobId/assistant/topics", async (req, res, next) => { try { res.json(await getTopics(await readJob(req.params.jobId))); } catch (error) { next(error); } });
app.post("/api/jobs/:jobId/assistant/topics/rebuild", async (req, res, next) => { try { res.json(await rebuildTopics(await readJob(req.params.jobId))); } catch (error) { next(error); } });
app.get("/api/jobs/:jobId/assistant/participants", async (req, res, next) => { try { res.json(await getParticipants(await readJob(req.params.jobId))); } catch (error) { next(error); } });
app.put("/api/jobs/:jobId/assistant/participants/:participantId", async (req, res, next) => { try { res.json(await updateParticipant(await readJob(req.params.jobId), req.params.participantId, req.body || {})); } catch (error) { next(error); } });
app.get("/api/jobs/:jobId/assistant/actions", async (req, res, next) => { try { res.json(await getActions(await readJob(req.params.jobId))); } catch (error) { next(error); } });
app.put("/api/jobs/:jobId/assistant/actions/:actionId", async (req, res, next) => { try { res.json(await updateAction(await readJob(req.params.jobId), req.params.actionId, req.body || {})); } catch (error) { next(error); } });
app.get("/api/jobs/:jobId/assistant/search-index", async (req, res, next) => { try { res.json(await getSearchIndex(await readJob(req.params.jobId))); } catch (error) { next(error); } });
app.get("/api/jobs/:jobId/assistant/conversations", async (req, res, next) => { try { res.json(await listConversations(req.params.jobId)); } catch (error) { next(error); } });
app.post("/api/jobs/:jobId/assistant/conversations", async (req, res, next) => { try { res.status(201).json(await createConversation(req.params.jobId, req.body?.title)); } catch (error) { next(error); } });
app.get("/api/jobs/:jobId/assistant/conversations/:conversationId", async (req, res, next) => { try { res.json(await getConversation(req.params.jobId, req.params.conversationId)); } catch (error) { next(error); } });
app.put("/api/jobs/:jobId/assistant/conversations/:conversationId", async (req, res, next) => { try { res.json(await renameConversation(req.params.jobId, req.params.conversationId, req.body?.title)); } catch (error) { next(error); } });
app.delete("/api/jobs/:jobId/assistant/conversations/:conversationId", async (req, res, next) => { try { await deleteConversation(req.params.jobId, req.params.conversationId); res.status(204).end(); } catch (error) { next(error); } });
app.post("/api/jobs/:jobId/assistant/conversations/:conversationId/clear", async (req, res, next) => { try { res.json(await clearConversation(req.params.jobId, req.params.conversationId)); } catch (error) { next(error); } });
app.post("/api/jobs/:jobId/assistant/runs/:runId/cancel", (req, res) => { const run = assistantRuns.get(req.params.runId); if (!run) return res.status(404).json({ error: "没有找到正在生成的回答。" }); run.controller.abort(); res.status(202).json({ runId: req.params.runId, cancelled: true }); });
app.post("/api/jobs/:jobId/assistant/conversations/:conversationId/messages", async (req, res, next) => {
  try {
    const question = String(req.body?.content || "").trim().slice(0, 3000); if (!question) return res.status(400).json({ error: "请输入要询问的会议内容。" });
    const settings = await readAppSettings(); const job = await readJob(req.params.jobId); const apiKey = String(settings.apiKey || appConfig.openRouter.apiKey || "").trim();
    if (!apiKey) return res.status(412).json({ error: "请先在设置中填写 OpenRouter API key，再使用 AI 助手。" });
    const topics = await getTopics(job); const contexts = normalizeContexts(req.body?.contextSnapshot, topics); const conversation = await getConversation(job.id, req.params.conversationId);
    const userMessage = { messageId: `msg_${crypto.randomUUID()}`, role: "user", content: question, contextSnapshot: contexts, transcriptVersion: Date.parse(job.updatedAt), createdAt: new Date().toISOString() };
    conversation.messages.push(userMessage); if (conversation.title === "新对话") conversation.title = question.slice(0, 24); await saveConversation(job.id, conversation);
    const sourceTurns = findRelevantTurns(job, question, contexts, topics); if (!sourceTurns.length) return res.status(422).json({ error: "当前会议内容中没有找到明确依据。" });
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8"); res.setHeader("Cache-Control", "no-cache, no-transform"); res.flushHeaders?.();
    const runId = `run_${crypto.randomUUID()}`; const run = { controller: new AbortController() }; assistantRuns.set(runId, run); sse(res, "meta", { runId, conversationId: conversation.conversationId, userMessage });
    const provider = new OpenRouterAdapter({
      apiKey,
      baseUrl: job.config.baseUrl || settings.baseUrl || appConfig.openRouter.baseUrl,
      transcriptionModel: job.config.transcriptionModel,
      transcriptPolishModel: job.config.transcriptPolishModel,
      minutesModel: job.config.minutesModel || settings.minutesModel || appConfig.openRouter.defaultMinutesModel,
      appUrl: appConfig.openRouter.appUrl,
      transcriptionTimeoutMs: appConfig.openRouter.transcriptionTimeoutMs,
      chatTimeoutMs: appConfig.openRouter.chatTimeoutMs,
      transcriptionRetries: appConfig.openRouter.transcriptionRetries
    });
    const result = await provider.chat({ messages: [{ role: "system", content: "你是严谨的会议内容 AI 助手。" }, { role: "user", content: promptForAssistant(question, sourceTurns, contexts, conversation.messages.slice(0, -1)) }] }, provider.minutesModel, { signal: run.controller.signal });
    const content = result.content.trim(); for (const delta of content.match(/.{1,80}(?:\s|$)|.{1,80}/g) || [content]) { sse(res, "delta", { content: delta }); await new Promise((resolve) => setImmediate(resolve)); }
    const citations = citationsFor(sourceTurns); for (const citation of citations) sse(res, "citation", citation);
    const message = { messageId: `msg_${crypto.randomUUID()}`, role: "assistant", content, citations, contextSnapshot: contexts, transcriptVersion: Date.parse(job.updatedAt), createdAt: new Date().toISOString() }; conversation.messages.push(message); await saveConversation(job.id, conversation); sse(res, "done", { message }); res.end(); assistantRuns.delete(runId);
  } catch (error) { if (!res.headersSent) return next(error); sse(res, "error", { error: error.message || "模型问答失败。" }); res.end(); }
});

app.put("/api/jobs/:jobId/speaker-turns/:turnId", async (req, res, next) => {
  try {
    const action = String(req.body?.action || "").trim();
    const speakerId = String(req.body?.speakerId || "").trim() || null;
    await updateJob(req.params.jobId, async (current) => {
      const knownSpeakers = collectKnownSpeakers(current.segments, current.diarization);
      const turn = updateOrganizedSpeakerTurn(
        current.segments,
        req.params.turnId,
        action,
        speakerId,
        knownSpeakers
      );
      appendLog(current, action === "assign"
        ? `人工将整理行 ${turn.turnId} 改派为 ${turn.label}。`
        : action === "confirm"
          ? `人工确认整理行 ${turn.turnId}。`
          : `整理行 ${turn.turnId} 已恢复模型结果。`);
      return current;
    });
    await refreshDiarizationOutputs(req.params.jobId);
    res.json(toPublicJob(await readJob(req.params.jobId)));
  } catch (error) {
    if (/请选择已有说话人|未知的说话人操作/.test(error.message || "")) error.status = 400;
    if (/找不到要修改/.test(error.message || "")) error.status = 404;
    next(error);
  }
});

app.post("/api/jobs/:jobId/speakers/:action", async (req, res, next) => {
  try {
    const action = String(req.params.action || "");
    if (!["merge", "swap"].includes(action)) {
      const error = new Error("说话人操作只支持 merge 或 swap。");
      error.status = 400;
      throw error;
    }
    const first = String(req.body?.sourceSpeakerId || req.body?.firstSpeakerId || "").trim();
    const second = String(req.body?.targetSpeakerId || req.body?.secondSpeakerId || "").trim();
    if (!first || !second || first === second) {
      const error = new Error("请选择两个不同的匿名说话人。");
      error.status = 400;
      throw error;
    }
    const job = await updateJob(req.params.jobId, async (current) => {
      applySpeakerOperation(current, action, first, second);
      appendLog(current, action === "merge" ? `已把 ${first} 合并到 ${second}。` : `已互换 ${first} 和 ${second}。`);
      return current;
    });
    await refreshDiarizationOutputs(job.id);
    res.json(toPublicJob(job));
  } catch (error) {
    next(error);
  }
});

app.post("/api/jobs/:jobId/media-detection/rebuild", async (req, res, next) => {
  try {
    const job = await updateJob(req.params.jobId, async (current) => {
      const previous = new Map((current.mediaDetection?.candidates || []).map((candidate) => [candidate.candidateId, candidate]));
      const candidates = buildMediaCandidates({
        diarization: current.diarization,
        participantCount: current.config?.participantCount || 0
      }).map((candidate) => ({
        ...candidate,
        status: previous.get(candidate.candidateId)?.status || candidate.status,
        rangeId: previous.get(candidate.candidateId)?.rangeId || null
      }));
      current.config.containsPlayedMedia = true;
      current.mediaDetection = {
        ...(current.mediaDetection || {}),
        status: "ready",
        candidates,
        ranges: current.mediaDetection?.ranges || [],
        rebuiltAt: new Date().toISOString()
      };
      appendLog(current, `已重新生成 ${candidates.length} 个疑似媒体区间，候选未自动应用。`);
      return current;
    });
    res.json(toPublicJob(job));
  } catch (error) {
    next(error);
  }
});

app.post("/api/jobs/:jobId/media-ranges", async (req, res, next) => {
  try {
    const job = await updateJob(req.params.jobId, async (current) => {
      const candidateId = String(req.body?.candidateId || "").trim();
      const candidate = (current.mediaDetection?.candidates || []).find((item) => item.candidateId === candidateId);
      if (req.body?.action === "reject") {
        if (!candidate) throw httpError("没有找到要拒绝的媒体候选。", 404);
        candidate.status = "rejected";
        candidate.reviewedAt = new Date().toISOString();
        appendLog(current, `已拒绝媒体候选 ${candidateId}。`);
        return current;
      }
      const ranges = current.mediaDetection?.ranges || [];
      const range = createMediaRange({
        ...req.body,
        start: req.body?.start ?? candidate?.start,
        end: req.body?.end ?? candidate?.end,
        source: candidate ? "candidate" : "manual",
        candidateId: candidateId || null
      }, ranges);
      ranges.push(range);
      current.mediaDetection = {
        ...(current.mediaDetection || {}),
        status: "ready",
        ranges
      };
      if (candidate) {
        candidate.status = "confirmed";
        candidate.rangeId = range.rangeId;
        candidate.reviewedAt = new Date().toISOString();
      }
      current.segments = applyMediaRangesToSegments(current.segments, ranges);
      appendLog(current, `已确认媒体范围 ${formatSecondsMs(range.start)}-${formatSecondsMs(range.end)}。`);
      return current;
    });
    await clearAssistantDerivedData(job.id);
    await refreshDiarizationOutputs(job.id);
    res.status(201).json(toPublicJob(job));
  } catch (error) {
    next(error);
  }
});

app.put("/api/jobs/:jobId/media-ranges/:rangeId", async (req, res, next) => {
  try {
    const job = await updateJob(req.params.jobId, async (current) => {
      const ranges = current.mediaDetection?.ranges || [];
      const index = ranges.findIndex((item) => item.rangeId === req.params.rangeId);
      if (index < 0) throw httpError("没有找到要修改的媒体范围。", 404);
      ranges[index] = updateMediaRange(ranges[index], req.body || {});
      current.segments = applyMediaRangesToSegments(current.segments, ranges);
      appendLog(current, `已修改媒体范围 ${req.params.rangeId}。`);
      return current;
    });
    await clearAssistantDerivedData(job.id);
    await refreshDiarizationOutputs(job.id);
    res.json(toPublicJob(job));
  } catch (error) {
    next(error);
  }
});

app.delete("/api/jobs/:jobId/media-ranges/:rangeId", async (req, res, next) => {
  try {
    const job = await updateJob(req.params.jobId, async (current) => {
      const ranges = current.mediaDetection?.ranges || [];
      const range = ranges.find((item) => item.rangeId === req.params.rangeId);
      if (!range) throw httpError("没有找到要删除的媒体范围。", 404);
      current.mediaDetection.ranges = ranges.filter((item) => item.rangeId !== req.params.rangeId);
      for (const candidate of current.mediaDetection.candidates || []) {
        if (candidate.rangeId === req.params.rangeId) {
          candidate.status = "pending";
          candidate.rangeId = null;
        }
      }
      current.segments = applyMediaRangesToSegments(current.segments, current.mediaDetection.ranges);
      appendLog(current, `已删除媒体范围 ${req.params.rangeId}。`);
      return current;
    });
    await clearAssistantDerivedData(job.id);
    await refreshDiarizationOutputs(job.id);
    res.json(toPublicJob(job));
  } catch (error) {
    next(error);
  }
});

app.delete("/api/jobs/:jobId", async (req, res, next) => {
  try {
    const deletedJob = await deleteJob(req.params.jobId);
    await removeMeetingRepository(deletedJob);
    res.json({ deletedJobIds: [req.params.jobId], failed: [] });
  } catch (error) {
    next(error);
  }
});

app.post("/api/jobs/:jobId/text-repository", async (req, res, next) => {
  try {
    const job = await readJob(req.params.jobId);
    const repository = await syncMeetingRepository(job);
    const updated = await updateJob(req.params.jobId, async (current) => {
      current.textRepository = repository;
      appendLog(current, "已同步到会议文本仓库。");
      return current;
    });
    res.json(toPublicJob(updated));
  } catch (error) {
    next(error);
  }
});

app.get("/api/jobs/:jobId/audio", async (req, res, next) => {
  try {
    const audio = await getJobOriginalAudio(req.params.jobId);
    res.type(audio.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.sendFile(audio.path);
  } catch (error) {
    next(error);
  }
});

app.get("/api/jobs/:jobId/audio/download", async (req, res, next) => {
  try {
    const audio = await getJobOriginalAudio(req.params.jobId);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.download(audio.path, audio.filename);
  } catch (error) {
    next(error);
  }
});

app.put("/api/jobs/:jobId/minutes-draft", async (req, res, next) => {
  try {
    const source = Object.hasOwn(req.body || {}, "minutesDraft") ? req.body.minutesDraft : req.body;
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      res.status(400).json({ error: "请提交有效的纪要编辑稿。" });
      return;
    }

    const minutesDraft = normalizeMinutesDraft(source);
    const job = await updateJob(req.params.jobId, async (current) => {
      current.minutesDraft = minutesDraft;
      appendLog(current, "已保存纪要编辑稿。");
      return current;
    });

    res.json(toPublicJob(job));
  } catch (error) {
    next(error);
  }
});

app.delete("/api/jobs/:jobId/minutes-draft", async (req, res, next) => {
  try {
    const job = await updateJob(req.params.jobId, async (current) => {
      current.minutesDraft = null;
      appendLog(current, "已恢复 AI 原始纪要。");
      return current;
    });

    res.json(toPublicJob(job));
  } catch (error) {
    next(error);
  }
});

app.get("/api/jobs/:jobId/files/:fileKey", async (req, res, next) => {
  try {
    const allowed = new Set(["minutes", "transcript", "sourceTranscript", "actions", "json", "diarization"]);
    if (!allowed.has(req.params.fileKey)) {
      res.status(404).json({ error: "文件不存在。" });
      return;
    }

    const job = await readJob(req.params.jobId);
    const filePath = job.textRepository?.files?.[req.params.fileKey] || job.files.outputs[req.params.fileKey];
    if (!filePath) {
      res.status(404).json({ error: "文件还没有生成。" });
      return;
    }

    res.download(await getSafeJobOutputFile(req.params.jobId, job, filePath));
  } catch (error) {
    next(error);
  }
});

app.post("/api/jobs/:jobId/pause", async (req, res, next) => {
  try {
    const job = await updateJob(req.params.jobId, async (current) => {
      if (!["queued", "running", "pausing", "paused"].includes(current.status)) {
        return current;
      }

      current.control = current.control || {};
      current.control.pauseRequested = true;
      current.status = hasRunningSegment(current) ? "pausing" : "paused";
      current.phase = current.status === "pausing" ? "pause_requested" : "paused";
      appendLog(current, current.status === "pausing" ? "收到暂停请求，当前片段结束后暂停。" : "任务已暂停。");
      return current;
    });
    res.json(toPublicJob(job));
  } catch (error) {
    next(error);
  }
});

app.post("/api/jobs/:jobId/resume", async (req, res, next) => {
  try {
    const job = await updateJob(req.params.jobId, async (current) => {
      if (!["pausing", "paused", "running"].includes(current.status)) {
        return current;
      }

      current.control = current.control || {};
      current.control.pauseRequested = false;
      current.status = "running";
      current.phase = "resuming";
      appendLog(current, "任务继续处理。");
      return current;
    });
    res.json(toPublicJob(job));
  } catch (error) {
    next(error);
  }
});

app.post("/api/jobs", upload.single("audio"), async (req, res, next) => {
  try {
    const settings = await readAppSettings();
    const created = await createUploadedJob({ file: req.file, body: req.body || {}, settings });
    res.status(202).json(toPublicJob(created.job));
    processJob({ jobId: created.job.id, apiKey: created.apiKey, localQwenAsrApiKey: created.localQwenAsrApiKey }).catch(async (error) => {
      await markJobFailed(created.job.id, error);
    });
  } catch (error) {
    if (req.file?.path) {
      await fs.rm(req.file.path, { force: true });
    }
    next(error);
  }
});

app.get("/api/integrations/v1/transcriptions", requireIntegrationToken, async (req, res, next) => {
  try {
    const jobs = await listJobs();
    res.json(jobs.map(toMeetingTranscriptV1));
  } catch (error) {
    next(error);
  }
});

app.post("/api/integrations/v1/transcriptions", requireIntegrationToken, upload.single("audio"), async (req, res, next) => {
  try {
    const settings = await readAppSettings();
    const created = await createUploadedJob({
      file: req.file,
      body: { ...(req.body || {}), processingMode: req.body?.processingMode || "transcription_only" },
      settings
    });
    res.status(202).json(toMeetingTranscriptV1(created.job));
    processJob({ jobId: created.job.id, apiKey: created.apiKey, localQwenAsrApiKey: created.localQwenAsrApiKey })
      .catch((error) => markJobFailed(created.job.id, error));
  } catch (error) {
    if (req.file?.path) await fs.rm(req.file.path, { force: true }).catch(() => {});
    next(error);
  }
});

app.get("/api/integrations/v1/transcriptions/:jobId", requireIntegrationToken, async (req, res, next) => {
  try {
    res.json(toMeetingTranscriptV1(await readJob(req.params.jobId)));
  } catch (error) {
    next(error);
  }
});

app.get("/api/integrations/v1/transcriptions/:jobId/events", requireIntegrationToken, async (req, res, next) => {
  try {
    const job = await readJob(req.params.jobId);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    sse(res, "snapshot", toMeetingTranscriptV1(job));
    const unsubscribe = subscribeJobEvents(job.id, async () => {
      try {
        sse(res, "job.updated", toMeetingTranscriptV1(await readJob(job.id)));
      } catch {
        // The next event or reconnect will provide the latest state.
      }
    });
    const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 15000);
    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/integrations/v1/transcriptions/:jobId/audio", requireIntegrationToken, async (req, res, next) => {
  try {
    const { originalPath } = await getJobOriginalAudio(req.params.jobId);
    res.sendFile(originalPath);
  } catch (error) {
    next(error);
  }
});

app.get("/api/integrations/v1/transcriptions/:jobId/files/:fileKey", requireIntegrationToken, async (req, res, next) => {
  try {
    const job = await readJob(req.params.jobId);
    const filePath = job.files?.outputs?.[req.params.fileKey];
    if (!filePath) {
      const error = new Error("请求的结果文件还没有生成。");
      error.status = 404;
      throw error;
    }
    res.download(filePath);
  } catch (error) {
    next(error);
  }
});

app.post("/api/integrations/v1/transcriptions/:jobId/pause", requireIntegrationToken, async (req, res, next) => {
  try {
    const job = await updateJob(req.params.jobId, async (current) => {
      current.control = current.control || {};
      current.control.pauseRequested = true;
      current.status = current.status === "running" ? "pausing" : current.status;
      return current;
    });
    res.json(toMeetingTranscriptV1(job));
  } catch (error) {
    next(error);
  }
});

app.post("/api/integrations/v1/transcriptions/:jobId/resume", requireIntegrationToken, async (req, res, next) => {
  try {
    const job = await updateJob(req.params.jobId, async (current) => {
      current.control = { ...(current.control || {}), pauseRequested: false };
      if (["paused", "pausing"].includes(current.status)) current.status = "running";
      return current;
    });
    res.json(toMeetingTranscriptV1(job));
  } catch (error) {
    next(error);
  }
});

if (isProduction || hasClientDist) {
  app.get(/^(?!\/api).*/, (req, res, next) => {
    res.sendFile(path.join(clientDistDir, "index.html"), (error) => {
      if (error) next(error);
    });
  });
}

app.use((error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  res.status(error.status || 500).json({
    error: error.message || "服务处理失败。"
  });
});

export const server = app.listen(appConfig.port, () => {
  console.log(`Local meeting minutes app: ${getLocalServerUrl()}`);
});
server.ref();

export function getLocalServerUrl() {
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : appConfig.port;
  return `http://127.0.0.1:${port}`;
}

async function processJob({ jobId, apiKey, localQwenAsrApiKey }) {
  let job = await updateJob(jobId, async (current) => {
    current.status = "running";
    current.phase = "splitting";
    current.progress = 5;
    current.metrics.startedAt = current.metrics.startedAt || new Date().toISOString();
    setJobStage(current, "audioPreparation", "running", { message: "正在切分音频。" });
    appendLog(current, "开始切分音频。");
    return current;
  });

  const segments = await splitAudio({
    jobId,
    inputPath: job.files.original,
    segmentMinutes: job.config.segmentMinutes
  });

  job = await updateJob(jobId, async (current) => {
    current.segments = segments;
    current.phase = "analyzing";
    current.progress = 10;
    setJobStage(current, "audioPreparation", "done", {
      processed: segments.length,
      total: segments.length,
      message: `音频已切成 ${segments.length} 块。`
    });
    appendLog(current, `音频已切成 ${segments.length} 段。`);
    return current;
  });

  if (job.config.diarizationProvider && job.config.diarizationProvider !== "none") {
    await updateJob(jobId, async (current) => {
      setJobStage(current, "diarization", "running", {
        model: current.config.diarizationProvider,
        message: "正在分析说话人。"
      });
      return current;
    });
    startDiarizationTask({
      jobId,
      inputPath: job.files.original,
      provider: job.config.diarizationProvider,
      speakerCount: job.config.containsPlayedMedia ? 0 : job.config.speakerCount,
      mode: resolveDiarizationMode(job.config, segments),
      timeoutSeconds: clamp(Number(job.config.diarizationTimeoutMinutes || appConfig.diarization.timeoutMinutes || 30), 5, 120) * 60,
      device: job.config.diarizationDevice || appConfig.diarization.device || "auto"
    });
  } else {
    await updateJob(jobId, async (current) => {
      setJobStage(current, "diarization", "disabled", { message: "未启用说话人分析。" });
      return current;
    });
  }

  const textProvider = new OpenRouterAdapter({
    apiKey,
    baseUrl: job.config.baseUrl,
    transcriptionModel: job.config.transcriptionModel || job.config.model,
    transcriptPolishModel: job.config.transcriptPolishModel || appConfig.openRouter.defaultTranscriptPolishModel,
    punctuationModel: job.config.punctuationModel || appConfig.openRouter.defaultPunctuationModel,
    minutesModel: job.config.minutesModel || job.config.summaryModel,
    appUrl: appConfig.openRouter.appUrl,
    transcriptionTimeoutMs: appConfig.openRouter.transcriptionTimeoutMs,
    chatTimeoutMs: appConfig.openRouter.chatTimeoutMs,
    transcriptionRetries: appConfig.openRouter.transcriptionRetries
  });

  const transcriptionProvider = String(job.config.transcriptionProvider || "openrouter");
  const usesLocalAsr = transcriptionProvider.startsWith("local_qwen") || transcriptionProvider === "hybrid_local_openrouter";
  const localAsrProvider = usesLocalAsr
    ? new LocalQwenAsrAdapter({
      baseUrl: job.config.localQwenAsrBaseUrl || appConfig.localQwenAsr.baseUrl,
      model: job.config.localQwenAsrModel || appConfig.localQwenAsr.model,
      apiKey: localQwenAsrApiKey || appConfig.localQwenAsr.apiKey,
      concurrency: transcriptionProvider === "hybrid_local_openrouter"
        ? 1
        : job.config.localQwenAsrConcurrency || 1
    })
    : null;
  const asrProvider = localAsrProvider || textProvider;

  job = await runContinuousAsr({
    jobId,
    provider: asrProvider,
    localProvider: localAsrProvider,
    onlineProvider: textProvider,
    mode: transcriptionProvider,
    segments
  });

  job = await waitIfPaused(jobId);

  job = await updateJob(jobId, async (current) => {
    current.phase = "transcribed";
    current.progress = 82;
    appendLog(current, shouldWaitForDiarization(current)
      ? "连续转写完成，等待说话人时间轴后生成最终逐句稿。"
      : "连续转写完成，准备生成最终逐句稿。");
    return current;
  });

  job = await waitIfPaused(jobId);
  job = await waitForDiarizationBeforeMerge(jobId);
  job = await buildFinalTranscriptBeforeMerge({ jobId, provider: asrProvider });
  job = await runPunctuationProcessing({
    jobId,
    provider: textProvider,
    useModel: Boolean(job.config.punctuationModelEnabled && apiKey)
  });

  if (job.config.processingMode === "transcription_only") {
    await completeTranscriptionOnlyJob(jobId);
    return;
  }

  job = job.config.skipTranscriptOrganization
    ? await skipTranscriptOrganizationBeforeMerge(jobId)
    : await organizeTranscriptBeforeMerge({ jobId, provider: textProvider });

  job = await updateJob(jobId, async (current) => {
    current.phase = "merging";
    current.progress = 85;
    setJobStage(current, "minutes", "running", {
      model: current.config.minutesModel,
      message: "正在生成会议纪要。"
    });
    recordRequest(current, "minutes");
    appendLog(current, "开始合并会议纪要。");
    return current;
  });

  const mergeResult = await textProvider.mergeSegments({
    prompt: mergePrompt({
      meetingTitle: job.config.meetingTitle,
      outputLanguage: job.config.outputLanguage,
      segments: job.segments,
      promptTemplate: job.config.minutesPrompt
    })
  });

  const rawMergePath = path.join(jobDir(jobId), "raw-responses", "merge.json");
  await fs.writeFile(rawMergePath, `${JSON.stringify(mergeResult.raw, null, 2)}\n`, "utf8");

  job = await readJob(jobId);
  addUsage(job, mergeResult.usage);
  job.minutes = mergeResult.parsed;

  const result = {
    job: {
      id: job.id,
      config: job.config,
      createdAt: job.createdAt,
      completedAt: new Date().toISOString()
    },
    continuousAsr: job.continuousAsr,
    segments: job.segments,
    diarization: job.diarization,
    sourceSeparation: job.sourceSeparation,
    transcriptPolish: job.transcriptPolish,
    transcriptOrganization: job.transcriptOrganization,
    minutes: mergeResult.parsed
  };

  const resultPath = path.join(jobDir(jobId), "result.json");
  const transcriptPath = path.join(jobDir(jobId), "transcript.md");
  const sourceTranscriptPath = path.join(jobDir(jobId), "transcript-source.md");
  const minutesPath = path.join(jobDir(jobId), "meeting-minutes.md");
  const actionsPath = path.join(jobDir(jobId), "action-items.md");

  await fs.writeFile(resultPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  await fs.writeFile(transcriptPath, buildTranscriptMarkdown({ job, segments: job.segments }), "utf8");
  await fs.writeFile(sourceTranscriptPath, buildTranscriptMarkdown({ job, segments: job.segments, source: true }), "utf8");
  await fs.writeFile(minutesPath, buildMinutesMarkdown({ job, result: mergeResult.parsed }), "utf8");
  await fs.writeFile(actionsPath, buildActionItemsMarkdown({ job, result: mergeResult.parsed }), "utf8");

  const completedJob = await updateJob(jobId, async (current) => {
    current.status = "done";
    current.phase = "done";
    current.progress = 100;
    current.control = {
      pauseRequested: false
    };
    addUsage(current, mergeResult.usage);
    current.minutes = mergeResult.parsed;
    current.availableResults = { ...(current.availableResults || {}), minutes: true };
    setJobStage(current, "minutes", "done", { message: "会议纪要已生成。" });
    setJobStage(current, "export", "done", { message: "结果文件已写入。" });
    current.metrics.completedAt = new Date().toISOString();
    current.files.outputs = current.files.outputs || {};
    current.files.outputs = {
      ...current.files.outputs,
      minutes: minutesPath,
      transcript: transcriptPath,
      sourceTranscript: sourceTranscriptPath,
      actions: actionsPath,
      json: resultPath
    };
    appendLog(current, "会议纪要已生成。");
    return current;
  });

  await syncTextRepositoryForJob(jobId, completedJob);
  await cleanupIntermediateAudio(completedJob);
  await updateJobDiskMetric(jobId);
}

async function completeTranscriptionOnlyJob(jobId) {
  let job = await updateJob(jobId, async (current) => {
    current.segments = snapshotSourceSpeakerTurns(current.segments);
    setJobStage(current, "organization", "disabled", { message: "转写专用任务不生成整理稿。" });
    setJobStage(current, "minutes", "disabled", { message: "转写专用任务不生成纪要。" });
    setJobStage(current, "export", "running", { message: "正在写入原始稿。" });
    current.availableResults = { ...(current.availableResults || {}), source: true, organized: false, minutes: false };
    return current;
  });

  const resultPath = path.join(jobDir(jobId), "result.json");
  const transcriptPath = path.join(jobDir(jobId), "transcript.md");
  const sourceTranscriptPath = path.join(jobDir(jobId), "transcript-source.md");
  const sourceMarkdown = buildTranscriptMarkdown({ job, segments: job.segments, source: true });
  await fs.writeFile(sourceTranscriptPath, sourceMarkdown, "utf8");
  await fs.writeFile(transcriptPath, sourceMarkdown, "utf8");
  await fs.writeFile(resultPath, `${JSON.stringify(toMeetingTranscriptV1(job), null, 2)}\n`, "utf8");

  job = await updateJob(jobId, async (current) => {
    current.status = "done";
    current.phase = "done";
    current.progress = 100;
    current.control = { pauseRequested: false };
    current.files.outputs = {
      ...(current.files.outputs || {}),
      transcript: transcriptPath,
      sourceTranscript: sourceTranscriptPath,
      json: resultPath
    };
    setJobStage(current, "export", "done", { message: "原始稿和 JSON 已写入。" });
    current.metrics.completedAt = new Date().toISOString();
    appendLog(current, "转写和说话人处理已完成。未调用整理和纪要模型。");
    return current;
  });
  await syncTextRepositoryForJob(jobId, job);
  await cleanupIntermediateAudio(job);
  return updateJobDiskMetric(jobId);
}

async function retryJobStage(jobId, requestedStage, overrides = {}) {
  const aliases = {
    audio: "audioPreparation",
    prepare: "audioPreparation",
    transcribe: "transcription",
    speaker: "diarization",
    align: "alignment",
    organized: "organization",
    organize: "organization",
    summary: "minutes"
  };
  const stage = aliases[requestedStage] || requestedStage;
  const allowed = new Set(["audioPreparation", "transcription", "diarization", "alignment", "organization", "minutes", "export"]);
  if (!allowed.has(stage)) {
    const error = new Error(`不能重试未知阶段：${requestedStage}`);
    error.status = 400;
    throw error;
  }

  const current = await readJob(jobId);
  if (["queued", "running", "pausing", "waiting_diarization"].includes(current.status)) {
    const error = new Error("任务仍在处理，请等待当前阶段结束后再重试。");
    error.status = 409;
    throw error;
  }
  const settings = await readAppSettings();
  const apiKey = String(overrides.apiKey || settings.apiKey || appConfig.openRouter.apiKey || "").trim();
  const localQwenAsrApiKey = String(overrides.localQwenAsrApiKey || settings.localQwenAsrApiKey || appConfig.localQwenAsr.apiKey || "").trim();

  const accepted = await updateJob(jobId, async (job) => {
    job.status = "running";
    job.phase = `retry_${stage}`;
    job.error = null;
    setJobStage(job, stage, "running", {
      error: null,
      message: `正在重试${stageLabel(stage)}。`
    });
    appendLog(job, `开始重试${stageLabel(stage)}。`);
    return job;
  });
  await appendJobEvent(jobId, "stage.retry.requested", { stage });

  const fullRestart = stage === "audioPreparation" || stage === "transcription";
  if (fullRestart) {
    processJob({ jobId, apiKey, localQwenAsrApiKey }).catch((error) => markJobFailed(jobId, error));
    return accepted;
  }

  const task = async () => {
    if (stage === "diarization") {
      const job = await readJob(jobId);
      if (!job.config.diarizationProvider || job.config.diarizationProvider === "none") {
        throw new Error("当前任务没有启用说话人分析。");
      }
      startDiarizationTask({
        jobId,
        inputPath: job.files.original,
        provider: job.config.diarizationProvider,
        speakerCount: job.config.containsPlayedMedia ? 0 : job.config.speakerCount,
        mode: resolveDiarizationMode(job.config, job.segments),
        timeoutSeconds: clamp(Number(job.config.diarizationTimeoutMinutes || 30), 5, 120) * 60,
        device: job.config.diarizationDevice || "auto"
      });
      return;
    }

    if (stage === "alignment") {
      await buildFinalTranscriptBeforeMerge({ jobId, provider: null });
      const alignedJob = await readJob(jobId);
      await runPunctuationProcessing({
        jobId,
        provider: createTextProvider(alignedJob, apiKey, overrides),
        useModel: Boolean(alignedJob.config.punctuationModelEnabled && apiKey)
      });
    } else if (stage === "organization") {
      if (!apiKey) throw new Error("重试整理稿需要 OpenRouter API key。");
      const job = await updateJob(jobId, async (value) => {
        value.segments = value.segments.map((segment) => ({
          ...segment,
          speakerTurns: segment.sourceSpeakerTurns?.length ? segment.sourceSpeakerTurns : segment.speakerTurns
        }));
        return value;
      });
      await organizeTranscriptBeforeMerge({ jobId, provider: createTextProvider(job, apiKey, overrides) });
    } else if (stage === "minutes") {
      if (!apiKey) throw new Error("重试纪要需要 OpenRouter API key。");
      await retryMinutesGeneration(jobId, apiKey, overrides);
    } else if (stage === "export") {
      await rewriteAvailableOutputs(jobId);
    }

    await updateJob(jobId, async (job) => {
      job.status = "done";
      job.phase = "done";
      job.progress = 100;
      job.error = null;
      if (job.stages[stage]?.status === "running") {
        setJobStage(job, stage, "done", { message: `${stageLabel(stage)}重试完成。` });
      }
      appendLog(job, `${stageLabel(stage)}重试完成。`);
      return job;
    });
    await refreshDiarizationOutputs(jobId);
  };

  task().catch((error) => markStageRetryFailed(jobId, stage, error));
  return accepted;
}

function createTextProvider(job, apiKey, overrides = {}) {
  return new OpenRouterAdapter({
    apiKey,
    baseUrl: String(overrides.baseUrl || job.config.baseUrl || appConfig.openRouter.baseUrl),
    transcriptionModel: job.config.transcriptionModel,
    transcriptPolishModel: String(overrides.model || job.config.transcriptPolishModel || appConfig.openRouter.defaultTranscriptPolishModel),
    punctuationModel: String(overrides.model || job.config.punctuationModel || appConfig.openRouter.defaultPunctuationModel),
    minutesModel: String(overrides.model || job.config.minutesModel || appConfig.openRouter.defaultMinutesModel),
    appUrl: appConfig.openRouter.appUrl,
    transcriptionTimeoutMs: appConfig.openRouter.transcriptionTimeoutMs,
    chatTimeoutMs: appConfig.openRouter.chatTimeoutMs,
    transcriptionRetries: appConfig.openRouter.transcriptionRetries
  });
}

async function retryMinutesGeneration(jobId, apiKey, overrides = {}) {
  const job = await readJob(jobId);
  const provider = createTextProvider(job, apiKey, overrides);
  await updateJob(jobId, async (current) => {
    recordRequest(current, "minutes", { retry: true });
    return current;
  });
  const result = await provider.mergeSegments({
    prompt: mergePrompt({
      meetingTitle: job.config.meetingTitle,
      outputLanguage: job.config.outputLanguage,
      segments: job.segments,
      promptTemplate: job.config.minutesPrompt
    })
  });
  const rawPath = path.join(jobDir(jobId), "raw-responses", `merge-retry-${Date.now()}.json`);
  await fs.writeFile(rawPath, `${JSON.stringify(result.raw, null, 2)}\n`, "utf8");
  await updateJob(jobId, async (current) => {
    current.minutes = result.parsed;
    current.availableResults = { ...(current.availableResults || {}), minutes: true };
    addUsage(current, result.usage);
    setJobStage(current, "minutes", "done", { message: "会议纪要已重新生成。" });
    return current;
  });
}

async function rewriteAvailableOutputs(jobId) {
  const job = await readJob(jobId);
  const resultPath = path.join(jobDir(jobId), "result.json");
  const transcriptPath = path.join(jobDir(jobId), "transcript.md");
  const sourceTranscriptPath = path.join(jobDir(jobId), "transcript-source.md");
  const minutesPath = path.join(jobDir(jobId), "meeting-minutes.md");
  const actionsPath = path.join(jobDir(jobId), "action-items.md");
  await fs.writeFile(transcriptPath, buildTranscriptMarkdown({ job, segments: job.segments }), "utf8");
  await fs.writeFile(sourceTranscriptPath, buildTranscriptMarkdown({ job, segments: job.segments, source: true }), "utf8");
  await fs.writeFile(resultPath, `${JSON.stringify(toMeetingTranscriptV1(job), null, 2)}\n`, "utf8");
  if (job.minutes) {
    await fs.writeFile(minutesPath, buildMinutesMarkdown({ job, result: job.minutes }), "utf8");
    await fs.writeFile(actionsPath, buildActionItemsMarkdown({ job, result: job.minutes }), "utf8");
  }
  await updateJob(jobId, async (current) => {
    current.files.outputs = {
      ...(current.files.outputs || {}),
      transcript: transcriptPath,
      sourceTranscript: sourceTranscriptPath,
      json: resultPath,
      ...(job.minutes ? { minutes: minutesPath, actions: actionsPath } : {})
    };
    setJobStage(current, "export", "done", { message: "结果文件已重新写入。" });
    return current;
  });
}

async function markStageRetryFailed(jobId, stage, error) {
  await updateJob(jobId, async (job) => {
    job.status = job.availableResults?.source ? "partial" : "failed";
    job.phase = `retry_${stage}_failed`;
    job.error = { message: error.message || `${stageLabel(stage)}重试失败。`, status: error.status || null };
    setJobStage(job, stage, "failed", { error: job.error, message: job.error.message });
    appendLog(job, `${stageLabel(stage)}重试失败：${job.error.message}`);
    return job;
  }).catch(() => {});
}

function stageLabel(stage) {
  return ({
    audioPreparation: "音频准备",
    transcription: "转写",
    diarization: "说话人分析",
    alignment: "时间对齐",
    organization: "整理稿",
    minutes: "纪要",
    export: "导出"
  })[stage] || stage;
}

async function waitForDiarizationBeforeMerge(jobId) {
  while (true) {
    let job = await readJob(jobId);
    if (!shouldWaitForDiarization(job)) {
      return job;
    }

    job = await waitIfPaused(jobId);
    if (!shouldWaitForDiarization(job)) {
      return job;
    }

    await updateJob(jobId, async (current) => {
      current.phase = "waiting_diarization";
      current.progress = Math.max(current.progress || 0, 82);
      if (!current.waitingForDiarizationLogged) {
        appendLog(current, "正在等待说话人标签合并到转写正文，再生成会议纪要。");
        current.waitingForDiarizationLogged = true;
      }
      return current;
    });

    await sleep(3000);
  }
}

async function runContinuousAsr({ jobId, provider, localProvider = null, onlineProvider = null, mode = "openrouter", segments }) {
  let job = await readJob(jobId);
  const hybrid = mode === "hybrid_local_openrouter";
  await updateJob(jobId, async (current) => {
    current.phase = "continuous_asr";
    current.progress = 12;
    setJobStage(current, "transcription", "running", {
      total: segments.length,
      processed: current.stages?.transcription?.processed || 0,
      model: hybrid
        ? `${current.config.localQwenAsrModel}（本地1路） + ${current.config.transcriptionModel}（OpenRouter 3路）`
        : String(current.config.transcriptionProvider || "").startsWith("local_qwen")
        ? current.config.localQwenAsrModel
        : current.config.transcriptionModel,
      message: hybrid ? "正在使用本地1路和 OpenRouter 3路转写。" : "正在按音频块转写。"
    });
    appendLog(current, hybrid
      ? `开始混合转写，共 ${segments.length} 块：本地并发1，OpenRouter并发3。`
      : `开始按块连续转写，共 ${segments.length} 块。`);
    return current;
  });

  const transcribeSegment = async (segment, assignedProvider, source) => {
    const activeJob = await waitIfPaused(jobId);
    await updateJob(jobId, async (current) => {
      current.phase = `continuous_asr_segment_${segment.index + 1}`;
      current.segments[segment.index].status = "running";
      current.segments[segment.index].transcriptionSource = source;
      recordRequest(current, "transcription");
      appendLog(current, `转写音频块 ${segment.index + 1}/${segments.length}，来源：${source === "local" ? "本地" : "OpenRouter"}。`);
      return current;
    });

    let result = await assignedProvider.transcribeContinuous({
      audioPath: segment.path,
      audioFormat: "mp3",
      wordTimestamps: true,
      prompt: segmentPrompt({
        meetingTitle: activeJob.config.meetingTitle,
        outputLanguage: activeJob.config.outputLanguage,
        timeRange: segment.timeRange
      })
    });
    const transcript = String(result.parsed?.transcript || result.content || "").trim();
    if (source === "openrouter" && localProvider && transcript && !(result.parsed?.words || []).length) {
      try {
        const alignment = await localProvider.alignTranscript({
          audioPath: segment.path,
          audioFormat: "mp3",
          transcript,
          language: forcedAlignmentLanguage(activeJob.config.outputLanguage)
        });
        result = {
          ...result,
          raw: { ...result.raw, localForcedAlignment: alignment.raw },
          parsed: {
            ...result.parsed,
            words: alignment.words,
            wordTimestampStatus: alignment.wordTimestampStatus,
            wordTimestampSource: "local_forced_aligner"
          }
        };
      } catch (error) {
        result = {
          ...result,
          raw: {
            ...result.raw,
            localForcedAlignment: { status: "failed", error: String(error?.message || error).slice(0, 900) }
          }
        };
        await updateJob(jobId, async (current) => {
          appendLog(current, `音频块 ${segment.index + 1} 本地词级时间对齐失败，保留 OpenRouter 转写正文。`);
          return current;
        });
      }
    }
    const rawPath = path.join(jobDir(jobId), "raw-responses", `continuous-asr-segment-${String(segment.index).padStart(3, "0")}.json`);
    await fs.writeFile(rawPath, `${JSON.stringify(result.raw, null, 2)}\n`, "utf8");
    const range = parseTimeRange(segment.timeRange);
    const segmentWords = (result.parsed?.words || []).map((word) => ({
      ...word,
      start: roundTimeMs((Number(word.start) || 0) + range.start),
      end: roundTimeMs((Number(word.end) || 0) + range.start)
    }));
    await updateJob(jobId, async (current) => {
      const transcript = String(result.parsed?.transcript || result.content || "").trim();
      const requestAttempts = Math.max(1, Number(result.raw?.requestMeta?.attempts || 1));
      const retryAttempts = Math.max(0, Number(result.raw?.requestMeta?.retries || 0));
      for (let attempt = 1; attempt < requestAttempts; attempt += 1) {
        recordRequest(current, "transcription", { retry: attempt <= retryAttempts });
      }
      if (requestAttempts > 1) {
        appendLog(current, `音频块 ${segment.index + 1} 实际发送 ${requestAttempts} 次在线请求，其中重试 ${retryAttempts} 次。`);
      }
      current.segments[segment.index].status = "done";
      current.segments[segment.index].result = {
        ...(current.segments[segment.index].result || {}),
        time_range: segment.timeRange,
        transcript,
        transcriptionSource: source
      };
      current.segments[segment.index].rawResponse = rawPath;
      const processed = current.segments.filter((item) => item.status === "done").length;
      current.progress = Math.round(12 + (processed / segments.length) * 68);
      current.availableResults = { ...(current.availableResults || {}), source: true };
      if (transcript && !current.metrics.firstSourceAt) {
        current.metrics.firstSourceAt = new Date().toISOString();
        const startedAt = Date.parse(current.metrics.startedAt || current.createdAt || "");
        current.metrics.firstSourceMs = Number.isFinite(startedAt)
          ? Math.max(0, Date.parse(current.metrics.firstSourceAt) - startedAt)
          : 0;
      }
      current.stages.transcription.processed = processed;
      current.stages.transcription.message = `已完成 ${processed}/${segments.length} 块`;
      addUsage(current, result.usage);
      appendLog(current, `音频块 ${segment.index + 1}/${segments.length} 转写完成，来源：${source === "local" ? "本地" : "OpenRouter"}。`);
      return current;
    });
    return {
      transcript: result.parsed?.transcript || result.content || "",
      words: segmentWords,
      rawPath,
      source
    };
  };

  let segmentResults;
  if (hybrid) {
    if (!localProvider || !onlineProvider) throw new Error("混合转写需要本地 ASR 和 OpenRouter 同时可用。");
    const lanes = partitionHybridTranscriptionSegments(segments);
    const byIndex = new Array(segments.length);
    await Promise.all([
      mapWithConcurrency(lanes.local, 1, async (segment) => {
        byIndex[segment.index] = await transcribeSegment(segment, localProvider, "local");
      }),
      mapWithConcurrency(lanes.online, 3, async (segment) => {
        byIndex[segment.index] = await transcribeSegment(segment, onlineProvider, "openrouter");
      })
    ]);
    segmentResults = byIndex;
  } else {
    const asrConcurrency = 1;
    segmentResults = await mapWithConcurrency(segments, asrConcurrency, (segment) => transcribeSegment(
      segment,
      provider,
      mode.startsWith("local_qwen") ? "local" : "openrouter"
    ));
  }

  const words = segmentResults.flatMap((result) => result.words);
  const transcripts = segmentResults.map((result) => result.transcript);
  const rawResponsePaths = segmentResults.map((result) => result.rawPath);

  return updateJob(jobId, async (current) => {
    current.continuousAsr = {
      mode: "chunked",
      transcript: transcripts.filter(Boolean).join("\n"),
      words,
      wordTimestampStatus: words.length ? "available" : "missing",
      rawResponses: rawResponsePaths,
      sources: segmentResults.map((result) => result.source)
    };
    current.segments = applyContinuousAsrToSegments(current.segments, current.continuousAsr);
    current.progress = 80;
    current.availableResults = { ...(current.availableResults || {}), source: true };
    setJobStage(current, "transcription", "done", {
      total: segments.length,
      processed: segments.length,
      message: words.length ? `共获得 ${words.length} 个词级时间点。` : "转写完成，服务未返回词级时间。"
    });
    appendLog(current, words.length
      ? `分块转写完成，共 ${words.length} 个带时间戳的词。`
      : "分块转写完成，后续使用句子时间估算。" );
    return current;
  });
}

async function buildFinalTranscriptBeforeMerge({ jobId, provider }) {
  let job = await readJob(jobId);
  const recoveredTranscripts = await readOriginalAsrTranscripts(job);
  if (recoveredTranscripts.some(Boolean)) {
    job = await updateJob(jobId, async (current) => {
      current.segments = current.segments.map((segment, index) => ({
        ...segment,
        result: {
          ...(segment.result || {}),
          transcript: recoveredTranscripts[index] || String(segment.result?.transcript || "").trim()
        }
      }));
      return current;
    });
  }
  if (!job.diarization?.segments?.length) {
    return updateJob(jobId, async (current) => {
      current.segments = buildFallbackTurnsFromTranscript(current.segments);
      current.availableResults = { ...(current.availableResults || {}), source: true };
      setJobStage(current, "alignment", "done", { message: "未启用说话人分析，保留连续转写。" });
      return current;
    });
  }

  job = await updateJob(jobId, async (current) => {
    current.phase = "building_speaker_turns";
    current.progress = Math.max(current.progress || 0, 83);
    setJobStage(current, "alignment", "running", {
      total: current.continuousAsr?.words?.length || 0,
      message: "正在把词级时间与说话人时间轴合并。"
    });
    appendLog(current, "开始把 ASR 词级时间与说话人时间轴合并。");
    current.segments = buildAlignedSpeakerSegments({
      segments: current.segments,
      diarization: current.diarization,
      words: current.continuousAsr?.words || []
    });
    current.segments = refreshSegmentTranscriptsFromTurns(current.segments);
    current.availableResults = { ...(current.availableResults || {}), source: true };
    return current;
  });

  if (provider) {
    job = await runSupplementalTranscriptions({ jobId, provider });
  }

  job = await updateJob(jobId, async (current) => {
    const supplemental = current.supplementalTranscription || {};
    setJobStage(current, "alignment", "done", {
      processed: current.continuousAsr?.words?.length || 0,
      total: current.continuousAsr?.words?.length || 0,
      message: supplemental.requested
        ? `时间轴已合并，并补转写 ${supplemental.succeeded || 0}/${supplemental.requested} 个疑难片段。`
        : current.continuousAsr?.words?.length
          ? "词级时间和说话人时间轴已合并。"
          : "没有词级时间，已按句子时间估算说话人。"
    });
    appendLog(current, supplemental.requested
      ? `常规说话人片段没有重复转写；本次只补转写 ${supplemental.requested} 个疑难片段。`
      : "常规说话人片段没有重复转写；没有发现需要补转写的疑难片段。");
    return current;
  });
  await refreshDiarizationOutputs(jobId);
  return readJob(jobId);
}

async function runSupplementalTranscriptions({ jobId, provider }) {
  let job = await readJob(jobId);
  const candidates = selectSupplementalTranscriptionCandidates({ segments: job.segments });
  if (!candidates.length) {
    return updateJob(jobId, async (current) => {
      current.supplementalTranscription = { requested: 0, succeeded: 0, failed: 0, items: [] };
      return current;
    });
  }

  await updateJob(jobId, async (current) => {
    current.supplementalTranscription = {
      requested: candidates.length,
      succeeded: 0,
      failed: 0,
      items: candidates.map((candidate) => ({ ...candidate, status: "pending" }))
    };
    current.stages.alignment.message = `正在补转写 ${candidates.length} 个疑难片段。`;
    appendLog(current, `发现 ${candidates.length} 个空白、时间冲突或明显重叠片段，开始补转写。`);
    return current;
  });

  const clipDir = path.join(jobDir(jobId), "supplemental-audio");
  await fs.mkdir(clipDir, { recursive: true });

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const clipPath = path.join(clipDir, `candidate-${String(index).padStart(3, "0")}.mp3`);
    try {
      await cutAudioClip({
        inputPath: job.files.original,
        outputPath: clipPath,
        start: candidate.start,
        end: candidate.end
      });
      await updateJob(jobId, async (current) => {
        recordRequest(current, "transcription");
        current.supplementalTranscription.items[index].status = "running";
        return current;
      });
      const result = await provider.transcribeContinuous({
        audioPath: clipPath,
        audioFormat: "mp3",
        wordTimestamps: false,
        prompt: segmentPrompt({
          meetingTitle: job.config.meetingTitle,
          outputLanguage: job.config.outputLanguage,
          timeRange: `${formatSecondsMs(candidate.start)}-${formatSecondsMs(candidate.end)}`
        })
      });
      const text = String(result.parsed?.transcript || result.content || "").trim();
      if (!text) throw new Error("补转写没有返回文字。");
      const rawPath = path.join(jobDir(jobId), "raw-responses", `supplemental-${String(index).padStart(3, "0")}.json`);
      await fs.writeFile(rawPath, `${JSON.stringify(result.raw, null, 2)}\n`, "utf8");
      job = await updateJob(jobId, async (current) => {
        current.segments = applySupplementalTranscript(current.segments, candidate, text);
        current.supplementalTranscription.succeeded += 1;
        current.supplementalTranscription.items[index] = {
          ...current.supplementalTranscription.items[index],
          status: "done",
          rawResponse: rawPath
        };
        addUsage(current, result.usage);
        return current;
      });
    } catch (error) {
      job = await updateJob(jobId, async (current) => {
        current.supplementalTranscription.failed += 1;
        current.supplementalTranscription.items[index] = {
          ...current.supplementalTranscription.items[index],
          status: "failed",
          error: String(error.message || "补转写失败。").slice(0, 900)
        };
        appendLog(current, `疑难片段 ${index + 1}/${candidates.length} 补转写失败，保留已有原始稿。`);
        return current;
      });
    }
  }

  return job;
}

async function runPunctuationProcessing({ jobId, provider, useModel }) {
  let job = await updateJob(jobId, async (current) => {
    const alignmentSegments = current.segments.map((segment) => segment.preMediaSpeakerTurns
      ? { ...segment, speakerTurns: segment.preMediaSpeakerTurns, preMediaSpeakerTurns: undefined }
      : segment);
    const cleaned = cleanAndMergeTranscriptSegments(alignmentSegments);
    current.phase = "punctuating";
    current.progress = Math.max(current.progress || 0, 84);
    current.segments = cleaned.segments;
    current.punctuationProcessing = {
      enabled: true,
      status: "running",
      modelEnabled: Boolean(current.config.punctuationModelEnabled),
      model: current.config.punctuationModel || appConfig.openRouter.defaultPunctuationModel,
      ruleCleanedTurns: cleaned.cleanedPunctuation,
      mergedFragments: cleaned.mergedFragments,
      batches: 0,
      completedBatches: 0,
      acceptedTurns: 0,
      rejectedTurns: 0,
      fallbackTurns: 0,
      failedBatches: 0,
      requests: 0,
      retryBatches: 0,
      completedRetryBatches: 0,
      requestDurationMs: 0,
      promptTokens: 0,
      completionTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cost: 0,
      errors: [],
      startedAt: new Date().toISOString()
    };
    appendLog(current, `标点规则处理完成：清理 ${cleaned.cleanedPunctuation} 条连续标点，合并 ${cleaned.mergedFragments} 个同说话人短片段。`);
    return current;
  });

  const batches = buildPunctuationBatches(job.segments);
  if (!useModel || !batches.length) {
    return updateJob(jobId, async (current) => {
      if (current.mediaDetection?.ranges?.length) {
        current.segments = applyMediaRangesToSegments(current.segments, current.mediaDetection.ranges);
      }
      current.punctuationProcessing = {
        ...(current.punctuationProcessing || {}),
        status: "done",
        batches: batches.length,
        completedBatches: 0,
        mode: useModel ? "program_only_no_text" : "program_only",
        completedAt: new Date().toISOString()
      };
      appendLog(current, useModel
        ? "没有需要交给小模型处理的文字。"
        : current.config.punctuationModelEnabled
          ? "没有可用的 OpenRouter key，本次只执行程序标点规则。"
          : "小模型补标点已关闭，本次只执行程序标点规则。");
      return current;
    });
  }

  await updateJob(jobId, async (current) => {
    current.punctuationProcessing.batches = batches.length;
    appendLog(current, `开始用 ${current.punctuationProcessing.model} 补标点，共 ${batches.length} 批。`);
    return current;
  });

  const concurrency = clamp(Number(appConfig.processing.punctuationConcurrency || 3), 1, 6);
  const processBatch = async (batch, batchIndex, attempt) => {
    const retry = attempt === "retry";
    const startedAt = Date.now();
    try {
      await updateJob(jobId, async (current) => {
        current.metrics.requests = Number(current.metrics.requests || 0) + 1;
        if (retry) current.metrics.retries = Number(current.metrics.retries || 0) + 1;
        current.punctuationProcessing.requests += 1;
        return current;
      });
      const result = await provider.punctuateTranscript({
        prompt: punctuationPrompt(batch),
        inputCharacters: punctuationBatchCharacterCount(batch)
      });
      const durationMs = Date.now() - startedAt;
      const rawPath = path.join(
        jobDir(jobId),
        "raw-responses",
        `punctuation-${attempt}-${String(batchIndex).padStart(3, "0")}.json`
      );
      await fs.writeFile(rawPath, `${JSON.stringify(result.raw, null, 2)}\n`, "utf8");
      let rejectedItems = [];
      await updateJob(jobId, async (current) => {
        const applied = applyPunctuationModelResult(current.segments, batch, result.parsed);
        current.segments = applied.segments;
        if (retry) current.punctuationProcessing.completedRetryBatches += 1;
        else current.punctuationProcessing.completedBatches += 1;
        current.punctuationProcessing.acceptedTurns += applied.accepted;
        rejectedItems = applied.rejectedItems;
        current.punctuationProcessing.rawResponses = [
          ...(current.punctuationProcessing.rawResponses || []),
          rawPath
        ];
        addPunctuationUsage(current.punctuationProcessing, result.usage, durationMs);
        addUsage(current, result.usage);
        return current;
      });
      return { items: rejectedItems, requestFailed: false };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      let failedRawPath = null;
      if (error?.raw) {
        failedRawPath = path.join(
          jobDir(jobId),
          "raw-responses",
          `punctuation-${attempt}-${String(batchIndex).padStart(3, "0")}-failed.json`
        );
        await fs.writeFile(failedRawPath, `${JSON.stringify(error.raw, null, 2)}\n`, "utf8").catch(() => {
          failedRawPath = null;
        });
      }
      await updateJob(jobId, async (current) => {
        current.punctuationProcessing.requestDurationMs += durationMs;
        if (failedRawPath) {
          current.punctuationProcessing.rawResponses = [
            ...(current.punctuationProcessing.rawResponses || []),
            failedRawPath
          ];
        }
        current.punctuationProcessing.errors.push({
          batch: batchIndex,
          attempt,
          message: String(error?.message || error || "补标点失败").slice(0, 900)
        });
        appendLog(current, `${retry ? "补标点重试" : "补标点首轮"}第 ${batchIndex + 1} 批失败。`);
        return current;
      });
      return { items: batch, requestFailed: true };
    }
  };

  const initialResults = await mapWithConcurrency(batches, concurrency, (batch, batchIndex) => (
    processBatch(batch, batchIndex, "initial")
  ));
  const retryBatches = buildPunctuationRetryBatches(initialResults.flatMap((result) => result.items));
  await updateJob(jobId, async (current) => {
    current.punctuationProcessing.retryBatches = retryBatches.length;
    if (retryBatches.length) {
      appendLog(current, `首轮有 ${retryBatches.reduce((total, batch) => total + batch.length, 0)} 条未采用，拆成 ${retryBatches.length} 个小批次重试。`);
    }
    return current;
  });

  const retryResults = await mapWithConcurrency(retryBatches, concurrency, (batch, batchIndex) => (
    processBatch(batch, batchIndex, "retry")
  ));
  const fallbackItems = uniquePunctuationItems(retryResults.flatMap((result) => result.items));
  const terminalFailedBatches = retryResults.filter((result) => result.items.length > 0).length;

  return updateJob(jobId, async (current) => {
    current.punctuationProcessing.failedBatches = terminalFailedBatches;
    current.punctuationProcessing.rejectedTurns = fallbackItems.length;
    current.punctuationProcessing.fallbackTurns = fallbackItems.length;
    current.punctuationProcessing.status = fallbackItems.length ? "partial" : "done";
    current.punctuationProcessing.mode = "small_model";
    current.punctuationProcessing.completedAt = new Date().toISOString();
    current.punctuationProcessing.errors = current.punctuationProcessing.errors.slice(-50);
    if (current.mediaDetection?.ranges?.length) {
      current.segments = applyMediaRangesToSegments(current.segments, current.mediaDetection.ranges);
    }
    appendLog(current, `小模型标点处理完成：采用 ${current.punctuationProcessing.acceptedTurns} 条，回退 ${current.punctuationProcessing.fallbackTurns} 条，共请求 ${current.punctuationProcessing.requests} 次。`);
    return current;
  });
}

function addPunctuationUsage(processing, usage = {}, durationMs = 0) {
  processing.requestDurationMs += Number(durationMs || 0);
  processing.promptTokens += Number(usage.promptTokens || 0);
  processing.completionTokens += Number(usage.completionTokens || 0);
  processing.outputTokens += Number(usage.outputTokens ?? usage.completionTokens ?? 0);
  processing.reasoningTokens += Number(usage.reasoningTokens || 0);
  processing.cost += Number(usage.cost || 0);
}

function uniquePunctuationItems(items = []) {
  return [...new Map((items || []).map((item) => [String(item.id || ""), item])).values()];
}

async function organizeTranscriptBeforeMerge({ jobId, provider }) {
  let job = await updateJob(jobId, async (current) => {
    current.segments = snapshotSourceSpeakerTurns(current.segments);
    return current;
  });
  const batches = buildDialogueOrganizationBatches(job.segments);
  if (!batches.length) {
    return updateJob(jobId, async (current) => {
      current.transcriptOrganization = {
        enabled: true,
        status: "skipped",
        batches: 0,
        completedBatches: 0,
        fallbackBatches: 0,
        organizedTurns: 0,
        pendingTurns: 0,
        removedDuplicateTurns: 0,
        errors: []
      };
      current.transcriptPolish = {
        ...(current.transcriptPolish || {}),
        enabled: true,
        status: "skipped",
        batches: 0,
        polishedItems: 0,
        error: null
      };
      setJobStage(current, "organization", "skipped", { message: "没有可整理的对话。" });
      appendLog(current, "没有可整理的对话，直接使用原始转写。");
      return current;
    });
  }

  job = await updateJob(jobId, async (current) => {
    current.phase = "organizing_dialogue";
    current.progress = Math.max(current.progress || 0, 84);
    setJobStage(current, "organization", "running", {
      total: batches.length,
      processed: 0,
      model: current.config.transcriptPolishModel,
      message: "正在生成整理稿。"
    });
    current.transcriptOrganization = {
      enabled: true,
      status: "running",
      batches: batches.length,
      completedBatches: 0,
      fallbackBatches: 0,
      organizedTurns: 0,
      pendingTurns: 0,
      removedDuplicateTurns: 0,
      errors: [],
      startedAt: new Date().toISOString()
    };
    current.transcriptPolish = {
      ...(current.transcriptPolish || {}),
      enabled: true,
      status: "running",
      batches: batches.length,
      polishedItems: 0,
      startedAt: new Date().toISOString(),
      error: null
    };
    const concurrency = clamp(Number(current.config.transcriptPolishConcurrency || appConfig.processing.transcriptPolishConcurrency), 1, 8);
    appendLog(current, `开始结合上下文整理多人对话，共 ${batches.length} 批，并发数 ${concurrency}。`);
    return current;
  });

  const batchResults = new Array(batches.length);
  let completedBatches = 0;
  let fallbackBatches = 0;
  let organizedTurns = 0;
  let pendingTurns = 0;
  let removedDuplicateTurns = 0;
  const errors = [];
  const rawResponsePaths = [];
  const organizationRunId = Date.now();

  const concurrency = clamp(Number(job.config.transcriptPolishConcurrency || appConfig.processing.transcriptPolishConcurrency), 1, 8);

  await mapWithConcurrency(batches, concurrency, async (batch, batchPosition) => {
    await waitIfPaused(jobId);
    const currentJob = await readJob(jobId);
    const knownSpeakers = collectKnownSpeakers(currentJob.segments, currentJob.diarization);
    let batchResult;
    let rawPath = null;
    let batchUsage = null;

    try {
      await updateJob(jobId, async (current) => {
        recordRequest(current, "organization");
        return current;
      });
      const result = await retryTransientTask(() => provider.organizeSpeakerDialogue({
          prompt: dialogueOrganizationPrompt({
            meetingTitle: currentJob.config.meetingTitle,
            outputLanguage: currentJob.config.outputLanguage,
            batch,
            speakers: speakerOptionsForPrompt(knownSpeakers),
            promptTemplate: currentJob.config.transcriptPolishPrompt
          })
        }), {
          maxRetries: 3,
          onRetry: async ({ error, retryCount, delayMs }) => {
            await updateJob(jobId, async (current) => {
              appendLog(current, `多人对话整理 ${batch.batchId} 第${retryCount}次重试，等待${Math.ceil(delayMs / 1000)}秒：${error.message || "临时错误"}`);
              recordRequest(current, "organization", { retry: true });
              return current;
            });
          }
        });
      rawPath = path.join(jobDir(jobId), "raw-responses", `dialogue-organization-${organizationRunId}-${batch.batchId}.json`);
      await fs.writeFile(rawPath, `${JSON.stringify(result.raw, null, 2)}\n`, "utf8");
      rawResponsePaths.push(rawPath);
      batchResult = validateDialogueOrganization({
        batch,
        parsed: result.parsed,
        knownSpeakers
      });
      batchUsage = result.usage;
      organizedTurns += batchResult.turns.length;
      pendingTurns += batchResult.pendingCount;
      removedDuplicateTurns += batchResult.removedTurnIds.length;
    } catch (error) {
      batchResult = buildFallbackOrganizationResult(batch, error);
      fallbackBatches += 1;
      errors.push({ batchId: batch.batchId, message: error.message || "对话整理失败" });
      const errorPath = path.join(jobDir(jobId), "raw-responses", `dialogue-organization-${organizationRunId}-${batch.batchId}-error.json`);
      await fs.writeFile(errorPath, `${JSON.stringify({ message: error.message || "对话整理失败" }, null, 2)}\n`, "utf8");
    }

    batchResults[batchPosition] = batchResult;
    completedBatches += 1;
    await updateJob(jobId, async (current) => {
      if (batchUsage) addUsage(current, batchUsage);
      current.transcriptOrganization = {
        ...(current.transcriptOrganization || {}),
        status: "running",
        completedBatches,
        fallbackBatches,
        organizedTurns,
        pendingTurns,
        removedDuplicateTurns,
        errors,
        latestRawResponse: rawPath
      };
      current.transcriptPolish = {
        ...(current.transcriptPolish || {}),
        status: "running",
        polishedItems: organizedTurns,
        error: errors.at(-1) || null
      };
      current.stages.organization.processed = completedBatches;
      current.stages.organization.message = `已完成 ${completedBatches}/${batches.length} 批`;
      appendLog(current, batchResult.status === "accepted"
        ? `多人对话整理 ${completedBatches}/${batches.length} 完成。`
        : `多人对话整理 ${completedBatches}/${batches.length} 未通过检查，已使用该批原始转写。`);
      return current;
    });
    return batchResult;
  });

  job = await updateJob(jobId, async (current) => {
    current.segments = refreshSegmentTranscriptsFromTurns(
      applyDialogueOrganizationResults(current.segments, batchResults.filter(Boolean))
    );
    const status = fallbackBatches ? "partial" : "done";
    current.transcriptOrganization = {
      ...(current.transcriptOrganization || {}),
      status,
      rawResponses: rawResponsePaths,
      completedAt: new Date().toISOString()
    };
    current.transcriptPolish = {
      ...(current.transcriptPolish || {}),
      status,
      completedAt: new Date().toISOString(),
      error: errors.length ? errors.at(-1) : null
    };
    setJobStage(current, "organization", status === "done" ? "done" : "partial", {
      processed: completedBatches,
      total: batches.length,
      message: fallbackBatches ? `${fallbackBatches} 批使用原始稿。` : "整理稿已生成。"
    });
    appendLog(current, fallbackBatches
      ? `多人对话整理完成，${fallbackBatches} 批使用原始转写。`
      : "多人对话整理完成。");
    return current;
  });

  return updateJob(jobId, async (current) => {
    const rawResponses = current.transcriptOrganization?.rawResponses || [];
    await saveOrganizedRevision(current, {
      model: current.config.transcriptPolishModel,
      rawResponses
    });
    current.availableResults = { ...(current.availableResults || {}), organized: true };
    return current;
  });
}

async function skipTranscriptOrganizationBeforeMerge(jobId) {
  return updateJob(jobId, async (current) => {
    current.segments = snapshotSourceSpeakerTurns(current.segments);
    current.transcriptOrganization = {
      enabled: false,
      status: "skipped",
      batches: 0,
      completedBatches: 0,
      fallbackBatches: 0,
      organizedTurns: 0,
      pendingTurns: 0,
      removedDuplicateTurns: 0,
      errors: [],
      skippedAt: new Date().toISOString(),
      reason: "本次任务选择跳过整理稿。"
    };
    current.transcriptPolish = {
      ...(current.transcriptPolish || {}),
      enabled: false,
      status: "skipped",
      batches: 0,
      polishedItems: 0,
      completedAt: new Date().toISOString(),
      error: null
    };
    current.availableResults = { ...(current.availableResults || {}), organized: false };
    setJobStage(current, "organization", "skipped", {
      total: 0,
      processed: 0,
      message: "本次任务跳过整理稿，使用原始稿生成纪要。"
    });
    appendLog(current, "本次任务跳过整理稿，直接使用原始稿生成会议纪要。");
    return current;
  });
}

function buildFallbackTurnsFromTranscript(segments = []) {
  return segments.map((segment) => {
    if (segment.speakerTurns?.length) {
      return segment;
    }

    const transcript = String(segment.result?.transcript || segment.transcript || "").trim();
    if (!transcript) {
      return segment;
    }

    const range = parseTimeRange(segment.timeRange);
    return {
      ...segment,
      speakerTurns: [{
        start: range.start,
        end: range.end,
        speaker: null,
        label: "说话人未定",
        speakers: [],
        overlap: false,
        text: transcript,
        source: "fallback_transcript",
        unresolved: false,
        separationStatus: "not_needed"
      }]
    };
  });
}

function shouldWaitForDiarization(job) {
  if (!job?.config?.diarizationProvider || job.config.diarizationProvider === "none") {
    return false;
  }

  const status = job.diarizationStatus?.status;
  if (status === "done" || status === "failed" || status === "timeout" || status === "disabled") {
    return false;
  }

  return Boolean(job.diarizationStatus?.enabled);
}

function applyContinuousAsrToSegments(segments = [], continuousAsr = {}) {
  const words = Array.isArray(continuousAsr.words) ? continuousAsr.words : [];
  const fallbackTranscript = String(continuousAsr.transcript || "").trim();

  if (!words.length) {
    return segments.map((segment, index) => ({
      ...segment,
      status: segment.status === "pending" ? "done" : segment.status,
      result: {
        ...(segment.result || {}),
        time_range: segment.timeRange,
        transcript: String(segment.result?.transcript || "").trim() || (index === 0 ? fallbackTranscript : "")
      }
    }));
  }

  return segments.map((segment) => {
    const range = parseTimeRange(segment.timeRange);
    const segmentWords = words.filter((word) => {
      const start = Number(word.start) || 0;
      const end = Number(word.end) || 0;
      return Math.max(range.start, start) < Math.min(range.end, end);
    });
    return {
      ...segment,
      status: segment.status === "pending" ? "done" : segment.status,
      result: {
        ...(segment.result || {}),
        time_range: segment.timeRange,
        transcript: String(segment.result?.transcript || "").trim() || joinWordTexts(segmentWords.map((word) => word.text))
      }
    };
  });
}

async function readOriginalAsrTranscripts(job) {
  const paths = Array.isArray(job.continuousAsr?.rawResponses) ? job.continuousAsr.rawResponses : [];
  if (!paths.length) return [];
  return Promise.all(paths.map(async (rawPath) => {
    try {
      const raw = JSON.parse(await fs.readFile(rawPath, "utf8"));
      return String(raw?.text || raw?.transcription || raw?.rawText || "").trim();
    } catch {
      return "";
    }
  }));
}

function refreshSegmentTranscriptsFromTurns(segments = []) {
  return segments.map((segment) => {
    if (!segment.speakerTurns?.length) {
      return segment;
    }

    const transcript = segment.speakerTurns
      .map((turn) => String(turn.text || "").trim())
      .filter(Boolean)
      .join("\n");
    return {
      ...segment,
      result: {
        ...(segment.result || {}),
        time_range: segment.timeRange,
        transcript: transcript || String(segment.result?.transcript || "").trim()
      }
    };
  });
}

function startDiarizationTask({ jobId, inputPath, provider, speakerCount, mode, timeoutSeconds, device }) {
  runDiarizationWithStatus({
    jobId,
    inputPath,
    provider,
    speakerCount,
    mode,
    timeoutSeconds,
    device,
    minSpeakers: 1,
    maxSpeakers: 6,
    onEvent: (event) => updateDiarizationStatus(jobId, event)
  })
    .then(async (diarization) => {
      await updateJob(jobId, async (current) => {
        current.diarization = {
          provider: diarization.provider,
          model: diarization.model,
          speakers: diarization.speakers,
          segments: diarization.segments,
          regularSegments: diarization.regularSegments || diarization.segments,
          exclusiveSegments: diarization.exclusiveSegments || []
        };
        if (current.config?.containsPlayedMedia) {
          const candidates = buildMediaCandidates({
            diarization: current.diarization,
            participantCount: current.config.participantCount || 0
          });
          current.mediaDetection = {
            ...(current.mediaDetection || {}),
            status: "ready",
            candidates,
            ranges: current.mediaDetection?.ranges || [],
            rebuiltAt: new Date().toISOString()
          };
        }
        setJobStage(current, "diarization", "done", {
          processed: diarization.segments.length,
          total: diarization.segments.length,
          model: diarization.model || diarization.provider,
          message: `识别到 ${diarization.speakers.length} 个匿名说话人。`
        });
        if (current.phase === "retry_diarization") {
          current.status = "done";
          current.phase = "done";
          current.progress = 100;
          current.error = null;
        }
        current.files.outputs = current.files.outputs || {};
        current.files.outputs.diarization = diarization.outputPath;
        current.diarizationStatus = {
          ...(current.diarizationStatus || {}),
          enabled: true,
          status: "done",
          phase: "done",
          completedAt: new Date().toISOString(),
          heartbeatAt: new Date().toISOString(),
          message: `说话人分离完成，识别到 ${diarization.speakers.length} 个说话人标签。`,
          error: null,
          progress: {
            completed: 1,
            total: 1,
            percent: 100
          },
          logPath: diarization.logPath || current.diarizationStatus?.logPath || null
        };
        appendLog(current, `说话人分离完成，识别到 ${diarization.speakers.length} 个说话人标签。`);
        return current;
      });
      await refreshDiarizationOutputs(jobId);
    })
    .catch(async (error) => {
      await updateJob(jobId, async (current) => {
        current.diarizationStatus = {
          ...(current.diarizationStatus || {}),
          enabled: true,
          status: "failed",
          phase: "failed",
          completedAt: new Date().toISOString(),
          heartbeatAt: new Date().toISOString(),
          message: "本地说话人分离已停止，转写和纪要继续处理。",
          error: {
            message: error.message || "说话人分离失败。"
          }
        };
        setJobStage(current, "diarization", "failed", {
          error: { message: error.message || "说话人分离失败。" },
          message: "说话人分析失败，保留转写正文。"
        });
        if (current.phase === "retry_diarization") {
          current.status = current.availableResults?.source ? "partial" : "failed";
          current.phase = "retry_diarization_failed";
          current.error = { message: error.message || "说话人分离失败。" };
        }
        appendLog(current, `说话人分离失败：${error.message || "未知错误"}。转写和纪要继续处理。`);
        return current;
      });
    });
}

async function updateDiarizationStatus(jobId, event = {}) {
  await updateJob(jobId, async (current) => {
    const status = {
      enabled: true,
      status: "running",
      phase: "running",
      elapsedSeconds: 0,
      ...(current.diarizationStatus || {})
    };

    const now = new Date().toISOString();
    if (event.type === "started") {
      status.status = "running";
      status.phase = event.phase || "starting";
      status.startedAt = event.startedAt || now;
      status.heartbeatAt = now;
      status.pid = event.pid || null;
      status.timeoutSeconds = event.timeoutSeconds || status.timeoutSeconds;
      status.logPath = event.logPath || status.logPath || null;
      status.message = "本地说话人分离已启动，转写会继续处理。";
      appendLog(current, "本地说话人分离已在后台启动，转写会继续处理。");
    }

    if (event.type === "heartbeat") {
      status.heartbeatAt = event.heartbeatAt || now;
      status.elapsedSeconds = event.elapsedSeconds ?? elapsedSeconds(status.startedAt);
      status.pid = event.pid || status.pid || null;
    }

    if (event.type === "status" || event.type === "device" || event.type === "progress") {
      status.status = "running";
      status.phase = event.phase || status.phase || "running";
      status.heartbeatAt = now;
      status.elapsedSeconds = elapsedSeconds(status.startedAt);
      status.message = event.message || status.message || "正在本地分析说话人。";
      if (event.device) status.device = event.device;
      if (event.step || event.total !== undefined || event.completed !== undefined) {
        status.progress = {
          step: event.step || status.progress?.step || "",
          completed: Number(event.completed ?? status.progress?.completed ?? 0),
          total: Number(event.total ?? status.progress?.total ?? 0),
          percent: percent(event.completed, event.total)
        };
      }
    }

    if (event.type === "device_error") {
      status.phase = "device_failed";
      status.heartbeatAt = now;
      status.elapsedSeconds = elapsedSeconds(status.startedAt);
      status.message = `${event.device || "当前设备"} 运行失败，正在尝试回退。`;
      status.lastDeviceError = event.message || "";
      appendLog(current, `说话人分离设备回退：${event.device || "unknown"} 失败。`);
    }

    if (event.type === "stderr" || event.type === "stdout") {
      status.heartbeatAt = now;
      status.elapsedSeconds = elapsedSeconds(status.startedAt);
      if (event.message) {
        status.lastOutput = String(event.message).slice(-300);
      }
    }

    if (event.type === "timeout") {
      status.status = "timeout";
      status.phase = "timeout";
      status.heartbeatAt = event.heartbeatAt || now;
      status.elapsedSeconds = event.elapsedSeconds ?? elapsedSeconds(status.startedAt);
      status.message = event.message || "本地说话人分离超过时间限制，已停止。";
    }

    if (event.type === "complete") {
      status.status = "writing";
      status.phase = event.phase || "writing_output";
      status.heartbeatAt = now;
      status.elapsedSeconds = elapsedSeconds(status.startedAt);
      status.message = event.message || "正在写入说话人时间轴。";
    }

    current.diarizationStatus = status;
    return current;
  });
}

async function refreshDiarizationOutputs(jobId) {
  const job = await readJob(jobId);
  if (!job.files?.outputs?.transcript && !job.files?.outputs?.json && !job.files?.outputs?.minutes) {
    return;
  }

  if (job.files.outputs.transcript) {
    await fs.writeFile(job.files.outputs.transcript, buildTranscriptMarkdown({ job, segments: job.segments }), "utf8");
  }

  if (job.files.outputs.sourceTranscript) {
    await fs.writeFile(job.files.outputs.sourceTranscript, buildTranscriptMarkdown({ job, segments: job.segments, source: true }), "utf8");
  }

  if (job.files.outputs.minutes && job.minutes) {
    await fs.writeFile(job.files.outputs.minutes, buildMinutesMarkdown({ job, result: job.minutes }), "utf8");
  }

  if (job.files.outputs.actions && job.minutes) {
    await fs.writeFile(job.files.outputs.actions, buildActionItemsMarkdown({ job, result: job.minutes }), "utf8");
  }

  if (job.files.outputs.json) {
    const result = {
      job: {
        id: job.id,
        config: job.config,
        createdAt: job.createdAt,
        completedAt: job.updatedAt
      },
      continuousAsr: job.continuousAsr,
      segments: job.segments,
      diarization: job.diarization,
      sourceSeparation: job.sourceSeparation,
      transcriptPolish: job.transcriptPolish,
      transcriptOrganization: job.transcriptOrganization,
      minutes: job.minutes
    };
    await fs.writeFile(job.files.outputs.json, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  }

  if (job.status === "done") {
    await syncTextRepositoryForJob(jobId, job);
  }
}

async function syncTextRepositoryForJob(jobId, sourceJob) {
  try {
    const repository = await syncMeetingRepository(sourceJob || await readJob(jobId));
    await updateJob(jobId, async (current) => {
      current.textRepository = repository;
      appendLog(current, "已同步到会议文本仓库。");
      return current;
    });
  } catch (error) {
    await updateJob(jobId, async (current) => {
      current.textRepository = {
        ...(current.textRepository || {}),
        error: {
          message: error.message || "同步会议文本仓库失败。"
        }
      };
      appendLog(current, `同步会议文本仓库失败：${error.message || "未知错误"}`);
      return current;
    }).catch(() => {});
  }
}

async function clearAssistantDerivedData(jobId) {
  const directory = path.join(jobDir(jobId), "assistant");
  for (const name of ["participants.json", "actions.json", "topics.json", "search-index.json"]) {
    await fs.rm(path.join(directory, name), { force: true }).catch(() => {});
  }
}

async function waitIfPaused(jobId) {
  while (true) {
    const job = await readJob(jobId);
    if (!job.control?.pauseRequested) {
      if (job.status === "paused" || job.status === "pausing") {
        return updateJob(jobId, async (current) => {
          current.status = "running";
          current.phase = "resuming";
          appendLog(current, "任务继续处理。");
          return current;
        });
      }
      return job;
    }

    if (job.status !== "paused") {
      await updateJob(jobId, async (current) => {
        current.status = "paused";
        current.phase = "paused";
        appendLog(current, "任务已暂停。");
        return current;
      });
    }

    await sleep(1500);
  }
}

async function markJobFailed(jobId, error) {
  try {
    await updateJob(jobId, async (job) => {
      job.status = "failed";
      job.segments = job.segments.map((segment) => (
        segment.status === "running" ? { ...segment, status: "failed" } : segment
      ));
      job.error = {
        message: error.message || "任务失败。",
        status: error.status || null
      };
      const runningStage = Object.entries(job.stages || {}).find(([, stage]) => stage?.status === "running")?.[0];
      if (runningStage) {
        setJobStage(job, runningStage, "failed", { error: job.error, message: job.error.message });
      }
      appendLog(job, `任务失败：${job.error.message}`);
      return job;
    });
  } catch (writeError) {
    console.error(writeError);
  }
}

function addUsage(job, usage = {}) {
  job.usage.totalTokens += usage.totalTokens || 0;
  job.usage.promptTokens += usage.promptTokens || 0;
  job.usage.completionTokens += usage.completionTokens || 0;
  job.usage.cost += usage.cost || 0;
}

function hasRunningSegment(job) {
  return job.segments.some((segment) => segment.status === "running");
}

function forcedAlignmentLanguage(outputLanguage = "") {
  const value = String(outputLanguage).trim().toLowerCase();
  if (value.startsWith("en")) return "English";
  if (value.startsWith("ja")) return "Japanese";
  if (value.startsWith("ko")) return "Korean";
  if (value.startsWith("yue")) return "Cantonese";
  return "Chinese";
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function createUploadedJob({ file, body = {}, settings = {} }) {
  if (!file) {
    const error = new Error("请上传会议录音文件。");
    error.status = 400;
    throw error;
  }

  const transcriptionProvider = String(body.transcriptionProvider || settings.transcriptionProvider || "openrouter").trim();
  const processingMode = String(body.processingMode || settings.processingMode || "full") === "transcription_only"
    ? "transcription_only"
    : "full";
  const profile = String(body.profile || settings.profile || "fast") === "quality" ? "quality" : "fast";
  const enableTranscriptOrganization = body.enableTranscriptOrganization !== undefined
    ? booleanFormValue(body.enableTranscriptOrganization)
    : body.skipTranscriptOrganization !== undefined
      ? !booleanFormValue(body.skipTranscriptOrganization)
      : Boolean(settings.enableTranscriptOrganization);
  const punctuationModelEnabled = body.punctuationModelEnabledSubmitted !== undefined
    ? booleanFormValue(body.punctuationModelEnabled)
    : settings.punctuationModelEnabled !== false;
  const containsPlayedMedia = body.containsPlayedMediaSubmitted !== undefined
    ? booleanFormValue(body.containsPlayedMedia)
    : Boolean(body.containsPlayedMedia ?? settings.containsPlayedMedia);
  const apiKey = String(body.apiKey || settings.apiKey || appConfig.openRouter.apiKey || "").trim();
  const usesOnlineAsr = transcriptionProvider === "openrouter" || transcriptionProvider === "hybrid_local_openrouter";
  const usesLocalAsr = transcriptionProvider.startsWith("local_qwen") || transcriptionProvider === "hybrid_local_openrouter";
  if (!apiKey && (processingMode === "full" || usesOnlineAsr)) {
    const error = new Error(processingMode === "full"
      ? "缺少 OpenRouter API key。完整处理需要生成会议纪要。"
      : "缺少 OpenRouter API key。当前转写来源是在线 ASR。");
    error.status = 400;
    throw error;
  }
  const localQwenAsrApiKey = String(body.localQwenAsrApiKey || settings.localQwenAsrApiKey || appConfig.localQwenAsr.apiKey || "").trim();
  if (usesLocalAsr && !localQwenAsrApiKey) {
    const error = new Error("缺少本地 Qwen3-ASR 服务访问令牌。");
    error.status = 400;
    throw error;
  }

  const id = createJobId();
  const dir = jobDir(id);
  await fs.mkdir(dir, { recursive: true });
  const uploadName = normalizeUploadName(file.originalname);
  assertSupportedAudio(uploadName);
  const originalPath = path.join(dir, `original-${sanitizeFilename(uploadName)}`);
  await fs.rename(file.path, originalPath);

  const config = {
    provider: "openrouter",
    processingMode,
    profile,
    transcriptionProvider,
    transcriptionModel: String(body.transcriptionModel || settings.transcriptionModel || body.model || appConfig.openRouter.defaultTranscriptionModel).trim(),
    minutesModel: String(body.minutesModel || settings.minutesModel || body.summaryModel || appConfig.openRouter.defaultMinutesModel).trim(),
    transcriptPolishModel: String(body.transcriptPolishModel || transcriptPolishModelOrDefault(settings.transcriptPolishModel)).trim(),
    punctuationModel: String(body.punctuationModel || settings.punctuationModel || appConfig.openRouter.defaultPunctuationModel).trim(),
    punctuationModelEnabled,
    minutesPrompt: String(body.minutesPrompt || settings.minutesPrompt || DEFAULT_MERGE_PROMPT_TEMPLATE).trim(),
    transcriptPolishPrompt: dialoguePromptOrDefault(body.transcriptPolishPrompt || settings.transcriptPolishPrompt),
    diarizationProvider: String(body.diarizationProvider || settings.diarizationProvider || "none").trim(),
    diarizationMode: String(body.diarizationMode || settings.diarizationMode || "auto").trim(),
    diarizationDevice: String(body.diarizationDevice || settings.diarizationDevice || appConfig.diarization.device || "auto").trim(),
    diarizationTimeoutMinutes: clamp(Number(body.diarizationTimeoutMinutes ?? settings.diarizationTimeoutMinutes ?? appConfig.diarization.timeoutMinutes ?? 30), 5, 120),
    speakerCount: clamp(Number(body.speakerCount ?? settings.speakerCount ?? 0), 0, 12),
    containsPlayedMedia,
    participantCount: clamp(Number(body.participantCount ?? settings.participantCount ?? 0), 0, 20),
    baseUrl: String(body.baseUrl || settings.baseUrl || appConfig.openRouter.baseUrl).trim(),
    localQwenAsrBaseUrl: String(body.localQwenAsrBaseUrl || settings.localQwenAsrBaseUrl || appConfig.localQwenAsr.baseUrl).trim(),
    localQwenAsrModel: String(body.localQwenAsrModel || (profile === "quality" ? "Qwen/Qwen3-ASR-1.7B" : settings.localQwenAsrModel || appConfig.localQwenAsr.model)).trim(),
    localQwenAsrConcurrency: 1,
    repositoryRoot: String(body.repositoryRoot || settings.repositoryRoot || "data/meetings").trim(),
    keepIntermediateFiles: Boolean(settings.keepIntermediateFiles),
    autoWriteMarkdown: settings.autoWriteMarkdown !== false,
    defaultExportFormats: Array.isArray(settings.defaultExportFormats) ? settings.defaultExportFormats : ["markdown", "json"],
    segmentMinutes: clamp(Number(body.segmentMinutes || settings.segmentMinutes || 4), 1, 4),
    transcriptPolishConcurrency: clamp(Number(body.transcriptPolishConcurrency ?? settings.transcriptPolishConcurrency ?? appConfig.processing.transcriptPolishConcurrency), 1, 8),
    enableTranscriptOrganization,
    skipTranscriptOrganization: !enableTranscriptOrganization,
    outputLanguage: String(body.outputLanguage || settings.outputLanguage || "zh-CN").trim(),
    meetingTitle: String(body.meetingTitle || settings.meetingTitle || "会议纪要").trim()
  };
  const job = await createJobRecord({ id, config, originalFile: originalPath });
  return { job, apiKey, localQwenAsrApiKey };
}

function requireIntegrationToken(req, res, next) {
  const expected = String(process.env.MEETING_INTEGRATION_TOKEN || "").trim();
  if (!expected) {
    res.status(503).json({ error: "尚未配置 MEETING_INTEGRATION_TOKEN。" });
    return;
  }
  const authorization = String(req.headers.authorization || "");
  const supplied = authorization.startsWith("Bearer ")
    ? authorization.slice(7).trim()
    : String(req.headers["x-integration-token"] || "").trim();
  if (supplied !== expected) {
    res.status(401).json({ error: "集成 Token 不正确。" });
    return;
  }
  next();
}

async function cleanupIntermediateAudio(job) {
  if (job.config?.keepIntermediateFiles) return;
  for (const directory of ["segments", "continuous-asr", "speaker-turns", "overlap-turns", "source-separation", "supplemental-audio"]) {
    await fs.rm(path.join(jobDir(job.id), directory), { recursive: true, force: true }).catch(() => {});
  }
}

async function updateJobDiskMetric(jobId) {
  const bytes = await directorySize(jobDir(jobId));
  return updateJob(jobId, async (job) => {
    job.metrics.jobDiskBytes = bytes;
    return job;
  });
}

async function directorySize(directory) {
  let total = 0;
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) total += await directorySize(entryPath);
    else if (entry.isFile()) total += (await fs.stat(entryPath)).size;
  }
  return total;
}

function applySpeakerOperation(job, action, first, second) {
  const labels = new Map((job.diarization?.speakers || []).map((item) => [item.speaker, item.label]));
  const targetId = (speaker) => {
    if (action === "merge") return speaker === first ? second : speaker;
    if (speaker === first) return second;
    if (speaker === second) return first;
    return speaker;
  };
  const targetLabel = (speaker, fallback) => labels.get(targetId(speaker)) || fallback;
  const updateTurn = (turn) => {
    const original = turn.speaker;
    if (original === first || (action === "swap" && original === second)) {
      turn.speaker = targetId(original);
      turn.label = targetLabel(original, turn.label);
      turn.manualSpeaker = turn.speaker;
      turn.speakerSource = "manual";
      turn.reviewStatus = "confirmed";
    }
    turn.speakers = (turn.speakers || []).map((item) => ({
      ...item,
      speaker: targetId(item.speaker),
      label: targetLabel(item.speaker, item.label)
    }));
    turn.sourceSpeakers = (turn.sourceSpeakers || []).map((item) => ({
      ...item,
      speaker: targetId(item.speaker),
      label: targetLabel(item.speaker, item.label)
    }));
  };

  for (const segment of job.segments || []) {
    for (const listName of ["speakerTurns", "sourceSpeakerTurns", "removedSpeakerTurns"]) {
      for (const turn of segment[listName] || []) updateTurn(turn);
    }
    for (const listName of ["speakerSegments", "regularSpeakerSegments"]) {
      for (const item of segment[listName] || []) {
        const original = item.speaker;
        item.speaker = targetId(original);
        item.label = targetLabel(original, item.label);
      }
    }
    segment.speakers = [...new Set((segment.speakers || []).map(targetId))];
  }
  for (const listName of ["segments", "regularSegments", "exclusiveSegments"]) {
    for (const item of job.diarization?.[listName] || []) {
      const original = item.speaker;
      item.speaker = targetId(original);
      item.label = targetLabel(original, item.label);
    }
  }
  const nextSpeakers = new Map();
  for (const item of job.diarization?.speakers || []) {
    const id = targetId(item.speaker);
    nextSpeakers.set(id, { speaker: id, label: labels.get(id) || item.label });
  }
  if (job.diarization) job.diarization.speakers = [...nextSpeakers.values()];
}

function sanitizeFilename(filename) {
  const ext = path.extname(filename);
  const base = path.basename(filename, ext).replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "audio";
  return `${base}${ext.toLowerCase()}`;
}

function normalizeUploadName(filename) {
  try {
    const decoded = Buffer.from(filename, "latin1").toString("utf8");
    return decoded.includes("�") ? filename : decoded;
  } catch {
    return filename;
  }
}

function dialoguePromptOrDefault(value) {
  const prompt = String(value || "").trim();
  return prompt.includes("{{targetsJson}}") && prompt.includes("DIALOGUE_ORGANIZATION_V7")
    ? prompt
    : DEFAULT_TRANSCRIPT_POLISH_PROMPT_TEMPLATE;
}

function transcriptPolishModelOrDefault(value) {
  const model = String(value || "").trim();
  return !model || model === "qwen/qwen3.6-flash"
    ? appConfig.openRouter.defaultTranscriptPolishModel
    : model;
}

function toPublicSettings(settings = {}) {
  return {
    provider: "openrouter",
    transcriptionProvider: settings.transcriptionProvider || "openrouter",
    processingMode: settings.processingMode || "full",
    profile: settings.profile || "fast",
    meetingTitle: settings.meetingTitle || "会议纪要",
    defaultTranscriptionModel: settings.transcriptionModel || appConfig.openRouter.defaultTranscriptionModel,
    localQwenAsrBaseUrl: settings.localQwenAsrBaseUrl || appConfig.localQwenAsr.baseUrl,
    localQwenAsrModel: settings.localQwenAsrModel || appConfig.localQwenAsr.model,
    localQwenAsrConcurrency: 1,
    defaultLocalQwenAsrBaseUrl: appConfig.localQwenAsr.baseUrl,
    defaultLocalQwenAsrModel: appConfig.localQwenAsr.model,
    transcriptPolishModel: transcriptPolishModelOrDefault(settings.transcriptPolishModel),
    punctuationModel: settings.punctuationModel || appConfig.openRouter.defaultPunctuationModel,
    defaultPunctuationModel: appConfig.openRouter.defaultPunctuationModel,
    punctuationModelEnabled: settings.punctuationModelEnabled !== false,
    enableTranscriptOrganization: Boolean(settings.enableTranscriptOrganization),
    defaultTranscriptPolishModel: appConfig.openRouter.defaultTranscriptPolishModel,
    defaultMinutesModel: settings.minutesModel || appConfig.openRouter.defaultMinutesModel,
    minutesPrompt: settings.minutesPrompt || DEFAULT_MERGE_PROMPT_TEMPLATE,
    defaultMinutesPrompt: DEFAULT_MERGE_PROMPT_TEMPLATE,
    transcriptPolishPrompt: dialoguePromptOrDefault(settings.transcriptPolishPrompt),
    defaultTranscriptPolishPrompt: DEFAULT_TRANSCRIPT_POLISH_PROMPT_TEMPLATE,
    baseUrl: settings.baseUrl || appConfig.openRouter.baseUrl,
    segmentMinutes: settings.segmentMinutes || 4,
    transcriptPolishConcurrency: clamp(Number(settings.transcriptPolishConcurrency || appConfig.processing.transcriptPolishConcurrency), 1, 8),
    outputLanguage: settings.outputLanguage || "zh-CN",
    diarizationProvider: settings.diarizationProvider || "none",
    diarizationMode: settings.diarizationMode || "auto",
    diarizationDevice: settings.diarizationDevice || appConfig.diarization.device || "auto",
    diarizationTimeoutMinutes: settings.diarizationTimeoutMinutes || appConfig.diarization.timeoutMinutes || 30,
    speakerCount: settings.speakerCount || 0,
    containsPlayedMedia: Boolean(settings.containsPlayedMedia),
    participantCount: Math.max(0, Number(settings.participantCount || 0)),
    repositoryRoot: settings.repositoryRoot || "data/meetings",
    keepIntermediateFiles: Boolean(settings.keepIntermediateFiles),
    autoWriteMarkdown: settings.autoWriteMarkdown !== false,
    defaultExportFormats: Array.isArray(settings.defaultExportFormats) && settings.defaultExportFormats.length
      ? settings.defaultExportFormats
      : ["markdown", "json"],
    hasEnvApiKey: Boolean(appConfig.openRouter.apiKey),
    hasSavedApiKey: Boolean(settings.apiKey),
    hasApiKey: Boolean(settings.apiKey || appConfig.openRouter.apiKey),
    hasLocalQwenAsrApiKey: Boolean(settings.localQwenAsrApiKey || appConfig.localQwenAsr.apiKey),
    apiKeySource: settings.apiKey ? "saved" : (appConfig.openRouter.apiKey ? "env" : "none"),
    settingsFile: "data/app-settings.json"
  };
}

async function getJobOriginalAudio(jobId) {
  const job = await readJob(jobId);
  const originalPath = job.files?.original;
  if (!originalPath) {
    const error = new Error("源音频文件不存在。");
    error.status = 404;
    throw error;
  }

  const resolvedJobDir = path.resolve(jobDir(jobId));
  const resolvedAudioPath = path.resolve(originalPath);
  if (!isPathInside(resolvedAudioPath, resolvedJobDir)) {
    const error = new Error("源音频路径无效。");
    error.status = 403;
    throw error;
  }

  let stat = null;
  try {
    stat = await fs.stat(resolvedAudioPath);
  } catch (error) {
    if (error.code === "ENOENT") {
      const notFound = new Error("源音频文件不存在。");
      notFound.status = 404;
      throw notFound;
    }
    throw error;
  }

  if (!stat.isFile()) {
    const error = new Error("源音频文件不存在。");
    error.status = 404;
    throw error;
  }

  return {
    path: resolvedAudioPath,
    filename: path.basename(resolvedAudioPath).replace(/^original-/, "") || "meeting-audio",
    mimeType: mimeTypeForAudio(resolvedAudioPath)
  };
}

async function getSafeJobOutputFile(jobId, job, filePath) {
  const resolvedFilePath = path.resolve(filePath);
  const allowedRoots = [
    jobDir(jobId),
    job?.textRepository?.meetingDir
  ]
    .filter(Boolean)
    .map((root) => path.resolve(root));

  if (!allowedRoots.some((root) => isPathInside(resolvedFilePath, root))) {
    const error = new Error("文件路径无效。");
    error.status = 403;
    throw error;
  }

  let stat = null;
  try {
    stat = await fs.stat(resolvedFilePath);
  } catch (error) {
    if (error.code === "ENOENT") {
      const notFound = new Error("文件不存在。");
      notFound.status = 404;
      throw notFound;
    }
    throw error;
  }

  if (!stat.isFile()) {
    const error = new Error("文件不存在。");
    error.status = 404;
    throw error;
  }

  return resolvedFilePath;
}

function isPathInside(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return relative === "" || (relative && !relative.startsWith("..") && !path.isAbsolute(relative));
}

function mimeTypeForAudio(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const types = {
    ".aac": "audio/aac",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".oga": "audio/ogg",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".wav": "audio/wav",
    ".weba": "audio/webm",
    ".webm": "audio/webm"
  };
  return types[ext] || "application/octet-stream";
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function stringOrCurrent(value, current) {
  if (typeof value !== "string") return current;
  const trimmed = value.trim();
  return trimmed || current;
}

function booleanOrCurrent(value, current) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (["true", "1", "yes", "on"].includes(value.toLowerCase())) return true;
    if (["false", "0", "no", "off"].includes(value.toLowerCase())) return false;
  }
  return current;
}

function booleanFormValue(value) {
  if (value === true) return true;
  return ["1", "true", "on", "yes"].includes(String(value || "").trim().toLowerCase());
}

function exportFormatsOrCurrent(value, current) {
  const allowed = new Set(["markdown", "json"]);
  const source = Array.isArray(value) ? value : String(value || "").split(",");
  const formats = source.map((item) => String(item || "").trim()).filter((item) => allowed.has(item));
  return formats.length ? [...new Set(formats)] : current;
}

function normalizeMinutesDraft(value = {}) {
  return {
    title: stringValue(value.title),
    overview: stringValue(value.overview ?? value.summary),
    key_points: objectArray(value.key_points),
    decisions: objectArray(value.decisions),
    action_items: objectArray(value.action_items ?? value.actionItems),
    open_questions: objectArray(value.open_questions ?? value.openQuestions),
    risks: objectArray(value.risks),
    segment_summaries: objectArray(value.segment_summaries)
  };
}

function stringValue(value) {
  return typeof value === "string" ? value : "";
}

function objectArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((item) => item && typeof item === "object" && !Array.isArray(item))
    .map((item) => ({ ...item }));
}

function resolveDiarizationMode(config, segments = []) {
  const requested = String(config?.diarizationMode || "auto").trim();
  if (requested === "fast" || requested === "full" || requested === "off") {
    return requested;
  }

  const durationSeconds = totalSegmentDuration(segments);
  return durationSeconds > 20 * 60 ? "fast" : "full";
}

function totalSegmentDuration(segments = []) {
  let maxEnd = 0;
  for (const segment of segments) {
    const range = parseTimeRange(segment.timeRange || "");
    maxEnd = Math.max(maxEnd, range.end);
  }
  return maxEnd;
}

function parseTimeRange(timeRange = "") {
  const [start, end] = timeRange.split("-");
  return {
    start: parseTimestamp(start),
    end: parseTimestamp(end)
  };
}

function parseTimestamp(value = "") {
  const parts = value.trim().split(":").map((part) => Number(part));
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
    return 0;
  }
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function joinWordTexts(values) {
  let output = "";
  for (const value of values) {
    const text = String(value || "").trim();
    if (!text) continue;
    if (output && needsSpace(output.at(-1), text[0])) {
      output += " ";
    }
    output += text;
  }
  return output;
}

function needsSpace(left, right) {
  return /[A-Za-z0-9]/.test(left || "") && /[A-Za-z0-9]/.test(right || "");
}

function roundTimeMs(value) {
  return Math.round((Number(value) || 0) * 1000) / 1000;
}

function formatSecondsMs(value) {
  const total = Math.max(0, Number(value) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = Math.floor(total % 60);
  const milliseconds = Math.round((total - Math.floor(total)) * 1000);
  return `${[hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":")}.${String(milliseconds).padStart(3, "0")}`;
}

function elapsedSeconds(startedAt) {
  const started = Date.parse(startedAt || "");
  if (!Number.isFinite(started)) return 0;
  return Math.max(0, Math.round((Date.now() - started) / 1000));
}

function percent(completed, total) {
  const done = Number(completed);
  const all = Number(total);
  if (!Number.isFinite(done) || !Number.isFinite(all) || all <= 0) {
    return null;
  }
  return Math.max(0, Math.min(100, Math.round((done / all) * 100)));
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}
