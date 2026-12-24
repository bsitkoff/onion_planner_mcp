# CLAUDE.md

Guidance for working on this repo. See `README.md` for usage, `docs/ROADMAP.md` for planned
features (each linking its GitHub issue — bugs/polish live on the issue tracker), and
`docs/CHANGELOG.md` for what's shipped. **The file-format contract lives in the Onionskin app repo at
`design/FORMAT.md` — the single source of truth;** `docs/MCP-INTEGRATION.md` is the standalone
integration quickstart
that points back to it, and `docs/AUTHORING.md` covers how to fill pages.

## What this is

A **local stdio** MCP server (TypeScript, run via `tsx`) that writes the AI `ai.svg`
underlay into [Onionskin](https://onionskin.sitkoff.net) planner pages. Integration is **filesystem-only** —
it reads/writes plain SVG + JSON in the app's iCloud container. There is no network API.

Built on the official `@modelcontextprotocol/sdk`: high-level `McpServer` + `server.tool()`,
`zod` schemas. Onionskin itself is an **iPad/iOS app**; this server runs on the **Mac** against
the iCloud Drive mirror of the app's container (synced via the same Apple ID; Mac writes sync
back up to the iPad). It runs locally because reaching that mirror needs local macOS filesystem
access.

## How to document (keep docs from sprawling)

**Facts live in one place; everywhere else links.** The file-format contract — layers, regions,
the AI underlay, `manifest.json`, the on-device visual parity — is owned by
the Onionskin app repo's `design/FORMAT.md`; link to it rather than restating
(duplicated facts drift). Owners in this repo: `README.md` (usage), this file
(architecture · invariants · gotchas), `docs/AUTHORING.md` (authoring underlays + themes),
`docs/SHARED-VISUAL-SPEC.md` (the detailed visual measurements behind FORMAT.md's summary),
`docs/ON-DEVICE-UNDERLAY.md` (coexistence with the app's on-device composer). Change a shared fact
in its owner once; don't copy it across files.

## Commands

```bash
npm start          # run the server over stdio
npm run call -- <tool> [args]   # dev CLI: drive any tool in a FRESH process (see below)
npm run smoke      # copy fixtures → /tmp/onionskin-test and run the e2e test
npx tsc --noEmit   # typecheck only (no output)
npm run build:renderer   # compile the app's rasterizer into .renderer/ for render_page (once, and after the app's rendering or fonts change)
npm run build      # tsc → emits to dist/ (gitignored); the server runs via tsx, so this is rarely needed
```

### Testing your own edits (the dev loop)

The **registered** `onionskin` MCP server is a long-lived `tsx` process — it caches the
code from session start and `tsx` does **not** hot-reload, so your edits won't show up
through the in-conversation `mcp__onionskin__*` tools until that server is reconnected
(`/mcp`) or Claude Code restarts. Don't test edits through it.

Instead use **`npm run call`** (`test/cli.ts`): it dispatches to the same underlying
functions the server wraps (`readPage`, `writeUnderlay`, `composeAiSvg`, the path guard),
in a brand-new process every invocation — so it always runs your latest code. It honours
`ONIONSKIN_CONTAINER`, defaulting to the **live** iCloud path, so you can test against
fixtures or live:

```bash
npm run call -- read_page Shared/Daily/2026-02-06
npm run call -- write_underlay Shared/Daily/_mcp-test '{"regions":[...]}'
ONIONSKIN_CONTAINER=/tmp/onionskin-test npm run call -- list_pages
```

A Bash-spawned process **inherits the host's Full Disk Access**, so live reads/writes work
from the CLI without reconnecting the registered server. Loop: edit → `npm run call` (or
`npm run smoke` for fixtures) → verify → only reconnect the registered server when you need
to exercise the MCP transport itself.

## Architecture

| File | Role |
|---|---|
| `src/index.ts` | MCP server + the 12 tools (zod schemas, annotations, error handling). |
| `src/paths.ts` | Container resolution (`ONIONSKIN_CONTAINER` or default iCloud path) + the **path-safety guard** (`resolvePageRel`: must be under a reachable book folder — `bookFolders`: `Shared/`, plus `Private/` once the app's `.ink-permissions-v1.json` marker exists — no traversal, never root content) + `chapterRel` (chapter name/path → folder). |
| `src/library.ts` | `requireLibrary` (existence + setup-guide error), chapter/page discovery. |
| `src/template.ts` | Parse `template.svg` → `Region[]` geometry (transform, rect, rows/cols, ruled-line positions) with `fast-xml-parser`. |
| `src/svg.ts` | Compose `ai.svg` from structured region input (text lines, `calendar` grid, `<image>` placement); `imageDims` header parse; the default (no-theme) underlay palette (a chapter's own resolved ink palette, gold retired); per-region font/size/weight defaults; theme resolution (named presets + adaptive `{harmony,varietyDial,fontPersonality}` param block → `Theme`). |
| `src/color.ts` | Pure colour helpers (hex↔HSL, hex↔OKLab) + `harmony` palette derivation from the template's sampled colours, with a lightness floor on derived text so it reads on cream. The underlay lift (`liftForUnderlay = 0.14`) steps **OKLCH lightness** (perceptual); `monthlyInks` holds the 12 confirmed per-month palettes. No deps. |
| `src/render.ts` | `render_page`: copies a page's layers to a temp folder and runs the app repo's `rmexport` on the copy (never on the library). Don't grow an SVG renderer here. The binary and fonts live in gitignored `.renderer/`. |
| `src/icloud.ts` | `readSynced`: read a file iCloud may have evicted, downloading it first; refuses rather than call it absent. |
| `src/lock.ts` | `withPageLock`: the per-page, cross-process write lock. |
| `src/page.ts` | Read a page, **atomic** ai.svg + `media/ai/` image writes (`resolveImages`/`gcOrphanMedia`), manifest status flips, `create_page`. |

The 12 tools (all in `src/index.ts`): `get_library`, `list_pages`, `read_page`, `read_ink`, `render_page`,
`write_underlay`, `set_underlay_status`, `clear_underlay`, `create_page`, `set_chapter_theme`,
`set_habits`, `fetch_image`. Only six mutate the library (`write_underlay`, `set_underlay_status`,
`clear_underlay`, `create_page`, `set_chapter_theme` — which writes only the chapter's
`.folder.json → theme` block — and `set_habits`, which writes only the root `settings.json →
underlayHabits` key, read-modify-write, every other key preserved, refusing a garbled file); `read_ink` is read-only (the user's handwriting layer — read it before composing
so you place AI content *around* a `shared` region's handwriting; bulky per-stroke `data-stroke`
streams are stripped unless `includeStrokeData` is set; refuses when the chapter marks its ink
private — fail-closed on `permissions.inkReadable` in a migrated library, the type-default bridge before); `render_page` sits behind the same gate for every layer, and rewrites every link in the layers it copies so a planted `../` can't draw another chapter's art; and `fetch_image` only writes a
validated download to the OS temp dir (HTTPS image → temp file, PNG/JPEG + 2MB check, optional `rembg`
background removal), never the library. `write_underlay` is the workhorse (structured `regions` →
composed `ai.svg`).

## How a page is addressed

A page is a folder of layered SVGs (`template → ai → stickers → ink`) plus `manifest.json`;
a chapter is a folder of pages, ordered by `.folder.json`. Page discovery is "any folder
containing `manifest.json`" (`library.findPages`), recursing under each of `bookFolders(root)`.

`template.svg` carries the geometry. Each addressable region is a `<g id="region-<name>"
data-region="<name>" transform="translate(x,y)">`; `template.parseRegions` turns these into
`Region[]` with the group origin, optional `<rect>` box, `data-rows`/`data-cols` hints, a
timed-grid's `data-start-hour`/`data-rows-per-hour` (parsed onto `startHour`/`rowsPerHour` so
the `schedule`/`agenda` grid self-describes — a caller needn't pass `startHour`), the advisory
`data-list` bucket, and the **absolute positions of ruled lines** (`ruledLines` = horizontal
rules, `colLines` = vertical). Those ruled lines are the writable "rows." Each region also
carries two intent signals: **`fill`** (`ink`/`ai`/`shared`) — who fills it, from `data-fill` else derived
name → template type → geometry (`template.deriveFill`); and **`intent`** — the designer's
free-text purpose from `data-intent` (e.g. "this week's dinners"), or `null`. `fill` drives
behaviour (`shared`/`ai` are yours; an `ink` region is the user's — filling its body trips an
`ink_region_filled` warning); `intent` is advisory context, free to repurpose. Region names are
only a *default* for `fill`, not a contract — novel templates set the attributes explicitly. See
`docs/AUTHORING.md`.

`write_underlay`'s structured `regions` input is the normal path: `svg.composeAiSvg` looks
up each region by name and places each line's baseline via `row` (snap to a ruled line +
`~0.4 × row-pitch`), or a clock `time` (`"HH:MM"` → nearest row, anchored by the region's
`startHour` + `rowsPerHour` — read from the template's `data-start-hour`/`data-rows-per-hour`,
with a per-call override), or explicit `y`, or —
for boxes with no rules (e.g. `ainotes`) — line-stacking / vertical-centering
(precedence `y > row > time > order`). A line may carry a `marker` (`checkbox`/`bullet`,
drawn as a shape — no font dependency) before its text, and `wrap: true` to break long text
to the region width (continuations stack below the baseline without consuming the next ruled
row). A line may also be a `heading` (a section label) — `banner` themes draw it as a colored
pill, `underline` themes as a label + rule. The page mood is set two ways: a named **`theme`** preset
(`bright` / `cozy` / `editorial`, plus `gold` kept as a back-compat name — no longer a fixed colour) **or** the adaptive param block
**`{ harmony, varietyDial, fontPersonality }`** — the chapter-theme axis whose keys are owned by
the app's `FORMAT.md §4` (`.folder.json → theme`). `write_underlay` reads the chapter theme as the
**default** (and `read_page` surfaces it) and accepts **per-call overrides**; `harmony` derives the
day's palette from the template's *own sampled colours* (`src/color.ts`), `fontPersonality` swaps
fonts (orthogonal), `varietyDial` scales banner count + heading style. Which palette a *chapter*
theme picks must match the app; the cases are shared (`theme-parity.json` in the app's test
fixtures, read by `test/theme-parity.ts`). Gold is retired — the
default is a chapter's own ink palette, not a constraint — and the orchestrator is meant to pick the mood to fit the day (see
`docs/AUTHORING.md`). So callers never compute
coordinates; they reference a region name and a row index from
`read_page`. An unknown region name throws (listing the valid ones). Raw `svg` bypasses all
of this — full control, no geometry help. `composeAiSvg` returns `{ svg, warnings }`; the
warnings flag likely overflow (text past the region's right edge or below its box —
`text_below_region`; a `row` beyond the ruled grid — `row_out_of_range`, instead of silently
folding onto the last rule; two different `lines[]` entries on one baseline or closer than one text height — `row_collision`,
where wrapped continuations of one entry never count; a wrapped block that overruns its row; a
`time` that can't be anchored) and surface in the `write_underlay` result — important because
overnight/unattended writes have no human watching. A clock `time` resolves to a **fractional**
row (`13:30` on a 1-row-per-hour grid is row 6.5, interpolated between the rules — #32), for
both plain lines and washi blocks; block duration and overlap rules live in
`docs/SHARED-VISUAL-SPEC.md §7`.

Two `write_underlay` modifiers: **`merge`** patches only the named regions into the
existing `ai.svg` (replacing every top-level node tagged with a named region and keeping every
other node **verbatim**, except the app's device-author marker — `svg.mergeRegions`) so an update to one region doesn't clobber the page;
**`dryRun`** composes and returns the result + warnings without writing or flipping status.
A merge reads the existing `ai.svg` through `page.readLayerForMerge`, never `readIfExists`: only
`ENOENT` means "no file"; an iCloud-dataless file or `.ai.svg.icloud` stub is `brctl download`ed
and polled (30s), and anything still unreadable **refuses the write** — it is read before any
media is written, since merging over "empty" would silently drop every other region (#60).
Every real write goes through `page.commitAiLayer`: new art, `ai.svg`, then `manifest.json` last,
all staged as temp files before the first rename, with orphaned art deleted only after the
manifest lands. Don't write any of the three on its own; a refused write must change nothing.
`.folder.json` and `settings.json` are read through `config.readOrAbsent` (only a truly missing
file is absent; one still in iCloud is downloaded first, and unreadable or never arriving refuses) and rewritten only when something changed,
under a lock. `create_page` completes a manifest-less folder only after it has sat unchanged for
five minutes.
Page writes from every process on this Mac take turns through `lock.ts:withPageLock` (#70): an OS
lock (an empty SQLite file under `~/.cache/onion-planner-mcp/locks`, one per page) that the system
drops when a process dies. A merge re-reads `ai.svg` **under** the lock; anything that
writes a page's ai layer or manifest must hold it too. Keep slow work (images, downloads) outside.
`merge` is structured-input only (rejected with raw `svg`).

A region entry may also carry **`images`** — PNG/JPEG art the caller supplies as base64
`data` **or** a local file `path` (read off disk, so a generated image never passes through
the model context — for overnight/automated writes; format is sniffed when omitted). This
server has no network/generation. The app's renderer resolves `<image href>` only as a
**page-relative file path** (no data-URIs), so `page.ts:resolveImages` validates the bytes
(magic vs `format`, 2MB cap), writes them to the page's **`media/ai/`** folder, and rewrites
the `<image href="media/ai/…">` into the region group; `svg.ts:imageDims` reads intrinsic size
(aspect-fills an omitted height). Placement is region-local via `corner`/`x`/`y`; sizing is
best left to `fit: "contain"` (native aspect inside the image box, no margin, never flagged
too-small — #47; `"region"` = the same with an 8px inset). `flatten: "paper"` composites a
PNG's alpha onto the template's paper colour before the write (#26); an unflattened PNG with
alpha is info-flagged `image_has_alpha`. Text whose band runs under a placed image warns
`image_competes_with_text` (#27); a region with a printed art box that gets text but no image
info-flags `art_slot_unfilled` (#25). When a
region prints an illustration placeholder — the header's right-side banner box, tagged
`<rect data-region="art-header" data-fill="ai">` since app catalogue `14-art-header-region`
(onionskin#224), or an untagged dashed `stroke-dasharray` rect on pages frozen from the older
catalogue (the live library: the app never migrates a page that already has an underlay) —
`template.parseRegions` exposes it as `Region.artSlot` (+ `artSlotName`, the tag or null) and
`svg.imageBox` makes it the effective box for image `corner`/`fit` placement **and** the
`imageFloor` (so a right-sized header banner lands in the box, covering the placeholder, and
isn't flagged too-small against the full band — #45). The region's own box is the first rect
with **no** `data-region`, never "the first rect". `art-header` is addressed through its
parent `header`, not as a region of its own. Text placement still uses the full region box.
A ruled region also carries `gutterX` — where its rules start (34 on the cozy/colorful
schedule/agenda, which print an hour-label gutter; 0 on minimal) — and default text/block x
never sits left of it (#44). After each write, `gcOrphanMedia` deletes any `media/ai/*`
the final (post-merge) ai.svg no longer references, and `validateImageHrefs` warns
`image_href_missing` for any `<image href="media/ai/…">` in the final svg with no file written
or on disk (a stale name, or a raw-svg href whose bytes weren't supplied — #46);
`clear_underlay` removes the folder. Images ride inside their region's `<g>`, so `merge`
preserves them with the region.

A region entry may instead carry a **`calendar`** spec (`{ month: "YYYY-MM", days?: [...] }`)
in place of `lines` — used for the gridded `month` region. `svg.composeCalendar` derives each
day's cell via `gridBounds` (an even division of the region box by `data-cols`/`data-rows`,
falling back to bracketing the parsed `colLines`/`ruledLines` with the box edges — templates
may draw only the *interior* dividers as lines and leave the outer edges to the `<rect>`).
Sunday-start, matching the `SUN…SAT` headers; emits a day number + a
`<rect data-date="YYYY-MM-DD" fill="none">` per cell. Those `data-date` rects are the app's
**tap-to-day** targets (tapping opens that day's daily page); the server only stamps the
attribute, the app handles navigation. `lines` and `calendar` are mutually exclusive per region.

`create_page` resolves its template as: explicit `template` arg → the chapter's
`.folder.json → defaultTemplate` → a **sibling page** in the chapter (sorted; a month
chapter's monthly-overview grid is never used for a new day page) → the top-level
**`Templates/<id>/` catalogue** (a catalogue template may also ship a starter
`stickers.svg`, copied on create). Ids resolve in the app's order (`page.loadTemplate`): a built-in
id (`templates/builtin/`, exported from the app's Swift by `tools/export-builtin-templates.sh`,
never hand-edited), then `Templates/<id>/`, then any imported `.svg` there by `data-template-id`
or file name → with no non-overview sibling, the library-wide
`settings.json → defaultTemplate`. The new manifest is stamped `templateVersion` = the root
`seed.version` (the app treats a missing one as a stale template). A chapter it creates gets an explicit
`permissions.inkReadable`, except a month chapter: the app fills that from the month before, so a
value here would override a calendar the user made private. Completing a folder with no manifest
writes **only the missing layers** — its `ink.svg` may be real handwriting that synced first. A fresh library ships the `Templates/` + `Stickers/` catalogues but no `Shared/`
pages, so catalogue instantiation is how the first page in a chapter gets made.

## Invariants (do not break)

- **Only ever write** `ai.svg`, the manifest's `layers.ai` block (+ top-level `modified`),
  and the page's **`media/ai/`** subfolder (AI-owned images — written + garbage-collected
  here); on create, the new page's own files + the chapter `.folder.json` order; and via
  `set_chapter_theme`, the chapter `.folder.json → theme` block (only the passed keys, order +
  other fields preserved); and via `set_habits`, the root `settings.json → underlayHabits` key
  only (the app's `UNDERLAY-AUTOFILL.md` names it MCP read/writable). Never touch
  `ink.svg`, `stickers.svg`, `template.svg`, the rest of `media/`, or root content.
- All writes go through `resolvePageRel` (book-folder containment, keyed on the app's migration
  marker — see the app's `design/FORMAT.md` §1) and `atomicWrite`
  (temp + rename).
- **Re-read `manifest.size` per page** — never assume `1024×1366`. The geometry comes from
  each page's own `template.svg`; don't hard-code region coordinates.

## Gotchas

- The Onionskin **fixtures change** as the app develops — and substantially. The current
  fixtures are a **fresh library** (a `Templates/` + `Stickers/` catalogue, no seeded
  `Shared/` pages). The **2026-06 region redesign** is the latest big shift: `ainotes` is the
  new AI-voice region (`fill: ai`); **`notes` is `ink` everywhere** (handwriting only — the AI
  never fills it); `goals → focus`; Daily `priorities` folded into `todo` (star the few that
  matter with a typographic ★); Agenda `summary` removed; `quote`/`affirmation` retired (→
  `ainotes`, kept only as legacy fallbacks in `FILL_BY_NAME`/`REGION_DEFAULTS`); `schedule`/
  `agenda` now self-describe their hour grid via `data-start-hour`/`data-rows-per-hour`; the
  `month` grid draws only interior dividers inside a `<rect>` box. The smoke test therefore
  **seeds its own chapters and creates pages from the catalogue**, and derives expected
  coordinates and region names from parsed geometry rather than hard-coding them — keep it that way.
- The iCloud Drive mirror may be absent on a given Mac until the iPad app has run with
  iCloud on and synced down; tools must degrade to a setup message (`LibraryMissingError`),
  never crash. (iCloud also adds sync latency in both directions — Mac write → iPad pickup
  is not instant.)
- ESM project (`"type": "module"`, NodeNext) — local imports use `.js` extensions.
- **Fonts are a closed set** (`Mulish`, `Newsreader`, `IBM Plex Mono`, `Caveat`, `Fredoka`,
  `Phosphor`) — only these render in-app; the shared `FONT_ENUM` in `index.ts` and per-region
  defaults in `svg.ts` (`REGION_DEFAULTS`) encode that. Don't introduce other font families.
- **Legibility:** gold is retired entirely (design decisions, 2026-07-09) — there is no fixed
  underlay colour any more. Every underlay text colour clears a real ≥4.5:1 WCAG contrast floor
  against paper (`floorTextHex`/`floorAccentHex`, `contrastRatio` in `src/color.ts`), and the
  default (no `harmony`/`accent`/preset) palette derives from the chapter's own `paletteCharacter`
  (or the default character if unset), lifted lighter per Rule 2 — never darker than the user's own
  ink. See `docs/SHARED-VISUAL-SPEC.md` §0 and the app's `design/INK-PALETTE.md`.
  A **banner pill** is a different contrast pair (text on the pill, not on paper): a caller's
  `labelFill`/heading `fill` lands raw on the pill and the *label colour* is picked to read on it
  (`pillTextHex`), warning `banner_label_contrast` when nothing clears — see SPEC §5.
  Only the `harmony`-**derived** palette deepens text (a lightness floor at derivation, so adaptive text
  stays legible on cream — not a runtime contrast checker). Text also carries a `font-weight` (per-region default
  600, 500 for the serif `ainotes`; per-line `weight` override) — **confirmed honoured**, since the
  app's `Mulish`/`Newsreader` are variable fonts the renderer weights at runtime.
- **The app renderer is a custom SVG subset** (SwiftUI `Canvas` + `XMLParser`, no WebKit):
  it handles `svg, g, rect, line, path, text, image, circle, ellipse, polyline, polygon`
  (`RAW_SVG_ALLOWED_ELEMENTS` in `src/svg.ts` is the source of truth) and silently drops
  anything else. It treats a nested `<svg>` as a plain group (its viewport attrs are ignored),
  so `unwrapNestedSvg` rewrites any nested `<svg>` in caller svg (region fragments, and a raw
  document below its root) to the equivalent `<g transform>`, info-flagging
  `nested_svg_unwrapped` (#64). Since app build 121 (onionskin#212) a `<tspan>` carrying `x`/`y`/`dy` starts a
  new line inside one `<text>` (no per-run font/fill — a bare tspan still flattens into the
  parent run with a space); the raw-svg validator accepts `tspan` and warns
  `raw_svg_tspan_attrs` / `raw_svg_tspan_unpositioned` for those two limits (#42), while
  structured output keeps emitting stacked `<text>` per line (renders on every build).
  Structured lines take `align: left|center|right` (#33), emitted as `text-anchor` per
  `<text>`. Body copy under 13px warns `text_too_small`; Caveat/Fredoka body copy in a
  planner region is info-flagged `handwriting_body_font` (#29). `font-family`,
  `font-size`, `font-weight`, `text-anchor` and `fill` now **inherit from a wrapping `<g>`**
  (onionskin#211 fixed; a value on the `<text>` wins) — older builds dropped the anchor/weight,
  so per-`<text>` attributes remain the safest form.
  `<image href>` resolves **only as a page-relative file path** (no data-URIs) and the
  **AI layer needs a non-nil `imageProvider`** (an app change) for images to appear at all.
  When emitting raw `svg`, stay within that element set.
- The ai layer has a 3-state status (`empty → refreshing → ready`) in `manifest.layers.ai`;
  the app only composites `ready`. `write_underlay` sets `ready` by default. Use `refreshing`
  before a long multi-step edit so a half-built page never shows.
- `npm run smoke` depends on the **sibling `../onionskin` repo** (it copies
  `../onionskin/Onionskin/Fixtures/Library`); it can't run without that checkout present.
