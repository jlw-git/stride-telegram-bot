# Plan 059 — Fix storage throttling and premature model restarts

## Reproductions

- Reported input: the user explains that today and tomorrow are busy and asks
  how to find time, after receiving activity suggestions. The exact supplied
  text is captured in the local regression fixture.
- A Worker fixture enforcing Cloudflare's one-write/key/second limit throws
  `KV PUT failed: 429 Too Many Requests` on the second state write, even with
  simulated 20 ms reads and 100 ms writes. It sends the reported fallback,
  makes zero model calls, and does not record the user's message. This occurs
  both with pending choices and without them, because the busy-barrier path
  also writes immediately after engagement tracking. Unlimited-KV control
  succeeds.
- Three live probes with wholly synthetic context returned valid responses in
  13.383 s, 18.023 s and 2.461 s. The existing 15 s attempt timeout would cancel
  the 18 s reply and leave under 10 s for a retry. These samples demonstrate
  variability, not a provider latency benchmark or attribution of the incident.
- The exact repository-prompt replay was not sent: automatic approval review
  rejected that transmission. The permitted probes used fictional prompts.
- Cloudflare CLI authentication is expired and dashboard sign-in was requested
  to read the 12:17 incident log. Do not imply that log attribution is verified.

## Changes

1. Record DT41 and the service timing requirements in PRD.
2. Retry explicit KV write throttling after 1.1 s, at most three attempts for
   the same value; preserve awaited persistence and surface other failures.
3. Let the default LLM request use the existing 25 s total deadline, preserving
   explicit classifier limits and retries for fast transient failures.
4. Test the actual Worker conversation under per-key throttling, sustained
   quota failures, permanent failures, and healthy model responses after 15 s.
5. Run the full suite and build, then release through the authorized PR/merge/
   deployment workflow. Keep production-log attribution separate from tests.

## Verification

- Red → green: the adapter checks improved from 4/9 to 9/9; both exact-input
  Worker regressions failed before the fix and now pass (12/12 Worker cases).
  The fixtures impose one write/key/second plus 20 ms reads and 100 ms writes,
  and assert that throttling really occurs, retries preserve the same value,
  one coaching reply is delivered, and history/state/current goal are retained.
- Retry suite: 54/54 checks. Virtual-clock tests using the real OpenAI SDK accept
  an 18-second completion without restart, abort a 26-second response at the
  unchanged 25-second total deadline, and retain the 6-second classifier limit.
  Provider-backoff suite: 56/56 checks.
- Full `npm test`: 23/23 suites, 617 reported checks/assertions, all passing.
- `wrangler deploy --dry-run`: successful production bundle and binding checks.
- Independent review: no release blockers. No live Telegram messages or live KV
  writes were used in verification. The production incident log remains
  unavailable pending Cloudflare sign-in.
