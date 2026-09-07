import { Bot } from "grammy";

// Keep every Telegram request (including response bodies) bounded. grammY's
// default is 500s, so a stuck typing indicator could hold the per-chat lock.
const TELEGRAM_TIMEOUT_SECONDS = 15;
export const POLLING_TIMEOUT_SECONDS = 10;

export function createTelegramBot(token, options = {}) {
  return new Bot(token, {
    ...options,
    client: { ...options.client, timeoutSeconds: TELEGRAM_TIMEOUT_SECONDS },
  });
}
