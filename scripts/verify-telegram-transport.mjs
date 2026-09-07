#!/usr/bin/env node
// Real grammY transport with synthetic fetch and a virtual clock. No Telegram
// traffic: exercise the construction shared by local polling and the Worker.
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createTelegramBot, POLLING_TIMEOUT_SECONDS } from "../telegramBot.js";
import { withChatLock } from "../chatLock.js";

const original = { setTimeout, clearTimeout };
const timers = new Map();
let now = 0;
globalThis.setTimeout = (fn, delay, ...args) => {
  const handle = {};
  timers.set(handle, { at: now + delay, fn: () => fn(...args) });
  return handle;
};
globalThis.clearTimeout = (handle) => timers.delete(handle);
async function flush() { for (let i = 0; i < 5; i++) await nextTurn(); }
async function advance(ms) {
  const target = now + ms;
  await flush();
  for (;;) {
    const due = [...timers].filter(([, timer]) => timer.at <= target)
      .sort((a, b) => a[1].at - b[1].at)[0];
    if (!due) break;
    const [handle, timer] = due;
    timers.delete(handle);
    now = timer.at;
    timer.fn();
    await flush();
  }
  now = target;
  await flush();
}

const botInfo = { id: 1, is_bot: true, first_name: "Synthetic Stride", username: "synthetic_stride_bot" };
function fixture(steps) {
  const calls = [];
  const bot = createTelegramBot("000000:synthetic-offline-token", {
    botInfo,
    client: { fetch: async (url, { body, signal }) => {
      assert.equal(new URL(url).origin, "https://api.telegram.org");
      const method = String(url).split("/").at(-1);
      const payload = JSON.parse(body);
      const call = { method, payload, signal, aborted: false };
      calls.push(call);
      signal.addEventListener("abort", () => { call.aborted = true; }, { once: true });
      const step = steps.shift();
      assert.ok(step, "unexpected extra Telegram request");
      if (step === "headers-stall") return new Promise(() => {});
      if (step === "body-stall") {
        return new Response(new ReadableStream({ start(controller) {
          signal.addEventListener("abort", () => controller.error(new Error("synthetic aborted body")), { once: true });
        } }), { headers: { "content-type": "application/json" } });
      }
      if (step === "poll") {
        await new Promise((resolve) => setTimeout(resolve, payload.timeout * 1000));
        return Response.json({ ok: true, result: [] });
      }
      if (step === "forbidden") return Response.json({ ok: false, error_code: 403, description: "Forbidden: synthetic blocked bot" });
      return Response.json({ ok: true, result: method === "getMe" ? botInfo : true });
    } },
  });
  return { bot, calls };
}

let passed = 0;
try {
  for (const step of ["headers-stall", "body-stall"]) {
    const { bot, calls } = fixture([step, "success"]);
    let error;
    const pending = bot.api.sendChatAction(123, "typing").catch((err) => { error = err; });
    await advance(14_999);
    assert.equal(error, undefined, "healthy requests retain their full 15s budget");
    await advance(1);
    await pending;
    assert.match(error?.error?.message ?? "", /timed out after 15 seconds/);
    assert.equal(calls[0].aborted, true, "timeout reaches the actual fetch signal");
    assert.equal(timers.size, 0, "expired request leaves no transport timer");
    assert.equal(await bot.api.sendChatAction(123, "typing"), true);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].aborted, false, "subsequent request receives a fresh signal");
    assert.equal(timers.size, 0, "successful recovery clears its timer");
    console.log(`  ✓ ${step} aborts at 15 seconds and the next request succeeds`);
    passed++;
  }

  {
    const { bot, calls } = fixture(["body-stall"]);
    let error;
    const pending = bot.api.getMe().catch((err) => { error = err; });
    await advance(15_000);
    await pending;
    assert.match(error?.error?.message ?? "", /timed out after 15 seconds/);
    assert.equal(calls[0].aborted, true);
    assert.equal(timers.size, 0);
    console.log("  ✓ cold-start getMe response bodies use the same bounded transport");
    passed++;
  }

  {
    const stalled = fixture(["headers-stall", "success"]);
    const independent = fixture(["success"]);
    const first = withChatLock("transport-chat", () => stalled.bot.api.sendMessage(123, "First reply"));
    const second = withChatLock("transport-chat", () => stalled.bot.api.sendMessage(123, "Next reply"));
    const all = Promise.allSettled([first, second]);
    assert.equal(await withChatLock("other-chat", () => independent.bot.api.sendMessage(456, "Independent reply")), true);
    await advance(14_999);
    assert.equal(stalled.calls.length, 1, "same-chat turn waits behind pending delivery");
    await advance(1);
    const outcomes = await all;
    assert.deepEqual(outcomes.map(({ status }) => status), ["rejected", "fulfilled"]);
    assert.equal(stalled.calls.length, 2);
    assert.equal(timers.size, 0);
    console.log("  ✓ stalled delivery releases a queued chat turn; other chats stay available");
    passed++;
  }

  {
    const { bot, calls } = fixture(["poll"]);
    let settled = false;
    const polling = bot.api.getUpdates({ timeout: POLLING_TIMEOUT_SECONDS }).then((result) => { settled = true; return result; });
    await advance(9_999);
    assert.equal(settled, false, "Telegram may hold a normal poll for 10 seconds");
    await advance(1);
    assert.deepEqual(await polling, []);
    assert.equal(calls[0].payload.timeout, 10);
    assert.equal(calls[0].aborted, false, "normal long poll completes before client deadline");
    assert.equal(timers.size, 0);
    console.log("  ✓ local long polling fits inside the transport timeout");
    passed++;
  }

  {
    const { bot, calls } = fixture(["forbidden"]);
    await assert.rejects(bot.api.sendMessage(123, "Synthetic reply"), (err) => err.error_code === 403);
    assert.equal(calls.length, 1, "permanent send failure is not retried");
    assert.equal(calls[0].aborted, false);
    assert.equal(timers.size, 0, "failed response clears its timeout");
    console.log("  ✓ permanent Telegram failure stays explicit and clears its timer");
    passed++;
  }
} finally {
  globalThis.setTimeout = original.setTimeout;
  globalThis.clearTimeout = original.clearTimeout;
}
console.log(`${passed} Telegram transport checks passed.`);
