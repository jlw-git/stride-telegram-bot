// A coaching turn has one elapsed-time budget, including recovery from an
// HTTP-successful response that contains only reasoning or internal markers.
// Parsing never executes the model's requested side effects.
import { extract } from "./weekCard.js";
import { extractFromToolCalls } from "./coachTools.js";
import { callWithRetry } from "./llmRetry.js";

export { llmFailureMetadata as coachingFailureMetadata } from "./llmRetry.js";

export function parseCoachCompletion(completion) {
  const message = Array.isArray(completion?.choices) ? completion.choices[0]?.message : null;
  const text = typeof message?.content === "string" ? message.content.trim() : "";
  const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  const extracted = toolCalls.length
    ? extractFromToolCalls({ content: text, tool_calls: toolCalls })
    : extract(text);
  return { text, extracted, usable: Boolean(extracted.cleaned || extracted.card) };
}

function failure(code) {
  return Object.assign(new Error(code), { code });
}

export async function runCoachingTurn(llm, params, {
  traceId,
  budgetMs = 25_000,
  onAttempt = (_label, work) => work(),
} = {}) {
  if (!Number.isFinite(budgetMs) || budgetMs < 0) {
    throw failure("STRIDE_COACH_INVALID_BUDGET");
  }
  const deadline = Date.now() + budgetMs;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (Date.now() >= deadline) throw failure("STRIDE_LLM_DEADLINE");
    const label = attempt === 0 ? "coaching" : "coaching_empty_retry";
    const completion = await onAttempt(label, () => callWithRetry(llm, params, {
      label,
      traceId,
      maxElapsedMs: Math.max(0, deadline - Date.now()),
    }));
    const parsed = parseCoachCompletion(completion);
    if (parsed.usable) return parsed;
    console.warn(JSON.stringify({
      ts: new Date().toISOString(), event: "coaching_unusable",
      trace_id: traceId ?? null, attempt: attempt + 1,
      code: "STRIDE_COACH_UNUSABLE",
      remaining_ms: Math.max(0, deadline - Date.now()),
    }));
  }
  throw failure("STRIDE_COACH_UNUSABLE");
}
