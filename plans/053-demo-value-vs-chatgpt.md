# Plan 053 — Demo Value Test: Stride vs. General ChatGPT

> A demo validation plan. It tests whether Stride's behavioural workflow helps
> people form and follow through on one movement commitment better than ordinary
> ChatGPT. It is not a clinical study and does not change production behaviour.

## Decision to test

Stride should not compete with ChatGPT as a general health assistant. ChatGPT
will usually be the more valuable tool for broad questions, explanations,
research, or open-ended coaching.

Stride's value proposition is narrower:

> Help me turn an intention to move into one small activity I actually do this
> week.

The test asks whether its structured behavioural loop produces more concrete
commitments and more self-reported follow-through than users get from standard
ChatGPT.

## What Stride already contributes

| Behavioural mechanism | Current implementation | User benefit to test |
|---|---|---|
| Readiness matching | TTM stage tracked in `USER.md`; coaching language is tailored by stage. | The suggested activity feels achievable, not generic. |
| Friction reduction | Capacity calibration + concrete day, time, and location. | Less effort to decide when and where to act. |
| Implementation intentions | Barrier prompt followed by barrier-specific and affect-fallback if-then plans. | A fallback is ready before motivation drops. |
| Self-efficacy check | Post-card confidence ruler; low confidence proposes a smaller pivot. | The goal is right-sized before it becomes discouraging. |
| Habit reinforcement | Calendar file, activity reminder, completion check-in, reward-memory prompt. | The intention persists past the chat session. |
| Compassionate adaptation | Negotiated pivot after friction or non-completion; no shaming language. | Users return rather than abandon the plan. |

The mechanisms are useful only if users experience them as help, not as a
lengthy form. The demo therefore prioritises a fast, legible path to the Week
Card over showing every feature.

## Demo prototype experience

Use a pre-seeded demo profile. Do not make an audience watch onboarding.

1. User: “Work is packed and I’m tired.”
2. Stride offers two tiny, context-appropriate options.
3. User picks one; Stride gets day/time/location and creates the calendar file.
4. Demonstrate either a reminder or a low-confidence pivot: 20-minute walk →
   10-minute option.
5. End on the concrete outcome: a calendar commitment, not an inspirational
   chat response.

Target: commitment created in under 90 seconds and no more than four user
choices after the first intent statement.

## Two-week comparative test

### Participants

20–30 adults from the intended demo audience who want to move more this week.
Exclude the product team from the headline readout. This is directional demo
research, not statistical proof.

### Conditions

- **Stride:** Telegram bot, pre-seeded profile, normal Week Card/reminder/pivot
  flow.
- **ChatGPT:** normal ChatGPT, with the neutral starter prompt: “Help me choose
  one small physical activity I can realistically do this week. Ask only the
  questions you need to make it specific.” Do not give ChatGPT a custom Stride
  prompt; the point is to compare with the real substitute.

Assign participants alternately, or let each participant try both in a
counterbalanced order if the demo cohort is small. When using both, use a
different week/activity per condition to reduce recall effects.

### Success metrics

| Metric | Definition | Directional demo threshold |
|---|---|---|
| Specific commitment rate | % who leave with activity + day + time + location. | Stride leads ChatGPT by 15 percentage points. |
| Time to commitment | Median elapsed time from first message to a specific plan. | Under 2 minutes for Stride. |
| Follow-through | % self-reporting the planned activity within seven days. | Stride leads by 10 percentage points. |
| Week-two return | % who begin another planning interaction the following week. | At least 40% for Stride. |
| Preference | Forced choice: “Which would you use next week for this job?” | At least 60% choose Stride. |
| Burden | “This felt like too many questions” (1–5 agreement). | Median at most 2. |

Log result status as `yes`, `no`, or `unclear`; do not infer completion from
silence. Capture qualitative reasons verbatim, particularly when ChatGPT wins.

## Interview questions

Ask immediately after planning, then after seven days:

1. What did this help you do that you would not otherwise have done?
2. What, if anything, felt like unnecessary questioning?
3. Did the chosen activity feel realistic for your actual week?
4. Did you act on the plan? What got in the way or helped?
5. If you could keep only one for weekly movement support—Stride or ChatGPT—which
   would you choose and why?

## Decision rule

- **Proceed:** Stride wins specific commitment and preference, without a higher
  burden score. Focus roadmap on reminder reliability and the recovery/pivot
  loop.
- **Refine:** Users like the intent but find the flow long. Remove or defer a
  question, starting with capacity or confidence in the demo path.
- **Reposition or stop:** ChatGPT matches commitment and follow-through while
  users prefer its flexibility. Do not add more agentic features; find a sharper
  distribution or workflow advantage first.

## Out of scope

- Clinical efficacy claims, clinician review, or medical outcomes.
- A direct comparison of model intelligence.
- Event scouting, reports, and long-term-memory features; they obscure the core
  commitment-loop hypothesis.
