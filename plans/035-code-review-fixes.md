# Plan 035: Code-review fixes — safety fallthrough, ledger durability, per-chat race

## Context

A senior-engineer review of the codebase (post-Plan 034) surfaced three real bugs in the user-message pipeline. All three are latent today — none has been observed in production — but each is in a load-bearing path (safety, ledger, profile state) where silent failure is unacceptable. This plan fixes all three in one change.

The bugs, in severity order:

1. **Safety classifier silent fallthrough** — [app.js:491-510](app.js:491). The non-L0 safety block is gated by `if (copy) { ... }`. `safetyResponse()` ([safetyClassifier.js:117-119](safetyClassifier.js:117)) returns `null` whenever `category` is missing from `SAFETY_COPY`. In that case every safety side-effect is skipped — no reply, no `appendSafetySample`, no `clearPendingPivot`, no L3 `console.error`, no `log("safety_classifier", ...)` — and the user's message falls through to the coaching LLM. Today categories 1–7 all have copy entries so the hole is latent, but the structure invites future drift: any new classifier category, or a return value the validator doesn't reject, becomes a silent escape. Fail-closed is the right default for safety code.

2. **Inconsistent JSON.parse on ledger writes** — [chatStore.js:250](chatStore.js:250), [chatStore.js:264](chatStore.js:264), [chatStore.js:337](chatStore.js:337). `appendLedgerEntry`, `updateLedgerCompletion`, and `setLedgerConfidence` all bare-parse `ledger.json`. Sibling *readers* — `getLedgerEntries` ([chatStore.js:352-358](chatStore.js:352)) and `getLedgerSummary` ([chatStore.js:367-368](chatStore.js:367)) — already wrap parses in try/catch with safe fallbacks. The asymmetry means a corrupted ledger.json silently degrades reads but throws on writes. The throw is caught by `bot.catch` ([app.js:1059](app.js:1059)), so the process survives, but the user gets no reply and any state mutations earlier in `processUserText` (TTM updates, profile writes, `appendExchange`) stay committed — split-brain.

3. **Read-then-write race on profile state** — [app.js:651-668](app.js:651). TTM stage update (652-657) and onboarding merge (662-668) both re-read `readUserProfile`, then write back with no compare-and-swap. Two near-simultaneous turns for the same `chatId` (e.g. button tap + typed reply) can race: both pass `ttmDelta > 0`, the later write clobbers the earlier. `processUserText` is invoked from two handlers — message ([app.js:1040](app.js:1040)) and `pick:*` callback ([app.js:1056](app.js:1056)) — so the surface is real. There is no per-chat serialisation today.

### Non-goals
- No new behaviour. This plan only hardens existing flows.
- No PRD/SOUL changes — these are implementation bugs, not design changes.
- No refactor of safety taxonomy or ledger schema.

---

## Change 1 — Safety classifier: fail closed

### Goal
Every non-L0 classifier verdict produces (a) a user-facing reply, (b) a structured log line, (c) a safety-sample row, and (d) clears `pending_action` / `pending_pivot` for L2/L3 — regardless of whether `SAFETY_COPY` has an entry for the category.

### Approach

**Restructure the block at [app.js:491-510](app.js:491)** so the side-effects happen unconditionally for `level !== "L0"`, and the only thing gated on copy lookup is *which* message body is sent.

Sketch:

```js
if (level !== "L0") {
  const mapped = safetyResponse(category);
  const copy = mapped ?? SAFETY_FALLBACK_COPY;
  if (mapped === null) {
    console.error(JSON.stringify({ event: "safety_copy_missing", ts: new Date().toISOString(), chatId, category, level }));
  }
  await ctx.reply(copy, { parse_mode: "Markdown" });
  await appendExchange(chatId, userText, `[SAFETY_L${level.slice(1)}_CAT${category}]\n${copy}`);
  if (level === "L2" || level === "L3") {
    await clearPendingAction(chatId);
    await clearPendingPivot(chatId);
  }
  if (level === "L3") {
    console.error(JSON.stringify({ event: "safety_l3_review_required", ts: new Date().toISOString(), chatId, category }));
  }
  log("safety_classifier", { chatId, category, level, arm });
  await appendSafetySample(chatId, { /* unchanged */ });
  return;
}
```

The fallback copy points to Samaritans/mindline regardless of level. For an L1 category with missing copy this over-escalates the UX (user expecting a soft GP nudge gets crisis-line text), which is the deliberate tradeoff: fail-closed prefers over-escalation to under-escalation, and the `safety_copy_missing` event surfaces the drift for repair.

**Define `SAFETY_FALLBACK_COPY`** in [safetyClassifier.js](safetyClassifier.js) — a deliberately conservative message that always points to Samaritans (1767) and mindline (1771) without category-specific phrasing. Export it alongside `safetyResponse`. Document inline that this is a fail-closed safety net, not a designed user experience.

Rationale: returning `null` from `safetyResponse` is a programming bug (category mismatch with copy map). The runtime must still produce a safe outcome AND emit a `safety_copy_missing` event so the gap is visible in Cloudflare Logs.

### Files
- `safetyClassifier.js` — add `SAFETY_FALLBACK_COPY` constant and export.
- `app.js` — restructure lines 491-510.

### Verification
- Manual: temporarily delete an entry from `SAFETY_COPY`, send a message that triggers that category, confirm reply lands, `safety_copy_missing` logs, sample row written, pending state cleared.
- Add an assertion in `scripts/verify-behavioural-changes.mjs` (or a new tiny script): for every category id 1–7, `safetyResponse(id)` is non-null. Static check; fails fast if someone drops an entry.

---

## Change 2 — Ledger writes: defensive parse with corruption quarantine

### Goal
A corrupted `ledger.json` does not throw inside the user-message pipeline. Writers degrade the same way readers do — and on first detection, the corrupt file is preserved for forensics so we don't lose evidence by overwriting it.

### Approach

**Add a shared helper at the top of the ledger section in [chatStore.js](chatStore.js):**

```js
// Parse ledger.json defensively. On corruption: log structured event, rename
// the corrupt blob to ledger.corrupt.<ts>.json (best-effort), and return [] so
// the caller can proceed. Matches the fail-soft behaviour of getLedgerEntries.
async function readLedgerEntriesRaw(chatId) {
  const s = storage();
  const raw = await s.read(ledgerKey(chatId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error(JSON.stringify({
      ts: new Date().toISOString(),
      event: "ledger_corrupt",
      chatId,
      err: err?.message ?? String(err),
    }));
    // Best-effort quarantine — ignore errors from the backup itself.
    try {
      await s.write(`${ledgerKey(chatId)}.corrupt.${Date.now()}`, raw);
    } catch {}
    return [];
  }
}
```

**Replace** the bare parses in:
- `appendLedgerEntry` ([chatStore.js:247-253](chatStore.js:247))
- `updateLedgerCompletion` ([chatStore.js:260-276](chatStore.js:260))
- `setLedgerConfidence` ([chatStore.js:333-345](chatStore.js:333))

…with a call to `readLedgerEntriesRaw`. For `updateLedgerCompletion` and `setLedgerConfidence`, an empty result means "no entry to update" — return early (existing behaviour for the `idx === -1` case, preserved). In `setLedgerConfidence`, emit a `confidence_unrecorded` log on the early-return so a user answering the confidence prompt while the ledger is corrupt leaves a trace instead of vanishing silently.

`getLedgerEntries` and `getLedgerSummary` are intentionally **left as-is** — they already have try/catch with safe fallbacks, and pulling them through the new helper expands the diff without fixing a bug. Scope is the three writers only.

Note on quarantine: the storage adapter has `write` but no `rename`. Backing up via a fresh write to a sibling key is the cleanest available primitive and works on both `fsStorage` and `kvStorage`.

### Files
- `chatStore.js` — one new helper, six call-sites updated.

### Verification
- Manual: corrupt a `sessions/<chatId>/ledger.json` to invalid JSON, send a check-in. Confirm: reply lands, `ledger_corrupt` event logs, `ledger.corrupt.<ts>.json` appears, original file gets rewritten on the next append.
- Unit: extend `scripts/verify-behavioural-changes.mjs` with a `readLedgerEntriesRaw` test that feeds corrupt JSON and asserts `[]` is returned.

---

## Change 3 — Per-chat mutex on processUserText

### Goal
Two concurrent invocations of `processUserText` for the same `chatId` execute serially. Different `chatId`s remain fully concurrent.

### Approach

**Constraint:** the inner function must not (now or in future) call `processUserText` recursively for the same `chatId` — that would deadlock. Today none of the call paths do this; flag the constraint in the helper's comment so it stays true.

**Module-level lock map in [app.js](app.js):**

```js
// Per-chat serialisation. Telegram can deliver a button tap and a typed reply
// within the same event loop tick; without this, profile/TTM read-then-write
// blocks race and the later writer wins regardless of intent.
const chatLocks = new Map();

async function withChatLock(chatId, fn) {
  const prev = chatLocks.get(chatId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chatLocks.set(chatId, next);
  try {
    return await next;
  } finally {
    // Only clear if no later call has chained on. Prevents unbounded growth
    // while still leaving the chain intact for in-flight successors.
    if (chatLocks.get(chatId) === next) chatLocks.delete(chatId);
  }
}
```

**Wrap the body of `processUserText`.** Rename the current body to `processUserTextInner` (private), and export a thin wrapper:

```js
export async function processUserText(ctx, chatId, userText, llm, model, scoutModel, safetyModel) {
  return withChatLock(chatId, () => processUserTextInner(ctx, chatId, userText, llm, model, scoutModel, safetyModel));
}
```

This covers both call-sites (message handler at [app.js:1040](app.js:1040), pick handler at [app.js:1056](app.js:1056)) with no per-call-site changes. Tests that call `processUserText` directly are unaffected — they just get serialised, which is what they'd want anyway.

### Why this is safe
- The lock is in-process. The Cloudflare Worker runtime services a given `chatId`'s webhook from one isolate at a time in the common case; even if two isolates briefly overlap, the only durable contention is on KV reads/writes, which both isolates handle independently. The mutex eliminates the same-process race, which is the realistic one (long-polling `bot.js` and a single Worker instance under low load).
- No timeout / forced release: if the inner promise hangs, the chain hangs for that chatId only. This matches the failure mode of the un-wrapped code today (which also hangs the per-turn handler) and is preferable to forcibly breaking the lock and double-running side-effects.
- Maps cleared in the `finally` block prevent memory growth across many chats.

### Files
- `app.js` — add `chatLocks` Map, `withChatLock` helper, rename inner function, export wrapper.

### Verification
- Run `node --check app.js bot.js worker.js` to confirm the rename + import chain still parses.
- Manual smoke: start `npm start`, send two messages in rapid succession (one typed, one button), confirm both replies arrive and TTM state remains coherent. Hard to reproduce reliably — primary assurance is structural (the lock provably serialises).

---

## Out of scope (explicitly)
- A formal Cloudflare-Worker-safe distributed lock (would need Durable Objects). Premature for current load.
- Cleanup of split-brain state left by prior corrupt-ledger throws. Will heal naturally on subsequent writes.
- Renaming `safetyResponse` or restructuring `SAFETY_COPY` keys — the fail-closed default makes this unnecessary.

## Rollout
- Single PR. All three changes are small and independently verifiable.
- No migrations, no schema changes, no env vars added.
- Risk: low — every change is strictly more defensive than current behaviour.
