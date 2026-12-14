import assert from "node:assert/strict";
import { buildScorecard } from "./usage-scorecard.mjs";

const journal = day => "<!-- started: " + day + " -->\n\n";
const exchange = time => "## " + time + "\n**User:** test\n> ## quoted line\n\n**Stride:** reply\n\n";
const old = exchange("2026-09-13 15:59");
const monday = exchange("2026-09-13 16:00"); // Monday at midnight in Singapore
const lastWeek = journal("2026-12-07") + exchange("2026-12-07 01:30");
const data = {
  "1/memory/2026-09-13.md": journal("2026-09-13") + old + monday + monday,
  "1/MEMORY.md": lastWeek + "## 2026-12-07 01:31\n**User:** incomplete\n",
  "2/memory/2026-12-07.md": lastWeek,
  "2/MEMORY.md": lastWeek, // same journal visible twice during rollover
  "3/MEMORY.md": journal("2026-12-13") + exchange("2026-12-13 16:00"),
  "4/MEMORY.md": journal("2026-12-13"), // an initialized chat with no exchanges
  "5/MEMORY.md": journal("2026-09-13") + monday,
  "6/MEMORY.md": journal("2026-12-13") + exchange("2026-12-13 15:59"),
};
const files = [...Object.keys(data), "7/USER.md", "7/safety_samples.jsonl", "cache/MEMORY.md"];
const read = async key => {
  assert.ok(key in data && !key.startsWith("5/"), "Read only eligible journals");
  return data[key];
};
const result = await buildScorecard({ files, read, production: true, asOf: "2026-12-13", excluded: new Set(["5"]) });
assert.equal(result.weeks.length, 13);
assert.deepEqual(result.weeks[0], { start: "2026-09-14", end: "2026-09-20", first: 0, returning: 1, active: 1, exchanges: 2 });
assert.deepEqual(result.weeks[12], { start: "2026-12-07", end: "2026-12-13", first: 2, returning: 1, active: 3, exchanges: 3 });
assert.equal(result.distinct, 3);
assert.equal(result.skipped, 1);
assert.equal(result.latest, "2026-12-13");
const partial = await buildScorecard({ files: [], read, production: true, asOf: "2027-01-01" });
assert.equal(partial.weeks[12].start, "2026-12-28");
assert.equal(partial.weeks[12].end, "2027-01-01");
assert.equal(partial.latest, null);
await assert.rejects(() => buildScorecard({ files: ["1/MEMORY.md"], read: async () => null, asOf: "2026-09-14" }), /changed/);
await assert.rejects(() => buildScorecard({ files: [], read, asOf: "2026-02-31" }), /calendar date/);
console.log("11 scorecard checks passed");
