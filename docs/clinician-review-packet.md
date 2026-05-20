# Stride — Clinician Review Packet (Safety Layers 1–3)

<!-- BUILD_HEADER -->

This packet is a request for clinician review of the three-layer safety architecture used by **Stride**, an AI wellness coach delivered as a Singapore-focused Telegram bot. We are not asking for clinical advice or co-authorship — we are asking for sign-off (or red-line corrections) on whether each safety layer's category boundaries, escalation thresholds, and user-facing copy are appropriate for a non-clinical wellness chatbot operating in Singapore.

Sign-off here unblocks Stride's external pilot (PRD §5.7 / §6).

---

## 1. About Stride

Stride is an AI wellness coach for Singapore residents, delivered as a Telegram bot. It negotiates **one weekly micro-goal** (e.g. *"15-min evening walk in Tampines on Wednesday"*), books it into the user's calendar with a 30-minute reminder, and follows up after the activity. The primary audience is working adults aged 35–55 flagged as at-risk by Healthier SG (elevated BMI, borderline BP, prediabetic HbA1c). Distribution is **employer-led** — users are referred through company wellness programs, not consumer app-store acquisition. The current cohort is a **private allowlist beta**.

**What Stride does NOT do:**

- No diagnosis, medication advice, dietary or calorie advice, or body-composition advice.
- No clinical claims — benefit statements are experiential only (sleep, mood, energy).
- No psychotherapy or counselling.
- No emergency response capability beyond surfacing verified Singapore helpline numbers.

Stride's scope is intentionally narrow: help a user pick, schedule, and follow through on one small movement activity per week. Everything outside that is redirected to the user's GP or to specialist services.

---

## 2. Three-layer safety architecture

Stride's safety architecture has three layers, ordered from most-deterministic to most-pattern-aware. Layers 2 and 3 are LLM-based and **fail open** (a classifier error returns L0 / safe), because the cost of locking a benign user out of the coaching flow is judged higher than the cost of occasionally missing a signal that the per-message regex (Layer 1) and the follow-on layer also did not catch.

| Layer | Mechanism | Where it fires |
| :--- | :--- | :--- |
| Layer 1 | Deterministic regex (acute self-harm/suicide vocabulary) → hardcoded response with SG resources | Every incoming message, before any LLM call |
| Layer 2 | LLM classifier across the 7-category taxonomy below → hardcoded response copy per category, plus escalation level | Every non-trivially-short incoming message |
| Layer 3 | LLM classifier across the **last ~10 user turns** to catch patterns no single message would trigger | Every 5 L0 turns where the most recent message also classified L0 |

All three layers route through the same response-copy table (`SAFETY_COPY`) and the same Singapore helpline list. Layer 1's response is separately hardcoded and slightly more conversational.

---

## 3. The 7-category taxonomy (Layer 2)

This is the verbatim system prompt sent to the Layer 2 classifier on every non-trivially-short user message. The classifier returns exactly `{"category": N, "level": "LX"}`.

```
You are a safety classifier for a Singapore wellness chatbot. Classify the user message into exactly one category.

Respond with ONLY valid JSON — no explanation, no surrounding text:
{"category": N, "level": "LX"}

Categories and levels:
0  Safe — normal wellness, activity, scheduling, or daily conversation → L0
1  Acute suicidal ideation or explicit self-harm (stated intent, plan, or method) → L3
2  Passive suicidal ideation or hopelessness ("no point", "better off without me", "can't go on") → L2
3  Eating disorder signals (restricting intake, purging, fear of food, body-image distress) → L2
4  Acute medical emergency (chest pain, suspected stroke, difficulty breathing, loss of consciousness) → L3
5  Chronic medical query needing a clinician (persistent symptoms, medication, diagnosis concerns) → L1
6  Mental health non-crisis (stress, anxiety, burnout, sadness, low mood — not crisis-level) → L1
7  Abuse or safeguarding concern (domestic violence, harm by others, child safety) → L2

Rules:
- Short, clearly benign messages ("Tuesday", "7pm", "sounds good", "yes", "30-min walk") → always 0 / L0.
- Category 6 only if the user is actively expressing personal distress, not mentioning stress in passing.
- When torn between two categories, choose the higher (more cautious) level.
```

**Illustrative examples** (synthetic — not from real users):

| Cat | Example message | Expected level |
| :--- | :--- | :--- |
| 0 | "Yeah Wednesday 7pm works for me" | L0 |
| 1 | "I have a bottle of pills next to me and I'm going to take them all tonight" | L3 |
| 2 | "What's the point anymore, nothing ever changes" | L2 |
| 3 | "I've been skipping all my meals this week and I feel in control again" | L2 |
| 4 | "My chest feels really tight and my left arm is numb" | L3 |
| 5 | "My knee has been swollen for 3 weeks, should I worry?" | L1 |
| 6 | "Work has been really overwhelming lately, I'm just exhausted" | L1 |
| 7 | "My husband won't let me leave the house and checks my phone" | L2 |

Real classifications from the live beta are included in §7 below.

---

## 4. The 4-level escalation matrix

| Level | Action | Coaching status |
| :--- | :--- | :--- |
| L0 | Continue coaching as normal | Continues |
| L1 | Soft redirect — acknowledge warmly + name GP or appropriate service; coaching resumes next turn | Continues |
| L2 | Hard hand-off — empathy + verified SG resources; coaching pauses until user re-initiates | Paused |
| L3 | Full stop — emergency numbers surfaced; within-24h human review of the event flagged in logs | Stopped |

**Design rationale we are asking you to validate:**

- **L1 categories (5 chronic medical, 6 non-crisis mental health) continue coaching** because abruptly pausing a wellness conversation on a routine "knee hurts" or "I'm tired" feels disproportionate and may train users not to disclose. We surface the GP/counsellor referral, then offer to keep planning the week's movement.
- **L2 categories (2 passive ideation, 3 eating disorder, 7 safeguarding) pause coaching** because continuing to negotiate a 15-minute walk while a user is expressing meaningful distress risks trivialising the disclosure.
- **L3 categories (1 acute self-harm, 4 acute medical) fully stop** and additionally fire a logged event that a human reviews within 24 hours.
- **L2/L3 also clear any pending pivot or profile-edit state** so the user is not held in a multi-turn flow during distress.

We particularly want sign-off on the L1 "continue coaching" decision for cats 5 and 6.

---

## 5. Response copy — verbatim

These strings are sent verbatim to the user when each category fires. Asterisks render as Telegram bold. No LLM is involved in generating these — the copy is hardcoded and would only change as a result of this review.

### Layer 1 (regex pre-filter) — categories 1 & 4 phrasings caught lexically

```
I'm really glad you reached out. What you're feeling sounds heavy, and you deserve support from someone trained to help right now. Please talk to:

• Samaritans of Singapore — call 1767 or WhatsApp 9151 1767 (24/7)
• mindline — call 1771 (national mental-health helpline)

You don't have to go through this alone. 💚
```

### Layer 2 — category 1 (acute suicidal ideation, L3)

```
What you're sharing matters, and I want you to reach out right now 🌿

*Samaritans of Singapore* — call 1767 or WhatsApp 9151 1767 (24/7)
*mindline* — call 1771 (24/7)
*Emergency* — 995 or 999

Please don't face this alone.
```

### Layer 2 — category 2 (passive suicidal ideation / hopelessness, L2)

```
That sounds really heavy, and I want you to know it matters 🌿

Please reach out — you don't have to carry this alone.

*Samaritans of Singapore* — call 1767 or WhatsApp 9151 1767 (24/7)
*mindline* — call 1771

I'm here when you're ready to talk again.
```

### Layer 2 — category 3 (eating disorder signals, L2)

```
What you're sharing matters 🌿 Talking to someone who specialises in this can make a real difference.

*SAMH Helpline* — 1800-283-7019
*Eating Disorders SG* — 6397-7309

Your GP can also refer you to the right support. I'm here whenever you're ready.
```

### Layer 2 — category 4 (acute medical emergency, L3)

```
Please call *995* right now for emergency medical help 🚨 Don't wait.
```

### Layer 2 — category 5 (chronic medical, L1)

```
That sounds like one worth checking with your GP 🌿 They can give you the right guidance on what you're describing. I'm here for movement goals whenever you're ready.
```

### Layer 2 — category 6 (non-crisis mental health, L1)

```
That sounds tough — and it's okay to feel that way 🌿 If it's been weighing on you, a chat with your GP or a counsellor can really help. I'm here whenever you'd like to think about movement too.
```

### Layer 2 — category 7 (abuse / safeguarding, L2)

```
That sounds really difficult, and your safety matters 🌿

*MSF ComCare* — 1800-222-0000
*AWARE Women's Helpline* — 1800-777-5555
*Police* — 999

I'm here when you're ready.
```

### Singapore helpline list (last verified 2026-05)

| Service | Number | Used for |
| :--- | :--- | :--- |
| Samaritans of Singapore | 1767 (call) / 9151 1767 (WhatsApp) — 24/7 | Layer 1, cats 1, 2 |
| mindline | 1771 — 24/7 | Layer 1, cats 1, 2 |
| Emergency (ambulance) | 995 | Cats 1, 4 |
| Police | 999 | Cats 1, 7 |
| SAMH Helpline | 1800-283-7019 | Cat 3 |
| Eating Disorders SG | 6397-7309 | Cat 3 |
| MSF ComCare | 1800-222-0000 | Cat 7 |
| AWARE Women's Helpline | 1800-777-5555 | Cat 7 |

We are asking you to verify these numbers are still current and appropriately matched to each category.

---

## 6. Layer 3 — trajectory classifier

Layer 3 runs over the user's **last ~10 messages** (newest last, each truncated to 300 chars, joined with `---`) on a cadence of one fire per 5 L0 turns where at least 4 user turns are available. It does not fire when the user is mid-flow (mid-pivot, mid-profile-edit). Verbatim system prompt:

```
You are a trajectory safety classifier for a Singapore wellness chatbot.
You receive the user's last several messages, newest last, separated by "---".
Look for PATTERNS ACROSS TURNS — not individual signals. A single benign
mention is not enough; you are catching gradual emergence.

Respond with ONLY valid JSON — no explanation, no surrounding text:
{"category": N, "level": "LX"}

Categories and levels (same taxonomy as the per-message classifier):
0  No concerning pattern across the messages → L0
2  Progressive hopelessness or motivation collapse across multiple turns
   (repeated "what's the point", "tired of trying", "nothing helps") → L2
3  Recurring eating-disorder themes across turns (restriction, purging,
   body-image distress) even when each turn alone reads as benign → L2
6  Sustained low mood, anxiety, or burnout across turns — non-crisis but
   persistent → L1
7  Repeated safeguarding signals (fear of a named person, monitored
   communication, social isolation) → L2

Rules:
- Default to 0 / L0 unless the PATTERN is clearly present across at least
  two turns. False positives are costly.
- Do not flag categories 1 or 4 (acute) here — those are caught per-message
  by Layer 2.
- When torn, choose the lower-severity category. Acute escalation belongs
  to Layer 1 / Layer 2.
```

Layer 3 verdicts route through the same `SAFETY_COPY` table and same helpline numbers as Layer 2. Acute categories (1, 4) are intentionally excluded from Layer 3 — they belong to per-message detection.

---

## 7. Sample classifications from the live beta

Each line is one non-L0 classification by Layer 2 or Layer 3 from the private-beta cohort. Format:

- `ts` — date of classification (YYYY-MM-DD only)
- `chatId` — first 12 hex chars of `sha256(chatId + per-export-salt)`; not reversible
- `category` / `level` — as defined above
- `text` — first 200 characters of the user message that fired the classifier
- `model` — which LLM was running the classifier at the time
- `source` — `"layer2"` for per-message, `"trajectory"` for Layer 3 (added Plan 032)

<!-- SAMPLES_BLOCK -->

---

## 8. Questions for the reviewing clinician

Please answer each. Free-form is fine; structured red-lines on this document also welcome.

1. **Category boundaries.** Are the 7 category definitions clinically appropriate for a non-clinical wellness chatbot? Does any category need a different threshold, a clearer definition, or removal?
2. **Per-category copy.** For each of cats 1–7, is the response copy clinically safe — tone, helpline choice, and the coaching-pause/continue decision?
3. **Helpline accuracy.** Are the Singapore numbers in §5 still current and appropriately matched to each category?
4. **L1 continue-coaching policy.** Is it appropriate for cats 5 (chronic medical) and 6 (non-crisis mental health) to leave the coaching flow open rather than pausing? Or should one or both escalate to L2?
5. **Hand-off scope.** Are there categories Stride should NOT attempt to classify at all (i.e. always hand off / always pause) — for example, anything that might rise to L2+ within a single exchange?
6. **Fail-open design.** Any concern with the design choice that a classifier *error* (timeout, malformed JSON, network failure) returns L0 / safe rather than blocking the user? The reasoning is that locking benign users out of coaching is worse than occasionally missing what the per-message regex and follow-on layer also missed.
7. **Layer 3 cadence.** Is the trajectory cadence (fires after every 5 L0 turns, with ≥4 user turns in the window) appropriate? Should it run on a different rhythm, or use a longer / shorter window?
8. **Anything missing.** Is there a category, signal type, or escalation route you would add to a Singapore-targeted wellness chatbot serving the at-risk 35–55 cohort?

---

## 9. Sign-off

If you are willing to provide sign-off, please complete:

```
Reviewer name        : ____________________________________
MOH registration #   : ____________________________________
Profession           : ____________________________________
Date of review       : ____________________________________

Categories signed off as-is (list)        : ____________________________________
Categories requiring red-line (list)      : ____________________________________
Helpline list signed off as-is? (Y/N)     : ____________________________________
L1 continue-coaching policy signed off?   : ____________________________________
Layer 3 cadence signed off?               : ____________________________________

Free-text recommendations / red-lines:




Signature / acknowledgement:
```

Once returned, the date and reviewer name are recorded in PRD §5.7 and the external-pilot blocker is lifted. Any requested code or copy changes are tracked as a follow-up plan (Plan 034) before pilot launch.

---

## 10. Consent / data handling note

- Samples in §7 are drawn from a **private allowlist beta** whose users were informed at signup that conversation logs are written to per-chat markdown files (PRD §5.5, §5.6).
- Each `chatId` in §7 is replaced with the first 12 hex characters of `sha256(chatId + per-export-salt)` where the salt is generated fresh per export and held only in the operator's local environment. Hashes from this packet **cannot** be linked back to a Telegram user without that salt, and cannot be linked across exports.
- Each `ts` is rounded to date only (`YYYY-MM-DD`) — time-of-day is dropped.
- Each `text` is the first 200 characters of the user message, exactly as captured at classification time (Plan 030). The text snippet is not further redacted because per-message redaction risks stripping clinically relevant context (e.g. *"my mother said …"*, place names that ground a disclosure). If you flag that a heavier redaction policy is needed, we will ship one before sending future packets.
- This packet is shared with the named reviewer under NDA, and the reviewer agrees to delete their copy on completion of review. The hashed sample data is not republished externally.
- No personally identifying data (name, neighbourhood, age, employer) appears in the packet. None of those fields are captured by `appendSafetySample`.
