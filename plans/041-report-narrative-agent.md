# Plan 041 — Narrative GP report agent (agentic F5)

> Final Tier-2 step of the [agentic roadmap](../docs/agentic-roadmap.md). Bounded
> by [DT24](../DECISIONS.md): the deterministic PDF stays the ground truth; the
> agent adds reviewable prose, fail-safe to a rule-written summary.

## Context

[`report.js`](../report.js) produces a precise one-page PDF (stats table, activity
log, weekly bars) for Healthier SG check-ins — but it's all numbers. A GP skims
faster with a one-paragraph plain-English summary, and the patient gets something
they can actually read before forwarding.

**Goal:** a narrative agent that writes a short, factual clinical summary from the
ledger and sends it **alongside** the PDF (not inside it — the PDF layout is left
exactly as-is, zero render risk). The numbers remain authoritative; the prose is
derived only from them and is human-reviewable before send.

## Design

New [`reportNarrative.js`](../reportNarrative.js):

1. **`computeReportStats(entries, now)`** → `{ goalsSet, completed,
   completionRate, streak, pivots, ... }`. Pure (mirrors the PDF's own math; the
   PDF keeps its inline copy so it's untouched).
2. **`fallbackNarrative(stats, profile)`** → a deterministic 1–3 sentence summary.
   Pure.
3. **`composeReportNarrative(llm, model, { stats, profile }, fallback)`** → an LLM
   clinical summary grounded *only* in the stats; `fallback` on any miss/error/
   absent model.
4. **`maybeReportNarrative(llm, model, profile, entries, on)`** → orchestrator:
   `null` when off, else the composed (or fallback) string.

**Wiring (gated by `REPORT_NARRATIVE`, off by default):** after the PDF is sent,
append the narrative as a follow-up message at the two canonical deliveries — the
`/report` command ([`app.js`](../app.js)) and the scheduler auto-report
([`scheduler.js`](../scheduler.js)). `report.js` is **not modified**.

Out of scope: embedding the narrative inside the PDF. (The conversational
GP-intent inline path now also sends the narrative — completed alongside
Plans 042/043 via the request `features` object.)

## Files

- `reportNarrative.js` *(new)* — stats / fallback / compose / orchestrator.
- [`app.js`](../app.js) — `/report` sends the narrative; `reportNarrativeOn` param
  on `registerHandlers`.
- [`scheduler.js`](../scheduler.js) — auto-report sends the narrative; thread the flag.
- [`bot.js`](../bot.js) / [`worker.js`](../worker.js) — `REPORT_NARRATIVE` knob.
- `.env.example` — document the knob.
- `scripts/verify-report-narrative.mjs` *(new)* — offline assertions.

## Verification

- New harness: `computeReportStats` (counts, completionRate null-when-undecided,
  streak, pivots), `fallbackNarrative` (no-goals / rate / streak / pivots),
  `composeReportNarrative` + `maybeReportNarrative` (mock LLM / fallback / off).
- Regression: the six existing suites stay green; reports unchanged with
  `REPORT_NARRATIVE` unset.

## Status

✅ **Built & verified** (2026-06-02). New `reportNarrative.js` (computeReportStats /
fallbackNarrative / composeReportNarrative / maybeReportNarrative). Sent as a
follow-up message after the PDF at `/report` ([`app.js`](../app.js)) and the
scheduler auto-report; `report.js` untouched. `REPORT_NARRATIVE` knob in
`bot.js` / `worker.js`. Recorded as [DT30](../DECISIONS.md).

**Tests:** `scripts/verify-report-narrative.mjs` — 20/20 (stats counts /
completionRate-null / streak / pivots; fallback branches; compose + maybe with a
mock LLM incl. off→null and no-model→deterministic fallback). All six other suites
green. Reports are byte-for-byte unchanged with `REPORT_NARRATIVE` unset.
