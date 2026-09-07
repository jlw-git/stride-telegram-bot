# Plan 061 — Recover from coaching stalls

## Evidence and requirements

Production Plan 060 instrumentation captured a 25-second coaching deadline.
Live synthetic validation also reproduced 4,096 reasoning tokens with no
visible response. Failed turns currently disappear from conversation memory.
Keep safety routing and confirmed-calendar semantics intact; provide a useful
continuation, preserve the user's input, and bound empty-output recovery within
one coaching budget. Do not claim an improvement from a larger timeout alone.

## Implemented

- `runCoachingTurn` shares one 25-second budget across the initial request and
  one unusable-output retry. Healthy replies taking 18 seconds still succeed;
  stalled or abort-ignoring transports cannot hold the chat beyond the budget.
- Failed coaching saves the user's input and the actual continuation before
  acknowledging retention. The next turn can continue from that context. No
  discarded markers or tools can write a profile or commitment. Each distinct
  failed turn receives a continuation; webhook redelivery remains deduplicated.
- Terminal attempt and recovery logs retain sanitized status, code and error
  name, without provider bodies or free-text error messages.
- A narrow time-pressure helper answers explicit open-ended busy-help requests
  after applicable safety checks. It uses limited vocabulary, excludes active
  flows, refusals, unfamiliar health context and concrete scheduling, and keeps
  the current goal and ledger unchanged. Unknown language uses normal coaching.
  Incomplete onboarding and paused chats retain their existing paths.

## Verification

- `npm test`: 29 suites, 759 checks passed, including 25 conversation
  continuation cases and 9 shared-budget cases. Real SDK/framework regressions
  cover slow body parsing, per-key KV throttling, safety routing, calendar
  confirmation, stale buttons and Telegram redelivery.
- Worker dry run passed: 1468.15 KiB / 357.17 KiB gzip. Model and safety
  configuration remain the production low-reasoning/latency-routing settings.
- Independent live baseline on the preceding PR7 release reproduced three
  coaching timeouts in six synthetic trials. A traced PR8 production call also
  exhausted its coaching budget. These are separate samples, not an aggregate
  production error-rate estimate.
- Coordinated live candidate validation and production verification pending.
