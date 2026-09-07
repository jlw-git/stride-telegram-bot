# Plan 063 — Conversation continuity and meaningful regression checks

## Failures to reproduce

- Explicit scheduling requests use the slow coaching path and can still exhaust 25 seconds.
- A model-authored complete proposal is not persisted as a proposal; Yes invokes the model again and may lose or misformat known fields.
- Schedule parsing rejects equivalent explicit clock/date formats.
- Clarification discards a generated card and asks for already-known details.
- Reply-level checks and conversation grading can count an apology as success.

## Implementation

1. Add semantic stateful conversation tests, first demonstrating failures on the deployed baseline.
2. Normalize unambiguous schedule formats without guessing missing fields or rolling explicit dates forward.
3. Preserve pending plan fields and exact offered schedules. Confirm once without another coaching call; invalidate or clarify stale, changed or ambiguous proposals.
4. Advance recognized explicit scheduling requests and retained recovery details deterministically after safety checks.
5. Preserve tool choice context and remove internal journal scaffolding from visible replies.
6. Grade recovery acknowledgements and internal-log leakage as failures.
7. Give the non-reasoning conversational attempt up to 20 seconds within the same 25-second total. Test a useful 12-second response, late mutation rejection and stalled attempts explicitly; record the smaller remaining reasoning allowance as a tradeoff.

## Verification and release

- Test proposal → affirmation → exact saved goal/one ICS/one ledger row across paraphrases and both output modes.
- Test timeout → continuation, field repair, stale/expired offers, refusal/correction, multiple alternatives, duplicates, and safety interruptions.
- Use the deployed SDK/Worker boundary tests for provider deadlines, KV throttles, Telegram failure and duplicate delivery.
- Run the complete offline suite and Worker build; report remaining live-model uncertainty separately.
- Keep all changes isolated from unrelated workspace work. Prior user authorization covers the bug-fix PR, merge and deployment.
