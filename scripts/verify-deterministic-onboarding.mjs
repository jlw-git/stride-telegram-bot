#!/usr/bin/env node
// Regression check: early onboarding turns (name/location/interests/motivation)
// are deterministic and do not depend on the coaching LLM. A transient upstream
// error should not break the "What should I call you?" → name path.

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setStorage } from "../storage.js";
import { fsStorage } from "../fsStorage.js";
import { processUserText } from "../app.js";
import { readUserProfile, readState } from "../chatStore.js";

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

const chatId = -910061202;
await rm(join(process.cwd(), "sessions", String(chatId)), { recursive: true, force: true });

let llmCalls = 0;
const explodingLlm = {
  chat: {
    completions: {
      async create() {
        llmCalls++;
        throw new Error("coaching LLM should not be called during deterministic onboarding");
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
    sent.push({ type: "document", filename: file?.filename, caption: opts.caption ?? "" });
  },
};

async function send(text) {
  await processUserText(ctx, chatId, text, explodingLlm, "mock-model", "off", "mock-safety", false, {
    reportNarrative: false,
    retrieval: false,
  });
}

try {
  await send("Hi");
  check("greeting asks for name", sent.at(-1)?.text.includes("What should I call you?"), true);

  await send("Ok");
  let profile = await readUserProfile(chatId);
  check("'Ok' is not saved as a name", profile.name, "");
  check("'Ok' re-asks for name", sent.at(-1)?.text.includes("What should I call you?"), true);

  await send("J");
  profile = await readUserProfile(chatId);
  check("name saved deterministically", profile.name, "J");
  check("after name, asks neighbourhood", sent.at(-1)?.text.includes("Which neighbourhood"), true);

  await send("Bedok");
  profile = await readUserProfile(chatId);
  check("location saved deterministically", profile.location, "Bedok");
  check("after location, activity buttons sent", sent.at(-1)?.buttons, true);

  await send("Running, Yoga");
  profile = await readUserProfile(chatId);
  check("comma-separated interests saved separately", profile.interests, ["Running", "Yoga"]);
  check("after interests, motivation buttons sent", sent.at(-1)?.buttons, true);

  await send("More energy");
  profile = await readUserProfile(chatId);
  const state = await readState(chatId);
  check("motivation saved deterministically", profile.motivation, "More energy");
  check("profile complete after motivation", Boolean(profile.name && profile.location && profile.interests.length && profile.motivation), true);
  check("capacity buttons sent after onboarding", sent.at(-1)?.buttons, true);
  check("capacity choices stored", state.pending_choices, ["Packed week", "Some room", "Pretty open"]);
  check("awaiting capacity state set", state.pending_action, "await_capacity");

  await send("Some room");
  const stateAfterCapacity = await readState(chatId);
  check("capacity answer returns activity buttons", sent.at(-1)?.buttons, true);
  check("capacity state cleared after activity menu", stateAfterCapacity.pending_action, null);
  check("activity choices replace capacity choices", stateAfterCapacity.pending_choices, ["15-min easy run", "Bedok jog – 20 min", "10-min recovery walk"]);
  check("no LLM calls during onboarding", llmCalls, 0);
} finally {
  await rm(join(process.cwd(), "sessions", String(chatId)), { recursive: true, force: true });
}

console.log(`${passed}`);
process.exit(failed ? 1 : 0);
