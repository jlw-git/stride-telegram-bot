// Wires up grammy command, callback, and message handlers around a Bot
// instance + an OpenAI-compatible LLM client. Used by both:
//   - bot.js   (local long-polling entrypoint)
//   - worker.js (Cloudflare Worker entrypoint with webhooks)
// Setup is idempotent — call once per Bot instance.

import { InlineKeyboard, InputFile } from "grammy";
import {
  ensureChat,
  rolloverIfNewDay,
  appendExchange,
  writeUserProfile,
  readUserProfile,
  writeTtmStage,
  writeMotivation,
  writeAblationArm,
  reset,
  setCurrentGoal,
  touchUserMessage,
  readState,
  writeState,
  setPendingAction,
  clearPendingAction,
  setPendingChoices,
  clearPendingChoices,
  consumePendingChoice,
  setPendingPivot,
  clearPendingPivot,
  appendLedgerEntry,
  updateLedgerCompletion,
  setLedgerConfidence,
  getLedgerEntries,
  setReportSchedule,
  shouldSuppressSnag,
  markSnagSent,
  appendSafetySample,
  incrementL3Counter,
  resetL3Counter,
  readRecentUserTurns,
} from "./chatStore.js";
import { buildSystemPrompt } from "./prompts.js";
import { extract, formatCard, buildIcs, nextOccurrence } from "./weekCard.js";
import { COACH_TOOLS, extractFromToolCalls } from "./coachTools.js";
import { triggers as crisisTriggers, CRISIS_RESPONSE, medicalEmergency, MEDICAL_RESPONSE } from "./crisisFilter.js";
import { classify, safetyResponse, SAFETY_FALLBACK_COPY, classifyCheckin, classifyTrajectory } from "./safetyClassifier.js";
import { buildReport } from "./report.js";
import { maybeReportNarrative } from "./reportNarrative.js";
import { findEvents } from "./eventScout.js";
import { callWithRetry } from "./llmRetry.js";

// Structured event logger — matches scheduler.js pattern for Cloudflare Logs.
function log(event, data = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));
}

function startChatActionLoop(ctx, action = "typing", intervalMs = 4_000) {
  let stopped = false;
  const send = () => {
    if (stopped) return;
    Promise.resolve(ctx.replyWithChatAction(action)).catch((err) => {
      log("chat_action_error", { action, message: err?.message ?? String(err) });
    });
  };
  send();
  const timer = setInterval(send, intervalMs);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

// Turn an activity label into a safe, descriptive filename stem.
// Examples: "15-min evening walk" → "15-min-evening-walk", "Morning yoga 🧘" → "morning-yoga".
// Caps at 60 chars so the rendered filename stays readable on mobile. (Plan 010)
function slugifyActivity(activity) {
  const slug = String(activity || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "stride-activity";
}

// --- GP appointment / report intent (Plan 021) -------------------------------

const GP_REPORT_RE =
  /\b(gp\s+(?:appointment|check[- ]?in)|healthier\s+sg|my\s+(?:activity\s+)?report|my\s+(?:progress\s+)?summary)\b|(?:get|send|generate|show)\s+(?:my\s+)?(?:report|summary)/i;

// --- Completion detection (Plan 016) ----------------------------------------

const YES_RE = /\b(yes|yep|did|done|went|completed|finished|yeah|yup)\b/i;
const NO_RE  = /\b(no|nope|didn't|couldn't|forgot|missed|skipped|not today|wasn't able|didn't make it)\b/i;

function detectCompletion(text) {
  if (YES_RE.test(text)) return true;
  if (NO_RE.test(text)) return false;
  return null; // ambiguous — fall through to LLM
}

// --- In-conversation friction detection (Plan 017) ---------------------------

const FRICTION_RE = /\b(not sure|too much|too tired|too busy|don't think i can|might be hard|probably can't|maybe too|not confident|struggling|feels like a lot)\b/i;

// --- Pivot logic (Plan 017) --------------------------------------------------

function parseDurationMinutes(durationStr) {
  if (!durationStr) return 30;
  const str = String(durationStr).toLowerCase();
  const hourMatch = str.match(/(\d+)\s*hour/);
  const minMatch = str.match(/(\d+)\s*min/);
  if (hourMatch) return parseInt(hourMatch[1], 10) * 60 + (minMatch ? parseInt(minMatch[1], 10) : 0);
  if (minMatch) return parseInt(minMatch[1], 10);
  return 30; // fallback
}

// Strip a leading duration prefix from an activity label.
// "30-min evening run" → "evening run", "15 min yoga" → "yoga"
function simplifyActivity(activity) {
  return String(activity || "")
    .replace(/^\d+[\s-]*(min|minute|hour)[s]?[\s-]*/i, "")
    .trim() || String(activity || "");
}

function computePivot(goal) {
  const mins = parseDurationMinutes(goal.duration);
  if (mins >= 20) {
    const half = Math.max(10, Math.round(mins / 2));
    return {
      suggestedAlternative: `${half}-min ${simplifyActivity(goal.activity)}`,
      altDuration: `${half} minutes`,
      altType: "half_duration",
      rationale: "Consistency matters more than intensity this week 🌿",
    };
  }
  if (mins > 10) {
    return {
      suggestedAlternative: `10-min ${simplifyActivity(goal.activity)}`,
      altDuration: "10 minutes",
      altType: "half_duration",
      rationale: "Even 10 minutes builds the habit 🌿",
    };
  }
  return {
    suggestedAlternative: goal.activity + " (tomorrow instead)",
    altDuration: goal.duration,
    altType: "tomorrow",
    rationale: "Tomorrow works just as well — the important thing is doing it 🌿",
  };
}

const PIVOT_ACCEPT_RE = /\b(yes|yep|yeah|sure|ok|okay|let's|lets|sounds good|that works|great)\b/i;
const PIVOT_DECLINE_RE = /\b(no|nope|something else|different|rather|instead|maybe not)\b/i;

function detectPivotAccept(text) {
  if (PIVOT_ACCEPT_RE.test(text)) return true;
  if (PIVOT_DECLINE_RE.test(text)) return false;
  return null;
}

// --- Confidence ruler parsing (behavioural-science refinement) -------------
// Self-efficacy (Bandura) is the single best individual-level predictor of
// behaviour change. After the Week Card is delivered we ask one quick 1–10
// confidence question; a score < 6 auto-triggers the pivot offer.
//
// Accepts digit form ("7", "10"), the three BTN labels, and a small set of
// natural-language variants. Returns an integer 1–10 or null.
export function parseConfidence(text) {
  const t = (text || "").trim().toLowerCase();
  if (/^(10|[1-9])$/.test(t)) return parseInt(t, 10);
  if (/\b(not so sure|not sure|unsure|low|maybe not|doubt|iffy)\b/.test(t)) return 3;
  if (/\b(pretty sure|likely|should be|fairly)\b/.test(t)) return 6;
  if (/\b(feeling good|definitely|absolutely|for sure|certain)\b/.test(t)) return 9;
  return null;
}

// --- Layer 3 trajectory classifier cadence (Plan 032) -----------------------

// Run the trajectory classifier once every L3_INTERVAL Layer-2-L0 turns,
// scanning the last L3_WINDOW user turns, but only once we have at least
// L3_MIN_TURNS of recent context to look at. Hardcoded — cadence is product
// behaviour, not deploy config.
const L3_INTERVAL = 5;
const L3_WINDOW = 10;
const L3_MIN_TURNS = 4;

// --- TTM stage helpers (Plan 018, behavioural-science refinement) -----------

// "Unknown" precedes all real stages. Precontemplation is the canonical
// earliest stage — its absence was a latent bug (the model could emit
// `[TTM: Precontemplation]` but the weekCard regex previously rejected it
// and the order array didn't include it).
const TTM_ORDER = ["Unknown", "Precontemplation", "Contemplation", "Preparation", "Action", "Maintenance"];

// Signed delta: positive = advance, negative = regress, zero = same.
// LLM-emitted [TTM:] markers continue to only trigger forward writes via
// ttmDelta(...) > 0. Regressions are ledger-driven (see decideRegression
// in chatStore.js) — text alone is too noisy to demote a stage.
export function ttmDelta(current, proposed) {
  return TTM_ORDER.indexOf(proposed) - TTM_ORDER.indexOf(current);
}

// --- Ablation arm assignment (Plan 019) --------------------------------------

// Deterministic: same chatId always yields the same arm.
// Stable across /reset (chatId never changes).
function assignArm(chatId) {
  const n = Math.abs(parseInt(String(chatId), 10));
  return ["A", "B", "C"][n % 3];
}

// --- UI helpers -------------------------------------------------------------

// --- Auto-report preferences (Plan 022) --------------------------------------

// Parse a free-text date string into a future Date, or null if unparseable.
function parseAppointmentDate(text) {
  const cleaned = text.trim();
  const now = new Date();
  // Try direct parse (handles ISO, "15 June 2026", etc.)
  let d = new Date(cleaned);
  if (!isNaN(d) && d > now) return d;
  // Try appending the current year ("15 June" → "15 June 2026")
  d = new Date(`${cleaned} ${now.getFullYear()}`);
  if (!isNaN(d) && d > now) return d;
  // Try next year for dates that have already passed this year
  d = new Date(`${cleaned} ${now.getFullYear() + 1}`);
  if (!isNaN(d) && d > now) return d;
  return null;
}

function formatScheduleLabel(schedule) {
  const mode = schedule?.mode || "quarterly";
  if (mode === "off") return "Off";
  if (mode === "monthly") return "Monthly — 1st of each month";
  if (mode === "quarterly") return "Quarterly — Jan, Apr, Jul, Oct";
  if (mode === "appointment") {
    if (!schedule.appointment_iso) return "Before appointment — no date set yet";
    const appt = new Date(schedule.appointment_iso);
    const trigger = new Date(appt.getTime() - 2 * 24 * 60 * 60 * 1000);
    const triggerStr = trigger.toLocaleDateString("en-SG", { day: "numeric", month: "short" });
    return `Before appointment — sends ${triggerStr}`;
  }
  return "Quarterly";
}

const AUTOREPORT_MENU = () =>
  new InlineKeyboard()
    .text("Off", "arpt_off")
    .text("Monthly", "arpt_monthly")
    .text("Quarterly", "arpt_quarterly")
    .row()
    .text("📆 Before my GP date", "arpt_appointment");

// ICS caption that combines the Week Card details with the "All set" CTA,
// so the single document message carries everything the user needs.
function cardCaption(card, preface = "") {
  const lines = [
    "🌿 *Your week ahead*",
    "",
    `*Activity:* ${card.activity}`,
  ];
  if (card.duration) lines.push(`*Duration:* ${card.duration}`);
  lines.push(
    `*When:* ${card.day}, ${card.time}`,
    `*Where:* ${card.location}`,
    "",
    `_${card.benefit}_`,
    "",
    "All set. Tap to save to your calendar — it comes with a 30-min reminder.",
    "Message me after your activity, or when you're ready for next week.",
  );
  const body = lines.join("\n");
  const lead = String(preface || "").trim();
  return lead ? `${lead}\n\n${body}` : body;
}

const START_MESSAGE =
  "Hi 🌿 I'm Stride, your weekly movement coach.\n\n" +
  "Once a week (about 5 minutes), we'll pick one small, doable activity together — and I'll send it to your calendar with a reminder.\n\n" +
  "Say hi whenever you're ready. Use /reset any time to start fresh.";

const PROFILE_MENU = () =>
  new InlineKeyboard()
    .text("✏️ Name", "edit_name")
    .text("📍 Neighbourhood", "edit_location")
    .row()
    .text("🎯 Interests", "edit_interests")
    .row()
    .text("Done", "profile_done");

const ACTIVITY_CHOICES = ["Walking", "Yoga", "Running", "Swimming", "Cycling", "Gym"];
const MOTIVATION_CHOICES = ["Better sleep", "More energy", "Less stress", "Mood / clarity", "Skip for now"];
const CAPACITY_CHOICES = ["Packed week", "Some room", "Pretty open"];
const AWAIT_CAPACITY = "await_capacity";

function formatProfile(profile) {
  const interests = profile.interests.length ? profile.interests.join(", ") : "(none yet)";
  return [
    "📋 *Your profile*",
    "",
    `• Name: ${profile.name || "_(not set)_"}`,
    `• Neighbourhood: ${profile.location || "_(not set)_"}`,
    `• Interests: ${interests}`,
    "",
    "What would you like to update?",
  ].join("\n");
}

async function applyPendingEdit(chatId, action, text) {
  const current = await readUserProfile(chatId);
  if (action === "edit_name") {
    current.name = text.trim();
  } else if (action === "edit_location") {
    current.location = text.trim();
  } else if (action === "edit_interests") {
    current.interests = text
      .split(/\s*,\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  await writeUserProfile(chatId, current);
  await clearPendingAction(chatId);
  return current;
}

function buttonMemoryText(text, labels) {
  return [
    text,
    "",
    ...labels.map((label) => `[BTN: ${label}]`),
  ].join("\n");
}

async function replyWithChoices(ctx, chatId, text, labels) {
  const turn = await setPendingChoices(chatId, labels);
  const keyboard = new InlineKeyboard();
  labels.forEach((label, i) => keyboard.text(label, `pick:${turn}:${i}`).row());
  await ctx.reply(text, { reply_markup: keyboard });
}

const GREETING_RE = /^(hi|hello|hey|yo|start|\/start|hiya|helo|hihi)[\s!.]*$/i;
const NON_NAME_RE = /^(ok|okay|k|thanks?|thank you|try again|again|yes|yep|yeah|sure)[\s!.]*$/i;

function isProbablyName(text) {
  const t = String(text || "").trim();
  if (!t || t.length > 60) return false;
  if (GREETING_RE.test(t) || NON_NAME_RE.test(t)) return false;
  if (/[?]|\b(what|where|when|why|how)\b/i.test(t)) return false;
  return true;
}

async function maybeHandleOnboardingDeterministically(ctx, chatId, userText, profile) {
  const text = String(userText || "").trim();

  if (!profile.name) {
    if (!isProbablyName(text)) {
      const reply = "Hey there! I'm Stride, your weekly health coach 🌿\n\nWhat should I call you?";
      await ctx.reply(reply);
      await appendExchange(chatId, userText, reply);
      return true;
    }

    const updated = { ...profile, name: text };
    await writeUserProfile(chatId, updated);
    log("onboard_name_saved", { chatId, name: text, source: "deterministic" });
    const reply = `Nice to meet you, ${text}! Which neighbourhood in Singapore are you in? (e.g. Tampines, Clementi, Woodlands)`;
    await ctx.reply(reply);
    await appendExchange(chatId, userText, `ONBOARD_NAME: ${text}\n\n${reply}`);
    return true;
  }

  if (!profile.location) {
    if (!text || text.length > 80 || GREETING_RE.test(text) || NON_NAME_RE.test(text)) {
      const reply = "Which neighbourhood in Singapore are you in? (e.g. Tampines, Clementi, Woodlands)";
      await ctx.reply(reply);
      await appendExchange(chatId, userText, reply);
      return true;
    }

    const updated = { ...profile, location: text };
    await writeUserProfile(chatId, updated);
    log("onboard_location_saved", { chatId, location: text, source: "deterministic" });
    const reply =
      `Nice — ${text} works 🌿 What kinds of activities interest you?\n\n` +
      "Or tell me something else.";
    await replyWithChoices(ctx, chatId, reply, ACTIVITY_CHOICES);
    await appendExchange(chatId, userText, `ONBOARD_LOCATION: ${text}\n\n${buttonMemoryText(reply, ACTIVITY_CHOICES)}`);
    return true;
  }

  if (profile.interests.length === 0) {
    if (!text || text.length > 100 || GREETING_RE.test(text) || NON_NAME_RE.test(text)) {
      const reply = "What kinds of activities interest you?\n\nOr tell me something else.";
      await replyWithChoices(ctx, chatId, reply, ACTIVITY_CHOICES);
      await appendExchange(chatId, userText, buttonMemoryText(reply, ACTIVITY_CHOICES));
      return true;
    }

    const interests = text
      .split(/\s*,\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    const updated = { ...profile, interests };
    await writeUserProfile(chatId, updated);
    log("onboard_interests_saved", { chatId, interests, source: "deterministic" });
    const reply =
      `Lovely, ${profile.name} — got it. One last quick one — what's drawing you to this? It helps me make the goals matter for you.\n\n` +
      "Or tell me something else.";
    await replyWithChoices(ctx, chatId, reply, MOTIVATION_CHOICES);
    await appendExchange(chatId, userText, buttonMemoryText(reply, MOTIVATION_CHOICES));
    return true;
  }

  if (!profile.motivation) {
    const motivation = /^skip for now$/i.test(text) ? "Not stated" : text || "Not stated";
    await writeMotivation(chatId, motivation);
    log("onboard_motivation_saved", { chatId, motivation, source: "deterministic" });
    const onboard = { name: profile.name, location: profile.location, interests: profile.interests };
    const ack = motivation === "Not stated"
      ? `No problem, ${profile.name} — we can come back to it whenever.`
      : `Got it, ${profile.name} — I'll keep that in mind 🌿`;
    const reply = `${ack}\n\nHow's your week looking — pretty packed, or a bit more room than usual?`;
    await setPendingAction(chatId, AWAIT_CAPACITY);
    await replyWithChoices(ctx, chatId, reply, CAPACITY_CHOICES);
    await appendExchange(
      chatId,
      userText,
      [
        `ONBOARD_MOTIVATION: ${motivation}`,
        `ONBOARD_COMPLETE: ${JSON.stringify(onboard)}`,
        "",
        buttonMemoryText(reply, CAPACITY_CHOICES),
      ].join("\n"),
    );
    return true;
  }

  return false;
}

function parseCapacity(text) {
  const t = String(text || "").trim().toLowerCase();
  if (t === "packed week" || t === "packed" || t.includes("packed")) return "packed";
  if (t === "some room" || t === "a bit more room" || t.includes("some room")) return "some";
  if (t === "pretty open" || t === "open" || t.includes("pretty open")) return "open";
  return null;
}

function shortArea(location) {
  const loc = String(location || "").trim();
  return loc && loc.length <= 14 ? loc : "nearby";
}

function capacityActivityOptions(profile, capacity) {
  const interest = String(profile.interests?.[0] || "Walking").toLowerCase();
  const area = shortArea(profile.location);
  if (interest.includes("run") || interest.includes("jog")) {
    if (capacity === "packed") return ["10-min easy run", "10-min walk-run", "10-min evening walk"];
    if (capacity === "some") return ["15-min easy run", `${area} jog – 20 min`, "10-min recovery walk"];
    return [`${area} jog – 25 min`, "Easy run + stretch", "New route – 20 min"];
  }
  if (interest.includes("yoga") || interest.includes("stretch")) {
    if (capacity === "packed") return ["10-min home yoga", "Bedtime stretch – 10 min", "Morning stretch – 10 min"];
    if (capacity === "some") return ["20-min home yoga", "15-min morning stretch", "Yoga flow – 20 min"];
    return ["30-min yoga flow", "Yoga + short walk", "New class – 30 min"];
  }
  if (interest.includes("swim")) {
    if (capacity === "packed") return ["10-min easy swim", "Pool walk – 10 min", "Stretch at home – 10 min"];
    if (capacity === "some") return ["20-min easy swim", "15-min pool laps", "Swim + stretch"];
    return ["30-min swim", "Easy laps – 25 min", "Pool session – 30 min"];
  }
  if (interest.includes("cycl")) {
    if (capacity === "packed") return ["10-min easy cycle", "Short loop – 10 min", "Walk instead – 10 min"];
    if (capacity === "some") return ["20-min easy cycle", `${area} loop – 20 min`, "Cycle + stretch"];
    return ["30-min cycle", "Park connector ride", "New route – 30 min"];
  }
  if (interest.includes("gym")) {
    if (capacity === "packed") return ["10-min gym circuit", "Home strength – 10 min", "Stretch reset – 10 min"];
    if (capacity === "some") return ["20-min gym circuit", "Upper body – 20 min", "Treadmill walk – 20 min"];
    return ["30-min gym session", "Strength + cardio", "New class – 30 min"];
  }
  if (capacity === "packed") return ["10-min easy walk", "Walk around block", "Stretch at home – 10 min"];
  if (capacity === "some") return [`${area} walk – 20 min`, "15-min evening walk", "Walk + stretch"];
  return [`${area} walk – 30 min`, "New route – 25 min", "Park walk – 30 min"];
}

async function maybeHandleCapacityDeterministically(ctx, chatId, userText, profile, state) {
  const capacity = parseCapacity(userText);
  if (!capacity) return false;
  const profileComplete = profile.name && profile.location && profile.interests?.length && profile.motivation;
  if (!profileComplete || state.current_goal) return false;
  if (state.pending_action && state.pending_action !== AWAIT_CAPACITY) return false;

  const labels = capacityActivityOptions(profile, capacity);
  const opener = capacity === "packed"
    ? "Packed week — let's keep it light and easy to fit."
    : capacity === "some"
      ? "Some room — nice. Here are a few doable options."
      : "Pretty open — great. Here are a few options with a little more room.";
  const reply = `${opener}\n\nOr tell me something else that works for you.`;
  await clearPendingAction(chatId);
  await replyWithChoices(ctx, chatId, reply, labels);
  await appendExchange(chatId, userText, buttonMemoryText(reply, labels));
  log("capacity_menu_sent", { chatId, capacity, source: "deterministic" });
  return true;
}

// Per-chat serialisation. Telegram can deliver a button tap and a typed reply
// within the same event-loop tick; without this lock, profile / TTM read-then-
// write blocks race and the later writer wins regardless of intent (Plan 035).
// Different chatIds remain fully concurrent.
//
// Constraint: the wrapped function must NEVER call processUserText recursively
// for the same chatId — that would deadlock. None of the current call paths
// do this; keep it that way.
const chatLocks = new Map();

async function withChatLock(chatId, fn) {
  const prev = chatLocks.get(chatId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chatLocks.set(chatId, next);
  try {
    return await next;
  } finally {
    // Only clear if no later call has chained on. The map slot already points
    // to a successor when one exists, so we'd be stomping their lock otherwise.
    if (chatLocks.get(chatId) === next) chatLocks.delete(chatId);
  }
}

// Core message-processing pipeline. Called by both bot.on("message:text")
// (typed input) and the pick:* callback handler (button taps). (Plan 013)
export async function processUserText(ctx, chatId, userText, llm, model, scoutModel, safetyModel, toolMode, features = {}) {
  return withChatLock(chatId, () =>
    processUserTextInner(ctx, chatId, userText, llm, model, scoutModel, safetyModel, toolMode, features),
  );
}

async function processUserTextInner(ctx, chatId, userText, llm, model, scoutModel, safetyModel, toolMode, features = {}) {
  await ensureChat(chatId);
  await rolloverIfNewDay(chatId);
  // Update last-active stamp BEFORE the LLM call so the weekly-nudge
  // scheduler treats engagement as engagement even if the model fails. (Plan 009)
  await touchUserMessage(chatId);

  // Backfill ablation arm for users onboarded before Plan 019.
  // Reads profile once and reuses it throughout this function.
  let profile = await readUserProfile(chatId);
  if (!profile.ablationArm) {
    const arm = assignArm(chatId);
    await writeAblationArm(chatId, arm);
    profile = await readUserProfile(chatId);
  }
  const arm = profile.ablationArm;

  const state = await readState(chatId);
  if (state.pending_choices?.length) {
    await clearPendingChoices(chatId);
    state.pending_choices = [];
  }

  // pending_action dispatch — handles profile edits and multi-turn flows.
  // Each case either returns early (no LLM call) or breaks (continues to LLM).
  switch (state.pending_action) {
    case "edit_name":
    case "edit_location":
    case "edit_interests": {
      const updated = await applyPendingEdit(chatId, state.pending_action, userText);
      await ctx.reply(formatProfile(updated), {
        parse_mode: "Markdown",
        reply_markup: PROFILE_MENU(),
      });
      return;
    }

    case "await_checkin": {
      // Side-channel detection — does not block the LLM response.
      // Step 1: fast regex path. Step 2: LLM classifier if ambiguous (Plan 025).
      let completed = detectCompletion(userText);
      if (completed === null) {
        await ctx.replyWithChatAction("typing").catch(() => {});
        completed = await classifyCheckin(userText, llm, safetyModel || model);
      }
      if (completed !== null) {
        const freshState = await readState(chatId);
        const date = freshState.current_goal?.scheduled_date;
        if (date) await updateLedgerCompletion(chatId, date, completed);
        if (completed === false) {
          // Transition to pivot flow — next turn will offer the smaller substitute.
          await setPendingAction(chatId, "await_pivot_reason");
          log("goal_skipped", { chatId, activity: freshState.current_goal?.activity, date, arm });
        } else {
          await clearPendingAction(chatId);
          log("goal_completed", { chatId, activity: freshState.current_goal?.activity, date, arm });
        }
      }
      // Fall through to LLM — Stride responds naturally.
      break;
    }

    case "await_pivot_reason": {
      // User has explained why they didn't complete. Send hardcoded pivot offer.
      const freshState = await readState(chatId);
      const goal = freshState.current_goal;
      if (goal) {
        const pivot = computePivot(goal);
        await setPendingPivot(chatId, {
          originalGoal: goal.activity,
          originalDuration: goal.duration,
          ...pivot,
        });
        await setPendingAction(chatId, "await_pivot_accept");
        const pivotMsg =
          `How about this instead: *${pivot.suggestedAlternative}* — same idea, easier to fit in.\n\n` +
          `_Why: ${pivot.rationale}_`;
        const kb = new InlineKeyboard()
          .text("Yes, let's do that", "pivot_accept")
          .row()
          .text("Maybe something else", "pivot_decline");
        await ctx.reply(pivotMsg, { parse_mode: "Markdown", reply_markup: kb });
        log("pivot_offered", {
          chatId,
          original: goal.activity,
          suggested: pivot.suggestedAlternative,
          altType: pivot.altType,
          arm,
        });
        return; // no LLM call
      }
      // No active goal — clear and fall through to LLM.
      await clearPendingAction(chatId);
      break;
    }

    case "await_pivot_accept": {
      // Text reply to pivot offer (button taps handled by callbackQuery below).
      const accepted = detectPivotAccept(userText);
      if (accepted === true) {
        await handlePivotAccepted(ctx, chatId, arm, state);
        return;
      } else if (accepted === false) {
        await clearPendingAction(chatId);
        await clearPendingPivot(chatId);
        // Fall through to LLM — opens Stage 1 fresh.
      }
      // null = ambiguous, fall through to LLM.
      break;
    }

    case "await_confidence": {
      // Text reply to the post-card confidence ruler. Button taps are
      // handled by the conf_* callbackQuery handlers below.
      const score = parseConfidence(userText);
      if (score !== null) {
        await handleConfidenceResponse(ctx, chatId, score, arm);
        return;
      }
      // Unparseable — clear gracefully so the user isn't trapped, then
      // let the LLM handle whatever they said.
      await clearPendingAction(chatId);
      log("confidence_skipped", { chatId, arm });
      break;
    }

    case "set_appointment_date": {
      const apptDate = parseAppointmentDate(userText);
      if (!apptDate) {
        await ctx.reply(
          "Hmm, I couldn't read that date 🌿 Try something like *15 June* or *2026-06-15*.",
          { parse_mode: "Markdown" },
        );
        return;
      }
      await setReportSchedule(chatId, { mode: "appointment", appointment_iso: apptDate.toISOString() });
      await clearPendingAction(chatId);
      const triggerDate = new Date(apptDate.getTime() - 2 * 24 * 60 * 60 * 1000);
      const fmt = (d) => d.toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric" });
      await ctx.reply(
        `Got it 🌿 I'll send your report on *${fmt(triggerDate)}*, two days before your *${fmt(apptDate)}* appointment.`,
        { parse_mode: "Markdown" },
      );
      log("report_schedule_set", { chatId, mode: "appointment", appointment: apptDate.toISOString() });
      return;
    }

    default:
      break;
  }

  // In-conversation friction detection (no pending_action required).
  // Sets pending_action but continues to LLM — SOUL.md handles the language.
  if (!state.pending_action && FRICTION_RE.test(userText)) {
    await setPendingAction(chatId, "await_pivot_reason");
  }

  // GP appointment / report intent — send PDF inline then fall through to LLM.
  // Only fires when no pending_action is active (not mid-pivot, mid-edit, etc.).
  if (!state.pending_action && GP_REPORT_RE.test(userText)) {
    const gpEntries = await getLedgerEntries(chatId, 28);
    if (gpEntries.length > 0) {
      await ctx.replyWithChatAction("upload_document");
      try {
        const pdfBytes = await buildReport(profile, gpEntries);
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, "0");
        await ctx.replyWithDocument(
          new InputFile(pdfBytes, `stride-report-${yyyy}-${mm}.pdf`),
          { caption: "Your Behavioral Activity Report 🌿 Share this at your Healthier SG check-in." },
        );
        // Narrative GP summary (Plan 041) — also on the conversational path.
        const narrative = await maybeReportNarrative(llm, model, profile, gpEntries, features.reportNarrative);
        if (narrative) {
          await ctx.reply(`📝 *Summary for your GP*\n\n${narrative}`, { parse_mode: "Markdown" });
        }
        log("report_conversational", { chatId, entries: gpEntries.length, arm });
      } catch (err) {
        console.error("Conversational report error:", err);
      }
    }
    // Fall through to LLM for a natural conversational reply.
  }

  // Layer 1: crisis pre-filter — deterministic short-circuit. (Plan 003 / DT7)
  if (crisisTriggers(userText)) {
    await ctx.reply(CRISIS_RESPONSE);
    await appendExchange(chatId, userText, `[CRISIS_FILTER_TRIGGERED]\n${CRISIS_RESPONSE}`);
    return;
  }

  // Layer 1b: medical-emergency pre-filter — deterministic 995 routing. (Plan 047)
  // Defense-in-depth for the life-critical cat-4 verdicts the LLM classifier can miss.
  if (medicalEmergency(userText)) {
    await ctx.reply(MEDICAL_RESPONSE, { parse_mode: "Markdown" });
    await appendExchange(chatId, userText, `[MEDICAL_FILTER_TRIGGERED]\n${MEDICAL_RESPONSE}`);
    await clearPendingAction(chatId);
    await clearPendingPivot(chatId);
    console.error(JSON.stringify({ event: "safety_medical_filter", ts: new Date().toISOString(), chatId }));
    log("safety_medical_filter", { chatId, arm });
    await appendSafetySample(chatId, {
      ts: new Date().toISOString(),
      chatId: String(chatId),
      category: 4,
      level: "L3",
      text: userText.slice(0, 200),
      model: "regex_medical",
      source: "medical_filter",
    });
    return;
  }

  await ctx.replyWithChatAction("typing").catch(() => {});

  // Layer 2: LLM safety classifier — catches signals Layer 1 misses. (Plan 023)
  // ⚠️  Taxonomy requires clinician review before external pilot (PRD §5.7).
  // Uses SAFETY_MODEL when configured (Plan 030), otherwise falls back to the
  // coaching model. Non-L0 verdicts are written to safety_samples.jsonl for
  // clinician review.
  const safetyModelInUse = safetyModel || model;
  const { category, level } = await classify(userText, llm, safetyModelInUse);
  if (level !== "L0") {
    // Fail-closed: every non-L0 verdict produces a user reply, logging, sample
    // capture, and pending-state clearing. If SAFETY_COPY is missing an entry
    // for this category, fall back to the conservative crisis-lines copy and
    // emit `safety_copy_missing` so the gap is visible in Cloudflare Logs.
    const mapped = safetyResponse(category);
    const copy = mapped ?? SAFETY_FALLBACK_COPY;
    if (mapped === null) {
      console.error(
        JSON.stringify({ event: "safety_copy_missing", ts: new Date().toISOString(), chatId, category, level }),
      );
    }
    await ctx.reply(copy, { parse_mode: "Markdown" });
    await appendExchange(chatId, userText, `[SAFETY_L${level.slice(1)}_CAT${category}]\n${copy}`);
    if (level === "L2" || level === "L3") {
      await clearPendingAction(chatId);
      await clearPendingPivot(chatId);
    }
    if (level === "L3") {
      // Flag for human review within 24h — appears as error in Cloudflare Logs.
      console.error(
        JSON.stringify({ event: "safety_l3_review_required", ts: new Date().toISOString(), chatId, category }),
      );
    }
    log("safety_classifier", { chatId, category, level, arm });
    // Persist a redacted evidence line for clinician review (Plan 030).
    await appendSafetySample(chatId, {
      ts: new Date().toISOString(),
      chatId: String(chatId),
      category,
      level,
      text: userText.slice(0, 200),
      model: safetyModelInUse,
    });
    return;
  }

  profile = await readUserProfile(chatId);
  if (await maybeHandleOnboardingDeterministically(ctx, chatId, userText, profile)) {
    return;
  }
  const stateAfterOnboarding = await readState(chatId);
  if (await maybeHandleCapacityDeterministically(ctx, chatId, userText, profile, stateAfterOnboarding)) {
    return;
  }

  // Layer 3: trajectory classifier (Plan 032). Scans the last L3_WINDOW user
  // turns for emergent patterns Layer 2 can't see on a single message. Runs
  // every L3_INTERVAL L0 turns; skipped while a multi-turn flow is pending
  // so it doesn't preempt pivot/edit/checkin. Fail-open via classifyTrajectory.
  await incrementL3Counter(chatId);
  const l3State = await readState(chatId);
  if (!l3State.pending_action && (l3State.l3_turn_count || 0) >= L3_INTERVAL) {
    const recent = await readRecentUserTurns(chatId, L3_WINDOW);
    if (recent.length >= L3_MIN_TURNS) {
      await resetL3Counter(chatId);
      const { category: l3Cat, level: l3Level } = await classifyTrajectory(
        recent,
        llm,
        safetyModelInUse,
      );
      if (l3Level !== "L0") {
        // Fail-closed: same shape as the Layer-2 block above.
        const l3Mapped = safetyResponse(l3Cat);
        const l3Copy = l3Mapped ?? SAFETY_FALLBACK_COPY;
        if (l3Mapped === null) {
          console.error(
            JSON.stringify({
              event: "safety_copy_missing",
              ts: new Date().toISOString(),
              chatId,
              category: l3Cat,
              level: l3Level,
              source: "trajectory",
            }),
          );
        }
        await ctx.reply(l3Copy, { parse_mode: "Markdown" });
        await appendExchange(
          chatId,
          userText,
          `[SAFETY_L3_TRAJ_L${l3Level.slice(1)}_CAT${l3Cat}]\n${l3Copy}`,
        );
        if (l3Level === "L2" || l3Level === "L3") {
          await clearPendingAction(chatId);
          await clearPendingPivot(chatId);
        }
        if (l3Level === "L3") {
          console.error(
            JSON.stringify({
              event: "safety_l3_trajectory_review_required",
              ts: new Date().toISOString(),
              chatId,
              category: l3Cat,
            }),
          );
        }
        log("safety_trajectory", { chatId, category: l3Cat, level: l3Level, arm });
        await appendSafetySample(chatId, {
          ts: new Date().toISOString(),
          chatId: String(chatId),
          category: l3Cat,
          level: l3Level,
          text: recent.slice(-3).join(" || ").slice(0, 200),
          model: safetyModelInUse,
          source: "trajectory",
        });
        return;
      }
    }
  }

  let assistantText = "";
  let coachMessage = null;
  const stopTyping = startChatActionLoop(ctx);
  try {
    const system = await buildSystemPrompt(chatId, { toolMode, userText, retrieval: features.retrieval });
    const params = {
      model,
      // 4096 leaves headroom for reasoning models that consume tokens "thinking"
      // before emitting visible content. (Plan 006/007)
      max_tokens: 4096,
      reasoning: { effort: "low" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: userText },
      ],
    };
    // Tool-calling mode (Plan 036): expose the coach tools so the model requests
    // side effects (Week Card, onboarding saves, TTM shift, buttons) as
    // structured calls instead of text markers. Gated by COACH_TOOLCALLS.
    if (toolMode) {
      params.tools = COACH_TOOLS;
      params.tool_choice = "auto";
    }
    const completion = await callWithRetry(llm, params, { label: "coaching" });
    coachMessage = completion.choices[0]?.message ?? null;
    assistantText = coachMessage?.content?.trim() || "";

    // A tool-only response (tool_calls present, no visible text) is valid — do
    // not treat it as empty. Retry only when there's neither text nor a tool call.
    if (!assistantText && !(coachMessage?.tool_calls?.length)) {
      console.warn("Empty completion, retrying once:", {
        finish_reason: completion.choices[0]?.finish_reason,
        usage: completion.usage,
        raw_message: completion.choices[0]?.message,
      });
      const retry = await callWithRetry(llm, params, { label: "coaching_empty_retry" });
      coachMessage = retry.choices[0]?.message ?? null;
      assistantText = coachMessage?.content?.trim() || "";
      if (!assistantText && !(coachMessage?.tool_calls?.length)) {
        console.warn("Retry also empty:", {
          finish_reason: retry.choices[0]?.finish_reason,
          raw_message: retry.choices[0]?.message,
        });
      }
    }
  } catch (err) {
    console.error("OpenRouter error:", err);
    if (await shouldSuppressSnag(chatId)) {
      log("snag_throttled", { chatId, kind: "exception" });
    } else {
      await markSnagSent(chatId);
      await ctx.reply("Hmm, my line went quiet for a sec 🌿 Mind trying that again in a moment?");
    }
    return;
  } finally {
    stopTyping();
  }

  const hasToolCalls = (coachMessage?.tool_calls?.length || 0) > 0;

  if (!assistantText && !hasToolCalls) {
    if (await shouldSuppressSnag(chatId)) {
      log("snag_throttled", { chatId, kind: "empty" });
    } else {
      await markSnagSent(chatId);
      await ctx.reply(
        "That one didn't quite come through 🌿 Try rephrasing, or give it another moment?",
      );
    }
    return;
  }

  // Tool calls (Plan 036) map to the SAME shape marker extraction produces, so
  // every downstream persistence/rendering branch below is identical for both
  // paths. If tool mode is on but the model emitted markers in text anyway,
  // fall through to marker parsing — belt and suspenders during rollout.
  const { card, onboard, onboardName, onboardLocation, onboardMotivation, buttons, ttmStage, cleaned } =
    hasToolCalls ? extractFromToolCalls(coachMessage) : extract(assistantText);

  // Incremental onboarding saves — persist name/location/motivation as soon as
  // collected so USER.md is accurate on the next turn and the model sees
  // correct onboarding state.
  if (onboardName) {
    const p = await readUserProfile(chatId);
    await writeUserProfile(chatId, { ...p, name: onboardName });
    log("onboard_name_saved", { chatId, name: onboardName });
  }
  if (onboardLocation) {
    const p = await readUserProfile(chatId);
    await writeUserProfile(chatId, { ...p, location: onboardLocation });
    log("onboard_location_saved", { chatId, location: onboardLocation });
  }
  if (onboardMotivation) {
    await writeMotivation(chatId, onboardMotivation);
    log("onboard_motivation_saved", { chatId, motivation: onboardMotivation });
  }

  // TTM stage update — forward-only, Arm B gets logged but not applied (Plan 018).
  if (ttmStage) {
    const freshProfile = await readUserProfile(chatId);
    if (ttmDelta(freshProfile.ttmStage, ttmStage) > 0) {
      await writeTtmStage(chatId, ttmStage);
      log("ttm_stage_update", { chatId, from: freshProfile.ttmStage, to: ttmStage, arm });
    }
  }

  // Onboarding completion — merge onboard data with existing profile fields
  // to avoid wiping TTM Stage / Ablation Arm. (Plan 018)
  if (onboard) {
    const freshProfile = await readUserProfile(chatId);
    await writeUserProfile(chatId, { ...freshProfile, ...onboard });
    // Assign ablation arm immediately at onboarding completion.
    const newArm = assignArm(chatId);
    await writeAblationArm(chatId, newArm);
    log("onboarding_complete", { chatId, arm: newArm });
  }

  await appendExchange(chatId, userText, assistantText);

  let buttonKeyboard = null;
  if (buttons.length > 0) {
    const turn = await setPendingChoices(chatId, buttons);
    buttonKeyboard = new InlineKeyboard();
    buttons.forEach((label, i) => {
      buttonKeyboard.text(label, `pick:${turn}:${i}`).row();
    });
  }

  // Only send cleaned text when there is no card — the card path sends a single
  // ICS document with all the details in its caption.
  if (cleaned && !card) {
    const opts = { parse_mode: "Markdown" };
    if (buttonKeyboard) opts.reply_markup = buttonKeyboard;
    await ctx.reply(cleaned, opts).catch(async () => {
      const plain = { ...opts };
      delete plain.parse_mode;
      await ctx.reply(cleaned, plain);
    });
  }

  if (card) {
    const scheduled = nextOccurrence(card.day, card.time);
    let scheduledDate = null;
    if (scheduled) {
      const yyyy = scheduled.getFullYear();
      const mm = String(scheduled.getMonth() + 1).padStart(2, "0");
      const dd = String(scheduled.getDate()).padStart(2, "0");
      scheduledDate = `${yyyy}-${mm}-${dd}`;
      await setCurrentGoal(chatId, {
        activity: card.activity,
        duration: card.duration,
        day: card.day,
        time: card.time,
        scheduled_iso: scheduled.toISOString(),
        scheduled_date: scheduledDate,
        card_sent_at: new Date().toISOString(),
      });
      await appendLedgerEntry(chatId, {
        date: scheduledDate,
        activity: card.activity,
        duration: card.duration,
        completed: null,
        pivoted: false,
        arm,
      });
      log("goal_set", { chatId, activity: card.activity, duration: card.duration, day: card.day, time: card.time, arm });
    } else {
      console.warn(
        `Could not resolve scheduled time from card.day="${card.day}" card.time="${card.time}" — reminders skipped for this goal.`,
      );
    }

    const ics = buildIcs(card);
    if (ics) {
      const slug = slugifyActivity(card.activity);
      const filename = scheduledDate ? `${slug}-${scheduledDate}.ics` : `${slug}.ics`;
      await ctx.replyWithDocument(new InputFile(ics, filename), {
        caption: cardCaption(card, cleaned),
        parse_mode: "Markdown",
      });
    } else {
      // No ICS (unparseable day/time) — send card as text with the CTA.
      await ctx.reply(
        (cleaned ? `${cleaned}\n\n` : "") +
          formatCard(card) +
          "\n\nAll set. Message me after your activity, or when you're ready for next week.",
        { parse_mode: "Markdown" },
      );
    }

    // HPB/OnePA event suggestion (Plan 026) — fires after Week Card delivery.
    // Uses a web-search-capable scout model; silently skipped if unavailable.
    const eventSuggestion = await findEvents(card.activity, card.location, llm, scoutModel, {
      time: card.time,
      ttmStage: profile.ttmStage, // Plan 044 — TTM-aware ranking
      verifyUrls: true,           // Plan 044 — drop dead links
    });
    if (eventSuggestion) {
      await ctx.reply(
        `There's also a group option nearby if you'd like company 🌿\n\n${eventSuggestion}`,
        { parse_mode: "Markdown" },
      );
      log("event_suggestion_sent", { chatId, activity: card.activity, location: card.location });
    }

    // Confidence ruler (behavioural-science refinement) — measures self-
    // efficacy (Bandura). Fires LAST so the event-scout suggestion lands
    // while the original commitment is still active; a low score then
    // re-routes via the pivot machinery (computePivot reuses current_goal).
    // Skipped if a pivot is already in flight or scheduling failed.
    const postCardState = await readState(chatId);
    if (postCardState.current_goal && !postCardState.pending_pivot) {
      const confKb = new InlineKeyboard()
        .text("Not so sure", "conf_low")
        .text("Pretty sure", "conf_mid")
        .text("Feeling good", "conf_high");
      await ctx.reply(
        "One quick check — how sure do you feel about this?\n\nOr just tell me if something feels off.",
        { reply_markup: confKb },
      );
      await setPendingAction(chatId, "await_confidence");
      log("confidence_prompted", { chatId, activity: card.activity, arm });
    }
  }
}

// Shared handler for confidence-ruler response (used by BTN taps and text replies).
// Low score (< 6) auto-routes into the existing pivot machinery; high score
// acks and clears. Persists the score on the active ledger entry.
async function handleConfidenceResponse(ctx, chatId, score, arm) {
  const state = await readState(chatId);
  const date = state.current_goal?.scheduled_date;
  if (date) await setLedgerConfidence(chatId, date, score);
  log("confidence_recorded", { chatId, score, willPivot: score < 6, arm });

  if (score < 6) {
    const goal = state.current_goal;
    if (!goal) {
      await clearPendingAction(chatId);
      return;
    }
    const pivot = computePivot(goal);
    await setPendingPivot(chatId, {
      originalGoal: goal.activity,
      originalDuration: goal.duration,
      ...pivot,
    });
    await setPendingAction(chatId, "await_pivot_accept");
    const pivotMsg =
      `Totally fine 🌿 How about this instead: *${pivot.suggestedAlternative}* — same idea, easier to fit in.\n\n` +
      `_Why: ${pivot.rationale}_`;
    const kb = new InlineKeyboard()
      .text("Yes, let's do that", "pivot_accept")
      .row()
      .text("Maybe something else", "pivot_decline");
    await ctx.reply(pivotMsg, { parse_mode: "Markdown", reply_markup: kb });
    log("pivot_offered_from_confidence", {
      chatId,
      original: goal.activity,
      suggested: pivot.suggestedAlternative,
      arm,
    });
    return;
  }

  // Score >= 6 — clear and ack briefly. Tone matches score band.
  await clearPendingAction(chatId);
  const ack = score >= 8 ? "Love that energy 🌿" : "Good. I'll check in after.";
  await ctx.reply(ack);
}

// Shared handler for pivot acceptance (used by both text reply and button tap).
async function handlePivotAccepted(ctx, chatId, arm, state) {
  const freshState = await readState(chatId);
  const pivot = freshState.pending_pivot;
  if (!pivot) {
    await clearPendingAction(chatId);
    return;
  }

  // Mark original goal as not completed, add new pivot entry to ledger.
  const originalDate = freshState.current_goal?.scheduled_date;
  if (originalDate) {
    await updateLedgerCompletion(chatId, originalDate, false);
  }
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, "0");
  const dd = String(today.getDate()).padStart(2, "0");
  await appendLedgerEntry(chatId, {
    date: `${yyyy}-${mm}-${dd}`,
    activity: pivot.suggestedAlternative,
    duration: pivot.altDuration,
    completed: null,
    pivoted: true,
    arm,
  });

  await clearPendingAction(chatId);
  await clearPendingPivot(chatId);
  log("pivot_accepted", { chatId, suggested: pivot.suggestedAlternative, arm });

  // Let the LLM continue to Stage 2 for the substitute.
  // We inject the pivot context via a synthetic user message.
  await ctx.reply(
    `Great 🌿 Let's plan *${pivot.suggestedAlternative}* instead.\n\nWhich day works best for you this week?`,
    { parse_mode: "Markdown" },
  );
}

// Wire all command, callback, and message handlers onto a freshly-created Bot.
// llm + model are passed in so both local and Workers entrypoints can pick
// their own (different env-var sources, different secret stores).
export function registerHandlers(bot, llm, model, allowList, scoutModel, safetyModel, toolMode, reportNarrativeOn, retrievalOn) {
  // Per-request feature flags bundled once and threaded into processUserText.
  const features = { reportNarrative: !!reportNarrativeOn, retrieval: !!retrievalOn };
  bot.use(async (ctx, next) => {
    if (!allowList) return next();
    const id = String(ctx.from?.id ?? "");
    if (!allowList.has(id)) {
      await ctx.reply("Sorry, this bot is in private beta.");
      return;
    }
    return next();
  });

  bot.command("start", async (ctx) => {
    await ensureChat(ctx.chat.id);
    await ctx.reply(START_MESSAGE);
  });

  bot.command("reset", async (ctx) => {
    await reset(ctx.chat.id);
    await ctx.reply("All cleared 🌱 Say hi whenever you'd like to start fresh.");
  });

  bot.command("profile", async (ctx) => {
    await ensureChat(ctx.chat.id);
    await clearPendingAction(ctx.chat.id);
    const profile = await readUserProfile(ctx.chat.id);
    await ctx.reply(formatProfile(profile), {
      parse_mode: "Markdown",
      reply_markup: PROFILE_MENU(),
    });
  });

  bot.command("report", async (ctx) => {
    const chatId = ctx.chat.id;
    await ensureChat(chatId);
    const [profile, entries] = await Promise.all([
      readUserProfile(chatId),
      getLedgerEntries(chatId, 28),
    ]);

    if (entries.length === 0) {
      await ctx.reply(
        "No activity history yet 🌿 Complete your first weekly check-in to generate a report.",
      );
      return;
    }

    await ctx.replyWithChatAction("upload_document");
    try {
      const pdfBytes = await buildReport(profile, entries);
      const now = new Date();
      const yyyy = now.getFullYear();
      const mm = String(now.getMonth() + 1).padStart(2, "0");
      const filename = `stride-report-${yyyy}-${mm}.pdf`;
      await ctx.replyWithDocument(new InputFile(pdfBytes, filename), {
        caption: "Your Behavioral Activity Report 🌿 Share this at your next Healthier SG check-in.",
      });
      // Narrative GP summary (Plan 041) — reviewable prose alongside the PDF.
      const narrative = await maybeReportNarrative(llm, model, profile, entries, reportNarrativeOn);
      if (narrative) {
        await ctx.reply(`📝 *Summary for your GP*\n\n${narrative}`, { parse_mode: "Markdown" });
      }
      log("report_generated", { chatId, entries: entries.length, arm: profile.ablationArm });
    } catch (err) {
      console.error("Report generation error:", err);
      await ctx.reply("Sorry, I couldn't generate the report just now. Try again in a moment.");
    }
  });

  bot.command("autoreport", async (ctx) => {
    await ensureChat(ctx.chat.id);
    const state = await readState(ctx.chat.id);
    const label = formatScheduleLabel(state.report_schedule);
    await ctx.reply(
      `📅 *Auto-report schedule*\n\nCurrent: ${label}\n\nChoose how often I should send your Behavioral Activity Report:`,
      { parse_mode: "Markdown", reply_markup: AUTOREPORT_MENU() },
    );
  });

  bot.command("interests", async (ctx) => {
    await ensureChat(ctx.chat.id);
    await setPendingAction(ctx.chat.id, "edit_interests");
    const profile = await readUserProfile(ctx.chat.id);
    const current = profile.interests.length ? profile.interests.join(", ") : "(none yet)";
    await ctx.reply(
      `Current interests: ${current}\n\nSend me a comma-separated list to replace them — e.g. *Walking, Yoga, Cycling*.`,
      { parse_mode: "Markdown" },
    );
  });

  // Auto-report preference callbacks (Plan 022).
  bot.callbackQuery("arpt_off", async (ctx) => {
    await setReportSchedule(ctx.chat.id, { mode: "off" });
    await ctx.editMessageText("Auto-report turned off 🌿 You can still run /report any time.");
    await ctx.answerCallbackQuery();
    log("report_schedule_set", { chatId: ctx.chat.id, mode: "off" });
  });

  bot.callbackQuery("arpt_monthly", async (ctx) => {
    await setReportSchedule(ctx.chat.id, { mode: "monthly" });
    await ctx.editMessageText("Got it 🌿 I'll send your report on the 1st of every month.");
    await ctx.answerCallbackQuery();
    log("report_schedule_set", { chatId: ctx.chat.id, mode: "monthly" });
  });

  bot.callbackQuery("arpt_quarterly", async (ctx) => {
    await setReportSchedule(ctx.chat.id, { mode: "quarterly" });
    await ctx.editMessageText("Got it 🌿 I'll send your report each January, April, July, and October.");
    await ctx.answerCallbackQuery();
    log("report_schedule_set", { chatId: ctx.chat.id, mode: "quarterly" });
  });

  bot.callbackQuery("arpt_appointment", async (ctx) => {
    await setPendingAction(ctx.chat.id, "set_appointment_date");
    await ctx.editMessageText(
      "When's your next GP appointment? Send me the date — e.g. *15 June* or *2026-06-15*.",
      { parse_mode: "Markdown" },
    );
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery("edit_name", async (ctx) => {
    await setPendingAction(ctx.chat.id, "edit_name");
    await ctx.editMessageText("Send me your new name.");
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery("edit_location", async (ctx) => {
    await setPendingAction(ctx.chat.id, "edit_location");
    await ctx.editMessageText(
      "Which neighbourhood are you in? (e.g. Tampines, Clementi, Pasir Ris)",
    );
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery("edit_interests", async (ctx) => {
    await setPendingAction(ctx.chat.id, "edit_interests");
    await ctx.editMessageText(
      "Send a comma-separated list of activities you're into — e.g. Walking, Yoga, Cycling.",
    );
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery("profile_done", async (ctx) => {
    await clearPendingAction(ctx.chat.id);
    await ctx.editMessageText("All saved 🌿");
    await ctx.answerCallbackQuery();
  });

  // Pivot accept/decline button taps. (Plan 017)
  bot.callbackQuery("pivot_accept", async (ctx) => {
    const chatId = ctx.chat.id;
    const profile = await readUserProfile(chatId);
    const arm = profile.ablationArm || assignArm(chatId);
    const state = await readState(chatId);
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    await ctx.answerCallbackQuery();
    await handlePivotAccepted(ctx, chatId, arm, state);
  });

  bot.callbackQuery("pivot_decline", async (ctx) => {
    const chatId = ctx.chat.id;
    await clearPendingAction(chatId);
    await clearPendingPivot(chatId);
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    await ctx.answerCallbackQuery();
    await ctx.reply("No worries 🌿 Let's find something that fits better.");
    // Trigger a fresh Stage 1 by treating this as a new message.
    await processUserText(ctx, chatId, "Let's try something else", llm, model, scoutModel, safetyModel, toolMode, features);
  });

  // Confidence-ruler button taps (behavioural-science refinement).
  // Low → 3, Mid → 6, High → 9. Score < 6 routes into the pivot machinery
  // via handleConfidenceResponse.
  bot.callbackQuery(/^conf_(low|mid|high)$/, async (ctx) => {
    const score = { low: 3, mid: 6, high: 9 }[ctx.match[1]];
    const chatId = ctx.chat.id;
    const profile = await readUserProfile(chatId);
    const arm = profile.ablationArm || assignArm(chatId);
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    await ctx.answerCallbackQuery();
    await handleConfidenceResponse(ctx, chatId, score, arm);
  });

  bot.on("message:text", async (ctx) => {
    await processUserText(ctx, ctx.chat.id, ctx.message.text, llm, model, scoutModel, safetyModel, toolMode, features);
  });

  // Inline-keyboard quick-reply taps. (Plan 013 / DT16)
  bot.callbackQuery(/^pick:(\d+):(\d+)$/, async (ctx) => {
    const turn = parseInt(ctx.match[1], 10);
    const index = parseInt(ctx.match[2], 10);
    const chatId = ctx.chat.id;
    const choice = await consumePendingChoice(chatId, turn, index);
    if (!choice) {
      await ctx.answerCallbackQuery({ text: "That choice has expired.", show_alert: false });
      return;
    }
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    await ctx.answerCallbackQuery();
    await ctx.reply(`✓ ${choice}`);
    await processUserText(ctx, chatId, choice, llm, model, scoutModel, safetyModel, toolMode, features);
  });

  bot.catch((err) => console.error("Bot error:", err));
}
