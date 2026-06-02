// Local-filesystem storage backend. Used by the long-polling Node bot. Keys
// are bare relative paths under sessions/ (e.g. "<chatId>/USER.md"). (Plan 014)

import { readFile, writeFile, mkdir, rm, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SESSIONS_DIR = join(__dirname, "sessions");

export const fsStorage = {
  async read(key) {
    try {
      return await readFile(join(SESSIONS_DIR, key), "utf8");
    } catch (err) {
      if (err.code === "ENOENT") return null;
      throw err;
    }
  },

  async write(key, value) {
    const fullPath = join(SESSIONS_DIR, key);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, value);
  },

  async delete(key) {
    await rm(join(SESSIONS_DIR, key), { force: true });
  },

  async listChats() {
    if (!existsSync(SESSIONS_DIR)) return [];
    const entries = await readdir(SESSIONS_DIR, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && /^-?\d+$/.test(e.name))
      .map((e) => e.name);
  },

  // List bare keys for the files directly under a dir-like prefix, e.g.
  // "<chatId>/memory/" → ["<chatId>/memory/2026-05-01.md", ...]. (Plan 042)
  async list(prefix) {
    const dir = join(SESSIONS_DIR, prefix);
    if (!existsSync(dir)) return [];
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isFile()).map((e) => prefix + e.name);
  },
};
