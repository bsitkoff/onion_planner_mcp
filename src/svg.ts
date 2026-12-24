import type { Region } from "./template.js";
import {
  derivePalette,
  usesFixedHue,
  deriveAccentPalette,
  derivePaletteFromInks,
  resolvePaletteCharacterInks,
  monthlyInks,
  PALETTE_CHARACTERS,
  floorTextHex,
  floorAccentHex,
  pillTextHex,
  contrastRatioHex,
  type Harmony,
} from "./color.js";

/**
 * Gold is retired (design decisions, 2026-07-09) — there is no fixed seed colour any
 * more. The default underlay palette derives from the chapter's own resolved ink
 * palette (`derivePaletteFromInks` — a palette character's inks, or a month's
 * `monthlyInks`), lifted lighter per Rule 2; see `docs/SHARED-VISUAL-SPEC.md` §0/§6.
 */

/**
 * The SVG elements the app's custom renderer handles (SwiftUI `Canvas` + `XMLParser`,
 * no WebKit) — anything else is silently dropped on device. The single source of truth
 * for both raw escape hatches: the top-level `svg` param (`page.ts`) and a region's
 * verbatim `svg` fragment (`composeAiSvg` below).
 */
export const RAW_SVG_ALLOWED_ELEMENTS = new Set([
  "svg",
  "g",
  "rect",
  "line",
  "path",
  "text",
  "image",
  "circle",
  "ellipse",
  "polyline",
  "polygon",
  // Since app build 121 (onionskin#212): a <tspan> carrying x/y/dy starts a new line
  // inside ONE <text> (one selectable object in the app's underlay editor). See
  // `scanRawSvgTspans` for the two limits the app keeps.
  "tspan",
]);

/** Element names used in `svg` that fall outside the renderer's set (sorted, unique). */
export function scanRawSvgElements(svg: string): string[] {
  const unsupported = new Set<string>();
  for (const m of svg.matchAll(/<\s*\/?\s*([A-Za-z][A-Za-z0-9:_-]*)\b/g)) {
    const tag = m[1].toLowerCase();
    if (!RAW_SVG_ALLOWED_ELEMENTS.has(tag)) unsupported.add(tag);
  }
  return [...unsupported].sort();
}

/** Compact number for a transform: ≤4 decimals, no trailing zeros, never "-0". */
function fmtNum(n: number): string {
  const r = Math.round(n * 1e4) / 1e4;
  return String(Object.is(r, -0) ? 0 : r);
}

/** A nested-svg length: a bare number or `px`; anything else (%, em, missing) → null. */
function parseSvgLength(v: string | undefined): number | null {
  if (v === undefined) return null;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px)?\s*$/i.exec(v);
  return m ? Number(m[1]) : null;
}

/** Attribute names a nested <svg> viewport consumes — dropped once folded into a transform. */
const NESTED_SVG_VIEWPORT_ATTRS = new Set(["x", "y", "width", "height", "viewbox", "preserveaspectratio"]);

/**
 * The `transform` equivalent of a nested `<svg>` viewport (SVG 1.1 §7.8/§7.9): place at
 * `x,y`, then map the `viewBox` into the `width×height` viewport per `preserveAspectRatio`
 * (default `xMidYMid meet`: uniform scale + alignment offset; `none`: non-uniform).
 * Returned as the pieces to append after any existing transform, e.g.
 * `translate(x+tx,y+ty) scale(s) translate(-vbx,-vby)` — the same math the app's
 * parser-side fix uses. Identity pieces are omitted. Clipping to the viewport is not
 * reproduced (the renderer has no clip support either way).
 */
function nestedSvgTransform(attrs: Map<string, string>): string[] {
  const x = parseSvgLength(attrs.get("x")) ?? 0;
  const y = parseSvgLength(attrs.get("y")) ?? 0;
  let tx = x;
  let ty = y;
  let scale: string | null = null;
  let vbShift: string | null = null;
  const vbRaw = attrs.get("viewbox");
  const vb = vbRaw?.trim().split(/[\s,]+/).map(Number);
  if (vb && vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) {
    const [vbx, vby, vbw, vbh] = vb;
    const w = parseSvgLength(attrs.get("width")) ?? vbw;
    const h = parseSvgLength(attrs.get("height")) ?? vbh;
    let sx = w / vbw;
    let sy = h / vbh;
    const par = (attrs.get("preserveaspectratio") ?? "").trim().split(/\s+/).filter(Boolean);
    const align = par[0] ?? "xMidYMid";
    if (align !== "none") {
      const s = par[1] === "slice" ? Math.max(sx, sy) : Math.min(sx, sy);
      const off = (key: "x" | "Y", room: number) => {
        const a = key === "x" ? align.slice(0, 4) : align.slice(4, 8);
        return a.endsWith("Min") ? 0 : a.endsWith("Max") ? room : room / 2;
      };
      tx += off("x", w - vbw * s);
      ty += off("Y", h - vbh * s);
      sx = sy = s;
    }
    if (sx !== 1 || sy !== 1) {
      scale = sx === sy ? `scale(${fmtNum(sx)})` : `scale(${fmtNum(sx)},${fmtNum(sy)})`;
    }
    if (vbx !== 0 || vby !== 0) vbShift = `translate(${fmtNum(-vbx)},${fmtNum(-vby)})`;
  }
  const out: string[] = [];
  if (fmtNum(tx) !== "0" || fmtNum(ty) !== "0") out.push(`translate(${fmtNum(tx)},${fmtNum(ty)})`);
  if (scale) out.push(scale);
  if (vbShift) out.push(vbShift);
  return out;
}

/**
 * Rewrite every nested `<svg>` in caller svg to the equivalent `<g transform>` (#64).
 * The app renderer treats `svg` like a plain group — a nested viewport's `x`/`y`/
 * `viewBox`/`width`/`height` are ignored on device, so a nested doodle lands at the
 * wrong place and size. Each nested open tag becomes `<g …>` carrying its other
 * attributes (id, class, fill, data-*…; `xmlns*` and the viewport attrs dropped) with a
 * composed `transform` (an existing `transform` first, then the viewport mapping), and its
 * matching `</svg>` becomes `</g>`; `<svg …/>` becomes `<g …/>`. `skipRoot` leaves the
 * outermost `<svg>` of a full raw document alone. Returns the rewritten svg and how many
 * `<svg>` elements were unwrapped (0 → the input, unchanged).
 */
export function unwrapNestedSvg(fragment: string, opts: { skipRoot: boolean }): { svg: string; count: number } {
  // An open tag's attribute run may contain quoted '>' characters.
  const tagRe = /<svg\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|<\/svg\s*>/gi;
  const stack: boolean[] = []; // per open <svg>: was it rewritten to <g>?
  let count = 0;
  let rootSeen = false;
  const svg = fragment.replace(tagRe, (whole, attrText: string | undefined, selfClose: string | undefined) => {
    if (attrText === undefined) {
      // A close tag.
      return stack.pop() ? "</g>" : whole;
    }
    if (opts.skipRoot && !rootSeen && stack.length === 0) {
      rootSeen = true;
      if (!selfClose) stack.push(false);
      return whole;
    }
    const attrs = new Map<string, string>();
    const kept: string[] = [];
    let existingTransform: string | null = null;
    for (const a of attrText.matchAll(/([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
      const name = a[1];
      const lower = name.toLowerCase();
      const value = a[3] ?? a[4] ?? "";
      if (NESTED_SVG_VIEWPORT_ATTRS.has(lower)) attrs.set(lower, value);
      else if (lower === "xmlns" || lower.startsWith("xmlns:")) continue;
      else if (lower === "transform") existingTransform = value.trim();
      else kept.push(a[0]);
    }
    const pieces = [...(existingTransform ? [existingTransform] : []), ...nestedSvgTransform(attrs)];
    if (pieces.length) kept.push(`transform="${pieces.join(" ")}"`);
    count++;
    if (!selfClose) stack.push(true);
    return `<g${kept.length ? " " + kept.join(" ") : ""}${selfClose ? "/" : ""}>`;
  });
  return { svg: count ? svg : fragment, count };
}

/** The only <tspan> attributes the app honours (onionskin#212). */
const TSPAN_POSITION_ATTRS = new Set(["x", "y", "dy"]);

/**
 * What raw svg does with `<tspan>` that the app will NOT honour (#42):
 * - `styled`: attribute names (other than `x`/`y`/`dy`) found on any tspan — the app
 *   ignores per-run `font-*`/`fill`/`text-anchor`/`dx`/`rotate`; a `<text>`'s own
 *   attributes apply to every line.
 * - `unpositioned`: tspans carrying none of `x`/`y`/`dy` — these are not lines; their
 *   characters flatten into the parent run with a separating space (app issue #72).
 */
export function scanRawSvgTspans(svg: string): { styled: string[]; unpositioned: number } {
  const styled = new Set<string>();
  let unpositioned = 0;
  for (const m of svg.matchAll(/<\s*tspan\b([^>]*)>/gi)) {
    const attrs = [...m[1].matchAll(/([A-Za-z_:][A-Za-z0-9_:.-]*)\s*=/g)].map((a) => a[1]);
    const positioned = attrs.some((a) => TSPAN_POSITION_ATTRS.has(a.toLowerCase()));
    if (!positioned) unpositioned++;
    for (const a of attrs) if (!TSPAN_POSITION_ATTRS.has(a.toLowerCase())) styled.add(a);
  }
  return { styled: [...styled].sort(), unpositioned };
}

/** Fonts that read as the user's handwriting layer, not AI body copy (#29). */
const HANDWRITING_FONTS = new Set(["Caveat", "Fredoka"]);
/** Regions whose body copy is planner content (schedule/to-do/notes), not decoration. */
const BODY_COPY_REGION_RE = /^(schedule|agenda|todo|list-\d+|ainotes|focus|notes|last)$/;
/** Minimum legible body size for AI underlay text (#29). */
const MIN_BODY_TEXT_SIZE = 13;

/**
 * True when raw svg contains an <image href="data:..."> — the app renderer resolves
 * <image href> only as a page-relative file path (never a data: URI; CLAUDE.md Gotchas),
 * so this would write fine but never render. Only `href` is checked — this codebase never
 * emits `xlink:href` for <image> (see the href emission below, in composeAiSvg).
 */
export function scanRawSvgDataUriImages(svg: string): boolean {
  return /<image\b[^>]*\bhref\s*=\s*["']\s*data:/i.test(svg);
}

/** Font roles applied when a `fontPersonality` is chosen (else region defaults stand). */
export interface ThemeFonts {
  /** Body lines (schedule, to-do, ainotes…). */
  body: string;
  /** Heading lines + region-title labels/banners. */
  heading: string;
  /** The serif register (the `ainotes` AI-voice region). */
  serif: string;
}

/**
 * A resolved page palette + fonts — the app renderer honours any `fill`, so the AI
 * layer can carry colour. A theme maps the composer's colour roles; callers pick a
 * named preset, a chapter's `paletteCharacter`, an explicit `accent`, *or* the
 * adaptive param block (`harmony`/`varietyDial`/`fontPersonality`) via `write_underlay`.
 *
 * - `text`/`serif`: body text (serif = the `ainotes` AI-voice region).
 * - `accent`: markers (checkbox/bullet), rules, calendar day numbers.
 * - `banners` + `bannerText`: section-heading banners (a coloured pill behind a
 *   white label), cycled per heading so sections read distinctly.
 * - `headingStyle`: `banner` (coloured pill) or `underline` (label + hairline rule).
 * - `fonts`: optional family overrides from `fontPersonality`; undefined = the
 *   per-region defaults (`REGION_DEFAULTS`).
 */
export interface Theme {
  text: string;
  serif: string;
  accent: string;
  bannerText: string;
  banners: string[];
  headingStyle: "banner" | "underline";
  fonts?: ThemeFonts;
  /**
   * The chapter's `chromeAccent`, when set — the default tint for washi duration
   * blocks (a fill that carries no text, so it stays the raw chapter hex; the
   * translucent tape is the page's strongest echo of the chapter's accent colour).
   */
  washiTint?: string;
}

/**
 * Floor a preset's text/serif/accent to the same cream-legibility bounds the adaptive
 * palette derives under (Rule 1 applies to every path, not just the derived one).
 * Banners are untouched — they sit behind white pill text, a different bound.
 */
function legible(t: Theme): Theme {
  return {
    ...t,
    text: floorTextHex(t.text),
    serif: floorTextHex(t.serif),
    accent: floorAccentHex(t.accent),
  };
}

/**
 * The default theme — the chapter's own resolved ink palette (or, absent one, the
 * default palette character), lifted for the underlay. `theme:"gold"` is kept ONLY as a
 * back-compat name for this path (gold is retired as a colour); it is deliberately NOT a
 * member of `THEMES` — a snapshot taken at module load would freeze the default character
 * and silently discard the chapter's own identity.
 */
function defaultTheme(inks?: string[]): Theme {
  const p = derivePaletteFromInks(inks ?? resolvePaletteCharacterInks(undefined));
  return {
    text: p.text, serif: p.serif, accent: p.accent,
    bannerText: "#FFFFFF", banners: p.banners, headingStyle: "underline",
  };
}

/**
 * The FIXED presets. "gold" is absent on purpose — it names the dynamic default path
 * (`defaultTheme`), which has to be resolved per call against the chapter's palette.
 */
export const THEMES: Record<string, Theme> = {
  // Lively, saturated — closest to a colourful planner spread.
  bright: legible({
    text: "#3A3A3A", serif: "#8E6FC9", accent: "#E86A92",
    bannerText: "#FFFFFF", banners: ["#3FB6A8", "#F2884B", "#E86A92", "#8E6FC9"],
    headingStyle: "banner",
  }),
  // Softer, hand-painted warmth.
  cozy: legible({
    text: "#4A4A4A", serif: "#7E5A78", accent: "#C56B6B",
    bannerText: "#FFFFFF", banners: ["#C56B6B", "#7C8A5A", "#8F6A16", "#7E5A78"],
    headingStyle: "banner",
  }),
  // Restrained — one or two accents, quiet labels, lots of whitespace.
  editorial: legible({
    text: "#33312E", serif: "#B5654A", accent: "#B5654A",
    bannerText: "#FFFFFF", banners: ["#B5654A", "#9A9081"], headingStyle: "underline",
  }),
};

/** Every name `theme` accepts — the fixed presets plus the dynamic back-compat "gold". */
export const THEME_NAMES = ["gold", ...Object.keys(THEMES)];

export type FontPersonality = "clean" | "handwritten" | "editorial";

/**
 * `fontPersonality` → font families (all within the closed in-app set). `clean`
 * reproduces the historical defaults exactly (Mulish body/heading, Newsreader serif),
 * so an unset/`clean` personality is a no-op on output.
 */
const FONT_PERSONALITIES: Record<FontPersonality, ThemeFonts> = {
  clean: { body: "Mulish", heading: "Mulish", serif: "Newsreader" },
  handwritten: { body: "Caveat", heading: "Fredoka", serif: "Caveat" },
  editorial: { body: "Newsreader", heading: "Mulish", serif: "Newsreader" },
};

/**
 * The chapter theme contract (`.folder.json → theme`, per the app's `FORMAT.md §4`)
 * as this server consumes it, plus the back-compat preset `name`. `chromeAccent` is
 * the app's concern (chrome only) — accepted and ignored here. `templatePalette` is
 * what we sample from the page's own template (`read_page`'s `template.palette`); the
 * app doesn't send it (we're not its caller — an orchestrator drives us).
 */
export interface ThemeInput {
  /** Named preset (gold/bright/cozy/editorial) — quick pick / back-compat. */
  name?: string;
  /** Palette strategy vs the template's colours. */
  harmony?: Harmony;
  /** 0 steady … 1 surprising — banner count + saturation + heading style. */
  varietyDial?: number;
  /** AI-text voice. */
  fontPersonality?: FontPersonality;
  /** Template colours to harmonise to (most-saturated first). */
  templatePalette?: string[];
  /**
   * An explicit underlay accent (hex) from the chapter's `theme.accent` — tints body
   * text / markers / banners so a chapter can carry a colour (e.g. lavender) the named
   * presets don't. Applied when no adaptive `harmony` and no explicit preset `name` is
   * given (harmony/preset win); floored dark for cream via `deriveAccentPalette`.
   */
  accent?: string;
  /**
   * The chapter's ink-tray identity (design/INK-PALETTE.md) — one of
   * `PALETTE_CHARACTERS`' keys. The default underlay palette source when no
   * `harmony`/`accent`/preset `name` is given: gold is retired, so an otherwise-bare
   * page derives from the chapter's own ink colours (lifted lighter) instead.
   */
  paletteCharacter?: string;
  /**
   * A monthly (calendar) chapter's month (1–12), from its `.folder.json → month`. When
   * set, the default underlay palette derives from `monthlyInks[month]` and **skips the
   * palette-character picker entirely** (confirmed 2026-07-10) — a monthly chapter's
   * colour identity is its month, not a character. Custom ink slots + the underlay lift
   * still apply. Ignored on the harmony/accent/preset paths (those are explicit
   * overrides). `paletteCharacter` is disregarded when this is present.
   */
  monthlyMonth?: number;
  /** Extra user ink slots (hex) appended to the character's 5-ink pool (app tray = 7). */
  customInk1?: string;
  customInk2?: string;
  /**
   * The chapter's accent (also the app's live/refreshing signal colour) — becomes
   * `Theme.washiTint`, the default duration-block tint, on every resolution path.
   */
  chromeAccent?: string;
  /** The page's month (1–12) for `seasonal` harmony; defaults to today's. */
  month?: number;
}

/**
 * True when the input asks for an adaptive (harmony-derived) *colour* palette. Only
 * the colour knobs (`harmony`/`varietyDial`) trigger this — `fontPersonality` is a
 * font axis (layered on any palette below) and the always-sampled `templatePalette`
 * is mere context, so neither one alone flips a default page into a derived one.
 */
function isAdaptive(t: ThemeInput): boolean {
  return t.harmony !== undefined || t.varietyDial !== undefined;
}

/** Resolution of a ThemeInput: the Theme plus any non-fatal notes (e.g. palette fallback). */
export interface ResolvedTheme {
  theme: Theme;
  warnings: string[];
}

/**
 * Resolve a theme. Precedence: an **adaptive** param block (`harmony` and/or
 * `varietyDial` — see `isAdaptive`) derives a palette from the template's colours;
 * otherwise a named **preset**; otherwise a chapter `accent`; otherwise, on the default
 * path, a monthly chapter's `monthlyMonth` inks (skipping the character picker) else the
 * chapter's own `paletteCharacter` else the default palette character (gold is retired —
 * there is no fixed seed colour at the end of this chain any more).
 * `fontPersonality` always layers its fonts on top of whichever palette path is taken
 * (it never selects one). A string is a bare preset name (back-compat).
 */
export function resolveTheme(input?: ThemeInput | string): ResolvedTheme {
  const t: ThemeInput = typeof input === "string" ? { name: input } : input ?? {};
  const warnings: string[] = [];

  let theme: Theme;
  if (isAdaptive(t)) {
    const harmony: Harmony = t.harmony ?? "match";
    const variety = t.varietyDial ?? 0.6; // the app's default too (#63)
    const month = t.month ?? new Date().getMonth() + 1;
    const base = t.templatePalette ?? [];
    if (base.length === 0 && !usesFixedHue(harmony)) {
      warnings.push(
        `theme: no template palette to harmonise to — used the Onionskin sticker palette.`,
      );
    }
    const p = derivePalette(base, harmony, variety, month);
    theme = {
      text: p.text,
      serif: p.serif,
      accent: p.accent,
      bannerText: "#FFFFFF",
      banners: p.banners,
      // A steady day stays quiet (underline headings); past the midpoint, banner pills.
      headingStyle: variety < 0.4 ? "underline" : "banner",
    };
  } else if (t.name && THEMES[t.name]) {
    // An explicit preset name wins over a chapter accent (a per-day override).
    // `name:"gold"` deliberately does NOT match here (it isn't in THEMES) — it falls
    // through to the accent/default branches below so it resolves to the chapter's own
    // palette at call time, which is exactly what the back-compat name promises.
    theme = THEMES[t.name];
  } else if (t.accent) {
    // A chapter's explicit accent tints an otherwise-default page (e.g. lavender todos).
    try {
      const p = deriveAccentPalette(t.accent);
      theme = {
        text: p.text,
        serif: p.serif,
        accent: p.accent,
        bannerText: "#FFFFFF",
        banners: p.banners,
        headingStyle: "underline",
      };
    } catch {
      warnings.push(`theme: accent "${t.accent}" is not a hex colour — used the default palette.`);
      theme = defaultTheme();
    }
  } else {
    // No override at all — the chapter's own ink-tray identity, lifted for the
    // underlay. A monthly (calendar) chapter derives its 5 inks from the month and
    // skips the character picker; every other chapter uses its palette character (or
    // the default if unset). Custom ink slots append to whichever pool (the app's tray
    // = 5 derived + 2 custom), they never replace slots.
    if (t.monthlyMonth === undefined && t.paletteCharacter && !PALETTE_CHARACTERS[t.paletteCharacter]) {
      warnings.push(
        `theme: unknown paletteCharacter "${t.paletteCharacter}" — used the default ` +
          `character (known: ${Object.keys(PALETTE_CHARACTERS).join(", ")}).`,
      );
    }
    const inks =
      t.monthlyMonth !== undefined
        ? [...monthlyInks(t.monthlyMonth)]
        : [...resolvePaletteCharacterInks(t.paletteCharacter)];
    for (const custom of [t.customInk1, t.customInk2]) {
      if (custom === undefined) continue;
      if (isHexColour(custom)) inks.push(custom);
      else warnings.push(`theme: custom ink "${custom}" is not a hex colour — ignored.`);
    }
    theme = defaultTheme(inks);
  }

  if (t.chromeAccent !== undefined) {
    // The washi tint is a no-text fill, so the chapter accent rides through raw
    // (Rule 1's auto-darkening is for text); it layers on every palette path.
    if (isHexColour(t.chromeAccent)) theme = { ...theme, washiTint: t.chromeAccent };
    else warnings.push(`theme: chromeAccent "${t.chromeAccent}" is not a hex colour — ignored.`);
  }
  if (t.fontPersonality) {
    theme = { ...theme, fonts: FONT_PERSONALITIES[t.fontPersonality] };
  }
  return { theme, warnings };
}

/** Loose hex check (`#rgb`/`#rrggbb`) — mirrors `hexToHsl`'s accepted forms. */
function isHexColour(s: string): boolean {
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s.trim());
}

/**
 * Rule 1 applied to a caller-supplied colour that will be drawn as TEXT: auto-darken
 * to the contrast floor. Only text fills go through this — a raw hex stays raw on
 * fills that carry no text (washi tint, banner pills, markers/icons). A non-hex
 * value passes through untouched (same as before — the renderer decides).
 */
function floorTextFill(c: string): string {
  return isHexColour(c) ? floorTextHex(c) : c;
}

/** Font family for a region's lines, honouring a `fontPersonality` override if set. */
function themeFontFor(theme: Theme, regionName: string, heading: boolean): string | undefined {
  if (!theme.fonts) return undefined;
  if (heading) return theme.fonts.heading;
  // `ainotes` is the serif AI-voice register; `quote`/`affirmation` are legacy aliases.
  if (regionName === "ainotes" || regionName === "quote" || regionName === "affirmation")
    return theme.fonts.serif;
  return theme.fonts.body;
}

const DEFAULT_X_PAD = 24;
/** Default text weight — heavier than regular to carry the theme colour on white. */
const DEFAULT_WEIGHT = 600;

/**
 * Per-region font/size/weight defaults. Keyed by the template's `data-region`
 * name — keep in sync with the shipped templates (`../onionskin/.../Templates/`).
 * The serif AI-voice region is `ainotes` (was `quote`, earlier `affirmation`); the
 * legacy names are kept so older pages still pick up the serif styling. Unknown
 * regions use FALLBACK_DEFAULT.
 */
interface RegionDefault {
  font: string;
  size: number;
  weight: number;
  /** Left inset for text when a line omits `x` (overrides DEFAULT_X_PAD). The
   *  schedule needs a wider gutter so its text clears the printed hour labels. */
  xPad?: number;
}
/**
 * The closed in-app font set (the app bundles exactly these under
 * `Onionskin/DesignSystem/Fonts/`; `Phosphor` is the retired icon face the renderer
 * repaints as SF Symbols). `index.ts` builds the tool schema's enum from this and
 * `test/parity.ts` diffs it against the app's bundled font files.
 */
export const FONT_FAMILIES = [
  "Mulish",
  "Newsreader",
  "IBM Plex Mono",
  "Caveat",
  "Fredoka",
  "Phosphor",
] as const;

export const REGION_DEFAULTS: Record<string, RegionDefault> = {
  ainotes: { font: "Newsreader", size: 16, weight: 500 }, // the serif AI-voice register
  header: { font: "Mulish", size: 20, weight: 700 },
  schedule: { font: "Mulish", size: 15, weight: 600, xPad: 52 },
  agenda: { font: "Mulish", size: 15, weight: 600, xPad: 52 },
  todo: { font: "Mulish", size: 15, weight: 600 },
  notes: { font: "Mulish", size: 14, weight: 600 },
  focus: { font: "Mulish", size: 15, weight: 600 },
  month: { font: "Mulish", size: 13, weight: 600 },
  // The rest of the 2026-06 catalogue family (#49) — previously fell to FALLBACK_DEFAULT.
  "list-1": { font: "Mulish", size: 15, weight: 600 }, // todo template's three columns
  "list-2": { font: "Mulish", size: 15, weight: 600 },
  "list-3": { font: "Mulish", size: 15, weight: 600 },
  habits: { font: "Mulish", size: 14, weight: 500 }, // the composer's habits block (#50)
  last: { font: "Newsreader", size: 15, weight: 500 }, // reflection's "from last session"
  photos: { font: "Mulish", size: 13, weight: 600 }, // captions under photo slots
  morning: { font: "Mulish", size: 15, weight: 600 }, // weekend day-parts
  afternoon: { font: "Mulish", size: 15, weight: 600 },
  evening: { font: "Mulish", size: 15, weight: 600 },
  dinners: { font: "Mulish", size: 15, weight: 600 }, // meal plan: one dish per day row (like agenda/todo type)
  groceries: { font: "Mulish", size: 15, weight: 600 }, // meal plan: checkbox checklist (like todo)
  weekdays: { font: "Mulish", size: 13, weight: 800 }, // monthly's Sun–Sat header (printed)
  page: { font: "Mulish", size: 14, weight: 600 }, // lined/dotted/blank surface (ink)
  joys: { font: "Mulish", size: 14, weight: 600 }, // reflection prompts (ink)
  concerns: { font: "Mulish", size: 14, weight: 600 },
  memories: { font: "Mulish", size: 14, weight: 600 },
  // `accent` is image-only (one sticker or tiny drawing, never text) — typography here is
  // only so a stray line still renders; composeAiSvg warns `accent_text` for it.
  accent: { font: "Mulish", size: 12, weight: 600 },
  // legacy region names (retired 2026-06) — kept so older pages still style correctly.
  quote: { font: "Newsreader", size: 16, weight: 500 },
  affirmation: { font: "Newsreader", size: 16, weight: 500 },
  priorities: { font: "Mulish", size: 15, weight: 600 },
  goals: { font: "Mulish", size: 15, weight: 600 },
};
const FALLBACK_DEFAULT: RegionDefault = { font: "Mulish", size: 14, weight: DEFAULT_WEIGHT };

/** A leading mark drawn before a line's text (todo lists, bulleted notes). */
export type LineMarker = "checkbox" | "bullet";

/**
 * Confirmed Phosphor codepoints, mirrored 1:1 from the app's canonical
 * `Onionskin/DesignSystem/Phosphor.swift`. ONLY names with a verified codepoint belong
 * here — a wrong guess renders tofu on device (no glyph, just a missing-character box).
 * Deliberately incomplete: umbrella/sun/cloud/check/star — the weather/decoration set
 * roadmap item 2.1 actually wanted — are NOT yet published by the app and are deferred
 * until they are (see docs/ROADMAP.md).
 */
export const PHOSPHOR_CODEPOINTS: Record<string, string> = {
  bookOpen: "",
  calendarBlank: "",
  lockSimple: "",
  circleHalf: "",
  magnifyingGlass: "",
  house: "",
  gear: "",
  pencilSimple: "",
  hand: "",
  arrowsClockwise: "",
  lightning: "",
  caretRight: "",
  files: "",
  eraser: "",
  sticker: "",
  smiley: "",
  trash: "",
  x: "",
  export: "",
  shareNetwork: "",
  plus: "",
  minus: "",
};

export interface LineInput {
  text: string;
  /** Ruled-row index to align to (0-based). Ignored if `y` is given. */
  row?: number;
  /**
   * Clock time "HH:MM" (24-hour). Resolved to a ruled row via the region's
   * `startHour`/`rowsPerHour` (nearest row). Ignored if `y` or `row` is given,
   * or if the region has no ruled rows / no `startHour`.
   */
  time?: string;
  /**
   * End of a washi-tape duration block starting at `time` — draws a rounded, tinted
   * block spanning start→end rows instead of a single baseline. Mutually exclusive
   * with `durationMin`. Ignored (with a warning) if `time` isn't also set.
   */
  endTime?: string;
  /** Duration in minutes from `time`, alternative to `endTime`. */
  durationMin?: number;
  /** Override the washi block's tint (hex). Defaults to `theme.accent`. */
  blockFill?: string;
  /** Washi block fill opacity, 0–1 (default 0.16, `WASHI_DEFAULT_OPACITY`). */
  blockOpacity?: number;
  /** Explicit baseline y, local to the region's top-left. Overrides `row`. */
  y?: number;
  /** Local x offset from the region's left edge. Defaults to 24. */
  x?: number;
  /**
   * Horizontal alignment within the region box (#33). `left` (default) starts the text
   * at the inset `x`; `center` anchors it (`text-anchor="middle"`) on the box's
   * horizontal centre; `right` anchors it (`text-anchor="end"`) at the box's right
   * inset. Emitted per `<text>` (not on the wrapping `<g>`) so it renders on every
   * app build; wrapped continuations share the anchor. A leading `marker`/`icon` is
   * only drawn on a left-aligned line. Ignored in a region with no known width.
   */
  align?: "left" | "center" | "right";
  font?: string;
  size?: number;
  /** SVG font-weight (100–900). Defaults per region (600; 500 for the quote). */
  weight?: number;
  fill?: string;
  /**
   * Draw a leading mark before the text and shift the text past it. "checkbox"
   * is an empty square (to-do items); "bullet" is a filled dot. Both are drawn
   * shapes (no font dependency).
   */
  marker?: LineMarker;
  /**
   * Draw a leading Phosphor icon glyph (font-rendered) before the text and shift the
   * text past it, from the confirmed-codepoint subset in `PHOSPHOR_CODEPOINTS`.
   * Mutually exclusive with `marker` (one leading mark per line).
   */
  icon?: string;
  /**
   * Wrap the text to the region width instead of overflowing. Continuation
   * segments stack just below the baseline (they do NOT consume the next ruled
   * row, so a caller's row→content mapping stays intact). **Defaults ON** for a
   * flow-placed body line in a width-bounded region (no `row`/`time`/`y`); set
   * `false` to force a single segment, or `true` to wrap a row/time-anchored line.
   */
  wrap?: boolean;
  /**
   * Render this line as a section heading rather than body text: bold, letter-
   * spaced, with a hairline themed rule beneath it spanning the region width. This
   * is how the AI layer draws *dynamic structure* into a neutral region — e.g.
   * carving the `notes` box into "Important" / "Tomorrow" / "Habits" sub-blocks
   * only on the days that need them, so the printed template can stay minimal.
   * In a box (unruled) region, a heading takes a little extra space above it and
   * the lines after it flow below; `marker`/`wrap` are ignored on a heading line.
   */
  heading?: boolean;
}

/** One day's optional event label + styling on a calendar grid. */
export interface CalendarDay {
  /** Day of month, 1-based. */
  day: number;
  /** Optional event label drawn under the day number. */
  text?: string;
  font?: string;
  size?: number;
  weight?: number;
  fill?: string;
}

/** A month to lay out onto a gridded region (the month template). */
export interface CalendarSpec {
  /** Month to render, "YYYY-MM". */
  month: string;
  /** Optional per-day event labels / styling. */
  days?: CalendarDay[];
  /** Day-number styling (defaults: Mulish 18 / weight 600 / theme accent). */
  numberFont?: string;
  numberSize?: number;
  numberWeight?: number;
  fill?: string;
}

/** Where to place an image within its region's box. */
export type ImageCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right" | "center";

/**
 * An AI-owned image placed into a region. The caller passes `data` (base64) +
 * `format`; `page.ts` validates/sizes it, writes it to the page's `media/ai/`
 * folder, and fills in `href` + the resolved `width`/`height` before this reaches
 * `composeAiSvg`, which only reads the resolved fields.
 */
export interface ImageInput {
  /** Base64-encoded image bytes (caller-supplied). Mutually exclusive with `path`. */
  data?: string;
  /**
   * Absolute local file path to read the image bytes from, instead of inlining
   * `data`. Lets an overnight/automated caller embed a generated PNG by reference —
   * the file never passes through the model context. Leading `~` is expanded.
   * Mutually exclusive with `data`.
   */
  path?: string;
  /** Encoding. Optional when reading from `path` (sniffed from the file's magic bytes). */
  format?: "png" | "jpeg";
  /** Stable filename stem; defaults to a content hash. Sanitized in page.ts. */
  name?: string;
  /**
   * Display width in region-local units. Required unless `fit: "region"` computes
   * it from the region's own box.
   */
  width?: number;
  /** Display height; omitted = preserve aspect from the decoded image. Ignored with `fit: "region"`. */
  height?: number;
  /** Region-local x (overrides `corner`). */
  x?: number;
  /** Region-local y (overrides `corner`). */
  y?: number;
  /** Placement within the region box (default `center`). Ignored if x/y set. */
  corner?: ImageCorner;
  /** Inset from the region edge for corner placement (default 8). Also `fit: "region"`'s box inset. */
  margin?: number;
  /**
   * Size the display box to fit inside the region's own box (aspect-preserving
   * contain, inset by `margin`) instead of a caller-computed `width`/`height` —
   * resolved in `page.ts:resolveImages` once the region's geometry and the
   * image's intrinsic dimensions are both known. Mutually exclusive with
   * `width`/`height`. `"contain"` is the frictionless default for decorative art
   * (#47): the same aspect-preserving contain against the image box (the art slot
   * when the region has one) with **no** margin and no size-floor warning — native
   * proportions, whitespace inside the box is expected, nothing is stretched or
   * cropped. `"region"` is the older spelling with an 8px inset.
   */
  fit?: "region" | "contain";
  /**
   * Multiply the `fit`-computed size (default 1). A sticker may be *bigger* than its
   * printed box — a date banner at `scale: 1.5` overflows the 300×104 art box into the
   * whitespace around it, anchored to the box's right edge and top (so it grows left and
   * down, never into the page margin). `image_overflow` is suppressed (intended), but
   * `image_off_page` / `image_overlaps_region` still fire. Only with `fit`.
   */
  scale?: number;
  /**
   * Composite a transparent PNG onto the page's paper colour before writing it
   * (#26) — the "finished sticker on paper" look. A generated sticker's alpha (or a
   * baked-in checkerboard) otherwise reads as unfinished scaffolding on device. The
   * written file is an opaque PNG. No-op for JPEG (no alpha).
   */
  flatten?: "paper";
  /**
   * Downscale the source (PNG only) so neither dimension exceeds this, before
   * sizing/hashing/writing — resolved in `page.ts:resolveImages`. Use instead of
   * resizing a source image by hand before sending. A JPEG source over the limit
   * still throws (only the PNG path decodes/re-encodes pixels).
   */
  maxDimension?: number;
  /** Image opacity, 0–1. */
  opacity?: number;
  /**
   * Cut a background out of the image before placing it, resolved in
   * `page.ts:resolveImages` before the `media/ai/` write. `"subject"` runs a
   * saliency cutout (rembg) — best for a clean single subject. `"chroma"` keys a
   * solid uniform background colour to transparent — the reliable path for
   * diffuse/soft art where saliency erases the subject; requires a PNG source and
   * `chromaColor`. Default `"none"`. A knocked-out image's resolved format is
   * always `"png"` regardless of any declared `format`. See `docs/AUTHORING.md`.
   */
  knockout?: "subject" | "chroma" | "none";
  /** Background colour to key transparent (hex) — required with `knockout: "chroma"`. */
  chromaColor?: string;
  /** Per-channel colour-distance tolerance for `knockout: "chroma"` (0–255, default 30). */
  tolerance?: number;
  /** Resolved by page.ts: the `media/ai/<file>` reference written into ai.svg. */
  href?: string;
}

export interface RegionInput {
  /** Region name from read_page, e.g. "schedule", "todo", "quote". */
  region: string;
  /**
   * A region *title* banner, drawn in the margin just above the region box (so it
   * never consumes a content row). This is how the AI labels a region the template
   * left bare — e.g. "SCHEDULE" / "TOP 3" over a minimal grid. `banner` themes draw
   * a colored pill; `underline`-style themes a bold label + short rule. (For
   * sub-sections *inside* a box, use a `heading` line instead.)
   */
  label?: string;
  /** Override the label banner color (defaults to the theme's cycled banner color). */
  labelFill?: string;
  /**
   * How the region title is drawn (#49). Default = the theme's heading style (a coloured
   * pill on `banner` themes, label + rule on `underline`). `"plain"` matches the app's
   * on-device composer exactly — Mulish 12 / 700 / uppercase in the theme accent, at the
   * printed `label-*` slot's origin (`x+2`, `y+min(height−4,16)`), no pill, no rule.
   */
  labelStyle?: "theme" | "plain";
  /** Text lines (ruled/box regions). Mutually exclusive with `calendar`/`svg`/`habits`. */
  lines?: LineInput[];
  /**
   * Render the composer-parity **habits** block (#50): one row per habit name — a 13px
   * `rx 2` square at `x+6` and the name in Mulish 14 at `x+26`, first baseline `y+18`,
   * 21px pitch, stopping at the region height (`habits_overflow` warns). `true` means
   * "the library's `settings.json → underlayHabits`" — `page.ts` resolves it to the
   * list before compose; `composeAiSvg` itself only accepts the resolved `string[]`.
   * Meant for a region named `habits` (titled via its `label-habits` slot when present).
   * Mutually exclusive with `lines`/`calendar`/`svg`.
   */
  habits?: string[] | true;
  /** Calendar grid (the month region). Mutually exclusive with `lines`/`svg`. */
  calendar?: CalendarSpec;
  /**
   * A raw SVG fragment emitted **verbatim** inside this region's `<g>` (an escape
   * hatch for hand-placed `<text>`/shapes when the structured `lines` placement isn't
   * enough). Composes and merges like any region. Mutually exclusive with
   * `lines`/`calendar`. Element names are checked against the app renderer's set
   * (`RAW_SVG_ALLOWED_ELEMENTS`); unsupported ones warn. NOTE: an `<image href>` here
   * is NOT media-resolved — use the structured `images` array for app-rendered art.
   */
  svg?: string;
  /** AI-owned images placed in this region (written to `media/ai/`). */
  images?: ImageInput[];
  /**
   * Clock hour (0–23) of ruled row 0 — anchors `line.time` to the grid. No
   * template carries hour labels, so the caller supplies this; without it, a
   * line's `time` is ignored (placed by order instead).
   */
  startHour?: number;
  /** Ruled rows per hour (default 1; 2 = a half-hour grid). Anchors `line.time`. */
  rowsPerHour?: number;
  /**
   * Stamp small hour labels ("7a"/"12p") at each whole-hour ruled row, from this
   * region's resolved `startHour`/`rowsPerHour` — for a timed grid whose template
   * prints no hour numbers. No-op (with an info warning) if there are no ruled
   * rows or no startHour resolves. Only applies to the `lines`-bearing branch.
   */
  showHours?: boolean;
}

function escapeXml(s: string): string {
  // Quotes too — escapeXml also guards attribute values (font-family, href), where
  // an unescaped `"` would end the attribute and leave malformed XML the app's
  // parser rejects wholesale (an invisible AI layer).
  return s
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "") // not allowed in XML; a pasted title can carry one
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Rough average glyph-width / font-size ratios by family, for overflow estimates
 * only — we don't have real font metrics here, so these are deliberate
 * approximations used to *warn*, never to lay out.
 */
const CHAR_WIDTH_RATIO: Record<string, number> = {
  "IBM Plex Mono": 0.6,
  Mulish: 0.52,
  Newsreader: 0.5,
  Caveat: 0.4,
  Fredoka: 0.56,
  Phosphor: 1.0,
};
const DEFAULT_CHAR_RATIO = 0.55;

/** Estimated rendered width of `text` in px (heuristic — see CHAR_WIDTH_RATIO). */
function estimateTextWidth(text: string, font: string, size: number): number {
  const ratio = CHAR_WIDTH_RATIO[font] ?? DEFAULT_CHAR_RATIO;
  return Math.round(text.length * size * ratio);
}

/**
 * Width to give a banner LABEL's colored pill. Deliberately *over*-estimates: banner
 * labels are heavy (weight 700–800) and letter-spaced, so they render much wider than
 * the body-text heuristic predicts — under-sizing clips the text outside the pill.
 * Better too wide than too tight.
 */
function bannerLabelWidth(text: string, size: number): number {
  return Math.round(text.length * size * 0.82);
}
const BANNER_PAD_X = 12;

/**
 * Map a clock time ("HH:MM", 24-hour) to a **fractional** ruled-row index, given the
 * hour at row 0 and how many rows cover an hour — `13:30` on a 1-row-per-hour grid
 * starting at 7 is row 6.5, halfway between the 1 PM and 2 PM rules (#32; it used to
 * round to the nearest whole row, which drew a 1:30 event on the 2:00 line). Throws
 * on a malformed time string. The caller clamps/validates the resulting row range
 * and resolves the fraction to a y via `ruledY`.
 */
function rowForTime(time: string, startHour: number, rowsPerHour: number): number {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time.trim());
  if (!m) throw new Error(`time must be "HH:MM" (24-hour), got "${time}".`);
  const minutesFromStart = (Number(m[1]) * 60 + Number(m[2])) - startHour * 60;
  return (minutesFromStart / 60) * rowsPerHour;
}

/**
 * Absolute y of a (possibly fractional) row index on a ruled region: the ruled line
 * at `floor(row)` plus the fraction of the interval to the next line. Clamped to the
 * grid, so callers warn about out-of-range rows themselves. A whole-number row is
 * exactly its ruled line (bit-identical to the pre-#32 behaviour).
 */
function ruledY(region: Region, row: number): number {
  const r = region.ruledLines;
  const maxIdx = r.length - 1;
  const c = Math.min(Math.max(0, row), maxIdx);
  const i = Math.floor(c);
  const frac = c - i;
  if (frac === 0 || i >= maxIdx) return r[i];
  return r[i] + frac * (r[i + 1] - r[i]);
}

/**
 * "HH:MM" + minutes -> "HH:MM", for a washi block's `durationMin`. Clock-wrap past
 * midnight is out of scope — no template's grid spans a day boundary — so an
 * out-of-range result is left as-is for `rowForTime` to reject downstream with its
 * own clear error.
 */
function addMinutes(time: string, minutes: number): string {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time.trim());
  if (!m) return time;
  const total = Number(m[1]) * 60 + Number(m[2]) + minutes;
  const hh = String(Math.floor(total / 60) % 24).padStart(2, "0");
  const mm = String(total % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** Partition true time overlaps into lanes. Endpoints that merely touch do not
 * overlap. Each connected group shares a width; the next group starts full-width. */
function scheduleLanes(lines: LineInput[], startHour: number | undefined, rowsPerHour: number,
  maxRow: number): Map<number, { column: number; columns: number }> {
  const result = new Map<number, { column: number; columns: number }>();
  if (startHour === undefined || maxRow < 1) return result;
  const spans = lines.flatMap((line, index) => {
    if (line.heading || !line.time || (line.endTime === undefined && line.durationMin === undefined)) return [];
    const start = Math.max(0, Math.min(maxRow, rowForTime(line.time, startHour, rowsPerHour)));
    const end = Math.max(0, Math.min(maxRow, rowForTime(line.endTime ?? addMinutes(line.time, line.durationMin!), startHour, rowsPerHour)));
    return end > start ? [{ index, start, end, column: 0 }] : [];
  }).sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
  let group: typeof spans = [];
  let ends: number[] = [];
  let groupEnd = -Infinity;
  const finish = () => {
    for (const span of group) result.set(span.index, { column: span.column, columns: ends.length });
    group = []; ends = [];
  };
  for (const span of spans) {
    if (span.start >= groupEnd) finish();
    let column = ends.findIndex(end => end <= span.start);
    if (column < 0) column = ends.length;
    ends[column] = span.end;
    span.column = column;
    group.push(span);
    groupEnd = Math.max(group.length === 1 ? -Infinity : groupEnd, span.end);
  }
  finish();
  return result;
}

/** A 24h hour (0-23, wrapped) as compact "7a"/"12p" shorthand — for `showHours`. */
function formatHour(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  const period = h < 12 ? "a" : "p";
  const displayHour = h % 12 === 0 ? 12 : h % 12;
  return `${displayHour}${period}`;
}

/**
 * Greedily break `text` into segments that each fit within `maxWidth` (per the
 * width heuristic). A single over-long word is hard-broken at the character
 * level so one token can't overflow. Returns `[text]` unchanged when it already
 * fits or `maxWidth <= 0`.
 */
function wrapText(text: string, font: string, size: number, maxWidth: number): string[] {
  if (maxWidth <= 0 || estimateTextWidth(text, font, size) <= maxWidth) return [text];
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  const out: string[] = [];
  let cur = "";
  for (const word of words) {
    const candidate = cur ? `${cur} ${word}` : word;
    if (estimateTextWidth(candidate, font, size) <= maxWidth) {
      cur = candidate;
      continue;
    }
    if (cur) out.push(cur);
    if (estimateTextWidth(word, font, size) > maxWidth) {
      // Hard-break a word longer than the whole width.
      let chunk = "";
      for (const ch of word) {
        if (chunk && estimateTextWidth(chunk + ch, font, size) > maxWidth) {
          out.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      cur = chunk;
    } else {
      cur = word;
    }
  }
  if (cur) out.push(cur);
  return out.length > 0 ? out : [text];
}

/** How far a `marker` (checkbox/bullet) pushes the text x past it. Shared by
 *  `markerFragment` (drawing) and `flowLineAdvance` (box-region wrap width). */
function markerAdvance(marker: LineMarker, size: number): number {
  if (marker === "checkbox") {
    return Math.round(size * 0.85) + Math.round(size * 0.4);
  }
  return 2 * Math.max(2, Math.round(size * 0.16)) + Math.round(size * 0.4);
}

/**
 * A leading marker drawn at local (x, baseline). Returns the SVG fragment and how
 * far to advance the text x past it. Pure shapes — no font dependency.
 */
function markerFragment(
  marker: LineMarker,
  x: number,
  baseline: number,
  size: number,
  fill: string,
): { svg: string; advance: number } {
  const advance = markerAdvance(marker, size);
  if (marker === "checkbox") {
    const box = Math.round(size * 0.85);
    const top = baseline - box; // sit the box just above the baseline
    const sw = Math.max(1, Math.round(size / 12));
    return {
      svg: `<rect x="${x}" y="${top}" width="${box}" height="${box}" rx="2" fill="none" stroke="${fill}" stroke-width="${sw}"/>`,
      advance,
    };
  }
  // bullet
  const r = Math.max(2, Math.round(size * 0.16));
  const cx = x + r;
  const cy = baseline - Math.round(size * 0.32);
  return {
    svg: `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`,
    advance,
  };
}

/** How far an `icon` (Phosphor glyph) pushes the text x past it — `0` for an
 *  unrecognized name. Shared by `iconFragment` (drawing) and `flowLineAdvance`. */
function iconAdvance(name: string, size: number): number {
  if (!PHOSPHOR_CODEPOINTS[name]) return 0;
  return Math.round(size * CHAR_WIDTH_RATIO.Phosphor) + Math.round(size * 0.3);
}

/**
 * A leading Phosphor icon glyph drawn at local (x, baseline), parallel to
 * `markerFragment` but font-rendered instead of a drawn shape. Returns an empty
 * fragment for an unrecognized name — schema validation already guarantees a known
 * key, so this is a defensive fallback only, not the primary error path.
 */
function iconFragment(
  name: string,
  x: number,
  baseline: number,
  size: number,
  fill: string,
): { svg: string; advance: number } {
  const codepoint = PHOSPHOR_CODEPOINTS[name];
  if (!codepoint) return { svg: "", advance: 0 };
  return {
    svg: `<text x="${x}" y="${baseline}" font-family="Phosphor" font-size="${size}" fill="${fill}">${escapeXml(codepoint)}</text>`,
    advance: iconAdvance(name, size),
  };
}

// Washi-block look per the 2026-07-09 decisions (spec owner: the app repo's
// design/UNDERLAY-VISUAL.md, forthcoming — onionskin#23): ~8px radius, ~0.16 tint.
const WASHI_RX = 8;
const WASHI_DEFAULT_OPACITY = 0.16;
// Block placement mirrors the app composer (UnderlaySVGComposer.swift ~455-523; onionskin#245):
// left inset 48 (past the printed hour labels), right inset 20, label padded 8 inside the tape.
const WASHI_LEFT_INSET = 48;
const WASHI_RIGHT_INSET = 20;
const WASHI_LABEL_PAD_X = 8;
/** The app draws schedule blocks and timed lines only in `schedule`/`agenda` (it treats them
 *  identically: `aiRegion(regions, ["schedule", "agenda"])`); every other region keeps the
 *  generic xPad/DEFAULT_X_PAD placement. One predicate so block and timed-line scope can't drift. */
function isAppScheduleRegion(name: string): boolean {
  return name === "schedule" || name === "agenda";
}

/**
 * A washi-tape-style duration block: a rounded, translucent-tint rect spanning
 * [y1, y2) (region-local), with the label text vertically centred inside — the same
 * centring ratio used for the printed label-slot banner text, so a block's label
 * sits consistently with every other "text inside a box" convention in this file.
 *
 * A label too long to fit the block's width on one line wraps into multiple lines
 * (reusing `wrapText`, the same greedy wrapper used for `ainotes`/`todo`), stacked and
 * vertically centred in the block. The tape always keeps its clock-true height;
 * `overflow` reports labels that cannot fit, including single-line short events.
 */
function washiBlockFragment(
  x: number,
  y1: number,
  y2: number,
  width: number,
  text: string,
  font: string,
  size: number,
  weight: number,
  textFill: string,
  blockFill: string,
  opacity: number,
  appScope: boolean = false,
): { svg: string; overflow: boolean } {
  // schedule/agenda follow the app (unrounded edges/pitch, 8px label pad); other regions keep
  // the baseline output byte-for-byte (raw numbers, rounded pitch, BANNER_PAD_X).
  const labelPadX = appScope ? WASHI_LABEL_PAD_X : BANNER_PAD_X;
  const nf = appScope ? fmtNum : (n: number) => String(n);
  const h = y2 - y1;
  const rect =
    `<rect x="${nf(x)}" y="${nf(y1)}" width="${nf(width)}" height="${nf(h)}" rx="${WASHI_RX}" ` +
    `fill="${blockFill}" fill-opacity="${opacity}"/>`;
  const innerWidth = width - labelPadX * 2;
  const segments = wrapText(text, font, size, innerWidth);
  const labelX = nf(x + labelPadX);
  let labels: string;
  let overflow: boolean;
  if (segments.length <= 1) {
    // Centre relative to the font metrics, including on a sub-hour tape.
    const labelY = Math.round(y1 + h / 2 + size * 0.32);
    labels =
      `<text x="${labelX}" y="${labelY}" font-family="${escapeXml(font)}" ` +
      `font-size="${size}" font-weight="${weight}" fill="${textFill}">${escapeXml(text)}</text>`;
    overflow = size > h;
  } else {
    const pitch = appScope ? size * 1.3 : Math.round(size * 1.3); // app uses the unrounded pitch (F5)
    const blockHeight = segments.length * pitch;
    overflow = blockHeight > h;
    const startY = y1 + h / 2 - blockHeight / 2 + pitch * 0.78; // first baseline, block vertically centred
    labels = segments
      .map((seg, i) => {
        const segY = Math.round(startY + i * pitch);
        return `<text x="${labelX}" y="${segY}" font-family="${escapeXml(font)}" ` +
          `font-size="${size}" font-weight="${weight}" fill="${textFill}">${escapeXml(seg)}</text>`;
      })
      .join("\n    ");
  }
  return { svg: `${rect}\n    ${labels}`, overflow };
}

/** Intrinsic pixel dimensions of an encoded image. */
export interface ImageDims {
  width: number;
  height: number;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Read an image's intrinsic dimensions from its header, validating the magic
 * bytes against the declared `format` along the way (so a mislabeled or corrupt
 * buffer is rejected before it's written). PNG reads the IHDR; JPEG scans for the
 * first SOF marker. Throws on an invalid/unsupported buffer.
 */
export function imageDims(buf: Uint8Array, format: "png" | "jpeg"): ImageDims {
  if (format === "png") {
    if (buf.length < 24 || !PNG_SIG.every((b, i) => buf[i] === b)) {
      throw new Error("image data is not a valid PNG (bad signature).");
    }
    const rd = (o: number) =>
      ((buf[o] << 24) | (buf[o + 1] << 16) | (buf[o + 2] << 8) | buf[o + 3]) >>> 0;
    return { width: rd(16), height: rd(20) }; // IHDR width/height, big-endian
  }
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error("image data is not a valid JPEG (bad SOI marker).");
  }
  let o = 2;
  while (o + 9 < buf.length) {
    if (buf[o] !== 0xff) {
      o++;
      continue;
    }
    const marker = buf[o + 1];
    const len = (buf[o + 2] << 8) | buf[o + 3];
    // SOF0–SOF15 carry dimensions, except the non-frame markers C4/C8/CC.
    const isSOF =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSOF) {
      return { width: (buf[o + 7] << 8) | buf[o + 8], height: (buf[o + 5] << 8) | buf[o + 6] };
    }
    o += 2 + len;
  }
  throw new Error("could not read JPEG dimensions.");
}

/**
 * A region an image floats small in stops working when the user physically interacts
 * with it — pencil-checking a habit tracker needs real size no matter how big the box
 * is, unlike a decorative accent that can legitimately stay tiny. Detected from the
 * region's own `intent` rather than a hard-coded region name (a template's `intent` is
 * free text, but "habit" is the one recurring case the shipped catalogue documents).
 */
const INTERACTIVE_IMAGE_FLOOR = 245; // px — pencil-checkable habit-tracker guideline
const INTERACTIVE_INTENT_RE = /\bhabit\b/i;

/**
 * The size `image_small_for_region` warns below for a centered image in this region —
 * a declared floor (245px, both dimensions) for a region whose `intent` marks it
 * interactive, else the default 35%-of-box heuristic. Exported so `read_page` can
 * advertise the same floor a write will warn against (page.ts), computed by this one
 * function so the advertised and enforced floors can't drift. `null` when the region
 * has no box to scale against.
 */
export function imageSizeFloor(
  region: Region,
): { width: number; height: number; interactive: boolean } | null {
  const box = imageBox(region);
  if (box.width === null || box.height === null) return null;
  if (region.intent && INTERACTIVE_INTENT_RE.test(region.intent)) {
    return { width: INTERACTIVE_IMAGE_FLOOR, height: INTERACTIVE_IMAGE_FLOOR, interactive: true };
  }
  return { width: box.width * 0.35, height: box.height * 0.35, interactive: false };
}

/**
 * The effective box for placing / sizing an *image* in a region: the region's `artSlot`
 * (a printed illustration placeholder, e.g. the header's right-side banner box) when one
 * exists, else the region's own box. Region-local coords. Only images target the art
 * slot — text placement always uses the full region box. See #45.
 */
export function imageBox(
  region: Region,
): { x: number; y: number; width: number | null; height: number | null } {
  if (region.artSlot) return { ...region.artSlot };
  return { x: 0, y: 0, width: region.width, height: region.height };
}

/**
 * What to GENERATE for a region's image box, so an orchestrator asks its image model for
 * the right shape the first time instead of discovering on device that a 2:1 banner in a
 * 2.8:1 box is height-limited to 65% of the width (the "still so tiny" failure). Surfaced
 * on `read_page` as `artBrief`; null for a region with no usable box.
 */
export function artBrief(region: Region): {
  box: { width: number; height: number };
  aspect: string;
  generateAt: { width: number; height: number };
  place: string;
} | null {
  const box = imageBox(region);
  if (box.width === null || box.height === null || box.width <= 0 || box.height <= 0) return null;
  const ratio = box.width / box.height;
  const aspect = ratio >= 1 ? `${ratio.toFixed(2)}:1` : `1:${(1 / ratio).toFixed(2)}`;
  // 2× the box for crisp rendering, capped at the 1536px guideline on the long side.
  const long = Math.min(1536, Math.round(Math.max(box.width, box.height) * 2));
  const generateAt =
    ratio >= 1
      ? { width: long, height: Math.round(long / ratio) }
      : { width: Math.round(long * ratio), height: long };
  return {
    box: { width: box.width, height: box.height },
    aspect,
    generateAt,
    place:
      `generate at ${aspect} (≈${generateAt.width}×${generateAt.height}px, subject filling the frame, ` +
      `no padding), then images[].fit:"contain"${region.artSlot ? " — it lands in the art slot" : ""}; ` +
      `a different aspect is contained (never stretched) and will leave whitespace on one axis.`,
  };
}

/** An axis-aligned rectangle, for overlap tests. */
interface Bbox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** True when two rectangles overlap by more than a shared edge (touching is OK). */
function bboxesOverlap(a: Bbox, b: Bbox): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * Region-local placement of an image from its corner/margin (or explicit x/y). Corner
 * placement resolves within the region's image box — the `artSlot` when present (so a
 * header banner lands in its illustration box, covering the dashed placeholder), else
 * the full region box. Explicit x/y stay verbatim region-local, unchanged. See #45.
 */
function placeImage(region: Region, img: ImageInput): { x: number; y: number } {
  if (img.x !== undefined || img.y !== undefined) {
    return { x: Math.round(img.x ?? 0), y: Math.round(img.y ?? 0) };
  }
  const box = imageBox(region);
  const margin = img.margin ?? 8;
  const W = box.width;
  const H = box.height;
  const w = img.width ?? 0;
  const h = img.height ?? 0;
  if (W === null || H === null) return { x: box.x + margin, y: box.y + margin }; // no box → top-left inset
  // A scaled-up fit deliberately exceeds its box: pin it to the box's right edge and top
  // so it grows leftward/downward into the region's whitespace, not off the page.
  if (img.scale !== undefined && img.scale > 1 && img.corner === undefined) {
    return { x: Math.round(box.x + W - w), y: box.y };
  }
  switch (img.corner ?? "center") {
    case "top-left":
      return { x: box.x + margin, y: box.y + margin };
    case "top-right":
      return { x: Math.round(box.x + W - w - margin), y: box.y + margin };
    case "bottom-left":
      return { x: box.x + margin, y: Math.round(box.y + H - h - margin) };
    case "bottom-right":
      return { x: Math.round(box.x + W - w - margin), y: Math.round(box.y + H - h - margin) };
    case "center":
    default:
      return { x: Math.round(box.x + (W - w) / 2), y: Math.round(box.y + (H - h) / 2) };
  }
}

/** Pixels below a ruled line to drop the text baseline, from the row pitch. */
function rowOffset(region: Region): number {
  const r = region.ruledLines;
  const pitch = r.length >= 2 ? r[1] - r[0] : 40;
  return Math.round(pitch * 0.4);
}

/**
 * How much vertical space a flow-placed (non-heading) line needs, so the cursor
 * that fixes the *next* line's baseline reserves enough room — including when
 * this line wraps into multiple continuation segments. Mirrors the render loop's
 * own wrap predicate/width math (composeAiSvg, the `effWrap`/`segments` block) so
 * the two never disagree about whether/how much a line wraps. Returns the plain
 * `lineH` for a non-wrapping line, so the common case is unchanged.
 */
function flowLineAdvance(
  region: Region,
  line: LineInput,
  sz: number,
  lineH: number,
  def: RegionDefault,
  theme: Theme,
): number {
  const effWrap = line.wrap ?? (region.width !== null && line.time === undefined);
  if (!effWrap || region.width === null) return lineH;
  const font = line.font ?? themeFontFor(theme, region.name, false) ?? def.font;
  let x = line.x ?? def.xPad ?? DEFAULT_X_PAD;
  if (line.marker) x += markerAdvance(line.marker, sz);
  else if (line.icon) x += iconAdvance(line.icon, sz);
  const maxWidth = region.width - x;
  if (maxWidth <= 0) return lineH;
  const segments = wrapText(line.text, font, sz, maxWidth);
  const subPitch = Math.round(sz * 1.3);
  return Math.max(lineH, segments.length * subPitch);
}

/**
 * Vertical baselines for an *unruled* (box) region, laid out as a top-down flow:
 * a running cursor that gives each line its height, plus extra breathing room
 * above a `heading`. This is what lets the AI stack dynamic sections (heading +
 * items, a habit list) inside a neutral box without the template pre-printing
 * them. Honours explicit `y` (kept verbatim) and legacy box `row` (an absolute
 * slot). A single plain line is vertically centred (nice for the quote).
 */
function flowBaselines(
  region: Region,
  lines: LineInput[],
  def: RegionDefault,
  theme: Theme,
): number[] {
  const first = lines.length ? (lines[0].size ?? def.size) : def.size;
  if (
    lines.length === 1 &&
    !lines[0].heading &&
    lines[0].row === undefined &&
    lines[0].y === undefined &&
    region.height
  ) {
    return [Math.round(region.height / 2 + first / 3)];
  }
  const out: number[] = [];
  let cursor = Math.round(first * 1.2); // top padding
  lines.forEach((line, i) => {
    const sz = line.size ?? def.size;
    const lineH = Math.round(sz * 1.5);
    if (line.y !== undefined) {
      out[i] = line.y; // explicit baseline — don't disturb the cursor
      return;
    }
    if (line.row !== undefined) {
      const b = Math.round(sz * 1.2) + Math.max(0, Math.floor(line.row)) * lineH;
      out[i] = b;
      cursor = b + lineH;
      return;
    }
    if (line.heading && i > 0) cursor += Math.round(sz * 0.6); // gap before a new section
    out[i] = cursor;
    // Headings reserve room for their rule; other lines reserve enough for
    // however many segments they wrap into, so the next line's baseline never
    // lands inside this line's own wrapped continuations.
    cursor += line.heading ? lineH + 10 : flowLineAdvance(region, line, sz, lineH, def, theme);
  });
  return out;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Absolute grid boundary positions for one axis. Prefers an even division of the
 * region's box (rect `span` ÷ declared `data-cols`/`data-rows` `count`) — the
 * authoritative grid — because templates may draw only the *interior* dividers as
 * `<line>`s and leave the outer edges to the box `<rect>`. Falls back to bracketing
 * the parsed interior lines with the box edges, then to the raw lines alone.
 */
function gridBounds(
  start: number,
  span: number | null,
  count: number | null,
  interior: number[],
): number[] {
  if (span !== null && count !== null && count >= 1) {
    const out: number[] = [];
    for (let i = 0; i <= count; i++) out.push(Math.round(start + (span * i) / count));
    return out;
  }
  const pts = [...interior];
  if (span !== null) pts.push(start, start + span);
  // Dedupe near-coincident points (a template that drew edges *and* a rect).
  const uniq: number[] = [];
  for (const v of [...new Set(pts.map((p) => Math.round(p)))].sort((a, b) => a - b)) {
    if (uniq.length === 0 || v - uniq[uniq.length - 1] > 1) uniq.push(v);
  }
  return uniq;
}

/**
 * Lay a month's day cells onto a gridded region. Per day: a `<rect
 * data-date="YYYY-MM-DD" fill="none">` covering the cell (the app's tap-to-day
 * target) + a themed day number, plus an optional event label. Returns SVG fragments
 * in LOCAL coordinates (the caller wraps them in the region's translate group, so
 * we subtract the region origin from the absolute grid boundaries).
 */
function composeCalendar(
  region: Region,
  spec: CalendarSpec,
  theme: Theme,
  onDroppedDays?: (days: number[]) => void,
): string[] {
  const m = /^(\d{4})-(\d{2})$/.exec(spec.month.trim());
  if (!m) throw new Error(`calendar.month must be "YYYY-MM", got "${spec.month}".`);
  const year = Number(m[1]);
  const month = Number(m[2]); // 1-12
  if (month < 1 || month > 12) {
    throw new Error(`calendar.month has an invalid month: "${spec.month}".`);
  }

  // Derive the full cell grid from the box + declared rows/cols (robust to
  // templates that only draw interior divider lines — see gridBounds).
  const cols = gridBounds(region.x, region.width, region.cols, region.colLines);
  const rows = gridBounds(region.y, region.height, region.rows, region.ruledLines);
  if (cols.length < 2 || rows.length < 2) {
    throw new Error(
      `Region "${region.name}" is not a grid (needs a box with data-cols/data-rows, ` +
        `or column + row lines). Calendar layout requires a gridded month template.`,
    );
  }
  const nCols = cols.length - 1; // expected 7 (Sun–Sat)
  const nRows = rows.length - 1; // expected 6 week bands

  // Sunday-start grid (the template headers are SUN…SAT).
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=Sun
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const numFont = spec.numberFont ?? "Mulish";
  const numSize = spec.numberSize ?? 18;
  const numWeight = spec.numberWeight ?? 600;
  // Calendar day numbers are text → the override is floored (Rule 1).
  const fill = spec.fill !== undefined ? floorTextFill(spec.fill) : theme.accent;
  const byDay = new Map((spec.days ?? []).map((d) => [d.day, d]));

  const parts: string[] = [];
  const droppedDays: number[] = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const index = firstDow + day - 1;
    const col = index % 7;
    const row = Math.floor(index / 7);
    if (col >= nCols || row >= nRows) {
      // Outside the printed grid (e.g. a 5-row grid on a 6-week month) — skip, but
      // tell the caller which days went missing rather than losing them silently.
      droppedDays.push(day);
      continue;
    }

    const left = Math.round(cols[col] - region.x);
    const top = Math.round(rows[row] - region.y);
    const cellW = Math.round(cols[col + 1] - cols[col]);
    const cellH = Math.round(rows[row + 1] - rows[row]);
    const date = `${year}-${pad2(month)}-${pad2(day)}`;

    // Tap target: a transparent rect the app maps to that day's page.
    parts.push(
      `    <rect x="${left}" y="${top}" width="${cellW}" height="${cellH}" ` +
        `fill="none" data-date="${date}"/>`,
    );
    // Day number, top-left of the cell.
    const nx = left + 8;
    const ny = top + numSize + 4;
    parts.push(
      `    <text x="${nx}" y="${ny}" font-family="${escapeXml(numFont)}" ` +
        `font-size="${numSize}" font-weight="${numWeight}" fill="${fill}">${day}</text>`,
    );
    // Optional event label under the number.
    const entry = byDay.get(day);
    if (entry?.text) {
      const efont = entry.font ?? "Mulish";
      const esize = entry.size ?? 12;
      const eweight = entry.weight ?? 500;
      const efill = entry.fill ?? fill;
      parts.push(
        `    <text x="${nx}" y="${ny + esize + 6}" font-family="${escapeXml(efont)}" ` +
          `font-size="${esize}" font-weight="${eweight}" fill="${efill}">${escapeXml(entry.text)}</text>`,
      );
    }
  }
  if (droppedDays.length > 0) onDroppedDays?.(droppedDays);
  return parts;
}

/** Result of composing an ai.svg: the document plus any non-fatal fit warnings. */
export type WarningSeverity = "info" | "warning";

export interface WarningDetail {
  code: string;
  severity: WarningSeverity;
  message: string;
  region?: string;
}

export interface ComposeResult {
  svg: string;
  /** Heuristic placement warnings (overflow, too many lines) — never fatal. */
  warnings: string[];
  /** Structured companion to `warnings` for unattended callers. */
  warningDetails: WarningDetail[];
}

/**
 * Compose a complete ai.svg document from structured region input, positioning
 * each line using the parsed region geometry. Throws if a region name is unknown.
 * Returns the SVG plus non-fatal `warnings` (estimated overflow, more lines than
 * ruled rows) so an unattended caller can catch a bad layout before shipping it.
 * `templateName` (the page's `manifest.template`) is advisory — it powers
 * template-specific warnings like the printed-checkbox rule. `underneath` is what a merge
 * leaves on the page, so the warnings judge the page as it will be.
 */
export function composeAiSvg(
  size: [number, number],
  inputs: RegionInput[],
  regions: Region[],
  themeInput?: ThemeInput | string,
  templateName?: string,
  underneath?: Underneath,
): ComposeResult {
  const { theme, warnings: themeWarnings } = resolveTheme(themeInput);
  const byName = new Map(regions.map((r) => [r.name, r]));
  const [w, h] = size;
  const parts: string[] = [
    `<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">`,
  ];
  const warnings: string[] = [...themeWarnings];
  const warningDetails: WarningDetail[] = themeWarnings.map((message) => ({
    code: "theme_palette_fallback",
    severity: "info",
    message,
  }));
  const warn = (
    code: string,
    message: string,
    severity: WarningSeverity = "warning",
    region?: string,
  ) => {
    warnings.push(message);
    warningDetails.push({ code, severity, message, ...(region ? { region } : {}) });
  };
  // Banner heading colours cycle across the whole page so sections read distinctly.
  let bannerIdx = 0;
  /**
   * The label colour for a banner pill. A theme's own banners are design-reviewed
   * constants banded for white text, so they keep `theme.bannerText` untouched. A
   * CALLER's `labelFill` / heading `fill` is an arbitrary hex that used to be dropped
   * behind hard-coded white — a pale one gave an invisible label at ~1:1 and no warning
   * (issue #37). Their colour still lands verbatim on the pill (Rule 1: raw hex is
   * fills-only); the text moves to whichever candidate reads on it, and if neither
   * clears the floor the unattended caller gets told rather than shipping a broken page.
   */
  const pillLabelColor = (pill: string, callerSupplied: boolean, regionName: string): string => {
    if (!callerSupplied) return theme.bannerText;
    let picked;
    try {
      picked = pillTextHex(pill, theme.bannerText, theme.text);
    } catch {
      return theme.bannerText; // not a hex we can parse — leave the pill text as the theme's
    }
    if (!picked.clears) {
      warn(
        "banner_label_contrast",
        `region "${regionName}": banner label on fill ${pill} reaches only ` +
          `${contrastRatioHex(pill, picked.hex).toFixed(1)}:1 — under the 4.5:1 floor. ` +
          `Use a darker or lighter fill so the label reads.`,
        "warning",
        regionName,
      );
    }
    return picked.hex;
  };

  for (const input of inputs) {
    const region = byName.get(input.region);
    if (!region) {
      const valid = [...byName.keys()].join(", ");
      throw new Error(
        `Unknown region "${input.region}". This page exposes: ${valid || "(none)"}.`,
      );
    }
    const bodyKinds = [
      input.lines !== undefined ? "lines" : null,
      input.calendar !== undefined ? "calendar" : null,
      input.svg !== undefined ? "svg" : null,
      input.habits !== undefined ? "habits" : null,
    ].filter(Boolean);
    if (input.habits === true) {
      throw new Error(
        `Region "${input.region}": \`habits: true\` must be resolved to the settings list ` +
          `before compose (write_underlay does this; pass the names directly here).`,
      );
    }
    if (bodyKinds.length > 1) {
      throw new Error(
        `Region "${input.region}": provide only one of \`lines\`, \`calendar\`, \`habits\`, or ` +
          `\`svg\` (got ${bodyKinds.join(" + ")}).`,
      );
    }
    parts.push(
      `  <g transform="translate(${region.x},${region.y})" data-region="${region.name}">`,
    );
    // Region title banner, in the margin just above the box (never consumes a row).
    // When the template prints a dashed label slot (region.labelSlot), aim the banner
    // at it instead of the default margin position — banner style fills the slot's box
    // exactly; underline style just anchors its text off the slot's origin (it draws no
    // box of its own, so there's nothing to stretch).
    // A habits region with a printed `label-habits` slot titles itself the way the
    // on-device composer does ("Habits", plain) unless the caller passed a label (#50).
    const effLabel =
      input.label ?? (Array.isArray(input.habits) && region.labelSlot ? "Habits" : undefined);
    const effLabelStyle = input.labelStyle ?? (input.label === undefined && effLabel ? "plain" : "theme");
    if (effLabel) {
      const lsize = 15;
      const slot = region.labelSlot;
      const lw = bannerLabelWidth(effLabel, lsize);
      const labelFont = themeFontFor(theme, region.name, true) ?? "Mulish";
      // A printed slot sits inside the region's authored space, so it can't be
      // off-page by construction — only check the fallback margin placement.
      if (!slot && region.y - 12 - lsize < 0) {
        warn(
          "label_above_page",
          `region "${region.name}": label "${truncate(effLabel)}" may sit above the page top.`,
          "warning",
          region.name,
        );
      }
      const lx = slot ? slot.x : DEFAULT_X_PAD;
      const ly = slot ? slot.y + slot.height - Math.round(slot.height * 0.28) : -12;
      if (effLabelStyle === "plain") {
        // Composer parity (`UnderlaySVGComposer.sectionLabel`): uppercase Mulish 12 / 700
        // in the accent, anchored at the slot's origin — no pill, no rule.
        const px = slot ? slot.x + 2 : DEFAULT_X_PAD;
        const py = slot ? slot.y + (slot.height > 0 ? Math.min(slot.height - 4, 16) : 16) : -12;
        const pfill = input.labelFill !== undefined ? floorTextFill(input.labelFill) : theme.accent;
        parts.push(
          `    <text x="${px}" y="${py}" font-family="Mulish" font-size="12" font-weight="700" ` +
            `fill="${pfill}">${escapeXml(effLabel.toUpperCase())}</text>`,
        );
      } else if (theme.headingStyle === "banner") {
        const padX = BANNER_PAD_X;
        const bh = slot ? slot.height : Math.round(lsize * 1.15) + 6;
        const by = slot ? slot.y : ly - Math.round(lsize * 0.82) - 3;
        // A printed label slot is a starting anchor, not a clipping mask. Long labels
        // used to keep the slot's authored width, leaving the text hanging outside the
        // pill (and, on device, looking cropped). Expand within the region when there
        // is room; only reduce the type size when the label is genuinely wider than
        // the whole region.
        const regionMax = region.width !== null ? Math.max(slot?.width ?? 0, region.width - lx) : null;
        const available = regionMax === null ? null : Math.max(1, regionMax - padX * 2);
        const labelSize = available !== null && lw > available
          ? Math.max(11, Math.floor(available / (effLabel.length * 0.82)))
          : lsize;
        const fittedWidth = bannerLabelWidth(effLabel, labelSize);
        const bw = slot
          ? Math.min(regionMax ?? Math.max(slot.width, fittedWidth + padX * 2), Math.max(slot.width, fittedWidth + padX * 2))
          : fittedWidth + padX * 2;
        const color = input.labelFill ?? theme.banners[bannerIdx % theme.banners.length];
        bannerIdx++;
        const labelText = pillLabelColor(color, input.labelFill !== undefined, region.name);
        parts.push(
          `    <rect x="${lx}" y="${by}" width="${bw}" height="${bh}" rx="6" fill="${color}"/>`,
        );
        parts.push(
          `    <text x="${lx + padX}" y="${ly}" font-family="${escapeXml(labelFont)}" font-size="${labelSize}" ` +
            `font-weight="800" letter-spacing="0.1em" fill="${labelText}">${escapeXml(effLabel)}</text>`,
        );
      } else {
        const lfill = input.labelFill !== undefined ? floorTextFill(input.labelFill) : theme.text;
        parts.push(
          `    <text x="${lx}" y="${ly}" font-family="${escapeXml(labelFont)}" font-size="${lsize}" ` +
            `font-weight="800" letter-spacing="0.1em" fill="${lfill}">${escapeXml(effLabel)}</text>`,
        );
        parts.push(
          `    <line x1="${lx}" y1="${ly + 4}" x2="${lx + lw + 18}" y2="${ly + 4}" ` +
            `stroke="${lfill}" stroke-width="1.5" opacity="0.5"/>`,
        );
      }
    }
    // Images paint first (background); text/calendar lands on top. Their region-local
    // rects are kept so the text pass can flag a line that runs under one (#27).
    const imageRects: Array<Bbox & { flagged: boolean }> = [];
    for (const img of input.images ?? []) {
      if (!img.href || !img.width || !img.height) continue;
      const { x, y } = placeImage(region, img);
      imageRects.push({ x, y, w: img.width, h: img.height, flagged: false });
      const op = img.opacity !== undefined ? ` opacity="${img.opacity}"` : "";
      parts.push(
        `    <image href="${escapeXml(img.href)}" x="${x}" y="${y}" ` +
          `width="${img.width}" height="${img.height}"${op}/>`,
      );
      if (
        region.width !== null &&
        region.height !== null &&
        (img.scale === undefined || img.scale <= 1) &&
        (x < 0 || y < 0 || x + img.width > region.width || y + img.height > region.height)
      ) {
        warn(
          "image_overflow",
          `region "${region.name}": image (${img.width}×${img.height}) may extend past ` +
            `the ${region.width}×${region.height} region box.`,
          "warning",
          region.name,
        );
      }
      // The inverse failure: a sticker shrunk so far into a big box it stops working
      // (a habits tracker the user can't pencil-check, a banner floating lost in its
      // slot). Only for center/default placement — an explicit corner or x/y reads
      // as a deliberate small accent and stays quiet.
      const centered =
        img.x === undefined && img.y === undefined && (img.corner === undefined || img.corner === "center");
      const floor = imageSizeFloor(region);
      // A `fit` image was sized against the box on purpose (native aspect, contained) —
      // that's the good case, never "too small" (#47).
      if (centered && img.fit === undefined && floor && img.width < floor.width && img.height < floor.height) {
        const guidance = floor.interactive
          ? `content the user interacts with (a habit tracker) needs real size (~${INTERACTIVE_IMAGE_FLOOR}px tall to pencil-check)`
          : "size it toward the box, or corner-place it if it's meant as a small accent";
        warn(
          "image_small_for_region",
          `region "${region.name}": image (${img.width}×${img.height}) floats small in the ` +
            `middle of the ${region.width}×${region.height} box — floor is ` +
            `${Math.round(floor.width)}×${Math.round(floor.height)}; ${guidance}.`,
          "info",
          region.name,
        );
      }
      // A `fit` image whose source aspect fights the box fills one axis and leaves the other
      // mostly empty — the art "reads tiny" though it was sized correctly. Say what to
      // generate instead (the box's own aspect) rather than let it ship quietly.
      if (img.fit !== undefined && (img.scale ?? 1) <= 1) {
        const fb = imageBox(region);
        if (fb.width !== null && fb.height !== null && fb.width > 0 && fb.height > 0) {
          const fillW = img.width / fb.width;
          const fillH = img.height / fb.height;
          if (Math.min(fillW, fillH) < 0.75) {
            const brief = artBrief(region);
            warn(
              "image_underfills_box",
              `region "${region.name}": image (${img.width}×${img.height}) fills only ` +
                `${Math.round(Math.min(fillW, fillH) * 100)}% of the ${fb.width}×${fb.height} box's ` +
                `${fillW < fillH ? "width" : "height"} — its aspect doesn't match the box. ` +
                `Generate art at ${brief?.aspect ?? "the box aspect"} (≈${brief?.generateAt.width}×${brief?.generateAt.height}px) ` +
                `so it fills the box, or add \`scale\` to let it overflow.`,
              "info",
              region.name,
            );
          }
        }
      }
      // Absolute placement (region origin + local offset) for page/cross-region checks.
      const absX = region.x + x;
      const absY = region.y + y;
      const iw = img.width;
      const ih = img.height;
      // Off the page: catches a negative-y sticker pushed up into the date/chrome band.
      const off: string[] = [];
      if (absX < 0) off.push(`left (x=${Math.round(absX)})`);
      if (absY < 0) off.push(`top (y=${Math.round(absY)})`);
      if (absX + iw > w) off.push(`right (x=${Math.round(absX + iw)} > ${w})`);
      if (absY + ih > h) off.push(`bottom (y=${Math.round(absY + ih)} > ${h})`);
      if (off.length > 0) {
        warn(
          "image_off_page",
          `region "${region.name}": image (${iw}×${ih}) extends past the page ` +
            `${w}×${h} — ${off.join(", ")}.`,
          "warning",
          region.name,
        );
      }
      // Cross-region overlap: catches a sticker dropped on top of another region's
      // content (e.g. the habit sticker over the schedule, or over the date header).
      // Names the overlapped region + its fill so an unattended caller can react.
      const imgBox: Bbox = { x: absX, y: absY, w: iw, h: ih };
      for (const other of regions) {
        if (other.name === region.name) continue;
        if (other.width === null || other.height === null) continue;
        // A pocket nested inside a bigger region (the accent pocket inside the header
        // band, catalogue 16) overlaps its host by construction — not a collision.
        if (
          region.width !== null &&
          region.height !== null &&
          region.x >= other.x &&
          region.y >= other.y &&
          region.x + region.width <= other.x + other.width &&
          region.y + region.height <= other.y + other.height
        ) {
          continue;
        }
        if (bboxesOverlap(imgBox, { x: other.x, y: other.y, w: other.width, h: other.height })) {
          warn(
            "image_overlaps_region",
            `region "${region.name}": image (${iw}×${ih}) overlaps region ` +
              `"${other.name}" (${other.fill}) — a sticker should not cover another region.`,
            "warning",
            region.name,
          );
        }
      }
    }
    // Pictures a merge keeps here are drawn by `mergeRegions`; text still has to avoid them.
    const keptPictures = underneath?.pictures.get(region.name) ?? [];
    for (const picture of keptPictures) {
      const box = pictureBox(picture);
      if (box) imageRects.push({ ...box, flagged: false });
    }
    const hasPicture = imageRects.length > 0 || keptPictures.length > 0;
    // The template prints an art placeholder here and this write fills the region with
    // text but no image — the dashed box ships empty under/next to the copy (#25). Info:
    // an orchestrator that meant "no banner today" can ignore it.
    if (region.artSlot && !hasPicture && (input.lines?.length ?? 0) > 0) {
      warn(
        "art_slot_unfilled",
        `region "${region.name}": the template prints a ${region.artSlot.width}×${region.artSlot.height} ` +
          `art box here and nothing fills it — the dashed placeholder will show. Give this ` +
          `region an \`images\` entry (fit:"contain") or accept the empty box.`,
        "info",
        region.name,
      );
    }
    // Whether the `showHours` gutter actually reached the page. `showHours` on its own is
    // a legitimate write, so it has to count toward "drew something" below — but only when
    // labels were really emitted; a showHours that no-op'd (no ruled rows, no resolvable
    // startHour) has its own info warning and IS still an empty region.
    let hourLabelsDrawn = false;
    if (input.svg !== undefined) {
      // Raw fragment, emitted verbatim inside the region group (escape hatch) — except
      // a nested <svg>, which the renderer can't position, becomes a <g transform> (#64).
      const unwrapped = unwrapNestedSvg(input.svg.trim(), { skipRoot: false });
      const frag = unwrapped.svg;
      if (unwrapped.count > 0) {
        warn(
          "nested_svg_unwrapped",
          `region "${region.name}": ${unwrapped.count} nested <svg> rewritten to <g transform> — ` +
            `the app renderer ignores a nested svg's x/y/width/height/viewBox.`,
          "info",
          region.name,
        );
      }
      if (frag) {
        const tspans = scanRawSvgTspans(frag);
        if (tspans.styled.length > 0) {
          warn(
            "raw_svg_tspan_attrs",
            `region "${region.name}": <tspan> carries ${tspans.styled.join(", ")} — the app ` +
              `honours only x/y/dy on a tspan; per-line font/fill/anchor is ignored (the ` +
              `<text>'s own attributes apply to every line).`,
            "warning",
            region.name,
          );
        }
        if (tspans.unpositioned > 0) {
          warn(
            "raw_svg_tspan_unpositioned",
            `region "${region.name}": ${tspans.unpositioned} <tspan> without x/y/dy — not a ` +
              `line break; its text flattens into the parent run with a space.`,
            "info",
            region.name,
          );
        }
        const unsupported = scanRawSvgElements(frag);
        if (unsupported.length > 0) {
          warn(
            "raw_svg_unsupported_element",
            `region "${region.name}": raw svg uses unsupported element(s) for the app ` +
              `renderer: ${unsupported.join(", ")}.`,
            "warning",
            region.name,
          );
        }
        parts.push(`    ${frag}`);
      }
    } else if (Array.isArray(input.habits)) {
      // Composer-parity habits block (#50; `UnderlaySVGComposer.habitsGroup`): one row per
      // habit, a square checkbox + the name, region-local. Geometry mirrors the app so a
      // page authored here and one authored on device look the same.
      const hSize = 14;
      const hLineH = Math.round(hSize * 1.5); // 21
      const hBox = Math.round(hSize * 0.9); // 13
      const hLabelX = 6 + hBox + 7; // 26
      let hy = 18;
      let drawn = 0;
      for (const name of input.habits) {
        if (region.height !== null && hy > region.height) break;
        parts.push(
          `    <rect x="6" y="${hy - hBox}" width="${hBox}" height="${hBox}" rx="2" ` +
            `fill="none" stroke="${theme.text}" stroke-width="1"/>`,
        );
        parts.push(
          `    <text x="${hLabelX}" y="${hy}" font-family="Mulish" font-size="${hSize}" ` +
            `font-weight="500" fill="${theme.text}">${escapeXml(name)}</text>`,
        );
        hy += hLineH;
        drawn++;
      }
      if (drawn < input.habits.length) {
        warn(
          "habits_overflow",
          `region "${region.name}": ${input.habits.length - drawn} of ${input.habits.length} ` +
            `habits don't fit the ${region.height}px box — only the first ${drawn} drawn.`,
          "warning",
          region.name,
        );
      }
      if (region.name !== "habits") {
        warn(
          "habits_region_name",
          `region "${region.name}": the habits block is meant for a region named "habits" ` +
            `(the on-device composer only renders habits there) — drawn here as asked.`,
          "info",
          region.name,
        );
      }
    } else if (input.calendar) {
      parts.push(
        ...composeCalendar(region, input.calendar, theme, (days) => {
          warn(
            "calendar_days_outside_grid",
            `region "${region.name}": day(s) ${days.join(", ")} fall outside the printed ` +
              `${region.cols ?? "?"}×${region.rows ?? "?"} grid and were not drawn.`,
            "warning",
            region.name,
          );
        }),
      );
    } else {
      const def = REGION_DEFAULTS[region.name] ?? FALLBACK_DEFAULT;
      const lines = input.lines ?? [];
      // A handwriting region wants the AI to scaffold (a heading/prompt, corner art),
      // not fill its writing area. Headings are scaffolding; any other line is body.
      if (region.fill === "ink") {
        const body = lines.filter((l) => !l.heading).length;
        if (body > 0) {
          warn(
            "ink_region_filled",
            `region "${region.name}" is a handwriting surface (fill=ink) — expected ` +
              `scaffolding (a heading/prompt or corner art) only, not ${body} body line(s).`,
            "warning",
            region.name,
          );
        }
      }
      // (No shipped template prints its own checkboxes — re-verified 2026-08-20 against
      // catalogue 14, #44 — so the old `printed_checkboxes` warning, keyed on template id,
      // is retired: authors always draw `marker: "checkbox"` on to-do lines.)
      // Body text uses the theme's ink; the ainotes box uses its serif colour
      // (quote/affirmation are legacy aliases for it).
      const baseFill =
        region.name === "ainotes" || region.name === "quote" || region.name === "affirmation"
          ? theme.serif
          : theme.text;
      // Schedule anchoring falls back to the template's own grid (`data-start-hour` /
      // `data-rows-per-hour`, parsed onto the region) when the caller omits them, so a
      // `time` write needs no caller startHour; an explicit per-call value still wins.
      const effStartHour = input.startHour ?? region.startHour ?? undefined;
      const rowsPerHour =
        input.rowsPerHour && input.rowsPerHour > 0
          ? input.rowsPerHour
          : region.rowsPerHour && region.rowsPerHour > 0
            ? region.rowsPerHour
            : 1;
      // Optional server-stamped hour gutter for a timed grid whose template prints
      // no hour numbers (an agenda-style schedule) — a no-op info warning, not a
      // dropped-content warning, since it never touches authored lines.
      if (input.showHours) {
        if (region.ruledLines.length === 0) {
          warn(
            "time_unruled_region",
            `region "${region.name}": showHours requested but the region has no ruled rows.`,
            "info",
            region.name,
          );
        } else if (effStartHour === undefined) {
          warn(
            "time_missing_start_hour",
            `region "${region.name}": showHours requested but no startHour was set ` +
              `(neither the call nor the template's data-start-hour).`,
            "info",
            region.name,
          );
        } else {
          region.ruledLines.forEach((lineY, idx) => {
            if (idx % rowsPerHour !== 0) return; // only whole-hour rows on a half-hour+ grid
            const hour = Math.floor(effStartHour + idx / rowsPerHour);
            const ly = Math.round(lineY - region.y + rowOffset(region));
            parts.push(
              `    <text x="4" y="${ly}" font-family="Mulish" font-size="11" font-weight="700" ` +
                `fill="${theme.text}" opacity="0.55">${formatHour(hour)}</text>`,
            );
            hourLabelsDrawn = true;
          });
        }
      }
      // All regions default to top-down flow so AI content sits in the white space
      // above/between the ruled lines, leaving the lines free for the user's ink.
      // A line with an explicit `row` or `time` still snaps to the ruled grid.
      const flowBases = flowBaselines(region, lines, def, theme);
      // First baseline of every non-heading `lines[]` entry so far (row_collision, #30).
      const baselineOwners: { y: number; size: number; text: string }[] = [];
      let handwritingWarned = false;
      // `accent` is the catalogue's universal decorative pocket — "one sticker or tiny
      // drawing, never text, ok to leave empty" (#49).
      if (region.name === "accent" && lines.length > 0) {
        warn(
          "accent_text",
          `region "accent": ${lines.length} text line(s) given — the accent pocket is for one ` +
            `small sticker/drawing, never text (drawn anyway; consider an \`images\` entry).`,
          "warning",
          region.name,
        );
      }
      // Header composition parity (#48): when art fills the header's slot, the date /
      // eyebrow text must clear it — the composer reserves the slot plus 12px.
      const artClearX =
        region.artSlot && hasPicture ? region.artSlot.x - 12 : null;
      const lanes = scheduleLanes(lines, effStartHour, rowsPerHour, region.ruledLines.length - 1);
      lines.forEach((line, i) => {
        const size = line.size ?? def.size;
        const font = line.font ?? themeFontFor(theme, region.name, !!line.heading) ?? def.font;
        // #29: AI body copy is clean UI type — ≥13px, and not a handwriting face (Caveat/
        // Fredoka read as the user's ink layer). Both are advisory; an explicit per-line
        // `font`/`size` or `fontPersonality: "handwritten"` still wins.
        if (!line.heading && size < MIN_BODY_TEXT_SIZE) {
          warn(
            "text_too_small",
            `region "${region.name}": line "${truncate(line.text)}" is ${size}px — body text ` +
              `below ${MIN_BODY_TEXT_SIZE}px is hard to read on the iPad; use ≥${MIN_BODY_TEXT_SIZE}.`,
            "warning",
            region.name,
          );
        }
        if (
          !line.heading &&
          !handwritingWarned &&
          HANDWRITING_FONTS.has(font) &&
          BODY_COPY_REGION_RE.test(region.name)
        ) {
          handwritingWarned = true;
          warn(
            "handwriting_body_font",
            `region "${region.name}": body copy is set in ${font}, which reads as the user's ` +
              `handwriting layer — AI planner content is clearest in Mulish (the default). ` +
              `Pass \`fontPersonality: "clean"\` or a per-line \`font\` if this wasn't intended.`,
            "info",
            region.name,
          );
        }
        const weight = line.weight ?? def.weight;
        const fill = line.fill !== undefined ? floorTextFill(line.fill) : baseFill;
        // Inset at least past the template's printed hour-label gutter (#44).
        let x = line.x ?? Math.max(def.xPad ?? DEFAULT_X_PAD, region.gutterX ?? 0);

        // A washi-tape duration block: `time` + (`endTime`/`durationMin`) draws a
        // rounded, tinted rect spanning start->end rows instead of a single baseline —
        // a fundamentally different draw (a span + centred label, not a baseline text
        // run), so it's resolved and drawn here, then returns early for this line.
        if (
          line.time !== undefined &&
          line.y === undefined &&
          line.row === undefined &&
          (line.endTime !== undefined || line.durationMin !== undefined)
        ) {
          if (region.ruledLines.length === 0 || region.width === null) {
            warn(
              "time_unruled_region",
              `region "${region.name}": block "${truncate(line.text)}" has a time but the ` +
                `region has no ruled rows or usable width — block not drawn.`,
              "warning",
              region.name,
            );
            return;
          }
          if (effStartHour === undefined) {
            warn(
              "time_missing_start_hour",
              `region "${region.name}": block "${truncate(line.text)}" has time "${line.time}" ` +
                `but no startHour was set (neither the call nor the template's ` +
                `data-start-hour) — block not drawn.`,
              "warning",
              region.name,
            );
            return;
          }
          const endTimeStr = line.endTime ?? addMinutes(line.time, line.durationMin!);
          let r1 = rowForTime(line.time, effStartHour, rowsPerHour);
          let r2 = rowForTime(endTimeStr, effStartHour, rowsPerHour);
          const maxIdx = region.ruledLines.length - 1;
          if (r1 < 0 || r1 > maxIdx || r2 < 0 || r2 > maxIdx) {
            warn(
              "washi_block_clamped",
              `region "${region.name}": block "${truncate(line.text)}" (${line.time}–${endTimeStr}) ` +
                `extends past the ${region.ruledLines.length}-row grid — clamped to fit.`,
              "warning",
              region.name,
            );
            r1 = Math.min(Math.max(0, r1), maxIdx);
            r2 = Math.min(Math.max(0, r2), maxIdx);
          }
          if (r2 <= r1 && r1 >= maxIdx) {
            // The one geometry no block fits: the event starts on the grid's last
            // ruled line, so there is no next line to span to. The event must still
            // appear — fall through to the normal time-anchored text line.
            warn(
              "washi_block_zero_duration",
              `region "${region.name}": block "${truncate(line.text)}" (${line.time}–${endTimeStr}) ` +
                `starts on the grid's last ruled line — drawn as a plain time line instead.`,
              "info",
              region.name,
            );
          } else {
            const appScope = isAppScheduleRegion(region.name);
            if (r2 <= r1) {
              // Invalid/non-positive ranges retain the legacy visible fallback and
              // warning. Valid short events always keep both exact endpoints.
              // schedule/agenda: the app floors the start row first (F7 floor).
              if (appScope) r1 = Math.floor(r1);
              r2 = r1 + 1;
              if (r2 > maxIdx) {
                r2 = maxIdx;
                r1 = maxIdx - 1;
              }
              warn(
                "washi_block_min_height",
                `region "${region.name}": block "${truncate(line.text)}" (${line.time}–${endTimeStr}) ` +
                  `is shorter than one schedule-line interval — drawn at the one-interval minimum.`,
                "info",
                region.name,
              );
            }
            // schedule/agenda: exact-minute edges, no rounding (app parity, F4); others rounded.
            const y1 = appScope ? ruledY(region, r1) - region.y : Math.round(ruledY(region, r1) - region.y);
            const y2 = appScope ? ruledY(region, r2) - region.y : Math.round(ruledY(region, r2) - region.y);
            // Never start left of the template's printed hour-label gutter (#44).
            const lane = lanes.get(i) ?? { column: 0, columns: 1 };
            const insetX = appScope
              ? Math.max(WASHI_LEFT_INSET, region.gutterX ?? 0)
              : Math.max(def.xPad ?? DEFAULT_X_PAD, region.gutterX ?? 0);
            const baseX = line.x ?? insetX;
            // Use one shared left edge for a collision group even if an individual
            // line supplied x; otherwise custom offsets could reintroduce overlap.
            const left = lane.columns > 1 ? insetX : baseX;
            // Right inset (schedule/agenda) is the app's fixed 20, not a second helping of the schedule's
            // wide LEFT gutter (reserved for the printed hour labels).
            const available = Math.max(0, region.width - left - (appScope ? WASHI_RIGHT_INSET : DEFAULT_X_PAD));
            const gap = lane.columns > 1 ? Math.min(6, available / (lane.columns * 2)) : 0;
            const bw = Math.max(0, (available - gap * (lane.columns - 1)) / lane.columns);
            const bx = left + lane.column * (bw + gap);
            const block = washiBlockFragment(
              bx,
              y1,
              y2,
              bw,
              line.text,
              font,
              size,
              weight,
              fill,
              line.blockFill ?? theme.washiTint ?? theme.accent,
              line.blockOpacity ?? WASHI_DEFAULT_OPACITY,
              appScope,
            );
            parts.push(`    ${block.svg}`);
            if (block.overflow) {
              warn(
                "washi_block_label_overflow",
                `region "${region.name}": block "${truncate(line.text)}" (${line.time}–${endTimeStr}) ` +
                  `label is too long for the block even wrapped — may overrun.`,
                "warning",
                region.name,
              );
            }
            return;
          }
        }
        if (
          line.time === undefined &&
          (line.endTime !== undefined || line.durationMin !== undefined)
        ) {
          warn(
            "washi_block_missing_start",
            `region "${region.name}": line "${truncate(line.text)}" has \`endTime\`/` +
              `\`durationMin\` but no \`time\` start — ignored.`,
            "warning",
            region.name,
          );
        }

        // Resolve a clock time to a ruled row (precedence: y > row > time). The row is
        // fractional for a sub-hour time (#32) — `ruledY` interpolates it below.
        let effLine = line;
        let rowFromTime = false;
        if (line.time !== undefined && line.y === undefined && line.row === undefined) {
          if (region.ruledLines.length === 0) {
            warn(
              "time_unruled_region",
              `region "${region.name}": line "${truncate(line.text)}" has a time but the ` +
                `region has no ruled rows — time ignored.`,
              "warning",
              region.name,
            );
          } else if (effStartHour === undefined) {
            warn(
              "time_missing_start_hour",
              `region "${region.name}": line "${truncate(line.text)}" has time "${line.time}" ` +
                `but no startHour was set (neither the call nor the template's ` +
                `data-start-hour) — placed by order instead.`,
              "warning",
              region.name,
            );
          } else {
            const r = rowForTime(line.time, effStartHour, rowsPerHour);
            if (r < 0 || r > region.ruledLines.length - 1) {
              warn(
                "time_outside_grid",
                `region "${region.name}": time "${line.time}" falls outside the ` +
                  `${region.ruledLines.length}-row grid — pinned to the nearest edge.`,
                "warning",
                region.name,
              );
            }
            effLine = { ...line, row: r };
            rowFromTime = true;
            // Plain point-in-time schedule line: the app starts it at 48, not 52 (F6).
            if (line.x === undefined && isAppScheduleRegion(region.name)) {
              x = Math.max(WASHI_LEFT_INSET, region.gutterX ?? 0);
            }
          }
        }

        // Baseline: explicit y > ruled snap (when `row`/`time` set) > flow default.
        let y: number;
        if (effLine.y !== undefined) {
          y = effLine.y;
        } else if (effLine.row !== undefined && region.ruledLines.length > 0) {
          const maxIdx = region.ruledLines.length - 1;
          if (!rowFromTime && (effLine.row < 0 || effLine.row > maxIdx)) {
            // Don't fold an out-of-range row onto the last rule silently — that's how
            // 30 lines into a 15-row grid piled 16 strings onto one baseline (#30).
            warn(
              "row_out_of_range",
              `region "${region.name}": line "${truncate(line.text)}" asks for row ` +
                `${effLine.row} but the grid has rows 0–${maxIdx} — clamped to row ` +
                `${Math.min(Math.max(0, effLine.row), maxIdx)}.`,
              "warning",
              region.name,
            );
          }
          const localRuled = ruledY(region, effLine.row) - region.y;
          if (rowFromTime && isAppScheduleRegion(region.name) && !line.heading) {
            // App parity (F7): a timed schedule/agenda line sits size*0.78 below its
            // exact (unrounded) rule, not at the row-offset baseline.
            y = localRuled + size * 0.78;
          } else {
            y = Math.round(localRuled + rowOffset(region));
          }
        } else {
          y = Math.round(flowBases[i]);
        }

        // Two different `lines[]` entries on one baseline are a collision — unrelated
        // strings stacked in the same visual slot (#30/#31). Wrapped continuations of a
        // single entry are one item and never count; headings are labels and exempt.
        if (!line.heading) {
          const same = baselineOwners.find((o) => o.y === y);
          if (same !== undefined) {
            warn(
              "row_collision",
              `region "${region.name}": line "${truncate(line.text)}" lands on the same ` +
                `baseline (y=${fmtNum(y)}) as "${truncate(same.text)}" — two items in one slot.`,
              "warning",
              region.name,
            );
          } else {
            const near = baselineOwners.find((o) => Math.abs(o.y - y) < Math.min(o.size, size));
            if (near !== undefined) {
              warn(
                "row_collision",
                `region "${region.name}": line "${truncate(line.text)}" (baseline y=${fmtNum(y)}) ` +
                  `overlaps "${truncate(near.text)}" (baseline y=${fmtNum(near.y)}) — closer than ` +
                  `one text height; two items in one slot.`,
                "warning",
                region.name,
              );
            }
          }
          baselineOwners.push({ y, size, text: line.text });
        }

        // Horizontal alignment (#33): resolved against the region box, emitted as
        // `text-anchor` per <text> so the renderer measures — this server never does.
        const xPadR = def.xPad ?? DEFAULT_X_PAD;
        let align: "left" | "center" | "right" = line.align ?? "left";
        if (align !== "left" && region.width === null) {
          warn(
            "align_unbounded_region",
            `region "${region.name}": line "${truncate(line.text)}" asks for align "${align}" ` +
              `but the region has no known width — drawn left-aligned.`,
            "info",
            region.name,
          );
          align = "left";
        }
        const anchorX =
          align === "center"
            ? Math.round(region.width! / 2)
            : align === "right"
              ? region.width! - xPadR
              : x;
        const anchorAttr =
          align === "center" ? ' text-anchor="middle"' : align === "right" ? ' text-anchor="end"' : "";

        // A section heading. `banner` themes draw a coloured pill + white label
        // (cycling banner colours so sections read distinctly); `underline` themes
        // draw a coloured label + hairline rule (quieter). No marker/wrap — a label.
        if (line.heading) {
          const hWeight = line.weight ?? 700;
          if (theme.headingStyle === "banner") {
            const labelW = bannerLabelWidth(line.text, size);
            const padX = BANNER_PAD_X;
            const pillW = labelW + padX * 2;
            const px = align === "center" ? anchorX - Math.round(pillW / 2) : align === "right" ? anchorX - pillW : x;
            const bh = Math.round(size * 1.15) + 6;
            const by = y - Math.round(size * 0.82) - 3;
            const color = line.fill ?? theme.banners[bannerIdx % theme.banners.length];
            bannerIdx++;
            const headText = pillLabelColor(color, line.fill !== undefined, region.name);
            parts.push(
              `    <rect x="${px}" y="${by}" width="${pillW}" height="${bh}" ` +
                `rx="6" fill="${color}"/>`,
            );
            parts.push(
              `    <text x="${px + padX}" y="${y}" font-family="${escapeXml(font)}" ` +
                `font-size="${size}" font-weight="${hWeight}" letter-spacing="0.08em" ` +
                `fill="${headText}">${escapeXml(line.text)}</text>`,
            );
          } else {
            const hfill = line.fill !== undefined ? floorTextFill(line.fill) : theme.text;
            parts.push(
              `    <text x="${anchorX}" y="${y}" font-family="${escapeXml(font)}" ` +
                `font-size="${size}" font-weight="${hWeight}" letter-spacing="0.08em"` +
                `${anchorAttr} fill="${hfill}">${escapeXml(line.text)}</text>`,
            );
            if (region.width !== null) {
              const rx2 = region.width - (def.xPad ?? DEFAULT_X_PAD);
              const ry = y + Math.round(size * 0.45);
              if (rx2 > x) {
                parts.push(
                  `    <line x1="${x}" y1="${ry}" x2="${rx2}" y2="${ry}" ` +
                    `stroke="${hfill}" stroke-width="1" opacity="0.4"/>`,
                );
              }
            }
          }
          return;
        }

        if ((line.marker || line.icon) && align !== "left") {
          // A leading mark is measured from the text's START, which an anchored line
          // doesn't know without font metrics — keep the server out of that business.
          warn(
            "align_marker_ignored",
            `region "${region.name}": line "${truncate(line.text)}" has a ${line.marker ? "marker" : "icon"} ` +
              `and align "${align}" — the mark is only drawn on left-aligned lines; skipped.`,
            "info",
            region.name,
          );
        } else if (line.marker) {
          const m = markerFragment(line.marker, x, y, size, line.fill ?? theme.accent);
          parts.push(`    ${m.svg}`);
          x += m.advance;
        } else if (line.icon) {
          const ic = iconFragment(line.icon, x, y, size, line.fill ?? theme.accent);
          parts.push(`    ${ic.svg}`);
          x += ic.advance;
        }

        // Wrap defaults ON for flow-placed body text in a width-bounded region (so a
        // long to-do/note doesn't run off the panel); an explicit `wrap` still wins,
        // and a row/time/y-anchored line keeps today's single-segment placement.
        const effWrap =
          line.wrap ??
          (region.width !== null &&
            effLine.row === undefined &&
            effLine.y === undefined &&
            line.time === undefined);
        // Available width is box-relative: from the inset to the right edge when
        // left-aligned; symmetric about the centre; from the left inset to the anchor
        // when right-aligned.
        const rightEdge = artClearX !== null ? Math.min(region.width ?? artClearX, artClearX) : region.width;
        const maxWidth =
          rightEdge === null
            ? null
            : align === "center"
              ? rightEdge - 2 * xPadR
              : align === "right"
                ? anchorX - xPadR
                : rightEdge - x;
        const segments =
          effWrap && maxWidth !== null && maxWidth > 0
            ? wrapText(line.text, font, size, maxWidth)
            : [line.text];
        const subPitch = Math.round(size * 1.3);
        const textX = align === "left" ? x : anchorX;
        segments.forEach((seg, si) => {
          const sy = y + si * subPitch;
          parts.push(
            `    <text x="${textX}" y="${fmtNum(sy)}" font-family="${escapeXml(font)}" ` +
              `font-size="${size}" font-weight="${weight}"${anchorAttr} fill="${fill}">${escapeXml(seg)}</text>`,
          );
        });

        // Text running under a placed image reads as competition, not composition
        // (#27) — a sticker can fit the box geometrically and still sit on the prose.
        // Flag each image once, against the line's estimated band.
        if (imageRects.length > 0) {
          const bandW = segments.reduce((m, s) => Math.max(m, estimateTextWidth(s, font, size)), 0);
          const bandX = align === "center" ? anchorX - bandW / 2 : align === "right" ? anchorX - bandW : textX;
          const band: Bbox = { x: bandX, y: y - size, w: bandW, h: size * 0.3 + (segments.length - 1) * subPitch + size };
          for (const r of imageRects) {
            if (r.flagged || !bboxesOverlap(band, r)) continue;
            r.flagged = true;
            warn(
              "image_competes_with_text",
              `region "${region.name}": line "${truncate(line.text)}" runs under the ` +
                `${r.w}×${r.h} image at (${r.x},${r.y}) — keep text first and anchor a ` +
                `supporting sticker in a free corner (e.g. corner:"bottom-right").`,
              "warning",
              region.name,
            );
          }
        }

        // A single-segment line whose baseline (+ descender) sits below the region box
        // is drawn into whatever lies underneath — 40 flow lines into a 422px box used to
        // do this with `warnings: []` (#30). Wrapped blocks are covered below.
        if (
          segments.length === 1 &&
          region.height !== null &&
          y + Math.round(size * 0.3) > region.height
        ) {
          warn(
            "text_below_region",
            `region "${region.name}": line "${truncate(line.text)}" (baseline y=${y}) ` +
              `falls below the ${region.height}px region box.`,
            "warning",
            region.name,
          );
        }

        if (region.width !== null) {
          if (!effWrap) {
            // Warn if the (unwrapped) text likely runs past an edge — measured from the
            // anchor: a centred run spills both ways, a right-anchored run spills left.
            const w = estimateTextWidth(line.text, font, size);
            const start = align === "center" ? anchorX - w / 2 : align === "right" ? anchorX - w : x;
            const end = start + w;
            if (end > region.width || start < 0) {
              warn(
                "text_overflow",
                `region "${region.name}": line "${truncate(line.text)}" ` +
                  `(~${Math.round(w)}px${align !== "left" ? `, ${align}-aligned` : ""}) may ` +
                  `overflow the ${region.width}px region width.`,
                "warning",
                region.name,
              );
            }
          } else if (segments.length > 1) {
            // Wrapping handled the width; warn instead if the stacked block
            // collides with the next ruled row or runs past the region box.
            const dropped = (segments.length - 1) * subPitch;
            const pitch =
              region.ruledLines.length >= 2 ? region.ruledLines[1] - region.ruledLines[0] : null;
            const collidesRow = pitch !== null && dropped > pitch;
            const pastBox =
              region.height !== null && y + dropped + Math.round(size * 0.3) > region.height;
            // A box region (no ruled pitch to check against) can still have its
            // wrapped block run into the *next* flow-placed line — flowLineAdvance
            // (E) already reserves the right gap, but check the actual next
            // baseline too as a backstop (e.g. an explicit-y next line placed too
            // close to a wrapping flow line above it).
            const usedFlowBaseline = effLine.row === undefined && effLine.y === undefined;
            const nextFlowY =
              region.ruledLines.length === 0 && usedFlowBaseline && i + 1 < lines.length
                ? flowBases[i + 1]
                : null;
            const collidesNextFlowLine =
              nextFlowY !== null && y + dropped + Math.round(size * 0.3) > nextFlowY;
            if (collidesRow || collidesNextFlowLine || pastBox) {
              warn(
                "wrapped_text_vertical_overflow",
                `region "${region.name}": wrapped line "${truncate(line.text)}" ` +
                  `(${segments.length} rows) may overlap the next row or run past the region.`,
                "warning",
                region.name,
              );
            }
          }
        }
      });
    }
    // Backstop: a region the caller named but gave nothing to draw. Catches the whole
    // "content silently dropped" class (a stray/typo'd key, `lines: []`, an empty svg)
    // — and in merge mode an empty group REPLACES (clears) the prior region, so flag it.
    const drewNothing =
      !input.label &&
      (input.images?.length ?? 0) === 0 &&
      input.calendar === undefined &&
      input.habits === undefined &&
      (input.svg === undefined || input.svg.trim() === "") &&
      (input.lines?.length ?? 0) === 0 &&
      !hourLabelsDrawn;
    if (drewNothing) {
      warn(
        "empty_region",
        `region "${region.name}": no svg/lines/calendar/images/label — nothing was ` +
          `drawn (in merge mode this clears the region${keptPictures.length > 0 ? "'s text and keeps its picture" : ""}).`,
        "warning",
        region.name,
      );
    }
    parts.push(`  </g>`);
  }

  // Page-level composition nudges. A planner page is meant to be a small daily pleasure —
  // the header banner and the accent doodle are *functional*, not optional polish — and an
  // unattended orchestrator tends to "safely" edit them out (an invented aspect gate, a
  // failed raster, a preservation instinct). Say so in the result, where it reads them.
  const written = new Set(inputs.map((i) => i.region));
  const headerRegion = regions.find((r) => r.name === "header" && r.fill !== "ink");
  if (headerRegion && !written.has("header") && !underneath?.regions.has("header")) {
    warn(
      "header_unwritten",
      `the template's "header" region (${headerRegion.artSlot ? "with a printed art box" : "date band"}) ` +
        `was not written — the page has no date heading or banner. Give it the date ` +
        `(or an integrated date sticker) and art in the art slot via images[].fit:"contain".`,
      "info",
      "header",
    );
  }
  const anyImage =
    parts.some((p) => p.includes("<image ")) || !!underneath?.pictureElsewhere || !!underneath?.pictures.size;
  const artHome = regions.find((r) => r.artSlot) ?? regions.find((r) => r.name === "accent");
  if (!anyImage && artHome && inputs.length > 1) {
    warn(
      "page_no_art",
      `no image anywhere on the page, though the template offers ${
        artHome.artSlot ? `a ${artHome.artSlot.width}×${artHome.artSlot.height} header art box` : "an accent pocket"
      }${regions.some((r) => r.name === "accent") && artHome.artSlot ? " and an accent pocket" : ""} — ` +
        `a page with no visual moment reads as machine output. Drop a banner/sticker in with ` +
        `images[].fit:"contain" (never stretch, never invent an aspect gate — whitespace is fine), ` +
        `or at least a small vector doodle in the accent pocket.`,
      "info",
    );
  }

  parts.push(`</svg>`);
  return { svg: parts.join("\n") + "\n", warnings, warningDetails };
}

/** Shorten a string for use inside a warning message. */
function truncate(s: string, max = 32): string {
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** mergeRegions output: the merged document + what was lost in making it. */
export interface MergeResult {
  svg: string;
  /** Existing content had no region nodes (a prior raw write), so it was replaced. */
  discardedExisting: boolean;
  /** One message per replaced region that lost a picture. */
  replaced: string[];
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a merge leaves on the page around the regions it rewrites. */
export interface Underneath {
  /** Pictures kept inside a rewritten region, by region. */
  pictures: Map<string, string[]>;
  /** The regions that aren't rewritten. */
  regions: Set<string>;
  /** Whether any of the rest holds a picture. */
  pictureElsewhere: boolean;
}

/** What `mergeRegions` will leave of `existingSvg` when `rewritten` regions are replaced. */
export function whatStays(
  existingSvg: string | null,
  rewritten: Set<string>,
  keepPictures: Set<string>,
): Underneath {
  const existing = topLevelNodes(existingSvg ?? "");
  const rest = isRawDocument(existing) ? [] : existing.filter((n) => n.region === null || !rewritten.has(n.region));
  const pictures = new Map<string, string[]>();
  for (const name of keepPictures) {
    const kept = picturesOf(existing, name);
    if (kept.length > 0) pictures.set(name, kept);
  }
  return {
    pictures,
    regions: new Set(rest.flatMap((n) => n.region ?? [])),
    pictureElsewhere: rest.some((n) => /<image\b/.test(n.text)),
  };
}

/** The marker the app's on-device composer stamps on a file it wrote. */
const DEVICE_MARKER_RE = /\sdata-author\s*=\s*["']onionskin-device["']/;
/** What a merge leaves instead: the app ignores it, a later merge still knows the origin. */
const MERGED_MARKER = '<g data-author="onionskin-device-merged"/>';
const MERGED_MARKER_RE = /\sdata-author\s*=\s*["']onionskin-device-merged["']/;

/**
 * Patch the regions in `composed` into `existingSvg`, keeping every other top-level node as
 * it was, in place. A region is every node carrying its `data-region`: the app's composer
 * writes bare `<image data-region>` nodes and more than one group per region.
 *
 * The app's device-author marker is swapped for one it doesn't match: that is what tells the
 * app an external author wrote here, so it doesn't overwrite this merge. The composer tags
 * nodes by role, not always by template region (`affirmation` inside `ainotes`), and leaves
 * some unnamed (the date heading, a month's cells). On such a file, such a node anchored inside
 * a replaced region's box (`boxes`) is being replaced too. A node named for one of the
 * template's regions (`regionNames`) is only ever replaced by name, and one with a `transform`
 * (everything this server writes) is never judged by position: its x/y are local.
 */
export function mergeRegions(
  existingSvg: string | null,
  composed: string,
  size: [number, number],
  boxes: Map<string, Box> = new Map(),
  regionNames: Set<string> = new Set(boxes.keys()),
  keepPictures: Set<string> = new Set(),
): MergeResult {
  const [w, h] = size;
  const existing = topLevelNodes(existingSvg ?? "");
  const fresh = topLevelNodes(composed);
  const deviceAuthored = isDeviceAuthored(existing);

  const byName = new Map<string, string[]>();
  for (const n of fresh) {
    if (n.region === null) continue;
    byName.set(n.region, [...(byName.get(n.region) ?? []), n.text]);
  }

  // A rewrite that says nothing about pictures keeps the ones this server put there.
  for (const name of keepPictures) {
    const pictures = picturesOf(existing, name);
    const next = fresh.find((n) => n.region === name && moved(n));
    if (!next || pictures.length === 0 || next.text.endsWith("/>")) continue;
    const texts = byName.get(name)!;
    const at = texts.indexOf(next.text);
    // First in the group, so the new text draws over it.
    texts[at] = next.open + pictures.join("") + next.text.slice(next.open.length);
  }

  const discardedExisting = isRawDocument(existing);
  const kept = discardedExisting ? [] : existing;

  const parts = [`<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">`];
  if (deviceAuthored) parts.push("  " + MERGED_MARKER);
  const placed = new Set<string>();
  const lostPicture = new Set<string>();
  const place = (name: string) => {
    if (placed.has(name)) return;
    placed.add(name);
    for (const text of byName.get(name)!) parts.push("  " + text);
  };
  for (const n of kept) {
    if (DEVICE_MARKER_RE.test(n.open) || MERGED_MARKER_RE.test(n.open)) continue;
    if (n.region !== null && byName.has(n.region)) {
      if (/<image\b/.test(n.text) && !byName.get(n.region)!.some((t) => /<image\b/.test(t))) {
        lostPicture.add(n.region);
      }
      place(n.region);
      continue;
    }
    const byPosition =
      (n.region === null || !regionNames.has(n.region)) && !/\stransform\s*=/.test(n.open);
    if (deviceAuthored && byPosition && replacedByBox(n, byName.keys(), boxes)) {
      if (/<image\b/.test(n.text)) lostPicture.add(n.region ?? "unnamed");
      continue;
    }
    parts.push("  " + n.text);
  }
  for (const name of byName.keys()) place(name);
  for (const n of fresh) if (n.region === null) parts.push("  " + n.text);
  parts.push(`</svg>`);

  return {
    svg: parts.join("\n") + "\n",
    discardedExisting,
    replaced: [...lostPicture].map(
      (name) => `merge: replacing region "${name}" removed the picture that was in it.`,
    ),
  };
}

const isDeviceAuthored = (nodes: SvgNode[]) =>
  nodes.some((n) => DEVICE_MARKER_RE.test(n.open) || MERGED_MARKER_RE.test(n.open));

/** Content with no region nodes: a prior raw write, which a merge replaces whole. */
const isRawDocument = (nodes: SvgNode[]) =>
  nodes.length > 0 && !isDeviceAuthored(nodes) && nodes.every((n) => n.region === null);

/** Whether a node is a `transform` group, so what's in it has region-local coordinates. */
const moved = (n: SvgNode) => /\stransform\s*=/.test(n.open);

/**
 * The pictures in a region's `transform` groups, each inside its own copy of the elements
 * around it, since one of those may move or scale it.
 */
function picturesOf(nodes: SvgNode[], region: string): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.region !== region || !moved(n)) continue;
    const around: string[] = [];
    for (const [tag] of n.text.slice(n.open.length).matchAll(TOKEN_RE)) {
      if (tag.startsWith("<!--") || tag.startsWith("<?") || !tag.startsWith("<")) continue;
      if (tag.startsWith("</")) {
        around.pop();
        continue;
      }
      const closed = tag.endsWith("/>");
      if (/^<image\b/.test(tag)) {
        const close = around.map((t) => `</${/^<([^\s/>]+)/.exec(t)![1]}>`).reverse();
        out.push(around.join("") + (closed ? tag : tag.slice(0, -1) + "/>") + close.join(""));
      }
      if (!closed) around.push(tag);
    }
  }
  return out;
}

/** Where a kept picture sits in its region; null when something around it could move it. */
function pictureBox(picture: string): Bbox | null {
  if (!picture.startsWith("<image") || /\stransform\s*=/.test(picture)) return null;
  const at = (name: string) => Number(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(picture)?.[1] ?? NaN);
  const box = { x: at("x"), y: at("y"), w: at("width"), h: at("height") };
  return Object.values(box).every(Number.isFinite) ? box : null;
}

/** Where a node starts: the first element in it that states a position. */
function anchorOf(text: string): [number, number] | null {
  for (const [tag] of text.matchAll(/<(?:[^<>"']|"[^"]*"|'[^']*')*>/g)) {
    const at = (names: string) => new RegExp(`\\s(?:${names})="([^"]*)"`).exec(tag)?.[1];
    const x = at("x|cx|x1");
    const y = at("y|cy|y1");
    if (x !== undefined && y !== undefined) return [Number(x), Number(y)];
  }
  return null;
}

/** Whether a device node sits inside a region being replaced. */
function replacedByBox(n: SvgNode, names: Iterable<string>, boxes: Map<string, Box>): boolean {
  const at = anchorOf(n.text);
  if (!at) return false;
  const holds = (b: Box | undefined) =>
    !!b && at[0] >= b.x && at[0] <= b.x + b.width && at[1] >= b.y && at[1] <= b.y + b.height;
  for (const name of names) if (holds(boxes.get(name))) return true;
  return false;
}

interface SvgNode {
  /** The whole element, verbatim. */
  text: string;
  /** Its opening tag. */
  open: string;
  region: string | null;
}

// Comments and processing instructions, closing tags, opening tags (quoted `>` allowed), text.
const TOKEN_RE = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/[^>]*>|<(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/g;

/**
 * The child elements of an SVG document's root. An unnamed `<g>` wrapping region nodes is
 * opened up, so the regions inside stay addressable. Throws on unbalanced markup: merging
 * a file that can't be split into nodes would silently lose some of it.
 */
function topLevelNodes(svg: string): SvgNode[] {
  const inner = svg
    .replace(/^[\s\S]*?<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/, "")
    .replace(/<\/svg\s*>\s*$/, "");
  return splitNodes(inner);
}

function splitNodes(inner: string): SvgNode[] {
  const out: SvgNode[] = [];
  let depth = 0;
  let start = 0;
  let open = "";
  let consumed = 0;
  const malformed = () =>
    new Error(
      "merge: the existing ai.svg is malformed, so it can't be merged without losing content. " +
        "Write without `merge` to replace the whole page.",
    );
  const push = (end: number) => {
    const text = inner.slice(start, end);
    const region = /\sdata-region\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(open);
    const name = region ? (region[1] ?? region[2]) : null;
    if (name === null && /^<g\b/.test(open) && /\sdata-region\s*=/.test(text)) {
      out.push(...splitNodes(text.slice(open.length, text.lastIndexOf("</"))));
    } else {
      out.push({ text, open, region: name });
    }
  };
  for (const m of inner.matchAll(TOKEN_RE)) {
    const t = m[0];
    if (m.index !== consumed) throw malformed();
    consumed += t.length;
    if (t.startsWith("<!--") || t.startsWith("<?") || !t.startsWith("<")) continue;
    if (t.startsWith("</")) {
      if (--depth < 0) throw malformed();
      if (depth === 0) push(consumed);
      continue;
    }
    if (depth === 0) {
      start = m.index;
      open = t;
    }
    if (t.endsWith("/>")) {
      if (depth === 0) push(consumed);
    } else depth++;
  }
  if (depth !== 0 || consumed !== inner.length) throw malformed();
  return out;
}

// Opening tag of a region group. The group's extent is found by walking <g> nesting
// depth from here — a region's raw `svg` fragment may legitimately nest <g> elements,
// so "first </g>" is NOT a safe close (it corrupts the document; see extractRegionGroups).
const REGION_OPEN_RE = /<g\b[^>]*\bdata-region="([^"]+)"[^>]*>/g;

/**
 * Split a composed/existing ai.svg into its top-level `<g data-region="…">` groups.
 * Depth-aware (a region's raw `svg` fragment may legitimately nest `<g>` elements —
 * "first `</g>`" is not a safe close). Exported for `page.ts:readPage`'s `labelFilled`
 * detection (H), which scans a region's own group for a rendered label banner,
 * in addition to its original use in `mergeRegions`.
 */
export function extractRegionGroups(svg: string): {
  order: string[];
  byName: Map<string, string>;
} {
  const byName = new Map<string, string>();
  const order: string[] = [];
  REGION_OPEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REGION_OPEN_RE.exec(svg)) !== null) {
    const name = m[1];
    let end: number;
    if (m[0].endsWith("/>")) {
      end = REGION_OPEN_RE.lastIndex; // self-closing region group (empty)
    } else {
      // Depth-aware scan for the matching </g>: nested <g> opens (from raw fragments)
      // increment, self-closing <g/> don't, </g> decrements.
      const tagRe = /<g\b[^>]*?(\/?)>|<\/g\s*>/g;
      tagRe.lastIndex = REGION_OPEN_RE.lastIndex;
      let depth = 1;
      end = -1;
      let t: RegExpExecArray | null;
      while ((t = tagRe.exec(svg)) !== null) {
        if (t[0].startsWith("</")) depth--;
        else if (t[1] !== "/") depth++;
        if (depth === 0) {
          end = tagRe.lastIndex;
          break;
        }
      }
      if (end === -1) continue; // unbalanced group — skip it rather than corrupt the merge
    }
    if (!byName.has(name)) order.push(name);
    byName.set(name, svg.slice(m.index, end)); // last write wins for a duplicated name
    REGION_OPEN_RE.lastIndex = end; // don't re-match a nested data-region inside this group
  }
  return { order, byName };
}

/** An empty (but well-formed) layer document on the given page size. */
export function emptySvg(size: [number, number]): string {
  const [w, h] = size;
  return `<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg"></svg>\n`;
}
