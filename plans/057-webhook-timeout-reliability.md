# Plan 057 — Stop false “line went quiet” failures

## Cause

`worker.js` wraps each update in grammY's default 10-second timeout, while
`llmRetry.js` allows a 25-second coaching call, preceded by safety work. The
wrapper rejects without stopping that work. Its catch sends the reported
apology even when the underlying handler can still succeed. The SDK's timer
also ends at response headers, so the full LLM deadline needs enforcement
before removing the outer timer.

## Changes

1. Record the request-lifetime contract in PRD and DECISIONS DT39.
2. Keep existing LLM budgets, but enforce them through response-body parsing
   with a deadline race and request abort; retain bounded transient retries.
3. Set the webhook's framework timeout to Infinity. Await actual completion
   including its error recovery, and register that promise with `ctx.waitUntil`
   for disconnect grace. Preserve update deduplication and actual-error copy.
4. Add offline regressions at the Worker boundary and with real SDK/fake
   transport, run the full test suite and a production dry-run build.

## Scope and limits

No production deployment or model/configuration change is part of this fix.
No live Telegram messages or private session data are needed for the tests.
Cloudflare's disconnect grace is still limited to 30 seconds; this is not a
durable queue. Upstream outages can still produce the legitimate fallback.
The existing KV deduplication remains best-effort across concurrent isolates.

## Verification

- Replayed the original Worker through the real grammY/OpenAI code with fake
  KV, intercepted transport and a virtual clock: an 11-second successful model
  call triggered the exact reported apology. The updated Worker completes with
  one coaching reply and no apology, preserving the saved goal and memory.
- `scripts/verify-webhook-reliability.mjs`: 3 grouped checks pass, including
  in-flight/completed deduplication, real handler errors, fallback delivery
  errors, and tracking the entire handled promise through `ctx.waitUntil`.
- `scripts/verify-llm-retry.mjs`: 37 assertions pass, including delayed-body
  success, stalled-body abort and retry recovery, total deadline exhaustion,
  ignored late success, and timer cleanup using the real SDK with fake fetch.
- `npm test`: **19/19 suites passed, 500 reported checks/assertions**.
- Wrangler production dry-run build passed: **1,434.39 KiB / 350.57 KiB gzip**.
  Output is at `/private/tmp/stride-webhook-fix-build`; nothing was deployed.
- Syntax and whitespace checks pass. No live Telegram/model calls or private
  session reads were used. Production error-rate verification remains open.
