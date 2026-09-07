// Cloudflare Workers KV storage backend. Used by the deployed bot. Keys are
// stored under a "chats/" prefix in KV so we can list all active chats by
// prefix scan. The bare-key API matches fsStorage so chatStore is unaware
// of which backend is in use. (Plan 014)
//
// Returned by makeKvStorage(env.STRIDE_KV). The caller is responsible for
// invoking setStorage() before any chatStore methods are called within a
// request or scheduled invocation.

const PREFIX = "chats/";
const WRITE_MAX_ATTEMPTS = 3;
const WRITE_RETRY_DELAY_MS = 1100;

function isWriteThrottled(error) {
  const status = error?.status ?? error?.response?.status;
  if (status !== undefined) return status === 429;
  return /^KV PUT failed:\s*429\b/i.test(error?.message ?? "");
}

export function makeKvStorage(kv) {
  return {
    async read(key) {
      return kv.get(PREFIX + key);
    },

    async write(key, value) {
      // Conversation turns update the same state key several times. Workers
      // KV permits one write/key/second, so await a short cooldown only for an
      // explicit throttle. Preserve the snapshot and surface other failures.
      for (let attempt = 1; attempt <= WRITE_MAX_ATTEMPTS; attempt++) {
        try {
          await kv.put(PREFIX + key, value);
          return;
        } catch (error) {
          if (!isWriteThrottled(error) || attempt === WRITE_MAX_ATTEMPTS) throw error;
          console.log(JSON.stringify({ event: "kv_write_retry", attempt, delay_ms: WRITE_RETRY_DELAY_MS }));
          await new Promise((resolve) => setTimeout(resolve, WRITE_RETRY_DELAY_MS));
        }
      }
    },

    async delete(key) {
      await kv.delete(PREFIX + key);
    },

    async listChats() {
      const seen = new Set();
      let cursor = undefined;
      // KV.list returns up to 1000 keys per call; paginate via cursor.
      do {
        const page = await kv.list({ prefix: PREFIX, cursor });
        for (const { name } of page.keys) {
          // name is "chats/<chatId>/<filename>"; pluck <chatId>.
          const after = name.slice(PREFIX.length);
          const slash = after.indexOf("/");
          if (slash > 0) seen.add(after.slice(0, slash));
        }
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor);
      return [...seen];
    },

    // List bare keys under a prefix (Plan 042). Mirrors fsStorage.list — used
    // for per-chat memory archives ("<chatId>/memory/").
    async list(prefix) {
      const out = [];
      let cursor;
      do {
        const page = await kv.list({ prefix: PREFIX + prefix, cursor });
        for (const { name } of page.keys) out.push(name.slice(PREFIX.length));
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor);
      return out;
    },
  };
}
