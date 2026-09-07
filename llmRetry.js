// OpenRouter retry helper (Plan 029).
// Bounded exponential backoff for transient upstream failures.
// Used by every LLM call site so a single 503 doesn't surface a "Sorry…"
// reply when one retry would have succeeded.

const DEFAULT_MAX_ATTEMPTS = 3;    // initial + 2 retries
const DEFAULT_MAX_ELAPSED_MS = 25_000;
// A healthy coaching reply can take longer than 15s. Give it the existing
// total budget instead of restarting it with less time to finish (Plan 059).
// Classifiers retain their explicit shorter per-attempt limits.
const DEFAULT_TIMEOUT_MS = DEFAULT_MAX_ELAPSED_MS;
const DEFAULT_BASE_DELAY_MS = 300;
const DEFAULT_JITTER_RATIO = 0.2;

// Retry on transient HTTP statuses + network/timeout errors. Do NOT retry on
// auth, bad-request, or model-unknown errors — backoff hides config bugs.
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

// Never include a provider's free-text message, request or response body in
// failure logs. Codes/names are useful diagnostics only when token-shaped.
export function llmFailureMetadata(err) {
  const token = (value) => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value)
    ? value : null;
  const status = err?.status ?? err?.response?.status;
  return {
    status: Number.isInteger(status) ? status : null,
    code: token(err?.code ?? err?.cause?.code),
    error_name: token(err?.name ?? err?.constructor?.name),
  };
}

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

function responseHeader(err, name) {
  const headers = err.headers ?? err.response?.headers;
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
  return entry?.[1] ?? null;
}

function numericDelay(value, multiplier) {
  if (value == null) return null;
  const text = String(value).trim();
  // Reject partially numeric values rather than treating "2garbage" as 2s.
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return null;
  return Math.ceil(Number(text) * multiplier);
}

function providerRetryDelay(err) {
  // Preserve the SDK's millisecond-header precedence now that SDK retries are
  // disabled. It exposes plain header objects; other transports use Headers.
  const milliseconds = numericDelay(responseHeader(err, "retry-after-ms"), 1);
  if (milliseconds !== null) return milliseconds;
  const retryAfter = responseHeader(err, "retry-after");
  const seconds = numericDelay(retryAfter, 1_000);
  if (seconds !== null) return seconds;
  if (retryAfter == null) return null;
  const dateText = String(retryAfter).trim();
  // HTTP dates begin with a weekday; Date.parse otherwise accepts invalid
  // delays such as "-9999" as dates thousands of years in the future.
  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(dateText)) return null;
  const date = Date.parse(dateText);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function createWithDeadline(llm, params, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`LLM request timed out after ${timeoutMs} ms`);
      err.code = "STRIDE_LLM_TIMEOUT";
      // Settle the deadline first so an SDK abort rejection does not hide the
      // timeout or prevent transient retries.
      reject(err);
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      llm.chat.completions.create(params, {
        timeout: timeoutMs,
        maxRetries: 0,
        signal: controller.signal,
      }),
      expired,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Call `llm.chat.completions.create(params)` with bounded retry on transient
// failures. Logs each retry as a structured event so retry behaviour is
// observable in Cloudflare Logs.
export async function callWithRetry(llm, params, opts = {}) {
  const started = Date.now();
  const label = opts.label || "llm_call";
  const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxElapsedMs = opts.maxElapsedMs ?? DEFAULT_MAX_ELAPSED_MS;
  const baseDelayMs = opts.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const jitterRatio = opts.jitterRatio ?? DEFAULT_JITTER_RATIO;
  const deadline = Date.now() + maxElapsedMs;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const attemptStarted = Date.now();
    const logAttempt = (outcome, extra = {}) => console.log(JSON.stringify({
      ts: new Date().toISOString(), event: "llm_attempt", label,
      trace_id: opts.traceId ?? null, model: params.model, attempt, outcome,
      duration_ms: Math.max(0, Date.now() - attemptStarted),
      elapsed_ms: Math.max(0, Date.now() - started), ...extra,
    }));
    try {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        const err = new Error(`LLM deadline exceeded before attempt ${attempt}`);
        err.code = "STRIDE_LLM_DEADLINE";
        throw err;
      }
      // The SDK timeout ends when response headers arrive. Bound the entire
      // completion, including its JSON body, and abort the request on expiry.
      // The race also releases the chat lock if a transport ignores abort.
      const completion = await createWithDeadline(llm, params, Math.min(timeoutMs, remainingMs));
      logAttempt("ok", {
        provider: completion?.provider ?? null,
        finish_reason: completion?.choices?.[0]?.finish_reason ?? null,
        prompt_tokens: completion?.usage?.prompt_tokens ?? null,
        completion_tokens: completion?.usage?.completion_tokens ?? null,
        reasoning_tokens: completion?.usage?.completion_tokens_details?.reasoning_tokens ?? null,
        cached_tokens: completion?.usage?.prompt_tokens_details?.cached_tokens ?? null,
      });
      return completion;
    } catch (err) {
      logAttempt("error", llmFailureMetadata(err));
      lastErr = err;
      const remainingMs = deadline - Date.now();
      if (attempt >= maxAttempts || !isTransient(err) || remainingMs <= 0) throw err;
      const providerDelay = providerRetryDelay(err);
      const delay = Math.max(backoffDelay(attempt, baseDelayMs, jitterRatio), providerDelay ?? 0);
      // A clipped cooldown would knowingly retry too early. Preserve the
      // upstream error and release the chat when no retry fits the budget.
      if (delay >= remainingMs) throw err;
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        event: "llm_retry",
        label,
        attempt,
        ...llmFailureMetadata(err),
        timeout_ms: timeoutMs,
        remaining_ms: remainingMs,
        delay_ms: delay,
        retry_after_ms: providerDelay,
      }));
      await sleep(delay);
    }
  }
  throw lastErr;
}
