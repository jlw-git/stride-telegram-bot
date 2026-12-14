#!/usr/bin/env node
// Synthetic Telegram handler checks. All chat persistence stays in this Map;
// the coaching/safety client is a stub and unexpected network access fails.
import assert from "node:assert/strict";
import { registerHandlers, processUserText } from "../app.js";
import { goalToken } from "../planPresentation.js";
import { setStorage } from "../storage.js";
import {
  ensureChat, readState, writeState, setCurrentGoal, appendLedgerEntry,
  getLedgerEntries, writeUserProfile, readUserProfile,
} from "../chatStore.js";

const files = new Map();
const writes = new Map();
setStorage({
  async read(key) { return files.get(key) ?? null; },
  async write(key, value) { files.set(key, value); writes.set(key, (writes.get(key) || 0) + 1); },
  async delete(key) { files.delete(key); },
  async list(prefix) { return [...files.keys()].filter((key) => key.startsWith(prefix)); },
  async listChats() { return [...new Set([...files.keys()].map((key) => key.split("/")[0]))]; },
});

const llmCalls = [];
const DEFAULT_COACH_REPLY = "What time on Thursday would fit your walk?";
let coachReply = DEFAULT_COACH_REPLY;
const llm = { chat: { completions: { async create(params) {
  llmCalls.push(params);
  const checkin = params.messages?.[0]?.content?.startsWith("You are classifying a reply to a wellness check-in");
  const content = params.model === "mock-safety"
    ? (checkin ? '{"completed":null}' : '{"category":0,"level":"L0"}')
    : coachReply;
  return { choices: [{ message: { content }, finish_reason: "stop" }] };
} } } };
const commands = new Map();
const callbacks = [];
const bot = {
  use() {}, command(name, handler) { commands.set(name, handler); },
  callbackQuery(pattern, handler) { callbacks.push({ pattern, handler }); },
  on() {}, catch() {},
};
registerHandlers(bot, llm, "mock-coach", null, "off", "mock-safety", false, false, false);

function context(chatId) {
  const output = [];
  const answers = [];
  const edits = [];
  return {
    chat: { id: chatId }, from: { id: chatId }, output, answers, edits,
    async reply(text, options = {}) { output.push({ text, options }); },
    async answerCallbackQuery(value) { answers.push(value ?? {}); },
    async editMessageReplyMarkup(value) { edits.push(value); },
    async editMessageText(text) { edits.push({ text }); },
    async replyWithChatAction() {},
    async replyWithDocument(file, options = {}) { output.push({ file, options }); },
  };
}
async function command(name, chatId) {
  const ctx = context(chatId);
  assert.ok(commands.has(name), `registered command ${name}`);
  await commands.get(name)(ctx);
  return ctx;
}
async function tap(data, chatId) {
  const ctx = context(chatId);
  for (const { pattern, handler } of callbacks) {
    const match = typeof pattern === "string" ? pattern === data : data.match(pattern);
    if (!match) continue;
    ctx.match = match;
    ctx.callbackQuery = { data };
    await handler(ctx);
    return ctx;
  }
  assert.fail(`No registered callback accepts ${data}`);
}
const keyboardLabels = (ctx) => ctx.output.at(-1)?.options.reply_markup?.inline_keyboard.map((row) => row.map((button) => button.text));
const action = (goal, kind) => `plan:${goalToken(goal)}:${kind}`;
const confidence = (goal, band) => `conf:${goalToken(goal)}:${band}`;
const pivotCallback = (ctx, kind) => {
  const callback = ctx.output.at(-1)?.options.reply_markup?.inline_keyboard.flat()
    .find((button) => button.callback_data?.startsWith("pivot:") && button.callback_data.endsWith(`:${kind}`))?.callback_data;
  assert.ok(callback, `versioned pivot ${kind} control is present`);
  return callback;
};
const ledgerWriteCount = (chatId) => writes.get(`${chatId}/ledger.json`) || 0;
let fixtureId = -955100000;
async function fixture({ due = false, pending = null, completeProfile = true, activity = "30-min evening walk", location = "Near Bedok" } = {}) {
  const chatId = fixtureId--;
  await ensureChat(chatId);
  if (completeProfile) await writeUserProfile(chatId, {
    name: "Demo Sam", location: "Bedok", interests: ["Walking"], motivation: "More energy",
    ablationArm: "B", ttmStage: "Preparation",
  });
  const scheduled = new Date(Date.now() + (due ? -3600000 : 3 * 86400000));
  const goal = {
    activity, duration: "30 min", day: "Thursday", time: "7pm",
    location, benefit: "A little time to clear your head.",
    scheduled_iso: scheduled.toISOString(), scheduled_date: scheduled.toISOString().slice(0, 10),
    card_sent_at: new Date(Date.now() - 86400000).toISOString(),
  };
  await setCurrentGoal(chatId, goal);
  await appendLedgerEntry(chatId, { date: goal.scheduled_date, activity: goal.activity, duration: goal.duration, completed: null, pivoted: false, arm: "B" });
  const state = await readState(chatId);
  state.pending_action = pending;
  await writeState(chatId, state);
  return { chatId, goal };
}

let passed = 0;
async function check(name, test) {
  await test();
  passed++;
  console.log(`  ✓ ${name}`);
}
const originalFetch = globalThis.fetch;
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls++; throw new Error("Network access is forbidden in synthetic plan interaction checks"); };

try {
  await check("/start offers direct actions while preserving a saved plan and pending profile edit", async () => {
    const emptyId = fixtureId--;
    const empty = await command("start", emptyId);
    assert.deepEqual(keyboardLabels(empty), [["Plan my week"]]);
    assert.match(empty.output[0].text, /One small plan/);
    const { chatId } = await fixture({ pending: "edit_location" });
    const before = await readState(chatId);
    const beforeProfile = await readUserProfile(chatId);
    const ctx = await command("start", chatId);
    assert.deepEqual(keyboardLabels(ctx), [["View my plan"], ["Plan my week"]]);
    assert.deepEqual(await readState(chatId), before);
    assert.deepEqual(await readUserProfile(chatId), beforeProfile);
    assert.equal(llmCalls.length, 0);
  });

  await check("start actions retrieve an active plan or resume setup without saving button text as a name", async () => {
    const { chatId } = await fixture({ pending: "edit_name" });
    const before = await readState(chatId);
    const current = await tap("plan_start", chatId);
    assert.match(current.output.at(-1).text, /Saved in Stride/);
    assert.deepEqual(await readState(chatId), before);
    const emptyId = fixtureId--;
    const empty = await tap("plan_start", emptyId);
    assert.match(empty.output.at(-1).text, /What should I call you/);
    assert.equal((await readUserProfile(emptyId)).name, "");
    assert.equal(llmCalls.length, 0);
  });

  await check("/plan handles empty and saved states without an LLM or changing an in-progress profile edit", async () => {
    const empty = await command("plan", fixtureId--);
    assert.match(empty.output.at(-1).text, /No plan saved yet/);
    assert.deepEqual(keyboardLabels(empty), [["Plan my week"]]);
    const { chatId, goal } = await fixture({ pending: "edit_interests" });
    const before = await readState(chatId);
    const saved = await command("plan", chatId);
    assert.match(saved.output.at(-1).text, /30-min evening walk/);
    assert.match(saved.output.at(-1).text, /Near Bedok/);
    assert.equal(saved.output.at(-1).options.parse_mode, "HTML");
    assert.deepEqual(keyboardLabels(saved), [["Change time"], ["Make it easier"], ["Calendar help"]]);
    assert.deepEqual((await readState(chatId)).current_goal, goal);
    assert.deepEqual(await readState(chatId), before);
    assert.equal(llmCalls.length, 0);
  });

  await check("future completion is hidden and a manually submitted future Done action is rejected", async () => {
    const { chatId, goal } = await fixture();
    const before = await readState(chatId);
    const count = ledgerWriteCount(chatId);
    const ctx = await tap(action(goal, "done"), chatId);
    assert.match(ctx.answers.at(-1).text, /still ahead/);
    assert.deepEqual(await readState(chatId), before);
    assert.equal(ledgerWriteCount(chatId), count);
    assert.equal(ctx.output.length, 0);
  });

  await check("stale plan actions cannot mutate the replacement even when its schedule is the same", async () => {
    const { chatId, goal } = await fixture({ due: true });
    const replacement = { ...goal, activity: "20-min home yoga", card_sent_at: new Date(Date.parse(goal.card_sent_at) + 1).toISOString() };
    await setCurrentGoal(chatId, replacement);
    const before = await readState(chatId);
    const ledgerBefore = await getLedgerEntries(chatId);
    for (const kind of ["done", "time", "easier"]) {
      const ctx = await tap(action(goal, kind), chatId);
      assert.match(ctx.answers.at(-1).text, /changed/);
      assert.deepEqual(await readState(chatId), before);
      assert.deepEqual(await getLedgerEntries(chatId), ledgerBefore);
    }
  });

  await check("due completion records one outcome and repeated taps have no extra effects", async () => {
    const { chatId, goal } = await fixture({ due: true, pending: "await_checkin" });
    const plan = await command("plan", chatId);
    assert.deepEqual(keyboardLabels(plan), [["Change time"], ["Make it easier"], ["I did it"]]);
    const beforeWrites = ledgerWriteCount(chatId);
    const first = await tap(action(goal, "done"), chatId);
    assert.equal((await readState(chatId)).current_goal.completed, true);
    assert.equal((await readState(chatId)).pending_action, null);
    assert.equal((await getLedgerEntries(chatId))[0].completed, true);
    assert.equal(ledgerWriteCount(chatId), beforeWrites + 1);
    assert.match(first.output.at(-1).text, /How did it feel/);
    const stateAfter = await readState(chatId);
    const second = await tap(action(goal, "done"), chatId);
    assert.match(second.answers.at(-1).text, /changed/);
    assert.equal(second.output.length, 0);
    assert.equal(ledgerWriteCount(chatId), beforeWrites + 1);
    assert.equal((await getLedgerEntries(chatId)).length, 1);
    assert.deepEqual(await readState(chatId), stateAfter);
    assert.deepEqual(keyboardLabels(await command("plan", chatId)), [["Plan my week"]]);
  });

  await check("confidence requires both the matching goal and pending fit check", async () => {
    const { chatId, goal } = await fixture({ pending: "edit_name" });
    const before = await readState(chatId);
    const rejected = await tap(confidence(goal, "high"), chatId);
    assert.match(rejected.answers.at(-1).text, /changed/);
    assert.deepEqual(await readState(chatId), before);
    await writeState(chatId, { ...before, pending_action: "await_confidence" });
    const accepted = await tap(confidence(goal, "high"), chatId);
    assert.equal((await getLedgerEntries(chatId))[0].confidence, 9);
    assert.equal((await readState(chatId)).pending_action, null);
    assert.match(accepted.output.at(-1).text, /\/plan/);
    const count = ledgerWriteCount(chatId);
    await tap(confidence(goal, "high"), chatId);
    assert.equal(ledgerWriteCount(chatId), count);
  });

  await check("stale and legacy confidence controls cannot change a current plan", async () => {
    const { chatId, goal } = await fixture({ pending: "await_confidence" });
    const old = { ...goal, card_sent_at: new Date(Date.parse(goal.card_sent_at) - 1).toISOString() };
    const before = await readState(chatId);
    const count = ledgerWriteCount(chatId);
    for (const data of [confidence(old, "high"), "conf_high", "conf_low", "conf_mid"]) {
      const ctx = await tap(data, chatId);
      assert.match(ctx.answers.at(-1).text, /\/plan/);
      assert.deepEqual(await readState(chatId), before);
      assert.equal(ledgerWriteCount(chatId), count);
    }
  });

  await check("low confidence offers an optional smaller plan and leaves the original saved", async () => {
    const { chatId, goal } = await fixture({ pending: "await_confidence" });
    const ctx = await tap(confidence(goal, "low"), chatId);
    const state = await readState(chatId);
    assert.equal(state.pending_action, "await_pivot_accept");
    assert.ok(state.pending_pivot?.suggestedAlternative);
    assert.deepEqual(state.current_goal, goal);
    assert.equal((await getLedgerEntries(chatId))[0].confidence, 3);
    assert.deepEqual(keyboardLabels(ctx), [["Yes, let's do that"], ["Keep my plan"]]);
    assert.match(ctx.output.at(-1).text, /Why:/);
    assert.equal(llmCalls.length, 0);
  });

  await check("Change time retains the plan and supplies its details to the model when the user gives only a day", async () => {
    const { chatId, goal } = await fixture();
    const ctx = await tap(action(goal, "time"), chatId);
    let state = await readState(chatId);
    assert.equal(state.pending_action, "await_plan_time");
    assert.deepEqual(state.current_goal, goal);
    assert.match(ctx.output.at(-1).text, /original plan stays saved/);
    const typed = context(chatId);
    await processUserText(typed, chatId, "Thursday", llm, "mock-coach", "off", "mock-safety", false, { reportNarrative: false, retrieval: false });
    const coachCall = llmCalls.findLast((call) => call.model === "mock-coach");
    assert.ok(coachCall, "coaching stub was called");
    const system = coachCall.messages.find((message) => message.role === "system").content;
    assert.ok(system.includes(JSON.stringify(goal)), "saved plan fields are in system context");
    assert.match(system, /The user chose Change time/);
    assert.match(system, /If either is missing, ask only for that detail/);
    assert.match(typed.output.at(-1).text, /What time on Thursday/);
    state = await readState(chatId);
    assert.equal(state.pending_action, "await_plan_time");
    assert.deepEqual(state.current_goal, goal);
    await processUserText(context(chatId), chatId, "cancel", llm, "mock-coach", "off", "mock-safety", false, { reportNarrative: false, retrieval: false });
    assert.equal((await readState(chatId)).pending_action, null);
    assert.deepEqual((await readState(chatId)).current_goal, goal);
  });

  await check("stale pivot and legacy pivot controls cannot mutate a replacement or its new offer", async () => {
    const { chatId, goal } = await fixture({ pending: "await_confidence" });
    const oldOffer = await tap(confidence(goal, "low"), chatId);
    const oldAccept = pivotCallback(oldOffer, "accept");
    const oldDecline = pivotCallback(oldOffer, "decline");
    const replacement = { ...goal, activity: "30-min yoga", card_sent_at: new Date(Date.parse(goal.card_sent_at) + 1).toISOString() };
    await setCurrentGoal(chatId, replacement);
    await writeState(chatId, { ...await readState(chatId), pending_action: "await_confidence" });
    await tap(confidence(replacement, "low"), chatId);
    const before = await readState(chatId);
    const ledgerBefore = await getLedgerEntries(chatId);
    const callCount = llmCalls.length;
    for (const data of [oldAccept, oldDecline, "pivot_accept", "pivot_decline"]) {
      const ctx = await tap(data, chatId);
      assert.match(ctx.answers.at(-1).text, /\/plan/);
      assert.deepEqual(await readState(chatId), before);
      assert.deepEqual(await getLedgerEntries(chatId), ledgerBefore);
    }
    assert.equal(llmCalls.length, callCount);
  });

  await check("accepting a smaller plan preserves the original outcome until a new schedule is confirmed", async () => {
    const { chatId, goal } = await fixture({ pending: "await_confidence", activity: "30-min yoga", location: "Home" });
    const offer = await tap(confidence(goal, "low"), chatId);
    assert.equal((await readState(chatId)).pending_pivot.goal_token, goalToken(goal));
    const acceptData = pivotCallback(offer, "accept");
    const ledgerBefore = await getLedgerEntries(chatId);
    const writesBefore = ledgerWriteCount(chatId);
    const accepted = await tap(acceptData, chatId);
    let state = await readState(chatId);
    assert.equal(state.pending_action, "await_pivot_schedule");
    assert.equal(state.pending_pivot.accepted, true);
    assert.deepEqual(state.current_goal, goal);
    assert.deepEqual(await getLedgerEntries(chatId), ledgerBefore);
    assert.equal(ledgerWriteCount(chatId), writesBefore, "acceptance creates no outcome or unscheduled ledger entry");
    assert.match(accepted.output.at(-1).text, /day and time/i);
    const repeated = await tap(acceptData, chatId);
    assert.match(repeated.answers.at(-1).text, /\/plan/);
    assert.equal(ledgerWriteCount(chatId), writesBefore);

    coachReply = `\`\`\`json\n${JSON.stringify({ activity: "15-min yoga", duration: "15 min", day: "Thursday", time: "7pm", location: "Home", benefit: "A little time to unwind." })}\n\`\`\``;
    const scheduled = context(chatId);
    await processUserText(scheduled, chatId, "Thursday at 7pm", llm, "mock-coach", "off", "mock-safety", false, { reportNarrative: false, retrieval: false });
    coachReply = DEFAULT_COACH_REPLY;
    state = await readState(chatId);
    const entries = await getLedgerEntries(chatId);
    assert.equal(entries.length, 2, "only the confirmed replacement appends an entry");
    assert.equal(entries[0].pivoted, true);
    assert.equal(entries[0].completed, null);
    assert.equal(entries[0].activity, "15-min yoga");
    assert.equal(entries[1].completed, null, "smaller-plan acceptance never fabricates a failed original");
    assert.equal(entries[1].pivoted, false);
    assert.equal(state.current_goal.activity, "15-min yoga");
    assert.equal(state.pending_pivot, null);
    assert.equal(state.pending_action, "await_confidence");
    assert.equal(scheduled.output.filter((item) => item.file).length, 1);
  });

  await check("declining a smaller plan ends gracefully and retains the original plan and ledger", async () => {
    const { chatId, goal } = await fixture({ pending: "await_confidence" });
    const offer = await tap(confidence(goal, "low"), chatId);
    const before = await getLedgerEntries(chatId);
    const callCount = llmCalls.length;
    const ctx = await tap(pivotCallback(offer, "decline"), chatId);
    const state = await readState(chatId);
    assert.equal(state.pending_action, null);
    assert.equal(state.pending_pivot, null);
    assert.deepEqual(state.current_goal, goal);
    assert.deepEqual(await getLedgerEntries(chatId), before);
    assert.match(ctx.output.at(-1).text, /\/plan/);
    assert.equal(llmCalls.length, callCount);
  });

  await check("negative completion reports never count as completion", async () => {
    for (const text of ["I didn't do it", "I did not do it", "I did not finish"]) {
      const { chatId } = await fixture({ due: true, pending: "await_checkin" });
      await processUserText(context(chatId), chatId, text, llm, "mock-coach", "off", "mock-safety", false, { reportNarrative: false, retrieval: false });
      const state = await readState(chatId);
      assert.notEqual(state.current_goal.completed, true, text);
      assert.equal((await getLedgerEntries(chatId))[0].completed, false, text);
      assert.equal(state.pending_action, "await_pivot_reason", text);
    }
  });

  await check("positive reports with reassurance count as complete while mixed signals stay unresolved", async () => {
    for (const text of ["Yes, I did it, no problem", "Yes, I did it, no worries", "Yes, I did it, no trouble"]) {
      const { chatId } = await fixture({ due: true, pending: "await_checkin" });
      const callsBefore = llmCalls.length;
      await processUserText(context(chatId), chatId, text, llm, "mock-coach", "off", "mock-safety", false, { reportNarrative: false, retrieval: false });
      assert.equal((await readState(chatId)).current_goal.completed, true, text);
      assert.equal((await getLedgerEntries(chatId))[0].completed, true, text);
      assert.equal(llmCalls.slice(callsBefore).filter((call) => call.messages?.[0]?.content?.startsWith("You are classifying a reply to a wellness check-in")).length, 0, "clear positive reply uses deterministic detection");
    }
    const { chatId } = await fixture({ due: true, pending: "await_checkin" });
    const callsBefore = llmCalls.length;
    await processUserText(context(chatId), chatId, "Yes yesterday, no today", llm, "mock-coach", "off", "mock-safety", false, { reportNarrative: false, retrieval: false });
    assert.equal(llmCalls.slice(callsBefore).filter((call) => call.messages?.[0]?.content?.startsWith("You are classifying a reply to a wellness check-in")).length, 1, "mixed signals reach the classifier");
    assert.equal((await getLedgerEntries(chatId))[0].completed, null, "ambiguous classifier result preserves unresolved outcome");
    assert.notEqual((await readState(chatId)).current_goal.completed, true);
  });

  await check("Plan my week starts fresh planning for a due unresolved goal without overwriting it", async () => {
    const { chatId, goal } = await fixture({ due: true, pending: "await_checkin" });
    const before = await getLedgerEntries(chatId);
    const writesBefore = ledgerWriteCount(chatId);
    const callsBefore = llmCalls.length;
    const ctx = await tap("plan_start", chatId);
    assert.equal(ctx.output.at(-1).text, DEFAULT_COACH_REPLY);
    assert.ok(llmCalls.slice(callsBefore).some((call) => call.model === "mock-coach"), "fresh planning invokes coaching stub");
    assert.deepEqual((await readState(chatId)).current_goal, goal);
    assert.notEqual((await readState(chatId)).current_goal.completed, true);
    assert.deepEqual(await getLedgerEntries(chatId), before);
    assert.equal(ledgerWriteCount(chatId), writesBefore);
    assert.equal((await readState(chatId)).pending_action, null);
  });

  await check("malformed Week Cards cannot replace the saved plan or send a calendar", async () => {
    const { chatId, goal } = await fixture({ pending: "await_plan_time" });
    const before = await getLedgerEntries(chatId);
    for (const badCard of [
      { activity: 42, day: "Thursday", time: "7pm", location: "Home" },
      { activity: "15-min yoga", day: "Thursday", time: "7pm" },
    ]) {
      coachReply = `\`\`\`json\n${JSON.stringify(badCard)}\n\`\`\``;
      const ctx = context(chatId);
      await processUserText(ctx, chatId, "Thursday at 7pm", llm, "mock-coach", "off", "mock-safety", false, { reportNarrative: false, retrieval: false });
      assert.deepEqual((await readState(chatId)).current_goal, goal);
      assert.deepEqual(await getLedgerEntries(chatId), before);
      assert.equal(ctx.output.filter((item) => item.file).length, 0);
      assert.ok(ctx.output.some((item) => item.text), "scheduling issue receives a visible response");
    }
    coachReply = DEFAULT_COACH_REPLY;
  });

  assert.equal(networkCalls, 0, "all verification stayed offline");
  console.log(`\n${passed} synthetic plan interaction checks passed (no network; no live Telegram).`);
} finally {
  globalThis.fetch = originalFetch;
}
