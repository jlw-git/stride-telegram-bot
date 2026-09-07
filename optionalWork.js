// Optional follow-ups keep their request/Worker lifetime, without occupying the
// conversation lock while waiting for a model or network. Never nest this
// wrapper (or withChatLock) for the same chat.
import { withChatLock } from "./chatLock.js";
import { readState } from "./chatStore.js";

const requestScopes = new WeakMap();
const latestInteractions = new Map();

// Middleware can invalidate an old suggestion even for stateless commands
// that do not need a conversation lock of their own.
export function invalidateOptionalWork(chatId) {
  latestInteractions.delete(String(chatId));
}

export async function withOptionalChatWork(ctx, chatId, handler) {
  const key = String(chatId);
  const scope = { key, token: {}, tasks: [] };
  requestScopes.set(ctx, scope);
  // Invalidate old work when an interaction arrives, including while it waits
  // for the lock and when persistent timestamps happen to share a millisecond.
  latestInteractions.set(key, scope.token);
  try {
    return await withChatLock(chatId, handler);
  } finally {
    try {
      // The original caller awaits these tasks after releasing its lock. This
      // is deliberately not a detached promise that Workers could abandon.
      for (const task of scope.tasks) {
        try {
          await task();
        } catch (err) {
          console.warn(JSON.stringify({ event: "optional_work_failed", chatId, error: err?.name || "Error" }));
        }
      }
    } finally {
      if (latestInteractions.get(key) === scope.token) latestInteractions.delete(key);
      if (requestScopes.get(ctx) === scope) requestScopes.delete(ctx);
    }
  }
}

function suggestionState(state) {
  return JSON.stringify({
    goal: state.current_goal,
    engagement: state.last_user_message_at,
    paused: Boolean(state.coaching_paused),
    action: state.pending_action,
    choices: state.pending_choices,
    turn: state.pick_turn,
    pivot: state.pending_pivot,
  });
}

// Call while handling the originating turn under withOptionalChatWork, after
// calendar delivery and its fit-choice state have been saved. Discovery runs
// after that turn releases the lock; revalidation and delivery share the lock.
export function scheduleEventSuggestion(ctx, chatId, state, discover, onSent = () => {}) {
  const scope = requestScopes.get(ctx);
  if (!scope || scope.key !== String(chatId)) throw new Error("Event suggestion needs a conversation work scope");
  const snapshot = suggestionState(state);
  scope.tasks.push(async () => {
    if (latestInteractions.get(scope.key) !== scope.token) return;
    const suggestion = await discover();
    if (!suggestion) return;
    await withChatLock(chatId, async () => {
      const latest = await readState(chatId);
      if (latestInteractions.get(scope.key) !== scope.token || latest.coaching_paused ||
          !latest.current_goal || latest.current_goal.completed || suggestionState(latest) !== snapshot) return;
      await ctx.reply(
        `There's also a group option nearby if you'd like company 🌿\n\n${suggestion}`,
        { parse_mode: "Markdown" },
      );
      await onSent();
    });
  });
}
