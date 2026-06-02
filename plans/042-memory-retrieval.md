# Plan 042 — Memory retrieval (agentic F4b)

> Deferred sub-item of F4 ([DT29](../DECISIONS.md)). F4 distils the log into
> durable Notes; F4b surfaces the *right past moment* at prompt time.

## Context

F4 writes durable facts to USER.md Notes, but the rich detail of past
conversations still rots in `memory/YYYY-MM-DD.md` archives nothing re-reads. When
a user says "the Eco Green route again," the coach has no recall of that earlier
exchange unless it happens to be in the ~20-exchange window.

**Goal:** lightweight retrieval — score archived exchanges for lexical relevance
to the current message and inject the best one or two into the prompt as a
"Relevant past moment" block. (Semantic/embedding retrieval is a later upgrade;
lexical overlap is cheap, offline, deterministic, and good enough to recall
named places, activities, and constraints.)

## Design

- **Storage:** add a `list(prefix)` primitive to the interface
  ([`storage.js`](../storage.js)) — `fsStorage` (readdir under the prefix dir) and
  `kvStorage` (`kv.list({prefix})`). `chatStore.readArchives(chatId)` lists
  `<chatId>/memory/` and returns `[{ date, text }]`.
- **[`memoryRetrieval.js`](../memoryRetrieval.js)** (pure):
  - `tokenize(text)` → lowercased word set minus stopwords.
  - `splitExchanges(archiveText)` → individual `## …` exchange blocks.
  - `retrieveRelevant(query, archives, { topK, minScore })` → top exchanges by
    term-overlap score (ignoring trivially short matches).
  - `formatRetrievalBlock(snippets)` → a compact Markdown block.
- **Prompt:** `buildSystemPrompt(chatId, { toolMode, userText, retrieval })`
  ([`prompts.js`](../prompts.js)) — when `retrieval` and `userText` are present,
  read archives, retrieve, and inject the block just above MEMORY.
- **Wiring:** gated by `MEMORY_RETRIEVAL`. `app.js` passes `userText` + the flag
  (bundled with the other request features) into `buildSystemPrompt`.

Out of scope: embeddings / vector search; cross-chat retrieval.

## Files

- `storage.js`, `fsStorage.js`, `kvStorage.js` — `list(prefix)`.
- `chatStore.js` — `readArchives`.
- `memoryRetrieval.js` *(new)* — tokenize / split / retrieve / format.
- `prompts.js`, `app.js`, `bot.js`, `worker.js`, `.env.example` — wiring + knob.
- `scripts/verify-memory-retrieval.mjs` *(new)*.

## Verification

- New harness: tokenize (stopwords), retrieveRelevant (ranks the on-topic
  exchange first, respects minScore/topK, empty on no overlap), formatRetrievalBlock.
- Regression: all existing suites green; prompt unchanged with `MEMORY_RETRIEVAL`
  off or no `userText`.

## Status

✅ **Built & verified** (2026-06-02). `list(prefix)` added to `storage.js` /
`fsStorage.js` / `kvStorage.js`; `readArchives` in `chatStore.js`; new
`memoryRetrieval.js`; `buildSystemPrompt` injects a "Relevant past moments" block
when `MEMORY_RETRIEVAL` is on and a `userText` is supplied. Recorded as
[DT31](../DECISIONS.md).

**Tests:** `scripts/verify-memory-retrieval.mjs` — 18/18 (tokenize stopwords,
split, score, rank/topK/minScore, format, and a storage-backed end-to-end:
`storage.list → readArchives → buildSystemPrompt` injects only when on + matching).
All eight other suites green. Prompt unchanged with the flag off or no `userText`.
