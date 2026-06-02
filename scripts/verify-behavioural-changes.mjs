#!/usr/bin/env node
// Verification harness for the behavioural-science refinements:
//   - TTM regression (decideRegression) + Precontemplation bug fixes
//   - ttmDelta directional helper
//   - parseConfidence helper
//   - weekCard.extract handles Precontemplation + ONBOARD_MOTIVATION markers
//   - readUserProfile / writeMotivation on legacy USER.md (no Motivation line)
//
// All checks are in-memory or use the filesystem storage backend with a
// tmp chat ID. No network calls, no LLM. Safe to run anytime.
//
// Usage:  node scripts/verify-behavioural-changes.mjs
// Exits non-zero if any assertion fails.

import { decideRegression } from "../chatStore.js";
import { ttmDelta, parseConfidence } from "../app.js";
import { extract } from "../weekCard.js";
import { setStorage } from "../storage.js";
import { fsStorage } from "../fsStorage.js";
import { safetyResponse, SAFETY_FALLBACK_COPY } from "../safetyClassifier.js";

// Initialize the storage backend so chatStore I/O works in this script.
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

// ---- ttmDelta -------------------------------------------------------------
console.log("\nttmDelta — directional stage helper:");
check("Unknown → Precontemplation = +1", ttmDelta("Unknown", "Precontemplation"), 1);
check("Precontemplation → Contemplation = +1", ttmDelta("Precontemplation", "Contemplation"), 1);
check("Contemplation → Action = +2", ttmDelta("Contemplation", "Action"), 2);
check("Maintenance → Action = -1", ttmDelta("Maintenance", "Action"), -1);
check("Action → Action = 0", ttmDelta("Action", "Action"), 0);
check("Maintenance → Precontemplation = -4", ttmDelta("Maintenance", "Precontemplation"), -4);

// ---- decideRegression (pure) ---------------------------------------------
// Entries arrive most-recent-first (matches getLedgerEntries shape).
console.log("\ndecideRegression — ledger-driven regression rule:");

check(
  "Maintenance + 2 consecutive non-pivoted false → Action",
  decideRegression("Maintenance", [
    { completed: false, pivoted: false, date: "2026-05-20" },
    { completed: false, pivoted: false, date: "2026-05-13" },
  ]),
  "Action",
);

check(
  "Maintenance + only 1 false (1 entry) → null",
  decideRegression("Maintenance", [
    { completed: false, pivoted: false, date: "2026-05-20" },
  ]),
  null,
);

check(
  "Maintenance + 1 false + 1 true → null",
  decideRegression("Maintenance", [
    { completed: false, pivoted: false, date: "2026-05-20" },
    { completed: true, pivoted: false, date: "2026-05-13" },
  ]),
  null,
);

check(
  "Action + 2 consecutive false → Preparation",
  decideRegression("Action", [
    { completed: false, pivoted: false, date: "2026-05-20" },
    { completed: false, pivoted: false, date: "2026-05-13" },
  ]),
  "Preparation",
);

check(
  "Preparation + 2 consecutive false → null (floor)",
  decideRegression("Preparation", [
    { completed: false, pivoted: false, date: "2026-05-20" },
    { completed: false, pivoted: false, date: "2026-05-13" },
  ]),
  null,
);

check(
  "Contemplation + 2 consecutive false → null (no regression below Action)",
  decideRegression("Contemplation", [
    { completed: false, pivoted: false, date: "2026-05-20" },
    { completed: false, pivoted: false, date: "2026-05-13" },
  ]),
  null,
);

check(
  "Unknown + 2 consecutive false → null",
  decideRegression("Unknown", [
    { completed: false, pivoted: false, date: "2026-05-20" },
    { completed: false, pivoted: false, date: "2026-05-13" },
  ]),
  null,
);

check(
  "Maintenance + 2 false but most-recent is pivoted → null (pivots excluded)",
  decideRegression("Maintenance", [
    { completed: false, pivoted: true,  date: "2026-05-20" },
    { completed: false, pivoted: false, date: "2026-05-13" },
    { completed: false, pivoted: false, date: "2026-05-06" },
  ]),
  "Action", // two NON-pivoted falses in the filtered list
);

check(
  "Maintenance + pivot false + then 1 non-pivoted false → null",
  decideRegression("Maintenance", [
    { completed: false, pivoted: true,  date: "2026-05-20" },
    { completed: false, pivoted: false, date: "2026-05-13" },
  ]),
  null,
);

check(
  "Maintenance + null entries interleaved with 2 falses → Action",
  decideRegression("Maintenance", [
    { completed: null,  pivoted: false, date: "2026-05-22" },
    { completed: false, pivoted: false, date: "2026-05-20" },
    { completed: null,  pivoted: false, date: "2026-05-15" },
    { completed: false, pivoted: false, date: "2026-05-13" },
  ]),
  "Action",
);

check(
  "Maintenance + empty ledger → null",
  decideRegression("Maintenance", []),
  null,
);

// ---- parseConfidence -----------------------------------------------------
console.log("\nparseConfidence — ruler input parsing:");
check("'7' → 7", parseConfidence("7"), 7);
check("'10' → 10", parseConfidence("10"), 10);
check("'0' → null (out of 1–10)", parseConfidence("0"), null);
check("'  3  ' → 3 (trim)", parseConfidence("  3  "), 3);
check("'Not so sure' → 3", parseConfidence("Not so sure"), 3);
check("'iffy' → 3 (legacy term still recognized)", parseConfidence("iffy"), 3);
check("'pretty sure' → 6", parseConfidence("pretty sure"), 6);
check("'feeling good' → 9", parseConfidence("feeling good"), 9);
check("'definitely' → 9", parseConfidence("definitely"), 9);
check("'yes' → null", parseConfidence("yes"), null);
check("'' → null", parseConfidence(""), null);
check("'hello, how are you?' → null", parseConfidence("hello, how are you?"), null);

// ---- weekCard.extract — Precontemplation + ONBOARD_MOTIVATION markers ---
console.log("\nweekCard.extract — markers:");

const reply1 = `Got it, Wei — I'll keep that in mind 🌿
ONBOARD_MOTIVATION: Better sleep
ONBOARD_COMPLETE: {"name":"Wei","location":"Tampines","interests":["Walking"]}
Here are a few easy ways to move this week:

[BTN: 15-min evening walk]
[BTN: 20-min yoga at home]

Or tell me something else.`;

const r1 = extract(reply1);
check("ONBOARD_MOTIVATION captured", r1.onboardMotivation, "Better sleep");
check("ONBOARD_COMPLETE captured", r1.onboard, { name: "Wei", location: "Tampines", interests: ["Walking"] });
check("ONBOARD_MOTIVATION stripped from visible text", r1.cleaned.includes("ONBOARD_MOTIVATION"), false);
check("ONBOARD_COMPLETE stripped from visible text", r1.cleaned.includes("ONBOARD_COMPLETE"), false);
check("Buttons still extracted", r1.buttons.length, 2);

const reply2 = `Sounds like you're just starting to think about it — that's a real first step.
[TTM: Precontemplation]
What would make moving feel more do-able for you?`;

const r2 = extract(reply2);
check("TTM: Precontemplation captured (previously rejected by regex)", r2.ttmStage, "Precontemplation");
check("TTM marker stripped from visible text", r2.cleaned.includes("[TTM:"), false);

// ---- Migration test for writeMotivation (legacy USER.md) -----------------
// This exercises the storage backend. Uses fsStorage with a tmp chat id and
// cleans up after.
console.log("\nwriteMotivation — migration path for legacy USER.md:");

const { storage } = await import("../storage.js");
const { writeMotivation, readUserProfile } = await import("../chatStore.js");

const TMP_CHAT = `verify-tmp-${Date.now()}`;
const userKey = `${TMP_CHAT}/USER.md`;

// Simulate a legacy USER.md with no Motivation line.
const LEGACY_USER_MD = `# USER.md

## Profile
- Name: Wei
- Location: Tampines
- Interests: Walking, Yoga
- TTM Stage: Action
- Ablation Arm: A

## Notes
(none)
`;

try {
  await storage().write(userKey, LEGACY_USER_MD);
  await writeMotivation(TMP_CHAT, "Better sleep");
  const updated = await storage().read(userKey);
  check(
    "Legacy USER.md got Motivation line inserted after Interests",
    /- Interests: Walking, Yoga\n- Motivation: Better sleep/.test(updated),
    true,
  );
  const profile = await readUserProfile(TMP_CHAT);
  check("Profile read returns motivation", profile.motivation, "Better sleep");
  check("Profile read still returns name", profile.name, "Wei");
  check("Profile read still returns TTM Stage", profile.ttmStage, "Action");

  // Now overwrite the value (replace path).
  await writeMotivation(TMP_CHAT, "More energy");
  const profile2 = await readUserProfile(TMP_CHAT);
  check("Motivation updated to new value", profile2.motivation, "More energy");
  const final = await storage().read(userKey);
  check(
    "Only one Motivation line after update (no duplicates)",
    (final.match(/- Motivation:/g) || []).length,
    1,
  );
// ---- Plan 035: safety taxonomy / copy-map coverage ----------------------
console.log("\nsafetyResponse — copy-map coverage (Plan 035):");
for (const cat of [1, 2, 3, 4, 5, 6, 7]) {
  check(`category ${cat} has SAFETY_COPY entry`, typeof safetyResponse(cat), "string");
}
check(
  "SAFETY_FALLBACK_COPY is defined and non-empty",
  typeof SAFETY_FALLBACK_COPY === "string" && SAFETY_FALLBACK_COPY.length > 0,
  true,
);
check("safetyResponse(999) returns null (unknown category)", safetyResponse(999), null);

} finally {
  // Cleanup tmp chat dir — remove the file AND its parent dir.
  try { await storage().delete(userKey); } catch { /* ignore */ }
  try {
    const { rm } = await import("node:fs/promises");
    const { join, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const here = dirname(fileURLToPath(import.meta.url));
    await rm(join(here, "..", "sessions", TMP_CHAT), { recursive: true, force: true });
  } catch { /* ignore */ }
}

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
