import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { buildActionItemsMarkdown, buildMinutesMarkdown, buildTranscriptMarkdown } from "./markdown.js";
import { defaultRepositoryRoot, rootDir } from "./storage.js";

const INDEX_FILE = "index.json";

export function resolveRepositoryRoot(repositoryRoot = defaultRepositoryRoot) {
  const value = String(repositoryRoot || defaultRepositoryRoot).trim() || defaultRepositoryRoot;
  return path.isAbsolute(value) ? value : path.join(rootDir, value);
}

export async function syncMeetingRepository(job) {
  const config = job.config || {};
  const repositoryRoot = resolveRepositoryRoot(config.repositoryRoot || defaultRepositoryRoot);
  const meetingDir = path.join(repositoryRoot, meetingFolderName(job));
  const sourceDir = path.join(meetingDir, "source");
  const transcriptDir = path.join(meetingDir, "transcript");
  const minutesDir = path.join(meetingDir, "minutes");
  const logsDir = path.join(meetingDir, "logs");
  const keepIntermediateFiles = config.keepIntermediateFiles !== false;
  const autoWriteMarkdown = config.autoWriteMarkdown !== false;

  await fs.mkdir(sourceDir, { recursive: true });
  await fs.mkdir(transcriptDir, { recursive: true });
  await fs.mkdir(minutesDir, { recursive: true });
  await fs.mkdir(logsDir, { recursive: true });

  const files = {};

  const metaPath = path.join(meetingDir, "meta.json");
  await writeJsonAtomic(metaPath, buildMeetingMeta(job, meetingDir));
  files.meta = metaPath;

  await syncSourceFiles({ job, sourceDir, files });

  const rawTranscriptPath = path.join(transcriptDir, "raw-transcript.txt");
  await writeTextAtomic(rawTranscriptPath, buildPlainTranscript(job, { raw: true }));
  files.rawTranscript = rawTranscriptPath;

  const speakerAttributedJsonPath = path.join(transcriptDir, "speaker-attributed.json");
  await writeJsonAtomic(speakerAttributedJsonPath, buildSpeakerAttributed(job));
  files.speakerAttributedJson = speakerAttributedJsonPath;

  if (autoWriteMarkdown) {
    const speakerAttributedMarkdownPath = path.join(transcriptDir, "speaker-attributed.md");
    await writeTextAtomic(speakerAttributedMarkdownPath, buildTranscriptMarkdown({ job, segments: job.segments || [] }));
    files.transcript = speakerAttributedMarkdownPath;

    const polishedTranscriptPath = path.join(transcriptDir, "polished-transcript.md");
    await writeTextAtomic(polishedTranscriptPath, buildPlainTranscript(job, { raw: false, markdown: true }));
    files.polishedTranscript = polishedTranscriptPath;
  }

  if (keepIntermediateFiles) {
    const rawSegmentsPath = path.join(transcriptDir, "raw-segments.json");
    await writeJsonAtomic(rawSegmentsPath, job.segments || []);
    files.rawSegments = rawSegmentsPath;

    const speakerTimelinePath = path.join(transcriptDir, "speaker-timeline.json");
    await writeJsonAtomic(speakerTimelinePath, job.diarization || {});
    files.speakerTimeline = speakerTimelinePath;
  }

  const transcriptPolishPromptPath = path.join(minutesDir, "transcript-polish-prompt.txt");
  await writeTextAtomic(transcriptPolishPromptPath, config.transcriptPolishPrompt || "");
  files.transcriptPolishPrompt = transcriptPolishPromptPath;

  const minutesPromptPath = path.join(minutesDir, "minutes-prompt.txt");
  await writeTextAtomic(minutesPromptPath, config.minutesPrompt || "");
  files.minutesPrompt = minutesPromptPath;

  if (job.minutes) {
    const minutesJsonPath = path.join(minutesDir, "minutes.json");
    await writeJsonAtomic(minutesJsonPath, job.minutes);
    files.minutesJson = minutesJsonPath;

    const resultJsonPath = path.join(meetingDir, "result.json");
    await writeJsonAtomic(resultJsonPath, buildResultSnapshot(job));
    files.json = resultJsonPath;

    if (autoWriteMarkdown) {
      const minutesMarkdownPath = path.join(minutesDir, "minutes.md");
      await writeTextAtomic(minutesMarkdownPath, buildMinutesMarkdown({ job, result: job.minutes }));
      files.minutes = minutesMarkdownPath;

      const actionItemsPath = path.join(minutesDir, "action-items.md");
      await writeTextAtomic(actionItemsPath, buildActionItemsMarkdown({ job, result: job.minutes }));
      files.actions = actionItemsPath;
    }
  }

  await writeLogs({ job, logsDir, keepIntermediateFiles, files });
  await updateRepositoryIndex(repositoryRoot, buildIndexItem(job, meetingDir));

  return {
    root: repositoryRoot,
    meetingDir,
    indexPath: path.join(repositoryRoot, INDEX_FILE),
    files
  };
}

export async function removeMeetingRepository(job) {
  const roots = new Set();
  if (job?.textRepository?.root) roots.add(job.textRepository.root);
  roots.add(resolveRepositoryRoot(job?.config?.repositoryRoot || defaultRepositoryRoot));

  for (const root of roots) {
    const dirs = new Set();
    if (job?.textRepository?.meetingDir && path.dirname(job.textRepository.meetingDir) === root) {
      dirs.add(job.textRepository.meetingDir);
    }

    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith(`${job.id}-`)) {
          dirs.add(path.join(root, entry.name));
        }
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }

    for (const dir of dirs) {
      await fs.rm(dir, { recursive: true, force: true });
    }
    await removeFromRepositoryIndex(root, job.id);
  }
}

function meetingFolderName(job) {
  return `${job.id}-${slugify(job.config?.meetingTitle || "会议纪要")}`;
}

function slugify(value) {
  const slug = String(value || "会议纪要")
    .trim()
    .replace(/[\\/:*?"<>|#{}%^~[\]`]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 60)
    .replace(/^-|-$/g, "");
  return slug || "会议纪要";
}

function buildMeetingMeta(job, meetingDir) {
  return {
    id: job.id,
    title: job.config?.meetingTitle || "会议纪要",
    status: job.status,
    phase: job.phase,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    completedAt: job.status === "done" ? job.updatedAt : null,
    language: job.config?.outputLanguage || "zh-CN",
    models: {
      transcription: job.config?.transcriptionModel || "",
      transcriptPolish: job.config?.transcriptPolishModel || "",
      minutes: job.config?.minutesModel || ""
    },
    diarization: {
      provider: job.config?.diarizationProvider || "none",
      speakers: job.diarization?.speakers || []
    },
    durationSeconds: estimateDuration(job),
    source: {
      originalName: job.files?.original ? path.basename(job.files.original) : "",
      storedAt: job.files?.original || ""
    },
    repositoryPath: meetingDir
  };
}

async function syncSourceFiles({ job, sourceDir, files }) {
  if (!job.files?.original) return;
  const extension = path.extname(job.files.original) || ".audio";
  const target = path.join(sourceDir, `original${extension}`);
  try {
    await fs.rm(target, { force: true });
    await fs.link(job.files.original, target);
  } catch {
    await fs.copyFile(job.files.original, target).catch(() => {});
  }
  files.original = target;

  const infoPath = path.join(sourceDir, "audio-info.json");
  let stat = null;
  try {
    stat = await fs.stat(job.files.original);
  } catch {
    stat = null;
  }
  await writeJsonAtomic(infoPath, {
    originalPath: job.files.original,
    filename: path.basename(job.files.original),
    sizeBytes: stat?.size || null,
    copiedAt: new Date().toISOString()
  });
  files.audioInfo = infoPath;
}

function buildSpeakerAttributed(job) {
  return {
    jobId: job.id,
    title: job.config?.meetingTitle || "会议纪要",
    generatedAt: new Date().toISOString(),
    speakers: job.diarization?.speakers || [],
    segments: (job.segments || []).map((segment) => ({
      index: segment.index,
      timeRange: segment.timeRange,
      transcript: segment.result?.transcript || "",
      speakerTurns: segment.speakerTurns || []
    }))
  };
}

function buildPlainTranscript(job, options = {}) {
  const lines = [
    `# ${job.config?.meetingTitle || "会议转写稿"}`,
    "",
    `任务 ID：${job.id}`,
    ""
  ];

  for (const segment of job.segments || []) {
    if (options.markdown) {
      lines.push(`## ${segment.timeRange || `片段 ${segment.index + 1}`}`, "");
    } else {
      lines.push(`[${segment.timeRange || `片段 ${segment.index + 1}`}]`);
    }

    const turns = segment.speakerTurns || [];
    if (turns.length) {
      for (const turn of turns) {
        const text = options.raw ? (turn.rawText || turn.text || "") : (turn.text || turn.rawText || "");
        lines.push(`${formatTurnTime(turn)} ${turn.label || turn.speaker || "说话人未定"}：${text || "[该片段尚未转写]"}`.trim());
      }
    } else {
      lines.push(segment.result?.transcript || segment.transcript || "这一段没有生成转写内容。");
    }
    lines.push("");
  }

  return lines.join("\n");
}

function buildResultSnapshot(job) {
  return {
    job: {
      id: job.id,
      config: job.config,
      createdAt: job.createdAt,
      completedAt: job.status === "done" ? job.updatedAt : null
    },
    continuousAsr: job.continuousAsr,
    segments: job.segments || [],
    diarization: job.diarization || null,
    sourceSeparation: job.sourceSeparation || null,
    transcriptPolish: job.transcriptPolish || null,
    minutes: job.minutes || null
  };
}

async function writeLogs({ job, logsDir, keepIntermediateFiles, files }) {
  const jobLogPath = path.join(logsDir, "job.log");
  await writeTextAtomic(
    jobLogPath,
    (job.log || []).map((entry) => `[${entry.at || ""}] ${entry.message || ""}`).join("\n")
  );
  files.jobLog = jobLogPath;

  if (!keepIntermediateFiles) return;

  const asrLogPath = path.join(logsDir, "asr.log");
  await writeTextAtomic(
    asrLogPath,
    (job.segments || []).map((segment) => {
      const turns = segment.speakerTurns?.length ? `speakerTurns=${segment.speakerTurns.length}` : "speakerTurns=0";
      return `segment=${segment.index} status=${segment.status} ${turns} error=${segment.error?.message || ""}`;
    }).join("\n")
  );
  files.asrLog = asrLogPath;

  const diarizationLogPath = path.join(logsDir, "diarization.log");
  await writeTextAtomic(diarizationLogPath, JSON.stringify(job.diarizationStatus || job.diarization || {}, null, 2));
  files.diarizationLog = diarizationLogPath;

  const minutesLogPath = path.join(logsDir, "minutes.log");
  await writeTextAtomic(
    minutesLogPath,
    [
      `status=${job.minutes ? "done" : "missing"}`,
      `model=${job.config?.minutesModel || ""}`,
      `updatedAt=${job.updatedAt || ""}`
    ].join("\n")
  );
  files.minutesLog = minutesLogPath;
}

function buildIndexItem(job, meetingDir) {
  return {
    id: job.id,
    title: job.config?.meetingTitle || "会议纪要",
    status: job.status,
    phase: job.phase,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    completedAt: job.status === "done" ? job.updatedAt : null,
    language: job.config?.outputLanguage || "zh-CN",
    durationSeconds: estimateDuration(job),
    segmentCount: (job.segments || []).length,
    speakerCount: (job.diarization?.speakers || []).length,
    summary: job.minutes?.overview || "",
    repositoryPath: meetingDir
  };
}

async function updateRepositoryIndex(repositoryRoot, item) {
  await fs.mkdir(repositoryRoot, { recursive: true });
  const indexPath = path.join(repositoryRoot, INDEX_FILE);
  const existing = await readIndex(indexPath);
  const items = existing.filter((entry) => entry.id !== item.id);
  items.push(item);
  items.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  await writeJsonAtomic(indexPath, items);
}

async function removeFromRepositoryIndex(repositoryRoot, jobId) {
  const indexPath = path.join(repositoryRoot, INDEX_FILE);
  const existing = await readIndex(indexPath);
  if (!existing.length) return;
  await writeJsonAtomic(indexPath, existing.filter((entry) => entry.id !== jobId));
}

async function readIndex(indexPath) {
  try {
    const raw = await fs.readFile(indexPath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function writeJsonAtomic(filePath, value) {
  await writeTextAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

async function writeTextAtomic(filePath, value) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    await fs.writeFile(tempPath, String(value || ""), "utf8");
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

function estimateDuration(job) {
  let max = 0;
  for (const segment of job.segments || []) {
    const range = parseTimeRange(segment.timeRange);
    if (Number.isFinite(range.end)) max = Math.max(max, range.end);
    for (const turn of segment.speakerTurns || []) {
      if (Number.isFinite(Number(turn.end))) max = Math.max(max, Number(turn.end));
    }
  }
  return Math.round(max);
}

function parseTimeRange(value = "") {
  const [start, end] = String(value).split("-");
  return {
    start: parseTimestamp(start),
    end: parseTimestamp(end)
  };
}

function parseTimestamp(value = "") {
  const parts = String(value).trim().split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return NaN;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function formatTurnTime(turn) {
  if (!Number.isFinite(Number(turn?.start)) || !Number.isFinite(Number(turn?.end))) return "";
  return `[${formatSeconds(turn.start)}-${formatSeconds(turn.end)}]`;
}

function formatSeconds(value) {
  const total = Math.max(0, Number(value) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = Math.floor(total % 60);
  const milliseconds = Math.round((total - Math.floor(total)) * 1000);
  return `${[hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":")}.${String(milliseconds).padStart(3, "0")}`;
}
