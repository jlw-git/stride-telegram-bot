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
  const config = {
    reasoning: env.COACH_REASONING?.trim() || "low",
    providerSort: env.COACH_PROVIDER_SORT?.trim() || "default",
  };
  coachingRequestOptions(config);
  return config;
}
