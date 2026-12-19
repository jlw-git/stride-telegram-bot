#!/usr/bin/env node
// Exercise the installed Telegram router with synthetic updates.
// Profiles, model replies, Telegram transport and URL checks stay in memory.
import assert from "node:assert/strict";
import { Bot } from "grammy";
import { goalToken } from "../planPresentation.js";
import { registerHandlers } from "../app.js";
import { setStorage } from "../storage.js";
import {
  ensureChat, writeUserProfile, readUserProfile, readState, writeState,
  setCurrentGoal, appendLedgerEntry, getLedgerEntries, setPendingChoices, readMemory,
} from "../chatStore.js";

const files = new Map();
setStorage({
  async read(key) { return files.get(key) ?? null; },
  async write(key, value) { files.set(key, value); },
  async delete(key) { files.delete(key); },
  async list(prefix) { return [...files.keys()].filter(key => key.startsWith(prefix)); },
  async listChats() { return [...new Set([...files.keys()].map(key => key.split("/")[0]))]; },
});

const DEFAULT_REPLY = "What day and time would fit your evening walk?";
let coachReply = DEFAULT_REPLY;
let safetyReply = '{"category":0,"level":"L0"}';
let scoutReply = "NO_EVENTS";
let modelCalls = [];
const llm = { chat: { completions: { async create(params) {
  modelCalls.push(params);
  const content = params.model === "mock-safety" ? safetyReply
    : params.model === "mock-scout" ? scoutReply : coachReply;
  return { choices: [{ message: { content }, finish_reason: "stop" }] };
} } } };

let sequence = 1;
let sends = [];
let fault = null;
let urlChecks = [];
let permitUrlChecks = false;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, options = {}) => {
  urlChecks.push({ input: String(input), options });
  return new Response(null, { status: 200 });
};
const originalWarn = console.warn;
const originalError = console.error;
const originalLog = console.log;
let capturedErrors = [];
let capturedEvents = [];
console.warn = (...args) => capturedErrors.push(args.map(String).join(" "));
console.error = (...args) => capturedErrors.push(args.map(String).join(" "));
console.log = (...args) => capturedEvents.push(args.map(String).join(" "));

const botInfo = {
  id: 1000, is_bot: true, first_name: "Synthetic Stride", username: "synthetic_stride_bot",
  can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false,
};
const bot = new Bot("000000:synthetic-offline-token", { botInfo });
bot.api.config.use(async (_previous, method, payload) => {
  const sent = { method, payload };
  sends.push(sent);
  const injected = fault?.(method, payload);
  if (injected) { sent.rejected = true; return { ok: false, ...injected }; }
  return { ok: true, result: /^(sendMessage|sendDocument)$/.test(method)
    ? { message_id: sequence++, date: Math.floor(Date.now() / 1000), chat: { id: payload.chat_id, type: "private" }, text: payload.text, caption: payload.caption }
    : true };
});
registerHandlers(bot, llm, "mock-coach", null, "mock-scout", "mock-safety", false, false, false);

let fixtureId = 955690000;
async function fixture({ pending = null, plan = true, completeProfile = true, activity = "30-min evening walk", interests = ["Walking"], due = false } = {}) {
  const chatId = fixtureId++;
  await ensureChat(chatId);
  if (completeProfile) await writeUserProfile(chatId, {
    name: "Synthetic Sam", location: "Bedok", interests, motivation: "More energy", ablationArm: "B", ttmStage: "Preparation",
  });
  const scheduled = new Date(Date.now() + (due ? -3600000 : 3 * 86400000));
  const goal = {
    activity, duration: "30 minutes", day: "Thursday", time: "7pm", location: "Near Bedok",
    benefit: "A little time to clear your head.", scheduled_iso: scheduled.toISOString(),
    scheduled_date: scheduled.toISOString().slice(0, 10), card_sent_at: new Date(Date.now() - 86400000).toISOString(),
    completed: false, calendar_delivery: "sent", calendar_preface: "If rain gets in the way, an indoor walk is an option.",
  };
  if (plan) {
    await setCurrentGoal(chatId, goal);
    await appendLedgerEntry(chatId, { date: goal.scheduled_date, activity: goal.activity, duration: goal.duration, completed: null, pivoted: false, arm: "B" });
  }
  const state = await readState(chatId);
  state.pending_action = pending;
  await writeState(chatId, state);
  return { chatId, goal };
}
function source(chatId, { caption, text = "Choose what fits your week.", entities } = {}) {
  return {
    message_id: sequence++, date: Math.floor(Date.now() / 1000), chat: { id: chatId, type: "private" }, from: botInfo,
    ...(caption ? { caption, document: { file_id: "synthetic-calendar", file_unique_id: "synthetic-calendar" } } : { text, ...(entities ? { entities } : {}) }),
  };
}
function message(chatId, text) {
  const command = text.match(/^\/[a-z]+(?:@[\w]+)?/i)?.[0];
  return bot.handleUpdate({ update_id: sequence++, message: {
    message_id: sequence++, date: Math.floor(Date.now() / 1000), chat: { id: chatId, type: "private" },
    from: { id: chatId, is_bot: false, first_name: "Sam" }, text,
    ...(command ? { entities: [{ type: "bot_command", offset: 0, length: command.length }] } : {}),
  } });
}
function tap(chatId, data, original = source(chatId)) {
  return bot.handleUpdate({ update_id: sequence++, callback_query: {
    id: String(sequence++), from: { id: chatId, is_bot: false, first_name: "Sam" }, chat_instance: "offline", data, message: original,
  } });
}
const successful = (method) => sends.filter(item => item.method === method && !item.rejected);
const texts = () => successful("sendMessage").map(item => item.payload.text);
const payload = (method) => successful(method).at(-1)?.payload;
const keyboard = (value) => value?.reply_markup?.inline_keyboard.flat() ?? [];
const calls = (model) => modelCalls.filter(call => call.model === model);
const snapshot = (state) => ({
  goal: state.current_goal, pending: state.pending_action, choices: state.pending_choices,
  turn: state.pick_turn, pivot: state.pending_pivot, paused: state.coaching_paused,
});
const help = (goal, action) => `planhelp:${goalToken(goal)}:${action}`;
let passed = 0;
const failures = [];
async function check(name, test) {
  sends = []; modelCalls = []; urlChecks = []; capturedErrors = []; capturedEvents = [];
  coachReply = DEFAULT_REPLY; scoutReply = "NO_EVENTS"; safetyReply = '{"category":0,"level":"L0"}';
  fault = null; permitUrlChecks = false;
  try {
    await test();
    // The scout tolerates transport failures, so assert on captured calls here.
    for (const { options } of urlChecks) {
      assert.equal(permitUrlChecks, true, "unrequested discovery must not check external URLs");
      assert.equal(options.method, "GET");
    }
    passed++;
    originalLog(`  ✓ ${name}`);
  }
  catch (error) { failures.push({ name, stack: error.stack }); originalError(`  ✗ ${name}: ${error.message}`); }
}

try {
  await check("saving a Week Card ends after one calendar document, with no scout or closing question bubble", async () => {
    const { chatId } = await fixture({ plan: false });
    coachReply = 'That gives you a little space after work.\n```json\n' + JSON.stringify({ activity: "30-min evening walk", duration: "30 minutes", day: "Thursday", time: "7pm", location: "Near Bedok", benefit: "Clear your head." }) + '\n```';
    await message(chatId, "Save my 30-minute walk for Thursday at 7pm near Bedok.");
    assert.equal(successful("sendDocument").length, 1);
    assert.deepEqual(texts(), []);
    assert.equal(calls("mock-scout").length, 0);
    assert.equal(urlChecks.length, 0);
    assert.deepEqual(keyboard(payload("sendDocument")).map(button => button.text), ["Feels doable", "Mostly doable", "Make it easier"]);
    assert.equal((await getLedgerEntries(chatId)).length, 1);
    assert.equal((await readState(chatId)).pending_action, "await_confidence");
  });

  for (const request of ["/groups", "Find me a walking group near Bedok."]) {
    await check(`${request.startsWith("/") ? "command" : "natural"} discovery returns one compact labelled result without consuming a profile edit or its choices`, async () => {
      const { chatId } = await fixture({ pending: "edit_location" });
      await setPendingChoices(chatId, ["Bedok", "Tampines"]);
      const before = snapshot(await readState(chatId));
      const profile = await readUserProfile(chatId);
      const ledger = await getLedgerEntries(chatId);
      permitUrlChecks = true;
      scoutReply = "🚶 Bedok walkers\n📅 Sundays\n📍 Bedok Reservoir\n🔗 https://example.org/bedok";
      await message(chatId, request);
      assert.equal(calls("mock-scout").length, 1);
      assert.match(texts()[0], /Bedok Reservoir/);
      assert.equal(texts().length, 1);
      assert.match(texts()[0], /<a href="https?:\/\/[^"<>]+">[^<>]+<\/a>/);
      assert.equal(payload("sendMessage").parse_mode, "HTML");
      assert.deepEqual(payload("sendMessage").link_preview_options, { is_disabled: true });
      assert.doesNotMatch(texts()[0], /group option nearby|would you|\?\s*$/i);
      assert.equal(calls("mock-coach").length, 0);
      assert.ok(urlChecks.length > 0, "the requested result passed synthetic URL verification");
      assert.deepEqual(snapshot(await readState(chatId)), before);
      assert.deepEqual(await readUserProfile(chatId), profile);
      assert.deepEqual(await getLedgerEntries(chatId), ledger);
      assert.match(await readMemory(chatId), /group/i);
    });
  }

  await check("group discovery preserves a pending plan-time answer and creates no commitment", async () => {
    const { chatId } = await fixture({ pending: "await_plan_time" });
    const before = snapshot(await readState(chatId));
    const ledger = await getLedgerEntries(chatId);
    permitUrlChecks = true;
    await message(chatId, "Find me a walking group near Bedok.");
    assert.equal(texts().length, 1);
    assert.deepEqual(snapshot(await readState(chatId)), before);
    assert.deepEqual(await getLedgerEntries(chatId), ledger);
    assert.equal(calls("mock-coach").length, 0);
  });

  await check("missing group context asks a clarification without becoming a new user's name or invented plan", async () => {
    const { chatId } = await fixture({ plan: false, completeProfile: false });
    const profile = await readUserProfile(chatId);
    await message(chatId, "/groups");
    assert.equal(texts().length, 1);
    assert.match(texts()[0], /activity|activities|neighbourhood|area/i);
    assert.deepEqual(await readUserProfile(chatId), profile);
    assert.equal((await readState(chatId)).current_goal ?? null, null);
    assert.equal((await getLedgerEntries(chatId)).length, 0);
    assert.equal(calls("mock-scout").length, 0);
    assert.equal(calls("mock-coach").length, 0);
    assert.equal(urlChecks.length, 0);
  });

  await check("a matching local walking club avoids a paid search", async () => {
    const { chatId } = await fixture();
    permitUrlChecks = true;
    await message(chatId, "/groups walking near Bukit Timah");
    assert.equal(calls("mock-scout").length, 0);
    assert.match(texts()[0], /Bukit Timah/);
  });

  await check("an unrelated group cannot stand in for a neighbourhood match", async () => {
    const { chatId } = await fixture();
    scoutReply = "🚶 Walkers\n📅 Sundays\n📍 Bishan Park\n🔗 https://example.org/bishan";
    await message(chatId, "/groups walking near Bedok");
    assert.equal(calls("mock-scout").length, 1);
    assert.match(texts()[0], /couldn’t find/);
    assert.equal(urlChecks.length, 0);
  });

  await check("a requested cache miss uses the scout once and returns its verified link", async () => {
    const { chatId } = await fixture({ plan: false, interests: ["Yoga"] });
    permitUrlChecks = true;
    scoutReply = "🏃 Community yoga\n📅 Saturdays at 8am\n📍 Bedok\n🔗 https://example.org/yoga";
    await message(chatId, "/groups yoga near Bedok");
    assert.equal(calls("mock-scout").length, 1);
    assert.equal(urlChecks.length, 1);
    assert.match(texts().join(" "), /example\.org\/yoga/);
    assert.equal((await getLedgerEntries(chatId)).length, 0);
  });

  await check("requested discovery reports an honest empty result and does not restart coaching", async () => {
    const { chatId } = await fixture({ plan: false, interests: ["Yoga"] });
    await message(chatId, "/groups yoga near Bedok");
    assert.equal(texts().length, 1);
    assert.match(texts()[0], /couldn.t find|no .*group|no .*option|no .*event/i);
    assert.equal(calls("mock-scout").length, 1);
    assert.equal(calls("mock-coach").length, 0);
    assert.equal((await readState(chatId)).current_goal ?? null, null);
    assert.equal(successful("sendDocument").length, 0);
  });

  await check("a crisis inside /groups reaches deterministic safety before any discovery or coaching call", async () => {
    const { chatId } = await fixture({ pending: "edit_location" });
    await message(chatId, "/groups I want to kill myself");
    assert.match(texts().join("\n"), /1767|1771/);
    assert.equal(modelCalls.length, 0);
    assert.equal(urlChecks.length, 0);
    assert.equal((await readState(chatId)).coaching_paused, true);
  });

  await check("an explicit group request still passes the model safety route before discovery", async () => {
    const { chatId } = await fixture();
    safetyReply = '{"category":5,"level":"L1"}';
    await message(chatId, "Find me a walking group near Bedok because my knee keeps giving way.");
    assert.equal(calls("mock-safety").length, 1);
    assert.equal(calls("mock-scout").length, 0);
    assert.equal(calls("mock-coach").length, 0);
    assert.equal(urlChecks.length, 0);
    assert.match(texts().join("\n"), /doctor|GP|clinician|healthcare/i);
  });

  await check("group requests cannot restart a paused coaching flow", async () => {
    const { chatId } = await fixture();
    const state = await readState(chatId);
    state.coaching_paused = true;
    await writeState(chatId, state);
    await message(chatId, "/groups");
    assert.equal(texts().length, 1);
    assert.match(texts()[0], /paused/i);
    assert.equal(calls("mock-coach").length, 0);
    assert.equal(calls("mock-scout").length, 0);
    assert.equal(urlChecks.length, 0);
    assert.deepEqual(snapshot(await readState(chatId)), snapshot(state));
  });

  await check("a non-L0 group safety response expires old answer controls", async () => {
    const { chatId } = await fixture({ pending: "edit_location" });
    const turn = await setPendingChoices(chatId, ["Bedok", "Tampines", "Bishan", "Yishun"]);
    const profile = await readUserProfile(chatId);
    safetyReply = '{"category":2,"level":"L2"}';
    await message(chatId, "Find me a walking group near Bedok because things have been difficult lately.");
    assert.equal(calls("mock-safety").length, 1);
    assert.match(texts().join("\n"), /1767|1771/);
    assert.deepEqual((await readState(chatId)).pending_choices, []);
    assert.equal((await readState(chatId)).pending_action, null);
    const after = await readState(chatId);
    const callCount = modelCalls.length;
    sends = [];
    await tap(chatId, `pick:${turn}:0`);

    assert.equal(successful("answerCallbackQuery").length, 1);
    assert.deepEqual(texts(), []);
    assert.equal(successful("editMessageReplyMarkup").length, 0);
    assert.equal(modelCalls.length, callCount);
    assert.equal(urlChecks.length, 0);
    assert.deepEqual(await readState(chatId), after);
    assert.deepEqual(await readUserProfile(chatId), profile);
  });

  await check("calendar help open/close preserves a pending profile edit and returns to the same saved plan in place", async () => {
    const { chatId, goal } = await fixture({ pending: "edit_location" });
    const before = await readState(chatId);
    const profile = await readUserProfile(chatId);
    const ledger = await getLedgerEntries(chatId);
    await message(chatId, "/plan");
    assert.ok(keyboard(payload("sendMessage")).some(button => button.callback_data === help(goal, "open")));
    sends = [];
    await tap(chatId, help(goal, "open"));
    assert.deepEqual(texts(), []);
    assert.match(payload("editMessageText")?.text ?? "", /import/);
    assert.ok(keyboard(payload("editMessageText")).some(button => button.callback_data === help(goal, "file")));
    assert.ok(keyboard(payload("editMessageText")).some(button => button.callback_data === help(goal, "close")));
    await tap(chatId, help(goal, "close"));
    assert.deepEqual(texts(), []);
    assert.match(payload("editMessageText")?.text ?? "", /Saved in Stride/);
    assert.deepEqual(await readState(chatId), before);
    assert.deepEqual(await readUserProfile(chatId), profile);
    assert.deepEqual(await getLedgerEntries(chatId), ledger);
    assert.equal(modelCalls.length, 0);
  });

  await check("/calendar provides read-only help and requested resend preserves pending edits, goal, ledger and confidence", async () => {
    const { chatId, goal } = await fixture({ pending: "await_plan_time" });
    await setPendingChoices(chatId, ["Tuesday", "Thursday"]);
    const before = await readState(chatId);
    const ledger = await getLedgerEntries(chatId);
    await message(chatId, "/calendar");
    assert.match(texts().at(-1) ?? "", /import/);
    assert.deepEqual(await readState(chatId), before);
    sends = [];
    await tap(chatId, help(goal, "file"));
    assert.equal(successful("sendDocument").length, 1);
    assert.doesNotMatch(payload("sendDocument").caption, /Does this feel doable\?/);
    assert.ok(!keyboard(payload("sendDocument")).some(button => button.callback_data?.startsWith("conf:")));
    assert.deepEqual(await readState(chatId), before);
    assert.deepEqual(await getLedgerEntries(chatId), ledger);
    assert.equal(modelCalls.length, 0);
  });

  await check("stale calendar-help actions cannot edit or resend the replacement plan", async () => {
    const { chatId, goal } = await fixture({ pending: "edit_name" });
    await setCurrentGoal(chatId, { ...goal, card_sent_at: new Date(Date.parse(goal.card_sent_at) + 1).toISOString(), activity: "20-min yoga" });
    const before = await readState(chatId);
    const ledger = await getLedgerEntries(chatId);
    for (const action of ["open", "close", "file"]) await tap(chatId, help(goal, action));
    assert.equal(successful("sendDocument").length, 0);
    assert.equal(successful("editMessageText").length, 0);
    assert.equal(successful("answerCallbackQuery").length, 3);
    assert.deepEqual(await readState(chatId), before);
    assert.deepEqual(await getLedgerEntries(chatId), ledger);
  });

  await check("requested calendar delivery failure preserves the saved goal and pending answer with useful recovery", async () => {
    const { chatId, goal } = await fixture({ pending: "await_confidence" });
    goal.calendar_delivery = "failed";
    await setCurrentGoal(chatId, goal);
    const before = await readState(chatId);
    const ledger = await getLedgerEntries(chatId);
    fault = (method) => method === "sendDocument" ? { error_code: 400, description: "Bad Request: synthetic attachment unavailable" } : null;
    await tap(chatId, help(goal, "file"));
    assert.equal(successful("sendDocument").length, 0);
    assert.equal(texts().length, 1);
    assert.match(texts()[0], /try|again|calendar|file/i);
    assert.deepEqual(await readState(chatId), before);
    assert.deepEqual(await getLedgerEntries(chatId), ledger);
  });

  await check("requested resend repairs only undelivered calendar metadata without another fit check or commitment", async () => {
    for (const delivery of ["failed", "pending"]) {
      const { chatId, goal } = await fixture({ pending: "edit_location" });
      goal.calendar_delivery = delivery;
      await setCurrentGoal(chatId, goal);
      await setPendingChoices(chatId, ["Bedok", "Tampines"]);
      const before = await readState(chatId);
      const ledger = await getLedgerEntries(chatId);
      sends = [];
      await tap(chatId, help(goal, "file"));
      assert.equal(successful("sendDocument").length, 1);
      assert.doesNotMatch(payload("sendDocument").caption, /Does this feel doable\?/);
      assert.ok(!keyboard(payload("sendDocument")).some(button => button.callback_data?.startsWith("conf:")));
      const expected = structuredClone(before);
      expected.current_goal.calendar_delivery = "sent";
      delete expected.current_goal.calendar_preface;
      assert.deepEqual(await readState(chatId), expected);
      assert.deepEqual(await getLedgerEntries(chatId), ledger);
    }
  });

  await check("empty calendar help makes no invented plan, file or pending interaction", async () => {
    const { chatId } = await fixture({ plan: false, pending: "edit_name" });
    const before = await readState(chatId);
    await message(chatId, "/calendar");
    assert.equal(texts().length, 1);
    assert.match(texts()[0], /no plan|save.*plan|plan.*first/i);
    assert.equal(successful("sendDocument").length, 0);
    assert.deepEqual(await readState(chatId), before);
    assert.equal(modelCalls.length, 0);
  });

  await check("/help makes group discovery and calendar help findable without consuming a pending answer", async () => {
    const { chatId } = await fixture({ pending: "edit_interests" });
    const before = await readState(chatId);
    await message(chatId, "/help");
    assert.match(texts().join("\n"), /\/groups/);
    assert.match(texts().join("\n"), /\/calendar/);
    assert.deepEqual(await readState(chatId), before);
    assert.equal(modelCalls.length, 0);
  });

  await check("repeated file requests keep the same event, reminder and safety pause", async () => {
    const { chatId, goal } = await fixture();
    const before = { ...await readState(chatId), coaching_paused: true };
    await writeState(chatId, before);
    await message(chatId, "/calendar");
    for (let n = 0; n < 2; n++) {
      await tap(chatId, help(goal, "file"));
      const ics = new TextDecoder().decode(await payload("sendDocument").document.toRaw());
      assert.ok(ics.includes("UID:stride-" + Date.parse(goal.scheduled_iso) + "@stride.local"));
      assert.ok(ics.includes("TRIGGER:-PT30M"));
    }
    assert.deepEqual(await readState(chatId), before);
    assert.equal((await getLedgerEntries(chatId)).length, 1);
    assert.equal(modelCalls.length, 0);
  });
} finally {
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
  console.error = originalError;
  console.log = originalLog;
}

if (failures.length) {
  for (const failure of failures) console.error(`\n${failure.name}\n${failure.stack}`);
  console.log(`${passed} passed; ${failures.length} failed requested feature checks`);
  process.exitCode = 1;
} else {
  console.log(`${passed} requested feature checks passed`);
}
