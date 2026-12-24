// Reading files that iCloud may have evicted from this Mac.
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";

/**
 * Test seam for `readSynced`. Defaults: `isDataless` checks the macOS `SF_DATALESS` file flag
 * (`stat -f %f`), `download` runs `brctl download`, `waitMs` 30s.
 */
export interface ICloudOps {
  isDataless?: (absFile: string) => Promise<boolean>;
  download?: (absFile: string) => Promise<void>;
  waitMs?: number;
}

/** `SF_DATALESS` (sys/stat.h): the file's bytes live only in iCloud, not on this Mac. */
const SF_DATALESS = 0x40000000;

function execFileP(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 15_000 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

async function defaultIsDataless(absFile: string): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  try {
    const flags = Number((await execFileP("/usr/bin/stat", ["-f", "%f", absFile])).trim());
    return Number.isFinite(flags) && (flags & SF_DATALESS) !== 0;
  } catch {
    return false; // a missing file is ENOENT's job, handled by the caller
  }
}

async function defaultDownload(absFile: string): Promise<void> {
  if (process.platform !== "darwin") return;
  await execFileP("/usr/bin/brctl", ["download", absFile]).catch(() => {});
}

/**
 * The file's text, or null only when it really doesn't exist: `ENOENT` and no
 * `.<name>.icloud` stub. An evicted (dataless) file or a stub is downloaded first
 * (`brctl download`, then polled). Any other read error, or a file that stays cloud-only,
 * throws `refuse(why)`, so a caller can't rewrite a file it never saw.
 */
export async function readSynced(
  absFile: string,
  refuse: (why: string) => Error,
  ops: ICloudOps = {},
): Promise<string | null> {
  const isDataless = ops.isDataless ?? defaultIsDataless;
  const download = ops.download ?? defaultDownload;
  const waitMs = ops.waitMs ?? 30_000;

  const exists = async (file: string): Promise<boolean> => {
    try {
      await fs.stat(file);
      return true;
    } catch (e: any) {
      if (e?.code === "ENOENT") return false;
      throw refuse(`is unreadable (${e.message})`);
    }
  };

  const local = await exists(absFile);
  if (!local && !(await exists(path.join(path.dirname(absFile), `.${path.basename(absFile)}.icloud`)))) {
    return null;
  }
  if (!local || (await isDataless(absFile))) {
    await download(absFile);
    const deadline = Date.now() + waitMs;
    while (!((await exists(absFile)) && !(await isDataless(absFile)))) {
      if (Date.now() >= deadline) {
        throw refuse(
          `is in iCloud but not downloaded on this Mac (dataless) and didn't download within ` +
            `${Math.round(waitMs / 1000)}s`,
        );
      }
      await new Promise((r) => setTimeout(r, Math.min(250, waitMs)));
    }
  }
  try {
    return await fs.readFile(absFile, "utf8");
  } catch (e: any) {
    throw refuse(`is unreadable (${e.message})`);
  }
}
