// Crisis keyword pre-filter — defense in depth for the SAFETY GUARDRAILS
// section in SOUL.md. Deterministic short-circuit so a prompt-following failure
// (especially on weaker free-tier models) can never leave a distressed user
// without verified SG resources.
//
// Ported verbatim from stride-prototype/index.html:2135. Keep the regex and
// response text in sync with the web app and PRD §5.10.

export const CRISIS_RE =
  /\b(suicid\w*|kill(?:ing)? myself|want to die|end it all|self[- ]?harm\w*|hurt(?:ing)? myself|overdose)\b/i;

export const CRISIS_RESPONSE =
  "I'm really glad you reached out. What you're feeling sounds heavy, and you deserve support from someone trained to help right now. Please talk to:\n\n" +
  "• Samaritans of Singapore — call 1767 or WhatsApp 9151 1767 (24/7)\n" +
  "• mindline — call 1771 (national mental-health helpline)\n\n" +
  "You don't have to go through this alone. 💚";

export function triggers(text) {
  return CRISIS_RE.test(text);
}
