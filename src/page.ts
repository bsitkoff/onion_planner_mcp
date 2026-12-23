import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawn, execFile } from "node:child_process";
import { withPageLock } from "./lock.js";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { XMLValidator } from "fast-xml-parser";
import { parseConfig, readOrAbsent } from "./config.js";
import { resolvePageRel, requireChapterRel, locationGateRetired } from "./paths.js";
import {
  parseRegions,
  templateAccents,
  parseViewBox,
  inspectTemplate,
  parseTemplateMeta,
  PAPER_COLOR,
  type TemplateMeta,
  paperColorOf,
  type Region,
  type TemplateInfo,
} from "./template.js";
import { readUnderlayVoice, readUnderlayHabits, listChapters, type UnderlayVoice } from "./library.js";
import {
  composeAiSvg,
  mergeRegions,
  type Box,
  resolveTheme,
  emptySvg,
  imageDims,
  imageSizeFloor,
  artBrief,
  imageBox,
  scanRawSvgElements,
  scanRawSvgDataUriImages,
  unwrapNestedSvg,
  scanRawSvgTspans,
  extractRegionGroups,
  type RegionInput,
  type ImageInput,
  type ThemeInput,
  type WarningDetail,
} from "./svg.js";
import { decodePng, encodePng, chromaKeyPixels, resampleToMaxDimension } from "./png.js";

/**
 * The underlay-relevant slice of a chapter's `.folder.json → theme` (the app's
 * `FORMAT.md §4` contract). `chromeAccent` is the app's concern (chrome only); the
 * rest are the underlay-theme axis this server honours. All optional — an absent
 * block (or key) just means "fall back to the default" (the chapter's own resolved
 * ink palette, lifted for the underlay — gold is retired, there's no fixed seed).
 */
export interface ChapterTheme {
  chromeAccent?: string;
  harmony?: "match" | "complement" | "warm" | "cool" | "seasonal";
  varietyDial?: number;
  fontPersonality?: "clean" | "handwritten" | "editorial";
  /**
   * An explicit underlay accent (hex) the whole chapter inherits — tints body text /
   * markers / banners so a chapter can carry a colour the named presets don't (e.g.
   * lavender). Additive to the app's `FORMAT.md §4` theme keys; the server reads it
   * defensively (absent ⇒ the palette-character/preset default). Written by
   * `set_chapter_theme`. Takes precedence over `paletteCharacter` when both are set.
   */
  accent?: string;
  /**
   * The chapter's ink-tray identity (design/INK-PALETTE.md) — one of
   * `PALETTE_CHARACTERS`' keys, additive alongside the app's own theme keys. When no
   * `accent`/`harmony`/preset `theme` overrides it, this is the default underlay
   * palette source (lifted lighter, still legible) instead of a fixed seed colour.
   */
  paletteCharacter?: string;
  /**
   * Extra user ink slots (hex) appended to the character's 5-ink pool — the app's
   * tray is 7 (5 derived + 2 custom). Additive `FORMAT.md §4` keys, read defensively.
   */
  customInk1?: string;
  customInk2?: string;
  /** Friendly chapter identity (e.g. "lavender to-dos") — advisory, surfaced only. */
  displayName?: string;
}

/**
 * The chapter-level `.folder.json` fields this server consumes, read leniently from a
 * page's parent folder. All optional — the contract says an absent/garbled folder file
 * degrades gracefully. `year` + `month` mark a **calendar chapter** (FORMAT.md §4); `permissions`
 * gates `read_ink` (`inkReadable`); `defaultTemplate` helps type-detect a reflection
 * chapter when no explicit permission is set.
 */
export interface ChapterConfig {
  theme: ChapterTheme | null;
  /** The declared `month` (1–12). A calendar chapter also needs `year`: see `isMonthChapter`. */
  month?: number;
  /** Both `year` and `month` are set, the app's `FolderNode.isMonthChapter` (#73). */
  isMonthChapter?: boolean;
  /** `permissions.inkReadable` — whether `read_ink` may read the user's handwriting. */
  inkReadable?: boolean;
  defaultTemplate?: string;
}

/** Read + parse a page's parent `.folder.json` into the fields we consume (all lenient). */
async function readChapterConfig(pageAbs: string): Promise<ChapterConfig> {
  const raw = await readIfExists(path.join(path.dirname(pageAbs), ".folder.json"));
  if (!raw) return { theme: null };
  try {
    const f = JSON.parse(raw) as Record<string, unknown>;
    const theme = f.theme && typeof f.theme === "object" ? (f.theme as ChapterTheme) : null;
    const month = typeof f.month === "number" && f.month >= 1 && f.month <= 12 ? f.month : undefined;
    const isMonthChapter = month !== undefined && Number.isInteger(f.year);
    const perms =
      f.permissions && typeof f.permissions === "object"
        ? (f.permissions as Record<string, unknown>)
        : undefined;
    const inkReadable = typeof perms?.inkReadable === "boolean" ? perms.inkReadable : undefined;
    const defaultTemplate = typeof f.defaultTemplate === "string" ? f.defaultTemplate : undefined;
    return { theme, month, isMonthChapter, inkReadable, defaultTemplate };
  } catch {
    return { theme: null };
  }
}

/**
 * Whether `read_ink` may read this page's handwriting. Writing the underlay is never gated —
 * the AI layer isn't a privacy surface.
 *
 * Once the app has migrated the library (app #144 Phase B, `locationGateRetired`), this is
 * **fail-closed**: only an explicit `permissions.inkReadable: true` is readable; absent or
 * malformed is private. The app stamped every pre-existing chapter with the value that was
 * effective before, and writes one at every chapter creation.
 *
 * Before that migration (an app build that predates it), the transitional rule confirmed
 * 2026-07-10 still applies: explicit wins; absent resolves from the chapter *type* — monthly
 * → readable, reflection → private, everything else → readable.
 */
export function resolveInkReadable(config: ChapterConfig, manifest: Manifest, gateRetired: boolean): boolean {
  if (gateRetired) return config.inkReadable === true;
  if (config.inkReadable !== undefined) return config.inkReadable;
  if (config.month !== undefined) return true; // monthly → readable
  const templateHint = `${manifest.template ?? ""} ${config.defaultTemplate ?? ""}`;
  if (/reflection/i.test(templateHint)) return false; // reflection → private
  return true; // global new-chapter default (unseen by the MCP) — assume readable
}

/**
 * Read a page's chapter theme from the parent folder's `.folder.json → theme`.
 * Returns null when there's no folder file, no theme block, or it's unreadable —
 * the contract says an absent/garbled theme degrades gracefully to the default.
 */
async function readChapterTheme(pageAbs: string): Promise<ChapterTheme | null> {
  return (await readChapterConfig(pageAbs)).theme;
}

/**
 * Read-modify-write a chapter's `.folder.json` under that chapter's lock. Refuses a file it
 * can't read or parse, and writes only when `mutate` changed something: a rewrite from this
 * Mac's copy can win an iCloud conflict and undo a change made on another device.
 */
async function updateFolderConfig<T>(
  chapterAbs: string,
  mutate: (folder: Record<string, any>) => T,
): Promise<T> {
  const folderFile = path.join(chapterAbs, ".folder.json");
  return withPageLock(chapterAbs, async () => {
    const raw = await readOrAbsent(folderFile);
    const folder = parseConfig(folderFile, raw);
    const before = JSON.stringify(folder);
    const result = mutate(folder);
    if (JSON.stringify(folder) !== before) {
      await atomicWrite(folderFile, JSON.stringify(folder, null, 2) + "\n");
    }
    return result;
  });
}

/**
 * Merge a theme block into a chapter's `.folder.json → theme` (the chapter's default
 * mood, applied by `write_underlay` and surfaced by `read_page`). Only the provided
 * keys are patched — an existing `order` and any other folder fields are preserved.
 * The chapter folder must already exist (theming never creates a chapter). This is the
 * one place besides `create_page` that the server writes `.folder.json`.
 */
export async function writeChapterTheme(
  root: string,
  chapter: string,
  theme: ChapterTheme,
  deps: { quietMs?: number } = {},
): Promise<{ chapter: string; theme: ChapterTheme }> {
  const chapterRel = requireChapterRel(root, chapter);
  const chapterAbs = resolvePageRel(root, chapterRel);
  const stat = await fs.stat(chapterAbs).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error(`Chapter "${chapterRel}" does not exist.`);
  }
  const hasConfig = (await readOrAbsent(path.join(chapterAbs, ".folder.json"))) !== null;
  if (!hasConfig && !(await isQuiet(chapterAbs, deps.quietMs ?? ADOPT_QUIET_MS))) {
    throw new Error(
      `Chapter "${chapterRel}" has no settings file and changed in the last few minutes, so it ` +
        `may still be syncing. Nothing was written. Try again later.`,
    );
  }
  const merged = await updateFolderConfig(chapterAbs, (folder) => {
    const prev =
      folder.theme && typeof folder.theme === "object" ? (folder.theme as ChapterTheme) : {};
    const next: ChapterTheme = { ...prev };
    for (const [k, v] of Object.entries(theme)) {
      if (v !== undefined) (next as Record<string, unknown>)[k] = v;
    }
    folder.theme = next;
    return next;
  });
  return { chapter: chapterRel, theme: merged };
}

/**
 * Build the effective theme for a write. The chapter's `.folder.json → theme` is the
 * **default**; per-call params **override** it field-by-field; the page's own template
 * colours are sampled as `templatePalette` for harmony. A per-call preset `theme` name
 * given *without* any adaptive param is an explicit override that wins outright (a
 * chapter `fontPersonality` still rides along — fonts are an orthogonal axis).
 */
export async function resolveThemeInput(
  pageAbs: string,
  templateSvg: string | null,
  opts: {
    theme?: string;
    harmony?: ChapterTheme["harmony"];
    varietyDial?: number;
    fontPersonality?: ChapterTheme["fontPersonality"];
  },
): Promise<ThemeInput> {
  const config = await readChapterConfig(pageAbs);
  const chapter = config.theme;
  const monthlyMonth = config.isMonthChapter ? config.month : undefined;
  const accents = templateSvg ? templateAccents(templateSvg) : [];
  const sampled = templateSvg ? inspectTemplate(templateSvg).palette : undefined;
  // A dim colour can count for the app yet look near-grey to `inspectTemplate`.
  const templatePalette = sampled?.length ? sampled : accents.length ? accents : sampled;
  // The month `seasonal` paints, as in the app's `LibraryStore.underlayTarget`: the chapter's,
  // else the page's own date, else (undefined) today's.
  const month = config.month ?? monthOfDayPage(pageAbs);
  const callAdaptive =
    opts.harmony !== undefined ||
    opts.varietyDial !== undefined ||
    opts.fontPersonality !== undefined;
  if (opts.theme && !callAdaptive) {
    return {
      name: opts.theme,
      fontPersonality: chapter?.fontPersonality,
      accent: chapter?.accent,
      paletteCharacter: chapter?.paletteCharacter,
      monthlyMonth,
      customInk1: chapter?.customInk1,
      customInk2: chapter?.customInk2,
      chromeAccent: chapter?.chromeAccent,
      templatePalette,
    };
  }
  // Same rule as the app's composer (the app's design/FORMAT.md §4, UnderlayTheme.swift, #63):
  // a chapter's `harmony` applies, except where it has nothing to add and the chapter's own
  // inks stand: `seasonal` on a calendar chapter (its month inks are already seasonal), and
  // `match`/`complement` on a template with no colour to relate to. A chapter `varietyDial`
  // only tunes a harmony; it never picks a palette, and here it would (`isAdaptive`), so it
  // is dropped without one. A *per-call* adaptive param always forwards.
  const hasNothingToAdd =
    (chapter?.harmony === "seasonal" && monthlyMonth !== undefined) ||
    ((chapter?.harmony === "match" || chapter?.harmony === "complement") &&
      accents.length === 0);
  const chapterHarmony = hasNothingToAdd ? undefined : chapter?.harmony;
  const chapterVariety =
    (opts.harmony ?? chapterHarmony) !== undefined ? chapter?.varietyDial : undefined;
  return {
    name: opts.theme,
    harmony: opts.harmony ?? chapterHarmony,
    varietyDial: opts.varietyDial ?? chapterVariety,
    fontPersonality: opts.fontPersonality ?? chapter?.fontPersonality,
    accent: chapter?.accent,
    paletteCharacter: chapter?.paletteCharacter,
    monthlyMonth,
    customInk1: chapter?.customInk1,
    customInk2: chapter?.customInk2,
    chromeAccent: chapter?.chromeAccent,
    templatePalette,
    month,
  };
}

/** The month (1–12) of a plain `YYYY-MM-DD` day page; undefined for any other folder name. */
function monthOfDayPage(pageAbs: string): number | undefined {
  const m = /^\d{4}-(\d{2})-\d{2}$/.exec(path.basename(pageAbs));
  const month = m ? Number(m[1]) : 0;
  return month >= 1 && month <= 12 ? month : undefined;
}

export type AiStatus = "empty" | "refreshing" | "ready";

export interface Manifest {
  title?: string;
  template?: string;
  created?: string;
  modified?: string;
  size?: [number, number];
  layers?: {
    ai?: { file: string; z?: number; status?: AiStatus; updated?: string; userEdited?: boolean };
    [k: string]: any;
  };
  [k: string]: any;
}

function nowIso(): string {
  return new Date().toISOString();
}

let tmpCounter = 0;

/**
 * Remove stale temp siblings from a crashed earlier write. Anything matching
 * `<file>.tmp-*` and older than a minute is a dropping (a healthy write renames its
 * temp within milliseconds) — left behind, it would sync to the iPad via iCloud.
 */
async function sweepStaleTmp(absFile: string): Promise<void> {
  const dir = path.dirname(absFile);
  const prefix = `${path.basename(absFile)}.tmp-`;
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return;
  }
  const cutoff = Date.now() - 60_000;
  for (const e of entries) {
    if (!e.startsWith(prefix)) continue;
    const p = path.join(dir, e);
    try {
      if ((await fs.stat(p)).mtimeMs < cutoff) await fs.rm(p, { force: true });
    } catch {
      // best-effort hygiene only
    }
  }
}

/** A file to be written: destination + content. */
interface FileWrite {
  absFile: string;
  content: string | Uint8Array;
}

/**
 * Write several files as close to one unit as separate files allow: every temp sibling is
 * on disk before the first rename, then the renames run back to back in the order given.
 * A failure while staging (disk full, permissions) therefore changes nothing. A failure
 * between renames leaves the earlier files committed, so list the commit marker last.
 */
async function atomicWriteAll(writes: FileWrite[]): Promise<void> {
  const staged: { tmp: string; absFile: string }[] = [];
  try {
    for (const { absFile, content } of writes) {
      await sweepStaleTmp(absFile);
      const tmp = `${absFile}.tmp-${process.pid}-${tmpCounter++}`;
      staged.push({ tmp, absFile });
      const handle = await fs.open(tmp, "w");
      try {
        await handle.writeFile(content); // string defaults to utf8; Uint8Array writes bytes
        await handle.sync(); // or a crash after the rename can leave an empty file
      } finally {
        await handle.close();
      }
    }
    for (const { tmp, absFile } of staged) await fs.rename(tmp, absFile);
  } catch (e) {
    for (const { tmp } of staged) await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/** Write a file atomically: temp sibling + rename, so no reader sees a partial file. */
export async function atomicWrite(absFile: string, content: string | Uint8Array): Promise<void> {
  await atomicWriteAll([{ absFile, content }]);
}

/** AI-owned image storage, per page — only the server writes/cleans this subtree. */
const MEDIA_AI = path.join("media", "ai");
const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // hard cap per image (iCloud-sync hygiene)
const WARN_IMAGE_BYTES = 512 * 1024; // soft warning threshold
const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024; // a local source, before `maxDimension` shrinks it
const WARN_IMAGE_DIMENSION = 1536; // px guideline the docs promise — warn, don't block
// Ceiling on the pixels a `maxDimension` downscale will decode (≈128 MB as RGBA). Far
// above any planner art; exists only so deferring the byte cap can't be turned into an
// unbounded in-process decode by a source that compresses well.
const MAX_DECODE_PIXELS = 32_000_000;
const FETCH_TIMEOUT_MS = 30_000; // fetch_image: whole request, headers + body
const WARN_RAW_SVG_BYTES = 256 * 1024; // a raw `svg` doc this big usually means embedded art

/** Expand a leading `~` to the user's home dir (file paths from a caller may use it). */
function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Sniff PNG/JPEG from the leading magic bytes; null if neither. */
function sniffFormat(buf: Uint8Array): "png" | "jpeg" | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "png";
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) return "jpeg";
  return null;
}

/** Filename stem safe to join under media/ai/ (no slashes, traversal, or leading dots). */
function sanitizeName(name: string): string {
  const base = name.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  return base.length ? base : "img";
}

function imageTooLargeMessage(bytes: number): string {
  return `Image too large: ${bytes} bytes (max ${MAX_IMAGE_BYTES} bytes / 2 MB).`;
}

/**
 * Hard cap (throws) + soft cap (warns) on an image buffer's size — shared between
 * the pre-knockout check and the post-knockout re-check (`resolveImages`), since a
 * chroma/subject knockout re-encodes the image and can change its byte size.
 */
function checkImageSize(
  buf: Buffer,
  regionLabel: string,
  warnings: string[],
  warningDetails: WarningDetail[],
): void {
  if (buf.length > MAX_IMAGE_BYTES) {
    throw new Error(
      `image in region "${regionLabel}" is ${buf.length} bytes — over the ` +
        `${MAX_IMAGE_BYTES}-byte cap. Downscale it (≤1536px JPEG) before sending.`,
    );
  }
  if (buf.length > WARN_IMAGE_BYTES) {
    const message =
      `region "${regionLabel}": image is ${Math.round(buf.length / 1024)}KB — large for ` +
      `iCloud sync; consider downscaling.`;
    warnings.push(message);
    warningDetails.push({ code: "image_large_for_sync", severity: "info", region: regionLabel, message });
  }
}

/** Normalize #rgb/#rrggbb to 0-255 channel values — exact, unlike color.ts's HSL round-trip. */
function hexToRgb(hex: string): { r: number; g: number; b: number } {
  let h = hex.slice(1);
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}

const DEFAULT_CHROMA_TOLERANCE = 30;

function validateFetchedImageBuffer(
  buf: Buffer,
  expectedFormat?: "png" | "jpeg",
): "png" | "jpeg" {
  if (buf.byteLength > MAX_IMAGE_BYTES) {
    throw new Error(imageTooLargeMessage(buf.byteLength));
  }
  const format = sniffFormat(buf);
  if (!format) throw new Error("Unrecognised format — only PNG and JPEG are supported.");
  if (expectedFormat && format !== expectedFormat) {
    throw new Error(`Expected ${expectedFormat} output, got ${format}.`);
  }
  imageDims(buf, format);
  return format;
}

/**
 * Remove the background of an image using rembg's Python API directly (bypasses
 * the CLI so optional server deps like aiohttp/watchdog don't need to be installed).
 */
function spawnRembg(inputPath: string, outputPath: string): Promise<void> {
  // Call the Python API inline — no CLI entry-point, no server deps required.
  const script = [
    "from rembg import remove",
    "from PIL import Image",
    "import io, sys",
    "inp = open(sys.argv[1], 'rb').read()",
    "out = remove(inp)",
    "open(sys.argv[2], 'wb').write(out)",
  ].join("; ");
  return new Promise((resolve, reject) => {
    const proc = spawn("python3", ["-c", script, inputPath, outputPath]);
    let stderr = "";
    proc.stderr?.on("data", (d: Buffer) => (stderr += d));
    proc.on("close", (code) => {
      if (code !== 0) reject(new Error(`rembg failed (exit ${code}): ${stderr.trim()}`));
      else resolve();
    });
    proc.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") {
        reject(new Error("python3 not found — rembg requires Python 3."));
      } else {
        reject(e);
      }
    });
  });
}

/**
 * `knockout: "subject"` — a saliency cutout via rembg, run through a temp-file
 * round trip (mirrors `spawnRembg`'s own file-in/file-out shape exactly, so the
 * default `knockoutSubjectImpl` here IS `spawnRembg`, zero duplicated invocation
 * logic). Re-validates the output the same way `fetchImageToTemp`'s rembg path
 * does, since the cutout can grow past the size caps.
 */
async function knockoutSubject(
  buf: Buffer,
  regionLabel: string,
  knockoutSubjectImpl: (inputPath: string, outputPath: string) => Promise<void> = spawnRembg,
): Promise<Buffer> {
  const dir = path.join(os.tmpdir(), "onionskin-knockout");
  await fs.mkdir(dir, { recursive: true });
  const stem = `${process.pid}-${tmpCounter++}`;
  const inPath = path.join(dir, `${stem}.in`);
  const outPath = path.join(dir, `${stem}.out.png`);
  await fs.writeFile(inPath, buf);
  try {
    await knockoutSubjectImpl(inPath, outPath);
    const out = await fs.readFile(outPath);
    validateFetchedImageBuffer(out, "png");
    return out;
  } catch (e) {
    throw new Error(
      `image in region "${regionLabel}": knockout:"subject" failed — ${(e as Error).message}`,
    );
  } finally {
    await fs.rm(inPath, { force: true });
    await fs.rm(outPath, { force: true });
  }
}

/**
 * Resolve an image's `knockout` before it's sized/hashed/written — the caller
 * (`resolveImages`) treats the result as the image's real bytes from here on
 * (format becomes unconditionally "png"). `"chroma"` is a pure pixel op (no
 * external dep); `"subject"` shells out to rembg like `fetch_image` already does.
 */
async function applyKnockout(
  buf: Buffer,
  img: ImageInput,
  regionLabel: string,
  deps: ResolveImagesDeps,
): Promise<Buffer> {
  if (img.knockout === "subject") {
    return knockoutSubject(buf, regionLabel, deps.knockoutSubjectImpl);
  }
  // "chroma" — the zod schema (index.ts) requires chromaColor with this knockout,
  // but the dev CLI (test/cli.ts) calls writeUnderlay directly, bypassing it — so
  // this is re-checked here too (same belt-and-suspenders pattern as the existing
  // data/path mutual-exclusivity check just above, in `resolveImages`).
  if (!img.chromaColor) {
    throw new Error(`image in region "${regionLabel}": knockout:"chroma" needs \`chromaColor\`.`);
  }
  const format = sniffFormat(buf);
  if (format !== "png") {
    throw new Error(
      `image in region "${regionLabel}": knockout:"chroma" requires a PNG source (needs ` +
        `pixel-level alpha) — got ${format ?? "unrecognised"}. Generate/save the art as PNG.`,
    );
  }
  let decoded;
  try {
    decoded = decodePng(buf);
  } catch (e) {
    throw new Error(`image in region "${regionLabel}": ${(e as Error).message}`);
  }
  const target = hexToRgb(img.chromaColor);
  chromaKeyPixels(decoded.pixels, target, img.tolerance ?? DEFAULT_CHROMA_TOLERANCE);
  return encodePng(decoded);
}

/** Read a response body, giving up as soon as it passes the image cap. */
async function readBodyCapped(res: Response): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  // Leaving the loop early cancels the stream, which drops the connection.
  for await (const chunk of res.body ?? []) {
    total += chunk.byteLength;
    if (total > MAX_IMAGE_BYTES) throw new Error("Image too large: more than 2 MB.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const PRIVATE_NETS = new BlockList();
for (const [net, bits] of [
  // Not 100.64/10: that is Tailscale, the user's own network, where an image host may live.
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16],
] as const) PRIVATE_NETS.addSubnet(net, bits, "ipv4");
// The last two embed an IPv4 address, which could be a private one.
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["64:ff9b::", 96], ["2002::", 16]] as const) {
  PRIVATE_NETS.addSubnet(net, bits, "ipv6");
}

// Tailscale's IPv6 range sits inside fc00::/7; a MagicDNS name resolves to it and to 100.x.
const TAILSCALE = new BlockList();
TAILSCALE.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");
const isTailscale = (a: string) => isIP(a) === 6 && TAILSCALE.check(a, "ipv6");

/** Refuse anything but HTTPS to a public host. Names are resolved only for a real request. */
async function assertPublicHttps(url: URL, resolve: boolean): Promise<void> {
  if (url.protocol !== "https:") throw new Error("Only HTTPS URLs are supported.");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const refused = new Error(`Refusing ${url.hostname}: not a public host.`);
  if (/(^|\.)(localhost|local)$/i.test(host)) throw refused;
  const addresses = isIP(host) ? [host] : resolve ? (await lookup(host, { all: true })).map((a) => a.address) : [];
  const isPrivate = (a: string) => PRIVATE_NETS.check(a, isIP(a) === 6 ? "ipv6" : "ipv4");
  if (addresses.some((a) => isPrivate(a) && !isTailscale(a))) throw refused;
}

/** `fetch` that re-checks every redirect, so a public URL can't lead somewhere private. */
async function fetchPublic(url: string, signal: AbortSignal, impl?: typeof fetch): Promise<Response> {
  let next = new URL(url);
  for (let hop = 0; hop <= 5; hop++) {
    // A resolver that never answers must not outlast the timeout.
    await Promise.race([
      assertPublicHttps(next, !impl),
      new Promise<never>((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    ]);
    const res = await (impl ?? fetch)(next.href, { signal, redirect: "manual" });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return res;
    await res.body?.cancel();
    next = new URL(location, next);
  }
  throw new Error("Too many redirects fetching image.");
}

/**
 * Fetch an image from an HTTPS URL and save it to a temp file.
 * Returns the local path (suitable for `images[].path` in write_underlay), the
 * detected format, and the byte count. The Mac MCP process has full network access;
 * this is the bridge between a CDN URL and the filesystem-only Onionskin renderer.
 */
export async function fetchImageToTemp(
  url: string,
  name?: string,
  removeBackground?: boolean,
  deps: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    removeBackgroundImpl?: (inputPath: string, outputPath: string) => Promise<void>;
  } = {},
): Promise<{ path: string; format: "png" | "jpeg"; bytes: number }> {
  const parsed = new URL(url); // throws on malformed URL
  if (parsed.protocol !== "https:") throw new Error("Only HTTPS URLs are supported.");

  const timeoutMs = deps.timeoutMs ?? FETCH_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs); // covers the body as well as the headers
  let buf: Buffer;
  try {
    const res = await fetchPublic(url, signal, deps.fetchImpl);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} fetching image.`);
    buf = await readBodyCapped(res);
  } catch (e) {
    if (signal.aborted) throw new Error(`Fetching the image timed out after ${timeoutMs / 1000}s.`);
    throw e;
  }
  const format = validateFetchedImageBuffer(buf);

  const stem = sanitizeName(name ?? (parsed.pathname.split("/").pop() ?? "img"));
  const ext = format === "jpeg" ? "jpg" : "png";
  const dir = FETCH_DIR;
  await fs.mkdir(dir, { recursive: true });
  // Don't clobber an earlier fetch that landed on the same stem (its path may still
  // be queued for a write_underlay call) — suffix instead.
  let dest = path.join(dir, `${stem}.${ext}`);
  for (let i = 2; await fs.access(dest).then(() => true, () => false); i++) {
    dest = path.join(dir, `${stem}-${i}.${ext}`);
  }
  await fs.writeFile(dest, buf);

  if (removeBackground) {
    const nobgPath = dest.replace(/\.(png|jpg)$/, "-nobg.png");
    try {
      await (deps.removeBackgroundImpl ?? spawnRembg)(dest, nobgPath);
      const nobgBuf = await fs.readFile(nobgPath);
      validateFetchedImageBuffer(nobgBuf, "png");
      return { path: nobgPath, format: "png", bytes: nobgBuf.byteLength };
    } catch (e) {
      // Don't litter onionskin-fetch/ with a download the caller never sees a path for.
      await fs.rm(nobgPath, { force: true }).catch(() => {});
      throw e;
    } finally {
      await fs.rm(dest, { force: true }).catch(() => {});
    }
  }

  return { path: dest, format, bytes: buf.byteLength };
}

/**
 * Where `fetch_image` lands downloads — under the OS temp dir, so it is inside the
 * `images[].path` allowlist (`resolveImagePath`) by construction.
 */
export const FETCH_DIR = path.join(os.tmpdir(), "onionskin-fetch");

/** `child` is `parent` itself or inside it (both already real, absolute paths). */
function isWithin(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Resolve a caller's `images[].path` to the real file to read, or refuse it (#59).
 * Without a fence this was the one input that could move bytes OUT of `Private/` — a
 * Private photo copied into a Shared page's `media/ai/` syncs everywhere and reads back
 * via read_page. After `realpath` (so a symlink can't smuggle anything past), the file
 * must NOT be inside the library root at all, and MUST be inside an allowlisted scratch
 * location: the OS temp dir (`$TMPDIR`, which holds `FETCH_DIR`), `/tmp` (the documented
 * AUTHORING.md drop spot; `/private/tmp` on macOS), or `~/Downloads`.
 */
async function resolveImagePath(libraryRoot: string, regionName: string, given: string): Promise<string> {
  let real: string;
  try {
    real = await fs.realpath(expandHome(given));
  } catch {
    throw new Error(`image in region "${regionName}": cannot read file "${given}".`);
  }
  const realOrNull = (p: string) => fs.realpath(p).catch(() => null);
  const refuse = () =>
    new Error(
      `image in region "${regionName}": "${given}" — images[].path must be a local file under ` +
        "$TMPDIR, /tmp or ~/Downloads; library files can't be copied.",
    );
  // The library check comes first, whatever the allowlist says: a library that itself
  // lives under a temp dir (the smoke fixture does) must still never be a source.
  const libReal = (await realOrNull(libraryRoot)) ?? path.resolve(libraryRoot);
  if (isWithin(libReal, real)) throw refuse();
  const allowed = (
    await Promise.all([os.tmpdir(), "/tmp", path.join(os.homedir(), "Downloads")].map(realOrNull))
  ).filter((p): p is string => p !== null);
  if (real === "/" || !allowed.some((a) => real !== a && isWithin(a, real))) throw refuse();
  return real;
}

/** Test seam for `resolveImages`'s `knockout: "subject"` path — mirrors `fetchImageToTemp`'s `deps` shape. */
export interface ResolveImagesDeps {
  knockoutSubjectImpl?: (inputPath: string, outputPath: string) => Promise<void>;
}

/**
 * Test seam for the iCloud handling in `readLayerForMerge`. Defaults: `isDataless` checks the
 * macOS `SF_DATALESS` file flag (`stat -f %f`), `download` runs `brctl download`, `waitMs` 30s.
 */
export interface ICloudOps {
  isDataless?: (absFile: string) => Promise<boolean>;
  download?: (absFile: string) => Promise<void>;
  waitMs?: number;
}

export type WriteUnderlayDeps = ResolveImagesDeps & {
  icloud?: ICloudOps;
  /** How long to wait for another writer to finish with this page. */
  lockWaitMs?: number;
};

/**
 * Decode, validate and size each region's images for the page's `media/ai/` folder,
 * returning the files to write (the caller commits them together with ai.svg, so a write
 * refused later never replaces art the current underlay still uses) and mutating each `ImageInput` in place with its resolved
 * `href`/`width`/`height` so `composeAiSvg` can reference it. Also returns soft warnings.
 * `geometry` (the template's parsed regions) resolves `fit: "region"` sizing —
 * looked up by name, since `RegionInput` (the caller's write_underlay payload)
 * carries no box geometry of its own.
 */
async function resolveImages(
  pageAbs: string,
  libraryRoot: string,
  regions: RegionInput[],
  geometry: Region[],
  deps: ResolveImagesDeps = {},
  paperColor: string = PAPER_COLOR,
): Promise<{ warnings: string[]; warningDetails: WarningDetail[]; media: FileWrite[] }> {
  const media: FileWrite[] = [];
  const warnings: string[] = [];
  const warningDetails: WarningDetail[] = [];
  const geometryByName = new Map(geometry.map((r) => [r.name, r]));
  const mediaAiAbs = path.join(pageAbs, MEDIA_AI);
  // Filenames already claimed in THIS write (file → content sha) — two different
  // images sharing a `name` must not silently overwrite each other.
  const usedFiles = new Map<string, string>();
  for (const region of regions) {
    for (const img of region.images ?? []) {
      if ((img.data === undefined) === (img.path === undefined)) {
        throw new Error(`image in region "${region.region}" needs exactly one of \`data\` (base64) or \`path\`.`);
      }
      if (img.fit !== undefined) {
        if (img.width !== undefined || img.height !== undefined) {
          throw new Error(
            `image in region "${region.region}": fit:"${img.fit}" computes width/height from the ` +
              "region's own image box — don't also pass `width`/`height`.",
          );
        }
      } else if (img.width === undefined || img.width <= 0) {
        throw new Error(`image in region "${region.region}" needs a positive \`width\`.`);
      }
      // Source the bytes: a local file (no base64 through context) or inline base64.
      let buf: Buffer;
      if (img.path !== undefined) {
        const fileSrc = await resolveImagePath(libraryRoot, region.region, img.path);
        // Before reading: a pipe would hang the call, a huge file would fill memory.
        const stat = await fs.stat(fileSrc).catch(() => null);
        if (stat && (!stat.isFile() || stat.size > MAX_SOURCE_IMAGE_BYTES)) {
          throw new Error(
            `image in region "${region.region}": "${img.path}" must be a regular file of at most ` +
              `${MAX_SOURCE_IMAGE_BYTES / 1024 / 1024} MB.`,
          );
        }
        try {
          buf = await fs.readFile(fileSrc);
        } catch {
          throw new Error(`image in region "${region.region}": cannot read file "${img.path}".`);
        }
      } else {
        buf = Buffer.from(img.data!, "base64");
      }
      if (buf.length === 0) {
        throw new Error(`image in region "${region.region}" has empty or invalid image data.`);
      }
      // `maxDimension` exists to rescue an over-large source, so when it's set the size
      // checks have to judge the RESAMPLED bytes — running the hard cap on the source
      // made the feature unreachable for exactly the images it was built for. The soft
      // warning defers with it: flagging a size we're about to fix is noise. Both run
      // below, before anything is written.
      const deferSizeChecks = img.maxDimension !== undefined;
      if (!deferSizeChecks) checkImageSize(buf, region.region, warnings, warningDetails);

      // Knockout runs on the source bytes, before format/dims/hash are resolved —
      // the digest and dims must reflect the post-knockout bytes, and a knocked-out
      // image is always re-encoded as PNG (chroma needs alpha; the rembg path
      // already returns PNG), regardless of any `format` the caller declared.
      let knockedOut = false;
      if (img.knockout && img.knockout !== "none") {
        buf = await applyKnockout(buf, img, region.region, deps);
        knockedOut = true;
        if (!deferSizeChecks) checkImageSize(buf, region.region, warnings, warningDetails);
      }

      // Format: declared, or sniffed from the file's magic bytes when reading a path.
      const format = knockedOut ? "png" : (img.format ?? sniffFormat(buf));
      if (!format) {
        throw new Error(
          `image in region "${region.region}": could not determine format — pass \`format\` ` +
            `("png" or "jpeg"), the bytes are neither.`,
        );
      }
      let dims = imageDims(buf, format); // also validates the magic bytes

      // maxDimension: downscale instead of just warning/throwing. Only PNG can be
      // decoded/re-encoded here (see png.ts's deliberately narrow scope) — a JPEG
      // source over the limit still needs downscaling by hand.
      if (img.maxDimension !== undefined && Math.max(dims.width, dims.height) > img.maxDimension) {
        if (format !== "png") {
          throw new Error(
            `image in region "${region.region}": maxDimension downscale only supports PNG ` +
              `sources today (got ${format}) — convert to PNG or downscale before sending.`,
          );
        }
        // Decoding is 4 bytes/px in RAM. The byte cap used to bound that implicitly;
        // now that it runs after the resample, the pixel count needs its own ceiling so
        // a highly-compressible monster source can't be inflated unbounded.
        if (dims.width * dims.height > MAX_DECODE_PIXELS) {
          throw new Error(
            `image in region "${region.region}" is ${dims.width}×${dims.height} — over the ` +
              `${MAX_DECODE_PIXELS}-pixel ceiling for a maxDimension downscale. Resize it before sending.`,
          );
        }
        const before = dims;
        let decoded;
        try {
          decoded = decodePng(buf);
        } catch (e) {
          throw new Error(`image in region "${region.region}": ${(e as Error).message}`);
        }
        const resampled = resampleToMaxDimension(decoded, img.maxDimension);
        buf = encodePng(resampled);
        dims = { width: resampled.width, height: resampled.height };
        const message =
          `region "${region.region}": image downscaled ${before.width}×${before.height} → ` +
          `${dims.width}×${dims.height} (maxDimension ${img.maxDimension}).`;
        warnings.push(message);
        warningDetails.push({ code: "image_downscaled", severity: "info", region: region.region, message });
      }
      // Deferred cap + sync warning: judged on the bytes we are actually going to write.
      // A source still over the cap after its downscale throws here, exactly as before.
      if (deferSizeChecks) checkImageSize(buf, region.region, warnings, warningDetails);

      // Transparency (#26). `flatten: "paper"` composites a PNG's alpha onto the page's
      // paper colour so a generated sticker lands as finished art, not scaffolding. When
      // NOT flattened, a PNG that carries real alpha is info-flagged once — fine when the
      // paper is meant to show through, a trap when the model baked in a checkerboard.
      // Decoding is bounded (≤ ALPHA_SCAN_MAX_PIXELS) so the scan never dominates a write.
      if (format === "png") {
        const px = dims.width * dims.height;
        if (img.flatten === "paper") {
          if (px > MAX_DECODE_PIXELS) {
            throw new Error(
              `image in region "${region.region}" is ${dims.width}×${dims.height} — over the ` +
                `${MAX_DECODE_PIXELS}-pixel ceiling for flatten:"paper". Downscale it first (maxDimension).`,
            );
          }
          let decoded;
          try {
            decoded = decodePng(buf);
          } catch (e) {
            throw new Error(`image in region "${region.region}": ${(e as Error).message}`);
          }
          if (pngHasAlpha(decoded)) {
            buf = encodePng(flattenOntoColor(decoded, paperColor));
            const message =
              `region "${region.region}": image flattened onto the paper colour ${paperColor} ` +
              `(opaque PNG written).`;
            warnings.push(message);
            warningDetails.push({ code: "image_flattened", severity: "info", region: region.region, message });
          }
        } else if (px <= ALPHA_SCAN_MAX_PIXELS) {
          let hasAlpha = false;
          try {
            hasAlpha = pngHasAlpha(decodePng(buf));
          } catch {
            /* imageDims already validated the magic; an undecodable PNG just skips the scan */
          }
          if (hasAlpha) {
            const message =
              `region "${region.region}": PNG has transparency — fine if the paper is meant to ` +
              `show through; for a finished opaque sticker pass flatten:"paper" (a baked-in ` +
              `checkerboard needs knockout first — see docs/AUTHORING.md).`;
            warnings.push(message);
            warningDetails.push({ code: "image_has_alpha", severity: "info", region: region.region, message });
          }
        }
      }

      let width: number;
      let height: number;
      if (img.fit !== undefined) {
        const geo = geometryByName.get(region.region);
        // Fit into the region's image box — the art slot (e.g. the header's banner box)
        // when present, else the full region box (#45). A region whose only known box IS
        // its art slot still fits (the guard reads the image box, not the region rect).
        const fitBox = geo ? imageBox(geo) : null;
        const bw = fitBox?.width ?? null;
        const bh = fitBox?.height ?? null;
        if (bw === null || bh === null || bw <= 0 || bh <= 0) {
          throw new Error(
            `image in region "${region.region}": fit:"${img.fit}" needs a region with a known box ` +
              `— no box geometry found for "${region.region}".`,
          );
        }
        // "contain" = native aspect inside the box, whitespace OK, no inset (#47);
        // "region" keeps its 8px inset.
        const margin = img.margin ?? (img.fit === "contain" ? 0 : 8);
        const boxW = bw - margin * 2;
        const boxH = bh - margin * 2;
        if (boxW <= 0 || boxH <= 0) {
          throw new Error(
            `image in region "${region.region}": fit:"${img.fit}" box is too small for margin ` +
              `${margin} (image box is ${bw}×${bh}).`,
          );
        }
        const scale = Math.min(boxW / dims.width, boxH / dims.height) * (img.scale ?? 1);
        width = Math.round(dims.width * scale);
        height = Math.round(dims.height * scale);
      } else {
        width = img.width!;
        height = img.height ?? Math.round((width * dims.height) / dims.width);
      }

      if (Math.max(dims.width, dims.height) > WARN_IMAGE_DIMENSION) {
        const message =
          `region "${region.region}": image is ${dims.width}×${dims.height}px — over the ` +
          `${WARN_IMAGE_DIMENSION}px guideline; downscale before sending (smaller files sync faster).`;
        warnings.push(message);
        warningDetails.push({ code: "image_dimensions_large", severity: "info", region: region.region, message });
      }
      if (img.height !== undefined) {
        // The app renderer scales <image> to the exact box (no preserveAspectRatio),
        // so a height off the source aspect renders visibly stretched.
        const aspectTrue = Math.round((width * dims.height) / dims.width);
        if (aspectTrue > 0 && Math.abs(img.height - aspectTrue) / aspectTrue > 0.05) {
          const message =
            `region "${region.region}": image will render STRETCHED — ${width}×${img.height} ` +
            `requested vs source ${dims.width}×${dims.height}; omit \`height\` to aspect-fill ` +
            `(aspect-true height here is ~${aspectTrue}).`;
          warnings.push(message);
          warningDetails.push({ code: "image_aspect_mismatch", severity: "warning", region: region.region, message });
        }
      }
      const ext = format === "jpeg" ? "jpg" : "png";
      const digest = createHash("sha256").update(buf).digest("hex");
      const stem = sanitizeName(img.name ?? digest.slice(0, 16));
      // De-collide within this write: identical bytes may share a file; different
      // bytes under the same name get a numeric suffix.
      let file = `${stem}.${ext}`;
      for (let i = 2; usedFiles.has(file) && usedFiles.get(file) !== digest; i++) {
        file = `${stem}-${i}.${ext}`;
      }
      const alreadyQueued = usedFiles.has(file);
      usedFiles.set(file, digest);

      img.href = `${MEDIA_AI.split(path.sep).join("/")}/${file}`; // forward-slash href
      img.width = width;
      img.height = height;

      const fileAbs = path.join(mediaAiAbs, file);
      if (fileAbs !== path.join(mediaAiAbs, path.basename(fileAbs))) {
        throw new Error("resolved image path escapes media/ai.");
      }
      if (!alreadyQueued) media.push({ absFile: fileAbs, content: buf });
    }
  }
  return { warnings, warningDetails, media };
}

/** Upper bound on the pixels we'll decode just to *look* for alpha (info warning). */
const ALPHA_SCAN_MAX_PIXELS = 4_000_000;

/** True when any pixel is less than fully opaque. */
function pngHasAlpha(img: { pixels: Uint8Array }): boolean {
  const p = img.pixels;
  for (let i = 3; i < p.length; i += 4) if (p[i] !== 255) return true;
  return false;
}

/** Composite RGBA pixels onto an opaque hex colour (straight alpha, "over"). */
function flattenOntoColor(
  img: { width: number; height: number; pixels: Uint8Array },
  hex: string,
): { width: number; height: number; pixels: Uint8Array } {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  const bg = m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [255, 254, 251];
  const src = img.pixels;
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3] / 255;
    out[i] = Math.round(src[i] * a + bg[0] * (1 - a));
    out[i + 1] = Math.round(src[i + 1] * a + bg[1] * (1 - a));
    out[i + 2] = Math.round(src[i + 2] * a + bg[2] * (1 - a));
    out[i + 3] = 255;
  }
  return { width: img.width, height: img.height, pixels: out };
}

/**
 * Why the app's XML parser would reject `svg`, or null. `XMLValidator` alone lets through the
 * commonest mistakes (a bare `&` in an attribute, an HTML entity like `&nbsp;`).
 */
function xmlProblem(svg: string): string | null {
  const valid = XMLValidator.validate(svg);
  if (valid !== true) return `${valid.err.msg}, line ${valid.err.line}`;
  const markup = svg.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(markup)) {
    return "a bare `&` or an HTML entity; write `&amp;`";
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(svg)) return "a control character";
  return null;
}

/** The `media/ai/` file names an svg's `href` / `xlink:href` attributes point at. */
function mediaRefs(svg: string): Set<string> {
  const refs = svg.matchAll(/href\s*=\s*(?:"media\/ai\/([^"]+)"|'media\/ai\/([^']+)')/g);
  return new Set([...refs].map((m) => m[1] ?? m[2]));
}

/** Delete any file in `media/ai/` not referenced by an href in the final ai.svg. */
async function gcOrphanMedia(pageAbs: string, svg: string): Promise<void> {
  const mediaAiAbs = path.join(pageAbs, MEDIA_AI);
  let entries: string[];
  try {
    entries = await fs.readdir(mediaAiAbs);
  } catch {
    return; // no media/ai folder → nothing to GC
  }
  const refs = mediaRefs(svg);
  for (const f of entries) {
    // A `.tmp-` file may be another server process's write in progress; atomicWriteAll and
    // sweepStaleTmp clean those up.
    if (!refs.has(f) && !f.includes(".tmp-")) {
      await fs.rm(path.join(mediaAiAbs, f), { force: true }).catch(() => {});
    }
  }
}

/**
 * Every `<image href="media/ai/…">` in the final ai.svg must resolve to a file written
 * this call or already on disk — otherwise the app renders it blank (the renderer only
 * resolves a page-relative path). Catches a stale filename or a raw-svg `<image href>`
 * whose bytes were never supplied through `images`. Warns per dangling reference. See #46.
 */
async function validateImageHrefs(
  pageAbs: string,
  svg: string,
  resolvedFiles: Set<string>,
): Promise<WarningDetail[]> {
  const refs = mediaRefs(svg);
  if (refs.size === 0) return [];
  let onDisk = new Set<string>();
  try {
    onDisk = new Set(await fs.readdir(path.join(pageAbs, MEDIA_AI)));
  } catch {
    // no media/ai folder → nothing on disk; every ref is dangling
  }
  const details: WarningDetail[] = [];
  for (const f of refs) {
    if (!resolvedFiles.has(f) && !onDisk.has(f)) {
      const message =
        `ai.svg references media/ai/${f}, but no such image was written this call or found ` +
        `on disk — it will render blank on device (a stale filename, or a raw-svg ` +
        "`<image href>` whose bytes weren't supplied through `images`?).";
      details.push({ code: "image_href_missing", severity: "warning", message });
    }
  }
  return details;
}

async function readJson<T>(absFile: string): Promise<T> {
  return JSON.parse(await fs.readFile(absFile, "utf8")) as T;
}

/**
 * Whether a page folder holds a manifest — locally, or as the `.manifest.json.icloud`
 * stub iCloud leaves for a file it hasn't downloaded to this Mac. Both mean "a real page
 * lives here"; neither means the folder is debris.
 */
async function hasManifest(abs: string): Promise<{ local: boolean; cloudOnly: boolean }> {
  const local = await isFile(path.join(abs, "manifest.json"));
  if (local) return { local: true, cloudOnly: false };
  return { local: false, cloudOnly: await isFile(path.join(abs, ".manifest.json.icloud")) };
}

async function isFile(absFile: string): Promise<boolean> {
  try {
    return (await fs.stat(absFile)).isFile();
  } catch {
    return false;
  }
}

/**
 * Read a page's `manifest.json`, turning the three ways it can be absent into three
 * different sentences. A raw `ENOENT: … /manifest.json` told the caller nothing about
 * which one it was hitting, and the one that matters most is invisible from the message:
 * the folder is **there** but carries no manifest.
 *
 * That third case is a page folder created by something that was interrupted before it
 * wrote the manifest (the app builds a page folder-first, manifest last). It reads as
 * neither "no page" nor "a page", and it blocked a whole morning's planner run on
 * 2026-09-22 — `read_page` said ENOENT while `create_page` said "already exists".
 */
async function readManifest(abs: string, rel: string): Promise<Manifest> {
  try {
    return await readJson<Manifest>(path.join(abs, "manifest.json"));
  } catch (e: any) {
    if (e?.code !== "ENOENT") {
      throw new Error(`"${rel}": manifest.json is unreadable (${e.message}).`);
    }
    const dirExists = await isDir(abs);
    if (!dirExists) throw new Error(`Page "${rel}" doesn't exist.`);
    const { cloudOnly } = await hasManifest(abs);
    if (cloudOnly) {
      throw new Error(
        `"${rel}" is a real page, but its manifest.json hasn't downloaded to this Mac yet ` +
          `(iCloud placeholder). Try again once it syncs.`,
      );
    }
    throw new Error(
      `"${rel}" is an incomplete page folder: it exists but has no manifest.json, so there is ` +
        `nothing to read. It may still be syncing from another device; try again later. If it has ` +
        `stayed like this, the write was interrupted and \`create_page\` completes it in place.`,
    );
  }
}

async function isDir(abs: string): Promise<boolean> {
  try {
    return (await fs.stat(abs)).isDirectory();
  } catch {
    return false;
  }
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
 * Read a layer that a `merge` write is about to build on (#60). Unlike `readIfExists`, only a
 * genuine `ENOENT` means "no file": an iCloud-evicted (dataless) file or a `.<name>.icloud`
 * stub is downloaded first (`brctl download`, then polled), and any other read error, or a
 * file that stays cloud-only, throws. Treating either as empty would rewrite the page with
 * only the caller's regions and silently drop the rest.
 */
export async function readLayerForMerge(absFile: string, ops: ICloudOps = {}): Promise<string | null> {
  const isDataless = ops.isDataless ?? defaultIsDataless;
  const download = ops.download ?? defaultDownload;
  const waitMs = ops.waitMs ?? 30_000;
  const name = path.basename(absFile);
  const stub = path.join(path.dirname(absFile), `.${name}.icloud`);
  const refuse = (why: string) =>
    new Error(
      `merge: ${name} ${why} — refusing to merge, because treating it as empty would drop every ` +
        `region not named in this call. Retry once iCloud has synced it (open the page folder ` +
        `in Finder or run \`brctl download\` on it), or write without \`merge\` to replace the whole page.`,
    );

  const present = async (): Promise<boolean> => {
    try {
      await fs.stat(absFile);
      return true;
    } catch (e: any) {
      if (e?.code === "ENOENT") return false;
      throw refuse(`is unreadable (${e.message})`);
    }
  };

  const exists = await present();
  if (!exists && !(await isFile(stub))) return null; // genuinely no ai.svg yet
  if (!exists || (await isDataless(absFile))) {
    await download(absFile);
    const deadline = Date.now() + waitMs;
    while (!((await present()) && !(await isDataless(absFile)))) {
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

export async function readIfExists(absFile: string): Promise<string | null> {
  try {
    return await fs.readFile(absFile, "utf8");
  } catch {
    return null;
  }
}

function pageSize(manifest: Manifest, templateSvg: string | null): [number, number] {
  if (Array.isArray(manifest.size) && manifest.size.length === 2) {
    return [manifest.size[0], manifest.size[1]];
  }
  const fromVb = templateSvg ? parseViewBox(templateSvg) : null;
  return fromVb ?? [1024, 1366];
}

/**
 * A parsed region plus whether its printed label slot (if any) is actually filled
 * in the current `ai.svg` — not just whether the template prints one (see
 * `Region.labelSlot`). `null` = not applicable (no `labelSlot`); `false` = has a
 * slot but the current ai.svg doesn't draw a label banner into it (no ai.svg yet,
 * region never written, or written without `label`); `true` = it does.
 */
export type RegionRead = Region & {
  labelFilled: boolean | null;
  /**
   * What to generate for this region's image box (the art slot when it has one): the box,
   * its aspect, a pixel size to ask the image model for, and the one-line placement recipe.
   * null when the region has no usable box. Read it BEFORE generating art (#47, and the
   * "still so tiny" 2:1-banner-in-a-2.8:1-box failure).
   */
  artBrief: ReturnType<typeof artBrief>;
  /**
   * The size `image_small_for_region` warns a centered image below in this region —
   * computed by the exact `imageSizeFloor` a write later checks against, so the
   * advertised and enforced floors can't drift (same pattern as `PageRead.theme`'s
   * `underlay` palette). `null` when the region has no box to scale against.
   */
  imageFloor: { width: number; height: number; interactive: boolean } | null;
};

export interface PageRead {
  page: string;
  manifest: Manifest;
  size: [number, number];
  regions: RegionRead[];
  aiStatus: AiStatus;
  aiSvg: string | null;
  /**
   * What the template already provides (labels/banners/stickers + its palette), so
   * the AI can match its level: fill quietly + in the template's colours when
   * `styled`, or go full (theme, banners, art) when it's a bare minimal scaffold.
   */
  template: TemplateInfo;
  /**
   * What the page's template is for: `id` (the page's template id), `name`, `category`, and `purpose` (one sentence — what
   * the page is for and NOT for). Fields are omitted when the template doesn't declare
   * them. Read it before writing so content fits the page type.
   */
  templateMeta?: TemplateMeta;
  /**
   * The chapter's theme (`.folder.json → theme`), or null if none. Surfaced so an
   * orchestrator can see the day's harmony/variety/font-personality + chrome accent
   * before composing — write_underlay applies it as the default, overridable per call.
   */
  theme: ChapterTheme | null;
  /**
   * The **resolved** underlay palette a default (no per-call override) write will
   * use — the chapter's theme run through the same `resolveThemeInput → resolveTheme`
   * path `write_underlay` takes, so what's advertised here and what gets composed can
   * never drift. Hexes are already lifted + contrast-floored; an orchestrator picking
   * per-line `fill`s should pick from these.
   */
  underlay: {
    text: string;
    serif: string;
    accent: string;
    banners: string[];
    headingStyle: "banner" | "underline";
    washiTint?: string;
  };
  /**
   * The library's `settings.json → underlayVoice` (name/tone/notes), or null if
   * absent/garbled — personalizes the `ainotes` note's voice. Read-only; the server
   * never writes settings.json.
   */
  underlayVoice: UnderlayVoice | null;
  /**
   * `settings.json → underlayHabits` — the habit names the on-device composer draws into
   * a `habits` region; null when unset. Author the same list with a region entry
   * `{ region: "habits", habits: true }` (#50). Written only via `set_habits`.
   */
  underlayHabits: string[] | null;
  templateSvg?: string;
}

/** Read a page's manifest, region geometry, and current ai.svg. */
export async function readPage(
  root: string,
  rel: string,
  includeTemplate = false,
): Promise<PageRead> {
  const abs = resolvePageRel(root, rel);
  const manifest = await readManifest(abs, rel);
  const templateSvg = await readIfExists(path.join(abs, "template.svg"));
  const stickersSvg = await readIfExists(path.join(abs, "stickers.svg"));
  // Unreadable must not read as "no underlay": the caller would then replace one it never saw.
  const aiSvg = await readLayerForMerge(path.join(abs, "ai.svg"), { waitMs: 10_000 }).catch(() => {
    throw new Error(`"${rel}": ai.svg is unreadable or still in iCloud. Try again once it syncs.`);
  });
  const regions = templateSvg ? parseRegions(templateSvg, manifest.template) : [];
  const size = pageSize(manifest, templateSvg);
  const theme = await readChapterTheme(abs);
  // The default-write palette, via the exact path write_underlay resolves with.
  const resolved = resolveTheme(await resolveThemeInput(abs, templateSvg, {})).theme;
  const underlay = {
    text: resolved.text,
    serif: resolved.serif,
    accent: resolved.accent,
    banners: resolved.banners,
    headingStyle: resolved.headingStyle,
    ...(resolved.washiTint ? { washiTint: resolved.washiTint } : {}),
  };
  const underlayVoice = await readUnderlayVoice(root);
  const underlayHabits = await readUnderlayHabits(root);
  // labelFilled: cross-reference each region's labelSlot geometry (template-only)
  // against what the current ai.svg actually drew for that region — geometry alone
  // can't tell you whether the AI filled the slot or the template just prints one.
  const aiGroups = aiSvg ? extractRegionGroups(aiSvg).byName : new Map<string, string>();
  const regionsOut: RegionRead[] = regions.map((r) => ({
    ...r,
    labelFilled: r.labelSlot === null ? null : /letter-spacing="0\.1em"/.test(aiGroups.get(r.name) ?? ""),
    imageFloor: imageSizeFloor(r),
    artBrief: artBrief(r),
  }));
  return {
    page: rel,
    manifest,
    size,
    regions: regionsOut,
    aiStatus: manifest.layers?.ai?.status ?? "empty",
    aiSvg,
    template: templateSvg
      ? inspectTemplate(templateSvg, stickersSvg)
      : {
          styled: false,
          hasLabels: false,
          hasBanners: false,
          stickersPresent: false,
          palette: [],
          paperColor: PAPER_COLOR,
        },
    ...(await optionalMeta(pageTemplateMeta(root, templateSvg, manifest.template))),
    theme,
    underlay,
    underlayVoice,
    underlayHabits,
    ...(includeTemplate && templateSvg ? { templateSvg } : {}),
  };
}

/** The gate for every tool that can show the user's handwriting. Throws when the ink is private. */
export async function assertInkReadable(
  root: string,
  rel: string,
  tool: string,
): Promise<{ abs: string; manifest: Manifest }> {
  const abs = resolvePageRel(root, rel);
  const manifest = await readManifest(abs, rel); // confirms it's a real page
  await refuseSymlinks(root, abs, tool);
  const config = await readChapterConfig(abs);
  if (!resolveInkReadable(config, manifest, locationGateRetired(root))) {
    throw new Error(
      `${tool} refused: this chapter's ink is private ` +
        `(permissions.inkReadable = false in its .folder.json). The AI may still write the ` +
        `underlay (ungated) — it just can't read the user's handwriting here.`,
    );
  }
  return { abs, manifest };
}

/**
 * The permission is read from the chapter named in the path, so a symlinked page or layer
 * could borrow an open chapter's permission to show a closed one's handwriting.
 */
async function refuseSymlinks(root: string, abs: string, tool: string): Promise<void> {
  const segments = path.relative(root, abs).split(path.sep);
  const steps = segments.map((_, i) => path.join(root, ...segments.slice(0, i + 1)));
  const files = ["template.svg", "ai.svg", "stickers.svg", "ink.svg"].map((f) => path.join(abs, f));
  files.push(path.join(path.dirname(abs), ".folder.json"));
  const linked = await Promise.all(
    [...steps, ...files].map((p) => fs.lstat(p).then((s) => s.isSymbolicLink(), () => false)),
  );
  if (linked.includes(true)) {
    throw new Error(`${tool} refused: this page is reached through a symlink.`);
  }
}

/**
 * Read a page's ink layer (the user's handwriting) without touching anything.
 *
 * Each stroke carries a `data-stroke` centerline stream (the eraser/edit source of
 * truth) that dominates the file's bytes — hundreds of KB on a heavily written page —
 * and says nothing an underlay author needs beyond the outline geometry. It's
 * stripped by default; pass `includeStrokeData` for the verbatim file.
 */
export async function readInk(
  root: string,
  rel: string,
  includeStrokeData = false,
): Promise<{ page: string; inkSvg: string | null }> {
  const { abs } = await assertInkReadable(root, rel, "read_ink");
  let inkSvg = await readIfExists(path.join(abs, "ink.svg"));
  if (inkSvg && !includeStrokeData) {
    inkSvg = inkSvg.replace(/\s+data-stroke="[^"]*"/g, "");
  }
  return { page: rel, inkSvg };
}

/**
 * The page's manifest with the ai-layer status block + top-level modified updated, as a
 * write to commit.
 *
 * Read-modify-write on a file another author (the app, via iCloud) may also touch:
 * the write itself is atomic, but a manifest change landing between our read and
 * rename is overwritten with our copy (a lost update). Build this immediately before
 * the write to keep that window at milliseconds; it's inherent to a file
 * surface with no locking, and the app's own writes bump `modified` again anyway.
 */
async function manifestStatusWrite(abs: string, status: AiStatus): Promise<FileWrite> {
  const file = path.join(abs, "manifest.json");
  const manifest = await readJson<Manifest>(file);
  manifest.layers ??= {};
  manifest.layers.ai = {
    file: "ai.svg",
    z: 1,
    ...manifest.layers.ai,
    status,
    updated: nowIso(),
  };
  manifest.modified = nowIso();
  return { absFile: file, content: JSON.stringify(manifest, null, 2) + "\n" };
}

/**
 * Commit an ai layer (#60): new art, then ai.svg, then manifest.json last, all staged before
 * any of them lands. Art nothing references any more goes only after the manifest is in
 * place, so an interrupted write can't delete images the page still needs.
 */
async function commitAiLayer(
  abs: string,
  svg: string,
  status: AiStatus,
  media: FileWrite[] = [],
): Promise<void> {
  const manifest = await manifestStatusWrite(abs, status); // throws before anything is written
  if (media.length) await fs.mkdir(path.join(abs, MEDIA_AI), { recursive: true });
  await atomicWriteAll([...media, { absFile: path.join(abs, "ai.svg"), content: svg }, manifest]);
  await gcOrphanMedia(abs, svg);
}

export interface WriteResult {
  page: string;
  status: AiStatus;
  bytes: number;
  /**
   * The composed ai.svg — returned **only on a dry run** (the one case a caller wants
   * to see the result before committing). On a real write it's omitted: echoing the
   * full SVG the caller just authored back through the model is pure ingest cost and
   * the model never needs it (it has `bytes` + `warnings`).
   */
  aiSvg?: string;
  /** Non-fatal placement warnings from composing structured regions. */
  warnings: string[];
  /** Structured companion to `warnings` for unattended callers. */
  warningDetails: WarningDetail[];
  /** True when this was a dry run — nothing was written to disk. */
  dryRun: boolean;
}

function rawSvgWarnings(svg: string, size: [number, number]): {
  warnings: string[];
  warningDetails: WarningDetail[];
} {
  const warnings: string[] = [];
  const warningDetails: WarningDetail[] = [];
  const warn = (code: string, message: string) => {
    warnings.push(message);
    warningDetails.push({ code, severity: "warning", message });
  };

  const unsupported = scanRawSvgElements(svg);
  if (unsupported.length > 0) {
    warn(
      "raw_svg_unsupported_element",
      `raw svg uses unsupported element(s) for the app renderer: ${unsupported.join(", ")}.`,
    );
  }

  const tspans = scanRawSvgTspans(svg);
  if (tspans.styled.length > 0) {
    warn(
      "raw_svg_tspan_attrs",
      `raw svg <tspan> carries ${tspans.styled.join(", ")} — the app honours only x/y/dy on ` +
        `a tspan; per-line font/fill/anchor is ignored (the <text>'s own attributes apply ` +
        `to every line).`,
    );
  }
  if (tspans.unpositioned > 0) {
    warningDetails.push({
      code: "raw_svg_tspan_unpositioned",
      severity: "info",
      message:
        `raw svg has ${tspans.unpositioned} <tspan> without x/y/dy — not a line break; its ` +
        `text flattens into the parent run with a space.`,
    });
  }

  const vb = parseViewBox(svg);
  if (vb && (vb[0] !== size[0] || vb[1] !== size[1])) {
    warn(
      "raw_svg_viewbox_mismatch",
      `raw svg viewBox is ${vb[0]}×${vb[1]}, but this page is ${size[0]}×${size[1]}.`,
    );
  }
  return { warnings, warningDetails };
}

/**
 * Write ai.svg for a shared page (atomically) and set its status. Accepts either
 * a raw SVG document or structured region input (composed against page geometry).
 *
 * `merge` (structured input only) patches the named regions into the existing
 * ai.svg, preserving every other region. `dryRun` composes and returns the result
 * (with warnings) without touching disk.
 */
export async function writeUnderlay(
  root: string,
  rel: string,
  opts: {
    svg?: string;
    regions?: RegionInput[];
    status: AiStatus;
    merge?: boolean;
    dryRun?: boolean;
    /** Named palette preset (gold/bright/cozy/editorial). Ignored with raw `svg`. */
    theme?: string;
    /** Adaptive palette strategy vs the template's colours. Overrides the chapter default. */
    harmony?: ChapterTheme["harmony"];
    /** 0 steady … 1 surprising. Overrides the chapter default. */
    varietyDial?: number;
    /** AI-text voice (clean/handwritten/editorial). Overrides the chapter default. */
    fontPersonality?: ChapterTheme["fontPersonality"];
  },
  deps: WriteUnderlayDeps = {},
): Promise<WriteResult> {
  const abs = resolvePageRel(root, rel);
  // Confirm it's a real page before writing.
  const manifest = await readManifest(abs, rel);

  // A data: URI <image href> would write fine but never render (the app renderer only
  // resolves a page-relative file path) — refuse outright rather than let it become
  // a silent dead end for an unattended caller.
  if (opts.svg !== undefined && scanRawSvgDataUriImages(opts.svg)) {
    throw new Error(
      'raw svg has an <image href="data:..."> — the app renderer resolves <image href> only ' +
        "as a page-relative file path (never a data: URI), so this image would never render. " +
        "Use the `images` array (images[].path or images[].data) to place art instead.",
    );
  }
  if (opts.regions) {
    for (const r of opts.regions) {
      if (r.svg && scanRawSvgDataUriImages(r.svg)) {
        throw new Error(
          `region "${r.region}": raw svg has an <image href="data:..."> — the app renderer ` +
            "resolves <image href> only as a page-relative file path (never a data: URI), so " +
            "this image would never render. Use the `images` array (images[].path or " +
            "images[].data) to place art instead.",
        );
      }
    }
  }

  // Raw svg: the document itself. Structured regions: the fresh regions, merged below.
  let fresh: string;
  const size = pageSize(manifest, await readIfExists(path.join(abs, "template.svg")));
  let warnings: string[] = [];
  let warningDetails: WarningDetail[] = [];
  let media: FileWrite[] = [];
  const mergeBoxes = new Map<string, Box>();
  const regionNames = new Set<string>();
  if (opts.svg !== undefined) {
    if (opts.merge) {
      throw new Error("`merge` is only supported with structured `regions`, not raw `svg`.");
    }
    // A nested <svg> can't be positioned by the app renderer — rewrite it (never the
    // document's own root) to the equivalent <g transform> (#64).
    const unwrapped = unwrapNestedSvg(opts.svg.trim(), { skipRoot: true });
    fresh = unwrapped.svg + "\n";
    const rawWarnings = rawSvgWarnings(fresh, size);
    warnings = rawWarnings.warnings;
    warningDetails = rawWarnings.warningDetails;
    if (unwrapped.count > 0) {
      const message =
        `${unwrapped.count} nested <svg> rewritten to <g transform> — the app renderer ` +
        "ignores a nested svg's x/y/width/height/viewBox.";
      warnings.push(message);
      warningDetails.push({ code: "nested_svg_unwrapped", severity: "info", message });
    }
    const rawBytes = Buffer.byteLength(fresh);
    if (rawBytes > WARN_RAW_SVG_BYTES) {
      const message =
        `raw svg is ${Math.round(rawBytes / 1024)}KB — far larger than a composed underlay ` +
        `(usually embedded art; use the structured \`regions\` input with \`images[].path\` instead).`;
      warnings.push(message);
      warningDetails.push({ code: "raw_svg_large", severity: "warning", message });
    }
  } else if (opts.regions) {
    // Parse the template's geometry first — resolveImages needs it (fit: "region"
    // sizing looks up each region's box by name) before it prepares media/ai/ files
    // and fills each image's href, ahead of composeAiSvg.
    const templateSvg = await readIfExists(path.join(abs, "template.svg"));
    const regions = templateSvg ? parseRegions(templateSvg, manifest.template) : [];
    // Look at the ai.svg a merge builds on FIRST — before any image work — so an unreadable /
    // iCloud-dataless file refuses the whole write instead of dropping regions (#60), and any
    // iCloud download happens before the page is locked. The merge itself reads it again.
    if (opts.merge) await readLayerForMerge(path.join(abs, "ai.svg"), deps.icloud);
    // `habits: true` → the library's `settings.json → underlayHabits` (#50), resolved here
    // so composeAiSvg stays pure. No configured habits is a caller error, not an empty block.
    for (const r of opts.regions) {
      if (r.habits === true) {
        const list = await readUnderlayHabits(root);
        if (!list) {
          throw new Error(
            `Region "${r.region}": \`habits: true\` but settings.json has no underlayHabits — ` +
              `set them with set_habits first, or pass the names as \`habits: ["…"]\`.`,
          );
        }
        r.habits = list;
      }
    }
    const imageResult = await resolveImages(
      abs,
      root,
      opts.regions,
      regions,
      deps,
      templateSvg ? paperColorOf(templateSvg) : PAPER_COLOR,
    );
    media = imageResult.media;
    for (const r of regions) {
      regionNames.add(r.name);
      if (r.width !== null && r.height !== null) {
        mergeBoxes.set(r.name, { x: r.x, y: r.y, width: r.width, height: r.height });
      }
    }
    const themeInput = await resolveThemeInput(abs, templateSvg, opts);
    const composed = composeAiSvg(size, opts.regions, regions, themeInput, manifest.template);
    warnings = [...composed.warnings, ...imageResult.warnings];
    warningDetails = [...composed.warningDetails, ...imageResult.warningDetails];
    fresh = composed.svg;
  } else {
    throw new Error("writeUnderlay requires either `svg` or `regions`.");
  }

  const resolvedFiles = new Set<string>();
  for (const r of opts.regions ?? []) {
    for (const im of r.images ?? []) {
      if (im.href) resolvedFiles.add(im.href.replace(/^media\/ai\//, ""));
    }
  }

  /** Build the final document on the page as it is now, and (unless a dry run) commit it. */
  const finish = async (): Promise<WriteResult> => {
    let svg = fresh;
    if (opts.merge) {
      const existingAi = await readLayerForMerge(path.join(abs, "ai.svg"), deps.icloud);
      // `images: []` removes a region's picture; leaving `images` out keeps it.
      const keepPictures = new Set(
        (opts.regions ?? []).filter((r) => r.images === undefined && !r.svg).map((r) => r.region),
      );
      const merged = mergeRegions(existingAi, fresh, size, mergeBoxes, regionNames, keepPictures);
      svg = merged.svg;
      for (const message of merged.replaced) {
        warnings.push(message);
        warningDetails.push({ code: "merge_replaced_content", severity: "info", message });
      }
      if (merged.discardedExisting) {
        const message =
          "merge: the existing ai.svg has no data-region groups to preserve (a prior " +
          "raw `svg` write?) — its content was replaced by the fresh regions.";
        warnings.push(message);
        warningDetails.push({ code: "merge_discarded_raw_svg", severity: "warning", message });
      }
    }

    // Every media/ai href in the final svg must resolve to a real file (#46) — a dangling
    // ref (stale name, or a raw-svg href with no supplied bytes) renders blank on device.
    const hrefDetails = await validateImageHrefs(abs, svg, resolvedFiles);
    warnings.push(...hrefDetails.map((d) => d.message));
    warningDetails.push(...hrefDetails);

    // The app drops the whole AI layer when it can't parse the file.
    const problem = xmlProblem(svg);
    if (problem) {
      throw new Error(
        `the resulting ai.svg is not well-formed (${problem}) — ` +
          "nothing was written. Fix the raw `svg` (escape & and <, close every tag).",
      );
    }
    if ((await readManifest(abs, rel)).layers?.ai?.userEdited) {
      const message = "the user had hand-edited this underlay; this write replaces their edits.";
      warnings.push(message);
      warningDetails.push({ code: "user_edited_underlay_replaced", severity: "warning", message });
    }

    const bytes = Buffer.byteLength(svg);
    if (opts.dryRun) {
      return { page: rel, status: opts.status, bytes, aiSvg: svg, warnings, warningDetails, dryRun: true };
    }

    // The app only composites a `ready` layer (#61): a write left at `refreshing` is
    // invisible until someone flips it, and an unattended caller that forgets is a page
    // that silently never shows. Legit as step one of a multi-step edit — so warn, don't refuse.
    if (opts.status === "refreshing") {
      const message =
        "page left at refreshing; the app won't show this underlay until you call " +
        "set_underlay_status ready";
      warnings.push(message);
      warningDetails.push({ code: "status_refreshing", severity: "warning", message });
    }

    await commitAiLayer(abs, svg, opts.status, media);
    // Note: no `aiSvg` on a real write — see WriteResult. The model has bytes + warnings.
    return { page: rel, status: opts.status, bytes, warnings, warningDetails, dryRun: false };
  };
  // A merge reads, changes and rewrites the page, so nobody else may write it in between (#70).
  return opts.dryRun ? finish() : withPageLock(abs, finish, deps.lockWaitMs);
}

/** Flip the ai-layer status without rewriting the SVG. */
export async function setStatus(
  root: string,
  rel: string,
  status: AiStatus,
): Promise<void> {
  const abs = resolvePageRel(root, rel);
  await readManifest(abs, rel); // existence check
  await withPageLock(abs, async () => atomicWriteAll([await manifestStatusWrite(abs, status)]));
}

/** Reset ai.svg to empty and status to "empty", and drop AI-owned media. */
export async function clearUnderlay(
  root: string,
  rel: string,
  deps: { lockWaitMs?: number } = {},
): Promise<void> {
  const abs = resolvePageRel(root, rel);
  const manifest = await readManifest(abs, rel);
  const templateSvg = await readIfExists(path.join(abs, "template.svg"));
  const size = pageSize(manifest, templateSvg);
  await withPageLock(
    abs,
    async () => {
      await commitAiLayer(abs, emptySvg(size), "empty");
      // Remove the AI image folder — these assets belong to the now-cleared ai layer.
      await fs.rm(path.join(abs, MEDIA_AI), { recursive: true, force: true }).catch(() => {});
    },
    deps.lockWaitMs,
  );
}

export interface CreateResult {
  page: string;
  template: string;
  size: [number, number];
  clonedFrom: string;
  /** The new page's template category + purpose, when declared (see read_page `templateMeta`). */
  templateMeta?: TemplateMeta;
  /** True when the folder was already there without a manifest and was completed in place. */
  completed?: boolean;
  /** Non-fatal problems (e.g. the page was created but the chapter order wasn't updated). */
  warnings?: string[];
}

/** The layers + geometry a new page is instantiated from. */
interface PageSource {
  isReflection: boolean;
  templateSvg: string;
  /** Starter sticker layer (catalogue templates may ship one); else null = empty. */
  stickersSvg: string | null;
  size: [number, number];
  /** Value written to the manifest's top-level `template` field. */
  templateName: string;
  /** Provenance string returned to the caller (a sibling page or a catalogue id). */
  clonedFrom: string;
}

/** A chapter's `.folder.json`, parsed leniently; null when absent/garbled/unreadable. */
async function readFolderConfig(chapterAbs: string): Promise<Record<string, any> | null> {
  const raw = await readIfExists(path.join(chapterAbs, ".folder.json"));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * A month chapter (`.folder.json` with numeric `year` + `month`) holds only day pages
 * (`YYYY-MM-DD`, optionally a `-N` sibling) of that month, plus its own `YYYY-MM` overview.
 * Anything else belongs in a free-form chapter; refuse with a pointer to the reachable ones.
 */
async function assertMonthChapterName(
  root: string,
  chapterRel: string,
  chapterName: string,
  cfg: Record<string, any> | null,
  name: string,
): Promise<void> {
  // Month-ness is metadata (valid numeric year + month 1-12); a chapter named exactly YYYY-MM
  // with no valid pair counts too (the app adopts it, #215), so a first create can't slip by.
  let ym: string | undefined;
  if (cfg && Number.isInteger(cfg.year) && Number.isInteger(cfg.month) && cfg.month >= 1 && cfg.month <= 12) {
    ym = `${String(cfg.year).padStart(4, "0")}-${String(cfg.month).padStart(2, "0")}`;
  } else if (/^\d{4}-(0[1-9]|1[0-2])$/.test(chapterName)) {
    ym = chapterName;
  }
  if (!ym) return;
  if (name === ym) return;
  // Day pages: real day of that month; a same-day duplicate is `-N` with N >= 2 (the app's
  // convention: a second same-day page is `YYYY-MM-DD-2`).
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:-([2-9]|[1-9]\d+))?$/.exec(name);
  if (m && `${m[1]}-${m[2]}` === ym) {
    const dim = new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate();
    if (+m[3] >= 1 && +m[3] <= dim) return;
  }
  const others: string[] = [];
  for (const c of await listChapters(root)) {
    const f = await readFolderConfig(resolvePageRel(root, c.path));
    if (f && Number.isInteger(f.year) && Number.isInteger(f.month)) continue;
    others.push(c.path);
  }
  throw new Error(
    `"${chapterRel}" is a month chapter (${ym}): month chapters hold only day pages ` +
      `(a real ${ym}-DD, or a ${ym}-DD-N sibling with N >= 2) plus the ${ym} overview, not "${name}". ` +
      (others.length
        ? `Create it in a non-month chapter instead: ${others.join(", ")}.`
        : `No non-month chapter exists yet; create a free-form chapter such as Shared/Lists and put it there.`),
  );
}

/** A month chapter's single overview page: folder `YYYY-MM` / a monthly template. */
function isMonthlyOverview(folderName: string, manifest: Manifest): boolean {
  return /^\d{4}-\d{2}$/.test(folderName) || /monthly/i.test(manifest.template ?? "");
}

const WEEKDAY_ABBR = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/**
 * Resolve a per-weekday template override from the chapter's declared
 * `weekdayTemplates` (FORMAT.md §4, e.g. `{ sat: "weekend", sun: "weekend" }`). `name`
 * is only parsed as `YYYY-MM-DD`; any other shape (a slug, a duplicate-suffix sibling
 * name) returns undefined rather than throwing — this is advisory, not a contract on
 * `name`'s format.
 */
function weekdayTemplateFor(
  name: string,
  weekdayTemplates: Record<string, unknown> | undefined,
): string | undefined {
  if (!weekdayTemplates) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(name);
  if (!m) return undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Guard an invalid calendar date (e.g. "2026-02-30") rolling over silently.
  if (d.getMonth() !== Number(m[2]) - 1) return undefined;
  const abbr = WEEKDAY_ABBR[d.getDay()];
  const v = weekdayTemplates[abbr];
  return typeof v === "string" ? v : undefined;
}

/**
 * Find a sibling page in the chapter to clone a template from, if any.
 *
 * Deterministic (siblings sorted by name) and calendar-aware: a month chapter always
 * contains its monthly-overview page (the app self-heals one in), which must never
 * become the template for a new *day* page — overview siblings are only used when
 * nothing else qualifies (a chapter that genuinely holds just the grid).
 */
async function findSiblingTemplate(
  chapterAbs: string,
  chapterRel: string,
  opts: { name: string; template?: string },
): Promise<{ rel: string; manifest: Manifest; templateSvg: string } | null> {
  let siblings;
  try {
    siblings = await fs.readdir(chapterAbs, { withFileTypes: true });
  } catch {
    return null; // chapter folder doesn't exist yet (brand-new chapter)
  }
  let overviewFallback: { rel: string; manifest: Manifest; templateSvg: string } | null = null;
  for (const s of [...siblings].sort((a, b) => a.name.localeCompare(b.name))) {
    if (!s.isDirectory() || s.name.startsWith(".") || s.name === opts.name) continue;
    const sAbs = path.join(chapterAbs, s.name);
    const m = await readIfExists(path.join(sAbs, "manifest.json"));
    const t = await readIfExists(path.join(sAbs, "template.svg"));
    if (!m || !t) continue;
    let manifest: Manifest;
    try {
      manifest = JSON.parse(m) as Manifest;
    } catch {
      continue; // a corrupt sibling manifest shouldn't block page creation
    }
    if (opts.template && manifest.template !== opts.template) continue;
    const candidate = { rel: `${chapterRel}/${s.name}`, manifest, templateSvg: t };
    if (!opts.template && isMonthlyOverview(s.name, manifest)) {
      overviewFallback ??= candidate;
      continue;
    }
    return candidate;
  }
  return overviewFallback;
}

/**
 * Refuse to recreate a day the user explicitly deleted (chapter `.folder.json →
 * deletedDays`), unless the caller opts in via `clearDeleted` — silently resurrecting
 * a tombstoned day is the more surprising default for an unattended caller. When
 * `clearDeleted` is set, splices the entry out of `deletedDays` and rewrites
 * `.folder.json` (mutate-then-rewrite, same pattern as the order-append below).
 */
async function checkNotDeleted(
  chapterAbs: string,
  folderCfg: Record<string, any> | null,
  name: string,
  clearDeleted: boolean | undefined,
): Promise<void> {
  const deletedDays = Array.isArray(folderCfg?.deletedDays) ? (folderCfg!.deletedDays as unknown[]) : [];
  if (!deletedDays.includes(name)) return;
  if (!clearDeleted) {
    throw new Error(
      `"${name}" is tombstoned in this chapter's deletedDays (the user removed it) — ` +
        `pass \`clearDeleted: true\` to recreate it anyway.`,
    );
  }
  await updateFolderConfig(chapterAbs, (folder) => {
    folder.deletedDays = (Array.isArray(folder.deletedDays) ? folder.deletedDays : []).filter(
      (d: unknown) => d !== name,
    );
  });
}

interface LoadedTemplate {
  /** The id the page records — a legacy alias resolves to its current id. */
  id: string;
  /** A new chapter made from this is private by default (`newChapterInkReadable`). */
  isReflection: boolean;
  templateSvg: string;
  stickersSvg: string | null;
  size: [number, number];
  /** Library-relative provenance, reported as `clonedFrom`. */
  from: string;
}

/**
 * The app's code-drawn templates (`TemplateKind.swift`). They have no file in the library, so
 * their drawings are exported into this repo (`tools/export-builtin-templates.sh`;
 * `test/parity.ts` notices when the app's change). `therapy` is the app's legacy alias.
 */
const BUILTIN_TEMPLATES = new Set(["daily", "monthly", "todo", "blank", "reflection"]);
const BUILTIN_ALIASES: Record<string, string> = { therapy: "reflection" };
const BUILTIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "templates", "builtin");

/** Page-layer names the app never treats as templates (`TemplateLibrary.reservedFilenames`). */
const RESERVED_TEMPLATE_FILES = new Set(["stickers.svg", "ai.svg", "ink.svg"]);

/** The app's id for an imported file with no `data-template-id` (`TemplateLibrary.slug`). */
function templateSlug(base: string): string {
  return [...base.toLowerCase()].map((c) => (/[\p{L}\p{N}]/u.test(c) ? c : "-")).join("");
}

/**
 * Resolve a template id the way the app does (`TemplateLibrary.descriptor`): a built-in id
 * always wins; then the catalogue folder `Templates/<id>/`; then any other `.svg` under
 * `Templates/`, by its `data-template-id` or else its file name.
 */
async function loadTemplate(root: string, id: string): Promise<LoadedTemplate | null> {
  const builtin = BUILTIN_ALIASES[id] ?? id;
  if (BUILTIN_TEMPLATES.has(builtin)) {
    const templateSvg = await fs.readFile(path.join(BUILTIN_DIR, `${builtin}.svg`), "utf8");
    return {
      id: builtin,
      isReflection: isReflectionId(builtin),
      templateSvg,
      stickersSvg: null,
      size: parseViewBox(templateSvg) ?? [1024, 1366],
      from: `built-in ${builtin}`,
    };
  }
  if (/[/\\]|^\.\.?$/.test(id)) return null; // an id is a name, never a path out of Templates/
  const dir = path.join(root, "Templates");
  // The disk ignores case, the app's ids don't: use the folder's real name, never the caller's
  // spelling, or the page records an id the app can't find.
  const folders = await fs.readdir(dir).catch(() => [] as string[]);
  const folder =
    folders.find((f) => f === id) ?? folders.find((f) => f.toLowerCase() === id.toLowerCase());
  let file = path.join(dir, folder ?? id, "template.svg");
  let templateSvg = folder ? await readIfExists(file) : null;
  if (templateSvg) {
    id = folder!;
  } else {
    const found = await findImportedTemplate(dir, id);
    if (!found) return null;
    file = found;
    templateSvg = await readIfExists(file);
    if (!templateSvg) return null;
  }
  return {
    id,
    isReflection: [id, parseTemplateMeta(templateSvg).id].some(isReflectionId),
    templateSvg,
    stickersSvg: await readIfExists(path.join(path.dirname(file), "stickers.svg")),
    size: parseViewBox(templateSvg) ?? [1024, 1366],
    from: path.basename(file) === "template.svg"
      ? path.relative(root, path.dirname(file))
      : path.relative(root, file),
  };
}

/** The `.svg` under `Templates/` (any depth, hidden files skipped) that the app knows as `id`. */
async function findImportedTemplate(dir: string, id: string): Promise<string | null> {
  const entries = await fs.readdir(dir, { recursive: true }).catch(() => [] as string[]);
  for (const rel of entries.sort()) {
    const base = path.basename(rel);
    if (!/\.svg$/i.test(base) || RESERVED_TEMPLATE_FILES.has(base.toLowerCase())) continue;
    if (rel.split(path.sep).some((s) => s.startsWith("."))) continue;
    const file = path.join(dir, rel);
    const head = await readHead(file);
    const own = head ? parseTemplateMeta(head).id : undefined;
    if ((own ?? templateSlug(base.replace(/\.svg$/i, ""))) === id) return file;
  }
  return null;
}

/** The app's ink-read default for a chapter it creates (`FolderNode.typeDefaultInkReadable`). */
function newChapterInkReadable(chapterRel: string, isReflection: boolean): boolean {
  return chapterRel.startsWith("Shared/") && !isReflection;
}

/** Case-insensitive, so an odd spelling errs private. */
function isReflectionId(id: string | undefined): boolean {
  return /^reflection(-|$)/i.test(id ?? "");
}

/** List catalogue template ids (folders under `Templates/` with a template.svg). */
async function listCatalogueTemplates(root: string): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(path.join(root, "Templates"), { withFileTypes: true });
  } catch {
    return [];
  }
  const ids: string[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    if (await fs.stat(path.join(root, "Templates", e.name, "template.svg")).then((st) => st.isFile(), () => false)) {
      ids.push(e.name);
    }
  }
  return ids.sort();
}

/**
 * Catalogue entries (`Templates/<id>/`) with their `category` + `purpose`. Purpose/category
 * come from the template.svg root attributes, falling back to `Templates/templates.json`;
 * anything absent is omitted. Never throws on a garbled index.
 */
export async function listCatalogue(root: string): Promise<(TemplateMeta & { id: string })[]> {
  const index = await readCatalogueIndex(root);
  const out: (TemplateMeta & { id: string })[] = [];
  for (const id of await listCatalogueTemplates(root)) {
    let own: TemplateMeta = {};
    try {
      const head = await readHead(path.join(root, "Templates", id, "template.svg"));
      if (head) own = parseTemplateMeta(head);
    } catch {
      /* unreadable template: list it bare */
    }
    out.push({ ...mergeMeta(index.get(id), own), id }); // the folder id always wins
  }
  return out;
}

/**
 * First 8 KB of a file (enough for the root tag). null if absent or iCloud-dataless
 * (allocated 0 blocks) — reading that would block on a download.
 */
async function readHead(file: string): Promise<string | null> {
  let fh;
  try {
    fh = await fs.open(file, "r");
    const st = await fh.stat();
    if (st.size > 0 && st.blocks === 0) return null;
    const buf = Buffer.alloc(Math.min(8192, st.size));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function readCatalogueIndex(root: string): Promise<Map<string, TemplateMeta>> {
  const m = new Map<string, TemplateMeta>();
  try {
    const raw = await readIfExists(path.join(root, "Templates", "templates.json"));
    const list = raw ? (JSON.parse(raw) as any)?.templates : null;
    if (Array.isArray(list)) {
      for (const t of list) {
        if (!t || typeof t.id !== "string") continue;
        const e: TemplateMeta = {};
        if (typeof t.name === "string" && t.name) e.name = t.name;
        if (typeof t.category === "string" && t.category) e.category = t.category;
        if (typeof t.purpose === "string" && t.purpose.trim()) e.purpose = t.purpose.trim();
        m.set(t.id, e);
      }
    }
  } catch {
    /* garbled index: ignore */
  }
  return m;
}

/** svg attributes win; index fills any gaps. */
function mergeMeta(index: TemplateMeta | undefined, svg: TemplateMeta): TemplateMeta {
  return { ...(index ?? {}), ...svg };
}

/**
 * A page's template meta. `id` is the page's actual template id (manifest), never the
 * svg's data-template-id; the page's own template.svg wins, the catalogue index fills gaps.
 * Never throws.
 */
async function pageTemplateMeta(root: string, templateSvg: string | null, templateId?: string): Promise<TemplateMeta> {
  try {
    const own = templateSvg ? parseTemplateMeta(templateSvg) : {};
    const id = templateId && !/[/\\]|^\.\.?$/.test(templateId) ? templateId : undefined;
    const fromIndex = id ? (await readCatalogueIndex(root)).get(id) : undefined;
    const out = mergeMeta(fromIndex, own);
    if (id) out.id = id;
    else delete out.id;
    return out;
  } catch {
    return {};
  }
}

async function optionalMeta(p: Promise<TemplateMeta>): Promise<{ templateMeta?: TemplateMeta }> {
  const m = await p;
  return Object.keys(m).length ? { templateMeta: m } : {};
}

/** The library root's `seed.version` (the catalogue version), trimmed; null if absent/empty. */
async function readSeedVersion(root: string): Promise<string | null> {
  const raw = await readIfExists(path.join(root, "seed.version")).catch(() => null);
  const v = raw?.trim();
  return v ? v : null;
}

/**
 * The library-wide `settings.json → defaultTemplate`, or undefined when the file is
 * missing, garbled, or the key isn't a non-empty string — advisory, never fatal.
 */
async function readSettingsDefaultTemplate(root: string): Promise<string | undefined> {
  try {
    const raw = await readIfExists(path.join(root, "settings.json"));
    if (!raw) return undefined;
    const v = (JSON.parse(raw) as any)?.defaultTemplate;
    // A catalogue id is one folder name — never let a settings value walk out of Templates/.
    return typeof v === "string" && v.trim() && !/[/\\]|^\.\.?$/.test(v.trim()) ? v.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** How long a folder must have sat unchanged before this server treats it as abandoned. */
const ADOPT_QUIET_MS = 5 * 60_000;

/**
 * Whether nothing in `dir` (two levels) has changed on this Mac for `quietMs`, and nothing is
 * still an iCloud placeholder. `ctime` is when a file landed here; iCloud keeps the other
 * device's `mtime`.
 */
async function isQuiet(dir: string, quietMs: number, depth = 1): Promise<boolean> {
  if (quietMs <= 0) return true;
  const cutoff = Date.now() - quietMs;
  try {
    if ((await fs.stat(dir)).ctimeMs > cutoff) return false;
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") && e.name.endsWith(".icloud")) return false;
      const p = path.join(dir, e.name);
      if ((await fs.lstat(p)).ctimeMs > cutoff) return false;
      if (e.isDirectory() && depth > 0 && !(await isQuiet(p, quietMs, depth - 1))) return false;
    }
    return true;
  } catch (e: any) {
    if (e?.code === "ENOENT") return false; // something moved while we looked: not quiet
    throw e;
  }
}

/**
 * Create a new shared page, writing manifest + layers + media/ and appending the
 * new folder to the chapter's .folder.json order. Template resolution: an explicit
 * `template` arg wins; else the chapter's declared `.folder.json → weekdayTemplates`
 * (a weekend-specific choice for a page named `YYYY-MM-DD`); else the chapter's
 * declared `.folder.json → defaultTemplate`; with a template id in hand, a matching
 * **sibling page** is cloned (keeps a chapter consistent), else the id is instantiated
 * from the top-level **`Templates/` catalogue**. With no id at all, any non-overview
 * sibling is cloned; with no such sibling, the library-wide `settings.json →
 * defaultTemplate` is instantiated from the catalogue (the app's own fallback). The new
 * manifest carries `templateVersion` = the root `seed.version` when there is one. A page named in the chapter's `.folder.json → deletedDays`
 * tombstone list is refused unless `clearDeleted` is set.
 */
export async function createPage(
  root: string,
  opts: {
    chapter: string;
    name: string;
    title?: string;
    template?: string;
    clearDeleted?: boolean;
  },
  deps: { quietMs?: number } = {},
): Promise<CreateResult> {
  const quietMs = deps.quietMs ?? ADOPT_QUIET_MS;
  if (/[/\\]/.test(opts.name) || opts.name.trim() === "") {
    throw new Error(
      `Page name "${opts.name}" must be a single non-empty folder name (no slashes).`,
    );
  }
  const chapterRel = requireChapterRel(root, opts.chapter);
  const chapterName = chapterRel.slice(chapterRel.indexOf("/") + 1);
  const chapterAbs = resolvePageRel(root, chapterRel);
  const newRel = `${chapterRel}/${opts.name}`;
  const newAbs = resolvePageRel(root, newRel); // also validates name has no traversal

  // A destination that is already a page is never clobbered. A folder that exists but holds
  // NO manifest is not a page: it is debris from a create that was interrupted before it
  // wrote one (the app builds a page folder-first, manifest last). Refusing that — the old
  // behaviour — left the day permanently unreachable, readable by nobody and creatable by
  // nobody. Adopt it instead and write the page into it in place; whatever is already in its
  // `media/` is left alone.
  let adopting = false;
  const destStat = await fs.stat(newAbs).catch((e: any) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
  if (destStat) {
    const { local, cloudOnly } = await hasManifest(newAbs);
    if (!destStat.isDirectory() || local || cloudOnly) {
      throw new Error(`Page folder "${newRel}" already exists.`);
    }
    if (!(await isQuiet(newAbs, quietMs))) {
      throw new Error(
        `"${newRel}" has no manifest.json and changed in the last few minutes or is still ` +
          `downloading, so it may still be syncing from another device. Nothing was written. Try again later.`,
      );
    }
    adopting = true;
  }

  // Unreadable is not absent: without this file neither the deleted days nor the chapter's
  // settings are known, so refuse before creating anything. Likewise a chapter folder that
  // just appeared without one is probably still arriving, and must not be given a new one.
  // A garbled one hides the deleted days just as well, so it refuses too.
  const configFile = path.join(chapterAbs, ".folder.json");
  const configText = await readOrAbsent(configFile);
  if (configText !== null) parseConfig(configFile, configText);
  const hadConfig = configText !== null;
  const configMayBeArriving =
    !hadConfig && (await isDir(chapterAbs)) && !(await isQuiet(chapterAbs, quietMs));

  // The chapter's declared default template (FORMAT.md §4) fills in when the caller
  // doesn't pass one — a calendar chapter's day pages come out right by default.
  const folderCfg = await readFolderConfig(chapterAbs);
  await assertMonthChapterName(root, chapterRel, chapterName, folderCfg, opts.name);
  await checkNotDeleted(chapterAbs, folderCfg, opts.name, opts.clearDeleted);
  const weekdayTemplates =
    folderCfg?.weekdayTemplates && typeof folderCfg.weekdayTemplates === "object"
      ? (folderCfg.weekdayTemplates as Record<string, unknown>)
      : undefined;
  const effTemplate =
    opts.template ??
    weekdayTemplateFor(opts.name, weekdayTemplates) ??
    (typeof folderCfg?.defaultTemplate === "string" ? folderCfg.defaultTemplate : undefined);

  // Prefer a sibling; fall back to the Templates/ catalogue.
  const sibling = await findSiblingTemplate(chapterAbs, chapterRel, {
    name: opts.name,
    template: effTemplate,
  });
  // No usable sibling and nothing named: the app falls through to the library-wide
  // `settings.json → defaultTemplate` (#62), so do the same before erroring (or before
  // handing a day page the month-overview grid). Never overrides a real sibling.
  let settingsCat: Awaited<ReturnType<typeof loadTemplate>> = null;
  let settingsTemplate: string | undefined;
  if (!effTemplate && (!sibling || isMonthlyOverview(path.basename(sibling.rel), sibling.manifest))) {
    settingsTemplate = await readSettingsDefaultTemplate(root);
    if (settingsTemplate) settingsCat = await loadTemplate(root, settingsTemplate);
  }
  let source: PageSource;
  if (settingsCat) {
    const { id, from, ...layers } = settingsCat;
    source = { ...layers, templateName: id, clonedFrom: from };
  } else if (sibling) {
    source = {
      isReflection: isReflectionId(sibling.manifest.template),
      templateSvg: sibling.templateSvg,
      stickersSvg: null,
      size: pageSize(sibling.manifest, sibling.templateSvg),
      templateName: sibling.manifest.template ?? effTemplate ?? "daily",
      clonedFrom: sibling.rel,
    };
  } else {
    const cat = effTemplate ? await loadTemplate(root, effTemplate) : null;
    if (!cat) {
      const ids = (await listCatalogue(root)).map((t) => (t.purpose ? `${t.id} (${t.purpose})` : t.id));
      const why = effTemplate
        ? `no catalogue template "${effTemplate}" exists under Templates/`
        : settingsTemplate
          ? `settings.json's defaultTemplate "${settingsTemplate}" is not a Templates/ catalogue ` +
            "id — pass `template` with a catalogue id"
          : "pass `template` with a catalogue id to start from the Templates/ catalogue";
      throw new Error(
        `No sibling page in "${chapterRel}" to clone from, and ${why}. ` +
          `Available templates: ${ids.join(", ") || "(none)"}.`,
      );
    }
    const { id, from, ...layers } = cat;
    source = { ...layers, templateName: id, clonedFrom: from };
  }

  const { size, templateName } = source;
  const ts = nowIso();
  // The app treats a missing/different `templateVersion` as a stale template and
  // restamps the page (FORMAT.md §3, #62 / onionskin#243) — stamp the current catalogue's.
  const templateVersion = await readSeedVersion(root);
  const stageName = `.create-${sanitizeName(opts.name)}-${process.pid}-${tmpCounter++}`;
  const stageAbs = path.join(chapterAbs, stageName);
  let staged = false;

  // A fresh page is built in a hidden sibling and renamed into place, so an interruption
  // here can never mint the very stub this function now has to repair. An adopted stub is
  // written in place — it is already on disk, and a rename can't land on top of it.
  const buildAbs = adopting ? newAbs : stageAbs;
  // A folder with no manifest isn't necessarily debris: iCloud can deliver another device's
  // ink.svg before its manifest.json. Like the app (`PageFactory.writeLayers`), completing one
  // fills in only what is missing — here, or as a cloud-only `.icloud` stub — so handwriting is
  // never replaced by an empty layer.
  const present = async (name: string): Promise<boolean> =>
    adopting && ((await isFile(path.join(newAbs, name))) || (await isFile(path.join(newAbs, `.${name}.icloud`))));
  const writeIfAbsent = async (name: string, content: string): Promise<void> => {
    if (!(await present(name))) await atomicWrite(path.join(buildAbs, name), content);
  };
  const chapterIsNew = !(await isDir(chapterAbs));
  try {
    await fs.mkdir(chapterAbs, { recursive: true });
    await fs.mkdir(path.join(buildAbs, "media"), { recursive: true });
    staged = !adopting;
    // An ai.svg that arrived ahead of the manifest is content: declare it ready so it shows.
    const aiStatus: AiStatus = (await present("ai.svg")) ? "ready" : "empty";
    await writeIfAbsent("template.svg", source.templateSvg);
    await writeIfAbsent("ai.svg", emptySvg(size));
    await writeIfAbsent("stickers.svg", source.stickersSvg ?? emptySvg(size));
    await writeIfAbsent("ink.svg", emptySvg(size));

    const manifest: Manifest = {
      title: opts.title ?? opts.name,
      template: templateName,
      ...(templateVersion ? { templateVersion } : {}),
      created: ts,
      modified: ts,
      size,
      layers: {
        template: { file: "template.svg", z: 0 },
        ai: { file: "ai.svg", z: 1, status: aiStatus, updated: ts },
        stickers: { file: "stickers.svg", z: 2 },
        ink: { file: "ink.svg", z: 3 },
      },
    };
    // Last, so the folder becomes a page only once everything it needs is beside it.
    await atomicWrite(
      path.join(buildAbs, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    if (!adopting) {
      await fs.rename(stageAbs, newAbs);
      staged = false;
    }
  } catch (e) {
    if (staged) {
      await fs.rm(stageAbs, { recursive: true, force: true }).catch(() => {});
    }
    throw e;
  }

  // Register the page in the chapter's `.folder.json`. The page already exists at this
  // point, so a corrupt .folder.json downgrades to a warning — not an error for a created
  // page. Merge into an existing config; never clobber keys we don't own.
  const warnings: string[] = [];
  try {
    if (configMayBeArriving) {
      throw new Error("the chapter folder is new and its settings may still be syncing");
    }
    await updateFolderConfig(chapterAbs, (folder) => {
    const existing = Object.keys(folder).length > 0;
    // A chapter named like a calendar month (`YYYY-MM`) IS a month chapter only if its
    // config carries `year` + `month` — month-ness is metadata, never the folder name
    // (app FORMAT.md §4, onionskin#215 / #43). When this server mints such a chapter
    // (create-on-write reaching next month before the app has), stamp the pair. Leave
    // `title` alone: a non-empty title blocks the app from filling "August 2026".
    const monthMatch = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(chapterName);
    if (monthMatch) {
      if (typeof folder.year !== "number") folder.year = Number(monthMatch[1]);
      if (typeof folder.month !== "number") folder.month = Number(monthMatch[2]);
    } else if (!existing) {
      folder.title = chapterName;
      // Declare the ink-read permission on a chapter this call creates, as the app does; without
      // the key its ink is private (FORMAT.md §4). Never on a chapter that was already there,
      // and never on a month: the app fills that in from the month before, and a value here
      // would override a calendar the user made private.
      if (chapterIsNew) folder.permissions = { inkReadable: newChapterInkReadable(chapterRel, source.isReflection) };
    }
    folder.order = Array.isArray(folder.order) ? folder.order : [];
    if (!folder.order.includes(opts.name)) {
      // Insert chronologically among dated siblings rather than appending: a calendar
      // chapter reads oldest-first, and a back-filled earlier day must not land after
      // later ones. Non-date names keep their positions; a page with no date, or a
      // chapter with no dated sibling yet, appends.
      const dateOf = (n: string) => (/^\d{4}-\d{2}-\d{2}$/.test(n) ? n : null);
      const mine = dateOf(opts.name);
      let at = folder.order.length;
      if (mine !== null) {
        const firstLater = folder.order.findIndex((n: string) => {
          const d = dateOf(n);
          return d !== null && d > mine;
        });
        if (firstLater !== -1) at = firstLater;
      }
      folder.order.splice(at, 0, opts.name);
    }
    });
  } catch (e: any) {
    warnings.push(
      `Page created, but the chapter's .folder.json could not be updated ` +
        `(${e.message}) — the page may not appear in the chapter's declared order.`,
    );
  }

  return {
    page: newRel,
    template: templateName,
    ...(await optionalMeta(pageTemplateMeta(root, source.templateSvg, templateName))),
    size,
    clonedFrom: source.clonedFrom,
    ...(adopting ? { completed: true } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}
