// OpenRouter retry helper (Plan 029).
// Bounded exponential backoff for transient upstream failures.
// Used by every LLM call site so a single 503 doesn't surface a "Sorry…"
// reply when one retry would have succeeded.

const DEFAULT_MAX_ATTEMPTS = 3;    // initial + 2 retries
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ELAPSED_MS = 25_000;
const DEFAULT_BASE_DELAY_MS = 300;
const DEFAULT_JITTER_RATIO = 0.2;

// Retry on transient HTTP statuses + network/timeout errors. Do NOT retry on
// auth, bad-request, or model-unknown errors — backoff hides config bugs.
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function isTransient(err) {
  if (!err) return false;
  // openai SDK surfaces HTTP status on err.status; fall back to err.response.
  const status = err.status ?? err.response?.status ?? null;
  if (status !== null) return TRANSIENT_STATUSES.has(status);
  const name = err.name ?? err.constructor?.name ?? "";
  if (name === "APIConnectionTimeoutError" || name === "APIConnectionError") {
    return true;
  }
  // Network-layer errors (no status) — treat as transient.
  const code = err.code ?? err.cause?.code ?? null;
  if (code && ["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "UND_ERR_SOCKET"].includes(code)) {
    return true;
  }
  if (/request timed out|deadline exceeded/i.test(err.message ?? "")) {
    return true;
  }
  // Some SDKs throw a generic Error with a message but no status — be conservative
  // and treat unspecified errors as non-transient. We'd rather surface a real bug
  // than silently retry on a code-level mistake.
  return false;
}

function backoffDelay(attempt, baseDelayMs, jitterRatio) {
  const base = baseDelayMs * Math.pow(3, attempt - 1);
  const jitter = base * jitterRatio * (Math.random() * 2 - 1);
  return Math.max(0, Math.round(base + jitter));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Call `llm.chat.completions.create(params)` with bounded retry on transient
// failures. Logs each retry as a structured event so retry behaviour is
// observable in Cloudflare Logs.
export async function callWithRetry(llm, params, opts = {}) {
  const label = opts.label || "llm_call";
  const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxElapsedMs = opts.maxElapsedMs ?? DEFAULT_MAX_ELAPSED_MS;
  const baseDelayMs = opts.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const jitterRatio = opts.jitterRatio ?? DEFAULT_JITTER_RATIO;
  const deadline = Date.now() + maxElapsedMs;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        const err = new Error(`LLM deadline exceeded before attempt ${attempt}`);
        err.code = "STRIDE_LLM_DEADLINE";
        throw err;
      }
      return await llm.chat.completions.create(params, {
        // The OpenAI SDK defaults to a 10-minute timeout and its own retries.
        // Keep retry policy here so a hung OpenRouter request releases the
        // per-chat lock quickly enough for Telegram conversation.
        timeout: Math.min(timeoutMs, remainingMs),
        maxRetries: 0,
      });
    } catch (err) {
      lastErr = err;
      const remainingMs = deadline - Date.now();
      if (attempt >= maxAttempts || !isTransient(err) || remainingMs <= 0) throw err;
      const delay = Math.min(backoffDelay(attempt, baseDelayMs, jitterRatio), remainingMs);
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        event: "llm_retry",
        label,
        attempt,
        status: err.status ?? err.response?.status ?? null,
        code: err.code ?? null,
        timeout_ms: timeoutMs,
        remaining_ms: remainingMs,
        delay_ms: delay,
      }));
      await sleep(delay);
    }
  }
  throw lastErr;
}
