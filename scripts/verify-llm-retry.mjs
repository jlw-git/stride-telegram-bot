#!/usr/bin/env node
// Offline verification for llmRetry.callWithRetry.
// No network calls: fake OpenAI-compatible clients record request options and
// simulate transient/permanent failures.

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

console.log(`${passed}`);
process.exit(failed ? 1 : 0);
