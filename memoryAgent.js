// Long-term memory agent (Plan 040 — agentic F4).
//
// Periodically distils a chat's conversation log into a handful of *durable*
// facts and writes them into USER.md Notes (which are injected into every
// prompt). Personalization compounds without bloating the prompt window.
//
// Per DT24 this is recoverable and offline-ish: a pure merge core, and an LLM
// distil step that fails safe to "no new facts". Gated behind MEMORY_AGENT.

import { callWithRetry } from "./llmRetry.js";
import { readMemory, readUser, readNotes, writeNotes, markMemoryConsolidated, readArchives, readState, markArchivesConsolidated } from "./chatStore.js";
import { withChatLock } from "./chatLock.js";
import { storage } from "./storage.js";

const MAX_NEW_FACTS = 6;
const MAX_FACT_CHARS = 100;
const DEFAULT_MAX_NOTES = 12;
const MEMORY_INPUT_CHARS = 4000;

// Parse an LLM facts reply into a clean string[]. Accepts a JSON array or a
// bullet/numbered list. List markers are stripped only in the line-fallback
// path, so a JSON fact like "10k runner" is never mangled.
export function parseFactsResponse(text) {
  if (!text) return [];

  let items = null;
  let fromJson = false;
  const jsonMatch = text.match(/\[[\s\S]*\]/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (Array.isArray(parsed)) {
        items = parsed;
        fromJson = true;
      }
    } catch {
      /* fall through to line parsing */
    }
  }
  if (!items) items = text.split("\n");

  const out = [];
  const seen = new Set();
  for (const raw of items) {
    let f = String(raw ?? "").trim();
    if (!fromJson) f = f.replace(/^[-*•\d.)\]\s]+/, "").trim(); // strip list markers
    if (!f) continue;
    if (f.length > MAX_FACT_CHARS) f = f.slice(0, MAX_FACT_CHARS).trim();
    const k = f.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(f);
    if (out.length >= MAX_NEW_FACTS) break;
  }
  return out;
}

// Deduped union of existing + incoming facts (case-insensitive), capped to
// maxFacts. When over the cap, newest win (oldest dropped from the front).
export function mergeFacts(existing = [], incoming = [], maxFacts = DEFAULT_MAX_NOTES) {
  const out = [];
  const seen = new Set();
  for (const f of [...existing, ...incoming]) {
    const t = String(f ?? "").trim();
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out.length > maxFacts ? out.slice(-maxFacts) : out;
}

const DISTILL_SYSTEM = `You distil durable, reusable facts about a user from a movement-coaching chat log, to help the coach personalise future sessions.
Extract ONLY stable facts: lasting preferences, constraints, motivations, routines, favourite places, things to remember.
Exclude transient or one-off details (today's mood, a single scheduling choice, small talk).
Do not repeat facts already known (listed by the user).
Reply with a JSON array of short strings (at most 6), each under 100 characters. If nothing durable is present, reply [].`;

// Ask the LLM for durable facts. Returns [] on any miss/error/absent model.
export async function distillFacts(llm, model, { memoryText = "", existingFacts = [] } = {}) {
  if (!llm || !model || model === "off") return [];
  if (!memoryText.trim()) return [];

  const known = existingFacts.length ? existingFacts.map((f) => `- ${f}`).join("\n") : "(none)";
  const convo = memoryText.slice(0, MEMORY_INPUT_CHARS);

  try {
    const completion = await callWithRetry(
      llm,
      {
        model,
        max_tokens: 300,
        messages: [
          { role: "system", content: DISTILL_SYSTEM },
          { role: "user", content: `Known facts:\n${known}\n\nConversation log:\n${convo}` },
        ],
      },
      { label: "memory_distill" },
    );
    return parseFactsResponse(completion.choices[0]?.message?.content ?? "");
  } catch (err) {
    console.warn("memoryAgent: distill failed —", err?.message ?? err);
    return [];
  }
}

// Distil the day's MEMORY into durable USER.md Notes. Stamps the consolidation
// time so the scheduler paces itself. Only snapshot/commit hold the chat lock;
// callers must not wrap this function in another same-chat lock.
export async function consolidateMemory(chatId, llm, model, opts = {}) {
  const minChars = opts.minChars ?? 200;
  const snapshot = await withChatLock(chatId, async () => {
    const [memoryText, user, existing, state] = await Promise.all([
      readMemory(chatId), readUser(chatId), readNotes(chatId), readState(chatId),
    ]);
    return { memoryText, user, existing, state };
  });
  const { memoryText, existing } = snapshot;
  if (snapshot.state.coaching_paused) return { consolidated: false, reason: "coaching_paused" };
  if (!memoryText || memoryText.length < minChars) {
    return { consolidated: false, reason: "insufficient_memory" };
  }

  const newFacts = await distillFacts(llm, model, { memoryText, existingFacts: existing });
  return withChatLock(chatId, async () => {
    const [latestMemory, latestUser, latestState] = await Promise.all([
      readMemory(chatId), readUser(chatId), readState(chatId),
    ]);
    // A correction, new message, rollover, profile edit, or competing run must
    // not be overwritten or stamped as processed by facts from an old snapshot.
    if (latestMemory !== memoryText || latestUser !== snapshot.user ||
        latestState.last_memory_consolidation_at !== snapshot.state.last_memory_consolidation_at ||
        Boolean(latestState.coaching_paused) !== Boolean(snapshot.state.coaching_paused)) {
      return { consolidated: false, reason: "stale_snapshot" };
    }
    const merged = mergeFacts(existing, newFacts, opts.maxNotes ?? DEFAULT_MAX_NOTES);
    if (newFacts.length) await writeNotes(chatId, merged);
    await markMemoryConsolidated(chatId);
    return newFacts.length
      ? { consolidated: true, added: merged.length - existing.length, total: merged.length }
      : { consolidated: false, reason: "no_new_facts", total: existing.length };
  });
}

// Fold historical daily-archive files into durable Notes (Plan 046). Processes
// up to `maxDays` of not-yet-consolidated archives per run (newest tracked in
// state), so a long history doesn't all distil at once.
export async function consolidateArchives(chatId, llm, model, opts = {}) {
  const maxDays = opts.maxDays ?? 5;
  // Archive discovery can be large. Read it outside the conversation lock and
  // recheck only the selected source files before a short, serialized commit.
  const archives = await readArchives(chatId); // newest-first [{ date, text }]
  if (!archives.length) return { consolidated: false, reason: "no_archives" };

  const snapshot = await withChatLock(chatId, async () => {
    const [state, user, existing, memoryText] = await Promise.all([
      readState(chatId), readUser(chatId), readNotes(chatId), readMemory(chatId),
    ]);
    return { state, user, existing, memoryText };
  });
  const { state, existing } = snapshot;
  if (state.coaching_paused) return { consolidated: false, reason: "coaching_paused" };
  const through = state.archives_consolidated_through || "";
  const fresh = archives.filter((a) => a.date && a.date > through).slice(0, maxDays);
  if (!fresh.length) return { consolidated: false, reason: "up_to_date" };

  const text = fresh.map((a) => a.text).join("\n\n").slice(0, MEMORY_INPUT_CHARS * 2);
  const newFacts = await distillFacts(llm, model, { memoryText: text, existingFacts: existing });

  const newest = fresh.map((a) => a.date).sort().pop();
  return withChatLock(chatId, async () => {
    const [latestUser, latestMemory, latestState, sourceTexts] = await Promise.all([
      readUser(chatId), readMemory(chatId), readState(chatId),
      Promise.all(fresh.map((a) => storage().read(`${chatId}/memory/${a.date}.md`))),
    ]);
    if (latestUser !== snapshot.user || latestMemory !== snapshot.memoryText ||
        latestState.archives_consolidated_through !== state.archives_consolidated_through ||
        Boolean(latestState.coaching_paused) !== Boolean(state.coaching_paused) ||
        fresh.some((a, i) => a.text !== sourceTexts[i])) {
      return { consolidated: false, reason: "stale_snapshot" };
    }
    const merged = mergeFacts(existing, newFacts, opts.maxNotes ?? DEFAULT_MAX_NOTES);
    if (newFacts.length) await writeNotes(chatId, merged);
    await markArchivesConsolidated(chatId, newest);
    return newFacts.length
      ? { consolidated: true, processed: fresh.length, added: merged.length - existing.length, total: merged.length }
      : { consolidated: false, reason: "no_new_facts", processed: fresh.length };
  });
}
