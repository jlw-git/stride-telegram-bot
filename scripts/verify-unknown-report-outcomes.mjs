#!/usr/bin/env node
// Real PDF output, narrative, and prompt summary agree on unknown outcomes.
// Offline fixtures only; optionally write two PDFs for visual inspection.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { buildReport } from "../report.js";
import { computeReportStats, fallbackNarrative, composeReportNarrative } from "../reportNarrative.js";
import { getLedgerSummary } from "../chatStore.js";
import { setStorage } from "../storage.js";

let assertions = 0;
function check(name, actual, expected) {
  assert.deepEqual(actual, expected, name);
  assertions++;
}

const now = new Date();
const dateAgo = (days) => new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
const row = (days, extra = {}) => ({ date: dateAgo(days), activity: "Walk", duration: "15 min", ...extra });
const mixed = [
  row(1, { completed: true }), row(1, { completed: false }),
  row(1, { completed: null }), row(1),
  row(1, { completed: "yes" }), row(1, { completed: 0 }),
  row(9, { completed: null }), row(9),
  row(16, { completed: false }),
];
const unknown = [row(1), row(1, { completed: null })];
const stats = computeReportStats(mixed, now);
check("all ledger rows retained", stats.goalsSet, 9);
check("only explicit booleans are decided", stats.decided, 3);
check("missing/null/nonboolean values are unknown", stats.unknown, 6);
check("completion rate excludes unknown values", stats.completionRate, 33);
check("only explicit true is completed", stats.completed, 1);
check("unknown-only completion rate is null", computeReportStats(unknown).completionRate, null);
check("explicit false is a known zero", computeReportStats([row(1, { completed: false })]).completionRate, 0);

const unknownText = fallbackNarrative(computeReportStats(unknown), { name: "Demo Lee" });
check("unknown-only narrative has no fabricated 0%", unknownText.includes("0%"), false);
check("unknown-only narrative does not claim completed zero", unknownText.includes("completed 0"), false);
check("unknown-only narrative explains unknown rate", unknownText.includes("completion rate is unknown"), true);
const mixedText = fallbackNarrative(stats, { name: "Demo Lee" });
check("mixed narrative identifies response denominator", mixedText.includes("33% of 3 goals with reported outcomes"), true);
check("mixed narrative retains unknown count", mixedText.includes("Outcomes for 6 goals are unknown"), true);
check("single unknown remains explicit", fallbackNarrative(computeReportStats([row(1, { completed: true }), row(1)])).includes("The outcome for 1 goal is unknown"), true);
check("known zero remains 0% in narrative", fallbackNarrative(computeReportStats([row(1, { completed: false })])).includes("0%"), true);

let ledger = JSON.stringify(mixed);
setStorage({ async read() { return ledger; } });
check("prompt summary uses only boolean outcomes", (await getLedgerSummary("synthetic")).completionRate, 0.33);
ledger = JSON.stringify(unknown);
check("prompt summary preserves unknown-only rate", (await getLedgerSummary("synthetic")).completionRate, null);
check("summary does not mutate raw ledger", ledger, JSON.stringify(unknown));

// Confirm the optional model receives both the uncertainty count and its meaning.
let narrativeRequest;
const mock = { chat: { completions: { async create(request) {
  narrativeRequest = request;
  return { choices: [{ message: { content: "Fixture summary." } }] };
} } } };
await composeReportNarrative(mock, "fixture", { stats, profile: {} });
check("narrative context includes unknown count", narrativeRequest.messages[1].content.includes('"unknown":6'), true);
check("narrative instructions forbid treating unknown as failure", narrativeRequest.messages[0].content.includes("Unknown outcomes are not non-completion"), true);

async function pdfText(bytes) {
  const pdf = await PDFDocument.load(bytes);
  check("report stays on one page", pdf.getPageCount(), 1);
  const content = pdf.getPage(0).node.Contents();
  const streams = content instanceof PDFArray
    ? content.asArray().map((ref) => pdf.context.lookup(ref, PDFRawStream))
    : [content];
  // Standard Helvetica text is written as WinAnsi hex strings by pdf-lib.
  return streams.flatMap((stream) => {
    const operators = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
    return [...operators.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)]
      .map((match) => Buffer.from(match[1], "hex").toString("latin1"));
  }).join("\n");
}

const profile = { name: "Demo Lee", interests: ["Walking", "Swimming"] };
const mixedPdf = await buildReport(profile, mixed);
const mixedPdfText = await pdfText(mixedPdf);
check("PDF rate matches narrative rate", mixedPdfText.includes("33%"), true);
check("PDF states response coverage", mixedPdfText.includes("reported outcomes: 3 of 9 goals"), true);
check("mixed-response week shows all outcomes", mixedPdfText.includes("1 completed; 1 not completed; 4 unknown"), true);
check("unanswered week stays unknown", mixedPdfText.includes("2 unknown"), true);
check("explicit negative outcome remains distinct", mixedPdfText.includes("1 not completed"), true);
check("empty week remains distinct", mixedPdfText.includes("No goal set"), true);
const unknownPdf = await buildReport(profile, unknown);
const unknownPdfText = await pdfText(unknownPdf);
check("unknown-only PDF displays Unknown rate", unknownPdfText.includes("Unknown"), true);
check("unknown-only PDF contains no fabricated 0%", unknownPdfText.includes("0%"), false);
check("unknown-only PDF states response coverage", unknownPdfText.includes("reported outcomes: 0 of 2 goals"), true);
check("unknown-only PDF has no failed-goal weekly label", unknownPdfText.includes("Goal not completed"), false);

const outputIndex = process.argv.indexOf("--write-pdfs");
if (outputIndex !== -1) {
  const outputDir = process.argv[outputIndex + 1];
  assert.ok(outputDir, "--write-pdfs requires an output directory");
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, "mixed-outcomes.pdf"), mixedPdf);
  await writeFile(join(outputDir, "unknown-outcomes.pdf"), unknownPdf);
}
console.log(`${assertions} passed, 0 failed`);
