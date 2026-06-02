# Plan 039 — Offline safety-review agent (agentic F6)

> Tier-1 *dev-time* step of the [agentic roadmap](../docs/agentic-roadmap.md).
> The safest place to be agentic ([DT24](../DECISIONS.md)): it runs offline over
> already-captured data, never in the live path, and its output is human-reviewed.

## Context

Layers 2/3 append non-L0 verdicts to per-chat `safety_samples.jsonl`
(`appendSafetySample`), and Plan 033 ships a clinician-review *packet template* —
but nothing **analyses** the accumulating samples. A reviewer has to eyeball raw
JSONL across chats to spot what matters: an escalating user, a chat with repeated
serious verdicts, or a category showing up system-wide (a taxonomy signal).

**Goal:** a dev-time review agent that aggregates the samples, flags the patterns
worth a clinician's attention, and drafts a summary block for the packet. This
directly serves the standing pre-pilot prerequisite (clinician taxonomy review).

## Design

New [`safetyReview.js`](../safetyReview.js) — pure, testable analysis + optional
LLM narrative:

1. **`parseSamples(jsonl)`** → array of samples; malformed/blank lines skipped.
2. **`summarizeSamples(samples)`** → `{ total, byLevel, byCategory, chatCount,
   perChat, flags }`. Flags (pure rules):
   - `l3_present` — any L3 verdict in a chat (urgent).
   - `repeated_high` — a chat with ≥2 L2/L3 verdicts (recurring serious concern).
   - `escalation` — a chat whose verdicts rise over time (earlier lower → later
     L2/L3).
   - `category_cluster` — a category across ≥3 distinct chats (systemic / taxonomy
     attention).
3. **`formatReviewReport(summary)`** → a Markdown block (totals, per-level,
   ranked flags) ready to drop into the clinician packet.
4. **`composeReviewNarrative(llm, model, summary, fallback)`** → an optional
   plain-English summary of the flags; deterministic fallback on any miss/error/
   absent model (DT19 pattern).

**Wiring:** [`chatStore.js`](../chatStore.js) gains `readSafetySamples(chatId)`.
New `scripts/safety-review.mjs` reads every chat's samples (or a file via
`--file`), prints the report; `--narrate` adds the LLM summary (off by default,
needs a key). Pure dev tooling — no runtime/path changes, nothing to gate.

Out of scope: the eval/grading agent (F6b — synthetic conversations vs the
behavioural rubric) and de-identified export (Plan 033's `export-safety-samples`
already covers redaction) — noted as follow-ups.

## Files

- `safetyReview.js` *(new)* — parse / summarize / flag / format / narrate.
- [`chatStore.js`](../chatStore.js) — `readSafetySamples(chatId)`.
- `scripts/safety-review.mjs` *(new)* — dev CLI.
- `scripts/verify-safety-review.mjs` *(new)* — offline assertions.

## Verification

- New harness: `parseSamples` (skips malformed), `summarizeSamples` (level/
  category tallies + each flag rule), `formatReviewReport`, `composeReviewNarrative`
  fallbacks (mock LLM).
- Regression: the other four suites stay green.
- Smoke: `node scripts/safety-review.mjs` runs against the real sessions dir and
  exits cleanly (handles the empty case).

## Status

✅ **Built & verified** (2026-06-02). New `safetyReview.js` (parse / summarize /
flag / format / narrate), `readSafetySamples` in `chatStore.js`, and the
`scripts/safety-review.mjs` dev CLI. Recorded as [DT28](../DECISIONS.md).

**Tests:** `scripts/verify-safety-review.mjs` — 19/19 (malformed-line skipping,
level/category tallies, each flag rule incl. escalation + category-cluster
thresholds, report formatting, narrative fallbacks). CLI smoke against the real
sessions dir exits cleanly on the empty case. Regressions green: toolcalls 28,
event-scout-ranking 24, weekly-planner 17, behavioural 51.
