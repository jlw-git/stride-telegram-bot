#!/usr/bin/env node
// Offline fault injection through the installed grammY router and OpenAI SDK.
// Every model response, Telegram result and profile is synthetic.
import assert from "node:assert/strict";
import { Bot } from "grammy";
import OpenAI from "openai";
import { registerHandlers } from "../app.js";
import { setStorage } from "../storage.js";
import { ensureChat, writeUserProfile, readState, setPendingChoices, appendExchange } from "../chatStore.js";

const files = new Map();
setStorage({
  async read(key) { return files.get(key) ?? null; },
  async write(key, value) { files.set(key, value); },
  async delete(key) { files.delete(key); },
  async list(prefix) { return [...files.keys()].filter(key => key.startsWith(prefix)); },
  async listChats() { return [...new Set([...files.keys()].map(key => key.split("/")[0]))]; },
});

const originalFetch = globalThis.fetch;
let unexpectedNetwork = 0;
globalThis.fetch = async () => {
  unexpectedNetwork++;
  throw new Error("Unexpected network access in offline delivery fault checks");
};
const originalWarn = console.warn;
const originalError = console.error;
let capturedErrors = [];
console.warn = (...args) => capturedErrors.push(args.map(String).join(" "));
console.error = (...args) => capturedErrors.push(args.map(String).join(" "));

const HEALTHY_TEXT = "What day and time would fit your evening walk?";
const completion = (message = { content: HEALTHY_TEXT }) => ({
  id: "synthetic-completion", object: "chat.completion", created: Math.floor(Date.now() / 1000),
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", ...message } }],
});
let responses = [];
let llmCalls = [];
const llm = new OpenAI({
  apiKey: "synthetic-offline-key", baseURL: "https://synthetic.invalid/v1", maxRetries: 0,
  fetch: async (input, options) => {
    const url = String(input);
    assert.equal(url, "https://synthetic.invalid/v1/chat/completions");
    const params = JSON.parse(options.body);
    llmCalls.push(params);
    if (params.model === "mock-safety") return Response.json(completion({ content: '{"category":0,"level":"L0"}' }));
    return Response.json(responses.length ? responses.shift() : completion());
  },
});
let sequence = 1;
let sends = [];
let fault = null;
const bot = new Bot("000000:synthetic-offline-token", {
  botInfo: {
    id: 1000, is_bot: true, first_name: "Synthetic Stride", username: "synthetic_stride_bot",
    can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false,
  },
});
bot.api.config.use(async (_previous, method, payload) => {
  const sent = { method, payload };
  sends.push(sent);
  const injected = fault?.(method, payload);
  if (injected) {
    sent.rejected = true;
    return { ok: false, ...injected };
  }
  return { ok: true, result: method === "sendMessage"
    ? { message_id: sequence++, date: Math.floor(Date.now() / 1000), chat: { id: payload.chat_id, type: "private" }, text: payload.text }
    : true };
});
registerHandlers(bot, llm, "mock-coach", null, "off", "mock-safety", true, false, false);

let chatSequence = 955380000;
async function fixture() {
  const id = chatSequence++;
  await ensureChat(id);
  await writeUserProfile(id, {
    name: "Synthetic Sam", location: "Bedok", interests: ["Walking"],
    motivation: "More energy", ablationArm: "B", ttmStage: "Preparation",
  });
  return id;
}
function message(id, text = "I prefer evening walks") {
  return bot.handleUpdate({ update_id: sequence++, message: {
    message_id: sequence++, date: Math.floor(Date.now() / 1000), chat: { id, type: "private" },
    from: { id, is_bot: false, first_name: "Sam" }, text,
  } });
}
function tap(id, turn) {
  return bot.handleUpdate({ update_id: sequence++, callback_query: {
    id: String(sequence++), from: { id, is_bot: false, first_name: "Sam" }, chat_instance: "offline", data: `pick:${turn}:0`,
    message: {
      message_id: 100, date: Math.floor(Date.now() / 1000), chat: { id, type: "private" },
      from: { id: 1000, is_bot: true, first_name: "Synthetic Stride" }, text: "Synthetic control",
    },
  } });
}
const coachCalls = () => llmCalls.filter(({ model }) => model === "mock-coach");
const visible = () => sends.filter(({ method, rejected }) => method === "sendMessage" && !rejected).map(({ payload }) => payload.text);
const tool = (name, args) => ({ id: "synthetic-tool", type: "function", function: { name, arguments: args } });

let passed = 0;
const failures = [];
async function check(name, fn) {
  responses = [];
  sends = [];
  llmCalls = [];
  capturedErrors = [];
  fault = null;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (error) { failures.push({ name, message: error.stack }); originalError(`  ✗ ${name}: ${error.message}`); }
}

try {
  await check("an empty provider response is retried once before replying", async () => {
    const id = await fixture();
    responses = [completion({ content: "" }), completion()];
    await message(id);
    assert.equal(coachCalls().length, 2);
    assert.deepEqual(visible(), [HEALTHY_TEXT]);
  });

  for (const [name, malformed] of [
    ["null completion", null],
    ["missing choices", { id: "synthetic-no-choices" }],
    ["null choices", { choices: null }],
    ["non-text content", completion({ content: { text: "unexpected provider shape" } })],
  ]) {
    await check(`${name} in HTTP 200 receives the same bounded recovery as empty output`, async () => {
      const id = await fixture();
      responses = [malformed, completion()];
      await message(id);
      assert.equal(coachCalls().length, 2, "one malformed completion must not immediately emit an outage");
      assert.deepEqual(visible(), [HEALTHY_TEXT]);
    });
  }

  for (const [name, calls] of [
    ["unknown tool", [tool("doesNotExist", "{}")]],
    ["invalid JSON tool arguments", [tool("scheduleActivity", "{")]],
    ["null tool arguments", [tool("scheduleActivity", "null")]],
    ["choices without visible content", [tool("offerChoices", '{"choices":["Evening walk","Yoga at home"]}')]],
  ]) {
    await check(`${name} cannot silently consume a user turn`, async () => {
      const id = await fixture();
      responses = [completion({ content: null, tool_calls: calls }), completion()];
      await message(id);
      assert.ok(visible().some(text => text.trim()), "every unusable tool response must recover with a visible message");
      assert.ok(coachCalls().length <= 2, "recovery remains bounded");
      assert.equal(JSON.parse(files.get(`${id}/state.json`)).current_goal ?? null, null);
    });
  }

  await check("internal markers without visible content cannot silently consume a turn", async () => {
    const id = await fixture();
    const before = files.get(`${id}/USER.md`);
    responses = [completion({ content: "[TTM: Action]" }), completion()];
    await message(id);
    assert.ok(visible().some(text => text.trim()));
    assert.ok(coachCalls().length <= 2);
    assert.equal(files.get(`${id}/USER.md`), before, "discarded output cannot apply its internal markers");
  });

  await check("repeated unusable completions end with one visible fallback", async () => {
    const id = await fixture();
    responses = [completion({ content: null, tool_calls: [tool("doesNotExist", "{}")] }), { choices: null }];
    await message(id);
    assert.equal(coachCalls().length, 2);
    assert.equal(visible().length, 1);
    assert.match(visible()[0], /kept your message/i);
    assert.match(files.get(`${id}/MEMORY.md`), /kept your message/i);
  });

  await check("valid tool-only schedule delivers its calendar without an extra model call", async () => {
    const id = await fixture();
    // Exercise the model/tool path with a real acceptance of the preceding
    // offer. A fully specified typed plan now uses deterministic confirmation.
    await appendExchange(id, "I'd like a short yoga session", "How about 15-minute yoga tomorrow at 7pm at home? Shall I save it?");
    responses = [completion({ content: null, tool_calls: [tool("scheduleActivity", JSON.stringify({
      activity: "15-min yoga", duration: "15 min", day: "Tomorrow", time: "7pm",
      location: "Home", benefit: "A little time to unwind.",
    }))] })];
    await message(id, "Yes, let's do that");
    assert.equal(coachCalls().length, 1);
    assert.equal(sends.filter(({ method }) => method === "sendDocument").length, 1);
    assert.equal((await readState(id)).current_goal.calendar_delivery, "sent");
  });

  await check("malformed optional tools do not discard valid visible coaching", async () => {
    const id = await fixture();
    responses = [completion({ content: HEALTHY_TEXT, tool_calls: [tool("setProfileField", "null")] })];
    const before = files.get(`${id}/USER.md`);
    await message(id);
    assert.equal(coachCalls().length, 1);
    assert.deepEqual(visible(), [HEALTHY_TEXT]);
    assert.equal(files.get(`${id}/USER.md`), before);
  });

  await check("discarded tool-only profile update has no persistent effects", async () => {
    const id = await fixture();
    const before = files.get(`${id}/USER.md`);
    responses = [completion({ content: null, tool_calls: [tool("setProfileField", '{"field":"name","value":"Wrong name"}')] }), completion()];
    await message(id);
    assert.equal(coachCalls().length, 2);
    assert.deepEqual(visible(), [HEALTHY_TEXT]);
    assert.equal(files.get(`${id}/USER.md`), before);
  });

  await check("non-array tool calls do not discard valid visible coaching", async () => {
    const id = await fixture();
    responses = [completion({ content: HEALTHY_TEXT, tool_calls: { length: 1 } })];
    await message(id);
    assert.equal(coachCalls().length, 1);
    assert.deepEqual(visible(), [HEALTHY_TEXT]);
  });

  await check("Markdown entity rejection resends the same text once as plain text", async () => {
    const id = await fixture();
    fault = (method, payload) => method === "sendMessage" && payload.parse_mode === "Markdown"
      ? { error_code: 400, description: "Bad Request: can't parse entities: Can't find end of the entity" } : null;
    await message(id);
    const attempts = sends.filter(({ method }) => method === "sendMessage");
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].payload.parse_mode, "Markdown");
    assert.equal(attempts[1].payload.parse_mode, undefined);
    assert.deepEqual(visible(), [HEALTHY_TEXT]);
  });

  for (const [code, description, parameters] of [
    [429, "Too Many Requests: retry after 30", { retry_after: 30 }],
    [500, "Internal Server Error", undefined],
  ]) {
    await check(`Telegram ${code} does not trigger an immediate plain-text duplicate attempt`, async () => {
      const id = await fixture();
      fault = method => method === "sendMessage" ? { error_code: code, description, parameters } : null;
      await message(id).catch(() => {});
      assert.equal(sends.filter(({ method }) => method === "sendMessage").length, 1, "plain text only repairs formatting errors");
      fault = null;
      await message(id, "Could we choose a time?");
      assert.deepEqual(visible(), [HEALTHY_TEXT], "a send exception must release the chat lock");
    });
  }

  for (const failedMethod of ["answerCallbackQuery", "sendMessage"]) {
    await check(`failed ${failedMethod} feedback cannot discard a valid quick-reply selection`, async () => {
      const id = await fixture();
      const turn = await setPendingChoices(id, ["Evening walk", "Yoga at home"]);
      let failed = false;
      fault = (method, payload) => {
        if (!failed && method === failedMethod && (method !== "sendMessage" || payload.text.startsWith("✓ "))) {
          failed = true;
          return { error_code: 400, description: method === "answerCallbackQuery"
            ? "Bad Request: query is too old and response timeout expired or query ID is invalid"
            : "Bad Request: synthetic confirmation delivery rejection" };
        }
        return null;
      };
      await tap(id, turn);
      assert.equal(coachCalls().length, 1, "coaching must process the consumed choice despite failed cosmetic feedback");
      assert.equal(coachCalls()[0].messages.at(-1).content, "Evening walk");
      assert.ok(visible().includes(HEALTHY_TEXT));
      await tap(id, turn);
      assert.equal(coachCalls().length, 1, "the original choice remains single use");
      assert.ok(sends.some(({ method, payload }) => method === "answerCallbackQuery" && payload.text === "That choice has expired."));
      assert.deepEqual((await readState(id)).pending_choices, []);
    });
  }
  assert.equal(unexpectedNetwork, 0);
} finally {
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
  console.error = originalError;
}
for (const failure of failures) console.error(`${failure.name}\n${failure.message}`);
console.log(`\n${passed} delivery fault checks passed; ${failures.length} failed.`);
if (failures.length) process.exitCode = 1;
