// Parse Stride's ```json ... ``` Week Card block out of an assistant message,
// format it as a Telegram-friendly text card, and build a calendar .ics file.

const JSON_BLOCK_RE = /```json\s*(\{[\s\S]*?\})\s*```/;
const ONBOARD_RE = /ONBOARD_COMPLETE:\s*(\{[\s\S]*?\})/;
// Incremental onboarding save markers (plan 021 / onboarding fix).
const ONBOARD_NAME_RE = /^ONBOARD_NAME:[ \t]*([^\n]+)\n?/m;
const ONBOARD_LOCATION_RE = /^ONBOARD_LOCATION:[ \t]*([^\n]+)\n?/m;
// Motivation marker (behavioural-science refinement) — captured at end of
// onboarding so benefit personalization in Stage 3 has structured input
// rather than fishing through MEMORY.md.
const ONBOARD_MOTIVATION_RE = /^ONBOARD_MOTIVATION:[ \t]*([^\n]+)\n?/m;
// `[BTN: ...]` markers (plan 013 / DT16) for inline-keyboard quick replies.
// BTN_EXTRACT_RE: finds all [BTN: ...] occurrences anywhere in text.
// BTN_STRIP_RE: removes entire lines that consist only of BTN markers.
// Two separate regexes handle the case where the model puts multiple BTNs on one line.
const BTN_EXTRACT_RE = /\[BTN:\s*([^\]]+)\]/g;
const BTN_STRIP_RE = /^[ \t]*(?:\[BTN:[^\]]*\][ \t]*)+\r?\n?/gm;
export const BUTTON_LABEL_MAX = 30;
// `[TTM: Stage]` markers (plan 018) — stripped from visible reply, written to USER.md.
const TTM_RE = /^\[TTM:\s*(Precontemplation|Contemplation|Preparation|Action|Maintenance)\s*\]\s*$/m;

export function extract(text) {
  const cardMatch = text.match(JSON_BLOCK_RE);
  const onboardMatch = text.match(ONBOARD_RE);
  const onboardNameMatch = text.match(ONBOARD_NAME_RE);
  const onboardLocationMatch = text.match(ONBOARD_LOCATION_RE);
  const onboardMotivationMatch = text.match(ONBOARD_MOTIVATION_RE);
  const ttmMatch = text.match(TTM_RE);

  let card = null;
  if (cardMatch) {
    try { card = JSON.parse(cardMatch[1]); } catch { /* malformed — skip */ }
  }

  let onboard = null;
  if (onboardMatch) {
    try { onboard = JSON.parse(onboardMatch[1]); } catch { /* skip */ }
  }

  const onboardName = onboardNameMatch ? onboardNameMatch[1].trim() : null;
  const onboardLocation = onboardLocationMatch ? onboardLocationMatch[1].trim() : null;
  const onboardMotivation = onboardMotivationMatch ? onboardMotivationMatch[1].trim() : null;
  const ttmStage = ttmMatch ? ttmMatch[1] : null;

  const buttons = [];
  for (const m of text.matchAll(BTN_EXTRACT_RE)) {
    let label = m[1].trim();
    if (label.length > BUTTON_LABEL_MAX) {
      label = label.slice(0, BUTTON_LABEL_MAX - 1) + "…";
    }
    if (label) buttons.push(label);
  }

  // Strip all markers from the visible reply.
  const cleaned = text
    .replace(JSON_BLOCK_RE, "")
    .replace(ONBOARD_RE, "")
    .replace(ONBOARD_NAME_RE, "")
    .replace(ONBOARD_LOCATION_RE, "")
    .replace(ONBOARD_MOTIVATION_RE, "")
    .replace(TTM_RE, "")
    .replace(BTN_STRIP_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { card, onboard, onboardName, onboardLocation, onboardMotivation, buttons, ttmStage, cleaned };
}

export function formatCard(card) {
  // Duration is optional — the LLM sometimes bakes it into `activity`
  // (e.g. "Evening run – 20 min") and omits the dedicated field.
  const lines = [
    `🌿 *Your week ahead*`,
    ``,
    `*Activity:* ${card.activity}`,
  ];
  if (card.duration) lines.push(`*Duration:* ${card.duration}`);
  lines.push(
    `*When:* ${card.day}, ${card.time}`,
    `*Where:* ${card.location}`,
    ``,
    `_${card.benefit}_`,
  );
  return lines.join("\n");
}

// Build an .ics file as a UTF-8 Buffer. Day/time parsing is best-effort:
// expects card.day like "Tuesday" and card.time like "7pm" or "7:30pm".
export function buildIcs(card) {
  const start = nextOccurrence(card.day, card.time);
  if (!start) return null;
  const end = new Date(start.getTime() + 30 * 60 * 1000);

  const dt = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const uid = `stride-${start.getTime()}@stride.local`;

  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Stride//Health Coach//EN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${dt(new Date())}`,
    `DTSTART:${dt(start)}`,
    `DTEND:${dt(end)}`,
    `SUMMARY:${card.activity} (Stride)`,
    `DESCRIPTION:${card.benefit}`,
    `LOCATION:${card.location}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "TRIGGER:-PT30M",
    `DESCRIPTION:Reminder: ${card.activity}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  return Buffer.from(ics, "utf8");
}

// Resolve a Week Card's day + time strings into a concrete Date in local time.
// Handles literal day names ("Tuesday"), and the relative shorthands the LLM
// often emits ("Today", "Tonight", "Tomorrow"). Time can be a single value
// ("7pm", "7:30pm") or a range ("7-9pm", "7:30-8:30pm") — the start is used.
// Returns null if either is unparseable. (Plan 009)
export function nextOccurrence(dayName, timeStr) {
  if (!dayName || !timeStr) return null;
  const dayKey = dayName.toLowerCase().trim();

  const now = new Date();
  const target = new Date(now);

  if (dayKey === "today" || dayKey === "tonight") {
    // No date adjustment — keep today.
  } else if (dayKey === "tomorrow") {
    target.setDate(now.getDate() + 1);
  } else {
    const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    const targetDay = days.indexOf(dayKey);
    if (targetDay === -1) return null;
    const diff = (targetDay - now.getDay() + 7) % 7 || 7;
    target.setDate(now.getDate() + diff);
  }

  // Time: capture start of an optional range (e.g. "7-9pm" → 7pm). The am/pm
  // attaches to the *end* of the whole expression, so we infer it for the start.
  const m = timeStr.match(
    /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:[-–]\s*\d{1,2}(?::\d{2})?\s*(am|pm)?)?/i,
  );
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const ampm = (m[3] || m[4] || "").toLowerCase();
  if (ampm === "pm" && h < 12) h += 12;
  if (ampm === "am" && h === 12) h = 0;

  target.setHours(h, min, 0, 0);

  // For "today/tonight" cases, if the parsed time is already in the past,
  // we don't push to tomorrow — the user explicitly said today/tonight.
  // The reminder/check-in scheduler handles past times safely.
  return target;
}
