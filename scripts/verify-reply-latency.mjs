#!/usr/bin/env node
// Content-free tracing, nonblocking typing and coaching-only settings.
import assert from "node:assert/strict";
import { coachingConfigFromEnv, coachingRequestOptions } from "../coachConfig.js";
import { replyFeedback, timeStage, withReplyTiming } from "../replyTiming.js";
import { callWithRetry } from "../llmRetry.js";
import { processUserText } from "../app.js";
import { withChatLock } from "../chatLock.js";
import { setStorage } from "../storage.js";
import { ensureChat, writeMotivation, writeUserProfile } from "../chatStore.js";

let passed = 0;
const logs = [];
const originalLog = console.log;
console.log = line => {
  try { logs.push(JSON.parse(line)); } catch { /* Ignore unrelated output. */ }
};
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
async function watched(work) {
  let timer;
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("latency test watchdog expired")), 1_000);
    })]);
  } finally { clearTimeout(timer); }
}

try {
  assert.deepEqual(coachingRequestOptions(), { reasoning: { effort: "low" } });
  assert.deepEqual(coachingRequestOptions({ reasoning: "none", providerSort: "latency" }), {
    reasoning: { effort: "none" }, provider: { sort: "latency" },
  });
  assert.deepEqual(coachingConfigFromEnv({ COACH_REASONING: " ", COACH_PROVIDER_SORT: "" }), {
    reasoning: "low", providerSort: "default", fastText: false,
  });
  assert.throws(() => coachingConfigFromEnv({ COACH_REASONING: "typo" }), /Invalid/);
  assert.throws(() => coachingRequestOptions({ providerSort: "fastest" }), /Invalid/);
  passed += 5;

  const privateText = "SYNTHETIC_PRIVATE_TEXT_DO_NOT_LOG";
  let deliveries = 0;
  const ctx = { async reply(text) {
    assert.equal(this, ctx);
    if (text === "fail") throw new Error(privateText);
    deliveries++;
    return { message_id: deliveries };
  } };
  const originalReply = ctx.reply;
  await withReplyTiming(ctx, async () => {
    await replyFeedback(ctx, privateText);
    assert.equal(logs.some(row => row.stage === "first_reply"), false);
    await ctx.reply("fail").catch(() => {});
    assert.equal(logs.some(row => row.stage === "first_reply"), false);
    await withReplyTiming(ctx, () => ctx.reply(privateText));
    await ctx.reply(privateText);
  });
  assert.equal(logs.filter(row => row.stage === "first_reply").length, 1);
  assert.equal(logs.filter(row => row.stage === "turn_total").length, 1);
  assert.equal(logs.find(row => row.stage === "telegram_delivery" && row.outcome === "error") != null, true);
  assert.equal(ctx.reply, originalReply);
  assert.equal(JSON.stringify(logs).includes(privateText), false);
  passed += 7;

  const failingCtx = { async reply() {} };
  const failedStart = logs.length;
  await assert.rejects(withReplyTiming(failingCtx, () => timeStage(failingCtx, "test_failure", () => {
    throw new Error(privateText);
  })), /SYNTHETIC_PRIVATE/);
  assert.equal(logs.slice(failedStart).find(row => row.stage === "turn_total")?.outcome, "error");
  assert.equal(logs.slice(failedStart).find(row => row.stage === "turn_total")?.first_reply_ms, null);
  passed += 3;

  const db = new Map();
  setStorage({
    async read(key) { return db.get(key) ?? null; },
    async write(key, value) { db.set(key, value); },
    async delete(key) { db.delete(key); },
    async list() { return []; },
  });
  const chatId = "synthetic-latency-check";
  await ensureChat(chatId);
  await writeUserProfile(chatId, { name: "Test", location: "Bedok", interests: ["Walking"] });
  await writeMotivation(chatId, "Less stress");
  const requests = [];
  const llm = { chat: { completions: { async create(params) {
    requests.push(params);
    return { provider: "synthetic-provider", choices: [{ finish_reason: "stop", message: {
      content: params.model === "safety" ? '{"category":0,"level":"L0"}' : "A gentle walk near home could give you a little space to unwind. What day works for you?",
    } }], usage: { prompt_tokens: 100, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 0 } } };
  } } } };
  const typing = deferred();
  const sent = [];
  let typingCalls = 0;
  const realCtx = {
    chat: { id: chatId },
    async reply(text) { sent.push(text); },
    replyWithChatAction() { typingCalls++; return typing.promise; },
  };
  const lockEntered = deferred();
  const unlock = deferred();
  const blocker = withChatLock(chatId, () => { lockEntered.resolve(); return unlock.promise; });
  await lockEntered.promise;
  const runtimeStart = logs.length;
  const work = processUserText(realCtx, chatId, "Could you suggest two gentle options to help me unwind?", llm, "coach", "off", "safety", false, {
    coaching: { reasoning: "none", providerSort: "latency" },
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(requests.length, 0, "same-chat queue remains serialized");
  unlock.resolve();
  try { await watched(work); } finally { typing.resolve(); await blocker; }
  assert.equal(sent.length, 1, "stalled typing does not block a reply");
  assert.equal(typingCalls, 1);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].reasoning, { effort: "low" });
  assert.equal(requests[0].provider, undefined, "safety provider routing unaffected");
  assert.deepEqual(requests[1].reasoning, { effort: "none" });
  assert.deepEqual(requests[1].provider, { sort: "latency" });
  const runtimeLogs = logs.slice(runtimeStart);
  assert.ok(runtimeLogs.find(row => row.stage === "queue_wait")?.duration_ms >= 5);
  for (const stage of ["storage_prepare", "safety_classify", "prompt_prepare", "coaching", "first_reply", "turn_total"]) {
    assert.ok(runtimeLogs.some(row => row.stage === stage), `missing ${stage}`);
  }
  const attemptLogs = runtimeLogs.filter(row => row.event === "llm_attempt");
  assert.equal(attemptLogs.length, 2);
  assert.ok(attemptLogs.every(row => row.trace_id === runtimeLogs.find(row => row.stage === "turn_total").trace_id));
  assert.equal(attemptLogs[1].reasoning_tokens, 0);
  assert.equal(JSON.stringify(runtimeLogs).includes("Could you suggest"), false);
  passed += 19;

  // Retry successes and failures both emit metadata, with absent usage null
  // rather than zero. Neither request content nor thrown messages leak.
  let calls = 0;
  const attemptStart = logs.length;
  await callWithRetry({ chat: { completions: { async create() {
    if (++calls === 1) throw Object.assign(new Error(privateText), { status: 503 });
    return { choices: [{ message: { content: privateText } }] };
  } } } }, { model: "test", messages: [{ role: "user", content: privateText }] }, {
    traceId: "retry-test", baseDelayMs: 1, jitterRatio: 0,
  });
  const retries = logs.slice(attemptStart).filter(row => row.event === "llm_attempt");
  assert.deepEqual(retries.map(row => row.outcome), ["error", "ok"]);
  assert.equal(retries[1].reasoning_tokens, null);
  assert.ok(retries.every(row => row.trace_id === "retry-test"));
  assert.equal(JSON.stringify(logs).includes(privateText), false);
  passed += 4;
} finally {
  console.log = originalLog;
}
console.log(`${passed} assertions passed`);
