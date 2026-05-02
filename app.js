// Wires up grammy command, callback, and message handlers around a Bot
// instance + an OpenAI-compatible LLM client. Used by both:
//   - bot.js   (local long-polling entrypoint)
//   - worker.js (Cloudflare Worker entrypoint with webhooks)
// Setup is idempotent — call once per Bot instance.

import { InlineKeyboard, InputFile } from "grammy";
import {
  ensureChat,
  rolloverIfNewDay,
  appendExchange,
  writeUserProfile,
  readUserProfile,
  reset,
  setCurrentGoal,
  touchUserMessage,
  readState,
  setPendingAction,
  clearPendingAction,
  setPendingChoices,
  consumePendingChoice,
} from "./chatStore.js";
import { buildSystemPrompt } from "./prompts.js";
import { extract, formatCard, buildIcs, nextOccurrence } from "./weekCard.js";
import { triggers as crisisTriggers, CRISIS_RESPONSE } from "./crisisFilter.js";

// Turn an activity label into a safe, descriptive filename stem.
// Examples: "15-min evening walk" → "15-min-evening-walk", "Morning yoga 🧘" → "morning-yoga".
// Caps at 60 chars so the rendered filename stays readable on mobile. (Plan 010)
function slugifyActivity(activity) {
  const slug = String(activity || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "stride-activity";
}

const START_MESSAGE =
  "Hi 🌿 I'm Stride, your weekly movement coach.\n\n" +
  "Once a week (about 5 minutes), we'll pick one small, doable activity together — and I'll send it to your calendar with a reminder.\n\n" +
  "Say hi whenever you're ready. Use /reset any time to start fresh.";

const PROFILE_MENU = () =>
  new InlineKeyboard()
    .text("✏️ Name", "edit_name")
    .text("📍 Neighbourhood", "edit_location")
    .row()
    .text("🎯 Interests", "edit_interests")
    .row()
    .text("Done", "profile_done");

function formatProfile(profile) {
  const interests = profile.interests.length ? profile.interests.join(", ") : "(none yet)";
  return [
    "📋 *Your profile*",
    "",
    `• Name: ${profile.name || "_(not set)_"}`,
    `• Neighbourhood: ${profile.location || "_(not set)_"}`,
    `• Interests: ${interests}`,
    "",
    "What would you like to update?",
  ].join("\n");
}

async function applyPendingEdit(chatId, action, text) {
  const current = await readUserProfile(chatId);
  if (action === "edit_name") {
    current.name = text.trim();
  } else if (action === "edit_location") {
    current.location = text.trim();
  } else if (action === "edit_interests") {
    current.interests = text
      .split(/\s*,\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  await writeUserProfile(chatId, current);
  await clearPendingAction(chatId);
  return current;
}

// Core message-processing pipeline. Called by both bot.on("message:text")
// (typed input) and the pick:* callback handler (button taps). (Plan 013)
export async function processUserText(ctx, chatId, userText, llm, model) {
  await ensureChat(chatId);
  await rolloverIfNewDay(chatId);
  // Update last-active stamp BEFORE the LLM call so the weekly-nudge
  // scheduler treats engagement as engagement even if the model fails. (Plan 009)
  await touchUserMessage(chatId);

  // Profile-edit intercept (plan 012).
  const state = await readState(chatId);
  if (state.pending_action) {
    const updated = await applyPendingEdit(chatId, state.pending_action, userText);
    await ctx.reply(formatProfile(updated), {
      parse_mode: "Markdown",
      reply_markup: PROFILE_MENU(),
    });
    return;
  }

  // Crisis pre-filter — deterministic short-circuit. (Plan 003 / DT7)
  if (crisisTriggers(userText)) {
    await ctx.reply(CRISIS_RESPONSE);
    await appendExchange(
      chatId,
      userText,
      `[CRISIS_FILTER_TRIGGERED]\n${CRISIS_RESPONSE}`,
    );
    return;
  }

  await ctx.replyWithChatAction("typing");

  let assistantText = "";
  try {
    const system = await buildSystemPrompt(chatId);
    const params = {
      model,
      // 4096 leaves headroom for reasoning models that consume tokens "thinking"
      // before emitting visible content. (Plan 006/007)
      max_tokens: 4096,
      reasoning: { effort: "low" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: userText },
      ],
    };
    const completion = await llm.chat.completions.create(params);
    assistantText = completion.choices[0]?.message?.content?.trim() || "";

    if (!assistantText) {
      console.warn("Empty completion, retrying once:", {
        finish_reason: completion.choices[0]?.finish_reason,
        usage: completion.usage,
        raw_message: completion.choices[0]?.message,
      });
      const retry = await llm.chat.completions.create(params);
      assistantText = retry.choices[0]?.message?.content?.trim() || "";
      if (!assistantText) {
        console.warn("Retry also empty:", {
          finish_reason: retry.choices[0]?.finish_reason,
          raw_message: retry.choices[0]?.message,
        });
      }
    }
  } catch (err) {
    console.error("OpenRouter error:", err);
    await ctx.reply("Sorry, I hit a snag reaching my brain. Mind sending that again?");
    return;
  }

  if (!assistantText) {
    await ctx.reply(
      "Sorry, my brain stalled on that one 🌿 Could you rephrase, or try again in a moment?",
    );
    return;
  }

  const { card, onboard, buttons, cleaned } = extract(assistantText);

  if (onboard) {
    await writeUserProfile(chatId, onboard);
  }
  await appendExchange(chatId, userText, assistantText);

  let buttonKeyboard = null;
  if (buttons.length > 0) {
    const turn = await setPendingChoices(chatId, buttons);
    buttonKeyboard = new InlineKeyboard();
    buttons.forEach((label, i) => {
      buttonKeyboard.text(label, `pick:${turn}:${i}`).row();
    });
  }

  if (cleaned) {
    const opts = { parse_mode: "Markdown" };
    if (buttonKeyboard && !card) opts.reply_markup = buttonKeyboard;
    await ctx.reply(cleaned, opts).catch(async () => {
      const plain = { ...opts };
      delete plain.parse_mode;
      await ctx.reply(cleaned, plain);
    });
  }

  if (card) {
    await ctx.reply(formatCard(card), { parse_mode: "Markdown" });

    const scheduled = nextOccurrence(card.day, card.time);
    if (scheduled) {
      const yyyy = scheduled.getFullYear();
      const mm = String(scheduled.getMonth() + 1).padStart(2, "0");
      const dd = String(scheduled.getDate()).padStart(2, "0");
      await setCurrentGoal(chatId, {
        activity: card.activity,
        day: card.day,
        time: card.time,
        scheduled_iso: scheduled.toISOString(),
        scheduled_date: `${yyyy}-${mm}-${dd}`,
        card_sent_at: new Date().toISOString(),
      });
    } else {
      console.warn(
        `Could not resolve scheduled time from card.day="${card.day}" card.time="${card.time}" — reminders skipped for this goal.`,
      );
    }

    await ctx.reply(
      "All set 🌿\n\n" +
        "Tap the calendar file below to save it with a 30-min reminder.\n\n" +
        "Message me anytime — when plans change, after the activity to share how it went, or to start next week's check-in.",
    );

    const ics = buildIcs(card);
    if (ics) {
      const filename = `${slugifyActivity(card.activity)}.ics`;
      await ctx.replyWithDocument(new InputFile(ics, filename), {
        caption: "📥 Add to your calendar",
      });
    }
  }
}

// Wire all command, callback, and message handlers onto a freshly-created Bot.
// llm + model are passed in so both local and Workers entrypoints can pick
// their own (different env-var sources, different secret stores).
export function registerHandlers(bot, llm, model, allowList) {
  bot.use(async (ctx, next) => {
    if (!allowList) return next();
    const id = String(ctx.from?.id ?? "");
    if (!allowList.has(id)) {
      await ctx.reply("Sorry, this bot is in private beta.");
      return;
    }
    return next();
  });

  bot.command("start", async (ctx) => {
    await ensureChat(ctx.chat.id);
    await ctx.reply(START_MESSAGE);
  });

  bot.command("reset", async (ctx) => {
    await reset(ctx.chat.id);
    await ctx.reply("All cleared 🌱 Say hi whenever you'd like to start fresh.");
  });

  bot.command("profile", async (ctx) => {
    await ensureChat(ctx.chat.id);
    await clearPendingAction(ctx.chat.id);
    const profile = await readUserProfile(ctx.chat.id);
    await ctx.reply(formatProfile(profile), {
      parse_mode: "Markdown",
      reply_markup: PROFILE_MENU(),
    });
  });

  bot.command("interests", async (ctx) => {
    await ensureChat(ctx.chat.id);
    await setPendingAction(ctx.chat.id, "edit_interests");
    const profile = await readUserProfile(ctx.chat.id);
    const current = profile.interests.length ? profile.interests.join(", ") : "(none yet)";
    await ctx.reply(
      `Current interests: ${current}\n\nSend me a comma-separated list to replace them — e.g. *Walking, Yoga, Cycling*.`,
      { parse_mode: "Markdown" },
    );
  });

  bot.callbackQuery("edit_name", async (ctx) => {
    await setPendingAction(ctx.chat.id, "edit_name");
    await ctx.editMessageText("Send me your new name.");
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery("edit_location", async (ctx) => {
    await setPendingAction(ctx.chat.id, "edit_location");
    await ctx.editMessageText(
      "Which neighbourhood are you in? (e.g. Tampines, Clementi, Pasir Ris)",
    );
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery("edit_interests", async (ctx) => {
    await setPendingAction(ctx.chat.id, "edit_interests");
    await ctx.editMessageText(
      "Send a comma-separated list of activities you're into — e.g. Walking, Yoga, Cycling.",
    );
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery("profile_done", async (ctx) => {
    await clearPendingAction(ctx.chat.id);
    await ctx.editMessageText("All saved 🌿");
    await ctx.answerCallbackQuery();
  });

  bot.on("message:text", async (ctx) => {
    await processUserText(ctx, ctx.chat.id, ctx.message.text, llm, model);
  });

  // Inline-keyboard quick-reply taps. (Plan 013 / DT16)
  bot.callbackQuery(/^pick:(\d+):(\d+)$/, async (ctx) => {
    const turn = parseInt(ctx.match[1], 10);
    const index = parseInt(ctx.match[2], 10);
    const chatId = ctx.chat.id;
    const choice = await consumePendingChoice(chatId, turn, index);
    if (!choice) {
      await ctx.answerCallbackQuery({ text: "That choice has expired.", show_alert: false });
      return;
    }
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    await ctx.answerCallbackQuery();
    await ctx.reply(`✓ ${choice}`);
    await processUserText(ctx, chatId, choice, llm, model);
  });

  bot.catch((err) => console.error("Bot error:", err));
}
