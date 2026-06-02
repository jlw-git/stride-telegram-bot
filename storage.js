// Storage abstraction. Two implementations behind one interface so chatStore
// can target either the local filesystem (Node, dev) or Cloudflare Workers KV
// (production). Set the active backend once at startup via setStorage(). (Plan 014)
//
// Interface contract — every backend implements:
//   read(key)     → string | null
//   write(key, v) → void
//   delete(key)   → void
//   listChats()   → string[]    chatIds with at least one stored file
//   list(prefix)  → string[]    bare keys under a dir-like prefix (Plan 042)

let _backend = null;

export function setStorage(backend) {
  _backend = backend;
}

export function storage() {
  if (!_backend) {
    throw new Error("storage backend not initialized; call setStorage() first");
  }
  return _backend;
}
