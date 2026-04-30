# Plan 008 — Post-card sign-off

**Date:** 2026-05-01
**Status:** Implemented

## Goal

Close the Week Card moment with explicit, honest expectations: tell the user what they should do next (tap the `.ics`) and what the bot will / won't do (be passive, respond when messaged). The current flow ends silently after the `.ics` attachment.

## Decisions

See DECISIONS.md DT10. Short version: hardcoded message in `bot.js` after the `.ics` send. LLM is told (in SOUL.md) NOT to add its own sign-off, to avoid duplication.

## Files changed

- `bot.js` — post-`.ics` `ctx.reply()` with the new copy.
- `PRD.md` §4 Stage 3 — new step 4 documenting the hardcoded sign-off and its rationale.
- `SOUL.md` Stage 4 rules — explicit instruction to skip the closing sign-off (bot handles it).
- `DECISIONS.md` DT10 — full decision entry.
- This plan.

## Test plan

1. Restart bot.
2. Walk through to Stage 3 Week Card. Should see, in order:
   - LLM cleaned text (affirmation + benefit, no sign-off)
   - Formatted Week Card message
   - `.ics` attachment with caption
   - **New:** "All set 🌿 Tap the calendar file above..."
3. If the LLM still adds its own sign-off (e.g. *"Have a great week!"*) before the Week Card, that's a SOUL.md instruction-following failure on the free model — strengthen the wording or move the rule to AGENTS.md.

## Out of scope

- Pre-activity reminder automation (DT10 future evolution; PRD §6 Roadmap "Planned").
- Post-activity check-in (D19 ported as concept; needs activity ledger first).
- Weekly proactive nudge (Cloudflare Worker pattern from web app — won't port directly; bot would need its own scheduler).
