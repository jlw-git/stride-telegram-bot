---
plan: 026
title: HPB/OnePA event suggestion via tool-use (web search)
status: shipped
---

## Problem

After a Week Card is generated, Stride only plans a solo activity. Singapore has
rich group fitness infrastructure (HPB ActiveSG, OnePA community clubs, PA Sports)
but Stride never surfaces it. A live event suggestion adds real local value and
differentiates the bot from generic wellness tools.

## Design

**Separate scout call, not inline tool-use.** The main coaching LLM never sees
untrusted web content. A secondary "scout" LLM call uses a web-search-capable
model (default: `perplexity/llama-3.1-sonar-large-128k-online` via OpenRouter)
to find relevant events, then its output is validated before being relayed to the
user.

**Opt-in via env var.** `EVENT_SCOUT_MODEL` enables the feature (defaults to the
Perplexity sonar model). Set to `off` to disable. Not set at all → feature is
active with the default model. No new API key required — OpenRouter already has
Perplexity models.

**Tight output validation.** Scout response must be ≤ 400 chars and contain at
least one emoji marker (📅, 📍, 🔗, 🏃). Anything that doesn't match is silently
dropped. This prevents garbled web content or injected instructions from reaching
the user.

**Non-blocking.** `findEvents` errors are caught and logged as warnings. A scout
failure never blocks the Week Card delivery. Follow-up message is sent only if an
event was found.

## Changes

### eventScout.js (new)
- `SCOUT_SYSTEM` prompt — constrained output format, Singapore-specific sources
- `isValidEventResponse(text)` — format + length guard
- `findEvents(activity, location, llm, scoutModel)` → formatted string or null

### app.js
- Import `findEvents` from `./eventScout.js`
- Update `registerHandlers` to accept `scoutModel` (5th optional param)
- After Week Card ICS/text is sent, call `findEvents(card.activity, card.location, llm, scoutModel)`
- If non-null result, send follow-up reply with gentle framing

### bot.js
- Read `EVENT_SCOUT_MODEL` env var (default `perplexity/llama-3.1-sonar-large-128k-online`)
- Pass to `registerHandlers`

### worker.js
- Same: read `env.EVENT_SCOUT_MODEL`, pass to `registerHandlers`

## Environment variables

| Var | Default | Effect |
|-----|---------|--------|
| `EVENT_SCOUT_MODEL` | `perplexity/llama-3.1-sonar-large-128k-online` | Scout model slug. Set `off` to disable. |
