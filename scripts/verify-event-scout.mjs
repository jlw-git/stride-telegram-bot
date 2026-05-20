#!/usr/bin/env node
// Verify which web-search-capable OpenRouter model works for the event scout
// (Plan 031). Run before setting EVENT_SCOUT_MODEL — picks the right model
// instead of guessing a name in wrangler.toml.
//
// Usage:
//   node scripts/verify-event-scout.mjs              # tries known candidates
//   node scripts/verify-event-scout.mjs --model X    # also tries X
//
// Cost: ~3-5 LLM calls per run. Not for CI; run manually before deploy.

import "dotenv/config";
import OpenAI from "openai";

const { OPENROUTER_API_KEY } = process.env;
if (!OPENROUTER_API_KEY) {
  console.error("OPENROUTER_API_KEY missing in .env");
  process.exit(1);
}

const CANDIDATES = [
  "perplexity/llama-3.1-sonar-large-128k-online",
  "perplexity/sonar",
  "perplexity/sonar-pro",
];

const extraIdx = process.argv.indexOf("--model");
if (extraIdx !== -1 && process.argv[extraIdx + 1]) {
  CANDIDATES.unshift(process.argv[extraIdx + 1]);
}

const SYSTEM = `You are a Singapore group fitness event finder.
Find 1-2 specific upcoming group fitness or wellness events in Singapore.

Reply using ONLY this format — no preamble:
🏃 [Event name]
📅 [Date and time]
📍 [Venue name]
🔗 [Direct URL]

If no relevant upcoming events exist, reply with exactly: NO_EVENTS`;

const QUERY = "Upcoming group cycling events in Singapore this month";

const llm = new OpenAI({
  apiKey: OPENROUTER_API_KEY,
  baseURL: "https://openrouter.ai/api/v1",
  defaultHeaders: {
    "HTTP-Referer": "https://github.com/jlw-git/stride-telegram-bot",
    "X-Title": "Stride Event Scout Verifier",
  },
});

function isValid(text) {
  if (!text || text.length > 400) return false;
  if (text.startsWith("NO_EVENTS")) return true; // valid empty-result signal
  return text.includes("📅") && text.includes("🔗");
}

async function tryModel(model) {
  const start = Date.now();
  try {
    const completion = await llm.chat.completions.create({
      model,
      max_tokens: 200,
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: QUERY },
      ],
    });
    const text = completion.choices[0]?.message?.content?.trim() ?? "";
    const ms = Date.now() - start;
    const ok = isValid(text);
    const sigil = ok ? "✓" : "✗";
    console.log(`${sigil} ${model}  (${ms}ms)`);
    console.log(`   ${text.slice(0, 200).replace(/\n/g, "\n   ")}`);
    console.log();
    return ok;
  } catch (err) {
    const status = err.status ?? err.response?.status ?? "?";
    console.log(`✗ ${model}  (HTTP ${status})`);
    console.log(`   ${err.message?.slice(0, 200) ?? err}`);
    console.log();
    return false;
  }
}

let anyPassed = false;
for (const model of CANDIDATES) {
  if (await tryModel(model)) anyPassed = true;
}

if (anyPassed) {
  console.log("Set EVENT_SCOUT_MODEL to a passing candidate, then redeploy.");
  process.exit(0);
} else {
  console.log("No candidate passed. Check OpenRouter dashboard for current");
  console.log("web-search-capable model names; pass via --model <name>.");
  process.exit(1);
}
