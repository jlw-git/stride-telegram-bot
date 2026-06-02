#!/usr/bin/env node
// Verification harness for memory retrieval (Plan 042 — F4b).
// Pure retrieval functions + a storage-backed end-to-end through buildSystemPrompt
// (storage.list → readArchives → prompt injection). No network.
//
// Usage:  node scripts/verify-memory-retrieval.mjs

import { tokenize, splitExchanges, scoreExchange, retrieveRelevant, formatRetrievalBlock } from "../memoryRetrieval.js";
import { setStorage, storage } from "../storage.js";
import { fsStorage } from "../fsStorage.js";
import { ensureChat, readArchives } from "../chatStore.js";
import { buildSystemPrompt } from "../prompts.js";

setStorage(fsStorage);

let passed = 0;
let failed = 0;
const failures = [];

function check(name, actual, expected) {
  const eq = JSON.stringify(actual) === JSON.stringify(expected);
  if (eq) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    failures.push({ name, actual, expected });
    console.log(`  ✗ ${name}`);
    console.log(`      expected: ${JSON.stringify(expected)}`);
    console.log(`      actual:   ${JSON.stringify(actual)}`);
  }
}

// ---- tokenize -------------------------------------------------------------
console.log("\ntokenize:");
check("stopwords + short words removed, lowercased", [...tokenize("I am Running to the Park")].sort(), ["park", "running"]);
check("empty → empty set", [...tokenize("")], []);

// ---- splitExchanges -------------------------------------------------------
console.log("\nsplitExchanges:");
const archive = `<!-- started: 2026-05-01 -->

# MEMORY.md — conversation log for 2026-05-01

## 2026-05-01 18:00
**User:** I love running at East Coast Park in the evenings

**Stride:** East Coast Park is lovely — shall we plan an evening session?

## 2026-05-01 19:00
**User:** maybe Thursday

**Stride:** Thursday it is.`;
check("two exchange blocks", splitExchanges(archive).length, 2);

// ---- scoreExchange --------------------------------------------------------
console.log("\nscoreExchange:");
check("overlap counted", scoreExchange(tokenize("east coast run"), "evening at East Coast"), 2);
check("no overlap → 0", scoreExchange(tokenize("swimming pool"), "evening at East Coast"), 0);

// ---- retrieveRelevant -----------------------------------------------------
console.log("\nretrieveRelevant:");
const archives = [{ date: "2026-05-01", text: archive }];
const hits = retrieveRelevant("remind me about East Coast evenings", archives);
check("relevant exchange retrieved", hits.length >= 1, true);
check("top hit is the East Coast block", hits[0].text.includes("East Coast Park"), true);
check("no-overlap query → none", retrieveRelevant("swimming pool lessons", archives), []);
check("empty query → none", retrieveRelevant("", archives), []);
check("respects topK", retrieveRelevant("east coast thursday evening it is", archives, { topK: 1, minScore: 1 }).length, 1);

// ---- formatRetrievalBlock -------------------------------------------------
console.log("\nformatRetrievalBlock:");
check("empty → ''", formatRetrievalBlock([]), "");
const block = formatRetrievalBlock(hits);
check("block has header", block.includes("Relevant past moments"), true);

// ---- end-to-end: storage.list → readArchives → buildSystemPrompt ----------
console.log("\nend-to-end through buildSystemPrompt:");
const TMP = `verify-ret-${Date.now()}`;
try {
  await ensureChat(TMP);
  await storage().write(`${TMP}/memory/2026-05-01.md`, archive);

  const arcs = await readArchives(TMP);
  check("readArchives finds the archive (storage.list works)", arcs.length, 1);
  check("archive date parsed", arcs[0].date, "2026-05-01");

  const withRet = await buildSystemPrompt(TMP, { retrieval: true, userText: "back to East Coast for an evening run?" });
  check("retrieval on + matching userText → block injected", withRet.includes("Relevant past moments"), true);

  const offRet = await buildSystemPrompt(TMP, { retrieval: false, userText: "back to East Coast?" });
  check("retrieval off → no block", offRet.includes("Relevant past moments"), false);

  const noQuery = await buildSystemPrompt(TMP, { retrieval: true, userText: "" });
  check("retrieval on but empty userText → no block", noQuery.includes("Relevant past moments"), false);

  const noMatch = await buildSystemPrompt(TMP, { retrieval: true, userText: "swimming pool lessons please" });
  check("retrieval on but no overlap → no block", noMatch.includes("Relevant past moments"), false);
} finally {
  try {
    const { rm } = await import("node:fs/promises");
    const { join, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const here = dirname(fileURLToPath(import.meta.url));
    await rm(join(here, "..", "sessions", TMP), { recursive: true, force: true });
  } catch { /* ignore */ }
}

// ---- Summary -------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("\nFailures:");
  for (const f of failures) console.log(`  ${f.name}: expected ${JSON.stringify(f.expected)}, got ${JSON.stringify(f.actual)}`);
  process.exit(1);
}
process.exit(0);
