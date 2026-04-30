# Stride — Telegram Bot

Telegram-native version of [Stride](../stride-prototype), the AI health coach for Singapore residents.

## Setup

1. **Create a bot** with [@BotFather](https://t.me/BotFather) on Telegram → copy the token.
2. **Get an OpenRouter API key** at [openrouter.ai/keys](https://openrouter.ai/keys). The default model is `nvidia/nemotron-3-nano-30b-a3b:free` (free tier — 20 req/min, 200 req/day across all `:free` models). Override with `OPENROUTER_MODEL` in `.env` to use a different free or paid model.
3. **Configure env**:
   ```bash
   cp .env.example .env
   # fill in TELEGRAM_BOT_TOKEN and OPENROUTER_API_KEY
   ```
4. **Install + run**:
   ```bash
   npm install
   npm start          # or `npm run dev` for auto-reload
   ```

## Commands

- `/start` — clear profile and begin a fresh check-in
- `/reset` — same as `/start`

## Project layout

The system prompt is **assembled from four markdown files on every LLM call**:

| File | Scope | Role |
|---|---|---|
| `AGENTS.md` | shared, project root | Workspace rules. Read by both the runtime LLM and IDE assistants (Claude Code, Cursor). |
| `SOUL.md` | shared, project root | Stride's personality, conversation flow, and boundaries. |
| `sessions/<chatId>/USER.md` | per chat | Profile + freeform notes about the user. |
| `sessions/<chatId>/MEMORY.md` | per chat | Current-day conversation log. |

At midnight (lazy: checked on the first message after the date changes), each chat's `MEMORY.md` is archived to `sessions/<chatId>/memory/YYYY-MM-DD.md` and a fresh `MEMORY.md` is started.

## How it differs from the web app

| | Web app | Telegram bot |
|---|---|---|
| Persistence | `localStorage` | per-chat markdown in `sessions/<chatId>/` |
| Week Card | rendered HTML | formatted text + `.ics` attachment |
| Event suggestion | inline link in chat | inline markdown link |
| API key | user-supplied via UI | server-side `.env` |
| LLM provider | Anthropic SDK direct | OpenRouter (OpenAI-compatible) |

## Source of truth

- [`PRD.md`](PRD.md) — current product requirements (3-stage flow, success metrics, safety guardrails, roadmap). Update this first when requirements change, then mirror behavior into `SOUL.md`.
- [`DECISIONS.md`](DECISIONS.md) — decision log. D-numbers (D3, D4, D5, D6, D7, D11, D13, D19, D22, D23, D24, D32, D36, D37, D40) are carried over from the web prototype era; DT1+ are bot-specific.
- [`AGENTS.md`](AGENTS.md) — workspace rules. Read by both the runtime LLM and IDE assistants (Claude Code, Cursor).
- [`SOUL.md`](SOUL.md) — personality, conversation flow, and boundaries. This is what the LLM reads on every turn.

The earlier web prototype at [`../stride-prototype/`](../stride-prototype/) is now a frozen reference (banner at the top of its `PRD.md` and `DECISIONS.md`). It captures Sprints 1–7 of the web app and the original D1–D40 decisions. Do not edit it for new requirements — bring them here instead.
