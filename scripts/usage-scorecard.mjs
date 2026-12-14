import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { fsStorage } from "../fsStorage.js";
import { sgtDateStamp } from "../singaporeTime.js";

const dayMs = 86_400_000;
const archivePath = /^-?\d+\/memory\/\d{4}-\d{2}-\d{2}\.md$/;
const root = fileURLToPath(new URL("../", import.meta.url));
const run = promisify(execFile);

function calendarDate(stamp) {
  const date = new Date(stamp + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(stamp) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== stamp) {
    throw new Error("Expected a calendar date in YYYY-MM-DD format.");
  }
  return +date;
}

function stamp(time) {
  return new Date(time).toISOString().slice(0, 10);
}

async function localFiles() {
  const files = [];
  for (const chat of await fsStorage.listChats()) {
    files.push(...await fsStorage.list(chat + "/"), ...await fsStorage.list(chat + "/memory/"));
  }
  return files;
}

async function productionStorage(logDir) {
  async function kv(args) {
    try {
      const { stdout } = await run(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "kv", "key", ...args,
        "--binding", "STRIDE_KV", "--remote"], {
        cwd: root, timeout: 60_000, maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false", WRANGLER_LOG_PATH: logDir },
      });
      return stdout;
    } catch (error) {
      // Wrangler diagnostics can contain journal keys. Only expose the failure category.
      const detail = String(error.stderr);
      const reason = /authenticat|oauth|CLOUDFLARE_API_TOKEN|login|permission|authorization/i.test(detail)
        ? "Check Wrangler login and Workers KV read access."
        : "Check the network connection and Wrangler access.";
      throw new Error("Production KV " + args[0] + " failed. " + reason);
    }
  }
  const keys = JSON.parse(await kv(["list", "--prefix", "chats/"]));
  return {
    files: keys.map(({ name }) => name.slice("chats/".length)),
    read: key => kv(["get", "chats/" + key]),
  };
}

export async function buildScorecard({ files, read, production, asOf, excluded = new Set() }) {
  const end = calendarDate(asOf);
  const daysSinceMonday = (new Date(end).getUTCDay() + 6) % 7;
  const start = end - (12 * 7 + daysSinceMonday) * dayMs;
  const weeks = Array.from({ length: 13 }, (_, i) => ({
    start: stamp(start + i * 7 * dayMs), end: stamp(Math.min(end, start + (i * 7 + 6) * dayMs)),
    active: 0, first: 0, returning: 0, exchanges: 0,
  }));
  const chats = new Map();
  for (const file of files) {
    if (!/^-?\d+\/MEMORY\.md$/.test(file) && !archivePath.test(file)) continue;
    const chat = file.split("/")[0];
    if (excluded.has(chat)) continue;
    if (!chats.has(chat)) chats.set(chat, []);
    chats.get(chat).push(file);
  }

  let distinct = 0, skipped = 0, latest = null;
  for (const [chat, journals] of chats) {
    let firstDay = null;
    const counts = Array(13).fill(0);
    const currentKey = chat + "/MEMORY.md";
    const current = journals.includes(currentKey) ? await read(currentKey) : "";
    if (current == null) throw new Error("Journal changed during the scan. Run the scorecard again.");
    const currentDate = current.match(/^<!-- started: (\d{4}-\d{2}-\d{2}) -->/m)?.[1];
    let includeCurrent = true;
    function countJournal(raw) {
      const blocks = raw.replaceAll("\r\n", "\n").split(/^## /m).slice(1);
      for (const block of blocks) {
        const header = /^(\d{4}-\d{2}-\d{2}) ([01]\d|2[0-3]):([0-5]\d)\n\*\*User:\*\* [^\n]*\n(?:> [^\n]*\n)*\n\*\*Stride:\*\* /.exec(block);
        if (!header) { skipped++; continue; }
        const [, day, hour, minute] = header;
        const when = new Date(day + "T" + hour + ":" + minute + (production ? "Z" : ""));
        if (!Number.isFinite(+when) || stamp(Date.parse(day + "T00:00:00Z")) !== day) { skipped++; continue; }
        const sgDay = sgtDateStamp(when);
        if (sgDay > asOf) continue;
        if (!firstDay || sgDay < firstDay) firstDay = sgDay;
        if (!latest || sgDay > latest) latest = sgDay;
        const index = Math.floor((calendarDate(sgDay) - start) / (7 * dayMs));
        if (index >= 0) counts[index]++;
      }
    }
    for (const key of journals.filter(key => key !== currentKey)) {
      const raw = await read(key);
      if (raw == null) throw new Error("Journal changed during the scan. Run the scorecard again.");
      // During rollover the archive and current file can contain the same journal.
      if (key === chat + "/memory/" + currentDate + ".md") {
        if (current.startsWith(raw)) continue;
        if (raw.startsWith(current)) includeCurrent = false;
      }
      countJournal(raw);
    }
    if (includeCurrent) countJournal(current);
    if (!counts.some(Boolean)) continue;
    distinct++;
    counts.forEach((count, i) => {
      if (!count) return;
      const week = weeks[i];
      week.active++;
      if (firstDay >= week.start) week.first++;
      else week.returning++;
      week.exchanges += count;
    });
  }
  return { weeks, distinct, skipped, latest };
}

function render({ weeks, distinct, skipped, latest }, source, asOf, exclusions) {
  return [
    "# Stride weekly usage scorecard", "",
    "Source: " + source + " · Through " + asOf + " (Singapore, inclusive) · Test chat IDs excluded by configuration: " + exclusions,
    "", "Across the period: " + distinct + " distinct active chats and " + weeks.reduce((n, w) => n + w.exchanges, 0) + " recorded exchanges.",
    "", "| Week from | Through | Active chats | First observed | Returning | Exchanges |",
    "|---|---|---:|---:|---:|---:|",
    ...weeks.map(w => "| " + [w.start, w.end, w.active, w.first, w.returning, w.exchanges].join(" | ") + " |"),
    "", "Most recent retained exchange through the cutoff: " + (latest || "none") + ". Incomplete or unrecognized entries skipped across scanned history: " + skipped + ".",
    "Counts cover retained exchanges with a user turn. First observed uses all retained history. Unlogged interactions and bot-only reminders are outside these counts.",
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({ options: { local: { type: "boolean" }, "as-of": { type: "string" } } });
  const asOf = values["as-of"] ?? sgtDateStamp();
  calendarDate(asOf);
  if (asOf > sgtDateStamp()) throw new Error("Choose today or an earlier date.");
  const excluded = new Set((process.env.STRIDE_TEST_CHAT_IDS || "").split(",").map(s => s.trim()).filter(Boolean));
  if ([...excluded].some(id => !/^-?\d+$/.test(id))) throw new Error("STRIDE_TEST_CHAT_IDS must contain comma-separated numeric IDs.");
  const logDir = values.local ? null : await mkdtemp(join(tmpdir(), "stride-scorecard-"));
  try {
    const store = values.local ? { files: await localFiles(), read: fsStorage.read } : await productionStorage(logDir);
    const result = await buildScorecard({ ...store, production: !values.local, asOf, excluded });
    console.log(render(result, values.local ? "local sessions" : "production Cloudflare KV", asOf, excluded.size));
  } finally {
    if (logDir) await rm(logDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error instanceof SyntaxError ? "Wrangler returned an unreadable key listing." : error.message);
    process.exitCode = 1;
  });
}
