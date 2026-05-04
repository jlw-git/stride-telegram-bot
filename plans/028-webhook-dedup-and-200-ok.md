---
plan: 028
title: webhook fast-200-ok + update_id dedup (kill the retry storm)
status: shipped (partial — items 1 + 2 on 2026-05-04; item 3 deferred)
---

## Shipped (2026-05-04)

Triggered by a fresh duplicate-Week-Card incident at 22:16 on 2026-05-04 — the
same root cause as the 2026-05-03 storm. `getWebhookInfo` confirmed the Worker
returned a 500 mid-update, Telegram retried, and the user saw the Week Card +
group suggestion broadcast twice.

Implemented in [worker.js](../worker.js):

- **#1 fast-200 (lite)**: wrapped `webhookCallback` in try/catch — handler
  errors are logged and the response becomes a 200 so Telegram doesn't retry.
  Differs from the plan's `ctx.waitUntil` form (we still await the handler);
  both achieve the no-retry-storm property given dedup is in place.
- **#2 update_id dedup**: inline at the top of `fetch` rather than as a
  `chatStore.tryClaimUpdate` helper. Uses `env.STRIDE_KV.put(..., {
  expirationTtl: 300 })` directly. 5-min TTL is plenty for Telegram's retry
  window and avoids the 24h key footprint the original plan proposed.

Deferred:

- **#3 per-chat snag-throttle**: not implemented. Lower priority once dedup
  blocks the retry-amplification path; revisit if "Sorry…" still bursts in
  practice.



## Problem

Real-world incident on 2026-05-03 13:27–13:28: user saw "Sorry, I hit a snag
reaching my brain" 5× and "All cleared 🌱" 3× over ~60 seconds, with no fresh
input from them between most of the duplicates. Root causes (best inference
without Worker logs in hand):

1. **`fetch` handler awaits the full bot pipeline before returning 200.**
   `worker.js:60` does `return webhookCallback(bot, "cloudflare-mod")(request)`.
   If the LLM call takes >~60s, throws, or the Worker hits a CPU limit, the
   handler returns slowly or 5xx — Telegram retries the same `update_id` for
   up to ~24h with backoff, and each retry runs the full handler again. Each
   retry that hits the LLM-error catch fires another "Sorry…" reply.

2. **No idempotency on `update_id`.** Telegram retries are detectable —
   every retry carries the same `update.update_id`. We never check, so retries
   are processed as fresh updates.

3. **OpenRouter transient failures amplify the storm.** When the upstream LLM
   is rate-limited or briefly down, every attempt fires "Sorry…". Combined
   with #1, one bad minute → many duplicate reply messages.

## Design

Three changes, in order of impact:

### 1. Fast 200 OK — process in `ctx.waitUntil`

`worker.js` `fetch` becomes:

```js
async fetch(request, env, ctx) {
  setStorage(makeKvStorage(env.STRIDE_KV));
  const bot = getBot(env);
  // Process out-of-band so Telegram gets 200 immediately and stops retrying.
  ctx.waitUntil(webhookCallback(bot, "cloudflare-mod")(request).catch((err) => {
    console.error("webhook handler error:", err);
  }));
  return new Response("ok", { status: 200 });
}
```

**Trade-off:** if processing fails *after* 200, Telegram won't retry — we lose
that update silently. Mitigated by the dedup table (#2): every attempted
update gets logged, so failures are observable in KV.

**Note on `webhookCallback` return semantics:** grammy's `cloudflare-mod`
adapter is designed to return a Response. We're discarding that and returning
our own. The bot still runs to completion inside `waitUntil`. Verify in dev
that a malformed payload doesn't cause grammy to throw before reply is sent.

### 2. `update_id` dedup table

New helper in `chatStore.js`:

```js
const UPDATE_DEDUP_PREFIX = "_dedup/update/";
const DEDUP_TTL_SECONDS = 24 * 60 * 60; // 24h matches Telegram's retry window

export async function tryClaimUpdate(updateId) {
  const key = `${UPDATE_DEDUP_PREFIX}${updateId}`;
  const existing = await storage().read(key);
  if (existing) return false;
  await storage().write(key, new Date().toISOString(), { expirationTtl: DEDUP_TTL_SECONDS });
  return true;
}
```

(Requires `kvStorage.write` to accept a TTL option — check current signature
and extend if needed; fsStorage can ignore.)

In `worker.js` fetch:

```js
const update = await request.clone().json();
if (!(await tryClaimUpdate(update.update_id))) {
  return new Response("ok (dup)", { status: 200 });
}
```

### 3. Per-chat error throttling

In `app.js`, wrap the "Sorry, I hit a snag" reply: skip if we've sent the same
error to this chat in the last 30s. Tracked in chatState (`lastSnagAt`).

```js
const SNAG_COOLDOWN_MS = 30 * 1000;
if (state.lastSnagAt && now - state.lastSnagAt < SNAG_COOLDOWN_MS) {
  log("snag_throttled", { chatId });
  return;
}
await ctx.reply("Sorry, I hit a snag…");
state.lastSnagAt = now;
await writeState(chatId, state);
```

## Files

- `worker.js` — fast-200 + dedup check at top of fetch
- `chatStore.js` — `tryClaimUpdate(updateId)` helper
- `kvStorage.js` — add TTL option to `write` if not present
- `app.js` — error-throttle around the "Sorry…" reply
- `scheduler.js` — no change (cron path is independent)

## Risks

- **Lost updates after 200**: a Worker crash mid-processing means Telegram
  doesn't retry. Acceptable trade-off for killing the storm — we'll add log
  alerts later if we see this in practice.
- **Dedup KV cost**: 1 extra KV read + 1 write per update. Negligible.
- **TTL behavior on local fsStorage**: ignored (entries never expire). Fine
  for dev; may want a cleanup job later.

## Out of scope

- General OpenRouter retry/backoff (separate concern — Plan 029?).
- Replacing the "Sorry…" copy with something gentler (UX work, not infra).
