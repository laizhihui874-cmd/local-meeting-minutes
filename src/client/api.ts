import type { AppSettings, JobSummary, MinutesDraft } from "./types";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);

  if (!response.ok) {
    const errorBody = await response.json().catch(() => null);
    const error = new Error(errorBody?.error || `Request failed: ${response.status}`);
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }

  return response.json() as Promise<T>;
}

export function getConfig() {
  return requestJson<AppSettings>("/api/config");
}

export function getSettings() {
  return requestJson<AppSettings>("/api/settings");
}

export type LocalAsrStatus = {
  status: "ready" | "unavailable" | string;
  provider: string;
  baseUrl: string;
  model: string;
  modelAvailable?: boolean | null;
  error?: string;
};

export function getLocalAsrStatus() {
  return requestJson<LocalAsrStatus>("/api/local-asr/status");
}

export type LocalAsrManagerStatus = {
  status: string;
  phase?: string | null;
  progress: number;
  message: string;
  runtimeReady: boolean;
  modelReady: boolean;
  asrModelReady?: boolean;
  alignerReady?: boolean;
  alignerModelId?: string;
  serviceReachable: boolean;
  managedService: boolean;
  busy: boolean;
  baseUrl: string;
  model: string;
  modelId?: string;
  profile?: "fast" | "quality" | string;
  downloadedBytes: number;
  expectedModelBytes: number;
  pid?: number | null;
  logTail?: string;
};

export function getLocalAsrManagerStatus(profile?: string) {
  const query = profile ? `?profile=${encodeURIComponent(profile)}` : "";
  return requestJson<LocalAsrManagerStatus>(`/api/local-asr/manager${query}`);
}

export function prepareLocalAsr(profile?: string) {
  return requestJson<LocalAsrManagerStatus>("/api/local-asr/prepare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile })
  });
}

export function startLocalAsr(profile?: string) {
  return requestJson<LocalAsrManagerStatus>("/api/local-asr/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile })
  });
}

export function stopLocalAsr() {
  return requestJson<LocalAsrManagerStatus>("/api/local-asr/stop", { method: "POST" });
}

export type LocalDiarizationManagerStatus = {
  status: string;
  phase?: string | null;
  progress: number;
  message: string;
  runtimeReady: boolean;
  modelsReady: boolean;
  modelStates: Array<{ id: string; directory: string; ready: boolean }>;
  modelSource: string;
  offlineOnly: boolean;
  busy: boolean;
  downloadedBytes: number;
  expectedModelBytes: number;
  logTail?: string;
};

export function getLocalDiarizationManagerStatus() {
  return requestJson<LocalDiarizationManagerStatus>("/api/local-diarization/manager");
}

export function prepareLocalDiarization() {
  return requestJson<LocalDiarizationManagerStatus>("/api/local-diarization/prepare", { method: "POST" });
}

export function saveSettings(settings: AppSettings & { apiKey?: string; clearApiKey?: boolean }) {
  return requestJson<AppSettings>("/api/settings", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(settings)
  });
}

export function listJobs() {
  return requestJson<JobSummary[]>("/api/jobs");
}

export function getJob(jobId: string) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}`);
}

export function retryJobStage(jobId: string, stage: string, model?: string) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}/stages/${encodeURIComponent(stage)}/retry`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(model ? { model } : {})
  });
}

export function revertOrganizedTranscript(jobId: string, revisionId: string) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}/organized/revert`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revisionId })
  });
}

export type AppCapabilities = {
  recommendedProvider?: string;
  platform?: { os?: string; arch?: string; appleSilicon?: boolean; nvidia?: { available?: boolean } };
  providers?: Record<string, { available?: boolean; sendsAudioToThirdParty?: boolean }>;
  profiles?: { recommended?: string };
};

export function getCapabilities() {
  return requestJson<AppCapabilities>("/api/capabilities");
}

export function pauseJob(jobId: string) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}/pause`, {
    method: "POST"
  });
}

export function resumeJob(jobId: string) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}/resume`, {
    method: "POST"
  });
}

export function updateSpeakerTurn(
  jobId: string,
  turnId: string,
  action: "assign" | "confirm" | "reset",
  speakerId?: string
) {
  return requestJson<JobSummary>(
    `/api/jobs/${encodeURIComponent(jobId)}/speaker-turns/${encodeURIComponent(turnId)}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ action, speakerId })
    }
  );
}

export function updateSpeakers(jobId: string, action: "merge" | "swap", firstSpeakerId: string, secondSpeakerId: string) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}/speakers/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ firstSpeakerId, secondSpeakerId })
  });
}

export function rebuildMediaDetection(jobId: string) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}/media-detection/rebuild`, { method: "POST" });
}

export function createMediaRange(jobId: string, payload: { start?: number; end?: number; candidateId?: string; action?: "reject"; label?: string }) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}/media-ranges`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function updateMediaRange(jobId: string, rangeId: string, payload: { start?: number; end?: number; label?: string }) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}/media-ranges/${encodeURIComponent(rangeId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function deleteMediaRange(jobId: string, rangeId: string) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}/media-ranges/${encodeURIComponent(rangeId)}`, { method: "DELETE" });
}

export function createJob(formData: FormData) {
  return requestJson<JobSummary>("/api/jobs", {
    method: "POST",
    body: formData
  });
}

export type DeleteJobsResult = {
  deletedJobIds: string[];
  failed: Array<{ id: string; error: string }>;
};

export function deleteJob(jobId: string) {
  return requestJson<DeleteJobsResult>(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "DELETE"
  });
}

export function deleteJobs(jobIds: string[]) {
  return requestJson<DeleteJobsResult>("/api/jobs", {
    method: "DELETE",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ jobIds })
  });
}

export function saveMinutesDraft(jobId: string, minutesDraft: MinutesDraft) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}/minutes-draft`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ minutesDraft })
  });
}

export function deleteMinutesDraft(jobId: string) {
  return requestJson<JobSummary>(`/api/jobs/${encodeURIComponent(jobId)}/minutes-draft`, {
    method: "DELETE"
  });
}

export type AssistantTopic = { topicId: string; title: string; start: number; end: number; turnIds: string[]; speakerIds: string[] };
export type AssistantContext = { type: "topic" | "range" | "current" | "meeting" | "speaker" | "turns" | "minutes" | "action" | "search"; title?: string; topicId?: string; speakerId?: string; actionId?: string; start?: number; end?: number; turnIds?: string[] };
export type AssistantCitation = { turnId: string; start: number; end: number; speakerName?: string; excerpt: string };
export type AssistantMessage = { messageId: string; role: "user" | "assistant"; content: string; createdAt: string; contextSnapshot?: AssistantContext[]; citations?: AssistantCitation[] };
export type AssistantConversation = { conversationId: string; title: string; createdAt: string; updatedAt: string; messageCount?: number; messages: AssistantMessage[] };
async function assistantJson<T>(url: string, init?: RequestInit) { return requestJson<T>(url, init); }
export const getAssistantTopics = (jobId: string) => assistantJson<AssistantTopic[]>(`/api/jobs/${encodeURIComponent(jobId)}/assistant/topics`);
export const listAssistantConversations = (jobId: string) => assistantJson<Array<Omit<AssistantConversation, "messages">>>(`/api/jobs/${encodeURIComponent(jobId)}/assistant/conversations`);
export const getAssistantConversation = (jobId: string, id: string) => assistantJson<AssistantConversation>(`/api/jobs/${encodeURIComponent(jobId)}/assistant/conversations/${encodeURIComponent(id)}`);
export const createAssistantConversation = (jobId: string) => assistantJson<AssistantConversation>(`/api/jobs/${encodeURIComponent(jobId)}/assistant/conversations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
export const clearAssistantConversation = (jobId: string, id: string) => assistantJson<AssistantConversation>(`/api/jobs/${encodeURIComponent(jobId)}/assistant/conversations/${encodeURIComponent(id)}/clear`, { method: "POST" });
export const deleteAssistantConversation = (jobId: string, id: string) => fetch(`/api/jobs/${encodeURIComponent(jobId)}/assistant/conversations/${encodeURIComponent(id)}`, { method: "DELETE" }).then(async (response) => { if (!response.ok) throw new Error((await response.json()).error); });
export const cancelAssistantRun = (jobId: string, runId: string) => assistantJson(`/api/jobs/${encodeURIComponent(jobId)}/assistant/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
export async function streamAssistantMessage(jobId: string, id: string, content: string, contextSnapshot: AssistantContext[], signal: AbortSignal, onEvent: (event: string, data: Record<string, unknown>) => void) { const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/assistant/conversations/${encodeURIComponent(id)}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content, contextSnapshot }), signal }); if (!response.ok || !response.body) throw new Error((await response.json().catch(() => null))?.error || `Request failed: ${response.status}`); const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ""; while (true) { const { done, value } = await reader.read(); if (done) break; buffer += decoder.decode(value, { stream: true }); const frames = buffer.split("\n\n"); buffer = frames.pop() || ""; for (const frame of frames) { const event = frame.match(/^event:\s*(.+)$/m)?.[1]; const data = frame.match(/^data:\s*(.+)$/m)?.[1]; if (event && data) onEvent(event, JSON.parse(data)); } } }
