// Proactive weekly planner (Plan 038 — agentic F3).
//
// Replaces the blunt weekly nudge with a small between-session planner that
// decides *whether* to reach out (incl. backing off when the user never replies)
// and *with what opening*, tailored to their activity history and TTM stage.
//
// Per DT24 this is downstream of nothing safety-critical and fully recoverable:
// the decision core is pure rules; the LLM only polishes the opening line, with
// a deterministic fallback on any error. Gated behind WEEKLY_PLANNER.

import { callWithRetry } from "./llmRetry.js";

// How many consecutive un-answered nudges before we stop nudging (fatigue
// backoff — the planner's hardest job is deciding NOT to message).
export const MAX_UNANSWERED = 3;

// Singapore public holidays (Plan 045). Lunar/Islamic-calendar dates are
// approximate — VERIFY AND UPDATE ANNUALLY against MOM's gazette. Used only to
// skip the weekly nudge on a holiday (people are off; a "plan your week" ping
// reads oddly). A wrong date just mis-skips one nudge — low blast radius.
export const SG_PUBLIC_HOLIDAYS = new Set([
  "2026-01-01", // New Year's Day
  "2026-02-17", "2026-02-18", // Chinese New Year
  "2026-03-21", // Hari Raya Puasa (approx)
  "2026-04-03", // Good Friday
  "2026-05-01", // Labour Day
  "2026-05-27", // Hari Raya Haji (approx)
  "2026-06-01", // Vesak Day (approx)
  "2026-08-09", "2026-08-10", // National Day (+ observed)
  "2026-11-08", // Deepavali (approx)
  "2026-12-25", // Christmas
]);

// True if `date` is a Singapore public holiday. Pure.
export function isPublicHoliday(date, holidays = SG_PUBLIC_HOLIDAYS) {
  const d = date instanceof Date ? date : new Date(date);
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return holidays.has(key);
}

// Best-effort Singapore weather (Plan 045) via the free, key-less data.gov.sg
// 2-hour forecast. Returns { wet } or null on any failure. `fetcher` injectable.
export async function getWeather(fetcher = globalThis.fetch) {
  if (!fetcher) return null;
  try {
    const res = await fetcher("https://api.data.gov.sg/v1/environment/2-hour-weather-forecast");
    const data = await res.json();
    const forecasts = data?.items?.[0]?.forecasts ?? [];
    if (!forecasts.length) return null;
    const wet = forecasts.some((f) => /rain|shower|thundery/i.test(f.forecast || ""));
    return { wet };
  } catch {
    return null;
  }
}

// Decide whether to send this week's nudge. Pure — caller supplies `now` and the
// timing thresholds. Day/hour windowing stays in the scheduler.
export function decideWeeklyNudge({ state, now, quietMs, cooldownMs, maxUnanswered = MAX_UNANSWERED, holiday = false }) {
  // Public holiday → don't nudge (Plan 045). People are off; it reads oddly.
  if (holiday) return { send: false, reason: "public_holiday" };

  const nowMs = now.getTime();

  const lastMsg = state.last_user_message_at ? Date.parse(state.last_user_message_at) : null;
  if (!lastMsg) return { send: false, reason: "never_engaged" };
  if (nowMs - lastMsg < quietMs) return { send: false, reason: "recently_active" };

  const lastNudge = state.last_weekly_nudge_at ? Date.parse(state.last_weekly_nudge_at) : null;
  if (lastNudge && nowMs - lastNudge < cooldownMs) return { send: false, reason: "cooldown" };

  if ((state.weekly_nudge_unanswered || 0) >= maxUnanswered) {
    return { send: false, reason: "fatigue_backoff" };
  }

  return { send: true, reason: "due" };
}

// The original line — also the default opening / ultimate fallback.
const DEFAULT_OPENING = "Morning 🌿 Ready to plan this week's movement? Say hi when you have 5 min.";

// Pick a tone-appropriate opening from the activity summary + TTM stage.
// summary shape matches getLedgerSummary: { completionRate, streak, lastActivity, gapDays } | null.
export function chooseNudgeOpening({ profile = {}, summary = null, weather = null }) {
  const stage = profile.ttmStage;

  // Early-stage users: curiosity, never "go plan your movement".
  if (stage === "Precontemplation" || stage === "Contemplation") {
    return {
      intent: "curiosity",
      message: "Morning 🌿 No agenda today — just checking in. How are you feeling about moving this week?",
    };
  }

  if (summary) {
    if (summary.streak >= 2) {
      return {
        intent: "celebrate_streak",
        message: `Morning 🌿 ${summary.streak} weeks in a row — that's a real rhythm. Want to line up this week's?`,
      };
    }
    if (typeof summary.gapDays === "number" && summary.gapDays >= 21) {
      return {
        intent: "reinvite_after_gap",
        message: "Morning 🌿 It's been a little while — no worries at all. Want to ease back in with something small this week?",
      };
    }
    if (summary.completionRate !== null && summary.completionRate < 0.5) {
      return {
        intent: "gentle_low_bar",
        message: "Morning 🌿 No pressure at all. Even a 10-minute walk counts — want to pick something small for this week?",
      };
    }
  }

  // Wet week (Plan 045) — lower-priority flavour, applied when no stronger
  // ledger signal fired: frame around something rain can't derail.
  if (weather && weather.wet) {
    return {
      intent: "weather_indoor",
      message: "Morning 🌿 Looks like a wet week — want to line up something indoor-friendly so the rain can't get in the way?",
    };
  }

  return { intent: "default", message: DEFAULT_OPENING };
}

const COMPOSE_SYSTEM = `You are Stride, a warm, calm movement coach messaging a user who has gone quiet.
Write ONE short opening line (≤25 words) that gently invites them to plan this week's movement.
- Match the given intent and context.
- Calm and approachable, wellness over sport. At most one soft emoji (🌿).
- No markers, no buttons, no questions stacked together, no guilt about missed activity.
Reply with the message text only — nothing else.`;

// Optionally polish the opening with the LLM. Returns the model's line, or the
// deterministic `fallback` on any miss/error/absent model. Never throws.
export async function composeNudge(llm, model, ctx = {}, fallback = DEFAULT_OPENING) {
  if (!llm || !model || model === "off") return fallback;

  const parts = [`Intent: ${ctx.intent || "default"}.`];
  if (ctx.summary) {
    const s = ctx.summary;
    if (s.streak) parts.push(`Current streak: ${s.streak} week(s).`);
    if (s.completionRate !== null && s.completionRate !== undefined) {
      parts.push(`Recent completion rate: ${Math.round(s.completionRate * 100)}%.`);
    }
    if (typeof s.gapDays === "number") parts.push(`Days since last activity: ${s.gapDays}.`);
    if (s.lastActivity) parts.push(`Last activity: ${s.lastActivity}.`);
  }
  if (ctx.profile?.ttmStage) parts.push(`Readiness stage: ${ctx.profile.ttmStage}.`);

  try {
    const completion = await callWithRetry(
      llm,
      {
        model,
        max_tokens: 80,
        messages: [
          { role: "system", content: COMPOSE_SYSTEM },
          { role: "user", content: parts.join(" ") },
        ],
      },
      { label: "weekly_planner" },
    );
    const text = completion.choices[0]?.message?.content?.trim() ?? "";
    // Guard: non-empty and not over-long (a stray paragraph reads as spam).
    if (text && text.length <= 240) return text;
    return fallback;
  } catch (err) {
    console.warn("weeklyPlanner: compose failed —", err?.message ?? err);
    return fallback;
  }
}
