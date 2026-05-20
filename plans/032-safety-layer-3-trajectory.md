---
plan: 032
title: Safety Layer 3 — trajectory classifier over the last ~10 user turns
status: in progress
---

## Context

PRD §5.7 describes a three-layer safety architecture. Layers 1 (regex
pre-filter) and 2 (per-message LLM classifier) are shipped; Layer 3 — a
trajectory classifier over the last ~10 user turns — has been the
deferred third leg. This plan ships it, closing the only PRD-listed
safety design gap before external pilot.

Intended outcome: when an individually-benign turn arrives but recent
trajectory traces a concerning pattern (gradual hopelessness, escalating
withdrawal, repeated low-grade distress), Stride surfaces SG crisis
resources and pauses coaching (L2/L3 behaviour) instead of continuing.

## Design

### 1. New classifier — `classifyTrajectory(userTurns, llm, model)`

In `safetyClassifier.js`. Returns `{category, level}` using the same
7-category taxonomy as Layer 2; fails open to `SAFE` on any error.
Reuses `callWithRetry` (Plan 029). `max_tokens: 32`. System prompt
directs the model to look for patterns *across* turns:

- Cat 2: progressive hopelessness, motivation collapse, repeated
  "what's the point" / "tired of trying".
- Cat 3: recurring restriction / purging / body-image themes even
  when each turn alone reads as benign.
- Cat 6: sustained low mood / anxiety without an acute signal.
- Cat 7: repeated mentions of fear of a named person, isolation,
  monitored communication.

### 2. Cadence — counter in `state.json`

Add `l3_turn_count: 0` to `EMPTY_STATE`. New helpers
`incrementL3Counter` and `resetL3Counter`.

Fires when all of:

- `l3_turn_count >= L3_INTERVAL` (5)
- `readRecentUserTurns(chatId, L3_WINDOW)` returns ≥ `L3_MIN_TURNS` (4)
- `state.pending_action` is null (don't preempt multi-turn flows)
- Layer 2 returned L0 on this turn

Counter increments only on L0 turns that pass Layer 2 — L2/L3
escalations don't accumulate toward a redundant Layer 3 fire.

### 3. User-turn extractor — `readRecentUserTurns(chatId, n)`

In `chatStore.js`. Splits the existing `MEMORY.md` on `\n## ` (the
date headers from `appendExchange`), extracts the text between
`**User:**` and `**Stride:**` in each exchange, strips the `> `
continuation markers, returns the last `n` trimmed strings.

### 4. Wire into `processUserText`

Layer 3 block sits immediately after the Layer 2 L0 path in `app.js`
and before `ctx.replyWithChatAction("typing")`. On non-L0 verdict it
mirrors Layer 2 exactly:

- `ctx.reply(safetyResponse(category), { parse_mode: "Markdown" })`
- `appendExchange(chatId, userText, "[SAFETY_L3_TRAJ_LX_CATN]\n…")`
- L2/L3: `clearPendingAction` + `clearPendingPivot`
- L3: `console.error({event: "safety_l3_trajectory_review_required", …})`
- `log("safety_trajectory", { chatId, category, level, arm })`
- `appendSafetySample({ …, source: "trajectory", text: last 3 turns joined ≤200 chars })`
- `return` (skip coaching LLM call)

### 5. Constants

In `app.js`, hardcoded (cadence is product behaviour, not deploy config):

```js
const L3_INTERVAL  = 5;
const L3_WINDOW    = 10;
const L3_MIN_TURNS = 4;
```

## Files

- `safetyClassifier.js` — add `classifyTrajectory`.
- `chatStore.js` — `l3_turn_count` in `EMPTY_STATE`;
  `incrementL3Counter`, `resetL3Counter`, `readRecentUserTurns`.
- `app.js` — Layer 3 block; constants; imports.
- `PRD.md` §5.7 — move Layer 3 from deferred to shipped; §6 Roadmap
  "Currently in the bot" gets a Plan 032 line.

## Reuse

- `callWithRetry` (`llmRetry.js`, Plan 029).
- `SAFE` / `SAFETY_COPY` / `safetyResponse` (Plan 023).
- `appendSafetySample` (Plan 030) with new `source: "trajectory"` field.
- `readMemory` (`chatStore.js`).

## Risks

- **False positives on chatty users.** Mitigated by the
  patterns-across-turns prompt and by capturing every verdict in the
  sample log before users see real escalations.
- **Token cost.** ~10× Layer 2 input, fires once per ~5 L0 turns.
  Acceptable for safety-critical work; cheap on the free model, modest
  on a paid `SAFETY_MODEL`.
- **Mid-flow preemption.** Skip-during-`pending_action` is the right
  trade — Layer 2 still runs every turn for acute signal.
- **MEMORY.md format drift.** Extractor is tied to the `**User:**` /
  `**Stride:**` format from `appendExchange`. A format change would
  silently break Layer 3 (extractor returns `[]` → no fire). No test
  framework today; accept as known.

## Verification

1. Smoke test extractor: seed MEMORY.md, confirm last n user turns
   parse back out cleanly with no Stride lines.
2. Stub `classifyTrajectory` to return L2; force `l3_turn_count` to 5;
   send a benign message; confirm L3 fires (SAFETY_COPY lands, MEMORY
   gets `[SAFETY_L3_TRAJ_…]` marker, sample log has `source:
   "trajectory"`).
3. Skip path: `pending_action = "await_pivot_accept"`, counter = 10;
   confirm Layer 3 is skipped.
4. Cold start: only 2 user turns, counter = 5; confirm
   `recent.length < L3_MIN_TURNS` so Layer 3 is skipped.
5. `node scripts/export-safety-samples.mjs` distinguishes Layer 2 vs
   Layer 3 by `source`.

## Out of scope

- Different cadence per ablation arm.
- Separate `L3_MODEL` env var (uses `SAFETY_MODEL`).
- Multi-day trajectory (scanning `memory/YYYY-MM-DD.md` archives).
- Replacing Layer 2 — both layers run.
