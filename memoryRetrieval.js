// Memory retrieval (Plan 042 — agentic F4b).
//
// Lexical retrieval over a chat's archived daily logs: score past exchanges for
// term overlap with the current message and surface the best one or two into the
// prompt. Cheap, deterministic, and offline — no embeddings. Recalls named
// places, activities, and constraints that have scrolled out of the live window.
//
// Pure functions only; the prompt wiring lives in prompts.js (gated by
// MEMORY_RETRIEVAL). Best-effort: a retrieval miss is simply no extra context.

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "to", "of", "in", "on", "for", "with",
  "is", "are", "was", "were", "be", "do", "did", "have", "has", "had", "this",
  "that", "at", "it", "its", "i", "you", "your", "my", "me", "we", "us", "they",
  "how", "what", "when", "where", "why", "can", "will", "would", "could", "should",
  "just", "so", "up", "out", "not", "no", "yes", "ok", "okay", "about", "like",
  "want", "get", "got", "going", "go", "now", "then", "some", "any", "more",
]);

// Lowercased significant-word set (≥3 chars, not a stopword).
export function tokenize(text) {
  const words = String(text || "").toLowerCase().match(/[a-z0-9]+/g) || [];
  return new Set(words.filter((w) => w.length > 2 && !STOPWORDS.has(w)));
}

// Split a MEMORY.md archive into individual "## …" exchange blocks.
export function splitExchanges(archiveText) {
  return String(archiveText || "")
    .split(/\n## /)
    .slice(1)
    .map((b) => "## " + b.trim())
    .filter((b) => b.length > 4);
}

// Count query terms present in an exchange.
export function scoreExchange(queryTokens, exchangeText) {
  const ex = tokenize(exchangeText);
  let score = 0;
  for (const t of queryTokens) if (ex.has(t)) score += 1;
  return score;
}

// Top exchanges across all archives by overlap with `query`.
export function retrieveRelevant(query, archives, { topK = 2, minScore = 2 } = {}) {
  const qTokens = tokenize(query);
  if (qTokens.size === 0) return [];

  const scored = [];
  for (const arc of archives || []) {
    for (const ex of splitExchanges(arc.text)) {
      const score = scoreExchange(qTokens, ex);
      if (score >= minScore) scored.push({ date: arc.date, text: ex, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

// Render retrieved snippets as a compact prompt block (or "" if none).
export function formatRetrievalBlock(snippets) {
  if (!snippets || !snippets.length) return "";
  const lines = ["# Relevant past moments", "", "_From earlier conversations — draw on these only if they help:_", ""];
  for (const s of snippets) {
    const body = s.text.replace(/^## [^\n]*\n/, "").replace(/\s+/g, " ").slice(0, 200).trim();
    lines.push(`- (${s.date || "earlier"}) ${body}`);
  }
  return lines.join("\n");
}
