// Event Scout (Plans 026 + 027, agentic upgrade Plan 037 / F2).
//
// Finds a group event for a given activity. Instead of returning the first hit,
// it runs a small multi-step pipeline over a common candidate shape:
//   gather (races + clubs + LLM) → verify/filter → dedupe → rank by fit → format
// and surfaces the single best match.
//
// Sources:
//   - running.sg race cache (running only) — all upcoming-in-window races
//   - curated SG clubs (running/walking) — area-matched
//   - web-search LLM via OpenRouter (everything else, on cache miss) — a separate
//     "scout model" so the main coaching LLM never processes untrusted web content
//
// Cost note (Plan 037): the LLM scout is called ONLY on a cache miss, preserving
// the Plan 027 cost profile. Ranking applies within whichever source set we have.
//
// Requested results are compact escaped HTML with a labelled source link.
// Oversized or malformed candidates are skipped; the caller handles no result.
//
// Set EVENT_SCOUT_MODEL=off to disable the LLM path (cache route still works).
// Pick a working web-search model with: node scripts/verify-event-scout.mjs

import { readRunningCache } from "./chatStore.js";
import { SGT_OFFSET_MS, sgtDateStamp } from "./singaporeTime.js";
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

// Window for "upcoming" suggestions — events further out feel abstract.
const RACE_WINDOW_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

function requestedArea(location) {
  const area = String(location || "").trim().replace(/^(?:near|around|in|at)\s+/i, "");
  return /^(home|singapore)$/i.test(area) ? "" : area;
}

function matchesArea(event, area) {
  if (!area) return true;
  const place = (event.location || "") + " " + (event.name || "");
  return place.toLowerCase().includes(area.toLowerCase());
}

// --- Gather: cache sources (races + clubs) ---------------------------------

// Returns structured candidates from the local cache for running/walking.
// Running gets in-window races (with real dates) plus area-matched clubs;
// walking gets area-matched clubs. Empty array for any other activity.
export async function gatherCacheCandidates(activity, location) {
  const type = detectActivityType(activity);
  if (!type) return [];

  const out = [];
  const area = requestedArea(location);

  if (type === "running") {
    const cache = await readRunningCache();
    for (const e of cache?.events ?? []) {
      if (!e?.date || !matchesArea(e, area)) continue;
      const ms = new Date(e.date).getTime();
      if (Number.isNaN(ms)) continue;
      out.push({
        source: "race",
        name: e.name,
        dateMs: ms,
        dateStr: e.dateStr || "Date TBC",
        location: e.location || "Singapore",
        timeText: e.dateStr || null,
        url: e.url,
        emoji: "🏃",
      });
    }
  }

  const emoji = type === "walking" ? "🚶" : "🏃";
  for (const club of getClubsNear(type, area)) {
    out.push({
      source: "club",
      name: club.name,
      dateMs: null,
      dateStr: club.schedule,
      location: club.areas.join(", "),
      timeText: club.schedule,
      url: club.url,
      emoji,
    });
  }

  return out;
}

// --- Gather: LLM source ----------------------------------------------------

const SCOUT_SYSTEM = `You are a Singapore group fitness event finder.
Find 1-3 specific upcoming group fitness or wellness events in Singapore that match the activity type and area provided. Include the verified neighbourhood in each venue line. Omit events outside the requested area.

Search these sources: HPB (hpb.gov.sg), ActiveSG (myactivesg.com), OnePA (onepa.gov.sg), PA Sports.

Reply using ONLY this format — no preamble, no explanation:
🏃 [Event name]
📅 [Start in Singapore time, YYYY-MM-DD HH:mm using 24-hour time, or a verified recurring schedule such as Every Sunday at 8am]
📍 [Venue name]
🔗 [Direct URL]

Separate multiple events with a blank line.
If no relevant upcoming events exist, reply with exactly: NO_EVENTS`;

// Keep recurring groups eligible. A one-off event must have a verifiable
// start, even if the provider returns a free-form date instead of ISO.
function scoutStart(schedule) {
  const iso = schedule.match(/^(\d{4}-\d\d-\d\d)[ T]([01]\d|2[0-3]):([0-5]\d)(?:\s*SGT)?$/i);
  if (iso) {
    const start = new Date(iso[1] + "T" + iso[2] + ":" + iso[3] + ":00+08:00");
    return sgtDateStamp(start) === iso[1] ? start.getTime() : NaN;
  }
  if (/\b\d{4}\b|\d[\/.-]\d/.test(schedule)) return NaN;
  const recurring = /\b(?:every|weekly|weekdays?|weekends?|monthly|daily|mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays)\b/i;
  return recurring.test(schedule) ? null : NaN;
}

// Parse the emoji-formatted scout reply into structured candidates. Tolerant of
// ordering and missing optional lines; requires a name line and a 🔗 url.
export function parseLlmEvents(text) {
  if (!text || text.startsWith("NO_EVENTS")) return [];
  const out = [];
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    const after = (marker) => {
      const line = lines.find((l) => l.includes(marker));
      return line ? line.split(marker)[1].trim() : null;
    };
    const url = after("🔗");
    const nameLine = lines.find((l) => !/📅|📍|🔗/.test(l));
    if (!url || !nameLine) continue;

    // Strip any leading emoji/punctuation/space from the name line.
    const name = nameLine.replace(/^[^\p{L}\p{N}]+/u, "").trim();
    const emojiMatch = nameLine.match(/^(\p{Emoji_Presentation}|\p{Extended_Pictographic})/u);
    const dateStr = after("📅") || "Date TBC";
    const ms = scoutStart(dateStr);
    if (Number.isNaN(ms)) continue;

    out.push({
      source: "llm",
      name,
      dateMs: ms,
      dateStr,
      location: after("📍") || "Singapore",
      timeText: dateStr,
      url,
      emoji: emojiMatch ? emojiMatch[1] : "🏃",
    });
  }
  return out;
}

async function gatherLlmCandidates(activity, location, llm, scoutModel) {
  const area = requestedArea(location) || "Singapore";
  const localNow = new Date(Date.now() + SGT_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ");
  const query = `Group ${activity} events in ${area}, Singapore starting after ${localNow} SGT. Include the year and start time for one-off events.`;
  try {
    const completion = await callWithRetry(
      llm,
      {
        model: scoutModel,
        max_tokens: 300,
        messages: [
          { role: "system", content: SCOUT_SYSTEM },
          { role: "user", content: query },
        ],
      },
      { label: "event_scout" },
    );
    const text = completion.choices[0]?.message?.content?.trim() ?? "";
    return parseLlmEvents(text);
  } catch (err) {
    console.warn("eventScout: search failed —", err?.message ?? err);
    return [];
  }
}

// --- Verify / dedupe / rank ------------------------------------------------

// Keep only well-formed candidates whose dated events fall inside the window.
// Undated candidates (recurring clubs, some LLM hits) are kept — they can't be
// windowed but still carry an actionable link.
export function filterValid(cands, nowMs, cutoffMs) {
  return cands.filter((c) => {
    if (!c || !c.name || !c.url) return false;
    if (!/^https?:\/\//i.test(c.url)) return false;
    if (c.dateMs != null && (c.dateMs <= nowMs || c.dateMs > cutoffMs)) return false;
    return true;
  });
}

const normName = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Collapse duplicates across sources by normalised name (first occurrence wins).
export function dedupeCandidates(cands) {
  const seen = new Set();
  const out = [];
  for (const c of cands) {
    const key = normName(c.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

// Parse a clock time ("7:30pm", "6:30am") into minutes since midnight, or null.
export function timeToMinutes(text) {
  const m = String(text || "").match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const ap = m[3].toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  return h * 60 + min;
}

// Fit score: source quality + area proximity + time-of-day match + recency +
// TTM-stage fit (Plan 044).
export function scoreCandidate(c, ctx = {}) {
  let s = c.source === "race" ? 100 : c.source === "club" ? 70 : 60;

  const loc = ctx.location ? ctx.location.toLowerCase() : null;
  if (loc && loc !== "home" && c.location && c.location.toLowerCase().includes(loc)) {
    s += 30;
  }

  if (ctx.goalMinutes != null) {
    const cm = timeToMinutes(c.timeText);
    if (cm != null && Math.abs(cm - ctx.goalMinutes) <= 120) s += 20;
  }

  if (c.dateMs != null && ctx.nowMs != null) {
    const days = (c.dateMs - ctx.nowMs) / DAY_MS;
    if (days <= 14) s += 15;
    else if (days <= 30) s += 8;
  }

  // TTM fit (Plan 044): early-stage users want low-pressure, social options —
  // favour curated clubs over competitive races; later-stage users can take on
  // a race/challenge. A low recent confidence score nudges the same direction.
  if (ctx.ttmStage === "Precontemplation" || ctx.ttmStage === "Contemplation" || (ctx.confidence != null && ctx.confidence < 5)) {
    // Swing must exceed the race(100)/club(70) base gap to actually flip the
    // preference toward the lower-pressure social option.
    if (c.source === "club") s += 30;
    if (c.source === "race") s -= 30;
  } else if (ctx.ttmStage === "Action" || ctx.ttmStage === "Maintenance") {
    if (c.source === "race") s += 10;
  }

  return s;
}

// Live URL re-fetch (Plan 044): drop candidates whose link is provably dead
// (404/410). Best-effort — a network error or timeout keeps the candidate
// (we don't punish a flaky probe). `fetcher` is injectable for tests.
export async function verifyUrlsLive(candidates, fetcher = globalThis.fetch, timeoutMs = 4000) {
  if (!fetcher) return candidates;
  const out = [];
  for (const c of candidates) {
    let alive = true;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const res = await fetcher(c.url, { method: "GET", redirect: "follow", signal: ctrl.signal });
      clearTimeout(timer);
      if (res && (res.status === 404 || res.status === 410)) alive = false;
    } catch {
      alive = true; // can't verify → keep (best-effort)
    }
    if (alive) out.push(c);
  }
  return out;
}

// Rank highest score first; earliest dated event breaks ties.
export function rankCandidates(cands, ctx = {}) {
  return [...cands]
    .map((c) => ({ c, score: scoreCandidate(c, ctx) }))
    .sort((a, b) => b.score - a.score || (a.c.dateMs ?? Infinity) - (b.c.dateMs ?? Infinity))
    .map((x) => x.c);
}

export function formatEvent(c) {
  const singleLine = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const escape = (value) => singleLine(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  let url;
  try {
    url = new URL(c.url);
    if (!/^https?:$/.test(url.protocol)) return "";
  } catch {
    return "";
  }
  const name = singleLine(c.name);
  const when = singleLine(c.dateStr) || "Date to be confirmed";
  const where = singleLine(c.location) || "Location to be confirmed";
  const label = c.source === "club" ? "Club website" : "Source";
  const note = "Check current details before going.";
  const visible = `${name}\n${when} · ${where}\n${label} · ${note}`;
  // Reject a candidate rather than cutting a name, uncertainty or schedule.
  if (!name || visible.length > 400 || visible.split(/\s+/).length > 80) return "";
  const html = `<b>${escape(name)}</b>\n${escape(when)} · ${escape(where)}\n<a href="${escape(url.href)}">${label}</a> · ${note}`;
  return html.length <= 4096 ? html : "";
}

// --- Orchestration ---------------------------------------------------------

// Find the single best upcoming event matching activity + location.
// opts.time (the Week Card goal time) feeds time-of-day ranking.
// Returns escaped HTML, or null if nothing suitable / disabled.
export async function findEvents(activity, location, llm, scoutModel, opts = {}) {
  const nowMs = Date.now();
  const cutoffMs = nowMs + RACE_WINDOW_DAYS * DAY_MS;
  const ctx = {
    location,
    nowMs,
    goalMinutes: opts.time != null ? timeToMinutes(opts.time) : null,
    ttmStage: opts.ttmStage,         // Plan 044 — TTM-aware ranking
    confidence: opts.confidence,
  };

  async function bestResult(candidates) {
    const valid = filterValid(candidates, nowMs, cutoffMs);
    const unique = dedupeCandidates(valid);
    const available = opts.verifyUrls ? await verifyUrlsLive(unique, opts.fetcher) : unique;
    for (const candidate of rankCandidates(available, ctx)) {
      const formatted = formatEvent(candidate);
      if (formatted) return formatted;
    }
    return null;
  }

  const cached = await bestResult(await gatherCacheCandidates(activity, location));
  if (cached || !llm || !scoutModel || scoutModel === "off") return cached;
  const results = await gatherLlmCandidates(activity, location, llm, scoutModel);
  const area = requestedArea(location);
  return bestResult(results.filter(candidate => matchesArea(candidate, area)));
}
