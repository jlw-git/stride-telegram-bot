// Per-chat I/O. All physical reads/writes go through the storage backend
// set via storage.js (fsStorage in local dev, kvStorage in Workers).
//
// Layout (logical key paths — same in both backends):
//   <chatId>/USER.md             — profile + freeform notes
//   <chatId>/MEMORY.md           — current-day conversation log
//   <chatId>/memory/YYYY-MM-DD.md — archived daily logs
//   <chatId>/state.json          — machine state (scheduler, pending actions, choices)

import { storage } from "./storage.js";

const USER_TEMPLATE = `# USER.md

## Profile
- Name:
- Location:
- Interests:

## Notes
(Things the user has asked Stride to remember go here, one bullet per item.)
`;

function userKey(chatId) {
  return `${chatId}/USER.md`;
}

function memoryKey(chatId) {
  return `${chatId}/MEMORY.md`;
}

function archiveKey(chatId, date) {
  return `${chatId}/memory/${date}.md`;
}

function stateKey(chatId) {
  return `${chatId}/state.json`;
}

function todayStamp() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function freshMemory(date = todayStamp()) {
  return `<!-- started: ${date} -->\n\n# MEMORY.md — conversation log for ${date}\n\n`;
}

export async function ensureChat(chatId) {
  const s = storage();
  if ((await s.read(userKey(chatId))) === null) {
    await s.write(userKey(chatId), USER_TEMPLATE);
  }
  if ((await s.read(memoryKey(chatId))) === null) {
    await s.write(memoryKey(chatId), freshMemory());
  }
}

export async function rolloverIfNewDay(chatId) {
  const s = storage();
  const raw = await s.read(memoryKey(chatId));
  if (raw === null) return;
  const today = todayStamp();
  const m = raw.match(/<!--\s*started:\s*(\d{4}-\d{2}-\d{2})\s*-->/);
  const started = m?.[1];
  if (started && started !== today) {
    // No atomic rename in KV — read+write+delete pattern. Same shape works
    // for FS (we use a higher-level write, not OS rename).
    await s.write(archiveKey(chatId, started), raw);
    await s.write(memoryKey(chatId), freshMemory(today));
  }
}

export async function readUser(chatId) {
  const text = await storage().read(userKey(chatId));
  return text ?? USER_TEMPLATE;
}

export async function readMemory(chatId) {
  return (await storage().read(memoryKey(chatId))) ?? "";
}

const DEFAULT_MAX_EXCHANGES = 20;

export function truncateMemoryForPrompt(text, maxExchanges = DEFAULT_MAX_EXCHANGES) {
  if (!text) return text;
  const parts = text.split(/\n## /);
  const exchanges = parts.slice(1);
  if (exchanges.length <= maxExchanges) return text;

  const header = parts[0];
  const dropped = exchanges.length - maxExchanges;
  const kept = exchanges.slice(-maxExchanges);
  const note = `_[${dropped} earlier exchange${dropped === 1 ? "" : "s"} from today omitted from this prompt]_`;
  return `${header}\n\n${note}\n\n## ${kept.join("\n## ")}`;
}

export async function readMemoryForPrompt(chatId, maxExchanges = DEFAULT_MAX_EXCHANGES) {
  const raw = await readMemory(chatId);
  return truncateMemoryForPrompt(raw, maxExchanges);
}

export async function appendExchange(chatId, userText, assistantText) {
  const s = storage();
  const now = new Date();
  const time = now.toTimeString().slice(0, 5); // HH:MM
  const block = [
    `## ${todayStamp()} ${time}`,
    `**User:** ${userText.replace(/\n/g, "\n> ")}`,
    ``,
    `**Stride:** ${assistantText.replace(/\n/g, "\n> ")}`,
    ``,
    ``,
  ].join("\n");
  const existing = (await s.read(memoryKey(chatId))) || freshMemory();
  await s.write(memoryKey(chatId), existing + block);
}

// Update the Profile section of USER.md from a {name, location, interests}
// payload. Preserves the Notes section if present.
export async function writeUserProfile(chatId, profile) {
  const s = storage();
  const current = (await s.read(userKey(chatId))) ?? USER_TEMPLATE;
  const interests = Array.isArray(profile.interests)
    ? profile.interests.join(", ")
    : profile.interests || "";

  const newProfile = [
    "## Profile",
    `- Name: ${profile.name || ""}`,
    `- Location: ${profile.location || ""}`,
    `- Interests: ${interests}`,
  ].join("\n");

  const updated = current.replace(
    /## Profile[\s\S]*?(?=\n## |\n*$)/,
    newProfile + "\n",
  );
  await s.write(userKey(chatId), updated);
}

// Read the Profile section out of USER.md as a structured object. Used by
// /profile menu rendering and isNewUser. (Plan 012)
export async function readUserProfile(chatId) {
  const text = await readUser(chatId);
  const m = text.match(/## Profile([\s\S]*?)(?=\n## |\n*$)/);
  const section = m ? m[1] : "";
  const pick = (label) => {
    const r = new RegExp(`- ${label}:[ \\t]*([^\\n]*)`);
    const hit = section.match(r);
    return hit ? hit[1].trim() : "";
  };
  const interestsRaw = pick("Interests");
  const interests = interestsRaw
    ? interestsRaw.split(/\s*,\s*/).filter(Boolean)
    : [];
  return { name: pick("Name"), location: pick("Location"), interests };
}

export async function reset(chatId) {
  const s = storage();
  await s.write(userKey(chatId), USER_TEMPLATE);
  await s.write(memoryKey(chatId), freshMemory());
  await s.delete(stateKey(chatId));
}

// True until ALL THREE Profile fields are filled (name, location, interests).
// The structural onboarding gate stays active until each field has content,
// regardless of whether onboarding came via the conversational flow or via
// the /profile menu. (Plan 011 + 012)
export async function isNewUser(chatId) {
  const profile = await readUserProfile(chatId);
  return !profile.name || !profile.location || profile.interests.length === 0;
}

// --- Scheduler & UI state (per-chat state.json) ----------------------------

const EMPTY_STATE = () => ({
  current_goal: null,
  reminders_sent: {},
  last_user_message_at: null,
  last_weekly_nudge_at: null,
  pending_action: null,
  pending_choices: [],
  pick_turn: 0,
});

export async function readState(chatId) {
  const raw = await storage().read(stateKey(chatId));
  if (raw === null) return EMPTY_STATE();
  try {
    return { ...EMPTY_STATE(), ...JSON.parse(raw) };
  } catch {
    return EMPTY_STATE();
  }
}

export async function writeState(chatId, state) {
  await storage().write(stateKey(chatId), JSON.stringify(state, null, 2));
}

export async function setCurrentGoal(chatId, goal) {
  const state = await readState(chatId);
  state.current_goal = goal;
  state.reminders_sent = {};
  await writeState(chatId, state);
}

export async function markReminderSent(chatId, key) {
  const state = await readState(chatId);
  state.reminders_sent[key] = new Date().toISOString();
  await writeState(chatId, state);
}

export async function touchUserMessage(chatId) {
  const state = await readState(chatId);
  state.last_user_message_at = new Date().toISOString();
  await writeState(chatId, state);
}

export async function markWeeklyNudgeSent(chatId) {
  const state = await readState(chatId);
  state.last_weekly_nudge_at = new Date().toISOString();
  await writeState(chatId, state);
}

export async function setPendingChoices(chatId, choices) {
  const state = await readState(chatId);
  state.pending_choices = choices;
  state.pick_turn = (state.pick_turn || 0) + 1;
  await writeState(chatId, state);
  return state.pick_turn;
}

export async function consumePendingChoice(chatId, turn, index) {
  const state = await readState(chatId);
  if (state.pick_turn !== turn) return null;
  const choice = state.pending_choices?.[index];
  if (!choice) return null;
  state.pending_choices = [];
  await writeState(chatId, state);
  return choice;
}

export async function setPendingAction(chatId, action) {
  const state = await readState(chatId);
  state.pending_action = action;
  await writeState(chatId, state);
}

export async function clearPendingAction(chatId) {
  const state = await readState(chatId);
  state.pending_action = null;
  await writeState(chatId, state);
}

// Used by the scheduler to scan all active chats on each tick.
export async function listChats() {
  return storage().listChats();
}
