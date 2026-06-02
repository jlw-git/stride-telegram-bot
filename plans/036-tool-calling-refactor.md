# Plan 036 — Tool-calling refactor of the coaching loop (agentic F1)

> Foundation step of the [agentic roadmap](../docs/agentic-roadmap.md). Bounded by
> [DT24](../DECISIONS.md): the model *requests* actions; code *validates and
> executes* them. Control does not move.

## Context

Today the coaching model communicates side effects by emitting **text markers**
that hand-written code parses: Week Card JSON, `ONBOARD_NAME/LOCATION/MOTIVATION/COMPLETE`,
`[TTM: Stage]`, and `[BTN: ...]`. Extraction lives in `extract()` in
[`weekCard.js`](../weekCard.js); the results are consumed across the parse-and-persist
tail of `processUserTextInner` in [`app.js`](../app.js).

This works but is brittle and hard to extend: every new capability means a new
marker, a new regex, and a new branch in `app.js`; malformed markers fail
silently (the Plan 034 bug where `[TTM: Precontemplation]` was emitted but
dropped because `TTM_RE`/`TTM_ORDER` lacked the stage is the canonical example).
It also blurs "what the coach decided" with "what the system did."

**Goal:** introduce a tool-calling layer so the model invokes typed tools instead
of emitting markers, while keeping every side effect behind the same validation
and persistence the markers go through today. This is the substrate F2–F6 build
on. **No behaviour change for the user** — same flows, same copy, same safety.

## Design

**Tool surface** (each maps 1:1 to an existing marker / side effect, reusing the
current handlers — no new business logic):

| Tool | Replaces marker | Executes via (existing) |
|---|---|---|
| `setProfileField({field, value})` | `ONBOARD_NAME/LOCATION/MOTIVATION` | `writeName/writeLocation/writeMotivation` ([`chatStore.js`](../chatStore.js)) |
| `completeOnboarding({...})` | `ONBOARD_COMPLETE` | existing onboarding-complete handler (`app.js`) |
| `scheduleActivity({activity,duration,day,time,location,benefit})` | Week Card JSON | Week Card render + `.ics` + `appendLedgerEntry` |
| `setTtmStage({stage})` | `[TTM: Stage]` | `ttmDelta` forward-only write |
| `offerChoices({prompt, choices})` | `[BTN: ...]` | inline keyboard render + `pendingChoices` |

**Control stays in code.** Tool calls are *requests*: each handler runs the same
validation as today (e.g. `ttmDelta` forward-only, Week Card field checks, button
turn-id bookkeeping) before any write. A rejected/invalid tool call is a no-op
plus a log line — never an unvalidated side effect.

**Safety is untouched.** The three-layer gauntlet runs *before* the coaching call
exactly as now (DT24). Tools are only exposed on the coaching request.

**Back-compatible + flagged (recoverability per DT24):**
- New env knob `COACH_TOOLCALLS` (`off` default → current marker path unchanged;
  `on` → expose tools). Mirrors the `SAFETY_MODEL` / `EVENT_SCOUT_MODEL` pattern.
- Keep `extract()` marker parsing as a **fallback**: if tool-calls are on but the
  model also emits a marker (or emits text instead of a tool call), the marker
  path still catches it. Belt and suspenders during rollout.
- Tool-calling requires a tool-capable model. The free-tier default may not
  support it well — verify first (below); the knob lets production opt in only on
  a model that passes.

## Files to change

- [`app.js`](../app.js) — add tool definitions + a dispatch layer in the coaching
  call; route each tool to the **existing** persistence handler; keep marker
  fallback. This is the bulk of the change.
- [`prompts.js`](../prompts.js) — when `COACH_TOOLCALLS=on`, swap the marker
  instructions in the assembled prompt for "use the provided tools"; otherwise
  unchanged.
- [`weekCard.js`](../weekCard.js) — no logic change; `extract()` stays as the
  fallback parser. Factor the Week Card validation so both paths share it.
- [`bot.js`](../bot.js) / [`worker.js`](../worker.js) — read the new env knob.
- `scripts/verify-toolcalls.mjs` *(new)* — probe the configured model for
  tool-calling support and exercise each tool round-trip, mirroring
  `scripts/verify-event-scout.mjs`.
- `.env.example`, [`README.md`](../README.md) config table — document `COACH_TOOLCALLS`.

## Verification

- **New harness:** `scripts/verify-toolcalls.mjs` — asserts each tool produces the
  same persisted state as its marker equivalent (profile fields, ledger entry,
  TTM write, buttons), on a tool-capable model.
- **Regression:** existing `scripts/verify-behavioural-changes.mjs` must pass
  unchanged with `COACH_TOOLCALLS=off` (proves the default path is untouched).
- **Parity run:** same scripted conversation through both paths → identical
  USER.md / ledger / state.json / messages.
- **Manual:** run the bot locally with the knob on against a tool-capable model;
  walk onboarding → Week Card → `.ics` → confidence ruler; confirm safety still
  fires first and copy is unchanged.

## Out of scope

- No new user-facing behaviour, copy, or flows.
- No changes to the safety layers, scheduler, reports, or event scout (event
  scout's own agentic upgrade is **F2**, a later plan).
- Multi-step / autonomous loops — this plan only changes *how* single-turn side
  effects are expressed (markers → tools), not the single-shot nature of the call.

## Status

✅ **Built & verified** (2026-06-02). Shipped as `coachTools.js` (tool surface +
`extractFromToolCalls`), `TOOL_MODE_PREAMBLE` in `prompts.js`, the `toolMode`
path in `app.js`, and the `COACH_TOOLCALLS` knob in `bot.js` / `worker.js`.
Recorded as [DT25](../DECISIONS.md).

**Tests:**
- `scripts/verify-toolcalls.mjs` — 28/28 (parity with marker extraction for every
  tool, robustness, prompt-injection on/off).
- `scripts/verify-behavioural-changes.mjs` — 51/51 unchanged, proving the default
  marker path is untouched.
- **Live:** `openai/gpt-oss-20b:free` and `z-ai/glm-4.5-air:free` emit a correct
  `scheduleActivity` call end-to-end; `extractFromToolCalls` yields the exact card.

**Deploy constraint (important):** the current default model
`nvidia/nemotron-3-nano-30b-a3b:free` does **not** usably emit tool calls (0 under
`auto`; its provider rejects `tool_choice:required`). To turn tool mode on, set
`COACH_TOOLCALLS=on` **and** `OPENROUTER_MODEL` to a verified tool-capable model
(e.g. `openai/gpt-oss-20b:free`). Until then the marker path remains production —
which the off-by-default gate already ensures.
