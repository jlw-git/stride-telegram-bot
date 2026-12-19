#!/usr/bin/env node
// Verification harness for the agentic event scout (Plan 037 — F2).
//
// Exercises the pure pipeline stages (parse → filter → dedupe → score → rank →
// format) plus a mock-LLM findEvents round-trip. No network, no live model —
// safe to run anytime. (The live web-search model is picked separately via
// scripts/verify-event-scout.mjs.)
//
// Usage:  node scripts/verify-event-scout-ranking.mjs

import {
  parseLlmEvents,
  filterValid,
  dedupeCandidates,
  timeToMinutes,
  scoreCandidate,
  rankCandidates,
  formatEvent,
  findEvents,
  verifyUrlsLive,
} from "../eventScout.js";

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
const NOW = 1_700_000_000_000; // fixed clock for deterministic tests
const CUT = NOW + 60 * DAY;

// ---- parseLlmEvents -------------------------------------------------------
console.log("\nparseLlmEvents — emoji format → structured candidates:");
const SAMPLE = `🧘 Sunrise Yoga at the Park
📅 2026-06-07 07:30
📍 Bishan Park
🔗 https://onepa.gov.sg/yoga

🧘 Community Yoga Flow
📅 2026-06-08 09:00
📍 Tampines Hub
🔗 https://myactivesg.com/yoga`;
const parsed = parseLlmEvents(SAMPLE);
check("two events parsed", parsed.length, 2);
check("Singapore start time is independent of the host", parsed[0].dateMs, Date.parse("2026-06-06T23:30:00Z"));
const localStart = Date.parse("2026-06-07T07:30:00+08:00");
check("already started today is excluded", filterValid(parsed, localStart + 1, localStart + 2 * DAY).map(c => c.name), ["Community Yoga Flow"]);
for (const date of ["Sat 19 Dec 2026, 8:30 AM to 10:30 AM", "2026-02-30 08:30", "Date TBC"]) {
  check("ambiguous or invalid one-off start is excluded: " + date, parseLlmEvents(SAMPLE.replace("2026-06-07 07:30", date)).length, 1);
}
check("first name stripped of leading emoji", parsed[0].name, "Sunrise Yoga at the Park");
check("first url captured", parsed[0].url, "https://onepa.gov.sg/yoga");
check("first location captured", parsed[0].location, "Bishan Park");
check("leading emoji captured", parsed[0].emoji, "🧘");
check("NO_EVENTS → empty", parseLlmEvents("NO_EVENTS"), []);
check("garbage (no url) → empty", parseLlmEvents("just some prose with no markers"), []);

// ---- filterValid ----------------------------------------------------------
console.log("\nfilterValid — window + well-formedness:");
const raw = [
  { source: "race", name: "Past Race", url: "https://a", dateMs: NOW - DAY },
  { source: "race", name: "Far Race", url: "https://b", dateMs: NOW + 90 * DAY },
  { source: "race", name: "Soon Race", url: "https://c", dateMs: NOW + 5 * DAY },
  { source: "llm", name: "No URL", url: "", dateMs: null },
  { source: "llm", name: "Bad URL", url: "ftp://x", dateMs: null },
  { source: "club", name: "Club", url: "https://d", dateMs: null },
];
check(
  "drops past / far / urlless / non-http; keeps in-window + undated",
  filterValid(raw, NOW, CUT).map((c) => c.name),
  ["Soon Race", "Club"],
);

// ---- dedupeCandidates -----------------------------------------------------
console.log("\ndedupeCandidates — by normalised name, first wins:");
const dup = dedupeCandidates([
  { source: "race", name: "Run Club", url: "https://a" },
  { source: "llm", name: "run club!", url: "https://b" },
  { source: "club", name: "Walk Crew", url: "https://c" },
]);
check("collapses name-equal across sources", dup.length, 2);
check("first occurrence kept", dup[0].source, "race");

// ---- timeToMinutes --------------------------------------------------------
console.log("\ntimeToMinutes:");
check("'7:30pm' → 1170", timeToMinutes("7:30pm"), 19 * 60 + 30);
check("'6:30am' → 390", timeToMinutes("6:30am"), 6 * 60 + 30);
check("'12am' → 0", timeToMinutes("12am"), 0);
check("'noon' → null", timeToMinutes("noon"), null);

// ---- scoreCandidate -------------------------------------------------------
console.log("\nscoreCandidate — fit signals:");
const ctx = { location: "City", nowMs: NOW, goalMinutes: timeToMinutes("6:30am") };
const raceFit = { source: "race", location: "City", timeText: "Sat 6:30am", dateMs: NOW + 3 * DAY };
check("race + area + time + soon = 165", scoreCandidate(raceFit, ctx), 100 + 30 + 20 + 15);
check("club base alone = 70", scoreCandidate({ source: "club", location: "X" }, {}), 70);
check("llm base alone = 60", scoreCandidate({ source: "llm", location: "X" }, {}), 60);

// ---- TTM-aware scoring (Plan 044) -----------------------------------------
console.log("\nscoreCandidate — TTM fit:");
const race = { source: "race", location: "", timeText: "", dateMs: null };
const club = { source: "club", location: "", timeText: "", dateMs: null };
check("early stage: club scored above race", scoreCandidate(club, { ttmStage: "Contemplation" }) > scoreCandidate(race, { ttmStage: "Contemplation" }), true);
check("low confidence behaves like early stage (club > race)", scoreCandidate(club, { confidence: 3 }) > scoreCandidate(race, { confidence: 3 }), true);
check("action stage: race gets a boost over base", scoreCandidate(race, { ttmStage: "Action" }), 110);
check("no stage: race base unchanged", scoreCandidate(race, {}), 100);

// ---- verifyUrlsLive (Plan 044) --------------------------------------------
console.log("\nverifyUrlsLive — drop dead links:");
const cand = (url) => ({ source: "llm", name: "E", url, location: "X", dateStr: "soon", emoji: "🏃" });
const mockFetch = async (url) => ({ status: url.includes("dead") ? 404 : 200 });
const filtered = await verifyUrlsLive([cand("https://live.test"), cand("https://dead.test"), cand("https://ok.test")], mockFetch);
check("404 dropped, 200s kept", filtered.map((c) => c.url), ["https://live.test", "https://ok.test"]);
const throwFetch = async () => { throw new Error("network"); };
check("network error → candidate kept (best-effort)", (await verifyUrlsLive([cand("https://x.test")], throwFetch)).length, 1);
check("410 also dropped", (await verifyUrlsLive([cand("https://gone.test")], async () => ({ status: 410 }))).length, 0);

// ---- rankCandidates -------------------------------------------------------
console.log("\nrankCandidates — ordering + tiebreak:");
const ordered = rankCandidates(
  [
    { source: "llm", name: "LLM Hit", location: "Marina", dateMs: null },
    { source: "club", name: "City Club", location: "City", timeText: "Saturdays, 6:30am", dateMs: null },
    { source: "race", name: "City Race", location: "City", timeText: "6:30am", dateMs: NOW + 3 * DAY },
  ],
  ctx,
);
check("race > club > llm by fit", ordered.map((c) => c.name), ["City Race", "City Club", "LLM Hit"]);

const tie = rankCandidates(
  [
    { source: "race", name: "Later", location: "", dateMs: NOW + 10 * DAY },
    { source: "race", name: "Sooner", location: "", dateMs: NOW + 3 * DAY },
  ],
  { nowMs: NOW },
);
check("equal score → earliest date first", tie.map((c) => c.name), ["Sooner", "Later"]);

// ---- formatEvent ----------------------------------------------------------
console.log("\nformatEvent:");
const formatted = formatEvent({ source: "club", emoji: "🚶", name: "Walk Crew", dateStr: "Saturdays 7am", location: "ECP", url: "https://w" });
check("compact three-line HTML with a labelled link", formatted, '<b>Walk Crew</b>\nSaturdays 7am · ECP\n<a href="https://w/">Club website</a> · Check current details before going.');
check("under 400 chars", formatted.length < 400, true);
check("no per-line emoji or visible raw URL", /📅|🔗|🚶/.test(formatted) || formatted.replace(/<[^>]*>/g, "").includes("https://"), false);
const escaped = formatEvent({ name: '<b>Yoga</b> & Friends', dateStr: 'Sunday <morning>', location: 'A & B', url: 'https://example.test/?a=1&b=2' });
check("untrusted name, schedule and location stay plain text", escaped.includes('&lt;b&gt;Yoga&lt;/b&gt; &amp; Friends') && escaped.includes('&lt;morning&gt;') && escaped.includes('A &amp; B'), true);
check("href attributes escape ampersands", escaped.includes('href="https://example.test/?a=1&amp;b=2"'), true);
check("unknown dates and places are explicit", formatEvent({ name: "Yoga", url: "https://example.test" }).includes("Date to be confirmed · Location to be confirmed"), true);
check("invalid link is rejected", formatEvent({ name: "Yoga", url: "javascript:alert(1)" }), "");
check("oversized candidate is rejected without truncation", formatEvent({ name: "Yoga ".repeat(100), url: "https://example.test" }), "");
check("oversized URL cannot evade the message-size guard", formatEvent({ name: "Yoga", url: `https://example.test/?q=${"x".repeat(5000)}` }), "");

// ---- findEvents — orchestration (mock LLM, no network) --------------------
console.log("\nfindEvents — end-to-end with a mock scout:");
const mockLlm = (content) => ({
  chat: { completions: { create: async () => ({ choices: [{ message: { content } }] }) } },
});

// Non-running activity → cache empty → LLM path → ranked best returned.
const yoga = await findEvents("yoga", "Tampines", mockLlm(SAMPLE.replace("2026-06-08 09:00", "Sundays")), "mock-model", { time: "7pm" });
check("yoga returns a formatted event", typeof yoga === "string" && yoga.includes('>Source</a>'), true);

// NO_EVENTS → null.
const none = await findEvents("yoga", "Tampines", mockLlm("NO_EVENTS"), "mock-model");
check("NO_EVENTS → null", none, null);

// Walking → cache (clubs) path, no LLM, no storage → returns a club suggestion.
const walk = await findEvents("evening walk", "Bukit Timah", null, "off", { time: "7am" });
check("walking returns a club (cache path, no model)", typeof walk === "string" && walk.includes('>Club website</a>'), true);
const overlongFirst = `🧘 ${"Yoga ".repeat(100)}\n📅 Every Sunday morning\n📍 Tampines\n🔗 https://example.test/long\n\n🧘 Yoga Circle\n📅 Every Sunday morning\n📍 Tampines\n🔗 https://example.test/short`;
check("oversized top result does not hide a valid second match", (await findEvents("yoga", "Tampines", mockLlm(overlongFirst), "mock-model"))?.startsWith("<b>Yoga Circle</b>"), true);

// ---- Summary -------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("\nFailures:");
  for (const f of failures) {
    console.log(`  ${f.name}: expected ${JSON.stringify(f.expected)}, got ${JSON.stringify(f.actual)}`);
  }
  process.exit(1);
}
process.exit(0);
