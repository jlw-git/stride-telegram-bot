#!/usr/bin/env node
// Dev CLI for the conversation eval agent (Plan 043 — F6b). Grades a transcript
// against the behavioural rubric and prints a scorecard.
//
// Usage:
//   node scripts/eval-conversations.mjs --file transcript.md
//   node scripts/eval-conversations.mjs --chat <chatId>
//   node scripts/eval-conversations.mjs --chat <chatId> --judge   (adds LLM pass)

import "dotenv/config";
import { readFile } from "node:fs/promises";
import { setStorage } from "../storage.js";
import { fsStorage } from "../fsStorage.js";
import { readMemory } from "../chatStore.js";
import { gradeTranscript, judgeTranscript } from "../evalRubric.js";

setStorage(fsStorage);

const argv = process.argv.slice(2);
const fileIdx = argv.indexOf("--file");
const chatIdx = argv.indexOf("--chat");
const judge = argv.includes("--judge");

let transcript = "";
if (fileIdx !== -1 && argv[fileIdx + 1]) {
  transcript = await readFile(argv[fileIdx + 1], "utf8");
} else if (chatIdx !== -1 && argv[chatIdx + 1]) {
  transcript = await readMemory(argv[chatIdx + 1]);
} else {
  console.error("Usage: node scripts/eval-conversations.mjs (--file <path> | --chat <chatId>) [--judge]");
  process.exit(1);
}

const result = gradeTranscript(transcript);
process.exitCode = result.passed ? 0 : 1;
console.log(`# Rubric score: ${result.score}/${result.maxScore}\n`);
for (const c of result.checks) {
  console.log(`  ${c.pass ? "✓" : "✗"} ${c.name} — ${c.detail}`);
}

if (judge) {
  const { OPENROUTER_API_KEY, OPENROUTER_MODEL } = process.env;
  if (!OPENROUTER_API_KEY) {
    console.log("\n(--judge skipped: OPENROUTER_API_KEY not set)");
  } else {
    const { default: OpenAI } = await import("openai");
    const llm = new OpenAI({ apiKey: OPENROUTER_API_KEY, baseURL: "https://openrouter.ai/api/v1" });
    const model = OPENROUTER_MODEL || "nvidia/nemotron-3-nano-30b-a3b:free";
    const verdict = await judgeTranscript(llm, model, transcript);
    console.log(`\n## LLM judge\n  score: ${verdict.score}\n  notes: ${verdict.notes}`);
  }
}
