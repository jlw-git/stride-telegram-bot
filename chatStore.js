// Per-chat I/O. All physical reads/writes go through the storage backend
// set via storage.js (fsStorage in local dev, kvStorage in Workers).
//
// Layout (logical key paths — same in both backends):
//   <chatId>/USER.md             — profile + freeform notes
//   <chatId>/MEMORY.md           — current-day conversation log
//   <chatId>/memory/YYYY-MM-DD.md — archived daily logs
//   <chatId>/state.json          — machine state (scheduler, pending actions, choices)
//   <chatId>/ledger.json         — activity ledger (goal history + completion outcomes)

import { storage } from "./storage.js";

const USER_TEMPLATE = `# USER.md

## Profile
- Name:
- Location:
- Interests:
- Motivation:
- TTM Stage: Unknown
- Ablation Arm:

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

function ledgerKey(chatId) {
  return `${chatId}/ledger.json`;
}

function safetySamplesKey(chatId) {
  return `${chatId}/safety_samples.jsonl`;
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

// Read this chat's archived daily logs (Plan 042). Returns [{ date, text }]
// newest-first. Interactive prompts pass maxDays; maintenance keeps full access
// by default. Sort keys before limiting because backend listings may be unsorted.
// At most four reads are in flight, including when a maintenance run reads all.
export async function readArchives(chatId, { maxDays = Infinity } = {}) {
  if (maxDays !== Infinity && (!Number.isInteger(maxDays) || maxDays < 0)) {
    throw new RangeError("maxDays must be a non-negative integer or Infinity");
  }
  if (maxDays === 0) return [];
  const s = storage();
  if (typeof s.list !== "function") return [];
  const keys = await s.list(`${chatId}/memory/`);
  const selected = keys
    .map((key) => ({ key, date: key.match(/(\d{4}-\d{2}-\d{2})\.md$/)?.[1] || null }))
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""))
    .slice(0, maxDays);
  const out = new Array(selected.length);
  let next = 0;
  let failed = false;
  let failure;
  await Promise.all(Array.from({ length: Math.min(4, selected.length) }, async () => {
    while (!failed && next < selected.length) {
      const index = next++;
      const { key, date } = selected[index];
      try {
        const text = await s.read(key);
        if (text) out[index] = { date, text };
      } catch (error) {
        if (!failed) failure = error;
        failed = true;
      }
    }
  }));
  if (failed) throw failure;
  return out.filter(Boolean);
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

// Update the Profile section of USER.md from a profile object.
// Preserves the Notes section and any unrecognised fields.
// Pass the full profile object (including ttmStage and ablationArm) to avoid
// wiping those fields; callers should read the current profile and merge.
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
    `- Motivation: ${profile.motivation || ""}`,
    `- TTM Stage: ${profile.ttmStage || "Unknown"}`,
    `- Ablation Arm: ${profile.ablationArm || ""}`,
  ].join("\n");

  const updated = current.replace(
    /## Profile[\s\S]*?(?=\n## |\n*$)/,
    newProfile + "\n",
  );
  await s.write(userKey(chatId), updated);
}

// Read the Profile section out of USER.md as a structured object.
export async function readUserProfile(chatId) {
  return parseUserProfile(await readUser(chatId));
}

// Reuse the same USER.md snapshot for profile context and onboarding decisions
// during prompt assembly, without another storage read.
export function parseUserProfile(text) {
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
  return {
    name: pick("Name"),
    location: pick("Location"),
    interests,
    motivation: pick("Motivation"),
    ttmStage: pick("TTM Stage") || "Unknown",
    ablationArm: pick("Ablation Arm") || "",
  };
}

// Read the freeform Notes section of USER.md as a list of bullet items (Plan 040).
// The template placeholder line (no leading "- ") is excluded.
export async function readNotes(chatId) {
  const text = await readUser(chatId);
  const m = text.match(/## Notes([\s\S]*)$/);
  if (!m) return [];
  return m[1]
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).trim())
    .filter(Boolean);
}

// Replace the Notes section with the given bullet items (Plan 040). Surgical —
// the Profile section is untouched. Empty list restores the template placeholder.
export async function writeNotes(chatId, notes) {
  const s = storage();
  const current = (await s.read(userKey(chatId))) ?? USER_TEMPLATE;
  const body = notes && notes.length
    ? notes.map((n) => `- ${n}`).join("\n")
    : "(Things the user has asked Stride to remember go here, one bullet per item.)";
  const block = `## Notes\n${body}\n`;
  const updated = /## Notes[\s\S]*$/.test(current)
    ? current.replace(/## Notes[\s\S]*$/, block)
    : current.replace(/\n*$/, "") + `\n\n${block}`;
  await s.write(userKey(chatId), updated);
}

// Surgical patch for TTM Stage field — does not touch other profile fields.
export async function writeTtmStage(chatId, stage) {
  const s = storage();
  const current = (await s.read(userKey(chatId))) ?? USER_TEMPLATE;
  const updated = current.replace(
    /- TTM Stage:[ \t]*.*/,
    `- TTM Stage: ${stage}`,
  );
  await s.write(userKey(chatId), updated);
}

// Surgical patch for the Motivation field. Unlike writeTtmStage / writeAblationArm,
// this helper handles the migration case: existing users' USER.md files predate
// this field and have no `- Motivation:` line. A naive regex-replace would
// silently no-op and lose the value. We replace if present, otherwise insert
// the line after Interests (the immediately preceding Profile field).
export async function writeMotivation(chatId, value) {
  const s = storage();
  const current = (await s.read(userKey(chatId))) ?? USER_TEMPLATE;
  let updated;
  if (/- Motivation:[ \t]*.*/.test(current)) {
    updated = current.replace(/- Motivation:[ \t]*.*/, `- Motivation: ${value}`);
  } else {
    updated = current.replace(
      /(- Interests:[^\n]*)/,
      `$1\n- Motivation: ${value}`,
    );
  }
  await s.write(userKey(chatId), updated);
}

// Surgical patch for Ablation Arm field — does not touch other profile fields.
export async function writeAblationArm(chatId, arm) {
  const s = storage();
  const current = (await s.read(userKey(chatId))) ?? USER_TEMPLATE;
  const updated = current.replace(
    /- Ablation Arm:[ \t]*.*/,
    `- Ablation Arm: ${arm}`,
  );
  await s.write(userKey(chatId), updated);
}

export async function reset(chatId) {
  const s = storage();
  await s.write(userKey(chatId), USER_TEMPLATE);
  await s.write(memoryKey(chatId), freshMemory());
  await s.delete(stateKey(chatId));
  await s.delete(ledgerKey(chatId));
}

// True until ALL THREE Profile fields are filled (name, location, interests).
// The structural onboarding gate stays active until each field has content,
// regardless of whether onboarding came via the conversational flow or via
// the /profile menu. (Plan 011 + 012)
export async function isNewUser(chatId) {
  return profileNeedsOnboarding(await readUserProfile(chatId));
}

export function profileNeedsOnboarding(profile) {
  return !profile.name || !profile.location || profile.interests.length === 0;
}

// --- Activity ledger (per-chat ledger.json) ---------------------------------

// Defensive parse for ledger.json. On corruption: log a structured event,
// quarantine the raw bytes to ledger.corrupt.<ts> (best-effort, ignored if it
// fails), and return []. Matches the fail-soft behaviour of getLedgerEntries
// — writers that called bare JSON.parse used to throw and leave the user with
// no reply while earlier state mutations stayed committed (split-brain).
async function readLedgerEntriesRaw(chatId) {
  const s = storage();
  const raw = await s.read(ledgerKey(chatId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error(JSON.stringify({
      ts: new Date().toISOString(),
      event: "ledger_corrupt",
      chatId,
      err: err?.message ?? String(err),
    }));
    try {
      await s.write(`${ledgerKey(chatId)}.corrupt.${Date.now()}`, raw);
    } catch {}
    return [];
  }
}

// Append a new goal entry. Called when a Week Card is generated.
export async function appendLedgerEntry(chatId, entry) {
  const s = storage();
  const entries = await readLedgerEntriesRaw(chatId);
  entries.push({ ...entry, date: entry.date || todayStamp() });
  await s.write(ledgerKey(chatId), JSON.stringify(entries, null, 2));
}

// Update the completion outcome for a specific date's entry.
// Uses findLastIndex so repeated same-day entries resolve to the most recent.
// After persisting, fires ledger-driven TTM regression check (behavioural-
// science refinement) — but only on completed:false outcomes, since
// completions don't move the regression needle.
export async function updateLedgerCompletion(chatId, date, completed) {
  const s = storage();
  const entries = await readLedgerEntriesRaw(chatId);
  if (!entries.length) return;
  let idx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].date === date) { idx = i; break; }
  }
  if (idx === -1) return;
  entries[idx].completed = completed;
  await s.write(ledgerKey(chatId), JSON.stringify(entries, null, 2));

  if (completed === false) {
    await maybeRegressTtm(chatId);
  }
}

// --- TTM regression (behavioural-science refinement) ------------------------
//
// Pure decision helper — takes already-loaded state, returns the new stage
// (or null for no change). Unit-testable via scripts/verify-behavioural-
// changes.mjs without storage I/O.
//
// Rules:
//   - Only regress from Action or Maintenance. Floor at Preparation —
//     Contemplation / Precontemplation are sticky social-cognitive labels
//     best driven by LLM text signals, not by miss counts.
//   - Need the 2 most recent decided (completed !== null) non-pivoted
//     entries to both be `completed: false`. Pivots are proactive
//     recalibrations, not true misses — counting them would penalise
//     honest use of the confidence ruler.
//   - Entries with completed:null are skipped over (open goals), not
//     treated as misses.
const REGRESSION_TARGETS = {
  Maintenance: "Action",
  Action: "Preparation",
};

export function decideRegression(currentStage, entries) {
  if (!REGRESSION_TARGETS[currentStage]) return null;
  // entries are expected most-recent-first; filter to non-null, non-pivoted.
  const relevant = entries.filter(
    (e) => e.completed !== null && e.completed !== undefined && !e.pivoted,
  );
  if (relevant.length < 2) return null;
  if (relevant[0].completed === false && relevant[1].completed === false) {
    return REGRESSION_TARGETS[currentStage];
  }
  return null;
}

export async function maybeRegressTtm(chatId) {
  const profile = await readUserProfile(chatId);
  const entries = await getLedgerEntries(chatId, 60); // already most-recent-first
  const newStage = decideRegression(profile.ttmStage, entries);
  if (newStage && newStage !== profile.ttmStage) {
    await writeTtmStage(chatId, newStage);
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      event: "ttm_regression",
      chatId,
      from: profile.ttmStage,
      to: newStage,
      reason: "consecutive_misses_2",
    }));
  }
}

// Attach a confidence score (1–10) to a specific date's ledger entry.
// Called after the user responds to the post-Week-Card confidence ruler.
// Behavioural-science refinement: subjective self-efficacy at goal-set time
// is a non-text signal for retrospective Arm A/B analysis.
export async function setLedgerConfidence(chatId, date, score) {
  const s = storage();
  const entries = await readLedgerEntriesRaw(chatId);
  let idx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].date === date) { idx = i; break; }
  }
  if (idx === -1) {
    // User answered the confidence ruler but no matching entry exists (corrupt
    // ledger quarantined, or schedule_date never written). Leave a trace so the
    // gap is debuggable instead of silently lost.
    console.error(JSON.stringify({
      ts: new Date().toISOString(),
      event: "confidence_unrecorded",
      chatId,
      date,
      score,
    }));
    return;
  }
  entries[idx].confidence = score;
  await s.write(ledgerKey(chatId), JSON.stringify(entries, null, 2));
}

// Return raw ledger entries within the last N days (most recent first).
export async function getLedgerEntries(chatId, lastNDays = 28) {
  const s = storage();
  const raw = await s.read(ledgerKey(chatId));
  if (!raw) return [];
  try {
    const entries = JSON.parse(raw);
    const cutoff = new Date(Date.now() - lastNDays * 24 * 60 * 60 * 1000);
    return entries
      .filter((e) => new Date(e.date) >= cutoff)
      .reverse(); // most recent first
  } catch { return []; }
}

// Compute a 4-week summary for system prompt injection.
// Returns { completionRate, streak, lastActivity, gapDays } or null if no entries.
export async function getLedgerSummary(chatId, lastNDays = 28) {
  const s = storage();
  const raw = await s.read(ledgerKey(chatId));
  if (!raw) return null;
  let entries;
  try { entries = JSON.parse(raw); } catch { return null; }
  if (!entries.length) return null;

  const now = new Date();
  const cutoff = new Date(now.getTime() - lastNDays * 24 * 60 * 60 * 1000);
  const window = entries.filter((e) => new Date(e.date) >= cutoff);
  if (!window.length) return null;

  // Completion rate over entries with known outcomes
  const decided = window.filter((e) => typeof e.completed === "boolean");
  const completionRate = decided.length
    ? Math.round((decided.filter((e) => e.completed === true).length / decided.length) * 100) / 100
    : null;

  // Streak: consecutive 7-day weeks (from most recent) with ≥1 completion
  let streak = 0;
  const weekBuckets = [];
  for (let w = 0; w < 4; w++) {
    const wEnd = new Date(now.getTime() - w * 7 * 24 * 60 * 60 * 1000);
    const wStart = new Date(wEnd.getTime() - 7 * 24 * 60 * 60 * 1000);
    weekBuckets.push(entries.some((e) => {
      const d = new Date(e.date);
      return d >= wStart && d < wEnd && e.completed === true;
    }));
  }
  for (const had of weekBuckets) {
    if (had) streak++;
    else break;
  }

  // Last completed activity
  const lastCompleted = [...entries].reverse().find((e) => e.completed === true);

  // Gap: days since most recent entry of any kind
  const mostRecent = entries[entries.length - 1];
  const gapMs = now.getTime() - new Date(mostRecent.date).getTime();
  const gapDays = Math.floor(gapMs / (24 * 60 * 60 * 1000));

  return {
    completionRate,
    streak,
    lastActivity: lastCompleted?.activity ?? null,
    gapDays,
  };
}

// --- Scheduler & UI state (per-chat state.json) ----------------------------

const EMPTY_STATE = () => ({
  current_goal: null,
  reminders_sent: {},
  last_user_message_at: null,
  last_weekly_nudge_at: null,
  weekly_nudge_unanswered: 0,   // consecutive weekly nudges with no user reply (Plan 038 fatigue backoff)
  last_auto_report_at: null,   // unified timestamp across all auto-report modes (Plan 022)
  report_schedule: null,        // null = default quarterly. { mode, appointment_iso } (Plan 022)
  coaching_paused: false,
  pending_action: null,
  pending_choices: [],
  pick_turn: 0,
  pending_pivot: null,
  pending_proposal: null,
  last_confirmed_proposal: null,
  pending_recovery: null,
  pending_plan_blocked: false,
  last_snag_at: null,           // last user-facing LLM-error reply timestamp (Plan 029)
  l3_turn_count: 0,             // L0 turns since the last Layer 3 trajectory check (Plan 032)
  last_memory_consolidation_at: null, // last memory-agent consolidation (Plan 040)
  archives_consolidated_through: null, // newest archive date folded into Notes (Plan 046)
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
  // User re-engaged — clear the weekly-nudge fatigue counter (Plan 038).
  state.weekly_nudge_unanswered = 0;
  await writeState(chatId, state);
}

export async function markWeeklyNudgeSent(chatId) {
  const state = await readState(chatId);
  state.last_weekly_nudge_at = new Date().toISOString();
  // Track un-answered nudges for fatigue backoff (Plan 038).
  state.weekly_nudge_unanswered = (state.weekly_nudge_unanswered || 0) + 1;
  await writeState(chatId, state);
}

export async function markMemoryConsolidated(chatId) {
  const state = await readState(chatId);
  state.last_memory_consolidation_at = new Date().toISOString();
  await writeState(chatId, state);
}

// Record the newest archive date whose contents have been folded into Notes
// (Plan 046), so later runs skip already-processed days.
export async function markArchivesConsolidated(chatId, throughDate) {
  const state = await readState(chatId);
  state.archives_consolidated_through = throughDate;
  await writeState(chatId, state);
}

export async function markAutoReportSent(chatId) {
  const state = await readState(chatId);
  state.last_auto_report_at = new Date().toISOString();
  await writeState(chatId, state);
}

export async function setReportSchedule(chatId, schedule) {
  const state = await readState(chatId);
  state.report_schedule = schedule;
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

export async function clearPendingChoices(chatId) {
  const state = await readState(chatId);
  state.pending_choices = [];
  await writeState(chatId, state);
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

export async function setPendingPivot(chatId, pivotData) {
  const state = await readState(chatId);
  state.pending_pivot = pivotData;
  await writeState(chatId, state);
}

export async function clearPendingPivot(chatId) {
  const state = await readState(chatId);
  state.pending_pivot = null;
  await writeState(chatId, state);
}

// Per-chat throttle for the user-facing "line went quiet" reply on LLM
// errors (Plan 029). Returns true if a snag was sent recently and the
// caller should suppress this one; otherwise stamps the time and returns
// false (i.e. caller should send).
const SNAG_COOLDOWN_MS = 30 * 1000;

export async function shouldSuppressSnag(chatId) {
  const state = await readState(chatId);
  if (!state.last_snag_at) return false;
  const ageMs = Date.now() - new Date(state.last_snag_at).getTime();
  return ageMs < SNAG_COOLDOWN_MS;
}

export async function markSnagSent(chatId) {
  const state = await readState(chatId);
  state.last_snag_at = new Date().toISOString();
  await writeState(chatId, state);
}

// Append one JSONL line of non-L0 safety-classifier evidence for clinician
// review (Plan 030). Stored per-chat so a `/reset` clears it with the rest
// of the chat's data.
export async function appendSafetySample(chatId, sample) {
  const key = safetySamplesKey(chatId);
  const existing = (await storage().read(key)) ?? "";
  const line = JSON.stringify(sample) + "\n";
  await storage().write(key, existing + line);
}

// Read a chat's captured safety samples as parsed objects (Plan 039). Malformed
// or blank lines are skipped. Returns [] when no samples exist.
export async function readSafetySamples(chatId) {
  const raw = await storage().read(safetySamplesKey(chatId));
  if (!raw) return [];
  const out = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      /* skip malformed line */
    }
  }
  return out;
}

// --- Layer 3 trajectory cadence + history (Plan 032) ------------------------

export async function incrementL3Counter(chatId) {
  const state = await readState(chatId);
  state.l3_turn_count = (state.l3_turn_count || 0) + 1;
  await writeState(chatId, state);
}

export async function resetL3Counter(chatId) {
  const state = await readState(chatId);
  state.l3_turn_count = 0;
  await writeState(chatId, state);
}

// Return the last `n` user messages (newest last) parsed from MEMORY.md.
// Mirrors the exact format `appendExchange` writes: each exchange is a
// "## YYYY-MM-DD HH:MM" block with "**User:** …" and "**Stride:** …" sections,
// multi-line content prefixed with "> " on continuation lines.
export async function readRecentUserTurns(chatId, n = 10) {
  const raw = await readMemory(chatId);
  if (!raw) return [];
  // First split is the file header; subsequent splits are individual exchanges.
  const exchanges = raw.split(/\n## /).slice(1);
  const turns = [];
  for (const ex of exchanges) {
    // Skip past the "YYYY-MM-DD HH:MM\n" header within the block, then look for
    // **User:** … (consumes through the trailing blank line + **Stride:** marker
    // or end of block).
    const match = ex.match(/\*\*User:\*\*\s+([\s\S]*?)(?:\n\n\*\*Stride:\*\*|$)/);
    if (!match) continue;
    // Strip "\n> " continuation markers — appendExchange uses them to indent
    // multi-line user content under the bolded label.
    const text = match[1].replace(/\n> /g, "\n").trim();
    if (text) turns.push(text);
  }
  return turns.slice(-n);
}

// Used by the scheduler to scan all active chats on each tick.
export async function listChats() {
  return storage().listChats();
}

// --- Global running events cache (Plan 027) ----------------------------------
// Keyed under "_cache/" so it's clearly distinct from per-chat data.

const RUNNING_CACHE_KEY = "_cache/running-events.json";

// Returns { scrapedAt: ISO string, events: Array } or null if no cache exists.
export async function readRunningCache() {
  const raw = await storage().read(RUNNING_CACHE_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

// Writes { scrapedAt, events } to the cache.
export async function writeRunningCache(events) {
  const payload = { scrapedAt: new Date().toISOString(), events };
  await storage().write(RUNNING_CACHE_KEY, JSON.stringify(payload, null, 2));
}
