# Plan 054 — Fast Commitment Flow

## Goal

Increase the chance that a user reaches a realistic calendar commitment and
returns to act on it. The product should use behavioural techniques to remove
friction, not create a longer intake flow.

## Product decision

After the user selects an activity, target a Week Card in at most two follow-up
questions:

1. A combined day-and-time slot.
2. A location question only when it adds practical value.

Capacity, coping, and confidence remain useful signals, but are adaptive:

- infer capacity from the user's opening; otherwise include a low-friction
  default option;
- use `Home` or `Near [neighbourhood]` when a location is not material;
- create an if-then coping plan only after a named barrier or explicit friction;
- use the existing post-card confidence ruler to route low-confidence users to
  a smaller pivot.

## Changes shipped

- PRD §2 / §4: replaced standalone capacity and compulsory coping-plan rules
  with capacity-aware options and adaptive coping.
- SOUL.md: specifies combined schedule slots, default location, and a maximum
  of two follow-up questions before the Week Card.
- app.js: deterministic onboarding proceeds directly from motivation to
  tailored activity choices; no `await_capacity` state is created for new chats.
- scripts/verify-deterministic-onboarding.mjs: asserts the shorter onboarding
  path and moderate activity defaults.

## Compatibility

Existing chats that were already in `await_capacity` when deployed continue to
receive the old capacity menu once. Ordinary messages that include words such as
“packed” no longer get intercepted as a capacity answer.

## Verification

- `npm test` passes with the revised deterministic onboarding assertions.
- `npm run bundle-prompts` regenerates the Worker prompt bundle before deploy.

## Success signals for the demo

- Week Card created in under two minutes from first activity intent.
- Fewer than four user choices after the first intent statement.
- No decrease in low-confidence pivot acceptance or self-reported completion.
