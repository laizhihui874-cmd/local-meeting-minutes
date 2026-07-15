import fs from "node:fs/promises";

export class OpenRouterAdapter {
  constructor({
    apiKey,
    baseUrl,
    transcriptionModel,
    transcriptPolishModel,
    punctuationModel,
    minutesModel,
    appUrl,
    transcriptionTimeoutMs = 3 * 60 * 1000,
    chatTimeoutMs = 2 * 60 * 1000,
    transcriptionRetries = 1,
    retryBaseMs = 1000,
    sleepFn = sleep,
    randomFn = Math.random
  }) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.transcriptionModel = transcriptionModel;
    this.transcriptPolishModel = transcriptPolishModel || minutesModel;
    this.punctuationModel = punctuationModel || this.transcriptPolishModel;
    this.minutesModel = minutesModel;
    this.appUrl = appUrl;
    this.transcriptionTimeoutMs = positiveNumber(transcriptionTimeoutMs, 3 * 60 * 1000);
    this.chatTimeoutMs = positiveNumber(chatTimeoutMs, 2 * 60 * 1000);
    this.transcriptionRetries = Math.max(0, Math.floor(Number(transcriptionRetries) || 0));
    this.retryBaseMs = Math.max(0, Number(retryBaseMs) || 0);
    this.sleepFn = sleepFn;
    this.randomFn = randomFn;
  }

  getCapabilities() {
    return {
      provider: "openrouter",
      audioInput: true,
      jsonOutput: true,
      mode: "audio_understanding"
    };
  }

  async analyzeSegment({ audioPath, audioFormat, prompt, signal }) {
    if (isTranscriptionModel(this.transcriptionModel)) {
      return this.transcribeSegment({ audioPath, audioFormat, prompt, signal });
    }

    const audioData = await fs.readFile(audioPath, "base64");
    return this.chat({
      messages: [
        {
          role: "system",
          content: "你是一个严谨的会议纪要助手，只输出用户要求的 JSON。"
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: prompt
            },
            {
              type: "input_audio",
              input_audio: {
                data: audioData,
                format: audioFormat
              }
            }
          ]
        }
      ],
      response_format: {
        type: "json_object"
      }
    }, this.transcriptionModel, { signal });
  }

  async transcribeContinuous({ audioPath, audioFormat, prompt, wordTimestamps = true, signal }) {
    if (isTranscriptionModel(this.transcriptionModel)) {
      return this.transcribeSegment({
        audioPath,
        audioFormat,
        prompt,
        wordTimestamps,
        signal
      });
    }

    const result = await this.analyzeSegment({ audioPath, audioFormat, prompt, signal });
    return {
      ...result,
      parsed: {
        ...(result.parsed || {}),
        words: [],
        wordTimestampStatus: "missing"
      }
    };
  }

  async mergeSegments({ prompt, signal }) {
    return this.chat(
      {
        messages: [
          {
            role: "system",
            content: "你是一个严谨的会议纪要助手，只输出用户要求的 JSON。"
          },
          {
            role: "user",
            content: prompt
          }
        ],
        response_format: {
          type: "json_object"
        }
      },
      this.minutesModel,
      { signal }
    );
  }

  async labelSpeakerTurns({ prompt, signal }) {
    return this.chat(
      {
        messages: [
          {
            role: "system",
            content: "你是一个严谨的会议转写校对助手，只输出用户要求的 JSON。"
          },
          {
            role: "user",
            content: prompt
          }
        ],
        response_format: {
          type: "json_object"
        }
      },
      this.transcriptPolishModel,
      { signal }
    );
  }

  async organizeSpeakerDialogue({ prompt, signal }) {
    return this.chat(
      {
        messages: [
          {
            role: "system",
            content: "你是多人会议对话整理助手，只输出严格 JSON。你可以根据上下文修改文字、句子结构和匿名说话人。"
          },
          {
            role: "user",
            content: prompt
          }
        ],
        response_format: {
          type: "json_object"
        }
      },
      this.transcriptPolishModel,
      { signal }
    );
  }

  async punctuateTranscript({ prompt, inputCharacters, signal }) {
    return this.chat(
      {
        messages: [
          {
            role: "system",
            content: "你只负责给原文字添加标点和句子边界。不得改字、增字、删字、移动文字或调整说话人，只输出严格 JSON。"
          },
          {
            role: "user",
            content: prompt
          }
        ],
        response_format: { type: "json_object" },
        reasoning: { effort: "none" },
        temperature: 0,
        max_tokens: punctuationMaxTokens(inputCharacters, prompt)
      },
      this.punctuationModel,
      { signal }
    );
  }

  async transcribeSegment({ audioPath, audioFormat, prompt, wordTimestamps = false, signal }) {
    if (!this.apiKey) {
      throw new Error("缺少 OpenRouter API key。请在页面填写，或在 .env 设置 OPENROUTER_API_KEY。");
    }

    const audioData = await fs.readFile(audioPath, "base64");
    const body = {
      model: this.transcriptionModel,
      input_audio: {
        data: audioData,
        format: audioFormat
      }
    };
    if (wordTimestamps) {
      body.response_format = "verbose_json";
      body.timestamp_granularities = ["word"];
    }

    let request = await this.sendTranscriptionRequest(body, { signal });
    let { response, raw, text } = request;

    if (!response.ok && wordTimestamps && response.status === 400) {
      const fallbackBody = { ...body };
      delete fallbackBody.response_format;
      delete fallbackBody.timestamp_granularities;
      const fallback = await this.sendTranscriptionRequest(fallbackBody, { signal });
      response = fallback.response;
      raw = {
        ...fallback.raw,
        requestMeta: combineRequestMeta(request, fallback),
        timestampFallback: {
          status: "missing",
          reason: extractErrorMessage(raw, text, "词级时间戳请求失败。")
        }
      };
      text = fallback.text;
    } else {
      raw = { ...raw, requestMeta: requestMeta(request) };
    }

    if (!response.ok) {
      const message = extractErrorMessage(raw, text, `OpenRouter 转写请求失败：${response.status}`);
      const error = new Error(message);
      error.raw = raw;
      error.status = response.status;
      error.requestAttempts = Number(raw?.requestMeta?.attempts || 1);
      throw error;
    }

    const transcript = raw.text || raw.transcription || raw.rawText || "";
    if (!transcript) {
      const error = new Error("转写接口没有返回文本。");
      error.raw = raw;
      throw error;
    }

    const words = normalizeTimestampWords(raw);
    return {
      raw,
      content: transcript,
      parsed: {
        time_range: extractTimeRange(prompt),
        transcript,
        words,
        wordTimestampStatus: words.length ? "available" : "missing",
        summary: "已完成转写，等待合并纪要。",
        topics: [],
        decisions: [],
        action_items: [],
        open_questions: [],
        risks: [],
        uncertain_parts: []
      },
      usage: normalizeUsage(raw.usage)
    };
  }

  async sendTranscriptionRequest(body, { signal } = {}) {
    let attempts = 0;
    let durationMs = 0;

    while (true) {
      attempts += 1;
      const startedAt = Date.now();
      try {
        const response = await fetchWithTimeout(`${this.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": this.appUrl,
        "X-Title": "Local Meeting Minutes"
      },
      body: JSON.stringify(body)
        }, this.transcriptionTimeoutMs, "OpenRouter 转写", signal);
        durationMs += Date.now() - startedAt;
        const { raw, text } = await readResponse(response);
        if (!response.ok && isTransientStatus(response.status)) {
          const error = responseError(response, raw, text, `OpenRouter 转写请求失败：${response.status}`);
          throw error;
        }
        return { response, raw, text, attempts, durationMs };
      } catch (error) {
        durationMs += Date.now() - startedAt;
        error.requestAttempts = attempts;
        if (attempts > this.transcriptionRetries || !isTransientError(error) || signal?.aborted) {
          throw error;
        }
        const retryAfterMs = Number(error.retryAfterMs);
        const delayMs = Number.isFinite(retryAfterMs) && retryAfterMs >= 0
          ? retryAfterMs
          : Math.round(this.retryBaseMs * (2 ** (attempts - 1)) + Math.max(0, Number(this.randomFn()) || 0) * 250);
        await this.sleepFn(delayMs, signal);
      }
    }
  }

  async chat(body, model = this.transcriptionModel, options = {}) {
    try {
      return await this.sendChat(body, model, options);
    } catch (error) {
      if (body.response_format && error.status === 400 && mentionsJsonMode(error.message)) {
        const fallbackBody = { ...body };
        delete fallbackBody.response_format;
        return this.sendChat(fallbackBody, model, options);
      }
      throw error;
    }
  }

  async sendChat(body, model, { signal } = {}) {
    if (!this.apiKey) {
      throw new Error("缺少 OpenRouter API key。请在页面填写，或在 .env 设置 OPENROUTER_API_KEY。");
    }

    const response = await fetchWithTimeout(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": this.appUrl,
        "X-Title": "Local Meeting Minutes"
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        ...body
      })
    }, this.chatTimeoutMs, "OpenRouter 模型", signal);

    const text = await response.text();
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = { rawText: text };
    }

    if (!response.ok) {
      throw responseError(response, raw, text, `OpenRouter 请求失败：${response.status}`);
    }

    const content = raw?.choices?.[0]?.message?.content;
    if (!content) {
      const error = new Error("模型没有返回可用文本。");
      error.raw = raw;
      throw error;
    }

    let parsed;
    try {
      parsed = parseJsonContent(content);
    } catch (error) {
      error.raw = raw;
      error.content = content;
      error.usage = normalizeUsage(raw.usage);
      throw error;
    }

    return {
      raw,
      content,
      parsed,
      usage: normalizeUsage(raw.usage)
    };
  }
}

async function fetchWithTimeout(url, init, timeoutMs, label, signal) {
  const timeoutController = new AbortController();
  const timeout = setTimeout(() => timeoutController.abort(), timeoutMs);
  const requestSignal = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal;
  try {
    return await fetch(url, { ...init, signal: requestSignal });
  } catch (error) {
    if (timeoutController.signal.aborted) {
      const timeoutError = new Error(`${label}请求超时（${formatSeconds(timeoutMs)} 秒）。`);
      timeoutError.code = "OPENROUTER_TIMEOUT";
      timeoutError.status = 408;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function responseError(response, raw, text, fallback) {
  const error = new Error(extractErrorMessage(raw, text, fallback));
  error.raw = raw;
  error.status = response.status;
  error.retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
  return error;
}

function isTransientError(error) {
  if (error?.code === "OPENROUTER_TIMEOUT") return true;
  if (isTransientStatus(error?.status)) return true;
  return error instanceof TypeError || /fetch failed|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(String(error?.message || ""));
}

function isTransientStatus(status) {
  const value = Number(status);
  return [408, 409, 425, 429].includes(value) || value >= 500;
}

function requestMeta(request) {
  return {
    attempts: Number(request?.attempts || 1),
    retries: Math.max(0, Number(request?.attempts || 1) - 1),
    durationMs: Number(request?.durationMs || 0)
  };
}

function combineRequestMeta(...requests) {
  return requests.reduce((total, request) => ({
    attempts: total.attempts + Number(request?.attempts || 0),
    retries: total.retries + Math.max(0, Number(request?.attempts || 0) - 1),
    durationMs: total.durationMs + Number(request?.durationMs || 0)
  }), { attempts: 0, retries: 0, durationMs: 0 });
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function formatSeconds(ms) {
  return Number((Number(ms) / 1000).toFixed(2));
}

function sleep(ms, signal) {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  if (signal.aborted) return Promise.reject(signal.reason || new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timeout);
      reject(signal.reason || new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function mentionsJsonMode(message = "") {
  return /response_format|json|structured/i.test(message);
}

async function readResponse(response) {
  const text = await response.text();
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = { rawText: text };
  }
  return { raw, text };
}

function normalizeTimestampWords(raw = {}) {
  const candidates = [
    raw.words,
    raw.timestamped_words,
    raw?.result?.words,
    ...(Array.isArray(raw.segments) ? raw.segments.map((segment) => segment.words) : [])
  ].filter(Boolean);

  const words = candidates.flatMap((candidate) => Array.isArray(candidate) ? candidate : []);
  return words
    .map((word) => {
      const text = String(word.word ?? word.text ?? word.token ?? "").trim();
      const start = Number(word.start ?? word.start_time ?? word.begin);
      const end = Number(word.end ?? word.end_time ?? word.finish);
      if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end < start) {
        return null;
      }
      return {
        text,
        start,
        end: Math.round(Math.max(end, start + 0.01) * 1000) / 1000,
        estimated: end === start
      };
    })
    .filter(Boolean);
}

function parseJsonContent(content) {
  const trimmed = content.trim();
  const direct = tryParse(trimmed);
  if (direct) return direct;

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    const parsed = tryParse(fenced[1].trim());
    if (parsed) return parsed;
  }

  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first >= 0 && last > first) {
    const parsed = tryParse(trimmed.slice(first, last + 1));
    if (parsed) return parsed;
  }

  throw new Error("模型返回的内容不是有效 JSON。");
}

function tryParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function normalizeUsage(usage = {}) {
  const reasoningTokens = Number(
    usage?.completion_tokens_details?.reasoning_tokens ||
    usage?.reasoning_tokens ||
    0
  );
  return {
    totalTokens: Number(usage.total_tokens || 0),
    promptTokens: Number(usage.prompt_tokens || 0),
    completionTokens: Number(usage.completion_tokens || 0),
    reasoningTokens,
    outputTokens: Math.max(0, Number(usage.completion_tokens || 0) - reasoningTokens),
    cost: Number(usage.cost || 0)
  };
}

function punctuationMaxTokens(inputCharacters, prompt = "") {
  const bodyCharacters = Number.isFinite(Number(inputCharacters))
    ? Number(inputCharacters)
    : 0;
  const characters = Math.max(bodyCharacters, [...String(prompt || "")].length);
  return Math.max(512, Math.min(4096, Math.ceil(characters * 2 + 512)));
}

function extractErrorMessage(raw, text, fallback) {
  const values = [
    raw?.error?.message,
    raw?.error?.metadata?.raw,
    raw?.error?.metadata?.provider_error,
    raw?.error?.metadata?.provider_name,
    raw?.message,
    raw?.rawText,
    text
  ].filter(Boolean);

  const message = [...new Set(values.map((value) => String(value).trim()))].join("；") || fallback;
  return message.length > 900 ? `${message.slice(0, 900)}...` : message;
}

function parseRetryAfter(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  const seconds = Number(text);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function isTranscriptionModel(model = "") {
  return /(^|[-/])(asr|whisper|chirp|parakeet)(-|\/|$)|transcribe/i.test(model);
}

function extractTimeRange(prompt = "") {
  const match = prompt.match(/片段时间：([0-9:]+-[0-9:]+)/);
  return match?.[1] || "";
}
