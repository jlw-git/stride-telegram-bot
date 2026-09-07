// Narrative GP report agent (Plan 041 — agentic F5).
//
// Writes a short, factual clinical summary from the activity ledger to accompany
// the deterministic PDF (report.js) at a Healthier SG check-in. The numbers in
// the PDF remain authoritative; this prose is derived only from them.
//
// Per DT24 the LLM step fails safe to a rule-written summary. Shared statistics
// keep the PDF and narrative consistent. Gated behind REPORT_NARRATIVE.

import { callWithRetry } from "./llmRetry.js";

const DAY_MS = 24 * 60 * 60 * 1000;

// Pure summary stats over the ledger entries, also used by the PDF.
export function computeReportStats(entries = [], now = new Date()) {
  const decided = entries.filter((e) => typeof e.completed === "boolean");
  const completed = entries.filter((e) => e.completed === true).length;
  const completionRate = decided.length ? Math.round((completed / decided.length) * 100) : null;

  // Streak: consecutive weeks (from most recent) with ≥1 completion.
  let streak = 0;
  for (let w = 0; w < 8; w++) {
    const wEnd = new Date(now.getTime() - w * 7 * DAY_MS);
    const wStart = new Date(wEnd.getTime() - 7 * DAY_MS);
    const had = entries.some((e) => {
      const d = new Date(e.date);
      return d >= wStart && d < wEnd && e.completed === true;
    });
    if (had) streak += 1;
    else break;
  }

  const pivots = entries.filter((e) => e.pivoted).length;

  return {
    goalsSet: entries.length,
    completed,
    decided: decided.length,
    unknown: entries.length - decided.length,
    completionRate,
    streak,
    pivots,
  };
}

// Deterministic clinical summary — also the LLM fallback. Plain and factual.
export function fallbackNarrative(stats, profile = {}) {
  const who = profile.name || "The patient";
  if (stats.goalsSet === 0) {
    return `${who} has not set any movement goals in the past 4 weeks.`;
  }
  const opening = `Over the past 4 weeks, ${who} set ${stats.goalsSet} movement goal${stats.goalsSet === 1 ? "" : "s"}`;
  const unknown = stats.unknown ?? stats.goalsSet - stats.decided;
  const parts = stats.completionRate == null
    ? [`${opening}. No completion outcomes have been reported; the completion rate is unknown.`]
    : [`${opening} and completed ${stats.completed} (${stats.completionRate}% of ${stats.decided} goals with reported outcomes).`];
  if (stats.completionRate != null && unknown > 0) {
    parts.push(unknown === 1 ? "The outcome for 1 goal is unknown." : `Outcomes for ${unknown} goals are unknown.`);
  }
  if (stats.streak > 0) {
    parts.push(`Currently on a ${stats.streak}-week streak with at least one completed activity each week.`);
  }
  if (stats.pivots > 0) {
    parts.push(`${stats.pivots} goal${stats.pivots === 1 ? " was" : "s were"} adjusted to a smaller version to stay achievable.`);
  }
  return parts.join(" ");
}

const NARRATIVE_SYSTEM = `You summarise a patient's self-reported physical-activity record for a GP at a Healthier SG check-in.
Write 2-4 plain, factual sentences a clinician can read at a glance.
Base everything ONLY on the numbers provided — never invent activities, dates, or trends.
Unknown outcomes are not non-completion. A null completionRate means unknown, not 0%. State unanswered outcomes when present.
Neutral clinical tone. No diagnosis, no treatment advice, no PII beyond the given name.`;

// Compose the narrative with the LLM, grounded only in the stats. Returns the
// model's text, or `fallback` on any miss/error/absent model. Never throws.
export async function composeReportNarrative(llm, model, { stats, profile } = {}, fallback) {
  const fb = fallback ?? fallbackNarrative(stats || {}, profile || {});
  if (!llm || !model || model === "off") return fb;

  const context = `Patient name: ${profile?.name || "Patient"}. Stats (4 weeks): ${JSON.stringify(stats)}.`;
  try {
    const completion = await callWithRetry(
      llm,
      {
        model,
        max_tokens: 220,
        messages: [
          { role: "system", content: NARRATIVE_SYSTEM },
          { role: "user", content: context },
        ],
      },
      { label: "report_narrative" },
    );
    const text = completion.choices[0]?.message?.content?.trim() ?? "";
    return text || fb;
  } catch (err) {
    console.warn("reportNarrative: compose failed —", err?.message ?? err);
    return fb;
  }
}

// Orchestrator used at report-delivery sites. Returns null when the feature is
// off so callers simply skip the extra message.
export async function maybeReportNarrative(llm, model, profile, entries, on) {
  if (!on) return null;
  const stats = computeReportStats(entries);
  const fb = fallbackNarrative(stats, profile);
  return composeReportNarrative(llm, model, { stats, profile }, fb);
}
