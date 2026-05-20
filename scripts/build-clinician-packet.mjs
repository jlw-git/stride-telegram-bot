#!/usr/bin/env node
// Build a dated clinician review packet by stitching the static template
// (docs/clinician-review-packet.md) with a fresh anonymized export from
// scripts/export-safety-samples.mjs (Plan 033).
//
// Output: clinician-packet-YYYY-MM-DD.md in the current working directory.
//
// Usage:
//   node scripts/build-clinician-packet.mjs
//
// The per-export salt is generated here, exported as SAMPLE_SALT to the child
// process, and printed to stderr at the end so the operator can record it.
// The salt is never written into the packet itself.

import { readFile, writeFile } from "node:fs/promises";
import { spawnSync, execSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const TEMPLATE = "docs/clinician-review-packet.md";
const EXPORT_SCRIPT = "scripts/export-safety-samples.mjs";

const MIN_SAMPLES = 30;
const MIN_CATEGORIES = 3;

function todayDate() {
  // YYYY-MM-DD in the host TZ (assumed SGT — PRD §5.10).
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function gitShortSha() {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

async function main() {
  const salt = randomBytes(16).toString("hex");
  const date = todayDate();
  const sha = gitShortSha();

  const template = await readFile(TEMPLATE, "utf8");
  if (!template.includes("<!-- SAMPLES_BLOCK -->")) {
    console.error(`Template ${TEMPLATE} is missing the <!-- SAMPLES_BLOCK --> marker.`);
    process.exit(2);
  }
  if (!template.includes("<!-- BUILD_HEADER -->")) {
    console.error(`Template ${TEMPLATE} is missing the <!-- BUILD_HEADER --> marker.`);
    process.exit(2);
  }

  const result = spawnSync(
    process.execPath,
    [EXPORT_SCRIPT, "--anonymize"],
    {
      env: { ...process.env, SAMPLE_SALT: salt },
      encoding: "utf8",
    },
  );
  if (result.status !== 0) {
    console.error("export-safety-samples.mjs failed:");
    console.error(result.stderr);
    process.exit(result.status ?? 1);
  }
  // Forward the child's stderr so the operator sees the salt confirmation
  // and the "Exported N events" line as part of normal output.
  if (result.stderr) process.stderr.write(result.stderr);

  const samplesJsonl = result.stdout.trim();
  const samples = samplesJsonl
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    })
    .filter(Boolean);

  const cats = new Set(samples.map((s) => s.category));
  const dates = samples.map((s) => s.ts).filter(Boolean).sort();
  const dateRange = dates.length
    ? `${dates[0]}..${dates[dates.length - 1]}`
    : "n/a";

  if (samples.length < MIN_SAMPLES || cats.size < MIN_CATEGORIES) {
    console.error(
      `WARNING: sample size below recommended threshold — ${samples.length} samples ` +
      `across ${cats.size} categor${cats.size === 1 ? "y" : "ies"} ` +
      `(recommended: ≥${MIN_SAMPLES} samples, ≥${MIN_CATEGORIES} categories). ` +
      `Consider waiting until beta has more L1–L3 activations before sending this packet.`,
    );
  }

  const summary = samples.length
    ? `_${samples.length} samples across categories [${[...cats].sort((a, b) => a - b).join(", ")}], date range ${dateRange}._`
    : `_No non-L0 safety classifications captured yet. Run \`scripts/build-clinician-packet.mjs\` again once the beta has produced events._`;

  const samplesBlock = samples.length
    ? `${summary}\n\n\`\`\`jsonl\n${samplesJsonl}\n\`\`\``
    : summary;

  const buildHeader =
    `> **Build:** ${date} · Stride ${sha} · ${samples.length} sample(s) included.`;

  const packet = template
    .replace("<!-- BUILD_HEADER -->", buildHeader)
    .replace("<!-- SAMPLES_BLOCK -->", samplesBlock);

  const outFile = `clinician-packet-${date}.md`;
  await writeFile(outFile, packet);

  console.error(`Wrote ${outFile} (${packet.length} bytes).`);
  console.error(`Per-export salt was: ${salt}`);
  console.error(
    `Record the salt above out-of-band if you need to reproduce this packet's anonymization. ` +
    `It is not written into the packet.`,
  );
}

main().catch((err) => {
  console.error("build-clinician-packet failed:", err);
  process.exit(1);
});
