#!/usr/bin/env node
// Verification harness for the proactive weekly planner (Plan 038 — F3).
//
// Pure decision/opening logic + composeNudge fallback behaviour with a mock LLM.
// No network, no live model — safe to run anytime.
//
// Usage:  node scripts/verify-weekly-planner.mjs

import { decideWeeklyNudge, chooseNudgeOpening, composeNudge, MAX_UNANSWERED, isPublicHoliday, getWeather } from "../weeklyPlanner.js";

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
const QUIET = 7 * DAY;
const COOLDOWN = 6 * DAY;
const iso = (msAgo) => new Date(NOW.getTime() - msAgo).toISOString();

// ---- decideWeeklyNudge ----------------------------------------------------
console.log("\ndecideWeeklyNudge — whether to send:");

check(
  "never messaged → never_engaged",
  decideWeeklyNudge({ state: { last_user_message_at: null }, now: NOW, quietMs: QUIET, cooldownMs: COOLDOWN }).reason,
  "never_engaged",
);
check(
  "active 2d ago → recently_active",
  decideWeeklyNudge({ state: { last_user_message_at: iso(2 * DAY) }, now: NOW, quietMs: QUIET, cooldownMs: COOLDOWN }).reason,
  "recently_active",
);
check(
  "quiet 10d but nudged 2d ago → cooldown",
  decideWeeklyNudge({
    state: { last_user_message_at: iso(10 * DAY), last_weekly_nudge_at: iso(2 * DAY) },
    now: NOW, quietMs: QUIET, cooldownMs: COOLDOWN,
  }).reason,
  "cooldown",
);
check(
  `quiet 30d, ${MAX_UNANSWERED} unanswered → fatigue_backoff`,
  decideWeeklyNudge({
    state: { last_user_message_at: iso(30 * DAY), weekly_nudge_unanswered: MAX_UNANSWERED },
    now: NOW, quietMs: QUIET, cooldownMs: COOLDOWN,
  }).reason,
  "fatigue_backoff",
);
check(
  "quiet 10d, no recent nudge, not fatigued → send (due)",
  decideWeeklyNudge({
    state: { last_user_message_at: iso(10 * DAY), last_weekly_nudge_at: iso(8 * DAY), weekly_nudge_unanswered: 1 },
    now: NOW, quietMs: QUIET, cooldownMs: COOLDOWN,
  }),
  { send: true, reason: "due" },
);

// ---- chooseNudgeOpening ---------------------------------------------------
console.log("\nchooseNudgeOpening — tone by history + stage:");
check(
  "Precontemplation → curiosity",
  chooseNudgeOpening({ profile: { ttmStage: "Precontemplation" }, summary: { streak: 5 } }).intent,
  "curiosity",
);
check(
  "streak ≥ 2 → celebrate_streak",
  chooseNudgeOpening({ profile: { ttmStage: "Action" }, summary: { streak: 3, gapDays: 2, completionRate: 1 } }).intent,
  "celebrate_streak",
);
check(
  "gap ≥ 21d → reinvite_after_gap",
  chooseNudgeOpening({ profile: { ttmStage: "Action" }, summary: { streak: 0, gapDays: 25, completionRate: null } }).intent,
  "reinvite_after_gap",
);
check(
  "completion < 50% → gentle_low_bar",
  chooseNudgeOpening({ profile: { ttmStage: "Preparation" }, summary: { streak: 0, gapDays: 3, completionRate: 0.3 } }).intent,
  "gentle_low_bar",
);
check(
  "no summary → default",
  chooseNudgeOpening({ profile: { ttmStage: "Action" }, summary: null }).intent,
  "default",
);
check(
  "celebrate message mentions the streak count",
  chooseNudgeOpening({ profile: {}, summary: { streak: 4, gapDays: 1, completionRate: 1 } }).message.includes("4 weeks"),
  true,
);

// ---- weather + public holiday (Plan 045) ----------------------------------
console.log("\nisPublicHoliday + weather:");
check("New Year is a holiday", isPublicHoliday(new Date("2026-01-01T09:00:00")), true);
check("a normal Monday is not", isPublicHoliday(new Date("2026-06-15T09:00:00")), false);
check(
  "holiday → decideWeeklyNudge skips (public_holiday)",
  decideWeeklyNudge({ state: { last_user_message_at: iso(30 * DAY) }, now: NOW, quietMs: QUIET, cooldownMs: COOLDOWN, holiday: true }).reason,
  "public_holiday",
);
check(
  "wet week → weather_indoor opening (when no stronger signal)",
  chooseNudgeOpening({ profile: { ttmStage: "Action" }, summary: { streak: 0, gapDays: 3, completionRate: 0.9 }, weather: { wet: true } }).intent,
  "weather_indoor",
);
check(
  "streak still beats weather",
  chooseNudgeOpening({ profile: { ttmStage: "Action" }, summary: { streak: 3, gapDays: 1, completionRate: 1 }, weather: { wet: true } }).intent,
  "celebrate_streak",
);
const wetFetch = async () => ({ json: async () => ({ items: [{ forecasts: [{ forecast: "Thundery Showers" }, { forecast: "Cloudy" }] }] }) });
const dryFetch = async () => ({ json: async () => ({ items: [{ forecasts: [{ forecast: "Partly Cloudy" }, { forecast: "Fair" }] }] }) });
check("getWeather parses rain → wet", (await getWeather(wetFetch)).wet, true);
check("getWeather parses dry → not wet", (await getWeather(dryFetch)).wet, false);
check("getWeather network error → null", await getWeather(async () => { throw new Error("x"); }), null);

// ---- composeNudge — LLM polish with safe fallback -------------------------
console.log("\ncomposeNudge — LLM opening or fallback:");
const FALLBACK = "FALLBACK_LINE";
const mockLlm = (content, throws = false) => ({
  chat: { completions: { create: async () => {
    if (throws) throw new Error("boom");
    return { choices: [{ message: { content } }] };
  } } },
});

check(
  "valid LLM line is used (trimmed)",
  await composeNudge(mockLlm("  Morning 🌿 ready for a gentle one this week?  "), "m", {}, FALLBACK),
  "Morning 🌿 ready for a gentle one this week?",
);
check("empty LLM reply → fallback", await composeNudge(mockLlm(""), "m", {}, FALLBACK), FALLBACK);
check("over-long LLM reply → fallback", await composeNudge(mockLlm("x".repeat(300)), "m", {}, FALLBACK), FALLBACK);
check("LLM throws → fallback", await composeNudge(mockLlm("", true), "m", {}, FALLBACK), FALLBACK);
check("no model → fallback (no call)", await composeNudge(mockLlm("hi"), null, {}, FALLBACK), FALLBACK);
check("model 'off' → fallback", await composeNudge(mockLlm("hi"), "off", {}, FALLBACK), FALLBACK);

// ---- Summary -------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("\nFailures:");
  for (const f of failures) console.log(`  ${f.name}: expected ${JSON.stringify(f.expected)}, got ${JSON.stringify(f.actual)}`);
  process.exit(1);
}
process.exit(0);
