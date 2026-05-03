---
plan: 025
title: Auto-detect completion from post-activity check-in
status: shipped
---

## Problem

When the scheduler fires a post-activity check-in and the user replies with an
ambiguous message ("kind of!", "I went out but only did 20 mins", "sort of yes"),
`detectCompletion()` returns `null` and the ledger entry stays `completed: null`
even though the user clearly responded. The coaching LLM replies naturally but
the completion is never recorded — report completion rates are understated.

## Design

**Fast path preserved:** The regex (`YES_RE` / `NO_RE`) still runs first. Only when
it returns `null` does the LLM classifier fire. This keeps the common case cheap.

**Classifier:** `classifyCheckin(text, llm, model)` added to `safetyClassifier.js`,
following the same pattern as `classify()`:
- System prompt asks one question: did the user complete the activity?
- Output: `{"completed": true}`, `{"completed": false}`, or `{"completed": null}`
- `max_tokens: 20` — tiny, fast
- Fails open: any parse error or ambiguity → returns `null` (no ledger write)

**State transitions** after a non-null classifier result follow the same logic as
the regex path:
- `true`  → `clearPendingAction`, log `goal_completed`
- `false` → `setPendingAction("await_pivot_reason")`, log `goal_skipped`
- `null`  → `await_checkin` stays active, LLM responds naturally

## Changes

### safetyClassifier.js
- Add `CHECKIN_SYSTEM` prompt const
- Export `classifyCheckin(text, llm, model)` → `true | false | null`

### app.js
- Import `classifyCheckin` from safetyClassifier
- `await_checkin` case: when `detectCompletion` returns null, await `classifyCheckin`
- Remaining state-transition logic unchanged
