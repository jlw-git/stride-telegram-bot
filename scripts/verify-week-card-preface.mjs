#!/usr/bin/env node
// Regression check: when the model emits visible text before a Week Card JSON
// block (notably the coping-plan if/then sentences), the document caption must
// include that visible text. Otherwise the app silently hides the coping plan.

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setStorage } from "../storage.js";
import { fsStorage } from "../fsStorage.js";
import { processUserText } from "../app.js";
import { ensureChat, writeUserProfile, readState, setPendingChoices } from "../chatStore.js";

setStorage(fsStorage);

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}`);
    console.log(`      expected: ${JSON.stringify(expected)}`);
    console.log(`      actual:   ${JSON.stringify(actual)}`);
  }
}

const chatId = -910061101;
await rm(join(process.cwd(), "sessions", String(chatId)), { recursive: true, force: true });
await ensureChat(chatId);
await writeUserProfile(chatId, {
  name: "J",
  location: "Bedok",
  interests: ["Stretching"],
  motivation: "More energy",
  ttmStage: "Preparation",
  ablationArm: "A",
});
await setPendingChoices(chatId, ["Old choice"]);

const visiblePreface =
  "If it rains, then do this at home — so you still get to check it off. " +
  "And if you're just not feeling it on the day, five gentle minutes still counts.";

const mockLlm = {
  chat: {
    completions: {
      async create(params) {
        if (params.response_format?.type === "json_object") {
          return { choices: [{ message: { content: '{"category":0,"level":"L0"}' } }] };
        }
        return {
          choices: [{
            message: {
              content:
                `${visiblePreface}\n\n` +
                "```json\n" +
                '{"activity":"home stretching","duration":"10 min","day":"Saturday","time":"8am","location":"Home","benefit":"A quick stretch can help your energy feel steadier."}' +
                "\n```",
            },
          }],
        };
      },
    },
  },
};

const sent = [];
const ctx = {
  chat: { id: chatId },
  from: { id: chatId },
  async reply(text, opts = {}) {
    sent.push({ type: "reply", text: String(text), buttons: Boolean(opts.reply_markup) });
  },
  async replyWithChatAction() {},
  async replyWithDocument(file, opts = {}) {
    sent.push({ type: "document", filename: file?.filename, caption: opts.caption ?? "", keyboard: opts.reply_markup?.inline_keyboard });
  },
};

try {
  await processUserText(ctx, chatId, "rain", mockLlm, "mock-model", "off", "mock-safety", false, {
    reportNarrative: false,
    retrieval: false,
  });

  const doc = sent.find((m) => m.type === "document");
  check("Week Card sent as document", Boolean(doc), true);
  const visibleText = sent.map((m) => m.caption || m.text).join("\n");
  check("coping preface remains visible in caption or overflow", visibleText.includes(visiblePreface.replace(/'/g, "&#39;")), true);
  check("document caption includes card details", doc?.caption.includes("<b>home stretching</b>"), true);
  check("no extra confidence question follows the card", sent.at(-1)?.type, "document");
  check("fit choices are attached to the calendar itself", doc?.keyboard?.length, 3);
  const state = await readState(chatId);
  check("confidence prompt state set", state.pending_action, "await_confidence");
  check("typed replies clear stale quick-reply choices", state.pending_choices, []);
} finally {
  await rm(join(process.cwd(), "sessions", String(chatId)), { recursive: true, force: true });
}

console.log(`${passed}`);
process.exit(failed ? 1 : 0);
