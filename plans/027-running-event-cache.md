---
plan: 027
title: running.sg race calendar + SG running/walking clubs (cached)
status: shipped
---

## Problem

Plan 026 event scout fires a live Perplexity search after every Week Card. For
running activities this is overkill — Singapore race calendars are published
months in advance and change slowly. A weekly scrape is cheaper, faster, and
gives richer results (actual upcoming races + club meetups) without burning
LLM quota on every Week Card.

## Design

**Two data sources:**
1. **running.sg race calendar** — scraped weekly. `scrapeRunning.js` fetches
   `https://running.sg/races-in-singapore/`, extracts events via JSON-LD
   structured data (primary) or HTML regex (fallback). Stored as
   `_cache/running-events.json`.
2. **Curated Singapore clubs** — `clubs.js` static module. Includes running
   clubs (Straits Runners, Run Society, Night Owls, Singapore Hash) and
   walking clubs (Walk Singapore, Nature Society walks). No scraping needed —
   club schedules are stable across months.

**Activity detection:** `eventScout.findEvents()` checks whether the activity
is running- or walking-type via a keyword list. If yes → cache lookup. If no
→ Perplexity live search (unchanged from Plan 026).

**Cache refresh:** Weekly, via a new `maybeScrapeRunningEvents(now)` call
added to `scheduler.tick()`. Fires on Sundays (day 0) if cache is ≥ 7 days old.
No-op if the cache is fresh. Scrape errors log a warning and leave the stale
cache in place — stale beats empty for a low-stakes event suggestion.

**Storage key:** `_cache/running-events.json` — underscore prefix distinguishes
global cache from per-chat keys. Uses the same storage backend (KV in Workers,
filesystem in local dev).

**Output format:** Matches D6 (single inline link, conversational tone).
Races: one upcoming race if date is within 60 days.
Clubs: one nearby club based on user's neighbourhood or general area.

## Changes

### scrapeRunning.js (new)
- `scrapeRaces()` → array of `{ name, date, dateStr, location, url }`
- Tries JSON-LD (`<script type="application/ld+json">`) first
- Falls back to regex on `<article>` / `<h2 class="...">` blocks
- 5-second fetch timeout; any error returns `[]`
- Note: HTML selectors may need tuning after first real scrape run

### clubs.js (new)
- Static export `CLUBS` array: 8 curated SG running/walking clubs
- Each entry: `{ name, type, schedule, areas, level, url }`

### chatStore.js
- `RUNNING_CACHE_KEY = "_cache/running-events.json"`
- `readRunningCache()` → `{ scrapedAt, events }` or null
- `writeRunningCache(events)` → writes with current timestamp

### scheduler.js
- Import `scrapeRaces` from `./scrapeRunning.js`
- Import `readRunningCache`, `writeRunningCache` from `./chatStore.js`
- `maybeScrapeRunningEvents(now)` — fires Sunday if cache ≥ 7d stale
- Called from `tick()` (global, not per-chat)

### eventScout.js
- `RUNNING_KEYWORDS`, `WALKING_KEYWORDS` — activity type detection
- `findRunningEvent(activity, location)` — checks scraped race cache, picks
  one upcoming race within 60 days; falls back to a relevant club suggestion
- `findEvents()` — routes to `findRunningEvent` for running/walking, else
  Perplexity as before
