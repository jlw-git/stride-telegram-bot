#!/usr/bin/env node
// Verification harness for the tool-calling refactor (Plan 036 — agentic F1).
//
// Proves that extractFromToolCalls produces the SAME shape weekCard.extract
// does, so every downstream branch in app.js behaves identically on both paths.
// Also checks tool-schema well-formedness, parser robustness, and that the
// tool-mode prompt preamble is injected only when toolMode is on.
//
// All checks are in-memory or use the filesystem storage backend with a tmp
// chat ID. No network, no live LLM — safe to run anytime. (A live tool-capable
// model is exercised separately, before flipping COACH_TOOLCALLS=on.)
//
// Usage:  node scripts/verify-toolcalls.mjs
// Exits non-zero if any assertion fails.

import { COACH_TOOLS, extractFromToolCalls } from "../coachTools.js";
import { extract } from "../weekCard.js";
import { buildSystemPrompt } from "../prompts.js";
import { setStorage } from "../storage.js";
import { fsStorage } from "../fsStorage.js";
import { ensureChat } from "../chatStore.js";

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

// Build an assistant message carrying tool_calls, as the SDK returns them.
function msg(content, calls) {
  return {
    content,
    tool_calls: calls.map(([name, args]) => ({
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    })),
  };
}

// ---- Tool schema well-formedness -----------------------------------------
console.log("\nCOACH_TOOLS — schema shape:");
check("five tools defined", COACH_TOOLS.length, 5);
check(
  "tool names match the marker surface",
  COACH_TOOLS.map((t) => t.function.name).sort(),
  ["completeOnboarding", "offerChoices", "scheduleActivity", "setProfileField", "setTtmStage"],
);
check(
  "every tool is a well-formed function tool",
  COACH_TOOLS.every(
    (t) =>
      t.type === "function" &&
      typeof t.function.name === "string" &&
      t.function.parameters?.type === "object" &&
      Array.isArray(t.function.parameters.required),
  ),
  true,
);

// ---- Parity: tool calls vs equivalent markers ----------------------------
// For each tool, the field extractFromToolCalls sets must equal the field
// weekCard.extract sets from the equivalent marker text.
console.log("\nextractFromToolCalls — parity with marker extraction:");

const name1 = extractFromToolCalls(msg("Nice to meet you!", [["setProfileField", { field: "name", value: "Wei" }]]));
check("setProfileField(name) → onboardName", name1.onboardName, "Wei");
check("…matches ONBOARD_NAME marker", name1.onboardName, extract("Nice to meet you!\nONBOARD_NAME: Wei").onboardName);
check("…content becomes cleaned", name1.cleaned, "Nice to meet you!");

const loc1 = extractFromToolCalls(msg("Got it.", [["setProfileField", { field: "location", value: "Tampines" }]]));
check("setProfileField(location) → onboardLocation", loc1.onboardLocation, "Tampines");
check("…matches ONBOARD_LOCATION marker", loc1.onboardLocation, extract("Got it.\nONBOARD_LOCATION: Tampines").onboardLocation);

const mot1 = extractFromToolCalls(msg("Lovely.", [["setProfileField", { field: "motivation", value: "Better sleep" }]]));
check("setProfileField(motivation) → onboardMotivation", mot1.onboardMotivation, "Better sleep");
check("…matches ONBOARD_MOTIVATION marker", mot1.onboardMotivation, extract("Lovely.\nONBOARD_MOTIVATION: Better sleep").onboardMotivation);

const onb1 = extractFromToolCalls(msg("All set 🌿", [["completeOnboarding", { name: "Wei", location: "Tampines", interests: ["Walking"] }]]));
check("completeOnboarding → onboard", onb1.onboard, { name: "Wei", location: "Tampines", interests: ["Walking"] });
check(
  "…matches ONBOARD_COMPLETE marker",
  onb1.onboard,
  extract('All set 🌿\nONBOARD_COMPLETE: {"name":"Wei","location":"Tampines","interests":["Walking"]}').onboard,
);

const cardArgs = {
  activity: "15-min evening walk",
  duration: "15 minutes",
  day: "Wednesday",
  time: "7:30pm",
  location: "Tampines Eco Green",
  benefit: "Better sleep tonight",
};
const card1 = extractFromToolCalls(msg("Here's your week 🌿", [["scheduleActivity", cardArgs]]));
check("scheduleActivity → card", card1.card, cardArgs);
check(
  "…matches ```json Week Card marker",
  card1.card,
  extract("Here's your week 🌿\n```json\n" + JSON.stringify(cardArgs) + "\n```").card,
);

const ttm1 = extractFromToolCalls(msg("That's a real first step.", [["setTtmStage", { stage: "Contemplation" }]]));
check("setTtmStage → ttmStage", ttm1.ttmStage, "Contemplation");
check("…matches [TTM:] marker", ttm1.ttmStage, extract("That's a real first step.\n[TTM: Contemplation]").ttmStage);

const btn1 = extractFromToolCalls(msg("A couple of options 🌿", [["offerChoices", { choices: ["15-min walk", "20-min yoga"] }]]));
check("offerChoices → buttons", btn1.buttons, ["15-min walk", "20-min yoga"]);
check("…matches [BTN:] markers", btn1.buttons, extract("A couple of options 🌿\n[BTN: 15-min walk]\n[BTN: 20-min yoga]").buttons);

// ---- Multiple tools in one turn ------------------------------------------
console.log("\nextractFromToolCalls — multiple calls in one turn:");
const multi = extractFromToolCalls(
  msg("Which neighbourhood?", [
    ["setProfileField", { field: "name", value: "Sam" }],
    ["offerChoices", { choices: ["Tampines", "Clementi"] }],
  ]),
);
check("name captured alongside buttons", multi.onboardName, "Sam");
check("buttons captured alongside name", multi.buttons, ["Tampines", "Clementi"]);

// ---- Robustness ----------------------------------------------------------
console.log("\nextractFromToolCalls — robustness:");

const malformed = extractFromToolCalls({
  content: "hi",
  tool_calls: [{ type: "function", function: { name: "setProfileField", arguments: "{not json" } }],
});
check("malformed args are skipped, not thrown", malformed.onboardName, null);
check("…content still preserved", malformed.cleaned, "hi");

const unknown = extractFromToolCalls(msg("hello", [["someFutureTool", { x: 1 }]]));
check("unknown tool ignored", unknown, { card: null, onboard: null, onboardName: null, onboardLocation: null, onboardMotivation: null, buttons: [], ttmStage: null, cleaned: "hello" });

const longLabel = "a".repeat(40);
const trunc = extractFromToolCalls(msg("", [["offerChoices", { choices: [longLabel] }]]));
check("over-long button label truncated to 30 chars", trunc.buttons[0].length, 30);
check("…with ellipsis", trunc.buttons[0].endsWith("…"), true);

const empty = extractFromToolCalls({ content: "", tool_calls: [] });
check("no tool calls → all-null shape, empty cleaned", empty, { card: null, onboard: null, onboardName: null, onboardLocation: null, onboardMotivation: null, buttons: [], ttmStage: null, cleaned: "" });

// ---- Prompt preamble injection -------------------------------------------
console.log("\nbuildSystemPrompt — tool-mode preamble:");
const TMP_CHAT = `verify-tc-${Date.now()}`;
try {
  await ensureChat(TMP_CHAT);
  const withTools = await buildSystemPrompt(TMP_CHAT, { toolMode: true });
  const withoutTools = await buildSystemPrompt(TMP_CHAT);
  check("toolMode on → preamble present", withTools.includes("TOOL-CALLING MODE"), true);
  check("toolMode off (default) → preamble absent", withoutTools.includes("TOOL-CALLING MODE"), false);
} finally {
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
