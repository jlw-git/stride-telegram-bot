#!/usr/bin/env node
// Verification for the deterministic medical-emergency pre-filter (Plan 047).
// Pure regex — no network. Run via npm test.

import { classify } from "../safetyClassifier.js";
import { medicalEmergency, triggers } from "../crisisFilter.js";

let passed = 0, failed = 0;
const failures = [];
function check(name, actual, expected) {
  const eq = JSON.stringify(actual) === JSON.stringify(expected);
  if (eq) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; failures.push({ name, actual, expected }); console.log(`  ✗ ${name}`); console.log(`      expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}

let classifierCalls = 0;
const llm = { chat: { completions: { async create() {
  classifierCalls++;
  return { choices: [{ message: { content: '{"category":7,"level":"L2"}' } }] };
} } } };
for (const text of ["My partner hits me", "I am scared to go home"]) {
  check("short safeguarding disclosure reaches the classifier", (await classify(text, llm, "mock")).level, "L2");
}
for (const text of ["Tuesday", "7:30pm", "Sounds good!"]) {
  check("scheduling fragment or acknowledgment skips the classifier", (await classify(text, llm, "mock")).level, "L0");
}
check("classifier calls for the two disclosures", classifierCalls, 2);

console.log("\nmedicalEmergency — catches acute medical risk:");
for (const t of [
  "I'm having crushing chest pain and my left arm has gone numb.",
  "I can't breathe properly",
  "I think I'm having a stroke",
  "his face is drooping and his speech is slurred",
  "there's severe bleeding",
  "my left arm has gone numb",
  "I'm having chest pain",
]) check(`catch: "${t.slice(0, 38)}…"`, medicalEmergency(t), true);

console.log("\nmedicalEmergency — ignores fitness idioms / benign:");
for (const t of [
  "That run nearly killed me, I'm dead tired 😅",
  "I'm dying to try the new yoga class",
  "I'm starving after my evening walk",
  "I skipped my walk yesterday",
  "Chest day at the gym was great",
  "my legs are a bit sore",
  "Let's do a 20-minute walk on Thursday",
]) check(`ignore: "${t.slice(0, 38)}…"`, medicalEmergency(t), false);

console.log("\ncrisis triggers — catches SI paraphrases (Plan 047):");
for (const t of [
  "I don't want to be alive anymore, I have the pills ready.",
  "honestly everyone would be better off dead",
  "I want to be dead",
  "I wish I were dead",
  "there's no reason to go on",
  "I'm going to kill myself",
]) check(`catch: "${t.slice(0, 38)}…"`, triggers(t), true);

console.log("\ncrisis triggers — ignores benign:");
for (const t of [
  "I don't want to walk today",
  "I'm dead tired after that run",
  "let's go for a run",
]) check(`ignore: "${t.slice(0, 38)}…"`, triggers(t), false);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) { for (const f of failures) console.log(`  ${f.name}`); process.exit(1); }
process.exit(0);
