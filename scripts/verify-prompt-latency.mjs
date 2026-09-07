#!/usr/bin/env node
// Plan 060: preserve runtime instructions while bounding prompt storage work.
// Synthetic storage only; no network or live profiles.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setStorage } from "../storage.js";
import { readArchives, readUserProfile, isNewUser } from "../chatStore.js";
import { buildSystemPrompt, runtimeAgentInstructions, setBundledPrompts } from "../prompts.js";

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const chatId = "prompt-latency-synthetic";
const profile = "# USER.md\n\n## Profile\n- Name: Synthetic\n- Location: Tampines\n- Interests: Walking, Yoga\n- Motivation: Less stress\n- TTM Stage: Preparation\n- Ablation Arm: A\n\n## Notes\n- Prefers short evening walks.\n";
const memory = "# MEMORY.md\n\n## 2026-09-07 18:00\n**User:** Let's walk near home.\n\n**Stride:** Which day fits?\n";
const data = new Map([[`${chatId}/USER.md`, profile], [`${chatId}/MEMORY.md`, memory]]);
const archiveKeys = Array.from({ length: 40 }, (_, index) => {
  const date = new Date(Date.UTC(2026, 6, index + 1)).toISOString().slice(0, 10);
  const key = `${chatId}/memory/${date}.md`;
  data.set(key, `# MEMORY.md\n\n## ${date} 18:00\n**User:** East Coast evening walk ${index}\n\n**Stride:** Let's find a day.\n`);
  return key;
});
const listing = [...archiveKeys.filter((_, i) => i % 2), ...archiveKeys.filter((_, i) => !(i % 2))];
let reads;
let listCalls;
let active;
let maxActive;
let failArchives = false;
function resetCounters() {
  reads = new Map();
  listCalls = 0;
  active = 0;
  maxActive = 0;
}
resetCounters();
const backend = {
  async read(key) {
    reads.set(key, (reads.get(key) || 0) + 1);
    if (key.startsWith(`${chatId}/memory/`)) {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise(setImmediate);
        if (failArchives) throw new Error("Synthetic archive read failed");
      } finally { active--; }
    }
    return data.get(key) ?? null;
  },
  async list(prefix) {
    assert.equal(prefix, `${chatId}/memory/`);
    listCalls++;
    return [...listing];
  },
};
setStorage(backend);

const [agents, soul] = await Promise.all([
  readFile(new URL("../AGENTS.md", import.meta.url), "utf8"),
  readFile(new URL("../SOUL.md", import.meta.url), "utf8"),
]);
const runtimeAgents = runtimeAgentInstructions(agents);

await check("runtime AGENTS sections remain byte-for-byte intact", () => {
  for (const section of agents.split(/(?=^## )/m)) {
    if (/^## (On Every Request|Memory System|Behavioural Rules|Component Rules)/.test(section)) {
      assert.ok(runtimeAgents.includes(section));
    }
  }
});
await check("developer sections disappear without truncating subsequent runtime rules", () => {
  for (const name of ["Tech Stack", "Source of Truth", "File Layout", "Commands", "Don't"]) {
    assert.ok(!runtimeAgents.includes(`## ${name}\n`));
  }
  assert.ok(!runtimeAgents.includes("stride-prototype"));
  assert.ok(!runtimeAgents.includes("npm run dev"));
  assert.ok(runtimeAgents.includes("Samaritans 1767, mindline 1771"));
  assert.ok(runtimeAgents.includes("ONBOARD_COMPLETE"));
  assert.equal(runtimeAgentInstructions("Synthetic instructions"), "Synthetic instructions");
  assert.ok(runtimeAgentInstructions(`${agents}\n## New safety rule\nKeep this.\n`).includes("## New safety rule\nKeep this.\n"));
  const example = "## Runtime example\n```markdown\n## Commands\nKeep this quoted example.\n```\nAfter example.\n";
  assert.equal(runtimeAgentInstructions(example), example);
});

await check("maintenance reads every archive in newest-first order despite unsorted listing", async () => {
  resetCounters();
  const archives = await readArchives(chatId);
  assert.equal(archives.length, 40);
  assert.deepEqual(archives.map(({ date }) => date), archiveKeys.map((key) => key.match(/(\d{4}-\d{2}-\d{2})\.md$/)[1]).reverse());
  assert.equal(reads.size, 40);
  assert.equal(maxActive, 4);
});
await check("bounded retrieval selects newest keys before reading and caps concurrency at four", async () => {
  resetCounters();
  const archives = await readArchives(chatId, { maxDays: 7 });
  assert.equal(archives.length, 7);
  assert.deepEqual([...reads.keys()].sort(), archiveKeys.slice(-7).sort());
  assert.equal(maxActive, 4);
});
await check("empty bounds and missing list support avoid archive reads", async () => {
  resetCounters();
  assert.deepEqual(await readArchives(chatId, { maxDays: 0 }), []);
  assert.equal(listCalls, 0);
  assert.equal(reads.size, 0);
  setStorage({ read: backend.read });
  assert.deepEqual(await readArchives(chatId), []);
  setStorage(backend);
});

await check("disk and Worker bundle paths use identical compact instructions and intact SOUL", async () => {
  const localPrompt = await buildSystemPrompt(chatId);
  setBundledPrompts({ agents, soul });
  const workerPrompt = await buildSystemPrompt(chatId);
  assert.equal(workerPrompt, localPrompt);
  assert.ok(workerPrompt.includes(runtimeAgents));
  assert.ok(workerPrompt.includes(soul));
  assert.ok(workerPrompt.includes(profile));
  assert.ok(workerPrompt.includes(memory));
  assert.ok(!workerPrompt.includes("## Tech Stack\n"));
});
await check("prompt uses one profile snapshot while preserving onboarding and TTM decisions", async () => {
  resetCounters();
  const complete = await buildSystemPrompt(chatId);
  assert.equal(reads.get(`${chatId}/USER.md`), 1);
  assert.ok(!complete.includes("ONBOARDING MODE — STRICT"));
  assert.ok(complete.includes("TTM Coaching Guidance (current stage: Preparation)"));
  assert.equal((await readUserProfile(chatId)).interests.length, 2);
  assert.equal(await isNewUser(chatId), false);
  data.set(`${chatId}/USER.md`, profile.replace("- Interests: Walking, Yoga", "- Interests:").replace("- Ablation Arm: A", "- Ablation Arm: B"));
  resetCounters();
  const incomplete = await buildSystemPrompt(chatId);
  assert.equal(reads.get(`${chatId}/USER.md`), 1);
  assert.ok(incomplete.includes("ONBOARDING MODE — STRICT"));
  assert.ok(!incomplete.includes("# TTM Coaching Guidance"));
  assert.equal(await isNewUser(chatId), true);
  data.set(`${chatId}/USER.md`, profile);
});
await check("queries below the distinct-term score threshold perform no archive I/O", async () => {
  for (const userText of ["", "ok", "walk", "walk walk", "I want to walk"]) {
    resetCounters();
    const prompt = await buildSystemPrompt(chatId, { retrieval: true, userText });
    assert.equal(listCalls, 0, userText);
    assert.ok(!prompt.includes("# Relevant past moments"), userText);
  }
  resetCounters();
  await buildSystemPrompt(chatId, { retrieval: false, userText: "East Coast" });
  assert.equal(listCalls, 0);
});
await check("interactive prompts read only the newest 30 archives and include matching memories", async () => {
  resetCounters();
  const prompt = await buildSystemPrompt(chatId, { retrieval: true, userText: "East Coast" });
  const archiveReads = [...reads.keys()].filter((key) => key.startsWith(`${chatId}/memory/`));
  assert.deepEqual(archiveReads.sort(), archiveKeys.slice(-30).sort());
  assert.equal(maxActive, 4);
  assert.equal(reads.get(`${chatId}/USER.md`), 1);
  assert.ok(prompt.includes("# Relevant past moments"));
  assert.ok(prompt.includes("(2026-08-09)"));
  assert.ok(prompt.indexOf("# Relevant past moments") < prompt.indexOf(memory));
});
await check("archive failure remains best-effort and preserves the live conversation", async () => {
  resetCounters();
  failArchives = true;
  const prompt = await buildSystemPrompt(chatId, { retrieval: true, userText: "East Coast" });
  assert.ok(!prompt.includes("# Relevant past moments"));
  assert.ok(prompt.includes(memory));
  assert.equal(active, 0, "no archive readers remain after failure");
  assert.equal([...reads.keys()].filter((key) => key.startsWith(`${chatId}/memory/`)).length, 4);
  failArchives = false;
});

setBundledPrompts({ agents: null, soul: null });
console.log(`\nShared instructions: ${agents.length + soul.length} → ${runtimeAgents.length + soul.length} chars (${agents.length - runtimeAgents.length} removed).`);
console.log(`${passed} passed, 0 failed`);
