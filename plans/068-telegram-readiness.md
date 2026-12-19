# Telegram demo flight plan

1. Match the release to GitHub main. Check the live bot identity, webhook authentication, queued updates, 15-minute cron, model bindings and OpenRouter monthly budget.
2. Verify the Telegram command menu against DT49. Exercise /start, onboarding, activity selection, missing day or time, a saved Week Card, /plan, /calendar and /groups. Verify a single ledger entry and an unchanged calendar UID on resend.
3. Test a changed schedule, low confidence, stale buttons, completion, safety escalation and a due reminder during a pause. Use isolated storage and synthetic Telegram updates. Check model errors even when a fallback succeeds.
4. Run npm test and a Worker dry run. After a green release, verify the active model routing, webhook and budget. Check the aggregate usage scorecard separately from synthetic tests.
5. For device acceptance, use a consenting test chat to confirm Telegram delivery, opening and importing the file, and the calendar notification. Record device evidence separately from simulator results.
