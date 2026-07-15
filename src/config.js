import dotenv from "dotenv";

dotenv.config();

export const appConfig = {
  port: Number(process.env.PORT || 3100),
  diarization: {
    device: process.env.DIARIZATION_DEVICE || "auto",
    timeoutMinutes: Number(process.env.DIARIZATION_TIMEOUT_MINUTES || 30)
  },
  openRouter: {
    apiKey: process.env.OPENROUTER_API_KEY || "",
    baseUrl: process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1",
    transcriptionTimeoutMs: Math.max(1, Number(process.env.OPENROUTER_TRANSCRIPTION_TIMEOUT_SECONDS || 180)) * 1000,
    chatTimeoutMs: Math.max(1, Number(process.env.OPENROUTER_CHAT_TIMEOUT_SECONDS || 120)) * 1000,
    transcriptionRetries: Math.max(0, Number(process.env.OPENROUTER_TRANSCRIPTION_RETRIES || 1)),
    defaultTranscriptionModel:
      process.env.OPENROUTER_TRANSCRIPTION_MODEL ||
      process.env.OPENROUTER_DEFAULT_MODEL ||
      "qwen/qwen3-asr-flash-2026-02-10",
    defaultMinutesModel:
      process.env.OPENROUTER_MINUTES_MODEL ||
      process.env.OPENROUTER_SUMMARY_MODEL ||
      "deepseek/deepseek-v4-flash",
    defaultTranscriptPolishModel:
      process.env.OPENROUTER_TRANSCRIPT_POLISH_MODEL ||
      process.env.OPENROUTER_POLISH_MODEL ||
      "qwen/qwen3.7-plus",
    defaultPunctuationModel:
      process.env.OPENROUTER_PUNCTUATION_MODEL ||
      "qwen/qwen3.6-flash",
    appUrl: process.env.APP_PUBLIC_URL || "http://localhost:3100"
  },
  localQwenAsr: {
    baseUrl: process.env.LOCAL_QWEN_ASR_BASE_URL || "http://127.0.0.1:8765/v1",
    model: process.env.LOCAL_QWEN_ASR_MODEL || "Qwen/Qwen3-ASR-0.6B",
    apiKey: process.env.LOCAL_QWEN_ASR_API_KEY || "",
    concurrency: Math.min(2, Math.max(1, Number(process.env.LOCAL_QWEN_ASR_CONCURRENCY || 1)))
  },
  processing: {
    transcriptPolishConcurrency: Number(process.env.TRANSCRIPT_POLISH_CONCURRENCY || 3),
    punctuationConcurrency: Number(process.env.PUNCTUATION_CONCURRENCY || 3)
  }
};
