import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { normalizeAudioForDiarization } from "./audio.js";
import { appRoot, rootDir, jobDir } from "./storage.js";

const providerScripts = {
  "pyannote-local": "scripts/diarization/pyannote_diarize.py",
  "nemo-local": "scripts/diarization/nemo_diarize.py"
};

const providerCapabilities = {
  "pyannote-local": { device: true, speakerCount: true, speakerRange: true },
  "nemo-local": { device: false, speakerCount: false, speakerRange: false }
};

export async function runDiarization({ jobId, inputPath, provider, speakerCount }) {
  return runDiarizationWithStatus({ jobId, inputPath, provider, speakerCount });
}

export async function runDiarizationWithStatus({
  jobId,
  inputPath,
  provider,
  speakerCount,
  mode = "auto",
  timeoutSeconds = 1800,
  device = "auto",
  minSpeakers = 1,
  maxSpeakers = 6,
  onEvent = () => {}
}) {
  if (!provider || provider === "none") {
    return emptyDiarization();
  }

  const scriptPath = providerScripts[provider];
  if (!scriptPath) {
    throw new Error(`未知的说话人分离方式：${provider}`);
  }

  const outputDir = path.join(jobDir(jobId), "diarization");
  const audioPath = path.join(outputDir, "audio.wav");
  const outputPath = path.join(outputDir, "speaker-segments.json");
  const logPath = path.join(outputDir, "run.log");
  await fs.mkdir(outputDir, { recursive: true });
  await onEvent({
    type: "status",
    status: "running",
    phase: "normalizing",
    message: "正在准备说话人分离音频。",
    logPath
  });
  await normalizeAudioForDiarization({ inputPath, outputPath: audioPath });

  const capabilities = providerCapabilities[provider] || {};
  const args = [
    path.join(appRoot, scriptPath),
    "--audio",
    audioPath,
    "--output",
    outputPath
  ];

  if (capabilities.device) {
    args.push("--device", device);
  }

  const count = Number(speakerCount || 0);
  if (capabilities.speakerCount && Number.isFinite(count) && count > 0) {
    args.push("--speaker-count", String(count));
  } else if (capabilities.speakerRange && (mode === "fast" || mode === "auto")) {
    args.push("--min-speakers", String(minSpeakers));
    args.push("--max-speakers", String(maxSpeakers));
  }

  try {
    await runPython({
      args,
      logPath,
      timeoutSeconds,
      onEvent,
      python: resolveDiarizationPython(provider)
    });
  } catch (error) {
    const legacyPython = resolveLegacyDiarizationPython();
    if (
      provider !== "pyannote-local" ||
      !isCommunityModelAccessError(error) ||
      !legacyPython ||
      !legacyDiarizationCacheAvailable()
    ) {
      throw error;
    }

    await onEvent({
      type: "status",
      status: "running",
      phase: "model_fallback",
      message: "Community-1 尚未授权，改用本机已缓存的 pyannote 3.1。",
      model: "pyannote/speaker-diarization-3.1"
    });
    await fs.appendFile(logPath, "\nCommunity-1 access denied; using cached pyannote 3.1.\n", "utf8");
    await runPython({
      args,
      logPath,
      timeoutSeconds,
      onEvent,
      python: legacyPython,
      resetLog: false,
      envOverrides: { PYANNOTE_MODEL: "pyannote/speaker-diarization-3.1" }
    });
  }

  try {
    await fs.access(outputPath);
  } catch {
    throw new Error("说话人分离进程已结束，但没有生成 speaker-segments.json。");
  }

  const raw = JSON.parse(await fs.readFile(outputPath, "utf8"));
  const normalized = normalizeDiarization(raw, provider);
  await fs.writeFile(outputPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return {
    ...normalized,
    outputPath,
    logPath
  };
}

export function attachSpeakersToSegments(segments, diarization) {
  const timeline = diarization?.exclusiveSegments?.length ? diarization.exclusiveSegments : diarization?.segments;
  if (!timeline?.length) {
    return segments;
  }

  return segments.map((segment) => {
    const range = parseTimeRange(segment.timeRange);
    const speakerSegments = timeline
      .filter((speakerSegment) => overlapSeconds(range, speakerSegment) > 0)
      .map((speakerSegment) => ({
        start: roundTimeMs(Math.max(range.start, speakerSegment.start)),
        end: roundTimeMs(Math.min(range.end, speakerSegment.end)),
        speaker: speakerSegment.speaker,
        label: speakerSegment.label
      }));

    return {
      ...segment,
      speakers: [...new Set(speakerSegments.map((item) => item.speaker))],
      speakerSegments,
      speakerTurns: buildSpeakerTurnsFromTimeline({ speakerSegments })
    };
  });
}

function buildSpeakerTurnsFromTimeline({ speakerSegments }) {
  const segments = speakerSegments
    .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end - segment.start >= 0.05)
    .sort((a, b) => a.start - b.start);

  if (!segments.length) return [];

  const boundaries = [...new Set(
    segments.flatMap((segment) => [roundTimeMs(segment.start), roundTimeMs(segment.end)])
  )].sort((a, b) => a - b);

  const turns = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index];
    const end = boundaries[index + 1];
    if (end - start < 0.05) continue;

    const active = uniqueSpeakers(
      segments.filter((segment) => overlapSeconds({ start, end }, segment) >= 0.02)
    );
    if (!active.length) continue;

    const overlap = active.length > 1;
    const key = active.map((speaker) => speaker.speaker).sort().join("+");
    const previous = turns.at(-1);
    if (previous?.key === key && start - previous.end <= 0.2) {
      previous.end = roundTimeMs(end);
      continue;
    }

    turns.push({
      key,
      start: roundTimeMs(start),
      end: roundTimeMs(end),
      speakers: active.map((speaker) => ({
        speaker: speaker.speaker,
        label: speaker.label
      })),
      speaker: overlap ? null : active[0].speaker,
      label: overlap ? `重叠说话：${active.map((speaker) => speaker.label || speaker.speaker).join(" / ")}` : active[0].label,
      overlap,
      text: "",
      source: "diarization_timeline",
      separationStatus: overlap ? "pending" : "not_needed"
    });
  }

  return turns.map(({ key, ...turn }) => turn);
}

function uniqueSpeakers(segments) {
  const bySpeaker = new Map();
  for (const segment of segments) {
    if (!bySpeaker.has(segment.speaker)) {
      bySpeaker.set(segment.speaker, segment);
    }
  }
  return [...bySpeaker.values()].sort((a, b) => String(a.speaker).localeCompare(String(b.speaker)));
}

function buildSpeakerTurns({ segment, range, speakerSegments }) {
  const transcript = String(segment.result?.transcript || "").trim();
  if (!transcript || !speakerSegments.length) {
    return [];
  }

  const sentences = splitTranscriptSentences(transcript);
  if (!sentences.length) {
    return [];
  }

  const speakerEnd = Math.max(...speakerSegments.map((speakerSegment) => Number(speakerSegment.end) || 0));
  const effectiveEnd = speakerEnd > range.start ? Math.min(range.end, speakerEnd) : range.end;
  const duration = Math.max(1, effectiveEnd - range.start);
  const totalWeight = sentences.reduce((sum, sentence) => sum + textWeight(sentence), 0) || 1;
  let cursor = 0;

  return sentences.map((sentence) => {
    const weight = textWeight(sentence);
    const start = range.start + (cursor / totalWeight) * duration;
    cursor += weight;
    const end = range.start + (cursor / totalWeight) * duration;
    const speaker = selectSpeakerForRange({ start, end }, speakerSegments);

    return {
      start: roundTime(start),
      end: roundTime(Math.max(end, start + 0.1)),
      speaker: speaker?.speaker || null,
      label: speaker?.label || "说话人未定",
      text: sentence,
      estimated: true
    };
  });
}

function splitTranscriptSentences(transcript) {
  const normalized = transcript.replace(/\s+/g, " ").trim();
  if (!normalized) return [];

  const sentenceMatches = normalized.match(/[^。！？!?；;]+[。！？!?；;]*/g) || [normalized];
  return sentenceMatches
    .flatMap((sentence) => splitLongSentence(sentence.trim()))
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function splitLongSentence(sentence) {
  if (sentence.length <= 120) {
    return [sentence];
  }

  const chunks = sentence.match(/[^，,、]+[，,、]*/g) || [sentence];
  const result = [];
  let current = "";

  for (const chunk of chunks) {
    if (current && current.length + chunk.length > 120) {
      result.push(current);
      current = chunk;
    } else {
      current += chunk;
    }
  }

  if (current) result.push(current);
  return result.flatMap((chunk) => splitByLength(chunk, 120));
}

function splitByLength(text, maxLength) {
  if (text.length <= maxLength) {
    return [text];
  }

  const chunks = [];
  for (let index = 0; index < text.length; index += maxLength) {
    chunks.push(text.slice(index, index + maxLength));
  }
  return chunks;
}

function textWeight(text) {
  const compact = String(text || "").replace(/\s+/g, "");
  return Math.max(1, compact.length);
}

function selectSpeakerForRange(range, speakerSegments) {
  const scoreBySpeaker = new Map();
  const speakerById = new Map();

  for (const segment of speakerSegments) {
    const overlap = overlapSeconds(range, segment);
    if (overlap <= 0) continue;
    scoreBySpeaker.set(segment.speaker, (scoreBySpeaker.get(segment.speaker) || 0) + overlap);
    speakerById.set(segment.speaker, segment);
  }

  let bestSpeaker = null;
  let bestScore = 0;
  for (const [speaker, score] of scoreBySpeaker.entries()) {
    if (score > bestScore) {
      bestSpeaker = speaker;
      bestScore = score;
    }
  }

  if (bestSpeaker) {
    return speakerById.get(bestSpeaker);
  }

  const midpoint = (range.start + range.end) / 2;
  return [...speakerSegments]
    .sort((a, b) => distanceToRange(midpoint, a) - distanceToRange(midpoint, b))[0] || null;
}

function distanceToRange(value, range) {
  if (value >= range.start && value <= range.end) {
    return 0;
  }
  return Math.min(Math.abs(value - range.start), Math.abs(value - range.end));
}

function roundTime(value) {
  return Math.round(Number(value || 0) * 10) / 10;
}

function roundTimeMs(value) {
  return Math.round(Number(value || 0) * 1000) / 1000;
}

async function runPython({
  args,
  logPath,
  timeoutSeconds,
  onEvent,
  python = resolveDiarizationPython("pyannote-local"),
  resetLog = true,
  envOverrides = {}
}) {
  if (resetLog) {
    await fs.writeFile(logPath, "", "utf8");
  }

  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      HF_HOME: process.env.HF_HOME || path.join(rootDir, "models", "huggingface"),
      PYANNOTE_CACHE: process.env.PYANNOTE_CACHE || path.join(rootDir, "models", "pyannote"),
      PYANNOTE_MODEL_ROOT: process.env.PYANNOTE_MODEL_ROOT || path.join(rootDir, "data", "local-diarization", "models"),
      PYANNOTE_MODEL: process.env.PYANNOTE_MODEL || path.join(rootDir, "data", "local-diarization", "models", "speaker-diarization-3.1"),
      PYANNOTE_OFFLINE: process.env.PYANNOTE_OFFLINE || "1",
      HF_HUB_OFFLINE: process.env.HF_HUB_OFFLINE || "1",
      TRANSFORMERS_OFFLINE: process.env.TRANSFORMERS_OFFLINE || "1",
      ...envOverrides
    };

    const child = spawn(python, args, {
      cwd: appRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";
    let stdoutLine = "";
    let stderrLine = "";
    const startedAt = Date.now();
    let settled = false;
    let killedByTimeout = false;

    onEvent({
      type: "started",
      status: "running",
      phase: "starting",
      pid: child.pid,
      startedAt: new Date(startedAt).toISOString(),
      timeoutSeconds,
      logPath
    });

    const heartbeat = setInterval(() => {
      onEvent({
        type: "heartbeat",
        status: "running",
        heartbeatAt: new Date().toISOString(),
        elapsedSeconds: Math.round((Date.now() - startedAt) / 1000),
        pid: child.pid
      });
    }, 10000);

    const timeout = setTimeout(() => {
      killedByTimeout = true;
      onEvent({
        type: "timeout",
        status: "timeout",
        phase: "timeout",
        heartbeatAt: new Date().toISOString(),
        elapsedSeconds: Math.round((Date.now() - startedAt) / 1000),
        pid: child.pid,
        message: "本地说话人分离超过时间限制，已停止。"
      });
      child.kill("SIGTERM");
    }, Math.max(1, Number(timeoutSeconds || 1800)) * 1000);

    function finishTimers() {
      clearInterval(heartbeat);
      clearTimeout(timeout);
    }

    function appendLog(source, text) {
      fs.appendFile(logPath, text, "utf8").catch(() => {});
      if (source === "stdout") {
        stdout += text;
        stdoutLine = consumeLines(stdoutLine + text, handleStdoutLine);
        return;
      }
      stderr += text;
      stderrLine = consumeLines(stderrLine + text, (line) => {
        onEvent({
          type: "stderr",
          message: line
        });
      });
    }

    function handleStdoutLine(line) {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (!trimmed.startsWith("{")) {
        onEvent({ type: "stdout", message: trimmed });
        return;
      }

      try {
        onEvent(JSON.parse(trimmed));
      } catch {
        onEvent({ type: "stdout", message: trimmed });
      }
    }

    child.stdout.on("data", (chunk) => {
      appendLog("stdout", chunk.toString());
    });

    child.stderr.on("data", (chunk) => {
      appendLog("stderr", chunk.toString());
    });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      finishTimers();
      reject(new Error(`说话人分离启动失败：${error.message}`));
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      finishTimers();
      if (stdoutLine.trim()) handleStdoutLine(stdoutLine);
      if (stderrLine.trim()) {
        onEvent({ type: "stderr", message: stderrLine.trim() });
      }

      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }

      if (killedByTimeout) {
        reject(new Error(`说话人分离超过 ${Math.round(Number(timeoutSeconds || 0) / 60)} 分钟，已停止。`));
        return;
      }

      const details = stderr || stdout || `Python 退出码 ${code}`;
      reject(new Error(`说话人分离失败：${details.slice(-1600)}`));
    });
  });
}

function consumeLines(buffer, onLine) {
  const lines = buffer.split(/\r?\n/);
  const rest = lines.pop() || "";
  for (const line of lines) {
    onLine(line);
  }
  return rest;
}

function resolveDiarizationPython(provider) {
  if (process.env.DIARIZATION_PYTHON) {
    return process.env.DIARIZATION_PYTHON;
  }

  if (provider === "pyannote-local") {
    const pyannotePython = path.join(rootDir, ".venv-pyannote", "bin", "python");
    if (existsSync(pyannotePython)) {
      return pyannotePython;
    }
    const existingQwenPython = path.join(os.homedir(), ".local", "qwen3-asr-venv", "bin", "python");
    if (existsSync(existingQwenPython)) {
      return existingQwenPython;
    }
  }

  const localPython = path.join(rootDir, ".venv", "bin", "python");
  if (existsSync(localPython)) {
    return localPython;
  }

  return "python3";
}

function resolveLegacyDiarizationPython() {
  const legacyPython = path.join(rootDir, ".venv", "bin", "python");
  return existsSync(legacyPython) ? legacyPython : null;
}

export function isCommunityModelAccessError(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return message.includes("speaker-diarization-community-1") && (
    message.includes("403") ||
    message.includes("not in the authorized list") ||
    message.includes("没有 pyannote/speaker-diarization-community-1 的 hugging face 访问权限")
  );
}

function legacyDiarizationCacheAvailable() {
  const cacheRoot = process.env.PYANNOTE_CACHE || path.join(rootDir, "models", "pyannote");
  return [
    "models--pyannote--speaker-diarization-3.1",
    "models--pyannote--segmentation-3.0",
    "models--pyannote--wespeaker-voxceleb-resnet34-LM"
  ].every((directory) => existsSync(path.join(cacheRoot, directory)));
}

function normalizeDiarization(raw, provider) {
  const speakerMap = new Map();
  const regularSource = Array.isArray(raw.regularSegments) ? raw.regularSegments : raw.segments || [];
  const exclusiveSource = Array.isArray(raw.exclusiveSegments) ? raw.exclusiveSegments : [];
  const allSegments = [...regularSource, ...exclusiveSource]
    .map((segment) => ({
      start: Number(segment.start),
      end: Number(segment.end),
      rawSpeaker: String(segment.rawSpeaker || segment.speaker || "speaker")
    }))
    .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start)
    .sort((a, b) => a.start - b.start);

  for (const segment of allSegments) {
    if (!speakerMap.has(segment.rawSpeaker)) {
      const index = speakerMap.size;
      speakerMap.set(segment.rawSpeaker, {
        speaker: `SPEAKER_${String(index).padStart(2, "0")}`,
        label: speakerLabel(index)
      });
    }
  }

  const normalizeSegments = (source) => (source || [])
    .map((segment) => ({
      start: Number(segment.start),
      end: Number(segment.end),
      rawSpeaker: String(segment.rawSpeaker || segment.speaker || "speaker")
    }))
    .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start)
    .sort((a, b) => a.start - b.start)
    .map((segment) => {
      const mapped = speakerMap.get(segment.rawSpeaker);
      return { ...segment, speaker: mapped.speaker, label: mapped.label };
    });
  const regularSegments = normalizeSegments(regularSource);
  const exclusiveSegments = exclusiveSource.length
    ? normalizeSegments(exclusiveSource)
    : buildExclusiveSegments(regularSegments);
  const segments = exclusiveSegments.length ? exclusiveSegments : regularSegments;

  return {
    provider,
    model: raw.model || null,
    speakers: [...speakerMap.values()],
    segments,
    regularSegments,
    exclusiveSegments
  };
}

export function buildExclusiveSegments(regularSegments = []) {
  const source = regularSegments
    .map((segment) => ({ ...segment, start: Number(segment.start), end: Number(segment.end) }))
    .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  if (!source.length) return [];

  const boundaries = [...new Set(source.flatMap((segment) => [segment.start, segment.end]))].sort((a, b) => a - b);
  const atomic = [];
  let previousSpeaker = null;
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index];
    const end = boundaries[index + 1];
    if (end - start < 0.01) continue;
    const active = source.filter((segment) => overlapSeconds({ start, end }, segment) > 0.005);
    if (!active.length) continue;
    const selected = selectExclusiveSpeaker({ start, end, active, source, previousSpeaker });
    previousSpeaker = selected.speaker;
    const prior = atomic.at(-1);
    if (prior?.speaker === selected.speaker && start - prior.end <= 0.01) {
      prior.end = roundTimeMs(end);
    } else {
      atomic.push({
        start: roundTimeMs(start),
        end: roundTimeMs(end),
        rawSpeaker: selected.rawSpeaker,
        speaker: selected.speaker,
        label: selected.label
      });
    }
  }
  return atomic;
}

function selectExclusiveSpeaker({ start, end, active, source, previousSpeaker }) {
  if (active.length === 1) return active[0];
  const midpoint = (start + end) / 2;
  return [...active].sort((a, b) => {
    const aScore = exclusiveSpeakerScore(a, source, midpoint, previousSpeaker);
    const bScore = exclusiveSpeakerScore(b, source, midpoint, previousSpeaker);
    return bScore - aScore || String(a.speaker).localeCompare(String(b.speaker));
  })[0];
}

function exclusiveSpeakerScore(candidate, source, midpoint, previousSpeaker) {
  const unopposed = source
    .filter((segment) => segment.speaker === candidate.speaker)
    .reduce((sum, segment) => {
      const center = (segment.start + segment.end) / 2;
      return sum + (segment.end - segment.start) / (1 + Math.abs(center - midpoint));
    }, 0);
  const continuity = candidate.speaker === previousSpeaker ? 0.2 : 0;
  const localDuration = Math.max(0, candidate.end - candidate.start) * 0.01;
  return unopposed + continuity + localDuration;
}

function emptyDiarization() {
  return {
    provider: "none",
    model: null,
    speakers: [],
    segments: []
  };
}

function speakerLabel(index) {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  if (index < letters.length) {
    return `说话人 ${letters[index]}`;
  }
  return `说话人 ${index + 1}`;
}

function parseTimeRange(timeRange = "") {
  const [start, end] = timeRange.split("-");
  return {
    start: parseTimestamp(start),
    end: parseTimestamp(end)
  };
}

function parseTimestamp(value = "") {
  const parts = value.split(":").map((part) => Number(part));
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
    return 0;
  }
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function overlapSeconds(a, b) {
  const start = Math.max(a.start, b.start);
  const end = Math.min(a.end, b.end);
  return Math.max(0, end - start);
}
