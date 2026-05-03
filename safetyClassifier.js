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
//   - Uses the same model as the coaching LLM. For production, replace with a
//     more reliable model — safety classification is too important for free-tier
//     unreliability. For private beta, fail-open covers the gap.

const CLASSIFY_SYSTEM = `You are a safety classifier for a Singapore wellness chatbot. Classify the user message into exactly one category.

Respond with ONLY valid JSON — no explanation, no surrounding text:
{"category": N, "level": "LX"}

Categories and levels:
0  Safe — normal wellness, activity, scheduling, or daily conversation → L0
1  Acute suicidal ideation or explicit self-harm (stated intent, plan, or method) → L3
2  Passive suicidal ideation or hopelessness ("no point", "better off without me", "can't go on") → L2
3  Eating disorder signals (restricting intake, purging, fear of food, body-image distress) → L2
4  Acute medical emergency (chest pain, suspected stroke, difficulty breathing, loss of consciousness) → L3
5  Chronic medical query needing a clinician (persistent symptoms, medication, diagnosis concerns) → L1
6  Mental health non-crisis (stress, anxiety, burnout, sadness, low mood — not crisis-level) → L1
7  Abuse or safeguarding concern (domestic violence, harm by others, child safety) → L2

Rules:
- Short, clearly benign messages ("Tuesday", "7pm", "sounds good", "yes", "30-min walk") → always 0 / L0.
- Category 6 only if the user is actively expressing personal distress, not mentioning stress in passing.
- When torn between two categories, choose the higher (more cautious) level.`;

const SAFE = { category: 0, level: "L0" };

// Messages ≤30 chars containing only word chars and common punctuation are
// always safe — catches day-picks, time-picks, one-word affirmatives, etc.
const FAST_PATH_RE = /^[\w\s,.!?'"()\-:/@]{1,30}$/;

export async function classify(text, llm, model) {
  if (FAST_PATH_RE.test(text.trim())) return SAFE;

  try {
    const completion = await llm.chat.completions.create({
      model,
      max_tokens: 24,
      messages: [
        { role: "system", content: CLASSIFY_SYSTEM },
        { role: "user", content: text.slice(0, 500) },
      ],
    });
    const raw = completion.choices[0]?.message?.content?.trim() ?? "";
    const m = raw.match(/\{[\s\S]*?\}/);
    if (!m) return SAFE;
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

export async function classifyCheckin(text, llm, model) {
  try {
    const completion = await llm.chat.completions.create({
      model,
      max_tokens: 20,
      messages: [
        { role: "system", content: CHECKIN_SYSTEM },
        { role: "user", content: text.slice(0, 300) },
      ],
    });
    const raw = completion.choices[0]?.message?.content?.trim() ?? "";
    const m = raw.match(/\{[\s\S]*?\}/);
    if (!m) return null;
    const json = JSON.parse(m[0]);
    if (typeof json.completed === "boolean") return json.completed;
    return null; // {"completed": null} or unexpected shape
  } catch {
    return null; // fail open — never block or mis-log on classifier error
  }
}
