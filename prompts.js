// Assemble the system prompt by reading and concatenating the four files:
//   AGENTS.md (workspace rules) + SOUL.md (personality)
//   sessions/<chatId>/USER.md  + sessions/<chatId>/MEMORY.md
// Plus a small "Current context" header with today/timeOfDay computed at call time.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readUser, readMemoryForPrompt, isNewUser } from "./chatStore.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SEPARATOR = "\n\n---\n\n";

// Structural onboarding gate (plan 011 / DT14). When USER.md Profile is empty,
// this preamble is injected immediately above SOUL.md. It overrides Stages 1–3
// for now, telling the model to focus solely on collecting name → neighbourhood
// → interests. The full Conversation flow in SOUL.md takes over once
// ONBOARD_COMPLETE has been emitted (which `bot.js` writes back into USER.md,
// at which point this preamble is no longer included on the next turn).
const ONBOARDING_PREAMBLE = `# ⚠️ ONBOARDING MODE — STRICT

The user's USER.md Profile is currently empty. Your ONLY job right now is to onboard them. **Do NOT offer activity options, schedules, or Week Cards yet.** The Conversation flow stages in SOUL.md (Warm Open, Narrow Details, Confirm + Week Card) are deferred until onboarding is complete.

## Onboarding sequence

Look at USER.md Profile. Whichever field is BLANK, ask only that next question:

- **Name blank** → warmly introduce yourself as Stride, then ask: *"What should I call you?"*
- **Location blank** (Name set) → *"Nice to meet you, [name]! What neighbourhood are you in? (e.g. Tampines, Clementi, Woodlands.)"*
- **Interests blank** (Name and Location set) → *"What kinds of activities interest you?"* — and emit one [BTN: ...] marker per common interest so the user can tap to pick (DT16 / plan 013), each on its own line:

      [BTN: Walking]
      [BTN: Yoga]
      [BTN: Running]
      [BTN: Swimming]
      [BTN: Cycling]
      [BTN: Gym]

  Plus plain text: *"Or tell me something else."*

Rules:
- Ask ONE question at a time. Wait for the answer.
- Keep each onboarding message under 40 words. Warm, not formal.
- Do not list multiple questions at once. Do not greet the user with all three at once.
- Do not invite a counterproposal on the name or neighbourhood questions (those are open-ended free text — no "or something else" needed).

## When all three are collected

Once Name, Location, AND Interests are all filled in (i.e. the user has just answered the third question), in your VERY NEXT reply:

1. Acknowledge warmly in one short sentence ("Lovely, [name] — got it.").
2. On its own line, emit:
   \`ONBOARD_COMPLETE: {"name":"...","location":"...","interests":["..."]}\`
3. Then proceed to **Stage 1 (Warm Open)** with 2–3 distinct activity options tailored to their location and interests, ending with a counterproposal hatch.

The bot will strip the ONBOARD_COMPLETE line from the visible reply and persist the values into USER.md.`;

export function getTimeContext() {
  const now = new Date();
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const hour = now.getHours();
  let timeOfDay;
  if (hour < 12) timeOfDay = "morning";
  else if (hour < 17) timeOfDay = "afternoon";
  else timeOfDay = "evening";
  return { todayDay: days[now.getDay()], timeOfDay };
}

export async function buildSystemPrompt(chatId) {
  const { todayDay, timeOfDay } = getTimeContext();
  const [agents, soul, user, memory, newUser] = await Promise.all([
    readFile(join(__dirname, "AGENTS.md"), "utf8"),
    readFile(join(__dirname, "SOUL.md"), "utf8"),
    readUser(chatId),
    readMemoryForPrompt(chatId),
    isNewUser(chatId),
  ]);

  const header = `# Current context\n\nToday is **${todayDay} ${timeOfDay}**.`;

  // Structural onboarding gate: when Profile is empty, the preamble sits
  // immediately above SOUL.md and overrides Stages 1–3 until ONBOARD_COMPLETE
  // is emitted. (Plan 011 / DT14)
  const sections = [header, agents];
  if (newUser) sections.push(ONBOARDING_PREAMBLE);
  sections.push(soul, user, memory || "# MEMORY.md\n\n(no prior conversation in this chat)");

  return sections.join(SEPARATOR);
}
