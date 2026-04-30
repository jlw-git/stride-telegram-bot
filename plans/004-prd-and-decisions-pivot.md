# Plan 004 — PRD/DECISIONS pivot to the bot repo

**Date:** 2026-05-01
**Status:** Implemented

## Goal

Move the canonical Stride PRD and DECISIONS log from `../stride-prototype/` (the paused web prototype) into this repo (the active Telegram bot), and freeze the web-app copies as reference-only.

Three changes wired together:

1. **New `PRD.md` in this repo,** adapted from `../stride-prototype/PRD.md` v7.2. Sprint changelog stripped per user request — that history belongs to the web app.
2. **New `DECISIONS.md` in this repo,** carrying over the still-relevant decisions (D3, D4, D5, D6, D7, D11, D13, D19, D22, D23, D24, D32, D36, D37, D40) re-edited for the bot context, plus DT1+ for bot-specific decisions captured retroactively (OpenRouter swap, 4-file prompt assembly, per-chat folders, lazy rollover, read-time truncation, crisis filter port, this very pivot).
3. **Frozen banners** on `../stride-prototype/PRD.md` and `../stride-prototype/DECISIONS.md` pointing back here. AGENTS.md / SOUL.md / README.md / memory `feedback_prd_updates.md` all updated to reflect the new direction.

## Decisions

### Why now

The web prototype shipped 7 sprints and validated the core experience (3-stage flow, Week Card, .ics, D40 safety). It became too much of a single-page app to keep evolving cleanly. The Telegram bot is the active product going forward; the web app is paused. Once that pivot is real, "PRD lives in `../stride-prototype/`" stops being correct — single source of truth should live where development is happening. See DECISIONS DT1 and DT8.

### What was carried, what was dropped

**Carried (with re-edited prose for bot context):** D3, D4, D5, D6, D7, D11, D13, D19, D22→D23, D24, D32, D36 (subsumed by D40), D37 (re-cast as Telegram inline keyboards), D40.

**Dropped (web-only, captured in PRD.md §6 "Frozen"):**

- D1 (single-file architecture)
- D2 (HTML demo mode in its specific form — concept may return as bot demo mode but the implementation is different)
- D8 (Mark-as-Done timing — superseded by D19)
- D9 / D15 (history panel UX — Telegram chat is the history)
- D12 (sql.js storage)
- D14 / D17 / D26 / D27 / D28 / D29 / D30 (Cloudflare Worker, KV, cron, single-domain deployment)
- D16 / D20 / D21 (rewards ledger + UI + points)
- D18 (demo-mode email-preview decision)
- D25 (server-gated demo mode)
- D31 (post-card email prompt — tied to the email automation pipeline that didn't port)
- D33 (in-app feedback button)
- D34 / D38 (analytics instrumentation + admin dashboard)
- D35 (visual design system — no UI in the bot)
- D39 (post-card email-capture bug fix — same email pipeline)

**Sprint changelog (PRD §7) stripped entirely** at user request. That history is preserved in `../stride-prototype/PRD.md` (frozen).

### Numbering

DT1+ for bot-specific decisions. Re-using `D{n}` numbers for carried-over decisions preserves the lineage — anyone reading "D40" in a comment finds the same decision in either repo. The current carried-over set ends at D40; new bot decisions start fresh at DT1 to make the boundary obvious.

### Ownership flip

The user's `feedback_prd_updates.md` memory previously said "update `../stride-prototype/PRD.md` first." That rule was right when the bot was a port. After this pivot, the rule inverts: PRD lives here. The memory is updated in the same pass so future sessions don't go to the wrong place.

## Files changed

**New:**

- `PRD.md` — adapted from web app v7.2, sprint changelog stripped, web-only sections moved to "Frozen" roadmap.
- `DECISIONS.md` — carried decisions + DT1–DT8.
- This plan.

**Updated (banners + pointer flips):**

- `../stride-prototype/PRD.md` — FROZEN banner at top, version line marked frozen.
- `../stride-prototype/DECISIONS.md` — FROZEN banner at top.
- `AGENTS.md` — "Sync with the Web App" section replaced by "Source of Truth" pointing at local PRD.md / DECISIONS.md.
- `AGENTS.md` — crisis pre-filter note no longer says "keep in sync with PRD §5.10"; says PRD §5.6 / DECISIONS DT7 instead.
- `SOUL.md` — preamble explains it's the canonical personality file with a pointer to PRD.md. New "Framework: 3B" section above Conversation flow.
- `README.md` — "Source of truth" rewritten; web-prototype now described as frozen reference.

**Memory:**

- `feedback_prd_updates.md` (in `~/.claude/.../memory/`) — rewritten to reflect the inverted direction. PRD.md updates land in this repo first.
- `project_origin.md` — updated to describe the pivot, list carried D-numbers and new DT-numbers, and point at `../stride-prototype` as frozen lineage.
- `MEMORY.md` index entry adjusted.

## Out of scope (later)

- **HPB/OnePA event suggestion** (PRD §6 Roadmap) — concept ported via D5/D6, but the implementation requires OpenRouter tool-use mapping, which is harder than the Anthropic-direct version.
- **Adaptive tone via activity history** (D11 ported as concept) — needs an activity ledger first.
- **Conversational completion** (D19 ported as concept) — needs the bot to remember "this user had a goal scheduled for date X" so it can ask "did you do it?" on return. Likely implemented via a Notes line in `USER.md`.
- **Inline keyboard quick-replies** (D37 re-cast) — needs the bot to detect bounded questions in the model's output (likely via markers like `[CHOICES: a | b | c]`).
- **Demo mode** — useful while the free-tier model is flaky; not done yet.

## Test plan

Doc-only change — no code paths affected. Verification:

1. Open `PRD.md` and confirm: §1 (executive summary, problem, goals, audience, metrics), §2 (design principles, no §2.1 visual system), §3 (user profile), §4 (3-stage flow, references D-numbers), §5 (technical requirements adapted to bot stack), §6 (roadmap with frozen items), no §7 (sprint log).
2. Open `DECISIONS.md` and confirm: carried D-numbers each have **Context / Decision / Why this lives on / In the bot** subsections; DT1–DT8 are present and reference the correct plan numbers (002, 003, 004).
3. Open `../stride-prototype/PRD.md` and `../stride-prototype/DECISIONS.md` — both should show the FROZEN banner above the original H1.
4. `grep -rn "stride-prototype/PRD.md\|stride-prototype/DECISIONS.md" .` in this repo should return only references that frame the web prototype as frozen reference, never as source of truth. (Allowed: the new PRD §6 "Frozen" list, DECISIONS DT1/DT8 lineage notes, AGENTS.md heritage paragraph.)
5. Memory file `feedback_prd_updates.md` reads as the inverted rule, not the old one.
