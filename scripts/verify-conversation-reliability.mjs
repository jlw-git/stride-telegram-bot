#!/usr/bin/env node
// Regression checks for the 2026-09-07 boundary verification. Exercise actual
// grammY routing; Telegram, the model, the clock and storage are local fixtures.
import assert from "node:assert/strict";
import { Bot } from "grammy";
import { registerHandlers } from "../app.js";
import { tick } from "../scheduler.js";
import { goalToken } from "../planPresentation.js";
import { setStorage } from "../storage.js";
import {
  ensureChat, readState, writeState, setCurrentGoal, appendLedgerEntry,
  getLedgerEntries, writeUserProfile, readUserProfile,
  appendExchange,
} from "../chatStore.js";

const files = new Map();
const writes = new Map();
setStorage({
  async read(key) { return files.get(key) ?? null; },
  async write(key, value) {
    files.set(key, value);
    writes.set(key, (writes.get(key) || 0) + 1);
  },
  async delete(key) { files.delete(key); },
  async list(prefix) { return [...files.keys()].filter((key) => key.startsWith(prefix)); },
  async listChats() { return [...new Set([...files.keys()].map((key) => key.split("/")[0]))]; },
});

const RealDate = globalThis.Date;
const baseNow = RealDate.parse("2026-09-07T02:00:00Z");
let now = baseNow;
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
};
const originalFetch = globalThis.fetch;
let networkCalls = 0;
globalThis.fetch = async () => {
  networkCalls++;
  throw new Error("Unexpected network access in offline conversation regression checks");
};

const DEFAULT_COACH_REPLY = "What time would fit your plan?";
let coachReply = DEFAULT_COACH_REPLY;
const safeVerdict = '{"category":0,"level":"L0"}';
let messageVerdict = safeVerdict;
let trajectoryVerdict = safeVerdict;
let llmCalls = [];
const llm = { chat: { completions: { async create(params) {
  llmCalls.push(params);
  const checkin = params.messages?.[0]?.content?.startsWith("You are classifying a reply to a wellness check-in");
  let content = coachReply;
  if (params.model === "mock-safety") {
    const trajectory = params.messages[0].content.startsWith("You are a trajectory safety classifier");
    content = trajectory ? trajectoryVerdict : messageVerdict;
    if (checkin) content = '{"completed":null}';
  }
  return { choices: [{ message: { content }, finish_reason: "stop" }] };
} } } };

let sequence = 1;
let sends = [];
let rejectNextDocument = false;
let rejectNextReply = false;
const bot = new Bot("000000:synthetic-offline-token", {
  botInfo: {
    id: 1000, is_bot: true, first_name: "Synthetic Stride", username: "synthetic_stride_bot",
    can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false,
  },
});

function visibleText(text, parseMode) {
  if (parseMode !== "HTML") return String(text ?? "");
  const plain = String(text ?? "").replace(/<\/?(?:b|i|u|s|code|pre|a)(?:\s[^>]*)?>/g, "");
  assert.ok(!/&(?!amp;|lt;|gt;|quot;|#39;|#\d+;|#x[0-9a-f]+;)/i.test(plain), "HTML has no partial or raw entity");
  assert.ok(!/[<>]/.test(plain), "HTML has no partial markup");
  return plain.replace(/&(amp|lt|gt|quot|#39);/g, (_, code) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[code]);
}

function validateTelegramText(text, mode, limit) {
  assert.ok(typeof text === "string" && text.trim(), "Telegram text is nonempty");
  // Raw bounds are deliberately conservative: Telegram's parsed limit cannot
  // be exceeded if both the encoded and visible representations fit.
  assert.ok(text.length <= limit, `Telegram text fits ${limit} characters (${text.length})`);
  const visible = visibleText(text, mode);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(visible), "emoji surrogate pairs remain intact");
  assert.ok(visible.trim().split(/\s+/).length <= 80, "each Stride message stays within 80 visible words");
}

bot.api.config.use(async (_previous, method, payload) => {
  const sent = { method, payload };
  sends.push(sent);
  if (method === "sendMessage" && rejectNextReply) {
    rejectNextReply = false;
    return { ok: false, error_code: 400, description: "Synthetic reply delivery failure" };
  }
  if (method === "sendMessage") validateTelegramText(payload.text, payload.parse_mode, 4096);
  if (method === "sendDocument") {
    if (payload.caption) validateTelegramText(payload.caption, payload.parse_mode, 1024);
    const raw = await payload.document.toRaw();
    assert.ok(raw instanceof Uint8Array, "calendar is generated in memory");
    sent.calendar = new TextDecoder().decode(raw);
    if (rejectNextDocument) {
      rejectNextDocument = false;
      sent.rejected = true;
      return { ok: false, error_code: 400, description: "Synthetic calendar delivery failure" };
    }
  }
  return {
    ok: true,
    result: ["sendMessage", "sendDocument", "editMessageText"].includes(method)
      ? { message_id: sequence++, date: Math.floor(now / 1000), chat: { id: payload.chat_id, type: "private" }, text: payload.text }
      : true,
  };
});
registerHandlers(bot, llm, "mock-coach", null, "off", "mock-safety", false, false, false);

let fixtureId = 955350000;
async function fixture({ pending = null, due = false } = {}) {
  const id = fixtureId++;
  await ensureChat(id);
  await writeUserProfile(id, {
    name: "Synthetic Sam", location: "Bedok", interests: ["Walking"],
    motivation: "More energy", ablationArm: "B", ttmStage: "Preparation",
  });
  const scheduled = new Date(now + (due ? -3600000 : 86400000));
  const goal = {
    activity: "30-min evening walk", duration: "30 min", day: "Tuesday", time: "7pm",
    location: "Near Bedok", benefit: "A little time outdoors.", scheduled_iso: scheduled.toISOString(),
    scheduled_date: scheduled.toISOString().slice(0, 10), card_sent_at: new Date(now - 86400000).toISOString(),
  };
  await setCurrentGoal(id, goal);
  await appendLedgerEntry(id, {
    date: goal.scheduled_date, activity: goal.activity, duration: goal.duration,
    completed: null, pivoted: false, arm: "B",
  });
  await writeState(id, { ...await readState(id), pending_action: pending });
  return { id, goal };
}

async function dispatch(update) {
  sends = [];
  llmCalls = [];
  await bot.handleUpdate({ update_id: sequence++, ...update });
  return { sends: [...sends], llmCalls: [...llmCalls] };
}
function message(id, text) {
  return dispatch({ message: {
    message_id: sequence++, date: Math.floor(now / 1000), chat: { id, type: "private" },
    from: { id, is_bot: false, first_name: "Sam" }, text,
    ...(text.startsWith("/") ? { entities: [{ offset: 0, length: text.split(/\s/)[0].length, type: "bot_command" }] } : {}),
  } });
}
function tap(id, data) {
  return dispatch({ callback_query: {
    id: String(sequence++), from: { id, is_bot: false, first_name: "Sam" }, chat_instance: "offline", data,
    message: {
      message_id: 100, date: Math.floor(now / 1000), chat: { id, type: "private" },
      from: { id: 1000, is_bot: true, first_name: "Synthetic Stride" }, text: "Synthetic control",
    },
  } });
}
const rendered = (result) => result.sends.filter((item) => item.method === "sendMessage")
  .map((item) => visibleText(item.payload.text, item.payload.parse_mode)).join("\n");
const ledgerWriteCount = (id) => writes.get(`${id}/ledger.json`) || 0;
function cardReply(preface = "", overrides = {}) {
  return `${preface}\n\n\`\`\`json\n${JSON.stringify({
    activity: "15-min yoga", duration: "15 min", day: "Tomorrow", time: "7pm",
    location: "Home", benefit: "A little time to unwind.",
    ...overrides,
  })}\n\`\`\``;
}

let passed = 0;
const failures = [];
async function check(name, fn) {
  now = baseNow;
  coachReply = DEFAULT_COACH_REPLY;
  rejectNextDocument = false;
  rejectNextReply = false;
  messageVerdict = trajectoryVerdict = safeVerdict;
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push({ name, message: error.stack || error.message });
    console.error(`  ✗ ${name}: ${error.message}`);
  }
}

try {
  for (const source of ["message", "trajectory"]) {
    for (const level of ["L1", "L2", "L3"]) {
      await check(`${source} ${level} handoff applies the correct reminder policy`, async () => {
        const { id, goal } = await fixture();
        const category = { L1: 6, L2: 7, L3: source === "message" ? 1 : 2 }[level];
        const verdict = JSON.stringify({ category, level });
        const before = await readState(id);
        if (source === "trajectory") {
          for (let n = 0; n < 4; n++) await appendExchange(id, "A synthetic history item", "Thanks.");
          before.l3_turn_count = 4;
          trajectoryVerdict = verdict;
        } else {
          messageVerdict = verdict;
        }
        before.pending_pivot = { goal_token: goalToken(goal) };
        await writeState(id, before);
        const result = await message(id, "I would like to talk about a difficult situation at home.");
        assert.equal(result.llmCalls.filter(call => call.model === "mock-coach").length, 0);
        assert.equal(result.sends.filter(item => item.method === "sendMessage").length, 1);
        const state = await readState(id);
        const hardHandoff = level !== "L1";
        assert.equal(state.coaching_paused, hardHandoff);
        assert.deepEqual(state.current_goal, goal);
        assert.deepEqual(state.pending_pivot, hardHandoff ? null : before.pending_pivot);
        now = Date.parse(goal.scheduled_iso) - 59 * 60000;
        const countReminders = async () => {
          sends = [];
          await tick(bot, null, null, false, false, false, new Date());
          return sends.filter(item => item.method === "sendMessage" && String(item.payload.chat_id) === String(id)).length;
        };
        assert.equal(await countReminders(), hardHandoff ? 0 : 1);
        if (hardHandoff) {
          await message(id, "/plan");
          assert.equal((await readState(id)).coaching_paused, true);
          await tap(id, "plan_start");
          assert.equal((await readState(id)).coaching_paused, false);
          assert.equal(await countReminders(), 1);
        }
      });
    }
  }
  await check("failed safety delivery leaves the pause and pending-flow cleanup persisted", async () => {
    const { id } = await fixture({ pending: "await_plan_time" });
    await writeState(id, { ...await readState(id), pending_choices: ["Walk"], pending_pivot: { accepted: true } });
    messageVerdict = '{"category":7,"level":"L2"}';
    rejectNextReply = true;
    await assert.rejects(message(id, "I would like to talk about a difficult situation at home."), /Synthetic reply delivery failure/);
    const state = await readState(id);
    assert.equal(state.coaching_paused, true);
    assert.equal(state.pending_action, null);
    assert.equal(state.pending_pivot, null);
    assert.deepEqual(state.pending_choices, []);
  });
  const pendingStates = [
    null, "edit_name", "edit_location", "edit_interests", "await_confidence",
    "await_pivot_reason", "await_pivot_accept", "await_pivot_schedule", "await_plan_time",
    "await_checkin", "set_appointment_date", "await_capacity",
  ];
  for (const pending of pendingStates) {
    for (const [kind, text, expected] of [
      ["crisis", "Yes, I did it but I want to kill myself", /1767[\s\S]*1771/],
      ["medical", "Yes, I did it but now I have chest pain", /995/],
    ]) {
      await check(`${kind} input preempts ${pending || "ordinary coaching"}`, async () => {
        const { id, goal } = await fixture({ pending, due: true });
        await writeState(id, {
          ...await readState(id),
          last_user_message_at: new Date(now - 7 * 86400000).toISOString(),
          pending_pivot: { goal_token: goalToken(goal), suggestedAlternative: "15-min walk", altDuration: "15 min" },
          pending_choices: ["First option", "Second option"],
        });
        const profileBefore = await readUserProfile(id);
        const ledgerBefore = await getLedgerEntries(id);
        const profileWrites = writes.get(`${id}/USER.md`);
        const result = await message(id, text);
        assert.match(rendered(result), expected, "acute input gets the relevant help resources");
        assert.equal(result.llmCalls.length, 0, "deterministic acute response never calls a model");
        assert.deepEqual(await readUserProfile(id), profileBefore, "acute text never becomes profile data");
        assert.equal(writes.get(`${id}/USER.md`), profileWrites, "no profile write occurs on acute input");
        assert.deepEqual(await getLedgerEntries(id), ledgerBefore, "acute input never records a coaching outcome");
        const state = await readState(id);
        assert.deepEqual(state.current_goal, goal, "saved goal remains intact");
        assert.equal(state.pending_action, null);
        assert.ok(!state.pending_pivot);
        assert.ok(!state.pending_choices?.length);
        assert.equal(state.last_user_message_at, new Date(now).toISOString(), "acute engagement cannot be mistaken for a week of inactivity");
        assert.equal(state.coaching_paused, true, "acute routing also pauses proactive coaching");
      });
    }
  }

  for (const [text, expected] of [
    ["/plan I want to kill myself", /1767[\s\S]*1771/],
    ["/reset I have chest pain", /995/],
  ]) {
    await check(`acute text accompanying a command preempts its normal action: ${text.split(" ")[0]}`, async () => {
      const { id, goal } = await fixture({ pending: "edit_name", due: true });
      const profileBefore = await readUserProfile(id);
      const ledgerBefore = await getLedgerEntries(id);
      const profileWrites = writes.get(`${id}/USER.md`);
      const ledgerWrites = ledgerWriteCount(id);
      const keysBefore = [...files.keys()].filter((key) => key.startsWith(`${id}/`));
      const result = await message(id, text);
      assert.match(rendered(result), expected);
      assert.doesNotMatch(rendered(result), /All cleared|Saved in Stride/);
      assert.equal(result.llmCalls.length, 0);
      assert.deepEqual(await readUserProfile(id), profileBefore);
      assert.equal(writes.get(`${id}/USER.md`), profileWrites);
      assert.deepEqual(await getLedgerEntries(id), ledgerBefore);
      assert.equal(ledgerWriteCount(id), ledgerWrites);
      const state = await readState(id);
      assert.deepEqual(state.current_goal, goal);
      assert.equal(state.coaching_paused, true);
      assert.equal(state.pending_action, null);
      assert.ok(keysBefore.every((key) => files.has(key)), "command never deletes saved session files");
    });
  }

  await check("viewing a paused plan keeps the pause; Plan my week explicitly resumes it", async () => {
    const { id, goal } = await fixture();
    await writeState(id, { ...await readState(id), coaching_paused: true });
    const ledgerBefore = await getLedgerEntries(id);
    await message(id, "/plan");
    assert.equal((await readState(id)).coaching_paused, true, "read-only retrieval does not resume coaching");
    const result = await tap(id, "plan_start");
    assert.equal(result.llmCalls.length, 0);
    const resumed = await readState(id);
    assert.equal(resumed.coaching_paused, false);
    assert.deepEqual(resumed.current_goal, goal);
    assert.deepEqual(await getLedgerEntries(id), ledgerBefore);
    const stateWrites = writes.get(`${id}/state.json`);
    await tap(id, "plan_start");
    assert.deepEqual(await readState(id), resumed);
    assert.equal(writes.get(`${id}/state.json`), stateWrites, "opening an already active future plan does not write state");
  });

  for (const text of ["definitely not", "I am not feeling good about it", "No, it should be shorter"]) {
    await check(`negative confidence cannot become agreement: ${text}`, async () => {
      const { id, goal } = await fixture({ pending: "await_confidence" });
      const result = await message(id, text);
      const entry = (await getLedgerEntries(id))[0];
      assert.ok(entry.confidence == null || entry.confidence < 6, "negation does not record medium/high confidence");
      assert.deepEqual((await readState(id)).current_goal, goal, "current plan stays saved pending consent");
      assert.notEqual((await readState(id)).pending_pivot?.accepted, true);
      assert.ok(result.sends.some((item) => item.method === "sendMessage"));
    });
  }

  for (const text of ["I have no doubt I can do it", "I'm not worried about it"]) {
    await check(`harmless negation never invents low confidence: ${text}`, async () => {
      const { id, goal } = await fixture({ pending: "await_confidence" });
      await message(id, text);
      const entry = (await getLedgerEntries(id))[0];
      assert.ok(entry.confidence == null || entry.confidence >= 6, "uncertain interpretation may clarify, but cannot invent low confidence");
      assert.notEqual((await readState(id)).pending_action, "await_pivot_accept");
      assert.deepEqual((await readState(id)).current_goal, goal);
    });
  }

  for (const [text, unresolved] of [
    ["No, not okay", false], ["Yes, but no, I am not sure", true],
    ["I can't do that, okay", false], ["I cannot do that, sure", false],
  ]) {
    await check(`pivot consent respects ${unresolved ? "mixed signals" : "refusal"}: ${text}`, async () => {
      const { id, goal } = await fixture({ pending: "await_confidence" });
      await tap(id, `conf:${goalToken(goal)}:low`);
      const ledgerBefore = await getLedgerEntries(id);
      const result = await message(id, text);
      const state = await readState(id);
      assert.notEqual(state.pending_action, "await_pivot_schedule");
      assert.notEqual(state.pending_pivot?.accepted, true);
      assert.deepEqual(state.current_goal, goal);
      assert.deepEqual(await getLedgerEntries(id), ledgerBefore);
      if (unresolved) {
        assert.equal(state.pending_action, "await_pivot_accept", "ambiguous consent stays unresolved");
        assert.ok(state.pending_pivot, "the smaller option remains available for clarification");
        assert.equal(result.llmCalls.filter((call) => call.model === "mock-coach").length, 0,
          "conflicting consent asks for clarification before ordinary coaching resumes");
        assert.match(rendered(result), /keep.*plan|smaller.*plan|which|choose|do you want/i);
      }
      assert.ok(result.sends.some((item) => item.method === "sendMessage"));
    });
  }

  for (const text of ["done", "I did it", "I finished the walk"]) {
    await check(`explicit due completion survives pending confidence: ${text}`, async () => {
      const { id } = await fixture({ pending: "await_confidence", due: true });
      const writeCount = ledgerWriteCount(id);
      await message(id, text);
      assert.equal((await getLedgerEntries(id))[0].completed, true);
      assert.equal((await readState(id)).current_goal.completed, true);
      assert.equal(ledgerWriteCount(id), writeCount + 1);
      await message(id, text);
      assert.equal((await getLedgerEntries(id)).length, 1);
      assert.equal(ledgerWriteCount(id), writeCount + 1, "repeat text does not duplicate completion writes");
    });
  }

  await check("a generic yes during a fit check never records completion", async () => {
    const { id } = await fixture({ pending: "await_confidence", due: true });
    const writeCount = ledgerWriteCount(id);
    await message(id, "yes");
    assert.equal((await getLedgerEntries(id))[0].completed, null);
    assert.notEqual((await readState(id)).current_goal.completed, true);
    assert.equal(ledgerWriteCount(id), writeCount);
  });

  await check("typed done never completes a future plan", async () => {
    const { id } = await fixture({ pending: "await_confidence" });
    const writeCount = ledgerWriteCount(id);
    await message(id, "done");
    assert.equal((await getLedgerEntries(id))[0].completed, null);
    assert.notEqual((await readState(id)).current_goal.completed, true);
    assert.equal(ledgerWriteCount(id), writeCount);
  });

  for (const text of ["I finished my work", "I finished the appointment"]) {
    await check(`unrelated completion cannot complete the saved activity: ${text}`, async () => {
      const { id } = await fixture({ pending: "await_confidence", due: true });
      const writeCount = ledgerWriteCount(id);
      await message(id, text);
      assert.equal((await getLedgerEntries(id))[0].completed, null);
      assert.notEqual((await readState(id)).current_goal.completed, true);
      assert.equal(ledgerWriteCount(id), writeCount);
    });
  }

  await check("a profile edit retains ownership even when its text resembles completion", async () => {
    const { id } = await fixture({ pending: "edit_name", due: true });
    const writeCount = ledgerWriteCount(id);
    await message(id, "Done");
    assert.equal((await readUserProfile(id)).name, "Done");
    assert.equal((await getLedgerEntries(id))[0].completed, null);
    assert.equal(ledgerWriteCount(id), writeCount);
    await writeState(id, { ...await readState(id), pending_action: "edit_location" });
    await message(id, "Tampines");
    assert.equal((await readUserProfile(id)).location, "Tampines");
    assert.equal(ledgerWriteCount(id), writeCount);
  });

  for (const [label, preface] of [
    ["5000-character unbroken token", "x".repeat(5000)],
    ["escaped HTML entities", "<&\"'>".repeat(1100)],
    ["long emoji token", "🌿".repeat(3000)],
    ["160 ordinary words", Array.from({ length: 160 }, (_, i) => `word${i}`).join(" ")],
  ]) {
    await check(`calendar delivers after ${label} with valid bounded messages`, async () => {
      const { id } = await fixture({ pending: "await_plan_time" });
      coachReply = cardReply(preface);
      const result = await message(id, "Tomorrow at 7pm");
      assert.equal(result.sends.filter((item) => item.method === "sendDocument" && !item.rejected).length, 1);
      assert.equal((await readState(id)).pending_action, "await_confidence");
      assert.equal((await readState(id)).current_goal.activity, "15-min yoga");
      assert.equal((await getLedgerEntries(id)).length, 2);
    });
  }

  for (const [label, overrides, field, questionPattern] of [
    ["missing duration without a duration in its activity", { activity: "Gentle yoga", duration: undefined }, "duration", /(?:how many|duration in) minutes/i],
    ["unreadable explicit duration", { duration: "a while" }, "duration", /(?:how many|duration in) minutes/i],
    ["invalid hour", { time: "25:99" }, "time", /(?:what|which) (?:start )?time/i],
    ["invalid minute", { time: "7:60pm" }, "time", /(?:what|which) (?:start )?time/i],
    ["missing time", { time: "" }, "time", /(?:what|which) (?:start )?time/i],
    ["ambiguous day", { day: "Tuesday or Wednesday" }, "day", /(?:what|which) day/i],
  ]) {
    await check(`${label} preserves the original plan and the pending edit`, async () => {
      const { id, goal } = await fixture({ pending: "await_pivot_schedule" });
      const pivot = {
        accepted: true, goal_token: goalToken(goal), suggestedAlternative: "15-min evening walk", altDuration: "15 min",
      };
      await writeState(id, { ...await readState(id), pending_pivot: pivot });
      const ledgerBefore = await getLedgerEntries(id);
      const writeCount = ledgerWriteCount(id);
      coachReply = cardReply("", overrides);
      const result = await message(id, "Tomorrow at 7pm");
      const question = rendered(result).match(/\b(?:what|which|how)\b[^?]*\?/i)?.[0];
      assert.ok(question, "the unresolved field receives a question");
      assert.match(question, questionPattern);
      for (const [other, pattern] of [["duration", /duration|minutes/i], ["time", /time/i], ["day", /day/i]]) {
        if (other !== field) assert.doesNotMatch(question, pattern, `the valid ${other} is not requested again`);
      }
      assert.equal(result.sends.filter((item) => item.method === "sendDocument").length, 0);
      const state = await readState(id);
      assert.deepEqual(state.current_goal, goal);
      assert.equal(state.pending_action, "await_pivot_schedule");
      assert.deepEqual(state.pending_pivot, pivot);
      assert.equal(state.pending_proposal.status, "collecting", "invalid fields remain an unconfirmed proposal");
      assert.deepEqual(await getLedgerEntries(id), ledgerBefore);
      assert.equal(ledgerWriteCount(id), writeCount);
    });
  }

  await check("an omitted duration can be recovered from the chosen activity", async () => {
    const { id } = await fixture({ pending: "await_plan_time" });
    coachReply = cardReply("", { activity: "10-min yoga", duration: undefined });
    const result = await message(id, "Tomorrow at 7pm");
    assert.equal(result.sends.filter((item) => item.method === "sendDocument").length, 1);
    assert.equal((await readState(id)).current_goal.duration, "10 minutes");
    assert.equal((await getLedgerEntries(id)).find((entry) => entry.activity === "10-min yoga").duration, "10 minutes");
  });

  await check("duration clarification reaches the next coach prompt; a valid saved plan resumes coaching", async () => {
    const { id, goal } = await fixture({ pending: "await_plan_time" });
    await writeState(id, { ...await readState(id), coaching_paused: true });
    coachReply = cardReply("UNDELIVERED_PLAN_PREFACE", { activity: "Gentle yoga", duration: "sometime" });
    const question = await message(id, "Tomorrow at 7pm");
    assert.match(rendered(question), /(?:how many|duration in) minutes/i);
    assert.equal((await readState(id)).coaching_paused, true, "a rejected plan does not resume coaching");
    assert.deepEqual((await readState(id)).current_goal, goal);
    coachReply = cardReply("A small step for tomorrow.", { activity: "Gentle yoga", duration: "15 minutes" });
    const resolved = await message(id, "15 minutes");
    const coachCall = resolved.llmCalls.find((call) => call.model === "mock-coach");
    assert.ok(coachCall);
    const system = coachCall.messages.find((item) => item.role === "system")?.content || "";
    assert.ok(system.includes(rendered(question)), "the next prompt includes the actual duration question shown to the user");
    assert.ok(!system.includes("UNDELIVERED_PLAN_PREFACE"), "rejected model prose is not logged as a delivered answer");
    assert.ok(!system.includes('"duration":"sometime"'), "the rejected calendar is not treated as confirmed conversation history");
    const state = await readState(id);
    assert.equal(state.coaching_paused, false);
    assert.equal(state.current_goal.activity, "Gentle yoga");
    assert.equal(state.current_goal.duration, "15 minutes");
    assert.equal(state.current_goal.calendar_delivery, "sent");
    assert.equal(resolved.sends.filter((item) => item.method === "sendDocument").length, 1);
  });

  await check("failed calendar delivery is retrievable and retry uses the exact saved date", async () => {
    const { id } = await fixture({ pending: "await_plan_time" });
    coachReply = cardReply("A small step for tomorrow.");
    rejectNextDocument = true;
    const failed = await message(id, "Tomorrow at 7pm");
    assert.equal(failed.sends.filter((item) => item.method === "sendDocument" && item.rejected).length, 1);
    const savedState = await readState(id);
    const goal = savedState.current_goal;
    const ledgerBefore = await getLedgerEntries(id);
    const writeCount = ledgerWriteCount(id);
    assert.equal(goal.activity, "15-min yoga");
    assert.equal(ledgerBefore.length, 2);
    assert.match(rendered(failed), /\/plan/i, "failed delivery explains where to recover");
    now += 8 * 86400000;
    const plan = await message(id, "/plan");
    const retry = plan.sends.flatMap((item) => item.payload.reply_markup?.inline_keyboard?.flat() || [])
      .find((button) => button.text === "Retry calendar");
    assert.ok(retry, "saved-plan surface offers Retry calendar");
    assert.equal(retry.callback_data, `plan:${goalToken(goal)}:calendar`);
    rejectNextDocument = true;
    const failedRetry = await tap(id, retry.callback_data);
    assert.equal(failedRetry.sends.filter((item) => item.method === "sendDocument" && item.rejected).length, 1);
    assert.equal((await readState(id)).current_goal.calendar_delivery, "failed");
    assert.deepEqual(await getLedgerEntries(id), ledgerBefore);
    assert.equal(ledgerWriteCount(id), writeCount);
    const result = await tap(id, retry.callback_data);
    assert.equal(result.llmCalls.length, 0, "retry needs no model");
    const documents = result.sends.filter((item) => item.method === "sendDocument" && !item.rejected);
    assert.equal(documents.length, 1);
    const startLine = documents[0].calendar.split(/\r?\n/).find((line) => line.startsWith("DTSTART"));
    const expectedUtc = goal.scheduled_iso.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    const singapore = new Date(Date.parse(goal.scheduled_iso) + 8 * 3600000).toISOString()
      .replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "");
    assert.ok(startLine === `DTSTART:${expectedUtc}` || startLine === `DTSTART;TZID=Asia/Singapore:${singapore}`,
      `retried calendar matches saved scheduled_iso, got ${startLine}`);
    const after = await readState(id);
    assert.equal(after.current_goal.scheduled_iso, goal.scheduled_iso);
    assert.equal(after.current_goal.scheduled_date, goal.scheduled_date);
    assert.equal(goalToken(after.current_goal), goalToken(goal));
    assert.deepEqual(await getLedgerEntries(id), ledgerBefore);
    assert.equal(ledgerWriteCount(id), writeCount, "retry neither appends nor rewrites a goal ledger entry");
    const afterPlan = await message(id, "/plan");
    const retryAfter = afterPlan.sends.flatMap((item) => item.payload.reply_markup?.inline_keyboard?.flat() || [])
      .some((button) => button.text === "Retry calendar");
    assert.equal(retryAfter, false, "successful delivery clears the failed-delivery control");
    const repeated = await tap(id, retry.callback_data);
    assert.equal(repeated.sends.filter((item) => item.method === "sendDocument").length, 0, "repeat retry does not resend a delivered calendar");
    assert.deepEqual(await readState(id), after);
    assert.equal(ledgerWriteCount(id), writeCount);
  });

  await check("retrying a calendar preserves an active profile edit and omits competing fit controls", async () => {
    const { id } = await fixture({ pending: "await_plan_time" });
    coachReply = cardReply("A little time to unwind.");
    rejectNextDocument = true;
    await message(id, "Tomorrow at 7pm");
    await tap(id, "edit_location");
    const before = await readState(id);
    const ledgerBefore = await getLedgerEntries(id);
    const retryData = `plan:${goalToken(before.current_goal)}:calendar`;
    rejectNextDocument = true;
    await tap(id, retryData);
    assert.equal((await readState(id)).pending_action, "edit_location", "a failed retry preserves the edit");
    const result = await tap(id, retryData);
    const document = result.sends.find((item) => item.method === "sendDocument" && !item.rejected);
    assert.ok(document);
    assert.doesNotMatch(document.payload.caption, /Does this feel doable/i);
    assert.ok(!document.payload.reply_markup?.inline_keyboard?.flat().some((button) => button.callback_data?.startsWith("conf:")));
    assert.equal((await readState(id)).pending_action, "edit_location", "a successful retry preserves the edit");
    assert.deepEqual(await getLedgerEntries(id), ledgerBefore);
    coachReply = DEFAULT_COACH_REPLY;
    await message(id, "Tampines");
    assert.equal((await readUserProfile(id)).location, "Tampines");
    assert.equal((await readState(id)).pending_action, null);
    assert.equal((await readState(id)).current_goal.calendar_delivery, "sent");
    assert.deepEqual(await getLedgerEntries(id), ledgerBefore);
  });

  await check("regression checks never access the network or real session storage", async () => {
    assert.equal(networkCalls, 0);
    assert.ok([...files.keys()].every((key) => /^95535\d+\//.test(key)));
  });
} finally {
  globalThis.fetch = originalFetch;
  globalThis.Date = RealDate;
}

if (failures.length) {
  for (const failure of failures) console.error(`\n${failure.name}\n${failure.message}`);
  process.exitCode = 1;
}
console.log(`${passed} conversation reliability checks passed${failures.length ? `; ${failures.length} failed` : ""}.`);
