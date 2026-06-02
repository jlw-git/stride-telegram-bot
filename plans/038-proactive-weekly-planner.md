# Plan 038 — Proactive weekly planner (agentic F3)

> Tier-2 step of the [agentic roadmap](../docs/agentic-roadmap.md). Bounded by
> [DT24](../DECISIONS.md): runs *between* sessions (recoverable, not real-time
> safety), gated and ablation-aware.

## Context

`maybeFireWeeklyNudge` in [`scheduler.js`](../scheduler.js) sends one hardcoded
line — *"Morning 🌿 Ready to plan this week's movement?"* — to anyone quiet ≥7d
on a Monday morning (cooldown ≥6d), regardless of where they are. It can't tell a
3-week-streak user from someone who just had two misses, and it keeps nudging a
user who never responds — the exact behaviour that reads as nagging and erodes a
calm wellness tone.

**Goal:** a planner that reasons over each user's ledger, TTM stage, and nudge
history to decide *whether* to reach out, and *with what opening*. Its hardest job
is deciding **not** to message.

## Design

New [`weeklyPlanner.js`](../weeklyPlanner.js) — pure, testable core + an optional
LLM polish:

1. **`decideWeeklyNudge({ state, now, quietMs, cooldownMs, maxUnanswered })`** →
   `{ send, reason }`. Gates: never-engaged, recently-active, cooldown, and the
   new **fatigue backoff** — if `weekly_nudge_unanswered ≥ maxUnanswered` (no
   reply to the last N nudges), stop nudging. Pure.
2. **`chooseNudgeOpening({ profile, summary })`** → `{ intent, message }`. Picks a
   tone-appropriate opening from the activity summary + TTM stage: celebratory for
   a streak, gentle low-bar after misses, warm re-invite after a long gap, a
   curiosity question for Pre/Contemplation, else the original line. Pure.
3. **`composeNudge(llm, model, ctx, fallback)`** → an LLM-written warm opening, or
   the deterministic `fallback` on any miss/error/absent model. This is the AI
   step; the rule path is always a safe fallback (mirrors the DT19 pivot pattern:
   decision by rule, language by model).

**Wiring:** gated behind a new `WEEKLY_PLANNER` env flag (off → current behaviour
verbatim). The scheduler keeps day/hour + arm-C exclusion; when on, it routes
through the planner. `llm` + `model` are threaded into `startScheduler` / `tick`
(both entrypoints already have them).

**State (additive):** `weekly_nudge_unanswered` counter in `chatStore.js` —
incremented by `markWeeklyNudgeSent`, reset by `touchUserMessage` (user
re-engaged). Unused when the flag is off.

Out of scope: weather / public-holiday inputs (future), and changing the legacy
path. Arm C stays nudge-free (control); the planner applies to the arms that
already nudge.

## Files

- `weeklyPlanner.js` *(new)* — decide / choose / compose.
- [`scheduler.js`](../scheduler.js) — planner-gated `maybeFireWeeklyNudge`; thread
  `llm`/`model`/`plannerOn` through `startScheduler` → `tick` → `processChat`.
- [`chatStore.js`](../chatStore.js) — `weekly_nudge_unanswered` field +
  increment/reset.
- [`bot.js`](../bot.js) / [`worker.js`](../worker.js) — read `WEEKLY_PLANNER`, pass through.
- `.env.example` — document the knob.
- `scripts/verify-weekly-planner.mjs` *(new)* — offline assertions.

## Verification

- New harness: `decideWeeklyNudge` (all reasons incl. fatigue backoff),
  `chooseNudgeOpening` (each tone branch), `composeNudge` (LLM text / empty /
  null / throw → fallback) with a mock LLM.
- Regression: `verify-toolcalls.mjs`, `verify-event-scout-ranking.mjs`,
  `verify-behavioural-changes.mjs` all green; legacy nudge path unchanged when
  `WEEKLY_PLANNER` unset.

## Status

✅ **Built & verified** (2026-06-02). New `weeklyPlanner.js` (decide / choose /
compose); planner-gated `maybeFireWeeklyNudge` with `llm`/`model`/`plannerOn`
threaded through `startScheduler` → `tick` → `processChat`; `weekly_nudge_unanswered`
counter in `chatStore.js`; `WEEKLY_PLANNER` knob in `bot.js` / `worker.js`.
Recorded as [DT27](../DECISIONS.md).

**Tests:** `scripts/verify-weekly-planner.mjs` — 17/17 (decision reasons incl.
fatigue backoff; every opening tone branch; composeNudge LLM/empty/over-long/
throw/no-model → fallback). Regressions green: verify-toolcalls 28/28,
verify-event-scout-ranking 24/24, verify-behavioural-changes 51/51. Legacy nudge
path is byte-for-byte unchanged when `WEEKLY_PLANNER` is unset.
