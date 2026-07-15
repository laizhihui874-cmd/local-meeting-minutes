import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import ffmpegPath from "ffmpeg-static";
import { jobDir } from "./storage.js";

const supportedExtensions = new Set([
  ".mp3",
  ".m4a",
  ".wav",
  ".mp4",
  ".mov",
  ".aac",
  ".flac",
  ".ogg",
  ".webm"
]);

export function assertSupportedAudio(filename) {
  const ext = path.extname(filename).toLowerCase();
  if (!supportedExtensions.has(ext)) {
    throw new Error(`暂不支持 ${ext || "未知"} 文件，请上传 mp3、m4a、wav、mp4、mov、aac、flac、ogg 或 webm。`);
  }
}

export async function splitAudio({ jobId, inputPath, segmentMinutes }) {
  const segmentSeconds = Math.max(60, Math.min(900, Number(segmentMinutes) * 60 || 300));
  const audioDuration = await probeAudioDuration(inputPath);
  const segmentsDir = path.join(jobDir(jobId), "segments");
  await fs.mkdir(segmentsDir, { recursive: true });

  const pattern = path.join(segmentsDir, "segment-%03d.mp3");
  await runFfmpeg([
    "-y",
    "-i",
    inputPath,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-b:a",
    "64k",
    "-f",
    "segment",
    "-segment_time",
    String(segmentSeconds),
    "-reset_timestamps",
    "1",
    pattern
  ]);

  const files = (await fs.readdir(segmentsDir))
    .filter((file) => file.endsWith(".mp3"))
    .sort();

  if (!files.length) {
    throw new Error("音频切片没有生成文件，请检查录音是否可以被 ffmpeg 读取。");
  }

  return files.map((file, index) => {
    const start = index * segmentSeconds;
    const end = Math.min(audioDuration, (index + 1) * segmentSeconds);
    return {
      index,
      file,
      path: path.join(segmentsDir, file),
      status: "pending",
      timeRange: `${formatTime(start)}-${formatTime(end)}`
    };
  });
}

export async function normalizeAudioForDiarization({ inputPath, outputPath }) {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await runFfmpeg([
    "-y",
    "-i",
    inputPath,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-c:a",
    "pcm_s16le",
    outputPath
  ]);
  return outputPath;
}

export async function normalizeAudioForAsr({ inputPath, outputPath }) {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await runFfmpeg([
    "-y",
    "-i",
    inputPath,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-b:a",
    "96k",
    outputPath
  ]);
  return outputPath;
}

export async function cutAudioClip({ inputPath, outputPath, start, end }) {
  const safeStart = Math.max(0, Number(start) || 0);
  const safeEnd = Math.max(safeStart + 0.1, Number(end) || safeStart + 0.1);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await runFfmpeg([
    "-y",
    "-ss",
    safeStart.toFixed(3),
    "-to",
    safeEnd.toFixed(3),
    "-i",
    inputPath,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-b:a",
    "64k",
    outputPath
  ]);
  return outputPath;
}

export async function probeAudioDuration(inputPath) {
  if (!ffmpegPath) {
    throw new Error("没有找到 ffmpeg 二进制文件。");
  }

  const stderr = await runFfmpegForMetadata([
    "-hide_banner",
    "-i",
    inputPath,
    "-t",
    "0",
    "-f",
    "null",
    "-"
  ]);
  const match = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
  if (!match) {
    throw new Error(`无法读取音频时长：${path.basename(inputPath)}`);
  }
  const duration = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  if (!Number.isFinite(duration) || duration < 0.1) {
    throw new Error(`音频内容不足 0.1 秒：${path.basename(inputPath)}`);
  }
  return duration;
}

function runFfmpeg(args) {
  if (!ffmpegPath) {
    return Promise.reject(new Error("没有找到 ffmpeg 二进制文件。"));
  }

  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, {
      stdio: ["ignore", "ignore", "pipe"]
    });

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`ffmpeg 处理失败，退出码 ${code}。${stderr.slice(-1200)}`));
    });
  });
}

function runFfmpegForMetadata(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, {
      stdio: ["ignore", "ignore", "pipe"]
    });

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(stderr);
        return;
      }
      reject(new Error(`ffmpeg 无法读取音频，退出码 ${code}。${stderr.slice(-1200)}`));
    });
  });
}

function formatTime(totalSeconds) {
  const totalMilliseconds = Math.max(0, Math.round(Number(totalSeconds || 0) * 1000));
  const hours = Math.floor(totalMilliseconds / 3_600_000);
  const minutes = Math.floor((totalMilliseconds % 3_600_000) / 60_000);
  const wholeSeconds = Math.floor((totalMilliseconds % 60_000) / 1000);
  const milliseconds = totalMilliseconds % 1000;
  const seconds = milliseconds
    ? `${String(wholeSeconds).padStart(2, "0")}.${String(milliseconds).padStart(3, "0")}`
    : String(wholeSeconds).padStart(2, "0");
  return [String(hours).padStart(2, "0"), String(minutes).padStart(2, "0"), seconds].join(":");
}
