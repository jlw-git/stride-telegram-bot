# Plan 044 — Event-scout refinements: TTM ranking + live URL re-fetch

> Post-completion refinement of F2 ([Plan 037](037-agentic-event-scout.md), [DT26](../DECISIONS.md)).
> The two items deferred as out-of-scope when F2 shipped.

## Context

F2 ranks candidates by source / area / time-of-day / recency, but ignored two
things flagged at the time: (1) the user's TTM stage — an early-stage user
shouldn't be pushed a competitive race; (2) link liveness — an LLM-sourced event
URL might already be dead.

## Changes ([`eventScout.js`](../eventScout.js))

- **TTM-aware scoring** in `scoreCandidate`: early stages (Precontemplation /
  Contemplation) — or a low recent confidence (<5) — favour curated **clubs**
  (+30) over competitive **races** (−30); later stages (Action / Maintenance)
  boost races (+10). The swing exceeds the race/club base gap so it actually
  flips the preference. `findEvents` accepts `opts.ttmStage` / `opts.confidence`;
  [`app.js`](../app.js) passes `profile.ttmStage`.
- **Live URL re-fetch** — `verifyUrlsLive(candidates, fetcher)` drops candidates
  whose link is provably dead (404/410); a network error or timeout **keeps** the
  candidate (best-effort, never punish a flaky probe). Gated by `opts.verifyUrls`
  so the cache path stays zero-latency; the bot enables it for the scout.
  `fetcher` is injectable for tests.

## Verification

`scripts/verify-event-scout-ranking.mjs` extended: TTM fit (club > race early,
race boost late, low-confidence behaves like early), and `verifyUrlsLive`
(404/410 dropped, 200 kept, network-error kept) with a mock fetcher.

## Status
✅ **Built & verified** (2026-06-02). verify-event-scout-ranking 31/31; full
suite green. Recorded in [DT33](../DECISIONS.md).
