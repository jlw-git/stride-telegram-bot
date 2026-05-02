// Assemble the system prompt by reading and concatenating the four sources:
//   AGENTS.md (workspace rules) + SOUL.md (personality)
//   per-chat USER.md           + per-chat MEMORY.md
// Plus dynamic blocks: TTM coaching guidance (Plan 018) and activity history
// summary (Plan 016). Injected between SOUL.md and USER.md / between USER.md
// and MEMORY.md respectively.
//
// AGENTS.md and SOUL.md can be supplied two ways:
//   (a) bundled as JS strings via setBundledPrompts() — used by the Workers
//       deploy where there's no filesystem.
//   (b) read from disk at request time — used in local dev so edits to the
//       .md files are picked up without a rebuild.

import { readUser, readMemoryForPrompt, readUserProfile, isNewUser, getLedgerSummary } from "./chatStore.js";

const SEPARATOR = "\n\n---\n\n";

let _bundledAgents = null;
let _bundledSoul = null;

export function setBundledPrompts({ agents, soul }) {
  _bundledAgents = agents;
  _bundledSoul = soul;
}

async function loadAgents() {
  if (_bundledAgents != null) return _bundledAgents;
  const { readFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const here = dirname(fileURLToPath(import.meta.url));
  return readFile(join(here, "AGENTS.md"), "utf8");
}

async function loadSoul() {
  if (_bundledSoul != null) return _bundledSoul;
  const { readFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const here = dirname(fileURLToPath(import.meta.url));
  return readFile(join(here, "SOUL.md"), "utf8");
}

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

// TTM stage-specific coaching language blocks (Plan 018).
// Only injected for Arm A and Arm C (not Arm B).
const TTM_LANGUAGE = {
  Unknown: `You have no activity history for this user yet. Default to Action-stage language: warm, forward-moving, practical.`,
  Contemplation: `This user is in the **Contemplation** stage — they're thinking about moving but haven't committed yet.
- Explore, don't push. Ask one gentle question about what makes starting feel hard.
- Offer the lowest-friction option first (shortest duration, most convenient location).
- Celebrate any expression of intent: "The fact that you're thinking about it already matters."
- Avoid pressure. One small, easy win matters more than the right answer.`,
  Preparation: `This user is in the **Preparation** stage — they've made some sporadic effort and intend to build.
- Build on recent efforts. Acknowledge what they've already done.
- Scheduling specifics remove barriers — be concrete about day/time.
- "You've already taken the first step — let's make this one stick."
- Mid-difficulty options work well here (not too easy, not too ambitious).`,
  Action: `This user is in the **Action** stage — actively setting and completing goals.
- Affirm and build identity: "You're someone who moves — let's keep that going."
- Offer slightly more ambitious options than last time (same type, +5 min, or new terrain).
- Celebrate streaks explicitly when present.
- They're in a groove — keep the energy up without adding pressure.`,
  Maintenance: `This user is in the **Maintenance** stage — consistent mover for 6+ weeks.
- Expand their repertoire. Introduce variety: new location, activity type, or social element.
- "You've built the habit — let's add some variety to keep it interesting."
- Gently push beyond their comfort zone (new distance, new activity).
- Focus on long-term sustainability and enjoyment, not motivation.`,
};

function buildTtmBlock(ttmStage) {
  const lang = TTM_LANGUAGE[ttmStage] || TTM_LANGUAGE["Unknown"];
  return `# TTM Coaching Guidance (current stage: ${ttmStage || "Unknown"})

${lang}

When you detect a shift in the user's readiness stage, emit on its own line (stripped from visible reply):
[TTM: Contemplation]   (or Preparation, Action, Maintenance)
Use at most once per session, only when confident. Stage can only advance — never regress.`;
}

function formatLedgerSummary(ledger) {
  const lines = ["# Activity History (last 4 weeks)"];
  if (ledger.completionRate !== null) {
    const pct = Math.round(ledger.completionRate * 100);
    lines.push(`- Completion rate: ${pct}%`);
  }
  if (ledger.streak > 0) {
    lines.push(`- Current streak: ${ledger.streak} week${ledger.streak === 1 ? "" : "s"}`);
  }
  if (ledger.lastActivity) {
    lines.push(`- Last completed: ${ledger.lastActivity}`);
  }
  if (ledger.gapDays === 0) {
    lines.push(`- Days since last goal: 0 (active goal set)`);
  } else {
    lines.push(`- Days since last goal: ${ledger.gapDays}`);
  }
  return lines.join("\n");
}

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
  const [agents, soul, user, memory, newUser, profile, ledger] = await Promise.all([
    loadAgents(),
    loadSoul(),
    readUser(chatId),
    readMemoryForPrompt(chatId),
    isNewUser(chatId),
    readUserProfile(chatId),
    getLedgerSummary(chatId, 28),
  ]);

  const header = `# Current context\n\nToday is **${todayDay} ${timeOfDay}**.`;

  const sections = [header, agents];
  if (newUser) sections.push(ONBOARDING_PREAMBLE);

  // TTM coaching block — injected for Arm A, C, and unassigned. Arm B gets
  // static coaching but their stage is still detected and logged. (Plan 018/019)
  if (profile.ablationArm !== "B") {
    sections.push(buildTtmBlock(profile.ttmStage));
  }

  sections.push(soul, user);

  // Activity history summary — omitted when no ledger entries exist. (Plan 016)
  if (ledger) {
    sections.push(formatLedgerSummary(ledger));
  }

  sections.push(memory || "# MEMORY.md\n\n(no prior conversation in this chat)");

  return sections.join(SEPARATOR);
}
