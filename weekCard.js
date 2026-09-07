// Parse Stride's ```json ... ``` Week Card block out of an assistant message,
// format it as a Telegram-friendly text card, and build a calendar .ics file.

import { SGT_OFFSET_MS, sgtDateParts } from "./singaporeTime.js";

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

// An explicit duration takes precedence. Only an omitted/blank duration may be
// recovered from the activity label; unreadable values must be clarified.
export function resolveDurationMinutes(card) {
  if (!card || typeof card !== "object") return null;
  const raw = card.duration;
  const omitted = raw == null || (typeof raw === "string" && !raw.trim());
  if (omitted) {
    if (typeof card.activity !== "string") return null;
    const matches = [...card.activity.matchAll(/(?<![\w.+-])(\d+(?:\.\d+)?)\s*(?:[-–]\s*)?(hours?|hrs?|h|minutes?|mins?|m)\b/gi)];
    if (!matches.length) return null;
    // Do not turn a duration range ("10–15 min") into its upper bound, or
    // silently combine alternatives ("10 min walk or 20 min run").
    const first = matches[0];
    if (/\d\s*[-–]\s*$/.test(card.activity.slice(0, first.index))) return null;
    if (matches.length > 1 && matches.some((match, i) => i > 0 && !/^\s*(?:and\s*)?$/.test(card.activity.slice(matches[i - 1].index + matches[i - 1][0].length, match.index)))) return null;
    return parseDuration(matches.map((match) => match[0]).join(" "));
  }
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? raw : null;
  return typeof raw === "string" ? parseDuration(raw) : null;
}

function parseDuration(text) {
  const value = text.trim();
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
  const matches = [...value.matchAll(/(\d+(?:\.\d+)?)\s*(?:[-–]\s*)?(hours?|hrs?|h|minutes?|mins?|m)\b/gi)];
  if (!matches.length) return null;
  let cursor = 0;
  let total = 0;
  const units = new Set();
  for (const match of matches) {
    if (!/^\s*(?:and\s*)?$/.test(value.slice(cursor, match.index))) return null;
    const unit = /^h/i.test(match[2]) ? "hours" : "minutes";
    if (units.has(unit)) return null;
    units.add(unit);
    total += Number(match[1]) * (unit === "hours" ? 60 : 1);
    cursor = match.index + match[0].length;
  }
  return !value.slice(cursor).trim() && Number.isFinite(total) && total > 0 ? total : null;
}

function escapeIcsText(value) {
  return value.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/;/g, "\\;").replace(/,/g, "\\,");
}

// RFC 5545: each physical content line is at most 75 octets, including the
// leading space on a continuation. Iterate code points to preserve UTF-8.
function foldIcsLine(line) {
  const lines = [];
  let current = "";
  let bytes = 0;
  for (const character of line) {
    const width = Buffer.byteLength(character, "utf8");
    if (bytes + width > 75) {
      lines.push(current);
      current = " ";
      bytes = 1;
    }
    current += character;
    bytes += width;
  }
  lines.push(current);
  return lines.join("\r\n");
}

// Pass the already-resolved `start` when saving or retrying a goal. Resolving a
// relative day again could otherwise move the exported event on a later retry.
export function buildIcs(card, { start: savedStart, now = new Date() } = {}) {
  if (!card || typeof card !== "object" || !(now instanceof Date) || !Number.isFinite(now.getTime())) return null;
  const validText = (value) => typeof value === "string" && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
  if (!validText(card.activity) || !card.activity.trim() || !validText(card.location) || !card.location.trim()) return null;
  if (card.benefit != null && !validText(card.benefit)) return null;
  const duration = resolveDurationMinutes(card);
  if (duration == null) return null;
  const start = savedStart === undefined ? nextOccurrence(card.day, card.time, now) : savedStart;
  if (!(start instanceof Date) || !Number.isFinite(start.getTime())) return null;
  const end = new Date(start.getTime() + duration * 60 * 1000);
  if (!Number.isFinite(end.getTime()) || end <= start) return null;

  const dt = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const uid = `stride-${start.getTime()}@stride.local`;

  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Stride//Health Coach//EN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${dt(now)}`,
    `DTSTART:${dt(start)}`,
    `DTEND:${dt(end)}`,
    `SUMMARY:${escapeIcsText(card.activity)} (Stride)`,
    `DESCRIPTION:${escapeIcsText(card.benefit ?? "")}`,
    `LOCATION:${escapeIcsText(card.location)}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "TRIGGER:-PT30M",
    `DESCRIPTION:${escapeIcsText(`Reminder: ${card.activity}`)}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].map(foldIcsLine).join("\r\n") + "\r\n";

  return Buffer.from(ics, "utf8");
}

const WEEKDAYS = new Map([
  ["sun", 0], ["sunday", 0], ["mon", 1], ["monday", 1],
  ["tue", 2], ["tues", 2], ["tuesday", 2], ["wed", 3], ["weds", 3], ["wednesday", 3],
  ["thu", 4], ["thur", 4], ["thurs", 4], ["thursday", 4],
  ["fri", 5], ["friday", 5], ["sat", 6], ["saturday", 6],
]);

function parseExactTime(text) {
  if (typeof text !== "string") return null;
  const value = text.trim().replace(/\s+SGT$/i, "").toLowerCase();
  if (value === "noon") return { hour: 12, minute: 0 };
  if (value === "midnight") return { hour: 0, minute: 0 };
  const twelveHour = value.match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?$/);
  if (twelveHour) {
    const hour = Number(twelveHour[1]);
    const minute = Number(twelveHour[2] ?? 0);
    if (hour < 1 || hour > 12 || minute > 59) return null;
    return { hour: hour % 12 + (twelveHour[3] === "p" ? 12 : 0), minute };
  }
  // A zero-padded HH:mm is an explicit 24-hour time. A bare "7" or "7:30"
  // needs an AM/PM clarification; ranges likewise need one agreed start.
  const twentyFourHour = value.match(/^(\d{2}):(\d{2})$/);
  if (!twentyFourHour) return null;
  const hour = Number(twentyFourHour[1]);
  const minute = Number(twentyFourHour[2]);
  return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

// Always resolve in Singapore time. Named weekdays mean the next future slot,
// including later today. Explicit Today/Tonight never silently roll forward.
export function nextOccurrence(dayName, timeStr, now = new Date()) {
  if (typeof dayName !== "string") return null;
  const dayKey = dayName.trim().toLowerCase().replace(/\.$/, "");
  const parts = sgtDateParts(now);
  const time = parseExactTime(timeStr);
  if (!parts || !time) return null;
  let offset = 0;
  const explicitToday = dayKey === "today" || dayKey === "tonight";
  if (dayKey === "tomorrow") offset = 1;
  else if (!explicitToday) {
    const weekday = WEEKDAYS.get(dayKey);
    if (weekday === undefined) return null;
    offset = (weekday - parts.weekday + 7) % 7;
  }
  const target = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offset, time.hour, time.minute) - SGT_OFFSET_MS);
  if (target <= now) {
    if (explicitToday) return null;
    target.setUTCDate(target.getUTCDate() + 7);
  }
  return target;
}
