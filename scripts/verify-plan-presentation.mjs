#!/usr/bin/env node
import assert from "node:assert/strict";
import { formatPlan, planCaption, goalToken, confidenceKeyboard, planKeyboard, formatCalendarHelp, calendarHelpKeyboard } from "../planPresentation.js";

let passed = 0;
function check(name, test) {
  test();
  passed++;
  console.log(`  ✓ ${name}`);
}
const words = (html) => html.replace(/<[^>]*>/g, "").trim().split(/\s+/).filter(Boolean).length;
const labels = (keyboard) => keyboard.inline_keyboard.map((row) => row.map((button) => button.text));
const card = Object.freeze({
  activity: "15-min walk", duration: "15 minutes", day: "Wednesday", time: "7pm",
  scheduled_date: "2026-09-09", scheduled_iso: "2026-09-09T11:00:00.000Z",
  card_sent_at: "2026-09-07T00:00:00.000Z", location: "Near Bedok", benefit: "A little time to clear your head.",
});

check("plan shows concrete date, readable hierarchy and no duplicated duration", () => {
  const html = formatPlan(card);
  assert.match(html, /^Your next step\n<b>15-min walk<\/b>/);
  assert.match(html, /When: Wed, 9 Sep · 7pm SGT\nWhere: Near Bedok/);
  assert.doesNotMatch(html, /Duration:/);
});
check("separate duration survives when activity does not contain it", () => {
  assert.match(formatPlan({ ...card, activity: "Evening walk" }), /Duration: 15 minutes/);
  assert.doesNotMatch(formatPlan({ ...card, activity: "1-hour walk", duration: "60 min" }), /Duration:/);
});
check("all user controlled fields and preface are escaped HTML", () => {
  const html = formatPlan({ ...card, activity: '<a href="x">Walk</a>', location: "A & B's park", benefit: "<b>Nice</b>" }, { status: "<i>Saved</i>" });
  assert.match(html, /&lt;a href=&quot;x&quot;&gt;Walk&lt;\/a&gt;/);
  assert.match(html, /A &amp; B&#39;s park/);
  assert.match(html, /&lt;b&gt;Nice&lt;\/b&gt;/);
  assert.match(html, /^&lt;i&gt;Saved&lt;\/i&gt;/);
  assert.match(planCaption(card, "If it's wet, walk at <home>.").caption, /If it&#39;s wet, walk at &lt;home&gt;\./);
});
check("caption retains full plan, import instructions, return point and fit question", () => {
  const result = planCaption(card, "If it rains, walk indoors.");
  assert.equal(result.overflowText, "");
  for (const phrase of ["15-min walk", "9 Sep", "Near Bedok", "import", "30-min reminder", "/plan", "Does this feel doable?"]) {
    assert.ok(result.caption.includes(phrase), phrase);
  }
  assert.ok(result.caption.length <= 1024);
  assert.ok(words(result.caption) <= 80);
});
check("long coping preface returns complete escaped overflow without truncation", () => {
  const preface = "If it rains & you feel unsure, walk indoors. ".repeat(30).trim();
  const result = planCaption(card, preface);
  assert.equal(result.overflowText, preface.replaceAll("&", "&amp;"));
  assert.ok(result.caption.length <= 1024);
  assert.ok(words(result.caption) <= 80);
  assert.ok(result.caption.endsWith("Does this feel doable?"));
});
check("oversized hostile fields stay inside word and UTF-16 caption budgets", () => {
  for (const value of ["&".repeat(3000), "<😀> ".repeat(1000), "a ".repeat(1000)]) {
    const longCard = Object.freeze(Object.fromEntries(["activity", "duration", "day", "time", "location", "benefit"].map((key) => [key, value])));
    const result = planCaption(longCard);
    assert.ok(result.caption.length <= 1024, `${result.caption.length} chars`);
    assert.ok(words(result.caption) <= 80, `${words(result.caption)} words`);
    assert.ok(words(formatPlan(longCard, { status: value })) <= 80);
    assert.ok(result.caption.endsWith("Does this feel doable?"));
    assert.equal(longCard.activity, value);
    assert.doesNotMatch(result.caption, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
  }
});
check("invalid date falls back to day, and timezone label is not repeated", () => {
  const html = formatPlan({ ...card, scheduled_date: "2026-02-31", time: "7pm SGT" });
  assert.match(html, /When: Wednesday · 7pm SGT/);
  assert.doesNotMatch(html, /SGT SGT/);
});
check("tokens are stable, differentiate replacements and support legacy goals", () => {
  assert.equal(goalToken(card), goalToken({ ...card }));
  assert.notEqual(goalToken(card), goalToken({ ...card, card_sent_at: "2026-09-07T00:00:00.001Z" }));
  assert.equal(goalToken({ scheduled_iso: card.scheduled_iso }), Date.parse(card.scheduled_iso).toString(36));
  assert.equal(goalToken({ card_sent_at: "invalid", scheduled_iso: card.scheduled_iso }), Date.parse(card.scheduled_iso).toString(36));
  assert.equal(goalToken({}), "");
});
check("confidence controls are full width, bounded, and bound to goal version", () => {
  const keyboard = confidenceKeyboard(card);
  assert.deepEqual(labels(keyboard), [["Feels doable"], ["Mostly doable"], ["Make it easier"]]);
  assert.deepEqual(keyboard.inline_keyboard.flat().map((button) => button.callback_data), ["high", "mid", "low"].map((band) => `conf:${goalToken(card)}:${band}`));
  for (const button of keyboard.inline_keyboard.flat()) assert.ok(Buffer.byteLength(button.callback_data) <= 64);
});
check("completion control appears only for due uncompleted plans", () => {
  const future = { ...card, scheduled_iso: new Date(Date.now() + 86400000).toISOString() };
  const due = { ...card, scheduled_iso: new Date(Date.now() - 1000).toISOString() };
  assert.deepEqual(labels(planKeyboard(future)), [["Change time"], ["Make it easier"], ["Calendar help"]]);
  assert.deepEqual(labels(planKeyboard(due)), [["Change time"], ["Make it easier"], ["I did it"]]);
  assert.deepEqual(labels(planKeyboard({ ...due, completed: true })), [["Plan my week"]]);
  assert.deepEqual(labels(planKeyboard({ ...card, scheduled_iso: "invalid" })), [["Change time"], ["Make it easier"]]);
  for (const button of planKeyboard(due).inline_keyboard.flat()) assert.ok(Buffer.byteLength(button.callback_data) <= 64);
});
check("goals without an identity never receive unbound plan actions", () => {
  assert.equal(confidenceKeyboard({}).inline_keyboard.flat().length, 0);
  assert.equal(planKeyboard({}).inline_keyboard.flat().length, 0);
});
check("calendar disclosure only fills a free slot on an eligible future plan", () => {
  const future = { ...card, scheduled_iso: new Date(Date.now() + 86400000).toISOString() };
  const due = { ...card, scheduled_iso: new Date(Date.now() - 1000).toISOString() };
  const open = planKeyboard(future).inline_keyboard.flat().find((button) => button.text === "Calendar help");
  assert.equal(open.callback_data, `planhelp:${goalToken(future)}:open`);
  for (const delivery of ["failed", "pending"]) {
    assert.deepEqual(labels(planKeyboard({ ...future, calendar_delivery: delivery })), [["Retry calendar"], ["Change time"], ["Make it easier"]]);
    assert.deepEqual(labels(planKeyboard({ ...due, calendar_delivery: delivery })), [["Retry calendar"], ["Change time"], ["I did it"]]);
  }
  for (const goal of [due, { ...future, completed: true }, { ...future, scheduled_iso: "" }, { ...future, scheduled_iso: "invalid" }]) {
    assert.ok(!labels(planKeyboard(goal)).flat().includes("Calendar help"));
  }
});
check("calendar help retains plan context and distinguishes saved, completed and undelivered states", () => {
  const help = formatCalendarHelp(card);
  for (const phrase of ["Saved in Stride", "15-min walk", "9 Sep", "Near Bedok", "separate from your calendar", "import", "30 minutes"]) assert.ok(help.includes(phrase), phrase);
  assert.match(formatCalendarHelp({ ...card, completed: true }), /^Completed · your last step/);
  for (const calendar_delivery of ["failed", "pending"]) assert.match(formatCalendarHelp({ ...card, calendar_delivery }), /has not been delivered/);
  assert.match(formatCalendarHelp(), /No plan is saved yet/);
  assert.match(formatCalendarHelp({ ...card, scheduled_iso: "invalid" }), /Confirm the day and time/);
  assert.doesNotMatch(formatCalendarHelp({ ...card, scheduled_iso: "invalid" }), /Request it below|Open the file/);
  assert.doesNotMatch(help, /added to your calendar|Does this feel doable/);
});
check("calendar help escapes fields, stays concise and never changes the input", () => {
  const hostile = Object.freeze({ ...card, activity: "<script> & walk", location: 'A < B & "C"', benefit: "a ".repeat(1000) });
  const before = JSON.stringify(hostile);
  const help = formatCalendarHelp(hostile);
  assert.match(help, /&lt;script&gt; &amp; walk/);
  assert.match(help, /A &lt; B &amp; &quot;C&quot;/);
  assert.ok(words(help) <= 80, `${words(help)} words`);
  for (const calendar_delivery of ["sent", "failed", "pending"]) {
    const oversized = { ...card, ...Object.fromEntries(["activity", "duration", "day", "time", "location", "benefit"].map((key) => [key, "word ".repeat(1000)])) };
    assert.ok(words(formatCalendarHelp({ ...oversized, calendar_delivery })) <= 80);
  }
  assert.equal(JSON.stringify(hostile), before);
});
check("expanded help has bounded versioned controls", () => {
  const future = { ...card, scheduled_iso: new Date(Date.now() + 86400000).toISOString() };
  assert.deepEqual(labels(calendarHelpKeyboard(future)), [["Get calendar file"], ["Back to plan"]]);
  assert.deepEqual(calendarHelpKeyboard(future).inline_keyboard.flat().map((button) => button.callback_data), ["file", "close"].map((action) => `planhelp:${goalToken(future)}:${action}`));
  assert.deepEqual(labels(calendarHelpKeyboard({ ...card, scheduled_iso: "invalid" })), [["Back to plan"]]);
  assert.deepEqual(labels(calendarHelpKeyboard()), [["View my plan"]]);
  for (const goal of [future, { ...future, completed: true }, { ...future, calendar_delivery: "failed" }, undefined]) {
    const buttons = calendarHelpKeyboard(goal).inline_keyboard.flat();
    assert.ok(buttons.length <= 3);
    for (const button of buttons) assert.ok(Buffer.byteLength(button.callback_data) <= 64);
  }
});

console.log(`\n${passed} plan presentation checks passed.`);
