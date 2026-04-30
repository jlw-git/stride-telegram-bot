# Plan 010 — Post-card sequence + .ics filename

**Date:** 2026-05-01
**Status:** Implemented

## Goal

Two small polish fixes to the Stage-3 delivery moment:

1. **`.ics` attachment is now the LAST message** in the chat (was second-to-last, sandwiched between the formatted Week Card and the post-card sign-off). The sign-off was pushing the file up off the user's screen. The `.ics` is the most action-bearing message in the flow — it should be the most prominent.
2. **`.ics` filename is now derived from the activity** (e.g. `15-min-evening-walk.ics`, `morning-yoga.ics`) rather than a generic `stride.ics`. Recognisable in the user's downloads folder; matches how they think about the goal.

## Decisions

See DECISIONS.md DT13. Short version:

- **Sequence:** Week Card → state persistence → sign-off (now says "tap the calendar file *below*") → `.ics` last.
- **Filename:** `slugifyActivity(card.activity).ics`. Slugify = lowercase, non-alphanumerics → hyphens, trim, cap 60 chars, fallback `stride-activity` for empty input.

## Files changed

- `bot.js` — Stage 3 block reordered. New top-level `slugifyActivity()` helper. Sign-off copy "above" → "below". Comment block tidied.
- `PRD.md` §4 Stage 3 step 4 — describes new ordering and filename derivation, cites DT10 + DT13.
- `DECISIONS.md` — DT13 added, full rationale for both sequence and filename.
- This plan.

## Test plan (manual)

1. Restart bot.
2. Walk through to a Week Card. Verify in Telegram, in order:
   - LLM cleaned text (affirmation + benefit, no sign-off — DT10 still in force)
   - Formatted Week Card message
   - Sign-off ("All set 🌿... tap the calendar file *below*...")
   - `.ics` attachment with caption "📥 Add to your calendar" — **most recent message in the chat**
3. Tap the `.ics` and check the filename. For "15-min evening walk" → `15-min-evening-walk.ics`. For "Morning yoga" → `morning-yoga.ics`.
4. Edge cases:
   - Activity with emoji: filename should drop the emoji (slugify keeps only `[a-z0-9]`).
   - Very long activity name (>60 chars): filename should be capped.
   - Empty/missing activity (shouldn't happen but): filename defaults to `stride-activity.ics`, no crash.

## Out of scope

- LLM-generated post-card sign-off (DT10 stands — predictable copy, future evolution to LLM-generated when warmer tone is needed).
- Including date in filename (`2026-05-05-evening-walk.ics`) — overkill for one-goal-at-a-time; revisit if multi-goal scheduling lands.
- Custom `.ics` titles inside the file (separate from filename). Currently the SUMMARY field is `${card.activity} (Stride)` from `weekCard.buildIcs()`; that's already descriptive.
