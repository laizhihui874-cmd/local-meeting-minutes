#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { compareEvaluationRuns, evaluateTranscript } from "../src/evaluation.js";

const args = parseArgs(process.argv.slice(2));
if (!args.reference || (!args.candidate && !args.old?.length && !args.current?.length)) {
  console.error("用法：npm run eval:transcript -- --reference reference.json --candidate job.json [--label new-run-1] [--output result.json]");
  console.error("对比：npm run eval:transcript -- --reference reference.json --old old1.json,old2.json,old3.json --current new1.json,new2.json,new3.json");
  process.exitCode = 2;
} else {
  const reference = await readJson(args.reference);
  let result;
  if (args.old?.length || args.current?.length) {
    const oldRuns = await evaluateMany(reference, args.old || [], "old");
    const currentRuns = await evaluateMany(reference, args.current || [], "current");
    result = { sampleId: reference.sampleId || reference.id || "sample", runs: { old: oldRuns, current: currentRuns }, comparison: compareEvaluationRuns({ oldRuns, newRuns: currentRuns }) };
  } else {
    result = evaluateTranscript({ reference, candidate: await readJson(args.candidate), label: args.label || path.basename(args.candidate) });
  }
  const output = `${JSON.stringify(result, null, 2)}\n`;
  if (args.output) await fs.writeFile(args.output, output, "utf8");
  process.stdout.write(output);
}

async function evaluateMany(reference, files, prefix) {
  return Promise.all(files.map(async (file, index) => evaluateTranscript({
    reference,
    candidate: await readJson(file),
    label: `${prefix}-run-${index + 1}`
  })));
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(path.resolve(file), "utf8"));
}

function parseArgs(values) {
  const output = {};
  for (let index = 0; index < values.length; index += 1) {
    const key = values[index];
    if (!key.startsWith("--")) continue;
    const value = values[index + 1];
    index += 1;
    const name = key.slice(2);
    output[name] = ["old", "current"].includes(name)
      ? String(value || "").split(",").map((item) => item.trim()).filter(Boolean)
      : value;
  }
  return output;
}
