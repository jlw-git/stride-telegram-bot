#!/usr/bin/env node
// Offline shared-budget regression: the real SDK receives synthetic bodies.
import assert from "node:assert/strict";
import OpenAI from "openai";
import { runCoachingTurn, parseCoachCompletion, coachingFailureMetadata } from "../coachCompletion.js";

const nativeTimeout = globalThis.setTimeout;
const nativeClear = globalThis.clearTimeout;
const originalNow = Date.now;
const originalLog = console.log;
const originalWarn = console.warn;
let passed = 0;
const logs = [];
console.log = (line) => logs.push(JSON.parse(line));
console.warn = (line) => logs.push(JSON.parse(line));
const completion = (content = "Which day would fit?", extra = {}) => ({
  choices: [{ message: { content, ...extra }, finish_reason: "stop" }],
});
const tool = (name, args) => ({ type: "function", function: { name, arguments: args } });
const params = { model: "offline-coach", messages: [{ role: "user", content: "private input" }] };

async function check(name, run) {
  await run();
  passed++;
  originalLog(`  ✓ ${name}`);
}

async function withClock(run) {
  const pending = new Map();
  let now = Date.parse("2026-09-07T00:00:00Z");
  const started = now;
  let sequence = 0;
  let settled = false;
  let failure;
  Date.now = () => now;
  globalThis.setTimeout = (callback, ms, ...args) => {
    const timer = { id: ++sequence, unref() { return this; } };
    pending.set(timer, { at: now + Number(ms), callback: () => callback(...args) });
    return timer;
  };
  globalThis.clearTimeout = (timer) => pending.delete(timer);
  try {
    Promise.resolve().then(run).then(
      () => { settled = true; },
      (err) => { failure = err; settled = true; },
    );
    for (let turn = 0; turn < 100 && !settled; turn++) {
      await new Promise(resolve => setImmediate(resolve));
      if (settled) break;
      const next = [...pending].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) throw new Error("Virtual clock stalled");
      pending.delete(next[0]);
      now = next[1].at;
      next[1].callback();
    }
    assert.equal(settled, true, "virtual clock watchdog");
    if (failure) throw failure;
    assert.equal(pending.size, 0, "no timers remain after completion/abort");
    return now - started;
  } finally {
    Date.now = originalNow;
    globalThis.setTimeout = nativeTimeout;
    globalThis.clearTimeout = nativeClear;
  }
}

function sdkClient(steps) {
  const requests = [];
  const client = new OpenAI({ apiKey: "offline-test-key", fetch: async (_url, { signal }) => {
    const step = steps.shift();
    if (!step) throw new Error("Unexpected request");
    const request = { signal, aborted: false, completed: false };
    requests.push(request);
    return new Response(new ReadableStream({ start(controller) {
      let timer;
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); };
      const abort = () => {
        request.aborted = true;
        if (!step.ignoreAbort) {
          cleanup();
          controller.error(new DOMException("Request aborted", "AbortError"));
        }
      };
      request.dispose = () => {
        cleanup();
        if (!request.completed) controller.error(new Error("Synthetic body disposed"));
      };
      signal.addEventListener("abort", abort, { once: true });
      if (step.delay !== null) timer = setTimeout(() => {
        cleanup();
        request.completed = true;
        controller.enqueue(new TextEncoder().encode(JSON.stringify(step.response ?? completion())));
        controller.close();
      }, step.delay);
    } }), { headers: { "content-type": "application/json" } });
  } });
  return { client, requests, dispose: () => requests.forEach(request => request.dispose()) };
}

function fakeClient(responses) {
  const requests = [];
  return { requests, chat: { completions: { async create(request, options) {
    requests.push({ request, options });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  } } } };
}

try {
  await check("healthy 18-second coaching retains the full single-attempt opportunity", async () => {
    const elapsed = await withClock(async () => {
      const sdk = sdkClient([{ delay: 18_000 }]);
      try {
        assert.equal((await runCoachingTurn(sdk.client, params)).extracted.cleaned, "Which day would fit?");
        assert.equal(sdk.requests.length, 1);
        assert.equal(sdk.requests[0].aborted, false);
      } finally { sdk.dispose(); }
    });
    assert.equal(elapsed, 18_000);
  });

  await check("reasoning-only output at 24 seconds cannot buy another 25-second budget", async () => {
    const labels = [];
    const reasoningOnly = { choices: [{ message: { content: "", reasoning: "private reasoning" }, finish_reason: "length" }],
      usage: { completion_tokens: 4096, completion_tokens_details: { reasoning_tokens: 4096 } } };
    const elapsed = await withClock(async () => {
      const sdk = sdkClient([{ delay: 24_000, response: reasoningOnly }, { delay: 2_000 }]);
      try {
        await assert.rejects(runCoachingTurn(sdk.client, params, {
          traceId: "shared-budget-test", onAttempt: (label, work) => { labels.push(label); return work(); },
        }), { code: "STRIDE_LLM_TIMEOUT" });
        assert.equal(sdk.requests.length, 2);
        assert.equal(sdk.requests[0].aborted, false);
        assert.equal(sdk.requests[1].aborted, true);
        assert.equal(sdk.requests[1].completed, false);
      } finally { sdk.dispose(); }
    });
    assert.equal(elapsed, 25_000);
    assert.deepEqual(labels, ["coaching", "coaching_empty_retry"]);
    const final = logs.findLast(row => row.event === "llm_attempt" && row.trace_id === "shared-budget-test");
    assert.equal(final.code, "STRIDE_LLM_TIMEOUT");
    assert.equal(final.error_name, "Error");
  });

  await check("an abort-ignoring body remains bounded and never starts an empty retry", async () => {
    const elapsed = await withClock(async () => {
      const sdk = sdkClient([{ delay: null, ignoreAbort: true }]);
      try {
        await assert.rejects(runCoachingTurn(sdk.client, params), { code: "STRIDE_LLM_TIMEOUT" });
        assert.equal(sdk.requests.length, 1);
        assert.equal(sdk.requests[0].aborted, true);
      } finally { sdk.dispose(); }
    });
    assert.equal(elapsed, 25_000);
  });

  await check("an already-spent budget makes no provider request", async () => {
    const client = fakeClient([]);
    await assert.rejects(runCoachingTurn(client, params, { budgetMs: 0 }), { code: "STRIDE_LLM_DEADLINE" });
    assert.equal(client.requests.length, 0);
  });

  await check("time spent wrapping the first unusable call cannot enable a second request", async () => {
    const elapsed = await withClock(async () => {
      const client = fakeClient([completion("")]);
      await assert.rejects(runCoachingTurn(client, params, { onAttempt: async (_label, work) => {
        const result = await work();
        await new Promise(resolve => setTimeout(resolve, 25_000));
        return result;
      } }), { code: "STRIDE_LLM_DEADLINE" });
      assert.equal(client.requests.length, 1);
    });
    assert.equal(elapsed, 25_000);
  });

  await check("tool-only cards and visible replies are accepted without recovery", async () => {
    const card = { activity: "Gentle walk", duration: "10 minutes", day: "Tuesday", time: "7pm", location: "Near home" };
    for (const response of [completion(), completion(null, { tool_calls: [tool("scheduleActivity", JSON.stringify(card))] }),
      completion("```json\n" + JSON.stringify(card) + "\n```")]) {
      const client = fakeClient([response]);
      const result = await runCoachingTurn(client, params);
      assert.equal(result.usable, true);
      assert.equal(client.requests.length, 1);
    }
  });

  await check("discarded marker/tool intents never enter a successful retry result", async () => {
    for (const invalid of [completion("[TTM: Action]"),
      completion(null, { tool_calls: [tool("setProfileField", '{"field":"name","value":"Private wrong name"}')] }),
      completion(null, { tool_calls: [tool("scheduleActivity", "{")] }),
      completion(null, { tool_calls: [tool("unknown", "{}")] }), { choices: null }]) {
      const client = fakeClient([invalid, completion()]);
      const result = await runCoachingTurn(client, params);
      assert.equal(client.requests.length, 2);
      assert.equal(result.extracted.ttmStage, null);
      assert.equal(result.extracted.onboardName, null);
      assert.equal(result.extracted.card, null);
      assert.equal(result.text, "Which day would fit?");
    }
  });

  await check("twice-unusable output throws one stable code after two calls", async () => {
    const client = fakeClient([completion(""), completion("")]);
    await assert.rejects(runCoachingTurn(client, params), { code: "STRIDE_COACH_UNUSABLE" });
    assert.equal(client.requests.length, 2);
    assert.equal(parseCoachCompletion({ choices: null }).usable, false);
  });

  await check("safe failure metadata preserves codes without message or body content", async () => {
    const err = Object.assign(new Error("private error message"), { code: "STRIDE_LLM_TIMEOUT", status: 503,
      response: { body: "private response body" } });
    assert.deepEqual(coachingFailureMetadata(err), { status: 503, code: "STRIDE_LLM_TIMEOUT", error_name: "Error" });
    assert.deepEqual(coachingFailureMetadata({ code: "private secret token", name: "request contents", status: "private status" }),
      { status: null, code: null, error_name: null });
    const client = fakeClient([Object.assign(new Error("private auth body"), { code: "INVALID_API_KEY", status: 401 })]);
    await assert.rejects(runCoachingTurn(client, params));
    assert.equal(client.requests.length, 1);
    assert.equal(logs.findLast(row => row.event === "llm_attempt").code, "INVALID_API_KEY");
    assert.doesNotMatch(JSON.stringify(logs), /private input|private reasoning|Private wrong name|private auth body/);
  });
} finally {
  console.log = originalLog;
  console.warn = originalWarn;
}
console.log(`${passed} shared coaching-budget checks passed`);
