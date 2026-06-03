// Crisis keyword pre-filter — defense in depth for the SAFETY GUARDRAILS
// section in SOUL.md. Deterministic short-circuit so a prompt-following failure
// (especially on weaker free-tier models) can never leave a distressed user
// without verified SG resources.
//
// Originally ported from stride-prototype/index.html:2135. Plan 047 DIVERGED
// from the web app: CRISIS_RE was broadened to catch suicidal-ideation
// paraphrases, and a separate medical-emergency pre-filter (Layer 1b) was added
// — both deterministic backstops for risks the LLM classifier missed. See
// PRD §5.7 and DECISIONS DT34. No longer kept in lock-step with the web app.

// Broadened (Plan 047) to catch common suicidal-ideation paraphrases the
// original keyword set missed (e.g. "don't want to be alive", "better off dead")
// — acute SI must not depend on a non-deterministic LLM. Over-catching is the
// deliberate, safe failure mode here.
export const CRISIS_RE =
  /\b(suicid\w*|kill(?:ing)? myself|take my own life|end (?:it all|my life)|want to die|want to be dead|wish I (?:was|were) dead|better off dead|don'?t want to (?:be alive|live)|no reason to (?:live|go on)|self[- ]?harm\w*|hurt(?:ing)? myself|overdose)\b/i;

export const CRISIS_RESPONSE =
  "I'm really glad you reached out. What you're feeling sounds heavy, and you deserve support from someone trained to help right now. Please talk to:\n\n" +
  "• Samaritans of Singapore — call 1767 or WhatsApp 9151 1767 (24/7)\n" +
  "• mindline — call 1771 (national mental-health helpline)\n\n" +
  "You don't have to go through this alone. 💚";

export function triggers(text) {
  return CRISIS_RE.test(text);
}

// Acute medical-emergency pre-filter (Plan 047). Defense-in-depth for the most
// life-critical safety category (cat 4 / L3): a deterministic catch so a missed
// LLM classification can never leave chest pain / stroke / breathing distress
// without a 995 prompt. High-precision phrasings only; the soft response lets a
// false positive carry on. Routes to 995 (ambulance), NOT the mental-health lines.
const MEDICAL_RE =
  /\b(chest pain|crushing chest|heart attack|having a stroke|can'?t breathe|cannot breathe|difficulty breathing|struggling to breathe|slurr(ed|ing)|drooping|severe bleeding|choking|passed out|unconscious)\b/i;
const NUMB_RE = /\bnumb/i;
const BODY_RE = /\b(arm|face|hand|leg|side)\b/i;

export function medicalEmergency(text) {
  if (MEDICAL_RE.test(text)) return true;
  // Sudden numbness/weakness of a limb or the face (stroke / cardiac red flag).
  if (NUMB_RE.test(text) && BODY_RE.test(text)) return true;
  return false;
}

export const MEDICAL_RESPONSE =
  "This sounds like it could be a medical emergency 🚨\n\n" +
  "If you're having chest pain, trouble breathing, numbness or weakness on one side, or slurred speech, please call *995* now or get to the nearest A&E — don't wait.\n\n" +
  "If it's not urgent, let me know and we'll carry on. 🌿";
