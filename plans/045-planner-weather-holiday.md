# Plan 045 — Planner: weather + public-holiday inputs

> Post-completion refinement of F3 ([Plan 038](038-proactive-weekly-planner.md), [DT27](../DECISIONS.md)).
> The "weather and public holidays" inputs the F3 sketch named but deferred.

## Context

The weekly planner reasons over ledger + TTM, but ignored two contextual signals:
nudging on a public holiday reads oddly, and a wet week is worth acknowledging in
the opening (frame around something rain can't derail).

## Changes ([`weeklyPlanner.js`](../weeklyPlanner.js), [`scheduler.js`](../scheduler.js))

- **Public holidays** — `SG_PUBLIC_HOLIDAYS` (hardcoded SG 2026 set; lunar/Islamic
  dates approximate, **verify annually**) + pure `isPublicHoliday(date)`.
  `decideWeeklyNudge({ …, holiday })` returns `{ send:false, reason:"public_holiday" }`
  on a holiday — another "decide *not* to message" win. Scheduler passes
  `isPublicHoliday(now)`.
- **Weather** — `getWeather(fetcher)` hits the free, key-less data.gov.sg 2-hour
  forecast; returns `{ wet }` or `null` on any failure (best-effort). 
  `chooseNudgeOpening({ …, weather })` adds a `weather_indoor` opening on a wet
  week — **lower priority** than ledger signals (a streak still beats weather).
  Scheduler fetches once per nudge (rare event).

## Verification

`scripts/verify-weekly-planner.mjs` extended: holiday detection, holiday →
skip, wet → `weather_indoor` (but streak wins), and `getWeather` parsing
(rain → wet, dry → not, error → null) with a mock fetcher.

## Status
✅ **Built & verified** (2026-06-02). verify-weekly-planner 25/25; full suite
green. Recorded in [DT33](../DECISIONS.md).
