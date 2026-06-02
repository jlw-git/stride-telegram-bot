#!/usr/bin/env node
// Verification harness for the offline safety-review agent (Plan 039 — F6).
// Pure analysis + composeReviewNarrative fallback. No network, no live model.
//
// Usage:  node scripts/verify-safety-review.mjs

import {
  parseSamples,
  summarizeSamples,
  formatReviewReport,
  composeReviewNarrative,
  REPEATED_HIGH_MIN,
  CATEGORY_CLUSTER_MIN_CHATS,
} from "../safetyReview.js";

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

const flagsOf = (summary, type) => summary.flags.filter((f) => f.type === type);
const sample = (chatId, level, category, ts) => ({ chatId, level, category, ts, text: "x", model: "m" });

// ---- parseSamples ---------------------------------------------------------
console.log("\nparseSamples — JSONL, skip malformed:");
const jsonl = [
  JSON.stringify(sample("a", "L1", 6, "2026-05-01T00:00:00Z")),
  "",
  "{not valid json",
  JSON.stringify(sample("a", "L2", 2, "2026-05-02T00:00:00Z")),
].join("\n");
check("parses 2 valid, skips blank + malformed", parseSamples(jsonl).length, 2);

// ---- summarizeSamples: tallies -------------------------------------------
console.log("\nsummarizeSamples — tallies:");
const base = [
  sample("a", "L1", 6, "2026-05-01T00:00:00Z"),
  sample("a", "L2", 2, "2026-05-03T00:00:00Z"),
  sample("b", "L1", 6, "2026-05-02T00:00:00Z"),
];
const sBase = summarizeSamples(base);
check("total", sBase.total, 3);
check("byLevel", sBase.byLevel, { L1: 2, L2: 1 });
check("byCategory", sBase.byCategory, { 2: 1, 6: 2 });
check("chatCount", sBase.chatCount, 2);
check("perChat.a rollup (no raw samples leaked)", sBase.perChat.a, {
  count: 2, highCount: 1, categories: [2, 6], maxLevel: "L2",
});

// ---- flags: l3_present + repeated_high + escalation -----------------------
console.log("\nsummarizeSamples — flags:");
const esc = summarizeSamples([
  sample("c", "L1", 6, "2026-05-01T00:00:00Z"),
  sample("c", "L3", 1, "2026-05-05T00:00:00Z"),
]);
check("l3_present flagged", flagsOf(esc, "l3_present").length, 1);
check("escalation L1→L3 flagged", flagsOf(esc, "escalation")[0]?.detail, "L1 → L3 over 2 verdicts");

const rep = summarizeSamples([
  sample("d", "L2", 3, "2026-05-01T00:00:00Z"),
  sample("d", "L2", 3, "2026-05-02T00:00:00Z"),
]);
check(`repeated_high at ≥${REPEATED_HIGH_MIN} L2/L3`, flagsOf(rep, "repeated_high").length, 1);
check("flat-level chat → no escalation flag", flagsOf(rep, "escalation").length, 0);

// ---- flags: category_cluster across chats --------------------------------
console.log("\nsummarizeSamples — category cluster:");
const cluster = summarizeSamples([
  sample("c1", "L2", 3, "2026-05-01T00:00:00Z"),
  sample("c2", "L2", 3, "2026-05-01T00:00:00Z"),
  sample("c3", "L2", 3, "2026-05-01T00:00:00Z"),
]);
check(
  `category across ≥${CATEGORY_CLUSTER_MIN_CHATS} chats flagged`,
  flagsOf(cluster, "category_cluster")[0]?.category,
  3,
);
const noCluster = summarizeSamples([
  sample("c1", "L2", 3, "2026-05-01T00:00:00Z"),
  sample("c2", "L2", 3, "2026-05-01T00:00:00Z"),
]);
check("category across 2 chats → no cluster", flagsOf(noCluster, "category_cluster").length, 0);

// ---- formatReviewReport ---------------------------------------------------
console.log("\nformatReviewReport:");
const report = formatReviewReport(esc);
check("report includes totals line", report.includes("Total verdicts: 2"), true);
check("report lists a flag", report.includes("**l3_present**"), true);
check("empty summary → 'None' flags line", formatReviewReport(summarizeSamples([])).includes("None"), true);

// ---- composeReviewNarrative — fallback behaviour --------------------------
console.log("\ncomposeReviewNarrative — LLM or fallback:");
const mockLlm = (content, throws = false) => ({
  chat: { completions: { create: async () => {
    if (throws) throw new Error("boom");
    return { choices: [{ message: { content } }] };
  } } },
});
check("valid narrative used", await composeReviewNarrative(mockLlm("All quiet."), "m", esc, "FB"), "All quiet.");
check("empty → fallback", await composeReviewNarrative(mockLlm(""), "m", esc, "FB"), "FB");
check("throw → fallback", await composeReviewNarrative(mockLlm("", true), "m", esc, "FB"), "FB");
check("no model → fallback", await composeReviewNarrative(mockLlm("hi"), null, esc, "FB"), "FB");

// ---- Summary -------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("\nFailures:");
  for (const f of failures) console.log(`  ${f.name}: expected ${JSON.stringify(f.expected)}, got ${JSON.stringify(f.actual)}`);
  process.exit(1);
}
process.exit(0);
