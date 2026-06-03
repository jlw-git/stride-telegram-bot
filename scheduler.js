// In-process scheduler for pre-activity reminders, post-activity check-ins,
// and weekly proactive nudges. Ticks every 15 minutes and on bot startup
// (catch-up). Plan 009 / DT11. Hardcoded copy per DT12.
//
// Honest limit: only fires while the bot is running. If the process is down
// when a reminder is due, the reminder lands on the next tick after restart.
// Production move = deploy on a 24/7 host (separate plan).

const TICK_MS = 15 * 60 * 1000;            // 15 min
const PRE_OFFSET_MS = 60 * 60 * 1000;       // 1 hour before
const POST_OFFSET_MS = 60 * 60 * 1000;      // 1 hour after
const NUDGE_MIN_QUIET_MS = 7 * 24 * 60 * 60 * 1000;   // user quiet ≥ 7d
const NUDGE_COOLDOWN_MS = 6 * 24 * 60 * 60 * 1000;    // last nudge ≥ 6d ago
const NUDGE_DAY = 1;                        // Monday (0 = Sunday)
const NUDGE_HOUR_START = 8;                 // 08:00 local
const NUDGE_HOUR_END = 12;                  // < 12:00 local

import { InputFile } from "grammy";
import { buildReport } from "./report.js";
import { scrapeRaces } from "./scrapeRunning.js";
import {
  listChats,
  readState,
  readUserProfile,
  markReminderSent,
  markWeeklyNudgeSent,
  markAutoReportSent,
  setPendingAction,
  getLedgerEntries,
  getLedgerSummary,
  readRunningCache,
  writeRunningCache,
} from "./chatStore.js";
import { decideWeeklyNudge, chooseNudgeOpening, composeNudge, MAX_UNANSWERED, isPublicHoliday, getWeather } from "./weeklyPlanner.js";
import { consolidateMemory, consolidateArchives } from "./memoryAgent.js";
import { maybeReportNarrative } from "./reportNarrative.js";

// Memory agent (Plan 038/040): consolidate a chat's log into durable USER.md
// Notes at most ~once a day per chat.
const MEMORY_CONSOLIDATE_MIN_GAP_MS = 20 * 60 * 60 * 1000;

// Refresh the running.sg event cache once a week (Sundays).
// Stale tolerance: if the last scrape was < 7 days ago, skip.
// Errors leave the existing cache intact — stale beats empty.
const SCRAPE_DAY = 0;          // Sunday
const SCRAPE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

async function maybeScrapeRunningEvents(now) {
  if (now.getDay() !== SCRAPE_DAY) return;
  try {
    const cached = await readRunningCache();
    if (cached?.scrapedAt) {
      const age = now.getTime() - new Date(cached.scrapedAt).getTime();
      if (age < SCRAPE_MAX_AGE_MS) return; // fresh enough
    }
    const events = await scrapeRaces();
    await writeRunningCache(events);
    log("scrape_running_ok", { count: events.length });
  } catch (err) {
    log("scrape_running_warn", { error: err?.message ?? String(err) });
  }
}

// Months (0-indexed) on whose 1st the quarterly report fires.
const QUARTERLY_MONTHS = new Set([0, 3, 6, 9]); // Jan, Apr, Jul, Oct

function currentQuarterKey(date) {
  return `${date.getFullYear()}-Q${Math.floor(date.getMonth() / 3) + 1}`;
}

function sameMonth(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

// ISO date string YYYY-MM-DD for a Date in local time.
function localDateStr(d) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function log(event, data = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));
}

// In-process tick loop for the long-polling Node bot. Workers don't use this —
// they call tick() directly from the Worker `scheduled` handler triggered by
// the cron in wrangler.toml. (Plan 014)
// llm/model/plannerOn power the proactive weekly planner (Plan 038). They're
// optional: when omitted (or plannerOn false) the legacy static nudge runs.
export function startScheduler(bot, llm, model, plannerOn, memoryOn, reportNarrativeOn) {
  const planner = { llm, model, plannerOn: !!plannerOn };
  // Catch-up tick on boot (covers the gap if the bot was down).
  tick(bot, llm, model, plannerOn, memoryOn, reportNarrativeOn).catch((err) => console.error("Scheduler boot tick failed:", err));
  setInterval(() => {
    tick(bot, llm, model, plannerOn, memoryOn, reportNarrativeOn).catch((err) => console.error("Scheduler tick failed:", err));
  }, TICK_MS);
  console.log(
    `Scheduler started, ticking every ${TICK_MS / 60000} min.` +
      (planner.plannerOn ? " (weekly planner: on)" : "") +
      (memoryOn ? " (memory agent: on)" : "") +
      (reportNarrativeOn ? " (report narrative: on)" : ""),
  );
}

export async function tick(bot, llm, model, plannerOn, memoryOn, reportNarrativeOn) {
  const planner = { llm, model, plannerOn: !!plannerOn };
  const mem = { llm, model, on: !!memoryOn };
  const report = { llm, model, on: !!reportNarrativeOn };
  const now = new Date();
  await maybeScrapeRunningEvents(now);
  const chatIds = await listChats();
  log("tick", { chatCount: chatIds.length });
  for (const chatId of chatIds) {
    try {
      await processChat(bot, chatId, now, planner, mem, report);
    } catch (err) {
      log("tick_error", { chatId, error: err.message });
      console.error(`Scheduler error for chat ${chatId}:`, err);
    }
  }
}

async function processChat(bot, chatId, now, planner = { plannerOn: false }, mem = { on: false }, report = { on: false }) {
  const [state, profile] = await Promise.all([
    readState(chatId),
    readUserProfile(chatId),
  ]);
  const arm = profile.ablationArm || "unknown";
  const goal = state.current_goal;

  if (goal && goal.scheduled_iso) {
    const scheduledMs = Date.parse(goal.scheduled_iso);
    if (!Number.isNaN(scheduledMs)) {
      await maybeFirePre(bot, chatId, state, goal, scheduledMs, now, arm);
      await maybeFirePost(bot, chatId, state, goal, scheduledMs, now, arm);
    }
  }

  await maybeFireWeeklyNudge(bot, chatId, state, now, arm, profile, planner);
  await maybeFireAutoReport(bot, chatId, profile, state, now, report);
  await maybeConsolidateMemory(chatId, state, now, mem);
}

// Memory agent (Plan 040): distil the chat's log into durable USER.md Notes.
// Paced to ~once a day per chat; gated by MEMORY_AGENT. Errors never abort a tick.
async function maybeConsolidateMemory(chatId, state, now, mem) {
  if (!mem?.on) return;
  const last = state.last_memory_consolidation_at ? Date.parse(state.last_memory_consolidation_at) : null;
  if (last && now.getTime() - last < MEMORY_CONSOLIDATE_MIN_GAP_MS) return;
  try {
    const res = await consolidateMemory(chatId, mem.llm, mem.model);
    if (res.consolidated || res.reason !== "insufficient_memory") {
      log("memory_consolidated", { chatId, ...res });
    }
    // Fold any not-yet-processed historical archives into Notes too (Plan 046).
    const arc = await consolidateArchives(chatId, mem.llm, mem.model);
    if (arc.consolidated) log("archives_consolidated", { chatId, ...arc });
  } catch (err) {
    log("memory_consolidate_error", { chatId, error: err.message });
  }
}

async function maybeFirePre(bot, chatId, state, goal, scheduledMs, now, arm) {
  // Arm C: no proactive nudges
  if (arm === "C") return;
  const key = `pre_${goal.scheduled_date}`;
  if (state.reminders_sent[key]) return;
  const triggerAt = scheduledMs - PRE_OFFSET_MS;
  // Fire window: from T-60min up to T (so we don't remind after the activity).
  if (now.getTime() < triggerAt || now.getTime() >= scheduledMs) return;

  await bot.api.sendMessage(
    chatId,
    `Heads up — your *${goal.activity}* is in about an hour 🌿 Have a great session.`,
    { parse_mode: "Markdown" },
  );
  await markReminderSent(chatId, key);
  log("reminder_pre", { chatId, activity: goal.activity, scheduled: goal.scheduled_date, arm });
}

async function maybeFirePost(bot, chatId, state, goal, scheduledMs, now, arm) {
  // Arm C: no proactive nudges
  if (arm === "C") return;
  const key = `post_${goal.scheduled_date}`;
  if (state.reminders_sent[key]) return;
  const triggerAt = scheduledMs + POST_OFFSET_MS;
  if (now.getTime() < triggerAt) return;

  await bot.api.sendMessage(
    chatId,
    `Hi! Did you do your *${goal.activity}* today? No pressure either way — happy to plan the next one whenever 🌿`,
    { parse_mode: "Markdown" },
  );
  await markReminderSent(chatId, key);
  // Signal app.js to intercept the next reply as a completion signal
  await setPendingAction(chatId, "await_checkin");
  log("reminder_post", { chatId, activity: goal.activity, arm });
}

async function maybeFireAutoReport(bot, chatId, profile, state, now, report = { on: false }) {
  const schedule = state.report_schedule || { mode: "quarterly" };
  const mode = schedule.mode || "quarterly";

  if (mode === "off") return;

  // Backward-compat: honour the old field if the new one hasn't been written yet.
  const lastSentRaw = state.last_auto_report_at || state.last_quarterly_report_at || null;
  const lastSent = lastSentRaw ? new Date(lastSentRaw) : null;

  let shouldFire = false;

  if (mode === "quarterly") {
    if (!QUARTERLY_MONTHS.has(now.getMonth())) return;
    if (now.getDate() !== 1) return;
    shouldFire = !lastSent || currentQuarterKey(lastSent) !== currentQuarterKey(now);
  } else if (mode === "monthly") {
    if (now.getDate() !== 1) return;
    shouldFire = !lastSent || !sameMonth(lastSent, now);
  } else if (mode === "appointment") {
    if (!schedule.appointment_iso) return;
    const appt = new Date(schedule.appointment_iso);
    if (isNaN(appt.getTime())) return;
    // Fire on the day 2 days before the appointment.
    const triggerDay = localDateStr(new Date(appt.getTime() - 2 * 24 * 60 * 60 * 1000));
    if (localDateStr(now) !== triggerDay) return;
    shouldFire = !lastSent || lastSent.getTime() < appt.getTime() - 2 * 24 * 60 * 60 * 1000;
  }

  if (!shouldFire) return;

  const entries = await getLedgerEntries(chatId, 28);
  if (entries.length === 0) return;

  try {
    const pdfBytes = await buildReport(profile, entries);
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const filename = `stride-report-${now.getFullYear()}-${mm}.pdf`;
    const caption = mode === "appointment"
      ? "Here's your Behavioral Activity Report 🌿 Good luck at your check-in!"
      : "Your Behavioral Activity Report 🌿 Handy for your next Healthier SG check-in.";
    await bot.api.sendDocument(chatId, new InputFile(pdfBytes, filename), { caption });
    // Narrative GP summary (Plan 041) — reviewable prose alongside the PDF.
    const narrative = await maybeReportNarrative(report.llm, report.model, profile, entries, report.on);
    if (narrative) {
      await bot.api.sendMessage(chatId, `📝 *Summary for your GP*\n\n${narrative}`, { parse_mode: "Markdown" });
    }
    await markAutoReportSent(chatId);
    log("report_auto", { chatId, mode, entries: entries.length });
  } catch (err) {
    log("report_auto_error", { chatId, mode, error: err.message });
  }
}

async function maybeFireWeeklyNudge(bot, chatId, state, now, arm, profile, planner = { plannerOn: false }) {
  // Arm C: no proactive nudges
  if (arm === "C") return;
  if (now.getDay() !== NUDGE_DAY) return;
  const hour = now.getHours();
  if (hour < NUDGE_HOUR_START || hour >= NUDGE_HOUR_END) return;

  // Proactive planner path (Plan 038) — reasons over history + nudge fatigue to
  // decide whether/what to send. Gated by WEEKLY_PLANNER; legacy path otherwise.
  if (planner.plannerOn) {
    const decision = decideWeeklyNudge({
      state,
      now,
      quietMs: NUDGE_MIN_QUIET_MS,
      cooldownMs: NUDGE_COOLDOWN_MS,
      maxUnanswered: MAX_UNANSWERED,
      holiday: isPublicHoliday(now), // Plan 045
    });
    if (!decision.send) {
      log("weekly_nudge_skipped", { chatId, reason: decision.reason, arm });
      return;
    }
    const summary = await getLedgerSummary(chatId, 28);
    const weather = await getWeather().catch(() => null); // Plan 045 — best-effort
    const { intent, message: fallback } = chooseNudgeOpening({ profile, summary, weather });
    const message = await composeNudge(planner.llm, planner.model, { intent, summary, profile }, fallback);
    await bot.api.sendMessage(chatId, message);
    await markWeeklyNudgeSent(chatId);
    log("reminder_weekly", { chatId, arm, planner: true, intent, reason: decision.reason });
    return;
  }

  // Legacy static nudge (unchanged).
  const lastMsg = state.last_user_message_at ? Date.parse(state.last_user_message_at) : null;
  if (!lastMsg) return;
  if (now.getTime() - lastMsg < NUDGE_MIN_QUIET_MS) return;

  const lastNudge = state.last_weekly_nudge_at ? Date.parse(state.last_weekly_nudge_at) : null;
  if (lastNudge && now.getTime() - lastNudge < NUDGE_COOLDOWN_MS) return;

  await bot.api.sendMessage(
    chatId,
    "Morning 🌿 Ready to plan this week's movement? Say hi when you have 5 min.",
  );
  await markWeeklyNudgeSent(chatId);
  log("reminder_weekly", { chatId, arm });
}
