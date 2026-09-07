#!/usr/bin/env node
// Offline verification for llmRetry.callWithRetry.
// No network calls: fake clients exercise retry policy, and the real SDK uses
// a fake fetch to verify deadlines after response headers have arrived.

import OpenAI from "openai";
import { callWithRetry } from "../llmRetry.js";

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}`);
    console.log(`      expected: ${JSON.stringify(expected)}`);
    console.log(`      actual:   ${JSON.stringify(actual)}`);
  }
}

function makeClient(steps) {
  const calls = [];
  return {
    calls,
    chat: {
      completions: {
        async create(params, requestOptions) {
          calls.push({ params, requestOptions });
          const step = steps.shift();
          if (step instanceof Error) throw step;
          if (step?.throw) throw step.throw;
          return step?.return ?? { choices: [{ message: { content: "ok" } }] };
        },
      },
    },
  };
}

function httpError(status) {
  const err = new Error(`HTTP ${status}`);
  err.status = status;
  return err;
}

const nativeSetTimeout = globalThis.setTimeout;
const nativeClearTimeout = globalThis.clearTimeout;

// Fail the harness instead of hanging if a deadline regression leaves a
// completion unresolved. This watchdog is outside the timer-leak assertions.
async function watched(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = nativeSetTimeout(() => reject(new Error("test watchdog expired")), 1_000);
      }),
    ]);
  } finally {
    nativeClearTimeout(timer);
  }
}

async function checkTimerCleanup(name, run) {
  const pending = new Set();
  globalThis.setTimeout = (callback, ms, ...args) => {
    const timer = nativeSetTimeout(() => {
      pending.delete(timer);
      callback(...args);
    }, ms);
    pending.add(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    pending.delete(timer);
    nativeClearTimeout(timer);
  };
  try {
    await run();
    check(name, pending.size, 0);
  } finally {
    for (const timer of pending) nativeClearTimeout(timer);
    globalThis.setTimeout = nativeSetTimeout;
    globalThis.clearTimeout = nativeClearTimeout;
  }
}

// Exercise production-sized deadlines without waiting tens of seconds. Drain
// SDK parsing between timer callbacks so a completed body wins over a later
// timeout just as it does with real timers.
async function withClock(name, run) {
  const originalNow = Date.now;
  const pending = new Map();
  const epoch = Date.parse("2026-09-07T00:00:00Z");
  let now = epoch;
  let nextId = 0;
  let settled = false;
  let failure;
  Date.now = () => now;
  globalThis.setTimeout = (callback, ms, ...args) => {
    const timer = { id: ++nextId, unref() { return this; } };
    pending.set(timer, { at: now + Number(ms), callback: () => callback(...args) });
    return timer;
  };
  globalThis.clearTimeout = (timer) => pending.delete(timer);
  try {
    Promise.resolve().then(run).then(
      () => { settled = true; },
      (error) => { settled = true; failure = error; },
    );
    for (let turn = 0; turn < 100 && !settled; turn++) {
      await new Promise((resolve) => setImmediate(resolve));
      if (settled) break;
      const next = [...pending].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) throw new Error("Retry test stalled without a timer");
      pending.delete(next[0]);
      now = next[1].at;
      next[1].callback();
    }
    if (!settled) throw new Error("Retry test virtual-clock watchdog expired");
    if (failure) throw failure;
    check(`${name} leaves no timers`, pending.size, 0);
    return now - epoch;
  } finally {
    Date.now = originalNow;
    globalThis.setTimeout = nativeSetTimeout;
    globalThis.clearTimeout = nativeClearTimeout;
  }
}

function makeSdkClient(steps) {
  const attempts = [];
  const requests = [];
  const client = new OpenAI({
    apiKey: "offline-test-key",
    fetch: async (_url, { signal }) => {
      attempts.push({ signal });
      const step = steps.shift();
      if (!step) throw new Error("Unexpected extra SDK request");
      const request = { signal, abortReceived: false, bodyCompleted: false };
      let bodyDone;
      request.bodyDone = new Promise((resolve) => { bodyDone = resolve; });
      requests.push(request);
      return new Response(new ReadableStream({
        start(controller) {
          let timer;
          const cleanup = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
          };
          const abort = () => {
            request.abortReceived = true;
            if (!step.ignoreAbort) {
              cleanup();
              controller.error(new DOMException("Request aborted", "AbortError"));
            }
          };
          request.dispose = () => {
            cleanup();
            controller.error(new Error("Offline response disposed"));
          };
          signal.addEventListener("abort", abort, { once: true });
          const finish = () => {
            cleanup();
            request.bodyCompleted = true;
            controller.enqueue(new TextEncoder().encode(JSON.stringify({
              choices: [{ message: { content: step.content ?? "ok" } }],
            })));
            controller.close();
            bodyDone();
          };
          // null simulates headers arriving while the body stalls forever.
          if (step.bodyDelayMs !== null) {
            timer = setTimeout(finish, step.bodyDelayMs ?? 0);
          }
        },
      }), { headers: { "content-type": "application/json" } });
    },
  });
  return { client, requests, attempts, dispose: () => requests.forEach((request) => request.dispose()) };
}

console.log("\nllmRetry — bounded retry helper:");

const client1 = makeClient([
  { throw: httpError(503) },
  { return: { choices: [{ message: { content: "recovered" } }] } },
]);
const result1 = await callWithRetry(
  client1,
  { model: "test", messages: [] },
  { label: "verify_503", baseDelayMs: 1, jitterRatio: 0, timeoutMs: 1234, maxElapsedMs: 5000 },
);
check("503 retries then returns success", result1.choices[0].message.content, "recovered");
check("503 path made two attempts", client1.calls.length, 2);
check("SDK retries disabled on request", client1.calls[0].requestOptions.maxRetries, 0);
check("request timeout passed through", client1.calls[0].requestOptions.timeout, 1234);
check("request receives an abort signal", client1.calls[0].requestOptions.signal instanceof AbortSignal, true);

const client2 = makeClient([
  { throw: httpError(400) },
  { return: { choices: [{ message: { content: "should not happen" } }] } },
]);
try {
  await callWithRetry(
    client2,
    { model: "test", messages: [] },
    { label: "verify_400", baseDelayMs: 1, jitterRatio: 0 },
  );
  check("400 throws", "no throw", "throw");
} catch (err) {
  check("400 throws immediately", err.status, 400);
  check("400 path made one attempt", client2.calls.length, 1);
}

const timeoutErr = new Error("Request timed out.");
const client3 = makeClient([
  { throw: timeoutErr },
  { return: { choices: [{ message: { content: "after timeout" } }] } },
]);
const result3 = await callWithRetry(
  client3,
  { model: "test", messages: [] },
  { label: "verify_timeout", baseDelayMs: 1, jitterRatio: 0, timeoutMs: 50, maxElapsedMs: 5000 },
);
check("timeout-shaped error retries", result3.choices[0].message.content, "after timeout");
check("timeout path made two attempts", client3.calls.length, 2);

const client4 = makeClient([
  { throw: httpError(503) },
  { throw: httpError(503) },
  { throw: httpError(503) },
]);
try {
  await callWithRetry(
    client4,
    { model: "test", messages: [] },
    { label: "verify_exhaust", baseDelayMs: 1, jitterRatio: 0, maxElapsedMs: 5000 },
  );
  check("exhausted retries throws", "no throw", "throw");
} catch (err) {
  check("exhausted retries surfaces last error", err.status, 503);
  check("exhausted path made three attempts", client4.calls.length, 3);
}

const healthyElapsed = await withClock("healthy default request", async () => {
  const sdk = makeSdkClient([{ bodyDelayMs: 18_000, content: "healthy slow reply" }]);
  try {
    let result;
    try {
      result = await callWithRetry(sdk.client, { model: "test", messages: [] });
    } catch { /* Assertions below identify a prematurely discarded reply. */ }
    check("default budget accepts a healthy 18-second response",
      result?.choices[0].message.content, "healthy slow reply");
    check("healthy 18-second response needs only one SDK request", sdk.attempts.length, 1);
    check("healthy 18-second request is not aborted", sdk.requests[0].signal.aborted, false);
  } finally {
    sdk.dispose();
  }
});
check("default request waits for the healthy response", healthyElapsed, 18_000);

const exhaustedElapsed = await withClock("exhausted default request", async () => {
  const sdk = makeSdkClient([{ bodyDelayMs: 26_000 }]);
  try {
    try {
      await callWithRetry(sdk.client, { model: "test", messages: [] });
      check("default total deadline rejects a 26-second response", "resolved", "rejected");
    } catch (err) {
      check("default total deadline reports timeout", err.code, "STRIDE_LLM_TIMEOUT");
      check("default total deadline prevents another SDK request", sdk.attempts.length, 1);
      check("default total deadline aborts the SDK request", sdk.requests[0].abortReceived, true);
      check("default total deadline does not wait for the body", sdk.requests[0].bodyCompleted, false);
    }
  } finally {
    sdk.dispose();
  }
});
check("default total deadline remains 25 seconds", exhaustedElapsed, 25_000);

const classifierElapsed = await withClock("explicit classifier deadline", async () => {
  const sdk = makeSdkClient([
    { bodyDelayMs: 7_000 },
    { bodyDelayMs: 1_000, content: "classifier recovered" },
  ]);
  try {
    const result = await callWithRetry(sdk.client, { model: "test", messages: [] }, {
      label: "verify_classifier_deadline", timeoutMs: 6_000, maxElapsedMs: 10_000,
      baseDelayMs: 300, jitterRatio: 0,
    });
    check("explicit classifier limit still retries a slow first response",
      result.choices[0].message.content, "classifier recovered");
    check("explicit classifier limit makes two SDK requests", sdk.attempts.length, 2);
    check("explicit 6-second limit aborts the first request", sdk.requests[0].abortReceived, true);
    check("successful classifier retry is not aborted", sdk.requests[1].signal.aborted, false);
  } finally {
    sdk.dispose();
  }
});
check("classifier timeout and backoff retain their shorter limits", classifierElapsed, 7_300);

await checkTimerCleanup("successful SDK response leaves no deadline timers", async () => {
  const sdk = makeSdkClient([{ bodyDelayMs: 25, content: "complete body" }]);
  try {
    const result = await watched(callWithRetry(sdk.client, { model: "test", messages: [] }, {
      timeoutMs: 500, maxElapsedMs: 750,
    }));
    check("SDK awaits delayed JSON body", result.choices[0].message.content, "complete body");
    check("delayed response body completed", sdk.requests[0].bodyCompleted, true);
    check("successful request is not aborted", sdk.requests[0].signal.aborted, false);
  } finally {
    sdk.dispose();
  }
});

await checkTimerCleanup("permanent error leaves no deadline timers", async () => {
  const client = makeClient([{ throw: httpError(401) }]);
  try {
    await watched(callWithRetry(client, { model: "test", messages: [] }));
    check("auth error rejects", "resolved", "rejected");
  } catch (err) {
    check("auth error remains non-retryable", err.status, 401);
    check("auth error makes one request", client.calls.length, 1);
    check("failed request timer does not abort it", client.calls[0].requestOptions.signal.aborted, false);
  }
});

await checkTimerCleanup("body timeout recovery leaves no deadline timers", async () => {
  const sdk = makeSdkClient([
    { bodyDelayMs: null },
    { bodyDelayMs: 0, content: "recovered after stalled body" },
  ]);
  try {
    const result = await watched(callWithRetry(sdk.client, { model: "test", messages: [] }, {
      label: "verify_body_timeout", timeoutMs: 40, maxElapsedMs: 500,
      baseDelayMs: 1, jitterRatio: 0,
    }));
    check("stalled SDK body retries and recovers", result.choices[0].message.content, "recovered after stalled body");
    check("body timeout makes exactly two requests", sdk.requests.length, 2);
    check("timed-out SDK fetch receives abort", sdk.requests[0].abortReceived, true);
    check("retry gets a fresh un-aborted signal", sdk.requests[1].signal.aborted, false);
  } finally {
    sdk.dispose();
  }
});

await checkTimerCleanup("exhausted total deadline leaves no timers", async () => {
  const sdk = makeSdkClient([{ bodyDelayMs: null, ignoreAbort: true }]);
  try {
    await watched(callWithRetry(sdk.client, { model: "test", messages: [] }, {
      label: "verify_total_deadline", timeoutMs: 500, maxElapsedMs: 25,
      baseDelayMs: 1, jitterRatio: 0,
    }));
    check("body ignoring abort is still bounded", "resolved", "rejected");
  } catch (err) {
    check("full completion deadline rejects without transport cooperation",
      ["STRIDE_LLM_TIMEOUT", "STRIDE_LLM_DEADLINE"].includes(err.code), true);
    check("total deadline prevents further SDK attempts", sdk.requests.length, 1);
    check("uncooperative SDK fetch still receives abort", sdk.requests[0].abortReceived, true);
    check("deadline does not wait for body completion", sdk.requests[0].bodyCompleted, false);
  } finally {
    sdk.dispose();
  }
});

await checkTimerCleanup("late completion leaves no deadline timers", async () => {
  const sdk = makeSdkClient([{ bodyDelayMs: 60, ignoreAbort: true, content: "too late" }]);
  let accepted = false;
  try {
    try {
      await watched(callWithRetry(sdk.client, { model: "test", messages: [] }, {
        timeoutMs: 15, maxElapsedMs: 500, maxAttempts: 1,
      }).then((result) => {
        accepted = true;
        return result;
      }));
      check("late response rejects at deadline", "resolved", "rejected");
    } catch (err) {
      check("late response reports timeout", err.code, "STRIDE_LLM_TIMEOUT");
      check("late response receives abort before completing", sdk.requests[0].abortReceived, true);
      check("timeout returns before late body arrives", sdk.requests[0].bodyCompleted, false);
    }
    await watched(sdk.requests[0].bodyDone);
    // Let the SDK finish parsing the late body and settle its own promise.
    await new Promise((resolve) => nativeSetTimeout(resolve, 0));
    check("fake SDK eventually receives the late body", sdk.requests[0].bodyCompleted, true);
    check("late SDK success cannot replace the timeout", accepted, false);
  } finally {
    sdk.dispose();
  }
});

const expiredClient = makeClient([]);
try {
  await callWithRetry(expiredClient, { model: "test", messages: [] }, { maxElapsedMs: 0 });
  check("already-expired budget rejects", "resolved", "rejected");
} catch (err) {
  check("already-expired budget reports deadline", err.code, "STRIDE_LLM_DEADLINE");
  check("already-expired budget makes no request", expiredClient.calls.length, 0);
}

console.log(`${passed}`);
process.exit(failed ? 1 : 0);
