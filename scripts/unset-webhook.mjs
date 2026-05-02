// Switch Telegram back to long-polling mode (used for local dev).
// Telegram won't deliver updates via getUpdates while a webhook is set.
// Usage: npm run unset-webhook
// (Plan 014)

import "dotenv/config";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error("TELEGRAM_BOT_TOKEN missing in .env");
  process.exit(1);
}

const r = await fetch(`https://api.telegram.org/bot${token}/deleteWebhook`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ drop_pending_updates: false }),
});
const data = await r.json();
console.log(JSON.stringify(data, null, 2));
if (!data.ok) process.exit(1);

console.log("\nLong-polling mode is now active. You can `npm start` locally.");
