#!/usr/bin/env node
// Verification harness for the long-term memory agent (Plan 040 — F4).
// Pure parse/merge, USER.md Notes round-trip, and consolidateMemory end-to-end
// on the filesystem backend with a mock LLM. No network.
//
// Usage:  node scripts/verify-memory-agent.mjs

import { parseFactsResponse, mergeFacts, consolidateMemory } from "../memoryAgent.js";
import { setStorage } from "../storage.js";
import { fsStorage } from "../fsStorage.js";
import { ensureChat, appendExchange, readNotes, writeNotes } from "../chatStore.js";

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

// ---- parseFactsResponse ---------------------------------------------------
console.log("\nparseFactsResponse:");
check(
  "JSON array parsed verbatim (numbers not mangled)",
  parseFactsResponse('["prefers Eco Green", "10k runner", "evenings only"]'),
  ["prefers Eco Green", "10k runner", "evenings only"],
);
check(
  "bullet list parsed, markers stripped",
  parseFactsResponse("- prefers Eco Green\n- evenings only\n* swims on Sundays"),
  ["prefers Eco Green", "evenings only", "swims on Sundays"],
);
check(
  "numbered list parsed",
  parseFactsResponse("1. prefers Eco Green\n2. evenings only"),
  ["prefers Eco Green", "evenings only"],
);
check("empty array → []", parseFactsResponse("[]"), []);
check("prose with embedded JSON array is preferred", parseFactsResponse('Here you go: ["a", "b"]'), ["a", "b"]);
check("case-insensitive dedupe", parseFactsResponse('["Walk", "walk", "Yoga"]'), ["Walk", "Yoga"]);
check("caps at 6 facts", parseFactsResponse('["a","b","c","d","e","f","g","h"]').length, 6);

// ---- mergeFacts -----------------------------------------------------------
console.log("\nmergeFacts:");
check(
  "union, case-insensitive dedupe, order preserved",
  mergeFacts(["prefers Eco Green", "evenings only"], ["EVENINGS ONLY", "motivated by sleep"]),
  ["prefers Eco Green", "evenings only", "motivated by sleep"],
);
check(
  "over cap → newest kept",
  mergeFacts(["a", "b", "c"], ["d", "e"], 3),
  ["c", "d", "e"],
);
check("empties ignored", mergeFacts(["a", "", "  "], [null, "b"]), ["a", "b"]);

// ---- Notes round-trip -----------------------------------------------------
console.log("\nreadNotes / writeNotes round-trip:");
const TMP = `verify-mem-${Date.now()}`;
const mockLlm = (content, throws = false) => ({
  chat: { completions: { create: async () => {
    if (throws) throw new Error("boom");
    return { choices: [{ message: { content } }] };
  } } },
});

try {
  await ensureChat(TMP);
  check("fresh chat → no notes", await readNotes(TMP), []);
  await writeNotes(TMP, ["prefers Eco Green", "evenings only"]);
  check("notes written + read back", await readNotes(TMP), ["prefers Eco Green", "evenings only"]);

  // ---- consolidateMemory end-to-end --------------------------------------
  console.log("\nconsolidateMemory — end-to-end with mock LLM:");

  // Too little memory → skip.
  const skip = await consolidateMemory(TMP, mockLlm("[]"), "m", { minChars: 100000 });
  check("insufficient memory → skipped", skip.reason, "insufficient_memory");

  // Build up a conversation log, then consolidate with a mock distiller.
  for (let i = 0; i < 4; i++) {
    await appendExchange(TMP, `message ${i} about running near East Coast in the evenings`, `reply ${i}`);
  }
  const res = await consolidateMemory(
    TMP,
    mockLlm('["runs near East Coast", "prefers evenings"]'),
    "m",
    { minChars: 50 },
  );
  check("consolidated true", res.consolidated, true);
  const notesAfter = await readNotes(TMP);
  check("new fact merged into existing notes", notesAfter.includes("runs near East Coast"), true);
  check("existing notes preserved", notesAfter.includes("prefers Eco Green"), true);
  check("dedup: 'prefers evenings' distinct from 'evenings only' both kept", notesAfter.includes("prefers evenings"), true);

  // No new facts → not consolidated, notes unchanged.
  const before = await readNotes(TMP);
  const none = await consolidateMemory(TMP, mockLlm("[]"), "m", { minChars: 50 });
  check("no new facts → not consolidated", none.consolidated, false);
  check("notes unchanged when nothing new", await readNotes(TMP), before);

  // Absent model → distil returns [] → no_new_facts.
  const noModel = await consolidateMemory(TMP, mockLlm("x"), null, { minChars: 50 });
  check("absent model → no_new_facts", noModel.reason, "no_new_facts");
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
