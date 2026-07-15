import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { jobDir } from "./storage.js";

export async function saveOrganizedRevision(job, { model = null, rawResponses = [] } = {}) {
  const revisionId = `${new Date().toISOString().replace(/[-:.TZ]/g, "")}-${crypto.randomBytes(3).toString("hex")}`;
  const filePath = path.join(jobDir(job.id), "organized", `${revisionId}.json`);
  const payload = {
    schemaVersion: "organized-transcript.v1",
    revisionId,
    createdAt: new Date().toISOString(),
    model,
    rawResponses,
    segments: (job.segments || []).map((segment) => ({
      index: segment.index,
      timeRange: segment.timeRange,
      speakerTurns: segment.speakerTurns || []
    }))
  };
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

  job.organizedTranscript = job.organizedTranscript || { activeRevisionId: null, revisions: [] };
  job.organizedTranscript.revisions = Array.isArray(job.organizedTranscript.revisions)
    ? job.organizedTranscript.revisions
    : [];
  job.organizedTranscript.revisions.push({
    revisionId,
    createdAt: payload.createdAt,
    model,
    file: filePath,
    rawResponses
  });
  job.organizedTranscript.activeRevisionId = revisionId;
  job.availableResults = { ...(job.availableResults || {}), organized: true };
  return revisionId;
}

export async function readTranscriptView(job, view = "source", revisionId = "") {
  if (view === "source") {
    return {
      view: "source",
      revisionId: null,
      segments: (job.segments || []).map((segment) => ({
        index: segment.index,
        timeRange: segment.timeRange,
        transcript: segment.result?.transcript || "",
        speakerTurns: segment.sourceSpeakerTurns?.length ? segment.sourceSpeakerTurns : segment.speakerTurns || []
      }))
    };
  }

  const selectedId = revisionId || job.organizedTranscript?.activeRevisionId;
  const revision = (job.organizedTranscript?.revisions || []).find((item) => item.revisionId === selectedId);
  if (!revision) {
    return {
      view: "organized",
      revisionId: null,
      segments: []
    };
  }
  const payload = JSON.parse(await fs.readFile(revision.file, "utf8"));
  return {
    view: "organized",
    revisionId: revision.revisionId,
    createdAt: revision.createdAt,
    model: revision.model,
    segments: payload.segments || []
  };
}

export async function applyOrganizedRevision(job, revisionId) {
  const view = await readTranscriptView(job, "organized", revisionId);
  if (!view.revisionId) {
    const error = new Error("没有找到指定的整理稿版本。");
    error.status = 404;
    throw error;
  }
  const byIndex = new Map((view.segments || []).map((segment) => [Number(segment.index), segment]));
  job.segments = (job.segments || []).map((segment) => {
    const saved = byIndex.get(Number(segment.index));
    return saved ? { ...segment, speakerTurns: saved.speakerTurns || [] } : segment;
  });
  job.organizedTranscript.activeRevisionId = view.revisionId;
  job.availableResults = { ...(job.availableResults || {}), organized: true };
  return job;
}
