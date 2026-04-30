# Plan 011 — Structural onboarding gate

**Date:** 2026-05-01
**Status:** Implemented

## Goal

Stop the model from interleaving onboarding with goal-setting on weak free-tier models. The reasoning trace from plan 007 showed the bot offering activity options *before* it had a name / neighbourhood / interests, then asking for those mid-Stage-2 — a clear violation of SOUL.md's onboarding-first rule. Fix by changing the structure of the system prompt itself, not by asking the model more nicely.

## Decisions

See DECISIONS.md DT14. Short version:

- **Structural over soft.** When `USER.md` Profile is empty, inject a focused `ONBOARDING_PREAMBLE` immediately above SOUL.md. The preamble explicitly defers Stages 1–3 and gives the exact onboarding sequence. Once Profile is filled, the preamble disappears from the prompt automatically on the next turn.
- **Augment, don't replace.** SOUL.md is still included below the preamble — the model has the full context of what's coming, just told it isn't allowed to use it yet. (Option 3 from DT14.)

## Files changed

- `prompts.js` — new `ONBOARDING_PREAMBLE` constant. `buildSystemPrompt()` now also fetches `isNewUser(chatId)` (parallel with existing reads) and conditionally inserts the preamble between `AGENTS.md` and `SOUL.md`.
- `chatStore.js` — `isNewUser()` regex tightened from `\s*\S` to `[ \t]*\S`. The old regex matched across newlines, so a blank `- Name:` followed by `- Location:` was falsely registering as a filled name (the `\S` was matching the `-` of the next bullet). Caught during smoke test.
- `PRD.md` §5.8 — Onboarding section now documents the structural gate, citing DT14.
- `DECISIONS.md` — DT14 added with full context (the plan-007 reasoning trace observation, why structural beats soft on weak models, the `isNewUser` bug fix as a footnote).
- This plan.

## Test plan

### Already done (this session)

- Smoke test in `node`: new chat folder + empty profile → `isNewUser` true → assembled prompt contains `# ⚠️ ONBOARDING MODE — STRICT`. Filled profile → `isNewUser` false → preamble absent. Both pass.

### Manual end-to-end (in Telegram)

1. `/reset` to clear state.
2. Send "hi". Expected: warm intro + asks for name only (one question, no activity options yet, no menu of three).
3. Reply with name. Expected: asks neighbourhood only.
4. Reply with neighbourhood. Expected: asks interests only.
5. Reply with interest(s). Expected: brief acknowledgment ("Lovely, [name] — got it.") + Stage 1 warm open with 2–3 activity options + counterproposal hatch. The `ONBOARD_COMPLETE: {...}` line should be stripped from the visible message.
6. Inspect `sessions/<chatId>/USER.md` — Profile section should be filled in.
7. From this point on, the preamble is gone — the bot is in normal coaching flow.

If the model still offers activities before all three fields are filled, the gate failed and we need to either strengthen the preamble copy or escalate to Option 2 (full SOUL.md replacement).

## Out of scope

- **Hard structural gate** (rejecting LLM output that contains a Week Card during onboarding). Defer until the soft gate proves insufficient.
- **Profile changes via natural language** ("actually I'm in Pasir Ris now"). The LLM currently doesn't update USER.md mid-conversation — it only writes the initial profile via `ONBOARD_COMPLETE`. Profile-edit commands (plan 012) handle this directly.
- **Interruption handling** (user goes off-topic during onboarding — asks "what is Stride?" mid-question). The "Stay on goal, gracefully" rule from DT9 in SOUL.md still applies once the gate is active; the preamble doesn't override the rest of SOUL.md, just defers the conversation flow stages.
