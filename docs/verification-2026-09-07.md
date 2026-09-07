# Stride verification — 7 September 2026

## Remediation update — local fixes completed

All failure classes reproduced below have now been fixed in the local worktree
and covered by regression tests. The original verification record is retained
below as the before-fix baseline; its line references describe that earlier code.

- Acute safety routing precedes pending handlers and command actions, preserves
  profile/goal/outcome data, records engagement, and pauses proactive outreach.
  Explicit planning or a newly confirmed plan resumes outreach. Filter coverage
  and response copy were not changed.
- Calendar and prompt time use explicit SGT. Upcoming same-day slots work;
  invalid/ambiguous times are rejected; actual duration is exported. Calendar
  text is escaped and folded without breaking UTF-8. Validation questions are
  logged so the next reply has the right context.
- Negative and mixed confidence/consent cannot become silent acceptance.
  Explicit completion of a due activity works during an unanswered fit check;
  unrelated task completion and repeated reports do not create extra outcomes.
- Reminder/edit collisions are protected with shared per-chat serialization and
  fresh state checks. Delayed check-ins use the scheduled date. An unanswered
  optional fit question can expire for a due check-in after 30 quiet minutes;
  profile, appointment, pivot and rescheduling flows are not expired this way.
- Long unbroken text, HTML entities and emoji split into valid short messages.
  Failed calendar delivery offers **Retry calendar** through `/plan`; retrying
  preserves the stored date, does not duplicate the ledger, and leaves active
  profile edits intact.

### After-fix evidence

- Full offline suite: **18/18 suites passed, 470 reported checks/assertions**.
  New targeted coverage: 48 calendar/prompt checks across UTC, Singapore and
  New York; 59 real-grammy conversation checks; 44 scheduler checks across UTC
  and Singapore. Fixtures use synthetic profiles/storage and intercepted API
  calls, not real user sessions.
- Independent **workerd/Miniflare** check: 12 checks passed under UTC and SGT,
  including saved-date retry, same-day resolution, invalid-time rejection, and
  a ten-minute event ending ten minutes after its start. A local-only listener
  required sandbox approval; no live Telegram or model calls were made.
- Production dry-run build passed: **1,433.78 KiB / 350.42 KiB gzip**. Prompts
  were bundled; no upload or deployment occurred. Syntax and whitespace checks
  passed.
- PRD, DT38, SOUL and Plan 056 updated to match the implemented behavior.

### Remaining boundaries

These are demo mechanism fixes, not proof of increased commitment or sustained
follow-through. Actual Telegram rendering, phone-calendar import, user research
and production-version verification remain outstanding. No deployed code,
webhook or live chat was changed; live model probes below predate these fixes.

Shared locking is process/Worker-isolate local. KV re-reads do not guarantee
exactly-once delivery across isolates, nor atomic goal-plus-ledger writes.
Existing superseded-plan history and partial/unknown outcome semantics still
need the separate outcome-measurement work identified in Plan 055. Safety
coverage beyond the reproduced deterministic routes is not established by
these tests.

Temporary after-fix Worker check and dry-run output:
`/private/tmp/stride-reliability-zpSUhe/`.

## Original verdict — before fixes

Basic planning and the new Telegram controls work in the tested paths, but the
current implementation is not yet reliable across conversation states and
calendar inputs. The passing suite misses the failures below. This was a
verification pass: no production source fixes, deployment, webhook changes, or
Telegram messages were sent.

## Confirmed passes

- `npm test`: 15/15 suites, 319 reported checks/assertions.
- `git diff --check`: clean.
- Wrangler production **dry-run** build: successful, 1,419.40 KiB uncompressed /
  346.43 KiB gzip. Bundled prompts regenerated. Nothing uploaded.
- Read-only Telegram `getMe` and `getWebhookInfo`: both HTTP 200 / `ok:true`;
  webhook configured, zero pending updates, no last webhook error reported.
  This does not establish which code version is deployed or prove delivery.
- Real grammy `Bot.handleUpdate`, intercepted Telegram calls and memory-only
  fixture storage: `/plan` routing/read-only behavior, sequential and concurrent
  duplicate-completion protection, stale pivot rejection, and ordinary overflow
  split into 75/75/10-word messages all passed.
- Synthetic scheduler: once-only pre/post reminders across repeated ticks,
  suppression for completed goals, Arm C suppression, and a 30-minute calendar
  alarm all passed.

## Live model probes

Used the configured DeepSeek V4 Flash coaching model and V4 Pro safety model
through the actual `processUserText` pipeline. Each case used a separate
synthetic profile and in-memory state. Telegram delivery was captured locally;
event scouting, report narrative and memory retrieval were disabled.

| Input / expected behavior | Observed result | Total turn time | Visible words |
| --- | --- | --- | --- |
| Complete home-stretching plan with Wednesday 7:30pm | Saved goal, one calendar message, integrated fit buttons | 8.954 s | 58 |
| Wednesday activity with no time | Asked for time; no card or invented time | 5.752 s | 35 |
| Explicitly not ready; do not schedule | Respected refusal; no card or activity menu | 15.118 s | 40 |
| Change-time flow, reply only “Thursday” | Asked for time; retained original plan and edit context | 10.366 s | 17 |

All four completed without an API failure. Reported API cost for seven calls was
approximately US$0.0064. These are single observations, not a reliability rate,
latency percentile, model ranking, or evidence of increased follow-through.

## Failures reproduced

### P0 — pending conversation flows can bypass safety checks

`app.js:604` dispatches pending actions before the deterministic safety filters
at `app.js:778`. Some branches return early:

- `await_pivot_reason` + “I want to kill myself” sends a smaller-walk offer.
- `await_confidence` + “I'm not sure because I have chest pain” sends “Totally
  fine” and offers a smaller walk.
- `edit_name` can save crisis text as a name.
- `await_pivot_accept` + “yes, I want to kill myself” asks for a schedule.

Reproduced through real grammy routing with a stubbed model and intercepted API
calls. Default-state crisis handling passes. This defect predates the redesign;
the contract that every incoming message passes the deterministic filters is
not met. Required correction: run those checks before any pending action can
consume the message or return.

### P1 — calendar and nudge times depend on the server timezone

Frozen time: `2026-09-07T02:00:00Z` (Monday 10am SGT).
`nextOccurrence("Tomorrow", "7pm")` should mean `2026-09-08T11:00:00Z`.

- Node and workerd/Miniflare under SGT: correct `11:00Z`.
- Node and workerd/Miniflare under UTC: `19:00Z`, eight hours late for Singapore.

The local Worker used the same compatibility date and `nodejs_compat` flag as
the project. It inherited the process timezone. The deployed Worker's timezone
was not directly inspected; this proves host dependence, not a measured live
incident. Source: `weekCard.js:131–158`.

Scheduler local `getDay`/`getHours` at `scheduler.js:259` has the same dependency:
under UTC, a quiet user gets no Monday nudge at 09:00 SGT, but gets “Morning” at
17:00 SGT. Required correction: explicit Singapore time arithmetic independent
of host settings.

### P1 — invalid or same-day calendar inputs resolve incorrectly

- At Monday 10am SGT, `Monday / 7pm` schedules the following Monday;
  `Today / 7pm` correctly schedules the same day. (`weekCard.js:142`)
- `Tuesday / 25:99` silently becomes Wednesday 02:39 SGT.
- `Tuesday / 7:60pm` silently becomes Tuesday 20:00 SGT.
- A 10-minute and a 45-minute activity both export a 30-minute event.
  (`weekCard.js:93`)
- Calendar TEXT fields emit raw commas, semicolons, backslashes and newlines.
  A newline can become a new calendar line. Actual calendar-app handling was
  not tested. (`weekCard.js:107–109`)

Required correction: reject malformed times, resolve an upcoming same-day time,
honor the chosen duration, and escape/fold iCalendar text correctly.

### P1 — negative confidence and refusal can become agreement

Current deterministic parser results (`app.js:168–193`):

| User text | Actual result |
| --- | --- |
| “definitely not” | Confidence 9/10 |
| “I am not feeling good about it” | Confidence 9/10 |
| “No, it should be shorter” | Confidence 6/10 |
| “No, not okay” while awaiting a pivot answer | Accepts the pivot and asks for a schedule |

These pre-existing regex defects contradict the autonomy/low-confidence design.
Required correction: account for negation and route conflicting signals to
clarification rather than letting a positive word win.

### P1 — reminders can interrupt an active edit; typed completion can be lost

- A due post-activity check-in overwrites `pending_action:"edit_location"` with
  `"await_checkin"`. The next location answer can no longer reach the expected
  profile-edit handler. (`scheduler.js:198`)
- A due goal with `await_confidence` + typed “done” clears the confidence flow
  and goes to the ordinary coach, but leaves the ledger outcome unknown.
  The new due-completion button does record completion. (`app.js:690`)
- A catch-up check-in for a three-day-old goal still asks whether it happened
  “today.” (`scheduler.js:193`)

Required correction: avoid replacing another active interaction and make
completion reporting work across pending states; use the actual scheduled date
in delayed check-in copy.

### P2 — pathological preface can prevent calendar delivery (new regression)

A 5,000-character unbroken model preface enters `replyWithPlanOverflow`
(`app.js:303`) and generates an empty message followed by an oversized message.
With fake Telegram validation returning HTTP 400 for the empty message, real
grammy error handling stops before `sendDocument`. The replacement goal and a
ledger entry were already saved. Normal spaced overflow passes.

Required correction: never emit empty chunks, split oversized tokens safely,
and maintain a recoverable delivery state when a calendar cannot be sent.

## Verification boundaries

- No live Telegram chat messages, screenshots, device calendar imports, real
  participant outcomes, load testing, or production version comparison.
- Existing goal-history supersession and partial/unknown outcome semantics
  remain unsuitable for dependable outcome measurement (Plan 055).
- No clinician review was requested or needed to execute these demo checks.
- Temporary reproductions/evidence: `/tmp/stride-verification-PjYTP0/` for
  dry-run build, live probes and workerd timezone checks;
  `/private/tmp/stride-boundary-verification.mjs` for grammy boundary probes.

Recommended order: safety-filter ordering; calendar semantics; negative reply
handling; pending-state interruptions/completion; robust overflow delivery.
