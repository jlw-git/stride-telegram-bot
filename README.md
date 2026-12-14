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
2. **Get an OpenRouter API key** at [openrouter.ai/keys](https://openrouter.ai/keys). Use a dedicated key and set its credit limit to US$2 with a monthly reset. The production configuration and example environment select Gemini 3.5 Flash Lite for coaching and writing, GPT-6.1 Terra for classification, and Sonar Pro for event searches. Once the key reaches its limit, paid model calls stop until the next reset.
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

- `/calendar` — see how to import the saved calendar file or request another copy.
- `/groups walking in Bedok` — request a nearby group. You can also ask in a regular message.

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

## Weekly usage scorecard

Run `npm run usage:weekly` with Wrangler KV read access to count recorded exchanges across 13 Singapore calendar weeks. For local sessions, run `npm run usage:weekly -- --local`. Use `--as-of YYYY-MM-DD` to set a cutoff and `STRIDE_TEST_CHAT_IDS` to exclude comma-separated test chat IDs. The report prints aggregate counts of active, first-observed and returning chats. It runs from the command line without calling a model.

## Reply speed and diagnostics (Plan 060)

`COACH_REASONING` and `COACH_PROVIDER_SORT` configure only the main coaching
request, in `.env` locally or Worker environment variables. Defaults remain
`low` and `default`; the supplied Worker config explicitly selects `low` and
`latency` after the Plan 060 comparison. Safety classifiers keep their own
reasoning and provider settings. `COACH_REASONING=none` requires a model/provider that supports it and
a passing quality evaluation. Lower latency alone is not sufficient: missing
schedule details must still be clarified.

`COACH_FAST_TEXT=on` enables an eight-second conversational attempt with
reasoning off and default provider routing. Only concise text and choices can
finish that attempt. Proposed calendar, profile or stage changes, unusable
output and exposed planning text fall through to the configured reasoning
request within the same 25-second total budget. Confirmations and active edits
use reasoning directly. The Worker enables this after Plan 061's live follow-up
comparison; local defaults keep it off. Set it to `off` to roll back.

`reply_timing` logs correlate stages by `trace_id`: `queue_wait`,
`storage_prepare`, `safety_classify`, `trajectory_classify` when eligible,
`prompt_prepare`, `coaching_fast_text` when enabled, `coaching`, `first_reply`,
`chat_locked` and `turn_total`. Recognized busy-help replies emit
`coaching_fast_path`; `coaching_recovery` identifies an acknowledged model
failure with retained input and must not be scored as a normal answer.
`llm_attempt` records duration, retry attempt, provider, finish reason, and token
usage, including reasoning and cache counts when supplied. These new metrics
exclude message/profile contents; absent usage is logged as null. `first_reply`
means successful Telegram delivery, excluding cosmetic choice echoes. It is
not time to first model token. `turn_total` includes optional follow-ups.

Typing starts before processing and never blocks it. Runtime prompts omit
developer-only AGENTS sections. Interactive retrieval reads the newest 30
archives with four reads at a time and skips unmatchable queries. Optional
event discovery and memory model calls release the conversation lock; results
are revalidated before use. This unblocks concurrent production webhooks.
Local grammY long-polling still dispatches updates sequentially, so event
discovery can delay its next update at the runner level.

Run a synthetic-only live coaching comparison with
`node scripts/benchmark-coaching-latency.mjs`, or use `--dry-run` to build the
fixtures without model calls. Reports and frozen prompts go under ignored
`tmp/coaching-latency/`. Add `--followup <initial-output-directory>` for five
additional low-reasoning/latency-routing calls against those frozen inputs.
See [Plan 060](plans/060-reply-latency.md) for results
and verification limits.

## Project layout

The system prompt is **assembled from four markdown files on every LLM call**:

| File | Scope | Role |
|---|---|---|
| `AGENTS.md` | shared, project root | Runtime rules injected; developer-only sections excluded. IDE assistants read the full file. |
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


### Webhook authentication rollout

Generate a random secret (for example `openssl rand -hex 32`) and save it as
`TELEGRAM_WEBHOOK_SECRET` in ignored `.env`. Set the identical value using
`npx wrangler secret put TELEGRAM_WEBHOOK_SECRET`. Never commit the value.
Before deploying this change, run `npm run set-webhook -- https://<your-worker-url>`
to register the secret with Telegram, then deploy the authenticated Worker.
Registration preserves pending updates. The updated Worker returns 503 if the
secret is missing/invalid and 403 for missing/wrong headers, before any chat or
KV work. Local long-polling does not require this secret. For rotation, coordinate
registration and Worker secret changes; mismatches reject delivery until both agree.
