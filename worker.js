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

import { webhookCallback } from "grammy";
import { createTelegramBot } from "./telegramBot.js";
import OpenAI from "openai";
import { setStorage } from "./storage.js";
import { makeKvStorage } from "./kvStorage.js";
import { setBundledPrompts } from "./prompts.js";
import { AGENTS_MD, SOUL_MD } from "./bundledPrompts.js";
import { registerHandlers } from "./app.js";
import { tick } from "./scheduler.js";
import { coachingConfigFromEnv } from "./coachConfig.js";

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
  const coaching = coachingConfigFromEnv(env);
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
  const bot = createTelegramBot(env.TELEGRAM_BOT_TOKEN, {
    botInfo: env.BOT_INFO ? JSON.parse(env.BOT_INFO) : undefined,
  });
  registerHandlers(bot, _llm, _model, _allowList, _scoutModel, _safetyModel, _coachToolcalls, _reportNarrative, _memoryRetrieval, coaching);
  _bot = bot;
  return _bot;
}

// Remember recent Telegram retries across Worker invocations. KV get/put is
// not atomic across isolates; the local map below also coalesces concurrent
// deliveries within this isolate before either can read an absent KV claim.
const UPDATE_TTL_SECONDS = 300;
const inFlightUpdates = new Map();

// Keep error recovery in the same promise as the update so waitUntil also
// protects the fallback delivery if Telegram disconnects. Await actual work:
// grammY's default 10s timer rejects without cancelling the handler, and can
// report a failure while our bounded safety/coaching calls are still running.
async function handleWebhook(request, env, updateBody, updateId) {
  try {
    const bot = getBot(env);
    return await webhookCallback(bot, "cloudflare-mod", {
      timeoutMilliseconds: Infinity,
    })(request);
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
}

async function claimAndHandleWebhook(request, env, updateBody, updateId) {
  if (updateId !== null) {
    try {
      const key = `update:${updateId}`;
      const seen = await env.STRIDE_KV.get(key);
      if (seen) {
        console.log(JSON.stringify({ event: "webhook_duplicate_skipped", update_id: updateId }));
        return new Response("ok", { status: 200 });
      }
      await env.STRIDE_KV.put(key, "1", { expirationTtl: UPDATE_TTL_SECONDS });
    } catch (err) {
      // No handler side effects have started. Leave Telegram free to retry
      // after storage recovers instead of acknowledging an unprocessed turn.
      console.error(JSON.stringify({
        event: "webhook_claim_error",
        update_id: updateId,
        message: err?.message,
      }));
      return new Response("retry", { status: 503 });
    }
  }
  return await handleWebhook(request, env, updateBody, updateId);
}

export default {
  async fetch(request, env, ctx) {
    // Authenticate before body parsing, storage, deduplication or error replies.
    const secret = env.TELEGRAM_WEBHOOK_SECRET;
    if (typeof secret !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
      return new Response("Webhook unavailable", { status: 503 });
    }
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
      return new Response("Forbidden", { status: 403 });
    }
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
    }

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

    let handled = updateId !== null ? inFlightUpdates.get(updateId) : null;
    if (!handled) {
      // Publish the promise synchronously before starting claim I/O. A duplicate
      // joins its result, including a retryable failure, rather than sending an
      // early 200 while the original request might still fail to claim its turn.
      handled = Promise.resolve()
        .then(() => claimAndHandleWebhook(request, env, updateBody, updateId))
        .finally(() => {
          if (updateId !== null && inFlightUpdates.get(updateId) === handled) {
            inFlightUpdates.delete(updateId);
          }
        });
      if (updateId !== null) inFlightUpdates.set(updateId, handled);
    }

    // Await completion (including the 200-on-error recovery) and give in-flight
    // work disconnect grace. Returning 200 immediately would put the entire
    // multi-call pipeline inside Workers' 30s post-response waitUntil limit.
    ctx.waitUntil(handled);
    // Coalesced requests share the work, but must each own a consumable body.
    return (await handled).clone();
  },

  async scheduled(event, env, ctx) {
    setStorage(makeKvStorage(env.STRIDE_KV));
    const bot = getBot(env);
    ctx.waitUntil(tick(bot, _llm, _model, _weeklyPlanner, _memoryAgent, _reportNarrative));
  },
};
