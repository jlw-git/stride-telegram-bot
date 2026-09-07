// Small deterministic continuations. Never derive a commitment from these
// messages or feed provider output into a recovery path.
// Deliberately limited vocabulary: unfamiliar context (including a medical
// condition) needs the full conversation handler, even if safety fails open.
const TIME_PRESSURE_WORDS = new Set((
  "i i'm im my me you your can could would how do to find make fit time for in into on at " +
  "today tonight tomorrow night nights evening evenings after work most days day week same too " +
  "so very really a an the something have has is it's it am are busy packed no little not enough " +
  "tight break between things help short quick easy small indoor home activity activities " +
  "lunchtime lunch option options movement exercise somewhere else still get any more only " +
  "and but or that this with around off of some spare available much when"
).split(" "));
const TIME_HELP = /\bhow (?:can i |do i |to )?(?:find|make|fit)|\bhelp me (?:find|fit|make)|\b(?:can|could)\b[^.!?]*\b(?:fit|find time|make time)\b/;

export function timePressureReply(userText, profile, state = {}) {
  if (!profile?.name || !profile.location || !profile.interests?.length || !profile.motivation ||
      state.pending_action || state.coaching_paused) return null;
  const text = String(userText).toLowerCase().replace(/[’‘]/g, "'");
  if (text.length > 350) return null;
  if (!/\b(?:busy|packed|no time|little time|not enough time|time is tight)\b/.test(text)) return null;
  const helpStart = text.search(TIME_HELP);
  if (helpStart < 0) return null;
  if (/[^a-z'\s,.!?-]/.test(text) ||
      (text.match(/[a-z]+(?:'[a-z]+)?/g) ?? []).some(word => !TIME_PRESSURE_WORDS.has(word))) return null;
  if (/\bno\b(?! time)|\bnot\b(?! enough time)/.test(text)) return null;
  const question = text.slice(helpStart);
  if (/\b(?:today|tomorrow|tonight|night|evening|at|on)\b/.test(question)) return null;
  const first = /\b(?:lunchtime|lunch break)\b/.test(text)
    ? "If a lunch break opens up, then a few minutes of comfortable movement could fit."
    : "If your day is packed, then look for a small gap between things you already do; another day is fine too.";
  const second = "And if you're not feeling up to it, a shorter, gentler version is an option.";
  const next = state.current_goal && !state.current_goal.completed
    ? "Your plan stays saved. You can make it easier or change its time below. What window, if any, feels workable?"
    : "What small window, if any, feels workable for you?";
  return `${first}\n\n${second}\n\n${next} 🌿`;
}

export function coachingRecoveryReply(state = {}) {
  const next = state.current_goal
    ? "Your saved plan is still at /plan. Say ‘continue’ when you're ready to pick up from your message."
    : "Say ‘continue’ when you're ready to pick up from your message.";
  return `I've kept your message, but couldn't finish the reply just now 🌿 ${next}`;
}
