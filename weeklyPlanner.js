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

// Decide whether to send this week's nudge. Pure — caller supplies `now` and the
// timing thresholds. Day/hour windowing stays in the scheduler.
export function decideWeeklyNudge({ state, now, quietMs, cooldownMs, maxUnanswered = MAX_UNANSWERED }) {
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
export function chooseNudgeOpening({ profile = {}, summary = null }) {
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
