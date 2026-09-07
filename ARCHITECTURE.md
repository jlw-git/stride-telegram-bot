# ARCHITECTURE.md — how Stride runs

This is the **"how it's built / how it runs"** layer. For *what* the product does
and *why* see [`PRD.md`](PRD.md); for the reasoning behind specific choices see
[`DECISIONS.md`](DECISIONS.md); for the runtime prompt contract see
[`AGENTS.md`](AGENTS.md) and [`SOUL.md`](SOUL.md).

## In one paragraph

Stride is a **stateful, rules-shaped conversational coach** — not an autonomous,
tool-using agent. Each user turn runs through a hand-written pipeline: a state
machine for multi-turn flows, a three-layer safety gauntlet, then a single LLM
call whose output is parsed for structured markers. Every model call is a
single-shot request triggered by a user message or the scheduler. There is **no
planning loop, no tool use, no autonomous decision-making** — the control flow is
code, and the LLM supplies conversation voice plus a few classifications.

## Deployment modes

The same core ([`app.js`](app.js)) runs in two shells:

| | Local dev | Production |
|---|---|---|
| Entry point | [`bot.js`](bot.js) (long-poll) | [`worker.js`](worker.js) (Cloudflare Workers webhook) |
| Storage | filesystem, `sessions/<chatId>/` ([`fsStorage.js`](fsStorage.js)) | Cloudflare KV ([`kvStorage.js`](kvStorage.js)) |
| Scheduler | in-process, 15-min tick | Worker cron |
| Prompts | read from disk | bundled at deploy ([`bundledPrompts.js`](bundledPrompts.js)) |

Telegram via [grammy](package.json); LLM calls via the OpenAI SDK pointed at
OpenRouter. Storage is abstracted behind [`storage.js`](storage.js).

The production webhook awaits the full handler and registers that same handled
promise with `ctx.waitUntil` for disconnect grace. grammY's separate 10-second
timeout is disabled: it could send a failure message while coaching continued.
LLM deadlines instead cover each complete request, including response-body
parsing. Overlapping duplicate update IDs share their in-flight work within an
isolate; KV claim failures return retryable HTTP 503 before coaching begins.
Actual handler errors are acknowledged with HTTP 200 after error recovery.
Both entrypoints use `telegramBot.js` to bound Telegram calls to 15 seconds;
local long polls request 10 seconds. LLM retries respect provider cooldowns,
and unusable model output is retried once before accepting effects (DT39/DT40,
Plans 057/058). Cross-isolate KV claims remain non-atomic.

DT42 adds per-update `reply_timing` and per-attempt `llm_attempt` metrics without
conversation content. Typing requests do not gate processing. Coaching-only
`COACH_REASONING`/`COACH_PROVIDER_SORT` tune inference independently of safety;
the supplied Worker config retains low reasoning and prefers latency. Runtime
prompt assembly removes developer-only AGENTS sections, reuses one profile
snapshot and bounds interactive retrieval to the newest 30 archives with four
concurrent reads. All SOUL rules and the recent conversation window remain.

Event discovery runs after calendar delivery outside the chat lock, then
rechecks the goal and interaction before sending. Memory maintenance similarly
holds the lock only for snapshots and validated commits. Both are awaited by
their original request/tick, preserving Worker lifetime. Local long-polling
still dispatches updates sequentially; weekly planner/report ordering and the
limits of isolate-local locking remain. See [Plan 060](plans/060-reply-latency.md).

## Message-handling pipeline

When a message arrives, `processUserText` → `processUserTextInner` in
[`app.js`](app.js) runs, under a per-chat lock that serializes concurrent updates:

1. **Housekeeping** — ensure chat files exist, archive yesterday's `MEMORY.md` on
   a new day, touch the last-active timestamp (drives nudges).
2. **Pending-action state machine** — if a multi-turn flow is mid-air
   (`edit_*`, `await_checkin`, `await_pivot_*`, `await_confidence`,
   `set_appointment_date`), handle it here. Returns early or falls through to
   coaching.
3. **Side-channel detection** — friction phrases ("too tired") arm the pivot
   flow; GP-report intent fires a PDF.
4. **Three-layer safety gauntlet** (see below) — any non-safe verdict replies
   with resources and stops before the coaching call.
5. **LLM coaching call** — assemble the system prompt from
   `AGENTS.md` + `SOUL.md` + per-chat `USER.md` + `MEMORY.md` + dynamic blocks
   ([`prompts.js`](prompts.js)), call the model with low-effort reasoning, retry
   on transient errors ([`llmRetry.js`](llmRetry.js)).
6. **Parse & persist** — extract Week Card JSON, onboarding / `[TTM:]` / `[BTN:]`
   markers ([`weekCard.js`](weekCard.js)); update profile and ledger; render the
   `.ics` file; fire the event scout; ask the confidence ruler; render inline
   buttons.

```
message ──▶ lock ──▶ housekeeping ──▶ pending-action machine ──▶ side-channels
        ──▶ safety L1/L2/L3 ──▶ LLM coaching call ──▶ parse & persist ──▶ reply
```

A separate **scheduler** ([`scheduler.js`](scheduler.js)) ticks every 15 min:
pre-activity reminder (T−1h), post-activity check-in (T+1h), weekly nudge
(Mon 8–12 if quiet ≥7d), auto-reports, and a Sunday refresh of the running.sg
race cache. Reminder copy is hardcoded; arm C suppresses proactive nudges.

## AI component inventory

Six LLM-driven components — **one generator plus five classifiers**. All are
single-shot calls; none use tools or loop.

| Component | File | Type | Model knob |
|---|---|---|---|
| Coaching conversation (the main loop) | [`app.js`](app.js) | Generator (1 call/turn) | `OPENROUTER_MODEL` |
| Safety **Layer 2** — per-message classifier (8 categories, L0–L3) | [`safetyClassifier.js`](safetyClassifier.js) | Classifier | `SAFETY_MODEL` (→ coaching model if unset) |
| Safety **Layer 3** — trajectory classifier (patterns across ~10 turns) | [`safetyClassifier.js`](safetyClassifier.js) | Classifier | `SAFETY_MODEL` |
| Check-in completion fallback ("did you do it?") | [`safetyClassifier.js`](safetyClassifier.js) | 3-class classifier | `SAFETY_MODEL` |
| Event scout — nearby group events | [`eventScout.js`](eventScout.js) | Web-search call (cache-first) | `EVENT_SCOUT_MODEL` (`off` to disable) |

Not in this table: the PDF report ([`report.js`](report.js)), the running.sg
scraper ([`scrapeRunning.js`](scrapeRunning.js)), and the curated clubs list
([`clubs.js`](clubs.js)) are all deterministic — no LLM.

**Is Stride agentic?** No, not in the modern sense — no function calling, no
planning, no autonomous loops. It is a sophisticated conversational system with
defense-in-depth safety; the model's structured-marker output is parsed by
hand-written code that drives every downstream action.

**Will it become agentic?** Selectively. The guiding rule ([DT24](DECISIONS.md))
is: *add agency where a wrong step is cheap and recoverable, and a rule or human
can catch it; keep it out of the irreversible, real-time, safety-critical path.*
The sequenced, feature-by-feature plan lives in
[`docs/agentic-roadmap.md`](docs/agentic-roadmap.md).

## Workflow → AI map

| Workflow | Trigger | AI? |
|---|---|---|
| Onboarding | `/start` or first message | **LLM** — collects profile via markers; gate is rules |
| Weekly check-in (Stages 0–3) | user or weekly nudge | **LLM** — all coaching copy + Week Card benefit |
| Negotiated pivot | friction / non-completion / low confidence | **Hybrid** — triggers + substitute by rule, rationale by LLM |
| TTM coaching | per turn | **Hybrid** — forward stage shift by LLM, regression from ledger by rule |
| Activity ledger | Week Card sent, check-in reply | **Hybrid** — regex fast-path, LLM fallback for ambiguity |
| Safety L1 | every message | **Rules** — crisis regex + hardcoded SG helplines |
| Safety L2 / L3 | every message / every ~5 safe turns | **LLM** classifiers |
| Event scouting | after Week Card | **Hybrid** — local cache first, web-search LLM fallback |
| Scheduled reminders | scheduler tick | **Rules** — hardcoded copy + timing |
| Progress reports | `/report` or schedule | **Rules** — ledger aggregation + PDF |

For the exhaustive line-by-line breakdown of what is LLM vs rules, see
[PRD §5.13](PRD.md) — not duplicated here.

## State model

State is plain per-chat files ([`chatStore.js`](chatStore.js)):

- `USER.md` — profile (name, location, interests, motivation, TTM stage, ablation arm) + notes
- `MEMORY.md` — current-day conversation log (archived to `memory/YYYY-MM-DD.md` at rollover)
- `state.json` — machine state (`pending_action`, pivots, reminders sent, L3 counter, report schedule, current goal)
- `ledger.json` — activity history (date, activity, completed, pivoted, arm, confidence)
- `safety_samples.jsonl` — L2/L3 verdicts captured for clinician review

## Cross-cutting systems

- **Defense-in-depth safety** — L1 crisis regex → **L1b medical-emergency regex
  (995)** → L2 per-message LLM classifier → L3 trajectory LLM classifier. The two
  deterministic regex layers (L1/L1b) are the reliable floor for the L3
  (life-critical) categories; the LLM layers **fail open** (errors/no-JSON →
  safe, now logged) and are best-effort — they were found *non-deterministic*
  (Plan 047 / DT34), so they supplement rather than replace the regex backstops.
  Taxonomy + the reliability finding live in
  [PRD §5.7](PRD.md) and [`safetyClassifier.js`](safetyClassifier.js).
- **Ablation arms (A/B/C)** — a deterministic hash of `chatId` assigns each user
  an arm: **A** full TTM-adaptive coaching + nudges, **B** TTM logged but not
  applied (control), **C** TTM applied but no proactive nudges. Every ledger
  entry records the arm for retention analysis.

## See also

- [`PRD.md`](PRD.md) — product requirements, success metrics, roadmap
- [`DECISIONS.md`](DECISIONS.md) — decision log (D-numbers carried from the web prototype, DT-numbers bot-specific)
- [`AGENTS.md`](AGENTS.md) / [`SOUL.md`](SOUL.md) — the prompt contract the LLM reads every turn
- [`README.md`](README.md) — setup, project layout, and the web-app-vs-bot comparison
