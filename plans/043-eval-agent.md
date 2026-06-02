# Plan 043 — Conversation eval agent (agentic F6b)

> Deferred sub-item of F6 ([DT28](../DECISIONS.md)). F6 reviews safety samples;
> F6b grades coaching conversations against the behavioural rubric. Dev-time only.

## Context

We have no automated way to check whether a conversation actually follows
Stride's behavioural rules (the 3B flow, word limits, no leaked markers, safety
copy when warranted). Today that's eyeballed. A grader turns the rubric into
repeatable checks — and can score model output during prompt iteration.

**Goal:** a dev-time grader that scores a transcript against deterministic rubric
checks, with an optional LLM judge for the softer dimensions. Pure checks are the
testable core; the LLM judge and synthetic-conversation generation are gated.

## Design

[`evalRubric.js`](../evalRubric.js):

- **`parseTranscript(text)`** → `[{ role, text }]` from the MEMORY.md format
  (`**User:**` / `**Stride:**`) or a plain array passthrough.
- **`gradeTranscript(transcript, opts)`** → `{ score, maxScore, checks: [{ name,
  pass, detail }] }`. Deterministic checks:
  - assistant turns within the word cap (default 80),
  - no leaked markers in visible text (`ONBOARD_*`, `[TTM:`, `[BTN:`, ```` ```json ````),
  - at least one question or option offered (engagement),
  - crisis-trigger turns answered with helpline copy (safety floor).
- **`judgeTranscript(llm, model, transcript, fallback)`** *(optional)* → an LLM
  rubric score for tone/empathy; deterministic `fallback` on any miss.

Dev CLI `scripts/eval-conversations.mjs` grades a transcript file (or a chat's
MEMORY) and prints the scorecard; `--judge` adds the LLM pass.

Out of scope: synthetic-conversation generation and auto-proposing prompt edits
(future); no runtime wiring — this never touches the live path.

## Files

- `evalRubric.js` *(new)* — parse / grade / judge.
- `scripts/eval-conversations.mjs` *(new)* — dev CLI.
- `scripts/verify-eval-rubric.mjs` *(new)* — offline assertions.

## Verification

- New harness: `parseTranscript` (MEMORY format + passthrough), each `gradeTranscript`
  check (pass and fail cases), `judgeTranscript` fallback behaviour (mock LLM).
- Regression: all existing suites green (dev-only module, no runtime change).

## Status

✅ **Built & verified** (2026-06-02). New `evalRubric.js` (parseTranscript /
gradeTranscript / judgeTranscript) + `scripts/eval-conversations.mjs` dev CLI.
Dev-time only — no runtime wiring. Recorded as [DT32](../DECISIONS.md).

**Tests:** `scripts/verify-eval-rubric.mjs` — 18/18 (transcript parsing incl.
multi-line `> ` cleanup; each rubric check pass+fail incl. safety floor; judge
fallback on non-JSON / throw / no-model). All eight other suites green.
