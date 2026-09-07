#!/usr/bin/env node
// Offline shared-budget regression: the real SDK receives synthetic bodies.
import assert from "node:assert/strict";
import OpenAI from "openai";
import { runCoachingTurn, parseCoachCompletion, coachingFailureMetadata } from "../coachCompletion.js";
import { setStorage } from "../storage.js";
import { appendExchange, readMemoryForPrompt } from "../chatStore.js";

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
  await check("observed journal heading is absent from visible and persisted completion text", async () => {
    const heading = "## 2026-09-07 06:27 (continued)";
    const answer = "Would a short walk near home fit your afternoon?";
    const files = new Map();
    setStorage({
      async read(key) { return files.get(key) ?? null; },
      async write(key, value) { files.set(key, value); },
    });
    for (const toolCalls of [undefined, [tool("offerChoices", '{"choices":["Short walk","Gentle stretch"]}')]]) {
      const raw = completion(`${heading}\n\n${answer}`, { tool_calls: toolCalls });
      const parsed = parseCoachCompletion(raw);
      assert.equal(parsed.usable, true);
      assert.equal(parsed.extracted.cleaned, answer, "the app's visible reply has no journal heading");
      assert.equal(parsed.text, answer, "the text supplied to conversation persistence is also clean");
      const client = fakeClient([raw]);
      assert.equal((await runCoachingTurn(client, params)).text, answer);
      assert.equal(client.requests.length, 1, "a useful reply needs no regeneration after removing scaffolding");
      await appendExchange("synthetic-heading-check", "Continue", parsed.text);
    }
    const memory = await readMemoryForPrompt("synthetic-heading-check");
    assert.ok(memory.includes(answer));
    assert.ok(!memory.includes(heading), "model-generated journal heading cannot be reintroduced on the next turn");
  });

  await check("a journal-heading-only completion stays unusable and follows bounded recovery", async () => {
    const raw = completion("## 2026-09-07 06:27 (continued)\n");
    const parsed = parseCoachCompletion(raw);
    assert.equal(parsed.usable, false);
    assert.equal(parsed.text, "");
    assert.equal(parsed.extracted.cleaned, "");
    const client = fakeClient([raw, completion("What time would fit your walk?")]);
    const recovered = await runCoachingTurn(client, params);
    assert.equal(client.requests.length, 2);
    assert.equal(recovered.text, "What time would fit your walk?");
    assert.equal(recovered.extracted.cleaned, recovered.text);
    const stillEmpty = fakeClient([raw, raw]);
    await assert.rejects(runCoachingTurn(stillEmpty, params), { code: "STRIDE_COACH_UNUSABLE" });
    assert.equal(stillEmpty.requests.length, 2, "repeated scaffolding cannot become a visible response or an unbounded retry");
  });

  await check("ordinary date references and quoted journal text remain intact", async () => {
    for (const text of [
      "The event is on 2026-09-07 at 06:27. Would another time fit?",
      'You wrote "## 2026-09-07 06:27 (continued)". What did you mean?',
    ]) {
      const parsed = parseCoachCompletion(completion(text));
      assert.equal(parsed.usable, true);
      assert.equal(parsed.text, text);
      assert.equal(parsed.extracted.cleaned, text);
    }
  });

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

  const reasoningParams = { ...params, reasoning: { effort: "low" }, provider: { sort: "latency" } };
  await check("fast text uses one non-reasoning default-route call and accepts concise choice buttons", async () => {
    const client = fakeClient([completion("Which option feels manageable?\n[BTN: Short walk]\n[BTN: Gentle stretch]")]);
    const labels = [];
    const result = await runCoachingTurn(client, reasoningParams, {
      fastText: true, onAttempt: (label, work) => { labels.push(label); return work(); },
    });
    assert.equal(result.extracted.cleaned, "Which option feels manageable?");
    assert.deepEqual(result.extracted.buttons, ["Short walk", "Gentle stretch"]);
    assert.equal(client.requests.length, 1);
    assert.deepEqual(labels, ["coaching_fast_text"]);
    assert.deepEqual(client.requests[0].request.reasoning, { effort: "none" });
    assert.equal(Object.hasOwn(client.requests[0].request, "provider"), false);
    assert.equal(client.requests[0].options.timeout <= 20_000, true);
    assert.deepEqual(reasoningParams.reasoning, { effort: "low" }, "original params are untouched");
    assert.deepEqual(reasoningParams.provider, { sort: "latency" });
  });

  await check("a fabricated fast card for a day-only answer is discarded before reasoning clarification", async () => {
    const fastCard = completion("Saved your plan.\n```json\n" + JSON.stringify({ activity: "Walk", duration: "10 minutes",
      day: "Tuesday", time: "7:30pm", location: "Home" }) + "\n```");
    const client = fakeClient([fastCard, completion("What time on Tuesday would fit?")]);
    const result = await runCoachingTurn(client, { ...reasoningParams, messages: [{ role: "user", content: "Tuesday" }] }, { fastText: true });
    assert.equal(client.requests.length, 2);
    assert.equal(result.text, "What time on Tuesday would fit?");
    assert.equal(result.extracted.card, null);
    assert.deepEqual(client.requests[1].request.reasoning, { effort: "low" });
    assert.deepEqual(client.requests[1].request.provider, { sort: "latency" });
  });

  await check("fast profile/stage effects, mutation tools and mixed markers all fall through", async () => {
    const variants = [
      completion("Got it.\nONBOARD_NAME: Private wrong name"),
      completion("Got it.\nONBOARD_LOCATION: Bedok"),
      completion("Got it.\nONBOARD_MOTIVATION: More energy"),
      completion('Got it.\nONBOARD_COMPLETE: {"name":"Sam","location":"Bedok","interests":["Walking"]}'),
      completion("Got it.\n[TTM: Action]"),
      completion("Got it.", { tool_calls: [tool("setProfileField", '{"field":"name","value":"Private wrong name"}')] }),
      completion("Got it.", { tool_calls: [tool("setProfileField", "{")] }),
      completion("Saved.", { tool_calls: [tool("scheduleActivity", '{"activity":"Walk","day":"Tuesday","time":"7pm","location":"Home"}')] }),
      completion("Got it.\nONBOARD_NAME: Private wrong name", { tool_calls: [tool("offerChoices", '{"choices":["Walk"]}')] }),
      completion("Got it.", { tool_calls: [tool("setTtmStage", '{"stage":"Action"}')] }),
      completion("Got it.", { tool_calls: [tool("unknown", "{}")] }),
    ];
    for (const fast of variants) {
      const client = fakeClient([fast, completion()]);
      const result = await runCoachingTurn(client, reasoningParams, { fastText: true });
      assert.equal(client.requests.length, 2);
      assert.equal(result.text, "Which day would fit?");
      assert.equal(result.extracted.onboardName, null);
      assert.equal(result.extracted.card, null);
      assert.equal(result.extracted.ttmStage, null);
      assert.equal(logs.at(-2).event, "coaching_fast_fallthrough");
      assert.equal(logs.at(-2).reason, "side_effects");
    }
  });

  await check("fast tool-mode choice buttons remain allowed without mutations", async () => {
    const client = fakeClient([completion("Which option fits?", { tool_calls: [tool("offerChoices", '{"choices":["Short walk","Gentle stretch"]}')] })]);
    const result = await runCoachingTurn(client, reasoningParams, { fastText: true });
    assert.equal(client.requests.length, 1);
    assert.deepEqual(result.extracted.buttons, ["Short walk", "Gentle stretch"]);
  });

  await check("malformed tool-call containers reject while absent/null containers remain valid", async () => {
    for (const calls of [{ length: 1 }, "offerChoices", 1, true, [null], [{ function: { name: "offerChoices", arguments: '{"choices":["Walk","Stretch"]}' } }]]) {
      const client = fakeClient([completion("Which option fits?", { tool_calls: calls }), completion()]);
      assert.equal((await runCoachingTurn(client, reasoningParams, { fastText: true })).text, "Which day would fit?");
      assert.equal(client.requests.length, 2);
      assert.equal(logs.findLast(row => row.event === "coaching_fast_fallthrough").reason, "malformed_tools");
    }
    for (const calls of [undefined, null, []]) {
      const client = fakeClient([completion("Which option fits?", { tool_calls: calls })]);
      assert.equal((await runCoachingTurn(client, reasoningParams, { fastText: true })).text, "Which option fits?");
      assert.equal(client.requests.length, 1);
    }
  });

  await check("choice-tool arguments must satisfy the bounded string-array contract", async () => {
    for (const args of ["{", "null", "[]", "true", "{}", '{"choices":"Walk"}', '{"choices":["Walk"]}',
      '{"choices":["Walk",null]}', '{"choices":["Walk",7]}', '{"choices":["Walk",{}]}',
      '{"choices":["Walk","  "]}', '{"choices":["A","B","C","D","E"]}',
      JSON.stringify({ choices: ["Walk", "x".repeat(31)] }), { choices: ["Walk", "Stretch"] }]) {
      const client = fakeClient([completion("Which option fits?", { tool_calls: [tool("offerChoices", args)] }), completion()]);
      assert.equal((await runCoachingTurn(client, reasoningParams, { fastText: true })).text, "Which day would fit?");
      assert.equal(client.requests.length, 2);
      assert.equal(logs.findLast(row => row.event === "coaching_fast_fallthrough").reason, "malformed_tools");
    }
  });

  await check("internal effect and nested button markers cannot become visible choice labels", async () => {
    for (const label of ["[TTM: Action]", "ONBOARD_NAME: Sam", "[BTN: Walk]", "```json {} ```"]) {
      const client = fakeClient([completion("Which option fits?", {
        tool_calls: [tool("offerChoices", JSON.stringify({ choices: ["Walk", label] }))],
      }), completion()]);
      assert.equal((await runCoachingTurn(client, reasoningParams, { fastText: true })).text, "Which day would fit?");
      assert.equal(client.requests.length, 2);
    }
    const nested = fakeClient([completion("Which option fits?\n[BTN: Walk [BTN: hidden]]\n[BTN: Stretch]"), completion()]);
    assert.equal((await runCoachingTurn(nested, reasoningParams, { fastText: true })).text, "Which day would fit?");
    assert.equal(nested.requests.length, 2);
    assert.equal(logs.findLast(row => row.event === "coaching_fast_fallthrough").reason, "internal_markers");
  });

  await check("exposed internal planning and more than 80 visible words cannot reach the app", async () => {
    for (const text of ["The user has confirmed the time. Proceed to Stage4 and make the card.",
      "Profile says the user likes walking. Which day would fit?", "<think>Decide what to say</think> Hi!",
      "word ".repeat(81), "word ".repeat(79) + "\n[BTN: Short walk]"]) {
      const client = fakeClient([completion(text), completion()]);
      const result = await runCoachingTurn(client, reasoningParams, { fastText: true });
      assert.equal(client.requests.length, 2);
      assert.equal(result.text, "Which day would fit?");
    }
    const client = fakeClient([completion("word ".repeat(78) + "\n[BTN: Walk]\n[BTN: Stretch]")]);
    const result = await runCoachingTurn(client, reasoningParams, { fastText: true });
    assert.equal(client.requests.length, 1, "80 words including button labels are accepted");
    assert.equal(result.extracted.buttons.length, 2);
  });

  await check("a fast transport failure gets no fast retry and safely falls through", async () => {
    const client = fakeClient([Object.assign(new Error("private fast failure body"), { status: 503, code: "TEMPORARY_ERROR" }), completion()]);
    const result = await runCoachingTurn(client, reasoningParams, { fastText: true });
    assert.equal(client.requests.length, 2);
    assert.equal(result.text, "Which day would fit?");
    assert.deepEqual(client.requests.map(item => item.request.reasoning.effort), ["none", "low"]);
    const fallthrough = logs.findLast(row => row.event === "coaching_fast_fallthrough");
    assert.equal(fallthrough.reason, "error");
    assert.equal(fallthrough.code, "TEMPORARY_ERROR");
    assert.doesNotMatch(JSON.stringify(logs), /private fast failure body|Private wrong name|Stage4/);
  });

  await check("unbacked prose calendar-write claims fall through while memory acknowledgement remains allowed", async () => {
    for (const text of ["I've saved your plan for Tuesday.", "Your activity is scheduled.",
      "Your plan has been confirmed for Tuesday.", "Saved your activity for Tuesday at 7pm."]) {
      const client = fakeClient([completion(text), completion("What time on Tuesday would fit?")]);
      const result = await runCoachingTurn(client, reasoningParams, { fastText: true });
      assert.equal(client.requests.length, 2);
      assert.equal(result.text, "What time on Tuesday would fit?");
      assert.equal(logs.findLast(row => row.event === "coaching_fast_fallthrough").reason, "write_claim");
    }
    const ack = "I'll remember that you prefer walks near home.";
    const client = fakeClient([completion(ack)]);
    assert.equal((await runCoachingTurn(client, reasoningParams, { fastText: true })).text, ack);
    assert.equal(client.requests.length, 1);
  });

  await check("a healthy fast response body at 12 seconds completes without premature fallback", async () => {
    const labels = [];
    const elapsed = await withClock(async () => {
      // Headers arrive immediately. The old eight-second limit abandoned this
      // valid body and left too little time for the slower reasoning response.
      const sdk = sdkClient([{ delay: 12_000, response: completion("Would a short walk near home fit?") }, { delay: 18_000 }]);
      try {
        const result = await runCoachingTurn(sdk.client, reasoningParams, {
          fastText: true, onAttempt: (label, work) => { labels.push(label); return work(); },
        });
        assert.equal(result.text, "Would a short walk near home fit?");
        assert.equal(sdk.requests.length, 1);
        assert.equal(sdk.requests[0].completed, true);
        assert.equal(sdk.requests[0].aborted, false);
      } finally { sdk.dispose(); }
    });
    assert.equal(elapsed, 12_000);
    assert.deepEqual(labels, ["coaching_fast_text"]);
  });

  await check("fast deadline uses 20 seconds and leaves at most five seconds for reasoning", async () => {
    const labels = [];
    const elapsed = await withClock(async () => {
      const sdk = sdkClient([{ delay: null, ignoreAbort: true }, { delay: 6_000 }]);
      try {
        await assert.rejects(runCoachingTurn(sdk.client, reasoningParams, {
          fastText: true, onAttempt: (label, work) => { labels.push(label); return work(); },
        }), { code: "STRIDE_LLM_TIMEOUT" });
        assert.equal(sdk.requests.length, 2);
        assert.equal(sdk.requests[0].aborted, true);
        assert.equal(sdk.requests[1].aborted, true);
        assert.equal(sdk.requests[1].completed, false);
      } finally { sdk.dispose(); }
    });
    assert.equal(elapsed, 25_000);
    assert.deepEqual(labels, ["coaching_fast_text", "coaching"]);
    assert.equal(logs.findLast(row => row.event === "coaching_fast_fallthrough").remaining_ms, 5_000);
  });

  await check("late fast mutation output is discarded and reasoning receives only the remaining budget", async () => {
    for (const reasoningDelay of [4_000, 7_000]) {
      const labels = [];
      const elapsed = await withClock(async () => {
        const sdk = sdkClient([{ delay: 19_000, response: completion("[TTM: Action]") }, { delay: reasoningDelay }]);
        try {
          const running = runCoachingTurn(sdk.client, reasoningParams, {
            fastText: true, onAttempt: (label, work) => { labels.push(label); return work(); },
          });
          if (reasoningDelay === 4_000) {
            const result = await running;
            assert.equal(result.text, "Which day would fit?");
            assert.equal(result.extracted.ttmStage, null, "late fast effects never enter the accepted response");
          } else await assert.rejects(running, { code: "STRIDE_LLM_TIMEOUT" });
          assert.equal(sdk.requests.length, 2);
          assert.equal(sdk.requests[0].completed, true);
          assert.equal(sdk.requests[0].aborted, false);
          assert.equal(sdk.requests[1].aborted, reasoningDelay === 7_000);
        } finally { sdk.dispose(); }
      });
      assert.equal(elapsed, reasoningDelay === 4_000 ? 23_000 : 25_000);
      assert.deepEqual(labels, ["coaching_fast_text", "coaching"]);
      const fallthrough = logs.findLast(row => row.event === "coaching_fast_fallthrough");
      assert.equal(fallthrough.reason, "side_effects");
      assert.equal(fallthrough.remaining_ms, 6_000);
    }
  });

  await check("fast rejection plus unusable reasoning still share the same 25-second deadline", async () => {
    const labels = [];
    const elapsed = await withClock(async () => {
      const sdk = sdkClient([{ delay: 1_000, response: completion("[TTM: Action]") },
        { delay: 23_000, response: completion("") }, { delay: 2_000 }]);
      try {
        await assert.rejects(runCoachingTurn(sdk.client, reasoningParams, {
          fastText: true, onAttempt: (label, work) => { labels.push(label); return work(); },
        }), { code: "STRIDE_LLM_TIMEOUT" });
        assert.equal(sdk.requests.length, 3);
        assert.equal(sdk.requests[2].aborted, true);
      } finally { sdk.dispose(); }
    });
    assert.equal(elapsed, 25_000);
    assert.deepEqual(labels, ["coaching_fast_text", "coaching", "coaching_empty_retry"]);
  });
} finally {
  console.log = originalLog;
  console.warn = originalWarn;
}
console.log(`${passed} shared coaching-budget checks passed`);
