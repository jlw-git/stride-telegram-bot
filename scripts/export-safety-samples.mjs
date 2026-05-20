#!/usr/bin/env node
// Walk sessions/<chatId>/safety_samples.jsonl across every chat in the local
// filesystem and emit a single de-duplicated stream to stdout (Plan 030).
// This is the artifact a clinician reviews for taxonomy validation.
//
// Usage:
//   node scripts/export-safety-samples.mjs > samples-$(date +%F).jsonl

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

const SESSIONS_DIR = "sessions";

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  if (!(await exists(SESSIONS_DIR))) {
    console.error(`No ${SESSIONS_DIR}/ directory — nothing to export.`);
    process.exit(0);
  }
  const chatDirs = await readdir(SESSIONS_DIR);
  const seen = new Set();
  for (const chat of chatDirs) {
    const file = join(SESSIONS_DIR, chat, "safety_samples.jsonl");
    if (!(await exists(file))) continue;
    const text = await readFile(file, "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      // Dedup by (chatId, ts) — same event written twice (e.g. retry) collapses.
      let key;
      try {
        const obj = JSON.parse(line);
        key = `${obj.chatId}:${obj.ts}`;
      } catch {
        continue; // skip malformed
      }
      if (seen.has(key)) continue;
      seen.add(key);
      process.stdout.write(line + "\n");
    }
  }
  console.error(`Exported ${seen.size} unique safety-classifier events.`);
}

main().catch((err) => {
  console.error("export-safety-samples failed:", err);
  process.exit(1);
});
