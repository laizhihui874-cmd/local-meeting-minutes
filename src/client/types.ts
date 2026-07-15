export type JobStatus = "queued" | "running" | "pausing" | "paused" | "waiting_diarization" | "done" | "failed" | string;

export type JobFileKey = "minutes" | "transcript" | "sourceTranscript" | "actions" | "json" | "diarization";

export interface AppSettings {
  provider?: string;
  transcriptionProvider?: "openrouter" | "local_qwen_mlx" | "local_qwen_transformers" | "hybrid_local_openrouter" | string;
  processingMode?: "full" | "transcription_only" | string;
  profile?: "fast" | "quality" | string;
  meetingTitle?: string;
  transcriptionModel?: string;
  transcriptPolishModel?: string;
  punctuationModel?: string;
  punctuationModelEnabled?: boolean;
  enableTranscriptOrganization?: boolean;
  minutesModel?: string;
  minutesPrompt?: string;
  defaultMinutesPrompt?: string;
  transcriptPolishPrompt?: string;
  defaultTranscriptPolishPrompt?: string;
  defaultTranscriptionModel?: string;
  localQwenAsrBaseUrl?: string;
  localQwenAsrModel?: string;
  localQwenAsrApiKey?: string;
  localQwenAsrConcurrency?: number;
  defaultLocalQwenAsrBaseUrl?: string;
  defaultLocalQwenAsrModel?: string;
  defaultTranscriptPolishModel?: string;
  defaultPunctuationModel?: string;
  defaultMinutesModel?: string;
  baseUrl?: string;
  apiKey?: string;
  openRouterApiKey?: string;
  outputLanguage?: string;
  diarizationProvider?: string;
  diarizationMode?: string;
  diarizationDevice?: string;
  segmentMinutes?: number;
  transcriptPolishConcurrency?: number;
  speakerCount?: number;
  containsPlayedMedia?: boolean;
  participantCount?: number;
  diarizationTimeoutMinutes?: number;
  repositoryRoot?: string;
  keepIntermediateFiles?: boolean;
  autoWriteMarkdown?: boolean;
  defaultExportFormats?: string[];
  hasEnvApiKey?: boolean;
  hasSavedApiKey?: boolean;
  hasApiKey?: boolean;
  hasLocalQwenAsrApiKey?: boolean;
  apiKeySource?: "saved" | "env" | "none" | string;
  settingsFile?: string;
}

export interface SpeakerTurn {
  turnId?: string;
  start?: number;
  end?: number;
  speaker?: string;
  label?: string;
  text?: string;
  sourceText?: string;
  sourceParts?: Array<{ turnId: string; sourceText: string }>;
  sourceRefs?: Array<{ turnId: string; sourceText: string }>;
  unlinked?: boolean;
  words?: Array<{ text: string; start: number; end: number }>;
  sourceSpeakers?: Array<{ turnId?: string; speaker?: string | null; label?: string }>;
  organizedSpeaker?: string | null;
  organizedLabel?: string;
  manualSpeaker?: string | null;
  reviewStatus?: string;
  originalReviewStatus?: string;
  organizationStatus?: string;
  organizationReason?: string;
  organizationError?: string;
  organizationConfidence?: string;
  organizationRemovedText?: string[];
  organizationEditRatio?: number;
  organizationChangeType?: "punctuation" | "cleanup" | "substantive" | string;
  speakerSource?: string;
  overlap?: boolean;
  overlapRanges?: Array<{ start: number; end: number; speakers: string[] }>;
  rawSpeaker?: string | null;
  acousticSpeakerIds?: string[];
  speakerCorrectionReason?: "sentence_head" | "sentence_tail" | "sentence_boundary" | string | null;
  unresolved?: boolean;
  estimated?: boolean;
  punctuationSource?: "program_rules" | "small_model" | string;
  supplementalText?: string;
  supplementalReason?: string;
  supplementalStatus?: "reference_only" | "filled_empty_text" | string;
  error?: string;
  sourceType?: "participant" | "media" | "unknown" | string;
  mediaRangeIds?: string[];
}

export interface MediaCandidate {
  candidateId: string;
  start: number;
  end: number;
  status: "pending" | "confirmed" | "rejected" | string;
  confidence?: string;
  signals?: string[];
  rangeId?: string | null;
}

export interface MediaRange {
  rangeId: string;
  start: number;
  end: number;
  label?: string;
  source?: "candidate" | "manual" | string;
  candidateId?: string | null;
}

export interface JobSegment {
  index: number;
  status: JobStatus | "pending" | "done";
  timeRange?: string;
  summary: string;
  transcript: string;
  topics: string[];
  decisions: string[];
  actionItems: string[];
  openQuestions: string[];
  risks: string[];
  uncertainParts: string[];
  alignmentQuality?: {
    mode?: string;
    sourceCharacterCount?: number;
    timedCharacterCount?: number;
    exactMatchCount?: number;
    interpolatedCharacterCount?: number;
    editDistance?: number;
    errorRate?: number;
    bodyPreserved?: boolean;
  } | null;
  speakers: string[];
  speakerSegments: unknown[];
  speakerTurns: SpeakerTurn[];
  sourceSpeakerTurns?: SpeakerTurn[];
  removedSpeakerTurns?: SpeakerTurn[];
  error: string;
}

export interface JobError {
  message?: string;
  status?: number | string | null;
  details?: string;
}

export interface JobStage {
  status: string;
  startedAt?: string | null;
  completedAt?: string | null;
  elapsedMs?: number;
  processed?: number;
  total?: number;
  requests?: number;
  retries?: number;
  model?: string | null;
  message?: string;
  error?: JobError | null;
}

export type MinutesDraft = Record<string, unknown>;

export interface JobSummary {
  schemaVersion?: string;
  id: string;
  status: JobStatus;
  phase: string;
  progress: number;
  createdAt: string;
  updatedAt: string;
  config: AppSettings;
  stages?: Record<string, JobStage>;
  availableResults?: { source?: boolean; organized?: boolean; minutes?: boolean };
  metrics?: {
    startedAt?: string | null;
    firstSourceAt?: string | null;
    firstSourceMs?: number;
    completedAt?: string | null;
    requests?: number;
    retries?: number;
    peakRssBytes?: number;
    jobDiskBytes?: number;
    stageDurationsMs?: Record<string, number>;
  };
  organizedTranscript?: {
    activeRevisionId?: string | null;
    revisions?: Array<{ revisionId: string; createdAt?: string; model?: string | null }>;
  };
  files: Partial<Record<JobFileKey, string>>;
  segments: JobSegment[];
  control: {
    pauseRequested: boolean;
  };
  diarizationStatus?: {
    enabled: boolean;
    status: string;
    phase: string;
    elapsedSeconds: number;
    message?: string;
    device?: string | null;
    error?: { message?: string } | null;
  };
  transcriptOrganization?: {
    enabled?: boolean;
    status?: string;
    batches?: number;
    completedBatches?: number;
    fallbackBatches?: number;
    organizedTurns?: number;
    pendingTurns?: number;
    removedDuplicateTurns?: number;
    errors?: Array<{ batchId?: string; message?: string }>;
  };
  punctuationProcessing?: {
    enabled?: boolean;
    status?: string;
    modelEnabled?: boolean;
    model?: string;
    mode?: string;
    ruleCleanedTurns?: number;
    mergedFragments?: number;
    batches?: number;
    completedBatches?: number;
    acceptedTurns?: number;
    rejectedTurns?: number;
    fallbackTurns?: number;
    failedBatches?: number;
    requests?: number;
    retryBatches?: number;
    completedRetryBatches?: number;
    requestDurationMs?: number;
    promptTokens?: number;
    completionTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
    cost?: number;
    errors?: Array<{ batch?: number; attempt?: string; message?: string }>;
  };
  mediaDetection?: {
    status?: string;
    candidates: MediaCandidate[];
    ranges: MediaRange[];
    rebuiltAt?: string;
  };
  minutes: unknown;
  minutesDraft?: unknown;
  usage?: unknown;
  error?: string | JobError | null;
  log?: Array<{ at: string; message: string }>;
  textRepository?: {
    root?: string;
    meetingDir?: string;
    indexPath?: string;
    files?: Record<string, string>;
    error?: { message?: string };
  } | null;
}
