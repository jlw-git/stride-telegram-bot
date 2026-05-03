// Cloudflare Workers entrypoint.
//
// fetch:     Telegram webhook POSTs land here. Each request is one inbound
//            update. We hand it to grammy via webhookCallback.
// scheduled: Worker cron (every 15 min, configured in wrangler.toml). Calls
//            the same scheduler.tick() the local bot uses, so reminders fire
//            without depending on a long-running process.
//
// The Bot and OpenAI client are cached at module scope across requests within
// the same Worker isolate (avoids re-running registerHandlers for every turn).
// (Plan 014)

import { Bot, webhookCallback } from "grammy";
import OpenAI from "openai";
import { setStorage } from "./storage.js";
import { makeKvStorage } from "./kvStorage.js";
import { setBundledPrompts } from "./prompts.js";
import { AGENTS_MD, SOUL_MD } from "./bundledPrompts.js";
import { registerHandlers } from "./app.js";
import { tick } from "./scheduler.js";

setBundledPrompts({ agents: AGENTS_MD, soul: SOUL_MD });

let _bot = null;
let _llm = null;
let _model = null;
let _allowList = null;
let _scoutModel = null;

function getBot(env) {
  if (_bot) return _bot;
  _model = env.OPENROUTER_MODEL || "nvidia/nemotron-3-nano-30b-a3b:free";
  // HPB/OnePA event scout model (Plan 026). Set EVENT_SCOUT_MODEL=off to disable.
  _scoutModel = env.EVENT_SCOUT_MODEL ?? "perplexity/llama-3.1-sonar-large-128k-online";
  _allowList = env.ALLOWED_USER_IDS
    ? new Set(
        env.ALLOWED_USER_IDS.split(",").map((s) => s.trim()).filter(Boolean),
      )
    : null;
  _llm = new OpenAI({
    apiKey: env.OPENROUTER_API_KEY,
    baseURL: "https://openrouter.ai/api/v1",
    defaultHeaders: {
      "HTTP-Referer": "https://github.com/jlw-git/stride-telegram-bot",
      "X-Title": "Stride Telegram Bot",
    },
  });
  // botInfo speeds up cold starts (skips a getMe call on first webhook).
  _bot = new Bot(env.TELEGRAM_BOT_TOKEN, {
    botInfo: env.BOT_INFO ? JSON.parse(env.BOT_INFO) : undefined,
  });
  registerHandlers(_bot, _llm, _model, _allowList, _scoutModel);
  return _bot;
}

export default {
  async fetch(request, env, ctx) {
    setStorage(makeKvStorage(env.STRIDE_KV));
    const bot = getBot(env);
    return webhookCallback(bot, "cloudflare-mod")(request);
  },

  async scheduled(event, env, ctx) {
    setStorage(makeKvStorage(env.STRIDE_KV));
    const bot = getBot(env);
    ctx.waitUntil(tick(bot));
  },
};
