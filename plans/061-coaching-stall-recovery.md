# Plan 061 — Recover from coaching stalls

## Evidence and requirements

Production Plan 060 instrumentation captured a 25-second coaching deadline.
Live synthetic validation also reproduced 4,096 reasoning tokens with no
visible response. Failed turns currently disappear from conversation memory.
Keep safety routing and confirmed-calendar semantics intact; provide a useful
continuation, preserve the user's input, and bound empty-output recovery within
one coaching budget. Do not claim an improvement from a larger timeout alone.

## Implemented

- `runCoachingTurn` shares one 25-second budget across all coaching attempts.
  The normal reasoning path still accepts healthy 18-second replies; stalled
  or abort-ignoring transports cannot hold coaching beyond the budget.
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
- `COACH_FAST_TEXT=on` enables an eight-second attempt using reasoning off and
  default provider routing for ordinary conversation. Only concise text and
  valid choices can finish it. Profile/stage/calendar effects, unbacked write
  claims, exposed planning, malformed tools and overlong output fall through
  to the configured reasoning request. That request gets the remaining budget
  (17 seconds after a fast timeout), not a reset deadline. Confirmations and
  active editing flows skip the fast attempt. The Worker enables the flag;
  generic/local defaults keep it off, and `off` is the rollback switch.

## Verification

- `npm test`: 29 suites, 776 checks pass, including 30 conversation continuation
  cases and 21 shared-budget/fast-response guard cases. Real SDK/framework regressions
  cover slow body parsing, per-key KV throttling, safety routing, calendar
  confirmation, stale buttons and Telegram redelivery.
- Worker dry run passes (1472.47 KiB / 358.48 KiB gzip) with `COACH_FAST_TEXT=on`. The normal reasoning
  configuration stays low/latency, and all safety settings remain unchanged.
- Independent live baseline on the preceding PR7 release reproduced three
  coaching timeouts in six synthetic trials. A traced PR8 production call also
  exhausted its coaching budget. These are separate samples, not an aggregate
  production error-rate estimate.
- First candidate: five busy-help trials completed normally in 3.055–5.520
  seconds (mean 4.308 seconds), compared with 12.872–31.261 seconds (mean
  23.206 seconds) for those same five baseline scenarios. The sixth follow-up
  still timed out and returned retained-input recovery, correctly scored as
  a failed answer. All six candidate inputs were preserved in memory.
- Configuration diagnosis: with the same busy→follow-up conversation and
  frozen source, none/default routing produced a normal follow-up in 7.567
  seconds. It used three requests including safety and the preceding busy
  turn. This motivated the guarded fast attempt; it is not a reliability-rate
  estimate and does not justify reasoning-off calendar generation.
- Final guarded candidate: the same follow-up returned a normal model answer
  in 6.036 seconds using exactly two live calls (safety + coaching). Input was
  retained, the goal was unchanged, and no recovery, internal markers or word
  limit violation occurred. Its preceding busy turn used a synthetic safety
  response to reconstruct the real handler state without another live call;
  do not treat that setup timing as a production measurement.
- Baseline, candidate and diagnostic validation used 24 of the separately
  approved 30 live requests; six were reserved for final Telegram verification.
  Small samples establish the reproduced improvement, not a general outage
  rate. Coaching copy remains generic in places and needs separate quality
  evaluation. Deployment and final Telegram results are recorded in PR #9.
