# Plan 014 — Cloudflare Workers deploy with webhooks

**Date:** 2026-05-02
**Status:** Implemented (code) — awaiting first deploy

## Goal

Move the bot from "Node process running on the dev laptop" to "Cloudflare Worker that fires 24/7." The scheduler features from plan 009 (pre-activity reminder, post-activity check-in, weekly nudge) only deliver value if the bot is reachable when the user isn't at their dev box. Cloudflare Workers + KV + cron is the right shape for a webhook-driven bot at this scale.

## Decisions

See DECISIONS.md DT17 (and sub-decisions DT17.1–DT17.3). Headlines:

- **Bridge, don't fork.** Both `bot.js` (local) and `worker.js` (Workers) share `app.js` (handlers), `chatStore.js` (data), `prompts.js` (prompt assembly), `scheduler.js` (`tick`), `weekCard.js`, `crisisFilter.js`. ~95% shared.
- **Storage abstraction** behind `storage.js` — `fsStorage` for local, `kvStorage` for Workers. Set once at startup.
- **Bundled prompts** — `scripts/bundle-prompts.mjs` embeds AGENTS.md + SOUL.md as JS strings at deploy time. Local dev still reads from disk so live edits work.
- **Scheduler split** — `tick()` exported; `startScheduler()` (with `setInterval`) only used by local. Workers driven by `*/15 * * * *` cron in `wrangler.toml`.
- **Start fresh on Cloudflare KV** — no migration of local session data (per user confirmation).

## Files

**New:**

- `storage.js` — interface module with `setStorage`/`storage()`.
- `fsStorage.js` — backend for local Node, writes under `sessions/`.
- `kvStorage.js` — backend factory `makeKvStorage(kv)`, prefixes all keys with `chats/`.
- `app.js` — handler wiring extracted from `bot.js`. Exports `registerHandlers(bot, llm, model, allowList)` and `processUserText(...)`.
- `worker.js` — Cloudflare Worker entrypoint. `fetch` (webhook) and `scheduled` (cron) handlers.
- `wrangler.toml` — Worker config: KV binding, cron, vars, compatibility flags.
- `scripts/bundle-prompts.mjs` — generates `bundledPrompts.js`.
- `scripts/set-webhook.mjs` — one-shot to point Telegram at the Worker URL.
- `scripts/unset-webhook.mjs` — escape hatch back to long-polling.
- `bundledPrompts.js` — auto-generated, gitignored.

**Refactored:**

- `chatStore.js` — every fs call now goes through `storage()`. Same external API (so callers in `app.js` are unchanged), just routed through the abstraction.
- `prompts.js` — added `setBundledPrompts({agents, soul})`. `loadAgents()` / `loadSoul()` prefer bundled strings, fall back to disk read.
- `scheduler.js` — `tick` exported; `startScheduler` is now local-only.
- `bot.js` — slimmed to the local entrypoint: dotenv, fsStorage, OpenAI client, Bot, registerHandlers, bot.start, startScheduler.
- `package.json` — new scripts: `bundle-prompts`, `predeploy`, `deploy`, `wrangler-dev`, `set-webhook`, `unset-webhook`. wrangler added as devDep.
- `.gitignore` — adds `bundledPrompts.js`, `.wrangler/`, `.dev.vars`.

## Deploy checklist (your turn after this plan lands)

You said you've used wrangler before and confirmed `wrangler login` is in flight. Once that completes:

1. **Create the KV namespace.**
   ```bash
   wrangler kv namespace create stride_chats
   ```
   Copy the `id` from the output and paste it into `wrangler.toml` under `[[kv_namespaces]]` (replacing `REPLACE_WITH_KV_NAMESPACE_ID`).

2. **Set secrets.** Run each and paste the value when prompted:
   ```bash
   wrangler secret put TELEGRAM_BOT_TOKEN
   wrangler secret put OPENROUTER_API_KEY
   ```
   (Optional speed-up — fetch `getMe` once and stash as `BOT_INFO`:
   ```bash
   curl -s "https://api.telegram.org/bot<your-token>/getMe" | jq -c .result | wrangler secret put BOT_INFO
   ```
   Skips one API call on cold starts.)

3. **Set the allowlist** (optional but recommended). Edit `wrangler.toml` `[vars]`:
   ```toml
   ALLOWED_USER_IDS = "6441903816"
   ```

4. **First deploy.**
   ```bash
   npm run deploy
   ```
   This runs `npm run bundle-prompts` (regenerates `bundledPrompts.js`) and then `wrangler deploy`. Note the URL it prints — should be `https://stride-telegram-bot.<your-subdomain>.workers.dev`.

5. **Stop the local bot** (otherwise it'll fight the webhook for `getUpdates`):
   ```bash
   pkill -f "node.*bot.js"
   ```

6. **Point Telegram at the Worker:**
   ```bash
   npm run set-webhook -- https://stride-telegram-bot.<your-subdomain>.workers.dev
   ```
   Should print `{"ok":true,"result":true,"description":"Webhook was set"}`.

7. **Test in Telegram.** `/start`, walk through onboarding fresh (KV is empty), pick an activity, get a Week Card. Verify the message lands. The KV namespace will start populating; you can inspect with `wrangler kv key list --binding STRIDE_KV`.

## Switching back to local dev

If you want to iterate locally:

```bash
npm run unset-webhook   # tells Telegram to stop posting to the Worker
npm start               # back to long-polling
```

## Smoke-tested in this plan

- Local bot reboots cleanly with the new structure (`npm start` works).
- Storage abstraction passes per-chat read/write/delete/list operations.
- `bundledPrompts.js` generates with AGENTS=5796 chars, SOUL=8289 chars.

**Not yet tested (your part):**

- Actual `wrangler deploy` (we built the code; you'll run the deploy with the namespace + secrets).
- Webhook reception on the Worker (test by messaging the bot after `set-webhook`).
- Cron firing (check Cloudflare dashboard → your Worker → Cron Triggers → recent invocations).

## Out of scope

- **Worker analytics dashboard** (D38 from web app). Not yet ported. Worker has built-in metrics for request count + duration; can revisit if real usage is interesting enough to instrument.
- **Cloudflare ↔ GitHub auto-deploy** (Workers Builds). Easier to wire up once manual deploys are working — dashboard has a "Connect Git" flow.
- **Multi-region routing.** Workers run at the edge by default; for our use case (Singapore-only) the Cloudflare SG POP handles it.
- **Custom domain.** `*.workers.dev` is fine for v0. Custom domain via Cloudflare dashboard if/when we want one.
- **Migrating local sessions to KV.** Confirmed start-fresh; if needed later, a one-shot script can read each `sessions/<chatId>/{USER.md, MEMORY.md, state.json}` and write to KV via `wrangler kv key put`.
- **Durable Objects for stronger consistency.** KV's eventual consistency is fine for write-after-LLM-then-read-on-next-message. Revisit if a tight read-after-write loop ever appears.
