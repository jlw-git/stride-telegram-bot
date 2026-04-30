// Per-chat I/O for USER.md and MEMORY.md, with lazy daily rollover.
// Layout:
//   sessions/<chatId>/USER.md             — profile + freeform notes
//   sessions/<chatId>/MEMORY.md           — current-day conversation log
//   sessions/<chatId>/memory/YYYY-MM-DD.md — archived daily logs

import { readFile, writeFile, mkdir, rename, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SESSIONS_DIR = join(__dirname, "sessions");

const USER_TEMPLATE = `# USER.md

## Profile
- Name:
- Location:
- Interests:

## Notes
(Things the user has asked Stride to remember go here, one bullet per item.)
`;

function chatDir(chatId) {
  return join(SESSIONS_DIR, String(chatId));
}

function userPath(chatId) {
  return join(chatDir(chatId), "USER.md");
}

function memoryPath(chatId) {
  return join(chatDir(chatId), "MEMORY.md");
}

function archiveDir(chatId) {
  return join(chatDir(chatId), "memory");
}

function statePath(chatId) {
  return join(chatDir(chatId), "state.json");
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
  await mkdir(archiveDir(chatId), { recursive: true });
  if (!existsSync(userPath(chatId))) {
    await writeFile(userPath(chatId), USER_TEMPLATE);
  }
  if (!existsSync(memoryPath(chatId))) {
    await writeFile(memoryPath(chatId), freshMemory());
  }
}

export async function rolloverIfNewDay(chatId) {
  if (!existsSync(memoryPath(chatId))) return;
  const today = todayStamp();
  const raw = await readFile(memoryPath(chatId), "utf8");
  const m = raw.match(/<!--\s*started:\s*(\d{4}-\d{2}-\d{2})\s*-->/);
  const started = m?.[1];
  if (started && started !== today) {
    const archived = join(archiveDir(chatId), `${started}.md`);
    await rename(memoryPath(chatId), archived);
    await writeFile(memoryPath(chatId), freshMemory(today));
  }
}

export async function readUser(chatId) {
  return readFile(userPath(chatId), "utf8");
}

export async function readMemory(chatId) {
  try {
    return await readFile(memoryPath(chatId), "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return "";
    throw err;
  }
}

// Memory shaped for the system prompt: keep only the last `maxExchanges`
// `## YYYY-MM-DD HH:MM` blocks. Prevents the prompt from ballooning on
// chatty days. The on-disk file is untouched — this is a read-time concern.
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
  const existing = await readMemory(chatId);
  const base = existing || freshMemory();
  await writeFile(memoryPath(chatId), base + block);
}

// Update the Profile section of USER.md from an onboarding payload
// {name, location, interests:[...]}. Preserves the Notes section if present.
export async function writeUserProfile(chatId, profile) {
  const current = await readUser(chatId);
  const interests = Array.isArray(profile.interests)
    ? profile.interests.join(", ")
    : profile.interests || "";

  const newProfile = [
    "## Profile",
    `- Name: ${profile.name || ""}`,
    `- Location: ${profile.location || ""}`,
    `- Interests: ${interests}`,
  ].join("\n");

  // Replace the existing Profile section (up to the next H2 or EOF).
  const updated = current.replace(
    /## Profile[\s\S]*?(?=\n## |\n*$)/,
    newProfile + "\n"
  );

  await writeFile(userPath(chatId), updated);
}

export async function reset(chatId) {
  await mkdir(archiveDir(chatId), { recursive: true });
  await writeFile(userPath(chatId), USER_TEMPLATE);
  await writeFile(memoryPath(chatId), freshMemory());
  await rm(statePath(chatId), { force: true });
}

// --- Scheduler state (per-chat state.json) ----------------------------------
// Machine-managed state for the scheduler (plan 009). Separate file from the
// human-facing USER.md / MEMORY.md so the scheduler can parse it reliably.
//
// Schema:
//   {
//     "current_goal": {
//       "activity": string,
//       "day": string,            // raw from Week Card ("Tuesday", "Tonight")
//       "time": string,           // raw from Week Card ("7:30pm", "7-9pm")
//       "scheduled_iso": string,  // resolved Date as ISO (local time, see D28)
//       "scheduled_date": string, // YYYY-MM-DD (used as reminder dedup key)
//       "card_sent_at": string    // ISO when the card was emitted
//     },
//     "reminders_sent": {
//       "pre_YYYY-MM-DD":  string|null,  // ISO of when fired
//       "post_YYYY-MM-DD": string|null
//     },
//     "last_user_message_at":  string|null,  // ISO
//     "last_weekly_nudge_at":  string|null   // ISO
//   }

const EMPTY_STATE = () => ({
  current_goal: null,
  reminders_sent: {},
  last_user_message_at: null,
  last_weekly_nudge_at: null,
  // pending_action: which profile field the user is currently editing via
  // the /profile menu. One of: null | "edit_name" | "edit_location" |
  // "edit_interests". Cleared after the edit lands or the user taps Done. (Plan 012)
  pending_action: null,
  // pending_choices: array of choice strings backing the most recent inline
  // keyboard the bot rendered (plan 013). Callback data is `pick:<turn>:<i>`
  // — `pick_turn` increments on every new keyboard so older buttons left
  // visible up the chat are recognisable as stale.
  pending_choices: [],
  pick_turn: 0,
});

export async function readState(chatId) {
  try {
    const raw = await readFile(statePath(chatId), "utf8");
    const parsed = JSON.parse(raw);
    return { ...EMPTY_STATE(), ...parsed };
  } catch (err) {
    if (err.code === "ENOENT") return EMPTY_STATE();
    throw err;
  }
}

export async function writeState(chatId, state) {
  await mkdir(chatDir(chatId), { recursive: true });
  await writeFile(statePath(chatId), JSON.stringify(state, null, 2));
}

export async function setCurrentGoal(chatId, goal) {
  const state = await readState(chatId);
  state.current_goal = goal;
  // Reset reminder dedup keys when a new goal lands. Change-of-mind also
  // overwrites this and resets the reminders.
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

// List chat IDs with on-disk state (numeric folder names under sessions/).
// Used by the scheduler to scan all active chats on each tick.
export async function listChats() {
  try {
    const entries = await readdir(SESSIONS_DIR, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && /^-?\d+$/.test(e.name))
      .map((e) => e.name);
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

// Read the Profile section out of USER.md as a structured object. Returns
// { name, location, interests:[] } with blank fields where the user hasn't
// filled in. Used by /profile menu rendering. (Plan 012)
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

export async function setPendingChoices(chatId, choices) {
  const state = await readState(chatId);
  state.pending_choices = choices;
  state.pick_turn = (state.pick_turn || 0) + 1;
  await writeState(chatId, state);
  return state.pick_turn;
}

export async function consumePendingChoice(chatId, turn, index) {
  const state = await readState(chatId);
  if (state.pick_turn !== turn) return null; // stale tap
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

// True until ALL THREE Profile fields are filled (name, location, interests).
// The structural onboarding gate stays active until each field has content,
// regardless of whether onboarding came via the conversational flow or via
// the /profile menu. (Plan 011 + 012)
export async function isNewUser(chatId) {
  const profile = await readUserProfile(chatId);
  return !profile.name || !profile.location || profile.interests.length === 0;
}
