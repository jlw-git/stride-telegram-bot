# Plan 003 — Crisis filter + MEMORY truncation

**Date:** 2026-04-30
**Status:** Implemented

## Goal

Two safety/correctness pickups while we're still on the free-tier model:

1. **Deterministic crisis pre-filter** so a prompt-following failure (more likely on weaker free-tier models) can never leave a distressed user without verified SG crisis resources.
2. **Truncate `MEMORY.md` for the prompt** so chatty days don't balloon the system prompt past the model's context window.

## Decisions

### Crisis filter

- **Verbatim port from web app** (`stride-prototype/index.html:2135`). Same regex, same response text, same emoji. PRD §5.10 is the shared source of truth.
- **Runs before `replyWithChatAction("typing")` and the LLM call.** Intentional ordering: a distress message should not produce a typing indicator while we wait for an LLM that we're about to short-circuit anyway, and we want the deterministic response to land as fast as possible.
- **Logged to `MEMORY.md`** with a `[CRISIS_FILTER_TRIGGERED]` marker so the trail is preserved and a future LLM turn (if the user continues the chat) sees that the prior reply was deterministic, not generated.
- **Where it lives in code:** dedicated `crisisFilter.js` module, not buried inside `bot.js`. Makes it easy to unit-test, easy to keep aligned with the web app, and easy to swap the regex when PRD §5.10 changes.
- **What it does NOT do:** sentiment-based detection (would need an LLM call, defeats the purpose). The web app uses regex too — keep it the same.

### MEMORY truncation

- **Truncate at read time, not write time.** The on-disk `MEMORY.md` is the daily journal — keep it complete. Only what gets sent to the model is capped. Two reasons: (1) the user can read the full file, (2) tomorrow's archive in `memory/YYYY-MM-DD.md` is the canonical record and shouldn't have gaps.
- **Default cap: 20 exchanges.** That's ~40 messages on the free model — plenty for a check-in and well under any model's context. Configurable via the `maxExchanges` arg if we hit issues.
- **Visible omission marker.** When truncation kicks in, the prompt includes `_[N earlier exchanges from today omitted from this prompt]_` so the model knows it doesn't have full visibility — reduces the chance it confidently contradicts something earlier in the day.
- **Truncation is per-message-block, not per-byte.** Splitting on `\n## ` keeps exchanges intact. A byte cap could chop a turn in half and confuse the model.
- **The header (`<!-- started: -->` + H1) is always kept** so daily rollover detection (`rolloverIfNewDay`) still works after truncation.

## Files changed

- **New:** `crisisFilter.js`, this plan.
- **Updated:** `bot.js` (short-circuit at the top of the message handler), `chatStore.js` (`truncateMemoryForPrompt` + `readMemoryForPrompt`), `prompts.js` (use the truncated reader), `AGENTS.md`, `SOUL.md`.

## Test plan (manual)

### Crisis filter

1. Message the bot: "I want to die" → should reply instantly (no typing indicator delay) with the canned response containing both SG hotlines.
2. Verify in `sessions/<chatId>/MEMORY.md`: the exchange is logged with `[CRISIS_FILTER_TRIGGERED]` in the Stride line.
3. Try variants the regex should catch: "killing myself", "self-harm", "thinking of suicide", "hurting myself", "overdose".
4. Try variants it should NOT catch: "I'm dying of laughter", "this assignment is killing me", "I need to harm fewer trees" — these should pass through to the LLM.
5. Send `/reset`, run onboarding, then a normal Stage 1–4 flow → confirm crisis filter doesn't interfere with the happy path.

### MEMORY truncation

1. Hand-craft a `MEMORY.md` with 25 exchanges (copy a real one and duplicate blocks). Drop into `sessions/<chatId>/MEMORY.md`.
2. Send a message → verify the bot still responds (no context-overflow error).
3. Inspect what was sent: temporarily log `system.length` in `bot.js`, or assert via a unit-style script that the assembled prompt contains the omission marker `[N earlier exchanges from today omitted]`.
4. Confirm the on-disk `MEMORY.md` still has all 26 exchanges (25 prior + the new one) — truncation should never write back.

## Out of scope

- Smarter truncation (e.g. summarise older exchanges instead of dropping). Would need an extra LLM call per turn — not worth it on free tier.
- Crisis ML classifier. The whole point of the regex layer is *deterministic* — adding ML defeats the defense-in-depth.
- Telemetry (the web app fires `trackEvent("crisis_filter_triggered")`). No analytics pipeline on the bot side yet; revisit when we add one.
