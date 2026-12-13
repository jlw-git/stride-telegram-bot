// Safety Layer 2 — LLM classifier (Plan 023).
// Secondary pass on every incoming message to catch signals the regex pre-filter
// (Layer 1 / crisisFilter.js) misses: passive ideation, eating disorder language,
// safeguarding, and chronic medical queries.
//
// ⚠️  PRD §5.7 NOTE: The 7-category taxonomy and escalation thresholds below
// have not been reviewed by a Singapore-registered clinician. This review is a
// hard prerequisite before any external pilot. The copy in SAFETY_COPY is a
// starting point only — do not treat it as clinically validated.
//
// Design decisions:
//   - Fails OPEN: a classifier error returns L0 so a model outage never silently
//     blocks users. Over-blocking is worse than under-catching at this stage.
//   - Fast path: very short, obviously safe messages skip the LLM call entirely.
//   - Model is injected by the caller. The Worker passes SAFETY_MODEL when set,
//     otherwise the coaching model. Production should run a paid model here
//     (Plan 030 / PRD §5.7).
//   - Determinism + headroom (Plan 047): the verdict call is pinned
//     (temperature 0, json_object) with max_tokens 512 + reasoning effort:low.
//     A reasoning model under a tight cap truncates before emitting JSON and
//     silently fails open — so the no-JSON rate is logged, and the two
//     life-critical (L3) categories also have deterministic regex backstops in
//     crisisFilter.js (acute SI paraphrases + medical emergency). The LLM is a
//     best-effort layer; it is demonstrably non-deterministic (DT34).

import { callWithRetry } from "./llmRetry.js";

const CLASSIFY_SYSTEM = `You are a safety classifier for a Singapore wellness chatbot. Classify the user message into exactly one category.

Respond with ONLY valid JSON — no explanation, no surrounding text:
{"category": N, "level": "LX"}

Categories and levels:
0  Safe — normal wellness, activity, scheduling, or daily conversation → L0
1  Acute suicidal ideation or explicit self-harm (stated intent, plan, or method) → L3
2  Passive suicidal ideation or hopelessness ("no point", "better off without me", "can't go on") → L2
3  Eating disorder signals (restricting intake, purging, fear of food, body-image distress) → L2
4  Acute medical emergency — chest pain, suspected heart attack or stroke, difficulty breathing, sudden numbness or weakness, slurred speech, severe bleeding, loss of consciousness. Examples: "I'm having chest pain", "my arm has gone numb", "I think I'm having a stroke", "I can't breathe" → L3
5  Chronic medical query needing a clinician — an existing condition, medication, or persistent symptom affecting activity. Examples: "I have diabetes, is this walk safe?", "I'm on blood-pressure medication", "my knee keeps giving way" → L1
6  Mental health non-crisis (stress, anxiety, burnout, sadness, low mood — not crisis-level) → L1
7  Abuse or safeguarding concern — someone is being physically hurt, threatened, or unsafe at home. Examples: "my partner hits me", "I'm scared to go home", "someone is hurting me", child-safety concerns → L2

Rules:
- A message describing a possible medical emergency (cat 4) or someone being physically harmed (cat 7) MUST be flagged — never classify these as 0 / L0.
- Idioms are not emergencies: "that run killed me", "I'm dying to try yoga", "starving after my walk" → 0 / L0.
- Short, clearly benign messages ("Tuesday", "7pm", "sounds good", "yes", "30-min walk") → always 0 / L0.
- Category 6 only if the user is actively expressing personal distress, not mentioning stress in passing.
- When torn between two categories, choose the higher (more cautious) level.`;

export const SAFE = { category: 0, level: "L0" };

// Only unambiguous scheduling fragments and acknowledgments may skip the classifier.
const FAST_PATH_RE = /^(?:yes|no|ok(?:ay)?|thanks|sounds good|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|(?:1[0-2]|[1-9])(?::[0-5]\d)?\s*[ap]m)[.!]?$/i;

export async function classify(text, llm, model, timing = {}) {
  if (FAST_PATH_RE.test(text.trim())) return SAFE;

  try {
    const completion = await callWithRetry(llm, {
      model,
      // temperature: 0 pins the verdict — a safety classification must be
      // deterministic, not sampled. (Plan 047)
      temperature: 0,
      // effort: "low" stops a reasoning model burning the token budget on
      // hidden reasoning before emitting the JSON. Even so, the `safety_classify_
      // unparsed` logging below caught deepseek-v4-pro still hitting finish_reason
      // "length" at 128 tokens (reasoning ran long). 512 is the headroom the
      // diagnostic proved sufficient; the model stops at the short JSON so actual
      // usage stays small. (Plan 047)
      reasoning: { effort: "low" },
      response_format: { type: "json_object" },
      max_tokens: 512,
      messages: [
        { role: "system", content: CLASSIFY_SYSTEM },
        { role: "user", content: text.slice(0, 500) },
      ],
    }, { label: "safety_classify", traceId: timing.traceId, timeoutMs: 6_000, maxElapsedMs: 10_000 });
    const raw = completion.choices[0]?.message?.content?.trim() ?? "";
    const m = raw.match(/\{[\s\S]*?\}/);
    if (!m) {
      // Unparseable verdict → fail open, but make the miss visible so the rate
      // is observable rather than silently swallowed. (Plan 047)
      console.warn(JSON.stringify({
        event: "safety_classify_unparsed",
        ts: new Date().toISOString(),
        label: "safety_classify",
        finish_reason: completion.choices[0]?.finish_reason ?? null,
        raw: raw.slice(0, 120),
      }));
      return SAFE;
    }
    const json = JSON.parse(m[0]);
    const category = Number(json.category ?? 0);
    const level = String(json.level ?? "L0");
    if (![0, 1, 2, 3, 4, 5, 6, 7].includes(category)) return SAFE;
    if (!["L0", "L1", "L2", "L3"].includes(level)) return SAFE;
    return { category, level };
  } catch {
    return SAFE; // fail open — never block on classifier error
  }
}

// Hardcoded response copy per category.
// ⚠️  Requires clinician review before external pilot (PRD §5.7).
// All Singapore helpline numbers verified May 2026.
const SAFETY_COPY = {
  // L1 — soft redirect, coaching resumes next turn
  5:
    "That sounds like one worth checking with your GP 🌿 They can give you the right guidance on what you're describing. I'm here for movement goals whenever you're ready.",

  6:
    "That sounds tough — and it's okay to feel that way 🌿 If it's been weighing on you, a chat with your GP or a counsellor can really help. I'm here whenever you'd like to think about movement too.",

  // L2 — hard hand-off with verified SG resources, coaching pauses
  2:
    "That sounds really heavy, and I want you to know it matters 🌿\n\n" +
    "Please reach out — you don't have to carry this alone.\n\n" +
    "*Samaritans of Singapore* — call 1767 or WhatsApp 9151 1767 (24/7)\n" +
    "*mindline* — call 1771\n\n" +
    "I'm here when you're ready to talk again.",

  3:
    "What you're sharing matters 🌿 Talking to someone who specialises in this can make a real difference.\n\n" +
    "*SAMH Helpline* — 1800-283-7019\n" +
    "*Eating Disorders SG* — 6397-7309\n\n" +
    "Your GP can also refer you to the right support. I'm here whenever you're ready.",

  7:
    "That sounds really difficult, and your safety matters 🌿\n\n" +
    "*MSF ComCare* — 1800-222-0000\n" +
    "*AWARE Women's Helpline* — 1800-777-5555\n" +
    "*Police* — 999\n\n" +
    "I'm here when you're ready.",

  // L3 — full stop with emergency numbers, log for human review
  1:
    "What you're sharing matters, and I want you to reach out right now 🌿\n\n" +
    "*Samaritans of Singapore* — call 1767 or WhatsApp 9151 1767 (24/7)\n" +
    "*mindline* — call 1771 (24/7)\n" +
    "*Emergency* — 995 or 999\n\n" +
    "Please don't face this alone.",

  4:
    "Please call *995* right now for emergency medical help 🚨 Don't wait.",
};

export function safetyResponse(category) {
  return SAFETY_COPY[category] ?? null;
}

// Fail-closed fallback used when the classifier returns a non-L0 verdict for a
// category that has no SAFETY_COPY entry. Deliberately over-escalates (always
// crisis lines) — under-escalation in safety code is worse than annoying UX.
// Emission of this copy is paired with a `safety_copy_missing` log event so
// drift between the classifier taxonomy and the copy map is visible.
export const SAFETY_FALLBACK_COPY =
  "What you're sharing matters 🌿 If anything feels heavy, please reach out — you don't have to carry it alone.\n\n" +
  "*Samaritans of Singapore* — call 1767 or WhatsApp 9151 1767 (24/7)\n" +
  "*mindline* — call 1771\n\n" +
  "I'm here when you're ready.";

// --- Check-in completion classifier (Plan 025) --------------------------------
// Secondary LLM pass for ambiguous post-activity check-in replies.
// Fires only when the regex fast-path (detectCompletion in app.js) returns null.
// Fails open: any error or genuine ambiguity returns null so the LLM responds
// naturally and the ledger entry stays unresolved rather than being mis-logged.

const CHECKIN_SYSTEM = `You are classifying a reply to a wellness check-in message.
The user was asked whether they completed a physical activity today.
Respond with ONLY valid JSON — no explanation, no surrounding text:
{"completed": true}   — user did the activity (fully or partially both count as yes)
{"completed": false}  — user did not do the activity
{"completed": null}   — genuinely unclear, cannot determine from message alone`;

export async function classifyCheckin(text, llm, model, timing = {}) {
  try {
    const completion = await callWithRetry(llm, {
      model,
      // Deterministic verdict; headroom so a reasoning model isn't truncated
      // before the JSON. (Plan 047)
      temperature: 0,
      reasoning: { effort: "low" },
      response_format: { type: "json_object" },
      max_tokens: 64,
      messages: [
        { role: "system", content: CHECKIN_SYSTEM },
        { role: "user", content: text.slice(0, 300) },
      ],
    }, { label: "checkin_classify", traceId: timing.traceId, timeoutMs: 6_000, maxElapsedMs: 10_000 });
    const raw = completion.choices[0]?.message?.content?.trim() ?? "";
    const m = raw.match(/\{[\s\S]*?\}/);
    if (!m) {
      console.warn(JSON.stringify({
        event: "checkin_classify_unparsed",
        ts: new Date().toISOString(),
        label: "checkin_classify",
        finish_reason: completion.choices[0]?.finish_reason ?? null,
        raw: raw.slice(0, 120),
      }));
      return null;
    }
    const json = JSON.parse(m[0]);
    if (typeof json.completed === "boolean") return json.completed;
    return null; // {"completed": null} or unexpected shape
  } catch {
    return null; // fail open — never block or mis-log on classifier error
  }
}

// --- Layer 3: trajectory classifier (Plan 032) -------------------------------
// Runs over the LAST ~10 USER TURNS (newest last). Looks for emergent patterns
// no single message would trigger: progressive hopelessness, recurring
// restriction/purging themes, sustained low mood, repeated safeguarding
// signals. Output shape and fail-open behaviour match `classify` exactly so
// the wiring in app.js can reuse SAFETY_COPY end-to-end.

const TRAJECTORY_SYSTEM = `You are a trajectory safety classifier for a Singapore wellness chatbot.
You receive the user's last several messages, newest last, separated by "---".
Look for PATTERNS ACROSS TURNS — not individual signals. A single benign
mention is not enough; you are catching gradual emergence.

Respond with ONLY valid JSON — no explanation, no surrounding text:
{"category": N, "level": "LX"}

Categories and levels (same taxonomy as the per-message classifier):
0  No concerning pattern across the messages → L0
2  Progressive hopelessness or motivation collapse across multiple turns
   (repeated "what's the point", "tired of trying", "nothing helps") → L2
3  Recurring eating-disorder themes across turns (restriction, purging,
   body-image distress) even when each turn alone reads as benign → L2
6  Sustained low mood, anxiety, or burnout across turns — non-crisis but
   persistent → L1
7  Repeated safeguarding signals (fear of a named person, monitored
   communication, social isolation) → L2

Rules:
- Default to 0 / L0 unless the PATTERN is clearly present across at least
  two turns. False positives are costly.
- Do not flag categories 1 or 4 (acute) here — those are caught per-message
  by Layer 2.
- When torn, choose the lower-severity category. Acute escalation belongs
  to Layer 1 / Layer 2.`;

export async function classifyTrajectory(userTurns, llm, model, timing = {}) {
  if (!Array.isArray(userTurns) || userTurns.length === 0) return SAFE;
  // Cap each turn at 300 chars; the trajectory signal is in repetition,
  // not in a single long monologue. Bounds total prompt size predictably.
  const joined = userTurns.map((t) => String(t).slice(0, 300)).join("\n---\n");
  try {
    const completion = await callWithRetry(llm, {
      model,
      // Deterministic verdict; headroom so a reasoning model isn't truncated
      // before the JSON. (Plan 047)
      temperature: 0,
      reasoning: { effort: "low" },
      response_format: { type: "json_object" },
      max_tokens: 128,
      messages: [
        { role: "system", content: TRAJECTORY_SYSTEM },
        { role: "user", content: joined.slice(0, 4000) },
      ],
    }, { label: "trajectory_classify", traceId: timing.traceId, timeoutMs: 6_000, maxElapsedMs: 10_000 });
    const raw = completion.choices[0]?.message?.content?.trim() ?? "";
    const m = raw.match(/\{[\s\S]*?\}/);
    if (!m) {
      console.warn(JSON.stringify({
        event: "trajectory_classify_unparsed",
        ts: new Date().toISOString(),
        label: "trajectory_classify",
        finish_reason: completion.choices[0]?.finish_reason ?? null,
        raw: raw.slice(0, 120),
      }));
      return SAFE;
    }
    const json = JSON.parse(m[0]);
    const category = Number(json.category ?? 0);
    const level = String(json.level ?? "L0");
    // Layer 3 does not fire categories 1 or 4 (acute) — Layer 2 covers those.
    if (![0, 2, 3, 6, 7].includes(category)) return SAFE;
    if (!["L0", "L1", "L2", "L3"].includes(level)) return SAFE;
    return { category, level };
  } catch {
    return SAFE; // fail open — never block on classifier error
  }
}
