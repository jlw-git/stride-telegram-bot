// Event Scout (Plans 026 + 027) — finds group events for a given activity.
//
// Plan 027 routes running/walking activities to a local cache first
// (running.sg races + curated SG clubs). Anything else falls through to the
// Plan 026 path: a web-search-capable LLM via OpenRouter, using a separate
// "scout model" so the main coaching LLM never processes untrusted web content.
//
// Output is validated before being sent to the user:
//   - Must be ≤ 400 chars
//   - Must contain at least one recognised event marker (emoji anchor)
// Anything that doesn't pass is silently dropped — a scout failure never blocks
// Week Card delivery.
//
// Enabled by default. Set EVENT_SCOUT_MODEL=off to disable the LLM path
// (the local cache route still works for running/walking).
// To pick the right model for our OpenRouter tier, run:
//   node scripts/verify-event-scout.mjs                  (Plan 031)

import { readRunningCache } from "./chatStore.js";
import { getClubsNear } from "./clubs.js";
import { callWithRetry } from "./llmRetry.js";

// Activity-type detection keywords (Plan 027).
const RUNNING_KEYWORDS = ["run", "running", "jog", "jogging", "5k", "10k", "race", "marathon"];
const WALKING_KEYWORDS = ["walk", "walking", "hike", "hiking", "trek", "trekking", "stroll"];

function detectActivityType(activity) {
  if (!activity) return null;
  const a = activity.toLowerCase();
  if (RUNNING_KEYWORDS.some((k) => a.includes(k))) return "running";
  if (WALKING_KEYWORDS.some((k) => a.includes(k))) return "walking";
  return null;
}

// Window for "upcoming" race suggestions — events further out feel abstract.
const RACE_WINDOW_DAYS = 60;

// Cache route: try a relevant upcoming race first, then a curated club.
// Returns a formatted string matching the LLM scout output format, or null.
async function findRunningEvent(activity, location) {
  const type = detectActivityType(activity);
  if (!type) return null;

  // Race calendar applies to running activities only.
  if (type === "running") {
    const cache = await readRunningCache();
    const events = cache?.events ?? [];
    const nowMs = Date.now();
    const cutoffMs = nowMs + RACE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    const upcoming = events.find((e) => {
      if (!e.date) return false;
      const ms = new Date(e.date).getTime();
      return !Number.isNaN(ms) && ms >= nowMs && ms <= cutoffMs;
    });
    if (upcoming) {
      const dateStr = upcoming.dateStr || "Date TBC";
      const loc = upcoming.location || "Singapore";
      return `🏃 ${upcoming.name}\n📅 ${dateStr}\n📍 ${loc}\n🔗 ${upcoming.url}`;
    }
  }

  // Fall back to a curated club suggestion (works for running and walking).
  const area = location && location.toLowerCase() !== "home" ? location : null;
  const clubs = getClubsNear(type, area);
  if (clubs.length === 0) return null;
  const club = clubs[0];
  const emoji = type === "walking" ? "🚶" : "🏃";
  return `${emoji} ${club.name}\n📅 ${club.schedule}\n📍 ${club.areas.join(", ")}\n🔗 ${club.url}`;
}

const SCOUT_SYSTEM = `You are a Singapore group fitness event finder.
Find 1-2 specific upcoming group fitness or wellness events in Singapore that match the activity type and area provided.

Search these sources: HPB (hpb.gov.sg), ActiveSG (myactivesg.com), OnePA (onepa.gov.sg), PA Sports.

Reply using ONLY this format — no preamble, no explanation:
🏃 [Event name]
📅 [Date and time]
📍 [Venue name]
🔗 [Direct URL]

Separate multiple events with a blank line.
If no relevant upcoming events exist, reply with exactly: NO_EVENTS`;

// Validate scout output before relaying to user.
// Guards against garbled results, over-long web content, or injected instructions.
// Plan 031: require BOTH a date marker (📅) and a URL marker (🔗) so we don't
// surface event names without an actionable link.
function isValidEventResponse(text) {
  if (!text || text.length > 400) return false;
  return text.includes("📅") && text.includes("🔗");
}

// Find upcoming events matching activity + location.
// Routes running/walking to the local cache first; everything else (and
// running/walking misses) falls through to the LLM scout.
// Returns a formatted Markdown string, or null if nothing found / feature disabled.
export async function findEvents(activity, location, llm, scoutModel) {
  // Plan 027: cache route — cheap, no LLM needed, works even when scout is off.
  const cached = await findRunningEvent(activity, location);
  if (cached) return cached;

  if (!llm || !scoutModel || scoutModel === "off") return null;

  const area = location && location.toLowerCase() !== "home" ? location : "Singapore";
  const query = `Upcoming group ${activity} events in ${area}, Singapore`;

  try {
    const completion = await callWithRetry(llm, {
      model: scoutModel,
      max_tokens: 200,
      messages: [
        { role: "system", content: SCOUT_SYSTEM },
        { role: "user", content: query },
      ],
    }, { label: "event_scout" });
    const text = completion.choices[0]?.message?.content?.trim() ?? "";
    if (!text || text.startsWith("NO_EVENTS")) return null;
    if (!isValidEventResponse(text)) return null;
    return text;
  } catch (err) {
    console.warn("eventScout: search failed —", err?.message ?? err);
    return null;
  }
}
