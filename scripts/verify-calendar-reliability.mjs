#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildIcs, nextOccurrence, resolveDurationMinutes } from "../weekCard.js";
import { sgtDateParts, sgtDateStamp } from "../singaporeTime.js";
import { buildSystemPrompt, getTimeContext, setBundledPrompts } from "../prompts.js";
import { setStorage } from "../storage.js";

// Run the same frozen-clock checks in distinct processes: changing TZ must not
// change the event instant, date stamp, midnight boundary or reminder timing.
if (!process.argv.includes("--timezone-child")) {
  let totalChecks = 0;
  for (const timezone of ["UTC", "Asia/Singapore", "America/New_York"]) {
    const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--timezone-child"], {
      env: { ...process.env, TZ: timezone }, encoding: "utf8",
    });
    process.stdout.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    assert.equal(result.status, 0, `Calendar reliability under ${timezone}`);
    totalChecks += Number(result.stdout.match(/^(\d+) calendar reliability checks passed/m)?.[1] ?? 0);
  }
  console.log(`\n${totalChecks} calendar reliability checks passed in UTC, Asia/Singapore and America/New_York.`);
} else {
  let passed = 0;
  const check = (name, test) => { test(); passed++; console.log(`  ✓ ${name}`); };
  const now = new Date("2026-09-07T02:00:00.000Z"); // Monday, 10am SGT.
  const iso = (day, time, clock = now) => nextOccurrence(day, time, clock)?.toISOString() ?? null;
  const card = Object.freeze({ activity: "Gentle walk", duration: "15 minutes", day: "Tomorrow", time: "7pm", location: "Near Bedok", benefit: "A little time to unwind." });
  const unfolded = (ics) => ics.toString("utf8").replace(/\r\n[ \t]/g, "");
  const property = (ics, name) => unfolded(ics).split("\r\n").find((line) => line.startsWith(`${name}:`))?.slice(name.length + 1);

  check("Singapore date parts and midnight boundary are independent of host", () => {
    assert.deepEqual(sgtDateParts(now), { year: 2026, month: 9, day: 7, weekday: 1, hour: 10, minute: 0, second: 0 });
    assert.equal(sgtDateStamp(new Date("2026-09-07T15:59:59Z")), "2026-09-07");
    assert.equal(sgtDateStamp(new Date("2026-09-07T16:00:00Z")), "2026-09-08");
    assert.equal(sgtDateStamp(new Date("2026-12-31T16:00:00Z")), "2027-01-01");
    assert.equal(sgtDateParts(new Date("bad")), null);
    assert.equal(sgtDateStamp(new Date("bad")), null);
  });
  check("prompt weekday and time bands follow Singapore boundaries on every host", () => {
    for (const [instant, todayDay, timeOfDay] of [
      ["2026-09-07T03:59:00Z", "Monday", "morning"],
      ["2026-09-07T04:00:00Z", "Monday", "afternoon"],
      ["2026-09-07T08:59:00Z", "Monday", "afternoon"],
      ["2026-09-07T09:00:00Z", "Monday", "evening"],
      ["2026-09-07T15:59:00Z", "Monday", "evening"],
      ["2026-09-07T16:00:00Z", "Tuesday", "morning"],
    ]) assert.deepEqual(getTimeContext(new Date(instant)), { todayDay, timeOfDay });
  });
  check("tomorrow and upcoming same-day weekdays resolve to the correct SGT instant", () => {
    assert.equal(iso("Tomorrow", "7pm"), "2026-09-08T11:00:00.000Z");
    assert.equal(iso("Monday", "7pm"), "2026-09-07T11:00:00.000Z");
    assert.equal(iso("Monday", "9am"), "2026-09-14T01:00:00.000Z");
    assert.equal(iso("Monday", "10am"), "2026-09-14T02:00:00.000Z");
    assert.equal(iso("Today", "7pm"), "2026-09-07T11:00:00.000Z");
    assert.equal(iso("Tonight", "7pm"), "2026-09-07T11:00:00.000Z");
  });
  check("explicit past Today/Tonight requests remain unresolved rather than changing day", () => {
    for (const day of ["Today", "Tonight"]) {
      assert.equal(iso(day, "9am"), null);
      assert.equal(iso(day, "10am"), null);
      assert.equal(iso(day, "7pm", new Date("2026-09-07T12:00:00Z")), null);
    }
  });
  check("weekday abbreviations and case resolve without server-local accessors", () => {
    for (const day of ["Tuesday", "Tue", "Tues", " TUES. "]) assert.equal(iso(day, "7pm"), "2026-09-08T11:00:00.000Z");
    for (const day of ["Thursday", "Thu", "Thur", "Thurs."]) assert.equal(iso(day, "7pm"), "2026-09-10T11:00:00.000Z");
    assert.equal(iso("Wed", "7pm"), "2026-09-09T11:00:00.000Z");
    assert.equal(iso("Fri", "7pm"), "2026-09-11T11:00:00.000Z");
    assert.equal(iso("Sat", "7pm"), "2026-09-12T11:00:00.000Z");
    assert.equal(iso("Sun", "7pm"), "2026-09-13T11:00:00.000Z");
    for (const day of ["Funday", "Tue afternoon", "next Monday", null, 3]) assert.equal(iso(day, "7pm"), null);
  });
  check("valid 12-hour and explicit 24-hour times preserve noon and midnight", () => {
    for (const time of ["7:30pm", "07:30 PM", "7:30 p.m.", "19:30", "19:30 SGT"]) assert.equal(iso("Tue", time), "2026-09-08T11:30:00.000Z");
    for (const time of ["12am", "00:00", "midnight"]) assert.equal(iso("Tomorrow", time), "2026-09-07T16:00:00.000Z");
    for (const time of ["12pm", "12:00", "noon"]) assert.equal(iso("Tomorrow", time), "2026-09-08T04:00:00.000Z");
    assert.equal(iso("Tomorrow", "07:30"), "2026-09-07T23:30:00.000Z");
  });
  check("invalid/ambiguous times, partial matches and ranges are rejected", () => {
    for (const time of ["25:99", "7:60pm", "24:00", "00:60", "0pm", "13pm", "19pm", "7", "7:30", "7:3pm", "7-9pm", "7:30–8:30pm", "7-25pm", "7pm junk", "at 7pm", "7pm PST", "19:00:00", "", null, 1900]) assert.equal(iso("Tuesday", time), null, String(time));
    assert.equal(iso("Tuesday", "7pm", new Date("bad")), null);
  });
  check("tomorrow resolves across SGT month/year and leap-day boundaries", () => {
    assert.equal(iso("Tomorrow", "00:00", new Date("2026-12-31T15:00:00Z")), "2026-12-31T16:00:00.000Z");
    assert.equal(iso("Tomorrow", "7pm", new Date("2028-02-28T02:00:00Z")), "2028-02-29T11:00:00.000Z");
    assert.equal(iso("Tomorrow", "7pm", new Date("2028-02-29T02:00:00Z")), "2028-03-01T11:00:00.000Z");
  });
  check("durations use explicit minutes/hours and infer labels only when omitted", () => {
    for (const [duration, expected] of [[10, 10], ["45 minutes", 45], ["15-min", 15], ["1 hour", 60], ["1.5 hrs", 90], ["1 hour 30 minutes", 90], ["1 hour and 15 minutes", 75], ["0.5 min", 0.5], ["30", 30]]) assert.equal(resolveDurationMinutes({ ...card, duration }), expected);
    for (const [activity, expected] of [["10-min walk", 10], ["Yoga – 45 min", 45], ["1-hour easy walk", 60], ["Walk 1 hour 30 minutes", 90]]) assert.equal(resolveDurationMinutes({ activity }), expected);
    assert.equal(resolveDurationMinutes({ activity: "10-min walk", duration: "45 min" }), 45);
    assert.equal(resolveDurationMinutes({ activity: "10-min walk", duration: "" }), 10);
  });
  check("unknown, nonpositive, ranges and conflicting durations never become 30 minutes", () => {
    for (const duration of [0, -10, Infinity, NaN, "0 min", "-5 min", "forever", "10–15 min", "10 or 15 min", "15 min and 10 min", "20 mins please", {}, true]) assert.equal(resolveDurationMinutes({ activity: "10-min walk", duration }), null, String(duration));
    for (const activity of ["Gentle walk", "10–15 min walk", "10-15 min walk", "15 min walk or 30 min run", "-5 min walk"]) assert.equal(resolveDurationMinutes({ activity }), null, activity);
    assert.equal(resolveDurationMinutes(null), null);
  });
  check("calendar end time honors real duration and retains the 30-minute reminder", () => {
    for (const [duration, end] of [["10 min", "20260908T111000Z"], ["45 min", "20260908T114500Z"], ["1.5 hours", "20260908T123000Z"]]) {
      const ics = buildIcs({ ...card, duration }, { now });
      assert.equal(property(ics, "DTSTART"), "20260908T110000Z");
      assert.equal(property(ics, "DTEND"), end);
      assert.equal(property(ics, "DTSTAMP"), "20260907T020000Z");
      assert.equal(property(ics, "TRIGGER"), "-PT30M");
    }
    const ics = buildIcs({ ...card, activity: "45-min walk", duration: undefined }, { now });
    assert.equal(property(ics, "DTEND"), "20260908T114500Z");
  });
  check("retry uses the exact saved instant even after the relative date or event has passed", () => {
    const savedStart = nextOccurrence(card.day, card.time, now);
    const first = buildIcs(card, { start: savedStart, now });
    const retry = buildIcs(card, { start: savedStart, now: new Date("2026-09-15T02:00:00Z") });
    assert.equal(property(retry, "DTSTART"), property(first, "DTSTART"));
    assert.equal(property(retry, "DTEND"), property(first, "DTEND"));
    assert.equal(property(retry, "UID"), property(first, "UID"));
    assert.equal(savedStart.toISOString(), "2026-09-08T11:00:00.000Z");
  });
  check("calendar text is escaped and cannot inject new properties", () => {
    const hostile = "Walk, rest; repeat\\calm\r\nLOCATION:Injected";
    const ics = buildIcs({ ...card, activity: hostile, location: "Park; A,B\\C", benefit: "Good\nBEGIN:VEVENT\rOne" }, { now });
    assert.equal(property(ics, "SUMMARY"), "Walk\\, rest\\; repeat\\\\calm\\nLOCATION:Injected (Stride)");
    assert.equal(property(ics, "LOCATION"), "Park\\; A\\,B\\\\C");
    assert.equal(property(ics, "DESCRIPTION"), "Good\\nBEGIN:VEVENT\\nOne");
    assert.equal(unfolded(ics).split("\r\n").filter((line) => line.startsWith("LOCATION:")).length, 1);
    assert.equal(unfolded(ics).split("\r\n").filter((line) => line === "BEGIN:VEVENT").length, 1);
    assert.ok(ics.toString().endsWith("\r\n"));
  });
  check("UTF-8 folding preserves emoji/multibyte text within 75 octets including continuation space", () => {
    const activity = "🚶🏽 公园 Spaziergang ".repeat(25);
    const ics = buildIcs({ ...card, activity }, { now });
    const lines = ics.toString("utf8").split("\r\n");
    assert.ok(lines.some((line) => line.startsWith(" ")));
    for (const line of lines) assert.ok(Buffer.byteLength(line, "utf8") <= 75, `${Buffer.byteLength(line)} octets`);
    assert.equal(property(ics, "SUMMARY"), `${activity} (Stride)`);
    assert.doesNotMatch(ics.toString("utf8"), /\uFFFD/);
    assert.doesNotMatch(ics.toString("utf8"), /[^\r]\n/);
  });
  check("calendar rejects invalid fields, absent duration and invalid saved instants", () => {
    for (const broken of [null, {}, { ...card, activity: "" }, { ...card, activity: "x\u0000y" }, { ...card, location: "" }, { ...card, benefit: {} }, { ...card, time: "25:99" }, { ...card, duration: undefined }, { ...card, duration: "forever" }]) assert.equal(buildIcs(broken, { now }), null);
    for (const start of [null, "2026-09-08T11:00:00Z", new Date("bad")]) assert.equal(buildIcs(card, { start, now }), null);
    assert.equal(buildIcs(card, { now: new Date("bad") }), null);
  });
  // Cross midnight during the asynchronous prompt reads. The date and weekday
  // must both retain the captured request instant, rather than contradicting.
  const RealDate = globalThis.Date;
  let clock = RealDate.parse("2026-09-07T15:59:59.999Z");
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  };
  try {
    setBundledPrompts({ agents: "Synthetic agent instructions", soul: "Synthetic coaching instructions" });
    setStorage({
      async read() { clock = RealDate.parse("2026-09-07T16:00:00.001Z"); return null; },
      async write() { throw new Error("Prompt must not write storage"); },
      async delete() { throw new Error("Prompt must not delete storage"); },
      async list() { return []; },
      async listChats() { return []; },
    });
    const prompt = await buildSystemPrompt(-955369999);
    check("prompt keeps one date/weekday when storage reads cross Singapore midnight", () => {
      assert.match(prompt, /^# Current context\n\nToday is \*\*Monday evening\*\* \(2026-09-07, Singapore time, UTC\+8\)\./);
    });
  } finally { globalThis.Date = RealDate; }
  console.log(`\n${passed} calendar reliability checks passed (${process.env.TZ}).`);
}
