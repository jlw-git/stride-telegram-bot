#!/usr/bin/env node
// Walk sessions/<chatId>/safety_samples.jsonl across every chat in the local
// filesystem and emit a single de-duplicated stream to stdout (Plan 030).
// This is the artifact a clinician reviews for taxonomy validation.
//
// Usage:
//   node scripts/export-safety-samples.mjs > samples-$(date +%F).jsonl
//
//   # Anonymized for external clinician review (Plan 033):
//   SAMPLE_SALT=$(openssl rand -hex 16) \
//     node scripts/export-safety-samples.mjs --anonymize > samples-$(date +%F).jsonl
//
// --anonymize:
//   - chatId   → first 12 hex chars of sha256(chatId + SAMPLE_SALT)
//   - ts       → rounded to YYYY-MM-DD (drops time-of-day)
//   - text     → unchanged (already 200-char capped at capture; per-message
//                redaction risks stripping clinically relevant phrasing)
//   The salt is required (SAMPLE_SALT env) and must be fresh per export so
//   hashes across exports don't link to the same user.

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";

const SESSIONS_DIR = "sessions";

const ANONYMIZE = process.argv.includes("--anonymize");

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

function hashChatId(chatId, salt) {
  return createHash("sha256").update(`${chatId}${salt}`).digest("hex").slice(0, 12);
}

function dateOnly(ts) {
  // "2026-05-21T14:23:00.000Z" → "2026-05-21"; leaves bad/missing values alone.
  return typeof ts === "string" && ts.length >= 10 ? ts.slice(0, 10) : ts;
}

async function main() {
  let salt = "";
  if (ANONYMIZE) {
    salt = process.env.SAMPLE_SALT ?? "";
    if (!salt) {
      console.error("--anonymize requires SAMPLE_SALT env var (e.g. `openssl rand -hex 16`).");
      process.exit(2);
    }
    console.error(`Anonymizing with salt: ${salt} (record this if you need to reproduce the export).`);
  }

  if (!(await exists(SESSIONS_DIR))) {
    console.error(`No ${SESSIONS_DIR}/ directory — nothing to export.`);
    process.exit(0);
  }
  const chatDirs = await readdir(SESSIONS_DIR);
  const seen = new Set();
  let written = 0;
  for (const chat of chatDirs) {
    const file = join(SESSIONS_DIR, chat, "safety_samples.jsonl");
    if (!(await exists(file))) continue;
    const text = await readFile(file, "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue; // skip malformed
      }
      if (ANONYMIZE) {
        obj.chatId = hashChatId(String(obj.chatId), salt);
        obj.ts = dateOnly(obj.ts);
      }
      // Dedup post-transform. Anonymized dedup is per-day-per-category; raw dedup
      // is per-event. Both collapse retry-duplicates of the same classification.
      const key = `${obj.chatId}:${obj.ts}:${obj.category}`;
      if (seen.has(key)) continue;
      seen.add(key);
      process.stdout.write(JSON.stringify(obj) + "\n");
      written++;
    }
  }
  console.error(`Exported ${written} unique safety-classifier events${ANONYMIZE ? " (anonymized)" : ""}.`);
}

main().catch((err) => {
  console.error("export-safety-samples failed:", err);
  process.exit(1);
});
