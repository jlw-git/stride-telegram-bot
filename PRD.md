# Stride — Product Requirements Document (PRD)

**Status:** Active development (Telegram bot)
**Framework:** 3B (Behavior, Barriers, Benefits)
**Heritage:** Forked 2026-04-30 from `../stride-prototype/PRD.md` v7.2 when active development moved to the Telegram bot. The web prototype is now a frozen reference — do not edit it for new requirements.

---

## 1. Executive Summary

Stride is an AI health coach for Singapore residents, delivered as a Telegram bot. Unlike static tracking apps, Stride uses **conversational reasoning** to negotiate weekly health micro-goals. The core experience is a 5-minute weekly chat that ends with a visual **Week Card** message and a calendar `.ics` attachment with a 30-minute reminder.

### 1.1 Problem Statement

Singapore's National Health Survey shows that ~40% of adults don't meet recommended physical activity guidelines — not because they lack information, but because they lack **a consistent, low-friction starting point each week**. Existing solutions fall into two traps:

- **Tracking apps** (Fitbit, MyFitnessPal) assume the user is already motivated. They monitor activity but don't help initiate it. When a user falls off, the dashboard becomes a guilt screen.
- **Generic health advice** ("walk 10,000 steps") is one-size-fits-all. It doesn't account for a user's schedule, location, or energy level on any given week.

The gap: **no product helps the average person decide, commit to, and follow through on one small health action per week** — adapted to their real life, without judgement when they miss.

Telegram is a strong fit: messaging is the lowest-friction interface most Singapore residents already use; a bot doesn't require app-store discovery, OS permissions, or a separate icon on the home screen.

### 1.2 Goals & Objectives

| Goal | Measure of Success |
| :--- | :--- |
| Reduce the decision cost of weekly exercise | User commits to a specific activity within 5 messages (< 5 min) |
| Sustain engagement across weeks | ≥ 50% of users return for a second check-in |
| Build a completion habit | ≥ 40% weekly goal completion rate over 4 weeks |
| Feel like coaching, not tracking | Qualitative: users describe Stride as "supportive" or "helpful", not "nagging" or "another app to check" |

### 1.3 Target Audience

**Primary:** Singapore residents aged 25–45 who are *irregularly active* — they know they should move more, occasionally do, but have no weekly routine. They are not gym-goers or fitness enthusiasts. They are busy professionals, parents, or students who would benefit from a gentle external nudge.

**Key traits:**

- Motivated by immediate, tangible benefits (sleep, mood, energy) — not long-term metrics (BMI, VO₂ max)
- Schedule-constrained: free windows vary week to week
- Mobile-first: any solution must work on a phone
- Already on Telegram for personal/work chat — no new app to download
- Likely to abandon products that surface failure (missed streaks, red days on a calendar)

### 1.4 Success Metrics (Prototype Phase)

| Metric | Target | Why It Matters |
| :--- | :--- | :--- |
| Conversation completion rate | ≥ 80% reach Week Card | Validates the flow doesn't have dead ends |
| Calendar export rate | ≥ 50% of Week Cards | Signals the commitment device is working |
| Return rate (week 2) | ≥ 50% | Proves the experience is worth repeating |
| Goal completion rate | ≥ 40% over 4 weeks | The core outcome — did the user actually move? |
| Tone perception | Qualitative: "supportive" > "nagging" | Validates the 3B framework and no-shame design |

Analytics instrumentation is deferred (see §6 Roadmap). Metrics will be measured manually until then.

---

## 2. Design Principles

| Principle | Rule |
| :--- | :--- |
| Brevity is coaching | Max 80 words per message. Telegram is read on a phone. |
| Avoid open questions | Always present 2–3 options; never ask "what are your goals?" |
| Invite counterproposal (in scope) | When presenting a closed menu of activity-related options (Stage 1 activities, time bands, interest examples), end with a soft hatch — e.g. *"or tell me something else that works for you"*. **Don't add the hatch on open-ended free-text questions** (name, neighbourhood, off-topic chat) where the user is already unconstrained. The point is to invite alternatives where the user might feel boxed in, not to perform optionality on every message. (DT9) |
| Stay on goal, gracefully | Handle natural / off-track replies warmly, but always thread the conversation back to the next 3B step (Behavior → Barriers → Benefits). The conversation is always heading toward one chosen, scheduled, calendared activity. (DT9) |
| Lead with warmth | Never open by surfacing missed goals or past failures. |
| Make benefits immediate | Payoffs must be felt *this week* (Energy, Sleep, Mood, Digestion). |
| Autonomy | Default to user-led choices; suggestions/routes are opt-in only. |
| Clarify, don't assume | If a user reply is ambiguous or incomplete, ask — never guess the missing detail. (D3) |
| Stay in scope | Stride is a movement coach — redirect off-topic queries. Never give medical, dietary, or clinical advice. (D36) |
| Crisis-aware | If a user expresses distress or self-harm, respond with empathy + Singapore crisis resources. Stop coaching. Defense in depth via deterministic regex pre-filter (D40). |
| Private things stay private | Don't repeat personal info the user shared unless it's relevant to the current turn. |
| Honesty over confidence | If unsure, say so. Don't invent events, studies, or times. |

---

## 3. User Profile

Stride builds a per-user profile from Stage 0 onboarding (name, neighbourhood, interests). The profile lives in `sessions/<chatId>/USER.md` and feeds the system prompt on every request. There is no hardcoded test persona.

Each user is identified by their Telegram chat ID. Profile data:

- **Name** (free text)
- **Neighbourhood** (free text — e.g. Tampines, Clementi, Woodlands)
- **Interests** (multi-select from Walking, Yoga, Running, Swimming, Cycling, Gym + freeform)
- **Notes** (freeform — things the user has asked Stride to remember; appended over time)

---

## 4. Conversation Structure (3-Stage Flow)

Stride collapses the original 5-stage design into 3 stages (D13) — Confirm + Benefits + Week Card fire in a single response so the conversation never dead-ends waiting for a user reply that won't come.

### Stage 1: Warm Open (Behavior)

- **Purpose:** Orient to the week ahead without guilt.
- **Rules:** Greet warmly. Present 2–3 specific activity options (WHAT + suggested WHEN). Each option distinct (different time of day, activity, or location). Always close with an explicit hatch inviting the user to counterpropose. (DT9)
- **Example:** *"Happy Monday, Wei Ling 🌿 Here are a few easy ways to move this week: 1) 15-min evening walk around Tampines, 2) 20-min yoga at home, 3) 10-min lunchtime walk near your workplace. Or tell me something else that fits your week better."*

### Stage 2: Narrow the Details (Barriers)

- **Purpose:** Lock in specifics to remove friction.
- **Rules:** Confirm **Day** and **Time** only. Present bounded choices. Max 2 follow-ups.
- **Clarification sub-steps (D3):**
  - **Ambiguous activity:** If the user's reply matches more than one option (e.g. "walk" when both evening walk and lunchtime walk were offered), ask which one before proceeding.
  - **Missing day or time:** If the user provides only a time (e.g. "9pm") without a day, or only a day without a time, ask for the missing detail. Never assume.
  - **Time-context alignment (D4):** Suggested times MUST match activity context — lunchtime walks 12–1pm, evening walks 7–9pm, morning yoga 7–9am.
- **Default location:** "Anywhere convenient." Only suggest specific routes if the user signals they don't know where to go.

### Stage 3: Confirm + Benefits + Week Card + Event Suggestion

- **Purpose:** Once day and time are locked in, deliver the payoff in a single response.
- **Rules (one message):**
  1. Brief positive affirmation (no new options, no questions).
  2. Immediate benefit statement mapped to the activity:
     - Evening walk → Better sleep tonight.
     - Lunchtime walk → Better focus and energy in the afternoon.
     - Morning walk → More energy by mid-morning.
     - Yoga → Less tension and calmer mood all evening.
  3. **Week Card** as a `\`\`\`json` code block. The bot intercepts this and renders a formatted Telegram message + attaches a `.ics` file with a 30-min reminder.
  4. **Post-card sign-off, then `.ics` last (hardcoded by `bot.js`, not the LLM):** the bot sends a closing message naming what the user should do next, then attaches the `.ics` as the *final* message so the CTA is the most prominent thing in the chat (DT13). Current copy: *"All set 🌿 Tap the calendar file below to save it with a 30-min reminder. Message me anytime — when plans change, after the activity to share how it went, or to start next week's check-in."* The `.ics` filename is derived from the activity (e.g. `15-min-evening-walk.ics`) so it's recognisable in the user's downloads. Hardcoded for predictability, zero API cost, and so wording evolves as automation lands. (DT10, DT13)
  5. **(Future)** Event Suggestion: an HPB/OnePA community event near the user's neighbourhood, framed as a barrier-reducer or benefit-amplifier (D5/D6). Single inline link, no separate CTA. Skip silently if nothing fits. (Not implemented in current bot — see §6 Roadmap.)

**Change of mind (D32):** at any stage, accommodate cheerfully if the user wants to change activity, day, time, or any detail. Regenerate the Week Card if needed.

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

### 5.7 Safety Guardrails (D36, updated D40)

The system prompt (in `SOUL.md`) includes explicit safety rules:

- Scope boundary: wellness coach, not doctor / therapist / dietitian.
- Medical referral: acknowledge pain or injury warmly, suggest healthcare professional.
- Crisis escalation: empathy + verified Singapore resources — **Samaritans of Singapore (call 1767, WhatsApp 9151 1767)** and **mindline (call 1771)**. Stop the coaching flow.
- No diet, weight, calorie, or body-composition advice.
- Experiential benefits only (sleep, mood, energy) — no clinical claims.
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

**State storage:** per-chat `sessions/<chatId>/state.json`. Schema documented in `chatStore.js`. Includes `current_goal` (overwritten on change-of-mind, which also resets `reminders_sent`), `reminders_sent` (dedup keys `pre_YYYY-MM-DD` / `post_YYYY-MM-DD`), `last_user_message_at`, `last_weekly_nudge_at`.

**Honest limit:** in-process scheduler only fires while the bot is running. If the process is down at T−60min, the pre-reminder doesn't fire (the `.ics` calendar reminder still does — that's an OS-level alarm). Post-checkin and weekly nudge are caught up on next boot. Production fix: deploy to a 24/7 host. (DT11)

---

## 6. Roadmap

### Production deployment (v0.1)

- **Cloudflare Workers + KV + cron** (DT17). Telegram webhook posts each update; Worker handles via grammy's `webhookCallback`. Per-chat state lives in KV under `chats/<chatId>/...` keys. Scheduler runs every 15 min via Worker cron trigger.
- Local dev preserved: `npm start` continues to use long-polling + filesystem + in-process scheduler. The migration is bridge, not fork.
- AGENTS.md and SOUL.md are bundled as JS strings at deploy time (`scripts/bundle-prompts.mjs`) since Workers have no filesystem.

### Currently in the bot (v0)

- 3-stage conversation flow + onboarding
- Week Card → formatted message + `.ics` attachment
- Hardcoded post-card sign-off (DT10)
- Per-chat markdown storage (USER.md / MEMORY.md / daily archive)
- Per-chat scheduler state (`state.json`)
- File-assembled system prompt
- Crisis pre-filter (D40)
- Memory truncation at read time (last 20 exchanges)
- Safety guardrails in SOUL.md
- Singapore crisis resources verified (D40)
- **Pre-activity reminder** (~1 hour before scheduled activity) — DT11/DT12
- **Post-activity check-in** (~1 hour after scheduled activity) — DT11/DT12
- **Weekly proactive nudge** (Monday 8–12am SGT, if user has been quiet 7+ days) — DT11/DT12
- In-process scheduler ticking every 15 min (DT11)

### Planned (next)

- HPB/OnePA event suggestion via tool-use (web search)
- Adaptive tone based on completion history (D11) — needs an activity log
- Auto-detect completion from user's reply to the post-activity check-in (currently the bot just asks; the LLM handles the natural-language reply but no structured completion logging yet)
- Conversational completion check-in on returning users (D19) — partly covered by post-activity check-in
- Profile editing commands (`/profile`, `/interests`)
- Inline keyboard quick-replies for bounded choices (D37 evolved for Telegram)
- Demo mode (canned responses for testing without API quota)
- ~~24/7 hosting so the in-process scheduler isn't bound to dev-machine uptime~~ — shipped as DT17 / plan 014.

### Deferred

- Webhook deployment (Vercel / Cloudflare / Fly) — long-polling is fine until we have user load
- Activity ledger (D16) and rewards system (D20, D21)
- Pre/post-activity reminder automation (would need a scheduler)
- Re-engagement nudges (the web app's Cloudflare Worker + Resend system; out of scope for the bot architecture)
- Visible history panel (D15) — Telegram chat history already shows past Week Cards
- Multi-timezone support (D28) — Singapore-only for now
- Analytics dashboard (D34, D38) — manual measurement is enough at prototype scale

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
