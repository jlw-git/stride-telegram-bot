#!/usr/bin/env node
// Dev CLI for the memory agent (Plan 040 — F4). Distils one chat's conversation
// log into durable USER.md Notes on demand.
//
// Usage:
//   node scripts/memory-consolidate.mjs <chatId> [--min 200]
//
// Needs OPENROUTER_API_KEY; uses OPENROUTER_MODEL (or the free default).

import "dotenv/config";
import { setStorage } from "../storage.js";
import { fsStorage } from "../fsStorage.js";
import { readNotes } from "../chatStore.js";
import { consolidateMemory } from "../memoryAgent.js";

setStorage(fsStorage);

const argv = process.argv.slice(2);
const chatId = argv.find((a) => !a.startsWith("--"));
if (!chatId) {
  console.error("Usage: node scripts/memory-consolidate.mjs <chatId> [--min N]");
  process.exit(1);
}
const minIdx = argv.indexOf("--min");
const minChars = minIdx !== -1 ? Number(argv[minIdx + 1]) : 200;

const { OPENROUTER_API_KEY, OPENROUTER_MODEL } = process.env;
if (!OPENROUTER_API_KEY) {
  console.error("OPENROUTER_API_KEY missing — set it in .env");
  process.exit(1);
}

const { default: OpenAI } = await import("openai");
const llm = new OpenAI({ apiKey: OPENROUTER_API_KEY, baseURL: "https://openrouter.ai/api/v1" });
const model = OPENROUTER_MODEL || "nvidia/nemotron-3-nano-30b-a3b:free";

const result = await consolidateMemory(chatId, llm, model, { minChars });
console.log("Result:", JSON.stringify(result));
console.log("\nUSER.md Notes now:");
for (const note of await readNotes(chatId)) console.log(`  - ${note}`);
