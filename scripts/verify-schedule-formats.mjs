#!/usr/bin/env node
// Same agreement, same calendar instant: formats must not create false refusals
// or silently pick a time/date the user did not specify (Plan 063).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildIcs, nextOccurrence } from "../weekCard.js";

if (!process.argv.includes("--timezone-child")) {
  let passed = 0;
  let failed = false;
  for (const timezone of ["UTC", "Asia/Singapore", "America/Los_Angeles"]) {
    const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--timezone-child"], {
      env: { ...process.env, TZ: timezone }, encoding: "utf8",
    });
    process.stdout.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    passed += Number(result.stdout.match(/^(\d+) schedule format checks passed/m)?.[1] ?? 0);
    if (result.status !== 0) failed = true;
  }
  console.log(`${passed} schedule format checks passed across three host timezones; ${failed ? "failures found" : "0 failed"}.`);
  if (failed) process.exitCode = 1;
} else {
  let passed = 0;
  const failures = [];
  const check = (name, run) => {
    try { run(); passed++; }
    catch (error) { failures.push(`${name}: ${error.message}`); }
  };
  const now = new Date("2026-09-07T02:00:00.000Z"); // Monday, 10am SGT.
  const iso = (day, time, clock = now) => nextOccurrence(day, time, clock)?.toISOString() ?? null;
  const expected = "2026-09-08T11:30:00.000Z";
  const equivalentDays = [
    "Tuesday", "Tues.", "Tomorrow", "2026-09-08", "Tuesday 2026-09-08",
    "Tue, 2026-09-08", "Tuesday (2026-09-08)", "Tuesday, 8 September 2026",
    "Tue 8 Sep 2026", "Tuesday (September 8, 2026)", "8 September 2026",
  ];
  const equivalentTimes = [
    "7:30pm", "7.30pm", "07.30 p.m.", "19:30", "19.30", "at 7:30pm",
    "at 7.30 PM", "at 19.30 SGT", "  AT 7:30 PM SGT  ",
  ];

  check("equivalent day and time formats resolve to the exact same SGT instant", () => {
    for (const day of equivalentDays) {
      for (const time of equivalentTimes) assert.equal(iso(day, time), expected, `${day} / ${time}`);
    }
  });

  check("equivalent accepted formats produce the same calendar start and end", () => {
    for (const [day, time] of [["Tuesday", "7:30pm"], ["2026-09-08", "at 19.30"], ["Tuesday (8 Sep 2026)", "7.30 p.m."]]) {
      const ics = buildIcs({ activity: "Gentle walk", duration: "15 min", day, time, location: "Near home", benefit: "Unwind." }, { now });
      assert.ok(ics, `${day} / ${time}`);
      assert.match(ics.toString(), /\r\nDTSTART:20260908T113000Z\r\n/);
      assert.match(ics.toString(), /\r\nDTEND:20260908T114500Z\r\n/);
    }
  });

  check("noon, midnight and explicit zero-padded morning times keep their meanings", () => {
    for (const time of ["12am", "12.00am", "00.00", "at midnight SGT"]) assert.equal(iso("2026-09-08", time), "2026-09-07T16:00:00.000Z");
    for (const time of ["12pm", "12.00pm", "12:00", "at noon"]) assert.equal(iso("Tuesday", time), "2026-09-08T04:00:00.000Z");
    for (const time of ["07.30", "at 07:30", "7.30am"]) assert.equal(iso("Tomorrow", time), "2026-09-07T23:30:00.000Z");
  });

  check("missing day or time cannot become a calendar appointment", () => {
    for (const value of [null, undefined, "", " ", 7, {}, []]) {
      assert.equal(iso(value, "7pm"), null);
      assert.equal(iso("Tuesday", value), null);
    }
  });

  check("bare times, partial minutes, ranges and alternative times remain unresolved", () => {
    for (const time of ["7", "7:30", "7.30", "at 7", "at 7.30", "7.3pm", "7:3pm", "7-9pm", "7.30–8.30pm", "at 7pm or 8pm", "19.30 to 20.00", "7pm junk", "around 7pm", "after 7pm"]) assert.equal(iso("Tuesday", time), null, time);
  });

  check("impossible times and unrecognized timezones never receive guessed offsets", () => {
    for (const time of ["24.00", "25:00", "7.60pm", "00.60", "0pm", "13.00pm", "19.30pm", "7pm PST", "19:30 UTC", "19:30+08:00", "19:30Z", "7pm SGT PST", "at at 7pm", "19:30:00"]) assert.equal(iso("Tuesday", time), null, time);
  });

  check("weekday annotations must agree with the supplied calendar date", () => {
    for (const day of ["Monday 2026-09-08", "Wed, 2026-09-08", "Tuesday (2026-09-09)", "Thursday, 8 September 2026", "Funday 2026-09-08"]) assert.equal(iso(day, "7pm"), null, day);
  });

  check("invalid dates and ambiguous numeric or incomplete dates remain unresolved", () => {
    for (const day of ["2026-02-29", "2026-04-31", "2026-13-08", "2026-00-08", "2026-09-00", "2026-09-32", "2026-9-8", "08/09/2026", "09/08", "Tuesday 8 Sep", "8 September", "September 2026", "Tuesday 2026-09-08 or Wednesday", "Tuesday (2026-09-08", "Tuesday 2026-09-08)", "2026-09-08T19:30:00+08:00", "2026-09-08 UTC"]) assert.equal(iso(day, "7pm"), null, day);
  });

  check("past or current explicit dates never roll into the following week", () => {
    for (const day of ["2026-09-06", "Sunday (2026-09-06)", "6 September 2026"]) assert.equal(iso(day, "7pm"), null, day);
    for (const day of ["2026-09-07", "Monday, 7 September 2026", "Today"]) {
      assert.equal(iso(day, "10am"), null);
      assert.equal(iso(day, "9am"), null);
      assert.equal(iso(day, "7pm"), "2026-09-07T11:00:00.000Z");
    }
    assert.equal(iso("Monday", "9am"), "2026-09-14T01:00:00.000Z");
  });

  check("Singapore midnight and year boundaries retain explicit date identity", () => {
    const beforeMidnight = new Date("2026-12-31T15:59:59.999Z");
    for (const day of ["Tomorrow", "2027-01-01", "Friday (1 January 2027)"]) assert.equal(iso(day, "at 00.00", beforeMidnight), "2026-12-31T16:00:00.000Z");
    assert.equal(iso("2027-01-01", "midnight", new Date("2026-12-31T16:00:00Z")), null);
    assert.equal(iso("2027-01-01", "00.01", new Date("2026-12-31T16:00:00Z")), "2026-12-31T16:01:00.000Z");
  });

  check("leap dates are validated rather than normalized into March", () => {
    const leapClock = new Date("2028-02-28T02:00:00Z");
    assert.equal(iso("2028-02-29", "7pm", leapClock), "2028-02-29T11:00:00.000Z");
    assert.equal(iso("Tuesday (29 February 2028)", "7pm", leapClock), "2028-02-29T11:00:00.000Z");
    assert.equal(iso("2029-02-29", "7pm", leapClock), null);
  });

  check("invalid clocks and unsupported relative qualifiers remain unresolved", () => {
    for (const clock of [new Date("bad"), null, "2026-09-07", 0]) assert.equal(iso("2026-09-08", "7pm", clock), null);
    for (const day of ["next Tuesday", "this Tuesday", "Tuesday or Wednesday", "Tuesday evening"]) assert.equal(iso(day, "7pm"), null);
  });

  for (const failure of failures) console.error(`${process.env.TZ}: ${failure}`);
  console.log(`${passed} schedule format checks passed (${process.env.TZ}); ${failures.length} failed.`);
  if (failures.length) process.exitCode = 1;
}
