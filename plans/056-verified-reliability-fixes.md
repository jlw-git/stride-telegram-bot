# Plan 056 — Fix verified demo failures

## Scope

Fix the concrete issues in `docs/verification-2026-09-07.md`, preserving existing
worktree changes. PRD/DT38 define the behavior before implementation.

- Calendar: explicit SGT, upcoming same-day weekday, strict time validation,
  real activity duration, escaped/folded calendar text, one resolved instant.
- Scheduler: SGT windows, active-flow protection, accurate delayed-check-in copy.
- Conversation: acute checks before pending dispatch; negation-aware confidence
  and consent; explicit due completion outside the normal check-in question.
- Delivery: safe text splitting and retry of a saved calendar without duplicate
  goals or re-resolving “Today”/“Tomorrow.”

## Verification

Add focused regression tests using synthetic storage and Telegram interception;
run UTC/SGT probes, full suite, prompt bundling and Worker dry-run. No live user
messages or deployment. Preserve the prior verification report as the baseline
and append a remediation status when the checks pass.

Status: completed locally; not deployed.

## Result

PRD/DT38 and SOUL are synchronized with the fixes. Added explicit SGT/calendar
validation, shared per-chat locking, safe negative/ambiguous reply handling,
typed completion, paused outreach after acute input, recoverable calendar
delivery, and safe expiration of unanswered optional confidence prompts.

Verification: 18/18 offline suites (470 reported checks/assertions), 12 extra
workerd runtime checks across UTC/SGT, clean syntax/whitespace checks, and a
successful production dry-run build. Details and remaining cross-isolate,
calendar-import and outcome-measurement limits are in the verification report.
