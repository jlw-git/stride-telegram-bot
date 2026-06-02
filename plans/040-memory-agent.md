# Plan 040 — Long-term memory agent (agentic F4)

> Tier-2 step of the [agentic roadmap](../docs/agentic-roadmap.md). Bounded by
> [DT24](../DECISIONS.md): runs periodically/offline, recoverable, with a pure
> merge core and an LLM step that fails safe.

## Context

Each turn's prompt only carries the last ~20 exchanges
(`truncateMemoryForPrompt`); older context rolls into `memory/YYYY-MM-DD.md`
archives that nothing ever reads again. So a coach forgets that a user "swaps to
home yoga when it rains" or "prefers Eco Green" the moment it scrolls out of the
window. Meanwhile USER.md already has a `## Notes` section that **is** injected
every turn — but only the user can put things there.

**Goal:** a memory agent that periodically distils the conversation log into a
handful of durable facts and writes them to USER.md Notes — so personalization
compounds without bloating the prompt. (Notes are already in every prompt, so
this doubles as lightweight retrieval; semantic retrieval over archives is F4b,
deferred.)

## Design

New [`memoryAgent.js`](../memoryAgent.js) — pure core + a fail-safe LLM step:

1. **`parseFactsResponse(text)`** → `string[]`. Accepts a JSON array or a
   bullet/numbered list; trims, strips list markers (not from JSON, so "10k
   runner" survives), caps length and count. Pure.
2. **`mergeFacts(existing, incoming, maxFacts)`** → deduped union (case-
   insensitive), capped (recency wins). Pure.
3. **`distillFacts(llm, model, { memoryText, existingFacts })`** → LLM extracts
   only *durable* facts (preferences, constraints, routines), avoiding ones
   already known; `[]` on any miss/error/absent model.
4. **`consolidateMemory(chatId, llm, model, opts)`** → reads the day's MEMORY,
   skips if too short, distils, merges into Notes, writes USER.md, stamps state.

**Storage:** `chatStore.js` gains `readNotes` / `writeNotes` (surgical on the
`## Notes` section, Profile untouched) and `last_memory_consolidation_at` +
`markMemoryConsolidated`.

**Trigger:** gated behind `MEMORY_AGENT`. The scheduler runs `maybeConsolidateMemory`
at most ~once/day per chat (cadence stamp + min-content guard), reusing the
`llm`/`model` already threaded in for F3. Plus a dev CLI `scripts/memory-consolidate.mjs`
to run it on demand.

Out of scope: semantic retrieval over archives (F4b), and consolidating the
historical archive files (we distil the live day's log; archives stay as backup).

## Files

- `memoryAgent.js` *(new)* — parse / merge / distill / consolidate.
- [`chatStore.js`](../chatStore.js) — `readNotes`, `writeNotes`,
  `markMemoryConsolidated`, `last_memory_consolidation_at`.
- [`scheduler.js`](../scheduler.js) — `maybeConsolidateMemory`; thread `memoryOn`.
- [`bot.js`](../bot.js) / [`worker.js`](../worker.js) — `MEMORY_AGENT` knob.
- `.env.example` — document the knob.
- `scripts/memory-consolidate.mjs` *(new)* — dev CLI.
- `scripts/verify-memory-agent.mjs` *(new)* — offline assertions.

## Verification

- New harness: `parseFactsResponse` (JSON / list / dedupe / number-safe / `[]`),
  `mergeFacts` (dedupe + cap + recency), `readNotes`/`writeNotes` round-trip,
  `consolidateMemory` end-to-end on fsStorage with a mock LLM (facts written /
  insufficient-memory skip / no-new-facts).
- Regression: the five existing suites stay green; legacy behaviour unchanged
  with `MEMORY_AGENT` unset.

## Status

✅ **Built & verified** (2026-06-02). New `memoryAgent.js` (parse / merge /
distill / consolidate); `readNotes` / `writeNotes` / `markMemoryConsolidated` +
`last_memory_consolidation_at` in `chatStore.js`; `maybeConsolidateMemory` in the
scheduler (~daily, gated by `MEMORY_AGENT`); dev CLI `scripts/memory-consolidate.mjs`.
Recorded as [DT29](../DECISIONS.md).

**Tests:** `scripts/verify-memory-agent.mjs` — 20/20 (parse JSON / bullet /
numbered, number-safe, dedupe, cap; merge union/cap/recency; Notes round-trip;
`consolidateMemory` end-to-end on fsStorage with a mock LLM incl. insufficient-
memory and no-new-facts paths). Regressions green: toolcalls 28, event-scout-ranking
24, weekly-planner 17, safety-review 19, behavioural 51. Legacy behaviour
unchanged with `MEMORY_AGENT` unset.
