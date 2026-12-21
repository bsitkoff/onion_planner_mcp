import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

/**
 * Where the lock files live: on this Mac, outside the iCloud library (a lock must never sync),
 * and under the home folder rather than `$TMPDIR`, which can differ between the apps that
 * launch this server.
 */
const LOCK_DIR = path.join(os.homedir(), ".cache", "onion-planner-mcp", "locks");

/** Longer than `readLayerForMerge`'s 30s iCloud wait, the slowest thing done under the lock. */
const LOCK_WAIT_MS = 40_000;
const POLL_MS = 25;
const SQLITE_BUSY = 5;

/**
 * Run `body` while holding this page's lock, so two writers — in this process or in another
 * session's server — can't interleave their read → merge → write (#70).
 *
 * Node has no file-lock call, so the lock is an empty SQLite file's write lock. That is an
 * OS lock: the system drops it when the process ends, however it ends, so a crashed job
 * leaves nothing to clean up or time out. Nothing is ever stored in the files, and they
 * are never deleted (deleting one that another process has open would split the lock in two).
 */
export async function withPageLock<T>(
  pageAbs: string,
  body: () => Promise<T>,
  waitMs: number = LOCK_WAIT_MS,
): Promise<T> {
  const key = createHash("sha256").update(await fs.realpath(pageAbs)).digest("hex").slice(0, 32);
  await fs.mkdir(LOCK_DIR, { recursive: true });
  // timeout 0: SQLite's own wait would block this process's event loop, so poll instead.
  const db = new DatabaseSync(path.join(LOCK_DIR, `${key}.lock`), { timeout: 0 });
  try {
    const deadline = Date.now() + waitMs;
    for (;;) {
      try {
        db.exec("BEGIN IMMEDIATE");
        break;
      } catch (e: any) {
        if ((e?.errcode & 0xff) !== SQLITE_BUSY) throw e; // low byte: any kind of "busy"
        if (Date.now() >= deadline) {
          throw new Error(
            `"${path.basename(pageAbs)}" is still being updated by another job after ` +
              `${Math.round(waitMs / 1000)}s — nothing was written. Try again in a moment.`,
          );
        }
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    return await body();
  } finally {
    db.close(); // releases the lock
  }
}
