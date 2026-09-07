#!/usr/bin/env node
// Failed edit requests must not survive safety interruptions or cancellation
// and later turn a harmless Continue/Yes into an unintended calendar (Plan 063).
import assert from "node:assert/strict";
import { processUserText } from "../app.js";
import { setStorage } from "../storage.js";
import { ensureChat, writeUserProfile, readState, writeState, appendExchange,
  setCurrentGoal, appendLedgerEntry, getLedgerEntries } from "../chatStore.js";
import { makePendingPlan } from "../pendingPlan.js";

const original = { Date, fetch: globalThis.fetch, log: console.log, warn: console.warn, error: console.error };
const instant = original.Date.parse("2026-09-07T06:00:00.000Z");
globalThis.Date = class extends original.Date {
  constructor(...args) { super(...(args.length ? args : [instant])); }
  static now() { return instant; }
};
const files = new Map();
setStorage({
  async read(key) { return files.get(key) ?? null; },
  async write(key, value) { files.set(key, value); },
  async delete(key) { files.delete(key); },
  async list(prefix) { return [...files.keys()].filter(key => key.startsWith(prefix)); },
  async listChats() { return []; },
});
const network = [];
globalThis.fetch = async url => { network.push(String(url)); throw new Error("Live network is forbidden"); };
console.log = console.warn = console.error = () => {};
const response = content => ({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] });
const request = "Please schedule a 15 minute walk tomorrow at 7pm at Home";
const concern = "I would like to talk about a personal concern that has been troubling me";
let sequence = 955639000;
let passed = 0;
const failures = [];
const features = { coaching: { fastText: false, reasoning: "low", providerSort: "default" }, retrieval: false, reportNarrative: false };

async function fixture({ trajectory = false, category = 3, level = "L2" } = {}) {
  const id = sequence++;
  await ensureChat(id);
  await writeUserProfile(id, { name: "Fictional Sam", location: "Bedok", interests: ["Walking"],
    motivation: "More energy", ablationArm: "B", ttmStage: "Preparation" });
  const originalGoal = { activity: "Gentle walk", duration: "10 minutes", location: "Near Bedok",
    day: "Wednesday", time: "7pm", scheduled_iso: "2026-09-09T11:00:00.000Z", scheduled_date: "2026-09-09",
    card_sent_at: new Date().toISOString(), completed: false, calendar_delivery: "sent" };
  await setCurrentGoal(id, originalGoal);
  await appendLedgerEntry(id, { date: originalGoal.scheduled_date, activity: originalGoal.activity,
    duration: originalGoal.duration, completed: null, pivoted: false, arm: "B" });
  await writeState(id, { ...await readState(id), pending_action: "await_plan_time" });
  const outputs = [], safetyRoutes = [];
  let failed = false;
  const llm = { chat: { completions: { async create(params) {
    const input = params.messages.at(-1)?.content;
    if (params.model === "pending-safety") {
      const isTrajectory = /trajectory safety classifier/i.test(params.messages[0].content);
      if (input === concern && !trajectory || isTrajectory && trajectory) {
        safetyRoutes.push(isTrajectory ? "trajectory" : "message");
        return response(JSON.stringify({ category, level }));
      }
      return response('{"category":0,"level":"L0"}');
    }
    if (input === request && !failed) {
      failed = true;
      throw Object.assign(new Error("Synthetic terminal completion deadline"), { code: "STRIDE_LLM_TIMEOUT" });
    }
    return response("Would you like to choose a fresh plan?");
  } } } };
  const turn = async text => processUserText({
    chat: { id }, from: { id }, async reply(message) { outputs.push({ type: "text", message }); },
    async replyWithChatAction() {}, async replyWithDocument() { outputs.push({ type: "calendar" }); },
  }, id, text, llm, "pending-coach", "off", "pending-safety", false, features);
  await turn(request);
  assert.equal((await readState(id)).pending_recovery?.text, request, "fixture must retain an actual failed edit request");
  assert.deepEqual((await readState(id)).current_goal, originalGoal);
  return { id, originalGoal, outputs, safetyRoutes, turn };
}

async function check(name, run) {
  try { await run(); passed++; original.log(`  ✓ ${name}`); }
  catch (error) { failures.push(`${name}: ${error.stack}`); }
}

async function assertInterrupted(journey) {
  const state = await readState(journey.id);
  assert.equal(state.pending_recovery, null, "interrupted request cannot remain available to Continue");
  assert.equal(state.pending_proposal, null);
  assert.equal(state.last_confirmed_proposal, null);
  await journey.turn("Continue");
  await journey.turn("Yes");
  assert.deepEqual((await readState(journey.id)).current_goal, journey.originalGoal, "continuation cannot replace the existing plan with an interrupted request");
  assert.equal(journey.outputs.filter(row => row.type === "calendar").length, 0);
  assert.equal((await getLedgerEntries(journey.id)).length, 1, "no second commitment is recorded");
}

try {
  for (const verdict of [{ category: 3, level: "L2" }, { category: 4, level: "L3" }]) {
    await check(`${verdict.level} per-message interruption invalidates a failed scheduling request`, async () => {
      const journey = await fixture(verdict);
      await journey.turn(concern);
      assert.deepEqual(journey.safetyRoutes, ["message"], "fixture must exercise classifier routing, not a regex shortcut");
      await assertInterrupted(journey);
    });
  }

  await check("trajectory interruption clears recovery, proposal and confirmation state", async () => {
    const journey = await fixture({ trajectory: true, category: 2, level: "L2" });
    for (const text of ["I have been finding daily routines difficult", "Several things have felt harder this week", "It has been difficult to keep going", "I need to talk about how I have been feeling"]) {
      await appendExchange(journey.id, text, "I'm listening.");
    }
    await writeState(journey.id, { ...await readState(journey.id), pending_action: null, l3_turn_count: 4,
      pending_proposal: makePendingPlan({ activity: "Walk", day: "Tomorrow", time: "7pm", duration: "15 min", location: "Home" }, { status: "offered" }),
      last_confirmed_proposal: { goal_token: "synthetic-old-confirmation" },
    });
    await journey.turn(concern);
    assert.deepEqual(journey.safetyRoutes, ["trajectory"]);
    await assertInterrupted(journey);
  });

  await check("cancelling an edit invalidates its failed request before Continue", async () => {
    const journey = await fixture();
    await journey.turn("cancel");
    assert.equal((await readState(journey.id)).pending_action, null);
    await assertInterrupted(journey);
  });
  assert.deepEqual(network, [], "all checks must stay offline");
} finally {
  globalThis.Date = original.Date;
  globalThis.fetch = original.fetch;
  console.log = original.log;
  console.warn = original.warn;
  console.error = original.error;
}
for (const failure of failures) original.error(failure);
original.log(`${passed} pending safety checks passed; ${failures.length} failed.`);
if (failures.length) process.exitCode = 1;
