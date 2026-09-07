---
plan: 029
title: OpenRouter retry/backoff + gentler error copy + per-chat snag throttle
status: done
---

## Context

After Plan 028 killed the duplicate-Week-Card storm (webhook always-200 +
update_id dedup), the remaining failure tail is OpenRouter itself: transient
5xx / rate-limit responses still surface a harsh *"Sorry, I hit a snag
reaching my brain"* to the user, sometimes more than once when a user
re-sends. This plan closes that gap.

Three changes, all in keeping with the rules-shaped-LLM design split
(PRD §5.13): retry/backoff is rules-based, copy is hardcoded, throttle state
is per-chat.

## Design

### 1. OpenRouter retry helper

New module `llmRetry.js` exposing `callWithRetry(llm, params, opts)`. Wraps
`llm.chat.completions.create` with bounded exponential backoff for transient
errors only:

- Retry on: HTTP 408, 429, 500, 502, 503, 504; network/timeout errors.
- Do NOT retry on: 400 (bad request), 401 (auth), 403 (forbidden), 404
  (model unknown), or any error whose response indicates a content policy
  block. Those are programmer/config errors — backoff hides them.
- Bounded: max 2 retries (3 attempts total). Backoff `300ms → 900ms` with
  ±20% jitter when no longer provider cooldown applies. DT40 adds respect for
  `Retry-After` / `retry-after-ms`; do not retry when the wait cannot fit the
  remaining total deadline.
- Bounded latency: each SDK request gets an explicit timeout and
  `maxRetries: 0`; `llmRetry.js` owns retry policy so a hung upstream call
  cannot inherit the SDK's 10-minute default.
- Logs each retry with `event: "llm_retry"`, attempt #, status, model.

Apply to all three LLM call sites:

- `app.js:465` (main coaching call) — wrap both the first call and the
  empty-completion retry.
- `safetyClassifier.js:49` (classify) — wrap; still fail-open on final error.
- `safetyClassifier.js:134` (classifyCheckin) — wrap; still fail-open.
- `eventScout.js:105` (findEvents) — wrap; still return null on final error.

### 2. Gentler "Sorry…" copy

Replace the two main user-facing error strings in `app.js` (lines 485, 491):

| Before | After |
| --- | --- |
| `"Sorry, I hit a snag reaching my brain. Mind sending that again?"` | `"Hmm, my line went quiet for a sec 🌿 Mind trying that again in a moment?"` |
| `"Sorry, my brain stalled on that one 🌿 Could you rephrase, or try again in a moment?"` | `"That one didn't quite come through 🌿 Try rephrasing, or give it another moment?"` |

Reasons (PRD §2 tone): drop "brain" metaphors (clinical-adjacent, slightly
robotic), remove apologetic opener ("Sorry"), keep one soft emoji, keep the
actionable next step. Stays under 80 words.

### 3. Per-chat snag throttle (Plan 028 item 3)

Adds `lastSnagAt` (ISO timestamp) to `EMPTY_STATE` in `chatStore.js:313`.
New helper `markSnagSent(chatId)` writes it; the error reply path in
`app.js` reads it and skips sending if the last snag fired
< `SNAG_COOLDOWN_MS = 30_000` ago. Logs `event: "snag_throttled"` so
suppression is observable.

Applies to both "Sorry…" sites in `app.js`. Does not apply to the report
generation error (`app.js:716`) — that one is triggered by an explicit user
action (`/report`-intent), not a model-side outage.

## Files

- New: `llmRetry.js`
- `app.js` — call sites at lines ~465, ~474, plus the two ctx.reply error
  strings; thread snag-throttle state.
- `safetyClassifier.js` — wrap `classify` + `classifyCheckin` LLM calls.
- `eventScout.js` — wrap `findEvents` LLM call.
- `chatStore.js` — add `lastSnagAt` to EMPTY_STATE; export `markSnagSent`
  and `shouldThrottleSnag`.

## Risks

- **Retry-amplifies-throttling:** OpenRouter 429s could be made worse by
  retrying too soon. Capping retries alone did not prevent this: Plan 058
  reproduced exhaustion before a two-second provider cooldown expired. DT40
  now waits at least the advertised cooldown within the total deadline.
- **Lost error visibility:** 30s throttle means a user re-sending three
  times during an outage only sees one snag message. They'll likely give up
  for a minute, which is fine. Logs still capture all errors.
- **Backoff inside Worker CPU budget:** Cloudflare Workers free tier has a
  10ms CPU limit but ~30s wall-clock for awaiting. Our ≤1.4s extra wait is
  fine.

## Verification

- Unit-test `llmRetry.callWithRetry` against mock failures: 503 then 200,
  three 503s, immediate 400 (no retry).
- Manually toggle `OPENROUTER_API_KEY` to an invalid value and confirm:
  one snag reply, throttled re-send is silent, retry attempts are logged.
- Confirm a successful turn still completes in expected latency (no
  unconditional sleep).

## Out of scope

- Replacing OpenRouter with a fallback provider (multi-vendor routing).
- Surface-level changes to the report-generation error (kept harsh on
  purpose — user action, not background outage).
