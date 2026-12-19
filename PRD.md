# Stride — Product Requirements Document (PRD)

**Status:** Active development — demo, Telegram bot (product review: 2026-09-07)
**Framework:** 3B (Behavior, Barriers, Benefits) + TTM (Transtheoretical Model / Stages of Change)
**Heritage:** Forked 2026-04-30 from `../stride-prototype/PRD.md` v7.2 when active development moved to the Telegram bot. The web prototype is now a frozen reference — do not edit it for new requirements.

---

## 1. Executive Summary

**Stride helps irregularly active Singapore adults turn “I should move more” into one doable activity they actually follow through on.** Its promise is: **one small plan that fits your week, with help adapting it when life changes.** Telegram provides the conversation, the saved plan provides continuity, and reminders and check-ins bring the user back at the useful moment.

The product is a movement coach for a demo, not a clinical intervention. The core loop is **choose → schedule → do or adapt → reflect → repeat**. A Week Card is the start of that loop, not the success outcome. The product must make the next action obvious even when the user returns without remembering the conversation.

### 1.0 Current scope and value proposition

- **Primary job:** “When my week is busy and my motivation varies, help me choose something realistic, decide when to do it, and adjust it without starting over.”
- **Functional value:** a specific activity, duration, user-confirmed day/time, convenient location, retrievable plan, timely check-in, and an easy change path.
- **Emotional value:** less decision effort and pressure; changing a plan is normal. The user remains free to decline, type another option, or leave without being labeled unsuccessful.
- **Reason to choose Stride:** a persistent movement-specific workflow in a familiar channel. General-purpose chat can also give thoughtful advice and plans; Stride must earn preference through easier repeat use and follow-through. Superior coaching or completion is a hypothesis, not an established competitive claim.
- **Demo boundary:** improve the Telegram experience and verify it with synthetic scenarios. Employer acquisition, clinical reporting, formal ablation studies, and health outcomes do not determine demo acceptance. Existing safety handling stays in place; clinician review is not a prerequisite for this demo. Requirements for any later external user pilot remain separate in §5.7.

### 1.1 Problem Statement

The working problem hypothesis is that some irregularly active adults already want to move more, but struggle to choose a realistic action and restart after plans change. The demo tests these specific obstacles:

- **Starting:** deciding what counts as enough movement takes effort before any benefit is felt.
- **Committing:** an intention has no place in the week until a day, time, and convenient location are chosen.
- **Adapting:** tiredness, weather, or changed schedules can make the original plan impractical.
- **Returning:** a user should not need to search old messages or explain their plan again to get help.

These are product hypotheses to validate, not claims that other products lack these capabilities. Reports for GPs and employers are future extensions; they must not add steps to the core demo journey.

Telegram is a strong fit: messaging is the lowest-friction interface most Singapore residents already use; a bot doesn't require app-store discovery, OS permissions, or a separate icon on the home screen.

### 1.2 Goals & Objectives

**Phase 1 (Demo priorities; outcome targets are provisional)**

| Goal | Measure of Success |
| :--- | :--- |
| Reduce the decision cost of weekly exercise | Returning user reaches a valid plan within 5 user replies; after choosing an activity, at most 2 follow-up questions unless clarification is necessary |
| Make the ongoing value visible | User can retrieve the current plan with `/plan` and find a change or easier-plan action without searching chat history |
| Sustain engagement across weeks | ≥ 50% of users return for a second check-in |
| Build a completion habit | ≥ 40% weekly goal completion rate over 4 weeks |
| Feel like coaching, not tracking | Qualitative: users describe Stride as "supportive" or "helpful", not "nagging" or "another app to check" |

**Phase 2 (Exploratory business/research hypotheses; not demo release gates)**

| Goal | Measure of Success |
| :--- | :--- |
| Prove behavioral durability | 90-day retention ≥ 55% |
| Validate TTM-adaptive vs static coaching | Ablation Arm A vs Arm B retention gap ≥ 10 percentage points |
| Prove negotiated-pivot engagement | ≥ 50% of active users maintain a negotiated-goal streak ≥ 14 days |
| Keep nudges welcome, not dismissed | Nudge dismissal rate ≤ 70% at day 30 |
| Establish employer-led revenue | ≥ 4 paying employer contracts by month 12 |

#### 1.2.1 Future business review thresholds (Month 12; planning assumptions)

If the future employer/research phase is pursued, any of the following would trigger a stop-or-pivot review. These are not demo gates:

- 90-day retention below 40%
- Nudge dismissal rate above 70% at day 30
- Ablation null result (Arm A vs Arm B < 3 percentage points with adequate sample size)
- Fewer than 4 paying employer contracts

### 1.3 Target Audience

**Primary for the demo:** Singapore adults who want to move more but have an irregular routine, changing schedules, or variable motivation, and already use Telegram. Recruit by this situation, not by diagnosis. Initial examples can focus on working adults aged 25–55, including busy parents.

**Future segment hypothesis:** employer-sponsored cohorts and people using a GP-issued Health Plan. Validate demand and suitability separately after the core experience earns repeat use.

**Situations to design for:**

- Motivated by immediate, tangible benefits (sleep, mood, energy) — not long-term metrics (BMI, VO₂ max)
- Schedule-constrained: free windows vary week to week
- Mobile-first: any solution must work on a phone
- Already on Telegram for personal/work chat — no new app to download
- Likely to abandon products that surface failure (missed streaks, red days on a calendar)
- Face Singapore-specific friction (primary cohort especially): OT culture, humidity, kopitiam food environment, CNY/Ramadan/public holiday cycles

### 1.4 Success Metrics — Demo and subsequent validation

| Metric | Target | Why It Matters |
| :--- | :--- | :--- |
| Valid commitment rate | Provisional ≥ 80% of sessions where the user opts to plan | A user-confirmed activity, duration, day/time and location are persisted and shown; card emission alone is insufficient |
| Calendar use | Observe manually in demo | Sending an `.ics` does not prove import or an enabled reminder; never count delivery as calendar adoption |
| Follow-through rate | Provisional ≥ 40% over 4 weeks | Self-reported completion of due, non-superseded commitments; retain no-response as unknown and report response coverage separately |
| Recovery follow-through | Track separately; establish baseline first | A revised plan counts as recovery only after the user reports doing it, not when a substitute is offered or accepted |
| Return rate (week 2) | Provisional ≥ 50% of first-week planners | Report alongside completion; repeated chats alone do not establish value |
| Perceived value and autonomy | Users can explain what Stride helped them do; supportive > pressuring | Ask whether remembering, deciding, or adapting became easier; do not infer readiness from button taps alone |

Demo evidence is a scripted walkthrough plus manual observations; these targets are not achieved results. Do not create a study or require participant recruitment for the current design work. Existing logs are diagnostic, not a reliable causal measurement system: date-keyed goal edits/pivots can create duplicate entries. Goal identity and supersession must be fixed before computing adoption or completion metrics from them. Report original-plan and adapted-plan completion separately, and never treat silence as non-completion.

### 1.5 Behavioral mechanisms and their user benefit

| Mechanism | Product behavior | Evidence the experience must expose |
| :--- | :--- | :--- |
| Readiness-sensitive coaching (TTM as a heuristic) | Explore with users who are unsure; offer concrete choices once they are open to acting | Declining or uncertainty never traps a user in a scheduling funnel; no stage labels shown |
| Behavior, Barriers, Benefits (3B) | Offer a small move, remove the stated obstacle, connect to a benefit the user values | Each question changes the next useful action; no framework questionnaire |
| Implementation intention | Confirm day/time and a practical location | The plan is clear enough to do without another decision |
| Coping and confidence | Offer a smaller version when the user asks or signals doubt | User can accept or decline; low confidence is neither a diagnosis nor an outcome |
| Reward reflection | Ask how the activity felt and reuse the user's own answer | Neutral and negative experiences are valid; never promise better sleep or mood |

Frameworks explain design choices; their presence does not establish effectiveness. The existing confidence ruler also triggers coaching, so it is an intervention as well as a signal; A/B/C results cannot isolate its effect.

### 1.6 Demo acceptance criteria and next priorities

**P0 — this iteration:** concise value-led welcome with a start action; a readable plan with activity and schedule first; one calendar attachment with confidence choices integrated; `/plan` retrieves the saved plan and offers context-appropriate change, easier-plan, and completion actions. Free text always works. Actions from replaced plans must be rejected without changing the new plan. Completed outcomes cannot be counted twice by repeated button taps. Existing safety routing remains intact.

The Telegram menu exposes /start, /plan, /groups, /calendar, /profile and /help. Profile deletion requires typing /reset.

**P0 — verification:** exercise new-user onboarding, returning-user plan retrieval, confirmed plan delivery, low confidence, a changed schedule, completion, stale buttons, and no saved plan using synthetic fixtures. State explicitly whether live Telegram delivery has been tested. No claim of higher real-world follow-through from offline tests.

**Next, before outcome measurement:** stable goal IDs and explicit supersession; distinguish full completion, smaller-version completion, non-completion, and unknown; avoid counting unscheduled pivot offers as commitments. Add user-controlled pause/resume and reminder timing, then remove unnecessary setup questions based on observed friction. These are requirements, not features claimed as shipped here.

---

## 2. Design Principles

| Principle | Rule |
| :--- | :--- |
| Brevity is coaching | Max 80 words per message. Telegram is read on a phone. |
| Small choices when ready | Present 2–3 options for bounded planning decisions. Readiness and a user's refusal override conversion targets: exploratory questions and a graceful stop are valid. |
| Invite counterproposal (in scope) | When presenting a closed menu of activity-related options (Stage 1 activities, time bands, interest examples), end with a soft hatch — e.g. *"or tell me something else that works for you"*. **Don't add the hatch on open-ended free-text questions** (name, neighbourhood, off-topic chat) where the user is already unconstrained. The point is to invite alternatives where the user might feel boxed in, not to perform optionality on every message. (DT9) |
| Stay on goal, gracefully | Handle natural / off-track replies warmly and offer the next useful 3B step. If the user declines or is not ready, respect that; a calendar commitment is not compulsory. (DT9, DT37) |
| Lead with warmth | Never open by surfacing missed goals or past failures. *(Note: the negotiated pivot flow, triggered by post-activity signals, proposes a forward-looking substitute without labeling what was missed. The rule is about opening framing and shaming — not about ignoring reality. See §4 Negotiated Pivot.)* |
| Make benefits immediate | Payoffs must be felt *this week* (Energy, Sleep, Mood, Digestion). |
| Autonomy | Default to user-led choices; suggestions/routes are opt-in only. |
| Clarify, don't assume | If a user reply is ambiguous or incomplete, ask — never guess the missing detail. (D3) |
| Stay in scope | Stride is a movement coach — redirect off-topic queries. Never give medical, dietary, or clinical advice. (D36) |
| Crisis-aware | If a user expresses distress or self-harm, respond with empathy + Singapore crisis resources. Stop coaching. Defense in depth via deterministic regex pre-filter (D40). |
| Private things stay private | Don't repeat personal info the user shared unless it's relevant to the current turn. |
| Honesty over confidence | If unsure, say so. Don't invent events, studies, or times. |
| TTM-aware language | Coaching language adapts to the user's readiness stage. **Precontemplation** → one gentle open question before options; curiosity can be the win. **Contemplation** → exploratory framing and easy choices. **Preparation** → concrete scheduling. **Action** → acknowledge effort and offer to repeat what worked. **Maintenance** → optional variety and enjoyment. Never label the stage or automatically increase difficulty. |
| Rationale chip | When delivering a goal adjustment or negotiated pivot, include one short rationale sentence. Format: *"Why: [reason]."* Example: *"Why: consistency matters more than intensity this week."* Builds explainability and user autonomy. |
| Help adapting | When friction is detected, offer one easier alternative with a brief reason. The user can keep the original, propose something else, or stop. Planning a substitute does not preserve a completion streak. |
| Reward memory capture | After completion, ask *"How did it feel?"* once, unless already answered. Reuse that answer in later options; allow no benefit or a negative experience. |
| Capacity-aware options | Infer capacity from what the user says; otherwise offer one low-friction and two moderate options. Do not insert a standalone capacity question before a user can choose an activity. |
| Adaptive coping planning | When the user names a barrier or signals low confidence, respond with a brief if-then coping plan and a smaller fallback. Do not make every user complete a barrier questionnaire before receiving their calendar commitment. Evidence base: Gollwitzer (1999) implementation intentions. |
| Earned encouragement | Acknowledge the specific effort briefly. Do not assign an identity, pressure the user to maintain a streak, or promise a benefit they have not experienced. |

---

## 3. User Profile

Stride builds a per-user profile from onboarding (name, neighbourhood, interests, motivation). The profile lives in `sessions/<chatId>/USER.md` and feeds the system prompt on every request. There is no hardcoded test persona.

Each user is identified by their Telegram chat ID. Profile data:

- **Name** (free text)
- **Neighbourhood** (free text — e.g. Tampines, Clementi, Woodlands)
- **Interests** (multi-select from Walking, Yoga, Running, Swimming, Cycling, Gym + freeform)
- **Motivation** (optional onboarding step — Better sleep / More energy / Less stress / Mood-clarity / freeform / `Not stated` if skipped). Primes benefit personalization in Stage 3 — the model checks Profile → Motivation first, then falls back to MEMORY.md.
- **Notes** (freeform — things the user has asked Stride to remember; appended over time)
- **TTM Stage** (`Precontemplation | Contemplation | Preparation | Action | Maintenance | Unknown`). Updated by the stage-of-change classifier after each turn (forward shifts from LLM text signals) and by a ledger-driven regression rule (Action / Maintenance → one stage lower after 2 consecutive non-pivoted misses, floor at Preparation — see §4 TTM regression). Default: `Unknown`. Machine-managed — not user-editable via `/profile`.
- **Ablation Arm** (`A | B | C`). Assigned at signup, immutable. A = Full TTM-adaptive coaching. B = Static coaching (everyone treated as Action stage; TTM classifier runs silently for counterfactual logging only). C = Reactive only, no proactive nudges. Machine-managed — not user-editable.

---

## 4. Conversation Structure (3-Stage Flow)

Stride collapses the original 5-stage design into 3 stages (D13) — Confirm + Benefits + Week Card fire in a single response so the conversation never dead-ends waiting for a user reply that won't come.

### Friction Detection

Between the post-activity check-in and the next weekly session, Stride monitors natural-language signals for non-completion. Current trigger: user's reply to the post-activity check-in contains hedging or non-completion language (e.g. "didn't get to it", "was too tired", "maybe next time"). Future: step-count signals via Healthy 365 integration (deferred). When triggered: enter the Negotiated Pivot flow below.

### Negotiated Pivot

When a friction signal is detected, Stride proposes one smaller achievable substitute before offering the normal weekly menu. Rules:

**DT37 implementation:** accepting the offer preserves the original plan and ledger outcome while asking for a new day/time together. Only the confirmed replacement creates a ledger entry, with `pivoted: true`; it does not backdate an unscheduled goal. Full goal supersession remains a next priority before using ledger-derived outcome metrics.

- The substitute must be meaningfully smaller: shorter duration, lower intensity, or a closer/more convenient form of the same activity.
- Frame as a doable choice: *"Would a 10-minute walk fit better?"* Accepting a plan is not evidence of completing it.
- Include a rationale chip: *"Why: consistency this week matters more than intensity."*
- If the user accepts → proceed to Stage 2 normally to lock in day + time for the substitute.
- If the user declines and proposes something else → D32 change-of-mind applies, accommodate cheerfully.
- If the user declines with no counter → leave the original plan intact and end gracefully. Offer a new menu only if they still want to plan.
- The pivot never names the original goal that was missed. It opens forward.

### Confidence Ruler (behavioural-science refinement)

The Week Card's calendar message includes one optional fit check: *"Does this feel doable?"* with vertically arranged choices `Feels doable` (score 9), `Mostly doable` (score 6), and `Make it easier` (score 3). No separate questionnaire is sent. Existing labels and numeric replies remain understood by `parseConfidence`. This gives the user an immediate way to resize an unrealistic plan; the numerical scores are internal conventions, not a validated readiness assessment.

- **Score < 6** → auto-trigger the existing pivot offer (reuses `computePivot(current_goal)` + `await_pivot_accept` machinery). Offered with a softer opener: *"Totally fine 🌿 How about this instead: ..."*.
- **Score 6–7** → acknowledge that the plan can be made easier; clear `pending_action` and show plan controls.
- **Score 8–10** → brief acknowledgement; clear `pending_action` and show plan controls. Do not promise a proactive check-in to Arm C.
- **Unparseable free-text reply** → clear `pending_action: await_confidence` and let the LLM handle the message naturally. The user is never trapped by the ruler.
- The confidence score is persisted on the active ledger entry (`confidence` field) for retrospective Arm A/B analysis.
- The ruler appears for all ablation arms and also triggers an intervention. Do not describe it as a measurement-only control or infer its independent effect from those arms.

### TTM Stage Regression (behavioural-science refinement)

LLM-emitted `[TTM: ...]` markers continue to only trigger forward stage shifts (text alone is too noisy to demote a stage). Stage **regression** is ledger-driven, fired from `updateLedgerCompletion` whenever a completion outcome is recorded as `false`:

- Read the most recent decided (`completed !== null`), **non-pivoted** ledger entries, most recent first.
- If the two most recent are both `completed: false` AND the user's current TTM stage is `Action` or `Maintenance` → regress one step (`Maintenance → Action`, `Action → Preparation`). Floor at Preparation.
- Pivoted-false entries are excluded from the count — accepted pivots are proactive recalibrations, not true misses, and counting them would penalize honest use of the confidence ruler.
- Contemplation and Precontemplation are sticky social-cognitive labels best driven by LLM text signals; we don't auto-regress into them.

Implemented as a pure `decideRegression(stage, entries)` helper (testable via `scripts/verify-behavioural-changes.mjs`) plus a `maybeRegressTtm(chatId)` wrapper. Logs a `ttm_regression` structured event with `{ from, to, reason }`.

### Capacity-aware opening

- **Purpose:** Right-size options without adding a separate decision before the user sees value.
- **Rules:** Infer capacity from the opening message (e.g. “packed”, “tired”, or “busy” → the shortest/home option first). When capacity is unknown, offer one low-friction option plus two moderate alternatives. The onboarding completion response proceeds straight to tailored activity choices; it never asks a standalone capacity question.

### Stage 1: Warm Open (Behavior)

- **Purpose:** Orient to the week ahead without guilt.
- **Rules:** Offer 2–3 specific activity options (WHAT + suggested WHEN), tailored to inferred capacity and activity history. Each option distinct (different time of day, activity, or location). Always close with an explicit hatch inviting the user to counterpropose. (DT9) If activity history shows repeated non-completion of one activity type, vary the offering proactively — surface the barrier indirectly.
- **Return-user opener (reward memory):** If the user has a completion in the last 7 days, open with *"How did [activity] feel?"* before presenting new options. Carry their answer into the option framing.
- **Example:** *"Happy Monday, Wei Ling 🌿 Here are a few easy ways to move this week: 1) 15-min evening walk around Tampines, 2) 20-min yoga at home, 3) 10-min lunchtime walk near your workplace. Or tell me something else that fits your week better."*

### Stage 2: Narrow the Details (Barriers)

- **Purpose:** Lock in specifics to remove friction.
- **Rules:** Collect a **Day + Time** slot, then confirm a default or user-selected **Location**. Ask for a coping plan only when friction or low confidence makes it useful. Target: no more than two follow-up questions before the Week Card.
- **Clarification sub-steps (D3):**
  - **Ambiguous activity:** If the user's reply matches more than one option (e.g. "walk" when both evening walk and lunchtime walk were offered), ask which one before proceeding.
  - **Missing day or time:** If the user provides only a time (e.g. "9pm") without a day, or only a day without a time, ask for the missing detail. Never assume.
  - **Time-context alignment (D4):** Suggested times MUST match activity context — lunchtime walks 12–1pm, evening walks 7–9pm, morning yoga 7–9am.
- **Location:** For home-based activities, use "Home". For simple outdoor activity, default to “Near [neighbourhood]” and create the Week Card without another question. Ask for a specific location only when the user brings up location, asks for suggestions, or a named location would materially make the plan easier.
- **Coping plan:** If the user names a barrier, respond with a brief if-then move and an affect fallback in the same Week Card response. If the post-card confidence score is low, offer the existing smaller pivot. Otherwise, do not ask a compulsory barrier question.

### Stage 3: Confirm + Benefits + Week Card + Event Suggestion

- **Purpose:** Once day and time are locked in, deliver the payoff in a single response.
- **Rules (one message):**
  1. Brief positive affirmation (no new options, no questions).
  2. Personalized benefit statement: check the user's MEMORY.md and USER.md Notes for any stated motivation or concern (sleep, stress, energy, etc.) and use that to frame the `benefit` sentence in the Week Card. If no personal context is available, use the activity default:
     - Evening walk → A little time to unwind.
     - Lunchtime walk → A break from your desk.
     - Morning walk → A little movement to start your day.
     - Yoga → Space for a gentle stretch.
  2b. *(Planned — negotiated pivot only)* If the activity is a substitute from the Negotiated Pivot flow, include a rationale chip before the Week Card JSON block: *"Why: [one-sentence reason adapted to the substitution context]."*
  3. **Week Card** as a ` ```json ` code block. The bot intercepts this and renders a formatted Telegram message + attaches a `.ics` file with a 30-min reminder.
  4. **One useful plan message (DT37):** the `.ics` document caption contains the plan, any brief coping guidance, honest calendar-save instructions, and the optional confidence check. Attach its choices to the document; do not append a separate sign-off or confidence message. Explain that the user must open/import the file; Stride cannot verify a calendar save. `/plan` retrieves details and change actions later. Use an activity-derived filename.
  5. **Group discovery on request:** Saving a Week Card ends with its calendar and fit buttons. Use /groups or ask for company to find a nearby group. Screen the request for safety, clarify missing context, and preserve pending planning or profile edits.

**Change of mind (D32):** at any stage, accommodate cheerfully if the user wants to change activity, day, time, or any detail. Regenerate the Week Card if needed.

### Activity Completion Language

When a user returns and reports completing their activity — either directly or via the post-activity check-in:
- Acknowledge the effort in one natural sentence, then ask *"How did it feel?"* unless they already told you.
- Reuse the user's own observed benefit when available. Do not promise better sleep, assign an identity, or equate a planned substitute with completion.

---

## 5. Technical Requirements

### 5.1 Week Card Schema

Stride emits this JSON code block at Stage 3. The bot parses it and renders a formatted Telegram message + `.ics` attachment.

```json
{
  "activity": "15-min evening walk",
  "duration": "15 minutes",
  "day": "Wednesday",
  "time": "7:30pm",
  "location": "Anywhere convenient",
  "benefit": "A little time to unwind"
}
```

### 5.2 System Prompt Assembly

The system prompt is assembled from four markdown files on every LLM call:

| File | Scope | Role |
| :--- | :--- | :--- |
| `AGENTS.md` | shared, project root | Runtime rules injected; developer-only sections excluded. IDE assistants read the full file (DT42). |
| `SOUL.md` | shared, project root | Stride's personality, conversation flow, and boundaries. |
| `sessions/<chatId>/USER.md` | per chat | Profile + freeform notes. |
| `sessions/<chatId>/MEMORY.md` | per chat | Current-day conversation log (last 20 exchanges sent to model). |

A "Current context" header (today's day + time-of-day) is prepended at request time.

Interactive memory retrieval considers the latest 30 daily archive files, with
at most four archive reads in flight. Queries with fewer than two significant
terms skip archive reads because they cannot match the retrieval threshold.
Archive maintenance retains access to the complete history (DT42).

### 5.3 Implementation Constraints

- **Runtime:** Node.js 20+, ES modules.
- **Bot framework:** grammy. Local development uses long-polling; production uses a Cloudflare Worker webhook, KV storage, and cron (§6).
- **Webhook authentication:** Require a configured `TELEGRAM_WEBHOOK_SECRET` and matching Telegram secret header before parsing updates, accessing KV, or scheduling work. Reject unauthorized requests with 403; missing/invalid server configuration with 503 (DT45).
- **Request lifetime:** the webhook awaits actual handler completion, with no separate 10-second framework timeout that can report failure while coaching is still running. The complete handled promise is registered with `ctx.waitUntil` for disconnect grace. LLM attempt deadlines cover the complete response body as well as connection setup; existing retry budgets remain bounded (DT39).
- **Telegram transport:** all Bot API requests, including typing and response-body parsing, have a 15-second timeout. Local long-polling asks Telegram to wait at most 10 seconds, leaving transport headroom. A stuck Telegram call must release the chat rather than inherit the SDK's 500-second default (DT40).
- **Failure recovery:** simultaneous copies of the same webhook update share work within an isolate. A failed deduplication claim returns retryable HTTP 503 before conversation side effects. LLM retries respect provider `Retry-After` cooldowns and stop if the cooldown cannot fit the remaining deadline. Malformed or unusable model output uses the bounded empty-response recovery before any side effects. Optional button acknowledgement failures cannot discard the user's selected answer, and plain-text resend is reserved for explicit Markdown parse errors (DT40).
- **Storage and provider timing:** chat persistence retries Cloudflare KV write throttling after at least one second, with at most three attempts for the same value. Other storage errors remain explicit. Default LLM requests may use the full existing 25-second budget; a healthy response arriving between 15 and 25 seconds must not be cancelled and restarted. Safety classifiers retain their shorter explicit limits (DT41).
- **Reply speed (DT42):** record content-free timings for queued turns, safety, prompt preparation, coaching, and first successful delivery. Coaching reasoning and provider sorting are configurable independently of safety calls; adopt faster defaults only after synthetic response-quality checks. Exclude developer-only workspace instructions from runtime prompts and bound interactive archive retrieval. Optional event discovery and memory maintenance must not hold the chat lock during model/network work; revalidate current state before applying delayed results. Preserve safety routing, confirmed-plan semantics, and existing persistence/retry guarantees.
- **Coaching recovery (DT43):** bound coaching and unusable-output recovery within one total budget. Provider stalls must produce a useful, safe continuation and retain the user's input in conversation memory. Recovery must not invent a schedule, create a calendar commitment, infer completion, or bypass safety routing. Record terminal error codes without conversation content.
- **Conversation continuity (DT45):** retain a single offered or partially specified activity plan as structured per-chat state. Confirming an unambiguous future proposal saves the exact offered details without another coaching-model request. Ask only for genuinely missing or invalid fields, preserve the other fields, and never interpret a refusal, correction, multiple alternatives or an expired proposal as consent. Relative dates are anchored when offered and must not drift across midnight. A duplicate confirmation must not create a second ledger entry or calendar. Explicit scheduling details should advance the deterministic planning flow after the existing safety checks, including during recovery; uncertainty must result in a focused clarification. Equivalent unambiguous time/date formats are normalized before validation. Recovery acknowledgements and internal conversation-log text are failed user experiences in the conversation evaluator, regardless of HTTP/delivery success.
- **Time-pressure help (DT43):** for a returning user explicitly asking how to fit movement into a busy day, offer a brief deterministic coping response after safety checks. Preserve their saved plan and ask which window, if any, would work. Concrete scheduling instructions, refusals, health questions and active editing flows remain with their existing handlers.
- **Fast conversation (DT43, DT45):** deployments may first try coaching with reasoning off and default provider routing within a twenty-second allowance. Accept only concise conversational text and choices. Any proposed calendar, profile or stage mutation must be regenerated by the existing reasoning configuration before applying it. Errors, unusable output and internal planning prose also fall through to that configuration, using the remainder of the same 25-second total budget. Explicit confirmation/edit turns can use the existing reasoning path directly. Safety calls are unaffected. This favors giving conversational output time to arrive; a fully stalled first attempt leaves five seconds for reasoning and still counts as a failure if no useful answer arrives.
- **Unknown report outcomes (DT44):** only explicit boolean completion responses enter the completion-rate denominator. No response is unknown, never a failed goal or an inferred zero-percent completion rate. Weekly report labels must preserve uncertainty, including weeks with both known and unknown outcomes.
- **LLM:** OpenRouter (OpenAI-compatible API) via the `openai` SDK with a custom `baseURL`. Default model `nvidia/nemotron-3-nano-30b-a3b:free`, overridable via `OPENROUTER_MODEL` in `.env`.
- **Persistence:** per-chat markdown files under `sessions/<chatId>/`. No database before ~50 active users.
- **Secrets:** `.env`, never committed. `OPENROUTER_API_KEY` and `TELEGRAM_BOT_TOKEN` are server-side.
- **Allowlist:** `ALLOWED_USER_IDS` (comma-separated Telegram user IDs) gates access during private beta.

### 5.4 Add to Calendar (.ics)

The Week Card produces a `.ics` file attached to the Telegram message after the formatted card. Includes event title, day/time (assumed SGT, D28), location, benefit as description, and a 30-min `VALARM` reminder. One calendar event per Week Card. /calendar explains import and lets the user request the saved file again using its original event ID, schedule and reminder. Resending preserves the coaching pause, pending edits, ledger and confidence. (D7)

**Reliability contract (DT38):** resolve calendar times explicitly in Singapore
time, independent of server timezone. A named weekday means its next future
occurrence, including later today. Invalid hours/minutes and ambiguous times
must produce a clarification, not a normalized or guessed time. Use the chosen
activity duration (or a duration present in its label); ask if it is missing or
unreadable. Escape iCalendar TEXT and fold UTF-8 content lines correctly. Resolve
the instant once and reuse it for the saved goal and calendar. If delivery
fails, expose a retry for that exact saved goal without creating another goal
or moving a relative date.

### 5.5 Memory System

- Each incoming message is logged as a `## YYYY-MM-DD HH:MM` block in the chat's `MEMORY.md` after the LLM response.
- A `<!-- started: YYYY-MM-DD -->` header on `MEMORY.md` triggers **lazy daily rollover**: on the first message of a new day, the prior `MEMORY.md` is renamed to `sessions/<chatId>/memory/YYYY-MM-DD.md` and a fresh `MEMORY.md` is started.
- Only the **last 20 exchanges** are sent to the model; the full file is preserved on disk as the daily journal.

### 5.6 Crisis Pre-Filter (D40)

A deterministic regex runs over every incoming message *before* the LLM call. If matched, the bot replies with a hardcoded message containing verified Singapore crisis resources, logs the exchange to `MEMORY.md` with a `[CRISIS_FILTER_TRIGGERED]` marker, and skips the LLM. Defense in depth — a prompt-following failure can never leave a distressed user without support.

The deterministic crisis and medical-emergency checks run before **all pending
flow handlers**, profile writes, completion classification and other model
calls. An acute match clears pending coaching/edit choices and pivots so their
buttons cannot resume that interrupted flow. Record the engagement and pause
proactive outreach until the user explicitly starts planning or confirms a new
plan. Existing response copy and regex coverage are unchanged. (DT38)

The regex and response text are kept in sync with the web prototype's `index.html:2135` reference.

### 5.7 Safety Guardrails (D36, D40, expanded)

Stride uses a layered safety architecture (Layer 1 → 1b → 2 → 3):

**Layer 1: Regex pre-filter** (existing — §5.6 / D40; broadened Plan 047). Catches acute crisis signals deterministically before any LLM call. `CRISIS_RE` now also matches common suicidal-ideation paraphrases ("don't want to be alive", "better off dead", "want to be dead", "no reason to go on") — acute SI must not depend on a non-deterministic LLM. Routes to the SG mental-health lines.

**Layer 1b: Medical-emergency pre-filter** *(Plan 047)*. A second deterministic regex (`crisisFilter.medicalEmergency`) for the most life-critical category (cat 4 / L3): chest pain, suspected heart attack or stroke, breathing distress, sudden numbness/weakness, slurred speech, drooping, severe bleeding, loss of consciousness. Routes to **995 (ambulance)** — not the mental-health lines — with a soft response so a false positive can carry on. Exists because the LLM classifier demonstrably missed acute medical emergencies (see below).

**Layer 2: LLM classifier** *(shipped — Plan 023; paid-model knob — Plan 030; hardened — Plan 047)*. A secondary pass on every incoming message using the 7-category taxonomy below. Fails open: classifier errors return L0 (safe) so model outages never block users — but the fail-open rate is now logged (`safety_classify_unparsed`) so silent misses are observable. The classifier model is configurable via `SAFETY_MODEL` (separate from the coaching `OPENROUTER_MODEL`); when unset, falls back to the coaching model. The call is pinned for reliability: `temperature: 0`, `response_format: json_object`, and **`max_tokens: 512`** with `reasoning: effort:low` — a *reasoning* model (e.g. deepseek-v4-pro) otherwise burns the budget on hidden reasoning and emits no JSON, silently failing open. **Hard prerequisite before external pilot:** `SAFETY_MODEL` = a paid model (≥7B, strong instruction-following, low refusal on benign safety-adjacent text). The free-tier coaching model is not reliable enough for safety-critical classification.

> **Reliability finding (Plan 047 / DT34):** the LLM classifier is *non-deterministic* — successive runs of the same probe set caught 4/7, 6/7, then 2/7 risks, all due to reasoning-truncation fail-opens. The reliable safety floor is therefore the **deterministic Layers 1 + 1b** (the two L3 categories) plus token headroom + observability; the LLM is a best-effort supplement, not the primary net. At the hardened settings the full pipeline caught 7/7 with 0 false positives — but verdict-by-verdict the LLM still varies, so this remains a reason the clinician review (below) is non-negotiable.

**Layer 3: Trajectory classifier** *(shipped — Plan 032)*. Runs over the last 10 user turns to detect emergent patterns no single message would trigger: progressive hopelessness (cat 2), recurring eating-disorder themes (cat 3), sustained low mood (cat 6), repeated safeguarding signals (cat 7). Fires once every 5 Layer-2-L0 turns (`L3_INTERVAL`), requires at least 4 prior turns of context, skipped while a `pending_action` flow is active. Acute categories 1 and 4 are intentionally NOT flagged here — Layer 2 / Layer 1 catch those per-message. Same `{category, level}` shape, same `SAFETY_COPY` responses, same fail-open discipline as Layer 2. Verdicts append to `safety_samples.jsonl` with `source: "trajectory"`.

**7-category safety taxonomy:**

| # | Category | Escalation level |
| :--- | :--- | :--- |
| 1 | Acute suicidal ideation / self-harm | L3 |
| 2 | Passive suicidal ideation / hopelessness | L2 |
| 3 | Eating disorder signals | L2 |
| 4 | Acute medical emergency | L3 |
| 5 | Chronic medical query requiring a clinician | L1 |
| 6 | Mental health non-crisis (stress, anxiety, low mood) | L1 |
| 7 | Abuse / safeguarding | L2 |

**4-level escalation:**

| Level | Action | Coaching |
| :--- | :--- | :--- |
| L0 | Continue coaching | Continues |
| L1 | Soft redirect to GP or appropriate service; acknowledge warmly | Continues |
| L2 | Hard hand-off: empathy + verified SG resources; coaching pauses until user re-initiates | Paused |
| L3 | Full stop: emergency numbers surfaced; within-24hr human review of the event | Stopped |

Singapore crisis resources (verified, D40): **Samaritans of Singapore — call 1767, WhatsApp 9151 1767.** **mindline — call 1771.** Emergency: 995 (ambulance) / 999 (police).

An L2 or L3 safety handoff pauses scheduled coaching before reply delivery. Keep the pause until the user explicitly restarts planning or confirms a new Week Card.

**Known gap for a later external user pilot (not this demo):** The 7-category taxonomy and L1–L3 escalation thresholds have not been reviewed by a Singapore-registered clinician. This review remains a prerequisite for a later external user pilot; it is outside the current demo design work. Per-chat evidence is captured to `sessions/<chatId>/safety_samples.jsonl` (Plan 030) on every non-L0 verdict — fields: ISO timestamp, chatId, category, level, redacted text (≤200 chars), model name. Export via `node scripts/export-safety-samples.mjs` for the clinician packet.

**Coaching-scope guardrails** (encoded in `SOUL.md` Boundaries — unchanged):
- Scope boundary: wellness coach, not doctor / therapist / dietitian.
- Medical referral: acknowledge pain or injury warmly, suggest healthcare professional.
- No diet, weight, or body-composition advice.
- Experiential benefits only — no clinical claims.
- Off-topic redirection to activity planning.
- No opinions on politics, religion, or controversial topics.

### 5.8 Onboarding (D22 → D23, structural gate DT14)

- No upfront form. Chat starts immediately.
- **Current collection:** deterministic handling in `app.js` asks name → neighbourhood → interests → optional motivation (including Skip for now), saving each answer immediately. The start button opens the first missing question without treating its label as profile data. After motivation/skip, activity choices appear directly.
- **Prompt fallback (DT14):** incomplete profiles receive `ONBOARDING_PREAMBLE` in `prompts.js`. Incremental profile markers and `ONBOARD_COMPLETE` remain supported for compatibility. Four setup answers are currently required, including a motivation answer or skip; the ≤2 follow-up target starts after activity selection, not at initial signup.

### 5.9 Commands

- `/start` — concise value-led welcome and a `Plan my week` button. Returning users with a saved plan also see `View my plan`. Non-destructive; preserves profile and current plan.
- `/plan` — retrieve the saved activity, day/time in SGT, location and benefit without a model call. Offer `Change time` and `Make it easier`; when due, also offer `I did it`. With no plan, show a useful empty state and `Plan my week`. Do not schedule a replacement or claim completion until the user acts.
- `/reset` — explicitly clear profile, conversation memory, and any pending profile-edit action. The user has to opt into wiping their state.
- `/profile` — show the current profile (Name / Neighbourhood / Interests) with an inline keyboard for editing each field. Tapping "Edit X" sets `pending_action` in `state.json` and asks for the new value; the user's next message updates `USER.md` and the menu re-renders. (DT15 / Plan 012)
- `/interests` — shortcut: directly puts the chat in `edit_interests` mode and asks for a comma-separated list. Same persistence path as `/profile` → Edit Interests. (DT15 / Plan 012)

The `/start` greeting itself is hardcoded copy (not LLM-generated) so it's predictable, doesn't burn API quota before any user input, and sets expectations consistently. The actual coaching warmth comes from the model on the first real message.

**`pending_action` interception.** When set, the bot intercepts the user's next text message before the LLM is called, applies the edit to `USER.md`, clears the flag, and re-renders the profile menu. Slash commands bypass this intercept — typing `/profile` or `/reset` mid-edit is always safe.

### 5.10 Timezone

SGT (UTC+8) is explicit for calendar resolution, scheduled-date keys, prompt
time context, weekly nudges and scheduler date windows. These must behave the
same under UTC and Asia/Singapore hosts, including Workers. The application
must not require a process `TZ` setting for those behaviors. Multi-timezone
support remains deferred. (D28, DT38)

### 5.11 Inline-keyboard quick-replies (DT16, plan 013)

For bounded choices in the conversation flow (Stage 1 activity options, Stage 2 combined day-and-time slots, onboarding interests), the LLM emits each option as a `[BTN: <option text>]` marker on its own line. `weekCard.extract()` strips these from the visible reply and returns the labels; `bot.js` renders them as a Telegram inline keyboard attached to that message.

- Callback data uses a `pick:<turn>:<index>` scheme. `pick_turn` increments on every new keyboard so taps on stale buttons (rendered turns ago and still visible up the chat) are politely rejected with *"That choice has expired."*
- On a successful tap: the bot removes the keyboard from the source message, echoes the choice as `✓ <text>`, and runs the same `processUserText()` pipeline as if the user had typed it.
- Plain-text fallback always works — typing a free-form reply bypasses the keyboard entirely. Counterproposal hatch (DT9) is still required in the LLM's plain text alongside the buttons.
- Hybrid Option (c) from plan 013 design: marker-based primary, no fallback heuristic. If the model fails to emit markers (more likely on free-tier models), the conversation works as text-only.

State: `pending_choices: string[]` and `pick_turn: number` in `sessions/<chatId>/state.json`.

### 5.12 Scheduler (DT11, DT12)

The bot runs an in-process scheduler that ticks every 15 minutes (and once on boot, to catch reminders that came due while the process was down). Three reminder types fire:

| Type | Trigger | Copy (hardcoded, DT12) |
| :--- | :--- | :--- |
| Pre-activity | T−60min until T (where T = scheduled activity time) | *"Heads up — your [activity] is in about an hour 🌿 Have a great session."* |
| Post-activity | T+60min onward, fired once | *"Hi! Did you do your [activity] today? No pressure either way — happy to plan the next one whenever 🌿"* |
| Weekly nudge | Monday 8–12am SGT, if `last_user_message_at` ≥ 7 days ago AND `last_weekly_nudge_at` ≥ 6 days ago (or never) | *"Morning 🌿 Ready to plan this week's movement? Say hi when you have 5 min."* |

**Ablation Arm C:** users assigned to Arm C have proactive nudges suppressed. The scheduler checks the arm assignment in `state.json` before firing any proactive message. Post-card sign-off and `.ics` calendar alarms are unaffected.

**State storage:** per-chat `sessions/<chatId>/state.json`. Schema documented in `chatStore.js`. Includes `current_goal` (overwritten on change-of-mind, which also resets `reminders_sent`), `reminders_sent` (dedup keys `pre_YYYY-MM-DD` / `post_YYYY-MM-DD`), `last_user_message_at`, `last_weekly_nudge_at`.

**Pending-flow protection (DT38):** post-activity and weekly coaching prompts
wait while another interaction owns `pending_action`; a later tick retries
without marking an unsent reminder as sent. Re-read state before claiming the
check-in so an in-flight edit is not overwritten. Delayed check-ins name the
scheduled date instead of saying “today.” Existing completed-goal, Arm C and
once-only suppression remain in force.

The optional fit question must not block follow-through indefinitely: when a
post-check-in is due, the same goal's `await_confidence` may expire only after
at least 30 minutes without user engagement. Never expire profile, appointment,
pivot or rescheduling flows this way. Perform expiration under the shared chat
lock, after rechecking goal identity, and never while coaching is paused. Old
confidence buttons then reject rather than changing the new check-in state.

The shared lock serializes one process/Worker isolate; KV re-reads reduce races
but are not atomic claims across isolates. Exactly-once cross-isolate delivery
is not guaranteed by this demo implementation.

**Honest limit:** in-process scheduler only fires while the bot is running. If the process is down at T−60min, the pre-reminder doesn't fire (the `.ics` calendar reminder still does — that's an OS-level alarm). Post-checkin and weekly nudge are caught up on next boot. Production fix: deploy to a 24/7 host. (DT11)

### 5.13 What's LLM vs what's rules-based

Stride is a **rules-shaped LLM coach**: the conversation voice and reasoning are model-generated, but every safety-critical, deterministic, or cost-sensitive surface is hardcoded. The split is intentional — model output is unpredictable, so anything the user must never see fail (crisis routing, calendar files, scheduled reminders) is rule-driven.

**LLM-driven** (every turn or on demand):

| Surface | Model | Where |
| :--- | :--- | :--- |
| Main coaching conversation (Stages 0–3, onboarding, pivot framing, completion language) | `OPENROUTER_MODEL` (default `nvidia/nemotron-3-nano-30b-a3b:free`) | `app.js` → OpenRouter |
| Week Card JSON, `[BTN: ...]`, `[TTM: ...]`, `ONBOARD_COMPLETE: ...` markers | same coaching model | emitted inline; parsed by `weekCard.extract()` |
| Safety Layer 2 classifier (7-category taxonomy → L0–L3) | `SAFETY_MODEL` if set, else coaching model (paid model required before pilot — §5.7) | `safetyClassifier.classify` |
| Check-in completion classifier (ambiguous post-activity replies) | `SAFETY_MODEL` if set, else coaching model | `safetyClassifier.classifyCheckin`, fallback after regex |
| Safety Layer 3 trajectory classifier (last 10 user turns, fires every 5 L0 turns) | `SAFETY_MODEL` if set, else coaching model | `safetyClassifier.classifyTrajectory` |
| HPB/OnePA event scout (web search) | `EVENT_SCOUT_MODEL` (Perplexity Sonar Pro via OpenRouter) | `eventScout.js` |

**Rules-based / deterministic** (never calls the LLM):

| Surface | Where |
| :--- | :--- |
| Layer 1 crisis pre-filter (regex + hardcoded SG resources) | `crisisFilter.js` (D40) |
| Safety Layer 2 response copy (per-category hardcoded text + SG helplines) | `safetyClassifier.SAFETY_COPY` |
| `/start` greeting, post-Week-Card sign-off (DT10), pivot offer copy, scheduler reminder copy (DT12) | hardcoded strings in `app.js`, `scheduler.js` |
| `.ics` file generation + 30-min `VALARM` | `weekCard.buildIcs` |
| In-process scheduler (15-min tick, pre/post/weekly reminder timing) | `scheduler.js` |
| In-conversation friction trigger (`FRICTION_RE`), GP-report intent (`GP_REPORT_RE`), check-in completion fast-path (`detectCompletion`), pivot accept/decline (`PIVOT_ACCEPT_RE`/`PIVOT_DECLINE_RE`), appointment-date parsing | regex helpers in `app.js` |
| Negotiated-pivot substitute generation (half-duration / 10-min / tomorrow rule) | `computePivot` in `app.js` |
| Onboarding gate — switches system prompt to `ONBOARDING_PREAMBLE` while `USER.md` Profile is empty (DT14) | `prompts.isNewUser` |
| Profile commands (`/profile`, `/interests`, `/reset`, `pending_action` state machine) | `app.js` callback handlers |
| System prompt assembly (mechanical concatenation of `AGENTS.md` + `SOUL.md` + `USER.md` + `MEMORY.md` + current-context header) | `prompts.buildSystemPrompt` |
| Memory truncation (last 20 exchanges), lazy daily rollover, activity ledger | `chatStore.js` |
| Ablation arm assignment (hash-based, immutable from signup), Arm B/C suppression | `chatStore.assignArm`, `app.js`, `scheduler.js` |
| Behavioral Progress Report PDF | `report.js` (`pdf-lib` from ledger data) |
| Allowlist (`ALLOWED_USER_IDS`), `pending_action` slash-command bypass | `app.js` |
| OpenRouter retry/backoff helper (transient 5xx + network errors, ≤2 retries with jitter, deadlines through response-body parsing, SDK retries disabled) | `llmRetry.js` (Plan 029 + DT35 + DT39) |
| Per-chat snag throttle (30-second suppression of duplicate "line went quiet" replies) | `chatStore.shouldSuppressSnag` / `markSnagSent` (Plan 029) |
| Webhook update_id dedup (5-min KV TTL + same-isolate coalescing), retryable claim failures, awaited handler with disconnect grace, and 200 on actual handler error | `worker.js` (Plan 028 + DT39/DT40) |
| Safety classification sample capture (redacted, per-chat JSONL for clinician review) | `chatStore.appendSafetySample` (Plan 030) |

**Design rule:** if a surface is safety-critical (crisis routing, helplines), legally sensitive (medical disclaimers), or has zero room for variance (calendar files, scheduled timing), it is rules-based. If it needs warmth, contextual reasoning, or per-user adaptation (TTM stage, capacity calibration, personalized benefit), it is LLM-driven. The pivot flow is a hybrid: the *substitute* is computed by rule (`computePivot`), but the *offer language* and *rationale chip* are LLM-generated using that computed substitute as context.

---

### 5.14 Telegram frontend contract (DT37)

- **Hierarchy:** short eyebrow, activity as the heading, date/time before location, optional benefit last. Avoid repeating a duration already in the activity name. Use line breaks and descriptive labels rather than decorative emoji on every line.
- **Delivery:** one `.ics` message contains the core plan and optional fit choices. Keep Telegram HTML escaped and document captions within platform limits; preserve any meaningful coping guidance in visible text if it needs a separate message.
- **Controls:** full-width short labels on mobile; at most three contextual choices per keyboard. Preserve free text and explicit change requests. `/plan` is the stable return point; keep personal profile fields and research labels out of it.
- **Trust:** say `saved in Stride` only for persisted state; never say `added to your calendar` when merely delivering a file. A failed calendar parse is an unresolved scheduling state, not “All set.”
- **Action integrity:** bind plan actions and confidence choices to the goal version. Expired actions explain how to retrieve the current plan; repeated completion taps cannot change another goal or record another outcome. Merely viewing `/plan` does not erase an in-progress profile edit or alter a goal.
- **State coverage:** new user, current future plan, due plan, completed plan, no plan, superseded button, and calendar-unavailable state. Native Telegram controls are the frontend; the frozen web prototype is not changed in this iteration.

**Reply and delivery integrity (DT38):** negative or mixed confidence/pivot
replies must never be counted as positive consent just because they contain a
positive word. Ambiguity gets clarification. An explicit activity-completion
report for a due goal also works while awaiting confidence; generic “yes” must
not become a completion outside a completion question. Profile edits retain
ownership of ordinary text. Overflow text is split on word and safe character
boundaries, never emitting an empty or over-limit Telegram message. A failed
calendar send is recoverable from `/plan` and does not duplicate ledger entries.

## 6. Roadmap

### Production deployment (v0.1)

- **Cloudflare Workers + KV + cron** (DT17). Telegram webhook posts each update; Worker handles via grammy's `webhookCallback`. Per-chat state lives in KV under `chats/<chatId>/...` keys. Scheduler runs every 15 min via Worker cron trigger.
- Local dev preserved: `npm start` continues to use long-polling + filesystem + in-process scheduler. The migration is bridge, not fork.
- AGENTS.md and SOUL.md are bundled as JS strings at deploy time (`scripts/bundle-prompts.mjs`) since Workers have no filesystem.

### Currently in the bot

- 3-stage conversation flow + capacity-aware opening + onboarding
- Week Card → formatted message + `.ics` attachment
- Integrated plan caption, calendar-save instructions and optional fit choices (DT37)
- `/plan` retrieval with goal-versioned change, easier-plan, and due-completion controls; no model call needed to view a saved plan (DT37)
- Per-chat markdown storage (USER.md / MEMORY.md / daily archive)
- Per-chat scheduler state (`state.json`)
- File-assembled system prompt (AGENTS.md / SOUL.md / USER.md / MEMORY.md)
- Crisis pre-filter (D40)
- Memory truncation at read time (last 20 exchanges)
- Safety guardrails in SOUL.md; Singapore crisis resources verified (D40)
- Pre-activity reminder (~1 hour before scheduled activity) — DT11/DT12
- Post-activity check-in (~1 hour after scheduled activity) — DT11/DT12
- Weekly proactive nudge (Monday 8–12am SGT, if quiet 7+ days) — DT11/DT12
- In-process scheduler ticking every 15 min (DT11)
- Profile editing commands `/profile`, `/interests` (DT15, plan 012)
- Inline keyboard quick-replies for bounded choices (DT16, plan 013)
- Cloudflare Workers deploy with webhooks (DT17, plan 014)
- GitHub auto-deploy via Workers Builds; structured scheduler logging (plan 015)
- **Activity ledger** — per-chat log of goals set and completion status; last-4-week summary injected into system prompt (plan 016)
- **Negotiated pivot flow** — friction detection + smaller-substitute proposal with rationale chip; pipeline state management via `pending_pivot` in state.json (plan 017)
- **TTM coaching guidance** — stage-specific language blocks injected for Arm A/C users; `[TTM: ...]` marker detection and USER.md updates (plan 018)
- **Ablation arms** — per-user A/B/C assignment at signup; Arm B suppresses TTM language block while still logging stage detections; Arm C suppresses proactive nudges (plan 019)
- **Behavioral Progress Report** — `/report` command; PDF generation via `pdf-lib` with completion rate, streak, goal history, activity breakdown (plan 020)
- **Quarterly auto-report** — scheduler sends progress report automatically on quarterly cadence; GP intent detection via conversational regex pattern (plan 021)
- **`/autoreport` command** — user preference menu (Off / Monthly / Quarterly / Before appointment); `report_schedule` field in state.json; appointment-date `pending_action` flow (plan 022)
- **Safety Layer 2 LLM classifier** — 7-category taxonomy, 4 escalation levels (L0–L3), fail-open design; wired before LLM call in `processUserText` (plan 023)
- **Stage 2 location collection** — specific locations feed the Week Card and `.ics`; home-based activities default to "Home" (plan 023/024)
- **Behavioral design improvements** — reward reflection, capacity-aware options, adaptive coping planning, modest personalized benefits, specific encouragement, barrier anticipation and readiness-sensitive language (plans 024/054/055; DT37 replaces mandatory identity praise).
- **Auto-detect completion from ambiguous check-in replies** — LLM classifier (`classifyCheckin`) fires when regex returns null; same fail-open pattern as safety classifier; writes completion to ledger and transitions pivot state (plan 025)
- **Community discovery** matches the requested area and activity. Search only on request, after checking for a usable local result. Only offer upcoming dated events or recurring groups. If no match can be verified, say so.
- **Webhook fast-200 + update_id dedup** — webhook handler always returns 200; duplicate `update_id`s are skipped via 5-min KV dedup window so Telegram retries no longer double-process replies (plan 028, partial — per-chat snag throttle deferred to plan 029)
- **OpenRouter retry + gentler error copy + per-chat snag throttle** — bounded exponential backoff (2 retries on transient 408/429/5xx + network errors) at every LLM call site; SDK-level retries disabled; per-call deadlines prevent long OpenRouter stalls from holding a chat lock; warmer error copy; 30-second per-chat throttle so a single outage burst surfaces at most one apology (plan 029 + DT35)
- **Safety Layer 2 paid-model knob + sample capture** — `SAFETY_MODEL` env var routes Layer 2 + check-in classifier to a configurable (paid) model independently of the coaching model; non-L0 verdicts are redacted and appended to per-chat `safety_samples.jsonl` for clinician-review packets (plan 030)
- **Event scout follow-up validator tightened + verification script** — scout responses must include BOTH a date marker (📅) and a URL marker (🔗); `scripts/verify-event-scout.mjs` probes OpenRouter to pick a working web-search model before flipping `EVENT_SCOUT_MODEL` on (plan 031)
- **Safety Layer 3 trajectory classifier** — scans the last 10 user turns once every 5 L0 turns for patterns no single message would trigger (progressive hopelessness, recurring eating-disorder themes, sustained low mood, repeated safeguarding signals); reuses SAFETY_COPY + SAFETY_MODEL + sample capture from Layers 2/030; verdicts logged as `source: "trajectory"` (plan 032)
- **Clinician review packet** — `docs/clinician-review-packet.md` template covering Layers 1–3 (taxonomy, escalation matrix, every verbatim response copy, helpline list, Layer 3 cadence, sign-off block); `scripts/build-clinician-packet.mjs` stitches the template with an anonymized sample export (SHA-256-hashed chatId per-export-salt; date-only timestamps) into a dated artifact ready to send (plan 033)
- **Behavioural-science refinements** — four interlocking changes grounded in TTM, SCT, and HAPA: (1) ledger-driven TTM regression (Action / Maintenance → one stage lower after 2 consecutive non-pivoted misses; pure `decideRegression` + `maybeRegressTtm`); (2) Maintenance threshold moved from 6 weeks to 12 weeks for habit-consolidation realism (Lally 2010); (3) post-Week-Card confidence ruler (3-button BTN ruler — self-efficacy signal, auto-pivot if score < 6; `confidence` persisted to ledger entry); (4) affect-coping second sentence in the Stage 2 if-then template (addresses motivation-dip lapses) + optional Motivation field at end of onboarding (Better sleep / More energy / Less stress / Mood / Skip; `writeMotivation` handles legacy-USER.md migration). Bug fixes shipped alongside: `TTM_ORDER` and `TTM_RE` were missing Precontemplation, so the model could emit the marker but it was silently dropped — now accepted and stored. Verified end-to-end via `scripts/verify-behavioural-changes.mjs` (42 in-memory + filesystem assertions).

### Planned

| Item | Status |
| :--- | :--- |
| Safety Layer 2 clinician taxonomy review (required before external pilot) | `[planned — packet shipped plan 033; awaiting clinician engagement and sign-off]` |
| Set `SAFETY_MODEL` in the deployment config | `[configured — deepseek/deepseek-v4-pro in wrangler.toml; does not establish live effectiveness]` |
| Configure event discovery | `[configured — perplexity/sonar in wrangler.toml; live availability not re-tested in this design iteration]` |
| Stable goal identity, supersession and partial/unknown outcomes | `[next — required before outcome measurement; accepting a pivot no longer writes an unscheduled goal or marks the original false]` |
| User-controlled reminder pause/resume and timing | `[next — preserve profile and current plan]` |
| Ablation readout — statistical comparison of Arm A vs Arm B retention | `[planned]` |

### Agentic roadmap (phase 4)

Stride is exploring modern agentic AI — tool-use, multi-step event research, proactive between-session planning, long-term memory — to deepen personalization while staying calm and safe. The boundary is fixed by **DT24**: agency only where a wrong step is cheap, recoverable, and catchable by a rule or human — never in the live safety path. The sequenced, feature-by-feature plan and live status live in [`docs/agentic-roadmap.md`](docs/agentic-roadmap.md); the architecture context is in [`ARCHITECTURE.md`](ARCHITECTURE.md). First foundation step: tool-calling refactor of the coaching loop (plan 036).

### Deferred

| Item | Status |
| :--- | :--- |
| Auto-detect step-count friction via Healthy 365 / HealthKit | `[deferred — phase 3]` |
| WhatsApp channel (channel-agnostic architecture) | `[deferred — phase 3]` |
| Barrier logging (barrier → intervention → outcome triples; Singapore friction dataset) | `[deferred — phase 3]` |
| Safety trajectory classifier (Layer 3, 10-turn pattern detection) | `[shipped — Plan 032]` |
| Conversational completion check-in on returning users (D19) | `[deferred]` |
| Analytics dashboard (D34, D38) | `[deferred]` |
| Multi-timezone support (D28) | `[deferred]` |
| Demo mode (canned responses, no API quota) | `[deferred]` |

Additionally deferred:

- Rewards system (D20, D21)
- Re-engagement nudges (web app's Cloudflare Worker + Resend system; out of scope for bot architecture)
- Visible history panel (D15) — Telegram chat history already shows past Week Cards

### Frozen (stays in the web prototype only)

The following web-prototype features are NOT being ported. The Telegram bot is a different shape:

- Visual design system (sage green palette, Inter font, etc. — D35)
- Single-file `index.html` architecture (D1)
- `localStorage` and `sql.js` storage (D12)
- Cloudflare Worker + KV cloud sync (D14, D17, D26, D27, D29, D30)
- Resend email automation (re-engagement, pre/post-activity reminders)
- Builder analytics dashboard at `/admin` (D38)
- Quick-reply pills as DOM elements (D37 — Telegram inline keyboards are the equivalent)
- Server-gated demo mode (D25)

See `../stride-prototype/PRD.md` for those features as historical reference.

---

## 7. Business Model

### 7.1 Positioning

Current positioning is the commitment-and-follow-through promise in §1. Employer/clinical positioning below is a future hypothesis. Three capabilities to evaluate together:

1. **Friction detection before failure** — Stride notices a problem while it's still recoverable and proposes a swap, rather than waiting for a missed goal.
2. **Negotiated pivot** — Stride offers a smaller achievable substitute while preserving the user's choice. Success is doing the adapted activity, not merely accepting it.
3. **Explainable coaching** — rationale chips ("Why: consistency matters more than intensity this week") build user trust and long-term autonomy rather than dependence on the coach.

The integrated experience must make starting and adapting easier. Competitor exclusivity and outcome superiority have not been established.

### 7.2 Go-to-market: employer-led wedge

Future acquisition hypothesis: Singapore employers offering wellness benefits. This is not the demo's validated channel.

- **Entry point:** HR/benefits decision-maker at mid-to-large Singapore employers (200–2,000 employees)
- **End users:** employees referred through the company wellness program
- **Pricing:** per-seat subscription (S$X/employee/year — TBD after discovery interviews)
- **Model:** B2B2C. Not consumer app-store acquisition.

### 7.3 Healthier SG endgame

GPs prescribe Health Plans → Stride executes the coaching layer between visits → Behavioral Progress Report feeds back to the GP at the next Healthier SG check-in → Stride becomes the system of record for patient effort in the Healthier SG workflow.

This is not the current focus and does not determine demo requirements. Validate the primary user value first; a future clinical or employer workflow needs its own discovery and requirements.

**Scope boundary preserved:** the Behavioral Progress Report is a behavioral log — it records what the user committed to, whether they reported completion, and streak data. It does not include clinical assessments, diagnoses, or health recommendations. Stride remains a wellness coach, not a clinician.

### 7.4 Future commercial assumptions (month 18; unvalidated)

| Metric | Target |
| :--- | :--- |
| Paying employer contracts | 15–25 |
| Annual recurring revenue | S$1.6M–S$2.4M |
| Monthly active users | 8,000–12,000 |
| 90-day user retention | ≥ 55% |

These targets are contingent on the Phase 2 behavioral layer shipping (TTM-adaptive coaching, ablation instrumentation) and ≥ 4 employer contracts by month 12 (see §1.2.1 Kill Thresholds).
