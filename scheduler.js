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

import {
  listChats,
  readState,
  readUserProfile,
  markReminderSent,
  markWeeklyNudgeSent,
  setPendingAction,
} from "./chatStore.js";

function log(event, data = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));
}

// In-process tick loop for the long-polling Node bot. Workers don't use this —
// they call tick() directly from the Worker `scheduled` handler triggered by
// the cron in wrangler.toml. (Plan 014)
export function startScheduler(bot) {
  // Catch-up tick on boot (covers the gap if the bot was down).
  tick(bot).catch((err) => console.error("Scheduler boot tick failed:", err));
  setInterval(() => {
    tick(bot).catch((err) => console.error("Scheduler tick failed:", err));
  }, TICK_MS);
  console.log(`Scheduler started, ticking every ${TICK_MS / 60000} min.`);
}

export async function tick(bot) {
  const now = new Date();
  const chatIds = await listChats();
  log("tick", { chatCount: chatIds.length });
  for (const chatId of chatIds) {
    try {
      await processChat(bot, chatId, now);
    } catch (err) {
      log("tick_error", { chatId, error: err.message });
      console.error(`Scheduler error for chat ${chatId}:`, err);
    }
  }
}

async function processChat(bot, chatId, now) {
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

  await maybeFireWeeklyNudge(bot, chatId, state, now, arm);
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

async function maybeFireWeeklyNudge(bot, chatId, state, now, arm) {
  // Arm C: no proactive nudges
  if (arm === "C") return;
  if (now.getDay() !== NUDGE_DAY) return;
  const hour = now.getHours();
  if (hour < NUDGE_HOUR_START || hour >= NUDGE_HOUR_END) return;

  // Only nudge users who've engaged before but gone quiet.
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
