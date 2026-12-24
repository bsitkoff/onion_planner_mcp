// Read-modify-write for the library's JSON config files (`.folder.json`, `settings.json`).
// These are shared with the app and synced by iCloud, so a file that can't be read is never
// the same thing as a file that isn't there.
import path from "node:path";
import { readSynced, type ICloudOps } from "./icloud.js";

/** The file's text, downloaded from iCloud first if need be; null only when it doesn't exist. */
export async function readOrAbsent(absFile: string, icloud?: ICloudOps): Promise<string | null> {
  return readSynced(
    absFile,
    (why) => new Error(`${path.basename(absFile)} ${why} — nothing was written. Try again in a few minutes.`),
    icloud,
  );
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
