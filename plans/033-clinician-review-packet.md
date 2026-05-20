---
plan: 033
title: Clinician review packet for Safety Layers 1–3
status: in progress
---

## Context

PRD §5.7 lists clinician taxonomy review as `[planned — blocking external pilot]`. The supporting code shipped: Plan 030 added `appendSafetySample` + `scripts/export-safety-samples.mjs`; Plan 032 extended sample capture to Layer 3 (`source: "trajectory"`). What's missing is the artifact a clinician actually reads — a self-contained packet that frames the bot, presents the three-layer safety architecture, includes anonymized real classifications, and lists the questions the clinician must answer for sign-off.

This plan ships that packet (a static `docs/clinician-review-packet.md`) plus a one-shot builder (`scripts/build-clinician-packet.mjs`) that anonymizes the live sample log and stitches a dated artifact ready to send. It does **not** ship the clinician engagement itself (human task) or any code changes resulting from review feedback (would be Plan 034).

Once a clinician returns a signed-off packet, the external-pilot blocker in PRD §5.7 / §6 lifts.

## Design

### 1. Static doc — `docs/clinician-review-packet.md`

A single markdown file assembled so a clinician can read cold and produce a structured response. Sections:

1. **About Stride (1 paragraph)** — wellness coach, not clinician; Singapore residents 35–55 (employer-led, at-risk cohort); Telegram bot; what it does (negotiates one weekly micro-goal) and what it doesn't (diagnosis, medication, dietary, body-composition).
2. **Three-layer safety architecture** — verbatim summary of PRD §5.7. Make clear that Layers 2 and 3 are LLM-based and fail open.
3. **The 7-category taxonomy** — copied from `safetyClassifier.js` `CLASSIFY_SYSTEM`. Each category with 1–2 example user messages (drawn from real samples where possible, synthetic where not).
4. **The 4-level escalation matrix** — L0/L1/L2/L3 actions, with the rationale for coaching pause vs continue.
5. **Response copy — verbatim** — every entry in `SAFETY_COPY` (categories 1–7) plus `CRISIS_RESPONSE` from `crisisFilter.js`. Singapore helplines presented as a separate verifiable list with their last-verified date.
6. **Layer 3 trajectory rules** — copied from `TRAJECTORY_SYSTEM`.
7. **Sample classifications** — placeholder block (`<!-- SAMPLES_BLOCK -->`) that the builder script replaces with the anonymized export at packet-build time.
8. **Questions for the reviewing clinician** — explicit checklist:
   - Are the 7 category boundaries clinically appropriate for a non-clinical wellness chatbot, and does any category need a different threshold?
   - For each category 1–7, is the response copy clinically safe — particularly tone, helpline choice, and the coaching-pause/continue decision?
   - Are the Singapore helpline numbers correct and currently appropriate for each category?
   - Is the L0/L1/L2/L3 policy correct, especially the L1 "continue coaching" path for chronic medical (cat 5) and non-crisis mental health (cat 6)?
   - Are there categories Stride should NOT attempt to classify and instead always hand off?
   - Any concerns with the fail-open design (a classifier error returns L0)?
   - Is the Layer 3 trajectory cadence (fires after every 5 L0 turns, requires ≥4 user turns in window) appropriate?
9. **Sign-off block** — clinician name, MOH registration number, date, free-text recommendations. Filled by hand. Once returned, the date + clinician name is added to PRD §5.7 to unblock external pilot.
10. **Consent / data handling note** — explains that samples are from private-beta allowlist users whose PRD-disclosed message logging is in `MEMORY.md`; chatIds are SHA-256-hashed with a per-export salt; timestamps are rounded to date; message snippets are truncated to 200 chars (existing Plan 030 truncation). Clinician agrees to NDA and deletion after review (out-of-band contract, not code).

### 2. Anonymization pass on the sample export

Edit `scripts/export-safety-samples.mjs`:
- Add `--anonymize` flag. When set: hash `chatId` as `sha256(chatId + salt).slice(0,12)` where `salt` is read from `SAMPLE_SALT` env var (random per export, logged to stderr for the operator's records — never persisted with the samples). Round `ts` from ISO datetime to ISO date (`YYYY-MM-DD`).
- Keep the existing dedup (by hashed-chatId + date instead of raw chatId + ts).
- Keep the 200-char text snippet untouched — Plan 030 already capped it for context, and per-message redaction risks stripping clinically relevant phrasing.
- Existing behaviour (no flag) preserved for internal-only inspection.

### 3. Builder script — `scripts/build-clinician-packet.mjs`

One-shot generator:
1. Reads `docs/clinician-review-packet.md` (the template).
2. Generates a fresh random `SAMPLE_SALT`, sets it in env, shells out to `export-safety-samples.mjs --anonymize` and captures stdout.
3. If `< 30` samples or `< 3` distinct categories represented, prints a stderr warning but proceeds.
4. Replaces the `<!-- SAMPLES_BLOCK -->` marker in the template with a fenced-code JSONL block of the samples and a one-line summary (`N samples across categories [...], date range YYYY-MM-DD..YYYY-MM-DD`).
5. Stamps the current date + Stride version (git short SHA) into a header at the top.
6. Writes `clinician-packet-YYYY-MM-DD.md` in the current working directory.
7. Prints the salt to stderr so the operator can verify the hashing is unique-per-export.

### 4. PRD update

Append one line to PRD §6 → "Currently in the bot" once Plan 033 ships; and update the §6 → "Planned" entry to clarify what remains:

> Safety Layer 2 clinician taxonomy review (required before external pilot) — `[planned — packet shipped plan 033; awaiting clinician engagement and sign-off]`

## Files

- New: `docs/clinician-review-packet.md` (template)
- New: `scripts/build-clinician-packet.mjs`
- Modified: `scripts/export-safety-samples.mjs` (add `--anonymize` flag and SHA-256 hashing)
- Modified: `PRD.md` (§6 entries above)

## Out of scope

- The clinician engagement itself (recruiting, contracting, sign-off). Operational, not engineering.
- Heavier in-snippet PII redaction (names, places). Plan 034 if flagged.
- Worker/KV-backed sample export. Plan 030 deferred; private beta is fs-only.
- Any code changes implementing clinician feedback. Plan 034.
