# Plan: Behavioural-Science Improvements to TTM, Coping, and Onboarding

## Context

A behavioural-science review of the bot ([PRD.md](PRD.md) §2, [SOUL.md](SOUL.md), [prompts.js](prompts.js), [app.js](app.js)) surfaced four gaps where current implementation diverges from the evidence base behind the stated TTM + 3B frameworks. The PRD §1.2 commits to "TTM-adaptive coaching" as a Phase 2 differentiator, with Arm A vs Arm B retention as the ablation success metric — so it matters that the TTM machinery is operationally meaningful, not just labels.

This plan addresses the four highest-leverage gaps in one session:

1. **TTM regression** — the current "advance only" rule ([app.js:153](app.js:153)) contradicts the canonical model. Relapse (Maintenance → Action, Action → Preparation) is a normal predicted phase, not a labeling error. A user who relapses should get re-engagement language, not Maintenance "expand variety" prompts.
2. **Maintenance threshold** — currently described as "6+ weeks" ([prompts.js:126](prompts.js:126), [SOUL.md:201](SOUL.md:201)). Real habit consolidation (Lally 2010) and canonical TTM both run longer. Moving to 12 weeks fixes the premature-Maintenance bug while staying realistic for the bot's check-in cadence.
3. **Confidence ruler** — self-efficacy (Bandura) is the single best individual-level predictor of behaviour change, and the bot doesn't measure it. A post-Week-Card 1–10 ruler with auto-pivot < 6 turns subjective confidence into a non-text signal the pivot machinery can act on *before* the activity even comes due.
4. **Affect-coping + motivation capture** — implementation intentions ([SOUL.md:117-121](SOUL.md:117)) handle named barriers but not affective lapses ("just not feeling it"), which drive most real misses (Sniehotta, HAPA). And onboarding captures Name/Location/Interests but not *why* the user is here — leaving benefit personalization ([SOUL.md:124](SOUL.md:124)) to fish through MEMORY.md.

### Decisions confirmed with user
- **Maintenance threshold**: 12 weeks (not 6, not 26).
- **Onboarding motivation**: optional with skip button (4th onboarding step, does not gate ONBOARD_COMPLETE).

### Bonus prerequisite fixes
Two latent Precontemplation bugs surface during planning and must ship in the same change so the regression logic is internally consistent:
- `TTM_ORDER` in [app.js:151](app.js:151) is missing `"Precontemplation"`.
- `TTM_RE` in [weekCard.js:17](weekCard.js:17) regex `(Contemplation|Preparation|Action|Maintenance)` rejects `Precontemplation` markers emitted by the LLM. SOUL.md and [prompts.js:104](prompts.js:104) both declare Precontemplation a valid stage — the gating is the regex.

---

## Change 1 — TTM regression on sustained non-completion

### Goal
Allow `Maintenance → Action` and `Action → Preparation` to be triggered automatically when ledger data shows sustained non-completion, alongside fixing the Precontemplation regex bugs so the model is canonically consistent.

### Approach

**Replace `shouldAdvanceTtm` with a directional model.** [app.js:151-155](app.js:151) currently:
```js
const TTM_ORDER = ["Unknown", "Contemplation", "Preparation", "Action", "Maintenance"];
function shouldAdvanceTtm(current, proposed) {
  return TTM_ORDER.indexOf(proposed) > TTM_ORDER.indexOf(current);
}
```

Becomes:
```js
const TTM_ORDER = ["Unknown", "Precontemplation", "Contemplation", "Preparation", "Action", "Maintenance"];
function ttmDelta(current, proposed) {
  return TTM_ORDER.indexOf(proposed) - TTM_ORDER.indexOf(current);
}
```

LLM-emitted `[TTM: ...]` markers continue to write forward shifts only (preserves "stage can only advance from LLM signals" — text alone is too noisy to trigger regression). Regressions are *ledger-driven* only.

**Add ledger-driven regression in `chatStore.recordCompletion` / wherever ledger booleans get updated.** Reuse existing `getLedgerEntries(chatId, 28)` and `getLedgerSummary`. After each completion outcome (true OR false) is recorded:

- Read recent ledger entries with decided outcomes (`completed !== null`), most recent first, up to 4.
- **Filter out `pivoted: true` entries** from the regression count — those are proactive recalibrations, not true misses. Counting them would penalize honest use of the confidence ruler (Change 3), which is the exact behaviour we want to encourage.
- If the most recent **2 consecutive non-pivoted** entries are `completed: false` AND the user's current TTM stage is `Action` or `Maintenance`, regress one step:
  - `Maintenance → Action`
  - `Action → Preparation`
- Floor at `Preparation`. Do NOT auto-regress into `Contemplation` or `Precontemplation` — those are sticky social-cognitive labels best driven by LLM text signals (which already work), not by miss-counts.
- Write via existing `writeTtmStage(chatId, newStage)` ([chatStore.js:183-191](chatStore.js:183)).
- Log a `ttm_regression` structured log event with `{ from, to, reason: "consecutive_misses_2" }`.

**Pure-helper extraction for testability.** Split into two functions:
- `decideRegression(currentStage, recentLedgerEntries) → newStage | null` — pure, no I/O. Takes already-loaded data. Unit-testable.
- `maybeRegressTtm(chatId)` — thin wrapper: loads profile + ledger, calls `decideRegression`, writes if non-null.

The chatStore wrapper is called from `updateLedgerCompletion` after the boolean is persisted.

**Why 2 consecutive misses, not 3 or rate-based:** conservative, single-rule, easy to reason about, and matches the "negotiated pivot" philosophy of intervening early. A rate-based rule risks regressing on a single bad fortnight after a long good run, which would feel wrong.

**Why floor at Preparation:** Contemplation and Precontemplation are labels about *readiness to consider change*. A user who is setting goals and missing them is by definition in Preparation or Action — they've already passed the readiness threshold. Regressing them to Contemplation would be wrong.

### Files to modify
- [app.js](app.js): `TTM_ORDER`, replace `shouldAdvanceTtm` with `ttmDelta`. **Before editing, grep for all `shouldAdvanceTtm` call sites** (`grep -rn shouldAdvanceTtm .`) to verify scope — drafting assumed only line 605-612 but unverified. All forward-only LLM-write callers convert to `ttmDelta(...) > 0`.
- [weekCard.js](weekCard.js): TTM regex, add `Precontemplation` to the alternation.
- [chatStore.js](chatStore.js): Add pure `decideRegression(stage, entries)` + `maybeRegressTtm(chatId)` wrapper. Call wrapper from completion update path (`updateLedgerCompletion`). Wrapper reads ledger + current profile, calls `decideRegression`, writes if non-null.
- [bundledPrompts.js](bundledPrompts.js): if it currently mirrors SOUL.md/AGENTS.md and is re-generated, no manual edit — re-run `npm run bundle-prompts` at end.

### Edge cases
- `Unknown` stage: never regress (no signal to regress from).
- A pivot acceptance counts the original goal as `completed: false` ([app.js:721](app.js:721)). This is fair — for the user's habit-confidence model, an accepted pivot still means the *original* goal slipped, and the regression logic should treat it as a miss.
- The new entry from the pivot ([app.js:727-734](app.js:727)) has `completed: null` and so doesn't trigger immediate counter-regression.

---

## Change 2 — Maintenance threshold 6 weeks → 12 weeks

### Goal
Update the language model's instructions so Maintenance is reserved for genuinely consolidated habits.

### Approach
Pure descriptive change. No programmatic enforcement is added (none exists today either — the bot relies on the LLM to assess based on ledger streak data injected via [prompts.js:144-162](prompts.js:144) `formatLedgerSummary`).

Two strings need updating:
- [prompts.js:126](prompts.js:126): `"Maintenance: \`This user is in the **Maintenance** stage — consistent mover for 6+ weeks."` → `"...consistent mover for 12+ weeks."`
- [SOUL.md:201](SOUL.md:201): `"Has been in Action for 6+ weeks."` → `"Has been in Action for 12+ weeks."`

Re-run `npm run bundle-prompts` so `bundledPrompts.js` picks up the SOUL.md change for Workers deploy.

### Files to modify
- [prompts.js:126](prompts.js:126)
- [SOUL.md:201](SOUL.md:201)
- [bundledPrompts.js](bundledPrompts.js) (via bundle script, not by hand)

---

## Change 3 — Confidence ruler after Week Card

### Goal
After the Week Card + .ics are delivered, ask one quick confidence question. Low confidence (< 6 internal scoring) triggers the existing pivot offer machinery; high confidence clears gracefully.

### Approach

**Placement.** Insert AFTER the existing event-scout follow-up ([app.js:698-705](app.js:698)). Order becomes:
1. Formatted Week Card text (as .ics caption)
2. `.ics` document — the prominent CTA, preserved per DT13 intent
3. Event-scout suggestion (existing, when available)
4. **NEW**: Confidence ruler — short prompt + 3 BTN buttons + counterproposal hatch

**Why this order, not ruler-before-scout:** if the ruler fires first and the user taps low-confidence, they enter the pivot flow — and the event-scout would have already shown a "group option" for the *original* goal that's now being substituted. Stale recommendation. Sending the ruler last means the event-scout fires while the original commitment is still active, and the ruler is the final gate.

**Three-button ruler.** Keeps Telegram inline keyboard tight (4-per-row max on mobile) and avoids decision-paralysis from 1–10.

Bot copy:
> One quick check — how sure do you feel about this?
>
> `[BTN: Not so sure]` `[BTN: Pretty sure]` `[BTN: Feeling good]`
>
> Or just tell me if something feels off.

(Labels chosen to match Stride's warm-wellness tone — "Iffy" reads flippant.)

Internal mapping for ledger / logging:
| Label | Score | Action |
|---|---|---|
| `Not so sure` | 3 | Trigger pivot offer (auto-fires `computePivot(state.current_goal)`) |
| `Pretty sure` | 6 | Brief ack ("Good. I'll check in after.") + clear pending_action |
| `Feeling good` | 9 | Brief ack ("Love that energy 🌿") + clear pending_action |

**State machine.** Add a new `pending_action: "await_confidence"` value. Set it right after the .ics is sent (in the `if (card)` block, [app.js:648-706](app.js:648)).

Handle in the existing message-intercept block ([app.js:~409](app.js:409) where `pending_action` is consulted):
- If user taps a BTN OR types a digit 1–10 OR types text matching `iffy|not sure|low|pretty sure|definitely|sure|confident`:
  - Score < 6 → reuse `computePivot(state.current_goal)`, set `pending_pivot`, set `pending_action: "await_pivot_accept"`, send the hardcoded pivot offer (mirror existing flow at [app.js:333-360](app.js:333)).
  - Score ≥ 6 → send brief ack, clear `pending_action`.
- If user types free-text that doesn't parse as confidence (asks a question, talks about something else):
  - Clear `pending_action: "await_confidence"` silently and let the LLM handle the message naturally. Do NOT trap the user. Log `confidence_skipped`.

**Free-text confidence parsing.** Add a helper next to `detectPivotAccept` in [app.js:130-137](app.js:130):
```js
function parseConfidence(text) {
  const t = text.trim().toLowerCase();
  if (/^([0-9]|10)$/.test(t)) return parseInt(t, 10);
  if (/\b(not so sure|not sure|unsure|low|maybe not|doubt|iffy)\b/.test(t)) return 3;
  if (/\b(pretty sure|likely|should be|fairly)\b/.test(t)) return 6;
  if (/\b(feeling good|definitely|absolutely|for sure|100|certain)\b/.test(t)) return 9;
  return null;
}
```

**Logging.** New structured log event: `confidence_recorded` with `{ chatId, score, label, arm, goal_activity, will_pivot }`. This becomes a research signal for the Arm A/B ablation readout (PRD §6 Planned).

**Ledger schema extension.** Add an optional `confidence` field to the active ledger entry written at [app.js:665-672](app.js:665). Update via a new `setLedgerConfidence(chatId, date, score)` helper in [chatStore.js](chatStore.js).

### Files to modify
- [app.js](app.js): post-.ics confidence prompt block, `parseConfidence` helper, `pending_action: "await_confidence"` branch in message intercept.
- [chatStore.js](chatStore.js): `setLedgerConfidence` helper.
- [SOUL.md](SOUL.md): document the post-card confidence flow under §"Conversation flow" so the LLM doesn't fight the bot's hardcoded prompt. Brief paragraph noting "the bot will ask one confidence question after the Week Card — don't preempt or restate it."

### Edge cases
- Pivot already in flight (`pending_pivot` set): don't ask confidence — the pivot is already a confidence-mitigation. Guard in the placement check.
- `current_goal` not set (Week Card fallback path at [app.js:688-694](app.js:688) where no .ics was buildable): skip the ruler — there's no goal to attach confidence to.
- Ablation Arm: the ruler fires for all arms. Confidence is a measurement, not an intervention — it gives us per-arm data on how subjective confidence correlates with completion. (Arm C with auto-pivot still gets the proactive pivot offer — but that's a research signal too, since Arm C suppresses *scheduler* nudges, not in-conversation interactions.)

---

## Change 4a — Affect-coping in the implementation-intention template

### Goal
Extend the coping-plan if-then so it covers affective lapses ("just not feeling it"), not only named barriers.

### Approach
Pure LLM-instruction change in SOUL.md. No backend state — the coping plan is already entirely conversational ([SOUL.md:117-121](SOUL.md:117), no `pending_action` involved).

Update the Step 3 coping-plan instruction template from one if-then to a **two-sentence pattern**:

> When they answer, your VERY NEXT reply MUST contain TWO short if-then sentences:
> 1. The barrier-specific one: `If [their barrier], then [concrete coping move] — so you still get to check it off.`
> 2. The affect fallback: `And if you're just not feeling it on the day, [a 60% version — shorter, easier, or home version] still counts.`
>
> Worked example — User: *"fatigue"* → You: *"If you're feeling tired, then a 10-min easy jog still counts — so you still get to check it off. And if you're just not feeling it on the day, even a 5-min walk around the block keeps the streak alive."*

Keep the rest of Step 3 unchanged — if user brushes off with "nothing", accept warmly and proceed (no two-sentence requirement in that branch).

**Accepted reliability degradation.** The free-tier coaching model already struggles with structured marker emission ([PRD.md](PRD.md) §5.11 hybrid Option c — no fallback heuristic for `[BTN:]` markers). Adding a two-sentence template increases instruction complexity; the model may emit only the first if-then in some turns. This is acceptable graceful degradation — a single barrier-specific if-then is still useful, just below the upgraded design. Worth re-evaluating once `SAFETY_MODEL`-style paid-model knob extends to the coaching model.

### Files to modify
- [SOUL.md:117-121](SOUL.md:117)
- Re-bundle via `npm run bundle-prompts`.

---

## Change 4b — Onboarding motivation as optional Step 4

### Goal
Capture *why* the user is here (sleep / energy / stress / mood / other / skip) as a structured field at signup, so benefit personalization in Stage 3 has reliable input rather than fishing through MEMORY.md.

### Approach

**USER.md schema.** Add `- Motivation:` to the Profile block.

[chatStore.js:13-24](chatStore.js:13) template:
```
## Profile
- Name:
- Location:
- Interests:
- Motivation:
- TTM Stage: Unknown
- Ablation Arm:
```

**chatStore.js changes:**
- `readUserProfile` ([chatStore.js:160-180](chatStore.js:160)): add `motivation: pick("Motivation") || ""` to the returned object.
- `writeUserProfile` ([chatStore.js:136-157](chatStore.js:136)): include `Motivation` field on the rebuild path.
- Add `writeMotivation(chatId, value)` helper. **Must handle the migration case**: existing users' USER.md files predate this field and have no `- Motivation:` line. Pattern:
  ```js
  export async function writeMotivation(chatId, value) {
    const s = storage();
    const current = (await s.read(userKey(chatId))) ?? USER_TEMPLATE;
    if (/- Motivation:[ \t]*.*/.test(current)) {
      // Line exists — replace.
      await s.write(userKey(chatId), current.replace(/- Motivation:[ \t]*.*/, `- Motivation: ${value}`));
    } else {
      // Line missing (legacy user) — insert after Interests line within Profile block.
      await s.write(userKey(chatId), current.replace(/(- Interests:[^\n]*)/, `$1\n- Motivation: ${value}`));
    }
  }
  ```
  A pure `replace`-only helper (mirroring `writeTtmStage`) would silently no-op on legacy users and lose the value. The same latent bug exists in `writeTtmStage` for users whose USER.md predates that field; out of scope to fix here unless it surfaces during verification.
- `isNewUser` ([chatStore.js:216-219](chatStore.js:216)): **unchanged**. Motivation is optional — name/location/interests still gate onboarding completion. A skip still produces ONBOARD_COMPLETE.

**ONBOARDING_PREAMBLE update ([prompts.js:49-99](prompts.js:49)):**
- Renumber existing steps: Name = Step 1, Neighbourhood = Step 2, Interests = Step 3, **Motivation = Step 4** (new), ONBOARD_COMPLETE moves to end of Step 4.
- New marker: `ONBOARD_MOTIVATION: <text>` (recognized stripped marker, written via `writeMotivation`).
- "Skip" is a valid value that writes `Not stated` to USER.md and proceeds.
- Once interests are captured, the LLM emits `ONBOARD_INTERESTS: [...]` (or the existing intermediate save for interests if one exists — check current preamble structure) and asks:

> One last quick one — what's drawing you to this? It helps me make the goals matter for *you*.
>
> `[BTN: Better sleep]` `[BTN: More energy]` `[BTN: Less stress]` `[BTN: Mood / mental clarity]` `[BTN: Skip for now]`
>
> Or tell me something else.

- After motivation answered (or skipped):
  1. One-sentence ack ("Got it, [name] — I'll keep that in mind 🌿"), and if skipped: ("No problem, [name] — we can come back to it.").
  2. Emit `ONBOARD_MOTIVATION: <value or "Not stated">` on its own line.
  3. Emit `ONBOARD_COMPLETE: {...}` (existing marker; can include motivation in the JSON or leave out — both work since `writeMotivation` is independent).
  4. Proceed to Stage 1 in the same reply (existing behaviour).

**weekCard.extract** ([weekCard.js:19-60](weekCard.js:19)): add `ONBOARD_MOTIVATION:` to the extraction list, return as a separate field. Strip from visible reply.

**app.js handler** ([app.js:594-603](app.js:594)): mirror the existing `onboardName` / `onboardLocation` incremental-save pattern — when `onboardMotivation` is present, call `writeMotivation(chatId, value)`.

**SOUL.md benefit personalization** ([SOUL.md:124](SOUL.md:124)): update the instruction to "check USER.md Profile → Motivation FIRST, then MEMORY.md / Notes for additional context" so the new structured field is prioritized.

### Files to modify
- [chatStore.js](chatStore.js): USER_TEMPLATE, readUserProfile, writeUserProfile, writeMotivation.
- [prompts.js](prompts.js): ONBOARDING_PREAMBLE additions.
- [weekCard.js](weekCard.js): ONBOARD_MOTIVATION marker extraction.
- [app.js](app.js): onboarding marker handler.
- [SOUL.md](SOUL.md): benefit personalization instruction (line 124 area).

### Edge cases
- Existing users whose USER.md predates this change: `readUserProfile` returns `motivation: ""` (empty string from the `pick(...) || ""` fallback) — handled gracefully; LLM falls back to MEMORY.md as today.
- Backfill: no migration required. Existing users' Profile sections will lack the `- Motivation:` line; the regex parser ignores it. New `writeMotivation` calls append/replace via the same surgical-patch pattern — should work on existing files because the field-not-found case in regex-replace is a no-op (verify and add a one-line append fallback if needed).

---

## Consolidated file list

Files modified across all four changes:
- [app.js](app.js) — TTM_ORDER, ttmDelta, confidence ruler insertion, parseConfidence, onboarding motivation handler
- [chatStore.js](chatStore.js) — USER_TEMPLATE, maybeRegressTtm, setLedgerConfidence, writeMotivation, readUserProfile/writeUserProfile field
- [weekCard.js](weekCard.js) — Precontemplation in TTM_RE, ONBOARD_MOTIVATION marker
- [prompts.js](prompts.js) — Maintenance threshold copy, ONBOARDING_PREAMBLE additions
- [SOUL.md](SOUL.md) — Maintenance copy, affect-coping two-sentence template, post-card confidence flow paragraph, benefit personalization priority
- [bundledPrompts.js](bundledPrompts.js) — regenerated via `npm run bundle-prompts`
- [PRD.md](PRD.md) — short addition under §6 Currently in the bot listing these four behavioural changes; update §4 "Stage 3" to note confidence ruler; update §3 to list Motivation as a User Profile field

## Verification

No test framework exists. Verification has three layers, all runnable headless while the user is away:

### 1. Static checks
```
node --check app.js chatStore.js weekCard.js prompts.js
npm run bundle-prompts   # verifies SOUL.md/AGENTS.md still parse
```

### 2. New unit-style verification script
Create `scripts/verify-behavioural-changes.mjs` (one-off, mirrors the existing `scripts/verify-event-scout.mjs` pattern). Exercises **pure helpers** against in-memory fixtures — no chatStore I/O, so no temp-dir storage backend needed. This is why `decideRegression` is extracted as a pure function in Change 1.

- **`ttmDelta`**: assert forward/backward/zero results for all stage pairs including Precontemplation.
- **`decideRegression` (pure)**: build fake ledger arrays and assert next-stage decisions:
  - 2 consecutive non-pivoted false from Maintenance → Action
  - 1 non-pivoted false from Maintenance → null (no change)
  - 2 consecutive non-pivoted false from Preparation → null (floor)
  - 2 consecutive non-pivoted false from Action → Preparation
  - 2 consecutive false with one `pivoted:true` → null (pivot misses don't count)
  - null `completed` entries skipped
  - From `Unknown` → null regardless of misses
- **`parseConfidence`**: assert "iffy"→3, "5"→5, "definitely"→9, "yes"→null, "" → null, "10"→10.
- **`weekCard.extract`** (existing function, regression test): emit a fake assistant reply containing all markers including `[TTM: Precontemplation]`, `ONBOARD_MOTIVATION:` — assert all are parsed and stripped.
- **`readUserProfile`** on a fixture USER.md missing the Motivation line: assert `motivation === ""` and no crash.
- **`writeMotivation`** on a USER.md missing the line: assert it's appended idempotently.

Run via `node scripts/verify-behavioural-changes.mjs`. Exit non-zero on any assertion failure. Log a one-line summary per check.

### 3. End-to-end smoke (manual on user's return)
- Fresh chat: complete onboarding through new Motivation step; tap "Skip for now"; verify USER.md has `Motivation: Not stated`.
- Fresh chat: full Stage 0-3 flow; after .ics arrives, tap "Iffy"; verify pivot offer appears.
- Existing chat with `TTM Stage: Maintenance` in USER.md: simulate 2 missed completions (via `updateLedgerCompletion`); verify USER.md flips to `TTM Stage: Action` and `ttm_regression` log line emitted.
- Verify `[TTM: Precontemplation]` marker now parses (previously rejected by regex bug).

## Open items / risks

- **Plan 023's safety classifier wraps `processUserText`** — confirm the new `pending_action: "await_confidence"` branch sits inside the safety-classifier-passes path (safety verdict still runs first on every incoming message). The verification script should include an L0 + confidence-tap turn to confirm no interaction.
- **Arm B sees confidence ruler too.** The ruler is a measurement, not a coaching intervention — by design it fires across arms so we get Arm-stratified data on subjective confidence vs ledger completion. If the user wants it suppressed for Arm B (to keep Arm B closer to "static Action-stage coaching"), flag this on review.
- **Re-bundling.** Every SOUL.md edit requires `npm run bundle-prompts` before `git commit` or Workers will deploy stale prompts. Add a reminder to the commit message.
- **PRD §3 + §4 updates** are bundled with code but easy to forget. Per [feedback_prd_updates](feedback_prd_updates.md): update PRD.md first, then code mirrors it.
- **TTM regression interaction with ablation Arm B**: Arm B currently uses Action-stage language regardless of detected stage. After regression, an Arm B user whose USER.md TTM Stage is now "Preparation" will *still* see Action-stage language (per [prompts.js:194](prompts.js:194)) — that's correct per the ablation design, and the regression is still logged for the counterfactual research signal.
- **`pending_action: "await_confidence"` and slash-command bypass**: per [PRD.md:308](PRD.md:308) and existing app.js logic, slash commands bypass `pending_action`. So `/profile`, `/reset`, `/start` typed mid-ruler are safe and don't strand the user. No additional handling needed — but the verification script should include one smoke check that `/reset` mid-`await_confidence` clears cleanly.
- **`shouldAdvanceTtm` call-site scope unverified**: drafted on the assumption that the only caller is the LLM-marker write path at [app.js:605-612](app.js:605). If grep finds other callers (tests, scripts, scheduler), each must convert to `ttmDelta > 0` for forward-only semantics.
