#!/usr/bin/env node
// Exercise the production adapter's bounded write retries without live KV.
import assert from "node:assert/strict";
import { makeKvStorage } from "../kvStorage.js";

const originalSetTimeout = globalThis.setTimeout;
const waits = [];
globalThis.setTimeout = (callback, delay) => {
  waits.push(delay);
  queueMicrotask(callback);
  return 0;
};
let passed = 0;
const failures = [];
async function check(name, run) {
  waits.length = 0;
  try { await run(); passed++; console.log(`  ✓ ${name}`); }
  catch (error) { failures.push(`${name}: ${error.stack}`); }
}
function fixture(errors = []) {
  const calls = [];
  const kv = {
    async put(...args) {
      calls.push(args);
      const error = errors[calls.length - 1];
      if (error) throw error;
    },
  };
  return { adapter: makeKvStorage(kv), calls };
}
const throttled = () => new Error("KV PUT failed: 429 Too Many Requests");

try {
  await check("successful writes have no delay or retries", async () => {
    const { adapter, calls } = fixture();
    await adapter.write("synthetic/state.json", "first");
    assert.deepEqual(calls, [["chats/synthetic/state.json", "first"]]);
    assert.deepEqual(waits, []);
  });

  for (const [name, error] of [
    ["Cloudflare PUT error", throttled()],
    ["HTTP status", Object.assign(new Error("throttled"), { status: 429 })],
    ["response status", Object.assign(new Error("throttled"), { response: { status: 429 } })],
  ]) {
    await check(`${name} recovers with the original key and value after 1.1 seconds`, async () => {
      const { adapter, calls } = fixture([error]);
      const payload = '{"pending_action":"await_pivot_reason"}';
      let persisted = false;
      const writing = adapter.write("synthetic/state.json", payload).then(() => { persisted = true; });
      assert.equal(persisted, false, "write cannot finish before persistence");
      await writing;
      assert.deepEqual(calls, Array(2).fill(["chats/synthetic/state.json", payload]));
      assert.deepEqual(waits, [1100]);
    });
  }

  await check("two throttles recover within three total attempts and retain awaited write order", async () => {
    const { adapter, calls } = fixture([throttled(), throttled()]);
    await adapter.write("synthetic/state.json", "first");
    await adapter.write("synthetic/state.json", "second");
    assert.deepEqual(calls.map(([, value]) => value), ["first", "first", "first", "second"]);
    assert.deepEqual(waits, [1100, 1100]);
  });

  await check("sustained throttling stops after three attempts and preserves the final error", async () => {
    const last = throttled();
    const { adapter, calls } = fixture([throttled(), throttled(), last]);
    await assert.rejects(adapter.write("synthetic/state.json", "pending"), (error) => error === last);
    assert.equal(calls.length, 3);
    assert.deepEqual(waits, [1100, 1100]);
  });

  for (const error of [
    new Error("KV PUT failed: 500 Internal Server Error"),
    Object.assign(new Error("forbidden"), { status: 403 }),
    new Error("Unexpected error 429 while decoding state"),
  ]) {
    await check(`${error.message} propagates immediately`, async () => {
      const { adapter, calls } = fixture([error]);
      await assert.rejects(adapter.write("synthetic/state.json", "pending"), (caught) => caught === error);
      assert.equal(calls.length, 1);
      assert.deepEqual(waits, []);
    });
  }
} finally {
  globalThis.setTimeout = originalSetTimeout;
}

for (const failure of failures) console.error(failure);
console.log(`${passed} KV storage checks passed; ${failures.length} failed.`);
if (failures.length) process.exitCode = 1;
