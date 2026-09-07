# Plan 060 — Reduce reply latency

## Contract

Implement PRD §5.3 / DT42. Preserve safety routing and all confirmed-plan,
retry, persistence and per-chat ordering guarantees. Existing unrelated local
changes and the historical model-evaluation harness remain intact.

## Work

1. Add content-free timing for queue wait, safety, prompt construction, model
   attempts/usage, first successful delivery and total processing.
2. Add coaching-only reasoning/provider settings with validated defaults.
   Run a bounded synthetic paired comparison of existing reasoning-low and
   reasoning-off settings; inspect reply quality and parser-critical behavior.
3. Remove developer-only instructions from runtime prompts; bound interactive
   archive retrieval and parallelize reads without restricting maintenance.
4. Move optional event discovery and memory model work outside the chat lock,
   rechecking current state before delayed results are saved or sent.
5. Run focused regressions, the full offline suite, syntax/whitespace checks,
   and a Worker dry-run build. Record measurements and remaining limits here.

## Validation record

### Implemented

- `replyTiming.js` logs queue, stage, first successful non-feedback delivery,
  lock duration and total time with per-update correlation. `llmRetry.js` logs
  every attempt, provider, finish reason and optional token/cache/reasoning
  usage. New metrics omit message/profile/error contents. Safety call timings
  include local fast-path returns; the model-attempt event shows whether a
  request was actually needed.
- Typing starts before processing, refreshes without overlapping pending
  status requests, and never gates safety or coaching. Full existing model
  budgets, safety reasoning and KV throttling recovery are preserved.
- Shared AGENTS + SOUL instructions shrink **25,686 → 22,996 characters
  (10.5%)** by removing only developer sections. All runtime sections and SOUL
  remain verbatim. Prompt profile reads drop from three to one. Interactive
  retrieval uses the newest 30 archives, at most four concurrent reads, and
  skips queries that cannot reach its two-term matching threshold. Maintenance
  retains full archive access.
- Event discovery runs after the primary lock releases; a newer interaction,
  changed goal/choices/pivot or pause discards its delayed suggestion. Memory
  model calls also release the lock and compare the source/profile/stamps
  before committing. Original request/tick promises still await this work.
- Both entrypoints accept coaching-only reasoning/provider options. Invalid
  settings are rejected before caching the Worker bot. The Worker config opts
  into `COACH_REASONING=low`, `COACH_PROVIDER_SORT=latency`. Generic defaults
  remain low/default; rollback changes sorting to `default`.

### Live synthetic comparison

Exactly **20 model requests**, no real session reads or Telegram messages.
Five fixed returning-user fixtures cover a confirmed card, missing time,
refusal, ambiguity, and gentle home activity. Requests use the same frozen
prompt per fixture, 4096 maximum tokens, one attempt and a 25-second deadline.
The first 15 calls rotate three configurations; five later calls isolate
latency sorting with low reasoning.

| Configuration | Completed | Mean successful response | Maximum successful response |
| --- | --- | --- | --- |
| Low / default | 4/5; one 25s timeout | 10.31s | 17.43s |
| None / default | 5/5 | 2.59s | 3.84s |
| None / latency | 5/5 | 4.16s | 6.64s |
| Low / latency (selected) | 5/5 | 7.70s | 12.18s |

Low/latency preserved confirmed calendar fields, asked for missing time,
respected refusal and clarified the ambiguous activity. All four fixtures with
successful responses in both low-reasoning configurations were faster under
latency sorting; the remaining baseline fixture timed out. None/latency
invented Tuesday 7:30pm when only Tuesday was given, exposed planning commentary,
and exceeded the word cap on another fixture. Reasoning-off is not promoted.

These samples do not isolate provider/cache/load variation or establish tail
latency or full coaching quality. Minor style issues remain across controls
(e.g. the prescribed coping/fallback wording). The frozen prompts already
included AGENTS trimming, so the experiment does not measure that optimization
separately. Model-only timings exclude safety, storage, queueing and Telegram.

Combined transcripts, exact prompts, usage, calendar checks and manual review:
`tmp/coaching-latency/2026-09-07T04-40-08-786Z-followup/` (ignored local artifacts).
Reproduce with `node scripts/benchmark-coaching-latency.mjs`, then
`node scripts/benchmark-coaching-latency.mjs --followup <initial-output-directory>`.

### Offline checks and remaining limits

- `npm test`: **26/26 suites passed, 694 reported checks/assertions**.
- New targeted suites: reply latency **38**, prompt/retrieval latency **10**,
  optional-work concurrency **28**. Worker boundary suite **13**, including
  repeated invalid-config requests and recovery after correction.
- Clean Worker dry-run build passed with the selected low/latency bindings:
  **1451.10 KiB / 355.07 KiB gzip**, output
  `/private/tmp/stride-reply-latency-build`. Wrangler logs were redirected to
  `/private/tmp/stride-reply-latency-wrangler.log` for sandbox compatibility.
- Changed JavaScript syntax and `git diff --check` passed. Benchmark normal
  and follow-up dry-run modes passed without network calls.

Focused checks exercise failed/stalled typing, queue timing, feedback exclusion,
trace privacy, safety-option isolation, bounded archive concurrency, stale
optional work, memory races (including pause between scheduler snapshots) and
invalid Worker configuration recovery. These checks do not measure production
latency or verify live Telegram/calendar import.

No production deployment in this pass. Webhook concurrency benefits from the
released lock; local grammY long-polling remains sequential and can still wait
for optional scout work before dispatching its next update. Weekly planner and
report narrative ordering is unchanged. Cross-isolate KV operations are still
non-atomic; an in-process snapshot check is not a distributed transaction.
