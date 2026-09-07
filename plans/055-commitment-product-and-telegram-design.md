# Plan 055 — Commitment value and Telegram frontend

## Objective

Make Stride's demo promise concrete: one doable movement plan, easy to retrieve
and adapt, with a clear path to report what happened. The frontend in this repo
is Telegram; the sibling web prototype remains frozen.

## Scope

1. Update PRD first: demo audience and job, value proposition, observable loop,
   realistic measurement definitions, acceptance criteria, and UI contract.
2. Record DT37 and align SOUL with autonomy, earned encouragement, and the
   integrated fit check.
3. Improve welcome, plan hierarchy, confidence layout, and `/plan` controls.
   Preserve free text, existing onboarding and safety pathways.
4. Bind plan controls to goal versions and verify stale/duplicate handling.
5. Run targeted synthetic interaction checks, the offline suite, and prompt
   bundling. Inspect representative rendered message text and keyboards.

## Explicit boundaries

- No new web app, database, model migration, live bot messages, or deployment.
- No clinician review gate for this demo; existing safety features remain.
- No effectiveness claims from tests. Stable ledger IDs/supersession, reminder
  preferences and partial-completion analytics remain next priorities.

## Verification

- Implemented: direct welcome actions; activity-first escaped Telegram HTML;
  bounded calendar caption with integrated confidence buttons; `/plan` empty,
  future, due and completed states; persisted place/benefit in the saved goal;
  change-time context survives a day-only reply; confidence and pivot actions
  are bound to the goal version; repeat completion is rejected.
- A smaller-option acceptance now preserves the original outcome and creates
  no unscheduled ledger entry. A replacement is recorded only after scheduling.
  Completed goals are excluded from activity reminder scheduling.
- `npm test`: **15/15 suites pass, 319 reported checks/assertions**, including
  synthetic callback conversations and presentation limit/escaping checks.
- Final review also verified that a past unresolved goal does not block a new
  week's planning, and affirmative completion language such as “I did it, no
  problem” is not mistaken for a negative outcome.
- `npm run bundle-prompts`: passed. JavaScript syntax and `git diff --check`
  passed. Inspected representative plan caption and keyboard payloads.
- **Not tested:** live Telegram rendering/delivery, real model behavior, or
  real-world commitment/completion improvement. No deployment performed.

## PM findings carried forward

The PRD now states the demo audience, user job, value hypothesis, full
choose/schedule/do-or-adapt/reflect/repeat loop, and acceptance criteria. Sending
a calendar file is not calendar adoption; accepting a smaller plan is not
completion. Frameworks guide the interaction but are not evidence it works.

Stable ledger IDs and explicit supersession are still needed for reliable
outcome measurement. Reminder preferences and collecting less setup information
are the next product priorities. Goal-scoped pivot buttons reject replaced
goals; successive identical offers for the same unchanged goal share a token.
