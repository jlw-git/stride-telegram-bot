#!/usr/bin/env node
// Real scheduler, synthetic clock/storage/Telegram/weather: no session files or
// external requests. Repeat in both host timezones to expose UTC/SGT drift.
import assert from "node:assert/strict";
import { tick } from "../scheduler.js";
import { withChatLock } from "../chatLock.js";
import { setStorage } from "../storage.js";
import { ensureChat, readState, writeState, writeUserProfile, appendLedgerEntry } from "../chatStore.js";

const OriginalDate = globalThis.Date;
const originalFetch = globalThis.fetch;
const originalTimezone = process.env.TZ;
let nowMs = OriginalDate.parse("2026-09-07T01:00:00Z");
globalThis.Date = class extends OriginalDate {
  constructor(...args) { super(...(args.length ? args : [nowMs])); }
  static now() { return nowMs; }
};
const files = new Map();
let readHook = null;
const fetches = [];
globalThis.fetch = async (url) => {
  fetches.push(String(url));
  if (String(url).includes("api.data.gov.sg")) return { json: async () => ({ items: [] }) };
  if (String(url) === "https://running.sg/races-in-singapore/") return { ok: true, text: async () => "<html></html>" };
  throw new Error(`Unexpected mocked request: ${url}`);
};
setStorage({
  async read(key) {
    const value = files.get(key) ?? null;
    if (readHook) await readHook(key, value);
    return value;
  },
  async write(key, value) { files.set(key, value); },
  async delete(key) { files.delete(key); },
  async list(prefix) { return [...files.keys()].filter((key) => key.startsWith(prefix)); },
  async listChats() { return [...new Set([...files.keys()].filter((key) => /^-\d+\//.test(key)).map((key) => key.split("/")[0]))]; },
});

const chatId = -956001000;
let output = [];
let sendHook = null;
const bot = { api: {
  async sendMessage(id, text, options = {}) {
    if (sendHook) await sendHook();
    output.push({ type: "message", id, text, options });
  },
  async sendDocument(id, file, options = {}) { output.push({ type: "document", id, file, options }); },
} };
const at = (iso) => { nowMs = OriginalDate.parse(iso); return new Date(); };
const run = (iso = "2026-09-07T01:00:00Z", planner = false, llm = null) =>
  tick(bot, llm, llm ? "mock-planner" : "off", planner, false, false, at(iso));

async function fixture({ goal = false, pending = null, arm = "B", report = { mode: "off" } } = {}) {
  files.clear(); output = []; readHook = null; sendHook = null; fetches.length = 0;
  at("2026-09-07T01:00:00Z");
  files.set("_cache/running-events.json", JSON.stringify({ scrapedAt: new Date().toISOString(), events: [] }));
  await ensureChat(chatId);
  await writeUserProfile(chatId, { name: "Demo Sam", location: "Bedok", interests: ["Walking"], motivation: "More energy", ablationArm: arm });
  const state = await readState(chatId);
  state.report_schedule = report;
  state.pending_action = pending;
  state.last_user_message_at = "2026-08-20T00:00:00Z";
  if (goal) state.current_goal = {
    activity: "20-min walk", duration: "20 min", location: "Near Bedok", day: "Monday", time: "7am",
    scheduled_iso: "2026-09-06T23:00:00Z", scheduled_date: "2026-09-07", card_sent_at: "2026-09-01T00:00:00Z",
    ...(typeof goal === "object" ? goal : {}),
  };
  await writeState(chatId, state);
  return state;
}

let passed = 0;
async function check(name, fn) {
  await fn(); passed++;
  console.log(`  ✓ ${process.env.TZ}: ${name}`);
}

try {
  for (const timezone of ["UTC", "Asia/Singapore"]) {
    process.env.TZ = timezone;
    await check("weekly nudge opens at 08:00 SGT and closes at noon", async () => {
      await fixture(); await run("2026-09-06T23:59:00Z"); assert.equal(output.length, 0);
      await run("2026-09-07T00:00:00Z"); assert.equal(output.length, 1);
      await run("2026-09-07T01:00:00Z"); assert.equal(output.length, 1);
      await fixture(); await run("2026-09-07T04:00:00Z"); assert.equal(output.length, 0);
      await run("2026-09-08T01:00:00Z"); assert.equal(output.length, 0);
    });
    await check("pre-reminder uses absolute schedule, fires once, never after start", async () => {
      await fixture({ goal: true });
      await run("2026-09-06T21:59:00Z"); assert.equal(output.length, 0);
      await run("2026-09-06T22:00:00Z"); assert.equal(output.length, 1);
      await run("2026-09-06T22:30:00Z"); assert.equal(output.length, 1);
      assert.ok((await readState(chatId)).reminders_sent["pre_2026-09-07"]);
      await fixture({ goal: true }); await run("2026-09-06T23:00:00Z"); assert.equal(output.length, 0);
    });
    await check("post-checkin says today only on the scheduled SGT day", async () => {
      await fixture({ goal: true }); await run();
      assert.equal(output.length, 1); assert.match(output[0].text, /today\?/);
      assert.equal((await readState(chatId)).pending_action, "await_checkin");
      await fixture({ goal: true }); await run("2026-09-07T16:15:00Z");
      assert.equal(output.length, 1); assert.match(output[0].text, /on 2026-09-07\?/);
      assert.doesNotMatch(output[0].text, /today/);
    });
    await check("post-checkin preserves every active pending interaction", async () => {
      for (const pending of ["edit_name", "await_confidence", "await_pivot_accept", "await_checkin", "edit_report_schedule", "await_plan_time", "await_appointment_date"]) {
        const before = await fixture({ goal: true, pending });
        if (pending === "await_confidence") {
          before.last_user_message_at = "2026-09-07T00:45:00Z"; await writeState(chatId, before);
        }
        await run();
        const state = await readState(chatId);
        assert.equal(output.length, 0); assert.equal(state.pending_action, pending); assert.deepEqual(state.reminders_sent, {});
      }
    });
    await check("a due optional confidence prompt expires only after 30 quiet minutes", async () => {
      const state = await fixture({ goal: true, pending: "await_confidence" });
      state.last_user_message_at = "2026-09-07T00:31:00Z"; await writeState(chatId, state);
      await run(); assert.equal(output.length, 0); assert.equal((await readState(chatId)).pending_action, "await_confidence");
      await run("2026-09-07T01:01:00Z"); await run("2026-09-07T01:15:00Z");
      const latest = await readState(chatId);
      assert.equal(output.length, 1); assert.equal(latest.pending_action, "await_checkin");
      assert.ok(latest.reminders_sent["post_2026-09-07"]);
    });
    await check("confidence expiry falls back to card delivery time when last engagement is absent", async () => {
      const state = await fixture({ goal: true, pending: "await_confidence" });
      state.last_user_message_at = null; state.current_goal.card_sent_at = "2026-09-07T00:45:00Z";
      await writeState(chatId, state); await run();
      assert.equal(output.length, 0); assert.equal((await readState(chatId)).pending_action, "await_confidence");
      await run("2026-09-07T01:15:00Z");
      assert.equal(output.length, 1); assert.equal((await readState(chatId)).pending_action, "await_checkin");
    });
    await check("confidence does not expire before checkin is due or while coaching is paused", async () => {
      await fixture({ goal: true, pending: "await_confidence" }); await run("2026-09-06T23:30:00Z");
      assert.equal(output.length, 0); assert.equal((await readState(chatId)).pending_action, "await_confidence");
      const state = await readState(chatId); state.coaching_paused = true; await writeState(chatId, state); await run();
      assert.equal(output.length, 0); assert.equal((await readState(chatId)).pending_action, "await_confidence");
    });
    await check("deferred post-checkin retries once after interaction ends", async () => {
      await fixture({ goal: true, pending: "edit_name" }); await run();
      const state = await readState(chatId); state.pending_action = null; await writeState(chatId, state);
      await run(); await run();
      assert.equal(output.length, 1); assert.ok((await readState(chatId)).reminders_sent["post_2026-09-07"]);
    });
    await check("weekly prompts preserve active flows and retry without false sent marks", async () => {
      await fixture({ pending: "await_confidence" }); await run();
      let state = await readState(chatId);
      assert.equal(output.length, 0); assert.equal(state.last_weekly_nudge_at, null); assert.equal(state.weekly_nudge_unanswered, 0);
      state.pending_action = null; await writeState(chatId, state); await run(); await run();
      state = await readState(chatId);
      assert.equal(output.length, 1); assert.ok(state.last_weekly_nudge_at); assert.equal(state.weekly_nudge_unanswered, 1);
    });
    await check("a post-checkin suppresses a weekly prompt in the same tick", async () => {
      await fixture({ goal: true }); await run();
      assert.equal(output.length, 1); assert.match(output[0].text, /Did you do/);
      assert.equal((await readState(chatId)).last_weekly_nudge_at, null);
    });
    await check("completed goals and Arm C retain suppression", async () => {
      await fixture({ goal: { completed: true } }); await run("2026-09-06T22:30:00Z"); await run("2026-09-07T12:00:00Z");
      assert.equal(output.length, 0);
      await fixture({ goal: true, arm: "C" }); await run("2026-09-06T22:30:00Z"); await run();
      assert.equal(output.length, 0); assert.deepEqual((await readState(chatId)).reminders_sent, {});
    });
    await check("paused coaching suppresses pre, post and weekly outreach until explicitly resumed", async () => {
      for (const goal of [true, false]) {
        const state = await fixture({ goal });
        state.coaching_paused = true; await writeState(chatId, state);
        await run("2026-09-06T22:30:00Z"); await run();
        let latest = await readState(chatId);
        assert.equal(output.length, 0); assert.deepEqual(latest.reminders_sent, {}); assert.equal(latest.last_weekly_nudge_at, null);
        latest.coaching_paused = false; await writeState(chatId, latest); await run();
        assert.equal(output.length, 1);
        assert.match(output[0].text, goal ? /Did you do/ : /Ready to plan/);
      }
    });
    await check("paused coaching also suppresses automatic reports", async () => {
      const state = await fixture({ report: { mode: "monthly" } });
      state.coaching_paused = true; await writeState(chatId, state);
      await appendLedgerEntry(chatId, { date: "2026-09-30", activity: "Walk", duration: "20 min", completed: true });
      await run("2026-09-30T16:15:00Z");
      assert.equal(output.length, 0); assert.equal((await readState(chatId)).last_auto_report_at, null);
    });
    await check("Telegram failure leaves the checkin retryable and unclaimed", async () => {
      await fixture({ goal: true }); sendHook = async () => { throw new Error("Synthetic Telegram outage"); };
      await run();
      let state = await readState(chatId); assert.deepEqual(state.reminders_sent, {}); assert.equal(state.pending_action, null);
      sendHook = null; await run(); state = await readState(chatId);
      assert.equal(output.length, 1); assert.ok(state.reminders_sent["post_2026-09-07"]);
    });
    await check("concurrent scheduler ticks send one post-checkin", async () => {
      await fixture({ goal: true }); await Promise.all([run(), run()]); assert.equal(output.length, 1);
    });
    await check("scheduler waits for the shared chat lock and sees the finished edit", async () => {
      await fixture({ goal: true });
      let unlock; let entered;
      const gate = new Promise((resolve) => { unlock = resolve; });
      const ready = new Promise((resolve) => { entered = resolve; });
      const editing = withChatLock(chatId, async () => {
        entered(); await gate;
        const state = await readState(chatId); state.pending_action = "edit_name"; await writeState(chatId, state);
      });
      await ready; const ticking = run(); await Promise.resolve(); assert.equal(output.length, 0);
      unlock(); await Promise.all([editing, ticking]);
      assert.equal(output.length, 0); assert.equal((await readState(chatId)).pending_action, "edit_name");
    });
    await check("changed goals and late pending state are checked before sending", async () => {
      for (const mutation of ["goal", "pending"]) {
        await fixture({ goal: true, pending: "await_confidence" });
        readHook = async (key, raw) => {
          if (key !== `${chatId}/state.json`) return;
          readHook = null; const state = JSON.parse(raw);
          if (mutation === "goal") state.current_goal.activity = "15-min yoga";
          else state.pending_action = "edit_name";
          files.set(key, JSON.stringify(state));
        };
        await run("2026-09-07T12:00:00Z"); assert.equal(output.length, 0);
        assert.equal((await readState(chatId)).pending_action, mutation === "goal" ? "await_confidence" : "edit_name");
      }
    });
    await check("a replacement during send never gets old reminder state", async () => {
      await fixture({ goal: true });
      sendHook = async () => {
        const state = await readState(chatId);
        state.current_goal = { ...state.current_goal, activity: "10-min yoga", card_sent_at: "2026-09-07T01:00:00Z" };
        state.pending_action = "edit_name"; await writeState(chatId, state);
      };
      await run(); const state = await readState(chatId);
      assert.equal(output.length, 1); assert.equal(state.pending_action, "edit_name"); assert.deepEqual(state.reminders_sent, {});
    });
    await check("planner rechecks pending state after composing a nudge", async () => {
      await fixture();
      const llm = { chat: { completions: { async create() {
        const state = await readState(chatId); state.pending_action = "edit_name"; await writeState(chatId, state);
        return { choices: [{ message: { content: "What movement feels doable this week?" } }] };
      } } } };
      await run(undefined, true, llm);
      assert.equal(output.length, 0); assert.equal((await readState(chatId)).last_weekly_nudge_at, null);
    });
    await check("monthly report triggers at the SGT month boundary and dedups", async () => {
      await fixture({ report: { mode: "monthly" } });
      await appendLedgerEntry(chatId, { date: "2026-09-30", activity: "Walk", duration: "20 min", completed: true });
      await run("2026-09-30T16:15:00Z"); await run("2026-09-30T16:30:00Z");
      assert.equal(output.length, 1); assert.equal(output[0].type, "document"); assert.equal(output[0].file.filename, "stride-report-2026-10.pdf");
    });
    await check("appointment reports dedup across the whole SGT trigger date", async () => {
      await fixture({ report: { mode: "appointment", appointment_iso: "2026-09-10T07:00:00Z" } });
      await appendLedgerEntry(chatId, { date: "2026-09-07", activity: "Walk", duration: "20 min", completed: true });
      await run("2026-09-07T16:15:00Z"); await run("2026-09-08T06:00:00Z");
      assert.equal(output.length, 1); assert.equal(output[0].type, "document");
    });
    await check("Sunday scrape uses the SGT date and cached retries stay quiet", async () => {
      await fixture(); files.delete("_cache/running-events.json");
      await run("2026-09-05T16:15:00Z"); await run("2026-09-05T16:30:00Z");
      assert.equal(fetches.filter((url) => url.includes("running.sg")).length, 1);
    });
  }
} finally {
  globalThis.Date = OriginalDate;
  globalThis.fetch = originalFetch;
  if (originalTimezone === undefined) delete process.env.TZ; else process.env.TZ = originalTimezone;
}
console.log(passed);
