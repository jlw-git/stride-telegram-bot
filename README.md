# Stride — Telegram Bot

[![tests](https://github.com/jlw-git/stride-telegram-bot/actions/workflows/test.yml/badge.svg)](https://github.com/jlw-git/stride-telegram-bot/actions/workflows/test.yml)

Telegram-native version of [Stride](../stride-prototype), the AI health coach for Singapore residents.

Run the offline verification suites with `npm test` (also run in CI on every push and PR). Model and Telegram calls are mocked in the plan-interaction checks.

Reliability checks also exercise the real Worker entrypoint and SDKs with
synthetic transport/storage faults: slow responses, stalled bodies, concurrent
updates, provider cooldowns and failed button feedback. See
[Plan 058](plans/058-production-boundary-fault-tests.md) for reproduced bugs,
fixes and verification limits.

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

- `/start` — welcome and direct planning action; preserves your profile and saved plan
- `/plan` — view your saved plan, change the time, make it easier, or report a due activity completed
- `/profile` — view and edit your profile
- `/reset` — explicitly clear your profile and conversation and start fresh

The active frontend is Telegram. Plan cards use a compact activity-first layout,
with confidence choices on the calendar attachment and contextual actions at
`/plan`. The user still needs to import the `.ics` into their calendar; file
delivery is not a verified calendar save. See [Plan 055](plans/055-commitment-product-and-telegram-design.md)
for the product review and synthetic verification scope.

Calendar delivery failures expose **Retry calendar** at `/plan`; retries keep
the original saved date and do not create another activity. Calendar dates,
durations and reminder windows use explicit Singapore time. The regression
suites cover pending-flow safety routing, refusal, completion, delivery recovery
and reminder/edit collisions. See the [verification record](docs/verification-2026-09-07.md)
for fixes, evidence and remaining demo limitations.

## Optional: tool-calling mode (Plan 036)

`COACH_TOOLCALLS=on` makes the coaching model express side effects (Week Card,
onboarding saves, TTM shift, buttons) as structured **tool calls** instead of
text markers — see [`docs/agentic-roadmap.md`](docs/agentic-roadmap.md). It needs
a tool-capable model: the default free model does **not** emit tool calls, so
also set `OPENROUTER_MODEL` to a verified one (e.g. `openai/gpt-oss-20b:free`).
Verify any model first with `node scripts/verify-toolcalls.mjs`. Off by default —
the marker path stays in production until you flip it.

## Project layout

The system prompt is **assembled from four markdown files on every LLM call**:

| File | Scope | Role |
|---|---|---|
| `AGENTS.md` | shared, project root | Workspace rules. Read by both the runtime LLM and IDE assistants (Claude Code, Cursor). |
| `SOUL.md` | shared, project root | Stride's personality, conversation flow, and boundaries. |
| `sessions/<chatId>/USER.md` | per chat | Profile + freeform notes about the user. |
| `sessions/<chatId>/MEMORY.md` | per chat | Current-day conversation log. |

At midnight (lazy: checked on the first message after the date changes), each chat's `MEMORY.md` is archived to `sessions/<chatId>/memory/YYYY-MM-DD.md` and a fresh `MEMORY.md` is started.

## What's LLM vs what's rules-based

Stride is a rules-shaped LLM coach. Safety-critical or deterministic surfaces are hardcoded; the conversation voice and reasoning are model-generated. See [PRD §5.13](PRD.md) for the full table.

**LLM-driven:** main coaching conversation (Stages 0–3, onboarding, pivot framing, completion language), Week Card JSON + `[BTN:]` / `[TTM:]` / `ONBOARD_COMPLETE:` markers, [Safety Layer 2 classifier](safetyClassifier.js), [check-in completion fallback](safetyClassifier.js:132), and the [HPB/OnePA event scout](eventScout.js).

**Rules-based:** [Layer 1 crisis regex](crisisFilter.js) + hardcoded SG helplines, [Layer 2 response copy](safetyClassifier.js:74), [`.ics` generation](weekCard.js), [in-process scheduler](scheduler.js) and reminder copy (DT12), regex helpers in [app.js](app.js) (`FRICTION_RE`, `GP_REPORT_RE`, `detectCompletion`, pivot accept/decline, appointment-date parsing), [pivot substitute generation](app.js:96) (`computePivot`), [onboarding gate](prompts.js), profile/`pending_action` state machine, [system prompt assembly](prompts.js), memory truncation + daily rollover, activity ledger, ablation arm assignment, [progress report PDF](report.js), and the allowlist.

The pivot flow is a hybrid: substitute computed by rule, offer language generated by the LLM.

## How it differs from the web app

| | Web app | Telegram bot |
|---|---|---|
| Persistence | `localStorage` | per-chat markdown in `sessions/<chatId>/` |
| Week Card | rendered HTML | formatted text + `.ics` attachment |
| Event suggestion | inline link in chat | inline markdown link |
| API key | user-supplied via UI | server-side `.env` |
| LLM provider | Anthropic SDK direct | OpenRouter (OpenAI-compatible) |

## Source of truth

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — how the system runs: deployment modes, the message-handling pipeline, the LLM-component inventory, and the workflow → AI map. The "how it's built" layer, complementing the product/decision docs below.
- [`PRD.md`](PRD.md) — current product requirements (3-stage flow, success metrics, safety guardrails, roadmap). Update this first when requirements change, then mirror behavior into `SOUL.md`.
- [`DECISIONS.md`](DECISIONS.md) — decision log. D-numbers (D3, D4, D5, D6, D7, D11, D13, D19, D22, D23, D24, D32, D36, D37, D40) are carried over from the web prototype era; DT1+ are bot-specific.
- [`AGENTS.md`](AGENTS.md) — workspace rules. Read by both the runtime LLM and IDE assistants (Claude Code, Cursor).
- [`SOUL.md`](SOUL.md) — personality, conversation flow, and boundaries. This is what the LLM reads on every turn.

The earlier web prototype at [`../stride-prototype/`](../stride-prototype/) is now a frozen reference (banner at the top of its `PRD.md` and `DECISIONS.md`). It captures Sprints 1–7 of the web app and the original D1–D40 decisions. Do not edit it for new requirements — bring them here instead.
