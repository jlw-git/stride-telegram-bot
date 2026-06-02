# Plan 037 — Agentic event scout (agentic F2)

> Second step of the [agentic roadmap](../docs/agentic-roadmap.md). Bounded by
> [DT24](../DECISIONS.md): downstream of the Week Card, harmless on a miss — a
> safe place for more autonomy.

## Context

[`eventScout.js`](../eventScout.js) today does the minimum: for running/walking it
returns the **first** upcoming race or the **first** area-matched club
(`findRunningEvent`); otherwise it fires **one** web-search LLM call and returns
its raw text after an emoji/length check. No ranking, no cross-candidate
comparison, no dedupe, no fit scoring. A user in Tampines who walks at 7:30pm gets
whichever club happened to be first in the list, not the nearest one at a similar
time.

**Goal:** make the scout a small multi-step researcher — *gather* candidates from
every available source into one structured shape, *verify/filter* them (well-formed,
in-window, not past), *dedupe* across sources, *rank by fit* (source quality, area
proximity, time-of-day match to the user's goal, recency), and surface the single
best. Same calm single-suggestion UX; better pick.

## Design

A pipeline of **pure, unit-testable** stages over a common candidate shape
`{ source: 'race'|'club'|'llm', name, dateMs|null, dateStr, location, url, timeText, emoji }`:

1. **Gather** (`gatherCacheCandidates`, `gatherLlmCandidates`)
   - Races: *all* upcoming-in-window races (not just the first), each with a real `dateMs`.
   - Clubs: area-matched clubs via the existing `getClubsNear`.
   - LLM: parse the proven emoji-format reply into structured candidates
     (`parseLlmEvents`) — same prompt, now multi-event aware.
2. **Verify / filter** (`filterValid`): require name + http(s) url; drop past or
   beyond-window dated events. (True URL-liveness re-fetch is noted as a future
   refinement — offline we enforce in-window + well-formed.)
3. **Dedupe** (`dedupeCandidates`): by normalised name, so a race that appears in
   both cache and an LLM reply collapses to one.
4. **Rank** (`rankCandidates` / `scoreCandidate`): source tier
   (race > club > llm) + area-proximity bonus + time-of-day-match bonus
   (within ±2h of the goal time) + soon-in-window recency bonus; earliest date
   breaks ties.
5. **Format** (`formatEvent`) the top candidate into the existing emoji card; the
   existing `isValidEventResponse` stays as a final guard.

**Cost is held flat (DT24 trade-off):** the LLM scout is still called **only on a
cache miss** — running/walking keep their cheap cache path; the merge/rank applies
within whichever source set we already pay for. (Cross-source cache+LLM merge is a
future refinement gated on budget.)

**Signature:** `findEvents(activity, location, llm, scoutModel, opts = {})` — new
optional `opts.time` carries the goal time for time-of-day ranking. Backward
compatible; [`app.js`](../app.js) passes `{ time: card.time }` at the existing call site.

Out of scope: ranking by TTM stage / confidence (needs profile coupling — noted as
a later refinement), and live URL re-fetching.

## Files

- [`eventScout.js`](../eventScout.js) — refactor into the gather/verify/dedupe/rank/
  format pipeline; export the pure stages for testing.
- [`app.js`](../app.js) — pass `{ time: card.time }` into `findEvents` (one line).
- `scripts/verify-event-scout-ranking.mjs` *(new)* — offline assertions over the
  pure stages + a mock-LLM `findEvents` round-trip. (Distinct from the existing
  `verify-event-scout.mjs`, which is the live model picker.)

## Verification

- New harness: parse, filter (past/far/malformed), dedupe, rank ordering
  (race>club, area + time bonuses, recency tiebreak), format → passes
  `isValidEventResponse`, plus `findEvents` end-to-end with a mock LLM (no network).
- Regression: `node scripts/verify-toolcalls.mjs` and
  `node scripts/verify-behavioural-changes.mjs` still green.
- Manual/live (deferred to deploy, like Plan 031): `EVENT_SCOUT_MODEL` remains off
  until a web-search model is verified; the cache path needs no model.

## Status

✅ **Built & verified** (2026-06-02). `eventScout.js` refactored into the
gather → filter → dedupe → rank → format pipeline (pure stages exported);
`app.js` passes `{ time: card.time }`. Recorded as [DT26](../DECISIONS.md).

**Tests:** `scripts/verify-event-scout-ranking.mjs` — 24/24 (parse, window/
well-formedness filter, dedupe, time parsing, fit scoring, rank ordering +
earliest-date tiebreak, format, and mock-LLM `findEvents` for the yoga/NO_EVENTS/
walking-cache paths). Regressions green: verify-toolcalls 28/28,
verify-behavioural-changes 51/51.

**Live note:** the web-search model is still picked at deploy via the existing
`scripts/verify-event-scout.mjs` (Plan 031); `EVENT_SCOUT_MODEL` stays off until
then. The cache path needs no model and is fully exercised. F2 reuses the proven
emoji reply format, so live scout behaviour is preserved — only selection improved.
