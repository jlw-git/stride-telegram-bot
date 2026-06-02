#!/usr/bin/env node
// Verification harness for the narrative GP report agent (Plan 041 — F5).
// Pure stats + fallback, and compose/maybe with a mock LLM. No network.
//
// Usage:  node scripts/verify-report-narrative.mjs

import {
  computeReportStats,
  fallbackNarrative,
  composeReportNarrative,
  maybeReportNarrative,
} from "../reportNarrative.js";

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

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(1_700_000_000_000);
const dateAgo = (days) => new Date(NOW.getTime() - days * DAY).toISOString().slice(0, 10);

// ---- computeReportStats ---------------------------------------------------
console.log("\ncomputeReportStats:");
const entries = [
  { date: dateAgo(2), activity: "15-min walk", completed: true, pivoted: false },
  { date: dateAgo(9), activity: "20-min run", completed: false, pivoted: false },
  { date: dateAgo(10), activity: "10-min walk", completed: true, pivoted: true },
  { date: dateAgo(16), activity: "yoga", completed: null, pivoted: false },
];
const stats = computeReportStats(entries, NOW);
check("goalsSet counts all", stats.goalsSet, 4);
check("completed counts true", stats.completed, 2);
check("decided excludes null", stats.decided, 3);
check("completionRate = 2/3 → 67", stats.completionRate, 67);
check("pivots counted", stats.pivots, 1);
check("streak = 2 weeks (this week + last)", stats.streak, 2);
check("no entries → completionRate null", computeReportStats([], NOW).completionRate, null);

// ---- fallbackNarrative ----------------------------------------------------
console.log("\nfallbackNarrative:");
check(
  "no goals → 'has not set' sentence",
  fallbackNarrative({ goalsSet: 0 }, { name: "Wei" }).includes("has not set any movement goals"),
  true,
);
const fb = fallbackNarrative(stats, { name: "Wei" });
check("includes goal + completion count", fb.includes("4 movement goals and completed 2"), true);
check("includes completion %", fb.includes("67%"), true);
check("includes streak sentence", fb.includes("2-week streak"), true);
check("includes pivot note", fb.includes("adjusted"), true);
check("uses patient name", fb.includes("Wei"), true);

// ---- composeReportNarrative + maybeReportNarrative ------------------------
console.log("\ncomposeReportNarrative / maybeReportNarrative — LLM or fallback:");
const mockLlm = (content, throws = false) => ({
  chat: { completions: { create: async () => {
    if (throws) throw new Error("boom");
    return { choices: [{ message: { content } }] };
  } } },
});

check(
  "valid LLM narrative used",
  await composeReportNarrative(mockLlm("Patient is active."), "m", { stats, profile: { name: "Wei" } }, "FB"),
  "Patient is active.",
);
check("empty → fallback", await composeReportNarrative(mockLlm(""), "m", { stats, profile: {} }, "FB"), "FB");
check("throw → fallback", await composeReportNarrative(mockLlm("", true), "m", { stats, profile: {} }, "FB"), "FB");
check("no model → fallback", await composeReportNarrative(mockLlm("x"), null, { stats, profile: {} }, "FB"), "FB");

check("maybeReportNarrative off → null", await maybeReportNarrative(mockLlm("x"), "m", { name: "Wei" }, entries, false), null);
check(
  "maybeReportNarrative on → string",
  typeof (await maybeReportNarrative(mockLlm("Summary."), "m", { name: "Wei" }, entries, true)),
  "string",
);
check(
  "maybeReportNarrative on + no model → deterministic fallback string",
  (await maybeReportNarrative(mockLlm("x"), null, { name: "Wei" }, entries, true)).includes("Wei"),
  true,
);

// ---- Summary -------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("\nFailures:");
  for (const f of failures) console.log(`  ${f.name}: expected ${JSON.stringify(f.expected)}, got ${JSON.stringify(f.actual)}`);
  process.exit(1);
}
process.exit(0);
