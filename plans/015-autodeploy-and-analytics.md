# Plan 015 — GitHub auto-deploy + Worker analytics

**Date:** 2026-05-02
**Status:** Implemented

## Goal

Two quality-of-life improvements now that the Worker is live:

1. **GitHub auto-deploy** — `git push main` triggers a Cloudflare Workers Build, so deploys don't require a local `npm run deploy`.
2. **Worker analytics** — structured `console.log` events at key scheduler moments, viewable via `wrangler tail` or the Cloudflare Logs UI.

## Decisions

**DT18 — Workers Builds for CI/CD**
Use Cloudflare Workers Builds (GitHub integration) over other CI options (GitHub Actions + wrangler, Render, etc.). It's zero-config beyond dashboard setup, has no extra billing, and shares the same `wrangler.toml` config already in the repo.

**DT19 — `console.log` structured events, not Analytics Engine**
Workers Analytics Engine supports custom time-series metrics but requires schema setup and quota management. For a single-user bot, `console.log(JSON.stringify(...))` captured in Workers Logs is sufficient. Revisit if usage grows to multiple users with reporting needs.

## Code changes

### `wrangler.toml`
Added `[build]` section so Workers Builds knows what to run before deploying:
```toml
[build]
command = "npm run bundle-prompts"
```
This embeds AGENTS.md + SOUL.md before `wrangler deploy` runs.

### `scheduler.js`
Added `log(event, data)` helper (outputs `JSON.stringify({ts, event, ...data})`).
Events logged:
- `tick` — every cron invocation, includes `chatCount`
- `tick_error` — per-chat scheduler error, includes `chatId` and `error` message
- `reminder_pre` — pre-activity reminder sent, includes `chatId`, `activity`, `scheduled`
- `reminder_post` — post-activity check-in sent, includes `chatId`, `activity`
- `reminder_weekly` — weekly nudge sent, includes `chatId`

## Dashboard setup for Workers Builds (your turn)

1. Go to [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages**
2. Click **stride-telegram-bot** → **Settings** → **Builds**
3. Click **Connect to Git** → authorize GitHub → select the `stride-telegram-bot` repo
4. Configure:
   - **Branch:** `main`
   - **Build command:** *(leave blank — handled by `[build]` in wrangler.toml)*
   - **Deploy command:** *(leave blank — Cloudflare uses wrangler deploy automatically)*
5. Save. From now on, every `git push origin main` triggers a deploy automatically.

## Viewing logs

Real-time (tail):
```bash
wrangler tail --format pretty
```

In the dashboard: **Workers & Pages → stride-telegram-bot → Logs**

Each scheduled tick will emit a line like:
```json
{"ts":"2026-05-02T08:15:00.000Z","event":"tick","chatCount":1}
```
And when a reminder fires:
```json
{"ts":"2026-05-02T08:15:00.000Z","event":"reminder_pre","chatId":"123456","activity":"Evening walk","scheduled":"2026-05-02"}
```

## Out of scope

- **Workers Analytics Engine** — overkill at this scale; revisit for multi-user reporting.
- **Alerting on errors** — Cloudflare dashboard shows error rate; email alerts configurable if needed.
