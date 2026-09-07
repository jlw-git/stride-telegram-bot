#!/usr/bin/env node
// Test runner — discovers and runs every scripts/verify-*.mjs harness, prints
// each suite's summary line, and exits non-zero if any suite fails. Wired to
// `npm test`. New verify-*.mjs files are picked up automatically.

import { readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Live/manual scripts that share the verify- prefix but make network calls and
// are run by hand before deploy — not part of the offline suite.
const EXCLUDE = new Set(["verify-event-scout.mjs"]); // Plan 031 OpenRouter model picker

const here = dirname(fileURLToPath(import.meta.url));
const files = (await readdir(here))
  .filter((f) => f.startsWith("verify-") && f.endsWith(".mjs") && !EXCLUDE.has(f))
  .sort();

if (files.length === 0) {
  console.error("No scripts/verify-*.mjs harnesses found.");
  process.exit(1);
}

let failed = 0;
let totalAssertions = 0;

for (const f of files) {
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [join(here, f)], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (c) => {
      const summary = (out.trim().split("\n").pop() || "").trim();
      const n = parseInt(summary, 10);
      if (!Number.isNaN(n)) totalAssertions += n;
      console.log(`${c === 0 ? "✓" : "✗"} ${f.padEnd(36)} ${summary}`);
      // On failure, dump the full output (indented) so CI logs are actionable.
      if (c !== 0) process.stdout.write(out.replace(/^/gm, "    ").trimEnd() + "\n");
      resolve(c);
    });
  });
  if (code !== 0) failed += 1;
}

console.log(`\n${files.length - failed}/${files.length} suites passed · ${totalAssertions} reported checks (suite-level counts)`);
process.exit(failed ? 1 : 0);
