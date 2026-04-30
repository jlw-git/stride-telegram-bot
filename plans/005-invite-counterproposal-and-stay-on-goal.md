# Plan 005 — Invite counterproposal + stay on goal gracefully

**Date:** 2026-05-01
**Status:** Implemented

## Goal

Make two implicit conversation-design principles explicit in the context files, so they survive on weaker free-tier models that don't infer them automatically:

1. **Invite counterproposal** — every options message ends with a soft hatch (e.g. *"or tell me something else that works for you"*). Options are a starting point, not a quiz.
2. **Stay on goal, gracefully** — when a user replies in an unexpected way, respond warmly to what they said and thread back to the next 3B step (Behavior → Barriers → Benefits). The conversation always heads toward one chosen, scheduled, calendared activity.

## Decisions

See DECISIONS.md DT9 for the full rationale. Short version:

- The web prototype had **Autonomy** and **Avoid open questions** as principles. Both implied something close to "invite counterproposal" but never said it directly. The Stage 1 instruction told the model what to do *if* a user proposed off-list — never to *invite* it upfront. On Sonnet 4.6 the implicit version was good enough; on `nemotron-3-nano-30b-a3b:free` it isn't. Make it explicit.
- The "stay on goal" discipline is the third missing layer. Without it, off-track replies can pull the conversation into chit-chat and the Week Card never lands. The 3B framework gives the rails; this principle gives the discipline of always returning to them.

## Files changed

**Doc-only — no code paths affected:**

- `PRD.md` §2 Design Principles — two new rows: "Invite counterproposal" (DT9), "Stay on goal, gracefully" (DT9).
- `PRD.md` §4 Stage 1 — rule line gains the counterproposal close requirement; example phrase extended to *"...Or tell me something else that fits your week better."*
- `SOUL.md` Style — added two bullets (always invite counterproposal; stay on goal, gracefully — with explicit 3B-thread-back instruction).
- `SOUL.md` Conversation flow Stage 1 — closing-invite requirement added.
- `DECISIONS.md` DT9 — full decision entry inserted before DT8 to keep DT8 last.
- This plan.

## Test plan (manual)

The bot is already running (`npm run dev` background). On the next message, the model will read the updated `SOUL.md` and `AGENTS.md`. To verify:

1. **`/reset`**, then say "hi" → onboarding (3 questions) → Stage 1 options. **The Stage 1 message should explicitly invite a counterproposal** with a phrase like *"or tell me something else..."* If it doesn't, the free model is failing to follow the new rule and we may need to lift the instruction further up the prompt or switch models.
2. After Stage 1 options appear, **counterpropose something off-list** (e.g. *"actually, I'd like to try table tennis"*). The model should accommodate enthusiastically and proceed to Stage 2 narrowing (D3, D4 still apply — clarify ambiguity, suggest sensible times).
3. **Test stay-on-goal:** at Stage 2 (after picking activity), reply with something off-track like *"how was your day?"* The model should respond warmly to the question in one short sentence, then thread back to *"...so — were you thinking morning, lunchtime, or evening for the walk?"*
4. **Edge case:** at Stage 2, reply with a vent like *"work has been so hard lately"*. The model should acknowledge warmly (one sentence, no shaming, no medical advice — D36 still applies), then thread back: *"a 10-min walk on a tough day is often more reset than chore. Want to try Tuesday or Thursday?"*

If any of these break on the free model, options:

- Move the "Stay on goal" instruction to AGENTS.md so it's higher in the assembled prompt.
- Add a short concrete example into SOUL.md Style.
- Switch `OPENROUTER_MODEL` to a paid model and compare — if it works there but not on free, we know it's a model-capability issue, not a prompt issue.

## Out of scope

- **Code-side enforcement.** We don't programmatically check that the model emitted a counterproposal hatch. Doing that would require parsing the reply, which adds fragility and doesn't catch the harder failure mode (the model paying lip service to the rule). Better to detect failures in user testing and tune the prompt.
- **Adapting the hatch wording.** The exact phrase shouldn't be hardcoded — the model should vary it naturally turn-to-turn. If hatches start sounding repetitive, we add a "vary the phrasing" hint to SOUL.md Style.
- **Drift detection metrics.** A "stay on goal" KPI (e.g. % of conversations that reach Week Card within 5 messages) would validate the rule's effectiveness, but that's PRD §1.4 success-metric territory and depends on analytics we haven't instrumented yet (PRD §6 Roadmap "Deferred").
