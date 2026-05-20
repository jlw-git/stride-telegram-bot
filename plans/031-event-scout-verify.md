---
plan: 031
title: event scout — verify OpenRouter model + tighten follow-up validation
status: in progress
---

## Context

`EVENT_SCOUT_MODEL` has been pinned to `off` because the default
(`perplexity/llama-3.1-sonar-large-128k-online`) was a 2024 Perplexity
naming scheme and not verified against our current OpenRouter tier. The
running.sg cache + curated SG clubs (Plan 027) cover running/walking
already, so the LLM scout has been dark for everything else without
breaking the user experience — but cycling/yoga/swimming events are
missing entirely.

Two changes in this plan:

1. Ship a verification script so we can confirm which scout model
   currently works on our tier, instead of guessing the name in
   `wrangler.toml`.
2. Tighten the response validator so it requires both a date marker AND
   a URL marker — guards against hallucinated event names that lack a
   real link.

We do not flip the default model in code. The operator runs the
verification script, picks the working model, sets it via `wrangler
secret put EVENT_SCOUT_MODEL` (or the env var locally), and turns the
feature on. Code change without verification would risk breaking the
HPB/OnePA path on real users.

## Design

### 1. `scripts/verify-event-scout.mjs`

- Loads `OPENROUTER_API_KEY` from `.env` (uses `dotenv/config`).
- Tries a list of likely-current model candidates:
  - The currently-configured default (`perplexity/llama-3.1-sonar-large-128k-online`).
  - Current Perplexity online line: `perplexity/sonar`, `perplexity/sonar-pro`.
  - Whatever the operator passes via `--model <name>`.
- For each, runs the actual scout system prompt + a fixed query
  ("Upcoming group cycling events in Singapore"), times out after 20s,
  and prints:
  - ✓ model name + first 200 chars of response if valid
  - ✗ model name + error message + HTTP status if not
- Exits 0 if any candidate succeeded, 1 otherwise.

### 2. Tighter `isValidEventResponse`

In `eventScout.js:85`, replace the "any marker" check with a stricter
gate: response must contain BOTH a date marker (📅) AND a URL marker
(🔗). That's the minimum signal a real event suggestion carries; without
it, the model output is either malformed or hallucinated.

Keep the 400-char ceiling. Keep the `NO_EVENTS` fast-path.

### 3. Doc update

Update the comment at the top of `eventScout.js` to point at the
verification script. Update the memory note ("set EVENT_SCOUT_MODEL=off
until Perplexity sonar model verified on OpenRouter tier") to "run
scripts/verify-event-scout.mjs to pick a current model" — but that's a
user-memory edit, out of this plan's file scope.

## Files

- New: `scripts/verify-event-scout.mjs`
- `eventScout.js` — tighten validator only; do not change the default model.

## Risks

- **Tighter validator rejects valid edge cases:** A real event with no
  URL would be dropped. That's the design — we don't want to send users
  to non-actionable suggestions.
- **Verification script burns API quota:** ~3–5 LLM calls per run. Run
  manually, not on every deploy. Document this in the script.

## Verification

- Run `node scripts/verify-event-scout.mjs` and confirm at least one
  candidate model passes validation.
- With the validated model set in `.env`: ask Stride for a non-running
  activity (e.g. yoga), confirm a properly-formatted scout result lands
  as a follow-up message after the Week Card.
- With the validator change alone (no model verification): craft a fake
  scout response that has 🏃 but no 🔗 — confirm it's now dropped where
  before it would have been sent.

## Out of scope

- Changing the default model in `wrangler.toml` (decided after the
  verification script runs).
- Multi-source scout (HPB + ActiveSG + OnePA as parallel queries) — the
  current single-model approach is sufficient.
