/**
 * `render_page` (#58): a page as a picture, so a model can read the handwriting or check the
 * underlay it just wrote. The drawing is done by the app repo's own rasterizer (`rmexport`,
 * tools/Shared/CGCompositor.swift), compiled once by `npm run build:renderer` into `.renderer/`.
 *
 * The renderer never sees the library. Each call copies the page's requested layers and the
 * images they reference into a temp folder, renders that copy, and deletes it.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { XMLValidator } from "fast-xml-parser";
import { assertInkReadable, readLayerForMerge, type ICloudOps } from "./page.js";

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
      const why = err.killed ? `timed out after ${RENDER_TIMEOUT_MS / 1000}s` : stderr.trim() || err.message;
      reject(new Error(`render_page: ${path.basename(file)} failed: ${why}`));
    });
  });
}

/** Copy the images `svg` references from the page folder; returns the ones it couldn't. */
async function copyImages(pageAbs: string, dest: string, svg: string): Promise<string[]> {
  const missing: string[] = [];
  const pageReal = await fs.realpath(pageAbs);
  const hrefs = new Set(
    [...svg.matchAll(/<image\b[^>]*?\s(?:xlink:)?href\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]),
  );
  for (const href of hrefs) {
    if (href.startsWith("data:")) {
      missing.push("an inline data: image (the renderer skips these)");
      continue;
    }
    try {
      // Only files inside this page: a reference that climbs out is never followed.
      const real = await fs.realpath(path.join(pageAbs, href));
      const to = path.join(dest, href);
      if (!real.startsWith(pageReal + path.sep) || !to.startsWith(dest + path.sep)) throw new Error();
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.copyFile(real, to);
    } catch {
      missing.push(href);
    }
  }
  return missing;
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
    for (const layer of wanted) {
      const name = `${layer}.svg`;
      const svg = await readLayerForMerge(path.join(abs, name), { waitMs: 10_000, ...deps.icloud }).catch(() => {
        throw new Error(`render_page: ${name} can't be read right now; iCloud may still be downloading it. Try again shortly.`);
      });
      if (svg === null) continue;
      // The renderer skips a layer it can't parse without saying so.
      if (XMLValidator.validate(svg) !== true) {
        warnings.push(`${name} is not valid SVG, so it is not in the picture.`);
        continue;
      }
      for (const href of await copyImages(abs, copy, svg)) {
        warnings.push(`${name}: image not drawn: ${href}`);
      }
      await fs.writeFile(path.join(copy, name), svg);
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
