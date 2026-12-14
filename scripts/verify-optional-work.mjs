#!/usr/bin/env node
// Deferred model/Telegram fixtures prove lock release, lifetime ownership, and
// stale-result protection. In-memory storage only; no external requests.
import assert from "node:assert/strict";
import { setStorage } from "../storage.js";
import { withChatLock } from "../chatLock.js";
import { withOptionalChatWork, scheduleEventSuggestion, invalidateOptionalWork } from "../optionalWork.js";
import { consolidateMemory, consolidateArchives } from "../memoryAgent.js";
import { tick } from "../scheduler.js";
import {
  ensureChat, readState, writeState, appendExchange, readNotes, writeNotes, writeUserProfile,
} from "../chatStore.js";

const files = new Map();
const chatId = -960001;
let failWrite = null;
let readHook = null;
setStorage({
  async read(key) {
    const value = files.get(key) ?? null;
    readHook?.(key, value);
    return value;
  },
  async write(key, value) {
    if (failWrite?.(key)) throw new Error("Synthetic storage failure");
    files.set(key, value);
  },
  async delete(key) { files.delete(key); },
  async list(prefix) { return [...files.keys()].filter((key) => key.startsWith(prefix)); },
  async listChats() { return [String(chatId)]; },
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Expected progress while optional work was stalled")), 1000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function delayedModel(facts = ["prefers evenings"]) {
  const entered = deferred();
  const release = deferred();
  let calls = 0;
  return {
    entered, release,
    get calls() { return calls; },
    llm: { chat: { completions: { async create() {
      calls++;
      entered.resolve();
      await release.promise;
      return { choices: [{ message: { content: JSON.stringify(facts) } }] };
    } } } },
  };
}
async function fixture() {
  files.clear();
  failWrite = null;
  readHook = null;
  await ensureChat(chatId);
  await writeUserProfile(chatId, { name: "Demo Sam", location: "Bedok", interests: ["Walking"], motivation: "More energy", ablationArm: "C" });
  await writeNotes(chatId, ["likes quiet parks"]);
  await appendExchange(chatId, "I usually prefer a gentle walk around a quiet park near home, where I can relax after work in the evening.", "A gentle walk near home sounds like an easy way to unwind after work. Which day and time would fit?");
  const state = await readState(chatId);
  Object.assign(state, {
    current_goal: {
      activity: "walk", duration: "15 min", location: "Near Bedok", day: "Tuesday", time: "7pm",
      card_sent_at: "2026-09-01T00:00:00Z", scheduled_iso: "2026-09-08T11:00:00Z", completed: false,
      calendar_delivery: "sent",
    },
    last_user_message_at: "2026-09-01T00:00:00Z", pending_action: "await_confidence",
    report_schedule: { mode: "off" },
  });
  await writeState(chatId, state);
  return state;
}
async function delayedSuggestion() {
  const state = await fixture();
  const entered = deferred();
  const release = deferred();
  const sent = [];
  const ctx = { async reply(text) { sent.push(text); } };
  let settled = false;
  const task = withOptionalChatWork(ctx, chatId, () => {
    scheduleEventSuggestion(ctx, chatId, state, async () => {
      entered.resolve();
      await release.promise;
      return "A synthetic group walk";
    });
    return "calendar delivered";
  }).finally(() => { settled = true; });
  await bounded(entered.promise);
  return { sent, release, task, get settled() { return settled; } };
}

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

await check("stalled scout retains original lifetime but next interaction completes and cancels old suggestion", async () => {
  const delayed = await delayedSuggestion();
  try {
    assert.equal(delayed.settled, false);
    // Deliberately leave all persistent state unchanged: a newer /plan view
    // must cancel the old optional response, even with identical timestamps.
    const next = await bounded(withOptionalChatWork({}, chatId, async () => "next reply"));
    assert.equal(next, "next reply");
    assert.equal(delayed.settled, false);
  } finally {
    delayed.release.resolve();
    assert.equal(await delayed.task, "calendar delivered");
  }
  assert.deepEqual(delayed.sent, []);
});

await check("stateless command invalidates old suggestion without a new work scope", async () => {
  const delayed = await delayedSuggestion();
  invalidateOptionalWork(chatId);
  delayed.release.resolve();
  await delayed.task;
  assert.deepEqual(delayed.sent, []);
});

for (const [name, mutate] of [
  ["goal version", (s) => { s.current_goal.card_sent_at = "2026-09-02T00:00:00Z"; }],
  ["goal completion", (s) => { s.current_goal.completed = true; }],
  ["engagement", (s) => { s.last_user_message_at = "2026-09-02T00:00:00Z"; }],
  ["pending action", (s) => { s.pending_action = "edit_name"; }],
  ["pending choice", (s) => { s.pending_choices = ["A", "B"]; }],
  ["choice version", (s) => { s.pick_turn++; }],
  ["pending pivot", (s) => { s.pending_pivot = { accepted: true }; }],
  ["coaching pause", (s) => { s.coaching_paused = true; }],
]) {
  await check(`changed ${name} discards scout without relying on the local interaction token`, async () => {
    const delayed = await delayedSuggestion();
    try {
      await bounded(withChatLock(chatId, async () => {
        const state = await readState(chatId);
        mutate(state);
        await writeState(chatId, state);
      }));
    } finally {
      delayed.release.resolve();
      await delayed.task;
    }
    assert.deepEqual(delayed.sent, []);
  });
}

await check("valid delayed suggestion reacquires chat lock before delivery", async () => {
  const delayed = await delayedSuggestion();
  const locked = deferred();
  const unlock = deferred();
  const competing = withChatLock(chatId, async () => { locked.resolve(); await unlock.promise; });
  await bounded(locked.promise);
  delayed.release.resolve();
  await Promise.resolve();
  assert.deepEqual(delayed.sent, []);
  unlock.resolve();
  await Promise.all([competing, delayed.task]);
  assert.equal(delayed.sent.length, 1);
  assert.equal(delayed.sent[0], "A synthetic group walk");
});

await check("requested discovery failure gives a retry path and releases its lock", async () => {
  const state = await fixture();
  const sent = [];
  const ctx = { async reply(text, options) { sent.push({ text, options }); } };
  const result = await withOptionalChatWork(ctx, chatId, () => {
    scheduleEventSuggestion(ctx, chatId, state, async () => { throw new Error("Synthetic discovery failure"); });
    return "calendar delivered";
  });
  assert.equal(result, "calendar delivered");
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /couldn’t check.*\/groups/i);
  assert.deepEqual(sent[0].options, { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  assert.equal(await bounded(withChatLock(chatId, () => "released")), "released");
});

for (const goalState of ["absent", "completed"]) {
  await check(`requested groups work with an unchanged ${goalState} goal and preserve pending state`, async () => {
    const state = await fixture();
    state.current_goal = goalState === "absent" ? null : { ...state.current_goal, completed: true };
    state.pending_action = "edit_name";
    await writeState(chatId, state);
    const before = await readState(chatId);
    const sent = [];
    const saved = [];
    const ctx = { async reply(text, options) { sent.push({ text, options }); } };
    await withOptionalChatWork(ctx, chatId, () => {
      scheduleEventSuggestion(ctx, chatId, state, async () => "<b>Walk Crew</b>", async (text) => saved.push(text));
    });
    assert.deepEqual(sent, [{ text: "<b>Walk Crew</b>", options: { parse_mode: "HTML", link_preview_options: { is_disabled: true } } }]);
    assert.deepEqual(saved, ["<b>Walk Crew</b>"]);
    assert.deepEqual(await readState(chatId), before);
  });
}

await check("requested discovery empty state is visible and passed to memory hook", async () => {
  const state = await fixture();
  const sent = [];
  const saved = [];
  const ctx = { async reply(text) { sent.push(text); } };
  await withOptionalChatWork(ctx, chatId, () => {
    scheduleEventSuggestion(ctx, chatId, state, async () => null, async (text) => saved.push(text));
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /couldn’t find.*another activity or neighbourhood/i);
  assert.deepEqual(saved, sent);
});

await check("paused originating request skips discovery entirely", async () => {
  const state = await fixture();
  state.coaching_paused = true;
  await writeState(chatId, state);
  let calls = 0;
  const ctx = { async reply() { throw new Error("Paused request must not send"); } };
  await withOptionalChatWork(ctx, chatId, () => {
    scheduleEventSuggestion(ctx, chatId, state, async () => { calls++; return "No"; });
  });
  assert.equal(calls, 0);
});

await check("a failed Telegram delivery does not append discovery memory", async () => {
  const state = await fixture();
  let remembered = false;
  const ctx = { async reply() { throw new Error("Synthetic Telegram failure"); } };
  await withOptionalChatWork(ctx, chatId, () => {
    scheduleEventSuggestion(ctx, chatId, state, async () => "Walk Crew", async () => { remembered = true; });
  });
  assert.equal(remembered, false);
  assert.equal(await bounded(withChatLock(chatId, () => "released")), "released");
});

for (const [name, mutate] of [
  ["new conversation", () => appendExchange(chatId, "Actually, mornings fit better now.", "Got it.")],
  ["edited notes", () => writeNotes(chatId, ["prefers mornings now"])],
  ["edited profile", () => writeUserProfile(chatId, { location: "Tampines" })],
  ["daily rollover", () => { files.set(`${chatId}/MEMORY.md`, "A fresh day"); }],
  ["consolidation stamp", async () => {
    const state = await readState(chatId); state.last_memory_consolidation_at = "2026-09-02T00:00:00Z"; await writeState(chatId, state);
  }],
  ["coaching pause", async () => {
    const state = await readState(chatId); state.coaching_paused = true; await writeState(chatId, state);
  }],
]) {
  await check(`daily memory rejects stale ${name} and preserves newer storage`, async () => {
    await fixture();
    const model = delayedModel();
    const task = consolidateMemory(chatId, model.llm, "mock-memory");
    await bounded(model.entered.promise);
    let expected;
    try {
      await bounded(withChatLock(chatId, mutate));
      expected = new Map(files);
    } finally {
      model.release.resolve();
    }
    assert.equal((await task).reason, "stale_snapshot");
    assert.deepEqual(files, expected);
  });
}

await check("stable daily memory commits notes while preserving unrelated latest state", async () => {
  await fixture();
  const model = delayedModel();
  const task = consolidateMemory(chatId, model.llm, "mock-memory");
  await bounded(model.entered.promise);
  try {
    await bounded(withChatLock(chatId, async () => {
      const state = await readState(chatId); state.pending_action = "edit_location"; await writeState(chatId, state);
    }));
  } finally {
    model.release.resolve();
  }
  assert.equal((await task).consolidated, true);
  assert.deepEqual(await readNotes(chatId), ["likes quiet parks", "prefers evenings"]);
  const state = await readState(chatId);
  assert.equal(state.pending_action, "edit_location");
  assert.ok(state.last_memory_consolidation_at);
});

await check("failed notes write leaves daily work unstamped and retryable", async () => {
  await fixture();
  const model = delayedModel();
  const task = consolidateMemory(chatId, model.llm, "mock-memory");
  await bounded(model.entered.promise);
  failWrite = (key) => key.endsWith("/USER.md");
  model.release.resolve();
  try { await assert.rejects(task, /Synthetic storage failure/); } finally { failWrite = null; }
  assert.equal((await readState(chatId)).last_memory_consolidation_at, null);
});

for (const [name, mutate] of [
  ["archive source", () => { files.set(`${chatId}/memory/2026-08-01.md`, "Corrected history"); }],
  ["deleted archive", () => { files.delete(`${chatId}/memory/2026-08-01.md`); }],
  ["new conversation", () => appendExchange(chatId, "My routine changed.", "Got it.")],
  ["edited notes", () => writeNotes(chatId, ["prefers mornings now"])],
  ["archive progress", async () => {
    const state = await readState(chatId); state.archives_consolidated_through = "2026-08-02"; await writeState(chatId, state);
  }],
]) {
  await check(`archive memory rejects stale ${name} without overwriting progress`, async () => {
    await fixture();
    files.set(`${chatId}/memory/2026-08-01.md`, "The user prefers an evening walk.");
    const model = delayedModel();
    const task = consolidateArchives(chatId, model.llm, "mock-memory");
    await bounded(model.entered.promise);
    let expected;
    try {
      await bounded(withChatLock(chatId, mutate));
      expected = new Map(files);
    } finally {
      model.release.resolve();
    }
    assert.equal((await task).reason, "stale_snapshot");
    assert.deepEqual(files, expected);
  });
}

await check("scheduler releases memory model lock, awaits its lifetime, and deduplicates overlapping ticks", async () => {
  await fixture();
  const model = delayedModel();
  const bot = { api: {
    async sendMessage() { throw new Error("No reminder is due in this fixture"); },
    async sendDocument() { throw new Error("Reports are off in this fixture"); },
  } };
  const run = () => tick(bot, model.llm, "mock-memory", false, true, false, new Date("2026-09-08T01:00:00Z"));
  let settled = false;
  const first = run().finally(() => { settled = true; });
  await bounded(model.entered.promise);
  const second = run();
  try {
    await bounded(withChatLock(chatId, () => writeNotes(chatId, ["the user's newer note"])));
    assert.equal(settled, false);
  } finally {
    model.release.resolve();
    await Promise.all([first, second]);
  }
  assert.equal(model.calls, 1);
  assert.deepEqual(await readNotes(chatId), ["the user's newer note"]);
  assert.equal((await readState(chatId)).last_memory_consolidation_at, null);
});

await check("paused memory and archive snapshots skip the model and all persistence", async () => {
  await fixture();
  files.set(`${chatId}/memory/2026-08-01.md`, "The user prefers an evening walk.");
  const state = await readState(chatId);
  state.coaching_paused = true;
  await writeState(chatId, state);
  const expected = new Map(files);
  let calls = 0;
  const llm = { chat: { completions: { async create() { calls++; throw new Error("Paused model must not run"); } } } };
  assert.equal((await consolidateMemory(chatId, llm, "mock-memory")).reason, "coaching_paused");
  assert.equal((await consolidateArchives(chatId, llm, "mock-memory")).reason, "coaching_paused");
  assert.equal(calls, 0);
  assert.deepEqual(files, expected);
});

await check("pause arriving between scheduler pacing and memory snapshot prevents daily and archive work", async () => {
  await fixture();
  files.set(`${chatId}/memory/2026-08-01.md`, "The user prefers an evening walk.");
  let stateReads = 0;
  let paused;
  readHook = (key) => {
    // processChat reads state twice, then runMemoryConsolidation reads pacing.
    // Queue the user pause behind that lock before consolidation can snapshot.
    if (key === `${chatId}/state.json` && ++stateReads === 3) {
      readHook = null;
      paused = withChatLock(chatId, async () => {
        const state = await readState(chatId);
        state.coaching_paused = true;
        await writeState(chatId, state);
      });
    }
  };
  let calls = 0;
  const llm = { chat: { completions: { async create() { calls++; throw new Error("Paused model must not run"); } } } };
  const bot = { api: {
    async sendMessage() { throw new Error("No reminder is due in this fixture"); },
    async sendDocument() { throw new Error("Reports are off in this fixture"); },
  } };
  await bounded(tick(bot, llm, "mock-memory", false, true, false, new Date("2026-09-08T01:00:00Z")));
  assert.ok(paused);
  await paused;
  readHook = null;
  assert.equal(calls, 0);
  const state = await readState(chatId);
  assert.equal(state.coaching_paused, true);
  assert.equal(state.last_memory_consolidation_at, null);
  assert.equal(state.archives_consolidated_through, null);
  assert.deepEqual(await readNotes(chatId), ["likes quiet parks"]);
});

console.log(`${passed} passed, 0 failed`);
