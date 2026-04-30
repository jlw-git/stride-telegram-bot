# Plan 007 — Reasoning-model token budget

**Date:** 2026-05-01
**Status:** Implemented

## Goal

Stop empty completions on the free `nemotron-3-nano-30b-a3b:free` model by giving its hidden reasoning phase enough token budget to also emit a visible reply.

## Root cause (from plan 006's diagnostic)

The retry-and-log instrumentation from plan 006 caught the failure:

```
finish_reason: 'length'
prompt_tokens: 3971
completion_tokens: 1024  ← ALL consumed
reasoning_tokens: 1065
content: null
```

`nemotron-3-nano-30b-a3b:free` is a **reasoning model** — it spends tokens *thinking* before producing visible output, and those thinking tokens count against `max_tokens`. With `max_tokens: 1024`, the model burned ~1000 tokens on chain-of-thought and had nothing left for the actual reply. The retry hit the same wall (deterministic failure given the same prompt + budget).

Reading the leaked `reasoning` field in the response, the model had actually composed a sensible reply (*"Great, J! 🌟 Tonight at 7pm you'll fit in a walk..."* with a Week Card JSON block) — it just got cut off mid-write because the cap was reached.

## Decisions

### Bump `max_tokens` 1024 → 4096

Cheap on free tier (no per-token cost). 4096 leaves ~3000 tokens of reply room after the typical ~1000-token reasoning phase. If the model thinks more on harder turns, there's still headroom.

For paid models (Sonnet, GPT) this raises max cost per call modestly, but the alternative — premature truncation — is a worse user experience.

### Add `reasoning: { effort: "low" }` hint

OpenRouter passes `reasoning.effort` through to models that support it (Anthropic extended thinking, OpenAI o-series, nemotron). On models that ignore it, no harm done. "Low" tells the model to think briefly — fewer reasoning tokens, more reply tokens, faster turn.

### Why not just switch to a non-reasoning :free model?

Worth considering as a follow-up. Candidates: `meta-llama/llama-3.3-70b-instruct:free`, `deepseek/deepseek-chat:free`. Skipping for now to keep the variable changing small — first verify the reasoning fix works, then evaluate model swap as a separate decision if quality issues persist.

## Files changed

- `bot.js` — `max_tokens: 4096`, added `reasoning: { effort: "low" }`. Comment block citing plan 006/007.
- This plan.

## Test plan

1. Restart bot (`npm start`). Already done.
2. From Telegram, replay the same flow that failed: get to Stage 2 narrowing, reply with an implicit-reference word like "Tonight" or "Tomorrow".
3. Expected: the model produces a visible reply (Stage 3 confirmation + Week Card JSON block + `.ics` attachment), not the "brain stalled" fallback.
4. If still empty: check the bot log for the new `finish_reason`. If it's still `'length'`, bump `max_tokens` higher (try 8192). If it's `'stop'` with empty content, the model is genuinely refusing — switch to a different model.

## Observations from the reasoning trace (separate issue)

The leaked reasoning showed the conversation had drifted from spec — onboarding was happening *interleaved* with goal-setting (model offered activity options before collecting name/location/interests, then asked for them later). SOUL.md says onboarding should happen FIRST when `USER.md` Profile is blank. The model is interpreting that loosely.

This is a separate prompt-engineering issue, not a token-budget issue. Likely needs:

- A stronger ordering rule in SOUL.md: *"If Profile is blank, you MUST collect name, neighbourhood, and interests BEFORE offering any activity options. Do not start Stage 1 until Profile is filled."*
- Or: structural enforcement in `bot.js` — short-circuit non-onboarding flows when Profile is blank.

Deferred to a follow-up plan once we confirm the token-budget fix lands.

## Out of scope

- Model swap to a non-reasoning :free model (separate decision).
- Onboarding-vs-goal-setting ordering fix (deferred per above).
- Exposing the reasoning trace to the user (privacy concern; reasoning is intended as internal scratch space).
