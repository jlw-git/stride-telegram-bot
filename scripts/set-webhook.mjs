// One-shot: point Telegram at the deployed Worker URL.
// Usage: npm run set-webhook -- https://stride-telegram-bot.<your-subdomain>.workers.dev
// (Plan 014)

import "dotenv/config";

const token = process.env.TELEGRAM_BOT_TOKEN;
const url = process.argv[2];

if (!token) {
  console.error("TELEGRAM_BOT_TOKEN missing in .env");
  process.exit(1);
}
if (!url || !url.startsWith("https://")) {
  console.error("Usage: npm run set-webhook -- https://<your-worker-url>");
  process.exit(1);
}

const r = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    url,
    // Drop pending updates so we don't replay backlog from when long-polling was active.
    drop_pending_updates: true,
    allowed_updates: ["message", "callback_query"],
  }),
});
const data = await r.json();
console.log(JSON.stringify(data, null, 2));
if (!data.ok) process.exit(1);

const info = await (
  await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`)
).json();
console.log("\nWebhook info:");
console.log(JSON.stringify(info.result, null, 2));
