# Stride — Product Requirements Document (PRD)

**Status:** Active development (Telegram bot)
**Framework:** 3B (Behavior, Barriers, Benefits) + TTM (Transtheoretical Model / Stages of Change)
**Heritage:** Forked 2026-04-30 from `../stride-prototype/PRD.md` v7.2 when active development moved to the Telegram bot. The web prototype is now a frozen reference — do not edit it for new requirements.

---

## 1. Executive Summary

Stride is an AI health coach for Singapore residents, delivered as a Telegram bot. Unlike static tracking apps, Stride uses **conversational reasoning** to negotiate weekly health micro-goals. The core experience is a 5-minute weekly chat that ends with a visual **Week Card** message and a calendar `.ics` attachment with a 30-minute reminder. Stride's behavioral model bridges the clinic-to-home gap — detecting friction before failure, negotiating achievable pivots, and explaining its reasoning so users build autonomy over time.

### 1.1 Problem Statement

Singapore's National Health Survey shows that ~40% of adults don't meet recommended physical activity guidelines — not because they lack information, but because they lack **a consistent, low-friction starting point each week**. Existing solutions fall into two traps:

- **Tracking apps** (Fitbit, MyFitnessPal) assume the user is already motivated. They monitor activity but don't help initiate it. When a user falls off, the dashboard becomes a guilt screen.
- **Generic health advice** ("walk 10,000 steps") is one-size-fits-all. It doesn't account for a user's schedule, location, or energy level on any given week.
- **Clinic handoff failure:** GPs prescribing exercise via Healthier SG Health Plans have no visibility into whether patients execute between visits. The plan exists; the follow-through system does not.
- **At-risk gap:** For working adults flagged with elevated BMI, borderline BP, or prediabetic HbA1c, missed goals create guilt → disengagement. No product negotiates the recovery.

The gap: **no product helps the average person decide, commit to, and follow through on one small health action per week** — adapted to their real life, without judgement when they miss, and no product generates a structured record of weekly effort a GP can reference at a Healthier SG check-in.

Telegram is a strong fit: messaging is the lowest-friction interface most Singapore residents already use; a bot doesn't require app-store discovery, OS permissions, or a separate icon on the home screen.

### 1.2 Goals & Objectives

**Phase 1 (Prototype)**

| Goal | Measure of Success |
| :--- | :--- |
| Reduce the decision cost of weekly exercise | User commits to a specific activity within 5 messages (< 5 min) |
| Sustain engagement across weeks | ≥ 50% of users return for a second check-in |
| Build a completion habit | ≥ 40% weekly goal completion rate over 4 weeks |
| Feel like coaching, not tracking | Qualitative: users describe Stride as "supportive" or "helpful", not "nagging" or "another app to check" |

**Phase 2 (TTM-adaptive behavioral layer)**

| Goal | Measure of Success |
| :--- | :--- |
| Prove behavioral durability | 90-day retention ≥ 55% |
| Validate TTM-adaptive vs static coaching | Ablation Arm A vs Arm B retention gap ≥ 10 percentage points |
| Prove negotiated-pivot engagement | ≥ 50% of active users maintain a negotiated-goal streak ≥ 14 days |
| Keep nudges welcome, not dismissed | Nudge dismissal rate ≤ 70% at day 30 |
| Establish employer-led revenue | ≥ 4 paying employer contracts by month 12 |

#### 1.2.1 Kill Thresholds (Month 12)

Any of the following triggers a stop-or-pivot review before further investment:

- 90-day retention below 40%
- Nudge dismissal rate above 70% at day 30
- Ablation null result (Arm A vs Arm B < 3 percentage points with adequate sample size)
- Fewer than 4 paying employer contracts

### 1.3 Target Audience

**Primary (employer-led, at-risk cohort):** Working adults aged 35–55, Singapore residents. Often flagged at-risk (elevated BMI, borderline blood pressure, prediabetic HbA1c). Enrolled or eligible for Healthier SG; have a GP-issued Health Plan they struggle to execute. Acquired through employer wellness programs, not consumer channels.

**Secondary (open/direct access):** Singapore residents aged 25–45 who are irregularly active — they know they should move more, occasionally do, but have no weekly routine. Busy professionals, parents, or students who would benefit from a gentle external nudge.

**Key traits (both tiers):**

- Motivated by immediate, tangible benefits (sleep, mood, energy) — not long-term metrics (BMI, VO₂ max)
- Schedule-constrained: free windows vary week to week
- Mobile-first: any solution must work on a phone
- Already on Telegram for personal/work chat — no new app to download
- Likely to abandon products that surface failure (missed streaks, red days on a calendar)
- Face Singapore-specific friction (primary cohort especially): OT culture, humidity, kopitiam food environment, CNY/Ramadan/public holiday cycles

### 1.4 Success Metrics — Phase 1 (Prototype)

| Metric | Target | Why It Matters |
| :--- | :--- | :--- |
| Conversation completion rate | ≥ 80% reach Week Card | Validates the flow doesn't have dead ends |
| Calendar export rate | ≥ 50% of Week Cards | Signals the commitment device is working |
| Return rate (week 2) | ≥ 50% | Proves the experience is worth repeating |
| Goal completion rate | ≥ 40% over 4 weeks | The core outcome — did the user actually move? |
| Tone perception | Qualitative: "supportive" > "nagging" | Validates the 3B framework and no-shame design |

Analytics instrumentation is deferred (see §6 Roadmap). Metrics measured manually during Phase 1. Phase 2 metrics are in §1.2.

---

## 2. Design Principles

| Principle | Rule |
| :--- | :--- |
| Brevity is coaching | Max 80 words per message. Telegram is read on a phone. |
| Avoid open questions | Always present 2–3 options; never ask "what are your goals?" |
| Invite counterproposal (in scope) | When presenting a closed menu of activity-related options (Stage 1 activities, time bands, interest examples), end with a soft hatch — e.g. *"or tell me something else that works for you"*. **Don't add the hatch on open-ended free-text questions** (name, neighbourhood, off-topic chat) where the user is already unconstrained. The point is to invite alternatives where the user might feel boxed in, not to perform optionality on every message. (DT9) |
| Stay on goal, gracefully | Handle natural / off-track replies warmly, but always thread the conversation back to the next 3B step (Behavior → Barriers → Benefits). The conversation is always heading toward one chosen, scheduled, calendared activity. (DT9) |
| Lead with warmth | Never open by surfacing missed goals or past failures. *(Note: the negotiated pivot flow, triggered by post-activity signals, proposes a forward-looking substitute without labeling what was missed. The rule is about opening framing and shaming — not about ignoring reality. See §4 Negotiated Pivot.)* |
| Make benefits immediate | Payoffs must be felt *this week* (Energy, Sleep, Mood, Digestion). |
| Autonomy | Default to user-led choices; suggestions/routes are opt-in only. |
| Clarify, don't assume | If a user reply is ambiguous or incomplete, ask — never guess the missing detail. (D3) |
| Stay in scope | Stride is a movement coach — redirect off-topic queries. Never give medical, dietary, or clinical advice. (D36) |
| Crisis-aware | If a user expresses distress or self-harm, respond with empathy + Singapore crisis resources. Stop coaching. Defense in depth via deterministic regex pre-filter (D40). |
| Private things stay private | Don't repeat personal info the user shared unless it's relevant to the current turn. |
| Honesty over confidence | If unsure, say so. Don't invent events, studies, or times. |
| TTM-aware language | Coaching language adapts to the user's readiness stage. **Precontemplation** → motivational interviewing, one open question before any options, the win is curiosity not commitment. **Contemplation** → lower-commitment options + exploratory framing. **Preparation** → build on recent efforts, concrete scheduling. **Action** → identity affirmation + slightly more ambitious options. **Maintenance** → variety, new challenge, long-term sustainability. Never label the stage to the user. |
| Rationale chip | When delivering a goal adjustment or negotiated pivot, include one short rationale sentence. Format: *"Why: [reason]."* Example: *"Why: consistency matters more than intensity this week."* Builds explainability and user autonomy. |
| Negotiated pivot, not silence | When friction is detected (user signals non-completion or barrier), propose one smaller achievable alternative that preserves the behavioral streak. Do not default to silence or "try again next week." See §4 for the pivot flow. |
| Reward memory capture | When a user returns after a recent completion (≤ 7 days), open with a reward memory question — *"How did it feel?"* — before presenting new options. Closes the habit loop; connects the experiential outcome to next-cycle motivation. |
| Capacity calibration | Before presenting activity options, ask one brief question: *"How's your week looking — packed, or a bit more room?"* Right-size options to stated capacity: packed → shortest/home options; more room → moderate/novel. Skip during onboarding and when the user's message already signals capacity (e.g. "crazy week"). |
| Coping planning | After day, time, and location are confirmed, ask *"What might get in the way of [activity] on [day]?"* Respond with a brief if-then: *"If [barrier], then [coping move]."* One exchange only. Evidence base: Gollwitzer (1999) implementation intentions. |
| Identity-reinforcing completion language | When acknowledging activity completion, lead with identity (*"Someone who shows up for themselves — that's you 🌿"*) not action praise (*"Great job!"*). Connect to the user's stated motivation when available. |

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

- The substitute must be meaningfully smaller: shorter duration, lower intensity, or a closer/more convenient form of the same activity.
- Frame as streak-preserving: *"Even a 10-minute walk counts — and it keeps your streak going."*
- Include a rationale chip: *"Why: consistency this week matters more than intensity."*
- If the user accepts → proceed to Stage 2 normally to lock in day + time for the substitute.
- If the user declines and proposes something else → D32 change-of-mind applies, accommodate cheerfully.
- If the user declines with no counter → resume Stage 1 (full activity menu).
- The pivot never names the original goal that was missed. It opens forward.

### Confidence Ruler (behavioural-science refinement)

After the Week Card + `.ics` + (optional) event suggestion are delivered, the bot sends one hardcoded follow-up: *"One quick check — how sure do you feel about this?"* with three BTN options — `Not so sure` (score 3), `Pretty sure` (score 6), `Feeling good` (score 9). Free-text replies parse via `parseConfidence`. Rationale: self-efficacy (Bandura) is the strongest individual-level predictor of behaviour change, and pre-activity confidence gives a non-text signal to act on before the goal comes due.

- **Score < 6** → auto-trigger the existing pivot offer (reuses `computePivot(current_goal)` + `await_pivot_accept` machinery). Offered with a softer opener: *"Totally fine 🌿 How about this instead: ..."*.
- **Score 6–7** → brief ack ("Good. I'll check in after.") + clear `pending_action`.
- **Score 8–10** → brief ack ("Love that energy 🌿") + clear `pending_action`.
- **Unparseable free-text reply** → clear `pending_action: await_confidence` and let the LLM handle the message naturally. The user is never trapped by the ruler.
- The confidence score is persisted on the active ledger entry (`confidence` field) for retrospective Arm A/B analysis.
- The ruler fires for all ablation arms — it's a measurement, not a coaching intervention.

### TTM Stage Regression (behavioural-science refinement)

LLM-emitted `[TTM: ...]` markers continue to only trigger forward stage shifts (text alone is too noisy to demote a stage). Stage **regression** is ledger-driven, fired from `updateLedgerCompletion` whenever a completion outcome is recorded as `false`:

- Read the most recent decided (`completed !== null`), **non-pivoted** ledger entries, most recent first.
- If the two most recent are both `completed: false` AND the user's current TTM stage is `Action` or `Maintenance` → regress one step (`Maintenance → Action`, `Action → Preparation`). Floor at Preparation.
- Pivoted-false entries are excluded from the count — accepted pivots are proactive recalibrations, not true misses, and counting them would penalize honest use of the confidence ruler.
- Contemplation and Precontemplation are sticky social-cognitive labels best driven by LLM text signals; we don't auto-regress into them.

Implemented as a pure `decideRegression(stage, entries)` helper (testable via `scripts/verify-behavioural-changes.mjs`) plus a `maybeRegressTtm(chatId)` wrapper. Logs a `ttm_regression` structured event with `{ from, to, reason }`.

### Stage 0: Capacity Check

- **Purpose:** Right-size the week's options before presenting them.
- **Rules:** On the first check-in turn, ask one brief question — *"How's your week looking — pretty packed, or a bit more room than usual?"* — with three BTN options (Packed week / Some room / Pretty open). Tailor Stage 1 options to the answer: packed → shortest-duration, home-based or near-home activities; more room → moderate duration or something new. Skip during onboarding; skip if the user's message already signals capacity.

### Stage 1: Warm Open (Behavior)

- **Purpose:** Orient to the week ahead without guilt.
- **Rules:** Offer 2–3 specific activity options (WHAT + suggested WHEN), tailored to capacity calibration and activity history. Each option distinct (different time of day, activity, or location). Always close with an explicit hatch inviting the user to counterpropose. (DT9) If activity history shows repeated non-completion of one activity type, vary the offering proactively — surface the barrier indirectly.
- **Return-user opener (reward memory):** If the user has a completion in the last 7 days, open with *"How did [activity] feel?"* before presenting new options. Carry their answer into the option framing.
- **Example:** *"Happy Monday, Wei Ling 🌿 Here are a few easy ways to move this week: 1) 15-min evening walk around Tampines, 2) 20-min yoga at home, 3) 10-min lunchtime walk near your workplace. Or tell me something else that fits your week better."*

### Stage 2: Narrow the Details (Barriers)

- **Purpose:** Lock in specifics to remove friction.
- **Rules:** Collect **Day**, **Time**, **Location**, and **Coping Plan** in order. Max 4 follow-up questions.
- **Clarification sub-steps (D3):**
  - **Ambiguous activity:** If the user's reply matches more than one option (e.g. "walk" when both evening walk and lunchtime walk were offered), ask which one before proceeding.
  - **Missing day or time:** If the user provides only a time (e.g. "9pm") without a day, or only a day without a time, ask for the missing detail. Never assume.
  - **Time-context alignment (D4):** Suggested times MUST match activity context — lunchtime walks 12–1pm, evening walks 7–9pm, morning yoga 7–9am.
- **Location:** After day and time are confirmed, ask where the user plans to go. Suggest 2–3 specific nearby spots based on their neighbourhood (park, sports complex, named route) with a freeform hatch. For home-based activities (yoga, stretching, home workout), skip and use "Home". The answer feeds directly into the Week Card and `.ics` event.
- **Coping plan:** After location is confirmed, ask: *"One thing — what might get in the way of [activity] on [day]?"* When they answer, respond with a brief if-then: *"If [barrier], then [coping move] — so you still get to check it off."* One exchange only. If the user brushes it off, accept warmly and proceed.

### Stage 3: Confirm + Benefits + Week Card + Event Suggestion

- **Purpose:** Once day and time are locked in, deliver the payoff in a single response.
- **Rules (one message):**
  1. Brief positive affirmation (no new options, no questions).
  2. Personalized benefit statement: check the user's MEMORY.md and USER.md Notes for any stated motivation or concern (sleep, stress, energy, etc.) and use that to frame the `benefit` sentence in the Week Card. If no personal context is available, use the activity default:
     - Evening walk → Better sleep tonight.
     - Lunchtime walk → Better focus and energy in the afternoon.
     - Morning walk → More energy by mid-morning.
     - Yoga → Less tension and calmer mood all evening.
  2b. *(Planned — negotiated pivot only)* If the activity is a substitute from the Negotiated Pivot flow, include a rationale chip before the Week Card JSON block: *"Why: [one-sentence reason adapted to the substitution context]."*
  3. **Week Card** as a ` ```json ` code block. The bot intercepts this and renders a formatted Telegram message + attaches a `.ics` file with a 30-min reminder.
  4. **Post-card sign-off, then `.ics` last (hardcoded by `bot.js`, not the LLM):** the bot sends a closing message naming what the user should do next, then attaches the `.ics` as the *final* message so the CTA is the most prominent thing in the chat (DT13). Current copy: *"All set 🌿 Tap the calendar file below to save it with a 30-min reminder. Message me anytime — when plans change, after the activity to share how it went, or to start next week's check-in."* The `.ics` filename is derived from the activity (e.g. `15-min-evening-walk.ics`) so it's recognisable in the user's downloads. Hardcoded for predictability, zero API cost, and so wording evolves as automation lands. (DT10, DT13)
  5. **(Future)** Event Suggestion: an HPB/OnePA community event near the user's neighbourhood, framed as a barrier-reducer or benefit-amplifier (D5/D6). Single inline link, no separate CTA. Skip silently if nothing fits. (Not implemented in current bot — see §6 Roadmap.)

**Change of mind (D32):** at any stage, accommodate cheerfully if the user wants to change activity, day, time, or any detail. Regenerate the Week Card if needed.

### Activity Completion Language

When a user returns and reports completing their activity — either directly or via the post-activity check-in:
- Lead with identity language: *"Someone who shows up for themselves — that's you 🌿"* rather than *"Great job completing your walk!"*
- Connect to their stated motivation if available in USER.md Notes or MEMORY.md (e.g. sleep → *"Your body — and your sleep — will thank you"*).
- One sentence max. Then move to the reward memory question (*"How did it feel?"*) to open the next check-in cycle.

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
  "benefit": "Better sleep tonight"
}
```

### 5.2 System Prompt Assembly

The system prompt is assembled from four markdown files on every LLM call:

| File | Scope | Role |
| :--- | :--- | :--- |
| `AGENTS.md` | shared, project root | Workspace rules. Read by the runtime LLM and IDE assistants. |
| `SOUL.md` | shared, project root | Stride's personality, conversation flow, and boundaries. |
| `sessions/<chatId>/USER.md` | per chat | Profile + freeform notes. |
| `sessions/<chatId>/MEMORY.md` | per chat | Current-day conversation log (last 20 exchanges sent to model). |

A "Current context" header (today's day + time-of-day) is prepended at request time.

### 5.3 Implementation Constraints

- **Runtime:** Node.js 20+, ES modules.
- **Bot framework:** [grammy](https://grammy.dev), long-polling. Webhook deployment is deferred until we have hosting.
- **LLM:** OpenRouter (OpenAI-compatible API) via the `openai` SDK with a custom `baseURL`. Default model `nvidia/nemotron-3-nano-30b-a3b:free`, overridable via `OPENROUTER_MODEL` in `.env`.
- **Persistence:** per-chat markdown files under `sessions/<chatId>/`. No database before ~50 active users.
- **Secrets:** `.env`, never committed. `OPENROUTER_API_KEY` and `TELEGRAM_BOT_TOKEN` are server-side.
- **Allowlist:** `ALLOWED_USER_IDS` (comma-separated Telegram user IDs) gates access during private beta.

### 5.4 Add to Calendar (.ics)

The Week Card produces a `.ics` file attached to the Telegram message after the formatted card. Includes event title, day/time (assumed SGT, D28), location, benefit as description, and a 30-min `VALARM` reminder. One file per Week Card. (D7)

### 5.5 Memory System

- Each incoming message is logged as a `## YYYY-MM-DD HH:MM` block in the chat's `MEMORY.md` after the LLM response.
- A `<!-- started: YYYY-MM-DD -->` header on `MEMORY.md` triggers **lazy daily rollover**: on the first message of a new day, the prior `MEMORY.md` is renamed to `sessions/<chatId>/memory/YYYY-MM-DD.md` and a fresh `MEMORY.md` is started.
- Only the **last 20 exchanges** are sent to the model; the full file is preserved on disk as the daily journal.

### 5.6 Crisis Pre-Filter (D40)

A deterministic regex runs over every incoming message *before* the LLM call. If matched, the bot replies with a hardcoded message containing verified Singapore crisis resources, logs the exchange to `MEMORY.md` with a `[CRISIS_FILTER_TRIGGERED]` marker, and skips the LLM. Defense in depth — a prompt-following failure can never leave a distressed user without support.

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

**Known gap (hard prerequisite before external pilot):** The 7-category taxonomy and L1–L3 escalation thresholds have not been reviewed by a Singapore-registered clinician. This review must be completed and documented here before any external user pilot. Per-chat evidence is captured to `sessions/<chatId>/safety_samples.jsonl` (Plan 030) on every non-L0 verdict — fields: ISO timestamp, chatId, category, level, redacted text (≤200 chars), model name. Export via `node scripts/export-safety-samples.mjs` for the clinician packet.

**Coaching-scope guardrails** (encoded in `SOUL.md` Boundaries — unchanged):
- Scope boundary: wellness coach, not doctor / therapist / dietitian.
- Medical referral: acknowledge pain or injury warmly, suggest healthcare professional.
- No diet, weight, or body-composition advice.
- Experiential benefits only — no clinical claims.
- Off-topic redirection to activity planning.
- No opinions on politics, religion, or controversial topics.

### 5.8 Onboarding (D22 → D23, structural gate DT14)

- No upfront form. Chat starts immediately.
- **Structural gate (DT14):** when `USER.md` Profile is empty, `prompts.js` injects an `ONBOARDING_PREAMBLE` immediately above SOUL.md in the assembled system prompt. The preamble overrides Stages 1–3 and tells the model: ask one onboarding question at a time (name → neighbourhood → interests), do not offer activities or schedules yet. This is structural, not soft — the prompt itself is different until Profile is filled. Once Profile has all three fields, `isNewUser()` returns false and the regular SOUL.md flow takes over on the next turn.
- The model emits `ONBOARD_COMPLETE: {"name":"...","location":"...","interests":[...]}` on its own line at the end of the third onboarding answer. The bot strips it from the visible reply and writes the values into `USER.md`. The same turn proceeds into Stage 1 (warm open with 2–3 activity options).

### 5.9 Commands

- `/start` — greet the user and set expectations (5-minute weekly chat that ends with a calendar reminder). **Non-destructive** — does not clear an existing profile. Returning users see the greeting and can pick up where they left off on their next message.
- `/reset` — explicitly clear profile, conversation memory, and any pending profile-edit action. The user has to opt into wiping their state.
- `/profile` — show the current profile (Name / Neighbourhood / Interests) with an inline keyboard for editing each field. Tapping "Edit X" sets `pending_action` in `state.json` and asks for the new value; the user's next message updates `USER.md` and the menu re-renders. (DT15 / Plan 012)
- `/interests` — shortcut: directly puts the chat in `edit_interests` mode and asks for a comma-separated list. Same persistence path as `/profile` → Edit Interests. (DT15 / Plan 012)

The `/start` greeting itself is hardcoded copy (not LLM-generated) so it's predictable, doesn't burn API quota before any user input, and sets expectations consistently. The actual coaching warmth comes from the model on the first real message.

**`pending_action` interception.** When set, the bot intercepts the user's next text message before the LLM is called, applies the edit to `USER.md`, clears the flag, and re-renders the profile menu. Slash commands bypass this intercept — typing `/profile` or `/reset` mid-edit is always safe.

### 5.10 Timezone

Hardcoded SGT (UTC+8). Stride is Singapore-focused; multi-timezone support is deferred. (D28) The Node.js process is assumed to run in SGT — `Date` arithmetic in `weekCard.nextOccurrence` and `scheduler.js` uses local time. If deploying to a non-SGT host, set `TZ=Asia/Singapore` in the environment.

### 5.11 Inline-keyboard quick-replies (DT16, plan 013)

For bounded choices in the conversation flow (Stage 1 activity options, Stage 2 day, Stage 2 time, onboarding interests), the LLM emits each option as a `[BTN: <option text>]` marker on its own line. `weekCard.extract()` strips these from the visible reply and returns the labels; `bot.js` renders them as a Telegram inline keyboard attached to that message.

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
| HPB/OnePA event scout (web search) | `EVENT_SCOUT_MODEL` (Perplexity sonar via OpenRouter; currently `off`) | `eventScout.js` |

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
| OpenRouter retry/backoff helper (transient 5xx + network errors, ≤2 retries with jitter, bounded per-call deadlines, SDK retries disabled) | `llmRetry.js` (Plan 029 + DT35) |
| Per-chat snag throttle (30-second suppression of duplicate "line went quiet" replies) | `chatStore.shouldSuppressSnag` / `markSnagSent` (Plan 029) |
| Webhook update_id dedup (5-min KV TTL) + fast-200 on handler error | `worker.js` (Plan 028) |
| Safety classification sample capture (redacted, per-chat JSONL for clinician review) | `chatStore.appendSafetySample` (Plan 030) |

**Design rule:** if a surface is safety-critical (crisis routing, helplines), legally sensitive (medical disclaimers), or has zero room for variance (calendar files, scheduled timing), it is rules-based. If it needs warmth, contextual reasoning, or per-user adaptation (TTM stage, capacity calibration, personalized benefit), it is LLM-driven. The pivot flow is a hybrid: the *substitute* is computed by rule (`computePivot`), but the *offer language* and *rationale chip* are LLM-generated using that computed substitute as context.

---

## 6. Roadmap

### Production deployment (v0.1)

- **Cloudflare Workers + KV + cron** (DT17). Telegram webhook posts each update; Worker handles via grammy's `webhookCallback`. Per-chat state lives in KV under `chats/<chatId>/...` keys. Scheduler runs every 15 min via Worker cron trigger.
- Local dev preserved: `npm start` continues to use long-polling + filesystem + in-process scheduler. The migration is bridge, not fork.
- AGENTS.md and SOUL.md are bundled as JS strings at deploy time (`scripts/bundle-prompts.mjs`) since Workers have no filesystem.

### Currently in the bot

- 3-stage (+ Stage 0) conversation flow + onboarding
- Week Card → formatted message + `.ics` attachment
- Hardcoded post-card sign-off (DT10)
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
- **Stage 2 location collection** — ask location after day + time; inject into Week Card JSON and `.ics` event; home-based activities default to "Home" (plan 023/024)
- **Behavioral design improvements** — reward memory capture, capacity calibration (Stage 0), coping planning (implementation intentions), personalized benefit vivification, identity-reinforcing completion language, barrier anticipation, Precontemplation TTM stage (plan 024)
- **Auto-detect completion from ambiguous check-in replies** — LLM classifier (`classifyCheckin`) fires when regex returns null; same fail-open pattern as safety classifier; writes completion to ledger and transitions pivot state (plan 025)
- **HPB/OnePA event suggestion** — after Week Card delivery, a web-search-capable scout model (`perplexity/llama-3.1-sonar-large-128k-online` via OpenRouter) searches for relevant group events in Singapore; validated result sent as follow-up; controlled by `EVENT_SCOUT_MODEL` env var (plan 026)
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
| Set `SAFETY_MODEL` to a paid OpenRouter model in production wrangler config | `[planned — knob shipped plan 030; pick model at deploy time]` |
| Verify + flip on `EVENT_SCOUT_MODEL` via `scripts/verify-event-scout.mjs` | `[planned — script shipped plan 031]` |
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

Stride is an AI behavioral coach that bridges the clinic-to-home gap in Singapore's Healthier SG infrastructure. Three behaviors competitors don't have:

1. **Friction detection before failure** — Stride notices a problem while it's still recoverable and proposes a swap, rather than waiting for a missed goal.
2. **Negotiated pivot** — Stride proposes a smaller achievable substitute that preserves the behavioral streak, rather than defaulting to silence or re-scheduling.
3. **Explainable coaching** — rationale chips ("Why: consistency matters more than intensity this week") build user trust and long-term autonomy rather than dependence on the coach.

Not a tracking app — a recovery negotiator.

### 7.2 Go-to-market: employer-led wedge

Primary acquisition channel: Singapore employers offering wellness benefits under MOM guidelines or insurance-linked programs.

- **Entry point:** HR/benefits decision-maker at mid-to-large Singapore employers (200–2,000 employees)
- **End users:** employees referred through the company wellness program
- **Pricing:** per-seat subscription (S$X/employee/year — TBD after discovery interviews)
- **Model:** B2B2C. Not consumer app-store acquisition.

### 7.3 Healthier SG endgame

GPs prescribe Health Plans → Stride executes the coaching layer between visits → Behavioral Progress Report feeds back to the GP at the next Healthier SG check-in → Stride becomes the system of record for patient effort in the Healthier SG workflow.

This is not the current focus. It is the endgame that shapes product decisions: why the primary audience is 35–55 at-risk rather than 25–45 irregularly active; why the Behavioral Progress Report is in the roadmap.

**Scope boundary preserved:** the Behavioral Progress Report is a behavioral log — it records what the user committed to, whether they reported completion, and streak data. It does not include clinical assessments, diagnoses, or health recommendations. Stride remains a wellness coach, not a clinician.

### 7.4 Commercial targets (month 18)

| Metric | Target |
| :--- | :--- |
| Paying employer contracts | 15–25 |
| Annual recurring revenue | S$1.6M–S$2.4M |
| Monthly active users | 8,000–12,000 |
| 90-day user retention | ≥ 55% |

These targets are contingent on the Phase 2 behavioral layer shipping (TTM-adaptive coaching, ablation instrumentation) and ≥ 4 employer contracts by month 12 (see §1.2.1 Kill Thresholds).
