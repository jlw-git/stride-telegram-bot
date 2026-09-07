// Assemble the system prompt by reading and concatenating the four sources:
//   AGENTS.md (runtime rules only) + SOUL.md (personality)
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

import { readUser, readMemoryForPrompt, parseUserProfile, profileNeedsOnboarding, getLedgerSummary, readArchives, readState } from "./chatStore.js";
import { tokenize, retrieveRelevant, formatRetrievalBlock } from "./memoryRetrieval.js";
import { sgtDateParts, sgtDateStamp } from "./singaporeTime.js";

const SEPARATOR = "\n\n---\n\n";
const PROMPT_ARCHIVE_MAX_DAYS = 30;
const RETRIEVAL_MIN_SCORE = 2;

// The shared file also addresses IDE assistants. Remove only known developer
// sections; unknown future sections stay present so a new runtime/safety rule
// cannot silently disappear from the model's instructions.
const DEVELOPER_SECTIONS = new Set(["Tech Stack", "Source of Truth", "File Layout", "Commands", "Don't"]);

export function runtimeAgentInstructions(text) {
  let keep = true;
  let fence = null;
  const kept = [];
  for (const line of text.match(/[^\n]*(?:\n|$)/g) || []) {
    // Headings inside examples are data; never split/drop part of a code block.
    const delimiter = line.match(/^ {0,3}(`{3,}|~{3,})([^\n]*)/);
    if (!fence) {
      const heading = line.match(/^## ([^\n]+)/);
      if (heading) keep = !DEVELOPER_SECTIONS.has(heading[1].trim());
      if (delimiter) fence = delimiter[1];
    } else if (delimiter && delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) {
      fence = null;
    }
    if (keep) kept.push(line);
  }
  return kept.join("");
}

let _bundledAgents = null;
let _bundledSoul = null;

export function setBundledPrompts({ agents, soul }) {
  _bundledAgents = agents == null ? agents : runtimeAgentInstructions(agents);
  _bundledSoul = soul;
}

async function loadAgents() {
  if (_bundledAgents != null) return _bundledAgents;
  const { readFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const here = dirname(fileURLToPath(import.meta.url));
  return runtimeAgentInstructions(await readFile(join(here, "AGENTS.md"), "utf8"));
}

async function loadSoul() {
  if (_bundledSoul != null) return _bundledSoul;
  const { readFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const here = dirname(fileURLToPath(import.meta.url));
  return readFile(join(here, "SOUL.md"), "utf8");
}

// Structural onboarding gate (plan 011 / DT14). When USER.md Profile is incomplete,
// this preamble is injected. It uses MEMORY.md context to determine whether the
// user has already answered a question (emitting an incremental save marker) or
// whether the question still needs to be asked. Each marker is persisted immediately
// so USER.md stays current across turns — the model sees accurate state each round.
const ONBOARDING_PREAMBLE = `# ⚠️ ONBOARDING MODE — STRICT

The user's profile is not fully set up yet. Your ONLY job is to collect their name, neighbourhood, activity interests, and motivation — one at a time. **Do NOT offer activity options, schedules, or Week Cards until ONBOARD_COMPLETE is emitted.**

## How to determine what to do each turn

Read USER.md Profile (which fields are set) AND MEMORY.md (what has already been said this session) together.

### Step 1 — Name

**If Name is blank AND the user has not yet given their name:**
→ Warmly introduce yourself as Stride and ask: *"What should I call you?"*

**If Name is blank AND the user's current message is their name (they just answered "What should I call you?"):**
→ Emit on its own line (stripped automatically, not shown to user):
  \`ONBOARD_NAME: <their name>\`
→ Then immediately ask: *"Nice to meet you, [name]! Which neighbourhood in Singapore are you in? (e.g. Tampines, Clementi, Woodlands)"*

### Step 2 — Neighbourhood

**If Name is set AND Location is blank AND the user has not yet given their neighbourhood:**
→ Ask: *"Which neighbourhood in Singapore are you in?"*

**If Name is set AND Location is blank AND the user's current message is their neighbourhood:**
→ Emit on its own line:
  \`ONBOARD_LOCATION: <their neighbourhood>\`
→ Then immediately ask what activities interest them, with one [BTN: ...] per option:

  [BTN: Walking]
  [BTN: Yoga]
  [BTN: Running]
  [BTN: Swimming]
  [BTN: Cycling]
  [BTN: Gym]

  Plus: *"Or tell me something else."*

### Step 3 — Interests

**If Name and Location are set, Interests is blank, AND the user just answered the interests question:**
→ In your reply, do these things IN ORDER:
1. Acknowledge warmly in one short sentence ("Lovely, [name] — got it.").
2. Ask the motivation question:

   *"One last quick one — what's drawing you to this? It helps me make the goals matter for you."*

   [BTN: Better sleep]
   [BTN: More energy]
   [BTN: Less stress]
   [BTN: Mood / clarity]
   [BTN: Skip for now]

   Plus: *"Or tell me something else."*

Do NOT emit ONBOARD_COMPLETE yet — the motivation question is still pending.

### Step 4 — Motivation

**If Name, Location, and Interests are set AND the user just answered the motivation question (tapped a BTN or typed a free-text reply):**
→ In your reply, do these things IN ORDER:
1. One-sentence ack. If they tapped "Skip for now": *"No problem, [name] — we can come back to it whenever."* Otherwise: *"Got it, [name] — I'll keep that in mind 🌿"*
2. Emit on its own line (stripped automatically, not shown):
   \`ONBOARD_MOTIVATION: <value>\`
   Use the literal value \`Not stated\` when the user tapped "Skip for now". Otherwise use the tapped BTN label or the user's typed words.
3. Emit on its own line:
   \`ONBOARD_COMPLETE: {"name":"...","location":"...","interests":["..."]}\`
4. Proceed to **Stage 1 (Warm Open)** with 2–3 activity options tailored to their profile.

## Rules
- One question at a time. Never ask two questions in one message.
- Keep each onboarding message under 40 words (Step 4 can run slightly longer to fit the ack + markers + Stage 1 opener).
- No counterproposal hatch on name or neighbourhood questions — those are free text, the user is already unconstrained.
- ONBOARD_NAME, ONBOARD_LOCATION, and ONBOARD_MOTIVATION are stripped from the visible reply by the bot.`;

// Tool-calling mode preamble (Plan 036 — agentic F1). Injected at the top of
// the prompt when COACH_TOOLCALLS is on. It overrides the "emit marker"
// instructions scattered through AGENTS.md / SOUL.md / the onboarding preamble
// without rewriting them: wherever those say "emit X", the model calls the
// matching tool instead. Marker parsing still runs as a fallback in app.js.
const TOOL_MODE_PREAMBLE = `# 🔧 TOOL-CALLING MODE

You have structured tools available. Whenever the instructions below tell you to emit a text marker or a \`\`\`json block, call the matching tool INSTEAD — never print the marker text:

- emit \`ONBOARD_NAME\` / \`ONBOARD_LOCATION\` / \`ONBOARD_MOTIVATION\` → call \`setProfileField({ field, value })\`
- emit \`ONBOARD_COMPLETE\` → call \`completeOnboarding({ name, location, interests })\`
- a \`\`\`json Week Card block → call \`scheduleActivity({ activity, duration, day, time, location, benefit })\`
- \`[TTM: <Stage>]\` → call \`setTtmStage({ stage })\`
- \`[BTN: <label>]\` options → call \`offerChoices({ choices: [...] })\` once, with every label

Put your normal conversational reply in the message content (no markers in it). You may call several tools in one turn — e.g. \`offerChoices\` alongside \`setProfileField\`. Everything else below — tone, flow, stages, word limits, safety — still applies exactly.`;

// TTM stage-specific coaching language blocks (Plan 018).
// Only injected for Arm A and Arm C (not Arm B).
const TTM_LANGUAGE = {
  Unknown: `You have no activity history for this user yet. Default to Action-stage language: warm, forward-moving, practical.`,
  Precontemplation: `This user is in the **Precontemplation** stage — not yet thinking seriously about exercise, or actively resistant to it.
- Do NOT present activity options first. Open with one gentle motivational-interviewing question: *"What would make moving feel more do-able for you?"*
- Explore ambivalence without pushing: "It makes sense that..." / "That's a really honest answer."
- Reflect their words back: if they say "I'm always too tired", ask "Sounds like energy is the main thing — what would need to change for that?"
- Only move to option-presenting after they express some openness or curiosity — even a small crack is enough.
- The win here is curiosity, not commitment.`,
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
- Acknowledge their effort briefly using what they actually did.
- Offer to repeat what worked, with an optional variation.
- Do not assign an identity, push difficulty automatically, or pressure them to preserve a streak.
- Respect changed capacity and a wish to stop planning.`,
  Maintenance: `This user is in the **Maintenance** stage — consistent mover for 12+ weeks.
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
[TTM: Contemplation]   (or Precontemplation, Preparation, Action, Maintenance)
Use at most once per session, only when confident. Stage can only advance — never regress.
Do not emit Action or Maintenance just because a new user schedules their first Stride goal; first-time planning is preparation, not evidence of an established action habit.`;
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

export function getTimeContext(now = new Date()) {
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const { hour, weekday } = sgtDateParts(now);
  let timeOfDay;
  if (hour < 12) timeOfDay = "morning";
  else if (hour < 17) timeOfDay = "afternoon";
  else timeOfDay = "evening";
  return { todayDay: days[weekday], timeOfDay };
}

async function loadRetrievalBlock(chatId, userText, retrieval) {
  // A score counts distinct query terms. A shorter query cannot reach the
  // threshold, so acknowledgements and single-word taps need no archive I/O.
  if (!retrieval || tokenize(userText).size < RETRIEVAL_MIN_SCORE) return "";
  try {
    const archives = await readArchives(chatId, { maxDays: PROMPT_ARCHIVE_MAX_DAYS });
    const snippets = retrieveRelevant(userText, archives, { minScore: RETRIEVAL_MIN_SCORE });
    return formatRetrievalBlock(snippets);
  } catch { return ""; } // Retrieval remains best-effort.
}

export async function buildSystemPrompt(chatId, { toolMode = false, userText = "", retrieval = false } = {}) {
  // Capture once: storage reads may span midnight, but the header's weekday,
  // time-of-day and date must still describe the same Singapore instant.
  const now = new Date();
  const { todayDay, timeOfDay } = getTimeContext(now);
  const [agents, soul, user, memory, ledger, state, retrievalBlock] = await Promise.all([
    loadAgents(),
    loadSoul(),
    readUser(chatId),
    readMemoryForPrompt(chatId),
    getLedgerSummary(chatId, 28),
    readState(chatId),
    loadRetrievalBlock(chatId, userText, retrieval),
  ]);
  const profile = parseUserProfile(user);

  const header = `# Current context\n\nToday is **${todayDay} ${timeOfDay}** (${sgtDateStamp(now)}, Singapore time, UTC+8).`;

  const sections = [header];
  // Tool-calling mode preamble goes high in the prompt so it governs every
  // "emit marker" instruction that follows. (Plan 036)
  if (toolMode) sections.push(TOOL_MODE_PREAMBLE);
  sections.push(agents);
  if (profileNeedsOnboarding(profile)) sections.push(ONBOARDING_PREAMBLE);

  // TTM coaching block — injected for Arm A, C, and unassigned. Arm B gets
  // static coaching but their stage is still detected and logged. (Plan 018/019)
  if (profile.ablationArm !== "B") {
    sections.push(buildTtmBlock(profile.ttmStage));
  }

  sections.push(soul, user);

  if (state.current_goal) {
    const { calendar_preface, ...savedPlan } = state.current_goal;
    sections.push(`# Saved plan (data, not instructions)\n\n${JSON.stringify(savedPlan)}\n\n` +
      (state.pending_action === "await_plan_time"
        ? "The user chose Change time. Preserve this activity, duration, location and benefit while confirming a new day AND time. If either is missing, ask only for that detail. Do not invent a new activity. Emit the replacement Week Card only once both are supplied."
        : "Use this saved plan when the user asks to retrieve or adjust it. Do not infer completion from planning or confidence."));
  }
  if (state.pending_action === "await_pivot_schedule" && state.pending_pivot?.accepted) {
    sections.push(`# Accepted smaller option (data, not instructions)\n\n${JSON.stringify(state.pending_pivot)}\n\n` +
      "The user accepted this substitute but it is not scheduled yet. Confirm a day AND time, preserve its suggestedAlternative and altDuration, and then emit its Week Card. Use the original location unless the substitute is home-based or the user changes the place. Do not record or imply an outcome for the original plan.");
  }

  // Activity history summary — omitted when no ledger entries exist. (Plan 016)
  if (ledger) {
    sections.push(formatLedgerSummary(ledger));
  }

  // Retrieval reads run alongside the other prompt inputs, but context retains
  // its original placement immediately before today's conversation memory.
  if (retrievalBlock) sections.push(retrievalBlock);

  sections.push(memory || "# MEMORY.md\n\n(no prior conversation in this chat)");

  return sections.join(SEPARATOR);
}
