# Plan 013 — Inline-keyboard quick-replies (D37 evolved)

**Date:** 2026-05-01
**Status:** Implemented

## Goal

Reduce typing friction during the bounded-choice moments of the conversation flow: Stage 1 activity options, Stage 2 day, Stage 2 time, onboarding interests. The user can now tap a button instead of typing the option. Free-text input still works for everything.

## Decisions

See DECISIONS.md DT16. Short version: the LLM emits `[BTN: <label>]` markers on their own lines for bounded choices. `weekCard.extract()` strips and returns the labels; `bot.js` renders them as a Telegram inline keyboard. Callback data is `pick:<turn>:<index>` so stale taps are rejected.

**Per user's confirmed pick:** Option (c) from the design proposal — marker primary, no fallback heuristic. Graceful degradation: if the model fails to emit markers, the message renders as plain text and typing still works.

## Files changed

**Parsing & state:**

- `weekCard.js` — new `BTN_RE` regex. `extract()` now returns `{ card, onboard, buttons, cleaned }`. Buttons are stripped from `cleaned`; collapsing of triple+ blank lines so the visible text doesn't have weird gaps where buttons used to be.
- `chatStore.js` — `EMPTY_STATE` extended with `pending_choices: []` and `pick_turn: 0`. New helpers: `setPendingChoices` (returns the new turn number) and `consumePendingChoice` (returns choice text or null for stale).

**Plumbing:**

- `bot.js` — message-handler body extracted into `processUserText(ctx, chatId, userText)`. `bot.on("message:text")` now just delegates to it. New `bot.callbackQuery(/^pick:\d+:\d+$/)` handler that consumes the choice, removes the keyboard, echoes `✓ <text>`, and re-enters `processUserText` with the chosen text.

**Prompt updates:**

- `SOUL.md` — new "Tappable choices" section explaining when to emit BTN markers (Stage 1, Stage 2 day, Stage 2 time, Stage 2 disambiguation) and when not (open-ended free text, Stage 3, affirmations, crisis).
- `prompts.js` — `ONBOARDING_PREAMBLE` updated: the interests question now expects BTN markers (Walking / Yoga / Running / Swimming / Cycling / Gym), reinforcing the pattern from SOUL.md so the model sees it in both layers.

**Docs:**

- `PRD.md` §5.11 — new section documenting the marker syntax, callback flow, stale-tap handling, and the "Option c — no fallback" choice.
- `DECISIONS.md` — DT16 with full rationale (numbered-list heuristic was rejected; why marker-only beats hybrid; future-evolution notes).
- This plan.

## Test plan (manual)

1. **Onboarding interests step.** `/reset`, walk through to the third onboarding question. The bot should ask "What kinds of activities interest you?" with **6 inline buttons** for the standard interests + plain-text "Or tell me something else."
2. **Tap one button.** Should:
   - Show a `✓ Walking` reply (echo).
   - Persist Walking into USER.md (via `applyPendingEdit` is for `/profile` flow only — for onboarding the LLM still emits `ONBOARD_COMPLETE`, but processed via processUserText with the chosen text as the user reply). Verify USER.md Profile after.
   - Move to Stage 1.
3. **Stage 1 activity options.** Bot should emit 2–3 BTN markers for activities + counterproposal hatch.
4. **Tap an activity.** Should advance to Stage 2 day pick (BTNs for days).
5. **Tap a day.** Should advance to Stage 2 time pick (BTNs for times in the activity's band).
6. **Tap a time.** Should advance to Stage 3 (Week Card + .ics).
7. **Counterpropose by typing.** At Stage 1, instead of tapping, type "actually I'd like to try table tennis". Bot should accommodate (DT9 / DT16 plain-text fallback works).
8. **Stale tap test.** Walk into Stage 1, then scroll up to a Stage 0 BTN that's still visible (the interest buttons), tap one. Bot should respond *"That choice has expired."* without changing state.
9. **Free-tier model failure mode.** If the model fails to emit BTN markers, the message renders as plain text — typing still works. Verify gracefully (no errors thrown).

## Out of scope

- **Multi-select buttons** — for "what kinds of activities interest you?" where the user actually wants Walking + Cycling + Yoga. Currently each tap is single-select. A future plan can add a per-chat "selecting" state and a Done button. Until then, multi-interest users can tap one and type the rest, or just type the comma-separated list.
- **Removing keyboards from old messages on incoming text.** Currently the keyboard stays visible until tapped or until the bot edits the message itself. Telegram doesn't auto-remove. We rely on `pick_turn` to reject stale taps, which is sufficient.
- **Inline-button labels longer than 50 chars** — currently truncated with ellipsis. Could route the long label through callback data and render full text on tap, but mobile rendering is the binding constraint.
- **D37's "Other" pill that opens a text input below the buttons.** Telegram doesn't have a native "open inline text input" affordance — the user just types in the message box. Counterproposal hatch in plain text already covers this case.
