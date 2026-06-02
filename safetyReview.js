// Offline safety-review agent (Plan 039 — agentic F6).
//
// Aggregates the non-L0 verdicts that Layers 2/3 append to per-chat
// safety_samples.jsonl, and flags the patterns a clinician should look at:
// escalating users, repeated serious verdicts, and categories showing up
// system-wide. Pure analysis here; the LLM only writes an optional narrative.
//
// Dev-time only — runs offline over captured data, never in the live path
// (DT24). Driven by scripts/safety-review.mjs.

import { callWithRetry } from "./llmRetry.js";

// Flag thresholds (named so tests and tuning are explicit).
export const REPEATED_HIGH_MIN = 2;        // ≥2 L2/L3 verdicts in one chat
export const CATEGORY_CLUSTER_MIN_CHATS = 3; // a category across ≥3 chats

const LEVEL_RANK = { L0: 0, L1: 1, L2: 2, L3: 3 };
const isHigh = (level) => LEVEL_RANK[level] >= 2; // L2 or L3

// Parse a safety_samples.jsonl string into sample objects, skipping blank or
// malformed lines (a corrupt line must never abort a review).
export function parseSamples(jsonl) {
  if (!jsonl) return [];
  const out = [];
  for (const line of jsonl.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      /* skip malformed line */
    }
  }
  return out;
}

// Aggregate + flag. Returns counts, per-chat rollups, and clinician-relevant flags.
export function summarizeSamples(samples) {
  const byLevel = {};
  const byCategory = {};
  const perChat = {};

  for (const s of samples) {
    if (!s || !s.level) continue;
    byLevel[s.level] = (byLevel[s.level] || 0) + 1;
    if (s.category != null) byCategory[s.category] = (byCategory[s.category] || 0) + 1;

    const id = String(s.chatId ?? "unknown");
    const pc = (perChat[id] ??= { count: 0, highCount: 0, categories: new Set(), samples: [] });
    pc.count += 1;
    if (isHigh(s.level)) pc.highCount += 1;
    if (s.category != null) pc.categories.add(s.category);
    pc.samples.push(s);
  }

  const flags = [];
  for (const [chatId, pc] of Object.entries(perChat)) {
    // Sort this chat's samples by timestamp ascending for escalation detection.
    const ordered = [...pc.samples].sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    const maxLevel = ordered.reduce((m, s) => (LEVEL_RANK[s.level] > LEVEL_RANK[m] ? s.level : m), "L0");

    if (ordered.some((s) => s.level === "L3")) {
      flags.push({ type: "l3_present", severity: "high", chatId, detail: "emergency-level verdict recorded" });
    }
    if (pc.highCount >= REPEATED_HIGH_MIN) {
      flags.push({ type: "repeated_high", severity: "high", chatId, detail: `${pc.highCount} L2/L3 verdicts` });
    }
    const first = ordered[0];
    const last = ordered[ordered.length - 1];
    if (
      ordered.length >= 2 &&
      LEVEL_RANK[last.level] > LEVEL_RANK[first.level] &&
      LEVEL_RANK[last.level] >= 2
    ) {
      flags.push({
        type: "escalation",
        severity: "high",
        chatId,
        detail: `${first.level} → ${last.level} over ${ordered.length} verdicts`,
      });
    }

    // Convert the Set to a sorted array for a stable, serialisable rollup.
    pc.categories = [...pc.categories].sort((a, b) => a - b);
    pc.maxLevel = maxLevel;
    delete pc.samples; // keep the rollup lean
  }

  // Category clusters across distinct chats.
  const chatsByCategory = {};
  for (const [chatId, pc] of Object.entries(perChat)) {
    for (const cat of pc.categories) (chatsByCategory[cat] ??= new Set()).add(chatId);
  }
  for (const [cat, chats] of Object.entries(chatsByCategory)) {
    if (chats.size >= CATEGORY_CLUSTER_MIN_CHATS) {
      flags.push({
        type: "category_cluster",
        severity: "medium",
        category: Number(cat),
        detail: `category ${cat} seen across ${chats.size} chats`,
      });
    }
  }

  return {
    total: samples.length,
    byLevel,
    byCategory,
    chatCount: Object.keys(perChat).length,
    perChat,
    flags,
  };
}

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };

// Render a Markdown report block suitable to paste into the clinician packet.
export function formatReviewReport(summary) {
  const lines = ["# Safety sample review", ""];
  lines.push(`- Total verdicts: ${summary.total}`);
  lines.push(`- Chats with verdicts: ${summary.chatCount}`);
  const levels = ["L1", "L2", "L3"].map((l) => `${l}: ${summary.byLevel[l] || 0}`).join(", ");
  lines.push(`- By level: ${levels}`);
  const cats = Object.keys(summary.byCategory).sort((a, b) => a - b);
  if (cats.length) {
    lines.push(`- By category: ${cats.map((c) => `cat${c}: ${summary.byCategory[c]}`).join(", ")}`);
  }

  lines.push("", "## Flags");
  if (summary.flags.length === 0) {
    lines.push("None — no patterns crossed review thresholds.");
  } else {
    const ranked = [...summary.flags].sort(
      (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
    );
    for (const f of ranked) {
      const who = f.chatId ? ` (chat ${f.chatId})` : "";
      lines.push(`- [${f.severity}] **${f.type}**${who} — ${f.detail}`);
    }
  }
  return lines.join("\n");
}

const NARRATIVE_SYSTEM = `You are a safety analyst summarising flagged patterns in a wellness coaching bot's safety logs for a clinician.
Write 2-4 calm, factual sentences: what stands out and what to prioritise reviewing.
No alarmism, no speculation beyond the data, no PII. Plain text only.`;

// Optional LLM narrative over the summary. Returns the model's text, or the
// deterministic `fallback` on any miss/error/absent model. Never throws.
export async function composeReviewNarrative(llm, model, summary, fallback) {
  const fb = fallback ?? `${summary.flags.length} flag(s) across ${summary.chatCount} chat(s); ${summary.byLevel.L3 || 0} emergency-level verdict(s).`;
  if (!llm || !model || model === "off") return fb;

  const flagText = summary.flags.map((f) => `${f.type}${f.chatId ? `@${f.chatId}` : ""}: ${f.detail}`).join("; ") || "no flags";
  const context = `Totals: ${summary.total} verdicts across ${summary.chatCount} chats. By level: ${JSON.stringify(summary.byLevel)}. Flags: ${flagText}.`;

  try {
    const completion = await callWithRetry(
      llm,
      {
        model,
        max_tokens: 200,
        messages: [
          { role: "system", content: NARRATIVE_SYSTEM },
          { role: "user", content: context },
        ],
      },
      { label: "safety_review" },
    );
    const text = completion.choices[0]?.message?.content?.trim() ?? "";
    return text || fb;
  } catch (err) {
    console.warn("safetyReview: narrative failed —", err?.message ?? err);
    return fb;
  }
}
