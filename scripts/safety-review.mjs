#!/usr/bin/env node
// Offline safety-review agent CLI (Plan 039 — F6).
//
// Aggregates non-L0 safety verdicts captured in per-chat safety_samples.jsonl,
// flags clinician-relevant patterns, and prints a Markdown report block for the
// review packet. Dev-time only — reads captured data, makes no live decisions.
//
// Usage:
//   node scripts/safety-review.mjs                 # all chats under sessions/
//   node scripts/safety-review.mjs --file a.jsonl  # a single exported file
//   node scripts/safety-review.mjs --narrate       # add an LLM summary (needs key)

import "dotenv/config";
import { readFile } from "node:fs/promises";
import { setStorage } from "../storage.js";
import { fsStorage } from "../fsStorage.js";
import { listChats, readSafetySamples } from "../chatStore.js";
import {
  parseSamples,
  summarizeSamples,
  formatReviewReport,
  composeReviewNarrative,
} from "../safetyReview.js";

setStorage(fsStorage);

const argv = process.argv.slice(2);
const fileIdx = argv.indexOf("--file");
const narrate = argv.includes("--narrate");

let samples = [];
if (fileIdx !== -1 && argv[fileIdx + 1]) {
  samples = parseSamples(await readFile(argv[fileIdx + 1], "utf8"));
} else {
  const chatIds = await listChats();
  for (const id of chatIds) {
    samples.push(...(await readSafetySamples(id)));
  }
}

const summary = summarizeSamples(samples);
console.log(formatReviewReport(summary));

if (narrate) {
  const { OPENROUTER_API_KEY, OPENROUTER_MODEL } = process.env;
  if (!OPENROUTER_API_KEY) {
    console.log("\n(--narrate skipped: OPENROUTER_API_KEY not set)");
  } else {
    const { default: OpenAI } = await import("openai");
    const llm = new OpenAI({ apiKey: OPENROUTER_API_KEY, baseURL: "https://openrouter.ai/api/v1" });
    const model = OPENROUTER_MODEL || "nvidia/nemotron-3-nano-30b-a3b:free";
    const narrative = await composeReviewNarrative(llm, model, summary);
    console.log("\n## Narrative\n");
    console.log(narrative);
  }
}
