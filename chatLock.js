// Serialise read/modify/write flows within this runtime, including reminders.
// Never acquire this lock recursively for the same chat.
const chatLocks = new Map();

export async function withChatLock(chatId, fn) {
  const key = String(chatId);
  const previous = chatLocks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(fn);
  chatLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (chatLocks.get(key) === next) chatLocks.delete(key);
  }
}
