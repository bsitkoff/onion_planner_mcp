# onion-planner-mcp — Changelog

Shipped history, newest first — moved out of [`ROADMAP.md`](ROADMAP.md) on 2026-07-05 so the
roadmap holds only planned feature development (bugs/polish live on the
[issue tracker](https://github.com/bsitkoff/onion_planner_mcp/issues)). Entries below the
2026-07-05 line are the roadmap's old "shipped" sections, moved verbatim.

---

## Which template colors count, closer to the app — 2026-12-28

From #73. For a chapter `match`/`complement`, "does this template have a color?" now looks only where
the app looks: `fill` and `stroke` on drawn elements, not comments, `<defs>`, `<pattern>` or the root
`<svg>`. It also reads single-quoted values and 4- and 8-digit hex. No built-in or app fixture
template changes its yes/no answer. When the template's strongest color is one the app doesn't
count but others are, `match`/`complement` harmonize to the counted ones. Still different: a
template's `data-tint-map` is not applied before reading its colors. #73's other points: the pastel
limits, the `seasonal` month and month chapters shipped 2026-12-22 (below). A chapter `varietyDial`
without a `harmony` still does nothing here, the rule the app's `design/FORMAT.md` §4 states.
Tests: `test/theme-parity.ts`.

---

## Leftovers from the write-safety review — 2026-12-24

`create_page`, `set_chapter_theme` and `set_habits` now ask iCloud for an evicted `.folder.json` or
`settings.json` and wait up to 30 seconds, as `merge` does, instead of refusing at once
([#87](https://github.com/bsitkoff/onion_planner_mcp/issues/87)).

A `merge` now judges the page it leaves behind
([#92](https://github.com/bsitkoff/onion_planner_mcp/issues/92)): `art_slot_unfilled`, `page_no_art`
and `header_unwritten` stay quiet when the existing page already has that art or header, and new text
is wrapped around, or warned about, a kept picture. A picture inside a moved or scaled group in a raw
`svg` region keeps that group. A region listed twice in one call no longer gets its old art back
beside the new.

---

## Safer writes — 2026-12-23

A config file that can't be read is no longer treated as missing, and `.folder.json` /
`settings.json` are rewritten only when something changed
([#79](https://github.com/bsitkoff/onion_planner_mcp/issues/79),
[#82](https://github.com/bsitkoff/onion_planner_mcp/issues/82)). A `merge` write keeps what the
app's on-device composer put in the other regions
([#80](https://github.com/bsitkoff/onion_planner_mcp/issues/80)). `create_page` leaves a folder
that is still syncing alone ([#81](https://github.com/bsitkoff/onion_planner_mcp/issues/81)).
Symlinked pages, nested chapters, malformed SVG, oversized local images and private-network
`fetch_image` URLs are now refused ([#83](https://github.com/bsitkoff/onion_planner_mcp/issues/83),
[#84](https://github.com/bsitkoff/onion_planner_mcp/issues/84),
[#85](https://github.com/bsitkoff/onion_planner_mcp/issues/85)).
A `merge` that doesn't mention pictures keeps the region's art
([#90](https://github.com/bsitkoff/onion_planner_mcp/issues/90)).

## `render_page`: a page as a picture — 2026-12-22

`read_ink` returns stroke geometry, which a model can't read. `render_page` returns the page as an
image, for transcribing handwriting and for an unattended run to check the underlay it just wrote
([#58](https://github.com/bsitkoff/onion_planner_mcp/issues/58), which absorbed #7). `layers` picks
what is drawn, `maxEdge` the size (default 1568 px, at most 2048); a picture over 700 KB comes back
as a JPEG. Missing art and unparseable layers are listed in `warnings`. It honours the same gate as
`read_ink`, for every layer. The drawing is the app repo's own `rmexport`, run on a temp copy of the
page. **Setup, once per machine:** `npm run build:renderer`; until then the tool says so and
everything else works as before.

---

## `seasonal` paints the app's season colours — 2026-12-22

The server had its own season hues (250/120/190/32), blended halfway with the template's colours, so
summer came out teal here and amber in the app. `harmony: "seasonal"` now uses the app's hues
(`MonthlyInkHarmony.seasonHue`: winter 212, spring 142, summer 32, autumn 22) and its three-colour
derivation, for a chapter theme or a per-call param. The template's colours no longer affect it, so
the "no template palette" warning no longer fires for it. Yellows are muted to clay or olive as in
the app, and every season's banner pill is dark enough for its white label. The hues match the app's;
exact hexes can differ, because each writer has its own contrast shaping and colour roles.

**Then `warm` and `cool` (#73).** Both nudged each template colour partway toward an anchor hue, so
`cool` could come out rust, magenta and green. They now paint the app's hues
(`UnderlayThemeResolver.themedHue`: warm 22, cool 205) with the same three-colour derivation.
Left as is from #73: `match` on the Colorful daily template leads with rust here and purple in the
app, and a chapter `varietyDial` without a `harmony` does nothing here (`FORMAT.md` §4).

---

## Chapter themes: the smaller differences from the app — 2026-12-22

From #73. **Pastel templates:** a chapter `match`/`complement` now asks the app's question, whether
the template has a mid-toned colour (`templateAccents`: saturation above 0.20, lightness 0.22 to
0.72), so a template with only pale pastels keeps the chapter's own inks. `read_page`'s
`template.palette` still lists the pastels. **`seasonal`** paints the page's month (the chapter's
`month`, else a `YYYY-MM-DD` page name, else today) instead of always today's. **Month chapters**
need `year` and `month` for their month inks, as in the app; the `read_ink` permission rules still
read `month` alone and are unchanged. Left as is: a chapter `varietyDial` without a `harmony` does
nothing here, which the app's `design/FORMAT.md` §4 states as the rule. Tests:
`test/theme-parity.ts`.

---

## Chapter themes pick the same palette as the app — 2026-12-21

Finishes #63. Two cases still differed from the app's composer: a chapter `varietyDial` with no
`harmony` switched an ordinary chapter to the template-derived palette, and a chapter
`match`/`complement` on a template with no colour used the sticker palette. Both now use the
chapter's own inks, as the app does. The rule is written in the app's `design/FORMAT.md` §4, and
its cases live in one shared file, `Onionskin/Tests/Fixtures/theme-parity.json`, read by the app's
`ThemeParityFixtureTests` and by `test/theme-parity.ts` here. Per-call params still win; a
per-call `harmony` now keeps the chapter's `varietyDial` on every chapter, where a month or
`paletteCharacter` chapter used to fall back to 0.6.

---

## `create_page` makes the page the app would — 2026-12-21

Finishes #62. **Data loss fixed:** completing a page folder that had no `manifest.json` overwrote its
`ink.svg`, `stickers.svg` and `ai.svg` with empty layers, though iCloud can deliver handwriting before
the manifest; it now writes only what is missing, as the app does. Template ids resolve like the app's:
the five built-ins (exported to `templates/builtin/`), the catalogue, then imported `.svg` files by
`data-template-id` or file name. A new chapter declares `permissions.inkReadable` (private for
reflection templates and under `Private/`); month chapters still leave it to the app. A
`.folder.json` that hasn't downloaded from iCloud is no longer replaced with a fresh one. Tests:
`test/create-page-parity.ts`; `npm run parity` notices when the app's built-ins change.

---

## Two jobs can update one page at once without losing either's work — 2026-12-21

`write_underlay`'s merge read `ai.svg`, composed, then wrote, so two server processes merging into
one page at the same moment both built on the old file and the later one dropped the earlier one's
region and art (#70). Page writes, `clear_underlay` and `set_underlay_status` now take turns
through a per-page system lock (`src/lock.ts`), and a merge reads the page again once it holds it.
The system releases the lock when a process ends, so a crashed job can't block the next. If another
job holds a page for 40s, the write is refused with nothing changed. Needs a Node with
`node:sqlite` (22.13+). Tests: `test/page-lock.ts`, with separate processes.

---

## An underlay write lands as one unit, or not at all — 2026-12-21

Finishes #60. `write_underlay` wrote new art, then `ai.svg`, deleted unreferenced art, and only
then updated `manifest.json`, so a failure partway could leave new content under an old status with
its old art already deleted. A write refused late (an unknown region name, say) could also have
replaced the page's art of the same name first. Writes and `clear_underlay` now go through
`commitAiLayer`: everything is prepared and staged first, then art, `ai.svg` and `manifest.json` are
renamed into place back to back, and unreferenced art is deleted last. They are still separate
files, so a crash between two renames can leave the old status over the new content, but nothing
the page needs is deleted. `fetch_image` now times out after 30s (body included) and stops
downloading once it passes 2 MB. Tests: `test/underlay-commit.ts`.

---

## Timed schedule lines sit at the app's baseline; collision check by distance — 2026-11-26

Finishes the schedule-parity work (F7). In `schedule`/`agenda`, a timed (non-heading) line's baseline is now the exact rule y plus `size × 0.78`, unrounded (was `round(rule + round(0.4 × pitch))`); the last-rule zero-duration fallback uses `lines[last] + size × 0.78`; text `y` is written through `fmtNum` (integers unchanged). A non-positive duration in schedule/agenda floors the start row before the one-row fallback. Other regions are unchanged. Because the timed line no longer lands exactly on a row line's baseline, `row_collision` now also fires when two non-heading entries' first baselines are closer than the smaller text height (new message "closer than one text height"); an identical baseline keeps the old message; one warning per line, all regions, warnings only. `docs/SHARED-VISUAL-SPEC.md` §7 and `docs/AUTHORING.md` updated.

---

## Meal-plan regions `dinners` + `groceries` known to the server — 2026-11-26

The app's three meal-plan templates (onionskin 273b901) print `dinners` (7 ruled day rows, `data-rows="7"`) and `groceries` (`data-list="groceries"`, an open box), which `FILL_BY_NAME`/`REGION_DEFAULTS` didn't know, so `test/parity.ts` failed (86/2). Both are now `shared`, Mulish 15/600 (the agenda/todo register), reusing existing behaviour, nothing new: `dinners` lines snap to a day row with `row` 0-6; `groceries` takes flow lines with `marker: "checkbox"`. This matches the app, which has no special handling for either name (its only rule is excluding `data-list` `groceries`/`items` regions from Reminders to-dos). New smoke cases compose all three templates. `docs/AUTHORING.md` region table updated.

---

## Schedule-block placement matches the app; shared parity fixture — 2026-11-26

Where the app and this server disagreed on schedule-block placement, the server now follows the
app (onionskin#245): left inset `max(48, gutterX)` (was `max(52, gutterX)`), right inset 20 (was
24), label `x + 8` with wrap width `width − 16` (was `+12`/`−24`), block edges unrounded, wrapped
label pitch `size × 1.3` unrounded, and plain timed schedule lines start at `max(48, gutterX)` (x only). A schedule/agenda block with an explicit `x` keeps that `x` but is 4px wider (right inset 24 → 20). All of this applies to `schedule`/`agenda` only; other regions render exactly as before.
`BANNER_PAD_X`, `REGION_DEFAULTS.schedule.xPad` and the overflow rule are unchanged. New
`test/schedule-parity.ts` checks the server against the app's shared fixture
(`../onionskin/Onionskin/Tests/Fixtures/schedule-parity.json`); skips when the app checkout is absent.
`docs/SHARED-VISUAL-SPEC.md` §7 updated.

Known delta, left for a follow-up PR: a timed line's y keeps the baseline `round(rule + round(0.4 × pitch))`; the app uses `y(at:start) + size × 0.78`. Matching it needs a collision fix first (a timed line and a row line at the same hour would overlap without the `row_collision` warning). Label-overflow rule (the app now matches the server, onionskin#307): single line overflows when `size > h`; wrapped lines overflow when `lines × size × 1.3 > h`, using the unrounded pitch in schedule/agenda.

## The `Shared/` gate retires with the app (onionskin#144 Phase B, #13) — 2026-11-21

Keyed on the app's `.ink-permissions-v1.json` marker at the library root, which the app writes
once it has stamped every existing chapter with an explicit `permissions.inkReadable`:

- **Reach:** `resolvePageRel`, `get_library`, `list_pages`, `create_page` and
  `set_chapter_theme` reach chapters under `Private/` as well as `Shared/` (`bookFolders`,
  `chapterRel`). Root content stays unreachable. A bare chapter name finds a `Private/` chapter;
  new chapters still go in `Shared/`.
- **`read_ink` is fail-closed:** only an explicit `inkReadable: true` reads ink; absent or
  malformed is private. No type inference at read time.
- **Before the marker** nothing changes (Shared-only, type-default bridge), so the server and
  the app flip together however their updates are ordered.

Tests: `test/ink-permissions.ts` (both sides of the marker).


## Fix: `merge` never drops regions over an iCloud-dataless ai.svg; theme rule matches the app — 2026-11-10

`write_underlay` with `merge: true` read the existing `ai.svg` with `readIfExists`, which
returns `null` for *any* error, so an iCloud-evicted (dataless) file, a `.ai.svg.icloud` stub,
or a locked file looked like "no ai.svg" and the page was rewritten with only the caller's
regions (#60 item 1). The merge read now tells `ENOENT` apart: a dataless file or stub is
downloaded (`brctl download`, polled up to 30s) and anything still unreadable refuses the whole
write with a clear error, before any media is written. Regression tests: `test/merge-dataless.ts`.

Theme drift (#63, MCP side): a chapter's `harmony` is now dropped only when it is `seasonal` on a
month chapter (the app's rule in `UnderlayTheme.swift`), so a `paletteCharacter` chapter with an
explicit harmony (e.g. `orchard` + `seasonal`) gets the same colours from either writer; the
default `varietyDial` is 0.6, as in the app. Tests: `test/theme-parity.ts`.

## Fix: an incomplete page folder is completed, not refused — 2026-09-22

The morning planner run couldn't write today's page. `Shared/2026-09/2026-09-22` had been left
on 2026-09-08 as a folder holding only an empty `media/` — a page create (app side) interrupted
before it wrote `manifest.json`. That stub was unreachable from both ends: `read_page` /
`read_ink` reported a bare `ENOENT … /manifest.json`, `create_page` reported "already exists",
and the app's own materializer, which judged a day by its folder NAME, skipped it on every
launch. It sat there for two weeks.

`create_page` now refuses only a destination that really **is** a page (manifest present, or a
`.manifest.json.icloud` placeholder for one still syncing). A folder with no manifest is debris:
it gets the page written into it in place — media/ untouched — and the result carries
`completed: true`. Every page-manifest read goes through one reader that names which of the
three cases it hit: no such page · a real page whose manifest hasn't downloaded yet · a folder
that exists with no manifest (and how to complete it). The app-side half — never leave the stub
in the first place, and never mistake one for a page — ships in the Onionskin repo.

## Feature: `read_page.artBrief` + `image_underfills_box` — tell the orchestrator what to generate — 2026-08-21

"Still so tiny": the art box had grown to 460×164 but GPT's 2:1 banner was height-limited to
304 wide — sized "correctly", still small. The tool should have said what shape to make.
`read_page` now returns **`artBrief`** per region with an image box: the box, its aspect, a
`generateAt` pixel size (2× the box, ≤1536 long side), and a one-line placement recipe; and a
`fit` image whose source aspect fills < 75% of the box on one axis info-flags
**`image_underfills_box`** naming the aspect to regenerate at (or `scale` to overflow). App
catalogue `17-header-240` (TestFlight 136) pairs with it: a 460×224 daily header art box that a
2:1 banner fills.

## Feature: `images[].scale` — a sticker may be bigger than its box; nested pockets — 2026-08-21

Bridget: "the header just feels so tiny." The art box was 300×104 on a 1366px page. Two fixes,
both shipped today: **`images[].scale`** (with `fit`) multiplies the contained size — a date
banner at `scale: 1.5` overflows the box into the whitespace, pinned to the box's right edge and
top so it grows left/down; `image_overflow` is intentionally not raised (off-page and cross-region
overlap still are). And app catalogue **`16-big-header`** (onionskin PR) makes the daily header
180px tall with a 460×164 art box, re-homes the `accent` pocket into the header band, and grows
`habits` to 289×282 so the illustrated tracker sticker she prefers fits pencil-checkable. The
cross-region overlap check now skips a pocket fully nested inside its host region.

## Polish: page-level delight nudges (`page_no_art`, `header_unwritten`) — 2026-08-21

Real orchestrator friction (2026-08-21 morning run): both header-image attempts "failed the
visual asset gate" — a gate the orchestrator invented — so the page shipped with no header
region at all and no image anywhere; the habits tracker was text-only. The MCP rendered exactly
what it was handed, which is the problem: nothing told the caller the page had lost its visual
moment. `composeAiSvg` now info-flags **`header_unwritten`** (a non-ink `header` region the
write didn't address) and **`page_no_art`** (a multi-region write with no `<image>` on a
template that offers an art box or accent pocket), and `write_underlay`'s description states the
contract up front: every daily page gets a banner (`fit:"contain"`, never an aspect gate), a
doodle/sticker in `accent`, a date moment, and the vector `habits: true` block. AUTHORING.md
gains principle 1½ ("Delight is functional").

## Feature: composer parity — habits block + `set_habits`, region vocab, plain labels, header clearance, parity guard — 2026-08-21

[#50](https://github.com/bsitkoff/onion_planner_mcp/issues/50),
[#49](https://github.com/bsitkoff/onion_planner_mcp/issues/49),
[#48](https://github.com/bsitkoff/onion_planner_mcp/issues/48),
[#41](https://github.com/bsitkoff/onion_planner_mcp/issues/41),
[#51](https://github.com/bsitkoff/onion_planner_mcp/issues/51). Habit trackers were hand-placed
raster stickers (broken hrefs, black boxes), the universal `accent` region and the rest of the
2026-06 family fell to fallback typography, section titles didn't match the device composer,
header text could run under the banner, and the hand-mirrored app tables had no drift check.

- **`set_habits`** (11th tool) writes `settings.json → underlayHabits` — the one settings key
  this server writes (read-modify-write, other keys preserved, garbled file refused);
  `get_library`/`read_page` surface it. **`regions[].habits: true | string[]`** draws the
  composer's vector block (13px `rx 2` square at x+6, Mulish 14 at x+26, baseline 18, pitch 21,
  `habits_overflow`), self-titled "HABITS" through a `label-habits` slot. The catalogue
  `habits` region itself ships from the app side (onionskin#225).
- **Region vocab:** `accent` (+ `accent_text` warning), `habits`, `list-1/2/3`, `last`,
  `photos`, `morning/afternoon/evening`, `weekdays`, `page`, `joys/concerns/memories` added to
  `REGION_DEFAULTS`; `accent`/`habits` to `FILL_BY_NAME`.
- **`labelStyle: "plain"`** — the composer's `sectionLabel` look (uppercase Mulish 12/700 in the
  accent at the slot origin). **Header clearance:** with art in the slot, header text wraps to
  `artSlot.x − 12`.
- **`test/parity.ts`** (run by `npm run smoke`, skips without `../onionskin`): Phosphor
  codepoints vs `Phosphor.swift`, catalogue regions/fills vs `FILL_BY_NAME`/`REGION_DEFAULTS`,
  `RAW_SVG_ALLOWED_ELEMENTS` vs `SVGParser.swift`, `FONT_FAMILIES` (now exported from `svg.ts`,
  the source of `FONT_ENUM`) vs the bundled `.ttf`s.

## Feature: `fit:"contain"`, `flatten:"paper"`, and composition warnings for images — 2026-08-20

[#47](https://github.com/bsitkoff/onion_planner_mcp/issues/47),
[#26](https://github.com/bsitkoff/onion_planner_mcp/issues/26),
[#27](https://github.com/bsitkoff/onion_planner_mcp/issues/27),
[#25](https://github.com/bsitkoff/onion_planner_mcp/issues/25),
[#28](https://github.com/bsitkoff/onion_planner_mcp/issues/28). Orchestrators invented aspect
gates and stretched art because "contain at native aspect, whitespace OK" wasn't a first-class
knob; transparent stickers rendered as scaffolding; a sticker could sit on the prose with no
signal; and a header written with text only left the printed art box orphaned.

- **`images[].fit: "contain"`** — aspect-preserving contain against the region's image box (the
  art slot when present), no margin, never flagged `image_small_for_region`. `"region"` keeps its
  8px inset. The fit guard now reads the image box, so a region whose only known box is its art
  slot still fits.
- **`images[].flatten: "paper"`** composites a PNG's alpha onto the template's paper colour
  (`paperColorOf`) before the `media/ai/` write (info `image_flattened`); an unflattened PNG with
  real alpha is info-flagged **`image_has_alpha`** (decode bounded at 4M px).
- **`image_competes_with_text`** — a line's estimated band runs under a placed image in the same
  region (once per image). **`art_slot_unfilled`** (info) — a region with a printed art box got
  text but no image. `AUTHORING.md` gains the contain-by-default rule, the two header
  compositions (banner + date / one integrated date sticker), and the `ainotes` text-first +
  footer-sticker pattern.

## Feature: `align` on structured lines, positioned `<tspan>` accepted, typography warnings — 2026-08-20

[#33](https://github.com/bsitkoff/onion_planner_mcp/issues/33),
[#42](https://github.com/bsitkoff/onion_planner_mcp/issues/42),
[#29](https://github.com/bsitkoff/onion_planner_mcp/issues/29). Centred/right-aligned text was
unreachable through the structured API (only raw svg with hand-measured x), the validator still
rejected the `<tspan x/y/dy>` the app has rendered since build 121, and nothing flagged 11px
body copy or Caveat-set to-dos.

- **`lines[].align: "left" | "center" | "right"`** — resolved against the region box and emitted
  as `text-anchor="middle"|"end"` **per `<text>`** (renders on every app build); wrapped
  continuations share the anchor, a banner heading's pill shifts with it, `text_overflow`
  measures from the anchor. A marker/icon on an aligned line is skipped (`align_marker_ignored`,
  info); a region with no width degrades to left (`align_unbounded_region`, info).
- **`tspan` joins `RAW_SVG_ALLOWED_ELEMENTS`**; `scanRawSvgTspans` warns `raw_svg_tspan_attrs`
  for per-run attributes the app ignores (anything but `x`/`y`/`dy`) and info-flags
  `raw_svg_tspan_unpositioned` for a bare tspan (flattens with a space). Both raw-svg sites.
- **`text_too_small`** (body `size < 13`) and **`handwriting_body_font`** (info, once per region:
  Caveat/Fredoka body copy in a planner region — opt out with `fontPersonality: "clean"` or a
  per-line `font`). `AUTHORING.md` gains "Font roles" + "Alignment"; the raw-SVG section is
  rewritten to the shipped tspan / inheritance contract. Shantell Sans (asked for in #29) is not
  in the closed font set and isn't added.

## Fix: minted month chapters carry `year`/`month`; spec re-verified (hour gutter, no printed checkboxes) — 2026-08-20

[#43](https://github.com/bsitkoff/onion_planner_mcp/issues/43),
[#44](https://github.com/bsitkoff/onion_planner_mcp/issues/44). On Aug 1 create-on-write reached
`Shared/2026-08` before the app had, leaving a `.folder.json` with no `year`/`month` — month-ness
is metadata, never the folder name, so the app saw a plain chapter (no overview, no day
materialization). And `SHARED-VISUAL-SPEC.md` §1/§2 still carried 2026-06 "Verified" claims that
the catalogue had since inverted.

- **`createPage` stamps `year` + `month`** when it mints a `YYYY-MM` chapter, merging into any
  existing config (other keys preserved) and writing **no placeholder `title`** — a non-empty
  title blocks the app from filling "September 2026". Non-month chapters are unchanged.
- **`order` is inserted chronologically** among `YYYY-MM-DD` siblings (a back-filled earlier day
  no longer lands after later ones); non-date names keep their positions.
- **Spec re-verified 2026-08-20 against catalogue 14:** hour labels are per style (cozy/colorful
  schedule + agenda print a 34px IBM Plex Mono gutter; minimal none) and **no shipped template
  prints checkbox squares** — so the template-id-keyed `printed_checkboxes` warning
  (`PRINTS_OWN_CHECKBOXES_RE`) is retired: authors always draw `marker: "checkbox"`. A smoke
  check now audits the catalogue for printed boxes instead of trusting a list. The same facts are
  corrected in `ON-DEVICE-UNDERLAY.md` and `MCP-INTEGRATION.md`; CLAUDE.md's renderer gotcha is
  trued up to the app's shipped `<tspan x/y/dy>` support and `<g>`-inherited
  `text-anchor`/`font-weight` (onionskin#211/#212).

## Fix: sub-hour times interpolate, row pile-ups warn, tagged `art-header` + hour gutter — 2026-08-20

[#32](https://github.com/bsitkoff/onion_planner_mcp/issues/32),
[#30](https://github.com/bsitkoff/onion_planner_mcp/issues/30),
[#31](https://github.com/bsitkoff/onion_planner_mcp/issues/31),
[#45](https://github.com/bsitkoff/onion_planner_mcp/issues/45),
[#44](https://github.com/bsitkoff/onion_planner_mcp/issues/44) (code half). A `13:30` event drew on
the 2 PM rule (`rowForTime` rounded to a whole row — `.5` rounds up), 30 `row`s into a 15-row grid
piled 16 strings onto the last rule with `warnings: []`, 40 flow lines ran 500px past the `ainotes`
box silently, and the docs promised a "more lines than ruled rows" warning that never existed.

- **`rowForTime` is fractional; `ruledY` interpolates** between rules for both plain `time` lines
  and washi blocks (a 13:30–14:30 block starts halfway down the 1 PM interval). Whole hours are
  bit-identical to before; the one-interval minimum block height still applies (`r2 − r1 < 1`).
- **New warnings:** `row_out_of_range` (names the clamp instead of folding silently),
  `row_collision` (two different `lines[]` entries on one baseline — wrapped continuations of one
  entry never count, headings exempt; #31's distinction), `text_below_region` (a single-segment
  baseline + descender below the box; wrapped blocks were already covered).
- **Tagged art slot (onionskin#224):** `parseRegions` prefers a nested
  `<rect data-region="art-*">` as `Region.artSlot` (+ new `artSlotName`), falling back to the
  untagged dashed rect the live library's frozen pages still print. The region's own box is now
  the first rect with *no* `data-region` — no longer "the first rect", which would have made the
  300px art rect the header's box had it ever been listed first.
- **`Region.gutterX`** (where the horizontal rules start: 34 on the cozy/colorful schedule +
  agenda, which print an IBM Plex Mono hour gutter; 0 on minimal) — default text/block x is
  `max(xPad, gutterX)` so nothing overdraws the printed hour numbers. Explicit `x` still wins.

## Fix: header images size/place against the illustration sub-box, not the full band — 2026-08-20

[#45](https://github.com/bsitkoff/onion_planner_mcp/issues/45). A daily `header` group ships a
second, untagged dashed `<rect>` — the banner-art drop-zone (e.g. 300×104 at the band's right) —
but `parseRegions` kept only the first non-`label-` rect and dropped it. So image floors and
`fit: "region"` measured against the full 912×116 band: a correctly-sized ~300px banner was
flagged `image_small_for_region`, `fit: "region"` spanned the date text, and the dashed box was
left empty (the orphaned box in [#25](https://github.com/bsitkoff/onion_planner_mcp/issues/25)).

- **`template.parseRegions` now surfaces `Region.artSlot`** — a dashed, `data-region`-less rect,
  detected by its `stroke-dasharray` (distinct from the box and any `label-*` slot). null on
  templates with no such placeholder (agenda/monthly/todo/reflection/blank headers).
- **`svg.imageBox` makes the art slot the effective box for images** — `corner`/`fit: "region"`
  placement and `imageSizeFloor` all target it, so a header banner lands in the box (covering the
  placeholder) and a right-sized banner isn't flagged too-small. Text placement still uses the
  full region box. `read_page` advertises `artSlot` + the slot-scaled `imageFloor`.
- Needs [onionskin#224](https://github.com/bsitkoff/onionskin/issues/224) for the clean,
  app-tagged art rect + composer/template reconciliation; this ships the interim heuristic.

## Fix: a dangling `<image href>` now warns instead of rendering blank — 2026-08-20

[#46](https://github.com/bsitkoff/onion_planner_mcp/issues/46). A raw-svg `<image href="media/ai/…">`
pointing at a file that was never written (a stale filename, or bytes not supplied through
`images`) passed through unchecked and rendered blank on device — the real "stale filenames"
failure. `page.ts:validateImageHrefs` now scans the final `ai.svg` and warns
**`image_href_missing`** for any `media/ai/` reference with no file written this call or on disk
(covers the raw-svg and post-merge paths; structured images set their own href and never
false-warn). Docs (`AUTHORING.md`) now spell out the `name`-stem contract: supply bytes through
`images` and let the server own the filename.

## Fix: a `showHours`-only region no longer trips a false `empty_region` — 2026-07-24

[#38](https://github.com/bsitkoff/onion_planner_mcp/issues/38). `showHours: true` on its own is
a legitimate write — it stamps the hour gutter into a timed grid whose template prints no hour
numbers — but `composeAiSvg`'s `drewNothing` backstop didn't count it. The call reported that
nothing was drawn *and* that a merge would clear the region, both false while the composed
`ai.svg` contained the labels. `empty_region` is a `severity: "warning"` aimed squarely at
unattended callers, so a false positive there trains an orchestrator to ignore the one warning
meant to catch genuinely dropped content — and its "in merge mode this clears the region" clause
could push a caller into an unnecessary corrective rewrite.

- **`hourLabelsDrawn` gates the term**, set only where the `showHours` branch actually emits
  labels. A `showHours` that no-op'd — no ruled rows, or no resolvable `startHour` — still
  counts as empty, and keeps its existing `time_unruled_region` / `time_missing_start_hour`
  info warning.

Smoke 349 checks, all passing (6 new, including the backstop's real job asserted intact) · tsc
clean.

## Fix: a blank `chapter` can no longer write into `Shared/` itself — 2026-07-24

[#40](https://github.com/bsitkoff/onion_planner_mcp/issues/40). `chapter` was typed
`z.string()` with no minimum, and `normalizeChapter("  ")` reduces to `""` — so
`writeChapterTheme` built `Shared/` + `""`, which `resolvePageRel` resolves to the `Shared/`
directory itself (it explicitly permits `abs === base`). The existence check passed (Shared/
*is* a directory) and the theme block was written to `Shared/.folder.json` — a file outside the
documented write scope, which would sync to the iPad, and which the returned `chapter:
"Shared/"` gave the caller no way to undo. `create_page` shared the gap and failed with an
opaque `Illegal path "Shared//name"` instead of naming the real problem.

- **New `paths.ts:requireChapterName`** — normalize, then throw on an empty result. Used by
  both `writeChapterTheme` and `createPage`, so the guard sits on the shared path rather than
  being duplicated per tool.
- **`.min(1)` on both `chapter` schemas** closes the MCP surface, but the guard stays in
  `page.ts` too: `"  "` clears `.min(1)`, and the dev CLI and any direct `page.ts` caller
  bypass zod entirely (the same belt-and-suspenders reasoning `applyKnockout`'s `chromaColor`
  re-check already uses).
- `listPages`' optional `chapter` is untouched — it's read-only, and a blank value there just
  lists every chapter.

Smoke 343 checks, all passing (8 new) · tsc clean.

## Fix: `theme:"gold"` honours the chapter's palette again — 2026-07-24

[#35](https://github.com/bsitkoff/onion_planner_mcp/issues/35). Both the tool schema and the
code's own docstring promised the back-compat `theme:"gold"` preset resolves **dynamically** to
the chapter's palette. It didn't: `THEMES` is a module-level constant, so `gold: defaultTheme()`
froze a snapshot at import time built from the *default* character (`tidewater`), and
`resolveTheme` handed that object straight back before the `paletteCharacter` / `monthlyMonth`
branch was ever reached. Every `theme:"gold"` call collapsed onto the default blue — silently,
so an unattended write had no signal. It also put `read_page.underlay` (which resolves via the
default path) at odds with what a `theme:"gold"` write actually composed, exactly the drift the
`underlay` block exists to prevent.

- **`gold` is no longer a member of `THEMES`.** It names the *dynamic default path*, so it now
  falls through to the accent / `monthlyMonth` / `paletteCharacter` branches and resolves per
  call. `theme:"gold"` is once again indistinguishable from passing no theme at all.
- **`THEME_NAMES` still lists it** (`["gold", ...presets]`) — it remains a valid name.
- **`bright`/`cozy`/`editorial` are untouched** — those are *meant* to be fixed palettes, and
  the bug only ever misfired for `gold`.

Smoke 335 checks, all passing (11 new — every palette character × gold, monthly inks, chapter
accent, plus the three fixed presets asserted to stay fixed) · tsc clean.

## Fix: `images[].maxDimension` can finally clear the 2 MB cap — 2026-07-24

[#36](https://github.com/bsitkoff/onion_planner_mcp/issues/36). `maxDimension` is documented in
three places as the way to get an over-large source past the size limits *instead of* resizing
by hand, but `resolveImages` ran the hard 2 MB check on the **source** bytes and threw several
steps before it ever looked at `maxDimension` — so the escape hatch was unreachable for exactly
the images it exists for. The error even told the caller to do by hand the thing the feature
automates. It hit the overnight path hardest: a caller using `images[].path` (so generated art
never crosses the model context) is the one most likely to hand over a full-resolution PNG.

- **Size checks defer to the resampled bytes when `maxDimension` is set.** The hard cap and the
  soft `image_large_for_sync` warning both move to after the downscale — warning about a size
  we're about to fix is noise. Everything still runs before a single byte is written.
- **Unchanged where it should be:** no `maxDimension` → the cap still throws on the source; a
  source still over 2 MB *after* its downscale still throws; a JPEG over `maxDimension` still
  gets the "PNG sources only" error.
- **New `MAX_DECODE_PIXELS` ceiling (32 M px).** The byte cap used to implicitly bound the
  in-process RGBA decode; deferring it means a highly-compressible monster source could
  otherwise inflate unbounded. Far above any planner art.

Smoke 324 checks, all passing · tsc clean.

## Fix: banner pill labels stay legible on a caller-supplied fill — 2026-07-24

[#37](https://github.com/bsitkoff/onion_planner_mcp/issues/37). A `regions[].labelFill` or a
heading line's `fill` becomes the **pill** under a banner theme, and the pill's label was
hard-coded to `theme.bannerText` (`#FFFFFF`). A pale hex therefore composed white-on-near-white
— `#FFFFFF` on `#FFF9E0` is ~1.03:1, an invisible heading — with **no warning**, on the write
path that has no human watching. The same hex passed as body text *was* auto-darkened, so the
behaviour was inconsistent and undiscoverable from the schema. It was also easy to hit by
accident: `headingStyle` isn't caller-chosen, it falls out of the resolved theme
(`varietyDial < 0.4` → underline, else banner), so the identical `fill` meant "legible label" on
one theme and "invisible label" on another.

- **The caller's colour stays verbatim on the pill; the label text moves.** New
  `color.ts:pillTextHex` picks `#FFFFFF` when it already clears 4.5:1 on that pill, else the
  theme's floored ink — whichever reads better. Banding the fill (the first thing tried) is
  *not* a fix: HSL lightness doesn't bound luminance, so a banded pale yellow still sits at
  ~1.4:1 under white. Keeping the fill raw also matches Rule 1's "raw hex is fills-only".
- **New `banner_label_contrast` warning** when neither candidate clears the floor (a mid-tone
  pill like `#808080`) — a signal instead of silence.
- **Theme-derived banners are untouched** — they're design-reviewed constants already banded for
  white text, and only caller-supplied fills bypassed a guard.
- Docs: `SHARED-VISUAL-SPEC.md` §5 (new pill-label rule), the `labelFill` / `lines[].fill`
  schema descriptions in `src/index.ts` (which said only "Override the label banner color").

Smoke 317 checks, all passing · tsc clean.

## Colour system confirmed — OKLCH lift, 12 monthly palettes, `inkReadable` — 2026-07-10

Bridget's 2026-07-10 sign-off resolves the four items the 2026-07-09 work flagged as proposals
(decision text: `handoff-color-system/color-decisions-confirmed.md`). Nothing here is a new
feature — it turns proposals into shipping tokens and wires two idle paths.

- **Pre-lighten offset is `liftForUnderlay = 0.14` in OKLCH lightness, not HSL.** HSL lightness
  isn't perceptually uniform, so a fixed HSL step lifted yellow inks far more than blue and the
  darkness ladder looked uneven per ink. `src/color.ts` gains self-contained sRGB↔OKLab helpers
  (`hexToOklab`/`oklabToHex`, Ottosson's matrices) and `liftForUnderlay` now steps the OKLab L
  axis, still clamped at the ≥4.5:1 contrast floor (the clamp wins — a near-floor ink collapses
  onto the floor, accepted per sign-off). The WCAG floor + Rule 1 darkening stay in sRGB/HSL.
- **Sunbaked's 5th ink is mahogany `#6E3320`** (was umber `#6F4A33`, which duplicated Field
  notes) — a deeper warm anchor (~9.7:1 on paper), dedupes. The rest of the six characters + 30
  ink hexes are unchanged and now **shipping tokens**, not a proposal.
- **`monthlyInks` wired — 12 distinct per-month palettes.** Replaces the old 4-season algorithmic
  formula with the confirmed table (each month steered off its sticker set, no black/muddy
  near-neutrals, all AA on paper). A **calendar chapter** (carrying `month` in its `.folder.json`)
  now derives its 5 default inks from `monthlyInks[month]` and **skips the palette-character
  picker** (`ThemeInput.monthlyMonth`, set by `resolveThemeInput`; outranks `paletteCharacter` on
  the default path). `read_page`'s `underlay` reflects it automatically.
- **`read_ink` honours `permissions.inkReadable`.** A `permissions` block (sibling to `theme`)
  on the chapter `.folder.json` gates ink reads: explicit value wins; absent, it resolves from
  chapter type (**monthly → readable, reflection → private, everything else → readable**).
  `readInk` refuses when false with a clear message; writing the underlay stays ungated. The
  everything-else fallback is the MCP's stand-in for the app's global new-chapter default (which
  it can't see) — the one remaining NEEDS-CONFIRM. `resolvePageRel`'s Shared/ guard is untouched
  (retires with the app's gate in the same release, #13).
- Docs: `SHARED-VISUAL-SPEC.md` §0 (OKLCH lift + monthly derivation), `AUTHORING.md` (monthly
  self-colouring + the `read_ink` refusal), `MCP-INTEGRATION.md` (the confirmed `inkReadable`
  key), `ROADMAP.md` (proposals → confirmed).

Smoke 311 checks, all passing · tsc clean.

## `read_page` exposes each region's printed text — 2026-07-09

Closes [#9](https://github.com/bsitkoff/onion_planner_mcp/issues/9). An orchestrator had no
way to see that a template already prints chrome (e.g. daily-minimal's header prints "TODAY")
short of memorizing per-template facts — the 2026-07-05 morning run wrote "Sunday, July 5" as
a text line under a date banner the template already drew.

- `template.ts`: `Region` gains `printedText: string[]` — every `<text>` node's content
  (trimmed, in document order) parsed directly out of that region's own `<g>` in
  `template.svg`. Empty when the template prints nothing there.
- `read_page`'s tool description documents it: check `printedText` before writing a line so
  you don't double-write content the template already shows.
- `docs/AUTHORING.md`: a short note pointing at `printedText` instead of memorized
  per-template chrome facts.
- `test/smoke.ts`: covers a template that prints chrome-only text (daily-minimal's "TODAY"),
  a region with no `<text>` (empty array), and a styled template's section label + numeric
  hour-line text (numbers, since fast-xml-parser parses numeric text content as `number` not
  `string` — `textNodeContent` stringifies both). 267/267 passing · tsc clean.

## Region recommended-image-size signal (`imageFloor`) — 2026-07-09

Closes [#10](https://github.com/bsitkoff/onion_planner_mcp/issues/10). The `image_small_for_region`
warning used a generic 35%-of-box heuristic because the server had no notion of what an image
*in this region* actually needs — the habits-tracker case (~245px tall so the checkboxes stay
pencil-checkable) lived only in skill prose. Implemented the server-side per-intent heuristic
(no app/template-contract coupling, unlike the declared `data-*` alternative also sketched in
the issue):

- `svg.ts`'s new `imageSizeFloor(region)` returns a declared 245×245 floor when a region's own
  `intent` marks it interactive (matches `/\bhabit\b/i` — the one recurring case the shipped
  catalogue documents, e.g. ainotes' "a habit sticker or small image"), else the previous
  35%-of-box heuristic. One function backs both the warning and the new signal, so they can't
  drift.
- `read_page`'s regions gain `imageFloor: {width, height, interactive} | null` — the same floor
  a write will warn against, so a caller can size an image right the first time instead of
  iterating on `image_small_for_region`.
- `docs/AUTHORING.md` points at `imageFloor` instead of the hand-maintained "~245px" note.
- `test/smoke.ts`: `imageFloor` on an interactive region (ainotes) vs a non-interactive one
  (todo) parsed from geometry; a 150×150 image that clears the old 35%-of-box heuristic in
  ainotes' box but still trips the declared 245px floor, and the same size staying quiet in a
  non-interactive region. 268/268 passing · tsc clean.

## Server-side image downscale + fit-to-region sizing — 2026-07-09

Closes [#8](https://github.com/bsitkoff/onion_planner_mcp/issues/8). The 2026-07-05
morning-run transcript burned several rounds resizing PNGs with Python because the server's
only response to an oversized image was to throw; separately, callers hand-computed a
`width` from `read_page` geometry to fit an image into a region.

- `images[].fit: "region"` — sizes the display box to fit inside the region's own box
  (aspect-preserving contain, inset by `margin`), resolved once the region's geometry and the
  image's intrinsic dimensions are both known (`page.ts:resolveImages`, now given the
  template's parsed regions). Mutually exclusive with `width`/`height` — omit both.
  `write_underlay` now parses template geometry *before* resolving images (previously after)
  so this lookup is available.
- `images[].maxDimension` — downscales an over-large source instead of throwing/warning,
  re-encoding the actual bytes (not just resizing on disk beforehand). PNG only: a new
  `resampleToMaxDimension` (`png.ts`) is a box-filter (area-average) downsample, chosen over
  nearest-neighbor for less aliasing, sitting next to the existing hand-rolled codec
  (`decodePng`/`encodePng`/`chromaKeyPixels`). A JPEG source over the limit still throws a
  clear error — no JPEG decoder in this codebase's minimal PNG-only codec.
- New `image_downscaled` info warning reports the before/after dimensions when
  `maxDimension` triggers a resample.
- `docs/AUTHORING.md` documents both knobs in the image-sourcing recipe.
- `test/smoke.ts`: covers `fit: "region"`'s computed size (derived from parsed geometry, not
  hard-coded), the `fit`+explicit-`width` mutual-exclusion error, a real PNG resampled and
  re-written smaller on disk, the `image_downscaled` warning, and the JPEG+`maxDimension`
  error. 269/269 passing · tsc clean.

## Gold retired — the underlay renders in the chapter's colours — 2026-07-09

The app's 2026-07-09 colour-model rewrite lands server-side (issues #18/#19/#20; decision
text: `onionskin/design/handoff-decisions-2026-07-09/decisions-source.md`; spec owner
`design/UNDERLAY-VISUAL.md` forthcoming, onionskin#23). Gold (`#9C7C1A`) is no longer a
fixed seed anywhere — no `GOLD` constant, no gold preset colour, no gold fallback.

- **Chapter-derived default palette.** With no `harmony`/`accent`/preset override, the
  underlay palette derives from the chapter's `paletteCharacter` (`.folder.json → theme`,
  additive key; 5 ink hexes mirrored from the app's `InkPalette.swift`), lifted lighter than
  the user's ink by one constant (`liftForUnderlay`, offset 0.14) and clamped at a real
  WCAG ≥4.5:1 contrast floor on paper — the three underlay-palette rules. `theme: "gold"`
  survives only as a back-compat *name* that resolves to this dynamic default.
- **Rule 1 on per-line overrides.** Any caller-supplied colour drawn *as text* (a line's
  `fill`, an underline label's `labelFill`, calendar day numbers) is auto-darkened to the
  floor; raw hex passes through untouched only on no-text fills (washi tint, banner pills,
  markers/icons).
- **Washi blocks follow the 2026-07-09 spec.** `rx` 6→8, default tint opacity 0.22→0.16;
  the tint now defaults to the **chapter's `chromeAccent`** (else `theme.accent`); and the
  **minimum block height is one schedule-line interval read from the template's ruled
  lines** (info `washi_block_min_height`) — a sub-interval or backwards span draws a visible
  minimum tape instead of degrading to a bare time line, superseding #17's fallback (which
  now survives only for an event starting on the grid's last ruled line, where no block fits).
- **New chapter-theme keys (additive):** `customInk1`/`customInk2` (extra ink slots appended
  to the character's 5-ink pool — the app's 7-slot tray) and `displayName` (advisory), on
  `set_chapter_theme` and `ChapterTheme`. A chapter's `paletteCharacter` outranks the
  chapter's own `harmony`/`varietyDial` (its colour identity wins), while per-call adaptive
  params still override everything.
- **`read_page` returns `underlay`** — the resolved (lifted + floored) palette a default
  write will use (`text`/`serif`/`accent`/`banners`/`headingStyle`/`washiTint`), computed by
  the exact `resolveThemeInput → resolveTheme` path `write_underlay` takes, so the advertised
  and composed palettes can't drift. Orchestrators should pick per-line `fill`s from it.
- **`merge` keeps old colours verbatim** — a region last written under the old gold stays
  gold until that region is rewritten. Intentional (merge preserves untouched regions
  byte-for-byte), documented in `AUTHORING.md`.
- Docs: `AUTHORING.md` gains the **one-text-box-per-logical-block hard rule** (#18), the
  template-driven washi geometry, and the sparse-day rule framing; `MCP-INTEGRATION.md`
  states the 2026-07-09 permission model (underlay writes ungated; `read_ink` gated by the
  app's per-chapter ink-read toggle once it ships — `resolvePageRel`'s Shared/ containment
  stays until the app retires the gate, #13); `SHARED-VISUAL-SPEC.md` §7 + resolved-decisions
  updated to the new washi/palette facts.

**Needs-confirm (design proposals, not final tokens):** the pre-lighten offset **0.14**
(`liftForUnderlay`), the six palette-character ids + 30 ink hexes (hand-mirrored from the
app worktree's `InkPalette.swift`), the monthly-ink formula (`monthlyInks`, exported but
unwired), and the ink-read toggle's `FORMAT.md` key name (undecided app-side).
*(All four confirmed 2026-07-10 — see the entry at the top of this file. The offset is
now OKLCH `0.14`, the hexes are shipping tokens, `monthlyInks` is wired to 12 monthly
palettes, and the toggle is `permissions.inkReadable`.)*

Smoke 279 checks, all passing · tsc clean.

---

## Washi-tape blocks widened + long labels wrap — 2026-07-06

The schedule's washi-tape duration block was subtracting its wide *left* gutter (reserved for
the printed hour labels) from the *right* edge too, leaving ~52px of dead space unused on every
block and making long event names run off the tape. Fixed:

- The block's right inset is now the standard margin (`DEFAULT_X_PAD`), not a second helping of
  the schedule's own `xPad` — widens the live schedule tape from 185px to 213px.
- A label still too long for the widened block now wraps into multiple lines (reusing the same
  wrap heuristic as `ainotes`/`todo`) instead of overflowing past the right edge; if the wrapped
  lines still can't fit the block's height, warns `washi_block_label_overflow` — previously this
  case was silently drawn overflowing with no warning at all.

Smoke +2 checks, all passing · tsc clean.

---

## Image-sizing + raw-svg guardrails — 2026-07-05

The 2026-07-05 morning CoWork run failed in ways a human had to catch by eye; this pass turns
each of those into a write-time signal (issues #1–#6, closed by `135d2e5`):

- **`image_aspect_mismatch`** (warning) — a caller-supplied `width`+`height` off the source
  aspect renders visibly stretched (the app scales `<image>` to the exact box); the message
  gives the aspect-true height. The stretched-date-sticker failure, caught at write time.
- **`image_small_for_region`** (info) — a center/default-placed image floating tiny in a big
  box (the unusable ~90px habits tracker); deliberate corner/x-y accents stay quiet.
- **`image_dimensions_large`** (info) — the docs' ≤1536px guideline is now actually checked.
- **`raw_svg_large`** (warning) — a >256KB raw `svg` doc, almost always embedded art that
  should be `images[].path`.
- `fetch_image` no longer leaves its download behind when `removeBackground` fails.
- Schema + `AUTHORING.md` now state the washi preference outright: an event with a real
  start/end gets `endTime`/`durationMin` (duration block); a bare `time` line is for
  point-in-time notes. And: omit image `height` to aspect-fill.
- **Sub-hour events no longer vanish** (#17): a `time`+`endTime` span that snaps to zero rows
  (a 20-min meeting on a 1-row-per-hour grid) used to drop the whole line — block *and* text.
  It now falls back to a plain time-anchored line; `washi_block_zero_duration` downgraded to
  info ("drawn as a plain time line instead"). Found by dryRun against the live 2026-07-06
  page while switching the skills to washi blocks.

Smoke 261 passed / 0 failed (+8) · tsc clean.

---

## Image-authoring hardening — 2026-07-03

A live end-to-end run — generate art with a remote image MCP (`gemini-image`), decode to a
local PNG, place it into a real daily page (`Shared/2026-07/2026-07-03`), render on the iPad —
proved the **pipeline works** (generate → decode → `images[].path` → `media/ai/` href → composited
on device; a clean die-cut sticker landed correctly). But it surfaced that **getting *clean* art
into the underlay was the fragile part, and the fragility fell on the *agent***: the author had to
*know* model quirks (Gemini's `transparent_bg` paints an opaque **checkerboard**, not alpha —
confirmed: corner pixels `srgba(97,97,97,1)`, alpha mean 250/255) and hand-roll image surgery
(rembg cleanly cut a solid subject but **erased** a diffuse floral spray; a magenta chroma-key
preserved it where rembg failed). This pass moved that burden into the server + docs, and fixed
the wrap-correctness bugs the same test exposed. All items below shipped.

### Correctness bugs the test exposed (`svg.ts`)
- **E. Box-region wrap cursor now reserves space for wrapped continuations.** `flowBaselines`
  previously advanced its running cursor by a flat line-height regardless of how many segments a
  line wrapped into, so the next line's baseline landed on top of the previous line's own
  continuations. `flowLineAdvance` mirrors the render loop's own wrap predicate/width math (font,
  marker/icon advance, `wrapText`) to reserve `Math.max(lineH, segments.length * subPitch)`
  instead — the common non-wrapping case keeps today's rhythm; a wrapping line reserves real height.
- **F. Overflow warnings now catch a box-region wrap collision, not just ruled-row/box-bottom
  overflow.** The Phase-2.5 `wrapped_text_vertical_overflow` check gained a box-region-only branch
  comparing a wrapped line's reach against the *next* line's own reserved flow baseline
  (`flowBases[i+1]`) — a defense-in-depth backstop once E's cursor fix is in place, and the only
  guard for an explicit-`y` next line placed too close to a wrapping flow line above it.
- **G. `ainotes`/`quote`/`affirmation` default size dropped 26px → 16px** (`REGION_DEFAULTS`,
  `svg.ts`) — the old default all but guaranteed overflow for a multi-sentence AI-voice note.

### The server absorbs the image knockout (`page.ts` / `index.ts` / new `src/png.ts`)
- **A. `images[].knockout` — background removal in the placement path.** A region's `images[]`
  (base64 `data` or local `path`) can now carry `knockout: "subject" | "chroma" | "none"`
  (default `"none"`), resolved in `page.ts:resolveImages` before the `media/ai/` write:
  - `"subject"` — a saliency cutout via the same rembg pipeline `fetch_image`'s `removeBackground`
    already uses (same Python-API-direct invocation, same clear-error-on-missing-dep behaviour) —
    best for a clean single subject.
  - `"chroma"` + `chromaColor` (+ `tolerance`, default 30) — keys a solid uniform background to
    transparent. A pure pixel op needing no new dependency: a new minimal PNG codec (`src/png.ts`)
    hand-rolls chunk framing/CRC32/scanline (un)filtering on top of Node's built-in `zlib` for the
    DEFLATE stream, scoped to 8-bit RGB/RGBA non-interlaced PNGs (sufficient for AI-generated art;
    other PNG shapes reject with a clear, actionable error rather than mis-decoding).
  A knocked-out image's resolved format is always `"png"` regardless of any declared `format`
  (chroma needs alpha; rembg's own output is already PNG).
- **D. base64→path decode pattern — documented, not built.** Scoped to `docs/AUTHORING.md` only
  (extends the existing "sourcing recipe"): decode a remote image MCP's base64 response to a local
  temp file and pass `images[].path`, rather than inlining `data`, for overnight/automated writes.
  `fetch_image` stays URL-only — building a generalized base64/file-input bridge for it was lower
  leverage than the correctness fixes and knockout feature in this same pass.

### Teaching the agent to prompt *any* image model (`docs/AUTHORING.md`)
- **B. Model-agnostic prompting recipe**, added to `docs/AUTHORING.md`: don't rely on "transparent
  background" (many models bake an opaque checkerboard into the actual pixels); clean single
  subject → generate normally → `knockout:"subject"`; diffuse/soft art (sprays, washes, foliage) →
  generate on a solid uniform colour absent from the subject (e.g. magenta) → `knockout:"chroma"` +
  matching `chromaColor`; soft-edged vignette → generate on the page's own `paperColor` (C) and
  place it opaque, no knockout. Format constraints (PNG/JPEG, ≤2MB, ≤~1536px) stated once.
- **C. `read_page` surfaces `template.paperColor`.** Investigating this against the real
  `../onionskin` template fixtures found that **no shipped template draws its own full-bleed
  background rect** — the page's paper colour is the app's own fixed canvas constant. `paperColorOf`
  (`template.ts`) still scans for a template-drawn background rect first (forward-compatible with a
  future template that has one), but falls back to a new `PAPER_COLOR = "#FFFEFB"` constant (the
  app's `--paper-0` / `Palette.swift paper0`) rather than `null` — the same shared-constant pattern
  as `GOLD` — so the field is actually usable today instead of shipping as a no-op.

### Label / grid ergonomics the test surfaced
- **H. `read_page` regions report `labelFilled`.** `template.hasLabels`/`Region.labelSlot` only
  ever reported the *template's* geometry, not whether a region's printed label slot was actually
  filled — a page of blank pills, wrongly assumed styled. `read_page` now cross-references each
  region's `labelSlot` against the current `ai.svg`: it extracts that region's own group (via
  `extractRegionGroups`, now exported from `svg.ts` — the same depth-aware scanner the
  2026-07-02 merge fix introduced) and checks for the label banner's `letter-spacing="0.1em"`
  marker (unique to that render path). `RegionRead.labelFilled` is `true`/`false`/`null` (no slot
  to begin with) — so an agent no longer has to assume a printed slot means content exists.
- **I. Optional server-stamped hour labels (`showHours`).** A region with ruled rows and a
  resolvable `startHour` can now request compact hour labels ("7a"/"12p") stamped at each
  whole-hour row — for an agenda-style grid that prints no hour numbers of its own. A no-op with
  an info-level `time_unruled_region`/`time_missing_start_hour` warning (reusing the existing
  codes, not a content-dropping severity) when there's nothing to anchor to.

**Not an app bug.** The on-device renderer faithfully drew the *opaque* checkerboard pixels our PNG
contained — the checkerboard was baked into our generated image, not a render fault (the clean sticker
confirms alpha is honoured). No app-side items came out of this test.

Smoke test: +25 (250 total, 0 failed) · `npx tsc --noEmit` clean · chroma knockout additionally
verified against a real fixture library over the actual filesystem/CLI path (not just the smoke
suite's synthetic fixtures), decoding the written `media/ai/*.png` back to confirm per-pixel alpha.


## App-contract sync — 2026-07-02

The app's 2026-07-02 evening audit (its `design/DECISIONS.md` C1–C7 / #42–#48) pinned the
contract this server writes against. What that settles here:

- **The template/region contract is locked (app E0 closed).** Region attributes
  (`data-region` / `data-fill` / `data-intent` / `data-list` / `data-cols` / `data-rows` /
  `data-start-hour` / `data-rows-per-hour`), the 1024×1366 authoring space, and the theme keys
  are now pinned in the app's `FORMAT.md §2/§4` + `TEMPLATES.md §3`. Our `parseRegions` /
  `deriveFill` already consume all of it — no code change, just a stable target.
- **Coordinate space (app C1):** pages are authored at 1024×1366 AND `manifest.size` is
  authoritative per page — writers MUST read it. Already an invariant here (see above);
  now it's the app's written rule too.
- **`theme.accent` is registered (app C4).** The additive `accent` hex this server writes via
  `set_chapter_theme` is now an official optional `FORMAT.md §4` theme key (underlay body
  colour, AA-floored on cream, distinct from `chromeAccent`). **Resolves item 2 of
  `app-bugs-2026-06-30.md`.**
- **Renderer verifications (app C8, answers to item 3 of `app-bugs-2026-06-30.md`):** the app
  confirmed its renderer does **NOT clip** a region-overflowing `<image>`
  (`SVGCanvasRenderer.swift:68-73` draws anywhere) — so our `image_off_page` /
  `image_overlaps_region` warnings are the only guardrail; keep them prominent. The stacked
  wrapped-`<text>` baseline check is still owed by the app.
- **Live-page migration is app-side work (app C5 → its D21):** empty/future day-pages get
  auto-restamped to the redesigned templates; ink-bearing pages migrate via a one-tap opt-in
  (the app never re-flows ink). Nothing for this server to do besides keep the legacy region
  fallbacks until it lands.
- **Track app C7 (Shared/-gate retirement):** when the app ships its E2 encryption lock and
  retires the `Shared/`-only visibility gate, **`resolvePageRel` (`src/paths.ts`) must change
  in the same coordinated release** (the app decision names this file). Nothing to do now —
  code against the shipped `Shared/`-gate — but this is a standing cross-repo coupling.
- **`ink.svg` precision (app A5.14):** the app tightened ink coordinates to 2 decimals partly
  for our `read_ink`. Server-side we now strip `data-stroke` streams from `read_ink` by
  default (below); if payloads are still heavy, the app's lever is resample density.

### Bug/polish pass (2026-07-02, same audit)

- **`merge` no longer corrupts `ai.svg` when a region nests `<g>`.** The old regex extraction
  stopped at the first `</g>`, so a raw per-region `svg` fragment containing a nested group
  produced an unclosed `<g>` after merge — Apple's XMLParser then rejected the document and
  the gold layer silently vanished on device. `extractRegionGroups` is now depth-aware
  (`svg.ts`); merging over a prior raw-`svg` document (no region groups to preserve) warns
  `merge_discarded_raw_svg` instead of silently dropping it.
- **`create_page` is calendar-aware and deterministic.** Siblings are sorted; a month
  chapter's monthly-overview page is never picked as the template for a new day page; the
  chapter's `.folder.json → defaultTemplate` fills in when the caller passes no `template`.
  Also: a slashed `name` fails validation (it used to corrupt `.folder.json → order`), a
  brand-new chapter's title is the bare name (was the raw `"Shared/…"` arg), and a corrupt
  `.folder.json` downgrades the order-append to a warning on an already-created page.
- **`list_pages` survives bad pages.** One corrupt `manifest.json` used to fail the whole
  listing; it's now skipped with a `notes` entry naming the page. iCloud-evicted pages
  (`.manifest.json.icloud` placeholders) surface a pending-download note instead of silently
  vanishing.
- **Contract drift closed:** the raw-svg allowlist matches the app renderer
  (`ellipse`/`polyline`/`polygon` added — they were falsely warned); `weekdays` derives as
  `shared` (the monthly templates print Sun–Sat themselves; `ai` invited double-printing);
  `marker: "checkbox"` on a template that prints its own boxes (`todo-*`, cozy/colorful
  dailies) warns `printed_checkboxes` (the locked SHARED-VISUAL-SPEC §2 rule, previously
  unenforced); `template.styled` now derives from banners/stickers only (every shipped
  template prints a microcap, so the old any-`<text>` heuristic marked ALL 27 styled and the
  "bare → go full" guidance was unreachable); the named presets' text/serif/accent pass
  through the same cream-legibility floor as the adaptive palette (bright's `#E86A92` day
  numbers were ~2.9:1 on cream, under AA).
- **Hardening/polish:** `escapeXml` escapes quotes and all caller-supplied colours are
  hex-validated at the schema (a stray `"` could previously emit malformed XML — an invisible
  AI layer); `atomicWrite` sweeps stale `*.tmp-*` droppings (crash leftovers used to sync to
  the iPad); `composeCalendar` warns `calendar_days_outside_grid` instead of silently dropping
  days beyond the printed grid; same-name/different-bytes images in one write de-collide with
  a suffix; `fetch_image` never overwrites an earlier fetch and its description matches the
  real temp path; `read_ink` strips per-stroke `data-stroke` streams by default
  (`includeStrokeData` opts into the verbatim file); dead `baselineFor` removed; the
  `resolveTheme` docblock matches `isAdaptive` (only `harmony`/`varietyDial` select the
  adaptive palette).

---

## Done (previous passes)

- **2.6 — washi-tape schedule blocks.** A schedule line carrying `time` + (`endTime` or
  `durationMin`) now draws a soft, rounded, translucent-tinted block spanning start→end rows
  (`washiBlockFragment` in `svg.ts`) instead of a single baseline — the "washi tape over the
  hours" look. Tint defaults to the chapter's `theme.accent` (palette-derived, per the roadmap's
  original framing), overridable per-block via `blockFill`/`blockOpacity`. `endTime`/
  `durationMin` are mutually exclusive (`.refine()` in `index.ts`, mirroring `marker`/`icon`);
  `endTime` wins if a caller somehow sends both to the compose layer directly. Three new warning
  codes: `washi_block_clamped` (span partly outside the grid — pinned to fit, still drawn),
  `washi_block_zero_duration` (end ≤ start — not drawn), `washi_block_missing_start` (`endTime`/
  `durationMin` without a `time` start — ignored); reuses `time_unruled_region`/
  `time_missing_start_hour` for the shared no-grid conditions. Renderer support (`rx` corner
  radius, `fill-opacity` translucency) confirmed directly against
  `../onionskin/Onionskin/SVG/SVGCanvasRenderer.swift` — no workaround needed. Unparked once the
  app's region/template contract (E0) settled with no further churn expected.
- **Calendar-chapter-aware `create_page` — remainder (`weekdayTemplates` + `deletedDays`).**
  Template precedence now reads the chapter's `.folder.json → weekdayTemplates`
  (`weekdayTemplateFor` in `page.ts`) between the explicit `template` arg and the chapter's
  `defaultTemplate` — an MCP-created Saturday/Sunday page picks up the declared weekend
  template. A page named in `.folder.json → deletedDays` is refused by default
  (`checkNotDeleted` in `page.ts`) — a new `clearDeleted: true` create-page option opts into
  clearing the tombstone and recreating the day, rather than silently resurrecting a day the
  user deliberately deleted. Unblocked once the app's own materializer started actually
  writing/reading both keys (previously parked pending a real calendar-chapter-creation flow).
- **2.8 — read `settings.json → underlayVoice`.** `readUnderlayVoice` (`library.ts`) reads the
  library root's `settings.json → underlayVoice` defensively (absent/garbled → `null`, never
  throws), mirroring the existing `.folder.json → theme` pattern. Surfaced on both `get_library`
  and `read_page` (the latter so a caller filling one page's `ainotes` doesn't need a prior
  `get_library` round-trip just for the voice hint). Read-only — the server never writes
  `settings.json`.
- **2.7 — surface printed label slots.** `parseRegions` (`template.ts`) now disambiguates a
  region's own box `<rect>` from a nested `<rect data-region="label-*">` label slot by attribute
  rather than assuming a fixed child order (today's shipped templates happen to put the label
  rect last, but that's a convention, not a guarantee `parseRegions` should lean on). The new
  `Region.labelSlot` field surfaces the slot's region-local box; `write_underlay`'s region-title
  `label` banner (`svg.ts`) now aims at that geometry when present — banner style fills the slot's box exactly,
  underline style anchors off its origin — falling back to the old fixed-margin placement
  (`x=24, y=-12`) for templates without a slot.
- **2.1 — Phosphor icon glyphs (plumbing only, scoped-partial).** A line may carry `icon`
  (mutually exclusive with `marker`), font-rendering a Phosphor glyph via a new
  `PHOSPHOR_CODEPOINTS` map (`svg.ts`) and `iconFragment` helper (parallel to `markerFragment`).
  **Deliberately incomplete:** the map only includes the 22 names confirmed in the app's
  `Phosphor.swift` (house, gear, bookOpen, sticker, smiley, etc.) — an unrecognized name is
  rejected at the schema. The actually-useful weather/decoration set the roadmap wanted
  (umbrella, sun, cloud, check, star) is **not yet published by the app** and stays deferred;
  wiring those up is a follow-on once `Phosphor.swift` adds them — don't guess codepoints.

- **Fixes from the 2026-06-30 CoWork struggle** — the nightly run put a habit sticker over the
  schedule and a surprise sticker over the date, to-dos came out gold not lavender, and long
  to-do text ran off the panel. Three server changes address the *placement/theming* side (the
  root cause — the user's live June pages predate the `ainotes` redesign, so a sticker has no
  AI-owned home — is filed as an app bug + a scoped page migration, see `docs/app-bugs-2026-06-30.md`):
  - **Image placement warnings.** `composeAiSvg` now computes each image's *absolute* bbox and
    warns when it leaves the page (`image_off_page` — catches a negative-`y` sticker pushed into
    the date/chrome band) or overlaps *another* region's box (`image_overlaps_region`, naming the
    region + its `fill` — catches habit-sticker-over-schedule). The prior check only compared an
    image to its own region box. Warnings only — never blocks the write. `bboxesOverlap` in `svg.ts`.
  - **Default-on wrap** for flow-placed body text: a line with no `row`/`time`/`y` in a
    width-bounded region now wraps to the region width by default (was opt-in `wrap: true`), so a
    long to-do/note no longer overflows the panel. Explicit `wrap: false` opts out; row/time
    lines keep single-segment placement. (Generalises the Phase-2.5 "default-on for ainotes" note.)
  - **`set_chapter_theme` tool (10th tool)** — writes a chapter's `.folder.json → theme` block so
    a mood is set once and every page inherits it (`write_underlay` already reads it as the
    default). Adds an explicit **`accent`** hex key (additive to `FORMAT.md §4`) that tints body
    text / markers / banners — the way to make e.g. lavender to-dos a chapter default, since no
    named preset is lavender and `harmony` only derives from the (neutral) template.
    `deriveAccentPalette` in `color.ts` (same cream-legibility floor as `derivePalette`);
    `writeChapterTheme` in `page.ts`. Invariant extended: the server may also write the chapter
    theme block (passed keys only; order + other fields preserved).

- **Match the 2026-06 template/region redesign** — brought the server's vocabulary and grid
  handling in line with the app's committed redesign (`../onionskin` `seed.version
  12-template-redesign`):
  - **Self-describing schedule grid.** `parseRegions` now reads `data-start-hour` /
    `data-rows-per-hour` (+ the advisory `data-list` bucket) onto `Region`
    (`startHour`/`rowsPerHour`/`list`), surfaced by `read_page`; `composeAiSvg` anchors a
    clock `time` to the region's own grid when the caller omits `startHour` (a per-call value
    still overrides). So callers no longer hard-code the hour.
  - **New region vocabulary.** `FILL_BY_NAME`/`REGION_DEFAULTS` updated — `ainotes` (`ai`,
    serif AI-voice home), `focus` (`shared`, was `goals`); `notes` is `ink` everywhere;
    `last`→`ai`; `morning`/`afternoon`/`evening`/`photos`→`shared`. Retired names
    (`quote`/`affirmation`/`priorities`/`goals`/`summary`) kept as **legacy fallbacks** so
    older un-tagged live pages still derive sanely. The serif register is `ainotes`. The
    to-do "priority" star is a **typographic ★** (no marker primitive).
  - Docs (`README`, `CLAUDE.md`, `AUTHORING`, `MCP-INTEGRATION`, `SHARED-VISUAL-SPEC`) and the
    self-seeding smoke test retargeted to the new vocabulary (153 checks).
- **Region intent — `fill` + free-text `intent` (who fills, and what for)** — each parsed
  region now carries two signals, surfaced by `read_page`, so an open-ended template ecosystem
  can express designer intent without the server pre-coding every region type:
  - **`fill`** (`ink | ai | shared`) — the *behaviour* axis (who writes). **Derived** — explicit
    `data-fill` wins, else region-name default → template-type (`reflection/lined/dotted/blank`
    → ink) → geometry fallback (the original "lined = me" instinct, last resort). Key reframe:
    **geometry does not predict ownership** (reflection regions are ruled yet the user's;
    `schedule`/`todo` are ruled yet AI-seeded). `ai`/`shared` are the AI's; a `shared` region
    `read_ink`s first and seeds *around* the user's hand; an `ink` region is a handwriting
    surface — scaffolding only, body text trips a soft `ink_region_filled` warning.
  - **`intent`** (free text, or `null`) — the *designer's* note on what a block is for (e.g.
    "this week's dinners, one row per day"). **Advisory**: the filler reads it to fill novel
    regions as imagined, but is free to repurpose; never enforced. Region names are only a
    default for `fill`, not a contract — novel templates set `data-fill`/`data-intent` explicitly
    and are first-class.
  - `deriveFill`/`FILL_BY_NAME`/`readIntent` in `src/template.ts`; `read_page` passes
    `manifest.template` for type derivation. Filler guidance flipped from "fill the quote/todo
    regions" to "honour each region by `fill`+`intent`, skip if no real data" (`docs/AUTHORING.md`).
  - **App contract:** `data-fill="ink|ai|shared"` + free-text `data-intent` registered as
    optional region keys in `FORMAT.md §2`; `TEMPLATES.md §3` region-authoring spec refreshed
    (the identity/fill/intent model, real region vocabulary, `data-list`). Server derives by
    default, so zero template edits needed. Smoke +25 (143 total).
- **Theme contract migration (2026-06 UI-redesign handoff)** — reconciled the redesign handoff
  against the app's already-integrated decisions (`../onionskin` top commit; `DECISIONS.md`
  #34/#35/#39/#40). The underlay theme is no longer just the named enum: `write_underlay` now also
  takes the **adaptive param block** `{ harmony, varietyDial, fontPersonality }` — the chapter-theme
  axis whose **keys are owned by the app's `FORMAT.md §4`** (`.folder.json → theme`). The server
  **reads the chapter theme as the default** (`read_page` surfaces it) and accepts **per-call
  overrides**; the four named presets (`gold`/`bright`/`cozy`/`editorial`) are kept as quick picks
  over the same space. New `src/color.ts` derives the day's palette from the template's **own
  sampled colours** (`template.palette`) per `harmony` (`match`/`complement`/`warm`/`cool`/`seasonal`),
  with **derived text floored dark** so it reads on cream (legibility solved at derivation, not a
  runtime checker). `fontPersonality` swaps fonts within the closed set (clean/handwritten/editorial)
  as an orthogonal axis. Smoke +12 (118 total). **Reconciliation calls recorded** (so they don't
  regress): the handoff's *imported-full-colour-Etsy-template-as-core-model* is **rejected** (app
  ROADMAP G1 — harmony applies to BYO/cozy/colorful palettes, not a neutral-base assumption);
  **provenance is by layer** (everything in `ai.svg` is AI — no provenance markers to add, app reads
  authorship from the layer, DECISIONS #40); underlay gold stays the **single `#9C7C1A`** (the
  chrome's `#7E5C12` AA-text token is *not* adopted in the underlay — parity over a split); the
  AA-contrast "warning engine" was **dropped** as over-engineering (the background is the template's
  cream, a constant — not ours to recompute per write). See `docs/AUTHORING.md` + `SHARED-VISUAL-SPEC.md §6`.
- **Dynamic sections (planner-fidelity)** — a line `heading: true` draws a section label
  (bold, letter-spaced, hairline rule) and box regions now flow top-down, so the AI layer
  composes day-specific structure (Important / Tomorrow / Habits) into a neutral region
  *without* enriching the template — the minimal template stays a neutral scaffold by
  design. Plus a per-region `xPad` (left inset; the schedule's wider margin — templates print no
  hour gutter, so the schedule is agenda-style) and an authoring guide
  ([`docs/AUTHORING.md`](AUTHORING.md)) for filling pages with real, varied content.
- **Gold converged** — `#9C7C1A` is now the single canonical Onionskin gold across app chrome,
  this server, and the on-device composer; the former `#C9A227` is retired (no longer a
  divergence). `SHARED-VISUAL-SPEC.md` is **locked** and mirrored into `../onionskin/design/FORMAT.md`.
- **Phase 1**: `write_underlay` `merge` (region-level patch, preserves the rest verbatim);
  line `marker` (drawn `checkbox`/`bullet`); overflow/fit `warnings` (returned, non-fatal);
  `dryRun` (compose + warnings, no write). All in `svg.ts`/`page.ts`/`index.ts`.
- **Format catch-up to the current fixtures** (fixtures are now a fresh library — a
  `Templates/` + `Stickers/` catalogue, no seeded pages):
  - `create_page` instantiates from the `Templates/<id>/` catalogue when a chapter has no
    sibling to clone (copies a starter `stickers.svg` if the template ships one).
  - `REGION_DEFAULTS` updated for that era's renames (`affirmation → quote`, `header`,
    `goals`) — names since retired to legacy fallbacks by the 2026-06 redesign (above).
  - `composeCalendar` derives the grid from the box + `data-cols`/`data-rows` (robust to the
    month template now drawing only interior dividers inside a `<rect>`).
  - Smoke test rewritten to seed its own chapters + create pages from the catalogue (52 checks).
- **Phase 2.4 — search / filter pages**: `list_pages` gained optional `template`, `aiStatus`,
  `titleContains`, and `modifiedAfter`/`modifiedBefore` filters (combine with AND). The walk +
  per-page manifest read now lives in `library.listPageRows` (shared by the tool and the dev
  CLI); the return shape is unchanged. The filter surface is a single growable `PageFilter`, so
  **full-text / handwriting search is the intended follow-on** — a future `textContains` over
  OCR'd `ink.svg` slots in as one more guard behind its own data source (not the manifest),
  without reshaping the tool. Smoke test +8 checks (60 total).
- **Phase 2.3 — time-aware schedule input**: a schedule line may carry `time: "HH:MM"` (24h)
  and the server snaps it to the nearest ruled row, so the caller needn't compute row indices.
  The "decide before building" open question is **resolved by exploration**: no daily/agenda
  template carries hour labels (the schedule region is ruled `<line>`s only), so parsing is
  impossible — anchoring is explicit via per-region `startHour` + `rowsPerHour` (default 1).
  Precedence `y > row > time > order`; a `time` with no `startHour` warns and falls back to
  order (overnight-safe), and a time outside the grid pins to the nearest edge with a warning.
  `rowForTime` in `svg.ts`.
- **Phase 2.2 — embed generated images**: a region may carry `images` — base64 PNG/JPEG the
  caller supplies, or a local file `path` (optionally produced by `fetch_image` from an HTTPS
  PNG/JPEG URL; generation still lives outside this server). Investigating the **app's renderer**
  set the mechanism: it's a custom SwiftUI Canvas parser that resolves `<image href>` only as a
  **page-relative file path** (`MediaCache`, decoded via `CGImageSource`, cached by URL#mtime),
  with **no data-URI support**. So the server writes art into a dedicated **`media/ai/`**
  subfolder and references it by href — ai.svg stays tiny, art syncs once over iCloud. Per
  image: validated magic bytes vs `format`, a 2MB hard cap (+soft warn), aspect-filled height,
  corner/x-y placement within the region box, content-hash filenames. **Orphan GC** drops any
  `media/ai/*` no longer referenced by the final (post-merge) ai.svg; `clear_underlay` removes
  the folder. `resolveImages`/`gcOrphanMedia` in `page.ts`, `imageDims`/`<image>` emission in
  `svg.ts`. **Invariant extended:** the server may now also write/delete under `media/ai/`
  (never the rest of `media/`, never user layers). **App contract** (one blocking change: give
  the AI layer a real `imageProvider`) lives in the plan + app thread. Smoke +13 (84 total).
- **Phase 2.5 — auto text-wrap**: opt-in `wrap: true` per line breaks the text to the region
  width (greedy word-pack reusing the Phase-1 `estimateTextWidth`; hard-break for an over-long
  word). Continuation segments stack just below the baseline and **do not consume the next
  ruled row**, so a caller's row→content mapping is preserved. When wrapping, the width-overflow
  warning is suppressed and replaced by a vertical-fit warning if the stacked block collides
  with the next row or runs past the region box. `wrapText` in `svg.ts`. (Possible follow-up:
  default-on for the free-text box region `ainotes`, where there's no row to disturb.)
  Smoke test +11 checks (71 total).

---

## App-side unknowns — resolution record

1. ~~Does the app honor `<image>` + data-URIs?~~ Resolved (2.2): the renderer takes
   **page-relative file paths only, no data-URIs** — so we write to `media/ai/` and href it.
   The one app change needed: give the AI layer a real `imageProvider` (currently `{ _ in nil }`).
2. Does the app ship a Phosphor font cut and honor `font-weight`? **font-weight: confirmed**
   (Mulish/Newsreader are variable fonts the renderer weights). Phosphor cut: bundled
   (`Phosphor.ttf`) — but no decoration feature is built, so this is informational.
3. ~~How is schedule hour-anchoring encoded?~~ Resolved: the `schedule`/`agenda` regions now
   carry `data-start-hour`/`data-rows-per-hour` in the template; the server parses them and
   anchors `time` to that grid (a per-call `startHour` still overrides). No printed hour labels.
