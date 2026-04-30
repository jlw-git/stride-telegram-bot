# Plan 009 — Scheduler + reminders

**Date:** 2026-05-01
**Status:** Implemented

## Goal

Three asynchronous touchpoints, all driven by an in-process scheduler:

1. **Pre-activity reminder** — ~1 hour before the scheduled activity.
2. **Post-activity check-in** — ~1 hour after the scheduled activity, asking how it went.
3. **Weekly proactive nudge** — Monday 8–12am SGT, if the user has been quiet for 7+ days.

This moves three items from PRD §6 "Planned" to "Currently in the bot v0".

## Decisions (full rationale in DECISIONS.md)

- **DT11:** in-process `setInterval` ticking every 15 minutes + catch-up tick on boot. Honest limit: reminders only fire while the bot is running. 24/7 hosting deferred to a separate plan.
- **DT12:** hardcoded reminder copy. Predictable, zero quota burn, zero failure modes from model unavailability. Future evolution: LLM-generated with hardcoded fallback.
- **State persistence:** per-chat `sessions/<chatId>/state.json` — separate from `USER.md` / `MEMORY.md` because it's machine-managed and doesn't belong in human-facing context.

## Files changed

**New:**

- `scheduler.js` — `startScheduler(bot)`, `tick()`, `processChat()`, `maybeFirePre()`, `maybeFirePost()`, `maybeFireWeeklyNudge()`. Constants for offsets, nudge window, cooldown. Catch-up on boot.
- This plan.

**Updated:**

- `weekCard.js` — `nextOccurrence` now exported; handles "Today" / "Tonight" / "Tomorrow" alongside literal day names; handles single time (`"7pm"`) and ranges (`"7-9pm"`) by taking the start.
- `chatStore.js` — new helpers: `readState`, `writeState`, `setCurrentGoal`, `markReminderSent`, `touchUserMessage`, `markWeeklyNudgeSent`, `listChats`. `reset()` now also deletes `state.json`. New imports `readdir`, `rm`. `EMPTY_STATE` factory.
- `bot.js` — imports `setCurrentGoal`, `touchUserMessage`, `nextOccurrence`, `startScheduler`. On every incoming message, calls `touchUserMessage(chatId)` *before* the LLM call (so engagement counts even on LLM failures). On Week Card emission, resolves `card.day` + `card.time` to a `Date` via `nextOccurrence`, persists `current_goal` (with `scheduled_iso` and `scheduled_date` for dedup), warns to stderr if the resolution fails. After `bot.start()`, calls `startScheduler(bot)`.
- `PRD.md` §6 — three items moved from "Planned" to "Currently in the bot v0". §5.10 timezone note expanded with `TZ=Asia/Singapore` env reminder. New §5.11 documenting scheduler + reminder copy table.
- `DECISIONS.md` — DT11 (scheduler architecture), DT12 (hardcoded copy). Both link to plan 009.

## State schema

```json
{
  "current_goal": {
    "activity": "15-min evening walk",
    "day": "Tuesday",
    "time": "7:30pm",
    "scheduled_iso": "2026-05-05T11:30:00.000Z",
    "scheduled_date": "2026-05-05",
    "card_sent_at": "2026-05-01T15:00:00.000Z"
  },
  "reminders_sent": {
    "pre_2026-05-05":  "2026-05-05T18:30:00.000Z",
    "post_2026-05-05": null
  },
  "last_user_message_at":  "2026-05-01T14:55:00.000Z",
  "last_weekly_nudge_at":  null
}
```

## Test plan

### Manual end-to-end

1. Restart bot.
2. Walk through `/reset` → onboard → Stage 1 → Stage 2 → Week Card.
3. Inspect `sessions/<chatId>/state.json` — should have a populated `current_goal` with a future `scheduled_iso`.
4. **Pre-reminder check:** scheduler ticks every 15 min. To shortcut testing, set the Week Card to "Today 7:30pm" with current local time near 6:30pm — within ~15 min you should receive the *"Heads up..."* message. After it fires, `state.reminders_sent.pre_<date>` should be populated.
5. **Post-checkin check:** wait until 1 hour past the scheduled time (or fast-forward by hand-editing `current_goal.scheduled_iso` to ~70 minutes ago). Within 15 min, *"Hi! Did you do your..."* lands.
6. **Weekly nudge check:** to fast-forward, hand-edit `state.json` so `last_user_message_at` is 8 days ago and `last_weekly_nudge_at` is null. If today is Monday and current time is 8–12am SGT, the next tick fires the nudge. Otherwise temporarily reduce the day/hour gates in `scheduler.js` to test.
7. `/reset` should clear `state.json`.

### Edge cases handled

- **Day/time unparseable** (e.g. model emits `"day": "soon"`): warn to stderr, skip persistence. No reminder, but no crash.
- **Bot was down at T−60min**: catch-up tick on boot won't fire pre-reminder retroactively (since the trigger window has passed). Post-checkin and weekly nudge can still catch up. The `.ics` OS-level alarm covers the pre-reminder gap.
- **Change of mind regenerates Week Card**: `setCurrentGoal` overwrites `current_goal` and resets `reminders_sent`. New goal = fresh reminder slate.
- **User on `ALLOWED_USER_IDS` allowlist disabled / removed**: scheduler still fires (it's based on chatId, not on the allowlist). The user could still receive a nudge after being denylisted. Acceptable for v0; documented for future hardening.

## Out of scope (deliberately deferred)

- **Auto-detect activity completion** from the post-checkin reply ("yes" / "no" / "did half"). Currently the user's reply just goes through the normal LLM flow. Adding structured completion logging means a parsing layer and an activity ledger — a separate plan when we're ready to build adaptive tone (D11).
- **Multi-goal per chat.** One active `current_goal` at a time. Setting a new goal overwrites the previous one. If users in testing want multiple in flight (e.g. Tuesday + Saturday), revisit.
- **Configurable reminder offsets.** 60 min before / after is hardcoded. If user testing surfaces preferences ("nudge me 30 min before"), add to USER.md profile.
- **24/7 hosting.** PRD §6 Roadmap "Planned". Deploy target TBD (Vercel cron / Cloudflare Worker / fly.io). When chosen, the in-process scheduler graduates to a Worker cron with `tick()` lifted as-is.
- **Allowlist enforcement on outbound messages.** Scheduler doesn't check `ALLOWED_USER_IDS` before sending. Acceptable for current single-tester deployment.
