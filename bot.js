// Local-dev entrypoint. Long-polling, filesystem storage, in-process scheduler.
// For Cloudflare Workers production deployment, see worker.js. (Plan 014)

import "dotenv/config";
import { Bot } from "grammy";
import OpenAI from "openai";
import { setStorage } from "./storage.js";
import { fsStorage } from "./fsStorage.js";
import { registerHandlers } from "./app.js";
import { startScheduler } from "./scheduler.js";

const {
  TELEGRAM_BOT_TOKEN,
  OPENROUTER_API_KEY,
  OPENROUTER_MODEL,
  ALLOWED_USER_IDS,
} = process.env;

if (!TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN missing in .env");
if (!OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY missing in .env");

const MODEL = OPENROUTER_MODEL || "nvidia/nemotron-3-nano-30b-a3b:free";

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

const bot = new Bot(TELEGRAM_BOT_TOKEN);
registerHandlers(bot, llm, MODEL, allowList);

bot.start();
console.log(`Stride bot running on model ${MODEL}. Press Ctrl+C to stop.`);
startScheduler(bot);
