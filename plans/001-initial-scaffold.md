# Plan 001 — Initial Scaffold

**Date:** 2026-04-30
**Status:** Implemented

## Goal
Stand up a minimal Telegram bot that runs the same 5-stage Stride conversation flow as the web app, with Week Card rendering and calendar export.

## Decisions
- **Runtime:** Node.js 20 + ESM. Matches existing JS toolchain in `stride-prototype`.
- **Library:** `grammy` over `node-telegram-bot-api` (modern API, better TS support if we add it later, active maintenance).
- **Mode:** long-polling (`bot.start()`), not webhooks. Zero infra to run locally; switch to webhooks when we deploy.
- **Persistence:** per-chat JSON files under `sessions/`. Cheaper than SQLite for <50 users; trivial to migrate later.
- **Prompt:** ported verbatim from `index.html buildBaseSystemPrompt()` — no logic changes. Onboarding instructions, safety guardrails, stage flow all identical.
- **Week Card:** rendered as a Telegram Markdown message + `.ics` document attachment (no HTML cards in Telegram).

## Files
- `package.json`, `.env.example`, `.gitignore`
- `bot.js` — grammy handler, Claude call, allowlist middleware
- `prompts.js` — system prompt builder + time context
- `weekCard.js` — JSON block parser, message formatter, .ics builder
- `storage.js` — load/save/reset per-chat session
- `README.md`, `CLAUDE.md`

## Out of scope (next iterations)
- HPB/OnePA event web search (the web app uses `web_search_20250305`; needs porting + tool-use loop)
- Demo mode (canned responses for testing without API credit)
- Inline keyboard for "change of mind" quick actions
- Webhook deployment (Vercel/Cloudflare/Fly)
- Crisis keyword pre-filter (defense-in-depth, mirrors `index.html:2131`)
- Adaptive tone (history context — currently just sends raw history)
- Profile editing commands (`/profile`, `/interests`)

## Test plan (manual)
1. `npm install && cp .env.example .env` → fill keys.
2. `npm start`, open Telegram, message the bot.
3. Verify: onboarding asks name → location → interests, then offers options.
4. Verify: Week Card appears as Markdown message + `.ics` attachment downloads and imports cleanly into Calendar.
5. Verify: `/reset` clears profile and restarts onboarding.
6. Verify: change-of-mind mid-flow regenerates Week Card.
