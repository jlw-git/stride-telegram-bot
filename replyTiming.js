// Per-update timings, never message text, profile content or error messages.
// The explicit context avoids global mutable request state across Worker calls.
const TRACE = Symbol("stride.replyTiming");
let sequence = 0;
const elapsed = (start) => Math.max(0, Date.now() - start);

function emit(trace, stage, duration, outcome, extra = {}) {
  console.log(JSON.stringify({
    ts: new Date().toISOString(), event: "reply_timing", trace_id: trace.id,
    stage, duration_ms: duration, outcome, ...extra,
  }));
}

export function recordTiming(ctx, stage, duration, extra = {}) {
  if (ctx[TRACE]) emit(ctx[TRACE], stage, duration, "ok", extra);
}

export function traceId(ctx) { return ctx[TRACE]?.id; }

export async function timeStage(ctx, stage, work, extra = {}) {
  const started = Date.now();
  let outcome = "error";
  try {
    const result = await work();
    outcome = "ok";
    return result;
  } finally {
    if (ctx[TRACE]) emit(ctx[TRACE], stage, elapsed(started), outcome, extra);
  }
}

// Cosmetic echoes such as "✓ Tuesday" do not count as the coaching reply.
export function replyFeedback(ctx, ...args) {
  const reply = ctx[TRACE]?.originalReply ?? ctx.reply;
  return timeStage(ctx, "telegram_feedback", () => reply.apply(ctx, args));
}

export async function withReplyTiming(ctx, work) {
  if (ctx[TRACE]) return work();
  const started = Date.now();
  const trace = {
    id: `${started.toString(36)}-${(++sequence).toString(36)}`,
    firstReplyMs: null, originalReply: ctx.reply,
  };
  ctx[TRACE] = trace;
  const restore = [];
  for (const method of ["reply", "replyWithDocument", "editMessageText"]) {
    if (typeof ctx[method] !== "function") continue;
    const original = ctx[method];
    const descriptor = Object.getOwnPropertyDescriptor(ctx, method);
    ctx[method] = async function (...args) {
      return timeStage(ctx, "telegram_delivery", async () => {
        const result = await original.apply(this, args);
        if (trace.firstReplyMs === null) {
          trace.firstReplyMs = elapsed(started);
          emit(trace, "first_reply", trace.firstReplyMs, "ok", { method });
        }
        return result;
      }, { method });
    };
    restore.push(() => descriptor
      ? Object.defineProperty(ctx, method, descriptor)
      : delete ctx[method]);
  }
  let outcome = "error";
  try {
    const result = await work();
    outcome = "ok";
    return result;
  } finally {
    emit(trace, "turn_total", elapsed(started), outcome, { first_reply_ms: trace.firstReplyMs });
    for (const reset of restore) reset();
    delete ctx[TRACE];
  }
}
