// Local-dev entrypoint. Long-polling, filesystem storage, in-process scheduler.
// For Cloudflare Workers production deployment, see worker.js. (Plan 014)

import "dotenv/config";
import { createTelegramBot, POLLING_TIMEOUT_SECONDS } from "./telegramBot.js";
import OpenAI from "openai";
import { setStorage } from "./storage.js";
import { fsStorage } from "./fsStorage.js";
import { registerHandlers } from "./app.js";
import { startScheduler } from "./scheduler.js";
import { coachingConfigFromEnv } from "./coachConfig.js";

const {
  TELEGRAM_BOT_TOKEN,
  OPENROUTER_API_KEY,
  OPENROUTER_MODEL,
  ALLOWED_USER_IDS,
  EVENT_SCOUT_MODEL,
  SAFETY_MODEL,
  COACH_TOOLCALLS,
  WEEKLY_PLANNER,
  MEMORY_AGENT,
  REPORT_NARRATIVE,
  MEMORY_RETRIEVAL,
} = process.env;

if (!TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN missing in .env");
if (!OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY missing in .env");

const MODEL = OPENROUTER_MODEL || "nvidia/nemotron-3-nano-30b-a3b:free";
// HPB/OnePA event scout model (Plan 026). Uses a web-search-capable model via
// OpenRouter. Set EVENT_SCOUT_MODEL=off to disable the feature.
const SCOUT_MODEL = EVENT_SCOUT_MODEL ?? "perplexity/llama-3.1-sonar-large-128k-online";
// Safety Layer 2 + check-in classifier model (Plan 030). When unset, falls
// back to MODEL. Production should run a paid model — see PRD §5.7.
const SAFETY_MODEL_RESOLVED = SAFETY_MODEL || null;
// Tool-calling coaching loop (Plan 036). Off by default — the model must
// support tool calls; verify with scripts/verify-toolcalls.mjs before flipping
// COACH_TOOLCALLS=on in production.
const COACH_TOOLCALLS_ON = COACH_TOOLCALLS === "on";
// Proactive weekly planner (Plan 038). Off by default — reasons over history to
// decide whether/what to nudge, with fatigue backoff.
const WEEKLY_PLANNER_ON = WEEKLY_PLANNER === "on";
// Long-term memory agent (Plan 040). Off by default — distils the chat log into
// durable USER.md Notes ~once a day.
const MEMORY_AGENT_ON = MEMORY_AGENT === "on";
// Narrative GP report agent (Plan 041). Off by default — adds a plain-English
// clinical summary alongside the PDF report.
const REPORT_NARRATIVE_ON = REPORT_NARRATIVE === "on";
// Memory retrieval (Plan 042). Off by default — injects the most relevant past
// exchange into the prompt for the current message.
const MEMORY_RETRIEVAL_ON = MEMORY_RETRIEVAL === "on";

const allowList = ALLOWED_USER_IDS
  ? new Set(ALLOWED_USER_IDS.split(",").map((s) => s.trim()).filter(Boolean))
  : null;

setStorage(fsStorage);

const llm = new OpenAI({
  apiKey: OPENROUTER_API_KEY,
  baseURL: "https://openrouter.ai/api/v1",
  defaultHeaders: {
    "HTTP-Referer": "https://github.com/jlw-git/stride-telegram-bot",
    "X-Title": "Stride Telegram Bot",
  },
});

const bot = createTelegramBot(TELEGRAM_BOT_TOKEN);
registerHandlers(bot, llm, MODEL, allowList, SCOUT_MODEL, SAFETY_MODEL_RESOLVED, COACH_TOOLCALLS_ON, REPORT_NARRATIVE_ON, MEMORY_RETRIEVAL_ON, coachingConfigFromEnv(process.env));

bot.start({ timeout: POLLING_TIMEOUT_SECONDS });
console.log(
  `Stride bot running on model ${MODEL}` +
    (SAFETY_MODEL_RESOLVED ? ` (safety: ${SAFETY_MODEL_RESOLVED})` : "") +
    (COACH_TOOLCALLS_ON ? " (tool-calling: on)" : "") +
    `. Press Ctrl+C to stop.`,
);
startScheduler(bot, llm, MODEL, WEEKLY_PLANNER_ON, MEMORY_AGENT_ON, REPORT_NARRATIVE_ON);
