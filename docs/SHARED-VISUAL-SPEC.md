# Shared visual spec — LOCKED (mirrored in `../onionskin/design/FORMAT.md`)

> The contract between the two underlay authors (this MCP + the on-device sibling) is *visual
> parity*, not a shared engine. This pins the canonical values; the cross-author decisions that
> were open as **Q:** are now **resolved** (see each section + the summary at the end). Resolved
> 2026-06 against the shipped app (catalogue templates, on-device composer). The agreed parts
> (§0–4 + markers) are mirrored into `../onionskin/design/FORMAT.md`; §5–6 are MCP-only reference.
>
> Scope = the on-device author's subset: **schedule (agenda), to-do list, note band, monthly
> event markers.** §5–6 (banners/themes) are MCP behaviour, kept here so the boundary is explicit.

## 0. Global tokens

- **Gold is retired entirely (design decisions, 2026-07-09).** There is no fixed underlay colour
  any more — no `#9C7C1A`, no chrome-signal gold, no seed either author defaults to. The
  live/refreshing chrome signal is the app's per-chapter chrome accent (`chromeAccent`), not a
  colour this contract governs. Both underlay authors instead follow the three rules below,
  enforced at the token layer (see the app's `design/INK-PALETTE.md`):
  1. **Contrast floor** — any underlay TEXT colour clears **≥4.5:1 WCAG contrast** on
     `paper-0`/cream. Auto-darken to reach it (`floorTextHex`/`floorAccentHex`,
     `contrastRatio` in `src/color.ts`); raw hex is fills-only.
  2. **Pre-lightened underlay** — the underlay receives each ink colour from the chapter's own
     resolved palette, lifted lighter by a fixed **OKLCH-lightness** offset
     (`liftForUnderlay = 0.14`, confirmed 2026-07-10 — OKLCH, not HSL, so "one step lighter" reads
     visually equal across every ink hue), clamped so the lift never drops contrast below the
     floor. One rule, two guarantees: the underlay is always lighter than the user's own
     handwriting, and always readable. Applies to underlay text / line marks (the middle rung of
     the ladder); the washi/wash tier is lightened separately.
  3. **No reserved colours** — the underlay may use any colour from its derived (lightened)
     palette; a clash with the user's ink is resolved by regenerating, never prevented up front.
  - The **default** palette (no `harmony`/`accent`/preset `theme`) derives from the chapter's own
    `paletteCharacter` (design/INK-PALETTE.md — six confirmed shipping characters, 30 ink hexes,
    signed off 2026-07-10), or a calm blue-family default character if none is set. A **monthly
    (calendar) chapter** instead derives its 5 inks from its month (`monthlyInks[month]`, 12
    distinct palettes) and skips the character picker entirely. `theme: "gold"` is kept only as a
    back-compat preset **name** — it resolves to this same default, not a fixed colour.
- **Fonts (closed set):** `Mulish` (sans), `Newsreader` (serif), `IBM Plex Mono` (mono),
  `Caveat`, `Fredoka`, `Phosphor` (icons). Unknown families fall back to the serif.
- **Defaults:** body weight `600`; left inset `24px` from a region's left edge.
- **Solid fills only** (the renderer has no gradient support).
- **Two style axes (don't conflate):** a *template's* **style** — `minimal / cozy / colorful`,
  how rich the printed page is — is independent of the *underlay's* **theme** (§6), the day's
  mood. They pair naturally (minimal ↔ the default/editorial mood, cozy ↔ cozy, colorful ↔
  bright) but are separate vocabularies on purpose.

## 1. Schedule (agenda)

- Text: **Mulish 15 / weight 600 / the resolved theme colour** (default: the chapter's own ink palette, lifted — gold retired).
- **Re-verified 2026-08-20 against catalogue `14-art-header-region` (supersedes the 2026-06
  "no template prints hour labels" claim — issue #44): hour labels are per *style*.** The
  `*-minimal` schedule/agenda print ruled rows only (rules from region-local x=0, no gutter).
  `daily-cozy`, `daily-colorful`, `agenda-cozy`, `agenda-colorful` print an **IBM Plex Mono 14 /
  500 hour gutter** at region-local x<34; their rules start at x=34. The region reports where
  its rules start as `gutterX` (`read_page`), and every default-placed line insets to
  `max(xPad, gutterX)`, except in `schedule`/`agenda` (the only regions the app draws blocks
  in, treated identically): there duration blocks and plain timed lines start at
  `max(48, gutterX)` (blocks end 20 from the right edge, label at block x + 8), matching the
  app. Other regions keep the generic `xPad` inset and 24 right margin. An explicit `x` is
  the caller's call.
  Placement is agenda-style either way: by `row` (snap to a ruled line) or by clock `time`
  anchored via the region's `startHour` + `rowsPerHour` (a sub-hour time interpolates between
  rules — `13:30` is row 6.5).
- Baseline: drop to `ruledLine + 0.40 × row-pitch` below the ruled line it lands on.

## 2. To-do list

- Text: **Mulish 15 / 600 / the resolved theme colour**.
- **Re-verified 2026-08-20 against catalogue `14-art-header-region` (supersedes the 2026-06
  "most templates print their own checkbox squares" claim — issue #44): no shipped template
  prints checkbox squares.** Every to-do/list region (`todo`, `list-1/2/3`, on `todo-*` and the
  dailies alike) is a bounding rect plus, on cozy/colorful, a panel/label-chip decoration; their
  `data-intent` delegates box-drawing to the author. **Rule: the author draws
  `marker: "checkbox"` on every to-do line** (the pre-#44 `printed_checkboxes` warning, which
  told authors to write text-only on `todo-*`/cozy/colorful, is retired). A BYO template that
  *does* print boxes should say so in its `data-intent`; inspect `printedText`/the template
  before writing into one.
- Checkbox marker (when author-drawn): square, side `round(0.85 × size)`, stroke
  `max(1, round(size/12))`, corner `rx 2`, `fill none`, themed stroke; box top = `baseline −
  side`; text starts at `box + round(0.4 × size)` past the left inset.

## 3. Note band

- Text: **Mulish 14 / 600 / the resolved theme colour**.
- **Resolved — wrap is on for free-text regions** (`ainotes`, and any unruled AI box). Stacking: first-line top
  pad `≈ 1.2 × size`; line leading `≈ 1.5 × size`; wrapped continuations `≈ 1.3 × size` below the
  baseline (they don't consume the next ruled row). Geometry follows the region `<rect>` (a single
  open band, or ruled lines when the template draws them).

## 4. Monthly event markers

- **Resolved — templates ship a blank grid, no printed day numbers.** Verified: `monthly-*`
  expose `region-month` with `data-cols="7" data-rows="6"` and no numbers. So an author (the app's
  default seed, or the MCP) draws the numbers **and** the tap targets:
- Day number: **Mulish 18 / 600 / accent** (the resolved theme colour), at cell top-left — `x = cellLeft + 8`,
  `baseline = cellTop + 18 + 4`.
- Event label: **Mulish 12 / 500 / accent**, under the number (`baseline + 12 + 6`).
- Tap target: `<rect data-date="YYYY-MM-DD" fill="none">` covering the cell. **Both authors must
  emit this identically** — Sunday-start, matching the `SUN…SAT` headers.
- Event marker style: a small themed **dot** (`r 4`) on days with events, plus the optional text
  label; the resolved theme colour, not by-event-type (keep it quiet — the page styling carries the colour).

## 5. Banners / labels / headings — MCP only (reference)

> **Resolved — the on-device sibling draws no banners/labels** (content-only; it relies on the
> template's printed labels). So this section is MCP behaviour; on-device parity is §0–4 + markers.

- **Heading banner** (themed "banner" style): pill `<rect rx="6">` in the banner color,
  height `round(1.15 × size) + 6`, top `baseline − round(0.82 × size) − 3`; label **weight 700**,
  **letter-spacing 0.08em**, color `#FFFFFF`, inset `12px`. "Underline" style instead: bold
  label + hairline rule (`stroke = ink`, `opacity 0.4`) at `baseline + round(0.45 × size)`.
- **Pill label colour on a CALLER-supplied fill.** A theme's own banners are banded for white
  text, so they keep `#FFFFFF`. A caller's `labelFill` / heading `fill` has no such guarantee —
  banding it wouldn't give one either (HSL lightness doesn't bound luminance: a banded pale
  yellow still sits at ~1.4:1 under white). So the caller's hex lands on the pill **verbatim**
  (§0 Rule 1: raw hex is fills-only) and the **label text** is chosen instead — `#FFFFFF` when it
  already clears 4.5:1 on that pill, else the theme's floored ink, whichever reads better. When
  neither candidate clears the floor the write emits a `banner_label_contrast` warning rather
  than shipping an unreadable heading.
- **Region label** (title banner): same pill at **size 15 / weight 800 / letter-spacing 0.1em**.
  When the template prints a dashed label slot (`<rect data-region="label-<name>">` nested in
  the region's own `<g>`), the banner pill stretches to **fill that slot's box exactly**
  (underline style anchors its text off the slot's origin only, since it draws no box); when a
  template prints no slot, it falls back to the **margin above** the region (local baseline
  `y = −12`), unchanged from before.
- Pill width (no-slot fallback only): `round(len × size × 0.82) + 2 × 12` — deliberately
  generous (the app's bold, tracked label renders wider than the body-text width heuristic).

## 6. Themes (MCP underlay mood — the second axis)

The underlay mood is drivable two ways, both *defaults, not law* (any banner/text color is
overridable per element):

1. **Named presets** (quick pick): `bright` (teal/coral/pink/grape banners, `#3A3A3A` ink),
   `cozy` (rose/sage/amber/plum, `#4A4A4A` ink), `editorial` (terracotta/greige, underline).
   `gold` is kept as a back-compat preset **name** only — it no longer emits a fixed colour;
   it resolves to the same default-ink-palette theme as no preset at all.
2. **The adaptive param block** — `{ harmony, varietyDial, fontPersonality }`, the chapter-theme
   axis. **The contract keys are owned by the app's `FORMAT.md §4`** (`.folder.json → theme`); not
   restated here. MCP-side consumption:
   - **`harmony`** (`match`/`complement`/`warm`/`cool`/`seasonal`) derives the day's palette from
     the template's **own sampled colours** (`read_page`'s `template.palette`); empty → the
     Onionskin sticker palette, with a warning (a per-call `harmony` only: a *chapter* `match`/
     `complement` falls back to the chapter's own inks, per `FORMAT.md §4`). `warm`, `cool` and `seasonal`
     are the exceptions: they paint the app's own hue for each and ignore the template. Derived **text** roles are floored dark so they
     read on cream (legibility solved at derivation, not warned per write); banner fills are banded
     so white pill text reads.
   - **`varietyDial`** (0…1) scales banner count + saturation, and picks heading style
     (`<0.4` → quiet underline, else banner pills).
   - **`fontPersonality`** (`clean`/`handwritten`/`editorial`) swaps font families only (within the
     closed set: `clean`=Mulish/Newsreader, `handwritten`=Caveat/Fredoka, `editorial`=Newsreader-led)
     — an **orthogonal axis**, layered on any palette including the default.
   - **`chromeAccent`** drives the app's chrome, and both writers also use it as the default
     washi tint for schedule duration blocks (§7; `src/svg.ts` `washiTint`, app
     `UnderlayTheme.swift`) — not otherwise consumed here.

`write_underlay` reads the chapter theme as the **default** and accepts per-call **overrides**
(field-by-field; a per-call preset name given alone wins outright). The app passes the same block
to the on-device composer.

> **Resolved — the MCP picks a per-day theme; the on-device sibling renders one quiet style**
> (the chapter's own ink palette, matched to the template). The MCP's theme is the underlay
> *mood* axis and is independent of the template's *style* (§0). The orchestrator picks the theme
> to fit the day, or sets it once on the chapter (see `AUTHORING.md`).

## 7. Washi-tape schedule blocks

> **Status (2026-11-26): ported to the app.** The app's on-device composer
> (`Features/OnDeviceAI/UnderlaySVGComposer.swift`) ported these rules in onionskin#245 (build 140):
> exact-minute edges, overlap lanes, centred labels. The owner of the shared look is the app's
> `design/UNDERLAY-VISUAL.md`; placement parity is pinned by the shared fixture
> `Onionskin/Tests/Fixtures/schedule-parity.json` (checked by `test/schedule-parity.ts`). Where the
> two disagreed on placement, this server changed to match the app. Remaining deltas are listed in
> that doc's "Known parity deltas".

A schedule line with `time` + (`endTime` or `durationMin`) draws a block instead of a single
baseline: rounded `<rect rx="8">` with `fill-opacity` (default **0.16**, a translucent "tape"
tint) instead of a solid fill — the only element in this file to use `fill-opacity` rather than
`opacity`. Radius + opacity follow the 2026-07-09 washi spec (owner: the app repo's
`design/UNDERLAY-VISUAL.md`, onionskin#23). Tint defaults to the chapter's
**`chromeAccent`** (the chapter's accent colour — a no-text fill, so it rides through raw),
falling back to `theme.accent`, overridable per-block via `blockFill`. The label text sits
vertically centred inside the block at `round(y1 + height / 2 + size × 0.32)`. Placement (app parity):
left inset = `max(48, gutterX)` — never left of where the rules start (the printed hour gutter on
cozy/colorful, §1); right inset = `20`; the label sits 8px inside the block's left edge
(`x + 8`, wrap width `width − 16`). Block edges are the exact clock positions, **not rounded**
(fractional `y`/`height`); a wrapped label's line pitch is `size × 1.3` (unrounded). A plain
point-in-time schedule line (`time`, no end, and the last-rule zero-duration fallback) starts at
the same `max(48, gutterX)` (x only). Its baseline y is `(exact rule y at the start row) + size × 0.78`, unrounded, as in the
app (`ruledY` clamps to the last rule, so the last-rule fallback uses `lines[last] + size × 0.78`);
timed headings and every other region keep `round(rule + round(0.4 × pitch))`. A non-positive
duration (`endTime` ≤ `time`) floors the start row first, then draws the one-row block
(`floor(start)` to `floor(start) + 1`) in schedule/agenda; other regions do not floor. All of this
applies to `schedule`/`agenda` only; every other region keeps rounded edges, a
`round(size × 1.3)` pitch, a left inset of `max(xPad, gutterX)` (24 by default) with a 24 right inset, and a 12px label pad.
Label overflow (the app now matches, onionskin#307): a single-line label overflows when `size > h`;
a wrapped label overflows when `lines × size × 1.3 > h` (unrounded pitch in schedule/agenda,
`round(size × 1.3)` elsewhere), warning `washi_block_label_overflow`.
A block's start/end rows are **fractional** (`13:30–14:30` starts halfway down the 1 PM
interval) — #32. A label too long to fit the block's width on one line wraps
(reusing the same wrap heuristic as `ainotes`/`todo`), stacking centred within the block's
height; if the wrapped lines still don't fit the block's height it warns
`washi_block_label_overflow` rather than silently overrunning. A span partly outside the
region's ruled grid is pinned to fit and still drawn (warns `washi_block_clamped`).
**Valid durations have no minimum height.** Both edges follow the exact clock minutes,
including sub-row events. Real overlaps are partitioned into side-by-side columns with a
6px maximum gutter; events sharing only an endpoint do not overlap. Each connected overlap
group uses a consistent column width, and later nonoverlapping groups recover the full width.
An explicit `x` is respected for isolated blocks; overlap groups use the region's shared
inset so per-line offsets cannot reintroduce collisions. Short labels are centred using
font size, not stretched block height. Even a single-line label warns
`washi_block_label_overflow` when the real duration cannot contain it; the caller must
shorten/reformat the label rather than falsify the event's duration. Non-positive ranges
retain the legacy one-row fallback with `washi_block_min_height`; at the last ruled line
there is no span to draw, so the plain-time fallback warns `washi_block_zero_duration`.

## Resolved decisions (consolidated)

1. **Gold is retired:** no fixed underlay colour anywhere. Three rules instead — contrast floor
   (≥4.5:1 on paper), pre-lightened underlay (lifted from the chapter's own ink palette, clamped
   at the floor), no reserved colours. Default palette source is the chapter's `paletteCharacter`.
   (§0)
2. **Schedule:** hour labels are per style — minimal prints none, cozy/colorful print a 34px
   gutter (`gutterX`); default inset is `max(xPad, gutterX)`, but schedule/agenda blocks and timed lines use `max(48, gutterX)`. Agenda placement (`row`, or `time`
   via `startHour`/`rowsPerHour`, sub-hour times interpolated). Re-verified 2026-08-20. (§1)
3. **To-do:** no shipped template prints checkboxes → the author always draws
   `marker: "checkbox"`. Re-verified 2026-08-20. (§2)
4. **Note band:** wrap **on** for `ainotes` (free-text AI box); geometry from the region rect. (§3)
5. **Monthly:** templates print no day numbers → author draws numbers + `data-date` rects;
   marker = a themed dot (+ optional label). (§4)
6. **Banners:** MCP draws them; on-device is content-only. (§5)
7. **Theme:** the underlay mood is set by named presets *or* the adaptive `{ harmony, varietyDial,
   fontPersonality }` block (chapter `.folder.json → theme`, keys owned by app `FORMAT.md §4`);
   `write_underlay` reads the chapter theme as default + accepts per-call overrides. MCP picks the
   per-day theme; on-device renders one quiet/matched style. Template *style* and underlay *theme*
   stay independent axes. Underlay colour is the chapter's own ink palette, lifted lighter — never
   a fixed seed (gold retired). (§0, §6)
8. **Washi-tape schedule blocks:** drawn via `time`+`endTime`/`durationMin`; tint
   defaults to the chapter's `chromeAccent` (else `theme.accent`), `fill-opacity` default 0.16,
   `rx 8` (2026-07-09 washi spec); in schedule/agenda only: left inset `max(48, gutterX)`, right inset 20, label `x + 8`, unrounded edges and wrapped-label pitch, timed-line x 48 (app parity, onionskin#245; timed-line y still differs, see §7; other regions unchanged); an overlong label wraps into the block before anything warns; span
   overflow clamps and warns rather than distorting the grid; valid durations keep exact minute endpoints with no minimum height; actual overlaps
   use separate columns. (§7)
