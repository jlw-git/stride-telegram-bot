# Plan 006 — Empty-completion handling on free-tier model

**Date:** 2026-05-01
**Status:** Implemented

## Goal

Make the bot resilient to a failure mode observed during user testing: the free `nemotron-3-nano-30b-a3b:free` model occasionally returns an HTTP-200 OpenRouter response with **empty `message.content`** — no error thrown, just nothing to say.

Reproducer: at Stage 2 narrowing, after Stride asked "which day this week works best for a 7pm evening walk?", the user replied **"Tonight"**. The model responded with empty content. The bot fell through to the user-blame fallback ("Try sending that again?"), which both blamed the user for our model's hiccup *and* gave us no diagnostic info.

## Why it happens (probable)

Implicit reference resolution ("tonight" → today → Friday) on top of a ~9KB system prompt is at the edge of the free model's capability. Strong models (Sonnet 4.6) handle it without thinking; small free models sometimes give up silently.

`finish_reason` was not logged, so we don't know if it was `stop` (model declined to speak) or something else. After this fix, we will.

## Decisions

### Auto-retry once on empty content

A single retry costs one extra request (out of 200/day on free tier). Acceptable. If the empty-content rate exceeds ~5%, we should switch model rather than burn quota on retries.

### Log diagnostic info on every empty completion

Log `finish_reason`, `usage`, and the raw `message` object when content is empty. We need to see this server-side to decide whether to (a) keep retrying, (b) trim the system prompt, or (c) move to a paid model.

### Better user-facing fallback

Old: *"Hm, I drew a blank. Try sending that again?"* — blames the user.
New: *"Sorry, my brain stalled on that one 🌿 Could you rephrase, or try again in a moment?"* — owns the failure.

The catch-block fallback (network/auth errors) is also softened: *"Sorry, I hit a snag reaching my brain. Mind sending that again?"*

### Drop `--watch` from the dev workflow

Discovered while testing this change: `node --watch` restarts on file change but Telegram's `getUpdates` rejects (409) when two pollers run within ~2 seconds of each other. The new instance crashes before the old one fully releases its long-poll slot.

For now: use `npm start` during testing. `npm run dev` (which uses `--watch`) stays in `package.json` for cases where it's useful, but expect 409s on file save. A real fix would be a graceful shutdown handler that closes the bot before the new instance boots — out of scope here.

## Files changed

- `bot.js` — empty-content path now retries once with the same params, logs diagnostics on both attempts, surfaces a self-blaming fallback if both fail. Catch-block message also softened.
- This plan.

## Test plan

1. **Repro:** trigger Stage 2 narrowing, reply with an implicit-reference word like "tonight", "tomorrow", or "later". If the model still returns empty, the retry should succeed; if both attempts return empty, the new fallback should appear.
2. **Diagnostic check:** when an empty completion does happen, the bot's stdout will contain `Empty completion, retrying once: { finish_reason: ... }`. Tail the log to confirm.
3. **Happy path regression:** complete a normal flow (onboard → Stage 1 → narrow → Week Card). Confirm the retry path doesn't fire on successful turns (no log lines).

## Out of scope

- **Trimming the system prompt** to lighten the load on the free model. The 4-file architecture is a feature, not a bug — better to switch to a stronger model than to compromise the design.
- **Switching to a stronger OpenRouter model.** That's a one-env-var change (`OPENROUTER_MODEL=anthropic/claude-sonnet-4.6` etc.) — not a code change. Worth doing if free-model failure rate stays high after this fix, but doesn't belong in this plan.
- **Graceful shutdown for `--watch` dev workflow.** Real fix would handle SIGUSR2 / SIGTERM and call `bot.stop()` before exit. Deferred.
