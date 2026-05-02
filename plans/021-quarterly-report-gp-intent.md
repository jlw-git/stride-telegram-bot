---
plan: 021
title: Quarterly auto-report + GP conversational intent
status: implementing
---

## Problem

The `/report` command (Plan 020) exists but users must remember to trigger it themselves. The report's primary purpose is supporting Healthier SG GP check-ins, which happen roughly every 6 months. Users won't remember to run `/report` on their own.

## Solution

Two delivery modes, no user setup required:

1. **Quarterly auto-send** — scheduler fires on 1 Jan, 1 Apr, 1 Jul, 1 Oct. Sends the 28-day PDF to every active user (users with ≥1 ledger entry). Stored in state so it only fires once per quarter even if the scheduler ticks multiple times that day.

2. **GP conversational intent** — if the user mentions a GP appointment or asks for their report mid-conversation, detect the phrase and send the PDF inline before continuing to the LLM for a natural reply.

## Changes

### chatStore.js
- Add `last_quarterly_report_at: null` to `EMPTY_STATE()`
- Add `markQuarterlyReportSent(chatId)` export

### scheduler.js
- Import `InputFile` from grammy, `buildReport` from report.js, `getLedgerEntries` + `markQuarterlyReportSent` from chatStore
- Add `QUARTERLY_MONTHS = new Set([0, 3, 6, 9])`
- Add `currentQuarterKey(date)` helper
- Add `maybeFireQuarterlyReport(bot, chatId, profile, state, now)`
- Call from `processChat`

### app.js
- Add `GP_REPORT_RE` pattern (GP appointment, healthier SG, my report, etc.)
- Before LLM call in `processUserText`: if no pending_action and pattern matches, generate + send PDF, then fall through to LLM
- Import `getLedgerEntries` already present; `buildReport` already imported

## Decision: Option 3 + Option 4

Quarterly (Option 3) as the zero-friction baseline. Conversational intent (Option 4) as the natural override. Pre-appointment date (Option 2) deferred — adds setup friction for uncertain incremental value.
