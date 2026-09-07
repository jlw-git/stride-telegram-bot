#!/usr/bin/env node
// No network or production data: exercise real chat handling and persistence.
import assert from "node:assert/strict";
import { processUserText } from "../app.js";
import { timePressureReply } from "../coachFallback.js";
import { canTryFastText, coachingConfigFromEnv } from "../coachConfig.js";
import { setStorage } from "../storage.js";
import { ensureChat, writeUserProfile, writeMotivation, readState, writeState,
  appendExchange, readMemoryForPrompt, readUserProfile, writeAblationArm } from "../chatStore.js";

const db = new Map();
setStorage({
  async read(key) { return db.get(key) ?? null; },
  async write(key, value) { db.set(key, value); },
  async delete(key) { db.delete(key); },
  async list(prefix) { return [...db.keys()].filter(key => key.startsWith(prefix)); },
});
const profile = { name: "Test", location: "Bedok", interests: ["Walking"], motivation: "More energy" };
const busy = "Too busy today, i have something on at night today. Same tomorrow too. How to find time?";
const goal = { activity: "15-min walk", duration: "15 minutes", location: "Near Bedok", day: "Tuesday", time: "7:30pm",
  scheduled_iso: "2099-09-08T11:30:00.000Z", scheduled_date: "2099-09-08", card_sent_at: "2026-09-07T01:00:00.000Z", completed: false };
let checks = 0;
let sequence = 0;
const logs = [];
const originalLog = console.log;
const originalError = console.error, originalWarn = console.warn;
console.log = console.error = console.warn = line => { try { logs.push(JSON.parse(line)); } catch {} };
async function check(name, work) { await work(); checks++; }
async function fixture(extra = {}) {
  const id = `synthetic-continuation-${++sequence}`;
  await ensureChat(id);
  await writeUserProfile(id, profile);
  await writeMotivation(id, profile.motivation);
  await writeAblationArm(id, "A");
  const state = { ...await readState(id), ...extra };
  await writeState(id, state);
  return id;
}
async function turn(id, input, { coach, safety = '{"category":0,"level":"L0"}', trajectory, features } = {}) {
  const calls = [], sent = [];
  const llm = { chat: { completions: { async create(params) {
    calls.push(params);
    const isTrajectory = params.model === "safety" && calls.filter(call => call.model === "safety").length > 1;
    const content = params.model === "safety" ? (isTrajectory ? trajectory ?? safety : safety)
      : (typeof coach === "function" ? await coach(params) : coach ?? "What time would work for you?");
    return { choices: [{ finish_reason: "stop", message: { content } }] };
  } } } };
  const ctx = { chat: { id }, async reply(text, options) { sent.push({ text, options }); }, async replyWithChatAction() {} };
  await processUserText(ctx, id, input, llm, "coach", "off", "safety", false, features);
  return { calls, sent, memory: await readMemoryForPrompt(id), state: await readState(id) };
}

try {
  await check("fast conversation requires explicit deployment opt-in", () => {
    assert.equal(coachingConfigFromEnv({}).fastText, false);
    assert.equal(coachingConfigFromEnv({ COACH_FAST_TEXT: " on " }).fastText, true);
    assert.throws(() => coachingConfigFromEnv({ COACH_FAST_TEXT: "yes" }), /Invalid/);
  });
  await check("confirmation and edit turns use reasoning directly", () => {
    for (const text of ["Tuesday", "7:30pm", "Yes, please save it", "Can you change the plan?"]) assert.equal(canTryFastText(text), false);
    assert.equal(canTryFastText("Can we keep it that short?", { pending_action: "await_plan_time" }), false);
    assert.equal(canTryFastText("Can we keep it that short?", { coaching_paused: true }), false);
    assert.equal(canTryFastText("Five minutes at lunchtime sounds more manageable. Can we keep it that short?"), true);
  });
  const fastFeatures = { coaching: { fastText: true, reasoning: "low", providerSort: "latency" } };
  await check("ordinary follow-up uses fast model text with safety unchanged", async () => {
    const result = await turn(await fixture(), "Five minutes at lunchtime sounds more manageable. Can we keep it that short?", { features: fastFeatures, coach: params => {
      assert.deepEqual(params.reasoning, { effort: "none" });
      assert.equal(params.provider, undefined);
      return "Yes, a short version is fine. What day would work for you?";
    } });
    assert.equal(result.calls.length, 2);
    assert.deepEqual(result.calls[0].reasoning, { effort: "low" });
    assert.equal(result.calls[0].provider, undefined);
    assert.match(result.sent[0].text, /short version is fine/);
  });
  await check("fast model cannot create an unconfirmed calendar", async () => {
    let calls = 0;
    const id = await fixture();
    const result = await turn(id, "Can we keep it short?", { features: fastFeatures, coach: params => {
      if (++calls === 1) return 'Here is your plan.\n```json\n{"activity":"Walk","duration":"5 min","day":"Tuesday","time":"7pm","location":"Home"}\n```';
      assert.deepEqual(params.reasoning, { effort: "low" });
      assert.deepEqual(params.provider, { sort: "latency" });
      return "What day and time would work for you?";
    } });
    assert.equal(calls, 2);
    assert.equal(result.state.current_goal, null);
    assert.deepEqual(result.sent.map(reply => reply.text), ["What day and time would work for you?"]);
    assert.doesNotMatch(result.memory, /Here is your plan|7pm/);
  });
  await check("confirmation skips the fast attempt", async () => {
    const result = await turn(await fixture(), "Tuesday", { features: fastFeatures, coach: params => {
      assert.deepEqual(params.reasoning, { effort: "low" });
      return "What time on Tuesday would work?";
    } });
    assert.equal(result.calls.length, 1);
  });
  for (const current_goal of [null, goal]) {
    await check("busy help skips coaching and preserves the exact plan", async () => {
      const id = await fixture({ current_goal });
      const result = await turn(id, busy);
      assert.equal(result.calls.length, 1);
      assert.equal(result.calls[0].model, "safety");
      assert.equal(result.sent.length, 1);
      assert.ok(result.sent[0].text.split(/\s+/).length <= 80);
      assert.match(result.sent[0].text, /^If /);
      assert.match(result.sent[0].text, /And if /);
      assert.ok(result.memory.includes(busy));
      assert.ok(result.memory.replace(/\n> /g, "\n").includes(result.sent[0].text));
      assert.deepEqual(result.state.current_goal, current_goal);
      assert.equal(result.state.pending_action, null);
      assert.equal([...db.keys()].some(key => key.startsWith(`${id}/`) && key.includes("ledger")), false);
      if (current_goal) assert.ok(result.sent[0].options.reply_markup.inline_keyboard.flat().some(b => b.text === "Change time"));
    });
  }
  for (const text of [
    "I'm too busy after work most days. Can you help me find a quick lunchtime option?",
    "I'm busy tonight and tomorrow night. Could a short indoor activity still fit somewhere else in my day?",
  ]) await check("related time pressure gets a bounded conditional reply", () => {
    const reply = timePressureReply(text, profile, {});
    assert.ok(reply);
    assert.ok(reply.split(/\s+/).length <= 80);
    assert.doesNotMatch(reply, /7:30|tomorrow at|saved.*new plan/i);
  });
  for (const text of [
    "I'm busy. Can you help me find time on Tuesday at 7pm?",
    "I'm busy. I'll walk tomorrow at 8:30. Can you fit that in?",
    "I'm busy but don't want to plan. How to find time?",
    "I'm busy. How to find time with chest pain?",
    "I'm busy. Can you help me find a safe exercise after injury?",
    "I am busy today; how can I fit in exercise? No thanks, actually I would rather not plan now.",
    "I'm busy. How to find time? Please leave me alone for now.",
    "Work is too busy; how can I fit a walk in at noon?",
    "Work is too busy; how can I fit a walk in tomorrow morning?",
    "I'm busy. How can I fit walking in with my arthritis?",
    "I'm busy. How can I find time when I have a headache?",
    "Five minutes at lunchtime sounds more manageable. Can we keep it that short?",
  ]) await check("other intents retain normal contextual handling", () => assert.equal(timePressureReply(text, profile, {}), null));
  for (const state of [{ pending_action: "await_plan_time" }, { pending_action: "await_pivot_schedule" }, { coaching_paused: true }]) {
    await check("active flows and pause are not intercepted", () => assert.equal(timePressureReply(busy, profile, state), null));
  }
  await check("incomplete onboarding is not intercepted", () => assert.equal(timePressureReply(busy, { ...profile, motivation: "" }, {}), null));
  await check("completed goal does not advertise unavailable adjustment controls", () => {
    assert.doesNotMatch(timePressureReply(busy, profile, { current_goal: { ...goal, completed: true } }), /change its time below/);
  });
  await check("single-message safety response wins over fast coaching", async () => {
    const result = await turn(await fixture(), busy, { safety: '{"category":4,"level":"L3"}' });
    assert.equal(result.calls.length, 1);
    assert.doesNotMatch(result.sent[0].text, /small gap/);
    assert.match(result.memory, /SAFETY/);
  });
  await check("eligible trajectory review still runs before fast coaching", async () => {
    const id = await fixture({ l3_turn_count: 10 });
    for (let i = 0; i < 8; i++) await appendExchange(id, `Synthetic earlier concern ${i}`, "Tell me more.");
    const result = await turn(id, busy, { trajectory: '{"category":2,"level":"L3"}' });
    assert.equal(result.calls.length, 2);
    assert.ok(result.calls.every(call => call.model === "safety"));
    assert.match(result.memory, /SAFETY_L3_TRAJ/);
    assert.doesNotMatch(result.sent[0].text, /small gap/);
  });
  for (const empty of [false, true]) await check("model failure saves input and the actual continuation once", async () => {
    const id = await fixture({ current_goal: goal, pending_action: "await_plan_time" });
    const input = "Tuesday";
    const beforeProfile = await readUserProfile(id);
    const result = await turn(id, input, { coach: empty ? "ONBOARD_NAME: Untrusted" : () => {
      throw Object.assign(new Error("SENSITIVE_PROVIDER_BODY"), { status: 400, code: "bad_request" });
    } });
    assert.equal(result.sent.length, 1);
    assert.match(result.sent[0].text, /kept your message/);
    assert.match(result.sent[0].text, /continue/);
    assert.doesNotMatch(result.sent[0].text, /7:30|trying that again|rephras/i);
    assert.ok(result.memory.includes(input));
    assert.equal(result.memory.split(result.sent[0].text).length - 1, 1);
    assert.equal(result.state.pending_action, "await_plan_time");
    assert.deepEqual(result.state.current_goal, goal);
    assert.deepEqual(await readUserProfile(id), beforeProfile);
    assert.equal(result.calls.filter(call => call.model === "coach").length, empty ? 2 : 1);
    assert.equal(JSON.stringify(logs).includes("SENSITIVE_PROVIDER_BODY"), false);
    const followup = await turn(id, "continue", { coach: params => {
      assert.ok(params.messages[0].content.includes(input));
      return "What time on Tuesday would work?";
    } });
    assert.match(followup.sent[0].text, /What time on Tuesday/);
  });
} finally { console.log = originalLog; console.error = originalError; console.warn = originalWarn; }
console.log(`${checks} assertions passed`);
