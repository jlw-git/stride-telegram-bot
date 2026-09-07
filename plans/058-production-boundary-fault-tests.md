# Plan 058 — Production boundary fault tests

## Why the original timeout could have been caught earlier

The previous suite exercised the conversation logic with immediate SDK mocks
and called grammY's handler without the production webhook wrapper. It therefore
could not detect a shorter framework timeout or a timer ending at response
headers. Reliability tests must include those real boundaries and controlled
delays/failures, rather than only checking configured request options.

## Audit scope

- Actual Telegram SDK transport: delayed headers, stalled bodies, cancellation,
  cleanup and recovery, including local long-poll timing.
- Worker: simultaneous duplicates before KV claim, claim/storage failures,
  queued and independent turns, and error-recovery lifetime.
- LLM transport: provider cooldowns, exhausted deadlines and retry recovery.
- Delivery: callback acknowledgement failures, malformed responses and rejected
  or ambiguous message delivery.

Use synthetic data and intercepted network calls. Keep regressions in the
automatically discovered `npm test` suites. Fix reproducible failures within
this scope and record any remaining runtime/distributed limits explicitly.

## Findings and changes

1. **Telegram requests can hold a chat for 500 seconds.** The installed grammY
   transport schedules a 500,000 ms timer for a never-resolving typing request.
   Both entrypoints inherit that default. Use shared Bot construction with a
   15-second request timeout and a 10-second local long-poll duration.
2. **Simultaneous duplicate deliveries invoke coaching twice.** Both KV reads
   see an absent claim. Coalesce the whole in-flight update before any claim I/O;
   overlapping copies share its outcome. This guard is isolate-local.
3. **KV claim failures escape the HTTP boundary.** Return a logged, retryable
   503 before bot side effects and release the local claim so redelivery works.
4. **Provider cooldowns are ignored.** A `Retry-After: 2` response triggers calls
   at 0/300/1200 ms, exhausting retries before recovery is allowed. Respect
   numeric/date cooldowns (and SDK-compatible `retry-after-ms`) within the total
   deadline. Do not wait or retry when the cooldown uses the remaining budget.
5. **Malformed or unusable model output loses the turn.** Missing/null choices,
   non-text content and unsupported/malformed tool-only responses bypass the
   empty-response retry or throw. Normalize/validate before effects, preserve
   valid tool-only cards, and recover once when no usable reply/card exists.
6. **Button acknowledgements can discard selected answers.** Expired callback
   acknowledgements and rejected checkmark echoes interrupt processing after
   the pending choice was consumed. Log optional feedback failures and continue
   processing the selected answer exactly once.
7. **Markdown fallback repeats unrelated failures.** A 429 or 500 response is
   blindly retried without formatting. Restrict that resend to an explicit
   Telegram 400 parse-entity rejection; retain the normal error path otherwise.

## Verification

- `npm test`: **22/22 suites pass, 589 reported checks/assertions** (up from
  19 suites / 500 before this pass). The runner automatically discovers the
  added suites and CI runs the same command.
- Worker boundary: **10 scenarios pass**. Before fixes, 4 failed across
  simultaneous duplicates and failed claims. Passing controls include slow
  success, independent chats, queued turns, history preservation and recovery.
- Delivery fault injection: **20 scenarios pass**, including malformed model
  envelopes, unsupported tools, marker-only output, callback expiry, rejected
  checkmark feedback and Telegram formatting/non-format errors.
- Provider cooldowns: **56 assertions pass**, using the real SDK with numeric,
  date and millisecond headers, repeated throttling and exhausted budgets.
- Telegram transport: **6 scenarios pass**, covering stalled headers/bodies,
  cold-start lookup, queued-chat release, normal polling and permanent errors.
- Production dry-run build passes: **1,437.53 KiB / 351.49 KiB gzip**;
  output `/private/tmp/stride-boundary-fix-build`. Nothing uploaded or deployed.
- Actual **Miniflare/workerd** validation also passes. Two concurrent copies of
  an update share one 11-second coaching call, return independently consumable
  HTTP 200 responses, and save one conversation. A stalled Telegram typing
  request times out after **15,070 ms**; its turn and the next queued turn both
  finish with replies and correctly ordered memory. No cross-request I/O or
  response ownership errors occurred.
- The runtime harness lives at `/private/tmp/stride-workerd-reliability.mjs`.
  Its local loopback listener required sandbox approval. It used ephemeral
  synthetic KV and intercepted outbound services, with zero unexpected
  outbound destinations. No live Telegram/model calls, private user sessions,
  or deployed services were used.

## Remaining limits

The in-flight update guard is local to an isolate; KV does not provide atomic
cross-isolate claims. An ambiguous send or KV write failure can still leave an
uncertain delivery/claim outcome. After a client disconnect, Cloudflare's grace
period remains finite; sequential slow calls may outlast it. These fixes and
tests do not establish a production error rate or guarantee outage-free chats.
