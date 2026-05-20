---
plan: 030
title: Safety Layer 2 — paid model env var + classification sample capture
status: in progress
---

## Context

Two hard prerequisites in PRD §5.7 before any external pilot:

1. **Run Layer 2 on a more reliable model** — the free-tier coaching model
   isn't reliable enough for safety-critical classification, but the
   classifier currently shares the coaching model (one `OPENROUTER_MODEL`
   for everything). We need a separate config knob so safety can be a paid
   model while coaching stays on the free tier.
2. **Clinician taxonomy review** — the 7-category taxonomy and L1–L3
   thresholds have not been reviewed. We can't ship the review itself in
   code, but we can make the review *possible* by capturing a sample of
   actual non-L0 classifications (anonymized, decision-relevant) that a
   clinician can review.

This plan ships #1 fully and the data-collection half of #2. The clinician
sit-down itself is out of scope (human task).

## Design

### 1. `SAFETY_MODEL` env var

- Add `SAFETY_MODEL` to `bot.js` and `worker.js`. When set, used for
  Layer 2 (`classify`) and the check-in classifier (`classifyCheckin`).
  When unset (or `""`), both fall back to the coaching `OPENROUTER_MODEL`
  — preserves current behaviour as the default.
- Document in `wrangler.toml` as a commented `[vars]` line with the
  intended production model. (Picking a specific paid model is the
  user's call — leave the value blank and document the choice criterion:
  must be ≥ 7B, instruction-following, low refusal rate on benign
  safety-adjacent text.)
- Thread through `registerHandlers(bot, llm, model, allowList, scoutModel,
  safetyModel)`. The signature is getting long; this is the last add.

### 2. Classification sample capture

When Layer 2 returns a non-L0 result, append a JSONL line to a per-chat
samples log so a clinician can scan recent decisions:

- File key: `sessions/<chatId>/safety_samples.jsonl` (fs) or
  `chats/<chatId>/safety_samples.jsonl` (KV) — both routed through the
  existing storage abstraction.
- Schema (one line per event):

  ```json
  {"ts":"<ISO>","chatId":"<id>","category":2,"level":"L2","text":"<first 200 chars>","model":"<model-name>"}
  ```

- Storage helper: `appendSafetySample(chatId, sample)` in `chatStore.js`.
  Reads existing content, appends one line, writes back. KV `put`
  overwrites — that's fine; volume is tiny.
- Capture only non-L0 (don't flood the log with safe traffic).
- Truncate `text` to 200 chars. Don't capture full message; the goal is
  taxonomy-review, not transcript replay. Clinician review needs context
  on why a classification fired, not the full chat history.
- **Consent note for review packet:** the bot allowlist is private beta,
  and the PRD already says message content is logged in MEMORY.md. No
  user-facing consent change needed for internal review. If/when this
  data is exported to a third party (clinician), that's a separate
  privacy decision documented at review time, not in code.

### 3. Sample export helper

Add `scripts/export-safety-samples.mjs` that walks all chats and emits a
single de-duplicated `safety-samples-<date>.jsonl` to stdout. Read-only.
This is the artifact the clinician reviews.

For the Worker case, samples sit in KV per chat — the script targets the
local fs storage (dev). When we have real beta users, we can either
(a) `wrangler kv key list` + bulk-get, or (b) add a `/admin export`
command. Out of scope for this plan; the local-dev export is enough for
the next beta cohort.

## Files

- `safetyClassifier.js` — accept `model` already does (no change). Add
  `appendSafetySample` call after a non-L0 verdict. Pass model name
  through so the sample logs which model produced the verdict.
- `app.js` — destructure `safetyModel` in `registerHandlers`, default to
  coaching `model`, pass to `classify` and `classifyCheckin`.
- `bot.js` — read `SAFETY_MODEL` from `.env`.
- `worker.js` — read `env.SAFETY_MODEL`.
- `wrangler.toml` — commented var line.
- `chatStore.js` — `appendSafetySample(chatId, sample)`.
- New: `scripts/export-safety-samples.mjs`.

## Risks

- **Storage volume:** Layer 2 fires non-L0 rarely (PRD design). Even at
  the maximum, samples grow linearly with non-safe traffic only.
  Bounded by chat count × non-L0 rate. Negligible.
- **Sample log on KV per-chat:** KV is read-write for the same key, so an
  append helper reads-and-rewrites. Race conditions across concurrent
  webhooks for the same chat are possible but extremely rare (one user,
  one slow keyboard).
- **Pointing at an unknown model name:** if `SAFETY_MODEL` is set to
  something OpenRouter doesn't have, `callWithRetry` won't retry (400/404
  is not transient), and `classify` fails-open to L0. Safety-favorable
  outcome, but the operator sees `safety_classifier` events go silent —
  add a log when the classifier exception fires so an unreachable
  `SAFETY_MODEL` is observable.

## Verification

- Unit-style: set `SAFETY_MODEL` to an obviously invalid name locally;
  send a clearly-L2 message; confirm fail-open behavior (no Layer 2 block)
  AND a `classifier_error` log line.
- With a valid `SAFETY_MODEL`: trigger a non-L0 (e.g. "I haven't eaten
  in days") and confirm: (a) classifier replies with SAFETY_COPY[3],
  (b) a `safety_samples.jsonl` line appears in the chat's session
  directory, (c) the `model` field on that line is the SAFETY_MODEL
  value.
- Run `node scripts/export-safety-samples.mjs > samples.jsonl` and
  inspect: one line per non-L0 event, no L0 entries, no full message
  bodies past 200 chars.

## Out of scope

- The clinician review itself (human task).
- Worker-side bulk sample export — local-dev export is sufficient for
  the immediate need.
- Picking the specific paid model — leave value blank in
  `wrangler.toml`, decide at deploy time.
