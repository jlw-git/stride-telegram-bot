// Native Telegram plan surfaces. Presentation limits never alter saved goals.
import { InlineKeyboard } from "grammy";

const CAPTION_LIMIT = 1024;
const WORD_LIMIT = 80;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

// Bound the escaped length, so even text consisting entirely of ampersands
// fits Telegram's caption limit. Iterating code points preserves emoji pairs.
function field(value, maxWords, maxHtmlLength) {
  const original = String(value ?? "").trim().replace(/\s+/g, " ");
  const words = original.split(/\s+/).filter(Boolean);
  const limited = words.slice(0, maxWords).join(" ");
  let result = "";
  let clipped = words.length > maxWords;
  for (const char of limited) {
    const escaped = escapeHtml(char);
    if (result.length + escaped.length > maxHtmlLength - 1) {
      clipped = true;
      break;
    }
    result += escaped;
  }
  return result.trimEnd() + (clipped ? "…" : "");
}

function scheduleDate(card) {
  const match = String(card.scheduled_date ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const [, year, month, day] = match.map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) {
      return `${DAY_NAMES[date.getUTCDay()]}, ${day} ${MONTH_NAMES[month - 1]}`;
    }
  }
  return card.day || "Day to confirm";
}

function durationMinutes(value) {
  return Array.from(String(value ?? "").matchAll(/(\d+(?:\.\d+)?)\s*[-–]?\s*(minutes?|mins?|m|hours?|hrs?|h)\b/gi), (match) =>
    Number(match[1]) * (/^h/i.test(match[2]) ? 60 : 1));
}

function repeatsDuration(card) {
  const duration = durationMinutes(card.duration);
  const activity = durationMinutes(card.activity);
  return duration.length === 1 && activity.includes(duration[0]);
}

/** Return a bounded, escaped Telegram HTML plan, at most 80 visible words. */
export function formatPlan(card = {}, { status = "Your next step" } = {}) {
  const time = String(card.time ?? "").trim().replace(/\s*SGT$/i, "");
  const lines = [
    field(status, 5, 50),
    `<b>${field(card.activity || "Your activity", 12, 100)}</b>`,
    "",
    `When: ${field(scheduleDate(card), 4, 40)} · ${time ? `${field(time, 3, 28)} SGT` : "Time to confirm"}`,
    `Where: ${field(card.location || "Location to confirm", 8, 100)}`,
  ];
  if (card.duration && !repeatsDuration(card)) {
    lines.push(`Duration: ${field(card.duration, 3, 30)}`);
  }
  if (card.benefit) lines.push("", field(card.benefit, 12, 120));
  return lines.join("\n");
}

function visibleWordCount(html) {
  return html.replace(/<[^>]*>/g, "").trim().split(/\s+/).filter(Boolean).length;
}

/**
 * One document caption contains the plan, honest calendar instructions and fit
 * check. Overflow is complete escaped HTML; the caller may split it into short
 * visible messages before sending the document, without dropping coping advice.
 */
export function planCaption(card, preface = "", { askFit = true } = {}) {
  const plan = formatPlan(card);
  const instructions = "Open this file and import it into your calendar for a 30-min reminder.\nFind or adjust it anytime with /plan." + (askFit ? "\n\nDoes this feel doable?" : "");
  const caption = `${plan}\n\n${instructions}`;
  const escapedPreface = escapeHtml(String(preface ?? "").trim());
  const combined = escapedPreface ? `${escapedPreface}\n\n${caption}` : caption;
  if (combined.length <= CAPTION_LIMIT && visibleWordCount(combined) <= WORD_LIMIT) {
    return { caption: combined, overflowText: "" };
  }
  return { caption, overflowText: escapedPreface };
}

/** Stable, compact goal version; no profile content enters callback data. */
export function goalToken(goal) {
  for (const value of [goal?.card_sent_at, goal?.scheduled_iso]) {
    if (typeof value !== "string" || !value.trim()) continue;
    const timestamp = Date.parse(value);
    if (Number.isFinite(timestamp)) return timestamp.toString(36);
  }
  return "";
}

export function confidenceKeyboard(goal) {
  const keyboard = new InlineKeyboard();
  const token = goalToken(goal);
  if (!token) return keyboard;
  return keyboard
    .text("Feels doable", `conf:${token}:high`).row()
    .text("Mostly doable", `conf:${token}:mid`).row()
    .text("Make it easier", `conf:${token}:low`);
}

export function planKeyboard(goal) {
  const keyboard = new InlineKeyboard();
  if (goal?.completed) return keyboard.text("Plan my week", "plan_start");
  const token = goalToken(goal);
  if (!token) return keyboard;
  if (["failed", "pending"].includes(goal.calendar_delivery)) {
    keyboard.text("Retry calendar", `plan:${token}:calendar`).row();
    keyboard.text("Change time", `plan:${token}:time`).row();
    return Date.parse(goal.scheduled_iso) <= Date.now()
      ? keyboard.text("I did it", `plan:${token}:done`)
      : keyboard.text("Make it easier", `plan:${token}:easier`);
  }
  keyboard.text("Change time", `plan:${token}:time`).row()
    .text("Make it easier", `plan:${token}:easier`);
  const scheduled = typeof goal.scheduled_iso === "string" ? Date.parse(goal.scheduled_iso) : NaN;
  if (Number.isFinite(scheduled) && scheduled <= Date.now()) {
    keyboard.row().text("I did it", `plan:${token}:done`);
  } else if (Number.isFinite(scheduled)) {
    keyboard.row().text("Calendar help", `planhelp:${token}:open`);
  }
  return keyboard;
}

/** A read-only explanation: receiving an ICS file never implies an import. */
export function formatCalendarHelp(goal) {
  if (!goal) return "No plan is saved yet. Use /plan to choose your next step. When you save a plan, Stride can send a calendar file for you to import.";
  const plan = formatPlan(goal, {
    status: goal.completed ? "Completed · your last step" : "Saved in Stride",
  });
  const scheduled = typeof goal.scheduled_iso === "string" ? Date.parse(goal.scheduled_iso) : NaN;
  if (!Number.isFinite(scheduled)) {
    return `${plan}\n\nConfirm the day and time with /plan before requesting a calendar file.`;
  }
  const delivery = ["failed", "pending"].includes(goal.calendar_delivery)
    ? "The calendar file has not been delivered. Request it below."
    : "The plan is separate from your calendar.";
  return `${plan}\n\n${delivery}\nOpen the file and import it for a reminder 30 minutes before the activity.`;
}

/** Optional detail gets its own controls; it never replaces a saved goal. */
export function calendarHelpKeyboard(goal) {
  const keyboard = new InlineKeyboard();
  const token = goalToken(goal);
  if (!token) return keyboard.text("View my plan", "plan_view");
  const scheduled = typeof goal.scheduled_iso === "string" ? Date.parse(goal.scheduled_iso) : NaN;
  if (Number.isFinite(scheduled)) {
    keyboard.text("Get calendar file", `planhelp:${token}:file`).row();
  }
  return keyboard.text("Back to plan", `planhelp:${token}:close`);
}
