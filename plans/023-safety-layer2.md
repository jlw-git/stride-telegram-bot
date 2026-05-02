---
plan: 023
title: Safety Layer 2 — LLM classifier
status: implementing
---

## Problem

The regex pre-filter (Layer 1 / crisisFilter.js) only catches acute, explicit crisis language. The PRD §5.7 safety taxonomy defines 7 categories across 4 escalation levels. Categories 2–7 — passive ideation, eating disorder signals, chronic medical queries, mental health non-crisis, safeguarding — are invisible to the regex and require an LLM pass.

The PRD marks this a hard prerequisite before any external pilot.

## Design

**Position in pipeline:** after Layer 1 passes, before the main coaching LLM call.

**Classification:** one secondary LLM call. System prompt encodes the 7-category taxonomy and expected JSON output `{"category": N, "level": "LX"}`. `max_tokens: 24` — tiny, fast. Fails open (error → L0) so a classifier outage never silently blocks users.

**Fast path:** messages ≤ 30 chars that contain only word characters, spaces, and common punctuation skip the LLM call entirely. These are day-names, time-picks, one-word affirmatives — always safe.

**Escalation behaviour:**
| Level | Action in this turn | Next turn |
|---|---|---|
| L0 | Nothing — proceed to coaching | Normal |
| L1 | Send soft-redirect copy, return | Coaching resumes normally |
| L2 | Send hard hand-off copy, clear pending state, return | Coaching resumes when user re-initiates |
| L3 | Send emergency copy, clear pending state, log as error (human review flag), return | Same as L2 |

**Clinician review flag:** The taxonomy copy and escalation thresholds are flagged in PRD §5.7 as requiring review by a Singapore-registered clinician before external pilot. This plan implements the technical layer; the review is a separate process gate.

## Response copy by category

| Cat | Level | Channel | Included resources |
|---|---|---|---|
| 5 chronic medical | L1 | Soft | GP referral hint |
| 6 mental health non-crisis | L1 | Soft | GP / counsellor hint |
| 2 passive ideation | L2 | Hard | SOS 1767, mindline 1771 |
| 3 eating disorder | L2 | Hard | SAMH 1800-283-7019, Eating Disorders SG 6397-7309 |
| 7 safeguarding | L2 | Hard | MSF 1800-222-0000, AWARE 1800-777-5555, Police 999 |
| 1 acute ideation | L3 | Full stop | SOS 1767, mindline 1771, Emergency 995/999 |
| 4 medical emergency | L3 | Full stop | Emergency 995 |

## Changes

### safetyClassifier.js (new)
- `classify(text, llm, model)` → `{ category, level }`
- `safetyResponse(category)` → Markdown string or null
- `CLASSIFY_SYSTEM` prompt (internal)

### app.js
- Import `classify`, `safetyResponse` from safetyClassifier
- After Layer 1, before `replyWithChatAction("typing")`: run classifier
- For L1: reply with soft copy, log `safety_l1`, return
- For L2/L3: reply, clear pending_action + pending_pivot, log; L3 also `console.error` for human review flag
