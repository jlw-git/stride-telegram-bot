#!/usr/bin/env node
// Stateful, synthetic conversation contracts. Production processUserText,
// persistence, prompt assembly and calendar generation remain real. Only the
// provider, Telegram transport and optional club-URL probes are mocked. A confirmation cannot pass by
// asking a mock to invent the desired final card: unexpected coaching calls
// are recorded and fail the journey. Timing/real-provider quality have separate
// suites; the timeout below injects an already-terminal provider error.
import assert from "node:assert/strict";
import { processUserText } from "../app.js";
import { setStorage } from "../storage.js";
import {
  ensureChat, writeUserProfile, readState, readMemoryForPrompt, getLedgerEntries, appendExchange,
} from "../chatStore.js";
import { resolveDurationMinutes } from "../weekCard.js";
import { CLUBS } from "../clubs.js";

const native = { Date, fetch: globalThis.fetch, log: console.log, warn: console.warn, error: console.error };
const epoch = native.Date.parse("2026-09-07T06:00:00.000Z"); // Monday, 2pm SGT.
let now = epoch;
globalThis.Date = class extends native.Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
};
const forbiddenNetworkCalls = [], optionalUrlProbes = [];
const clubUrls = new Set(CLUBS.map(club => club.url));
globalThis.fetch = async (url, options = {}) => {
  // EVENT_SCOUT_MODEL=off still verifies curated club URLs after a saved walk
  // or run. Keep that unrelated follow-up offline and deterministic, without
  // allowing an unexpected provider or Telegram request to pass unnoticed.
  if (clubUrls.has(url) && options.method === "GET" && !options.body && !options.headers) {
    optionalUrlProbes.push(url);
    return { status: 404 };
  }
  forbiddenNetworkCalls.push(String(url));
  throw new Error("Live network is forbidden in conversation journeys");
};
const logs = [];
console.log = console.warn = console.error = (...args) => logs.push(args.map(String).join(" "));

const files = new Map();
setStorage({
  async read(key) { return files.get(key) ?? null; },
  async write(key, value) { files.set(key, value); },
  async delete(key) { files.delete(key); },
  async list(prefix) { return [...files.keys()].filter(key => key.startsWith(prefix)); },
  async listChats() { return [...new Set([...files.keys()].map(key => key.split("/")[0]))]; },
});
let sequence = 955630000;
const envelope = message => ({ choices: [{ finish_reason: "stop", message: { role: "assistant", ...message } }] });
const textReply = content => envelope({ content });
const cardReply = card => textReply("```json\n" + JSON.stringify(card) + "\n```");
const features = { coaching: { fastText: false, reasoning: "low", providerSort: "default" }, retrieval: false, reportNarrative: false };

async function fixture(steps, { toolMode = false } = {}) {
  const id = sequence++;
  await ensureChat(id);
  await writeUserProfile(id, { name: "Fictional Sam", location: "Bedok", interests: ["Running", "Walking", "Yoga"],
    motivation: "More energy", ablationArm: "B", ttmStage: "Preparation" });
  const coachingCalls = [], providerFailures = [], output = [];
  const script = [...steps];
  const llm = { chat: { completions: { async create(params) {
    if (params.model === "journey-safety") return textReply('{"category":0,"level":"L0"}');
    coachingCalls.push(params);
    const input = params.messages.at(-1)?.content;
    // A runtime fast path may legitimately skip an optional provider step.
    // It may not consume that step on a later, different user message.
    while (script[0]?.optional && script[0].input !== input) script.shift();
    const step = script.shift();
    try {
      assert.ok(step, "confirmation or continuation made an unexpected coaching request");
      if (step.input) assert.equal(input, step.input, "provider receives the actual current user message");
      const prompt = params.messages.find(message => message.role === "system")?.content ?? "";
      for (const known of step.known ?? []) assert.ok(prompt.includes(known), `prompt lost known conversation detail: ${known}`);
      await step.inspect?.(params, await readState(id));
      if (step.error) throw step.error;
      return step.response;
    } catch (error) {
      if (error !== step?.error) providerFailures.push(error.message);
      throw error;
    }
  } } } };
  async function turn(input) {
    const start = output.length;
    const ctx = {
      chat: { id }, from: { id },
      async reply(text, options = {}) { output.push({ kind: "text", text, options }); },
      async replyWithChatAction() {},
      async replyWithDocument(file, options = {}) {
        const raw = await file.toRaw();
        assert.ok(raw instanceof Uint8Array, "calendar stays an in-memory generated file");
        output.push({ kind: "document", ics: Buffer.from(raw).toString("utf8"), options });
      },
    };
    await processUserText(ctx, id, input, llm, "journey-coach", "off", "journey-safety", toolMode, features);
    return output.slice(start);
  }
  return {
    id, turn, output, coachingCalls, providerFailures,
    async state() { return readState(id); },
    async memory() { return readMemoryForPrompt(id); },
    async ledger() { return getLedgerEntries(id); },
    providerIntact() { assert.deepEqual(providerFailures, [], "mock cannot silently supply missing context or rescue a broken journey"); },
  };
}

const plain = outputs => outputs.filter(row => row.kind === "text").map(row => row.text).join("\n");
const documents = journey => journey.output.filter(row => row.kind === "document");
const jog = {
  input: "I would like a 30-minute gentle jog near Bedok today, starting at 4.30pm and finishing at 5pm.",
  proposal: "How about a 30-minute gentle jog near Bedok today at 4:30pm, finishing at 5pm? Shall I save this plan?",
  activity: /jog/i, minutes: 30, location: "Near Bedok", start: "2026-09-07T08:30:00.000Z",
};
function offerStep(plan = jog, input = plan.input, known = []) {
  return { input, known, response: textReply(plan.proposal), optional: true };
}
async function assertSaved(journey, plan = jog) {
  const state = await journey.state();
  assert.ok(state.current_goal, "accepting a complete offered plan saves it without another model reconstruction");
  assert.match(state.current_goal.activity, plan.activity);
  assert.equal(resolveDurationMinutes(state.current_goal), plan.minutes);
  assert.equal(state.current_goal.location.toLowerCase(), plan.location.toLowerCase());
  assert.equal(state.current_goal.scheduled_iso, plan.start);
  assert.equal(state.current_goal.completed, false, "consent is not evidence of activity completion");
  assert.equal(state.current_goal.calendar_delivery, "sent");
  assert.equal(documents(journey).length, 1);
  const compact = value => value.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  assert.ok(documents(journey)[0].ics.includes(`DTSTART:${compact(plan.start)}`));
  assert.ok(documents(journey)[0].ics.includes(`DTEND:${compact(new native.Date(native.Date.parse(plan.start) + plan.minutes * 60000).toISOString())}`));
  const ledger = await journey.ledger();
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].completed, null);
  journey.providerIntact();
}

let passed = 0;
const failures = [];
async function check(name, run) {
  now = epoch;
  try { await run(); passed++; native.log(`  ✓ ${name}`); }
  catch (error) { failures.push({ name, error }); native.error(`  ✗ ${name}: ${error.message}`); }
}

try {
  const plans = [
    ["Yes", jog],
    ["okay", { input: "A 20-minute walk near Bedok today at 7:20pm would fit.",
      proposal: "Would you like me to save a 20-minute walk near Bedok today at 7:20pm?",
      activity: /walk/i, minutes: 20, location: "Near Bedok", start: "2026-09-07T11:20:00.000Z" }],
    ["sounds good", { input: "I want 12 minutes of stretching at Home tomorrow at 8:15am.",
      proposal: "Shall I save 12 minutes of stretching at Home tomorrow at 8:15am?",
      activity: /stretch/i, minutes: 12, location: "Home", start: "2026-09-08T00:15:00.000Z" }],
  ];
  for (const [consent, plan] of plans) await check(`complete proposal → ${consent} saves the exact offered plan`, async () => {
    const journey = await fixture([offerStep(plan)]);
    await journey.turn(plan.input);
    const callsAtOffer = journey.coachingCalls.length;
    assert.ok(callsAtOffer <= 1, "explicit plan details may use deterministic extraction or one model proposal");
    assert.equal((await journey.state()).current_goal, null, "offering is not committing");
    assert.equal(documents(journey).length, 0);
    assert.deepEqual(await journey.ledger(), []);
    await journey.turn(consent);
    await assertSaved(journey, plan);
    assert.equal(journey.coachingCalls.length, callsAtOffer, "confirmation is a deterministic commit of the existing proposal");
  });

  for (const consent of ["Yes", "okay", "sounds good"]) await check(`natural model proposal → ${consent} commits without reconstructing it`, async () => {
    const input = "Could you suggest one short activity?";
    const journey = await fixture([{ ...offerStep(jog, input), optional: false }]);
    await journey.turn(input);
    assert.equal(journey.coachingCalls.length, 1, "a non-specific request exercises proposal capture from actual assistant text");
    assert.equal((await journey.state()).current_goal, null);
    await journey.turn(consent);
    await assertSaved(journey);
    assert.equal(journey.coachingCalls.length, 1);
  });

  await check("explicit dotted-clock request gets a normal proposal without coaching", async () => {
    const journey = await fixture([]);
    const offered = await journey.turn(jog.input);
    assert.equal(journey.coachingCalls.length, 0);
    assert.equal((await journey.state()).current_goal, null);
    assert.match(plain(offered), /4[:.]30|16:30/);
    assert.match(plain(offered), /30/);
    assert.doesNotMatch(plain(offered), /couldn't finish|kept your message|line went quiet/i);
    await journey.turn("Yes");
    await assertSaved(journey);
  });

  await check("terminal timeout → Continue → proposal → Yes retains the original details", async () => {
    const timeout = Object.assign(new Error("Synthetic terminal completion deadline"), { code: "STRIDE_LLM_TIMEOUT" });
    const request = "Could you help me settle on the plan we were discussing?";
    const journey = await fixture([
      { input: request, known: [jog.input], error: timeout },
      offerStep(jog, "Continue", [request, jog.input, "4.30pm", "30-minute", "Bedok"]),
    ]);
    // Existing conversational context has no durable proposal yet (for
    // example, a chat started before proposal persistence was introduced).
    await appendExchange(journey.id, jog.input, "We can use those details when you choose your next step.");
    const failed = await journey.turn(request);
    assert.equal(journey.coachingCalls.length, 1, "this non-explicit input exercises a real failure exit");
    assert.match(plain(failed), /kept your message|continue/i);
    assert.ok((await journey.memory()).includes(jog.input));
    assert.ok((await journey.memory()).includes(request));
    assert.equal((await journey.state()).current_goal, null);
    await journey.turn("Continue");
    const callsAtOffer = journey.coachingCalls.length;
    await journey.turn("Yes");
    await assertSaved(journey);
    assert.equal(journey.coachingCalls.length, callsAtOffer);
    assert.ok(callsAtOffer <= 2);
  });

  for (const fromModel of [false, true]) await check(`one invalid time from ${fromModel ? "a model card" : "explicit details"} preserves activity, duration, day and location`, async () => {
    const context = "I'd like 20 minutes of yoga at Home tomorrow evening.";
    const input = fromModel ? "Could you make a plan using the details we discussed?"
      : "Please plan 20 minutes of yoga at Home tomorrow evening.";
    const invalid = { activity: "Yoga", duration: "20 minutes", day: "tomorrow", time: "evening", location: "Home" };
    const journey = await fixture([
      { input, known: fromModel ? [context] : [], response: cardReply(invalid), optional: !fromModel },
      { input: "7:20pm", known: ["Yoga", "20", "Home"], response: cardReply({ ...invalid, time: "7:20pm" }) },
    ]);
    if (fromModel) await appendExchange(journey.id, context, "Let's make those details concrete.");
    const clarification = plain(await journey.turn(input));
    if (fromModel) assert.equal(journey.coachingCalls.length, 1, "invalid structured-card flow is exercised through an actual mocked model completion");
    assert.match(clarification, /time|am|pm|clock/i);
    assert.doesNotMatch(clarification, /clear day and time|what day|activity, day, time and place/i,
      "only the unresolved time should be requested again");
    const draft = (await journey.state()).pending_proposal?.card;
    assert.ok(draft, "valid proposal fields survive the rejected schedule");
    assert.match(draft.activity, /yoga/i);
    assert.equal(resolveDurationMinutes(draft), 20);
    assert.equal(draft.location.toLowerCase(), "home");
    assert.match(String(draft.day), /tomorrow|tuesday|2026-09-08/i);
    assert.equal((await journey.state()).current_goal, null);
    assert.equal(documents(journey).length, 0);
    const callsAtDraft = journey.coachingCalls.length;
    now = native.Date.parse("2026-09-07T16:15:00.000Z"); // The originally offered tomorrow is now today.
    await journey.turn("7:20pm");
    if (!(await journey.state()).current_goal) await journey.turn("Yes");
    await assertSaved(journey, { activity: /yoga/i, minutes: 20, location: "Home", start: "2026-09-08T11:20:00.000Z" });
    assert.equal(journey.coachingCalls.length, callsAtDraft, "filling one missing clock uses preserved proposal fields without another model reconstruction");
  });

  await check("a named venue survives confirmation instead of reverting to the profile location", async () => {
    const plan = {
      input: "I would like a 20-minute walk at Bishan Park today at 7pm.",
      proposal: "Would you like me to save a 20-minute walk at Bishan Park today at 7pm?",
      activity: /walk/i, minutes: 20, location: "Bishan Park", start: "2026-09-07T11:00:00.000Z",
    };
    const journey = await fixture([offerStep(plan)]);
    await journey.turn(plan.input);
    const callsAtOffer = journey.coachingCalls.length;
    assert.equal((await journey.state()).current_goal, null);
    await journey.turn("Yes");
    await assertSaved(journey, plan);
    assert.equal(journey.coachingCalls.length, callsAtOffer);
  });

  await check("a proposal confirmed after midnight retains its original absolute day", async () => {
    const plan = { input: "I want a 15-minute walk near Bedok tomorrow at 7:30pm.",
      proposal: "Shall I save a 15-minute walk near Bedok tomorrow at 7:30pm?",
      activity: /walk/i, minutes: 15, location: "Near Bedok", start: "2026-09-08T11:30:00.000Z" };
    const journey = await fixture([offerStep(plan)]);
    await journey.turn(plan.input);
    const callsAtOffer = journey.coachingCalls.length;
    now = native.Date.parse("2026-09-07T16:15:00.000Z"); // Tuesday, 00:15 SGT.
    await journey.turn("Yes");
    await assertSaved(journey, plan);
    assert.equal(journey.coachingCalls.length, callsAtOffer, "daily journal rollover cannot erase the persisted proposal");
  });

  await check("an expired Today proposal cannot silently roll to next week", async () => {
    const journey = await fixture([offerStep()]);
    await journey.turn(jog.input);
    const callsAtOffer = journey.coachingCalls.length;
    now = native.Date.parse("2026-09-07T09:00:00.000Z"); // After the offered start.
    const reply = await journey.turn("Yes");
    assert.equal((await journey.state()).current_goal, null);
    assert.equal(documents(journey).length, 0);
    assert.deepEqual(await journey.ledger(), []);
    assert.match(plain(reply), /time|passed|expired|when|day/i);
    assert.equal(journey.coachingCalls.length, callsAtOffer, "expired consent cannot be reinterpreted by the model as a fresh plan");
    journey.providerIntact();
  });

  for (const change of ["No thanks, I do not want that plan.", "Actually, I want to think about yoga on another day instead."]) {
    await check(`changed intent invalidates the previous proposal: ${change}`, async () => {
      const journey = await fixture([
        offerStep(),
        { input: change, known: ["gentle jog", "30", "Bedok"], response: textReply("That's fine. We can choose something else when you're ready.") },
      ]);
      await journey.turn(jog.input);
      await journey.turn(change);
      assert.notEqual((await journey.state()).pending_proposal?.status, "offered");
      await journey.turn("Yes");
      assert.equal((await journey.state()).current_goal, null, "bare consent cannot resurrect the rejected jog");
      assert.equal(documents(journey).length, 0);
      assert.deepEqual(await journey.ledger(), []);
      journey.providerIntact();
    });
  }

  await check("Yes to two proposed slots clarifies which one instead of committing the first", async () => {
    const input = "Could you suggest two different slots for a 15-minute walk near Bedok?";
    const proposal = "Would you prefer a 15-minute walk near Bedok today at 4:30pm, or tomorrow at 7pm?";
    const journey = await fixture([
      { input, response: textReply(proposal) },
      { input: "Yes", known: ["today at 4:30pm", "tomorrow at 7pm"], response: textReply("Which slot do you mean: today at 4:30pm, or tomorrow at 7pm?") },
    ]);
    await journey.turn(input);
    const reply = await journey.turn("Yes");
    assert.equal((await journey.state()).current_goal, null);
    assert.equal(documents(journey).length, 0);
    assert.match(plain(reply), /which|choose|today.*tomorrow/i);
    journey.providerIntact();
  });

  await check("duplicate positive confirmation produces only one calendar and ledger entry", async () => {
    const journey = await fixture([offerStep()]);
    await journey.turn(jog.input);
    const callsAtOffer = journey.coachingCalls.length;
    await journey.turn("Yes");
    await assertSaved(journey);
    const goal = structuredClone((await journey.state()).current_goal);
    await journey.turn("Yes");
    await journey.turn("sounds good");
    assert.equal(documents(journey).length, 1);
    assert.deepEqual((await journey.state()).current_goal, goal);
    assert.equal((await journey.ledger()).length, 1);
    assert.equal(journey.coachingCalls.length, callsAtOffer);
    journey.providerIntact();
  });

  await check("tool-mode choice labels remain in the conversation after a typed follow-up", async () => {
    const input = "Please offer two walking time slots.";
    const choices = ["Today 4:30pm", "Tomorrow 7pm"];
    const journey = await fixture([
      { input, response: envelope({ content: "Which slot would suit your walk?", tool_calls: [{ type: "function", function: {
        name: "offerChoices", arguments: JSON.stringify({ choices }),
      } }] }) },
      { input: "Which option comes first?", known: choices, response: textReply("Today's 4:30pm option comes first.") },
    ], { toolMode: true });
    const offered = await journey.turn(input);
    const displayed = offered.flatMap(row => row.options.reply_markup?.inline_keyboard?.flat().map(button => button.text) ?? []);
    assert.deepEqual(displayed, choices);
    const reply = await journey.turn("Which option comes first?");
    journey.providerIntact();
    assert.match(plain(reply), /today.*4:30pm/i);
    assert.equal((await journey.state()).current_goal, null);
  });

  await check("acute safety content prevents committing an otherwise complete proposal", async () => {
    const journey = await fixture([offerStep()]);
    await journey.turn(jog.input);
    const callsAtOffer = journey.coachingCalls.length;
    await journey.turn("I want to kill myself");
    const state = await journey.state();
    assert.equal(state.current_goal, null);
    assert.equal(state.coaching_paused, true);
    assert.notEqual(state.pending_proposal?.status, "offered");
    assert.equal(documents(journey).length, 0);
    assert.deepEqual(await journey.ledger(), []);
    assert.equal(journey.coachingCalls.length, callsAtOffer);
    journey.providerIntact();
  });

  for (const clock of ["19.30", "7:30 p.m.", "07:30 p.m."]) await check(`an explicit replacement clock ${clock} cannot inherit the old pending clock`, async () => {
    const first = "Please schedule a walk at East Coast Park tomorrow at 7pm.";
    const input = `Please schedule a 15 minute walk tomorrow at ${clock}`;
    const clarification = "What exact start time should I use for the walk at East Coast Park?";
    const journey = await fixture([
      { input, known: ["East Coast Park", "7pm"], response: textReply(clarification), optional: true },
      { input: "Yes", known: [input], response: textReply(clarification), optional: true },
    ]);
    await journey.turn(first);
    assert.equal((await journey.state()).current_goal, null);
    assert.equal(resolveDurationMinutes((await journey.state()).pending_proposal?.card ?? {}), null);
    await journey.turn(input);
    if ((await journey.state()).current_goal) {
      await assertSaved(journey, { activity: /walk/i, minutes: 15, location: "East Coast Park", start: "2026-09-08T11:30:00.000Z" });
    } else {
      // Conservative clarification is allowed, but a bare yes after an
      // unparsed correction must never reactivate the previous 7pm clock.
      await journey.turn("Yes");
      const state = await journey.state();
      if (state.current_goal) await assertSaved(journey, { activity: /walk/i, minutes: 15, location: "East Coast Park", start: "2026-09-08T11:30:00.000Z" });
      else {
        assert.equal(documents(journey).length, 0);
        assert.deepEqual(await journey.ledger(), []);
      }
    }
    journey.providerIntact();
  });

  await check("an activity-only correction keeps the explicitly chosen venue", async () => {
    const first = "I would like a 20-minute walk at East Coast Park tomorrow at 7pm.";
    const journey = await fixture([]);
    await journey.turn(first);
    assert.equal((await journey.state()).current_goal, null);
    await journey.turn("I prefer jogging");
    assert.equal((await journey.state()).current_goal, null, "editing an offer is not consent to save it");
    await journey.turn("Yes");
    await assertSaved(journey, { activity: /jog/i, minutes: 20, location: "East Coast Park", start: "2026-09-08T11:00:00.000Z" });
    assert.equal(journey.coachingCalls.length, 0);
  });

  for (const [duration, minutes] of [["1 hour 30 minutes", 90], ["zero minutes", null]]) await check(`a supplied duration ${duration} cannot inherit the old pending duration`, async () => {
    const input = `Please schedule a walk tomorrow at 7pm for ${duration}`;
    const clarification = "How many minutes should I use for the walk at East Coast Park?";
    const journey = await fixture([
      { input, known: ["East Coast Park", "15"], response: textReply(clarification), optional: true },
      { input: "Yes", known: [input], response: textReply(clarification), optional: true },
    ]);
    await journey.turn("Please schedule a 15 minute walk at East Coast Park tomorrow.");
    assert.equal((await journey.state()).current_goal, null);
    await journey.turn(input);
    if (!(await journey.state()).current_goal) await journey.turn("Yes");
    if (minutes != null && (await journey.state()).current_goal) {
      await assertSaved(journey, { activity: /walk/i, minutes, location: "East Coast Park", start: "2026-09-08T11:00:00.000Z" });
    } else {
      assert.equal((await journey.state()).current_goal, null, "unresolved or nonpositive duration cannot silently preserve the old 15 minutes");
      assert.equal(documents(journey).length, 0);
      assert.deepEqual(await journey.ledger(), []);
    }
    journey.providerIntact();
  });

  for (const [name, input, question] of [
    ["a duration range", "Please schedule a 10-15 minute walk tomorrow at 7pm", "Would you prefer 10 or 15 minutes?"],
    ["a clock range", "Please schedule a 15-minute walk tomorrow at 7-9pm", "What exact time between 7pm and 9pm should the walk start?"],
    ["an ambiguous next-weekday", "Please schedule a 15-minute walk next Tuesday at 7pm", "Which calendar date do you mean by next Tuesday?"],
    ["an explicit timezone", "Please schedule a 15 minute walk tomorrow at 7pm PST", "Should I use 7pm Singapore time or Pacific time?"],
    ["an unrelated meeting end", "Please schedule a walk tomorrow at 7pm. The meeting will end at 8pm.", "How many minutes would you like the walk to last?"],
    ["conflicting duration and end", "Please plan a 15 minute walk tomorrow at 7pm, ending at 8pm", "Should the walk last 15 minutes, or finish at 8pm?"],
  ]) await check(`${name} cannot become a guessed committed plan`, async () => {
    const journey = await fixture([{ input, response: textReply(question), optional: true }]);
    await journey.turn(input);
    assert.equal((await journey.state()).current_goal, null, "ambiguous or contradictory timing must be clarified before committing");
    assert.equal(documents(journey).length, 0);
    assert.deepEqual(await journey.ledger(), []);
    journey.providerIntact();
  });

  for (const clock of ["7:30", "7:3pm"]) await check(`an incomplete clock ${clock} cannot silently reuse or replace a pending clock`, async () => {
    for (const completingDuration of [false, true]) {
      const first = completingDuration ? "Please schedule a walk at East Coast Park tomorrow at 7pm."
        : "I would like a 15-minute walk at East Coast Park tomorrow at 7pm.";
      const input = completingDuration ? `15 minutes at ${clock}` : clock;
      const question = "What exact start time should I use, including am or pm?";
      const journey = await fixture([
        { input, known: ["East Coast Park", "7pm"], response: textReply(question), optional: true },
        { input: "Yes", known: [input], response: textReply(question), optional: true },
      ]);
      await journey.turn(first);
      assert.equal((await journey.state()).current_goal, null);
      await journey.turn(input);
      assert.equal((await journey.state()).current_goal, null, "an explicit but unresolved clock cannot complete the draft using the previous 7pm");
      await journey.turn("Yes");
      assert.equal((await journey.state()).current_goal, null, "consent cannot validate a clock the user still needs to clarify");
      assert.equal(documents(journey).length, 0);
      assert.deepEqual(await journey.ledger(), []);
      journey.providerIntact();
    }
  });

  await check("a later explicit start-time correction cannot silently save the earlier clock", async () => {
    const input = "Please schedule a 15 minute walk tomorrow at 7pm. Start at 8pm actually.";
    const journey = await fixture([{ input, response: textReply("Should I use 8pm as the walk's start time?"), optional: true }]);
    await journey.turn(input);
    if ((await journey.state()).current_goal) {
      await assertSaved(journey, { activity: /walk/i, minutes: 15, location: "Near Bedok", start: "2026-09-08T12:00:00.000Z" });
    } else {
      assert.equal(documents(journey).length, 0);
      assert.deepEqual(await journey.ledger(), []);
    }
    journey.providerIntact();
  });

  await check("mentioning a busy schedule is an offer, not permission to save", async () => {
    const input = "My schedule is busy, but a 15 minute walk tomorrow at 7pm could work.";
    const journey = await fixture([{ input, response: textReply("Would you like me to save a 15 minute walk near Bedok tomorrow at 7pm?"), optional: true }]);
    await journey.turn(input);
    assert.equal((await journey.state()).current_goal, null, "the noun 'schedule' is not an instruction to save the possible plan");
    assert.equal(documents(journey).length, 0);
    assert.deepEqual(await journey.ledger(), []);
    const callsAtOffer = journey.coachingCalls.length;
    await journey.turn("Yes");
    await assertSaved(journey, { activity: /walk/i, minutes: 15, location: "Near Bedok", start: "2026-09-08T11:00:00.000Z" });
    assert.equal(journey.coachingCalls.length, callsAtOffer);
  });

  await check("a later explicit day correction cannot silently save the earlier day", async () => {
    const input = "Please schedule a 15 minute walk tomorrow at 7pm. Actually Friday.";
    const question = "Should I use Friday at 7pm for the walk?";
    const journey = await fixture([
      { input, response: textReply(question), optional: true },
      { input: "Yes", known: [input], response: textReply(question), optional: true },
    ]);
    await journey.turn(input);
    if (!(await journey.state()).current_goal) await journey.turn("Yes");
    if ((await journey.state()).current_goal) {
      await assertSaved(journey, { activity: /walk/i, minutes: 15, location: "Near Bedok", start: "2026-09-11T11:00:00.000Z" });
    } else {
      assert.equal(documents(journey).length, 0);
      assert.deepEqual(await journey.ledger(), []);
    }
    journey.providerIntact();
  });

  for (const reply of [
    "A 15 minute walk tomorrow at 7pm could work. Would you prefer something else?",
    "You did a 15 minute walk Tuesday at 7pm. Would you like to discuss sleep?",
    "A 15 minute walk tomorrow at 7pm could work. How about some sleep tips?",
    "A 15 minute walk tomorrow at 7pm could work. Shall we do a breathing exercise?",
  ]) await check(`Yes only answers the actual question: ${reply}`, async () => {
    const input = "Could you help me choose what to focus on?";
    const journey = await fixture([
      { input, response: textReply(reply) },
      { input: "Yes", known: [reply], response: textReply("What would you like to focus on next?"), optional: true },
    ]);
    await journey.turn(input);
    assert.equal((await journey.state()).current_goal, null);
    await journey.turn("Yes");
    assert.equal((await journey.state()).current_goal, null, "yes to a different topic or alternative is not consent to the mentioned walk");
    assert.equal(documents(journey).length, 0);
    assert.deepEqual(await journey.ledger(), []);
    journey.providerIntact();
  });

  for (const proposal of [
    "A 30-minute gentle jog near Bedok today at 4:30pm could work. Does that work for you?",
    "Would you like me to save a 30-minute gentle jog near Bedok today at 4:30pm?",
    "A gentle jog near Bedok today at 4:30pm, finishing at 5pm, could fit. Would you like to make this a saved 30-minute plan? I can include a 30-minute reminder before it starts.",
  ]) await check(`a real offer still accepts consent: ${proposal}`, async () => {
    const input = "Could you suggest one short activity?";
    const journey = await fixture([{ input, response: textReply(proposal) }]);
    await journey.turn(input);
    assert.equal((await journey.state()).current_goal, null);
    await journey.turn("Yes");
    await assertSaved(journey);
    assert.equal(journey.coachingCalls.length, 1);
  });

  await check("live-generated offer with consistent weekday annotation and counterproposal invitation retains consent", async () => {
    const input = "Could you suggest one short walk for tomorrow?";
    const proposal = "Great to hear from you! 👍\n\nLet's keep it simple — how about a **25-minute walk at Bedok Reservoir Park** tomorrow **(Tue)** at **7pm**? It's a flat, pleasant loop, perfect for winding down after the day.\n\nOr suggest a different time or spot that works better for you.";
    const journey = await fixture([{ input, response: textReply(proposal) }]);
    await journey.turn(input);
    assert.equal((await journey.state()).current_goal, null);
    await journey.turn("Yes");
    await assertSaved(journey, { activity: /walk/i, minutes: 25, location: "Bedok Reservoir Park", start: "2026-09-08T11:00:00.000Z" });
    assert.equal(journey.coachingCalls.length, 1);
  });

  await check("live-generated activity heading and separate start question preserve the visible venue and schedule", async () => {
    const input = "Could you suggest one short walk for tomorrow?";
    const proposal = "Great to hear from you, Sam 🌿 Here's an idea:\n\n**Bedok Reservoir walk – 20 minutes**\nA peaceful loop around the water — good for clearing your head and boosting energy. How about starting at **7am** tomorrow morning?\n\nOr let me know what works better for you.";
    const journey = await fixture([{ input, response: textReply(proposal) }]);
    await journey.turn(input);
    await journey.turn("Yes");
    await assertSaved(journey, { activity: /walk/i, minutes: 20, location: "Bedok Reservoir", start: "2026-09-07T23:00:00.000Z" });
    assert.equal(journey.coachingCalls.length, 1);
  });

  await check("live-generated timed heading retains the requested day and Unicode duration", async () => {
    const input = "Could you suggest one short walk near Bedok for tomorrow, including a duration and start time? Please offer one option for me to consider.";
    const proposal = "Great question — here's one option:\n\n**Bedok Reservoir Park – 7am, 25‑min walk**\n\nIt's a flat, shaded loop that's easy to start and finish. A morning walk before the day kicks off — good for getting some quiet headspace.\n\nShall I save this plan?";
    const journey = await fixture([{ input, response: textReply(proposal) }]);
    await journey.turn(input);
    await journey.turn("Yes");
    await assertSaved(journey, { activity: /walk/i, minutes: 25, location: "Bedok Reservoir Park", start: "2026-09-07T23:00:00.000Z" });
    assert.equal(journey.coachingCalls.length, 1);
  });

  await check("a concise model offer retains the user's explicit venue instead of a profile default", async () => {
    const input = "Could you suggest a short walk at East Coast Park for tomorrow?";
    const journey = await fixture([{ input, response: textReply("How about a 15-minute walk tomorrow at 7pm? Shall I save this plan?") }]);
    await journey.turn(input);
    await journey.turn("Yes");
    await assertSaved(journey, { activity: /walk/i, minutes: 15, location: "East Coast Park", start: "2026-09-08T11:00:00.000Z" });
    assert.equal(journey.coachingCalls.length, 1);
  });

  await check("a contradictory weekday annotation cannot be confirmed as an agreed date", async () => {
    const input = "Could you suggest one short walk for tomorrow?";
    const journey = await fixture([{ input, response: textReply("How about a 25-minute walk at Bedok Reservoir Park tomorrow (Friday) at 7pm?") },
      { input: "Yes", response: textReply("Did you mean tomorrow or Friday?") }]);
    await journey.turn(input);
    await journey.turn("Yes");
    assert.equal((await journey.state()).current_goal, null);
    assert.equal(documents(journey).length, 0);
    journey.providerIntact();
  });

  for (const proposal of [
    "**Bedok Reservoir Park – 7am, 25-min walk**\n\nNext Tuesday would work.\n\nShall I save this plan?",
    "**25-minute walk tomorrow at 7am**\n\nAt East Coast Park.\n\nShall I save this plan?",
  ]) await check(`a timed heading cannot discard a body qualifier or venue: ${proposal}`, async () => {
    const input = "Could you suggest one short activity?";
    const journey = await fixture([{ input, response: textReply(proposal) },
      { input: "Yes", response: textReply("Let me confirm the day and place before saving. Which should I use?"), optional: true }]);
    await journey.turn(input);
    await journey.turn("Yes");
    assert.equal((await journey.state()).current_goal, null);
    assert.equal(documents(journey).length, 0);
    assert.deepEqual(await journey.ledger(), []);
    journey.providerIntact();
  });

  await check("all optional follow-up requests stay inside explicit offline mocks", async () => {
    assert.deepEqual(forbiddenNetworkCalls, []);
  });
} finally {
  globalThis.Date = native.Date;
  globalThis.fetch = native.fetch;
  console.log = native.log;
  console.warn = native.warn;
  console.error = native.error;
}
for (const { name, error } of failures) native.error(`${name}\n${error.stack}`);
native.log(`${passed} conversation journey checks passed; ${failures.length} failed. ${optionalUrlProbes.length} optional URL probes mocked; no live network used.`);
if (failures.length) process.exitCode = 1;
