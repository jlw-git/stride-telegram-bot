# Agentic roadmap (phase 4)

How Stride evolves from a rules-shaped conversational coach toward selective use
of **modern agentic AI** — tool-use, multi-step research, proactive planning,
long-term memory — without giving up the calm, safe, predictable contract that
is the product's value.

This is the **strategy + tracking** doc. The architecture it builds on is in
[`ARCHITECTURE.md`](../ARCHITECTURE.md); the load-bearing stance is recorded as
[DT24](../DECISIONS.md); each feature ships as its own `plans/NNN-*.md`.

## Guiding principle (DT24)

> **Add agency where a wrong step is cheap and recoverable, and a rule or human
> can catch it. Keep it out of the irreversible, real-time, safety-critical path.**

What that means in practice:

| Agency is welcome | Agency stays out |
|---|---|
| Downstream of the Week Card (event research) | The live safety gauntlet — Layers 1–3 stay deterministic + fail-open |
| Offline / between sessions (planning, memory consolidation) | Acting in the world on the user's behalf without explicit confirmation (bookings, external writes) |
| Human-reviewed (GP report drafts, clinician-packet prep) | Anything where a wrong step can't be undone or caught |
| Dev-time (eval + safety-review pipelines) | |

Preferred mechanism: **tool-calling** — the model *requests* an action, hand-written
code *validates and executes* it. Capability grows; control does not move.

## The roadmap

Tiered by leverage-vs-risk. Sequenced **foundation-first**: the tool-calling
refactor is the substrate every later agent builds on, so it goes first; the
offline track (Tier 1 dev-time) can run in parallel since it never touches the
live path.

### Tier 1 — high leverage, low risk

**F1 · Tool-calling refactor of the coaching loop** *(foundation)*
Replace brittle text-marker parsing (`extract()` in [`weekCard.js`](../weekCard.js),
consumed across [`app.js`](../app.js)) with real tool calls — `scheduleActivity`,
`logCompletion`, `setPivot`, `updateProfile`, `findEvents`, `generateReport`. The
model requests; code validates and executes. Same control, far more robust and
extensible. Back-compatible (marker parsing stays as fallback) and gated behind a
flag on a tool-capable model. → **Plan 036**.

**F2 · Agentic event scout**
Turn the single web-search call in [`eventScout.js`](../eventScout.js) into a
multi-step researcher: query multiple sources (HPB, ActiveSG, OnePA, running.sg,
club pages), *verify* each event still exists and is in-window, dedupe, and rank
by fit (distance, time-of-day match, TTM stage / confidence). Downstream of the
Week Card, so a miss is harmless. → **Plan 037** (TTM/URL refinements in 044).

**F6 · Offline eval + safety-review agents** *(parallel track, dev-time)*
An eval agent that generates synthetic conversations, grades them against the
behavioural-science rubric, and proposes `SOUL.md` / prompt refinements
(extends [`scripts/verify-behavioural-changes.mjs`](../scripts/verify-behavioural-changes.mjs)).
A safety-review agent that clusters `safety_samples.jsonl`, flags emerging risk
patterns, and drafts the clinician packet
([`docs/clinician-review-packet.md`](clinician-review-packet.md)). Zero real-time
risk — the safest place to be aggressively agentic. → **Plan 039** (safety-review)
+ **Plan 043** (eval agent).

### Tier 2 — high value, needs guardrails

**F3 · Proactive weekly planner**
The biggest value unlock. An agent that runs *between* sessions and reasons over
the ledger, TTM trajectory, recent confidence, weather, and public holidays to
decide *whether* to reach out, *when*, and *with what opening* — replacing the
blunt "quiet ≥7d" rule in [`scheduler.js`](../scheduler.js). **Ablation-gated**:
Arm C stays nudge-free as control, giving a built-in A/B on whether the planner
actually improves adherence. Its hardest job is deciding *not* to message. → **Plan 038** (weather/holiday inputs in 045).

**F4 · Long-term memory agent**
`MEMORY.md` is truncated to ~20 exchanges and the daily archives are dead weight
today. An agent that periodically distils archives into durable `USER.md` facts,
and retrieves the *right* past moment at the *right* time. Personalization that
compounds. → **Plan 040** + retrieval **042** (archive consolidation in 046).

**F5 · Narrative GP report agent**
[`report.js`](../report.js) emits a templated PDF. An agent could write a short
clinical narrative for the Healthier SG check-in, with the deterministic stats
table kept as ground truth and the prose human-reviewable before send. → **Plan 041**.

### Tier 3 — stays rules / human-led (explicitly *not* agentic)

- **Live safety** (Layers 1–3) stays deterministic and fail-open. Agency belongs
  in the *offline* review of safety data (F6), never the real-time gate.
- **World-acting** (event booking, calendar writes beyond `.ics`) requires
  explicit user confirmation — never a silent autonomous action.

## Trade-offs to respect

- **Cost & latency.** The default coaching model is free-tier
  (`nvidia/nemotron-3-nano…`); multi-step loops mean more tokens and seconds of
  wait. F2 and F3 likely need a paid model on the agentic path — reuse the
  `SAFETY_MODEL` / `EVENT_SCOUT_MODEL` env-knob pattern to isolate it.
- **Reliability.** More steps = more failure surface. Every addition keeps the
  existing fail-soft discipline: validate, fall back, never block the user.
- **Tone.** Stride's value is *calm*. An over-eager planner reads as nagging —
  measure adherence, don't assume.

## Status

| # | Feature | Tier | Plan | Status |
|---|---|---|---|---|
| F1 | Tool-calling refactor *(foundation)* | 1 | `plans/036-tool-calling-refactor.md` | ✅ Built & verified |
| F2 | Agentic event scout | 1 | `plans/037-agentic-event-scout.md` | ✅ Built & verified |
| F6 | Offline safety-review agent | 1 (parallel) | `plans/039-safety-review-agent.md` | ✅ Built & verified |
| F3 | Proactive weekly planner | 2 | `plans/038-proactive-weekly-planner.md` | ✅ Built & verified (ablation-gated) |
| F4 | Long-term memory agent | 2 | `plans/040-memory-agent.md` | ✅ Built & verified |
| F5 | Narrative GP report agent | 2 | `plans/041-report-narrative-agent.md` | ✅ Built & verified |
| F4b | Memory retrieval (lexical, over archives) | 2 | `plans/042-memory-retrieval.md` | ✅ Built & verified |
| F6b | Conversation eval agent (dev-time grader) | 1 (parallel) | `plans/043-eval-agent.md` | ✅ Built & verified |
| — | F2 refinement: TTM ranking + live URL re-fetch | — | `plans/044-event-scout-refinements.md` | ✅ Built & verified |
| — | F3 refinement: weather + public-holiday inputs | — | `plans/045-planner-weather-holiday.md` | ✅ Built & verified |
| — | F4 refinement: consolidate historical archives | — | `plans/046-archive-consolidation.md` | ✅ Built & verified |

Legend: ⬜ not started · 📝 planned · 🚧 in progress · ✅ shipped.

**Phase 4 is complete** — F1–F6 plus the deferred sub-items (F4b, F6b, and the
conversational-path GP narrative). Nine offline verification suites (215
assertions); eight feature flags, all off by default. Remaining ideas
(embedding-based retrieval, synthetic-conversation generation + auto prompt-edit
proposals) are future work, not part of this roadmap.

**Deploy note (F1):** tool mode requires a tool-capable model. The default
`nvidia/nemotron-3-nano-30b-a3b:free` does not usably emit tool calls; verified
free models that do: `openai/gpt-oss-20b:free`, `z-ai/glm-4.5-air:free`. Enable
with `COACH_TOOLCALLS=on` + a verified `OPENROUTER_MODEL`. See [DT25](../DECISIONS.md).

**History:** built foundation-first, one plan at a time (036 → 043), each shipped
with its own offline verification suite. Post-completion refinements (event-scout
TTM/URL, planner weather/holiday, archive consolidation) land as plans 044–046.
