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
let _safetyModel = null;
let _coachToolcalls = false;
let _weeklyPlanner = false;
let _memoryAgent = false;
let _reportNarrative = false;
let _memoryRetrieval = false;

function getBot(env) {
  if (_bot) return _bot;
  _model = env.OPENROUTER_MODEL || "nvidia/nemotron-3-nano-30b-a3b:free";
  // HPB/OnePA event scout model (Plan 026). Set EVENT_SCOUT_MODEL=off to disable.
  _scoutModel = env.EVENT_SCOUT_MODEL ?? "perplexity/llama-3.1-sonar-large-128k-online";
  // Safety Layer 2 model (Plan 030). When unset, classifier shares the coaching
  // model. Production should set a paid model — see PRD §5.7.
  _safetyModel = env.SAFETY_MODEL || null;
  // Tool-calling coaching loop (Plan 036). Off unless explicitly enabled on a
  // tool-capable model — verify with scripts/verify-toolcalls.mjs first.
  _coachToolcalls = env.COACH_TOOLCALLS === "on";
  // Proactive weekly planner (Plan 038). Off by default.
  _weeklyPlanner = env.WEEKLY_PLANNER === "on";
  // Long-term memory agent (Plan 040). Off by default.
  _memoryAgent = env.MEMORY_AGENT === "on";
  // Narrative GP report agent (Plan 041). Off by default.
  _reportNarrative = env.REPORT_NARRATIVE === "on";
  // Memory retrieval (Plan 042). Off by default.
  _memoryRetrieval = env.MEMORY_RETRIEVAL === "on";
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
  registerHandlers(_bot, _llm, _model, _allowList, _scoutModel, _safetyModel, _coachToolcalls, _reportNarrative, _memoryRetrieval);
  return _bot;
}

// Idempotency window for Telegram webhook retries. Telegram retries on any
// non-2xx response; without this guard, a transient 500 mid-handler causes the
// same update to be processed twice (e.g. duplicate Week Card broadcasts).
// 5 min is far longer than Telegram's retry window and well below KV's max TTL.
const UPDATE_TTL_SECONDS = 300;

export default {
  async fetch(request, env, ctx) {
    setStorage(makeKvStorage(env.STRIDE_KV));

    // Idempotency: skip updates we've already processed.
    let updateBody = null;
    let updateId = null;
    try {
      const cloned = request.clone();
      updateBody = await cloned.json();
      updateId = updateBody?.update_id ?? null;
    } catch {
      // Malformed body — let webhookCallback handle/log it.
    }

    if (updateId !== null) {
      const key = `update:${updateId}`;
      const seen = await env.STRIDE_KV.get(key);
      if (seen) {
        console.log(JSON.stringify({ event: "webhook_duplicate_skipped", update_id: updateId }));
        return new Response("ok", { status: 200 });
      }
      await env.STRIDE_KV.put(key, "1", { expirationTtl: UPDATE_TTL_SECONDS });
    }

    // Always return 200 to Telegram, even if the handler throws. Otherwise
    // Telegram retries the same update and we double-process replies that
    // already went out before the failure.
    try {
      const bot = getBot(env);
      return await webhookCallback(bot, "cloudflare-mod")(request);
    } catch (err) {
      console.error(JSON.stringify({
        event: "webhook_handler_error",
        update_id: updateId,
        message: err?.message,
        stack: err?.stack,
      }));
      const chatId =
        updateBody?.message?.chat?.id ??
        updateBody?.callback_query?.message?.chat?.id ??
        null;
      if (chatId) {
        try {
          await getBot(env).api.sendMessage(
            chatId,
            "Hmm, my line went quiet for a sec 🌿 Mind trying that again in a moment?",
          );
        } catch (sendErr) {
          console.error(JSON.stringify({
            event: "webhook_error_fallback_failed",
            update_id: updateId,
            chat_id: chatId,
            message: sendErr?.message,
          }));
        }
      }
      return new Response("ok", { status: 200 });
    }
  },

  async scheduled(event, env, ctx) {
    setStorage(makeKvStorage(env.STRIDE_KV));
    const bot = getBot(env);
    ctx.waitUntil(tick(bot, _llm, _model, _weeklyPlanner, _memoryAgent, _reportNarrative));
  },
};
