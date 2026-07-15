import fs from "node:fs/promises";
import path from "node:path";

const localAsrActiveWorkers = new Set();
const localAsrQueue = [];

export class LocalQwenAsrAdapter {
  constructor({
    baseUrl,
    workerBaseUrls = null,
    concurrency = 1,
    model,
    apiKey,
    timeoutMs = 10 * 60 * 1000,
    maxRetries = 3,
    retryBaseMs = 1000,
    randomFn = Math.random,
    sleepFn = sleep
  }) {
    this.baseUrl = String(baseUrl || "http://127.0.0.1:8765/v1").replace(/\/$/, "");
    this.workerBaseUrls = Array.isArray(workerBaseUrls) && workerBaseUrls.length >= 2
      ? workerBaseUrls.slice(0, 2).map((url) => String(url).replace(/\/$/, ""))
      : [this.baseUrl, localAsrWorkerBaseUrl(this.baseUrl, 1)];
    this.concurrency = Math.min(2, Math.max(1, Math.floor(Number(concurrency) || 1)));
    this.model = String(model || "Qwen/Qwen3-ASR-0.6B").trim();
    this.apiKey = String(apiKey || "").trim();
    this.timeoutMs = timeoutMs;
    this.maxRetries = Math.max(0, Number(maxRetries) || 0);
    this.retryBaseMs = Math.max(0, Number(retryBaseMs) || 0);
    this.randomFn = randomFn;
    this.sleepFn = sleepFn;
  }

  getCapabilities() {
    return {
      provider: "local_qwen_mlx",
      audioInput: true,
      jsonOutput: true,
      mode: "local_transcription"
    };
  }

  async transcribeContinuous({ audioPath, audioFormat, prompt, wordTimestamps = true }) {
    return this.transcribeAudio({ audioPath, audioFormat, prompt, wordTimestamps });
  }

  async analyzeSegment({ audioPath, audioFormat, prompt }) {
    return this.transcribeAudio({ audioPath, audioFormat, prompt, wordTimestamps: false });
  }

  async alignTranscript({ audioPath, audioFormat, transcript, language = "Chinese" }) {
    if (!this.apiKey) {
      throw new Error("缺少本地 Qwen3-ASR 服务访问令牌。请在设置页填写启动服务时使用的 API key。");
    }
    const text = String(transcript || "").trim();
    if (!text) return { raw: { text: "", words: [] }, words: [], wordTimestampStatus: "missing" };

    const bytes = await fs.readFile(audioPath);
    const form = new FormData();
    form.append("transcript", text);
    form.append("language", language);
    form.append(
      "file",
      new Blob([bytes], { type: audioMimeType(audioFormat || path.extname(audioPath).slice(1)) }),
      path.basename(audioPath)
    );
    const response = await runLocalAsrLimited((workerIndex) => this.sendTranscriptionWithRetry(
      form,
      this.workerBaseUrls[workerIndex] || this.baseUrl,
      "/audio/alignments",
      "词级时间对齐"
    ), this.concurrency);
    const words = normalizeWords(response.raw);
    return {
      raw: response.raw,
      words,
      wordTimestampStatus: words.length ? "available" : "missing"
    };
  }

  async transcribeAudio({ audioPath, audioFormat, prompt, wordTimestamps = false }) {
    if (!this.apiKey) {
      throw new Error("缺少本地 Qwen3-ASR 服务访问令牌。请在设置页填写启动服务时使用的 API key。");
    }

    const bytes = await fs.readFile(audioPath);
    const buildForm = (responseFormat) => {
      const form = new FormData();
      form.append("model", this.model);
      form.append("response_format", responseFormat);
      form.append(
        "file",
        new Blob([bytes], { type: audioMimeType(audioFormat || path.extname(audioPath).slice(1)) }),
        path.basename(audioPath)
      );
      return form;
    };

    let response;
    try {
      response = await runLocalAsrLimited((workerIndex) => this.sendTranscriptionWithRetry(
        buildForm(wordTimestamps ? "verbose_json" : "json"),
        this.workerBaseUrls[workerIndex] || this.baseUrl
      ), this.concurrency);
    } catch (error) {
      if (!wordTimestamps || Number(error?.status) !== 400) throw error;
      const fallback = await runLocalAsrLimited((workerIndex) => this.sendTranscriptionWithRetry(
        buildForm("json"),
        this.workerBaseUrls[workerIndex] || this.baseUrl
      ), this.concurrency);
      response = {
        ...fallback,
        raw: {
          ...fallback.raw,
          timestampFallback: { status: "missing", reason: String(error.message || "本地服务不支持词级时间。") }
        }
      };
    }
    const { raw, transcript } = response;

    return {
      raw,
      content: transcript,
      parsed: {
        time_range: extractTimeRange(prompt),
        transcript,
        words: normalizeWords(raw),
        wordTimestampStatus: normalizeWords(raw).length ? "available" : "missing",
        summary: "已完成本地转写，等待后续处理。",
        topics: [],
        decisions: [],
        action_items: [],
        open_questions: [],
        risks: [],
        uncertain_parts: []
      },
      usage: normalizeUsage(raw?.usage)
    };
  }

  async sendTranscriptionWithRetry(form, baseUrl = this.baseUrl, endpoint = "/audio/transcriptions", operation = "转写") {
    let retryCount = 0;
    while (true) {
      try {
        const response = await fetchWithTimeout(`${baseUrl}${endpoint}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`
          },
          body: form
        }, this.timeoutMs);
        const text = await response.text();
        const raw = parseResponse(text);
        const transcript = String(raw?.text || raw?.transcript || raw?.result?.text || "").trim();

        if (!response.ok || isServiceErrorText(transcript)) {
          const status = response.ok && isRateLimitText(transcript) ? 429 : response.status;
          const error = new Error(localAsrError(raw, text, `本地 Qwen3-ASR ${operation}请求失败：${status}`));
          error.status = status;
          error.raw = raw;
          error.retryAfterMs = retryAfterMilliseconds(response.headers.get("retry-after"));
          throw error;
        }
        if (!transcript) {
          throw new Error("本地 Qwen3-ASR 服务没有返回转写文字。");
        }
        return { raw, transcript };
      } catch (error) {
        if (retryCount >= this.maxRetries || !isTransientLocalAsrError(error)) throw error;
        const retryAfterMs = Number(error?.retryAfterMs);
        const baseDelayMs = Number.isFinite(retryAfterMs) && retryAfterMs >= 0
          ? retryAfterMs
          : this.retryBaseMs * (2 ** retryCount);
        const jitterMs = Math.max(0, Number(this.randomFn?.()) || 0) * Math.min(250, this.retryBaseMs);
        retryCount += 1;
        await this.sleepFn(Math.round(baseDelayMs + jitterMs));
      }
    }
  }

  async checkStatus() {
    const rootUrl = this.baseUrl.endsWith("/v1") ? this.baseUrl.slice(0, -3) : this.baseUrl;
    const response = await fetchWithTimeout(`${rootUrl}/health`, {}, 5000);
    const text = await response.text();
    const health = parseResponse(text);
    if (!response.ok) {
      const error = new Error(localAsrError(health, text, `本地 Qwen3-ASR 状态检查失败：${response.status}`));
      error.status = response.status;
      throw error;
    }

    let modelAvailable = null;
    if (this.apiKey) {
      const modelsResponse = await fetchWithTimeout(`${this.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${this.apiKey}` }
      }, 5000);
      if (modelsResponse.ok) {
        const models = parseResponse(await modelsResponse.text());
        const ids = Array.isArray(models?.data) ? models.data.map((item) => String(item?.id || "")) : [];
        modelAvailable = ids.includes(this.model);
      }
    }

    return {
      status: "ready",
      provider: "local_qwen_mlx",
      baseUrl: this.baseUrl,
      model: this.model,
      modelAvailable,
      health
    };
  }
}

function parseResponse(text) {
  try {
    return JSON.parse(text || "{}");
  } catch {
    return { rawText: text };
  }
}

function localAsrError(raw, text, fallback) {
  const message = raw?.detail || raw?.error?.message || raw?.message || raw?.rawText || text || fallback;
  return String(message).trim().slice(0, 900) || fallback;
}

function isRateLimitText(text = "") {
  return /rate\s*limit(?:ed)?|too many requests|请求过于频繁|请求频率|限流/i.test(String(text).trim());
}

function isServiceErrorText(text = "") {
  return isRateLimitText(text) || /service unavailable|server (?:is )?busy|服务繁忙|服务不可用|internal server error/i.test(String(text).trim());
}

function isTransientLocalAsrError(error) {
  const status = Number(error?.status);
  if ([408, 429].includes(status) || status >= 500) return true;
  return /无法连接本地 Qwen3-ASR 服务|请求超时|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up/i.test(String(error?.message || ""));
}

function retryAfterMilliseconds(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  const seconds = Number(text);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

function runLocalAsrLimited(task, concurrency) {
  return new Promise((resolve, reject) => {
    localAsrQueue.push({ task, resolve, reject, concurrency });
    drainLocalAsrQueue();
  });
}

function drainLocalAsrQueue() {
  while (localAsrQueue.length) {
    const queueIndex = localAsrQueue.findIndex((item) => availableWorker(item.concurrency) !== null);
    if (queueIndex < 0) return;
    const [item] = localAsrQueue.splice(queueIndex, 1);
    const workerIndex = availableWorker(item.concurrency);
    localAsrActiveWorkers.add(workerIndex);
    Promise.resolve()
      .then(() => item.task(workerIndex))
      .then(item.resolve, item.reject)
      .finally(() => {
        localAsrActiveWorkers.delete(workerIndex);
        drainLocalAsrQueue();
      });
  }
}

function availableWorker(concurrency) {
  for (let workerIndex = 0; workerIndex < concurrency; workerIndex += 1) {
    if (!localAsrActiveWorkers.has(workerIndex)) return workerIndex;
  }
  return null;
}

function localAsrWorkerBaseUrl(baseUrl, workerIndex) {
  if (!workerIndex) return baseUrl;
  try {
    const url = new URL(baseUrl);
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    url.port = String(port + workerIndex);
    return url.toString().replace(/\/$/, "");
  } catch {
    return baseUrl;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function audioMimeType(format = "") {
  const normalized = String(format).toLowerCase().replace(/^\./, "");
  if (normalized === "m4a") return "audio/mp4";
  if (normalized === "wav") return "audio/wav";
  if (normalized === "flac") return "audio/flac";
  if (normalized === "ogg") return "audio/ogg";
  if (normalized === "webm") return "audio/webm";
  return "audio/mpeg";
}

function normalizeWords(raw = {}) {
  const words = Array.isArray(raw.words) ? raw.words : Array.isArray(raw.segments) ? raw.segments : [];
  return words.map((word) => {
    const text = String(word?.word ?? word?.text ?? "").trim();
    const start = Number(word?.start);
    const end = Number(word?.end);
    return text && Number.isFinite(start) && Number.isFinite(end) && end >= start
      ? { text, start, end: Math.round(Math.max(end, start + 0.01) * 1000) / 1000, estimated: end === start }
      : null;
  }).filter(Boolean);
}

function normalizeUsage(usage = {}) {
  return {
    totalTokens: Number(usage.total_tokens || 0),
    promptTokens: Number(usage.prompt_tokens || 0),
    completionTokens: Number(usage.completion_tokens || 0),
    cost: Number(usage.cost || 0)
  };
}

function extractTimeRange(prompt = "") {
  return String(prompt || "").match(/(?:片段时间|时间范围)：([^\n]+)/)?.[1]?.trim() || "";
}

async function fetchWithTimeout(url, init, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error(`本地 Qwen3-ASR 请求超时（${Math.round(timeoutMs / 1000)} 秒）。`);
    }
    throw new Error(`无法连接本地 Qwen3-ASR 服务：${error.message}`);
  } finally {
    clearTimeout(timeout);
  }
}
