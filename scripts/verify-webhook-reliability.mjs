#!/usr/bin/env node
// Exercise the deployed Worker entrypoint, real grammY routing and OpenAI SDK
// offline. A virtual clock crosses the old 10s webhook timeout without waiting.
// esbuild is supplied by the existing Wrangler deployment toolchain.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const bundled = await build({
  absWorkingDir: root,
  entryPoints: ["worker.js"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  conditions: ["worker", "browser"],
  external: ["node:*"],
  logLevel: "silent",
  plugins: [{
    name: "in-memory-prompts",
    setup(builder) {
      // Fresh checkouts need not contain the generated bundledPrompts.js.
      builder.onResolve({ filter: /\/bundledPrompts\.js$/ }, () => ({ path: "prompts", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, async () => {
        const [agents, soul] = await Promise.all([
          readFile(new URL("../AGENTS.md", import.meta.url), "utf8"),
          readFile(new URL("../SOUL.md", import.meta.url), "utf8"),
        ]);
        return { contents: `export const AGENTS_MD = ${JSON.stringify(agents)}; export const SOUL_MD = ${JSON.stringify(soul)};` };
      });
    },
  }],
});

const original = Object.fromEntries(
  ["fetch", "Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"].map((key) => [key, globalThis[key]]),
);
const originalError = console.error;
const errors = [];
console.error = (...args) => errors.push(args.map(String).join(" "));

let now = original.Date.parse("2026-09-07T02:00:00Z");
let timerId = 0;
const timers = new Map();
function schedule(fn, delay = 0, repeat = false, args = []) {
  assert.ok(Number.isFinite(delay), "only finite timers should be scheduled");
  const handle = { id: ++timerId, unref() { return this; } };
  timers.set(handle, { fn, at: now + Math.max(0, delay), repeat, delay, args });
  return handle;
}
globalThis.Date = class extends original.Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
};
globalThis.setTimeout = (fn, delay, ...args) => schedule(fn, delay, false, args);
globalThis.setInterval = (fn, delay, ...args) => schedule(fn, delay, true, args);
globalThis.clearTimeout = globalThis.clearInterval = (handle) => timers.delete(handle);

// Request.clone()/json() use Node streams as well as promise microtasks.
async function flush() { for (let i = 0; i < 8; i++) await nextTurn(); }
async function advance(ms) {
  const target = now + ms;
  await flush();
  for (;;) {
    const entry = [...timers].filter(([, timer]) => timer.at <= target)
      .sort((a, b) => a[1].at - b[1].at)[0];
    if (!entry) break;
    const [handle, timer] = entry;
    now = timer.at;
    if (timer.repeat) timer.at += timer.delay;
    else timers.delete(handle);
    timer.fn(...timer.args);
    await flush();
  }
  now = target;
  await flush();
}
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
async function until(predicate, description) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await nextTurn();
  }
  assert.ok(predicate(), description);
}
function context() {
  const entries = [];
  return {
    entries,
    waitUntil(promise) {
      const entry = { promise, settled: false, error: null };
      entries.push(entry);
      promise.then(() => { entry.settled = true; }, (error) => { entry.settled = true; entry.error = error; });
    },
  };
}

const kv = new Map();
const writes = [];
let brokenReadKey = null;
let kvFault = null;
let kvReadGate = null;
let kvWriteRateLimit = null;
function maybeFailKv(method, key) {
  if (kvFault?.method === method && kvFault.key === key && kvFault.remaining > 0) {
    kvFault.remaining--;
    throw new Error(`Synthetic transient KV ${method} failure`);
  }
}
const env = {
  TELEGRAM_WEBHOOK_SECRET: "synthetic-webhook-secret",
  TELEGRAM_BOT_TOKEN: "000000:synthetic-offline-token",
  OPENROUTER_API_KEY: "synthetic-offline-key",
  OPENROUTER_MODEL: "mock-coach",
  SAFETY_MODEL: "mock-safety",
  EVENT_SCOUT_MODEL: "off",
  BOT_INFO: JSON.stringify({
    id: 1000, is_bot: true, first_name: "Synthetic Stride", username: "synthetic_stride_bot",
    can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false,
  }),
  STRIDE_KV: {
    async get(key) {
      if (kvWriteRateLimit) await new Promise((resolve) => setTimeout(resolve, 20));
      if (key === brokenReadKey) throw new Error("Synthetic KV read failure");
      maybeFailKv("get", key);
      // Capture the value at read start: two concurrent Workers KV reads can
      // both observe an absent key before either request has written a claim.
      const value = kv.get(key) ?? null;
      if (kvReadGate?.key === key) {
        kvReadGate.entered++;
        await kvReadGate.gate.promise;
      }
      return value;
    },
    async put(key, value, options) {
      maybeFailKv("put", key);
      if (kvWriteRateLimit) {
        // Regional I/O latency does not prevent the app's consecutive writes
        // from hitting Cloudflare's one-write/key/second limit (Plan 059).
        await new Promise((resolve) => setTimeout(resolve, 100));
        const previous = kvWriteRateLimit.lastWritten.get(key);
        const rejected = previous !== undefined && now - previous < 1000;
        kvWriteRateLimit.attempts.push({ key, value, at: now, rejected });
        if (rejected) throw new Error("KV PUT failed: 429 Too Many Requests");
        kvWriteRateLimit.lastWritten.set(key, now);
      }
      kv.set(key, value);
      writes.push({ key, value, options });
    },
    async delete(key) { kv.delete(key); },
    async list({ prefix = "" } = {}) {
      return { keys: [...kv.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
    },
  },
};

const sends = [];
const llmCalls = [];
let coachGate = null;
let coachGateText = null;
let coachFailText = null;
let telegramGate = null;
let rejectTelegram = false;
let unexpectedNetwork = 0;
const replyText = "An evening walk sounds good. Which day and time would fit?";
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input));
  if (url.origin === "https://openrouter.ai" && url.pathname === "/api/v1/chat/completions") {
    const payload = JSON.parse(options.body);
    llmCalls.push(payload);
    if (payload.model === "mock-coach") {
      const userText = payload.messages.at(-1)?.content;
      if (coachGate && (!coachGateText || userText === coachGateText)) await coachGate.promise;
      if (userText === coachFailText) {
        return Response.json({ error: { message: "Synthetic invalid model request", type: "invalid_request_error" } }, { status: 400 });
      }
    }
    return Response.json({
      id: "synthetic-completion", object: "chat.completion", created: Math.floor(now / 1000), model: payload.model,
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: payload.model === "mock-safety" ? '{"category":0,"level":"L0"}' : replyText } }],
    });
  }
  if (url.origin === "https://api.telegram.org" && url.pathname.startsWith(`/bot${env.TELEGRAM_BOT_TOKEN}/`)) {
    const method = url.pathname.split("/").at(-1);
    const payload = JSON.parse(options.body);
    sends.push({ method, payload });
    if (method === "sendMessage") {
      if (telegramGate) await telegramGate.promise;
      if (rejectTelegram) return Response.json({ ok: false, error_code: 500, description: "Synthetic Telegram failure" });
    }
    return Response.json({ ok: true, result: method === "sendMessage"
      ? { message_id: sends.length, date: Math.floor(now / 1000), chat: { id: payload.chat_id, type: "private" }, text: payload.text }
      : true });
  }
  unexpectedNetwork++;
  throw new Error(`Unexpected network request in offline webhook checks: ${url.origin}${url.pathname}`);
};

const currentGoal = {
  activity: "15-min evening walk", duration: "15 min", day: "Tuesday", time: "7pm",
  location: "Near Bedok", scheduled_iso: "2026-09-08T11:00:00.000Z", scheduled_date: "2026-09-08",
};
function fixture(chatId) {
  kv.set(`chats/${chatId}/USER.md`, "# USER.md\n\n## Profile\n- Name: Synthetic Sam\n- Location: Bedok\n- Interests: Walking\n- Motivation: More energy\n- TTM Stage: Preparation\n- Ablation Arm: B\n\n## Notes\n");
  kv.set(`chats/${chatId}/MEMORY.md`, "<!-- started: 2026-09-07 -->\n\n# MEMORY.md\n\n");
  kv.set(`chats/${chatId}/state.json`, JSON.stringify({ current_goal: currentGoal, pending_action: null }));
  kv.set(`chats/${chatId}/ledger.json`, "[]");
}
function request(updateId, chatId, text = "I prefer evening walks") {
  return new Request("https://stride.invalid/webhook", {
    method: "POST", headers: { "content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.TELEGRAM_WEBHOOK_SECRET },
    body: JSON.stringify({ update_id: updateId, message: {
      message_id: updateId, date: Math.floor(now / 1000), chat: { id: chatId, type: "private" },
      from: { id: chatId, is_bot: false, first_name: "Sam" }, text,
    } }),
  });
}
const messages = () => sends.filter(({ method }) => method === "sendMessage").map(({ payload }) => payload.text);
const failures = [];
let passed = 0;
async function check(name, run) {
  sends.length = llmCalls.length = errors.length = 0;
  brokenReadKey = null;
  kvFault = kvReadGate = null;
  kvWriteRateLimit = null;
  coachGate = telegramGate = null;
  coachGateText = coachFailText = null;
  rejectTelegram = false;
  try { await run(); passed++; console.log(`  ✓ ${name}`); }
  catch (error) { failures.push(`${name}: ${error.stack}`); originalError(`  ✗ ${name}: ${error.message}`); }
  finally {
    coachGate?.resolve();
    telegramGate?.resolve();
    kvReadGate?.gate.resolve();
    await flush();
  }
}

try {
  const workerUrl = `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`;
  const { default: worker } = await import(workerUrl);

  await check("authentication rejects requests before any body, KV or background access", async () => {
    for (const [configured, supplied, method, status] of [
      [undefined, null, "POST", 503], ["", null, "POST", 503],
      ["bad secret", "bad secret", "POST", 503],
      [env.TELEGRAM_WEBHOOK_SECRET, null, "POST", 403],
      [env.TELEGRAM_WEBHOOK_SECRET, "wrong", "POST", 403],
      [env.TELEGRAM_WEBHOOK_SECRET, env.TELEGRAM_WEBHOOK_SECRET, "GET", 405],
    ]) {
      const guardedEnv = { TELEGRAM_WEBHOOK_SECRET: configured,
        get STRIDE_KV() { assert.fail("unauthorized storage access"); } };
      const guardedRequest = { method,
        headers: new Headers(supplied === null ? {} : { "X-Telegram-Bot-Api-Secret-Token": supplied }),
        clone() { assert.fail("unauthorized body access"); } };
      const response = await worker.fetch(guardedRequest, guardedEnv, {
        waitUntil() { assert.fail("unauthorized background work"); },
      });
      assert.equal(response.status, status);
    }
  });


  await check("invalid coaching settings cannot cache a bot without handlers across requests", async () => {
    // A fresh module instance models one cold Worker isolate. Keep all three
    // requests in that same instance so failed initialization cannot hide.
    const { default: configWorker } = await import(`${workerUrl}#invalid-coaching-config`);
    const chatId = 955360030;
    fixture(chatId);
    const invalidEnv = { ...env, COACH_REASONING: "typo" };
    for (const attempt of [1, 2]) {
      const ctx = context();
      const response = await configWorker.fetch(request(30 + attempt, chatId), invalidEnv, ctx);
      await Promise.all(ctx.entries.map(({ promise }) => promise));
      assert.equal(response.status, 200, "existing webhook error recovery semantics remain intact");
      assert.equal(errors.filter((line) => line.includes('"event":"webhook_handler_error"')).length, attempt,
        "each invalid request must fail validation instead of silently using an empty cached bot");
      assert.equal(llmCalls.length, 0);
      assert.ok(ctx.entries.every((entry) => entry.settled && !entry.error));
    }
    sends.length = errors.length = 0;
    const recoveredCtx = context();
    const recovered = await configWorker.fetch(request(33, chatId), env, recoveredCtx);
    await Promise.all(recoveredCtx.entries.map(({ promise }) => promise));
    assert.equal(recovered.status, 200);
    assert.deepEqual(messages(), [replyText], "valid settings register handlers after the earlier failures");
    assert.equal(llmCalls.filter(({ model }) => model === "mock-coach").length, 1);
    assert.equal(errors.length, 0);
  });

  for (const withChoices of [false, true]) {
    await check(`busy reply survives per-key KV throttling ${withChoices ? "with" : "without"} previous choices`, async () => {
      const chatId = withChoices ? 955360021 : 955360020;
      const updateId = withChoices ? 21 : 20;
      fixture(chatId);
      const stateKey = `chats/${chatId}/state.json`;
      if (withChoices) {
        kv.set(stateKey, JSON.stringify({ ...JSON.parse(kv.get(stateKey)),
          pending_choices: ["Evening walk", "Lunchtime stroll"], pick_turn: 1,
        }));
      }
      const userText = "Too busy today, i have something on at night today. Same tomorrow too. How to find time?";
      kvWriteRateLimit = { lastWritten: new Map(), attempts: [] };
      const ctx = context();
      let settled = false;
      const handling = worker.fetch(request(updateId, chatId, userText), env, ctx)
        .then((response) => { settled = true; return response; });
      await advance(10_000);
      assert.equal(settled, true, "bounded storage retries finish the conversation");
      assert.equal((await handling).status, 200);
      await Promise.all(ctx.entries.map(({ promise }) => promise));
      assert.equal(messages().length, 1, "storage throttling must not replace useful coaching with an apology");
      assert.match(messages()[0], /^If your day is packed/);
      assert.match(messages()[0], /What window, if any/);
      assert.equal(llmCalls.filter(({ model }) => model === "mock-coach").length, 0);
      assert.equal(llmCalls.filter(({ model }) => model === "mock-safety").length, 1);
      assert.equal(errors.length, 0);
      assert.match(kv.get(`chats/${chatId}/MEMORY.md`), /Too busy today/);
      const state = JSON.parse(kv.get(stateKey));
      assert.equal(state.pending_action, null);
      assert.deepEqual(state.pending_choices, []);
      assert.equal(state.l3_turn_count, 1);
      assert.deepEqual(state.current_goal, currentGoal);
      const attempts = kvWriteRateLimit.attempts.filter(({ key }) => key === stateKey);
      assert.ok(attempts.some(({ rejected }) => rejected), "fixture must exercise real per-key write pressure");
      for (const [index, attempt] of attempts.entries()) {
        if (!attempt.rejected) continue;
        const retried = attempts[index + 1];
        assert.ok(retried && !retried.rejected);
        assert.equal(retried.value, attempt.value, "retry preserves the exact state snapshot");
        assert.ok(retried.at - attempt.at >= 1100, "retry waits beyond the per-key limit");
      }
      assert.ok(ctx.entries.every((entry) => entry.settled && !entry.error));
    });
  }

  await check("successful coaching past 10 seconds completes once and preserves its conversation", async () => {
    const chatId = 955360001;
    fixture(chatId);
    coachGate = deferred();
    telegramGate = deferred();
    const ctx = context();
    let settled = false;
    const handling = worker.fetch(request(1, chatId), env, ctx).then((response) => { settled = true; return response; });
    await until(() => llmCalls.some(({ model }) => model === "mock-coach"), "coaching reaches the SDK");
    await advance(11_000);
    const atElevenSeconds = { settled, messages: messages(), tracked: ctx.entries.length, finished: ctx.entries.some((entry) => entry.settled) };
    const inFlightCounts = [sends.length, llmCalls.length, writes.length];
    const duplicate = worker.fetch(request(1, chatId), env, context());
    await flush();
    assert.deepEqual([sends.length, llmCalls.length, writes.length], inFlightCounts, "an in-flight redelivery cannot start a second turn");
    coachGate.resolve();
    await until(() => messages().includes(replyText), "successful model reply reaches Telegram");
    const beforeDelivery = { settled, finished: ctx.entries.some((entry) => entry.settled) };
    telegramGate.resolve();
    const response = await handling;
    assert.equal((await duplicate).status, 200);
    await Promise.all(ctx.entries.map(({ promise }) => promise));

    assert.equal(atElevenSeconds.settled, false, "webhook must still await the slow successful turn");
    assert.deepEqual(atElevenSeconds.messages, [], "passing 10s must not send a false outage message");
    assert.equal(atElevenSeconds.tracked, 1, "full turn is registered with the Worker lifetime");
    assert.equal(atElevenSeconds.finished, false);
    assert.deepEqual(beforeDelivery, { settled: false, finished: false }, "both promises wait for Telegram delivery");
    assert.equal(response.status, 200);
    assert.deepEqual(messages(), [replyText]);
    assert.equal(llmCalls.filter(({ model }) => model === "mock-coach").length, 1);
    assert.ok(sends.filter(({ method }) => method === "sendChatAction").length >= 3, "typing continues while the model is working");
    const state = JSON.parse(kv.get(`chats/${chatId}/state.json`));
    assert.deepEqual(state.current_goal, currentGoal);
    assert.ok(state.last_user_message_at);
    assert.match(kv.get(`chats/${chatId}/MEMORY.md`), /I prefer evening walks[\s\S]*Which day and time would fit/);
    assert.equal(errors.length, 0, "healthy slow work must not log a webhook error");

    const counts = [sends.length, llmCalls.length, writes.length];
    const repeated = await worker.fetch(request(1, chatId), env, context());
    assert.equal(repeated.status, 200);
    assert.deepEqual([sends.length, llmCalls.length, writes.length], counts, "Telegram redelivery has no repeated side effects");
    assert.equal(writes.find(({ key }) => key === "update:1").options.expirationTtl, 300);
  });

  await check("real handler failure waits for its fallback and remains deduplicated", async () => {
    const chatId = 955360002;
    fixture(chatId);
    brokenReadKey = `chats/${chatId}/USER.md`;
    telegramGate = deferred();
    const ctx = context();
    let settled = false;
    const handling = worker.fetch(request(2, chatId), env, ctx).then((response) => { settled = true; return response; });
    await until(() => messages().length > 0, "handler exception reaches the user fallback");
    const duringFallback = { settled, tracked: ctx.entries.length, finished: ctx.entries.some((entry) => entry.settled) };
    telegramGate.resolve();
    const response = await handling;
    await Promise.all(ctx.entries.map(({ promise }) => promise));
    assert.deepEqual(duringFallback, { settled: false, tracked: 1, finished: false }, "waitUntil covers caught errors and their fallback delivery");
    assert.equal(response.status, 200);
    assert.equal(messages().length, 1);
    assert.match(messages()[0], /my line went quiet/);
    assert.ok(errors.some((entry) => entry.includes("webhook_handler_error") && entry.includes("Synthetic KV read failure")));
    assert.equal(llmCalls.length, 0);
    assert.ok(ctx.entries.every((entry) => entry.settled && !entry.error));
    const count = sends.length;
    assert.equal((await worker.fetch(request(2, chatId), env, context())).status, 200);
    assert.equal(sends.length, count, "retry does not repeat the outage fallback");
  });

  await check("fallback delivery failure is caught within the registered Worker work", async () => {
    const chatId = 955360003;
    fixture(chatId);
    brokenReadKey = `chats/${chatId}/USER.md`;
    rejectTelegram = true;
    const ctx = context();
    assert.equal((await worker.fetch(request(3, chatId), env, ctx)).status, 200);
    await Promise.all(ctx.entries.map(({ promise }) => promise));
    assert.equal(ctx.entries.length, 1);
    assert.ok(ctx.entries.every((entry) => entry.settled && !entry.error));
    assert.ok(errors.some((entry) => entry.includes("webhook_error_fallback_failed")));
    assert.equal(messages().length, 1);
  });

  await check("simultaneous redeliveries before the KV claim start exactly one turn", async () => {
    const chatId = 955360004;
    const updateId = 4;
    fixture(chatId);
    kvReadGate = { key: `update:${updateId}`, gate: deferred(), entered: 0 };
    const firstContext = context();
    const secondContext = context();
    const first = worker.fetch(request(updateId, chatId), env, firstContext);
    await until(() => kvReadGate.entered > 0, "first delivery reaches the absent claim read");
    const second = worker.fetch(request(updateId, chatId), env, secondContext);
    await flush();
    kvReadGate.gate.resolve();
    const responses = await Promise.all([first, second]);
    await Promise.all([...firstContext.entries, ...secondContext.entries].map(({ promise }) => promise));
    assert.deepEqual(responses.map(({ status }) => status), [200, 200]);
    assert.notEqual(responses[0], responses[1], "each delivery owns its response body");
    const bodies = await Promise.all(responses.map((response) => response.text()));
    assert.equal(bodies[0], bodies[1], "both response bodies can be consumed independently");
    assert.equal(llmCalls.filter(({ model }) => model === "mock-coach").length, 1, "a KV read/put race must not create duplicate coaching turns");
    assert.deepEqual(messages(), [replyText]);
    assert.equal(writes.filter(({ key }) => key === `update:${updateId}`).length, 1);
    assert.equal((kv.get(`chats/${chatId}/MEMORY.md`).match(/\*\*User:\*\*/g) || []).length, 1);
    assert.equal(errors.length, 0);
  });

  for (const [index, method] of ["get", "put"].entries()) {
    await check(`transient KV claim ${method} failure returns a retryable response and the redelivery recovers`, async () => {
      const chatId = 955360005 + index;
      const updateId = 5 + index;
      fixture(chatId);
      kvFault = { method, key: `update:${updateId}`, remaining: 1 };
      const failedContext = context();
      // Capture rejections so recovery is exercised even against the broken
      // implementation, which lets claim I/O escape the Worker error boundary.
      const failed = await worker.fetch(request(updateId, chatId), env, failedContext)
        .then((response) => ({ response }), (error) => ({ error }));
      const sideEffectsBeforeRetry = [sends.length, llmCalls.length];
      const claimsBeforeRetry = kv.has(`update:${updateId}`);
      const retryContext = context();
      const recovered = await worker.fetch(request(updateId, chatId), env, retryContext);
      await Promise.all(retryContext.entries.map(({ promise }) => promise));
      const afterRecovery = [sends.length, llmCalls.length, writes.length];
      const repeated = await worker.fetch(request(updateId, chatId), env, context());

      assert.deepEqual(sideEffectsBeforeRetry, [0, 0], "a failed claim must not run the handler or send an apology");
      assert.equal(claimsBeforeRetry, false, "failed claims must not suppress a retry");
      assert.equal(recovered.status, 200);
      assert.deepEqual(messages(), [replyText], "a later delivery resumes normally after storage recovers");
      assert.equal(llmCalls.filter(({ model }) => model === "mock-coach").length, 1);
      assert.equal(repeated.status, 200);
      assert.deepEqual([sends.length, llmCalls.length, writes.length], afterRecovery);
      assert.equal(failed.response?.status, 503, `claim failure must return HTTP 503, not escape as ${failed.error?.message}`);
      assert.equal(failedContext.entries.length, 1, "claim I/O belongs to the registered Worker lifetime");
      assert.ok(failedContext.entries.every((entry) => entry.settled && !entry.error));
      assert.ok(errors.some((entry) => entry.includes("webhook_claim_error") && entry.includes(`Synthetic transient KV ${method} failure`)), "claim outages need a distinct diagnostic");
    });
  }

  await check("overlapping deliveries share a failed claim without acknowledging lost work", async () => {
    const chatId = 955360011;
    const updateId = 13;
    fixture(chatId);
    kvReadGate = { key: `update:${updateId}`, gate: deferred(), entered: 0 };
    kvFault = { method: "put", key: `update:${updateId}`, remaining: 2 };
    const outcome = (promise) => promise.then((response) => ({ response }), (error) => ({ error }));
    const first = outcome(worker.fetch(request(updateId, chatId), env, context()));
    await until(() => kvReadGate.entered > 0, "first delivery reaches the pending claim");
    let duplicateSettled = false;
    const duplicate = outcome(worker.fetch(request(updateId, chatId), env, context()))
      .then((result) => { duplicateSettled = true; return result; });
    await flush();
    const acknowledgedBeforeClaim = duplicateSettled;
    kvReadGate.gate.resolve();
    const results = await Promise.all([first, duplicate]);
    const sideEffectsBeforeRetry = [sends.length, llmCalls.length];
    kvFault = null;
    const recovered = await worker.fetch(request(updateId, chatId), env, context());
    assert.equal(acknowledgedBeforeClaim, false, "a duplicate must not return 200 before the original claim can fail");
    assert.deepEqual(results.map(({ response }) => response?.status), [503, 503], "both deliveries must remain retryable when their shared claim fails");
    assert.notEqual(results[0].response, results[1].response);
    const bodies = await Promise.all(results.map(({ response }) => response.text()));
    assert.equal(bodies[0], bodies[1], "failed coalesced deliveries also own consumable response bodies");
    assert.deepEqual(sideEffectsBeforeRetry, [0, 0]);
    assert.equal(recovered.status, 200);
    assert.deepEqual(messages(), [replyText]);
    assert.equal(llmCalls.filter(({ model }) => model === "mock-coach").length, 1);
  });

  await check("a slow chat does not block an independent chat", async () => {
    const slowChat = 955360007;
    const independentChat = 955360008;
    fixture(slowChat);
    fixture(independentChat);
    coachGate = deferred();
    coachGateText = "I prefer walking by the water";
    const slowContext = context();
    let slowSettled = false;
    const slow = worker.fetch(request(7, slowChat, coachGateText), env, slowContext)
      .then((response) => { slowSettled = true; return response; });
    await until(() => llmCalls.some(({ model }) => model === "mock-coach"), "slow chat enters coaching");
    const independentContext = context();
    let independentSettled = false;
    const independent = worker.fetch(request(8, independentChat, "I prefer walking in the park"), env, independentContext)
      .then((response) => { independentSettled = true; return response; });
    await until(() => independentSettled, "independent chat finishes while the first coaching call is still held");
    assert.equal(slowSettled, false);
    assert.equal((await independent).status, 200);
    assert.deepEqual(sends.filter(({ method }) => method === "sendMessage").map(({ payload }) => payload.chat_id), [independentChat]);
    assert.doesNotMatch(kv.get(`chats/${slowChat}/MEMORY.md`), /walking by the water/);
    coachGate.resolve();
    assert.equal((await slow).status, 200);
    await Promise.all([...slowContext.entries, ...independentContext.entries].map(({ promise }) => promise));
    assert.deepEqual(messages(), [replyText, replyText]);
    assert.equal(errors.length, 0);
  });

  for (const failFirst of [false, true]) {
    await check(`same-chat turns stay ordered and ${failFirst ? "a failed coaching call releases" : "a successful coaching call releases"} the lock`, async () => {
      const chatId = failFirst ? 955360010 : 955360009;
      const firstId = failFirst ? 11 : 9;
      fixture(chatId);
      coachGate = deferred();
      coachGateText = "I prefer short walks near home";
      if (failFirst) coachFailText = coachGateText;
      const nextText = "I prefer a shady walking route";
      const firstContext = context();
      const secondContext = context();
      const first = worker.fetch(request(firstId, chatId, coachGateText), env, firstContext);
      await until(() => llmCalls.some(({ model }) => model === "mock-coach"), "first turn enters coaching");
      let secondSettled = false;
      const second = worker.fetch(request(firstId + 1, chatId, nextText), env, secondContext)
        .then((response) => { secondSettled = true; return response; });
      await flush();
      assert.equal(secondSettled, false, "the next same-chat turn waits for its predecessor");
      assert.equal(llmCalls.filter(({ model }) => model === "mock-coach").length, 1, "queued turn cannot read stale conversation state");
      coachGate.resolve();
      await until(() => secondSettled, "queued turn resumes after the preceding call settles");
      const responses = await Promise.all([first, second]);
      await Promise.all([...firstContext.entries, ...secondContext.entries].map(({ promise }) => promise));
      assert.deepEqual(responses.map(({ status }) => status), [200, 200]);
      assert.equal(llmCalls.filter(({ model }) => model === "mock-coach").length, 2);
      assert.equal(messages().length, 2);
      assert.equal(messages()[1], replyText);
      assert.match(kv.get(`chats/${chatId}/MEMORY.md`), /I prefer a shady walking route/);
      if (failFirst) {
        assert.match(messages()[0], /kept your message/);
        assert.ok(errors.some((entry) => entry.includes('"event":"coaching_recovery"')));
        assert.match(kv.get(`chats/${chatId}/MEMORY.md`), /short walks near home[\s\S]*kept your message/);
      } else {
        assert.equal(messages()[0], replyText);
        const secondCoach = llmCalls.filter(({ model }) => model === "mock-coach")[1];
        assert.match(secondCoach.messages[0].content, /short walks near home[\s\S]*Which day and time would fit/);
        const state = JSON.parse(kv.get(`chats/${chatId}/state.json`));
        assert.deepEqual(state.current_goal, currentGoal, "neither turn silently changes the saved plan");
        assert.match(kv.get(`chats/${chatId}/MEMORY.md`),
          /short walks near home[\s\S]*Which day and time would fit[\s\S]*I prefer a shady walking route[\s\S]*Which day and time would fit/,
          "both replies are saved after their own user turn in order");
        assert.equal(errors.length, 0);
      }
    });
  }

  assert.equal(unexpectedNetwork, 0, "no live network request is permitted");
} finally {
  Object.assign(globalThis, original);
  console.error = originalError;
}

console.log(`\n${passed} webhook reliability checks passed; ${failures.length} failed.`);
if (failures.length) {
  failures.forEach((failure) => console.error(failure));
  process.exitCode = 1;
}
