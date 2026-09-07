#!/usr/bin/env node
// Offline fault injection through the real OpenAI SDK. The provider rejects
// requests until its advertised cooldown expires; a virtual clock keeps this
// fast and exercises seconds/HTTP-date Retry-After without live requests.

import OpenAI from "openai";
import { callWithRetry } from "../llmRetry.js";

let passed = 0;
let failed = 0;
const epoch = Date.parse("2026-09-07T00:00:00Z");

function check(name, actual, expected) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}\n      expected: ${JSON.stringify(expected)}\n      actual:   ${JSON.stringify(actual)}`);
  }
}

async function withClock(run) {
  const original = { now: Date.now, setTimeout, clearTimeout };
  const pending = new Map();
  let now = epoch;
  let nextId = 0;
  let settled = false;
  let value;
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
      (result) => { settled = true; value = result; },
      (error) => { settled = true; failure = error; },
    );
    for (let turn = 0; turn < 100 && !settled; turn++) {
      // Drain SDK promise/response parsing before advancing a deadline timer.
      await new Promise((resolve) => setImmediate(resolve));
      if (settled) break;
      const next = [...pending].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) throw new Error("Provider test stalled without a timer");
      pending.delete(next[0]);
      now = next[1].at;
      next[1].callback();
    }
    if (!settled) throw new Error("Provider test virtual-clock watchdog expired");
    if (failure) throw failure;
    check("completed provider call leaves no deadline timers", pending.size, 0);
    return { ...value, elapsed: now - epoch };
  } finally {
    Date.now = original.now;
    globalThis.setTimeout = original.setTimeout;
    globalThis.clearTimeout = original.clearTimeout;
  }
}

async function scenario({
  status = 429, headers = {}, readyAfter = 0, alwaysFail = false, budget = 5_000,
  transformError, responseDelayMs = 0,
}) {
  return withClock(async () => {
    const requests = [];
    const providerErrors = [];
    const client = new OpenAI({
      apiKey: "offline-test-key",
      fetch: async () => {
        const at = Date.now() - epoch;
        requests.push(at);
        if (responseDelayMs) await new Promise((resolve) => setTimeout(resolve, responseDelayMs));
        if (requests.length === 1 || at < readyAfter || alwaysFail) {
          return new Response(JSON.stringify({ error: { message: "Synthetic provider cooldown", type: "rate_limit" } }), {
            status, headers: { "content-type": "application/json", ...headers },
          });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: "recovered" } }] }), {
          headers: { "content-type": "application/json" },
        });
      },
    });
    // Keep SDK parsing real, but also exercise transports that surface native
    // Headers or response.headers rather than OpenAI's plain error.headers.
    const transport = { chat: { completions: {
      create: (...args) => client.chat.completions.create(...args).catch((err) => {
        providerErrors.push(err);
        transformError?.(err);
        throw err;
      }),
    } } };
    try {
      const result = await callWithRetry(transport, { model: "offline", messages: [] }, {
        label: "verify_provider_backoff", timeoutMs: 5_000, maxElapsedMs: budget,
        baseDelayMs: 300, jitterRatio: 0,
      });
      return { requests, content: result.choices[0].message.content, errorStatus: null };
    } catch (err) {
      return {
        requests, content: null, errorStatus: err.status ?? err.code,
        originalError: err === providerErrors.at(-1),
      };
    }
  });
}

console.log("\nProvider backoff — real SDK, synthetic HTTP faults:");

const seconds = await scenario({ headers: { "Retry-After": "2" }, readyAfter: 2_000 });
check("429 recovers after the provider's seconds cooldown", seconds.content, "recovered");
check("429 makes no request before Retry-After expires", seconds.requests, [0, 2_000]);

const date = await scenario({
  status: 503, headers: { "Retry-After": new Date(epoch + 3_000).toUTCString() }, readyAfter: 3_000,
});
check("503 recovers after HTTP-date Retry-After", date.content, "recovered");
check("503 makes no request before the provider's HTTP date", date.requests, [0, 3_000]);

const milliseconds = await scenario({
  headers: { "Retry-After-Ms": "1500", "Retry-After": "4" }, readyAfter: 1_500,
});
check("SDK millisecond cooldown takes precedence over seconds", milliseconds.requests, [0, 1_500]);
check("millisecond cooldown recovers", milliseconds.content, "recovered");

const invalidMilliseconds = await scenario({
  headers: { "Retry-After-Ms": "garbage", "Retry-After": "2" }, readyAfter: 2_000,
});
check("invalid milliseconds falls back to valid Retry-After seconds", invalidMilliseconds.requests, [0, 2_000]);

const nativeHeaders = await scenario({
  headers: { "Retry-After": "2" }, readyAfter: 2_000,
  transformError(err) { err.headers = new Headers(err.headers); },
});
check("native Headers retain provider cooldown", nativeHeaders.requests, [0, 2_000]);

const responseHeaders = await scenario({
  headers: { "Retry-After": "2" }, readyAfter: 2_000,
  transformError(err) {
    err.response = { status: err.status, headers: { "ReTrY-AfTeR": err.headers["retry-after"] } };
    delete err.headers;
  },
});
check("response.headers objects match header names case-insensitively", responseHeaders.requests, [0, 2_000]);

for (const cooldown of ["5", "30"]) {
  const exhausted = await scenario({ headers: { "Retry-After": cooldown }, readyAfter: Number(cooldown) * 1_000 });
  check(`${cooldown}s cooldown outside the budget preserves the provider error`, exhausted.errorStatus, 429);
  check(`${cooldown}s cooldown retains the original SDK error object`, exhausted.originalError, true);
  check(`${cooldown}s cooldown outside the budget makes only one request`, exhausted.requests, [0]);
  check(`${cooldown}s cooldown outside the budget does not hold the chat lock`, exhausted.elapsed, 0);
}

const consumedBudget = await scenario({
  headers: { "Retry-After": "2" }, responseDelayMs: 3_500, alwaysFail: true,
});
check("provider cooldown is checked against the remaining budget", consumedBudget.requests, [0]);
check("time already spent upstream does not extend the total budget", consumedBudget.elapsed, 3_500);
check("insufficient remaining budget preserves the SDK error", consumedBudget.originalError, true);

for (const header of ["not-a-delay", "-1", "-9999", "2garbage", "0", new Date(epoch - 60_000).toUTCString()]) {
  const fallback = await scenario({ headers: { "Retry-After": header } });
  check(`invalid/expired Retry-After ${JSON.stringify(header)} uses local backoff`, fallback.requests, [0, 300]);
  check(`invalid/expired Retry-After ${JSON.stringify(header)} still recovers`, fallback.content, "recovered");
}

const noHeader = await scenario({ status: 503 });
check("missing Retry-After keeps local backoff", noHeader.requests, [0, 300]);

const repeated = await scenario({ headers: { "Retry-After": "2" }, alwaysFail: true });
check("repeated provider throttling waits before each retry", repeated.requests, [0, 2_000, 4_000]);
check("persistent throttling remains bounded to three attempts", repeated.errorStatus, 429);

const auth = await scenario({ status: 401, headers: { "Retry-After": "2" } });
check("authentication errors remain non-retryable despite Retry-After", auth.errorStatus, 401);
check("authentication errors make only one SDK request", auth.requests, [0]);
check("authentication errors do not sleep", auth.elapsed, 0);

console.log(`${passed}`);
process.exit(failed ? 1 : 0);
