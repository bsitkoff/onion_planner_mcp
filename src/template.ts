import { XMLParser } from "fast-xml-parser";
import { hexToHsl } from "./color.js";

/**
 * Who fills a region — the ownership/behavior axis, orthogonal to its geometry (a
 * ruled region may be the user's or the AI's). `ink` = the user's handwriting surface
 * (AI does light scaffolding only); `ai` = the AI owns it; `shared` = the AI seeds it
 * and the user augments by hand on top (read the ink first, place around it). Set by
 * the template's `data-fill`, else derived (see `deriveFill`).
 */
export type RegionFill = "ink" | "ai" | "shared";

/** Geometry of one addressable region, in absolute page coordinates. */
export interface Region {
  /** SVG element id, e.g. "region-schedule". */
  id: string;
  /** Logical name from data-region, e.g. "schedule" — the key callers use. */
  name: string;
  /** Who fills this region (data-fill, else derived) — the behavior axis. */
  fill: RegionFill;
  /**
   * The designer's free-text intent for this region (`data-intent`), e.g. "this
   * week's dinners, one row per day" — what the block is imagined for. Advisory: the
   * filler reads it for context but is free to repurpose. null if the template set none.
   */
  intent: string | null;
  /** Absolute top-left of the region group (from its transform). */
  x: number;
  y: number;
  /** Box size from the region's child <rect>, if present. */
  width: number | null;
  height: number | null;
  /** data-rows / data-cols hints, if present. */
  rows: number | null;
  cols: number | null;
  /**
   * Schedule/agenda grid timing from `data-start-hour` / `data-rows-per-hour` — the
   * hour at ruled row 0 and how many rows make up an hour. The template self-describes
   * these so a caller needn't supply `startHour` to place by clock time (a per-call
   * `startHour`/`rowsPerHour` still overrides). null when the region omits them.
   */
  startHour: number | null;
  rowsPerHour: number | null;
  /**
   * The `data-list` bucket for a list column (e.g. "today" / "this-week" / "later" on
   * the to-do template) — advisory routing context, like `intent`. null if absent.
   */
  list: string | null;
  /**
   * Absolute y of each horizontal ruled line (group y + line y1), ascending.
   * These are the writable "rows" — schedule hour lines, notes rules, etc.
   */
  ruledLines: number[];
  /** Absolute x of each vertical ruled line (for grid templates like month). */
  colLines: number[];
  /**
   * The template's printed dashed label slot for this region (a `<rect
   * data-region="label-<name>">` nested in the region's own <g>), region-local coords
   * (same convention as width/height — an offset within the group, not absolute).
   * null when the template prints no slot — callers fall back to the default margin
   * placement for the region-title banner.
   */
  labelSlot: { x: number; y: number; width: number; height: number } | null;
  /**
   * The template's printed dashed *illustration* rect nested in this region's own <g>
   * (a rounded `stroke-dasharray` placeholder carrying no `data-region`) — the intended
   * drop-zone for AI banner art (e.g. the header's right-side banner box). Region-local
   * coords, same convention as `labelSlot`. null when the region prints no art
   * placeholder. When present, image sizing / placement / floors target this slot
   * instead of the full region box; text placement still uses the full box. See #45.
   */
  artSlot: { x: number; y: number; width: number; height: number } | null;
  /**
   * The `data-region` name the template gives its art slot (e.g. `"art-header"`, app
   * catalogue ≥ `14-art-header-region`), or null when the slot was detected from an
   * untagged dashed rect (pages created from the older catalogue) or there is none.
   * The slot is addressed through its parent region either way — it is not a region.
   */
  artSlotName: string | null;
  /**
   * Region-local x where the horizontal ruled lines start — the printed hour-label
   * gutter on the cozy/colorful schedule + agenda templates (34), 0 on the minimal
   * ones. Blocks and text inset to at least this x so they never overdraw the printed
   * hour numbers (#44). null when the region has no horizontal rules.
   */
  gutterX: number | null;
  /**
   * Text the template itself already prints inside this region's `<g>` (a section
   * label like "Schedule", chrome like "TODAY"/"DATE", a weekday header, hour-line
   * numbers) — in document order. Empty when the template prints nothing here. Lets
   * a caller check `printedText` before writing a line so it doesn't double-write
   * content the template already draws (e.g. the date under a template that already
   * prints "TODAY"), instead of relying on memorized per-template knowledge.
   */
  printedText: string[];
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  isArray: (name) => ["g", "line", "rect", "text", "path"].includes(name),
});

function num(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseTranslate(transform: unknown): { x: number; y: number } {
  if (typeof transform !== "string") return { x: 0, y: 0 };
  const m = transform.match(/translate\(\s*(-?[\d.]+)\s*[, ]\s*(-?[\d.]+)\s*\)/);
  if (!m) return { x: 0, y: 0 };
  return { x: Number(m[1]), y: Number(m[2]) };
}

/** What a template already provides — so the AI can match its level (see AUTHORING). */
export interface TemplateInfo {
  /**
   * True if the template already decorates itself (its own colour-filled banners
   * or a starter sticker layer). On a styled template the AI should fill *quietly*
   * into the existing slots; only a bare/minimal template (false) invites full
   * decoration. Derived from banners/stickers, NOT labels: every shipped template
   * prints at least a microcap ("TODAY"), so `hasLabels` can't discriminate — in
   * the shipped catalogue the minimal set has zero filled rects and no stickers,
   * cozy/colorful always have one or both.
   */
  styled: boolean;
  /** The template prints its own section labels (any `<text>` in template.svg). */
  hasLabels: boolean;
  /** The template draws its own filled banners/decoration (a non-"none" filled rect). */
  hasBanners: boolean;
  /** The page ships a non-empty stickers layer. */
  stickersPresent: boolean;
  /**
   * Non-neutral colours the template itself uses (hex, most-saturated first) — the
   * palette to MATCH when filling a styled template, instead of defaulting to the
   * chapter's own ink palette.
   */
  palette: string[];
  /**
   * The page's paper/background colour — generate soft-edged art on this to place it
   * opaque with no knockout/halo (see docs/AUTHORING.md). Drawn from the template's
   * own full-bleed background `<rect>` when it has one; otherwise `PAPER_COLOR`, the
   * app's shared canvas colour (as of the 2026-06 redesign catalogue, no shipped
   * template draws its own — this is always `PAPER_COLOR` today, forward-compatible
   * with a future template that does).
   */
  paperColor: string;
}

/** Expand #abc → #aabbcc, lowercased; null if not a hex colour. */
function normalizeHex(s: string): string | null {
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(s.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return "#" + h.toLowerCase();
}

/** A near-grey, near-white, or near-black colour — template chrome, not an accent. */
function isNeutral(hex: string): boolean {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max - min < 28 || min > 225 || max < 30;
}

/** The start tags the app's parser draws (SVGParser.swift); quoted values may hold a `>`. */
const DRAWN_TAG =
  /<(?:svg|g|rect|line|path|image|circle|ellipse|polyline|polygon|text)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/g;

/**
 * The template's colours that the app counts when it asks "does this template have a colour of
 * its own?" for `match`/`complement` (#73). Follows `TemplatePalette.dominantHue` in the app's
 * UnderlayTheme.swift: `fill`/`stroke` on drawn elements only (not comments, `<defs>` or
 * `<pattern>`), and mid-toned only, so a template with just pale pastels has none.
 * `TemplateInfo.palette` is wider on purpose: it lists pastels too, as colours to work with.
 */
export function templateAccents(templateSvg: string): string[] {
  const drawn = templateSvg
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/, "") // the root's own colours aren't drawn
    .replace(/<(defs|pattern)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>)/g, "");
  const accents = new Set<string>();
  for (const [tag] of drawn.matchAll(DRAWN_TAG)) {
    for (const m of tag.matchAll(/\s(?:fill|stroke)\s*=\s*(["'])(#[0-9a-fA-F]+)\s*\1/g)) {
      // The app also reads 4- and 8-digit colours; the alpha digits don't change the hue.
      const digits = m[2].length - 1;
      const hex = normalizeHex(digits === 4 ? m[2].slice(0, 4) : digits === 8 ? m[2].slice(0, 7) : m[2]);
      if (!hex) continue;
      const { s, l } = hexToHsl(hex);
      if (s > 0.2 && l > 0.22 && l < 0.72) accents.add(hex);
    }
  }
  return [...accents];
}

/**
 * The app's shared canvas-paper colour, drawn beneath every page (design-system
 * `--paper-0` / Swift `Palette.swift paper0`) — a fixed cross-repo constant, and the
 * background every underlay-palette contrast check (`contrastRatio` in `color.ts`) is
 * computed against. `paperColorOf`'s fallback when a template draws no background of
 * its own, which (as of the 2026-06 redesign catalogue) is every shipped template —
 * the app paints its own canvas surface instead.
 */
export const PAPER_COLOR = "#FFFEFB";

/** A single attribute value off a raw `<tag ...>` string, or undefined if absent. */
function attrValue(tag: string, name: string): string | undefined {
  const m = new RegExp(`${name}\\s*=\\s*"([^"]*)"`).exec(tag);
  return m ? m[1] : undefined;
}

/**
 * The template's own full-bleed page-background colour, if it draws one explicitly:
 * a `<rect>` positioned at ~(0,0) matching the viewBox size, drawn before any
 * `region-*` group. Bypasses `isNeutral` — paper IS expected to be near-white,
 * unlike the accent palette. Falls back to `PAPER_COLOR` when no such rect is
 * found/parseable.
 */
export function paperColorOf(templateSvg: string): string {
  const viewBox = parseViewBox(templateSvg);
  if (!viewBox) return PAPER_COLOR;
  const [vw, vh] = viewBox;
  const regionIdx = templateSvg.search(/id\s*=\s*"region-/);
  const preamble = regionIdx >= 0 ? templateSvg.slice(0, regionIdx) : templateSvg;
  for (const m of preamble.matchAll(/<rect\b[^>]*>/g)) {
    const tag = m[0];
    const x = num(attrValue(tag, "x")) ?? 0;
    const y = num(attrValue(tag, "y")) ?? 0;
    const w = num(attrValue(tag, "width"));
    const h = num(attrValue(tag, "height"));
    const fill = attrValue(tag, "fill");
    if (w === null || h === null || !fill) continue;
    if (Math.abs(x) <= 2 && Math.abs(y) <= 2 && Math.abs(w - vw) <= 4 && Math.abs(h - vh) <= 4) {
      const hex = normalizeHex(fill);
      if (hex) return hex;
    }
  }
  return PAPER_COLOR;
}

/**
 * Inspect a template.svg (and optional stickers.svg) for what it already provides:
 * its own labels/banners/stickers and the accent palette it uses. Derived entirely
 * from the SVG — no dependence on template ids — so a user-authored template (a
 * future template editor) is read the same way as the shipped catalogue.
 */
export function inspectTemplate(templateSvg: string, stickersSvg?: string | null): TemplateInfo {
  const scored = new Map<string, number>(); // hex -> saturation (max-min)
  for (const m of templateSvg.matchAll(/(?:fill|stroke)\s*=\s*"(#[0-9a-fA-F]{3,6})"/g)) {
    const hex = normalizeHex(m[1]);
    if (!hex || isNeutral(hex)) continue;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    scored.set(hex, Math.max(r, g, b) - Math.min(r, g, b));
  }
  const palette = [...scored.entries()].sort((a, b) => b[1] - a[1]).map(([h]) => h).slice(0, 6);
  // A real section *label* has letters ("Schedule", "TODAY") — not the schedule's
  // hour numbers or a month grid's day numbers, which are functional, not decoration.
  const hasLabels = /<text\b[^>]*>[^<]*[A-Za-z][^<]*<\/text>/.test(templateSvg);
  const hasBanners = /<rect\b[^>]*\bfill\s*=\s*"#[0-9a-fA-F]{3,6}"/.test(templateSvg);
  const stickersPresent = !!stickersSvg && /<(rect|path|image|text|circle|line|g)\b/.test(stickersSvg);
  return {
    // Labels alone don't make a template "styled" — see the TemplateInfo doc.
    styled: hasBanners || stickersPresent,
    hasLabels,
    hasBanners,
    stickersPresent,
    palette,
    paperColor: paperColorOf(templateSvg),
  };
}

/** viewBox -> [width, height], or null if unparseable. */
export function parseViewBox(templateSvg: string): [number, number] | null {
  const m = templateSvg.match(
    /viewBox\s*=\s*"\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*"/,
  );
  if (!m) return null;
  return [Number(m[1]), Number(m[2])];
}

/**
 * Region name → fill, a convenience default for the conventional vocabulary — NOT
 * the contract (an explicit `data-fill` always wins). A region's geometry does NOT
 * predict who fills it (reflection regions are ruled yet the user's; schedule is
 * ruled yet AI-seeded), so the default is keyed on the name. Keep in sync with the
 * shipped templates (`../onionskin/.../Templates/`). Unknown names fall through to
 * template-type, then geometry (see deriveFill).
 */
export const FILL_BY_NAME: Record<string, RegionFill> = {
  // shared — AI seeds (calendar/tasks), the user augments by hand on top.
  schedule: "shared",
  agenda: "shared",
  todo: "shared",
  habits: "shared", // the composer's habits block — AI draws boxes, the user checks them (#50)
  "list-1": "shared",
  "list-2": "shared",
  "list-3": "shared",
  month: "shared",
  focus: "shared", // Monthly's bottom band (was `goals`)
  photos: "shared", // photo slots the user OR the AI may fill
  morning: "shared",
  afternoon: "shared",
  evening: "shared",
  // Meal plan (onionskin 273b901): the AI writes the dish on its day row / the checklist; the user adds by hand.
  dinners: "shared", // 7 day rows (Mon→Sun, `row` 0-6) — AI writes the dish, the user adds notes
  groceries: "shared", // `data-list="groceries"` plain checklist — AI draws checkbox rows
  // ai — the AI owns it (a daily message, a title, structure).
  ainotes: "ai", // the AI voice: weather/context/affirmation + a home for a small image
  last: "ai", // reflection's "from last session" — the AI surfaces it
  header: "ai",
  accent: "ai", // every template's small decorative pocket — one sticker, never text (#49)
  // The monthly templates print Sun–Sat themselves — nothing for the AI to own here
  // (an `ai` default invited double-printing the weekday header).
  weekdays: "shared",
  // ink — the user's handwriting surface; AI does light scaffolding only.
  notes: "ink", // 2026-06: notes is the user's handwriting everywhere
  joys: "ink",
  concerns: "ink",
  memories: "ink",
  page: "ink",
  // legacy aliases — retired from the shipped templates (2026-06 redesign) but kept
  // so older, un-tagged live pages still derive a sensible fill. New templates set
  // `data-fill` explicitly, so these never apply to them.
  quote: "ai", // → ainotes
  affirmation: "ai", // → ainotes (older alias for quote)
  priorities: "shared", // → folded into todo
  goals: "shared", // → focus
  summary: "shared", // → removed
};

/** Template ids whose whole surface is for handwriting — unknown regions → ink. */
const INK_TEMPLATE_RE = /reflection|lined|dotted|blank/i;

/**
 * Derive who fills a region when it carries no explicit `data-fill`. Precedence:
 * region-name default → template-type (a handwriting-surface template) → geometry
 * (the original instinct: a writable surface — ruled lines or a dot grid — is the
 * user's; a blank box is the AI's). Always yields an answer.
 */
function deriveFill(name: string, hasRules: boolean, templateName?: string): RegionFill {
  const byName = FILL_BY_NAME[name];
  if (byName) return byName;
  if (templateName && INK_TEMPLATE_RE.test(templateName)) return "ink";
  return hasRules ? "ink" : "ai";
}

/** Validate a raw `data-fill` value; undefined if absent/unrecognized. */
function explicitFill(v: unknown): RegionFill | undefined {
  return v === "ink" || v === "ai" || v === "shared" ? v : undefined;
}

/** A non-empty `data-intent` free-text purpose, trimmed; null otherwise. */
function readIntent(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/**
 * A parsed `<text>` node's content — fast-xml-parser yields a bare value (string, or
 * number when the content is numeric, e.g. an hour-line "7") for an attribute-free
 * element, else an object keyed by `#text` holding that same bare value.
 */
function textNodeContent(node: unknown): string | null {
  const raw =
    typeof node === "object" && node !== null ? (node as any)["#text"] : node;
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const trimmed = String(raw).trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Parse a template.svg into its addressable regions. Reads every
 * <g id="region-*"> and reports its transform, box, row/col hints, the absolute
 * positions of its ruled lines, who fills it (`fill`), and the designer's free-text
 * `intent` — everything a writer needs to place text (without hard-coding
 * coordinates) and to understand what a region is for. `templateName` (the page's
 * `manifest.template`) sharpens `fill` derivation for unknown region names; optional.
 */
export function parseRegions(templateSvg: string, templateName?: string): Region[] {
  const doc = parser.parse(templateSvg);
  const svg = doc?.svg;
  if (!svg) return [];
  const groups: any[] = Array.isArray(svg.g) ? svg.g : svg.g ? [svg.g] : [];
  const regions: Region[] = [];

  for (const g of groups) {
    const id: string = g["@_id"] ?? "";
    if (!id.startsWith("region-")) continue;
    const { x, y } = parseTranslate(g["@_transform"]);
    const name: string = g["@_data-region"] ?? id.replace(/^region-/, "");

    // A region's <g> may nest one or more other <rect>s (a decorative border, a dot
    // pattern) plus tagged sub-boxes: a dashed <rect data-region="label-<name>"> (the
    // printed section-label slot) and, on the daily headers, <rect data-region=
    // "art-header"> (the banner-art drop-zone; app catalogue ≥ 14-art-header-region).
    // The region's own box is the first rect carrying NO data-region — never infer it
    // from document order, which isn't guaranteed across templates.
    const rects: any[] = Array.isArray(g.rect) ? g.rect : g.rect ? [g.rect] : [];
    const tagOf = (r: any): string | null =>
      typeof r["@_data-region"] === "string" ? r["@_data-region"] : null;
    const labelRect = rects.find((r) => tagOf(r)?.startsWith("label-"));
    const rect =
      rects.find((r) => tagOf(r) === null) ??
      rects.find((r) => r !== labelRect && !tagOf(r)?.startsWith("art-")) ??
      null;
    const width = rect ? num(rect["@_width"]) : null;
    const height = rect ? num(rect["@_height"]) : null;
    const box = (r: any) => ({
      x: num(r["@_x"]) ?? 0,
      y: num(r["@_y"]) ?? 0,
      width: num(r["@_width"]) ?? 0,
      height: num(r["@_height"]) ?? 0,
    });
    const labelSlot = labelRect ? box(labelRect) : null;
    // The illustration placeholder — the AI banner-art drop-zone (#45). Preferred: the
    // app-tagged `data-region="art-*"` rect (onionskin#224). Fallback for pages whose
    // frozen template.svg predates the tag (the live library — the app never migrates a
    // page that already carries an underlay): an untagged dashed rect that is neither the
    // box nor the label slot, detected by its `stroke-dasharray`.
    const artRect =
      rects.find((r) => tagOf(r)?.startsWith("art-")) ??
      rects.find(
        (r) =>
          r !== labelRect &&
          r !== rect &&
          tagOf(r) === null &&
          typeof r["@_stroke-dasharray"] === "string" &&
          r["@_stroke-dasharray"].trim() !== "",
      );
    const artSlot = artRect ? box(artRect) : null;
    const artSlotName = artRect ? tagOf(artRect) : null;

    const lines: any[] = Array.isArray(g.line) ? g.line : g.line ? [g.line] : [];
    const ruledLines: number[] = [];
    const colLines: number[] = [];
    let gutterX: number | null = null;
    for (const ln of lines) {
      const x1 = num(ln["@_x1"]);
      const y1 = num(ln["@_y1"]);
      const x2 = num(ln["@_x2"]);
      const y2 = num(ln["@_y2"]);
      if (y1 !== null && y2 !== null && Math.abs(y1 - y2) < 0.5) {
        ruledLines.push(y + y1); // horizontal rule -> absolute y
        const start = Math.min(x1 ?? 0, x2 ?? x1 ?? 0);
        gutterX = gutterX === null ? start : Math.min(gutterX, start);
      } else if (x1 !== null && x2 !== null && Math.abs(x1 - x2) < 0.5) {
        colLines.push(x + x1); // vertical rule -> absolute x
      }
    }
    ruledLines.sort((a, b) => a - b);
    colLines.sort((a, b) => a - b);

    // A dot grid (dotted/notes paper) is drawn as <path> dots — also a writable
    // surface for the fill geometry fallback.
    const hasDots = Array.isArray(g.path) ? g.path.length > 0 : !!g.path;
    const fill =
      explicitFill(g["@_data-fill"]) ??
      deriveFill(name, ruledLines.length > 0 || hasDots, templateName);
    const intent = readIntent(g["@_data-intent"]);
    const list = readIntent(g["@_data-list"]); // same trim-or-null treatment

    const textNodes: any[] = Array.isArray(g.text) ? g.text : g.text ? [g.text] : [];
    const printedText = textNodes
      .map(textNodeContent)
      .filter((t): t is string => t !== null);

    regions.push({
      id,
      name,
      fill,
      intent,
      x,
      y,
      width,
      height,
      rows: num(g["@_data-rows"]),
      cols: num(g["@_data-cols"]),
      startHour: num(g["@_data-start-hour"]),
      rowsPerHour: num(g["@_data-rows-per-hour"]),
      list,
      ruledLines,
      colLines,
      labelSlot,
      artSlot,
      artSlotName,
      gutterX,
      printedText,
    });
  }
  return regions;
}

/** What a template is for — read from the template.svg root's `data-template-*` attributes. */
export interface TemplateMeta {
  id?: string;
  name?: string;
  category?: string;
  /** One sentence: what the page is for and not for (`data-template-purpose`). */
  purpose?: string;
}

/** Single-pass entity decode (so `&#38;lt;` -> `&lt;`, not `<`); invalid code points stay literal. */
function decodeXml(v: string): string {
  return v.replace(/&(#x[0-9a-fA-F]+|#\d+|quot|apos|lt|gt|amp);/g, (whole, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return whole;
      return String.fromCodePoint(cp);
    }
    return { quot: '"', apos: "'", lt: "<", gt: ">", amp: "&" }[e] ?? whole;
  });
}

/**
 * Parse `data-template-id/name/category/purpose` off the root `<svg>` tag (comments
 * stripped; quote-aware so a `>` inside a value is fine). Absent attributes are omitted
 * and this never throws, so older/imported templates still work.
 */
export function parseTemplateMeta(templateSvg: string): TemplateMeta {
  const out: TemplateMeta = {};
  try {
    const tag = templateSvg.replace(/<!--[\s\S]*?-->/g, "").match(/<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/)?.[0] ?? "";
    for (const m of tag.matchAll(/(?:^|\s)data-template-(id|name|category|purpose)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const v = decodeXml(m[2] ?? m[3] ?? "").trim();
      if (v) out[m[1] as keyof TemplateMeta] = v;
    }
  } catch {
    /* garbled: no meta */
  }
  return out;
}
