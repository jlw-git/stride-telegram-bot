# Plan 024 — Behavioral Design Improvements (3B + TTM)

**Status:** Shipped  
**Date:** 2026-05-03  
**Files changed:** `SOUL.md`, `prompts.js`

## Context

Following a behavioral design review using the 3B framework and Stages of Change (TTM), seven gaps were identified in the conversation flow. All seven are addressed here via prompt engineering — no code changes required.

## Changes

### 1. Reward memory capture (return opener)
**Where:** SOUL.md — Adaptive opening  
**What:** For users with a completion in the last 7 days, open with a reward memory question before presenting options: *"How did [activity] feel? Did it feel good?"*  
**Why:** Habit loop closure (Duhigg). Capturing the experiential reward immediately before goal-setting primes motivation and builds cue-routine-reward associations.

### 2. Barrier anticipation (adaptive opening)
**Where:** SOUL.md — Adaptive opening (non-completion rule)  
**What:** If the same activity type has not been completed across 2+ consecutive goals, quietly vary the offering — suggest a different type.  
**Why:** Repeated exposure to the same activity that keeps not happening signals a real barrier (interest, logistics, access). Varying the type surfaces the barrier indirectly without naming it.

### 3. Capacity calibration (Step 0)
**Where:** SOUL.md — Conversation flow, new Step 0  
**What:** One brief capacity question before options: *"How's your week looking — pretty packed, or a bit more room than usual?"* with BTN shortcuts.  
**Why:** Right-sizing options to stated capacity (Bandura self-efficacy). A busy-week user offered an ambitious option will disengage; a lighter-week user offered only minimal options leaves motivation on the table.  
**Exceptions:** Skip during onboarding; skip if reward memory question was just asked.

### 4. Coping planning / implementation intentions (Step 3)
**Where:** SOUL.md — Conversation flow, Step 3 (fourth sub-step after location)  
**What:** After location confirmed: *"One thing — what might get in the way of [activity] on [day]?"* → if-then response: *"If [barrier], then [coping move]."*  
**Why:** Gollwitzer (1999) implementation intentions. Explicitly planning for obstacles doubles follow-through vs. intention alone. One exchange only; dismiss gracefully if user says "nothing".

### 5. Personalized benefit vivification (Step 4)
**Where:** SOUL.md — Conversation flow, Step 4 Week Card benefit field  
**What:** Instruct model to check MEMORY.md / USER.md Notes for the user's expressed motivation (sleep, stress, energy) and use it to personalize the `benefit` sentence in the Week Card JSON.  
**Why:** Benefit relevance is highest when it maps to the user's own stated concern (Rogers Protection Motivation Theory). Generic "good for you" copy is weaker than "should help with your sleep this week."

### 6. Identity-reinforcing completion language
**Where:** SOUL.md — new "Activity completion language" section  
**What:** When user reports completion, lead with identity language ("Someone who shows up for themselves — that's you 🌿") instead of action praise ("Great job!"). Connect to stated motivation when available.  
**Why:** Identity-based habit formation (James Clear, Atomic Habits). "I am the kind of person who exercises" is more durable than behavioral praise. Shifts self-concept, not just confidence.

### 7. Precontemplation TTM stage
**Where:** SOUL.md — TTM Stage Detection + `prompts.js` TTM_LANGUAGE  
**What:** Added Precontemplation as a detectable stage. At this stage: do NOT present options; open with one motivational-interviewing question ("What would make moving feel more do-able for you?"). Move to options only after the user shows openness.  
**Why:** Presenting options to a pre-contemplator is the classic MI error — it triggers reactance and dropout. The win at this stage is curiosity, not commitment (Miller & Rollnick).

## Non-changes
- No `app.js` changes.
- No new files (other than this plan).
- All changes are prompt/SOUL.md only — zero runtime risk.
