# Authoring a daily page that feels like *the* planner

This is guidance for whatever **orchestrates** this server (a session, a nightly routine —
"Claude CoWork" in the [roadmap](ROADMAP.md)). The server is the rendering engine; it draws
exactly what you hand it. A page feels right or wrong based on *what you choose to put in
it*. This doc is how to choose.

The north star is a real, lived-in paper planner: a day that's **full, specific, and the user's own**
— a scheduled day, a few real priorities, things that actually matter, a habit check, a
look at tomorrow, a genuine note. Not a sparse page of generic placeholders.

## First: read the template, match its level

Before anything else, look at what the template already provides. `read_page` hands you a
`template` summary — `{ styled, hasLabels, hasBanners, stickersPresent, palette }` — derived
from the SVG itself (so a user-authored template reads the same as a shipped one). **Match
its level; don't fight it.**

- **`styled: false`** (a bare scaffold — no colour-filled banners and no stickers; a faint
  microcap label like "TODAY" doesn't count): *go full.* Pick a
  `theme`, add structure and art, and label the bare regions — a **region title** uses the
  region's `label` (a banner that fills the template's printed dashed label slot when it has
  one, else drawn in the margin above it); a **sub-section inside a box** (Important /
  Tomorrow) uses a line with `heading`.
- **`styled: true`** (it prints its own colour-filled banners, or ships a `stickers.svg`): it did the
  decorating. *Fill quietly into the existing slots* — no competing banners, little or no
  added art. And don't fall back to a flat default: **use `template.palette`** (the template's own
  accent colors) for your text/markers so the fill harmonizes with the design.

When in doubt, under-decorate — the user chose that template on purpose.

Per-region, check `printedText` (from `read_page`'s `regions`) before writing a line — it's
the template's own `<text>` content already drawn inside that region's box (a section label,
chrome like "TODAY"/"DATE", a weekday header, hour-line numbers). If a region already prints
the date, don't also write a line spelling it out; if it already labels itself ("Schedule"),
skip a redundant `label`. Read it instead of memorizing which templates print what — templates
change.

For daily headers, treat a printed `TODAY`/`DATE` microcap as the date-label anchor: put one
date treatment over that chrome or use one integrated date sticker in the header art, never a
second floating date pill above it. For section labels, the printed `labelSlot` is an anchor,
not a clipping mask; use the structured `label` field so the MCP can expand a banner within
the region when the wording is longer than the slot. If you use a raw SVG fragment for a
custom sticker, keep its fills in the page's resolved `underlay` palette and size its label
against the actual region width.

## Who fills a region — `fill` and `intent`

Ownership in Onionskin is by *layer* — you write `ai.svg`, the user owns `ink.svg`
(handwriting) and `stickers.svg`, and they composite on top of you, so you never collide on
disk. But not every region is yours to fill, and **you can't assume any particular region
exists** — a template may have a `schedule` and an `ainotes`, or it may be a meal planner, a mood
tracker, a sketchbook page with regions you've never seen. So **don't look for known names;
read each region's `fill` and `intent`** (`read_page` hands you both) and honour what's there.

**`fill` — who fills it** (the behaviour axis: `ink` / `ai` / `shared`). Derived (an explicit
`data-fill` wins; else the region name, template type, then geometry), so you don't compute it.

| `fill` | Who it's for | What you do |
|---|---|---|
| **`ai`** | you | Fill it — a daily message, a title, freeform structure. |
| **`shared`** | you seed, the user augments | Seed it from real data (calendar, tasks). **`read_ink` first** and place *around* rows the user already wrote on — never clobber their hand. They add more on top. |
| **`ink`** | the user's pencil | **Leave the writing surface alone.** Light scaffolding only: a dated header, a faint section prompt (`heading: true`), or a small corner sticker/art. Body text into a ruled `ink` region trips an `ink_region_filled` warning. |

**`intent` — what the designer imagined** (free text, or `null`). A region may carry a
human-readable note like `"this week's dinners, one row per day"` or `"three things I'm grateful
for"`. Read it to fill the region *as the designer pictured it*, sourcing real data to match —
even for a region type the server has no built-in knowledge of. **It's advisory: you're free to
repurpose** a block when the day (or the user) calls for it. `intent` is never enforced; only
`fill` carries a (soft) behavioural nudge.

> Geometry is *not* who-fills. Reflection regions (`joys`, `concerns`, `morning`/`evening`,
> `memories`) are ruled or dotted yet they're the user's; `schedule`/`todo` are ruled yet
> AI-seeded. So don't reason from "lined vs blank" — read the region's `fill`.

**The loop for any template:** for each region, skip `ink` (scaffold only); for `ai`/`shared`,
fill it from real data guided by its `intent` (or, absent an `intent`, its name + shape); and
**skip a region entirely if you have nothing real for it** — an empty honest region beats a
generic filled one. Don't expect a fixed set of sections.

**Shared *within* a region already works.** A `shared` box flows your content top-down in the
whitespace (a preview, a weather note), leaving the ruled lines below free for the user's ink —
so one region can hold both your seed and their hand.

## Two principles

**1. Pull the user's real data — don't invent it.** Generic content (a stock suggestion, a
canned affirmation, weather you guessed) is the tell that a page is machine-made. Source each
region from the MCPs the orchestrator already has:

| Region / section | Source |
|---|---|
| `schedule` | the user's calendar — the day's events (use `time`; the template's `data-start-hour` anchors it) |
| `todo` | whatever task sources the orchestrator has — concrete, checkable items; **star the 2–3 that matter most** with a leading ★ in the text (priorities are folded in here, no separate region) |
| `dinners` (meal plan) | the week's dinners: one `{ text, row }` line per day, `row` 0 = Mon … 6 = Sun (the template prints the day names and 7 row rules); dish name only, the user adds notes by hand. `shared`, Mulish 15 / 600 |
| `groceries` (meal plan) | the week's grocery checklist, what the dinners need: flow lines with `marker: "checkbox"` (the template prints no boxes). `shared`, Mulish 15 / 600; the app never puts Reminders to-dos here either |
| `ainotes` → weather | a weather source for *the user's* location, today (not a guess) |
| `ainotes` → "Important" | time-sensitive, real stakes (a bill, an order, a check-in) |
| `ainotes` → "Tomorrow" | tomorrow's calendar — a 2–3 line preview |
| `ainotes` → "Habits" | a fixed personal list (PT / Water / Food / Create …) as checkboxes |
| `ainotes` → affirmation | a line that fits *the user's* day, not a fortune-cookie one |
| `focus` (monthly) | the month's goals/intentions — from the user's own steer |

This table is the *intent*, not a guarantee — it's how these regions are typically used, not what
each template marks them as. Since the 2026-06 redesign, **`notes` is the user's handwriting
surface (`fill: ink`) on every template** — don't write into it; the AI's text home is `ainotes`
(`fill: ai`). So **read each region's `fill` from `read_page` and `read_ink` first** (see "Who
fills a region" above) rather than assuming any region is yours; on a `shared` region, seed in the
whitespace and leave the ruled lines for ink. Note `read_ink` can **refuse** — a chapter may mark
its ink private (`permissions.inkReadable: false`; reflection chapters default private). That
never blocks writing the underlay; just compose without peeking at the handwriting there.

**1½. Delight is functional, not decoration.** This is a paper planner someone wants to open —
the banner in the header's art box, a doodle or sticker in the `accent` pocket, a cheerful date
sticker, a themed habits block are *the point*, not polish to trim when something goes wrong. An
orchestrator's "safe" instinct (skip art after a failed generation, invent an aspect gate, write
text only) produces exactly the bare machine page the user dislikes. If a raster fails: retry
with `fit: "contain"` (it can't fail an aspect test — there is none), fall back to a small vector
doodle in `accent`, but never ship no visual moment. The server info-flags `page_no_art` and
`header_unwritten` when a multi-region write does.

**2. Never let the page read as blank — a rule, not a preference.** A light day is honest —
summer, a weekend, a quiet schedule — but an *empty page* looks broken, and real use showed
sparse output is the single most common way an underlay disappoints. If the schedule is thin,
lean into the other sections: fill todos, run the habit row, preview tomorrow, write a real
note. A near-empty schedule with a rich right column and notes still feels like a planner;
one lonely line in a 15-hour grid does not.

## Pick a theme to fit the day

`write_underlay` takes a `theme` — the page palette (colored section banners, body ink,
accents, the ainotes serif color). **It is a per-day creative choice, not a fixed setting:** read
the day and pick the mood. A rainy December packed with meetings wants something different
from a wide-open summer beach day.

| theme | feel | good for |
|---|---|---|
| `bright` | lively, saturated banners | a fun, light, or celebratory day |
| `cozy` | warm, hand-painted | a calm, rainy, or homebound day |
| `editorial` | restrained, quiet labels | a heads-down, focused work day |
| `gold` | back-compat name for the default (the chapter's own ink palette) | when you want the underlay to recede |

> **Two axes — theme vs template style.** Your `theme` is the underlay's *mood* (the day's
> content). It is independent of the *template's* **style** — `minimal / cozy / colorful`, how
> rich the printed page already is (visible in the template's id/name, and surfaced as the
> `styled` flag + `palette` in the page summary). They pair naturally — **minimal ↔
> the default/`editorial`, cozy ↔ `cozy`, colorful ↔ `bright`** — so a sensible default is to echo a
> styled template with the matching theme (or its own `palette`), then deviate when the day calls
> for it. A loud theme on an already-colorful template competes; a quiet theme lets it breathe.

Let the rest of the page agree with the theme: a cozy rainy day might run a fuller schedule
and a tea/umbrella sticker; a bright summer day, a lighter schedule and a beach motif. The
theme, the content, and the art should tell one story about *that* day.

### Adaptive theme — harmonize to the template, set the variety + font

The named presets are one way to pick a mood; the other is the **adaptive param block**, which
makes the underlay *belong* to whatever template the user is on. These three knobs live on the
**chapter** (`.folder.json → theme`, contract owned by the app's `FORMAT.md §4`); `read_page`
hands them back to you as `theme`, and `write_underlay` applies them as the **default** — pass
the same names on the call to **override** for a single day.

| Param | Values | What it does |
|---|---|---|
| `harmony` | `match` · `complement` · `warm` · `cool` · `seasonal` | Derives the day's palette from the **template's own colours** (the server samples `template.palette` for you — you don't pass colours). `match` uses the template's swatches; `complement` plays off its dominant hue; `warm` (coral), `cool` (sky blue) and `seasonal` ignore the template and paint their own colour, as in the app. `seasonal` is winter blue, spring green, summer amber or autumn rust, from the chapter's `month`, else the page's date, else today. For `match`/`complement`, an empty palette (a minimal template) → the Onionskin sticker palette + a warning. |
| `varietyDial` | `0`…`1` | How much the surface rotates: `0` steady (one quiet accent, underline headings) … `1` surprising (fuller palette, banner pills). |
| `fontPersonality` | `clean` · `handwritten` · `editorial` | AI-text voice only (orthogonal to colour): `clean` = the default Mulish/Newsreader; `handwritten` = Caveat/Fredoka; `editorial` = Newsreader-led. |

So the usual flow is: **the chapter carries the mood** (set once — via `set_chapter_theme`,
which writes the chapter's `.folder.json → theme`), and you only pass theme params when a given
day wants to deviate. `set_chapter_theme` also takes an explicit **`accent`** hex (e.g.
`#7B5EA7`) that tints body text / markers / banners for the whole chapter — the way to make e.g.
lavender to-dos a default, since no named preset is lavender and `harmony` only derives from the
template's own colours or a set warm, cool or season colour. A per-call `harmony`/preset still overrides it, and per-day exact colour
is a line's `fill`. Set on a **chapter**, `varietyDial` only tunes a `harmony`, and `match`/`complement`
on a template with no mid-toned colour (pale pastels don't count), or `seasonal` on a month chapter, leaves the chapter's own inks
(the app's `FORMAT.md §4`). Derived text is always floored dark enough to read on the
cream page — you don't need to check contrast. `harmony` takes precedence over a preset `theme`
name. `chromeAccent` in the chapter theme is the chapter's accent colour (also the app's
live/refreshing signal colour): here it becomes the default **washi-block tint**, so duration
blocks echo the chapter's accent.

**Monthly (calendar) chapters colour themselves by the month.** A chapter carrying a `month`
(1–12) in its `.folder.json` derives its 5 default inks from that month's palette
(`monthlyInks` — 12 distinct per-month sets, confirmed 2026-07-10) and **skips the
palette-character picker entirely**; `read_page`'s `underlay` already reflects it, so you don't
pass anything. A per-call `harmony`/preset/`accent` still overrides, same as any chapter.

**Themes are defaults, not a lock — any color is yours.** Override a banner's color with a
region's `labelFill` (region title) or a heading line's `fill` (sub-section), and body text
with a line's `fill` — any hex. So an overnight job can drive an exact palette: e.g. all
banners as lighter→darker shades of one hue for a subdued, "same-family" look. Two things to
know: **pick per-line fills from `read_page`'s `underlay` palette** (the resolved, already
lifted-and-floored chapter colours) so your overrides stay in the chapter's family; and any
colour drawn **as text** is auto-darkened to the ≥4.5:1 contrast floor (a raw hex passes
through untouched only on no-text fills — washi tints, banner pills, markers). Note: the app
renders **solid fills only** — no SVG gradients — so approximate a gradient with a family of
solids.

## Dynamic structure — sections, not a busy template

The template stays **minimal on purpose** (a neutral scaffold; see the
[minimal-template principle](MCP-INTEGRATION.md)). *You* add the structure a given day
needs, in the AI layer, so pages differ day to day. Inside a neutral box region (e.g.
`notes`), use `heading: true` to draw a section label (bold, letter-spaced, with a hairline
rule); the lines after it flow below as its items. Only emit a section on the days it has
content — no "Habits" header on a day you're not tracking habits.

```jsonc
{ "region": "notes", "lines": [
  { "text": "Important",  "heading": true },
  { "text": "Renew the parking pass", "marker": "bullet" },
  { "text": "Tomorrow",   "heading": true },
  { "text": "9:00 dentist; pack the forms", "wrap": true },
  { "text": "Habits",     "heading": true },
  { "text": "PT",    "marker": "checkbox" },
  { "text": "Water", "marker": "checkbox" }
] }
```

Box regions flow top-down, so heading → items → next heading stack naturally; you don't
compute any `y`. Headings ignore `marker`/`wrap` (they're labels).

**Hard rule: one text box per logical block — never one per line.** A logical block (a
note's paragraph, a to-do, an event label) is ONE `lines[]` entry, with wrapping doing the
line-breaking (`wrap` is on by default for flow-placed body lines). Never pre-split a
sentence across several entries to control its line breaks: those entries are independent
boxes, so when a word is later added or the text is edited, nothing reflows — lines overlap
or leave holes. Separate entries are for separate *things* (each to-do, each event), not for
the visual lines of one thing.

**Row discipline: wrapping is fine, collisions are not.** One *logical item* per visual slot.
A paragraph, a to-do, or a block label may wrap onto several lines and still read as one item —
that's expected and never warned. What the server does warn about is two *different* entries
landing in one slot: `row_collision` (two `lines[]` entries resolve to the same baseline or baselines closer than one text height — e.g.
a `time` line on the rule an explicit `row` line already uses), `row_out_of_range` (a `row`
past the grid, which would otherwise fold onto the last rule), and `text_below_region` (a flow
line whose baseline falls below the region box). Treat any of these as "re-layout", not noise —
an unattended write has no human to notice the pile-up.

### Composer parity: habits, section titles, the header (#48, #49, #50)

The app's on-device composer is the *other* author of `ai.svg`; where it has a fixed look,
match it so a device-authored day and an MCP-authored day read the same.

- **Habits** live in the `habits` region — either the **illustrated tracker sticker** Bridget
  prefers (catalogue ≥ `16-big-header` gives it 289×282 on the dailies: generate the tracker
  with the habit names baked in, cut out, and place it with `fit: "contain"` — pencil-checkable
  at ≥245px), or the composer-parity vector block `{ region: "habits", habits: true }` (one
  13px square + the name per row from `settings.json → underlayHabits`, set with
  `set_habits`; titled "HABITS" via the `label-habits` slot). On a 128px region (catalogue 15)
  the vector block is the only thing that fits. Never infer habits from to-dos or merge them
  into the to-do list; `habits_region_name` info-flags a block drawn outside `habits`.
- **Section titles** go into the printed `label-*` slot (`labelSlot` on `read_page`). The
  region's `label` already targets the slot; `labelStyle: "plain"` draws it exactly as the
  composer does (uppercase Mulish 12/700, accent, no pill). Mind the slot names on the todo
  template: columns are `list-1/2/3`, slots are `label-list1/2/3` (no hyphen) — `read_page`
  resolves each region's own slot, so never derive one name from the other.
- **The `accent` pocket** (every template) is one small sticker or tiny drawing — never text
  (`accent_text` warns), and fine to leave empty.
- **Header recipe** (the composer's geometry): date as `EEEE, MMMM d` at size 38 / weight 700
  (28 on a header under 80px tall), then an optional uppercased one-line "story eyebrow" at
  size 14 / weight 700 in the accent above it; art fills the `art-header` slot with
  `fit: "contain"`. When art is present the server clamps header text to clear the slot by
  12px, so the date never runs under the banner. Or skip the text entirely for a one-piece
  date sticker (above).

### Font roles (#29)

AI underlay copy is **clean UI type**; the handwriting faces belong to the user's ink layer.
The defaults already do this — change them deliberately, not by habit:

| Role | Face | Notes |
|---|---|---|
| Body copy — schedule, to-dos, `focus`, list items | **Mulish** 15 / 600 | the per-region default |
| `ainotes` prose | **Newsreader** 15 / 500 | the serif AI voice |
| Hour gutter / monospace data | IBM Plex Mono | printed by cozy/colorful templates |
| Headings / banner labels | Mulish (or the theme's heading face) | 700–800 |
| `Caveat` / `Fredoka` | **opt-in only** — `fontPersonality: "handwritten"` or a per-line `font` | reads as handwriting; body copy set in it is info-flagged `handwriting_body_font` |

**Never below 13px** for body text (`text_too_small` warns; headings are exempt). The font set
is closed — `Mulish`, `Newsreader`, `IBM Plex Mono`, `Caveat`, `Fredoka`, `Phosphor` — so a
"Shantell Sans affirmation" isn't available; use Newsreader in `ainotes` for warmth instead.

### Alignment (#33)

A line's `align: "left" | "center" | "right"` anchors it against the region box from the
template geometry — you never measure text. `center` emits `text-anchor="middle"` on the box's
horizontal centre, `right` emits `text-anchor="end"` at the right inset; wrapped continuations
share the anchor and a `heading` pill shifts with it. A leading `marker`/`icon` is only drawn
on a left-aligned line (`align_marker_ignored`, info). Typical uses: a right-aligned date in the
header, a centred label under a sticker, a right-aligned total.

## Use the placement the server already does for you

- **Schedule by clock time, not coordinates.** Give each line a `time: "HH:MM"`; the server
  snaps it to the right row using the template's own `data-start-hour`/`data-rows-per-hour`
  (the `schedule`/`agenda` regions self-describe their grid — `7`/`1` on the current daily),
  surfaced as `startHour`/`rowsPerHour` on the region from `read_page`. Pass a per-call
  `startHour`/`rowsPerHour` only to override. Don't hand-compute `row`/`y`, and don't bake the
  time into the text — the grid already shows the hour.
- **Duration blocks (washi tape) — the DEFAULT for real events.** Give a schedule line both
  `time` and (`endTime` or `durationMin`) to draw a soft, rounded, tinted block spanning that
  span on the grid instead of a single baseline — the "washi tape over the hours" look. Any
  calendar event with a real start and end should be a block: a column of bare one-line labels
  on a 15-row grid reads sparse and unfinished, while blocks fill the hours the day actually
  holds. Reserve a bare `time` line for genuine point-in-time notes (a reminder, a deadline, a
  drop-off). Tint defaults to the **chapter's `chromeAccent`** (else the theme's accent),
  drawn at a soft 0.16 opacity with an 8px radius; override per-block with
  `blockFill`/`blockOpacity`. **Block dimensions come from the template's geometry** — the
  start and end are interpolated to the exact minute, with no minimum height for valid
  durations. True overlaps use separate columns; back-to-back events share a column.
  A short or narrow block can report `washi_block_label_overflow`: shorten its label or
  use a separate time-keyed note rather than extending the duration or shrinking below
  readable type. `endTime`/`durationMin` without a `time` start is ignored. See
  [the visual specification §7](SHARED-VISUAL-SPEC.md#7-washi-tape-schedule-blocks).
- **`marker`** — `checkbox` for todos/habits, `bullet` for note items. Drawn shapes, no font
  dependency.
- **`icon`** — a leading Phosphor glyph (font-rendered) instead of a marker; mutually exclusive
  with `marker`. Only a small confirmed-codepoint subset is available (mirrored from the app's
  `Phosphor.swift` — house/gear/bookOpen/sticker/smiley/etc.); an unrecognized name is rejected
  rather than silently rendering nothing. The weather/decoration icons (umbrella, sun, cloud,
  check, star) aren't published by the app yet — don't guess codepoints for them.
- **`wrap`** — long text wraps to the region width instead of overflowing. **On by default**
  for a flow-placed body line (no `row`/`time`/`y`) in a width-bounded region, so to-dos/notes
  don't run off the panel; pass `wrap: false` to force a single segment, or `wrap: true` to
  wrap a row/time-anchored line.
- **Raw per-region `svg`** — when `lines` placement isn't enough, give a region a raw `svg`
  string instead; it's emitted verbatim inside that region's group and composes/merges like
  any region (mutually exclusive with `lines`/`calendar`). Stay within the renderer's element
  set (see [What raw SVG may contain](#what-raw-svg-may-contain) below); an `<image href>`
  here is **not** media-resolved, so use the structured `images` array for art. Reach for this
  rarely — the structured placement above is what keeps you aligned to the geometry.
- **`merge: true`** — a mid-day "update my planner" patches only the regions you pass and
  leaves the rest verbatim (slide a new meeting in without clearing the to-dos). Verbatim
  includes colours: a region last written under an older palette (e.g. the retired gold)
  keeps those colours until you rewrite that region — intentional, not a bug.
- **Write once, then check `warnings`.** A real `write_underlay` returns the same `warnings`
  a `dryRun` would, so you don't need a separate preview pass — and emitting the whole
  `regions` payload twice is the slowest part of an unattended run. Write with status `ready`,
  read the returned `warnings`, and **only if one fires** patch the affected region with a
  `merge: true` re-write. Reserve **`dryRun: true`** for when you genuinely want to preview
  without writing (it's the one call that returns the composed `aiSvg`; a real write omits it).
  Set status `refreshing` during a long multi-step build, `ready` only when the page is whole.
- **Reuse geometry across a chapter.** Sibling pages in a chapter share one `template.svg`,
  so the region names, ruled rows, and `startHour` from a single `read_page` apply to every
  page in that chapter. When filling several pages in one run (backfill / month rollover),
  `read_page` once and reuse it — don't re-read per page.

## What raw SVG may contain

Only relevant when you're writing raw `svg` (per-region or top-level) — the structured
`regions` input already stays inside these bounds for you.

The app's renderer is a **custom SVG subset** (SwiftUI `Canvas` + `XMLParser`, no WebKit).
The renderer contract itself — colour syntax, transforms, the text/font subset — is owned by
the app repo's [`design/TEMPLATES.md`](https://github.com/bsitkoff/onionskin/blob/main/design/TEMPLATES.md);
read that for what the *device* does. What follows is the **MCP-side view**: what this
server's validator accepts, and which warning fires when it doesn't.

**Elements** (`RAW_SVG_ALLOWED_ELEMENTS` in `src/svg.ts`) — anything outside this set is
silently dropped on device, so `write_underlay` warns `raw_svg_unsupported_element`:

| Accepted | Rejected (warns) |
|---|---|
| `svg` `g` `rect` `line` `path` `text` `tspan` `image` `circle` `ellipse` `polyline` `polygon` | everything else — notably `foreignObject`, `use`, `defs`, `style`, `clipPath`, `mask`, `filter`, `textPath` |

**Attributes — what inherits.** Since app build 121 the renderer cascades these five from
a wrapping `<g>` (a value on the `<text>` wins): `font-family`, `font-size`, `font-weight`,
`text-anchor`, `fill` ([onionskin#211](https://github.com/bsitkoff/onionskin/issues/211),
fixed). Older builds dropped `text-anchor`/`font-weight` set only on the `<g>` (a centred
block silently rendered left-aligned), so per-`<text>` attributes remain the safest form —
and are what the structured `align` option emits.

**`<tspan>` — one multi-line `<text>` object.** Since build 121
([onionskin#212](https://github.com/bsitkoff/onionskin/issues/212)) a `<tspan>` carrying
`x`, `y` or `dy` starts a new line *inside one `<text>`*, and the whole block is **one**
selectable/movable object in the app's underlay editor:

```xml
<text x="24" y="30" font-family="Mulish" font-size="15" fill="#3B7BAD">First line
  <tspan x="24" dy="20">second line</tspan>
  <tspan x="24" dy="20">third</tspan></text>
```

Two app-side limits, both surfaced by the validator:

- **No per-line styling.** A tspan's `font-*`, `fill`, `text-anchor`, `dx`, `rotate` are
  ignored — the `<text>`'s own attributes apply to every line (`raw_svg_tspan_attrs`).
- **A bare `<tspan>` (no `x`/`y`/`dy`) is not a line break.** Its characters flatten into
  the parent run with one inserted space (`raw_svg_tspan_unpositioned`, info).
- Pages rendered by app builds **older than 121** flatten positioned tspans into one
  space-joined line — no runtime gymnastics here, just know it.
- A hand-edit in the app's "Edit underlay" collapses the runs to flat embedded-`\n` text.

The structured `lines` input still emits stacked `<text>` per line (one per wrapped segment),
which renders identically on every build; reach for tspans only when you want the block to be
one object in the editor. `xml:space="preserve"` passes the validator but has no effect.

## Images (stickers / art)

A region's `images` take PNG/JPEG as base64 `data` **or** a local file `path`. For the
**overnight/automated** build, use `path`: the server reads the file off disk into the
page's `media/ai/` folder, so a ~1 MB PNG never passes through the model context.
Constraints: PNG/JPEG only, **≤ 2 MB** (no webp — the app rejects it). Generation lives
outside this server; `fetch_image` is only a bridge from an HTTPS image URL to a local temp
file for `images[].path`.

**Never embed art in raw `svg` — it's a hard write error.** A raw `svg`/region-`svg`
`<image href="data:...">` isn't just discouraged, it now makes `write_underlay` throw
immediately (rather than silently write a page whose image never renders, since the app
resolves `<image href>` only as a page-relative file path — see the "Raw per-region `svg`"
bullet above). Art belongs **only** in the structured `images` array (`data` or `path`);
if you already have image bytes in hand, decode/write them to a local file with code and pass
`images[].path` — never hand-build a full `<svg>` string to embed them.

**Where a sticker goes — an `ai` region or an empty corner, never over other content.** Put
art in an **`ai`-fill region** (e.g. `ainotes`, whose intent is *"weather … plus a habit
sticker or small image"*), or as a *small* corner sticker in an otherwise-empty spot. It must
**not** cover another region — the `schedule`, the `todo`, the date/header band — or run off the
page. Two things enforce this: a sticker is placed *region-local*, so size it to fit that
region's box (`read_page` gives `width`/`height`); and the server now warns
**`image_overlaps_region`** (the image's absolute box overlaps another region, naming it + its
`fill`) and **`image_off_page`** (a negative-`y`/oversized image leaves the page — e.g. pushed up
into the date band). If you see either, the sticker has no legitimate home on that template —
shrink it, move it into an `ai` region, or drop it, rather than forcing it. Sizing warnings to
heed the same way: **`image_aspect_mismatch`** (you passed a `height` off the source aspect —
the renderer scales to the exact box, so it *will* stretch; omit `height` to aspect-fill),
**`image_small_for_region`** (a sticker shrunk deep into a big box — fine for a corner accent,
useless for something the user interacts with, like a habit tracker they pencil-check — check a
region's `imageFloor` from `read_page` *before* choosing a size, instead of iterating on the
warning), and **`image_dimensions_large`** (source over the ~1536px guideline — downscale before
sending, or set `images[].maxDimension`). `notes` is
`fill: ink` (handwriting) — at most a *tiny* corner mark there, never a sticker over the writing
area.

**Before you generate art, read the region's `artBrief`.** `read_page` gives every region with
an image box `{ box, aspect, generateAt, place }` — the art slot's own aspect and a pixel size to
ask the image model for. Generate *at that aspect, subject filling the frame, no padding*, then
`fit: "contain"`. A banner made at the wrong aspect is contained (never stretched) and fills only
one axis — it reads tiny even though it was "placed correctly"; the write info-flags
`image_underfills_box` with the aspect to regenerate at.

**Placement default: contain at native aspect, whitespace OK, never stretch or crop (#47).**
The renderer scales an `<image>` to its *exact* box (no `preserveAspectRatio`), so the only
way to distort art is to hand it a box of the wrong shape. The two warning-free paths:

- **`fit: "contain"`** — the one to reach for. The server sizes the box from the region's image
  box (the art slot when it has one) at the source's own proportions, no margin, no size-floor
  warning. A 3:1 banner in a 300×104 slot comes out 300×100; a square sticker in it comes out
  104×104. If the art is the "wrong" shape for the box, it is contained and *does not fill* —
  that is the intended result. **Never invent an aspect gate** and reject valid art.
- **`width` only, no `height`** — the server derives the height from the source aspect.

The only thing to avoid is `width` + `height` that fight the source (`image_aspect_mismatch`,
"will render STRETCHED"). `fit: "region"` is the same contain with an 8px inset.

**A header banner goes in the header's art slot — let the server place it.** The daily
templates print a rounded box on the right of the `header` band as the banner-art drop-zone
(tagged `art-header` on the current catalogue; an untagged dashed rect on older pages);
`read_page` surfaces it as the region's **`artSlot`** ({x,y,width,height}, or null on templates
with no such box — agenda/monthly/todo/reflection/blank). You don't compute coordinates for it:
give the `header` region an `images` entry and the server places it *in the art slot* —
`corner`/`fit` and the `imageFloor` all target the slot, not the full band. Two compositions
that work (#25, #28):

- **Banner + date text.** `fit: "contain"` on the art, and the date as a `lines[]` entry (the
  date text lands in the band, clear of the slot — see the header recipe under *Composer
  parity*). Leaving the slot empty while writing text prints an orphaned dashed box under your
  copy — the server info-flags `art_slot_unfilled`.
- **Make it big enough to feel like a sticker.** On catalogue ≥ `17-header-240` (current) the
  art box is 460×224 (`16-big-header` pages: 460×164) — `fit: "contain"` is plenty. On older pages (300×104) add `scale: 1.5`: the banner
  overflows the box into the header's whitespace, pinned to the box's right/top edge, and reads
  as a real sticker rather than a tiny inset (no `image_overflow` — that's intended).
- **One integrated date sticker.** When the art already carries the day/date (the strongest
  planner look — a finished sticker, not text-plus-decoration), put it in the slot with
  `fit: "contain"` and **write no separate date line** (`lines: []`). Don't mix both: a date
  sticker next to a date string reads as fragmented.

Decorative PNGs with transparency: pass **`flatten: "paper"`** when you want a finished opaque
sticker (the common case); leave it off only when the paper is meant to show through. An
unflattened PNG with real alpha is info-flagged `image_has_alpha`. A *baked-in* checkerboard is
pixels, not alpha — it needs `knockout` first (below), then flatten.

**`ainotes` is text-first (#27).** The prose starts at the top; a supporting sticker (a habit
tracker, a small illustration) is a footer — `corner: "bottom-right"` (or `"bottom-left"`),
sized so it doesn't rise into the paragraph. A sticker can fit the box geometrically and still
steal the eye; the server warns `image_competes_with_text` when a line's band runs under an
image — treat it as "move the sticker down, or shorten the note", not noise.

**Filenames must resolve — a dangling `href` renders blank.** The server writes each image to
`media/ai/<stem>.<ext>` (the `stem` is `images[].name` if you pass one, else a content hash) and
rewrites the `<image href>` for you — so with the structured `images` array you never author an
href by hand. If you *do* hand-write an `<image href="media/ai/…">` in a raw region `svg`, or
reuse a stale filename across an update, the server now warns **`image_href_missing`** when the
final `ai.svg` references a `media/ai/` file that wasn't written this call and isn't on disk (it
would render blank on device). The fix is always to supply the bytes through `images` and let
the server own the filename, not to guess a stem.

**The sourcing recipe (generate the image however you like, land it on the Mac, embed by path):**

1. Generate a small square image with whatever image tool you use. Prompt for the planner
   look: soft watercolour / doodle / washi-sticker, simple subject. Prefer a tool that returns
   a **file path**, not base64, so a ~1 MB PNG never rides through the model context.
2. Make sure the file is on this Mac under `$TMPDIR`, `/tmp` or `~/Downloads` (e.g. saved or
   copied to `/tmp/onionskin-img.png`) — `images[].path` refuses anything else, and any file
   inside the library itself, so `Private/` bytes can never be copied into a Shared page. If
   the image tool only returns **base64 JSON** (common for remote image-gen MCPs), the correct
   move — especially for an overnight/automated run — is to **decode it to a local temp file
   yourself** (e.g. `/tmp/onionskin-img.png`) and pass `images[].path`, not to inline the
   base64 as `images[].data`; only inline `data` for a small one-off where this isn't an
   automated write. If the source is an HTTPS PNG/JPEG URL instead, `fetch_image` can download
   it to `/tmp/onionskin-fetch/`; optional `removeBackground` requires `rembg` and may increase
   file size, so the output is re-checked against the same 2 MB cap.
3. `write_underlay(page, regions=[{ region:"ainotes",
   images:[{ path:"/tmp/onionskin-img.png", width:140, corner:"bottom-right" }] }])` —
   an `ai` region sized to hold it; `format` is sniffed; the server validates (≤2 MB) and
   copies it into `media/ai/`. Check the result's `warnings` for `image_overlaps_region` /
   `image_off_page` before `ready`.

`small` (1024px) keeps it well under the 2 MB cap. Never route through
`convert_to_webp`/`get_generated_webp_images` — onionskin rejects webp (that path is for
WordPress). More detail in the project memory (`onionskin-image-gen-pipeline`).

Two more knobs cut hand-computed sizing out of the loop: `images[].fit` (`"contain"` — native
aspect inside the region's image box, no margin, the default choice; `"region"` — the same
with an 8px inset) sizes the display box for you instead of you computing a `width` from
`read_page` geometry — omit `width`/`height` entirely when you set it. `images[].maxDimension` downscales an over-large PNG source (re-encoded, not
just resized on disk) so it clears the 1536px guideline / 2MB cap instead of you resizing it
by hand first — PNG only; a JPEG over the limit still needs downscaling before sending.

### Getting *clean* art into the underlay (no checkerboard, no halo)

Getting a **clean cutout** into the underlay is the fragile part of the pipeline — it depends
on the image model's quirks, not this server's. Don't rely on prompting for "a transparent
background": many models bake an **opaque checkerboard pattern into the actual pixels**
instead of real alpha (confirmed empirically against a real model — the "transparent" PNG's
corner pixels were solid grey, alpha ~250/255; this is baked into the image, not a rendering
bug). Use one of the three recipes below instead, matched to the art:

- **Clean single subject** (a mug, an animal, an object) → generate normally, on any
  background → `images[].knockout:"subject"`. This runs a saliency cutout (rembg) that finds
  and isolates the one subject — the reliable path when there's a single clear thing to keep.
- **Diffuse/soft art** (a floral spray, a wash, foliage — anything without one crisp subject
  boundary) → generate on **a solid uniform colour absent from the subject** (e.g. magenta for
  a red/white/blue/green floral) → `images[].knockout:"chroma"` + matching `chromaColor`
  (+ optional `tolerance`, default 30). Saliency cutout tends to erase diffuse art along with
  the background; chroma-keying a known solid colour is the reliable path for it instead.
  Requires a PNG source (chroma-keying needs pixel-level alpha) — generate/save as PNG, not JPEG.
- **Soft-edged vignette** (art meant to fade into the page, no hard edge at all) → generate on
  the page's own **paper colour** (`read_page`'s `template.paperColor`) → place it **opaque**,
  no `knockout`. Matching the paper exactly means there's no edge to cut out or halo around.

State the format constraints once: PNG/JPEG, ≤2 MB, ≤~1536px, `format` is sniffed when omitted
(except a PNG source is required for `knockout:"chroma"` specifically, since only PNG carries
per-pixel alpha).

## Smell test before `ready`

- Could this page belong to *anyone*, or is it clearly this person's day? (Names, real stakes.)
- If the schedule is light, does the rest of the page still make it feel full?
- Did any region come back with overflow `warnings`?
- Is every section here because the day actually needed it — or is it furniture?
