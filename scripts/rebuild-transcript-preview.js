#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { buildAlignedSpeakerSegments } from "../src/alignment.js";
import { buildTranscriptMarkdown } from "../src/markdown.js";
import { cleanAndMergeTranscriptSegments } from "../src/punctuationProcessor.js";
import { buildMediaCandidates } from "../src/mediaDetection.js";

const args = parseArgs(process.argv.slice(2));
if (!args.job || !args.output) {
  console.error("用法：node scripts/rebuild-transcript-preview.js --job data/jobs/<id>/job.json --output data/evaluation/<name>/transcript-source.md");
  process.exitCode = 2;
} else {
  const startedAt = performance.now();
  const job = JSON.parse(await fs.readFile(path.resolve(args.job), "utf8"));
  const originalTranscripts = await readOriginalTranscripts(job);
  const sourceSegments = (job.segments || []).map((segment, index) => ({
    ...segment,
    result: {
      ...(segment.result || {}),
      transcript: originalTranscripts[index] || String(segment.result?.transcript || "").trim()
    }
  }));
  const rebuilt = buildAlignedSpeakerSegments({
    segments: sourceSegments,
    diarization: job.diarization || {},
    words: job.continuousAsr?.words || []
  });
  const programProcessed = cleanAndMergeTranscriptSegments(rebuilt);
  const segments = programProcessed.segments.map((segment) => ({ ...segment, sourceSpeakerTurns: segment.speakerTurns }));
  const output = path.resolve(args.output);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, `${buildTranscriptMarkdown({ job, segments, source: true })}\n`, "utf8");

  const before = (job.segments || []).flatMap((segment) => segment.sourceSpeakerTurns || segment.speakerTurns || []);
  const after = segments.flatMap((segment) => segment.sourceSpeakerTurns || []);
  const sourceText = sourceSegments.map((segment) => String(segment.result?.transcript || "")).join("");
  const outputText = after.map((turn) => String(turn.text || "")).join("");
  const normalizedOutput = normalizeString(outputText);
  const shortUnknown = after.filter((turn) => !turn.speaker && lexicalLength(turn.text) <= 2);
  const alignmentModes = Object.fromEntries(Object.entries(Object.groupBy(
    rebuilt,
    (segment) => segment.alignmentQuality?.mode || "unknown"
  )).map(([mode, values]) => [mode, values.length]));
  process.stdout.write(`${JSON.stringify({
    output,
    before: summarize(before),
    after: summarize(after),
    textChanged: normalizeText(before) !== normalizeText(after),
    sourceTextPreserved: normalizeString(sourceText) === normalizeString(outputText),
    exactTextPreserved: sourceText === outputText,
    nonPunctuationBodyDifference: normalizeString(sourceText) === normalizeString(outputText) ? 0 : 1,
    sourceLexicalCharacters: [...normalizeString(sourceText)].length,
    outputLexicalCharacters: [...normalizeString(outputText)].length,
    alignmentModes,
    programRules: {
      cleanedPunctuation: programProcessed.cleanedPunctuation,
      mergedFragments: programProcessed.mergedFragments
    },
    interpolatedCharacters: rebuilt.reduce(
      (total, segment) => total + Number(segment.alignmentQuality?.interpolatedCharacterCount || 0),
      0
    ),
    bodyPreserved: rebuilt.every((segment) => segment.alignmentQuality?.bodyPreserved !== false),
    timingRepair: {
      anomalyCount: rebuilt.reduce((total, segment) => total + Number(segment.alignmentQuality?.timingAnomalyCount || 0), 0),
      repairedCount: rebuilt.reduce((total, segment) => total + Number(segment.alignmentQuality?.repairedTimingCount || 0), 0),
      unrepairedCount: rebuilt.reduce((total, segment) => total + Number(segment.alignmentQuality?.unrepairedTimingCount || 0), 0),
      averageSpeechCoverageRatio: round(rebuilt.reduce((total, segment) => total + Number(segment.alignmentQuality?.speechCoverageRatio || 0), 0) / Math.max(1, rebuilt.length))
    },
    targetChecks: {
      thenEffectAssignedToSpeakerC: normalizeString(after.filter((turn) => turn.label === "说话人 C").map((turn) => turn.text).join("")).includes("然后呢就是从效果上来看"),
      crossChunkSamePhraseContinuous: normalizedOutput.includes("那个是一样的"),
      previousMeetingPhraseContinuous: normalizedOutput.includes("上次上次") && !outputText.includes("上。次")
    },
    unknownFragments: {
      underOrEqualTwoCharacters: shortUnknown.length,
      maximumConsecutiveSingleCharacter: maxConsecutiveSingleUnknown(after)
    },
    mediaPreview: {
      participantCountForScoring: 3,
      candidateCount: buildMediaCandidates({ diarization: job.diarization || {}, participantCount: 3 }).length
    },
    savedPunctuationRequests: Number(job.punctuationProcessing?.requests || 0),
    elapsedMs: round(performance.now() - startedAt)
  }, null, 2)}\n`);
}

async function readOriginalTranscripts(job) {
  const paths = Array.isArray(job.continuousAsr?.rawResponses) ? job.continuousAsr.rawResponses : [];
  return Promise.all(paths.map(async (rawPath) => {
    try {
      const raw = JSON.parse(await fs.readFile(rawPath, "utf8"));
      return String(raw?.text || raw?.transcription || raw?.rawText || "").trim();
    } catch {
      return "";
    }
  }));
}

function summarize(turns) {
  const overlapSeconds = turns.reduce((total, turn) => {
    if (Array.isArray(turn.overlapRanges) && turn.overlapRanges.length) {
      return total + turn.overlapRanges.reduce(
        (rangeTotal, range) => rangeTotal + Math.max(0, Number(range.end || 0) - Number(range.start || 0)),
        0
      );
    }
    return total + (turn.overlap ? Math.max(0, Number(turn.end || 0) - Number(turn.start || 0)) : 0);
  }, 0);
  return {
    turns: turns.length,
    overlapTurns: turns.filter((turn) => turn.overlap).length,
    overlapSeconds: round(overlapSeconds),
    underHalfSecond: turns.filter((turn) => Number(turn.end || 0) - Number(turn.start || 0) < 0.5).length,
    stabilizedTurns: turns.filter((turn) => turn.speakerStabilized).length,
    blankTurns: turns.filter((turn) => !String(turn.text || "").trim()).length
  };
}

function normalizeText(turns) {
  return normalizeString(turns.map((turn) => String(turn.text || "")).join(""));
}

function normalizeString(value) {
  return String(value || "").replace(/[\s\p{P}\p{S}]+/gu, "");
}

function lexicalLength(value) {
  return [...normalizeString(value)].length;
}

function maxConsecutiveSingleUnknown(turns) {
  let maximum = 0;
  let current = 0;
  for (const turn of turns) {
    if (!turn.speaker && lexicalLength(turn.text) === 1) {
      current += 1;
      maximum = Math.max(maximum, current);
    } else {
      current = 0;
    }
  }
  return maximum;
}

function round(value) {
  return Math.round(Number(value || 0) * 1000) / 1000;
}

function parseArgs(values) {
  const output = {};
  for (let index = 0; index < values.length; index += 1) {
    if (!values[index].startsWith("--")) continue;
    output[values[index].slice(2)] = values[index + 1];
    index += 1;
  }
  return output;
}
