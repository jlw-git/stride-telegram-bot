# Stride — Product Decision Log

A record of the product and architectural decisions behind the Telegram bot, with the lineage that came from the earlier web prototype.

**Numbering:**

- **D2–D40** were made during the web-prototype era (`../stride-prototype/`). Decisions ported here are the ones that still shape product behavior in the Telegram bot. The prose has been re-edited for the bot's context; the original full decisions live in `../stride-prototype/DECISIONS.md` (frozen).
- **DT1+** are decisions made for the Telegram bot specifically.
- Web-prototype decisions that don't apply to the bot (single-file architecture, sql.js, Cloudflare Worker, design palette, quick-reply pills as DOM elements, etc.) are not duplicated here. See PRD.md §6 "Frozen" for the full skip list.

---

## Carried over from the web prototype

These decisions were validated in the web-prototype phase and remain load-bearing in the bot. Re-litigating them would mean re-doing user testing the web app already did.

### D3: Clarify ambiguous replies instead of assuming

**Context:** User testing showed that "walk" (when both an evening walk and a lunchtime walk were on offer) caused Stride to pick one arbitrarily, and "9pm" without a day caused Stride to assume Wednesday.

**Decision:** Always clarify. The system prompt explicitly tells the model: if a reply matches multiple options, ask which one; if day or time is missing, ask for the missing detail.

**Why this lives on:** A wrong assumption *is* a barrier (3B) — the user has to correct it. A clarifying question is friction-reducing, not friction-adding.

**In the bot:** Encoded in `SOUL.md` Stage 2 rules.

---

### D4: Time suggestions must match activity context

**Context:** A user picked "lunchtime walk" but Stride suggested 7pm and 8pm. Trust eroded immediately.

**Decision:** Hard-code time bands per activity type in the system prompt: lunchtime = 12–1pm, evening = 7–9pm, morning = 7–9am.

**Why this lives on:** Coherence is table stakes for a coach. If the agent contradicts the user's own preference, nothing else in the conversation matters.

**In the bot:** Encoded in `SOUL.md` Stage 2 rules.

---

### D5: Event suggestion appears automatically after the Week Card

**Context:** Original design had the event suggestion appear only after the user replied to the Week Card. User testing showed people see the card, save the calendar event, and close the app — no second message ever comes.

**Decision:** Bundle the event suggestion into the same response as the Week Card. No user action required.

**Why this lives on:** A trigger that depends on a user action that doesn't happen is invisible. Proactive > reactive for this slot.

**In the bot:** Not yet implemented (PRD §6 Roadmap). When ported, the event link will land in the same Telegram message as the Week Card text, before the `.ics` attachment.

---

### D6: Single inline link for events — no separate CTA

**Context:** Two links (event name + "Sign up here") looked cluttered and promotional.

**Decision:** Single inline link on the event name. Conversational tone: *"HPB is running a free [Healthy 365 Walk](url) at Our Tampines Hub this Saturday..."*

**Why this lives on:** Two links = a decision (a barrier). One link, embedded naturally, feels like a helpful mention. A separate CTA breaks the coaching voice and reads like marketing.

**In the bot:** Will use Telegram inline-link Markdown when the event suggestion ships.

---

### D7: Add to Calendar via .ics download

**Context:** The Week Card needs to translate the commitment into a real calendar event with a reminder.

**Decision:** `.ics` only. Universal across Apple Calendar, Google Calendar, Outlook. Includes 30-min `VALARM`. Google Calendar deep links were cut — one clear action beats a choice between two.

**Why this lives on:** Same logic in Telegram: `.ics` works on every device the user might be on, no sign-in required. The bot attaches it as a Telegram document after the formatted Week Card message.

**In the bot:** `weekCard.buildIcs()` (`weekCard.js:45`).

---

### D11: Adaptive tone rules — streaks, skips, gaps

**Context:** With activity history, the model can adapt how it opens a check-in.

**Decision:** Rule-based mapping with four states:
- **Streak (2+):** Brief celebration. *"Three weeks running — you're building a rhythm!"*
- **Recent skip:** Lower the bar. Suggest shorter/easier. Never mention the skip.
- **First time / no history:** Default opener.
- **Gap (2+ weeks inactive):** Extra warmth. *"Great to see you back!"*

**Why this lives on:** Explicit rules are debuggable, testable, predictable. ML sentiment models could produce tone-deaf results (e.g. congratulating after a skip). Deterministic > probabilistic for a coaching product.

**In the bot:** Not yet implemented — depends on building an activity ledger (PRD §6 Roadmap). When implemented, the streak/skip/gap state will be summarised in `USER.md` "Notes" or a new section, so the model picks it up via the standard system-prompt assembly.

---

### D13: Merge Stages 3–5 into a single response

**Context:** After the model confirmed the day/time and stated the benefit, the user had no reason to reply. The original Stage 5 (Week Card) required a reply that wouldn't come.

**Decision:** Once day and time are locked in, deliver Confirm + Benefit + Week Card + Event Suggestion in one response.

**Why this lives on:** A flow that requires a reply the user won't send is broken. Collapsing 5 stages to 3 keeps every payoff but removes the dead-end turn.

**In the bot:** Encoded in `SOUL.md` Stage 3 rules. The bot's Telegram-side rendering reflects this: a single LLM turn produces the visible reply, the Week Card message, and the `.ics` attachment.

---

### D19: Conversational completion over a "Done" button

**Context:** The web app's Week Card had two buttons (Add to Calendar + Done). Two issues: (1) decision paralysis at the commitment moment; (2) a "Done" button turns a coach into a task tracker.

**Decision:** Single CTA on the Week Card (calendar). On return after the scheduled date, the model asks *"Did you do your [activity]?"* and the user replies naturally. Completion is a coaching moment, not a checkbox.

**Why this lives on:** Hick's Law — fewer choices, faster decisions. And conversation-first identity — the coach asks; the dashboard doesn't.

**In the bot:** Not yet implemented (PRD §6 Roadmap). Will require the model to detect "this user had a goal scheduled for a date that's now past" — likely via a Notes line in `USER.md` capturing the most recent goal and date.

---

### D22 → D23: Conversational onboarding over upfront modal

**Context:** D22 collected profile (name, neighbourhood, interests) via a modal before the chat started. After living with it for a sprint, that approach front-loaded logistics before the user had felt any of the coach's personality. The first thing users should experience is warmth, not form fields.

**Decision (D23):** No upfront form. Chat starts immediately. The coach introduces itself in chat and asks for name → neighbourhood → interests as 3 quick exchanges, then proceeds to Stage 1.

**Why this lives on:** First impressions / progressive disclosure. Each question is asked when context makes it relevant.

**In the bot:** The model checks whether `USER.md` Profile fields are blank (per `SOUL.md` instructions). If yes, it onboards conversationally. The model emits `ONBOARD_COMPLETE: {...}` at the end; the bot strips it and writes to `USER.md`. (Same mechanism as the web app's `ONBOARD_COMPLETE` marker.)

---

### D24: Activity-centric reminders over weekly check-in day

**Context:** A "preferred check-in day" preference (e.g. "every Monday at 8am") felt like an obligation in user testing. *"When should I check in with you each week?"* implies a recurring chore; *"if you miss a week"* implies failure. Both contradict the no-shaming philosophy.

**Decision:** No weekly check-in day concept. Reminders, when they exist, are tied to the activity the user chose — not an arbitrary day of the week.

**Why this lives on:** Activity-centric framing makes every touchpoint feel like support rather than surveillance. The user chose the activity; reminders about that activity feel earned.

**In the bot:** No automated reminders are scheduled today (the Cloudflare Worker pipeline didn't port). The `.ics` reminder (D7) covers this for committed users. If we add scheduled nudges later, they'll be tied to the activity, not a check-in day.

---

### D32: Change-of-mind support at every stage

**Context:** Users wanted to revise the day/time/activity after the Week Card was already shown. The web app's strict state machine (in demo mode) and the lack of a system-prompt instruction (in API mode) blocked these revisions.

**Decision:** The system prompt explicitly tells the model to accommodate changes at any stage — including after the Week Card — and regenerate the card with updated details.

**Why this lives on:** The plan should feel like the user's, not the coach's. A real coach would happily adjust.

**In the bot:** Encoded in `SOUL.md` ("Change of mind: at ANY stage, accommodate cheerfully...").

---

### D36 (updated by D40): Safety guardrails in the system prompt

**Context:** Without explicit boundaries, the model can drift into medical advice, eating-disorder territory, off-topic chat, or fail to handle distress signals.

**Decision:** Add a SAFETY GUARDRAILS section to the system prompt with seven rules:

1. Scope boundary: wellness coach, not doctor / therapist / dietitian.
2. Medical referral: acknowledge pain or injury, suggest healthcare professional.
3. Crisis escalation: empathy + verified Singapore resources, stop coaching. **Numbers updated by D40.**
4. No diet, weight, or body-composition advice.
5. Experiential benefits only — no clinical claims.
6. Off-topic redirection.
7. No opinions on politics, religion, or controversial topics.

**Why this lives on:** Health-adjacent products have a duty of care. Guardrails keep Stride helpful within scope and escalate situations it's not qualified to handle.

**In the bot:** Encoded in `SOUL.md` "Boundaries" section.

---

### D37: Quick-reply pills for bounded choices

**Context:** User feedback that typing every answer (interests, day, time) felt tedious for closed-ended questions. Modality should match question type — bounded UI for bounded choices, typed input for open-ended ones.

**Decision (web app):** Render tappable pill buttons inline in the chat after Stride asks a bounded question. Single-select for activity/day/time; multi-select for interests.

**Why this lives on (conceptually):** Hick's Law — visible options with one-tap selection are faster than recalling and typing. The coach still leads; pills are the response mechanism.

**In the bot:** Not yet implemented. Telegram's equivalent is **inline keyboards** (`reply_markup` with `InlineKeyboardButton`s). When ported, the bot will:

- Detect bounded questions in the model's output (likely via markers like `[CHOICES: Mon | Wed | Sat]`).
- Render those as inline keyboard buttons.
- On tap, send the chosen text back as the user's reply.

This is a Telegram-native re-implementation of D37, not a port of the DOM-based web version.

---

### D40: Crisis hotline correction + client-side pre-filter

**Context:** A pre-launch audit found two safety-critical problems with the original D36 crisis block: (1) wrong numbers (`SOS 1-767`, `IMH 6389-2222`, and a US text-line `741741`); (2) the system prompt was the only line of defense — a single hallucination or jailbreak could leave a distressed user without verified resources.

**Decision:**

1. **Numbers corrected** to **Samaritans of Singapore — call 1767 or WhatsApp 9151 1767** and **mindline — call 1771** (national mental-health helpline). mindline replaces the IMH 6389 2222 reference because it's the national-level emotional-support service.
2. **Add a deterministic regex pre-filter** that runs before the LLM call. If matched, the bot replies with a hardcoded message containing the verified resources and skips the LLM entirely.

**Why this lives on:** Defense in depth. Safety-critical resource lists should be verified against an authoritative SG source. For the highest-stakes moments in the product, deterministic logic sits in front of probabilistic logic so a single model failure can't silently become a user-safety failure.

**In the bot:** `crisisFilter.js` exports the regex and response (verbatim port from `../stride-prototype/index.html:2135`). `bot.js` short-circuits the message handler before any LLM work. The exchange is logged to `MEMORY.md` with a `[CRISIS_FILTER_TRIGGERED]` marker.

---

## Telegram-bot-specific decisions

### DT1: Telegram bot as the active product, web prototype frozen

**Context:** The web prototype (`../stride-prototype/`) shipped 7+ sprints and validated the core experience (3-stage flow, Week Card, .ics, safety guardrails). It became too much of a single-page app to keep evolving cleanly. Telegram offers lower friction (no install, no sign-in) and matches how Singapore residents already chat.

**Options Considered:**

1. Keep both alive in parallel — web app for desktop, Telegram for mobile. Two codebases, two PRDs.
2. Pause the web app, develop on Telegram only. Web app stays as a frozen reference.
3. Port everything to Telegram, archive the web app entirely.

**Decision:** Option 2. Pause the web app; the Telegram bot is the active product. The web app's PRD/DECISIONS become frozen reference docs (banner added at the top of each). The bot inherits its own PRD.md and DECISIONS.md, with carried-over decisions re-edited for the bot context.

**Framework:** Single source of truth + active development principle. The PRD belongs where development is happening. Two parallel PRDs guarantee drift; one PRD per active product is honest about where decisions get made.

**Outcome:** This file. PRD.md. AGENTS.md / SOUL.md / README.md updated to point at the local PRD instead of `../stride-prototype/PRD.md`. Plan 004 captures the pivot.

**Trade-off acknowledged:** If the web app ever resumes active development, the directionality of this dependency inverts again. That's a future problem; for now, freezing the upstream is the cheapest move.

---

### DT2: OpenRouter over direct Anthropic SDK

**Context:** The web prototype uses Anthropic's API directly (originally browser-direct, later via Cloudflare Worker proxy). For the bot, we wanted the option to swap models without code changes, and to use a free model during early iteration so dev runs cost nothing.

**Options Considered:**

1. Direct Anthropic SDK + Sonnet 4.6 (matches the web app exactly).
2. OpenRouter via the `openai` SDK with a custom `baseURL`.
3. Direct calls to multiple providers (Anthropic, OpenAI, etc.).

**Decision:** Option 2. OpenRouter is OpenAI-compatible — same SDK, same call shape, single API key — but lets us swap models by changing `OPENROUTER_MODEL` in `.env`. Default `nvidia/nemotron-3-nano-30b-a3b:free` (free tier: 20 req/min, 200 req/day across all `:free` models). Switch to a paid model (e.g. `anthropic/claude-sonnet-4.6`) by changing one env var.

**Framework:** Optionality at low cost. The free tier removes a barrier to iteration (no credit-card anxiety during early testing). The single API surface means model swaps are config, not code.

**Outcome:** `bot.js` uses `openai` SDK pointed at `https://openrouter.ai/api/v1`. Plan 002 captures the swap.

**Known limitation:** the free model is much weaker than Sonnet 4.6 at structured output (Week Card JSON, ONBOARD_COMPLETE format) and tone fidelity. We'll likely move to a paid OpenRouter model before public launch.

---

### DT3: 4-file system prompt assembly (AGENTS / SOUL / USER / MEMORY)

**Context:** The web app builds the system prompt in code (`buildBaseSystemPrompt()` in `index.html`). For the bot, we wanted personality, user state, and conversation log as separately editable, human-readable files — both for our own sanity and so future IDE assistants (Cursor, etc.) can pick up workspace rules from `AGENTS.md`.

**Options Considered:**

1. Keep the function-built system prompt (port of `buildBaseSystemPrompt()`).
2. Single big `prompt.md` template with placeholders.
3. Four files — one per role — concatenated at request time.

**Decision:** Option 3. `AGENTS.md` (workspace rules, shared) + `SOUL.md` (personality, shared) + `sessions/<chatId>/USER.md` (per-chat profile + notes) + `sessions/<chatId>/MEMORY.md` (per-chat conversation log). `prompts.js` reads and concatenates them on every call.

**Framework:** Separation of concerns. Each file has one audience and one update cadence. Personality changes touch SOUL only; user data lives in USER; conversation history is MEMORY's job. This also makes the bot's "memory" inspectable — open the markdown file, read what the bot remembers.

**Outcome:** Plan 002 captures the refactor. `chatStore.js` handles per-chat I/O; `prompts.js` assembles. About 8.9KB per request — well within any model's context.

---

### DT4: Per-chat folder layout (multi-user from the start)

**Context:** The web app is single-user (one browser, one `localStorage`). For the bot, we expect multiple Telegram chats. A single shared `USER.md` / `MEMORY.md` would either limit us to one user or cause data collision.

**Options Considered:**

1. Single-user mode (gated by `ALLOWED_USER_IDS` to one Telegram ID).
2. Per-chat folders: `sessions/<chatId>/USER.md`, `sessions/<chatId>/MEMORY.md`, `sessions/<chatId>/memory/YYYY-MM-DD.md`.
3. Shared `USER.md` keyed by chatId internally (one file, multiple sections).

**Decision:** Option 2. One folder per chat; the assembly layer reads from the right path based on `ctx.chat.id`. About 15 minutes more code than single-user; no rework needed when we open up.

**Framework:** Build for the actual product shape, not the demo shape. Singapore-launch readiness implies more than one user. A flat per-chat layout is also the easiest thing to migrate to a database later if/when we hit ~50 active users (PRD §5.3).

**Outcome:** `chatStore.js` builds `sessions/<chatId>/` paths. Plan 002 covers it. `.gitignore` excludes `sessions/*/` so chat data never lands in git.

---

### DT5: Lazy daily memory rollover

**Context:** `MEMORY.md` accumulates exchanges. Without a boundary, it would grow forever and balloon the system prompt over time.

**Options Considered:**

1. Cron-based rollover at midnight (would need a scheduler).
2. Lazy rollover on each incoming message (check date stamp).
3. Cap by message count, not by date.

**Decision:** Option 2. Each `MEMORY.md` opens with `<!-- started: YYYY-MM-DD -->`. On every incoming message, `chatStore.rolloverIfNewDay()` compares that date to today; if different, the file is renamed to `memory/<that-date>.md` and a fresh `MEMORY.md` starts. No scheduler needed.

**Framework:** Avoid background processes for prototype-scale infra. Lazy checks fire only when the bot is being used anyway, which is exactly when freshness matters.

**Outcome:** `chatStore.rolloverIfNewDay()`. Plan 002.

---

### DT6: Memory truncation at read time, not write time

**Context:** `MEMORY.md` is the daily journal — we want the full file on disk for archive value. But sending the whole thing to the model on every turn would balloon the prompt on chatty days.

**Options Considered:**

1. Cap MEMORY.md on write (drop oldest exchanges as new ones arrive).
2. Cap at read time when assembling the prompt; on-disk file untouched.
3. Per-byte cap rather than per-exchange cap.

**Decision:** Option 2 — read-time truncation. Default 20 exchanges. The prompt includes a visible note: *"[N earlier exchanges from today omitted from this prompt]"*, so the model knows it doesn't have full visibility and won't confidently contradict an earlier turn.

**Framework:** Different audiences, different concerns. The on-disk file is for the user (and tomorrow's archive). The prompt-time view is for the model. They shouldn't be the same view.

**Outcome:** `chatStore.truncateMemoryForPrompt()` and `readMemoryForPrompt()`. Plan 003.

---

### DT7: Crisis pre-filter ported verbatim from the web app

**Context:** D40 added a deterministic regex crisis filter to the web app. The bot needs the same defense in depth — even more so on the free OpenRouter model, which is weaker than Sonnet at honoring SAFETY GUARDRAILS.

**Options Considered:**

1. Re-design the regex for Telegram (different idioms, different casing patterns).
2. Port verbatim from `index.html:2135`. Same regex, same response copy, same emoji.
3. Replace with an ML classifier.

**Decision:** Option 2. Verbatim port. The web app's regex was built carefully (positives validated, negatives ruled out) and the corrected SG hotlines (D40) are the canonical resources. Diverging would mean re-doing that validation.

**Framework:** Don't fork validated safety logic. If both products need it, both products use the same code path.

**Outcome:** `crisisFilter.js`. Tested against the same positive/negative cases as the web app. Plan 003.

---

### DT17: Cloudflare Workers deploy with webhooks

**Context:** The local long-polling Node bot has the value gap that DT11 acknowledged: scheduled reminders only fire while the dev machine is running. For the bot to be useful in real life, it needs a 24/7 host. Telegram bots support two modes — long-polling (bot pulls updates) and webhooks (Telegram POSTs each update). Webhooks are the right shape for a serverless deploy.

**Options Considered:**

1. **fly.io / Railway / Render** — keep the Node process model, deploy as a long-running container with a public URL for webhooks. Easy lift-and-shift; same code path.
2. **AWS Lambda** behind API Gateway. Webhooks land at the gateway, route to Lambda. Cold start risk; more infra to manage.
3. **Cloudflare Workers** — request-driven Workers runtime + KV for storage + Worker cron for the scheduler. Different runtime (no fs, no Node, no `setInterval`), so requires a real refactor. But the cleanest fit for a webhook bot, and matches the `../stride-prototype/` web app's existing infra.

**Decision:** Option 3.

The web prototype already runs on Cloudflare (Worker + KV + cron + Resend), so it's familiar territory. Workers' free tier comfortably covers our scale (100K requests/day, 30 sec CPU per request). The KV-backed storage replaces the per-chat session folders; the cron trigger replaces `setInterval`. Webhooks mean each update is a single short request — no polling, no idle CPU.

The migration cost is real but bounded. We added a thin storage abstraction (DT17.1) so the rest of `chatStore.js` doesn't care which backend is in use. We pre-bundle `AGENTS.md` and `SOUL.md` as JS strings at deploy time (DT17.2) since Workers have no filesystem. The handlers themselves were already pure(ish) thanks to the `app.js` extraction in this plan.

**Sub-decision DT17.1: Storage abstraction.**

Two backends behind one interface (`storage.js`): `fsStorage` for local dev, `kvStorage` for Workers. `chatStore.js` calls `storage()` instead of `fs/promises`. Set the active backend once at startup (`setStorage(...)` in `bot.js`) or once per request (`setStorage(makeKvStorage(env.STRIDE_KV))` in `worker.js`). Module-level singleton; safe at our concurrency.

**Sub-decision DT17.2: Bundled prompts.**

Workers have no filesystem, so `prompts.js` can't read `AGENTS.md` / `SOUL.md` at runtime in production. A `scripts/bundle-prompts.mjs` step embeds them as JS string exports in `bundledPrompts.js` (gitignored — regenerated each deploy via `npm run predeploy`). `prompts.js` prefers bundled strings if `setBundledPrompts({...})` was called, else falls back to disk read (used in local dev so live edits work without rebuild).

**Sub-decision DT17.3: Scheduler split.**

`scheduler.js` keeps the `startScheduler(bot)` function (calls `setInterval`) for local dev. The previously-private `tick()` is now exported. `worker.js` calls `tick(bot)` directly from its `scheduled` handler, triggered by the `*/15 * * * *` cron in `wrangler.toml`. Same logic, different driver.

**Local-dev preserved.** `npm start` still works exactly as before (long-polling, FS storage, in-process scheduler). `npm run unset-webhook` is the escape hatch for switching back from webhook mode after a deploy. `npm run wrangler-dev` runs the Worker locally for testing the production path.

**Framework:** Bridge, don't fork. Two deployment targets sharing 95% of the code beats two separate codebases. The 5% that differs (Bot creation, storage backend, prompt loading, scheduler driver) is the entrypoint files: `bot.js` and `worker.js`. Everything else (`app.js`, `chatStore.js`, `prompts.js`, `scheduler.js`, `weekCard.js`, `crisisFilter.js`) is shared.

**Honest limits:**

- **Cron precision is 15 min**, same as before. Pre-reminder window is T−60min to T; if the cron fires at the wrong minute the reminder can land 0–15 min late.
- **Workers KV is eventually consistent.** A write may not be readable from the next request for ~60 seconds. Our pattern (write-after-LLM-response, read-on-next-message) is slow enough that this almost never matters in practice. If we ever do tight read-after-write loops, switch to Durable Objects.
- **No migration of local session data.** Per the user's confirmation: starting fresh on Cloudflare. Local `sessions/<chatId>/` keeps working for `npm start` development; the deployed Worker starts with empty KV and rebuilds state on first message.

**Outcome:**

- New: `storage.js`, `fsStorage.js`, `kvStorage.js`, `app.js`, `worker.js`, `wrangler.toml`, `scripts/bundle-prompts.mjs`, `scripts/set-webhook.mjs`, `scripts/unset-webhook.mjs`. Auto-generated `bundledPrompts.js` (gitignored).
- Refactored: `chatStore.js` (uses `storage()` everywhere), `prompts.js` (bundled-prompts hook), `scheduler.js` (`tick` exported), `bot.js` (slimmed to local entrypoint), `package.json` (new scripts), `.gitignore` (`bundledPrompts.js`, `.wrangler/`, `.dev.vars`).
- Plan 014 captures the full migration with the deploy checklist for the user.

---

### DT16: Inline-keyboard quick-replies in the conversation flow (D37 evolved)

**Context:** D37 (web prototype) introduced tappable pills for bounded choices: activity selection, day, time, interests. The pills lived in DOM and needed a state machine. The Telegram bot has no DOM, so the equivalent is **Telegram inline keyboards** with `reply_markup`. The challenge: how does the LLM tell the bot which messages should render as buttons?

**Options Considered:**

1. **Numbered-list heuristic.** Parse any `1. ... 2. ... 3. ...` patterns in the model's reply and render as buttons. Zero prompt change. **Brittle** — fires on instruction lists, change-log mentions, anything that uses numbered lists. Hard to predict where it'll misbehave.
2. **Marker syntax — primary, no fallback.** Teach SOUL.md to emit `[BTN: <option text>]` lines for bounded choices. Parser strips them and renders. If the model fails to emit markers (more likely on free-tier nemotron), the message renders as plain text — text input still works. Graceful degradation.
3. **Marker syntax + numbered-list fallback.** Belt-and-braces — try markers first, fall back to numbered-list parsing if no markers found. Less brittle than (1), but combines the failure modes of both.

**Decision:** Option 2.

The marker syntax: `[BTN: <label>]`, one per line. `weekCard.extract()` learns to also pull these out alongside the existing JSON-block and `ONBOARD_COMPLETE` parsing. Labels capped at 50 chars (rendered as ellipsis if longer) so they remain readable on mobile. SOUL.md gets a "Tappable choices" section explaining when to emit markers (Stage 1 activities, Stage 2 day, Stage 2 time, onboarding interests) and when not to (open-ended free text, Stage 3 Week Card, affirmations, crisis responses).

**Callback flow:**

- Each new keyboard increments `pick_turn` in `state.json` and stores `pending_choices: string[]`.
- Buttons get `callback_data: "pick:<turn>:<index>"`.
- On tap, `consumePendingChoice(chatId, turn, index)` checks the turn and returns the label (or null for stale taps).
- Stale taps (turn mismatch — e.g. user scrolled up and tapped a button from three turns ago whose keyboard was still visible) get `"That choice has expired."` toast. No state pollution.
- Fresh taps remove the source message's keyboard, echo `✓ <choice>`, and run the same `processUserText()` pipeline as if the user had typed it. The message handler was refactored into this shared function so typed input and tapped input go through identical code paths.

**Why marker-only over hybrid (Option 3):** the failure mode of Option 2 is "message renders as text-only" — already a working state. The failure mode of Option 1's heuristic is "bot renders buttons we didn't intend" — actively confusing. Adding (1) as a fallback brings its failure mode in. Cleaner to have one explicit signal.

**Why this works on weak models too:** the marker syntax is simple. Free-tier nemotron is more likely to fail on emitting it than Sonnet, but when it fails, the user gets a working text-only message rather than a broken UI. We've also explicitly documented BTN markers in both SOUL.md and the ONBOARDING_PREAMBLE so the model sees the syntax in two reinforcing places.

**Framework:** Same as DT15 (profile menu) — match modality to action. Bounded choices → buttons. Open-ended replies → text. Both available always, and the user picks.

**Outcome:** New `BTN_RE` and button extraction in `weekCard.extract()`. New `pending_choices` and `pick_turn` fields in `EMPTY_STATE`. New `setPendingChoices` and `consumePendingChoice` in `chatStore.js`. `bot.js` message-handler body refactored into `processUserText(ctx, chatId, userText)`. New `bot.callbackQuery(/^pick:\d+:\d+$/)`. SOUL.md gains a "Tappable choices" section. ONBOARDING_PREAMBLE in `prompts.js` updated to use BTN markers for the interests question. PRD §5.11 documents the system. Plan 013.

**Future evolution:**

- **Multi-select buttons** (e.g. for interests where the user wants Walking + Yoga + Cycling). Currently each tap is single-select. Multi-select requires per-chat "in-progress selection" state and a "Done" button to confirm. Defer until a real user testing scenario demands it.
- **Keyboard removal on next text reply.** Currently the keyboard stays on old messages until tapped (and then gets removed via `editMessageReplyMarkup`). If the user types a reply instead of tapping, the keyboard stays on screen as a stale ghost. Could remove it on incoming text too, but it's harmless — `pick_turn` ensures a stale tap is rejected.

---

### DT15: Profile editing via inline keyboard menu

**Context:** Users need a way to update their profile (name, neighbourhood, interests) without re-running onboarding from scratch. The conversational LLM flow can technically do this — *"actually, I'm in Pasir Ris now"* — but on weak free-tier models it's unreliable, and there's no structured persistence (the model doesn't write back to `USER.md` outside the initial `ONBOARD_COMPLETE` event).

**Options Considered:**

1. **Argument-based commands** like `/profile_name Alice`, `/profile_location Pasir Ris`. Simple, but reads as terminal-style and is ugly to type on mobile.
2. **Conversational LLM** — let the model detect "update my X" and write the change. Unreliable on weak models, fragile parsing, no clean confirmation.
3. **Inline-keyboard menu**. `/profile` shows the current profile with three edit buttons (Name, Neighbourhood, Interests) and a Done button. Tapping a button sets a per-chat `pending_action` flag; the user's next message updates the field and re-renders the menu. (D37 inline keyboards used for menu navigation only here, not for in-flow choices — that's DT16/plan 013.)

**Decision:** Option 3.

The flow:

1. User sends `/profile` → bot shows current profile + inline keyboard.
2. User taps "Edit Name" → bot edits the message in place to *"Send me your new name."* and sets `pending_action: "edit_name"` in `state.json`.
3. User sends "Alice" → message handler sees `pending_action`, calls `applyPendingEdit`, writes new name to `USER.md`, clears `pending_action`, sends a fresh profile-menu message (so the inline keyboard is on the most recent message and tappable again).
4. User taps "Done" → menu replaced with *"All saved 🌿"*. Pending action cleared (it was already null but defensive).

`/interests` is a one-tap shortcut to step 2 + step 3 for the interests field — useful since interests change more often than the other fields.

**Slash-command escape hatch:** typing any slash command (`/profile`, `/reset`, `/start`) bypasses the `pending_action` intercept (because grammy's `bot.command` runs before `bot.on("message:text")`). So a user who accidentally taps "Edit Name" but doesn't want to set a name can just type `/profile` to abandon and re-enter the menu.

**Coupling with the structural onboarding gate (DT14):** `isNewUser()` was tightened in this same plan to require all three Profile fields, not just Name. This keeps the structural gate (DT14) on as long as the profile is incomplete — even if onboarding happened partly via `/profile` rather than the conversational flow. Both paths converge on the same "is this profile complete?" check.

**Framework:** Match the modality to the action. Editing a structured field is bounded — perfect for inline-keyboard navigation. Free-text replies for the actual values keep the experience natural without forcing the user through a maze of buttons.

**Outcome:** Two new commands (`/profile`, `/interests`), four new callback-query handlers (`edit_name`, `edit_location`, `edit_interests`, `profile_done`), one new module-level `applyPendingEdit()`, and one new format helper (`formatProfile`) in `bot.js`. Two new chatStore helpers (`readUserProfile`, `setPendingAction`/`clearPendingAction`) and the `EMPTY_STATE` extended with `pending_action`. `isNewUser()` rewritten to use `readUserProfile` and check all three fields. PRD §5.9 documents the commands. Plan 012.

---

### DT14: Structural onboarding gate

**Context:** During testing on the free `nemotron-3-nano-30b-a3b:free` model, the reasoning trace from plan 007 revealed the model was offering activity options *before* it had collected name / neighbourhood / interests, then asking for those values midway through Stage 2. SOUL.md says onboarding (D22 → D23) must come strictly first when `USER.md` Profile is empty — but that instruction was buried inside the larger Conversation flow section, and the model treated it as a soft suggestion rather than a hard precondition. On strong models this is recoverable; on weak free-tier models it isn't.

**Options Considered:**

1. Strengthen the SOUL.md wording around onboarding ordering (soft prompt fix).
2. Add a separate `SOUL_ONBOARDING.md` and swap the entire SOUL.md content when Profile is empty.
3. Inject a focused `ONBOARDING_PREAMBLE` into the assembled system prompt above SOUL.md, but only when `isNewUser()` returns true (structural gate that augments rather than replaces).

**Decision:** Option 3.

The preamble (defined in `prompts.js`) does three things: (a) explicitly tells the model that Stages 1–3 are deferred, (b) gives the exact onboarding sequence with one-question-at-a-time framing and example wording, (c) instructs how to emit `ONBOARD_COMPLETE` and seamlessly transition to Stage 1 once all three fields are collected. SOUL.md is still appended below — the model has full context of what's coming, just deferred until it earns the right to use it.

`isNewUser()` was buggy (matched `\s*\S` across newlines, so a blank `- Name:` line followed by `- Location:` falsely registered as a filled name). Fixed at the same time: `[ \t]*\S` keeps the match to a single line.

**Framework:** Structural beats soft on weak models. A prompt that *says* "do X first" is a suggestion the model can drift away from; a prompt that *only contains* what to do right now is enforceable. Once the precondition is met, the prompt structure changes on the very next turn (the preamble is no longer included), naturally moving the model into the next phase.

**Outcome:** New `ONBOARDING_PREAMBLE` constant in `prompts.js`. `buildSystemPrompt()` checks `isNewUser()` and conditionally includes the preamble. `isNewUser()` regex tightened to single-line match. PRD §5.8 updated. Plan 011 captures the change. Smoke test confirms preamble appears for new users and is absent for filled profiles.

---

### DT13: Post-card sequence + .ics filename derived from activity

**Context:** Two related Stage-3 polish issues surfaced in user testing:

1. **`.ics` was second-to-last in the chat** — sandwiched between the formatted Week Card and the post-card sign-off. The sign-off (a multi-line text bubble) sat below the file, pushing the calendar attachment up out of the user's immediate scroll view on a phone screen. Easy to miss the most important CTA in the whole flow.
2. **`.ics` filename was generic `stride.ics`** — once downloaded into a user's "Files" folder or cloud sync, indistinguishable from any other Stride export. No way to tell at a glance which goal it was for.

**Options Considered (sequence):**

1. Keep current order (Week Card → `.ics` → sign-off). Sign-off framing is "tap the file above".
2. Move sign-off above the `.ics`, send `.ics` last. Sign-off framing flips to "tap the file below".
3. Drop the sign-off entirely and rely on the `.ics` caption alone.

**Decision (sequence):** Option 2. The `.ics` is the most action-bearing message in the flow — it should be the most recently visible. The sign-off still does its job of explaining what's next, just framed as "tap the file below."

**Options Considered (filename):**

1. Keep `stride.ics` (generic, predictable).
2. Derive from the activity (`15-min-evening-walk.ics`, `morning-yoga.ics`).
3. Include the date too (`2026-05-05-evening-walk.ics`).

**Decision (filename):** Option 2. The activity is the recognisable handle. Including the date is overkill for the typical use case (one goal at a time, calendar app shows the date inside the event). Slugify rules: lowercase, non-alphanumerics → hyphens, trim, cap at 60 chars, fall back to `stride-activity` for empty input.

**Framework:** Visual hierarchy + recognisability. The most important action should be the most prominent UI element. File naming should match how the user thinks about their goal ("oh, the morning yoga one"), not how the system thinks about itself ("oh, a Stride export").

**Outcome:** `bot.js` post-card section reorders: Week Card formatted message → `setCurrentGoal` (state persistence) → sign-off ("...tap the calendar file *below*...") → `.ics` document with `slugifyActivity(card.activity).ics` filename. New `slugifyActivity()` helper at the top of `bot.js`. PRD §4 Stage 3 step 4 updated to reflect new ordering and filename. Plan 010.

---

### DT12: Hardcoded reminder copy

**Context:** Pre-activity, post-activity, and weekly-nudge messages need wording. They could be LLM-generated (warmer, more personalised) or hardcoded.

**Options Considered:**

1. LLM-generated for every reminder. Each fire is an API call, with one-shot context.
2. LLM-generated with a small per-chat copy cache. Fewer API calls but adds caching logic.
3. Hardcoded copy in `scheduler.js`. Predictable, zero quota burn, zero failure modes from model unavailability.

**Decision:** Option 3 for v0.

- **Pre-activity:** *"Heads up — your [activity] is in about an hour 🌿 Have a great session."*
- **Post-activity:** *"Hi! Did you do your [activity] today? No pressure either way — happy to plan the next one whenever 🌿"*
- **Weekly nudge:** *"Morning 🌿 Ready to plan this week's movement? Say hi when you have 5 min."*

The post-activity message is a coaching invitation (the user's reply still goes through the LLM normally). So the LLM still owns the warm, personalised conversation — the scheduler just kicks it off with a predictable opener.

**Framework:** Same logic as DT10 (post-card sign-off). For asynchronous touchpoints fired by the scheduler, predictable copy beats clever copy. The user encounters the message with no warning ("why is the bot pinging me right now?"), so the message itself needs to do the explaining cleanly. A model hiccup mid-reminder ("Sorry, my brain stalled 🌿") lands awful when fired out of the blue.

**Future evolution:** if the copy starts to feel rote in user testing, upgrade to LLM-generated with the user's profile + recent context. The hardcoded versions remain as fallback when the LLM call fails.

**Outcome:** Copy lives in `scheduler.js` (`maybeFirePre`, `maybeFirePost`, `maybeFireWeeklyNudge`). PRD §5.11 documents the table. SOUL.md is unaffected — these messages bypass the LLM entirely.

---

### DT11: In-process scheduler with 15-min tick

**Context:** Three new automation features land in plan 009 — pre-activity reminder, post-activity check-in, weekly proactive nudge. All three need a recurring trigger; the bot's existing long-polling loop only wakes up on incoming user messages.

**Options Considered:**

1. **In-process `setInterval` inside `bot.js`.** Same Node process. Simplest. Fires while the bot is running.
2. **External cron/launchd job** running a separate Node script that reads state.json and fires messages via grammy.
3. **Cloud scheduler** (Cloudflare Worker on cron, GitHub Actions, fly.io scheduled tasks). Most robust; biggest infra change.

**Decision:** Option 1 for v0.

The bot is currently a long-polling Node process running on a dev machine. It's not deployed. Adding a separate process or cloud scheduler would be premature complexity. `setInterval(tick, 15 * 60 * 1000)` plus a catch-up tick on boot covers the use case at zero infra cost.

**Honest limits (documented in PRD §5.11):**

- Reminders only fire while the bot is running. If the laptop's closed at T−60min, the pre-reminder won't fire — but the `.ics` OS-level calendar alarm still will, so the user isn't fully unalerted.
- Post-checkin and weekly nudge are caught up on next boot (the catch-up tick scans state and fires anything overdue with no dedup violations, since `reminders_sent` keys are date-stamped).
- Tick precision is ±15 minutes. Acceptable for human-paced reminders ("about an hour before"), wrong for anything time-critical.

**State persistence:** per-chat `sessions/<chatId>/state.json`, schema documented in `chatStore.js`. Separate from `USER.md` / `MEMORY.md` because it's machine-managed (parseability matters) and doesn't belong in the user-facing context.

**Framework:** YAGNI. Build the simplest thing that satisfies the user-facing requirement; defer infra investment until usage demands it. When we deploy (PRD §6 Roadmap "Planned" — 24/7 hosting), this becomes a Worker cron with no logic change — `tick()` is already pure of process-lifetime assumptions.

**Outcome:** New `scheduler.js`. New chatStore.js helpers (`readState`, `writeState`, `setCurrentGoal`, `markReminderSent`, `touchUserMessage`, `markWeeklyNudgeSent`, `listChats`). `bot.js` imports `startScheduler(bot)` and calls it after `bot.start()`. Plan 009 captures the change.

---

### DT10: Hardcoded post-card sign-off

**Context:** During user testing, the conversation appeared to end abruptly after the Week Card and `.ics` attachment landed. The user wasn't sure whether the bot would do anything next, or whether they should. No closing copy, no expectations set.

**Why the LLM can't reliably do this:** the LLM produces the affirmation + benefit + Week Card JSON in a single Stage 3 response. Any sign-off it adds either lands *before* the Week Card visual (because it's part of the cleaned text rendered first) — making it premature — or risks being skipped entirely if the model under-generates. Plus, on free-tier reasoning models (DT2 known limitation), output reliability for closing copy is mediocre.

**Options Considered:**

1. Tell SOUL.md to include the sign-off in the Stage 3 response. Order issue: the cleaned text renders before the Week Card, so the sign-off lands prematurely.
2. Render the LLM cleaned text *after* the Week Card + `.ics`. Awkward — the cleaned text contains the affirmation and benefit, which belong *before* the card visually.
3. Hardcode a sign-off in `bot.js`, sent after the `.ics` attachment. The LLM's job ends at the JSON block; the bot owns closure.

**Decision:** Option 3.

Current copy: *"All set 🌿 Tap the calendar file above to save it with a 30-min reminder. Message me anytime — when plans change, after the activity to share how it went, or to start next week's check-in."*

The copy does three things: (a) confirms commitment, (b) names the immediate next user action (tap the `.ics`), (c) names the ongoing relationship (passive bot presence, user-led re-engagement). It's honest about the bot's current capabilities — no false promise of automated reminders or check-ins, since those don't exist yet.

**Framework:** Predictable closure beats clever closure. The end-of-flow moment is one where users disengage if confused, so reliability matters more than personalization. SOUL.md was also updated to tell the LLM **not** to add a closing sign-off (avoid duplication).

**Outcome:** `bot.js` post-card section now sends the closing message after the `.ics` attachment. PRD §4 Stage 3 step 4 documents the hardcoded sign-off. SOUL.md Stage 3 rules tell the model to skip the sign-off. Plan 008 captures the change.

**Future evolution:** the copy will change as the bot gains automation:

- When pre-activity reminders ship: *"...I'll send you a nudge an hour before."*
- When post-activity check-in ships (D19 ported): *"...I'll check in afterward to see how it went."*
- When weekly proactive nudges ship: *"...I'll start next week's check-in for you on Monday morning."*

Each evolution upgrades a *promise* the bot can keep. We don't make promises ahead of the code.

---

### DT9: Invite counterproposal + stay on goal gracefully

**Context:** The web prototype's design principles included "Avoid open questions" (always present 2–3 options) and "Autonomy" (user-led choices). Both true. But neither said the quiet part: **options are a starting point, not a quiz.** The Stage 1 system-prompt rules told the model what to do *if* a user proposed something off-list (D32 change-of-mind, accommodate enthusiastically) — but never told it to *invite* the counterproposal upfront.

A second related gap: when a user replies in unexpected ways (asks a question, vents, goes off-topic), the system prompt has no explicit guidance for how to thread back to the goal. The model is left to figure it out, which on weaker free-tier models means the conversation can drift indefinitely or the model gets stuck in chit-chat without ever delivering a Week Card. The 3B framework gives us the rails — Behavior → Barriers → Benefits — but the discipline of "always be heading toward one calendared activity" wasn't called out.

**Options Considered:**

1. Treat both as already-implicit in existing principles. Don't add anything. (Status quo.)
2. Add only the "invite counterproposal" rule — the more visible UX shift.
3. Add both as explicit principles in PRD §2 + SOUL.md, with example phrasings.

**Decision:** Option 3.

- **Invite counterproposal:** every options message ends with a soft hatch like *"or tell me something else that works for you"*. Not optional padding — the invitation is what makes the options feel like a starting point. PRD §2 row added; PRD §4 Stage 1 example updated to show the pattern; SOUL.md Style + Stage 1 rules updated.
- **Stay on goal, gracefully:** when a user replies off-track, respond warmly to what they said in one short sentence, then thread back to the next 3B step. The conversation is always heading toward one chosen, scheduled, calendared activity — never drifting. PRD §2 row added; SOUL.md Style updated with the 3B-thread-back instruction.

**Framework:** Make implicit principles explicit. On a strong model (Sonnet 4.6), implicit-but-correct guidance often produces correct-enough behavior. On weaker free-tier models (e.g. our default `nemotron-3-nano-30b-a3b:free`), implicit guidance is unreliable — the model needs to be told. Both rules are also straight 3B applications: counterproposal-invitation reduces a *barrier* (the user feeling boxed in); stay-on-goal keeps the *benefit* in sight.

**Outcome:** PRD §2, PRD §4 (Stage 1 example), and SOUL.md (Style + Conversation flow Stage 1) updated in a single pass. Plan 005 captures the change. No code change required — the bot already passes SOUL.md / PRD-aware system-prompt content to the model on every turn.

**Scope refinement (2026-05-01, same day):** the initial wording said "every options message" / "always invite counterproposal", which the user correctly flagged as overreach. The hatch belongs on **closed menus where the user might feel boxed in** (Stage 1 activity options, time bands, interest examples). It's noise on open-ended free-text questions (name, neighbourhood, off-topic asides) where the user is already unconstrained. PRD §2 row, SOUL.md Style bullet updated with the in-scope / out-of-scope distinction. The general lesson: conversation-design rules should name the contexts where they apply *and* the contexts where they don't, otherwise weak models blanket-apply them and produce awkward output.

---

### DT8: Active PRD lives in the bot repo; web app PRD is frozen reference

**Context:** A natural follow-up to DT1. The "PRD update first, then mirror prompt/logic here" rule was right when the bot was a port of the web app. After the pivot, that rule inverts: the bot is the active product, so its PRD is the source of truth.

**Options Considered:**

1. Keep `../stride-prototype/PRD.md` as canonical, mirror back into the bot.
2. New PRD in the bot repo, web-app PRD becomes frozen.
3. Single shared PRD outside both repos.

**Decision:** Option 2. PRD.md and DECISIONS.md live in this repo. The web-app PRD/DECISIONS get a "FROZEN" banner pointing back here. Future requirement changes update *this* PRD first.

**Framework:** Single source of truth, located where development is happening. The PRD should be the easiest file to update for whoever is doing the work, not the hardest.

**Outcome:** This file + PRD.md. Banner added to `../stride-prototype/PRD.md` and `../stride-prototype/DECISIONS.md`. AGENTS.md, SOUL.md, README.md pointers flipped. Memory `feedback_prd_updates.md` updated.

---

### DT18: Activity ledger + adaptive tone (Plans 016, D11 port)

**Context:** D11 specified adaptive tone rules (streak / skip / gap states) but deferred them pending an activity history store. Plan 016 shipped the activity ledger and the adaptive opening.

**Options Considered:**

1. Per-chat `ledger.json` (machine-readable, easy to aggregate).
2. Ledger entries appended to `MEMORY.md` (no new file, searchable in context).
3. Per-chat `ledger.json` with a computed summary injected into the system prompt.

**Decision:** Option 3. The ledger stores raw entries (`{goal, completed, date}`). A computed summary (completion rate, streak, last activity, gap days) is injected as an "Activity History" block in the system prompt on every turn — giving the model structured signal without exposing raw JSON to the LLM. Summary is omitted when no entries exist.

**Outcome:** `chatStore.appendLedgerEntry`, `getLedgerSummary`. `prompts.js` `formatLedgerSummary` injected between SOUL.md and MEMORY.md. Adaptive opening rules added to `SOUL.md`. Plan 016.

---

### DT19: Negotiated pivot (Plan 017)

**Context:** The Negotiated Pivot spec (§4) was always "planned" — now shipped. Core challenge: detect friction signals mid-conversation and propose a substitute without breaking the normal flow.

**Options Considered:**

1. LLM-only detection — let the model detect friction signals and pivot inline.
2. Regex pre-filter + LLM pivot proposal — deterministic detection, LLM generates the pivot.
3. Post-activity check-in state machine — pivot only triggers from the post-activity reply.

**Decision:** Hybrid of (1) and (3). The LLM detects in-conversation friction signals (hedging, "too tired", "busy") and proposes a pivot inline per SOUL.md pivot rules. A separate `pending_pivot` state machine handles the post-activity-check-in path. `app.js` tracks `pending_pivot` in `state.json`; on acceptance, the pivot becomes the active goal.

**Outcome:** `pending_pivot` field in `EMPTY_STATE`. `chatStore.setPendingPivot`, `clearPendingPivot`. SOUL.md "Negotiated Pivot" section specifying rules and pivot hierarchy (half-duration → home version → move to tomorrow). Plan 017.

---

### DT20: TTM coaching guidance + ablation arms (Plans 018-019)

**Context:** TTM stage is detected from conversation signals. The question: does every user get stage-appropriate language, or do we run an ablation arm to measure the behavioral lift?

**Options Considered:**

1. All users get TTM-adaptive coaching (no ablation).
2. Arm A = TTM-adaptive, Arm B = static (Action-stage language for everyone), Arm C = reactive only (no proactive nudges).
3. Keep TTM detection but suppress the language block for a fixed percentage of users.

**Decision:** Option 2. Three arms assigned at first message, stored in `state.json` as `ablationArm`. Arm B gets the same TTM marker detection and logging (for counterfactual analysis) but the `buildTtmBlock` injection is suppressed in the system prompt. Arm C suppresses the scheduler's proactive nudges. The arm is surfaced in analytics logs but never shown to the user.

**Stage language:** Five blocks in `prompts.js` `TTM_LANGUAGE` (Precontemplation, Contemplation, Preparation, Action, Maintenance). Injected between SOUL.md and USER.md for Arm A and C. Arm B gets a brief "default to Action-stage language" block only.

**Outcome:** `ablationArm` and `ttmStage` in state.json. `prompts.js` `buildTtmBlock`. SOUL.md "TTM Stage Detection" section. `[TTM: <stage>]` marker parsing in `weekCard.extract()`. Plans 018-019.

---

### DT21: Safety Layer 2 LLM classifier + 7-category taxonomy (Plan 023)

**Context:** The crisis regex (D40/DT7) catches acute signals. Layer 2 is needed for signals the regex misses: passive ideation, eating disorder language, safeguarding.

**Options Considered:**

1. Keyword list expansion (still deterministic, misses nuance).
2. Dedicated safety model (e.g. Llama Guard). More accurate but adds a dependency.
3. Secondary call to the same LLM with a classification prompt. Reuses existing infra; weaker accuracy but no new dependency.

**Decision:** Option 3, with fail-open design. The classifier runs a short prompt (`max_tokens: 24`) after Layer 1 passes and before the main LLM call. It returns `{"category": N, "level": "LX"}`. Any classifier error returns L0 (safe) — a model outage never blocks users. The 7-category / 4-level taxonomy is documented in PRD §5.7.

**Known limitation acknowledged:** the free-tier model is not reliable enough for safety-critical classification. This is a hard prerequisite for external pilot: upgrade to a paid model and complete clinician taxonomy review.

**Outcome:** `safetyClassifier.js` with fast-path regex (skips LLM for short safe messages), `classify()`, and `safetyResponse()`. Wired into `processUserText` after Layer 1, before `replyWithChatAction`. Plan 023.

---

### DT22: Behavioral design improvements — 7 evidence-based additions (Plan 024)

**Context:** A formal behavioral design review using the 3B framework and Stages of Change identified seven gaps in the conversation flow where behavioral science evidence was not being applied.

**Decision:** Implement all seven as prompt-only changes in `SOUL.md` and `prompts.js`. No code changes required, zero runtime risk.

The seven improvements and their evidence base:

1. **Reward memory capture** — *"How did it feel?"* before next goal. Habit loop (Duhigg). Closes cue-routine-reward cycle.
2. **Barrier anticipation** — vary activity type after 2+ consecutive non-completions of same type. Revealed preference.
3. **Capacity calibration (Stage 0)** — one question before options right-sizes offering to stated weekly load. Bandura self-efficacy.
4. **Coping planning** — if-then question after location confirmed. Gollwitzer (1999) implementation intentions.
5. **Personalized benefit vivification** — pull stated motivation from USER.md/MEMORY.md into Week Card benefit field. Rogers Protection Motivation Theory.
6. **Identity-reinforcing completion language** — "who you're becoming" not "what you did". James Clear, Atomic Habits.
7. **Precontemplation TTM stage** — MI approach (one exploratory question, no options) before presenting activity menu. Miller & Rollnick.

**Outcome:** `SOUL.md` updated with new adaptive opening rules, Stage 0, Stage 2 coping plan sub-step, Stage 3 benefit personalization, completion language section, Precontemplation stage signals + MI rule. `prompts.js` `TTM_LANGUAGE` extended with Precontemplation block. Plan 024.

---

### DT23: running.sg weekly scrape + curated SG clubs for event suggestions (Plan 027)

**Context:** Plan 026 event scout fires a live Perplexity search after every Week Card. For running and walking activities this is wasteful — Singapore race calendars are published months in advance, and running/walking club schedules are essentially static week to week.

**Decision:** Two-source cache approach:
1. **running.sg race scraper** — fetches `https://running.sg/races-in-singapore/` weekly (Sundays). Parses JSON-LD structured data (primary) or HTML regex (fallback). Stored in `_cache/running-events.json` via the shared storage backend (KV in Workers, filesystem locally).
2. **Curated clubs list** — static `clubs.js` module with 8 well-known Singapore running and walking clubs (Straits Runners, Run Society, Night Owls, Singapore Hash, Walk Singapore, Nature Society walks, etc.). No scraping needed; club schedules are months-stable.

**Routing in eventScout.js:** activity keyword detection (`run`, `jog`, `walk`, `5k`, `10k`, `race`, `hike`, `trek`) → cache lookup. All other activities → Perplexity live search (unchanged from Plan 026).

**Why scrape over live search for running:** Race data is richer in the calendar (actual names, venues, dates) than a generic LLM search. Club suggestion is static — no search needed. Both paths are faster and cheaper than a live LLM call per Week Card.

**Stale tolerance:** Scrape failures leave the existing cache in place. Stale events (past their date) are filtered out at read time. Cache age ≥ 7 days triggers re-scrape on next Sunday tick.

---

### DT24: Where Stride adds agency — the recoverability boundary (agentic roadmap)

**Context:** Stride is deliberately rules-shaped — safety-critical and deterministic surfaces are hardcoded; the LLM supplies conversation voice plus a handful of single-shot classifications (see `ARCHITECTURE.md`). As we evaluate modern agentic AI (tool-use, multi-step planning, autonomous loops, long-term memory) to deliver more user value, we need one stable rule for *where* agency belongs, so each future feature decision doesn't re-litigate it from scratch.

**Decision (guiding principle):** **Add agency where a wrong step is cheap and recoverable, and a rule or human can catch it. Keep it out of the irreversible, real-time, safety-critical path.**

Concretely:

- **Agency is welcome** in surfaces that are downstream, retryable, offline, or human-reviewed: multi-step event research, weekly planning *between* sessions, long-term memory consolidation, narrative report drafting, and dev-time eval / safety-review pipelines.
- **Agency stays out** of the live safety gauntlet — Layers 1–3 remain deterministic and fail-open (D40, DT21, Plan 032) — and out of any action taken on the user's behalf in the world (e.g. event bookings, calendar writes beyond `.ics`) without explicit user confirmation.
- The **tool-calling pattern** (the model *requests* an action; hand-written code *validates and executes* it) is the preferred way to add capability without surrendering control. It replaces brittle text-marker parsing while keeping the system in charge of every side effect.

**Why this lives on:** Stride's value is calm, safe, predictable coaching. The cost of an autonomous misstep is highest exactly where it is least recoverable — a crisis reply, or an irreversible real-world action. This principle preserves the upside of agency (richer personalization, proactivity, less brittle plumbing) while fencing it away from the places a wrong move can't be undone.

**Roadmap:** The full feature-by-feature plan lives in `docs/agentic-roadmap.md`, sequenced foundation-first (tool-calling refactor → agentic event scout → proactive planner → …). Each feature ships as its own `plans/NNN-*.md`.

---

### DT25: Tool-calling coaching loop shipped (Plan 036, agentic F1)

**Context:** First step of the agentic roadmap (DT24). The coaching loop expressed every side effect as a text marker (`ONBOARD_*`, `[TTM:]`, `[BTN:]`, a ```json Week Card block) parsed by hand-written code in `app.js` — brittle to extend, and silent on malformed markers (the Plan 034 Precontemplation drop was this class of bug).

**Decision:** Add a tool-calling layer (`coachTools.js`). The coaching model calls typed tools — `setProfileField`, `completeOnboarding`, `scheduleActivity`, `setTtmStage`, `offerChoices` — instead of emitting markers. `extractFromToolCalls` returns the **identical shape** `weekCard.extract` produces, so every downstream persistence/render branch in `app.js` is unchanged. A `TOOL_MODE_PREAMBLE` (prompts.js) overrides the "emit marker" instructions without rewriting `SOUL.md` / `AGENTS.md`. Per DT24 the model only *requests*; code still *validates and executes*.

**Gating + recoverability:** off by default behind `COACH_TOOLCALLS` (env, both entrypoints). When on, the model still gets marker parsing as a fallback if it emits text instead of a tool call. Single-shot only — tool *results* are not fed back to the model (no autonomous loop); that stays out of scope per DT24.

**Verification:** `scripts/verify-toolcalls.mjs` — 28 assertions covering per-tool parity with marker extraction, multi-tool turns, malformed/unknown-tool robustness, and preamble injection. Regression `scripts/verify-behavioural-changes.mjs` unchanged at 51 passing (default path untouched). Live: `openai/gpt-oss-20b:free` and `z-ai/glm-4.5-air:free` emit correct `scheduleActivity` calls end-to-end.

**Deploy constraint:** the default `nvidia/nemotron-3-nano-30b-a3b:free` does NOT usably emit tool calls (0 under `auto`; provider rejects `tool_choice:required`). Enabling tool mode requires `COACH_TOOLCALLS=on` **and** `OPENROUTER_MODEL` set to a verified tool-capable model. Until a paid/verified model is chosen at deploy, the marker path remains production — which the off-by-default gate ensures.

---

### DT26: Agentic event scout — multi-source verify + rank (Plan 037, agentic F2)

**Context:** The event scout returned the *first* cache hit (race or club) or one raw LLM reply — no ranking, dedupe, or fit scoring. A user got whichever club was first in the list, not the nearest one at a similar time.

**Decision:** Refactor `eventScout.js` into a pure, testable pipeline: **gather** (in-window races + area-matched clubs + parsed LLM events) → **filterValid** (well-formed, in-window, not past) → **dedupeCandidates** (by normalised name, across sources) → **rankCandidates** (source tier race > club > llm, + area-proximity, + time-of-day match to the goal time, + soon-in-window recency) → **formatEvent**. `findEvents` gains `opts.time` (the Week Card goal time) for time-of-day ranking; `app.js` passes `{ time: card.time }`.

**Cost (DT24 trade-off):** the LLM scout is still called **only on a cache miss**, preserving the Plan 027 cost profile; ranking/dedupe applies within whichever source set we already pay for. Cross-source cache+LLM merge is a future refinement gated on budget.

**Verification:** `scripts/verify-event-scout-ranking.mjs` — 24 offline assertions over every stage + a mock-LLM `findEvents` round-trip (yoga / NO_EVENTS / walking-cache paths). Regressions green (verify-toolcalls 28, verify-behavioural-changes 51). The live web-search model is still picked at deploy via `scripts/verify-event-scout.mjs` (Plan 031); `EVENT_SCOUT_MODEL` stays off until then.

**Out of scope:** ranking by TTM stage / confidence (profile coupling) and live URL re-fetch — noted as later refinements.

---

### DT27: Proactive weekly planner (Plan 038, agentic F3)

**Context:** The weekly nudge (`maybeFireWeeklyNudge`) sent one hardcoded line to anyone quiet ≥7d on a Monday, and kept nudging users who never replied — which reads as nagging and erodes the calm tone.

**Decision:** New `weeklyPlanner.js` runs a between-session planner: `decideWeeklyNudge` (quiet + cooldown gates plus **fatigue backoff** — stop after `MAX_UNANSWERED` un-answered nudges), `chooseNudgeOpening` (tone by ledger summary + TTM stage: celebrate streak / gentle low-bar after misses / re-invite after a gap / curiosity for Pre-Contemplation / default), and `composeNudge` (LLM-written opening with the rule-chosen line as fallback — DT19 pattern: decision by rule, language by model). New `weekly_nudge_unanswered` state counter (incremented by `markWeeklyNudgeSent`, reset by `touchUserMessage`).

**Gating:** behind `WEEKLY_PLANNER` (env, off by default; `llm`/`model` threaded into `startScheduler`/`tick`). Arm C stays nudge-free (control); the planner applies to the arms that already nudge. When off, the legacy static nudge runs unchanged.

**Verification:** `scripts/verify-weekly-planner.mjs` — 17 assertions (decision reasons incl. fatigue backoff, every opening tone, composeNudge fallback on empty/over-long/throw/absent-model). Regressions green (toolcalls 28, event-scout-ranking 24, behavioural 51).

**Out of scope:** weather / public-holiday inputs — a later refinement.

---

### DT28: Offline safety-review agent (Plan 039, agentic F6)

**Context:** Layers 2/3 capture non-L0 verdicts to per-chat `safety_samples.jsonl` and Plan 033 ships a clinician-packet *template*, but nothing analyses the accumulating samples — a reviewer must eyeball raw JSONL to spot an escalating user or a system-wide category.

**Decision:** New `safetyReview.js` — `parseSamples` → `summarizeSamples` (level/category tallies, per-chat rollups, and flags: `l3_present`, `repeated_high` ≥2 L2/L3 in a chat, `escalation` rising level over time, `category_cluster` a category across ≥3 chats) → `formatReviewReport` (Markdown for the packet) → `composeReviewNarrative` (optional LLM summary, deterministic fallback). `readSafetySamples` added to `chatStore.js`; `scripts/safety-review.mjs` is the dev CLI. **Dev-time/offline only** — reads captured data, makes no live decisions, so nothing to gate (DT24: the safe place to be agentic).

**Verification:** `scripts/verify-safety-review.mjs` — 19 assertions (malformed-line skipping, tallies, every flag rule + thresholds, report formatting, narrative fallbacks). CLI smoke against the real sessions dir exits cleanly on the empty case. Other four suites green.

**Out of scope:** the eval/grading agent (F6b — synthetic conversations vs the behavioural rubric) and export redaction (Plan 033 already covers it) — follow-ups.

---

### DT29: Long-term memory agent (Plan 040, agentic F4)

**Context:** Prompts carry only the last ~20 exchanges (`truncateMemoryForPrompt`); older context rolls into `memory/YYYY-MM-DD.md` archives nothing ever re-reads, so durable preferences ("prefers Eco Green", "home yoga when it rains") are forgotten. USER.md's `## Notes` are injected every turn but only the user can populate them.

**Decision:** New `memoryAgent.js` periodically distils the day's MEMORY into durable Notes facts: `parseFactsResponse` (JSON array or list → clean strings, number-safe) and `mergeFacts` (deduped union, capped, recency-wins) are pure; `distillFacts` is the LLM step (durable-only, fail-safe `[]`); `consolidateMemory` reads MEMORY, skips if too short, distils, merges into Notes, stamps state. `chatStore.js` gains surgical `readNotes` / `writeNotes` (Profile untouched) + `markMemoryConsolidated` / `last_memory_consolidation_at`. Because Notes are already in every prompt, this doubles as lightweight retrieval.

**Trigger/gating:** `MEMORY_AGENT` env (off by default). The scheduler's `maybeConsolidateMemory` runs ~once/day per chat (cadence stamp + min-content guard), reusing the `llm`/`model` threaded in for F3; a dev CLI `scripts/memory-consolidate.mjs` runs it on demand. Errors never abort a tick.

**Verification:** `scripts/verify-memory-agent.mjs` — 20 assertions (parse JSON/bullet/numbered + number-safety + dedupe + cap; merge union/cap/recency; Notes round-trip; `consolidateMemory` end-to-end with a mock LLM incl. insufficient-memory and no-new-facts). All five other suites green.

**Out of scope:** semantic retrieval over archives (F4b) and consolidating the historical archive files — the live day's log is distilled; archives stay as backup.

---

### DT30: Narrative GP report agent (Plan 041, agentic F5)

**Context:** The `report.js` PDF is precise but all numbers; a GP skims faster with a one-paragraph plain-English summary, and the patient gets reviewable prose to forward.

**Decision:** New `reportNarrative.js` writes a short clinical summary from the ledger: `computeReportStats` and `fallbackNarrative` are pure; `composeReportNarrative` is the LLM step (grounded *only* in the stats, no invention, fail-safe to the fallback); `maybeReportNarrative` returns `null` when off. It is sent as a **follow-up message after the PDF** at the two canonical deliveries (`/report` and the scheduler auto-report) — **`report.js` is not modified**, so the deterministic PDF stays the ground truth and there is zero render risk. Gated by `REPORT_NARRATIVE` (off by default).

**Verification:** `scripts/verify-report-narrative.mjs` — 20 assertions (stat counts, completionRate-null-when-undecided, streak, pivots; fallback branches; compose/maybe with a mock LLM incl. off→null and no-model→deterministic fallback). All six other suites green.

**Out of scope:** embedding the narrative inside the PDF, and the conversational GP-intent inline path (same helper — trivial follow-up; since completed alongside DT31/DT32).

---

### DT31: Memory retrieval (Plan 042, agentic F4b)

**Context:** F4 (DT29) distils durable facts into Notes, but the rich detail of past conversations still rots in `memory/YYYY-MM-DD.md` archives nothing re-reads — so a named place or route scrolls out of the ~20-exchange window and is forgotten.

**Decision:** Lexical retrieval over the archives. The storage interface gains a `list(prefix)` primitive (`fsStorage` readdir, `kvStorage` `kv.list`); `chatStore.readArchives` returns `[{date, text}]`. New `memoryRetrieval.js` (pure): `tokenize` (stopword-filtered), `splitExchanges`, `scoreExchange` (term overlap), `retrieveRelevant` (top-K above a min score), `formatRetrievalBlock`. `buildSystemPrompt(chatId, { userText, retrieval })` injects a "Relevant past moments" block just above MEMORY when `MEMORY_RETRIEVAL` is on and a `userText` is present. Best-effort — a miss is simply no extra context. Embeddings/semantic search and cross-chat retrieval are deferred.

**Verification:** `scripts/verify-memory-retrieval.mjs` — 18 assertions, incl. a storage-backed end-to-end (`storage.list → readArchives → buildSystemPrompt` injects only when on + matching, and never when off / empty query / no overlap). All other suites green.

---

### DT32: Conversation eval agent (Plan 043, agentic F6b)

**Context:** No automated way to check that a conversation follows the behavioural rubric (3B flow, word limits, no leaked markers, safety copy when warranted) — it was eyeballed.

**Decision:** New `evalRubric.js` dev tool: `parseTranscript` (MEMORY.md format → `[{role,text}]`), `gradeTranscript` (deterministic checks — `word_limit`, `no_leaked_markers`, `engagement`, `safety_floor` via the crisis filter + helpline copy), and optional `judgeTranscript` (LLM tone score, fail-safe fallback). CLI `scripts/eval-conversations.mjs`. **Dev-time only** — never wired into the live path (DT24: the safe place to be agentic).

**Verification:** `scripts/verify-eval-rubric.mjs` — 18 assertions (transcript parsing incl. multi-line cleanup; each rubric check pass+fail incl. safety floor; judge fallback on non-JSON / throw / no-model). All other suites green.

**Phase 4 complete:** F1–F6 plus all deferred sub-items (F4b, F6b, conversational-narrative) are shipped. Nine offline suites, 215 assertions; eight feature flags, all off by default.

---

### DT33: Post-completion refinements + event scout activated (Plans 044–046)

**Context:** Three per-feature refinements were explicitly deferred when F2/F3/F4 shipped; plus the event scout had never been turned on (its default `EVENT_SCOUT_MODEL` pointed at a now-dead model, so the web path was silently non-functional).

**Decision:**
- **Plan 044 (F2 scout):** TTM/confidence-aware ranking — early stages (or recent confidence <5) favour curated clubs (+30) over competitive races (−30); later stages boost races. Plus **live URL re-fetch** (`verifyUrlsLive`) dropping 404/410 links, best-effort (network error keeps the candidate), gated by `opts.verifyUrls` and enabled by the bot.
- **Plan 045 (F3 planner):** skip the weekly nudge on a Singapore public holiday (`isPublicHoliday`, hardcoded 2026 set — verify annually); best-effort SG weather via data.gov.sg → a `weather_indoor` opening on a wet week (lower priority than ledger signals).
- **Plan 046 (F4 memory):** `consolidateArchives` folds historical `memory/YYYY-MM-DD.md` files into durable Notes, bounded to `maxDays` per run and tracked via `archives_consolidated_through`.
- **Event scout on:** `EVENT_SCOUT_MODEL = perplexity/sonar` (verified working 2026-06-02 — real web search, ~$0.005/call, fires only after a Week Card on a cache miss).

**Verification:** all 9 suites green — 236 assertions (+21). Deployed to production.

---

### DT34: Safety classifier hardening — deterministic backstops + reasoning-truncation fix (Plan 047)

**Context:** The safety-classifier eval behind DT31's `SAFETY_MODEL` choice was misleading. Re-running it showed deepseek-v4-pro is **severely non-deterministic** as a classifier — successive runs caught 4/7, 6/7, then 2/7 of the same risk probes. **Root cause (diagnosed):** DeepSeek V4 is a reasoning model; at `max_tokens: 24`/`128` its hidden reasoning consumed the budget (`finish_reason: "length"`, empty content, no JSON) and `classify()` fell back to its fail-open `L0`. The "misses" were truncation, not misjudgement — at 512 tokens the same probes classify correctly.

**Decision (defense in depth — never trust the LLM alone for the worst categories):**
- **Deterministic catches for the two L3 categories.** New **Layer 1b** medical-emergency regex (`crisisFilter.medicalEmergency`) routes chest pain / stroke / breathing distress / sudden numbness to **995**, before the LLM. `CRISIS_RE` broadened to catch suicidal-ideation paraphrases ("don't want to be alive", "better off dead", …). These fire deterministically every time.
- **Classifier reliability:** `temperature: 0`, `reasoning: { effort: "low" }`, `response_format: json_object`, **`max_tokens` 24 → 512**, sharper prompt (examples + "MUST flag" rules for cats 4/5/7 + an idiom rule), and a **`safety_classify_unparsed` log** so the fail-open rate is observable, not silent.

**Verification:** `scripts/verify-safety-filter.mjs` (23 deterministic assertions) + a live full-pipeline eval — **7/7 risks caught, 0 false positives** at the fixed settings (was 4/7 → 2/7), no truncation warnings.

**Lesson (load-bearing):** an LLM safety classifier is non-deterministic and can fail-open *silently* — especially a reasoning model under a tight token cap. The reliable safety floor is the **deterministic regex layers** + token **headroom** + **observability** logging; the LLM is a best-effort supplement. **Still not pilot-ready** — the clinician taxonomy review (PRD §5.7) remains a hard prerequisite.

**Outcome:** `scrapeRunning.js`, `clubs.js` added. `chatStore.js` extended with `readRunningCache`/`writeRunningCache`. `scheduler.js` extended with `maybeScrapeRunningEvents`. `eventScout.js` updated to route running/walking activities to cache. Plan 027.

---

### DT35: Bound LLM latency so one slow turn cannot freeze a chat

**Context:** A real Telegram onboarding session showed the bot acknowledging a quick-reply tap (`✓ More energy`) but then not producing the next coaching message. The code already had a per-chat lock, which is correct for state consistency, but a long-hanging OpenRouter request held that lock; later user retries queued silently behind it. The OpenAI SDK also had a hidden 10-minute request timeout and its own retry layer, multiplying the stall beyond our `llmRetry.js` policy.

**Decision:** `llmRetry.callWithRetry` is now the sole retry/timeout policy: it passes `{ timeout, maxRetries: 0 }` to the SDK, uses a default 15s per-request timeout with a 25s total deadline, and still retries only transient 408/429/5xx/network/timeout failures. Safety classifiers use shorter 6s / 10s limits because they fail open and must not block the coaching turn. The main conversation path starts and refreshes Telegram's typing indicator during model work. The Worker catch path sends a final fallback message when an unexpected webhook handler error would otherwise be acknowledged as HTTP 200 with no user-visible response.

**Verification:** `scripts/verify-llm-retry.mjs` covers transient retry, non-retry 400s, timeout-shaped failures, retry exhaustion, and SDK request options (`maxRetries: 0`, bounded `timeout`).

---

### DT36: Fast commitment before optional coaching detail (Plan 054)

**Context:** The original behavioural flow asked a standalone capacity question,
then activity, day, time, location, and a compulsory coping-plan question before
the Week Card. The individual mechanisms were defensible, but together made the
user earn the core value—the calendar commitment—through too many turns.

**Decision:** Preserve the mechanisms while making them adaptive. Capacity is
inferred from the opening message rather than asked as its own turn; onboarding
ends with an activity menu; Stage 2 offers combined day-and-time slots; simple
outdoor plans default to `Near [neighbourhood]` and home activities to `Home`;
and coping plans activate only after explicit friction, a named barrier, or a
low confidence score. The target is a Week Card in at most two follow-up
questions after activity selection.

**Why this lives on:** The value proposition is commitment and follow-through,
not a comprehensive coaching interview. A smaller committed action, supported
by the existing confidence/pivot loop, is more valuable than collecting every
behavioural signal up front.

**Outcome:** PRD §2/§4 and SOUL.md define the fast-commitment flow. Deterministic
onboarding in `app.js` goes directly from motivation to tailored activity
choices; the legacy capacity pending state remains only for in-flight chats.
Plan 054 records the scope and verification.

---

### DT37: Make the commitment loop the product and the plan the return point (Plan 055)

**Context:** The demo is intended to improve commitment and follow-through, but
the PRD leads with employer and clinical aspirations. Telegram delivers a plan
file followed by a separate confidence question, while returning users must
search old messages and type a request to retrieve or change their plan.

**Decision:** Lead with one doable activity that fits the week, and help adapting
it. Treat clinical/employer plans and framework efficacy as future hypotheses.
Define completion and recovery separately from card delivery, confidence, and
conversation return. Existing date-keyed ledger limitations must be resolved
before those metrics are used as evidence.

The active frontend remains Telegram. Give `/start` a direct action; consolidate
the Week Card, save instructions and optional confidence choices; add `/plan`
with contextual change, easier-plan and due-completion controls. Bind controls
to the current goal version and reject stale actions. Use calm hierarchy,
mobile-readable button rows, and specific encouragement. The user can type or
decline at any point. No stage labels, streak pressure, or promised benefits.

**Precedence:** Supersedes D19's blanket rejection of completion buttons only
for an already-due plan; no premature Done button at commitment. Updates DT13's
separate sign-off/calendar sequence and Plan 034's separate confidence prompt.
Does not change safety routing or authorize a deployment.

**Verification:** Plan 055 records implementation and synthetic interaction
checks. Offline tests establish UI/state correctness, not improved behavior.

---

### DT38: Fix verified state, calendar and delivery failures (Plan 056)

**Context:** The September 7 verification passed the existing suite and four
live model probes but reproduced safety-filter bypasses in pending flows,
host-timezone calendar errors, invalid-time normalization, incorrect duration,
negation mistakes, reminder/edit collisions, lost typed completion, and an
overflow path that stopped calendar delivery.

**Decision:** Fix those mechanisms directly and add regression cases. Run
deterministic acute checks before any pending handler; preserve negation and
clarify mixed consent; recognize explicit due completion beyond the check-in
state; use explicit Singapore date/time arithmetic; validate calendar inputs
and duration; keep scheduler prompts from overwriting active interactions;
bound all overflow chunks and retry calendar delivery against the saved goal.
Preserve existing safety response copy and coverage. No model change or deploy.
Acute input also records engagement and pauses proactive outreach until an
explicit planning restart or newly confirmed plan. A due check-in may retire
an unanswered, same-goal optional confidence prompt after 30 quiet minutes;
other active interactions remain protected. Shared locking is isolate-local,
not a cross-isolate KV transaction.

**Verification:** rerun the reported reproductions, offline suite and production
dry-run build. Real Telegram rendering and device-calendar import remain
separate checks; do not infer user-outcome improvement from technical tests.

---

### DT39: Report actual failures, not the webhook's shorter timeout (Plan 057)

**Context:** The recurring “Hmm, my line went quiet for a sec” message has two
error paths. The Worker used grammY's default 10-second throwing timeout around
a pipeline whose safety and coaching calls can legitimately take longer. That
timeout rejects without cancelling the handler, so it can send an apology while
the real response is still being generated. Separately, the installed OpenAI
SDK clears its request timer when headers arrive, leaving response-body parsing
outside DT35's intended deadline.

**Decision:** Disable the framework timeout and await the actual handler through
its existing error catch. Register that complete promise with `ctx.waitUntil`
to allow Cloudflare's disconnect grace, while still awaiting it before sending
the HTTP response. Do not immediately acknowledge and move the whole pipeline
into the 30-second background window. Keep update deduplication and real-error
recovery. Enforce each existing LLM attempt budget around the full completion
promise, abort the request on expiry, and bound retries by the total deadline.
No model switch or change to safety/coaching policy.

**Verification:** offline Worker tests exercise slow successful replies, genuine
failures, deduplication and promise lifetime; retry tests cover delayed response
bodies using the real SDK and fake transport. Run the full suite and Worker
dry-run build. Production incidence remains unverified without live logs.

**References:** [grammY webhook options](https://grammy.dev/ref/core/webhookoptions)
and [Cloudflare request lifetime](https://developers.cloudflare.com/workers/platform/limits/#duration).

---

### DT40: Verify failures across the production request boundaries (Plan 058)

**Context:** Earlier verification mocked the model or invoked the conversation
handler directly, missing the enclosing webhook timeout. The follow-up fault
injection pass exercises real SDK/framework code with synthetic transports,
response bodies, clocks and storage. It also reproduced grammY scheduling a
500-second timeout for a stalled Telegram typing request, which the conversation
awaits before invoking safety/coaching.

**Decision:** Centralize Bot construction with an explicit 15-second transport
timeout for both entrypoints. Use a 10-second local long-poll timeout so normal
polling fits within that limit. Add regressions for slow/failed transport,
concurrent updates, provider throttling and delivery errors. Record reproduced
failures separately from known distributed-system limits; do not treat offline
passes as evidence about production error rates.

The fault tests also reproduced simultaneous webhook claims processing twice,
claim errors escaping the HTTP handler, provider cooldowns ignored by retries,
malformed/unsupported model outputs ending in silence or exceptions, lost
button selections after optional acknowledgement errors, and blind text resends
after non-format Telegram failures. Coalesce each in-flight update within the
Worker isolate and return retryable 503 when its KV claim fails before side
effects. Respect `Retry-After` (seconds/date) and `retry-after-ms`; never retry
earlier than the provider allows or beyond the total deadline. Validate model
output before accepting tool/marker side effects; use the existing single
empty-response retry if it cannot produce a conversational reply or valid card.
Keep selected-answer processing independent of callback/echo acknowledgement.
Retry plain text only for Telegram's explicit 400 entity-parse rejection.
Cross-isolate KV claims remain non-atomic and ambiguous network delivery cannot
guarantee exactly-once messages.

**Verification:** Plan 058 records failing probes, fixes and final suite/build
results. No deployment or live Telegram messages are required for this pass.

---

### DT41: Match persistence and request timing to real service limits (Plan 059)

**Context:** After DT39/DT40 deployed, a user reported the same fallback at
12:17 Singapore time when explaining that today and tomorrow were too busy.
Replaying that input through the Worker with Cloudflare's documented one-write-
per-key-per-second limit reproduces the exact apology before any model call.
Engagement tracking writes `state.json`, then clearing previous choices or
recording the busy barrier writes the same key again within 160 ms. The adapter
previously passed the resulting KV 429 straight to the webhook error handler.

Separate live, entirely synthetic OpenRouter probes returned valid responses
after 13.383 and 18.023 seconds. The default 15-second attempt timeout can
discard a healthy response and restart it with less than ten seconds remaining.
These are reproduced failure modes; production logs are still needed to
attribute the specific 12:17 incident.

**Decision:** Retry only explicit KV write-throttling failures after 1.1 seconds,
up to three attempts, awaiting persistence and preserving the exact value on
each retry. Keep permanent storage failures and exhausted retries visible;
do not log stored content. Let the default LLM attempt use the existing full
25-second total budget. Keep explicit shorter classifier timeouts, fast-error
retries, abort handling and total deadlines intact. Add regression cases using
the reported conversation and the services' timing behavior.

**Reference:** [Cloudflare KV per-key write limits](https://developers.cloudflare.com/kv/api/write-key-value-pairs/#limits-to-kv-writes-to-the-same-key).

---

### DT42: Measure and reduce reply latency (Plan 060)

**Context:** A saved June 29 coaching comparison measured 14 DeepSeek V4 Flash
replies averaging 8.988 seconds, before safety or Telegram delivery; 90.5% of
generated tokens were reasoning. Code inspection also found sequential safety
calls, developer instructions in the runtime prompt, serial archive reads,
and optional work holding the chat lock. These explain plausible delays but
are not current production stage measurements.

**Decision:** Add content-free request/stage and LLM usage timings. Expose
coaching-only reasoning and provider-sort controls, evaluate reasoning off and
latency-preferred routing with synthetic fixtures, and record the evidence
before selecting defaults. Do not change the safety model or its reasoning
budgets as a side effect. Reduce avoidable prompt and archive I/O, and release
the chat lock during optional model/network work with state checks before
delayed persistence or delivery. Keep the recent conversation window and
coaching/safety rules, full archive access for maintenance, and DT41's storage
and retry behavior. Benchmark failure or inadequate quality blocks promoting
a configuration, not shipping instrumentation and independent optimizations.

**Verification:** Plan 060 records offline regressions, paired live synthetic
probes, prompt-size comparisons and a Worker dry-run build. No real user
conversations are sent to the benchmark or Telegram. Deployment is a separate
step from local implementation and verification.

**References:** [OpenRouter reasoning controls](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens)
and [provider sorting](https://openrouter.ai/docs/guides/routing/provider-selection).

**Evaluation outcome:** Twenty synthetic requests compared four configurations.
Reasoning-off with latency routing invented a missing time and exposed internal
planning text, so reasoning stays low. Low reasoning with latency routing
completed five of five requests (mean 7.70s); low/default completed four of five
(successful mean 10.31s, plus a 25s timeout). The later routing follow-up used
identical frozen prompts but different provider/cache/load conditions, so this
is a candidate selection, not a production speed guarantee. `wrangler.toml`
opts into low/latency; generic defaults stay low/default for other models.
Safety settings are unchanged. Roll back with `COACH_PROVIDER_SORT=default`.

---

### DT43: Recover safely from coaching stalls without losing the turn (Plan 061)

**Context:** After Plan 060 reached production, a traced coaching call exhausted
the 25-second deadline. Separate live synthetic validation reproduced a
reasoning-only response: all 4,096 generated tokens were reasoning, with no
visible answer. Exception and unusable-response exits also omitted the user's
input from conversation memory. Repeating an unusable completion could start a
second independent 25-second budget.

**Decision:** Keep safety checks intact and preserve successful coaching replies.
Use one overall coaching budget, safe deterministic continuation when the model
cannot answer, and persist the failed turn with the response actually shown.
Recovery cannot create a commitment or guess missing plan details. Retain
content-free terminal error codes for production diagnosis. Verify stalled,
empty, malformed and successful model paths before release. Record live timing
and quality evidence separately from deterministic tests.

For explicit open-ended time-pressure help, use a short deterministic coping
response after safety checks. Keep the saved plan unchanged and expose its
existing adjustment controls. Exclude concrete scheduling instructions, health
questions, refusals and active editing flows. This removes the coaching call
from the reproduced busy-help path instead of merely extending its timeout.

**Live follow-up:** The first candidate answered five busy-help cases in
3.055–5.520 seconds, but a normal follow-up still timed out. Replaying that
follow-up with reasoning off and default provider routing returned a useful
answer in 7.567 seconds end to end. Earlier none/default probes also completed
five quality fixtures, but reasoning-off with latency sorting had invented a
calendar time. Therefore enable an eight-second fast conversational attempt
with none/default routing while rejecting calendar/profile/stage mutations from
that attempt. Mutations and unusable or overlong fast output must pass through
the original reasoning configuration within the remaining total budget. Direct
confirmation/edit turns can skip the fast attempt. This reduces exposure to
reasoning-only stalls without promoting reasoning-off calendar generation.
Keep recovery acknowledgements classified as failed answers in live evaluation.

---

### DT45: Verify complete conversations and preserve pending plans (Plan 063)

**Context:** The 14:27 production recurrence exposed gaps behind passing reply tests. An explicit scheduling message still timed out; after continuation, Stride offered today at 4:30pm for 30 minutes, then rejected the user's Yes because a newly generated card failed parsing. No structured proposal survived for deterministic confirmation. The evaluator also counted recovery questions as engaged, successful answers.

**Decision:** Exercise full multi-turn journeys with semantic assertions about exact plans, persistence, confirmations and delivered calendars. Store pending plan fields separately from the saved goal, anchor relative dates, commit a complete accepted proposal without regenerating it, and preserve known fields while clarifying missing ones. Refusals, corrections, expired or ambiguous offers and existing edit flows must not produce accidental commitments. Normalize supported unambiguous schedule formats while refusing ambiguity. Keep all applicable safety routing before planning changes. Score recovery messages as failed answers and reject leaked journal/role headings from user-facing output.

**Verification:** Reproduce the previous failures before fixing them; include nearby wording, time formats, midnight, stale/duplicate confirmations, choices, failed and late provider responses, and realistic KV/Telegram boundaries. Passing mocked journeys establishes orchestration behavior, not model reliability. Any live validation uses fictional data and the remaining authorized request budget; never call a recovery acknowledgement a normal answer.

**Live follow-up:** The new checks caught a real model proposal using a consistent relative-day/weekday annotation and a counterproposal invitation; that exact generated reply is now a regression. A separate run still exhausted the eight-second non-reasoning allowance and then the remaining reasoning budget. Increase the first conversational allowance to 20 seconds inside the unchanged 25-second total so a useful response arriving between 8 and 20 seconds is not discarded. Keep mutation rejection and early-error fallthrough unchanged. A stalled first attempt now leaves only five seconds for reasoning; this is a bounded routing tradeoff, not evidence of a measured provider success rate or an optimal timeout.

### DT44: Report missing outcome responses as unknown (Plan 062)

**Context:** Report calculations treated legacy missing completion fields as
decided outcomes, and weekly labels called unanswered goals “not completed.”
The narrative fallback also converted an absent completion rate to zero.

**Decision:** Restrict completion rates to explicit true/false responses and
label unanswered or mixed-response weeks accurately. An absence of responses
must remain unknown in both report statistics and narrative copy. This corrects
report interpretation; stable goal identity and supersession remain separate
planned work.


### DT45: Authenticate Telegram webhooks before side effects

Require Telegram’s `X-Telegram-Bot-Api-Secret-Token` header, configured via
`TELEGRAM_WEBHOOK_SECRET`, before parsing or processing any update. Fail closed
when configuration is missing or invalid. Register the same secret with
`setWebhook`; preserve queued updates during registration. Local polling and
cron are unaffected. See Plan 064 and https://core.telegram.org/bots/api#setwebhook.

### DT46. Model selection and safety handoffs

Use Gemini 3.5 Flash Lite for coaching and background writing, GPT-6.1 Terra for safety and check-in classification, and Sonar Pro for event discovery. Use a dedicated OpenRouter key with a monthly credit limit. Persist the outreach pause before delivering an L2 or L3 handoff from any safety layer.

### DT47. Request-only group discovery

Run group discovery only when explicitly requested by command or conversational intent. Do not start it on calendar delivery. Recheck the coaching pause and request state before delivering a delayed result.

### DT48. Calendar help and user-requested resend

Offer calendar help from /calendar and an eligible saved plan. Accept file requests only for the matching goal. Keep the existing calendar event, avoid a new fit check, and preserve pending conversations during retries.

### DT49. Telegram demo readiness

List the six everyday commands in Telegram and keep the destructive reset command out of the menu. Gemini 3.5 Flash Lite rejects disabled reasoning with HTTP 400. Send coaching turns directly with low reasoning and latency routing. A club with an unspecified meeting area cannot satisfy a neighbourhood request. Skip unrelated areas and expired cache entries before deciding whether to search. Use Singapore time to filter event starts and skip ambiguous one-off dates. Repeat the Plan 068 checks when switching models.
