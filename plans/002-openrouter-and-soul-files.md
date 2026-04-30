# Plan 002 — OpenRouter + AGENTS/SOUL/USER/MEMORY split

**Date:** 2026-04-30
**Status:** Implemented

## Goal

Two changes in one pass:

1. **Swap Anthropic SDK → OpenRouter** (OpenAI-compatible). Default to a free model so dev runs cost nothing; overridable for production.
2. **Restructure the system prompt** as four markdown files (`AGENTS.md` + `SOUL.md` shared, `USER.md` + `MEMORY.md` per chat) assembled at request time, instead of being constructed in code.

## Decisions

- **Why OpenRouter:** free-tier default (`nvidia/nemotron-3-nano-30b-a3b:free`, 20/min · 200/day across all `:free` models) means we can iterate end-to-end without burning credit. Trivial to swap later by setting `OPENROUTER_MODEL` to a paid model — same API surface.
- **Why the 4-file split:** makes personality, user state, and conversation log separately editable and human-readable. Daily archived `MEMORY.md` doubles as a journal-style trail. Adopting `AGENTS.md` (industry-standard name) means future IDE assistants like Cursor pick up workspace rules without us having to maintain a second file.
- **Multi-user from the start:** files split into shared (`AGENTS.md`, `SOUL.md` at project root) and per-chat (`sessions/<chatId>/USER.md`, `MEMORY.md`, `memory/`). System prompt is assembled per request — 4 file reads, all small, no measurable latency cost.
- **System prompt as the carrier of history:** `MEMORY.md` is included inside the `system` role, and only the current user message goes in `messages`. Simpler than rebuilding role-tagged history; matches the "files assembled into the system prompt" framing.
- **Lazy daily rollover:** on each incoming message, check the `<!-- started: YYYY-MM-DD -->` header. If it predates today, rename the file into `memory/` and start fresh. No cron, no scheduler.
- **Onboarding stays in-prompt:** `SOUL.md` instructs the model to onboard if `USER.md` Profile is blank, and to emit `ONBOARD_COMPLETE: {...}`. `bot.js` extracts the JSON and writes it into `USER.md` via `chatStore.writeUserProfile()`.
- **PRD update skipped intentionally:** this is an architecture refactor, not a product-logic change. Coaching content in `SOUL.md` is a verbatim port of `prompts.js`, which itself was a port of `stride-prototype/index.html buildBaseSystemPrompt()`. PRD remains the source of truth.

## Files changed

- **New:** `AGENTS.md`, `SOUL.md`, `chatStore.js`, this plan.
- **Deleted:** `CLAUDE.md` (content folded into `AGENTS.md`), `storage.js` (replaced by `chatStore.js`).
- **Rewritten:** `bot.js` (OpenAI SDK + chatStore), `prompts.js` (file assembly + time context only).
- **Updated:** `package.json` (`@anthropic-ai/sdk` → `openai`), `.env.example` (OpenRouter keys + model), `.gitignore` (per-chat folder layout), `README.md`.

## Out of scope (next iterations, mostly carried over from plan 001)

- HPB/OnePA event web search — needs OpenRouter tool-use mapping, harder than the Anthropic version
- Demo mode (canned responses for testing without API calls)
- Inline keyboard for "change of mind" quick actions
- Webhook deployment (Vercel/Cloudflare/Fly)
- Crisis keyword pre-filter (defense-in-depth, mirrors `index.html:2131`)
- Profile editing commands (`/profile`, `/interests`)
- `MEMORY.md` truncation strategy — currently grows unbounded within a day. If a chat is chatty, the system prompt could balloon. Likely fix: cap to last N exchanges in the prompt while keeping the full file on disk.

## Test plan (manual)

1. `npm install`, verify `openai` installed and `@anthropic-ai/sdk` removed.
2. `npm start` — should log `Stride bot running on model nvidia/nemotron-3-nano-30b-a3b:free`.
3. Message the bot from the allowlisted Telegram account. First message should:
   - create `sessions/<chatId>/{USER.md, MEMORY.md, memory/}` on disk
   - kick off onboarding (since USER.md Profile is blank)
4. Walk through onboarding (name → neighbourhood → interests → activity options).
5. After Stage 4, verify:
   - `USER.md` Profile section is filled in
   - `MEMORY.md` contains date-stamped exchanges with `## YYYY-MM-DD HH:MM` headings
   - Week Card message + `.ics` attachment received
6. Send `/reset` → `USER.md` and `MEMORY.md` reset to templates; archive folder preserved.
7. Manually edit the `<!-- started: -->` line in `MEMORY.md` to yesterday's date, send a message → confirm rollover into `memory/<that-date>.md` and a fresh `MEMORY.md` starts.

## Known limitations of the free model

`nemotron-3-nano-30b-a3b:free` is much weaker than Sonnet 4.6 at:

- Following the Week Card JSON schema exactly (extra keys, missing keys, malformed JSON)
- Singapore-localised tone (it may default to generic / American phrasing)
- Sticking to the 80-word cap

`weekCard.extract()` is defensive — malformed JSON is silently dropped — but if Week Cards rarely render, that's the model, not the bot. Switch `OPENROUTER_MODEL` to e.g. `anthropic/claude-sonnet-4.6` to compare.
