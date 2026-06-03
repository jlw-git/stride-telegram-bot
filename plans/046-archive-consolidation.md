# Plan 046 — Memory agent: consolidate historical archives

> Post-completion refinement of F4 ([Plan 040](040-memory-agent.md), [DT29](../DECISIONS.md)).
> F4 distilled only the *current* day's log; the archived daily files were left
> as backup. This folds them into durable Notes too.

## Context

`consolidateMemory` distils today's `MEMORY.md`; the `memory/YYYY-MM-DD.md`
archives (now readable via F4b's `readArchives`) still hold durable facts nothing
ever surfaced.

## Changes ([`memoryAgent.js`](../memoryAgent.js), [`chatStore.js`](../chatStore.js), [`scheduler.js`](../scheduler.js))

- **`consolidateArchives(chatId, llm, model, opts)`** — reads archives via
  `readArchives`, processes up to `maxDays` (default 5) not-yet-consolidated days
  per run (bounded so a long history doesn't distil all at once), distils, merges
  into Notes, and stamps `archives_consolidated_through` (newest processed date).
  Returns `up_to_date` once caught up — no reprocessing.
- **`chatStore`** gains `archives_consolidated_through` state +
  `markArchivesConsolidated`.
- **Scheduler** `maybeConsolidateMemory` now calls `consolidateArchives` after the
  current-day pass (same `MEMORY_AGENT` gate, ~daily cadence).

## Verification

`scripts/verify-memory-agent.mjs` extended: no-archives case, end-to-end
consolidation of two archive days into Notes, state stamped through the newest
date, and a second run returning `up_to_date` (no reprocessing).

## Status
✅ **Built & verified** (2026-06-02). verify-memory-agent 26/26; full suite
green. Recorded in [DT33](../DECISIONS.md).
