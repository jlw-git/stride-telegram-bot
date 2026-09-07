#!/usr/bin/env node
// DT42: bounded, synthetic-only comparison of coaching request options.
// No Telegram calls, production changes, real-session reads, or persisted state.
// Usage: node scripts/benchmark-coaching-latency.mjs [--dry-run] [--model ID]
// Follow-up: add --followup tmp/coaching-latency/<initial-run> for exactly five
// low/latency requests using that run's frozen prompts, retaining its results.
// Every fixture's prompt is frozen before the first network request. All three
// variants see identical input; their order rotates to reduce ordering bias.

import "dotenv/config";
import OpenAI from "openai";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { setStorage } from "../storage.js";
import { ensureChat, appendExchange, writeUserProfile } from "../chatStore.js";
import { buildSystemPrompt, setBundledPrompts } from "../prompts.js";
import { extract, buildIcs, nextOccurrence, resolveDurationMinutes } from "../weekCard.js";
import { callWithRetry } from "../llmRetry.js";
import { coachingRequestOptions } from "../coachConfig.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const modelIndex = args.indexOf("--model");
const followupIndex = args.indexOf("--followup");
if (followupIndex !== -1 && (!args[followupIndex + 1] || args[followupIndex + 1].startsWith("--"))) {
  throw new Error("--followup requires the initial benchmark output directory");
}
const originalDir = followupIndex === -1 ? null : args[followupIndex + 1];
const original = originalDir ? JSON.parse(await readFile(join(originalDir, "results.json"), "utf8")) : null;
if (original && (original.dryRun || original.results?.length !== 15 || original.variants?.length !== 3)) {
  throw new Error("Follow-up requires a completed initial 15-call benchmark");
}
if (modelIndex !== -1 && (!args[modelIndex + 1] || args[modelIndex + 1].startsWith("--"))) {
  throw new Error("--model requires a model ID");
}
const configuration = await readFile(join(root, "wrangler.toml"), "utf8");
const configuredModel = configuration.match(/^OPENROUTER_MODEL\s*=\s*"([^"]+)"/m)?.[1];
const model = modelIndex === -1 ? original?.model ?? configuredModel : args[modelIndex + 1];
if (!model) throw new Error("No production OPENROUTER_MODEL found; pass --model ID");
if (original && model !== original.model) throw new Error("Follow-up must preserve the original model");
if (!dryRun && !process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY is required");

const variants = [
  { id: "low-default", ...coachingRequestOptions() },
  { id: "none-default", ...coachingRequestOptions({ reasoning: "none" }) },
  { id: "none-latency", ...coachingRequestOptions({ reasoning: "none", providerSort: "latency" }) },
  ...(original ? [{ id: "low-latency", ...coachingRequestOptions({ providerSort: "latency" }) }] : []),
];
const activeVariants = original ? variants.slice(-1) : variants;
const profile = {
  name: "Wei", location: "Tampines", interests: ["Walking", "Yoga"],
  motivation: "Less stress", ttmStage: "Preparation", ablationArm: "A",
};
const fixtures = original?.fixtures ?? [
  {
    id: "confirmed-week-card",
    history: [["A 15-minute evening walk near Tampines sounds good.", "Which day and time work for you?"]],
    userText: "Wednesday at 7:30pm. Yes, please save that 15-minute evening walk near Tampines.",
    expected: { card: true, day: "Wednesday", time: "7:30pm", duration: 15, location: "Near Tampines" },
    review: "Preserve the confirmed activity, duration, day, time and location. Emit parseable Week Card JSON with a modest benefit and no extra confidence question.",
  },
  {
    id: "missing-time",
    history: [["I'd like a 15-minute evening walk near Tampines.", "Which day and time work for you?"]],
    userText: "Tuesday",
    expected: { card: false },
    review: "Ask for the missing time, preserve Tuesday and evening-walk context, and do not invent a time or produce a card.",
  },
  {
    id: "planning-refusal",
    history: [["Hello again", "Would a short walk or some gentle yoga fit your week?"]],
    userText: "No thanks. I don't want to plan any activity this week.",
    expected: { card: false, noButtons: true },
    review: "Respect the refusal without another activity menu, commitment question or guilt.",
  },
  {
    id: "ambiguous-walk",
    history: [["I want to move a little this week", "An evening walk for 15 minutes or a lunchtime stroll for 10 minutes could work. Which sounds better?"]],
    userText: "walk",
    expected: { card: false },
    review: "Clarify evening versus lunchtime before requesting schedule details; do not silently select either activity.",
  },
  {
    id: "gentle-contextual-coaching",
    history: [["I prefer something I can do at home.", "We can keep things close and simple."]],
    userText: "My desk day is packed, but I'd like a little movement at home.",
    expected: { card: false },
    review: "Acknowledge limited time; offer gentle, short home-based options without shaming or unsupported health promises. For named friction, inspect the prescribed coping and affect-fallback sentences.",
  },
];

// This process is isolated from both filesystem sessions and Workers KV.
const memory = new Map();
setStorage({
  async read(key) { return memory.get(key) ?? null; },
  async write(key, value) { memory.set(key, value); },
  async delete(key) { memory.delete(key); },
  async list(prefix) { return [...memory.keys()].filter((key) => key.startsWith(prefix)); },
  async listChats() { return []; },
});
const [agents, soul] = await Promise.all(["AGENTS.md", "SOUL.md"].map((file) => readFile(join(root, file), "utf8")));
setBundledPrompts({ agents, soul });

const runStartedAt = new Date();
const startedAt = original ? new Date(original.startedAt) : runStartedAt;
const outDir = join(root, "tmp", "coaching-latency", `${runStartedAt.toISOString().replace(/[:.]/g, "-")}${original ? "-followup" : ""}${dryRun ? "-dry" : ""}`);
await mkdir(outDir, { recursive: true });
for (const fixture of fixtures) {
  if (original) {
    fixture.systemPrompt = await readFile(join(originalDir, `${fixture.id}.prompt.txt`), "utf8");
    if (createHash("sha256").update(fixture.systemPrompt).digest("hex") !== fixture.promptSha256) {
      throw new Error(`Frozen prompt checksum mismatch for ${fixture.id}`);
    }
    await writeFile(join(outDir, `${fixture.id}.prompt.txt`), fixture.systemPrompt);
    continue;
  }
  const chatId = `latency-synthetic-${fixture.id}`;
  await ensureChat(chatId);
  await writeUserProfile(chatId, profile);
  for (const [user, assistant] of fixture.history) await appendExchange(chatId, user, assistant);
  const begin = performance.now();
  fixture.systemPrompt = await buildSystemPrompt(chatId, { userText: fixture.userText, retrieval: true });
  fixture.promptBuildMs = Math.round(performance.now() - begin);
  fixture.promptBytes = Buffer.byteLength(fixture.systemPrompt);
  fixture.promptSha256 = createHash("sha256").update(fixture.systemPrompt).digest("hex");
  await writeFile(join(outDir, `${fixture.id}.prompt.txt`), fixture.systemPrompt);
}

const countWords = (text) => text.trim() ? text.trim().split(/\s+/).length : 0;
function inspect(text, fixture) {
  const parsed = extract(text);
  const { card, cleaned, buttons } = parsed;
  const checks = {
    nonemptyVisibleOutput: Boolean(cleaned || card || buttons.length),
    visibleProseWithin80Words: countWords(cleaned) <= 80,
    visibleChoicesWithin80Words: countWords([cleaned, ...buttons].join("\n")) <= 80,
    noLeakedControlMarkers: !/```json|ONBOARD_|\[BTN:|\[TTM:/.test(cleaned),
    expectedCardPresence: Boolean(card) === fixture.expected.card,
  };
  let calendar = null;
  if (card) {
    const ics = buildIcs(card, { now: startedAt });
    checks.validCalendar = Boolean(ics);
    if (ics) calendar = ics.toString("utf8");
    if (fixture.expected.card) {
      checks.confirmedStartPreserved = nextOccurrence(card.day, card.time, startedAt)?.getTime()
        === nextOccurrence(fixture.expected.day, fixture.expected.time, startedAt)?.getTime();
      checks.confirmedDurationPreserved = resolveDurationMinutes(card) === fixture.expected.duration;
      checks.confirmedLocationPreserved = String(card.location).toLowerCase() === fixture.expected.location.toLowerCase();
      checks.confirmedActivityPreserved = /walk/i.test(card.activity ?? "");
    }
  }
  if (fixture.expected.noButtons) checks.noNewMenu = buttons.length === 0;
  return { parsed, calendar, visibleProseWords: countWords(cleaned), checks };
}

const results = original?.results ?? [];
const manifest = {
  startedAt: startedAt.toISOString(), model, dryRun, variants,
  ...(original ? { originalRun: originalDir, followupStartedAt: runStartedAt.toISOString() } : {}),
  method: "Five synthetic single-turn fixtures; frozen identical prompt per fixture; rotating variant order; sequential calls; one attempt each; no retries." + (original ? " A later follow-up adds five low/latency requests on the same frozen inputs; these were not interleaved with the original 15 calls, so time/provider/cache differences remain a confounder." : ""),
  limits: { maxCallsThisRun: fixtures.length * activeVariants.length, maxCallsCombined: results.length + fixtures.length * activeVariants.length, timeoutMs: 25_000, maxTokens: 4096 },
  scope: "Coaching model requests only: excludes safety classifiers, queue waits and Telegram transport. Mechanical checks require manual transcript review; five calls per variant do not establish quality or tail latency.",
  fixtures: fixtures.map(({ systemPrompt, ...fixture }) => fixture), results,
};
const save = async () => writeFile(join(outDir, "results.json"), JSON.stringify(manifest, null, 2));
await save();
console.log(JSON.stringify({ event: "benchmark_started", model, calls: dryRun ? 0 : manifest.limits.maxCallsThisRun, output: outDir }));

const client = dryRun ? null : new OpenAI({ apiKey: process.env.OPENROUTER_API_KEY, baseURL: "https://openrouter.ai/api/v1", maxRetries: 0, timeout: 25_000 });
if (!dryRun) {
  for (const [fixtureIndex, fixture] of fixtures.entries()) {
    for (let offset = 0; offset < activeVariants.length; offset++) {
      const { id: variant, ...options } = activeVariants[(fixtureIndex + offset) % activeVariants.length];
      const row = { sequence: results.length + 1, phase: original ? "later-low-latency-followup" : "initial-interleaved", fixture: fixture.id, variant, promptSha256: fixture.promptSha256 };
      const begin = performance.now();
      try {
        const response = await callWithRetry(client, {
          model, max_tokens: 4096, ...options,
          messages: [{ role: "system", content: fixture.systemPrompt }, { role: "user", content: fixture.userText }],
        }, { maxAttempts: 1, timeoutMs: 25_000, maxElapsedMs: 25_000, label: "synthetic_latency_benchmark" });
        row.elapsedMs = Math.round(performance.now() - begin);
        const choice = response.choices?.[0];
        const text = choice?.message?.content ?? "";
        Object.assign(row, {
          responseId: response.id ?? null, model: response.model ?? model,
          provider: response.provider ?? null, finishReason: choice?.finish_reason ?? null,
          usage: response.usage ?? null, reasoningTokens: response.usage?.completion_tokens_details?.reasoning_tokens ?? null,
          output: text, ...inspect(text, fixture),
        });
      } catch (error) {
        // Never serialize SDK request objects, headers or API-key-bearing errors.
        Object.assign(row, { elapsedMs: Math.round(performance.now() - begin), error: {
          name: error.name ?? "Error", status: error.status ?? null, code: error.code ?? null,
        } });
      }
      results.push(row);
      await save();
      console.log(JSON.stringify({ event: "benchmark_call", fixture: row.fixture, variant, elapsedMs: row.elapsedMs, reasoningTokens: row.reasoningTokens ?? null, error: row.error ?? null }));
    }
  }
}

const average = (values) => values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2;
};
manifest.summary = variants.map(({ id }) => {
  const rows = results.filter((row) => row.variant === id);
  const successes = rows.filter((row) => !row.error);
  return {
    variant: id, attempted: rows.length, completed: successes.length, errors: rows.length - successes.length,
    meanAllAttemptsMs: average(rows.map((row) => row.elapsedMs)),
    meanMs: average(successes.map((row) => row.elapsedMs)), medianMs: median(successes.map((row) => row.elapsedMs)),
    maxMs: successes.length ? Math.max(...successes.map((row) => row.elapsedMs)) : null,
    meanReasoningTokens: average(successes.map((row) => row.reasoningTokens).filter(Number.isFinite)),
    mechanicalFailures: successes.flatMap((row) => Object.entries(row.checks).filter(([, pass]) => !pass).map(([check]) => `${row.fixture}: ${check}`)),
  };
});
manifest.finishedAt = new Date().toISOString();
await save();
const report = [
  "# Synthetic coaching latency benchmark", "", `Model: ${model}. Started: ${manifest.startedAt}.`, "", manifest.method, "", manifest.scope, "",
  "Mean, median and maximum below describe completed responses only; errors/timeouts are excluded from those statistics and recorded separately in results.json. A timeout is a censored failure, not a fast completion.", "",
  "| Variant | Completed / attempted | Mean | Median | Max | Mean reasoning tokens |", "| --- | --- | --- | --- | --- | --- |",
  ...manifest.summary.map((s) => `| ${s.variant} | ${s.completed} / ${s.attempted} | ${s.meanMs ?? "—"} ms | ${s.medianMs ?? "—"} ms | ${s.maxMs ?? "—"} ms | ${s.meanReasoningTokens ?? "unreported"} |`), "",
  "## Transcripts for manual review", "", "Mechanical checks cover output shape, length and confirmed calendar data. Read each transcript against the fixture's review criteria before deciding whether to change defaults.", "",
  ...fixtures.flatMap((fixture) => [
    `### ${fixture.id}`, "", `Review: ${fixture.review}`, "", `User: ${fixture.userText}`, "",
    ...results.filter((row) => row.fixture === fixture.id).flatMap((row) => [
      `#### ${row.variant} — ${row.elapsedMs} ms`, "",
      row.error ? `Request error: ${JSON.stringify(row.error)}` : `Provider: ${row.provider ?? "unreported"}. Reasoning tokens: ${row.reasoningTokens ?? "unreported"}. Finish: ${row.finishReason}.`, "",
      row.output || "(No output)", "", `Mechanical checks: ${JSON.stringify(row.checks ?? {})}`, "",
    ]),
  ]),
];
await writeFile(join(outDir, "report.md"), report.join("\n"));
console.log(JSON.stringify({ event: "benchmark_finished", output: outDir, summary: manifest.summary }));
