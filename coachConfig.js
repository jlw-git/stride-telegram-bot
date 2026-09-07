// Coaching-only tuning. Safety and background agents keep their own settings.
// Preserve the established behavior unless a deployment opts into a tested
// configuration; unknown values fail at startup instead of silently changing it.
const REASONING = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
const SORT = new Set(["default", "latency", "throughput", "price"]);

export function coachingRequestOptions({ reasoning = "low", providerSort = "default" } = {}) {
  if (!REASONING.has(reasoning)) throw new Error("Invalid COACH_REASONING setting");
  if (!SORT.has(providerSort)) throw new Error("Invalid COACH_PROVIDER_SORT setting");
  return {
    reasoning: { effort: reasoning },
    ...(providerSort === "default" ? {} : { provider: { sort: providerSort } }),
  };
}

export function coachingConfigFromEnv(env) {
  const fastText = env.COACH_FAST_TEXT?.trim() || "off";
  if (!["on", "off"].includes(fastText)) throw new Error("Invalid COACH_FAST_TEXT setting");
  const config = {
    reasoning: env.COACH_REASONING?.trim() || "low",
    providerSort: env.COACH_PROVIDER_SORT?.trim() || "default",
    fastText: fastText === "on",
  };
  coachingRequestOptions(config);
  return config;
}

// Known confirmations and active edit flows use the established reasoning
// configuration directly. All fast output is separately checked for effects.
export function canTryFastText(userText, state = {}) {
  if (state.pending_action || state.coaching_paused) return false;
  const text = String(userText);
  return !/\b(?:save|confirm|confirmed|schedule|book|remind|change|move|reschedule|yes|yep|yeah|go ahead|do it|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\b|\b\d{1,2}(?::\d{2}|\s*(?:am|pm))\b/i.test(text);
}
