// OpenRouter retry helper (Plan 029).
// Bounded exponential backoff for transient upstream failures.
// Used by every LLM call site so a single 503 doesn't surface a "Sorry…"
// reply when one retry would have succeeded.

const MAX_ATTEMPTS = 3;            // initial + 2 retries
const BASE_DELAY_MS = 300;
const JITTER_RATIO = 0.2;

// Retry on transient HTTP statuses + network/timeout errors. Do NOT retry on
// auth, bad-request, or model-unknown errors — backoff hides config bugs.
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function isTransient(err) {
  if (!err) return false;
  // openai SDK surfaces HTTP status on err.status; fall back to err.response.
  const status = err.status ?? err.response?.status ?? null;
  if (status !== null) return TRANSIENT_STATUSES.has(status);
  // Network-layer errors (no status) — treat as transient.
  const code = err.code ?? err.cause?.code ?? null;
  if (code && ["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "UND_ERR_SOCKET"].includes(code)) {
    return true;
  }
  // Some SDKs throw a generic Error with a message but no status — be conservative
  // and treat unspecified errors as non-transient. We'd rather surface a real bug
  // than silently retry on a code-level mistake.
  return false;
}

function backoffDelay(attempt) {
  const base = BASE_DELAY_MS * Math.pow(3, attempt - 1);
  const jitter = base * JITTER_RATIO * (Math.random() * 2 - 1);
  return Math.max(0, Math.round(base + jitter));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Call `llm.chat.completions.create(params)` with bounded retry on transient
// failures. Logs each retry as a structured event so retry behaviour is
// observable in Cloudflare Logs.
export async function callWithRetry(llm, params, opts = {}) {
  const label = opts.label || "llm_call";
  let lastErr = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await llm.chat.completions.create(params);
    } catch (err) {
      lastErr = err;
      if (attempt >= MAX_ATTEMPTS || !isTransient(err)) throw err;
      const delay = backoffDelay(attempt);
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        event: "llm_retry",
        label,
        attempt,
        status: err.status ?? err.response?.status ?? null,
        code: err.code ?? null,
        delay_ms: delay,
      }));
      await sleep(delay);
    }
  }
  throw lastErr;
}
