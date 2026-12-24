/**
 * `render_page` (#58): a page as a picture, so a model can read the handwriting or check the
 * underlay it just wrote. The drawing is done by the app repo's own rasterizer (`rmexport`,
 * tools/Shared/CGCompositor.swift), compiled once by `npm run build:renderer` into `.renderer/`.
 *
 * The renderer is never pointed at the library. Each call copies the page's requested layers and
 * the page's own images into a temp folder, with every link in them rewritten to name those
 * copies (`relinkImages`), renders that, and deletes it.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { XMLValidator } from "fast-xml-parser";
import type { ICloudOps } from "./icloud.js";
import { assertInkReadable, readLayerForMerge } from "./page.js";

/** Bottom to top, the order the app composites them. */
export const PAGE_LAYERS = ["template", "ai", "stickers", "ink"] as const;
export type PageLayer = (typeof PAGE_LAYERS)[number];

export const DEFAULT_MAX_EDGE = 1568;
export const MAX_EDGE_LIMIT = 2048;
/** Claude Desktop refuses a tool result over 1 MB, and base64 adds a third. */
const MAX_IMAGE_BYTES = 700_000;
const RENDER_TIMEOUT_MS = 30_000;
const DEFAULT_RENDERER_DIR = fileURLToPath(new URL("../.renderer", import.meta.url));

export interface RenderOptions {
  layers?: PageLayer[];
  /** Longest side of the image, in pixels. */
  maxEdge?: number;
}

export interface RenderDeps {
  /** Folder holding the `rmexport` binary and its fonts. */
  rendererDir?: string;
  icloud?: ICloudOps;
}

export interface RenderResult {
  page: string;
  width: number;
  height: number;
  /** Layers drawn, bottom to top. */
  layers: PageLayer[];
  /** What the picture is missing or can't show faithfully. */
  warnings: string[];
  mimeType: "image/png" | "image/jpeg";
  image: Buffer;
}

function run(file: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, timeout: RENDER_TIMEOUT_MS }, (err, _stdout, stderr) => {
      if (!err) return resolve();
      const why = err.killed && !err.code ? `timed out after ${RENDER_TIMEOUT_MS / 1000}s` : stderr.trim() || err.message;
      reject(new Error(`render_page: ${path.basename(file)} failed: ${why}`));
    });
  });
}

const ATTR = /(\s+)([^\s=<>"'/]+)(\s*=\s*)("[^"<]*"|'[^'<]*')/g;
/** Every token a layer may be made of. Anything else (a DOCTYPE and its entities, CDATA) is refused. */
const TOKEN = new RegExp(
  [
    "[^<]+",
    "<!--[\\s\\S]*?-->",
    "<\\?[\\s\\S]*?\\?>",
    "</[^\\s<>\"'/]+\\s*>",
    `(?<open><[^\\s<>"'/!?]+)(?<attrs>(?:${ATTR.source.replace(/\((?!\?)/g, "(?:")})*)(?<close>\\s*/?>)`,
  ].join("|"),
  "y",
);

/** The text an XML parser would see for an attribute value (no DOCTYPE, so no custom entities). */
function decodeXml(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    if (name) return named[name] ?? all;
    const code = parseInt(hex ?? dec, hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/**
 * Rewrite a layer so every link in it names one of our own copies or nothing. The renderer opens
 * whatever a link names, `..` included, so an unchecked one could draw a photo from a chapter
 * that is closed to AI. `place` returns the copy's name, or "" to drop the link.
 *
 * Reads the whole layer token by token instead of searching for `href=`, which a quote or `>` in
 * another attribute could hide. Returns null for a layer it can't account for completely.
 */
async function relinkImages(svg: string, place: (href: string) => Promise<string>): Promise<string | null> {
  let out = "";
  TOKEN.lastIndex = 0;
  for (let at = 0; at < svg.length; at = TOKEN.lastIndex) {
    const m = TOKEN.exec(svg);
    if (!m) return null;
    // Comments and the XML declaration (which could name another encoding) aren't passed on.
    if (m[0].startsWith("<!--") || m[0].startsWith("<?")) continue;
    if (!m.groups?.open) {
      out += m[0];
      continue;
    }
    out += m.groups.open;
    for (const [, space, name, eq, quoted] of m.groups.attrs.matchAll(ATTR)) {
      const isLink = /(^|:)href$/i.test(name);
      out += space + name + eq + (isLink ? `"${await place(decodeXml(quoted.slice(1, -1)))}"` : quoted);
    }
    out += m.groups.close;
  }
  return out;
}

async function readImage(file: string): Promise<Buffer> {
  return fs.readFile(file).catch(() => {
    throw new Error("render_page: the renderer finished without producing an image.");
  });
}

export async function renderPage(
  root: string,
  rel: string,
  opts: RenderOptions = {},
  deps: RenderDeps = {},
): Promise<RenderResult> {
  // Same gate as read_ink, whichever layers are asked for (#58).
  const { abs, manifest } = await assertInkReadable(root, rel, "render_page");
  const rendererDir = deps.rendererDir ?? DEFAULT_RENDERER_DIR;
  const binary = path.join(rendererDir, "rmexport");
  await fs.access(binary, fs.constants.X_OK).catch(() => {
    throw new Error(
      "render_page: the page renderer isn't built on this Mac. Run `npm run build:renderer` " +
        "in the onion_planner_mcp folder (needs Xcode and the onionskin repo beside it).",
    );
  });

  // The app hides the underlay until it is ready; asking for `ai` by name shows it regardless.
  const wanted = opts.layers
    ? PAGE_LAYERS.filter((l) => opts.layers!.includes(l))
    : PAGE_LAYERS.filter((l) => l !== "ai" || manifest.layers?.ai?.status === "ready");
  if (wanted.length === 0) throw new Error("render_page: name at least one layer to draw.");

  const work = await fs.mkdtemp(path.join(os.tmpdir(), "onionskin-render-"));
  try {
    const copy = path.join(work, "page");
    await fs.mkdir(copy);
    const warnings: string[] = [];
    const drawn: PageLayer[] = [];
    const pageReal = await fs.realpath(abs);
    let images = 0;
    for (const layer of wanted) {
      const name = `${layer}.svg`;
      const svg = await readLayerForMerge(path.join(abs, name), { waitMs: 10_000, ...deps.icloud }).catch(() => {
        throw new Error(`render_page: ${name} can't be read right now; iCloud may still be downloading it. Try again shortly.`);
      });
      if (svg === null) continue;
      const placed = new Map<string, string>();
      const place = async (href: string): Promise<string> => {
        const known = placed.get(href);
        if (known !== undefined) return known;
        const copied = `image-${++images}`;
        let as = "";
        try {
          if (href.startsWith("data:")) throw new Error("the renderer skips inline images");
          const real = await fs.realpath(path.join(abs, href));
          if (!real.startsWith(pageReal + path.sep)) throw new Error("outside this page");
          await fs.copyFile(real, path.join(copy, copied));
          as = copied;
        } catch {
          warnings.push(`${name}: image not drawn: ${href.slice(0, 120)}`);
        }
        placed.set(href, as);
        return as;
      };
      // The renderer skips a layer it can't parse without saying so.
      const safe = XMLValidator.validate(svg) === true ? await relinkImages(svg, place) : null;
      if (safe === null) {
        warnings.push(`${name} is not valid SVG, so it is not in the picture.`);
        continue;
      }
      await fs.writeFile(path.join(copy, name), safe);
      drawn.push(layer);
    }
    await fs.writeFile(
      path.join(copy, "manifest.json"),
      JSON.stringify({
        ...manifest,
        layers: { ...manifest.layers, ai: { file: "ai.svg", z: 1, ...manifest.layers?.ai, status: "ready" } },
      }),
    );

    const [w, h] = Array.isArray(manifest.size) ? manifest.size : [1024, 1366];
    const maxEdge = Math.min(opts.maxEdge ?? DEFAULT_MAX_EDGE, MAX_EDGE_LIMIT);
    const scale = maxEdge / Math.max(w, h);
    const png = path.join(work, "page.png");
    // cwd is how rmexport finds its fonts.
    await run(binary, ["png", "--library", work, "--page", "page", "--out", png, "--scale", String(scale)], rendererDir);
    let image = await readImage(png);
    const { width, height } = { width: image.readUInt32BE(16), height: image.readUInt32BE(20) };
    let mimeType: RenderResult["mimeType"] = "image/png";
    for (const quality of ["85", "65", "45"]) {
      if (image.length <= MAX_IMAGE_BYTES) break;
      const jpg = path.join(work, `page-${quality}.jpg`);
      await run("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", quality, png, "--out", jpg], work);
      image = await readImage(jpg);
      mimeType = "image/jpeg";
    }
    if (image.length > MAX_IMAGE_BYTES) {
      throw new Error("render_page: the picture is too large to return. Ask for a smaller `maxEdge`.");
    }
    return { page: rel, width, height, layers: drawn, warnings, mimeType, image };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
