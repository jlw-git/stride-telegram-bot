// Scraper for running.sg race calendar (Plan 027).
//
// Fetches https://running.sg/races-in-singapore/ weekly and extracts upcoming
// races. Two parsing strategies, tried in order:
//   1. JSON-LD structured data (<script type="application/ld+json">) — clean,
//      robust if the site uses it.
//   2. HTML regex on <article> blocks — fragile but covers WordPress defaults.
//
// Returns an array of { name, date, dateStr, location, url } objects sorted
// by date ascending. Unknown dates sort to end. Returns [] on any error.
//
// ⚠️  HTML selectors may need tuning after the first real scrape run. Check
//     the scheduler log for "scrape_running_ok" / "scrape_running_warn" events.

const SCRAPE_URL = "https://running.sg/races-in-singapore/";
const FETCH_TIMEOUT_MS = 8000;

// Month name → 0-indexed number
const MONTH_MAP = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  january: 0, february: 1, march: 2, april: 3, june: 5,
  july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
};

// Parse a date string like "15 May 2026", "May 15, 2026", "2026-05-15".
// Returns a Date or null.
function parseDate(str) {
  if (!str) return null;
  str = str.trim();

  // ISO format
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    const d = new Date(str);
    return isNaN(d.getTime()) ? null : d;
  }

  // "15 May 2026" or "15 May"
  const dmy = str.match(/(\d{1,2})\s+([A-Za-z]+)\s*,?\s*(\d{4})?/);
  if (dmy) {
    const day = parseInt(dmy[1], 10);
    const mon = MONTH_MAP[dmy[2].toLowerCase().slice(0, 3)];
    const year = dmy[3] ? parseInt(dmy[3], 10) : new Date().getFullYear();
    if (mon !== undefined) return new Date(year, mon, day);
  }

  // "May 15, 2026" or "May 15 2026"
  const mdy = str.match(/([A-Za-z]+)\s+(\d{1,2}),?\s*(\d{4})?/);
  if (mdy) {
    const mon = MONTH_MAP[mdy[1].toLowerCase().slice(0, 3)];
    const day = parseInt(mdy[2], 10);
    const year = mdy[3] ? parseInt(mdy[3], 10) : new Date().getFullYear();
    if (mon !== undefined) return new Date(year, mon, day);
  }

  return null;
}

function formatDateStr(d) {
  if (!d) return "";
  return d.toLocaleDateString("en-SG", { day: "numeric", month: "long", year: "numeric" });
}

// Extract events from JSON-LD blocks embedded in the page HTML.
function parseJsonLd(html) {
  const results = [];
  const ldRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = ldRe.exec(html)) !== null) {
    try {
      const data = JSON.parse(m[1]);
      const items = Array.isArray(data) ? data : (data["@graph"] || [data]);
      for (const item of items) {
        if (!item || !["Event", "SportsEvent"].includes(item["@type"])) continue;
        const name = item.name || "";
        const url = item.url || item["@id"] || "";
        const dateStr = item.startDate || item.eventSchedule?.startDate || "";
        const location =
          item.location?.name ||
          item.location?.address?.addressLocality ||
          item.location?.address ||
          "";
        const date = parseDate(dateStr);
        if (name && url) {
          results.push({ name, date, dateStr: formatDateStr(date), location: String(location), url });
        }
      }
    } catch { /* skip malformed block */ }
  }
  return results;
}

// Fallback: extract from <article> or <div class="event..."> blocks.
function parseHtmlFallback(html) {
  const results = [];
  // Split on article or common WordPress event container boundaries
  const blocks = html.split(/<article|<div[^>]+class="[^"]*(?:event|race|post)[^"]*"/i);
  for (const block of blocks.slice(1)) {
    try {
      // Title from heading
      const titleM = block.match(/<h[2-4][^>]*>(?:<a[^>]*>)?([^<]{4,80})(?:<\/a>)?<\/h[2-4]>/i);
      // Link
      const linkM = block.match(/href="(https?:\/\/running\.sg\/[^"]+)"/i);
      // Date — look for common date patterns
      const dateM = block.match(
        /(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s*(?:\d{4})?|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s*\d{4})/i,
      );
      if (!titleM || !linkM) continue;
      const name = titleM[1].replace(/\s+/g, " ").trim();
      const url = linkM[1];
      const date = dateM ? parseDate(dateM[1]) : null;
      results.push({ name, date, dateStr: formatDateStr(date), location: "", url });
    } catch { /* skip */ }
  }
  return results;
}

// Deduplicate by URL, filter past events, sort ascending by date (nulls last).
function normalise(events) {
  const seen = new Set();
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return events
    .filter((e) => {
      if (seen.has(e.url)) return false;
      seen.add(e.url);
      if (e.date && e.date < now) return false; // past
      return true;
    })
    .sort((a, b) => {
      if (!a.date && !b.date) return 0;
      if (!a.date) return 1;
      if (!b.date) return -1;
      return a.date - b.date;
    });
}

export async function scrapeRaces() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let html;
    try {
      const res = await fetch(SCRAPE_URL, {
        signal: controller.signal,
        headers: { "User-Agent": "Stride-Bot/1.0 (+https://github.com/jlw-git/stride-telegram-bot)" },
      });
      html = await res.text();
    } finally {
      clearTimeout(timer);
    }

    // Try JSON-LD first; fall back to HTML regex.
    let events = parseJsonLd(html);
    if (events.length === 0) {
      events = parseHtmlFallback(html);
    }
    return normalise(events);
  } catch (err) {
    console.warn("scrapeRunning: fetch/parse failed —", err?.message ?? err);
    return [];
  }
}
