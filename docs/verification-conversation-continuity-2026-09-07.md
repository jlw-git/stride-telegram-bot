# Conversation continuity verification — 7 September 2026

## Why the earlier checks missed the incidents

The previous release tested individual replies and injected transport failures,
but did not assert the complete proposal → Yes → exact saved calendar journey.
Some provider mocks supplied the desired card regardless of whether the prompt
retained the necessary details. The transcript evaluator also awarded engagement
to a retry question and did not fail a retained-message apology. A passing busy
message and one passing live follow-up were insufficient evidence of general
conversation reliability.

At 14:27 SGT, production version `2079d99e-b985-43a7-8cfe-a40b689fe589`
timed out after 25 seconds. After Continue, Stride offered a 30-minute jog today
at 4:30pm, then rejected Yes with `plan_schedule_unresolved`. The invalid model
card was not logged or persisted, so the exact rejected formatting is unknown.
The deployed baseline was commit `4800957d5e14644ab67dc36ddef3531578cffc12`.

## Changes and regression coverage

- Persist a single pending proposal separately from the saved goal. Confirm it
  without another coaching-model request; retain known fields during repair.
- Anchor relative dates, preserve explicit venues and durations, and prevent
  stale, ambiguous, declined, cancelled, interrupted or duplicate commitments.
- Accept equivalent unambiguous date/time formats; reject ranges, conflicting
  annotations, missing AM/PM, foreign timezones and unparsed replacement values.
- Preserve visible choice labels in memory and strip leaked journal headings.
- Fail conversation grading on recovery acknowledgements and internal history;
  return a nonzero exit from the evaluation CLI when the rubric fails.
- Give the non-reasoning conversational attempt up to 20 seconds inside the
  unchanged 25-second total. A real-SDK synthetic response at 12 seconds now
  succeeds without premature cancellation. Stalls and late mutation requests
  still respect the shared deadline and mutation guards. A fully stalled first
  attempt leaves only five seconds for reasoning; this is a routing tradeoff.

The new journey harness uses actual message handling, persistence, prompt
assembly and calendar generation. It fails unexpected coaching requests and
asserts exact saved activity, date, time, duration, venue, calendar start/end,
ledger count and completion status. Provider responses, Telegram, storage and
optional URL probes are synthetic. Separate suites cover real SDK response-body
timing, Worker request ordering, KV throttles and Telegram failure boundaries.

Independent review reproduced wrong commits from stale time/duration values,
unrelated confirmation questions, ranges, corrections, and retained requests
after safety interruption/cancellation. These cases now have regression tests.

Final local validation: **32/32 suites pass, 908 reported suite-level checks**.
This includes 51 stateful journey checks, four pending-safety/cancellation
checks, 26 shared coaching-budget checks and 36 schedule-format checks across
three host timezones. The Worker dry-run bundle succeeds, and `git diff --check`
passes. These counts describe the harnesses' grouped checks, not 906 distinct
real-user conversations.

## Live checks and limits

Five additional provider requests used the remainder of the user's **30-request
total cap**. Only fictional profiles/history and candidate runtime instructions
were sent to OpenRouter. This turn's harness used the real SDK and candidate
coaching configuration, with local safety, Telegram and persistence substitutes.
No additional message was sent to the user's actual Telegram chat.

| Candidate trial | Provider requests | Result |
| --- | ---: | --- |
| Initial proposal | 1 | Normal reply in 4.969 s, but capture missed `tomorrow (Tue)` plus the counterproposal invitation. Test failed. |
| Repeat with annotation fix | 2 | Eight-second fast attempt and remaining reasoning attempt both stalled; recovery at 25.109 s. Test failed. |
| Twenty-second allowance | 1 | Normal reply in 5.162 s, but capture missed an activity heading followed by a separate start-time question. Test failed. |
| Revised layout and instructions | 1 | Normal reply in 5.418 s, but capture missed a timed heading with a nonbreaking hyphen and the requested day omitted from the reply. Test failed. |

The three real generated replies are now committed offline fixtures. Their
replays verify acceptance against the details visible in the offer and the
explicit current user request, including the named venue. These are regressions
derived from real output, **not fresh live-provider passes**. Busy follow-ups in
the harness used the deterministic runtime path and made no external request.

All 30 approved model requests are consumed. The final parser changes have not
completed a fresh live proposal → Yes journey. Provider timeouts remain possible;
the 20-second allowance has not established a live reliability rate. Passing
offline suites must not be described as proof that the quiet-line issue cannot
recur.

Local diagnostic artifacts: `/private/tmp/stride-063-live-result`,
`/private/tmp/stride-063-live-final`, `/private/tmp/stride-063-live-20s`, and
`/private/tmp/stride-063-live-release`. Each records source hashes and config.
The final source includes subsequent fixes for the captured model replies.
