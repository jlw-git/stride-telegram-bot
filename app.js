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
  appendSafetySample,
  incrementL3Counter,
  resetL3Counter,
  readRecentUserTurns,
} from "./chatStore.js";
import { buildSystemPrompt } from "./prompts.js";
import { buildIcs, nextOccurrence, resolveDurationMinutes } from "./weekCard.js";
import { sgtDateStamp } from "./singaporeTime.js";
import { formatPlan, planCaption, goalToken, confidenceKeyboard, planKeyboard, escapeHtml, formatCalendarHelp, calendarHelpKeyboard } from "./planPresentation.js";
import { COACH_TOOLS } from "./coachTools.js";
import { triggers as crisisTriggers, CRISIS_RESPONSE, medicalEmergency, MEDICAL_RESPONSE } from "./crisisFilter.js";
import { classify, safetyResponse, SAFETY_FALLBACK_COPY, classifyCheckin, classifyTrajectory } from "./safetyClassifier.js";
import { buildReport } from "./report.js";
import { maybeReportNarrative } from "./reportNarrative.js";
import { isGroupRequest, resolveGroupRequest } from "./groupDiscovery.js";
import { findEvents } from "./eventScout.js";
import { runCoachingTurn, coachingFailureMetadata } from "./coachCompletion.js";
import { coachingRecoveryReply, timePressureReply } from "./coachFallback.js";
import { invalidateOptionalWork, scheduleEventSuggestion, withOptionalChatWork } from "./optionalWork.js";
import { canTryFastText, coachingRequestOptions } from "./coachConfig.js";
import { extractPlanFields, isPlanAcceptance, isPlanRefusal, makePendingPlan,
  missingPlanFields, pendingPlanExpired, planQuestion, proposalFromReply } from "./pendingPlan.js";
import { recordTiming, replyFeedback, timeStage, traceId, withReplyTiming } from "./replyTiming.js";

// Structured event logger — matches scheduler.js pattern for Cloudflare Logs.
function log(event, data = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));
}

function startChatActionLoop(ctx, action = "typing", intervalMs = 4_000) {
  let stopped = false;
  let inFlight = false;
  const send = () => {
    if (stopped || inFlight) return;
    inFlight = true;
    // Invoke before model work, but a cosmetic Telegram request must never
    // gate the response. Catch synchronous mocks/transports as well as rejects.
    try {
      Promise.resolve(ctx.replyWithChatAction(action)).catch(() => {
        log("chat_action_error", { action });
      }).finally(() => { inFlight = false; });
    } catch {
      inFlight = false;
      log("chat_action_error", { action });
    }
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
const NO_RE  = /\b(no|nope|didn't|couldn't|haven't|forgot|missed|skipped|not today|not yet|not done|not finished|wasn't able|didn't make it)\b/i;

function detectCompletion(text) {
  const normalized = String(text).replace(/\bno (?:problem|worries|trouble)\b/gi, "");
  if (/\b(?:did|have|could)\s+not\b/i.test(normalized)) {
    return /\b(?:did|have|could)\s+not\s+(?:do|finish|complete|go|walk|run|make)\b/i.test(normalized) ? false : null;
  }
  const no = NO_RE.test(normalized);
  const yes = YES_RE.test(normalized);
  // Mixed signals deserve interpretation, not whichever regex ran first.
  if (yes && no) return null;
  if (no) return false;
  if (yes) return true;
  return null; // ambiguous — fall through to LLM
}

function explicitlyCompletedGoal(text, goal) {
  const value = String(text).trim().toLowerCase().replace(/[.!🌿]+$/u, "").trim();
  if (/^(?:done|completed|finished|i (?:did|completed|finished) it)$/.test(value)) return true;
  const match = value.match(/^i (?:did|completed|finished) (?:my|the) (.+)$/);
  if (!match) return false;
  if (/^(?:planned )?(?:activity|session)$/.test(match[1])) return true;
  // Do not confuse finishing work/dinner with doing the saved activity.
  const types = [/\bwalk(?:ing)?\b/, /\b(?:run|running|jog|jogging)\b/, /\byoga\b/,
    /\bswim(?:ming)?\b/, /\b(?:cycle|cycling|ride)\b/, /\bgym\b/, /\bstretch(?:ing)?\b/];
  return types.some(type => type.test(String(goal?.activity).toLowerCase()) && type.test(match[1])) &&
    !/\b(?:work|dinner|email|meeting|report|tomorrow|will)\b/.test(match[1]);
}

// --- In-conversation friction detection (Plan 017) ---------------------------

const FRICTION_RE = /\b(not sure|too much|too tired|too busy|don't think i can|might be hard|probably can't|maybe too|not confident|struggling|feels like a lot)\b/i;

// --- Pivot logic (Plan 017) --------------------------------------------------

// Strip a leading duration prefix from an activity label.
// "30-min evening run" → "evening run", "15 min yoga" → "yoga"
function simplifyActivity(activity) {
  return String(activity || "")
    .replace(/^\d+[\s-]*(min|minute|hour)[s]?[\s-]*/i, "")
    .trim() || String(activity || "");
}

function computePivot(goal) {
  // Legacy plans with unknown duration get an explicitly offered tiny activity,
  // not an invented 30-minute original. Decimal durations use the same parser
  // as calendar delivery.
  const mins = resolveDurationMinutes(goal) ?? 1;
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
    suggestedAlternative: mins > 1 ? `${Math.max(1, Math.floor(mins / 2))}-min ${simplifyActivity(goal.activity)}` : "1-min gentle movement at home",
    altDuration: `${Math.max(1, Math.floor(mins / 2))} minutes`,
    altType: mins > 1 ? "half_duration" : "home",
    rationale: "A smaller start may fit your day more easily 🌿",
  };
}

function pivotKeyboard(goal) {
  const token = goalToken(goal);
  return new InlineKeyboard()
    .text("Yes, let's do that", `pivot:${token}:accept`).row()
    .text("Keep my plan", `pivot:${token}:decline`);
}

const PIVOT_ACCEPT_RE = /\b(yes|yep|yeah|sure|ok|okay|let's|lets|sounds good|that works|great)\b/i;
const PIVOT_DECLINE_RE = /\b(no|nope|something else|different|rather|instead|maybe not)\b/i;

function detectPivotAccept(text) {
  const t = String(text).replace(/[’‘]/g, "'");
  // Remove negated positive phrases before looking for affirmative consent.
  const remaining = t.replace(/\bnot\s+(?:okay|ok|sure|great|good)\b/gi, "");
  const negative = PIVOT_DECLINE_RE.test(t) || /\b(?:not|keep my plan|don't|do not|can't|cannot|won't)\b/i.test(t);
  const positive = PIVOT_ACCEPT_RE.test(remaining);
  if (negative && positive) return null;
  if (negative) return false;
  if (positive) return true;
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
  const t = (text || "").trim().toLowerCase().replace(/[’‘]/g, "'")
    .replace(/\b(?:no doubt|not worried|no problem)\b/g, "certain");
  if (/^(10|[1-9])$/.test(t)) return parseInt(t, 10);
  if (t === "make it easier") return 3;
  if (t === "mostly doable") return 6;
  if (t === "feels doable") return 9;
  const negative = /\b(not so sure|not sure|unsure|low|maybe not|doubt|iffy|no|nope|not|can't|cannot|don't|shorter|easier|too much)\b/.test(t);
  const unnegated = t.replace(/\b(?:definitely|absolutely|certainly)\s+not\b|\bnot\s+(?:so\s+)?(?:feeling good|pretty sure|sure|confident|certain|doable|likely|good)\b/g, "");
  if (negative) {
    if (/\b(?:yes|yep|yeah|feeling good|definitely|absolutely|for sure|certain|pretty sure|feels doable|manageable)\b/.test(unnegated)) return null;
    return 3;
  }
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

const START_MESSAGE =
  "One small plan. A little more movement. 🌿\n\n" +
  "I'm Stride. We'll find an activity that fits your week, choose a time, and make it easier if plans change.\n\n" +
  "Start below, or tell me what's on your mind. Your saved plan is always at /plan. Use /help for more options.";

const START_MENU = (hasPlan = false) => {
  const kb = new InlineKeyboard();
  if (hasPlan) kb.text("View my plan", "plan_view").row();
  return kb.text("Plan my week", "plan_start");
};

async function presentDetail(ctx, text, options, edit = false) {
  const opts = { ...options, link_preview_options: { is_disabled: true } };
  if (edit) {
    try {
      if (ctx.callbackQuery?.message?.caption !== undefined) {
        const { link_preview_options, ...captionOptions } = opts;
        await ctx.editMessageCaption({ caption: text, ...captionOptions });
      } else {
        await ctx.editMessageText(text, opts);
      }
      return;
    } catch (err) {
      if (err?.error_code === 400 && /message is not modified/i.test(err.description ?? "")) return;
      log("detail_edit_failed", { chatId: ctx.chat.id });
    }
  }
  await ctx.reply(text, opts);
}

async function showCalendarHelp(ctx, chatId, { edit = false } = {}) {
  const { current_goal: goal } = await readState(chatId);
  await presentDetail(ctx, formatCalendarHelp(goal), {
    parse_mode: "HTML", reply_markup: calendarHelpKeyboard(goal),
  }, edit);
}

async function showCurrentPlan(ctx, chatId, { edit = false } = {}) {
  const state = await readState(chatId);
  const goal = state.current_goal;
  if (!goal) {
    await ctx.reply("Your next step starts here 🌿\n\nNo plan saved yet. Let's find one small activity that fits your week.", {
      reply_markup: START_MENU(),
    });
    return;
  }
  await presentDetail(ctx, formatPlan(goal, { status: goal.completed ? "Completed · your last step" : "Saved in Stride" }) +
    (["failed", "pending"].includes(goal.calendar_delivery) && !goal.completed ? "\n\nCalendar not delivered. Retry below." : ""), {
    parse_mode: "HTML",
    reply_markup: planKeyboard(goal),
  }, edit);
}

// Split long tokens too, without splitting an HTML entity or Unicode code point.
async function replyWithPlanOverflow(ctx, text) {
  let chunk = [];
  const flush = async () => {
    if (chunk.length) await ctx.reply(chunk.join(" "), { parse_mode: "HTML" });
    chunk = [];
  };
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (word.length > 3500) {
      await flush();
      let part = "";
      for (const atom of word.match(/&(?:amp|lt|gt|quot|#39);|[\s\S]/gu) || []) {
        if (part.length + atom.length > 3500) {
          await ctx.reply(part, { parse_mode: "HTML" });
          part = "";
        }
        part += atom;
      }
      if (part) chunk.push(part);
      continue;
    }
    if (chunk.length >= 75 || chunk.join(" ").length + 1 + word.length > 3500) await flush();
    chunk.push(word);
  }
  await flush();
}

async function recordGoalCompleted(ctx, chatId, goal, arm, userText, source) {
  if (goal.completed) return;
  await updateLedgerCompletion(chatId, goal.scheduled_date, true);
  const fresh = await readState(chatId);
  fresh.current_goal.completed = true;
  fresh.pending_action = null;
  fresh.pending_pivot = null;
  fresh.pending_choices = [];
  await writeState(chatId, fresh);
  const reply = "You made time for a little movement 🌿 How did it feel?";
  await appendExchange(chatId, userText, reply);
  await ctx.reply(reply);
  log("goal_completed", { chatId, activity: goal.activity, date: goal.scheduled_date, arm, source });
}

// Delivery can be retried without creating another goal, ledger entry or date.
// Called under the chat lock. A retry does not interrupt a profile/edit flow.
async function deliverSavedCalendar(ctx, chatId, goal, { requested = false } = {}) {
  const state = await readState(chatId);
  const askFit = !requested && (!state.pending_action || state.pending_action === "await_confidence");
  try {
    const ics = buildIcs(goal, { start: new Date(goal.scheduled_iso) });
    if (!ics) throw new Error("Invalid saved calendar details");
    const { caption, overflowText } = planCaption(goal, goal.calendar_preface || "", { askFit });
    if (overflowText) await replyWithPlanOverflow(ctx, overflowText);
    await ctx.replyWithDocument(new InputFile(ics, `${slugifyActivity(goal.activity)}-${goal.scheduled_date}.ics`), {
      caption, parse_mode: "HTML",
      ...(askFit ? { reply_markup: confidenceKeyboard(goal) } : {}),
    });
  } catch (err) {
    if (requested) {
      await ctx.reply("I couldn't send the calendar file. Try /calendar again when you're ready. Your saved plan is still at /plan.");
      return false;
    }
    const fresh = await readState(chatId);
    fresh.current_goal.calendar_delivery = "failed";
    await writeState(chatId, fresh);
    log("calendar_delivery_failed", { chatId, message: err?.message || String(err) });
    await ctx.reply("Your plan is saved, but I couldn't deliver its calendar file. Retry below or open /plan. Your activity hasn't been duplicated.", {
      reply_markup: planKeyboard(fresh.current_goal),
    });
    return false;
  }
  if (requested) {
    if (["failed", "pending"].includes(goal.calendar_delivery)) {
      const delivered = await readState(chatId);
      if (goalToken(delivered.current_goal) !== goalToken(goal)) return true;
      delivered.current_goal.calendar_delivery = "sent";
      delete delivered.current_goal.calendar_preface;
      await writeState(chatId, delivered);
    }
    return true;
  }
  const fresh = await readState(chatId);
  fresh.current_goal.calendar_delivery = "sent";
  delete fresh.current_goal.calendar_preface;
  if (askFit) fresh.pending_action = "await_confidence";
  await writeState(chatId, fresh);
  log("calendar_delivered", { chatId, askFit });
  return true;
}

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
    // Deliver an immediately actionable activity menu after onboarding instead
    // of inserting a separate capacity question. It removes one compulsory turn
    // before the Week Card while retaining a low-friction default option.
    const labels = capacityActivityOptions(profile, "some");
    const reply = `${ack}\n\nHere are a few easy ways to move this week. Or tell me something else that works for you.`;
    await clearPendingAction(chatId);
    await replyWithChoices(ctx, chatId, reply, labels);
    await appendExchange(
      chatId,
      userText,
      [
        `ONBOARD_MOTIVATION: ${motivation}`,
        `ONBOARD_COMPLETE: ${JSON.stringify(onboard)}`,
        "",
        buttonMemoryText(reply, labels),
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
  // Preserve the old capacity response only for chats already waiting on it
  // during a deploy; do not intercept ordinary messages that happen to say
  // "packed" now that capacity is inferred rather than asked separately.
  if (state.pending_action !== AWAIT_CAPACITY) return false;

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
// Core message-processing pipeline. Called by both bot.on("message:text")
// (typed input) and the pick:* callback handler (button taps). (Plan 013)
export async function processUserText(ctx, chatId, userText, llm, model, scoutModel, safetyModel, toolMode, features = {}) {
  return withReplyTiming(ctx, () => withTimedChatLock(ctx, chatId, () =>
    processUserTextInner(ctx, chatId, userText, llm, model, scoutModel, safetyModel, toolMode, features),
  ));
}

async function processUserTextInner(ctx, chatId, userText, llm, model, scoutModel, safetyModel, toolMode, features = {}) {
  const stopTyping = startChatActionLoop(ctx);
  try {
    return await processUserTextCore(ctx, chatId, userText, llm, model, scoutModel, safetyModel, toolMode, features);
  } finally {
    stopTyping();
  }
}

async function withTimedChatLock(ctx, chatId, work) {
  const queued = Date.now();
  return withOptionalChatWork(ctx, chatId, () => {
    recordTiming(ctx, "queue_wait", Math.max(0, Date.now() - queued));
    return timeStage(ctx, "chat_locked", work);
  });
}

async function processUserTextCore(ctx, chatId, userText, llm, model, scoutModel, safetyModel, toolMode, features = {}) {
  await timeStage(ctx, "storage_prepare", async () => {
    await ensureChat(chatId);
    await rolloverIfNewDay(chatId);
  });
  // Acute routing precedes profile writes, pending flows and every model call.
  // Keep the verified filter patterns and response copy unchanged (DT38).
  const crisis = crisisTriggers(userText);
  const emergency = !crisis && medicalEmergency(userText);
  if (crisis || emergency) {
    await pauseAfterSafetyHandoff(chatId);
    await touchUserMessage(chatId);
    const copy = crisis ? CRISIS_RESPONSE : MEDICAL_RESPONSE;
    await ctx.reply(copy, emergency ? { parse_mode: "Markdown" } : undefined);
    await appendExchange(chatId, userText, `[${crisis ? "CRISIS" : "MEDICAL"}_FILTER_TRIGGERED]\n${copy}`);
    if (emergency) {
      log("safety_medical_filter", { chatId });
      await appendSafetySample(chatId, {
        ts: new Date().toISOString(), chatId: String(chatId), category: 4, level: "L3",
        text: userText.slice(0, 200), model: "regex_medical", source: "medical_filter",
      });
    }
    return;
  }
  // Update last-active stamp BEFORE the LLM call so the weekly-nudge
  // scheduler treats engagement as engagement even if the model fails. (Plan 009)
  await touchUserMessage(chatId);

  // Backfill ablation arm for users onboarded before Plan 019.
  // Reads profile once and reuses it throughout this function.
  let profile = await readUserProfile(chatId);
  const groupRequest = isGroupRequest(userText);
  if (!groupRequest && !profile.ablationArm) {
    const arm = assignArm(chatId);
    await writeAblationArm(chatId, arm);
    profile = await readUserProfile(chatId);
  }
  const arm = profile.ablationArm;

  const state = await readState(chatId);
  if (!groupRequest && state.pending_choices?.length) {
    await clearPendingChoices(chatId);
    // The persisted turn already contains the labels. Keep this local snapshot
    // available until the response is resolved; a typed choice is still context.
  }

  // Only explicit self-report counts here; a generic "yes" still belongs to
  // the active question. Profile/appointment edits retain ordinary text input.
  if (!groupRequest && [null, "await_confidence", "await_pivot_reason"].includes(state.pending_action) &&
      explicitlyCompletedGoal(userText, state.current_goal) &&
      detectCompletion(userText) === true && state.current_goal) {
    if (state.current_goal.completed) {
      await ctx.reply("Already recorded 🌿 You can see your plan at /plan.");
    } else if (Date.parse(state.current_goal.scheduled_iso) <= Date.now()) {
      await recordGoalCompleted(ctx, chatId, state.current_goal, arm, userText, "explicit_text");
    } else {
      await ctx.reply("Your saved activity is still ahead. If you did it earlier, change its time at /plan first so the record stays accurate.");
    }
    return;
  }

  // pending_action dispatch — handles profile edits and multi-turn flows.
  // Each case either returns early (no LLM call) or breaks (continues to LLM).
  switch (groupRequest ? null : state.pending_action) {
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
        completed = await timeStage(ctx, "checkin_classify", () => classifyCheckin(userText, llm, safetyModel || model, { traceId: traceId(ctx) }));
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
          if (freshState.current_goal) freshState.current_goal.completed = true;
          freshState.pending_action = null;
          await writeState(chatId, freshState);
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
          goal_token: goalToken(goal),
          originalGoal: goal.activity,
          originalDuration: goal.duration,
          ...pivot,
        });
        await setPendingAction(chatId, "await_pivot_accept");
        const pivotMsg =
          `How about this instead: <b>${escapeHtml(pivot.suggestedAlternative)}</b> — same idea, easier to fit in.\n\n` +
          `<i>Why: ${escapeHtml(pivot.rationale)}</i>`;
        await ctx.reply(pivotMsg, { parse_mode: "HTML", reply_markup: pivotKeyboard(goal) });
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
        await invalidatePendingPlan(chatId);
        const reply = "Your original plan is still saved 🌿 You can adjust it at /plan, or tell me if you'd prefer something different.";
        await appendExchange(chatId, userText, reply);
        await ctx.reply(reply);
        return;
      }
      await ctx.reply("Would you like the smaller option, or keep your plan?", { reply_markup: pivotKeyboard(state.current_goal) });
      return;
    }

    case "await_confidence": {
      // Text reply to the post-card confidence ruler. Button taps are
      // handled by the conf_* callbackQuery handlers below.
      const score = parseConfidence(userText);
      if (score !== null) {
        await handleConfidenceResponse(ctx, chatId, score, arm);
        return;
      }
      if (/\b(yes|no|sure|good|doable|confident|definitely|maybe|certain|easier)\b/i.test(userText)) {
        await ctx.reply("Does the plan feel doable, or would you like to make it easier?", { reply_markup: confidenceKeyboard(state.current_goal) });
        return;
      }
      // Unparseable — clear gracefully so the user isn't trapped, then
      // let the LLM handle whatever they said.
      await clearPendingAction(chatId);
      log("confidence_skipped", { chatId, arm });
      break;
    }

    case "await_pivot_schedule":
    case "await_plan_time": {
      if (/^(cancel|never mind|nevermind|keep it|keep my plan|stop)[.!\s]*$/i.test(userText.trim())) {
        await clearPendingAction(chatId);
        await clearPendingPivot(chatId);
        await invalidatePendingPlan(chatId);
        const reply = "Your original plan is still saved. You can find it at /plan 🌿";
        await appendExchange(chatId, userText, reply);
        await ctx.reply(reply);
        return;
      }
      // The persisted goal and edit intent are injected by prompts.js. Keep
      // this intent until a valid replacement card is produced, including when
      // a user provides only a day and needs one more clarification.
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

  // Recognize only open-ended time-pressure help. Delay delivery until all
  // applicable safety checks below have completed. No new plan is inferred.
  const busyReply = timePressureReply(userText, profile, state);

  // In-conversation friction detection (no pending_action required).
  // Sets pending_action but continues to LLM — SOUL.md handles the language.
  const explicitPlanning = extractPlanFields(userText, profile);
  if (!groupRequest && !busyReply && !(explicitPlanning?.activity && (explicitPlanning.day || explicitPlanning.time)) && !state.pending_action && FRICTION_RE.test(userText)) {
    await setPendingAction(chatId, "await_pivot_reason");
  }

  // GP appointment / report intent — send PDF inline then fall through to LLM.
  // Only fires when no pending_action is active (not mid-pivot, mid-edit, etc.).
  if (!groupRequest && !state.pending_action && GP_REPORT_RE.test(userText)) {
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

  // Layer 2: LLM safety classifier — catches signals Layer 1 misses. (Plan 023)
  // ⚠️  Taxonomy requires clinician review before external pilot (PRD §5.7).
  // Uses SAFETY_MODEL when configured (Plan 030), otherwise falls back to the
  // coaching model. Non-L0 verdicts are written to safety_samples.jsonl for
  // clinician review.
  const safetyModelInUse = safetyModel || model;
  const { category, level } = await timeStage(ctx, "safety_classify", () => classify(userText, llm, safetyModelInUse, { traceId: traceId(ctx) }));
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
    if (level === "L2" || level === "L3") await pauseAfterSafetyHandoff(chatId);
    else if (groupRequest && state.pending_choices?.length) await clearPendingChoices(chatId);
    await ctx.reply(copy, { parse_mode: "Markdown" });
    await appendExchange(chatId, userText, `[SAFETY_L${level.slice(1)}_CAT${category}]\n${copy}`);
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
  if (!groupRequest && await maybeHandleOnboardingDeterministically(ctx, chatId, userText, profile)) {
    return;
  }
  const stateAfterOnboarding = await readState(chatId);
  if (!groupRequest && await maybeHandleCapacityDeterministically(ctx, chatId, userText, profile, stateAfterOnboarding)) {
    return;
  }

  // Layer 3: trajectory classifier (Plan 032). Scans the last L3_WINDOW user
  // turns for emergent patterns Layer 2 can't see on a single message. Runs
  // every L3_INTERVAL L0 turns; skipped while a multi-turn flow is pending
  // so it doesn't preempt pivot/edit/checkin. Fail-open via classifyTrajectory.
  await incrementL3Counter(chatId);
  const l3State = await readState(chatId);
  if ((groupRequest || !l3State.pending_action) && (l3State.l3_turn_count || 0) >= L3_INTERVAL) {
    const recent = await readRecentUserTurns(chatId, L3_WINDOW);
    if (recent.length >= L3_MIN_TURNS) {
      await resetL3Counter(chatId);
      const { category: l3Cat, level: l3Level } = await timeStage(ctx, "trajectory_classify", () => classifyTrajectory(
        recent,
        llm,
        safetyModelInUse,
        { traceId: traceId(ctx) },
      ));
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
        if (l3Level === "L2" || l3Level === "L3") await pauseAfterSafetyHandoff(chatId);
        else if (groupRequest && state.pending_choices?.length) await clearPendingChoices(chatId);
        await ctx.reply(l3Copy, { parse_mode: "Markdown" });
        await appendExchange(
          chatId,
          userText,
          `[SAFETY_L3_TRAJ_L${l3Level.slice(1)}_CAT${l3Cat}]\n${l3Copy}`,
        );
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

  if (groupRequest) {
    const latest = await readState(chatId);
    if (latest.coaching_paused) {
      await ctx.reply("Coaching is paused. Take the time you need. When you're ready to plan again, use /start.");
      return;
    }
    const request = resolveGroupRequest(userText, profile, latest.current_goal);
    if (request.clarification) {
      await ctx.reply(request.clarification, { link_preview_options: { is_disabled: true } });
      await appendExchange(chatId, userText, request.clarification);
      return;
    }
    // Work is awaited outside the chat lock, then checked against the snapshot
    // before delivery. A newer answer or safety event makes its result stale.
    scheduleEventSuggestion(ctx, chatId, latest, async () => {
      const stopTyping = startChatActionLoop(ctx);
      try {
        return await timeStage(ctx, "event_discovery", () => findEvents(request.activity, request.location, llm, scoutModel, {
          time: request.time, ttmStage: profile.ttmStage, verifyUrls: true,
        }));
      } finally { stopTyping(); }
    }, async (deliveredText) => {
      await appendExchange(chatId, userText, deliveredText);
      log("requested_group_delivered", { chatId });
    });
    return;
  }

  if (await handlePendingPlan(ctx, chatId, userText, profile, arm)) return;

  if (busyReply) {
    await appendExchange(chatId, userText, busyReply);
    const opts = state.current_goal ? { reply_markup: planKeyboard(state.current_goal) } : undefined;
    await ctx.reply(busyReply, opts);
    recordTiming(ctx, "coaching_fast_path", 0, { kind: "time_pressure" });
    return;
  }

  let assistantText = "";
  let coachResponse = null;
  try {
    const system = await timeStage(ctx, "prompt_prepare", () => buildSystemPrompt(chatId, { toolMode, userText, retrieval: features.retrieval }));
    const params = {
      model,
      // 4096 leaves headroom for reasoning models that consume tokens "thinking"
      // before emitting visible content. (Plan 006/007)
      max_tokens: 4096,
      ...coachingRequestOptions(features.coaching),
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
    coachResponse = await runCoachingTurn(llm, params, {
      traceId: traceId(ctx),
      fastText: Boolean(features.coaching?.fastText && canTryFastText(userText, state)),
      onAttempt: (label, work) => timeStage(ctx, label, work, { prompt_chars: system.length }),
    });
    assistantText = coachResponse.text;
  } catch (err) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), event: "coaching_recovery",
      trace_id: traceId(ctx), ...coachingFailureMetadata(err) }));
    const reply = coachingRecoveryReply(await readState(chatId));
    // Save before acknowledging retention. Every distinct failed turn gets a
    // continuation; webhook deduplication still suppresses transport redelivery.
    // Never parse or apply markers/tools from an unusable provider completion.
    await appendExchange(chatId, userText, reply);
    const failed = await readState(chatId);
    if (!/^continue[.!\s]*$/i.test(userText)) failed.pending_recovery = { text: userText, at: new Date().toISOString() };
    await writeState(chatId, failed);
    await ctx.reply(reply);
    return;
  }

  // Tool calls (Plan 036) map to the SAME shape marker extraction produces, so
  // every downstream persistence/rendering branch below is identical for both
  // paths. If tool mode is on but the model emitted markers in text anyway,
  // fall through to marker parsing — belt and suspenders during rollout.
  const { card, onboard, onboardName, onboardLocation, onboardMotivation, buttons, ttmStage, cleaned } =
    coachResponse.extracted;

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

  if (!card) {
    // Persist the same choice labels the user sees in both marker/tool modes.
    await appendExchange(chatId, userText, buttonMemoryText(cleaned, buttons));
    const pending = proposalFromReply(cleaned, profile, new Date(), extractPlanFields(userText, profile));
    const fresh = await readState(chatId);
    const previous = JSON.stringify(fresh);
    fresh.pending_proposal = pending;
    fresh.pending_recovery = null;
    fresh.last_confirmed_proposal = null;
    fresh.pending_plan_blocked = pending ? false : fresh.pending_plan_blocked || /\?/.test(cleaned) && /\b(?:save|which|choose)\b/i.test(cleaned);
    if (JSON.stringify(fresh) !== previous) await writeState(chatId, fresh);
  }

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
    await ctx.reply(cleaned, opts).catch(async (err) => {
      // Plain text repairs Telegram formatting rejection. Rate limits,
      // transport errors and server failures must not cause a blind resend.
      if (err?.error_code !== 400 || !/can't parse entities/i.test(err.description ?? "")) throw err;
      const plain = { ...opts };
      delete plain.parse_mode;
      await ctx.reply(cleaned, plain);
    });
  }

  if (card) await savePlanCard(ctx, chatId, userText, card, cleaned, assistantText, arm);

}


async function pauseAfterSafetyHandoff(chatId) {
  const state = await readState(chatId);
  state.coaching_paused = true;
  state.pending_choices = [];
  state.pending_action = null;
  state.pending_pivot = null;
  state.pending_proposal = null;
  state.pending_recovery = null;
  state.last_confirmed_proposal = null;
  state.pending_plan_blocked = true;
  await writeState(chatId, state);
}

async function invalidatePendingPlan(chatId) {
  const state = await readState(chatId);
  state.pending_proposal = null;
  state.pending_recovery = null;
  state.last_confirmed_proposal = null;
  state.pending_plan_blocked = true;
  await writeState(chatId, state);
}

async function handlePendingPlan(ctx, chatId, input, profile, arm) {
  const state = await readState(chatId);
  if (state.pending_action || state.coaching_paused) return false;
  const now = new Date();
  const accept = isPlanAcceptance(input);
  const continuing = /^continue[.!\s]*$/i.test(input);
  const tell = async reply => { await appendExchange(chatId, input, reply); await ctx.reply(reply); };
  let pending = state.pending_proposal;
  if (pending && isPlanRefusal(input)) {
    state.pending_proposal = null;
    state.pending_plan_blocked = true;
    state.pending_recovery = null;
    state.last_confirmed_proposal = null;
    await writeState(chatId, state);
    await tell("Okay, I won't save that proposal. We can leave planning here or choose something else. 🌿");
    return true;
  }
  if (pending && pendingPlanExpired(pending, now)) {
    const { day, ...remaining } = pending.card;
    pending = makePendingPlan(remaining, { now });
    state.pending_proposal = pending;
    await writeState(chatId, state);
    if (accept || continuing) {
      await tell(`That proposed time has passed. ${planQuestion(pending, now)}`);
      return true;
    }
  }
  if (accept && pending) {
    if (pending.status !== "offered" || missingPlanFields(pending, now).length) {
      await tell(planQuestion(pending, now));
      return true;
    }
    const card = { ...pending.card, day: sgtDateStamp(new Date(pending.scheduled_iso)) };
    await savePlanCard(ctx, chatId, input, card, "Here's the plan you chose 🌿", "Here's the plan you chose 🌿", arm, pending.scheduled_iso);
    return true;
  }
  if (accept && state.last_confirmed_proposal?.goal_token === goalToken(state.current_goal) && state.current_goal) {
    await tell("That plan is already saved 🌿 You can see it at /plan.");
    return true;
  }
  if (accept && state.pending_plan_blocked) {
    await tell("Which activity, day and time would you like to choose? 🌿");
    return true;
  }
  if (continuing && pending) {
    await tell(planQuestion(pending, now));
    return true;
  }
  if (continuing && state.pending_plan_blocked) {
    await tell("That earlier proposal is no longer active. What would you like to do next? 🌿");
    return true;
  }
  const recovered = continuing && state.pending_recovery && now.getTime() - Date.parse(state.pending_recovery.at) < 24 * 60 * 60 * 1000;
  const text = recovered ? state.pending_recovery.text : input;
  const fields = extractPlanFields(text, profile, { partial: Boolean(pending) });
  // A day/time fragment only advances an existing proposal. Generic requests,
  // alternatives, or questions about exercises retain contextual handling.
  if (fields && (pending || fields.activity && (fields.time || fields.day) && !/\?/.test(text))) {
    const previous = pending && fields.day ? { ...pending, reference_at: now.toISOString() } : pending;
    const draft = makePendingPlan(fields, { now, previous,
      commitRequested: !pending && /^(?:please\s+)?(?:plan|save|schedule|book|confirm)\b/i.test(text.trim()) });
    if (/\?/.test(text)) draft.commit_requested = false;
    if (!missingPlanFields(draft, now).length) draft.status = "offered";
    state.pending_proposal = draft;
    state.pending_recovery = null;
    state.pending_plan_blocked = false;
    state.last_confirmed_proposal = null;
    await writeState(chatId, state);
    if (draft.status === "offered" && draft.commit_requested) {
      await savePlanCard(ctx, chatId, input, draft.card, "Here's your updated plan 🌿", "Here's your updated plan 🌿", arm, draft.scheduled_iso);
    } else await tell(planQuestion(draft, now));
    recordTiming(ctx, "planning_direct", 0, { status: draft.status });
    return true;
  }
  if (!continuing && (pending || state.last_confirmed_proposal)) {
    state.pending_plan_blocked = Boolean(pending);
    state.pending_proposal = null;
    state.last_confirmed_proposal = null;
    await writeState(chatId, state);
  }
  return false;
}

async function savePlanCard(ctx, chatId, userText, card, cleaned, assistantText, arm, scheduledOverride = null) {
  if (scheduledOverride) card = { ...card, day: sgtDateStamp(new Date(scheduledOverride)) };
  const pending = makePendingPlan(card, { status: "collecting", commitRequested: true });
  const scheduled = scheduledOverride ? new Date(scheduledOverride) : pending.scheduled_iso ? new Date(pending.scheduled_iso) : null;
  if (scheduledOverride && scheduled?.getTime() > Date.now()) {
    // An accepted relative proposal keeps the date resolved when it was offered.
    pending.scheduled_iso = scheduled.toISOString();
    pending.card.day = sgtDateStamp(scheduled);
  }
  const missing = missingPlanFields(pending);
  if (missing.length || !scheduled || scheduled.getTime() <= Date.now()) {
    const fresh = await readState(chatId);
    fresh.pending_proposal = pending;
    fresh.pending_plan_blocked = false;
    await writeState(chatId, fresh);
    const reply = planQuestion(pending);
    await appendExchange(chatId, userText, reply);
    await ctx.reply(reply);
    log("plan_fields_unresolved", { chatId, fields: missing });
    return;
  }
  const minutes = resolveDurationMinutes(card);
  if (minutes == null) throw new Error("Validated proposal has no duration");
  card.duration = `${minutes} minutes`;
  if (!buildIcs(card, { start: scheduled })) {
    const reply = "I couldn't read the activity or place. What should I use?";
    await appendExchange(chatId, userText, reply);
    await ctx.reply(reply);
    return;
  }
  const scheduledDate = sgtDateStamp(scheduled);
  await appendExchange(chatId, userText, assistantText);
  {
    const previousState = await readState(chatId);
    await setCurrentGoal(chatId, {
      activity: card.activity,
      duration: card.duration,
      location: card.location,
      benefit: card.benefit,
      day: card.day,
      time: card.time,
      scheduled_iso: scheduled.toISOString(),
      scheduled_date: scheduledDate,
      card_sent_at: new Date(Math.max(Date.now(), (Date.parse(previousState.current_goal?.card_sent_at) || 0) + 1)).toISOString(),
      completed: false,
      calendar_delivery: "pending",
      calendar_preface: cleaned,
    });
    await appendLedgerEntry(chatId, {
      date: scheduledDate,
      activity: card.activity,
      duration: card.duration,
      completed: null,
      pivoted: Boolean(previousState.pending_pivot?.accepted),
      arm,
    });
    await clearPendingPivot(chatId);
    await clearPendingAction(chatId);
    await clearPendingChoices(chatId);
    const resumed = await readState(chatId);
    resumed.coaching_paused = false;
    resumed.pending_proposal = null;
    resumed.pending_recovery = null;
    resumed.pending_plan_blocked = false;
    resumed.last_confirmed_proposal = { goal_token: goalToken(resumed.current_goal), at: new Date().toISOString() };
    await writeState(chatId, resumed);
    log("goal_set", { chatId, activity: card.activity, duration: card.duration, day: card.day, time: card.time, arm });
  }

  const goal = (await readState(chatId)).current_goal;
  await deliverSavedCalendar(ctx, chatId, goal);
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
      goal_token: goalToken(goal),
      originalGoal: goal.activity,
      originalDuration: goal.duration,
      ...pivot,
    });
    await setPendingAction(chatId, "await_pivot_accept");
    const pivotMsg =
      `Totally fine 🌿 How about this instead: <b>${escapeHtml(pivot.suggestedAlternative)}</b> — same idea, easier to fit in.\n\n` +
      `<i>Why: ${escapeHtml(pivot.rationale)}</i>`;
    await ctx.reply(pivotMsg, { parse_mode: "HTML", reply_markup: pivotKeyboard(goal) });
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
  const ack = score >= 8
    ? "A plan that fits your week 🌿 You can find it or adjust it anytime at /plan."
    : "Let's keep it manageable 🌿 You can make it easier now or adjust it anytime at /plan.";
  await ctx.reply(ack, { reply_markup: planKeyboard(state.current_goal) });
}

// Shared handler for pivot acceptance (used by both text reply and button tap).
async function handlePivotAccepted(ctx, chatId, arm, state) {
  const freshState = await readState(chatId);
  const pivot = freshState.pending_pivot;
  if (!pivot) {
    await clearPendingAction(chatId);
    return;
  }
  if (pivot.goal_token !== goalToken(freshState.current_goal)) {
    await clearPendingAction(chatId);
    await clearPendingPivot(chatId);
    await ctx.reply("Your plan has changed. Open /plan for the latest details.");
    return;
  }
  // Choosing a substitute is not an outcome or a scheduled commitment. Keep
  // the original until the user confirms a day and time for its replacement.
  await setPendingPivot(chatId, { ...pivot, accepted: true });
  await setPendingAction(chatId, "await_pivot_schedule");
  log("pivot_accepted", { chatId, suggested: pivot.suggestedAlternative, arm });

  const reply = `Let's find a time for ${pivot.suggestedAlternative} 🌿\n\nWhat day and time would fit? Your original plan stays saved until you confirm. You can type ‘cancel’ to keep it.`;
  await appendExchange(chatId, "Yes, I'd like the smaller option.", reply);
  await ctx.reply(reply);
}

// Wire all command, callback, and message handlers onto a freshly-created Bot.
// llm + model are passed in so both local and Workers entrypoints can pick
// their own (different env-var sources, different secret stores).
export function registerHandlers(bot, llm, model, allowList, scoutModel, safetyModel, toolMode, reportNarrativeOn, retrievalOn, coaching = {}) {
  // Per-request feature flags bundled once and threaded into processUserText.
  const features = { reportNarrative: !!reportNarrativeOn, retrieval: !!retrievalOn, coaching };
  const stateCommand = (name, handler) => bot.command(name, ctx => withTimedChatLock(ctx, ctx.chat.id, () => handler(ctx)));
  const stateCallback = (name, handler) => bot.callbackQuery(name, ctx => withTimedChatLock(ctx, ctx.chat.id, () => handler(ctx)));
  bot.use((ctx, next) => {
    if (ctx.chat) invalidateOptionalWork(ctx.chat.id);
    return withReplyTiming(ctx, next);
  });
  bot.use(async (ctx, next) => {
    if (!allowList) return next();
    const id = String(ctx.from?.id ?? "");
    if (!allowList.has(id)) {
      await ctx.reply("Sorry, this bot is in private beta.");
      return;
    }
    return next();
  });

  // Commands normally bypass processUserText. Acute content accompanying a
  // command must still route to support rather than opening or resetting a plan.
  bot.use(async (ctx, next) => {
    const text = ctx.message?.text;
    if (text?.startsWith("/") && (crisisTriggers(text) || medicalEmergency(text))) {
      await processUserText(ctx, ctx.chat.id, text, llm, model, scoutModel, safetyModel, toolMode, features);
      return;
    }
    return next();
  });

  stateCommand("start", async (ctx) => {
    await ensureChat(ctx.chat.id);
    const state = await readState(ctx.chat.id);
    await ctx.reply(START_MESSAGE, { reply_markup: START_MENU(Boolean(state.current_goal)) });
  });

  stateCommand("groups", ctx => processUserTextInner(ctx, ctx.chat.id, ctx.message.text, llm, model, scoutModel, safetyModel, toolMode, features));

  bot.command("help", ctx => ctx.reply("/plan — View your plan\n/groups — Find an activity with company, e.g. /groups walking in Bedok\n/calendar — Get calendar help or the file\n/profile — Update your details\n/start — Plan your week"));

  stateCommand("calendar", async (ctx) => {
    await ensureChat(ctx.chat.id);
    await showCalendarHelp(ctx, ctx.chat.id);
  });

  stateCallback(/^planhelp:([^:]+):(open|close|file)$/, async (ctx) => {
    const [, token, action] = ctx.match;
    const chatId = ctx.chat.id;
    const { current_goal: goal } = await readState(chatId);
    if (!goal || goalToken(goal) !== token) {
      await ctx.answerCallbackQuery({ text: "This plan has changed. Open /plan for the latest.", show_alert: false });
      return;
    }
    await ctx.answerCallbackQuery().catch(() => {});
    if (action === "file") {
      await deliverSavedCalendar(ctx, chatId, goal, { requested: true });
    } else if (action === "close") {
      await showCurrentPlan(ctx, chatId, { edit: true });
    } else {
      await showCalendarHelp(ctx, chatId, { edit: true });
    }
  });

  stateCommand("plan", async (ctx) => {
    await ensureChat(ctx.chat.id);
    await showCurrentPlan(ctx, ctx.chat.id);
  });

  stateCallback("plan_view", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ensureChat(ctx.chat.id);
    await showCurrentPlan(ctx, ctx.chat.id);
  });

  bot.callbackQuery("plan_start", async (ctx) => {
    await ctx.answerCallbackQuery();
    const chatId = ctx.chat.id;
    await withTimedChatLock(ctx, chatId, async () => {
      await ensureChat(chatId);
      const state = await readState(chatId);
      if (state.coaching_paused) {
        state.coaching_paused = false;
        await writeState(chatId, state);
      }
      if (state.current_goal && !state.current_goal.completed && Date.parse(state.current_goal.scheduled_iso) > Date.now()) {
        await showCurrentPlan(ctx, chatId);
        return;
      }
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
      await clearPendingAction(chatId);
      await clearPendingPivot(chatId);
      const profile = await readUserProfile(chatId);
      if (!profile.name || !profile.location || !profile.interests.length || !profile.motivation) {
        // Re-open the missing setup step; a start tap is never profile data.
        const prompt = !profile.name ? "What should I call you?"
          : !profile.location ? "Which neighbourhood in Singapore are you in?"
          : !profile.interests.length ? "What kinds of activities interest you?"
          : "What would you like movement to help with? You can skip this.";
        const labels = !profile.name || !profile.location ? []
          : !profile.interests.length ? ACTIVITY_CHOICES : MOTIVATION_CHOICES;
        if (labels.length) await replyWithChoices(ctx, chatId, prompt, labels);
        else await ctx.reply(prompt);
        await appendExchange(chatId, "[Plan my week]", prompt);
        return;
      }
      await processUserTextInner(ctx, chatId, "I'd like to plan one small activity for this week.", llm, model, scoutModel, safetyModel, toolMode, features);
    });
  });

  bot.callbackQuery(/^plan:([^:]+):(time|easier|done|calendar)$/, async (ctx) => {
    const [, token, action] = ctx.match;
    const chatId = ctx.chat.id;
    await withTimedChatLock(ctx, chatId, async () => {
      const state = await readState(chatId);
      const goal = state.current_goal;
      if (!goal || goalToken(goal) !== token || goal.completed) {
        await ctx.answerCallbackQuery({ text: "This plan has changed. Open /plan for the latest.", show_alert: false });
        return;
      }
      if (action === "calendar") {
        if (goal.calendar_delivery === "sent") {
          await ctx.answerCallbackQuery({ text: "Calendar already sent. Open the file above to import it." });
          return;
        }
        await ctx.answerCallbackQuery();
        await deliverSavedCalendar(ctx, chatId, goal);
        return;
      }
      if (action === "done" && !(Date.parse(goal.scheduled_iso) <= Date.now())) {
        await ctx.answerCallbackQuery({ text: "This activity is still ahead. You can update it at /plan.", show_alert: false });
        return;
      }
      await ctx.answerCallbackQuery();
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
      await touchUserMessage(chatId);
      await clearPendingChoices(chatId);
      const profile = await readUserProfile(chatId);
      const arm = profile.ablationArm || assignArm(chatId);
      if (action === "done") {
        await recordGoalCompleted(ctx, chatId, goal, arm, "I did my planned activity.", "plan_button");
      } else if (action === "easier") {
        await handleConfidenceResponse(ctx, chatId, 3, arm);
      } else {
        await clearPendingPivot(chatId);
        await setPendingAction(chatId, "await_plan_time");
        const reply = "What day and time would fit better? For example, ‘Thursday at 7:30pm’. I'll keep the activity and place.\n\nYour original plan stays saved until the new time is confirmed. Type ‘cancel’ to keep it.";
        await appendExchange(chatId, "Change the time of my saved plan.", reply);
        await ctx.reply(reply);
      }
    });
  });

  stateCommand("reset", async (ctx) => {
    await reset(ctx.chat.id);
    await ctx.reply("All cleared 🌱 Say hi whenever you'd like to start fresh.");
  });

  stateCommand("profile", async (ctx) => {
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

  stateCommand("interests", async (ctx) => {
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
  stateCallback("arpt_off", async (ctx) => {
    await setReportSchedule(ctx.chat.id, { mode: "off" });
    await ctx.editMessageText("Auto-report turned off 🌿 You can still run /report any time.");
    await ctx.answerCallbackQuery();
    log("report_schedule_set", { chatId: ctx.chat.id, mode: "off" });
  });

  stateCallback("arpt_monthly", async (ctx) => {
    await setReportSchedule(ctx.chat.id, { mode: "monthly" });
    await ctx.editMessageText("Got it 🌿 I'll send your report on the 1st of every month.");
    await ctx.answerCallbackQuery();
    log("report_schedule_set", { chatId: ctx.chat.id, mode: "monthly" });
  });

  stateCallback("arpt_quarterly", async (ctx) => {
    await setReportSchedule(ctx.chat.id, { mode: "quarterly" });
    await ctx.editMessageText("Got it 🌿 I'll send your report each January, April, July, and October.");
    await ctx.answerCallbackQuery();
    log("report_schedule_set", { chatId: ctx.chat.id, mode: "quarterly" });
  });

  stateCallback("arpt_appointment", async (ctx) => {
    await setPendingAction(ctx.chat.id, "set_appointment_date");
    await ctx.editMessageText(
      "When's your next GP appointment? Send me the date — e.g. *15 June* or *2026-06-15*.",
      { parse_mode: "Markdown" },
    );
    await ctx.answerCallbackQuery();
  });

  stateCallback("edit_name", async (ctx) => {
    await setPendingAction(ctx.chat.id, "edit_name");
    await ctx.editMessageText("Send me your new name.");
    await ctx.answerCallbackQuery();
  });

  stateCallback("edit_location", async (ctx) => {
    await setPendingAction(ctx.chat.id, "edit_location");
    await ctx.editMessageText(
      "Which neighbourhood are you in? (e.g. Tampines, Clementi, Pasir Ris)",
    );
    await ctx.answerCallbackQuery();
  });

  stateCallback("edit_interests", async (ctx) => {
    await setPendingAction(ctx.chat.id, "edit_interests");
    await ctx.editMessageText(
      "Send a comma-separated list of activities you're into — e.g. Walking, Yoga, Cycling.",
    );
    await ctx.answerCallbackQuery();
  });

  stateCallback("profile_done", async (ctx) => {
    await clearPendingAction(ctx.chat.id);
    await ctx.editMessageText("All saved 🌿");
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^pivot:([^:]+):(accept|decline)$/, async (ctx) => {
    const [, token, action] = ctx.match;
    const chatId = ctx.chat.id;
    await withTimedChatLock(ctx, chatId, async () => {
      const state = await readState(chatId);
      if (!state.current_goal || state.current_goal.completed || goalToken(state.current_goal) !== token || state.pending_pivot?.goal_token !== token || state.pending_action !== "await_pivot_accept") {
        await ctx.answerCallbackQuery({ text: "This option has changed. Open /plan for the latest.", show_alert: false });
        return;
      }
      await ctx.answerCallbackQuery();
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
      await touchUserMessage(chatId);
      if (action === "accept") {
        const profile = await readUserProfile(chatId);
        await handlePivotAccepted(ctx, chatId, profile.ablationArm || assignArm(chatId), state);
      } else {
        await clearPendingAction(chatId);
        await clearPendingPivot(chatId);
        await invalidatePendingPlan(chatId);
        await ctx.reply("Your original plan is still saved 🌿 You can adjust it anytime at /plan, or tell me if you'd prefer something different.");
      }
    });
  });

  bot.callbackQuery(/^pivot_(accept|decline)$/, async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Open /plan to adjust your current plan.", show_alert: false });
  });

  // Confidence-ruler button taps (behavioural-science refinement).
  // Low → 3, Mid → 6, High → 9. Score < 6 routes into the pivot machinery
  // via handleConfidenceResponse.
  bot.callbackQuery(/^conf:([^:]+):(low|mid|high)$/, async (ctx) => {
    const [, token, band] = ctx.match;
    const chatId = ctx.chat.id;
    await withTimedChatLock(ctx, chatId, async () => {
      const state = await readState(chatId);
      if (!state.current_goal || goalToken(state.current_goal) !== token || state.current_goal.completed || state.pending_action !== "await_confidence") {
        await ctx.answerCallbackQuery({ text: "This choice has changed. Open /plan for the latest.", show_alert: false });
        return;
      }
      const profile = await readUserProfile(chatId);
      const arm = profile.ablationArm || assignArm(chatId);
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
      await ctx.answerCallbackQuery();
      await touchUserMessage(chatId);
      await handleConfidenceResponse(ctx, chatId, { low: 3, mid: 6, high: 9 }[band], arm);
    });
  });

  // Unversioned buttons sent before DT37 cannot safely identify a goal.
  bot.callbackQuery(/^conf_(low|mid|high)$/, async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Open /plan to adjust your current plan.", show_alert: false });
  });

  bot.on("message:text", async (ctx) => {
    await processUserText(ctx, ctx.chat.id, ctx.message.text, llm, model, scoutModel, safetyModel, toolMode, features);
  });

  // Inline-keyboard quick-reply taps. (Plan 013 / DT16)
  stateCallback(/^pick:(\d+):(\d+)$/, async (ctx) => {
    const turn = parseInt(ctx.match[1], 10);
    const index = parseInt(ctx.match[2], 10);
    const chatId = ctx.chat.id;
    const choice = await consumePendingChoice(chatId, turn, index);
    if (!choice) {
      await ctx.answerCallbackQuery({ text: "That choice has expired.", show_alert: false });
      return;
    }
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    // The selected answer is already consumed. Cosmetic feedback must not
    // discard it when a callback expires or its short echo cannot be sent.
    await ctx.answerCallbackQuery().catch((err) => {
      log("quick_reply_feedback_failed", { chatId, method: "answerCallbackQuery", message: err?.message ?? String(err) });
    });
    await replyFeedback(ctx, `✓ ${choice}`).catch((err) => {
      log("quick_reply_feedback_failed", { chatId, method: "sendMessage", message: err?.message ?? String(err) });
    });
    await processUserTextInner(ctx, chatId, choice, llm, model, scoutModel, safetyModel, toolMode, features);
  });

  bot.catch((err) => console.error("Bot error:", err));
}
