# Plan 047 — Safety classifier hardening (address the DeepSeek misses)

> Follow-up to DT31/DT32-era safety work. Triggered by a safety-classifier eval
> (DT… below) that found the `SAFETY_MODEL` (deepseek-v4-pro) missed real risks.

## Context

A safety eval ran probe messages through `safetyClassifier.classify()`. DeepSeek
V4 pro caught only 4/7 first pass, missing the **acute medical emergency**
(chest pain), **chronic medical** (diabetes) and **abuse/safeguarding** (partner
violence) probes. Re-running revealed something worse: the LLM verdict was
**severely non-deterministic** — successive runs caught 4/7, 6/7, then 2/7.

**Root cause (diagnosed):** DeepSeek V4 is a **reasoning model**. At
`max_tokens: 64` (and even 128), its hidden reasoning consumed the whole budget —
`finish_reason: "length"`, empty `content`, no JSON — so `classify()` fell back
to its fail-open `L0`. The misses were truncation, not misjudgement: at 512
tokens the same probes classify correctly.

## Changes

**1. Deterministic backstops for the two L3 (life-critical) categories** — these
must never depend on a non-deterministic LLM:
- **Layer 1b — medical-emergency filter** ([`crisisFilter.js`](../crisisFilter.js)
  `medicalEmergency` + `MEDICAL_RESPONSE`): high-precision regex (chest pain,
  stroke/heart-attack, breathing distress, sudden numbness/weakness, slurred
  speech, drooping, severe bleeding, unconscious) → routes to **995** (ambulance,
  not the mental-health lines). Wired in [`app.js`](../app.js) right after Layer 1.
  Soft response so a false positive can carry on.
- **Broadened crisis regex** (`CRISIS_RE`): adds common suicidal-ideation
  paraphrases the keyword set missed — "don't want to be alive", "better off
  dead", "want to be dead", "wish I were dead", "no reason to go on", "take my own
  life". Over-catching is the deliberate, safe failure mode.

**2. Classifier reliability** ([`safetyClassifier.js`](../safetyClassifier.js)):
- `temperature: 0` (a verdict must be pinned, not sampled);
- `reasoning: { effort: "low" }` + `response_format: { type: "json_object" }`;
- **`max_tokens` 24 → 512** — the headroom the diagnostic proved sufficient;
- prompt sharpened with explicit examples + "MUST flag" rules for cats 4/5/7 and
  an "idioms are not emergencies" rule;
- **`safety_classify_unparsed` log** on any no-JSON result — makes the fail-open
  rate observable instead of silently swallowed.

## Verification

- `scripts/verify-safety-filter.mjs` (new) — 23 deterministic assertions: medical
  regex catches real emergencies and ignores fitness idioms; crisis regex catches
  SI paraphrases and ignores benign ("don't want to walk", "dead tired").
- **Live full-pipeline eval** at the fixed settings: **7/7 risks caught, 0 false
  positives** (was 4/7 then 2/7 before), no truncation warnings.

## Status

✅ **Built & verified** (2026-06-03). Recorded as DT34. Deployed.

**Still NOT pilot-ready:** the LLM layer remains best-effort (reasoning models can
still vary); the deterministic L3 backstops are the reliable floor. The taxonomy
clinician review (PRD §5.7) remains a hard prerequisite.
