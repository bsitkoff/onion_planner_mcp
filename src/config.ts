// Read-modify-write for the library's JSON config files (`.folder.json`, `settings.json`).
// These are shared with the app and synced by iCloud, so a file that can't be read is never
// the same thing as a file that isn't there.
import fs from "node:fs/promises";
import path from "node:path";

/**
 * The file's text, or null only when it really doesn't exist: `ENOENT` and no
 * `.<name>.icloud` stub. Anything else (still in iCloud, permissions, I/O) throws, so a
 * caller can't rewrite a file it never saw.
 */
export async function readOrAbsent(absFile: string): Promise<string | null> {
  const name = path.basename(absFile);
  try {
    return await fs.readFile(absFile, "utf8");
  } catch (e: any) {
    if (e?.code !== "ENOENT") {
      throw new Error(`${name} is unreadable (${e.message}) — nothing was written.`);
    }
  }
  const stub = path.join(path.dirname(absFile), `.${name}.icloud`);
  const stubbed = await fs.stat(stub).then(
    () => true,
    (e: any) => {
      if (e?.code === "ENOENT") return false;
      throw e;
    },
  );
  if (stubbed) {
    throw new Error(`${name} hasn't downloaded from iCloud yet — nothing was written. Try again once it syncs.`);
  }
  return null;
}

/** Parse a config file's text as a JSON object; absent is `{}`, anything else garbled throws. */
export function parseConfig(absFile: string, raw: string | null): Record<string, any> {
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    // reported below
  }
  throw new Error(
    `${path.basename(absFile)} at ${absFile} is not valid JSON — refusing to overwrite it. ` +
      `Fix or remove the file and retry.`,
  );
}
