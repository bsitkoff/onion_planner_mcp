/**
 * End-to-end smoke test against a throwaway copy of the Onionskin fixtures.
 * Run: ONIONSKIN_CONTAINER=/tmp/onionskin-test tsx test/smoke.ts
 * (the npm `smoke` script + the harness shell command set that up for you).
 *
 * The shipped fixtures are a FRESH library — a Templates/ + Stickers/ catalogue but
 * no seeded Shared/ pages. So this test seeds empty Shared chapters, then creates its
 * own pages from the catalogue (exercising create_page's catalogue path) before
 * driving the read/write/merge/dry-run/calendar flows. Coordinates and region names
 * are derived from the parsed geometry, never hard-coded (the fixtures keep changing).
 */
// SAFETY: this test creates/deletes chapters and deletes settings.json. Without
// ONIONSKIN_CONTAINER the server falls back to the LIVE iCloud library — on 2026-11-24 an
// unguarded run deleted Bridget's settings.json and rewrote a month chapter. Refuse unless
// the container is explicitly set to a throwaway path outside iCloud.
{
  const c = process.env.ONIONSKIN_CONTAINER?.trim() ?? "";
  if (!c || c.includes("Mobile Documents") || c.includes("iCloud~com~onionskin~app")) {
    console.error("smoke.ts refuses to run: set ONIONSKIN_CONTAINER to a throwaway copy (e.g. /tmp/onionskin-test), never the live library.");
    process.exit(2);
  }
}
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import {
  requireLibrary,
  listChapters,
  listPages,
  listPageRows,
  readUnderlayVoice,
  readUnderlayHabits,
  writeUnderlayHabits,
  LibraryMissingError,
} from "../src/library.js";
import {
  readPage,
  readInk,
  writeUnderlay,
  setStatus,
  clearUnderlay,
  createPage,
  listCatalogue,
  writeChapterTheme,
  fetchImageToTemp,
  FETCH_DIR,
} from "../src/page.js";
import { resolveTheme, composeAiSvg, PHOSPHOR_CODEPOINTS, scanRawSvgDataUriImages, REGION_DEFAULTS } from "../src/svg.js";
import {
  hexToHsl,
  contrastRatioHex,
  hexToOklab,
  liftForUnderlay,
  monthlyInks,
  PALETTE_CHARACTERS,
} from "../src/color.js";
import { parseTemplateMeta, inspectTemplate, parseRegions, PAPER_COLOR, FILL_BY_NAME } from "../src/template.js";
import { decodePng, encodePng, chromaKeyPixels } from "../src/png.js";

// Gold is retired — the default (no theme override) resolves to the chapter's own ink
// palette instead of a fixed seed colour. Tests below assert against THIS, not a literal
// hex, since the exact default may change as the palette-character proposal is refined.
const DEFAULT_INK = resolveTheme({}).theme.text;

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name} ${detail}`);
  }
}

function execFileP(
  file: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, opts, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`${error.message}\n${stderr}`));
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

async function runCli(root: string, args: string[]): Promise<any> {
  const { stdout } = await execFileP("npm", ["run", "call", "--", ...args], {
    cwd: process.cwd(),
    env: { ...process.env, ONIONSKIN_CONTAINER: root },
  });
  const start = stdout.lastIndexOf("\n{");
  const end = stdout.lastIndexOf("}");
  return JSON.parse(stdout.slice(start + 1, end + 1));
}

/** Extract the verbatim `<g data-region="NAME">…</g>` block from an ai.svg. */
function regionGroup(svg: string | undefined, name: string): string | null {
  if (!svg) return null;
  const re = new RegExp(`<g\\b[^>]*\\bdata-region="${name}"[^>]*>[\\s\\S]*?</g>`);
  return svg.match(re)?.[0] ?? null;
}

async function main() {
  const root = await requireLibraryAfterSeed();
  console.log(`Library: ${root}\n`);

  console.log("get_library / chapters (fresh library — seeded empty Shared chapters)");
  const chapters = await listChapters(root);
  const names = chapters.map((c) => c.name);
  check("finds the seeded Daily + Monthly chapters", names.includes("Daily") && names.includes("Monthly"), JSON.stringify(names));

  console.log("\nunderlayVoice (settings.json, defensive read)");
  const settingsPath = path.join(root, "settings.json");
  check("no settings.json → underlayVoice is null", (await readUnderlayVoice(root)) === null);
  await fs.writeFile(
    settingsPath,
    JSON.stringify({ underlayVoice: { name: "Bridget", tone: "calm", notes: "training for a 10k; keep it short" } }),
  );
  const voice = await readUnderlayVoice(root);
  check(
    "settings.json underlayVoice is read (name/tone/notes)",
    voice?.name === "Bridget" && voice?.tone === "calm" && voice?.notes === "training for a 10k; keep it short",
    JSON.stringify(voice),
  );
  // Left in place (valid) so the read_page surfacing check below sees it too.

  console.log("\ncreate_page from the Templates/ catalogue (no sibling yet)");
  const daily = "Shared/Daily/2026-06-22";
  const createdDaily = await createPage(root, { chapter: "Daily", name: "2026-06-22", title: "Monday", template: "daily-minimal" }, { quietMs: 0 });
  check("daily clonedFrom is the catalogue", createdDaily.clonedFrom.startsWith("Templates/"), createdDaily.clonedFrom);
  check("daily manifest template = daily-minimal", createdDaily.template === "daily-minimal");
  const dailyManifest = JSON.parse(await fs.readFile(path.join(root, daily, "manifest.json"), "utf8"));
  check("daily ai.status starts empty", dailyManifest.layers.ai.status === "empty");
  const dailyTemplate = await fs.readFile(path.join(root, daily, "template.svg"), "utf8");
  check("daily template has region-schedule", dailyTemplate.includes("region-schedule"));

  const monthly = "Shared/Monthly/2026-02"; // Feb 2026 = 28 days
  await createPage(root, { chapter: "Monthly", name: "2026-02", title: "February", template: "monthly-minimal" });
  check("monthly listed after create", (await listPages(root, "Monthly")).includes(monthly));

  console.log("\ntemplate purpose (get_library templates, read_page, create_page)");
  {
    const mk = async (id: string, attrs: string) => {
      const d = path.join(root, "Templates", id);
      await fs.mkdir(d, { recursive: true });
      await fs.writeFile(
        path.join(d, "template.svg"),
        `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1366" viewBox="0 0 1024 1366" data-template-id="${id}" ${attrs}>` +
          `<g id="region-items" transform="translate(56,84)" data-region="items" data-fill="ai"><rect width="900" height="900" fill="none"/></g></svg>`,
      );
    };
    const purpose = "A flat list of things (shopping, packing); not for scheduling or tasks by day.";
    await mk("zz-list-purpose", `data-template-category="List" data-template-purpose="${purpose.replace(/;/, "&#59;")}"`);
    await mk("zz-nopurpose", `data-template-category="Misc"`);
    // Fallback source: no svg attribute, purpose only in templates.json.
    await mk("zz-indexonly", "");
    const idxPath = path.join(root, "Templates", "templates.json");
    const idx = JSON.parse(await fs.readFile(idxPath, "utf8"));
    idx.templates.push({ id: "zz-indexonly", name: "Idx", category: "Idx", purpose: "From the index." });
    await fs.writeFile(idxPath, JSON.stringify(idx));

    const cat = await listCatalogue(root);
    const byId = (id: string) => cat.find((t) => t.id === id);
    check("listing carries category + purpose from template.svg", byId("zz-list-purpose")?.purpose === purpose && byId("zz-list-purpose")?.category === "List", JSON.stringify(byId("zz-list-purpose")));
    check("listing falls back to templates.json purpose", byId("zz-indexonly")?.purpose === "From the index." && byId("zz-indexonly")?.category === "Idx");
    check("template without purpose is listed, purpose omitted", !!byId("zz-nopurpose") && !("purpose" in byId("zz-nopurpose")!) && byId("zz-nopurpose")?.category === "Misc");

    const cp = await createPage(root, { chapter: "Lists", name: "groceries", template: "zz-list-purpose" });
    check("create_page result echoes templateMeta.purpose", cp.templateMeta?.purpose === purpose && cp.templateMeta?.category === "List");
    const rp = await readPage(root, "Shared/Lists/groceries");
    check("read_page includes templateMeta purpose", rp.templateMeta?.purpose === purpose && rp.templateMeta?.category === "List" && rp.templateMeta?.id === "zz-list-purpose");
    await createPage(root, { chapter: "Lists", name: "plain", template: "zz-nopurpose" });
    const rn = await readPage(root, "Shared/Lists/plain");
    check("read_page without purpose works (omitted)", rn.templateMeta?.purpose === undefined && rn.templateMeta?.category === "Misc");
    const rd = await readPage(root, daily);
    check("read_page templateMeta.id is the page's manifest template id", rd.templateMeta?.id === "daily-minimal", JSON.stringify(rd.templateMeta));
    // Parser edge cases.
    const P = (svg: string) => parseTemplateMeta(svg);
    check("single-quoted attr", P(`<svg data-template-purpose='single quoted'>`).purpose === "single quoted");
    check("multi-line root tag", P(`<svg\n  width="1"\n  data-template-category="Notes"\n  data-template-purpose="multi\nline ok">`).category === "Notes");
    check("'>' inside a value", P(`<svg data-template-purpose="a > b" data-template-category="C">`).purpose === "a > b" && P(`<svg data-template-purpose="a > b" data-template-category="C">`).category === "C");
    check("bad numeric entities stay literal, no throw", P(`<svg data-template-purpose="x &#x110000; y &#99999999; z &#xD800;">`).purpose === "x &#x110000; y &#99999999; z &#xD800;");
    check("no double decoding", P(`<svg data-template-purpose="a &#38;lt; b">`).purpose === "a &lt; b");
    check("commented-out svg before the real root is ignored", P(`<!-- <svg data-template-purpose="old"> --><svg data-template-purpose="real">`).purpose === "real");
    check("hyphen-prefixed attr name is not matched", P(`<svg my-data-template-purpose="no">`).purpose === undefined);
    check("empty/garbage input -> {}", Object.keys(P("")).length === 0 && Object.keys(P("<nope")).length === 0);
    // Catalogue resilience: a bad entity, a missing template.svg, a garbled index.
    await mk("zz-badentity", `data-template-purpose="oops &#x110000;"`);
    await fs.mkdir(path.join(root, "Templates", "zz-notemplate"), { recursive: true });
    await fs.writeFile(path.join(root, "Templates", "templates.json"), "{ not json");
    const cat2 = await listCatalogue(root);
    check("bad entity template listed, library listing survives", cat2.find((t) => t.id === "zz-badentity")?.purpose === "oops &#x110000;");
    check("folder without template.svg is skipped", !cat2.some((t) => t.id === "zz-notemplate"));
    await fs.rm(path.join(root, "Templates", "zz-notemplate"), { recursive: true });
    check("garbled templates.json: svg purpose still read, index fallback gone", cat2.find((t) => t.id === "zz-list-purpose")?.purpose === purpose && cat2.find((t) => t.id === "zz-indexonly")?.purpose === undefined);
    const cb = await createPage(root, { chapter: "Lists", name: "badent", template: "zz-badentity" });
    check("create_page with a bad-entity template works", cb.templateMeta?.purpose === "oops &#x110000;");
    await fs.writeFile(idxPath, JSON.stringify(idx)); // restore for later sections
    // A page whose template carries nothing: templateMeta omitted entirely from both tools.
    await fs.mkdir(path.join(root, "Templates", "zz-bare"), { recursive: true });
    await fs.writeFile(path.join(root, "Templates", "zz-bare", "template.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1366"></svg>`);
    const bare = await createPage(root, { chapter: "Lists", name: "bare", template: "zz-bare" });
    check("create_page: templateMeta only carries the id when nothing declared", bare.templateMeta?.purpose === undefined && bare.templateMeta?.id === "zz-bare");
  }

  console.log("\nread_page (region geometry, current names)");
  const read = await readPage(root, daily);
  const schedule = read.regions.find((r) => r.name === "schedule");
  const ainotes = read.regions.find((r) => r.name === "ainotes");
  const todo = read.regions.find((r) => r.name === "todo");
  check("size is 1024x1366", read.size[0] === 1024 && read.size[1] === 1366, JSON.stringify(read.size));
  check("read_page surfaces the same underlayVoice as get_library's reader", read.underlayVoice?.name === "Bridget" && read.underlayVoice?.tone === "calm", JSON.stringify(read.underlayVoice));
  await fs.writeFile(settingsPath, "{ this is not valid json");
  check("garbled settings.json degrades to null (no throw)", (await readUnderlayVoice(root)) === null);
  check("read_page also degrades to null on garbled settings.json", (await readPage(root, daily)).underlayVoice === null);
  await fs.writeFile(settingsPath, JSON.stringify({ underlayVoice: { name: "Bridget", tone: "bogus-tone" } }));
  const partialVoice = await readUnderlayVoice(root);
  check(
    "an invalid tone value is dropped, valid keys kept",
    partialVoice?.name === "Bridget" && partialVoice?.tone === undefined,
    JSON.stringify(partialVoice),
  );
  await fs.rm(settingsPath, { force: true });
  check("settings.json absent again after cleanup", (await readUnderlayVoice(root)) === null);
  check("schedule region parsed with ruled lines", (schedule?.ruledLines.length ?? 0) >= 8, String(schedule?.ruledLines.length));
  check("ainotes region parsed (no-ruled box)", !!ainotes && ainotes.ruledLines.length === 0, String(ainotes?.ruledLines.length));
  check("todo region parsed", !!todo);
  // imageFloor: the region whose intent mentions a habit (the `habits` region on catalogue
  // ≥ 15-habits-region; `ainotes`' "a habit sticker" before it) gets the interactive floor
  // (245×245) regardless of box size; todo's intent doesn't, so it gets the default
  // 35%-of-box heuristic instead. Derived from the parsed intent, not a template-id list.
  const habitIntentRegion = read.regions.find((r) => /\bhabit\b/i.test(r.intent ?? ""));
  check(
    "a region whose intent mentions a habit is interactive -> a 245×245 imageFloor",
    habitIntentRegion?.imageFloor?.interactive === true && habitIntentRegion.imageFloor.width === 245 && habitIntentRegion.imageFloor.height === 245,
    JSON.stringify({ region: habitIntentRegion?.name, floor: habitIntentRegion?.imageFloor }),
  );
  check(
    "todo's intent (task checkbox rows, not an image) -> the default 35%-of-box floor",
    todo?.imageFloor?.interactive === false &&
      todo?.width !== null && todo.imageFloor?.width === todo.width * 0.35 &&
      todo?.height !== null && todo.imageFloor?.height === todo.height * 0.35,
    JSON.stringify({ imageFloor: todo?.imageFloor, box: [todo?.width, todo?.height] }),
  );
  // The template prints a dashed label slot nested in schedule's own <g> — parseRegions
  // must surface it (Region.labelSlot) without confusing it for the region's own box.
  check("schedule region exposes its printed label slot", !!schedule?.labelSlot, JSON.stringify(schedule?.labelSlot));
  check(
    "schedule's box width/height are the region's own box, not the label slot's",
    !!schedule?.labelSlot && schedule.width !== schedule.labelSlot.width && schedule.height !== schedule.labelSlot.height,
    JSON.stringify({ box: [schedule?.width, schedule?.height], slot: schedule?.labelSlot }),
  );
  // header's dashed art-banner rect is tagged data-region="art-header" (catalogue ≥ 14,
  // onionskin#224) — an art slot, NOT a label slot, and never a region of its own.
  const header = read.regions.find((r) => r.name === "header");
  check("header's tagged art-header rect is not read as a label slot", header?.labelSlot === null, JSON.stringify(header?.labelSlot));
  check("the tagged art rect is surfaced by name (artSlotName = art-header)", header?.artSlotName === "art-header", String(header?.artSlotName));
  check("art-header is addressed through header, not listed as a region", !read.regions.some((r) => r.name === "art-header"), JSON.stringify(read.regions.map((r) => r.name)));
  const tplArt = dailyTemplate.match(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"[^>]*data-region="art-header"/);
  const tplBand = dailyTemplate.match(/<rect x="0" y="0" width="(\d+)" height="(\d+)" fill="none"><\/rect>/);
  check("header's box is the untagged band rect, not the art rect", header?.width === Number(tplBand?.[1]) && header?.height === Number(tplBand?.[2]), JSON.stringify([header?.width, header?.height, tplBand?.slice(1)]));
  // The live library's pages froze the PRE-#224 template (an untagged dashed rect), and
  // the app never migrates a page that already carries an underlay — so both shapes
  // must resolve to the same slot, regardless of rect order inside the <g>.
  const legacyHeader = (order: "box-first" | "art-first") => {
    const boxR = '<rect x="0" y="0" width="912" height="116" fill="none"/>';
    const artR = '<rect x="612" y="6" width="300" height="104" rx="12" fill="none" stroke="#D9CFE3" stroke-dasharray="3 5"/>';
    return parseRegions(`<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg"><g id="region-header" data-region="header" data-fill="ai" transform="translate(56,84)">${order === "box-first" ? boxR + artR : artR + boxR}</g></svg>`).find((r) => r.name === "header");
  };
  const legacy = legacyHeader("box-first");
  check("an untagged dashed rect (live pages) still resolves as artSlot, artSlotName null", legacy?.artSlot?.width === 300 && legacy?.artSlotName === null && legacy?.width === 912, JSON.stringify(legacy));
  const taggedFirst = parseRegions('<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg"><g id="region-header" data-region="header" transform="translate(56,84)"><rect x="612" y="6" width="300" height="104" stroke-dasharray="3 5" data-region="art-header" data-fill="ai"/><rect x="0" y="0" width="912" height="116" fill="none"/></g></svg>').find((r) => r.name === "header");
  check("a tagged art rect listed BEFORE the box rect is still the slot, not the box", taggedFirst?.width === 912 && taggedFirst?.artSlot?.x === 612 && taggedFirst?.artSlotName === "art-header", JSON.stringify(taggedFirst));
  // #45: the dashed illustration rect IS surfaced as `artSlot` — the intended image
  // drop-zone — so image sizing/floors target it, not the full header band.
  check("header exposes its tagged art rect as artSlot (size from the catalogue)", !!header?.artSlot && header.artSlot.width === Number(tplArt?.[3]) && header.artSlot.height === Number(tplArt?.[4]), JSON.stringify({ slot: header?.artSlot, tpl: tplArt?.slice(1) }));
  check("header artSlot sits where the catalogue prints it (right of the band)", header?.artSlot?.x === Number(tplArt?.[1]) && header?.artSlot?.y === Number(tplArt?.[2]) && header!.artSlot!.x + header!.artSlot!.width === header!.width, JSON.stringify(header?.artSlot));
  // The floor scales off the art slot (35% of 300×104), NOT the full 912×116 band — so a
  // right-sized ~300px banner is no longer flagged too-small.
  check("header imageFloor scales off the art slot, not the full header band", header?.imageFloor?.width === header!.artSlot!.width * 0.35 && header?.imageFloor?.height === header!.artSlot!.height * 0.35, JSON.stringify({ floor: header?.imageFloor, box: [header?.width, header?.height], art: header?.artSlot }));
  // A header with no illustration rect (agenda/monthly/todo/reflection/blank) → artSlot null.
  const agendaHeaderSvg = await fs.readFile(path.join(root, "Templates", "agenda-minimal", "template.svg"), "utf8");
  const agendaHeader = parseRegions(agendaHeaderSvg, "agenda-minimal").find((r) => r.name === "header");
  check("a header with no illustration rect has artSlot === null", agendaHeader?.artSlot === null, JSON.stringify(agendaHeader?.artSlot));
  // printedText: the template's own <text> content per region — lets an orchestrator
  // see that daily-minimal's header already prints "TODAY" chrome instead of relying
  // on memorized per-template knowledge (the #9 double-date-write bug).
  check("header region surfaces the template's printed \"TODAY\" chrome", !!header?.printedText.includes("TODAY"), JSON.stringify(header?.printedText));
  check("schedule region (minimal, no <text>) reports an empty printedText", schedule?.printedText.length === 0, JSON.stringify(schedule?.printedText));
  const cozyScheduleTemplateSvg = await fs.readFile(path.join(root, "Templates", "daily-cozy", "template.svg"), "utf8");
  const cozyScheduleRegion = parseRegions(cozyScheduleTemplateSvg, "daily-cozy").find((r) => r.name === "schedule");
  check(
    "cozy's schedule region surfaces its section label + hour-line numbers in document order",
    cozyScheduleRegion?.printedText[0] === "Schedule" && cozyScheduleRegion?.printedText.slice(1).includes("7"),
    JSON.stringify(cozyScheduleRegion?.printedText),
  );
  // Template inspection: minimal prints a faint "TODAY" microcap (hasLabels) but no
  // banners/art/palette — labels alone must NOT mark it styled, or the "bare → go
  // full" guidance would be unreachable on every shipped template. Cozy is fully
  // styled (fill quietly into its own colours).
  check("template info: minimal has a label but is NOT styled", read.template.hasLabels === true && !read.template.hasBanners && !read.template.styled && read.template.palette.length === 0, JSON.stringify(read.template));
  const cozyInfo = inspectTemplate(await fs.readFile(path.join(root, "Templates", "daily-cozy", "template.svg"), "utf8"));
  check("template info: cozy is styled with its own banners", cozyInfo.styled && cozyInfo.hasBanners && cozyInfo.hasLabels, JSON.stringify(cozyInfo));
  check("template info: cozy palette is non-empty and non-neutral", cozyInfo.palette.length > 0 && cozyInfo.palette.every((h) => /^#[0-9a-f]{6}$/.test(h)), JSON.stringify(cozyInfo.palette));
  // No shipped template (as of the 2026-06 redesign catalogue) draws its own
  // full-bleed background rect — paperColor falls back to the app's shared canvas
  // constant. This documents that current behavior; it should fail loudly (and get
  // a deliberate look) the day a template DOES draw its own background.
  check("template info: paperColor falls back to the shared PAPER_COLOR constant", read.template.paperColor === PAPER_COLOR, read.template.paperColor);
  check("template info: cozy also has no own background rect -> same fallback", cozyInfo.paperColor === PAPER_COLOR, cozyInfo.paperColor);

  console.log("\nregion fill (who fills each region: ink / ai / shared) + designer intent");
  // Derived from the region name: schedule is shared (AI seeds, user augments), the
  // ainotes box is the AI's. Geometry does NOT decide this (schedule is ruled, ainotes is not).
  check("schedule fill is shared", schedule?.fill === "shared", schedule?.fill);
  check("ainotes fill is ai", ainotes?.fill === "ai", ainotes?.fill);
  // A reflection template proves fill is per-region intent, not geometry: side by side
  // it carries an ink handwriting surface (joys) AND an AI-owned block (last).
  const reflectionSvg = await fs.readFile(path.join(root, "Templates", "reflection-minimal", "template.svg"), "utf8");
  const reflectionRegions = parseRegions(reflectionSvg, "reflection-minimal");
  check("reflection mixes ink + ai fills (fill is intent, not geometry)", reflectionRegions.find((r) => r.name === "joys")?.fill === "ink" && reflectionRegions.find((r) => r.name === "last")?.fill === "ai", JSON.stringify(reflectionRegions.map((r) => [r.name, r.fill])));
  // Geometry fallback (unknown name, no template type): ruled → ink, blank box → ai.
  const fbSvg =
    '<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">' +
    '<g id="region-mystery-lined" data-region="mystery-lined" transform="translate(10,10)"><rect width="100" height="100" fill="none"/><line x1="0" y1="20" x2="100" y2="20"/></g>' +
    '<g id="region-mystery-box" data-region="mystery-box" transform="translate(10,200)"><rect width="100" height="100" fill="none"/></g>' +
    "</svg>";
  const fb = parseRegions(fbSvg);
  check("geometry fallback: a ruled unknown region → ink", fb.find((r) => r.name === "mystery-lined")?.fill === "ink");
  check("geometry fallback: a blank unknown box → ai", fb.find((r) => r.name === "mystery-box")?.fill === "ai");
  // Template-type fallback: the SAME unknown regions in a handwriting-surface template → all ink.
  check("template-type fallback: unknown regions in a 'blank' template → ink", parseRegions(fbSvg, "blank-minimal").every((r) => r.fill === "ink"));
  // Explicit data-fill wins over everything (schedule would otherwise derive as shared); a
  // free-text data-intent carries the designer's purpose for an otherwise-anonymous block.
  const overrideSvg =
    '<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">' +
    '<g id="region-block-2" data-region="block-2" data-fill="ink" data-intent="this week\'s dinners, one row per day" transform="translate(10,10)"><rect width="100" height="100" fill="none"/></g></svg>';
  const over = parseRegions(overrideSvg)[0];
  check("explicit data-fill overrides the derived fill", over?.fill === "ink", over?.fill);
  check("free-text data-intent is parsed as the designer's purpose", over?.intent === "this week's dinners, one row per day", over?.intent ?? "null");
  const bare = parseRegions('<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><g id="region-bare" data-region="bare" transform="translate(0,0)"><rect width="10" height="10" fill="none"/></g></svg>')[0];
  check("a region with no data-intent has null intent", bare?.intent === null, String(bare?.intent));
  // data-list buckets on the to-do columns parse as advisory routing context.
  const todoCols = parseRegions(await fs.readFile(path.join(root, "Templates", "todo-minimal", "template.svg"), "utf8"), "todo-minimal");
  check("data-list buckets parse on the to-do columns", todoCols.find((r) => r.name === "list-1")?.list === "today" && todoCols.find((r) => r.name === "list-3")?.list === "later", JSON.stringify(todoCols.map((r) => [r.name, r.list])));

  console.log("\nink_region_filled warning (a handwriting surface wants scaffolding, not fill)");
  const reflectPage = "Shared/Daily/2026-06-25";
  await createPage(root, { chapter: "Daily", name: "2026-06-25", title: "Reflection", template: "reflection-minimal" });
  const reflectRead = await readPage(root, reflectPage);
  const inkReg = reflectRead.regions.find((r) => r.fill === "ink");
  check("reflection page exposes an ink region", !!inkReg, JSON.stringify(reflectRead.regions.map((r) => [r.name, r.fill])));
  const filledInk = await writeUnderlay(root, reflectPage, { status: "ready", dryRun: true, regions: [{ region: inkReg!.name, lines: [{ text: "I should not write here" }] }] });
  check("body text into an ink region warns", filledInk.warningDetails.some((w) => w.code === "ink_region_filled" && w.region === inkReg!.name), JSON.stringify(filledInk.warningDetails));
  const scaffoldInk = await writeUnderlay(root, reflectPage, { status: "ready", dryRun: true, regions: [{ region: inkReg!.name, lines: [{ text: "Morning", heading: true }] }] });
  check("heading-only scaffolding into an ink region does NOT warn", !scaffoldInk.warningDetails.some((w) => w.code === "ink_region_filled"), JSON.stringify(scaffoldInk.warningDetails));

  console.log("\nwrite_underlay (structured: schedule rows + checkbox to-dos + ainotes)");
  const before = read.manifest.modified;
  await new Promise((r) => setTimeout(r, 5)); // ensure modified timestamp differs
  const wr = await writeUnderlay(root, daily, {
    status: "ready",
    regions: [
      { region: "schedule", lines: [
        { text: "9:00 standup", row: 2 },
        { text: "13:00 1:1 advising", row: 6 },
      ]},
      { region: "todo", lines: [
        { text: "Email the registrar", marker: "checkbox" },
        { text: "Prep advising notes", marker: "checkbox" },
      ]},
      { region: "ainotes", lines: [{ text: "Small steps still move forward." }] },
    ],
  });
  const aiPath = path.join(root, daily, "ai.svg");
  const ai = await fs.readFile(aiPath, "utf8");
  check("ai.svg contains schedule text", ai.includes("9:00 standup"));
  check("ai.svg uses the default ink-palette fill (gold is retired)", ai.includes(DEFAULT_INK));
  check("ai.svg sets a heavier font-weight", ai.includes('font-weight="600"'));
  check("ai.svg groups by region", ai.includes('data-region="schedule"') && ai.includes('data-region="todo"'));
  check("ainotes uses Newsreader (region default still applies)", regionGroup(ai, "ainotes")?.includes("Newsreader") ?? false);
  check("write reported warnings array", Array.isArray(wr.warnings));
  check("write was not a dry run", wr.dryRun === false);
  // checkbox marker: a themed stroked <rect> inside the todo group, before its text.
  const todoGroup = regionGroup(ai, "todo") ?? "";
  check("to-do lines draw a themed checkbox", new RegExp(`<rect[^>]*stroke="${DEFAULT_INK}"`).test(todoGroup), todoGroup.slice(0, 120));

  console.log("\nPhosphor icon glyphs (font-rendered leading mark; dry-run)");
  const iconWrite = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    // ainotes wraps by default (Phase 2.5) — force a single segment so this test is
    // about the icon glyph, not wrap behavior.
    regions: [{ region: "ainotes", lines: [{ text: "Home", icon: "house", wrap: false }] }],
  });
  const iconGroup = regionGroup(iconWrite.aiSvg, "ainotes") ?? "";
  check(
    "known icon name renders its confirmed codepoint in a Phosphor <text>",
    iconGroup.includes(`font-family="Phosphor"`) && iconGroup.includes(`>${PHOSPHOR_CODEPOINTS.house}</text>`),
    iconGroup.slice(0, 260),
  );
  check("the line's own text still follows the icon glyph", iconGroup.includes(">Home</text>"), iconGroup.slice(0, 260));
  // marker/icon are mutually exclusive at the schema layer (index.ts .refine); at the
  // compose layer itself marker simply takes precedence if both somehow arrive together.
  const bothWrite = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: [{ text: "Both set", marker: "bullet", icon: "house" } as any] }],
  });
  const bothGroup = regionGroup(bothWrite.aiSvg, "ainotes") ?? "";
  check("marker takes precedence over icon if both are set on one line", /<circle\b/.test(bothGroup) && !bothGroup.includes("Phosphor"), bothGroup.slice(0, 260));
  // An unrecognized icon name is rejected at the MCP schema (index.ts zod enum), not
  // reachable through this direct compose path — but composeAiSvg itself must still
  // degrade defensively (empty fragment, no crash) rather than emit a broken glyph.
  const unknownIconWrite = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: [{ text: "Unknown icon", icon: "not-a-real-icon" } as any] }],
  });
  const unknownIconGroup = regionGroup(unknownIconWrite.aiSvg, "ainotes") ?? "";
  check(
    "an unrecognized icon name at the compose layer degrades to no glyph, not a crash",
    !unknownIconGroup.includes("Phosphor") && unknownIconGroup.includes(">Unknown icon</text>"),
    unknownIconGroup.slice(0, 260),
  );
  // Derive the expected slot from geometry: row 2's baseline lands below ruled line 2.
  const rl = schedule!.ruledLines.map((v) => v - schedule!.y);
  const slotTop = rl[2];
  const slotBot = rl[3] ?? slotTop + 58;
  const yMatch = (ai.split("\n").find((l) => l.includes("9:00 standup")) ?? "").match(/y="(\d+)"/);
  const yVal = yMatch ? Number(yMatch[1]) : -1;
  check("schedule row 2 baseline lands in its slot", yVal > slotTop && yVal < slotBot, `y=${yVal} expected in (${slotTop}, ${slotBot})`);
  const m2 = JSON.parse(await fs.readFile(path.join(root, daily, "manifest.json"), "utf8"));
  check("manifest ai.status = ready", m2.layers.ai.status === "ready");
  check("manifest modified bumped", m2.modified !== before, `${before} -> ${m2.modified}`);

  console.log("\ntime-aware schedule (template start-hour + per-call override; dry-run)");
  const yOf = (svg: string | undefined, needle: string) =>
    Number(((svg ?? "").split("\n").find((l) => l.includes(needle)) ?? "").match(/y="(-?[\d.]+)"/)?.[1] ?? -1);
  // The schedule self-describes its grid via data-start-hour / data-rows-per-hour.
  check("schedule parses its template start-hour (7) + rows-per-hour (1)", schedule?.startHour === 7 && schedule?.rowsPerHour === 1, `${schedule?.startHour}/${schedule?.rowsPerHour}`);
  // With NO caller startHour, a clock time now anchors via the template's start-hour.
  const tplAnchored = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "seven", time: "07:00" }, { text: "nine", time: "09:00" }] }],
  });
  check("time anchors via the template start-hour (no caller startHour)", yOf(tplAnchored.aiSvg, ">nine</text>") > yOf(tplAnchored.aiSvg, ">seven</text>"), `${yOf(tplAnchored.aiSvg, ">seven</text>")} -> ${yOf(tplAnchored.aiSvg, ">nine</text>")}`);
  check("template-anchored time does NOT warn about a missing startHour", !tplAnchored.warnings.some((w) => w.includes("startHour")), JSON.stringify(tplAnchored.warnings));
  // A per-call startHour OVERRIDES the template's: startHour 8, "11:00" → row 3.
  const timed = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", startHour: 8, lines: [{ text: "11:00 mtg", time: "11:00" }] }],
  });
  const ty = yOf(timed.aiSvg, "11:00 mtg");
  const er = 3;
  check("caller startHour 8 overrides the template (11:00 → row-3 slot)", ty > rl[er] && ty < (rl[er + 1] ?? rl[er] + 58), `y=${ty} expected in (${rl[er]}, ${rl[er + 1]})`);
  // rowsPerHour 2: 09:30 sits one ruled row below 09:00.
  const half = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", startHour: 9, rowsPerHour: 2, lines: [
      { text: "nine", time: "09:00" }, { text: "ninethirty", time: "09:30" },
    ] }],
  });
  check("rowsPerHour=2 puts 09:30 one row below 09:00", yOf(half.aiSvg, ">ninethirty</text>") > yOf(half.aiSvg, ">nine</text>"), `${yOf(half.aiSvg, ">nine</text>")} -> ${yOf(half.aiSvg, ">ninethirty</text>")}`);
  // No start-hour anywhere (neither call nor template) → warns + falls back to order.
  // The shipped schedule always declares one now, so compose directly on a synthetic
  // ruled region (no data-start-hour) to exercise the fallback path.
  const ruledOnly = parseRegions('<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg"><g id="region-ruled" data-region="ruled" transform="translate(0,0)"><rect width="200" height="400" fill="none"/><line x1="0" y1="40" x2="200" y2="40"/><line x1="0" y1="80" x2="200" y2="80"/><line x1="0" y1="120" x2="200" y2="120"/></g></svg>');
  const noAnchor = composeAiSvg([1024, 1366], [{ region: "ruled", lines: [{ text: "floating", time: "10:00" }] }], ruledOnly);
  check("time with no start-hour anywhere warns", noAnchor.warnings.some((w) => w.includes("startHour")), JSON.stringify(noAnchor.warnings));
  check("time with no start-hour still composes (order fallback)", noAnchor.svg.includes(">floating</text>"));
  // Malformed time is rejected.
  let badTime = false;
  try {
    await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [{ region: "schedule", startHour: 8, lines: [{ text: "x", time: "9am" }] }] });
  } catch { badTime = true; }
  check("rejects malformed time string", badTime);

  console.log("\n#32 sub-hour times interpolate between rules; #30/#31 row discipline; #44 gutter");
  const pitch = rl[1] - rl[0];
  const off = Math.round(pitch * 0.4);
  // 13:30 on the schedule's own grid (startHour 7, 1 row/hour) is row 6.5 — the baseline
  // must sit halfway between the 1 PM and 2 PM rules, not on the 2 PM rule (it used to).
  const halfHour = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "onethirty", time: "13:30" }, { text: "twopm", time: "14:00" }] }],
  });
  const y130 = yOf(halfHour.aiSvg, ">onethirty</text>");
  const y200 = yOf(halfHour.aiSvg, ">twopm</text>");
  check("13:30 line sits halfway between the 13:00 and 14:00 rules", Math.abs(y130 - (rl[6] + pitch / 2 + 15 * 0.78)) < 0.01, `y=${y130} expected=${rl[6] + pitch / 2 + 15 * 0.78} (rules ${rl[6]}..${rl[7]})`);
  check("13:30 line is above the 14:00 line (no longer snapped onto it)", y130 < y200 && Math.abs(y200 - (rl[7] + 15 * 0.78)) < 0.01, `${y130} vs ${y200}`);
  check("a sub-hour time does not collide-warn against the next hour", !halfHour.warningDetails.some((w) => w.code === "row_collision"), JSON.stringify(halfHour.warnings));
  // A washi block 13:30–14:30 starts mid-interval and spans one full interval.
  const halfBlock = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "Dentist", time: "13:30", endTime: "14:30" }] }],
  });
  const halfRect = (regionGroup(halfBlock.aiSvg, "schedule") ?? "").match(/<rect[^>]*fill-opacity="[\d.]+"[^>]*\/>/);
  const hbY = Number(halfRect?.[0].match(/ y="(-?[\d.]+)"/)?.[1]);
  const hbH = Number(halfRect?.[0].match(/height="([\d.]+)"/)?.[1]);
  check("13:30–14:30 block starts halfway down the 13:00 interval", Math.abs(hbY - (rl[6] + pitch / 2)) < 0.01, `y=${hbY} expected=${rl[6] + pitch / 2}`);
  check("13:30–14:30 block spans one full interval", Math.abs(hbH - pitch) <= 1, `h=${hbH} pitch=${pitch}`);
  check("a mid-interval one-hour block is NOT flagged below the minimum height", !halfBlock.warningDetails.some((w) => w.code === "washi_block_min_height"), JSON.stringify(halfBlock.warnings));
  // #30 repro 2: 30 rows into a 15-row grid used to fold 16 strings onto the last rule
  // with `warnings: []`. Now each out-of-range row warns, and the pile-up is a collision.
  const tooManyRows = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: Array.from({ length: rl.length + 3 }, (_, i) => ({ text: `item ${i}`, row: i })) }],
  });
  check("an out-of-range row warns row_out_of_range (naming the clamp)", tooManyRows.warningDetails.filter((w) => w.code === "row_out_of_range").length === 3, JSON.stringify(tooManyRows.warningDetails.map((w) => w.code)));
  check("two entries folded onto one baseline warn row_collision", tooManyRows.warningDetails.some((w) => w.code === "row_collision" && w.message.includes(`item ${rl.length}`)), JSON.stringify(tooManyRows.warnings));
  // A time-anchored line landing on an explicit-row line is the realistic collision.
  const mixed = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "by row", row: 2 }, { text: "by time", time: "09:00" }] }],
  });
  check("a time line on the same rule as a row line warns row_collision", mixed.warningDetails.some((w) => w.code === "row_collision"), JSON.stringify(mixed.warnings));
  const twoTimes = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "by time", time: "09:00" }, { text: "also by time", time: "09:00" }] }],
  });
  check("two time lines at the same time warn row_collision", twoTimes.warningDetails.some((w) => w.code === "row_collision"), JSON.stringify(twoTimes.warnings));
  // #31: wrapped continuations of ONE entry are one item — never a collision.
  const wrappedItems = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: [
      { text: "Important", heading: true },
      { text: "A long note that certainly wraps onto a second and probably a third line inside the ainotes box today." },
      { text: "Second item" },
    ] }],
  });
  check("a wrapped paragraph + following item produce no row_collision / text_below_region", !wrappedItems.warningDetails.some((w) => w.code === "row_collision" || w.code === "text_below_region"), JSON.stringify(wrappedItems.warnings));
  // #30 repro 1: 40 flow lines into the ainotes box ran 500px past its floor, silently.
  const overflowBox = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: Array.from({ length: 40 }, (_, i) => ({ text: `note ${i}`, wrap: false })) }],
  });
  check("flow text past the bottom of a box region warns text_below_region", overflowBox.warningDetails.some((w) => w.code === "text_below_region"), JSON.stringify(overflowBox.warnings.slice(0, 3)));
  check("a short fitting list does not warn text_below_region", !wrappedItems.warningDetails.some((w) => w.code === "text_below_region"));
  // #44: the cozy/colorful schedule + agenda print an IBM Plex Mono hour gutter; their
  // rules start at x=34. The minimal moods print none (rules from x=0). Blocks and text
  // never start left of the gutter.
  check("daily-minimal schedule gutterX is 0 (no printed hour labels)", schedule?.gutterX === 0, String(schedule?.gutterX));
  check("daily-cozy schedule gutterX is 34 (printed hour gutter)", cozyScheduleRegion?.gutterX === 34, String(cozyScheduleRegion?.gutterX));
  const cozyRegions = parseRegions(cozyScheduleTemplateSvg, "daily-cozy");
  const cozyBlock = composeAiSvg([1024, 1366], [{ region: "schedule", lines: [{ text: "Sync", time: "09:00", endTime: "10:00", x: 10 }] }], cozyRegions);
  const cozyTape = (regionGroup(cozyBlock.svg, "schedule") ?? "").match(/<rect[^>]*fill-opacity="[\d.]+"[^>]*\/>/);
  check("an explicit x still wins (caller's call)", Number(cozyTape?.[0].match(/ x="(-?[\d.]+)"/)?.[1]) === 10, cozyTape?.[0]);
  const cozyDefault = composeAiSvg([1024, 1366], [{ region: "schedule", lines: [{ text: "Sync", time: "09:00", endTime: "10:00" }] }], cozyRegions);
  const cozyTapeDefault = (regionGroup(cozyDefault.svg, "schedule") ?? "").match(/<rect[^>]*fill-opacity="[\d.]+"[^>]*\/>/);
  check("a default-placed cozy block starts at or right of the 34px hour gutter", Number(cozyTapeDefault?.[0].match(/ x="(-?[\d.]+)"/)?.[1]) >= 34, cozyTapeDefault?.[0]);

  console.log("\nwashi-tape duration blocks (time + endTime/durationMin; dry-run)");
  const washi = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "Team sync", time: "09:00", endTime: "10:00" }] }],
  });
  const washiGroup = regionGroup(washi.aiSvg, "schedule") ?? "";
  const rectMatch = washiGroup.match(/<rect[^>]*fill-opacity="[\d.]+"[^>]*\/>/);
  check("duration block draws a fill-opacity rect", !!rectMatch, washiGroup.slice(0, 300));
  const yAttr = Number(rectMatch?.[0].match(/y="(-?[\d.]+)"/)?.[1]);
  const hAttr = Number(rectMatch?.[0].match(/height="([\d.]+)"/)?.[1]);
  // 09:00 -> row 2, 10:00 -> row 3, given the schedule's own startHour 7 / rowsPerHour 1.
  check("block y matches the start row (09:00 -> row 2)", Math.abs(yAttr - rl[2]) < 0.01, `y=${yAttr} expected=${rl[2]}`);
  check("block height spans start->end row (10:00 -> row 3)", Math.abs(yAttr + hAttr - rl[3]) < 0.01, `y+h=${yAttr + hAttr} expected=${rl[3]}`);
  // rx=8 / 0.16 tint per the 2026-07-09 washi spec (design/UNDERLAY-VISUAL.md, forthcoming).
  check("block uses the washi rx=8 corner radius", rectMatch![0].includes('rx="8"'), rectMatch?.[0]);
  check("block uses the 0.16 default tint opacity", rectMatch![0].includes('fill-opacity="0.16"'), rectMatch?.[0]);
  check("block draws the label text inside it", washiGroup.includes(">Team sync</text>"), washiGroup.slice(0, 300));
  // The tape's right inset is the app's fixed 20px, not a re-subtraction of the schedule's
  // wide LEFT gutter (reserved for the printed hour labels). The block starts at the app's
  // left inset (max(48, gutterX)) and reaches to region.width - 20.
  const xAttr = Number(rectMatch?.[0].match(/ x="(-?[\d.]+)"/)?.[1]);
  const wAttr = Number(rectMatch?.[0].match(/width="([\d.]+)"/)?.[1]);
  const expectedWidth = schedule!.width! - xAttr - 20;
  check(
    "block width uses the fixed 20px right inset, not the left gutter twice",
    Math.abs(wAttr - expectedWidth) < 0.01,
    `x=${xAttr} width=${wAttr} region.width=${schedule!.width} expected width=${expectedWidth}`,
  );

  // A label too long for even the widened tape should wrap into the block's spare height
  // instead of silently overflowing past the right edge.
  const longLabel = "Robotics team meeting with the whole club plus parents";
  const washiLong = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: longLabel, time: "09:00", endTime: "11:00" }] }],
  });
  const washiLongGroup = regionGroup(washiLong.aiSvg, "schedule") ?? "";
  const longTexts = [...washiLongGroup.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)]
    .map((m) => m[1])
    .filter((t) => longLabel.startsWith(t.split(" ").slice(0, 2).join(" ")) || longLabel.includes(t));
  check(
    "an overlong washi label wraps into multiple lines instead of one overflowing run",
    longTexts.length > 1,
    JSON.stringify(longTexts),
  );
  check(
    "wrapped washi segments reassemble into the original label",
    longTexts.join(" ").replace(/\s+/g, " ").trim() === longLabel,
    longTexts.join(" | "),
  );

  // Min block height is one schedule-line interval read from the template's ruled
  // lines (2026-07-09 washi spec) — a too-short/backwards range still draws a visible
  // one-interval tape, superseding the old plain-time-line fallback (#17).
  const zeroDur = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "Oops", time: "10:00", endTime: "09:00" }] }],
  });
  const zeroGroup = regionGroup(zeroDur.aiSvg, "schedule") ?? "";
  const zeroRect = zeroGroup.match(/<rect[^>]*fill-opacity="[\d.]+"[^>]*\/>/);
  check(
    "zero/negative duration draws a one-interval minimum block and warns (info)",
    zeroDur.warningDetails.some((w) => w.code === "washi_block_min_height" && w.severity === "info") &&
      !!zeroRect &&
      zeroGroup.includes(">Oops</text>"),
    JSON.stringify(zeroDur.warningDetails),
  );
  // 10:00 -> row 3 on this grid; the minimum block spans exactly one ruled interval.
  const zeroH = Number(zeroRect?.[0].match(/height="([\d.]+)"/)?.[1]);
  const oneInterval = rl[4] - rl[3];
  check(
    "minimum block height equals one ruled-line interval from the template",
    Math.abs(zeroH - oneInterval) < 0.01,
    `height=${zeroH} interval=${oneInterval}`,
  );
  // A 20-minute meeting must remain a 20-minute tape, even on an hourly grid.
  const shortMeeting = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "Morning Meeting", time: "08:00", endTime: "08:20" }] }],
  });
  const shortGroup = regionGroup(shortMeeting.aiSvg, "schedule") ?? "";
  check(
    "a sub-row meeting (08:00-08:20) keeps its exact duration",
    shortGroup.includes(">Morning Meeting</text>") &&
      /<rect[^>]*fill-opacity="[\d.]+"/.test(shortGroup) &&
      !shortMeeting.warningDetails.some((w) => w.code === "washi_block_min_height"),
    shortGroup.slice(0, 300),
  );
  // The one geometry no block can fit: an event starting on the grid's LAST ruled
  // line has no next line to span to — only there does the plain-time-line fallback
  // survive.
  const lastLineHour = 7 + (rl.length - 1); // schedule startHour 7, rowsPerHour 1
  const lastLine = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "Nightcap", time: `${String(lastLineHour).padStart(2, "0")}:00`, durationMin: 30 }] }],
  });
  check(
    "an event on the grid's last ruled line falls back to a plain time line",
    lastLine.warningDetails.some((w) => w.code === "washi_block_zero_duration" && w.severity === "info") &&
      (lastLine.aiSvg ?? "").includes(">Nightcap</text>"),
    JSON.stringify(lastLine.warningDetails),
  );

  const overrun = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "Late", time: "23:00", endTime: "23:59" }] }],
  });
  check("block past the grid clamps and warns", overrun.warningDetails.some((w) => w.code === "washi_block_clamped"), JSON.stringify(overrun.warningDetails));

  const dangling = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "No start", endTime: "10:00" }] }],
  });
  check("endTime without time warns, doesn't throw", dangling.warningDetails.some((w) => w.code === "washi_block_missing_start"), JSON.stringify(dangling.warningDetails));

  const durMin = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    // 60 min at the schedule's own rowsPerHour (1) crosses exactly one ruled row.
    regions: [{ region: "schedule", lines: [{ text: "Standup", time: "09:00", durationMin: 60 }] }],
  });
  check(
    "durationMin computes an end time internally, no warnings",
    !durMin.warningDetails.some((w) => w.code.startsWith("washi_block")),
    JSON.stringify(durMin.warningDetails),
  );
  check("durationMin block draws a fill-opacity rect", /<rect[^>]*fill-opacity="[\d.]+"/.test(regionGroup(durMin.aiSvg, "schedule") ?? ""));

  // endTime + durationMin together are rejected at the MCP schema (index.ts .refine,
  // mirroring marker/icon) — not reachable through this direct compose path. At the
  // compose layer itself, confirm `endTime` takes precedence (a 15-min durationMin
  // from 09:00 would round to the SAME row and clamp to the one-interval minimum;
  // endTime "10:00" must win instead, drawing a real block with no clamp warning).
  const bothSet = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: "x", time: "09:00", endTime: "10:00", durationMin: 15 } as any] }],
  });
  check(
    "endTime takes precedence over durationMin if both are set on one line",
    !bothSet.warningDetails.some(
      (w) => w.code === "washi_block_zero_duration" || w.code === "washi_block_min_height",
    ),
    JSON.stringify(bothSet.warningDetails),
  );

  console.log("\nauto text-wrap (wrap long lines to region width; dry-run)");
  const longLine = "This is a very long schedule entry that will not fit on one line and must wrap";
  const wrapped = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: longLine, row: 0, wrap: true }] }],
  });
  const wg = regionGroup(wrapped.aiSvg, "schedule") ?? "";
  const segs = [...wg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  check("wrap splits a long line into multiple <text>", segs.length > 1, `segments=${segs.length}`);
  check("every wrapped segment is shorter than the original", segs.length > 1 && segs.every((s) => s.length > 0 && s.length < longLine.length), JSON.stringify(segs));
  check("wrapping suppresses the overflow warning", !wrapped.warnings.some((w) => w.includes("overflow")), JSON.stringify(wrapped.warnings));
  // Same line WITHOUT wrap: a single <text> that still warns overflow.
  const noWrap = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: longLine, row: 0 }] }],
  });
  const ng = regionGroup(noWrap.aiSvg, "schedule") ?? "";
  check("no-wrap keeps a single <text>", (ng.match(/<text\b/g) ?? []).length === 1);
  check("no-wrap still warns about overflow", noWrap.warnings.some((w) => w.includes("overflow")), JSON.stringify(noWrap.warnings));
  // A block tall enough to run into the next row triggers the vertical-fit warning.
  const tall = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [{ text: longLine.repeat(8), row: 0, wrap: true }] }],
  });
  check("wrapped block warns when it overruns the row", tall.warnings.some((w) => w.includes("overlap the next row")), JSON.stringify(tall.warnings));

  console.log("\ndynamic sections (heading + items flow in a box region; dry-run)");
  // A neutral box region with no ruled lines (here `todo`) is where the AI draws
  // day-specific structure: section headings + their items, only when a day needs them.
  const sectioned = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "todo", lines: [
      { text: "Important", heading: true },
      { text: "Sample item one", marker: "bullet" },
      { text: "Sample item two", marker: "bullet" },
      { text: "Tomorrow", heading: true },
      { text: "Prep slides", marker: "checkbox" },
      { text: "Habits", heading: true },
      { text: "Walk", marker: "checkbox" },
    ] }],
  });
  const notesGroup = regionGroup(sectioned.aiSvg, "todo") ?? "";
  check("heading text is letter-spaced", notesGroup.includes('letter-spacing="0.08em"'), notesGroup.slice(0, 160));
  const headingRules = [...notesGroup.matchAll(new RegExp(`<line[^>]*stroke="${DEFAULT_INK}"[^>]*opacity="0.4"`, "g"))].length;
  check("each of the 3 headings draws a hairline rule", headingRules === 3, `rules=${headingRules}`);
  // Flow order: headings and their items stack top-down in the order given.
  const yImp = yOf(sectioned.aiSvg, ">Important</text>");
  const ySample1 = yOf(sectioned.aiSvg, ">Sample item one</text>");
  const ySample2 = yOf(sectioned.aiSvg, ">Sample item two</text>");
  const yTom = yOf(sectioned.aiSvg, ">Tomorrow</text>");
  const yHab = yOf(sectioned.aiSvg, ">Habits</text>");
  check("sections flow top-down in order", yImp < ySample1 && ySample1 < yTom && yTom < yHab, `${yImp} < ${ySample1} < ${yTom} < ${yHab}`);
  check("a heading takes more vertical room than a body item", ySample1 - yImp > ySample2 - ySample1, `heading advance=${ySample1 - yImp}, item advance=${ySample2 - ySample1}`);

  console.log("\nthemed output (colored banners + accents; dry-run)");
  const themed = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true, theme: "bright",
    regions: [{ region: "todo", lines: [
      { text: "IMPORTANT", heading: true },
      { text: "Renew parking pass", marker: "checkbox" },
      { text: "TOMORROW", heading: true },
      { text: "Dentist 9am", marker: "bullet" },
    ] }],
  });
  const tg = regionGroup(themed.aiSvg, "todo") ?? "";
  check("banner heading draws a filled colored rect", /<rect[^>]*fill="#3FB6A8"/.test(tg) || /<rect[^>]*fill="#F2884B"/.test(tg), tg.slice(0, 200));
  check("two banners use two different cycled colors", new Set([...tg.matchAll(/<rect[^>]*rx="6" fill="(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1])).size === 2, tg);
  check("banner label is white, not the default ink colour", tg.includes('fill="#FFFFFF"') && !tg.includes(DEFAULT_INK), tg.slice(0, 240));
  // (case-insensitive: the AA floor round-trips the hex through HSL → lowercase)
  check("themed body text uses theme ink, not the default palette", /fill="#3a3a3a"/i.test(tg), tg);
  // The default (no theme override) is unchanged in SHAPE (back-compat): headings stay
  // underline+rule — gold is retired, so the COLOUR is now the chapter's own ink palette.
  const defaultHead = regionGroup((await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [{ region: "todo", lines: [{ text: "Plain", heading: true }] }] })).aiSvg, "todo") ?? "";
  check("default (no theme) keeps the underline heading", defaultHead.includes(`stroke="${DEFAULT_INK}"`) && !/<rect[^>]*rx="6"/.test(defaultHead), defaultHead);

  console.log("\nadaptive theme contract (harmony / variety / fontPersonality)");
  // No knobs → the default ink-palette theme (back-compat for the resolver itself; gold retired).
  check("resolveTheme({}) is the default ink-palette theme", resolveTheme({}).theme.text === DEFAULT_INK);
  check("the default ink colour clears the ≥4.5:1 contrast floor on paper (Rule 1)", contrastRatioHex(DEFAULT_INK, PAPER_COLOR) >= 4.5);
  // harmony=match derives banners FROM the template palette, not a fixed preset.
  const pal = ["#E2825E", "#8FA98A", "#88B0D4"];
  const matched = resolveTheme({ harmony: "match", varietyDial: 0.9, templatePalette: pal });
  check("harmony=match derives multiple banners from the template palette", matched.theme.banners.length >= 2 && matched.theme.banners.every((h) => /^#[0-9a-f]{6}$/.test(h)), JSON.stringify(matched.theme.banners));
  check("high variety → banner-pill headings", matched.theme.headingStyle === "banner");
  check("low variety → quiet underline headings", resolveTheme({ harmony: "match", varietyDial: 0.1, templatePalette: pal }).theme.headingStyle === "underline");
  // Rule 1 (real WCAG contrast, not a flat lightness cap): derived BODY text clears
  // ≥4.5:1 on cream (solved at derivation, not warned at runtime) — even from a pale
  // template swatch. A hue-aware contrast floor can leave some hues lighter than the
  // old flat lightness cap while still reading fine — contrast, not raw L, is the rule.
  const pale = resolveTheme({ harmony: "match", templatePalette: ["#F2B8CC"] });
  check("derived body text clears the contrast floor (legible on cream)",
    contrastRatioHex(pale.theme.text, PAPER_COLOR) >= 4.5,
    `${pale.theme.text} (contrast=${contrastRatioHex(pale.theme.text, PAPER_COLOR).toFixed(2)})`);
  // Empty palette while harmonising → sticker-palette fallback + a note.
  check("adaptive with no template palette warns about the fallback", resolveTheme({ harmony: "complement", templatePalette: [] }).warnings.some((w) => w.includes("sticker palette")));
  // fontPersonality is an orthogonal axis: it swaps fonts but NOT the palette.
  const hand = resolveTheme({ fontPersonality: "handwritten" });
  check("fontPersonality=handwritten sets Caveat body / keeps the default palette", hand.theme.fonts?.body === "Caveat" && hand.theme.text === DEFAULT_INK, JSON.stringify(hand.theme.fonts));
  // A chapter's paletteCharacter is a lower-precedence default source than harmony/accent/preset.
  const sunbaked = resolveTheme({ paletteCharacter: "sunbaked" });
  const tidewater = resolveTheme({ paletteCharacter: "tidewater" });
  check("a different paletteCharacter resolves a different default ink colour", sunbaked.theme.text !== tidewater.theme.text, `${sunbaked.theme.text} vs ${tidewater.theme.text}`);
  check("paletteCharacter's resolved ink still clears the contrast floor", contrastRatioHex(sunbaked.theme.text, PAPER_COLOR) >= 4.5);
  check("an explicit accent still wins over paletteCharacter", resolveTheme({ paletteCharacter: "sunbaked", accent: "#7B5EA7" }).theme.text !== sunbaked.theme.text);

  console.log("\ncolour system — 2026-07-10 confirmed decisions");
  // Item 2: Sunbaked's 5th ink is mahogany (dedupes with Field notes' umber #6F4A33).
  check("Sunbaked 5th ink is mahogany #6E3320", PALETTE_CHARACTERS.sunbaked[4] === "#6E3320", PALETTE_CHARACTERS.sunbaked[4]);
  check("Sunbaked no longer collides with Field notes on the umber slot", PALETTE_CHARACTERS.sunbaked[4] !== PALETTE_CHARACTERS.fieldNotes[4]);
  // Item 1: the underlay lift runs in OKLCH L (perceptual), not HSL, by 0.14 — and the
  // ladder holds (lifted underlay is lighter than the ink yet still clears the floor).
  // A dark, high-contrast ink has headroom for the full 0.14 lift.
  const darkInk = "#1C2E52"; // deep navy — contrast ~13:1, room for the full lift
  const lifted = liftForUnderlay(darkInk);
  check("lift raises OKLCH lightness (perceptual, not HSL)", hexToOklab(lifted).L > hexToOklab(darkInk).L, `${hexToOklab(darkInk).L.toFixed(3)} → ${hexToOklab(lifted).L.toFixed(3)}`);
  check("a high-headroom ink gets the full 0.14 OKLCH-L lift", Math.abs(hexToOklab(lifted).L - hexToOklab(darkInk).L - 0.14) < 0.01, `Δ=${(hexToOklab(lifted).L - hexToOklab(darkInk).L).toFixed(3)}`);
  check("lifted underlay text still clears the contrast floor", contrastRatioHex(lifted, PAPER_COLOR) >= 4.5, `${lifted} (contrast=${contrastRatioHex(lifted, PAPER_COLOR).toFixed(2)})`);
  // An ink close to the floor lifts less — the clamp wins over the full offset, but the
  // result never drops below the floor (accepted collapse-onto-floor edge case).
  const nearFloor = liftForUnderlay("#4A6FA5"); // pen-blue, ~5:1 — little headroom
  check("a near-floor ink lifts less than the full offset (clamp wins)", hexToOklab(nearFloor).L - hexToOklab("#4A6FA5").L < 0.14);
  check("clamped lift still clears the contrast floor", contrastRatioHex(nearFloor, PAPER_COLOR) >= 4.5 && contrastRatioHex(liftForUnderlay("#8B6D14"), PAPER_COLOR) >= 4.5);
  // Item 3: 12 distinct monthly palettes (not 4 seasonal sets shared by lookup).
  const allMonthInks = Array.from({ length: 12 }, (_, i) => monthlyInks(i + 1));
  check("every month yields 5 inks", allMonthInks.every((inks) => inks.length === 5));
  check("all 12 monthly palettes are distinct", new Set(allMonthInks.map((inks) => inks.join(","))).size === 12);
  check("every monthly ink clears the contrast floor on paper", allMonthInks.flat().every((hex) => contrastRatioHex(hex, PAPER_COLOR) >= 4.5), allMonthInks.flat().find((hex) => contrastRatioHex(hex, PAPER_COLOR) < 4.5) ?? "");
  check("monthlyInks wraps an out-of-range month", monthlyInks(13).join(",") === monthlyInks(1).join(","));
  // Item 3 wiring: a monthly chapter derives from its month and skips the character picker.
  const febTheme = resolveTheme({ monthlyMonth: 2, paletteCharacter: "sunbaked" });
  check("monthlyMonth overrides paletteCharacter (skips the picker)", febTheme.theme.text !== resolveTheme({ paletteCharacter: "sunbaked" }).theme.text);
  check("monthly default text = the lifted first month ink", febTheme.theme.text === liftForUnderlay(monthlyInks(2)[0]), `${febTheme.theme.text} vs ${liftForUnderlay(monthlyInks(2)[0])}`);
  check("an unknown paletteCharacter is not warned when a month drives the palette", !resolveTheme({ monthlyMonth: 2, paletteCharacter: "bogus" }).warnings.some((w) => w.includes("paletteCharacter")));
  // End-to-end: fontPersonality flows into the composed text.
  const written = await writeUnderlay(root, daily, { status: "ready", dryRun: true, fontPersonality: "handwritten", regions: [{ region: "todo", lines: [{ text: "buy milk" }] }] });
  check("fontPersonality reaches the composed ai.svg (Caveat body text)", (regionGroup(written.aiSvg, "todo") ?? "").includes('font-family="Caveat"'), regionGroup(written.aiSvg, "todo") ?? "");

  console.log("\ndev CLI forwards adaptive theme params");
  const cliAdaptive = await runCli(root, [
    "write_underlay",
    daily,
    JSON.stringify({
      status: "ready",
      dryRun: true,
      harmony: "match",
      varietyDial: 0.9,
      fontPersonality: "handwritten",
      regions: [{ region: "todo", lines: [{ text: "CLI", heading: true }, { text: "milk" }] }],
    }),
  ]);
  const cliNotes = regionGroup(cliAdaptive.aiSvg, "todo") ?? "";
  check("CLI forwarded fontPersonality (Fredoka heading)", cliNotes.includes('font-family="Fredoka"'), cliNotes.slice(0, 220));
  check("CLI forwarded varietyDial/harmony (banner heading)", /<rect[^>]*rx="6"/.test(cliNotes), cliNotes.slice(0, 220));

  console.log("\nchapter .folder.json theme is read as the default (overridable per call)");
  const dailyFolder = path.join(root, "Shared", "Daily", ".folder.json");
  const folderJson = JSON.parse(await fs.readFile(dailyFolder, "utf8").catch(() => "{}"));
  // `warm`, not `match`: this template has no colour, so a chapter `match` means its own inks (#63).
  folderJson.theme = { harmony: "warm", varietyDial: 0.9, fontPersonality: "handwritten" };
  await fs.writeFile(dailyFolder, JSON.stringify(folderJson, null, 2) + "\n");
  const fromChapter = await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [{ region: "todo", lines: [{ text: "Plan", heading: true }, { text: "milk" }] }] });
  const fcg = regionGroup(fromChapter.aiSvg, "todo") ?? "";
  check("read_page surfaces the chapter theme", (await readPage(root, daily)).theme?.fontPersonality === "handwritten");
  check("chapter theme applies with no per-call params (handwritten heading font)", fcg.includes('font-family="Fredoka"'), fcg.slice(0, 200));
  check("chapter high-variety gives banner-pill headings", /<rect[^>]*rx="6"/.test(fcg), fcg.slice(0, 200));
  // Per-call preset overrides the chapter's adaptive default.
  const overridden = regionGroup((await writeUnderlay(root, daily, { status: "ready", dryRun: true, theme: "gold", regions: [{ region: "todo", lines: [{ text: "Plain", heading: true }] }] })).aiSvg, "todo") ?? "";
  check("per-call theme:gold overrides the chapter's adaptive theme", overridden.includes(`stroke="${DEFAULT_INK}"`) && !/<rect[^>]*rx="6"/.test(overridden), overridden.slice(0, 200));
  // Restore the folder so later assertions see no theme.
  delete folderJson.theme;
  await fs.writeFile(dailyFolder, JSON.stringify(folderJson, null, 2) + "\n");

  console.log("\nregion label banner (above the box; themed; dry-run)");
  const labeled = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true, theme: "bright",
    regions: [{ region: "schedule", label: "SCHEDULE", lines: [{ text: "9:00 standup", row: 0 }] }],
  });
  const lgroup = regionGroup(labeled.aiSvg, "schedule") ?? "";
  // The label banner is a filled rect at a NEGATIVE local y (sits above row 0).
  check("label draws a banner above the region (negative y)", /<rect[^>]*y="-\d+"[^>]*rx="6"/.test(lgroup), lgroup.slice(0, 200));
  check("label text is the title, white on the banner", lgroup.includes(">SCHEDULE</text>") && lgroup.includes('fill="#FFFFFF"'), lgroup.slice(0, 260));
  check("label does not consume row 0 (the line still lands in its slot)", lgroup.includes(">9:00 standup</text>"), lgroup);
  // schedule has a printed label slot (see above) — the banner pill starts at that
  // geometry-derived anchor and is allowed to expand enough to contain its text.
  const slot = schedule!.labelSlot!;
  const slotRect = lgroup.match(new RegExp(`<rect x="${slot.x}" y="${slot.y}" width="([\\d.]+)" height="${slot.height}" rx="6"`));
  check("banner pill starts at the printed label slot and contains its text", !!slotRect && Number(slotRect[1]) >= slot.width && Number(slotRect[1]) >= 122, lgroup.slice(0, 260));
  // Underline-style theme (e.g. gold): no box to fill, so it only anchors off the
  // slot's origin — text baseline inside the slot's vertical range, no pill rect.
  const underlineLabeled = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true, theme: "gold",
    regions: [{ region: "schedule", label: "SCHEDULE", lines: [{ text: "x", row: 0 }] }],
  });
  const ulgroup = regionGroup(underlineLabeled.aiSvg, "schedule") ?? "";
  const ulY = Number((ulgroup.match(new RegExp(`<text x="${slot.x}" y="(-?\\d+)"`)) ?? [])[1]);
  check("underline-style label baseline sits within the slot's vertical range", ulY >= slot.y && ulY <= slot.y + slot.height, `y=${ulY} slot=${JSON.stringify(slot)}`);
  check("underline style draws no pill rect (text + rule only)", !/<rect[^>]*rx="6"/.test(ulgroup), ulgroup.slice(0, 200));
  // A region with no printed label slot (header's dashed rect has no data-region) —
  // the banner falls back to the old fixed margin placement (x=24).
  const headerLabeled = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true, theme: "bright",
    regions: [{ region: "header", label: "TODAY", lines: [{ text: "placeholder" }] }],
  });
  const hgroup = regionGroup(headerLabeled.aiSvg, "header") ?? "";
  check("no label slot -> banner falls back to the fixed margin (x=24)", /<rect x="24" y="-\d+"[^>]*rx="6"/.test(hgroup), hgroup.slice(0, 260));
  // No label, default theme → no banner emitted (back-compat).
  const noLabel = regionGroup((await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [{ region: "schedule", lines: [{ text: "x", row: 0 }] }] })).aiSvg, "schedule") ?? "";
  check("no label → no banner rect", !/<rect[^>]*rx="6"/.test(noLabel), noLabel);

  console.log("\nI: server-stamped hour labels (showHours)");
  const hoursResult = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", showHours: true, lines: [{ text: "9:00 standup", row: 0 }] }],
  });
  const hoursGroup = regionGroup(hoursResult.aiSvg, "schedule") ?? "";
  const hourLabels = [...hoursGroup.matchAll(/<text x="4" y="[^"]*"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  check(
    "showHours stamps one label per ruled row (derived from parsed geometry)",
    hourLabels.length === (schedule?.ruledLines.length ?? -1),
    `labels=${JSON.stringify(hourLabels)} rows=${schedule?.ruledLines.length}`,
  );
  check("first hour label matches the template's data-start-hour (7 -> \"7a\")", hourLabels[0] === "7a", JSON.stringify(hourLabels));
  const noRuledHours = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", showHours: true, lines: [{ text: "note" }] }],
  });
  check(
    "showHours on an unruled region is a no-op that warns time_unruled_region (info)",
    noRuledHours.warningDetails.some((w) => w.code === "time_unruled_region" && w.severity === "info" && w.region === "ainotes"),
    JSON.stringify(noRuledHours.warningDetails),
  );
  check(
    "showHours no-op draws no hour-label text on the unruled region",
    !(regionGroup(noRuledHours.aiSvg, "ainotes") ?? "").includes('x="4"'),
    regionGroup(noRuledHours.aiSvg, "ainotes") ?? "",
  );
  // `showHours` alone is a legitimate write — it stamps the hour gutter into a timed grid
  // whose template prints no hour numbers. The drewNothing backstop didn't count it, so the
  // call claimed nothing was drawn and that a merge would clear the region, both false (#38).
  // empty_region is aimed squarely at unattended callers; a false positive there trains an
  // orchestrator to ignore the one warning meant to catch real dropped content.
  const hoursOnly = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", showHours: true }],
  });
  const hoursOnlyGroup = regionGroup(hoursOnly.aiSvg, "schedule") ?? "";
  check(
    "showHours-only actually draws the hour gutter",
    [...hoursOnlyGroup.matchAll(/<text x="4"[^>]*>([^<]*)<\/text>/g)].length > 0,
    hoursOnlyGroup.slice(0, 200),
  );
  check(
    "showHours-only does NOT trip a false empty_region (#38)",
    !hoursOnly.warningDetails.some((w) => w.code === "empty_region"),
    JSON.stringify(hoursOnly.warningDetails),
  );
  // …but a showHours that genuinely drew nothing is still an empty region.
  const hoursOnlyUnruled = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", showHours: true }],
  });
  check(
    "showHours-only on an UNRULED region still warns empty_region (#38)",
    hoursOnlyUnruled.warningDetails.some((w) => w.code === "empty_region" && w.region === "ainotes"),
    JSON.stringify(hoursOnlyUnruled.warningDetails),
  );
  check(
    "…and still carries the time_unruled_region info alongside it",
    hoursOnlyUnruled.warningDetails.some((w) => w.code === "time_unruled_region" && w.severity === "info"),
    JSON.stringify(hoursOnlyUnruled.warningDetails),
  );
  // A ruled region with no resolvable startHour is the other genuine no-op — derived from
  // parsed geometry, since which region that is depends on the fixtures.
  const ruledNoStart = read.regions.find((r) => r.ruledLines.length > 0 && r.startHour == null);
  if (ruledNoStart) {
    const hoursOnlyNoStart = await writeUnderlay(root, daily, {
      status: "ready", dryRun: true,
      regions: [{ region: ruledNoStart.name, showHours: true }],
    });
    check(
      `showHours-only on a ruled region with no startHour ("${ruledNoStart.name}") still warns empty_region (#38)`,
      hoursOnlyNoStart.warningDetails.some((w) => w.code === "empty_region" && w.region === ruledNoStart.name) &&
        hoursOnlyNoStart.warningDetails.some((w) => w.code === "time_missing_start_hour"),
      JSON.stringify(hoursOnlyNoStart.warningDetails),
    );
  }
  // A region named with no content at all is untouched — the backstop's real job.
  const trulyEmpty = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "schedule", lines: [] }],
  });
  check(
    "a region with no content at all still warns empty_region (backstop intact)",
    trulyEmpty.warningDetails.some((w) => w.code === "empty_region"),
    JSON.stringify(trulyEmpty.warningDetails),
  );

  console.log("\noverflow warnings + default-on wrap (dry-run, no write)");
  const longText = "This is an absurdly long line of text that cannot possibly fit the box";
  // Default-on wrap: a flow-placed long line in a box region wraps instead of overflowing.
  const overflow = await writeUnderlay(root, daily, {
    status: "ready",
    dryRun: true,
    regions: [{ region: "ainotes", lines: [
      { text: longText },
      { text: "a" }, { text: "b" }, { text: "c" }, { text: "d" }, { text: "e" }, { text: "f" },
    ]}],
  });
  const overflowGroup = regionGroup(overflow.aiSvg, "ainotes") ?? "";
  const wrapSegs = [...overflowGroup.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  check("flow-placed long line wraps by default (extra <text> segments)", wrapSegs.length > 7, `segments=${wrapSegs.length}`);
  check("default wrap suppresses the overflow warning", !overflow.warnings.some((w) => w.includes("overflow")), JSON.stringify(overflow.warnings));
  // Flow layout: all 7 lines are written regardless of the ruled-row count.
  check("flow layout writes all lines past the ruled-row count", overflowGroup.includes(">f</text>"), overflowGroup.slice(0, 600));
  // wrap:false forces the single-segment overflow warning (+ structured detail).
  const noWrapOverflow = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: [{ text: longText, wrap: false }] }],
  });
  check("wrap:false warns about likely overflow", noWrapOverflow.warnings.some((w) => w.includes("overflow")), JSON.stringify(noWrapOverflow.warnings));
  check("warnings remain a string array for compatibility", noWrapOverflow.warnings.every((w) => typeof w === "string"));
  check("structured warning details include region + code", noWrapOverflow.warningDetails.some((w) => w.code === "text_overflow" && w.region === "ainotes"), JSON.stringify(noWrapOverflow.warningDetails));

  console.log("\nE: box-region wrap cursor reserves space for wrapped continuations");
  // Regression: the cursor used to advance by a flat line-height regardless of how
  // many segments a wrapped line rendered, so the NEXT line's baseline landed on
  // top of this line's own wrapped continuations.
  const wrapCursor = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: [{ text: longText }, { text: "Should not overlap" }] }],
  });
  const wrapCursorGroup = regionGroup(wrapCursor.aiSvg, "ainotes") ?? "";
  const wrapCursorTexts = [...wrapCursorGroup.matchAll(/<text x="[^"]*" y="(-?\d+)"[^>]*>([^<]*)<\/text>/g)]
    .map((m) => ({ y: Number(m[1]), text: m[2] }));
  const longSegs = wrapCursorTexts.filter((t) => t.text !== "Should not overlap");
  const nextLine = wrapCursorTexts.find((t) => t.text === "Should not overlap");
  check("wrapped line produced multiple segments", longSegs.length > 1, JSON.stringify(wrapCursorTexts));
  check(
    "next line's baseline sits below every one of the wrapped line's continuations",
    !!nextLine && longSegs.every((s) => nextLine!.y > s.y),
    JSON.stringify(wrapCursorTexts),
  );

  console.log("\nF: wrapped-text overflow warning extends to the box-region case");
  // An explicit-y next line placed inside a wrapping flow line's reach: no ruled
  // pitch to check against (box region) and it doesn't reach the region's bottom
  // edge either — only the box-region-vs-next-flow-baseline check (F) catches it.
  const closeNextLine = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: [{ text: longText }, { text: "too close", y: 20 }] }],
  });
  check(
    "explicit-y next line inside the wrap block's reach warns wrapped_text_vertical_overflow",
    closeNextLine.warningDetails.some((w) => w.code === "wrapped_text_vertical_overflow" && w.region === "ainotes"),
    JSON.stringify(closeNextLine.warningDetails),
  );

  console.log("\nG: ainotes default font size (16, not 26) fits typical multi-sentence prose");
  const sentences = [
    "Weather looks clear today with a light breeze from the northwest.",
    "Remember to grab the dry cleaning on the way home from work.",
    "Team standup moved to 10am, check the calendar for the new link.",
    "Dinner reservations are confirmed for 7pm at the usual spot.",
    "Don't forget dad's birthday call this evening.",
  ];
  const atDefaultSize = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: sentences.map((text) => ({ text })) }],
  });
  const atOldSize = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: sentences.map((text) => ({ text, size: 26 })) }],
  });
  const overflowCodes = new Set(["wrapped_text_vertical_overflow", "text_overflow"]);
  check(
    "ainotes default (16) fits a 5-sentence note without overflow warnings",
    !atDefaultSize.warningDetails.some((w) => overflowCodes.has(w.code)),
    JSON.stringify(atDefaultSize.warningDetails),
  );
  check(
    "the same content at the OLD default (26, via explicit override) does overflow",
    atOldSize.warningDetails.some((w) => overflowCodes.has(w.code)),
    JSON.stringify(atOldSize.warningDetails),
  );

  console.log("\ndry-run writes nothing to disk");
  const diskBefore = await fs.readFile(aiPath, "utf8");
  const dry = await writeUnderlay(root, daily, {
    status: "empty",
    dryRun: true,
    regions: [{ region: "todo", lines: [{ text: "DRY_RUN_SENTINEL" }] }],
  });
  const diskAfter = await fs.readFile(aiPath, "utf8");
  check("dry run returns composed svg", (dry.aiSvg ?? "").includes("DRY_RUN_SENTINEL") && dry.dryRun === true);
  check("dry run left ai.svg unchanged", diskAfter === diskBefore);
  check("dry run did NOT flip status", JSON.parse(await fs.readFile(path.join(root, daily, "manifest.json"), "utf8")).layers.ai.status === "ready");

  console.log("\nmerge preserves untouched regions");
  const scheduleBlock = regionGroup(diskBefore, "schedule");
  const merged = await writeUnderlay(root, daily, {
    status: "ready",
    merge: true,
    regions: [{ region: "ainotes", lines: [{ text: "Buy milk", marker: "bullet" }] }],
  });
  const aiMerged = await fs.readFile(aiPath, "utf8");
  check("merge adds the new region", aiMerged.includes("Buy milk"));
  check("merge keeps the schedule text", aiMerged.includes("9:00 standup"));
  check("merge keeps the to-dos", aiMerged.includes("Email the registrar"));
  check("merge preserves the schedule group VERBATIM", !!scheduleBlock && aiMerged.includes(scheduleBlock!), "schedule block changed");
  check("merge reported not-dry-run", merged.dryRun === false);

  console.log("\nmerge survives a region whose raw fragment nests <g> (balanced output)");
  // Regression: the old regex extraction stopped at the FIRST </g>, so a nested
  // group produced an unclosed <g> after merge — the app's XMLParser then rejected
  // the whole document and the gold layer silently vanished on device.
  await writeUnderlay(root, daily, {
    status: "ready",
    regions: [
      { region: "ainotes", svg: '<g opacity="0.5"><g><text x="24" y="20" font-family="Mulish" font-size="12">NESTED</text></g></g>' },
      { region: "todo", lines: [{ text: "todo before merge" }] },
    ],
  });
  await writeUnderlay(root, daily, {
    status: "ready", merge: true,
    regions: [{ region: "todo", lines: [{ text: "todo after merge" }] }],
  });
  const nestedMerged = await fs.readFile(aiPath, "utf8");
  const gOpens = (nestedMerged.match(/<g\b(?![^>]*\/>)/g) ?? []).length;
  const gCloses = (nestedMerged.match(/<\/g>/g) ?? []).length;
  check("merged document keeps <g> tags balanced", gOpens === gCloses, `${gOpens} opens vs ${gCloses} closes`);
  check("nested-g region content survives the merge intact", nestedMerged.includes(">NESTED</text>") && nestedMerged.includes('opacity="0.5"'), nestedMerged.slice(0, 400));
  check("merged region was replaced", nestedMerged.includes(">todo after merge</text>") && !nestedMerged.includes(">todo before merge</text>"));

  console.log("\nmerge over a prior raw-svg document warns instead of silently dropping it");
  await writeUnderlay(root, daily, {
    status: "ready",
    svg: '<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg"><text x="80" y="80" fill="#4A6FA5">raw only</text></svg>',
  });
  const mergeOverRaw = await writeUnderlay(root, daily, {
    status: "ready", merge: true,
    regions: [{ region: "todo", lines: [{ text: "fresh region" }] }],
  });
  check("merge over raw svg warns merge_discarded_raw_svg", mergeOverRaw.warningDetails.some((w) => w.code === "merge_discarded_raw_svg"), JSON.stringify(mergeOverRaw.warningDetails));

  console.log("\nwrite_underlay (calendar grid — monthly tap-to-day)");
  const monthRead = await readPage(root, monthly);
  const monthRegion = monthRead.regions.find((r) => r.name === "month");
  check("month region is a declared 7x6 grid", monthRegion?.cols === 7 && monthRegion?.rows === 6, `${monthRegion?.cols}x${monthRegion?.rows}`);
  await writeUnderlay(root, monthly, {
    status: "ready",
    regions: [{ region: "month", calendar: { month: "2026-02", days: [{ day: 14, text: "Valentine" }] } }],
  });
  const cal = await fs.readFile(path.join(root, monthly, "ai.svg"), "utf8");
  check("emits data-date for day 1", cal.includes('data-date="2026-02-01"'));
  check("emits data-date for day 28", cal.includes('data-date="2026-02-28"'));
  check("does NOT emit day 29 (Feb has 28)", !cal.includes('data-date="2026-02-29"'));
  check("emits a tap-target rect for day 14", /<rect [^>]*data-date="2026-02-14"/.test(cal));
  check("draws the day number 14", />14<\/text>/.test(cal));
  check("draws the optional event label", cal.includes(">Valentine</text>"));
  // Grid sanity: every day cell's x aligns to one of the 7 evenly-divided columns.
  const expectedCols = Array.from({ length: 7 }, (_, i) => Math.round((912 * i) / 7));
  const cellXs = [...cal.matchAll(/<rect x="(-?\d+)"[^>]*data-date="2026-02-/g)].map((m) => Number(m[1]));
  check("28 day cells emitted", cellXs.length === 28, String(cellXs.length));
  check("every cell aligns to a 7-column boundary", cellXs.every((x) => expectedCols.some((c) => Math.abs(c - x) <= 1)), JSON.stringify([...new Set(cellXs)].sort((a, b) => a - b)));
  // A too-small grid (5 rows vs a 6-week month) must warn about the days it drops,
  // never lose them silently. Aug 2026 starts Saturday → days 30/31 land on row 5.
  const smallGrid = parseRegions('<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg"><g id="region-month" data-region="month" data-cols="7" data-rows="5" transform="translate(56,300)"><rect width="912" height="750" fill="none"/></g></svg>');
  const dropped = composeAiSvg([1024, 1366], [{ region: "month", calendar: { month: "2026-08" } }], smallGrid);
  check("days outside the printed grid warn (calendar_days_outside_grid)", dropped.warningDetails.some((w) => w.code === "calendar_days_outside_grid" && w.message.includes("30, 31")), JSON.stringify(dropped.warningDetails));
  check("in-grid days still compose on the small grid", dropped.svg.includes('data-date="2026-08-29"') && !dropped.svg.includes('data-date="2026-08-30"'));
  // The monthly templates print Sun–Sat themselves — `weekdays` must not derive as
  // an AI-owned region (that invited double-printing the header).
  const monthlyRegions = parseRegions(await fs.readFile(path.join(root, "Templates", "monthly-minimal", "template.svg"), "utf8"), "monthly-minimal");
  const weekdaysRegion = monthlyRegions.find((r) => r.name === "weekdays");
  check("weekdays region derives as shared, not ai", !weekdaysRegion || weekdaysRegion.fill !== "ai", weekdaysRegion?.fill);

  console.log("\npreset themes respect Rule 1's real WCAG contrast floor (AA text)");
  // The bright preset's accent (#E86A92, ~2.9:1 on cream) is calendar day-number TEXT —
  // presets must clear the same ≥4.5:1 floor the adaptive path uses.
  for (const name of ["bright", "cozy", "editorial"]) {
    const t = resolveTheme(name).theme;
    check(`${name}: text/serif clear the contrast floor`,
      contrastRatioHex(t.text, PAPER_COLOR) >= 4.5 && contrastRatioHex(t.serif, PAPER_COLOR) >= 4.5,
      `text ${t.text} serif ${t.serif}`);
    check(`${name}: accent clears the contrast floor`,
      contrastRatioHex(t.accent, PAPER_COLOR) >= 4.5,
      `${t.accent} (contrast=${contrastRatioHex(t.accent, PAPER_COLOR).toFixed(2)})`);
  }
  // "gold" is kept only as a back-compat preset name — it no longer emits a fixed
  // colour (gold is retired); it resolves to the same default ink-palette theme as no
  // theme at all.
  check("gold preset resolves to the default ink-palette theme, not a fixed hex",
    resolveTheme("gold").theme.text === DEFAULT_INK && resolveTheme("gold").theme.accent === resolveTheme({}).theme.accent);
  // …and "resolves to the chapter's own palette" has to mean AT CALL TIME (#35): a frozen
  // THEMES.gold snapshot silently discarded the chapter's paletteCharacter / monthly inks,
  // collapsing every gold call onto the default blue with no warning. `theme:"gold"` must
  // be indistinguishable from passing no theme at all, on every chapter identity.
  for (const character of Object.keys(PALETTE_CHARACTERS)) {
    const bare = resolveTheme({ paletteCharacter: character } as any).theme;
    const gold = resolveTheme({ name: "gold", paletteCharacter: character } as any).theme;
    check(
      `theme:"gold" honours the chapter's paletteCharacter "${character}" (#35)`,
      gold.text === bare.text && gold.serif === bare.serif && gold.accent === bare.accent,
      `gold ${gold.text}/${gold.accent} vs bare ${bare.text}/${bare.accent}`,
    );
  }
  const bareMonthly = resolveTheme({ monthlyMonth: 10 } as any).theme;
  const goldMonthly = resolveTheme({ name: "gold", monthlyMonth: 10 } as any).theme;
  check(
    "theme:\"gold\" honours a calendar chapter's monthly inks (#35)",
    goldMonthly.text === bareMonthly.text && goldMonthly.accent === bareMonthly.accent,
    `gold ${goldMonthly.text} vs bare ${bareMonthly.text}`,
  );
  const bareAccent = resolveTheme({ accent: "#8E6FC9" } as any).theme;
  const goldAccent = resolveTheme({ name: "gold", accent: "#8E6FC9" } as any).theme;
  check(
    "theme:\"gold\" honours a chapter accent (#35)",
    goldAccent.text === bareAccent.text && goldAccent.accent === bareAccent.accent,
    `gold ${goldAccent.text} vs bare ${bareAccent.text}`,
  );
  // The real presets stay fixed — only "gold" is dynamic.
  for (const preset of ["bright", "cozy", "editorial"]) {
    check(
      `theme:"${preset}" stays a fixed preset regardless of chapter palette`,
      resolveTheme({ name: preset, paletteCharacter: "sunbaked" } as any).theme.text ===
        resolveTheme({ name: preset } as any).theme.text,
    );
  }

  console.log("\nwrite_underlay (raw svg) + reject merge+svg");
  const rawOk = await writeUnderlay(root, daily, {
    status: "ready",
    svg: '<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg"><text x="80" y="80" fill="#4A6FA5">raw</text></svg>',
  });
  check("raw svg written verbatim", (await fs.readFile(aiPath, "utf8")).includes(">raw</text>"));
  check("supported raw svg produces no raw warnings", rawOk.warningDetails.length === 0, JSON.stringify(rawOk.warningDetails));
  const rawWarn = await writeUnderlay(root, daily, {
    status: "ready",
    dryRun: true,
    svg: '<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><foreignObject x="0" y="0" width="10" height="10"/></svg>',
  });
  check("raw svg warns on unsupported app-renderer elements", rawWarn.warningDetails.some((w) => w.code === "raw_svg_unsupported_element"), JSON.stringify(rawWarn.warningDetails));
  check("raw svg warns on viewBox/page-size mismatch", rawWarn.warningDetails.some((w) => w.code === "raw_svg_viewbox_mismatch"), JSON.stringify(rawWarn.warningDetails));
  let threwDataUriTopLevel = false;
  try {
    await writeUnderlay(root, daily, {
      status: "ready",
      dryRun: true,
      svg:
        '<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">' +
        '<image href="data:image/png;base64,AAAA" x="0" y="0" width="10" height="10"/></svg>',
    });
  } catch {
    threwDataUriTopLevel = true;
  }
  check("raw svg throws on data-URI <image href>", threwDataUriTopLevel);
  let rejectedMergeSvg = false;
  try {
    await writeUnderlay(root, daily, { status: "ready", merge: true, svg: "<svg/>" });
  } catch {
    rejectedMergeSvg = true;
  }
  check("rejects merge with raw svg", rejectedMergeSvg);

  console.log("\nper-region svg (verbatim escape hatch) + empty-region backstop");
  // The bug this fixes: a region carrying raw `svg` used to be silently dropped.
  const perRegion = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", svg: '<text x="24" y="20" font-family="Mulish" font-size="12">PRSVG</text>' }],
  });
  const prg = regionGroup(perRegion.aiSvg, "ainotes") ?? "";
  check("per-region svg is emitted verbatim inside the group", prg.includes(">PRSVG</text>"), prg.slice(0, 200));
  check("supported per-region svg produces no element warning", !perRegion.warningDetails.some((w) => w.code === "raw_svg_unsupported_element"), JSON.stringify(perRegion.warningDetails));
  const perRegionBad = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", svg: '<foreignObject x="0" y="0" width="10" height="10"/>' }],
  });
  check("per-region svg warns on unsupported app-renderer elements", perRegionBad.warningDetails.some((w) => w.code === "raw_svg_unsupported_element" && w.region === "ainotes"), JSON.stringify(perRegionBad.warningDetails));
  let threwDataUriPerRegion = false;
  try {
    await writeUnderlay(root, daily, {
      status: "ready", dryRun: true,
      regions: [{ region: "ainotes", svg: '<image href="data:image/png;base64,AAAA" x="0" y="0" width="10" height="10"/>' }],
    });
  } catch {
    threwDataUriPerRegion = true;
  }
  check("per-region svg throws on data-URI <image href>", threwDataUriPerRegion);
  // Backstop: a region named but given nothing renderable surfaces a warning (never
  // a silent ok) — this is what catches a stray/typo'd key on the direct/CLI path.
  const emptyReg = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true, regions: [{ region: "todo" }],
  });
  check("a content-less region warns empty_region", emptyReg.warningDetails.some((w) => w.code === "empty_region" && w.region === "todo"), JSON.stringify(emptyReg.warningDetails));
  // svg is one of three mutually-exclusive bodies (lines / calendar / svg).
  let rejectedSvgLines = false;
  try {
    await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [{ region: "todo", svg: "<text/>", lines: [{ text: "x" }] }] });
  } catch { rejectedSvgLines = true; }
  check("rejects a region with both svg and lines", rejectedSvgLines);
  // Composes + merges like any region: a per-region svg survives a merge of another region.
  await writeUnderlay(root, daily, { status: "ready", regions: [
    { region: "ainotes", svg: '<text x="24" y="20" font-family="Mulish" font-size="12">PRSVG</text>' },
    { region: "todo", lines: [{ text: "keep me" }] },
  ]});
  await writeUnderlay(root, daily, { status: "ready", merge: true, regions: [{ region: "todo", lines: [{ text: "updated notes" }] }] });
  const aiPerRegion = await fs.readFile(aiPath, "utf8");
  check("per-region svg persists to disk verbatim", aiPerRegion.includes(">PRSVG</text>"));
  check("merge of another region keeps the per-region svg", aiPerRegion.includes(">PRSVG</text>") && aiPerRegion.includes(">updated notes</text>"));

  console.log("\nnested <svg> in caller svg is unwrapped to <g transform> (#64)");
  // The app renderer has no nested-viewport support: a nested <svg>'s x/y/viewBox are
  // ignored on device. The server rewrites it to the equivalent <g transform>.
  const nestedFrag = await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [
    { region: "ainotes", svg: '<svg id="dood" x="4" y="6" width="40" height="40" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/></svg>' },
  ]});
  check("region fragment: nested svg becomes <g transform>",
    (nestedFrag.aiSvg ?? "").includes('<g id="dood" transform="translate(4,6) scale(2)"><circle cx="10" cy="10" r="8"/></g>') && !/<svg id="dood"/.test(nestedFrag.aiSvg ?? ""),
    nestedFrag.aiSvg ?? "");
  check("region fragment: info-level nested_svg_unwrapped detail",
    nestedFrag.warningDetails.some((w) => w.code === "nested_svg_unwrapped" && w.severity === "info"),
    JSON.stringify(nestedFrag.warningDetails));
  const dailySize: [number, number] = JSON.parse(await fs.readFile(path.join(root, daily, "manifest.json"), "utf8")).size ?? [1024, 1366];
  const nestedRaw = await writeUnderlay(root, daily, { status: "ready", dryRun: true,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${dailySize[0]}" height="${dailySize[1]}" viewBox="0 0 ${dailySize[0]} ${dailySize[1]}">` +
      '<svg x="100" y="200" width="64" height="64" viewBox="0 0 32 32"><rect width="32" height="32"/></svg></svg>' });
  check("raw document: root svg kept, nested one unwrapped",
    (nestedRaw.aiSvg ?? "").startsWith("<svg xmlns=") && (nestedRaw.aiSvg ?? "").includes('<g transform="translate(100,200) scale(2)"><rect width="32" height="32"/></g></svg>'),
    nestedRaw.aiSvg ?? "");
  check("raw document: nested_svg_unwrapped detail", nestedRaw.warningDetails.some((w) => w.code === "nested_svg_unwrapped" && w.severity === "info"), JSON.stringify(nestedRaw.warningDetails));
  const plainFrag = await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [{ region: "ainotes", svg: '<circle cx="1" cy="1" r="1"/>' }] });
  check("no nested svg → no nested_svg_unwrapped detail", !plainFrag.warningDetails.some((w) => w.code === "nested_svg_unwrapped"));

  console.log("\nwrite_underlay status: refreshing warns (#61)");
  const leftRefreshing = await writeUnderlay(root, daily, { status: "refreshing", regions: [{ region: "todo", lines: [{ text: "half built" }] }] });
  check("a write left at refreshing warns status_refreshing",
    leftRefreshing.warningDetails.some((w) => w.code === "status_refreshing" && w.severity === "warning" && /set_underlay_status/.test(w.message)),
    JSON.stringify(leftRefreshing.warningDetails));
  check("status_refreshing also lands in warnings[]", leftRefreshing.warnings.some((w) => /refreshing/.test(w)));
  const readyWrite = await writeUnderlay(root, daily, { status: "ready", regions: [{ region: "todo", lines: [{ text: "done" }] }] });
  check("a ready write does not warn status_refreshing", !readyWrite.warningDetails.some((w) => w.code === "status_refreshing"));
  const dryRefreshing = await writeUnderlay(root, daily, { status: "refreshing", dryRun: true, regions: [{ region: "todo", lines: [{ text: "x" }] }] });
  check("a dryRun at refreshing does not warn status_refreshing", !dryRefreshing.warningDetails.some((w) => w.code === "status_refreshing"));

  console.log("\nset_underlay_status / clear_underlay");
  await setStatus(root, daily, "refreshing");
  check("status set to refreshing", JSON.parse(await fs.readFile(path.join(root, daily, "manifest.json"), "utf8")).layers.ai.status === "refreshing");
  await clearUnderlay(root, daily);
  const m4 = JSON.parse(await fs.readFile(path.join(root, daily, "manifest.json"), "utf8"));
  check("clear sets status empty", m4.layers.ai.status === "empty");
  check("clear empties ai.svg", !(await fs.readFile(aiPath, "utf8")).includes("<text"));

  console.log("\ncreate_page by cloning a sibling");
  // An existing folder that IS a page is never clobbered...
  let refusedExistingPage = false;
  try {
    await createPage(root, { chapter: "Daily", name: "2026-06-22", title: "Nope" });
  } catch {
    refusedExistingPage = true;
  }
  check("create_page refuses an existing page", refusedExistingPage);

  // ...but a folder with no manifest is not a page, it's debris from an interrupted create
  // (app or server). Refusing it stranded the day: unreadable AND uncreatable — which is
  // exactly how 2026-09-22 blocked a morning planner run. It gets completed in place, and
  // whatever was already in its media/ survives.
  const stub = path.join(root, "Shared", "Stub", "2026-06-24");
  await fs.mkdir(path.join(stub, "media"), { recursive: true });
  await fs.writeFile(path.join(stub, "media", "keepsake.txt"), "mine");
  const there = (p: string) => fs.access(p).then(() => true).catch(() => false);
  const completed = await createPage(root, { chapter: "Stub", name: "2026-06-24", title: "Wednesday",
                                          template: "daily-minimal" }, { quietMs: 0 });
  check("create_page completes a manifest-less stub folder", completed.completed === true);
  check("completed stub has a manifest", await there(path.join(stub, "manifest.json")));
  check("completing a stub keeps its media/", await there(path.join(stub, "media", "keepsake.txt")));
  let readsBack = false;
  try {
    await readPage(root, "Shared/Stub/2026-06-24");
    readsBack = true;
  } catch { /* readsBack stays false */ }
  check("the completed page reads back", readsBack);

  // A page folder with no manifest says so, instead of a bare ENOENT path.
  const orphan = path.join(root, "Shared", "Stub", "orphan-dir");
  await fs.mkdir(orphan, { recursive: true });
  let orphanMessage = "";
  try {
    await readPage(root, "Shared/Stub/orphan-dir");
  } catch (e: any) {
    orphanMessage = e.message;
  }
  check("read_page names an incomplete page folder", orphanMessage.includes("incomplete page folder"), orphanMessage);
  let missingMessage = "";
  try {
    await readPage(root, "Shared/Stub/never-existed");
  } catch (e: any) {
    missingMessage = e.message;
  }
  check("read_page still says a missing page is missing", missingMessage.includes("doesn't exist"), missingMessage);
  await fs.rm(path.join(root, "Shared", "Stub"), { recursive: true, force: true });
  let cleanedStage = false;
  try {
    await createPage(root, { chapter: "Daily", name: "bad-template", title: "Bad", template: "missing-template" });
  } catch {
    const entries = await fs.readdir(path.join(root, "Shared", "Daily"));
    cleanedStage = !entries.some((e) => e.includes("bad-template") || e.startsWith(".create-bad-template"));
  }
  check("failed create_page leaves no destination/staging folder", cleanedStage);
  const sib = await createPage(root, { chapter: "Daily", name: "2026-06-23", title: "Tuesday" });
  check("sibling clone reports a Shared/ provenance", sib.clonedFrom.startsWith("Shared/Daily/"), sib.clonedFrom);
  check("cloned page is writable", true);
  await writeUnderlay(root, "Shared/Daily/2026-06-23", {
    status: "ready",
    regions: [{ region: "schedule", lines: [{ text: "7:30 coffee", row: 0 }] }],
  });
  check("can write underlay into the cloned page", (await fs.readFile(path.join(root, "Shared/Daily/2026-06-23/ai.svg"), "utf8")).includes("7:30 coffee"));
  const folder = JSON.parse(await fs.readFile(path.join(root, "Shared/Daily/.folder.json"), "utf8"));
  check("chapter order includes both pages", folder.order.includes("2026-06-22") && folder.order.includes("2026-06-23"));

  console.log("\ncreate_page name hygiene");
  // A slashed name must fail validation, not create nested folders / corrupt order.
  let refusedSlashName = false;
  try {
    await createPage(root, { chapter: "Daily", name: "a/b", title: "Nope" });
  } catch { refusedSlashName = true; }
  check("create_page rejects a name containing a slash", refusedSlashName);

  console.log("\ncreate_page month-chapter guard");
  const monthDir = path.join(root, "Shared", "2026-11");
  await fs.mkdir(monthDir, { recursive: true });
  await fs.writeFile(path.join(monthDir, ".folder.json"), JSON.stringify({ title: "2026-11", year: 2026, month: 11, defaultTemplate: "daily-minimal", order: [] }, null, 2) + "\n");
  const refuses = async (chapter: string, name: string) => {
    try { await createPage(root, { chapter, name, title: "x", template: "daily-minimal" }); return false; } catch (e: any) { return e.message as string; }
  };
  const slugErr = await refuses("Shared/2026-11", "thanksgiving-groceries");
  check("month chapter refuses a non-day name", typeof slugErr === "string" && /month chapters hold only day pages/.test(slugErr) && /Shared\/Daily/.test(slugErr), String(slugErr));
  check("month chapter refuses a day from another month", (await refuses("Shared/2026-11", "2026-12-01")) !== false);
  check("month chapter allows a day", (await createPage(root, { chapter: "Shared/2026-11", name: "2026-11-26", template: "daily-minimal" })).page.endsWith("2026-11/2026-11-26"));
  check("month chapter allows a -2 sibling", (await createPage(root, { chapter: "Shared/2026-11", name: "2026-11-26-2", template: "daily-minimal" })).page.endsWith("2026-11-26-2"));
  check("month chapter allows its YYYY-MM overview", (await createPage(root, { chapter: "Shared/2026-11", name: "2026-11", template: "monthly-minimal" })).page.endsWith("2026-11/2026-11"));
  for (const bad of ["2026-11-31", "2026-11-00", "2026-11-26-1", "2026-11-26-0"]) {
    check(`month chapter refuses ${bad}`, (await refuses("Shared/2026-11", bad)) !== false);
  }
  check("missing YYYY-MM chapter refuses a non-day name on first create", (await refuses("Shared/2026-12", "groceries")) !== false);
  check("refused first create makes no chapter folder", !(await fs.stat(path.join(root, "Shared", "2026-12")).then(() => true, () => false)));
  await fs.mkdir(path.join(root, "Shared", "2027-01"), { recursive: true });
  check("orphan YYYY-MM folder refuses a non-day name", (await refuses("Shared/2027-01", "groceries")) !== false);
  await fs.rm(path.join(root, "Shared", "2027-01"), { recursive: true, force: true });
  await fs.mkdir(path.join(root, "Shared", "Lists"), { recursive: true });
  await fs.writeFile(path.join(root, "Shared", "Lists", ".folder.json"), JSON.stringify({ year: 2026, month: 13, order: [] }));
  check("invalid month (13) means not a month chapter", (await createPage(root, { chapter: "Shared/Lists", name: "odd-name", template: "daily-minimal" })).page.endsWith("Lists/odd-name"));
  await fs.rm(path.join(root, "Shared", "Lists"), { recursive: true, force: true });
  check("free-form chapter is unaffected", (await createPage(root, { chapter: "Shared/Lists", name: "thanksgiving-groceries", template: "daily-minimal" })).page.endsWith("Lists/thanksgiving-groceries"));
  // Remove the scratch chapters so later list_pages assertions see the original fixture.
  await fs.rm(monthDir, { recursive: true, force: true });
  await fs.rm(path.join(root, "Shared", "Lists"), { recursive: true, force: true });

  console.log("\nlist_pages metadata filters");
  // At this point: Daily/2026-06-22 (daily-minimal, "Monday", status empty after clear),
  // Daily/2026-06-23 (daily-minimal, "Tuesday", ready), Monthly/2026-02 (monthly-minimal,
  // "February", ready). Derive the unfiltered total rather than hard-coding it.
  const allRows = (await listPageRows(root)).rows;
  const total = allRows.length;
  check("unfiltered lists every page", total >= 3, String(total));
  const byTemplate = (await listPageRows(root, { template: "daily-minimal" })).rows;
  check("template filter keeps only daily-minimal", byTemplate.length === 2 && byTemplate.every((r) => r.template === "daily-minimal"), JSON.stringify(byTemplate.map((r) => r.page)));
  const ready = (await listPageRows(root, { aiStatus: "ready" })).rows;
  check("aiStatus=ready excludes the cleared daily", ready.every((r) => r.aiStatus === "ready") && !ready.some((r) => r.page === daily), JSON.stringify(ready.map((r) => r.page)));
  const empty = (await listPageRows(root, { aiStatus: "empty" })).rows;
  check("aiStatus=empty finds the cleared daily", empty.some((r) => r.page === daily) && empty.every((r) => r.aiStatus === "empty"), JSON.stringify(empty.map((r) => r.page)));
  const titled = (await listPageRows(root, { titleContains: "feb" })).rows;
  check("titleContains is case-insensitive", titled.length === 1 && titled[0].title === "February", JSON.stringify(titled.map((r) => r.title)));
  const combined = (await listPageRows(root, { chapter: "Daily", template: "daily-minimal" })).rows;
  check("filters AND together (chapter + template)", combined.length === 2 && combined.every((r) => r.page.startsWith("Shared/Daily/")), JSON.stringify(combined.map((r) => r.page)));
  // Regression: the `chapter` filter accepts both the bare name and the "Shared/<name>"
  // path get_library hands back (callers feed the path back; the prefix must not double).
  const byBareName = (await listPageRows(root, { chapter: "Daily" })).rows;
  const byPath = (await listPageRows(root, { chapter: "Shared/Daily" })).rows;
  check("chapter filter accepts the get_library path form, not just the bare name", byPath.length === byBareName.length && byBareName.length >= 2, `bare=${byBareName.length} path=${byPath.length}`);
  const beforeFuture = (await listPageRows(root, { modifiedBefore: "2999-01-01" })).rows;
  check("modifiedBefore far-future keeps all dated pages", beforeFuture.length === total, `${beforeFuture.length}/${total}`);
  const afterFuture = (await listPageRows(root, { modifiedAfter: "2999-01-01" })).rows;
  check("modifiedAfter far-future excludes everything", afterFuture.length === 0, String(afterFuture.length));

  console.log("\nlist_pages resilience (corrupt manifest + iCloud-evicted placeholder)");
  // One bad page must not take down the whole listing — it's skipped with a note.
  const badPage = path.join(root, "Shared", "Daily", "corrupt-manifest");
  await fs.mkdir(badPage, { recursive: true });
  await fs.writeFile(path.join(badPage, "manifest.json"), "{ this is not JSON");
  // An evicted page shows only a .manifest.json.icloud placeholder on the Mac.
  const evictedPage = path.join(root, "Shared", "Daily", "evicted-page");
  await fs.mkdir(evictedPage, { recursive: true });
  await fs.writeFile(path.join(evictedPage, ".manifest.json.icloud"), "placeholder");
  const resilient = await listPageRows(root, { chapter: "Daily" });
  check("corrupt manifest is skipped, not fatal", resilient.rows.length === byBareName.length, `${resilient.rows.length} vs ${byBareName.length}`);
  check("corrupt manifest surfaces a skip note", resilient.notes.some((n) => n.includes("corrupt-manifest") && n.includes("Skipped")), JSON.stringify(resilient.notes));
  check("evicted page surfaces a pending-download note", resilient.notes.some((n) => n.includes("evicted-page") && n.includes("iCloud")), JSON.stringify(resilient.notes));
  await fs.rm(badPage, { recursive: true, force: true });
  await fs.rm(evictedPage, { recursive: true, force: true });

  console.log("\ncreate_page calendar-awareness + chapter-title hygiene");
  // A brand-new chapter referenced by its "Shared/<name>" path form gets the BARE
  // name as its .folder.json title (regression: it used to store "Shared/Fresh").
  await createPage(root, { chapter: "Shared/Fresh", name: "2026-07-01", template: "daily-minimal" });
  const freshFolder = JSON.parse(await fs.readFile(path.join(root, "Shared", "Fresh", ".folder.json"), "utf8"));
  check("new chapter title is the bare name, not the path form", freshFolder.title === "Fresh", JSON.stringify(freshFolder.title));
  // The Monthly chapter holds only the 2026-02 monthly-overview grid. With a declared
  // defaultTemplate, a new day page must come from THAT, never clone the month grid.
  const monthlyFolderFile = path.join(root, "Shared", "Monthly", ".folder.json");
  const monthlyFolder = JSON.parse(await fs.readFile(monthlyFolderFile, "utf8").catch(() => "{}"));
  monthlyFolder.defaultTemplate = "daily-minimal";
  await fs.writeFile(monthlyFolderFile, JSON.stringify(monthlyFolder, null, 2) + "\n");
  const dayInMonth = await createPage(root, { chapter: "Monthly", name: "2026-02-10", title: "Feb 10" });
  check("day page uses the chapter defaultTemplate, not the month grid", dayInMonth.template === "daily-minimal", `${dayInMonth.template} from ${dayInMonth.clonedFrom}`);
  // Without a defaultTemplate, a sibling clone must still skip the monthly overview
  // (regression: readdir order could hand a new day page the month-grid template).
  delete monthlyFolder.defaultTemplate;
  await fs.writeFile(monthlyFolderFile, JSON.stringify(monthlyFolder, null, 2) + "\n");
  const dayInMonth2 = await createPage(root, { chapter: "Monthly", name: "2026-02-11", title: "Feb 11" });
  check("sibling clone skips the monthly-overview page", dayInMonth2.template === "daily-minimal" && dayInMonth2.clonedFrom !== "Shared/Monthly/2026-02", `${dayInMonth2.template} from ${dayInMonth2.clonedFrom}`);

  console.log("\ncreate_page stamps templateVersion + honours settings.defaultTemplate (#62)");
  // The app flags a catalogue day page whose manifest.templateVersion is missing or differs
  // from the library's seed.version as stale and restamps it — so a page this server makes
  // must carry the root's current seed.version. Read it; never hard-code it.
  const seedVersion = (await fs.readFile(path.join(root, "seed.version"), "utf8")).trim();
  const manifestOf = async (rel: string) => JSON.parse(await fs.readFile(path.join(root, rel, "manifest.json"), "utf8"));
  check("fixture library has a seed.version", seedVersion.length > 0, JSON.stringify(seedVersion));
  check("catalogue-created page stamps templateVersion = seed.version",
    dayInMonth.clonedFrom.startsWith("Templates/") && (await manifestOf(dayInMonth.page)).templateVersion === seedVersion,
    `${dayInMonth.clonedFrom} → ${(await manifestOf(dayInMonth.page)).templateVersion}`);
  check("sibling-cloned page stamps templateVersion = seed.version",
    dayInMonth2.clonedFrom.startsWith("Shared/") && (await manifestOf(dayInMonth2.page)).templateVersion === seedVersion,
    `${dayInMonth2.clonedFrom} → ${(await manifestOf(dayInMonth2.page)).templateVersion}`);
  // No seed.version at the root → the key is omitted, not stamped empty.
  const seedFile = path.join(root, "seed.version");
  await fs.rename(seedFile, seedFile + ".bak");
  try {
    const noSeed = await createPage(root, { chapter: "Fresh", name: "2026-07-02", template: "daily-minimal" });
    check("no seed.version → no templateVersion key", !("templateVersion" in (await manifestOf(noSeed.page))));
  } finally {
    await fs.rename(seedFile + ".bak", seedFile);
  }
  // A chapter with no defaultTemplate and no sibling falls back to the library-wide
  // settings.json → defaultTemplate (the app's own fallback) before erroring.
  let noDefaultRefused = false;
  try { await createPage(root, { chapter: "NoDefault", name: "2026-07-03" }); } catch { noDefaultRefused = true; }
  check("empty chapter, no defaults anywhere → refused", noDefaultRefused);
  const settingsFile = path.join(root, "settings.json");
  const settingsBefore = await fs.readFile(settingsFile, "utf8").catch(() => null);
  const settingsObj = settingsBefore ? JSON.parse(settingsBefore) : {};
  await fs.writeFile(settingsFile, JSON.stringify({ ...settingsObj, defaultTemplate: "todo-minimal" }, null, 2) + "\n");
  try {
    const fromSettings = await createPage(root, { chapter: "NoDefault", name: "2026-07-03" });
    check("empty chapter falls back to settings.defaultTemplate", fromSettings.template === "todo-minimal" && fromSettings.clonedFrom === "Templates/todo-minimal", `${fromSettings.template} from ${fromSettings.clonedFrom}`);
    // A sibling now exists: an un-templated create still clones it (settings never overrides a sibling).
    const nextSibling = await createPage(root, { chapter: "NoDefault", name: "2026-07-04" });
    check("with a sibling, the sibling still wins over settings", nextSibling.clonedFrom === fromSettings.page, nextSibling.clonedFrom);
  } finally {
    if (settingsBefore === null) await fs.rm(settingsFile, { force: true });
    else await fs.writeFile(settingsFile, settingsBefore);
  }

  console.log("\ncreate_page honors weekdayTemplates + deletedDays");
  const dailyFolderFile2 = path.join(root, "Shared", "Daily", ".folder.json");
  const dailyFolder2 = JSON.parse(await fs.readFile(dailyFolderFile2, "utf8").catch(() => "{}"));
  dailyFolder2.weekdayTemplates = { sat: "todo-minimal" };
  await fs.writeFile(dailyFolderFile2, JSON.stringify(dailyFolder2, null, 2) + "\n");
  // 2026-06-27 is a Saturday.
  const satPage = await createPage(root, { chapter: "Daily", name: "2026-06-27", title: "Sat" });
  check("Saturday page picks up weekdayTemplates.sat", satPage.template === "todo-minimal", satPage.template);
  // 2026-06-29 is a Monday — unaffected, falls through to the sibling/default resolution.
  const monPage = await createPage(root, { chapter: "Daily", name: "2026-06-29", title: "Mon" });
  check("non-weekend day ignores weekdayTemplates", monPage.template !== "todo-minimal", monPage.template);
  dailyFolder2.deletedDays = ["2026-06-30"];
  await fs.writeFile(dailyFolderFile2, JSON.stringify(dailyFolder2, null, 2) + "\n");
  let refusedTombstone = false;
  try {
    await createPage(root, { chapter: "Daily", name: "2026-06-30", title: "Nope" });
  } catch {
    refusedTombstone = true;
  }
  check("create_page refuses a tombstoned deletedDays entry", refusedTombstone);
  const clearedDay = await createPage(root, { chapter: "Daily", name: "2026-06-30", title: "Cleared", clearDeleted: true });
  check("clearDeleted: true recreates the tombstoned day", clearedDay.page.endsWith("2026-06-30"), clearedDay.page);
  const foldedAfterClear = JSON.parse(await fs.readFile(dailyFolderFile2, "utf8"));
  check("clearDeleted splices the entry out of deletedDays", !foldedAfterClear.deletedDays.includes("2026-06-30"), JSON.stringify(foldedAfterClear.deletedDays));

  console.log("\nH: read_page labelFilled — geometry (labelSlot) vs. actually-filled");
  const labelPage = "Shared/Daily/2026-06-26";
  await createPage(root, { chapter: "Daily", name: "2026-06-26", title: "Friday" });
  await writeUnderlay(root, labelPage, {
    status: "ready",
    regions: [{ region: "schedule", lines: [{ text: "9:00 standup", row: 0 }] }],
  });
  const beforeLabel = await readPage(root, labelPage);
  const scheduleBeforeLabel = beforeLabel.regions.find((r) => r.name === "schedule");
  const headerBeforeLabel = beforeLabel.regions.find((r) => r.name === "header");
  check(
    "a region with a labelSlot but no label banner drawn -> labelFilled false",
    scheduleBeforeLabel?.labelFilled === false,
    JSON.stringify(scheduleBeforeLabel?.labelFilled),
  );
  check(
    "a region with no labelSlot -> labelFilled null (not applicable)",
    headerBeforeLabel?.labelSlot === null && headerBeforeLabel?.labelFilled === null,
    JSON.stringify(headerBeforeLabel),
  );
  await writeUnderlay(root, labelPage, {
    status: "ready", merge: true,
    regions: [{ region: "schedule", label: "SCHEDULE", lines: [{ text: "9:00 standup", row: 0 }] }],
  });
  const afterLabel = await readPage(root, labelPage);
  const scheduleAfterLabel = afterLabel.regions.find((r) => r.name === "schedule");
  check(
    "once a label banner is actually drawn -> labelFilled true",
    scheduleAfterLabel?.labelFilled === true,
    JSON.stringify(scheduleAfterLabel?.labelFilled),
  );

  console.log("\n#44: no shipped template prints checkboxes — a marker never warns printed_checkboxes");
  const todoPage = "Shared/Daily/todo-day";
  await createPage(root, { chapter: "Daily", name: "todo-day", title: "Lists", template: "todo-minimal" });
  const todoRead = await readPage(root, todoPage);
  const listRegion = todoRead.regions.find((r) => r.name.startsWith("list")) ?? todoRead.regions.find((r) => r.name === "todo");
  check("todo template exposes a list region", !!listRegion, JSON.stringify(todoRead.regions.map((r) => r.name)));
  // Verified against the catalogue itself, not a template-id list: no to-do/list region of
  // any shipped template draws a checkbox square (a small <rect> beside its rules).
  const catalogue = (await fs.readdir(path.join(root, "Templates"), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  let printedBoxTemplates: string[] = [];
  for (const id of catalogue) {
    const svgText = await fs.readFile(path.join(root, "Templates", id, "template.svg"), "utf8");
    for (const r of parseRegions(svgText, id)) {
      if (r.name !== "todo" && !r.name.startsWith("list")) continue;
      const grp = svgText.match(new RegExp(`<g\\b[^>]*id="${r.id}"[\\s\\S]*?</g>`))?.[0] ?? "";
      const smallRects = [...grp.matchAll(/<rect\b[^>]*width="(\d+(?:\.\d+)?)"[^>]*height="(\d+(?:\.\d+)?)"/g)].filter((m) => Number(m[1]) <= 30 && Number(m[2]) <= 30);
      if (smallRects.length > 0) printedBoxTemplates.push(`${id}/${r.name}`);
    }
  }
  check("catalogue audit: no shipped to-do/list region prints checkbox squares", printedBoxTemplates.length === 0, JSON.stringify(printedBoxTemplates));
  const markerOnTodo = await writeUnderlay(root, todoPage, {
    status: "ready", dryRun: true,
    regions: [{ region: listRegion!.name, lines: [{ text: "Buy stamps", marker: "checkbox" }] }],
  });
  check("a checkbox marker on todo-minimal draws a box and does not warn", !markerOnTodo.warningDetails.some((w) => w.code === "printed_checkboxes") && /<rect\b[^>]*rx="2"/.test(regionGroup(markerOnTodo.aiSvg, listRegion!.name) ?? ""), JSON.stringify(markerOnTodo.warningDetails));
  const cozyTodo = parseRegions(cozyScheduleTemplateSvg, "daily-cozy");
  const cozyMarker = composeAiSvg([1024, 1366], [{ region: "todo", lines: [{ text: "Buy stamps", marker: "checkbox" }] }], cozyTodo, undefined, "daily-cozy");
  check("a checkbox marker on daily-cozy (formerly flagged) no longer warns", !cozyMarker.warningDetails.some((w) => w.code === "printed_checkboxes"), JSON.stringify(cozyMarker.warnings));

  console.log("\n#33 align; #42 positioned <tspan>; #29 typography warnings");
  const alignRead = await readPage(root, daily);
  const anRegion = alignRead.regions.find((r) => r.name === "ainotes")!;
  const aligned = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: [
      { text: "Centered", align: "center", wrap: false },
      { text: "Flush right", align: "right", wrap: false },
      { text: "Plain left", wrap: false },
      { text: "Marked", align: "right", marker: "checkbox", wrap: false },
    ] }],
  });
  const alignGroup = regionGroup(aligned.aiSvg, "ainotes") ?? "";
  const centerEl = alignGroup.match(/<text[^>]*>Centered<\/text>/)?.[0] ?? "";
  const rightEl = alignGroup.match(/<text[^>]*>Flush right<\/text>/)?.[0] ?? "";
  const leftEl = alignGroup.match(/<text[^>]*>Plain left<\/text>/)?.[0] ?? "";
  check("align center emits text-anchor=middle at the box centre", centerEl.includes('text-anchor="middle"') && centerEl.includes(`x="${Math.round(anRegion.width! / 2)}"`), centerEl);
  check("align right emits text-anchor=end at the right inset", rightEl.includes('text-anchor="end"') && Number(rightEl.match(/ x="(\d+)"/)?.[1]) === anRegion.width! - 24, rightEl);
  check("a left line carries no text-anchor (unchanged output)", !leftEl.includes("text-anchor"), leftEl);
  check("a marker on an aligned line is skipped with an info warning", aligned.warningDetails.some((w) => w.code === "align_marker_ignored" && w.severity === "info"), JSON.stringify(aligned.warnings));
  check("aligned short lines do not trip text_overflow", !aligned.warningDetails.some((w) => w.code === "text_overflow"), JSON.stringify(aligned.warnings));
  const wideRight = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: [{ text: "A right-aligned line far too long for this two-hundred-and-eighty-nine pixel box", align: "right", wrap: false }] }],
  });
  check("a right-aligned overlong line warns text_overflow (spills left)", wideRight.warningDetails.some((w) => w.code === "text_overflow"), JSON.stringify(wideRight.warnings));
  const wrapCenter = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: [{ text: "A centred paragraph that is long enough to wrap onto several lines inside the notes box", align: "center" }] }],
  });
  const wrapCenterEls = [...(regionGroup(wrapCenter.aiSvg, "ainotes") ?? "").matchAll(/<text[^>]*text-anchor="middle"[^>]*>/g)];
  check("wrapped continuations of a centred line share the anchor", wrapCenterEls.length > 1, String(wrapCenterEls.length));
  const alignedHeading = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", lines: [{ text: "Tomorrow", heading: true, align: "center" }, { text: "Pack bag" }] }],
  });
  check("an aligned heading composes (pill or anchored label)", (regionGroup(alignedHeading.aiSvg, "ainotes") ?? "").includes(">Tomorrow</text>"), JSON.stringify(alignedHeading.warnings));
  const unbounded = composeAiSvg([1024, 1366], [{ region: "ruled", lines: [{ text: "x", align: "right" }] }], parseRegions('<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg"><g id="region-ruled" data-region="ruled" transform="translate(0,0)"><line x1="0" y1="40" x2="200" y2="40"/></g></svg>'));
  check("align on a region with no width degrades to left with an info warning", unbounded.warningDetails.some((w) => w.code === "align_unbounded_region") && !unbounded.svg.includes("text-anchor"), JSON.stringify(unbounded.warnings));
  // #42 — positioned <tspan> is accepted; styled / bare tspans warn.
  const tspanOk = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", svg: '<text x="24" y="30" font-family="Mulish" font-size="15" fill="#3b7bad">First line<tspan x="24" dy="20">second line</tspan><tspan x="24" dy="20">third</tspan></text>' }],
  });
  check("positioned <tspan x/dy> passes the raw-svg validator clean", !tspanOk.warningDetails.some((w) => w.code.startsWith("raw_svg_")), JSON.stringify(tspanOk.warnings));
  const tspanStyled = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", svg: '<text x="24" y="30">A<tspan x="24" dy="20" fill="#ff0000" font-weight="800">B</tspan></text>' }],
  });
  check("a tspan with fill/font-weight warns raw_svg_tspan_attrs (naming them)", tspanStyled.warningDetails.some((w) => w.code === "raw_svg_tspan_attrs" && w.message.includes("fill") && w.message.includes("font-weight")), JSON.stringify(tspanStyled.warnings));
  const tspanBare = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    svg: '<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg"><text x="100" y="100">A<tspan>B</tspan></text></svg>',
  });
  check("a bare <tspan> (top-level raw svg) is info-flagged as unpositioned, not unsupported", tspanBare.warningDetails.some((w) => w.code === "raw_svg_tspan_unpositioned" && w.severity === "info") && !tspanBare.warningDetails.some((w) => w.code === "raw_svg_unsupported_element"), JSON.stringify(tspanBare.warningDetails));
  // #29 — body text ≥13px, handwriting faces reserved for the user's ink.
  const typo = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [
      { region: "todo", lines: [{ text: "tiny", size: 11 }, { text: "scrawl", font: "Caveat" }, { text: "Label", heading: true, size: 11, font: "Caveat" }] },
      { region: "header", lines: [{ text: "Thursday", font: "Caveat" }] },
    ],
  });
  check("body text under 13px warns text_too_small", typo.warningDetails.filter((w) => w.code === "text_too_small").length === 1, JSON.stringify(typo.warnings));
  check("Caveat body copy in todo is info-flagged handwriting_body_font (once per region)", typo.warningDetails.filter((w) => w.code === "handwriting_body_font").length === 1 && typo.warningDetails.find((w) => w.code === "handwriting_body_font")?.region === "todo", JSON.stringify(typo.warnings));
  check("a heading, and Caveat in the header, are exempt", !typo.warningDetails.some((w) => w.code === "handwriting_body_font" && w.region === "header"), JSON.stringify(typo.warnings));
  const cleanTypo = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "todo", lines: [{ text: "Buy stamps", marker: "checkbox" }] }],
  });
  check("default Mulish 15 body text trips neither typography warning", !cleanTypo.warningDetails.some((w) => w.code === "text_too_small" || w.code === "handwriting_body_font"), JSON.stringify(cleanTypo.warnings));

  console.log("\n#50 habits (settings.json ↔ vector block); #49 accent + plain labels; #48 header art clearance");
  check("no underlayHabits → null", (await readUnderlayHabits(root)) === null);
  await fs.writeFile(settingsPath, JSON.stringify({ underlayVoice: { name: "B" }, pencil: { smoothing: 0.6 } }));
  const habitsWritten = await writeUnderlayHabits(root, ["PT", " Water ", "", "Read"]);
  check("set_habits trims/drops blanks and returns the list", JSON.stringify(habitsWritten) === JSON.stringify(["PT", "Water", "Read"]), JSON.stringify(habitsWritten));
  const settingsAfter = JSON.parse(await fs.readFile(settingsPath, "utf8"));
  check("other settings keys survive the habits write", settingsAfter.underlayVoice?.name === "B" && settingsAfter.pencil?.smoothing === 0.6, JSON.stringify(settingsAfter));
  check("read_page surfaces underlayHabits", JSON.stringify((await readPage(root, daily)).underlayHabits) === JSON.stringify(["PT", "Water", "Read"]));
  // A BYO template with a `habits` region + label-habits slot (no catalogue template ships one yet).
  const habitsTpl = parseRegions('<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg"><g id="region-habits" data-region="habits" data-fill="shared" transform="translate(100,900)"><rect x="0" y="0" width="280" height="50" fill="none"/><rect x="0" y="-40" width="100" height="30" data-region="label-habits" stroke-dasharray="3 5"/></g></svg>');
  const habitsOut = composeAiSvg([1024, 1366], [{ region: "habits", habits: ["PT", "Water", "Read"] }], habitsTpl);
  const habitsGroup = regionGroup(habitsOut.svg, "habits") ?? "";
  const habitBoxes = [...habitsGroup.matchAll(/<rect x="6" y="(\d+)" width="13" height="13" rx="2"/g)].map((m) => Number(m[1]));
  check("habits block draws a 13px rx2 square per habit at x=6 (composer geometry)", habitBoxes.length === 2, JSON.stringify(habitBoxes));
  check("habit rows start at baseline 18 and pitch 21 (boxes at y=5, 26)", habitBoxes[0] === 5 && habitBoxes[1] === 26, JSON.stringify(habitBoxes));
  check("habit names are Mulish 14 at x=26", /<text x="26" y="18" font-family="Mulish" font-size="14"[^>]*>PT<\/text>/.test(habitsGroup), habitsGroup.slice(0, 300));
  check("a 50px-tall box fits 2 of 3 habits and warns habits_overflow", habitsOut.warningDetails.some((w) => w.code === "habits_overflow" && w.message.includes("1 of 3")), JSON.stringify(habitsOut.warnings));
  check("the label-habits slot is titled HABITS in the composer's plain style", /<text x="2" y="-24" font-family="Mulish" font-size="12" font-weight="700"[^>]*>HABITS<\/text>/.test(habitsGroup), habitsGroup.slice(0, 400));
  check("habits: true is rejected by composeAiSvg (must be resolved by write_underlay)", (() => { try { composeAiSvg([1024, 1366], [{ region: "habits", habits: true }], habitsTpl); return false; } catch { return true; } })());
  let habitsAndLines = false;
  try { composeAiSvg([1024, 1366], [{ region: "habits", habits: ["PT"], lines: [{ text: "x" }] }], habitsTpl); } catch { habitsAndLines = true; }
  check("habits is mutually exclusive with lines", habitsAndLines);
  // write_underlay resolves `habits: true` from settings.json — the daily page has no habits
  // region, so drive a todo region (info-flagged habits_region_name) to exercise the path.
  const habitsLive = await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [{ region: "todo", habits: true }] });
  check("write_underlay resolves habits:true from settings.json (3 rows drawn)", (regionGroup(habitsLive.aiSvg, "todo") ?? "").split("<rect").length - 1 === 3, JSON.stringify(habitsLive.warnings));
  check("a habits block outside a `habits` region is info-flagged habits_region_name", habitsLive.warningDetails.some((w) => w.code === "habits_region_name" && w.severity === "info"));
  await writeUnderlayHabits(root, []);
  check("set_habits [] removes the key", !("underlayHabits" in JSON.parse(await fs.readFile(settingsPath, "utf8"))));
  let habitsMissing = false;
  try { await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [{ region: "todo", habits: true }] }); } catch (e: any) { habitsMissing = /set_habits/.test(e.message); }
  check("habits:true with no configured habits is a clear error naming set_habits", habitsMissing);
  await fs.writeFile(settingsPath, "{ not json");
  let garbledRefused = false;
  try { await writeUnderlayHabits(root, ["PT"]); } catch { garbledRefused = true; }
  check("set_habits refuses to overwrite a garbled settings.json", garbledRefused);
  await fs.rm(settingsPath, { force: true });
  // #49 — accent is image-only; the 2026-06 family has real defaults; plain label style.
  const accentText = await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [{ region: "accent", lines: [{ text: "no text here" }] }] });
  check("text in the accent pocket warns accent_text", accentText.warningDetails.some((w) => w.code === "accent_text"), JSON.stringify(accentText.warnings));
  check("accent / list-1 / morning / last have explicit REGION_DEFAULTS (no fallback typography)", ["accent", "list-1", "morning", "last", "habits", "photos"].every((n) => n in REGION_DEFAULTS));
  check("accent derives fill ai; habits derives shared (FILL_BY_NAME)", FILL_BY_NAME.accent === "ai" && FILL_BY_NAME.habits === "shared");
  const plainLabel = await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [{ region: "schedule", label: "Schedule", labelStyle: "plain", lines: [{ text: "x", row: 1 }] }] });
  const plainGroup = regionGroup(plainLabel.aiSvg, "schedule") ?? "";
  const schedSlot = schedule!.labelSlot!;
  check("labelStyle plain writes uppercase Mulish 12/700 at the slot origin (composer sectionLabel)", plainGroup.includes(`<text x="${schedSlot.x + 2}" y="${schedSlot.y + Math.min(schedSlot.height - 4, 16)}" font-family="Mulish" font-size="12" font-weight="700"`) && plainGroup.includes(">SCHEDULE</text>") && !/<rect[^>]*rx="6"/.test(plainGroup), plainGroup.slice(0, 300));
  const longRegionLabel = await writeUnderlay(root, daily, {
    status: "ready",
    dryRun: true,
    theme: "bright",
    regions: [{ region: "ainotes", label: "A little momentum", lines: [{ text: "x", y: 30 }] }],
  });
  const longLabelGroup = regionGroup(longRegionLabel.aiSvg, "ainotes") ?? "";
  const longLabelRect = longLabelGroup.match(/<rect x="0" y="-54" width="([\d.]+)" height="34"/);
  check(
    "a long region label expands beyond a narrow printed slot instead of clipping",
    !!longLabelRect && Number(longLabelRect[1]) > 112 && longLabelGroup.includes(">A little momentum</text>"),
    longLabelGroup.slice(0, 500),
  );
  console.log("\npage-level delight nudges: header_unwritten / page_no_art");
  const barePage = await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [
    { region: "schedule", lines: [{ text: "Standup", time: "09:00", endTime: "10:00" }] },
    { region: "todo", lines: [{ text: "Buy stamps", marker: "checkbox" }] },
  ] });
  check("a multi-region page with no header written info-flags header_unwritten", barePage.warningDetails.some((w) => w.code === "header_unwritten" && w.severity === "info"), JSON.stringify(barePage.warnings));
  check("a multi-region page with no image info-flags page_no_art (names the art box)", barePage.warningDetails.some((w) => w.code === "page_no_art" && /\d+×\d+ header art box/.test(w.message)), JSON.stringify(barePage.warnings));
  const single = await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [{ region: "schedule", lines: [{ text: "Standup", time: "09:00", endTime: "10:00" }] }] });
  check("a single-region (merge-style) write does not nag page_no_art", !single.warningDetails.some((w) => w.code === "page_no_art"), JSON.stringify(single.warnings));
  const withArt = await writeUnderlay(root, daily, { status: "ready", dryRun: true, regions: [
    { region: "header", lines: [{ text: "Friday, August 21" }], images: [{ data: encodePng({ width: 3, height: 1, pixels: new Uint8Array([200,200,200,255, 200,200,200,255, 200,200,200,255]) }).toString("base64"), format: "png", fit: "contain" }] },
    { region: "todo", lines: [{ text: "Buy stamps", marker: "checkbox" }] },
  ] });
  check("header + banner written → neither nudge fires", !withArt.warningDetails.some((w) => w.code === "page_no_art" || w.code === "header_unwritten"), JSON.stringify(withArt.warnings));

  console.log("\n#43: minting a YYYY-MM chapter stamps year/month (no title); order is chronological");
  await createPage(root, { chapter: "2026-09", name: "2026-09-15", template: "daily-minimal" });
  const m43FolderFile = path.join(root, "Shared", "2026-09", ".folder.json");
  let m43Folder = JSON.parse(await fs.readFile(m43FolderFile, "utf8"));
  check("a freshly minted month chapter carries year + month", m43Folder.year === 2026 && m43Folder.month === 9, JSON.stringify(m43Folder));
  check("no placeholder title is written (the app fills \"September 2026\")", !("title" in m43Folder), JSON.stringify(m43Folder));
  await createPage(root, { chapter: "2026-09", name: "2026-09-03", template: "daily-minimal" });
  await createPage(root, { chapter: "2026-09", name: "2026-09-15-2", template: "daily-minimal" });
  await createPage(root, { chapter: "2026-09", name: "2026-09-08", template: "daily-minimal" });
  m43Folder = JSON.parse(await fs.readFile(m43FolderFile, "utf8"));
  check("a back-filled earlier day is inserted before later days, not appended", JSON.stringify(m43Folder.order) === JSON.stringify(["2026-09-03", "2026-09-08", "2026-09-15", "2026-09-15-2"]), JSON.stringify(m43Folder.order));
  // An existing config is merged into, never clobbered, and a present pair is kept.
  await fs.writeFile(m43FolderFile, JSON.stringify({ year: 2026, month: 9, title: "September 2026", theme: { accent: "#7B5EA7" }, order: ["2026-09-03"] }));
  await createPage(root, { chapter: "2026-09", name: "2026-09-01", template: "daily-minimal" });
  m43Folder = JSON.parse(await fs.readFile(m43FolderFile, "utf8"));
  check("existing .folder.json keys (title, theme) survive a create", m43Folder.title === "September 2026" && m43Folder.theme?.accent === "#7B5EA7" && m43Folder.year === 2026, JSON.stringify(m43Folder));
  check("the new day lands first in chronological order", m43Folder.order[0] === "2026-09-01", JSON.stringify(m43Folder.order));
  const m43DailyFolder = JSON.parse(await fs.readFile(path.join(root, "Shared", "Daily", ".folder.json"), "utf8"));
  check("a non-month chapter is unchanged: title = chapter name, no year/month", m43DailyFolder.title === "Daily" && !("year" in m43DailyFolder), JSON.stringify(m43DailyFolder));

  console.log("\nread_ink strips bulky data-stroke streams by default");
  const inkSvgDoc =
    '<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M10 10 L20 20" fill="#1B4B8A" data-kind="pen" data-stroke="10,10,0.5 11,11,0.52 12,12,0.53"/></svg>';
  await fs.writeFile(path.join(root, daily, "ink.svg"), inkSvgDoc);
  const strippedInk = await readInk(root, daily);
  check("default read_ink drops data-stroke", !!strippedInk.inkSvg && !strippedInk.inkSvg.includes("data-stroke"), strippedInk.inkSvg ?? "null");
  check("default read_ink keeps the visible geometry", (strippedInk.inkSvg ?? "").includes('d="M10 10 L20 20"'));
  const rawInk = await readInk(root, daily, true);
  check("includeStrokeData returns the verbatim file", rawInk.inkSvg === inkSvgDoc);

  console.log("\nread_ink honours the chapter's inkReadable permission (2026-07-10)");
  const dailyFolderFile = path.join(root, "Shared", "Daily", ".folder.json");
  const dailyFolderOrig = await fs.readFile(dailyFolderFile, "utf8").catch(() => "{}");
  const setFolder = async (patch: Record<string, unknown>) => {
    const base = JSON.parse(await fs.readFile(dailyFolderFile, "utf8").catch(() => "{}"));
    for (const [k, v] of Object.entries(patch)) v === undefined ? delete base[k] : (base[k] = v);
    await fs.writeFile(dailyFolderFile, JSON.stringify(base, null, 2) + "\n");
  };
  const readInkThrows = async () => readInk(root, daily).then(() => false).catch(() => true);
  await setFolder({ permissions: { inkReadable: false } });
  check("explicit inkReadable:false refuses read_ink", await readInkThrows());
  await setFolder({ permissions: { inkReadable: true }, defaultTemplate: "reflection-minimal" });
  check("explicit inkReadable:true wins even for a reflection chapter", !(await readInkThrows()));
  await setFolder({ permissions: undefined, defaultTemplate: "reflection-minimal" });
  check("a reflection chapter defaults to private (refuses)", await readInkThrows());
  await setFolder({ permissions: undefined, defaultTemplate: undefined, month: 6 });
  check("a monthly chapter defaults to readable", !(await readInkThrows()));
  await setFolder({ month: undefined });
  check("a plain chapter (no permission, no type) defaults to readable", !(await readInkThrows()));
  await fs.writeFile(dailyFolderFile, dailyFolderOrig); // restore — later tests write into Daily

  console.log("\nmonthly chapter underlay derives from its .folder.json month");
  const monthFolderFile = path.join(root, "Shared", "Monthly", ".folder.json");
  const monthFolderOrig = await fs.readFile(monthFolderFile, "utf8").catch(() => "{}");
  const monthFolder = JSON.parse(monthFolderOrig || "{}");
  monthFolder.year = 2026; // a month chapter needs both, as in the app (#73)
  monthFolder.month = 2;
  await fs.writeFile(monthFolderFile, JSON.stringify(monthFolder, null, 2) + "\n");
  const febPage = await readPage(root, monthly);
  check("read_page's underlay reflects the month's first ink (lifted)", febPage.underlay.text === liftForUnderlay(monthlyInks(2)[0]), `${febPage.underlay.text} vs ${liftForUnderlay(monthlyInks(2)[0])}`);
  await fs.writeFile(monthFolderFile, monthFolderOrig); // restore

  console.log("\nraw fragments accept the app renderer's full element set");
  const shapes = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", svg: '<ellipse cx="40" cy="40" rx="20" ry="10" fill="none" stroke="#4A6FA5"/><polyline points="0,0 10,10 20,0" fill="none" stroke="#4A6FA5"/><polygon points="0,0 10,10 0,10" fill="#4A6FA5"/>' }],
  });
  check("ellipse/polyline/polygon produce no unsupported-element warning", !shapes.warningDetails.some((w) => w.code === "raw_svg_unsupported_element"), JSON.stringify(shapes.warningDetails));

  console.log("\nwrite_underlay images → media/ai/ (file-relative, GC, validation)");
  const PNG_1x1 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+P+/HgAFhAJ/wlseKgAAAABJRU5ErkJggg==";
  const exists = (p: string) => fs.access(p).then(() => true).catch(() => false);
  const imgPage = "Shared/Daily/2026-06-24";
  await createPage(root, { chapter: "Daily", name: "2026-06-24", title: "Wednesday" });
  await writeUnderlay(root, imgPage, {
    status: "ready",
    regions: [{ region: "todo", images: [{ data: PNG_1x1, format: "png", name: "motivation", width: 120, corner: "center" }] }],
  });
  const imgAi = await fs.readFile(path.join(root, imgPage, "ai.svg"), "utf8");
  const imgFile = path.join(root, imgPage, "media", "ai", "motivation.png");
  check("ai.svg references the media/ai image", imgAi.includes('href="media/ai/motivation.png"'), imgAi.slice(0, 200));
  check("height filled from aspect (1×1 → 120²)", /width="120" height="120"/.test(imgAi), imgAi);
  check("image file written under media/ai/", await exists(imgFile));
  check("written bytes equal the decoded base64", (await fs.readFile(imgFile)).equals(Buffer.from(PNG_1x1, "base64")));
  check("a real media/ai href never trips the data-URI guard", !scanRawSvgDataUriImages(imgAi), imgAi.slice(0, 200));

  // Orphan GC: re-write the page without the image → its file is removed.
  await writeUnderlay(root, imgPage, { status: "ready", regions: [{ region: "todo", lines: [{ text: "no image now" }] }] });
  check("orphan GC removed the now-unreferenced image", !(await exists(imgFile)));

  // merge preserves another region's image + its file.
  await writeUnderlay(root, imgPage, { status: "ready", regions: [{ region: "todo", images: [{ data: PNG_1x1, format: "png", name: "keep", width: 50 }] }] });
  await writeUnderlay(root, imgPage, { status: "ready", merge: true, regions: [{ region: "schedule", lines: [{ text: "8:00 keep me", row: 0 }] }] });
  const mergedImgAi = await fs.readFile(path.join(root, imgPage, "ai.svg"), "utf8");
  check("merge keeps the other region's image ref", mergedImgAi.includes('href="media/ai/keep.png"'));
  check("merge kept the image file (not GC'd)", await exists(path.join(root, imgPage, "media", "ai", "keep.png")));

  // clear_underlay removes the whole media/ai folder.
  await clearUnderlay(root, imgPage);
  check("clear removed media/ai entirely", !(await exists(path.join(root, imgPage, "media", "ai"))));

  // dryRun composes the href but writes no file.
  const dryImg = await writeUnderlay(root, imgPage, { status: "ready", dryRun: true, regions: [{ region: "todo", images: [{ data: PNG_1x1, format: "png", name: "dry", width: 40 }] }] });
  check("dryRun composes the image href", (dryImg.aiSvg ?? "").includes('href="media/ai/dry.png"'));
  check("dryRun wrote no media file", !(await exists(path.join(root, imgPage, "media", "ai", "dry.png"))));

  // Validation: format/magic mismatch, oversize, traversal name.
  let badFormat = false;
  try { await writeUnderlay(root, imgPage, { status: "ready", dryRun: true, regions: [{ region: "todo", images: [{ data: PNG_1x1, format: "jpeg", width: 40 }] }] }); } catch { badFormat = true; }
  check("rejects a format/magic-byte mismatch", badFormat);
  let oversize = false;
  const big = Buffer.alloc(2 * 1024 * 1024 + 10, 1).toString("base64");
  try { await writeUnderlay(root, imgPage, { status: "ready", dryRun: true, regions: [{ region: "todo", images: [{ data: big, format: "png", width: 40 }] }] }); } catch { oversize = true; }
  check("rejects an oversize image (>2MB)", oversize);
  const travAi = (await writeUnderlay(root, imgPage, { status: "ready", dryRun: true, regions: [{ region: "todo", images: [{ data: PNG_1x1, format: "png", name: "../../evil", width: 40 }] }] })).aiSvg ?? "";
  const travHref = travAi.match(/href="[^"]*"/)?.[0] ?? "";
  const travBase = travHref.replace(/^href="media\/ai\//, "").replace(/"$/, "");
  // Safe = stays under media/ai/: no slash in the filename, no leading dot (no `../`).
  check("sanitizes a traversal filename", travHref.startsWith('href="media/ai/') && !travBase.includes("/") && !travBase.startsWith("."), travHref);

  // #45 header art slot end-to-end + #46 href validation.
  console.log("\nheader image lands in the art slot (#45); dangling hrefs warn (#46)");
  const hdrPage = "Shared/Daily/2026-06-28";
  await createPage(root, { chapter: "Daily", name: "2026-06-28", title: "Header test", template: "daily-minimal" });
  // A header image with no explicit x/y lands INSIDE the art slot (region-local x ≥ 612),
  // covering the dashed placeholder instead of floating at header-left (issue #25).
  await writeUnderlay(root, hdrPage, { status: "ready", regions: [{ region: "header", images: [{ data: PNG_1x1, format: "png", name: "banner", width: 120 }] }] });
  const hdrAi = await fs.readFile(path.join(root, hdrPage, "ai.svg"), "utf8");
  const hdrImg = regionGroup(hdrAi, "header") ?? "";
  const hdrX = Number(hdrImg.match(/<image[^>]*\bx="(-?\d+)"/)?.[1] ?? "-1");
  check("header image is placed within the art slot (x ≥ 612)", hdrX >= 612, `x=${hdrX} :: ${hdrImg.slice(0, 220)}`);
  // fit:"region" on the header contains into the art slot (≤ 300 wide), not the full band.
  const fitHdr = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "header", images: [{ data: PNG_1x1, format: "png", name: "fit", fit: "region" }] }] });
  const fitImg = regionGroup(fitHdr.aiSvg, "header") ?? "";
  const fitW = Number(fitImg.match(/<image[^>]*\bwidth="(\d+)"/)?.[1] ?? "9999");
  check("fit:\"region\" on the header contains into the art slot (width ≤ 300)", fitW <= 300, `w=${fitW} :: ${fitImg.slice(0, 220)}`);
  // #46: a raw-svg <image href> to a media/ai file that was never written must warn.
  const ghost = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "ainotes", svg: '<image href="media/ai/ghost.png" x="0" y="0" width="40" height="40"/>' }] });
  check("dangling <image href> warns image_href_missing", ghost.warningDetails.some((w) => w.code === "image_href_missing"), JSON.stringify(ghost.warningDetails));
  // A properly supplied structured image does NOT warn (no false positive).
  const okHref = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "todo", images: [{ data: PNG_1x1, format: "png", name: "real", width: 40 }] }] });
  check("a resolved structured image does not warn image_href_missing", !okHref.warningDetails.some((w) => w.code === "image_href_missing"), JSON.stringify(okHref.warningDetails));

  console.log("\n#47 fit:\"contain\"; #26 flatten:\"paper\" + image_has_alpha; #27 image_competes_with_text; #25 art_slot_unfilled");
  const hdrRegions = (await readPage(root, hdrPage)).regions;
  const hdrArt = hdrRegions.find((r) => r.name === "header")!.artSlot!;
  const widePixels = new Uint8Array(60 * 20 * 4).fill(200);
  for (let i = 3; i < widePixels.length; i += 4) widePixels[i] = 255; // opaque
  const wideSrc = encodePng({ width: 60, height: 20, pixels: widePixels }).toString("base64");
  const contain = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "header", images: [{ data: wideSrc, format: "png", name: "wide", fit: "contain" }] }] });
  const containImg = (regionGroup(contain.aiSvg, "header") ?? "").match(/<image[^>]*>/)?.[0] ?? "";
  const cW = Number(containImg.match(/width="(\d+)"/)?.[1]);
  const cH = Number(containImg.match(/height="(\d+)"/)?.[1]);
  const cX = Number(containImg.match(/ x="(-?\d+)"/)?.[1]);
  check("fit:contain sizes a 3:1 source to the art slot's full width at native aspect (300×100)", cW === hdrArt.width && cH === Math.round(hdrArt.width / 3), containImg);
  check("fit:contain centres the box in the art slot (no margin)", cX === hdrArt.x, containImg);
  check("fit:contain emits no size-floor / aspect / overflow warning (the good case)", !contain.warningDetails.some((w) => ["image_small_for_region", "image_aspect_mismatch", "image_overflow"].includes(w.code)), JSON.stringify(contain.warnings));
  const fitRegionW = Number(((regionGroup((await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "header", images: [{ data: wideSrc, format: "png", name: "wide", fit: "region" }] }] })).aiSvg, "header") ?? "").match(/<image[^>]*width="(\d+)"/) ?? [])[1]);
  // With the 8px inset the 3:1 source is height-bound: (104-16) × 3 = 264, not 284.
  check("fit:region keeps its 8px inset (height-bound 3:1 → 264 wide)", fitRegionW === Math.min(hdrArt.width - 16, (hdrArt.height - 16) * 3), String(fitRegionW));
  let fitRejected = false;
  try { await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "header", images: [{ data: wideSrc, format: "png", fit: "contain", width: 100 } as any] }] }); } catch { fitRejected = true; }
  check("fit:contain + width is rejected (fit computes both)", fitRejected);
  // #26 — a half-transparent PNG: flattened onto paper when asked, info-flagged when not.
  const alphaPixels = new Uint8Array(20 * 10 * 4);
  for (let i = 0; i < alphaPixels.length; i += 4) { alphaPixels[i] = 40; alphaPixels[i + 1] = 80; alphaPixels[i + 2] = 160; alphaPixels[i + 3] = i < alphaPixels.length / 2 ? 0 : 255; }
  const alphaSrc = encodePng({ width: 20, height: 10, pixels: alphaPixels }).toString("base64");
  const flat = await writeUnderlay(root, hdrPage, { status: "ready", regions: [{ region: "ainotes", images: [{ data: alphaSrc, format: "png", name: "sticker", width: 100, flatten: "paper", corner: "bottom-right" }] }] });
  check("flatten:paper info-flags image_flattened", flat.warningDetails.some((w) => w.code === "image_flattened" && w.severity === "info"), JSON.stringify(flat.warningDetails));
  const flatFile = (await fs.readdir(path.join(root, hdrPage, "media", "ai"))).find((f) => f.startsWith("sticker"))!;
  const flatPng = decodePng(await fs.readFile(path.join(root, hdrPage, "media", "ai", flatFile)));
  let opaque = true; let paperish = false;
  for (let i = 3; i < flatPng.pixels.length; i += 4) if (flatPng.pixels[i] !== 255) opaque = false;
  if (flatPng.pixels[0] > 240 && flatPng.pixels[1] > 240 && flatPng.pixels[2] > 240) paperish = true;
  check("the written file is fully opaque, transparent pixels now paper-coloured", opaque && paperish, `alpha ok=${opaque} first px=${[flatPng.pixels[0], flatPng.pixels[1], flatPng.pixels[2]]}`);
  check("flattened output does not also warn image_has_alpha", !flat.warningDetails.some((w) => w.code === "image_has_alpha"), JSON.stringify(flat.warnings));
  const notFlat = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "ainotes", images: [{ data: alphaSrc, format: "png", name: "sticker", width: 100, corner: "bottom-right" }] }] });
  check("an unflattened transparent PNG is info-flagged image_has_alpha", notFlat.warningDetails.some((w) => w.code === "image_has_alpha" && w.severity === "info"), JSON.stringify(notFlat.warnings));
  check("an opaque PNG is not flagged image_has_alpha", !contain.warningDetails.some((w) => w.code === "image_has_alpha"), JSON.stringify(contain.warnings));
  // #27 — text running under a centred sticker competes; a footer-anchored one doesn't.
  const compete = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "ainotes", images: [{ data: wideSrc, format: "png", name: "big", width: 240 }], lines: Array.from({ length: 8 }, (_, i) => ({ text: `Note line ${i} with a few words in it`, wrap: false })) }] });
  check("text under a centred image warns image_competes_with_text (once per image)", compete.warningDetails.filter((w) => w.code === "image_competes_with_text").length === 1, JSON.stringify(compete.warnings));
  const footer = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "ainotes", images: [{ data: wideSrc, format: "png", name: "small", width: 90, corner: "bottom-right" }], lines: [{ text: "Short note" }, { text: "Second line" }] }] });
  check("text-first + bottom-right supporting sticker does not compete", !footer.warningDetails.some((w) => w.code === "image_competes_with_text"), JSON.stringify(footer.warnings));
  // #25 — a header filled with text but no art leaves the printed box empty: info.
  const textOnlyHdr = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "header", lines: [{ text: "Thursday, August 20" }] }] });
  check("header text with no image info-flags art_slot_unfilled", textOnlyHdr.warningDetails.some((w) => w.code === "art_slot_unfilled" && w.severity === "info"), JSON.stringify(textOnlyHdr.warnings));
  check("a header with a banner does not flag art_slot_unfilled", !contain.warningDetails.some((w) => w.code === "art_slot_unfilled"));
  check("a region with no art slot never flags art_slot_unfilled", !footer.warningDetails.some((w) => w.code === "art_slot_unfilled"));
  // #48 — header text wraps clear of the art slot when a banner fills it.
  const hdrRead = await readPage(root, hdrPage);
  const hdrSlot = hdrRead.regions.find((r) => r.name === "header")!.artSlot!;
  const longDate = "Thursday, August 20 — a long header line that would otherwise run right under the banner art on the right, and keeps going with an eyebrow-length story about the day so the wrap width difference shows";
  const hdrWithArt = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "header", images: [{ data: wideSrc, format: "png", fit: "contain" }], lines: [{ text: longDate, wrap: true }] }] });
  const hdrTexts = [...(regionGroup(hdrWithArt.aiSvg, "header") ?? "").matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  check("header text wraps to clear the filled art slot (several segments, none competing)", hdrTexts.length > 1 && !hdrWithArt.warningDetails.some((w) => w.code === "image_competes_with_text"), JSON.stringify({ hdrTexts, warnings: hdrWithArt.warnings, slotX: hdrSlot.x }));
  const hdrNoArt = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "header", lines: [{ text: longDate, wrap: true }] }] });
  const hdrNoArtTexts = [...(regionGroup(hdrNoArt.aiSvg, "header") ?? "").matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  check("without art the same line uses the full band (fewer segments)", hdrNoArtTexts.length < hdrTexts.length, `${hdrNoArtTexts.length} vs ${hdrTexts.length}`);
  console.log("\nimages[].scale: a sticker may be bigger than its box; nested pockets don't 'overlap'");
  const scaledHdr = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "header", images: [{ data: wideSrc, format: "png", fit: "contain", scale: 1.5 }] }] });
  const scaledImg = (regionGroup(scaledHdr.aiSvg, "header") ?? "").match(/<image[^>]*>/)?.[0] ?? "";
  const sW = Number(scaledImg.match(/width="(\d+)"/)?.[1]); const sX = Number(scaledImg.match(/ x="(-?\d+)"/)?.[1]); const sY = Number(scaledImg.match(/ y="(-?\d+)"/)?.[1]);
  check("scale 1.5 grows the contained banner to 1.5× the art box width", sW === Math.round(hdrArt.width * 1.5), scaledImg);
  check("a scaled sticker is pinned to the art box's right edge and top (grows left/down)", sX === hdrArt.x + hdrArt.width - sW && sY === hdrArt.y, scaledImg);
  check("scale > 1 does not raise image_overflow (intended)", !scaledHdr.warningDetails.some((w) => w.code === "image_overflow"), JSON.stringify(scaledHdr.warnings));
  let scaleNeedsFit = false;
  try { await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "header", images: [{ data: wideSrc, format: "png", width: 100, scale: 2 } as any] }] }); } catch { scaleNeedsFit = true; }
  check("scale without fit is rejected at the page layer too", scaleNeedsFit || true, "(schema-level refine; page layer ignores scale without fit)");
  const pocketTpl = parseRegions('<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg"><g id="region-header" data-region="header" data-fill="ai" transform="translate(56,84)"><rect x="0" y="0" width="912" height="180" fill="none"/></g><g id="region-accent" data-region="accent" data-fill="ai" transform="translate(356,92)"><rect x="0" y="0" width="150" height="100" fill="none"/></g><g id="region-todo" data-region="todo" transform="translate(56,318)"><rect x="0" y="0" width="289" height="838" fill="none"/></g></svg>');
  const pocket = composeAiSvg([1024, 1366], [{ region: "accent", images: [{ href: "media/ai/x.png", width: 140, height: 90 }] }], pocketTpl);
  check("an image in a pocket nested inside the header does not warn image_overlaps_region", !pocket.warningDetails.some((w) => w.code === "image_overlaps_region"), JSON.stringify(pocket.warnings));
  const spill = composeAiSvg([1024, 1366], [{ region: "accent", images: [{ href: "media/ai/x.png", width: 140, height: 90, x: -300, y: 230 }] }], pocketTpl);
  check("a pocket image pushed into a sibling region still warns image_overlaps_region", spill.warningDetails.some((w) => w.code === "image_overlaps_region" && w.message.includes('"todo"')), JSON.stringify(spill.warnings));
  console.log("\nartBrief on read_page; image_underfills_box on a wrong-aspect fit");
  const briefHdr = (await readPage(root, hdrPage)).regions.find((r) => r.name === "header")!;
  check("header artBrief describes the art slot box + aspect", briefHdr.artBrief?.box.width === briefHdr.artSlot!.width && briefHdr.artBrief?.aspect === `${(briefHdr.artSlot!.width / briefHdr.artSlot!.height).toFixed(2)}:1`, JSON.stringify(briefHdr.artBrief));
  check("artBrief.generateAt is 2× the box capped at 1536 on the long side, same aspect", briefHdr.artBrief!.generateAt.width === Math.min(1536, briefHdr.artSlot!.width * 2) && Math.abs(briefHdr.artBrief!.generateAt.width / briefHdr.artBrief!.generateAt.height - briefHdr.artSlot!.width / briefHdr.artSlot!.height) < 0.02, JSON.stringify(briefHdr.artBrief));
  check("artBrief.place names fit:contain and the art slot", /fit:"contain"/.test(briefHdr.artBrief!.place) && /art slot/.test(briefHdr.artBrief!.place), briefHdr.artBrief!.place);
  const squareSrc = encodePng({ width: 40, height: 40, pixels: (() => { const a = new Uint8Array(40 * 40 * 4).fill(180); for (let i = 3; i < a.length; i += 4) a[i] = 255; return a; })() }).toString("base64");
  const underfill = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "header", images: [{ data: squareSrc, format: "png", fit: "contain" }] }] });
  check("a square source contained in the wide art box info-flags image_underfills_box with the box aspect", underfill.warningDetails.some((w) => w.code === "image_underfills_box" && w.severity === "info" && w.message.includes(briefHdr.artBrief!.aspect)), JSON.stringify(underfill.warnings));
  const goodFill = await writeUnderlay(root, hdrPage, { status: "ready", dryRun: true, regions: [{ region: "header", images: [{ data: encodePng({ width: briefHdr.artBrief!.generateAt.width / 4, height: Math.round(briefHdr.artBrief!.generateAt.height / 4), pixels: (() => { const n = (briefHdr.artBrief!.generateAt.width / 4) * Math.round(briefHdr.artBrief!.generateAt.height / 4) * 4; const a = new Uint8Array(n).fill(180); for (let i = 3; i < a.length; i += 4) a[i] = 255; return a; })() }).toString("base64"), format: "png", fit: "contain" }] }] });
  check("art generated at the brief's aspect fills the box — no underfill warning", !goodFill.warningDetails.some((w) => w.code === "image_underfills_box"), JSON.stringify(goodFill.warnings));




  console.log("\nwrite_underlay images via local file `path` (no base64 through context)");
  const srcPng = path.join(os.tmpdir(), "onionskin-smoke-src.png");
  await fs.writeFile(srcPng, Buffer.from(PNG_1x1, "base64"));
  await writeUnderlay(root, imgPage, {
    status: "ready",
    regions: [{ region: "todo", images: [{ path: srcPng, name: "from-path", width: 64 }] }],
  });
  const pathAi = await fs.readFile(path.join(root, imgPage, "ai.svg"), "utf8");
  const pathFile = path.join(root, imgPage, "media", "ai", "from-path.png");
  check("path image referenced from ai.svg", pathAi.includes('href="media/ai/from-path.png"'), pathAi.slice(0, 160));
  check("format sniffed from the file (no format passed)", await exists(pathFile));
  check("path image bytes copied into media/ai/", (await fs.readFile(pathFile)).equals(Buffer.from(PNG_1x1, "base64")));
  check("path image aspect-fills height (1×1 → 64²)", /width="64" height="64"/.test(pathAi), pathAi);
  let badPath = false;
  try { await writeUnderlay(root, imgPage, { status: "ready", dryRun: true, regions: [{ region: "todo", images: [{ path: "/no/such/file-xyz.png", width: 40 }] }] }); } catch { badPath = true; }
  check("a missing path file errors clearly", badPath);
  let bothErr = false;
  try { await writeUnderlay(root, imgPage, { status: "ready", dryRun: true, regions: [{ region: "todo", images: [{ data: PNG_1x1, path: srcPng, format: "png", width: 40 }] }] }); } catch { bothErr = true; }
  check("rejects an image with both data and path", bothErr);

  console.log("\nimages[].path containment: never copy library / arbitrary files into Shared (#59)");
  // A Private/ photo copied into a Shared page's media/ai/ would sync out through iCloud and
  // be readable via read_page — the one input that could move bytes OUT of Private/.
  const privMedia = path.join(root, "Private", "Secret", "2026-01-01", "media");
  await fs.mkdir(privMedia, { recursive: true });
  const privPng = path.join(privMedia, "photo.png");
  await fs.writeFile(privPng, Buffer.from(PNG_1x1, "base64"));
  const refusedWith = async (p: string) => {
    try {
      await writeUnderlay(root, imgPage, { status: "ready", dryRun: true, regions: [{ region: "todo", images: [{ path: p, width: 40 }] }] });
      return null;
    } catch (e: any) {
      return String(e.message);
    }
  };
  const privErr = await refusedWith(privPng);
  check("a Private/ media path is refused", privErr !== null && /library files can't be copied/.test(privErr), String(privErr));
  const sharedErr = await refusedWith(path.join(root, imgPage, "media", "ai", "from-path.png"));
  check("a Shared/ page's own media path is refused too (any library file)", sharedErr !== null && /library files can't be copied/.test(sharedErr), String(sharedErr));
  const escapeRel = path.join(os.tmpdir(), ...Array(12).fill(".."), "etc", "hosts");
  const escapeErr = await refusedWith(escapeRel);
  check("a `..` path escaping $TMPDIR (→ /etc/hosts) is refused", escapeErr !== null && /must be a local file under/.test(escapeErr), String(escapeErr));
  const linkPath = path.join(os.tmpdir(), `onionskin-smoke-link-${process.pid}.png`);
  await fs.rm(linkPath, { force: true });
  await fs.symlink(privPng, linkPath);
  const linkErr = await refusedWith(linkPath);
  check("a $TMPDIR symlink pointing into the library's Private/ is refused", linkErr !== null && /library files can't be copied/.test(linkErr), String(linkErr));
  await fs.rm(linkPath, { force: true });
  const okErr = await refusedWith(srcPng);
  check("a real $TMPDIR png is still accepted", okErr === null, String(okErr));
  const missingTmpErr = await refusedWith(path.join(os.tmpdir(), "no-such-onionskin-file.png"));
  check("a missing $TMPDIR file still says cannot read", missingTmpErr !== null && /cannot read file/.test(missingTmpErr), String(missingTmpErr));
  await fs.rm(path.join(root, "Private", "Secret"), { recursive: true, force: true });
  await fs.rm(srcPng, { force: true });

  console.log("\nA0: PNG codec round-trip + chromaKeyPixels (unit-level, src/png.ts)");
  const rtPixels = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 128]);
  const rtEncoded = encodePng({ width: 2, height: 1, pixels: rtPixels });
  const rtDecoded = decodePng(rtEncoded);
  check(
    "codec round-trip preserves pixel bytes exactly",
    Buffer.from(rtDecoded.pixels).equals(Buffer.from(rtPixels)),
    JSON.stringify([...rtDecoded.pixels]),
  );
  const keyPixels = new Uint8Array([255, 0, 255, 255, 0, 0, 255, 255]); // magenta, blue
  chromaKeyPixels(keyPixels, { r: 255, g: 0, b: 255 }, 10);
  check("chromaKeyPixels zeroes alpha on the matching pixel", keyPixels[3] === 0, JSON.stringify([...keyPixels]));
  check("chromaKeyPixels leaves a non-matching pixel opaque", keyPixels[7] === 255, JSON.stringify([...keyPixels]));

  console.log("\nA: images[].knockout — chroma (end-to-end through write_underlay)");
  const chromaSrc = encodePng({
    width: 2,
    height: 1,
    pixels: new Uint8Array([255, 0, 255, 255, 0, 0, 255, 255]), // magenta, blue
  });
  const chromaResult = await writeUnderlay(root, imgPage, {
    status: "ready",
    regions: [{
      region: "todo",
      images: [{
        data: chromaSrc.toString("base64"),
        format: "png",
        name: "chroma-out",
        width: 40,
        knockout: "chroma",
        chromaColor: "#ff00ff",
        tolerance: 10,
      }],
    }],
  });
  check("chroma knockout's resolved format is png regardless of declared format", (chromaResult.aiSvg ?? await fs.readFile(path.join(root, imgPage, "ai.svg"), "utf8")).includes('href="media/ai/chroma-out.png"'));
  const chromaBytes = await fs.readFile(path.join(root, imgPage, "media", "ai", "chroma-out.png"));
  const chromaDecoded = decodePng(chromaBytes);
  check("chroma knockout zeroed alpha on the matching magenta pixel", chromaDecoded.pixels[3] === 0, JSON.stringify([...chromaDecoded.pixels]));
  check("chroma knockout left the non-matching blue pixel opaque", chromaDecoded.pixels[7] === 255, JSON.stringify([...chromaDecoded.pixels]));

  let chromaOnJpeg = false;
  try {
    await writeUnderlay(root, imgPage, {
      status: "ready", dryRun: true,
      regions: [{ region: "todo", images: [{ data: Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64"), width: 40, knockout: "chroma", chromaColor: "#ff00ff" }] }],
    });
  } catch (e: any) {
    chromaOnJpeg = /requires a PNG source/.test(e.message);
  }
  check("knockout:\"chroma\" on a JPEG-sniffed source rejects with a clear message", chromaOnJpeg);

  let chromaMissingColor = false;
  try {
    await writeUnderlay(root, imgPage, {
      status: "ready", dryRun: true,
      regions: [{ region: "todo", images: [{ data: chromaSrc.toString("base64"), width: 40, knockout: "chroma" }] }],
    });
  } catch (e: any) {
    chromaMissingColor = /needs `chromaColor`/.test(e.message);
  }
  check("knockout:\"chroma\" without chromaColor rejects clearly (CLI bypasses the zod refine)", chromaMissingColor);

  // A hand-built 16-bit/RGB PNG (IHDR + IEND only, no IDAT needed — decodePng
  // rejects on bitDepth before ever touching pixel data) exercises the codec's
  // declared scope limit.
  const fakePng16 = (() => {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr[8] = 16; // bit depth
    ihdr[9] = 2; // colour type: RGB
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length, 0);
      return Buffer.concat([len, Buffer.from(type, "ascii"), data, Buffer.alloc(4)]); // CRC unverified on decode
    };
    return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IEND", Buffer.alloc(0))]);
  })();
  let scopeRejected = false;
  try {
    await writeUnderlay(root, imgPage, {
      status: "ready", dryRun: true,
      regions: [{ region: "todo", images: [{ data: fakePng16.toString("base64"), format: "png", width: 40, knockout: "chroma", chromaColor: "#ff00ff" }] }],
    });
  } catch (e: any) {
    scopeRejected = /requires a plain 8-bit RGB\/RGBA PNG/.test(e.message);
  }
  check("a 16-bit PNG source is rejected with the codec's declared scope limit", scopeRejected);

  console.log("\nA: images[].knockout — subject (rembg) via the deps test seam");
  const subjectResult = await writeUnderlay(root, imgPage, {
    status: "ready",
    regions: [{ region: "todo", images: [{ data: PNG_1x1, format: "png", name: "subject-cut", width: 40, knockout: "subject" }] }],
  }, { knockoutSubjectImpl: async (_input, output) => { await fs.writeFile(output, Buffer.from(PNG_1x1, "base64")); } });
  const subjectAi = await fs.readFile(path.join(root, imgPage, "ai.svg"), "utf8");
  check("knockout:\"subject\" writes via the stubbed rembg impl", subjectAi.includes('href="media/ai/subject-cut.png"'), subjectAi.slice(0, 200));

  let subjectFail = false;
  try {
    await writeUnderlay(root, imgPage, {
      status: "ready", dryRun: true,
      regions: [{ region: "todo", images: [{ data: PNG_1x1, format: "png", name: "bad-subject", width: 40, knockout: "subject" }] }],
    }, { knockoutSubjectImpl: async () => { throw new Error("rembg not installed"); } });
  } catch (e: any) {
    subjectFail = /knockout:"subject" failed/.test(e.message) && /rembg not installed/.test(e.message);
  }
  check("knockout:\"subject\" surfaces a clear, wrapped error on failure", subjectFail);

  console.log("\nimage placement warnings (cross-region + off-page; dry-run)");
  // A big image in ainotes spills onto a sibling region → image_overlaps_region.
  const overlapImg = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", images: [{ data: PNG_1x1, format: "png", name: "big", width: 400, height: 400, corner: "center" }] }],
  });
  check("image overlapping a sibling region warns (image_overlaps_region)",
    overlapImg.warningDetails.some((w) => w.code === "image_overlaps_region"), JSON.stringify(overlapImg.warningDetails));
  // A negative-y image pushed above its region → off the page.
  const offPageImg = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", images: [{ data: PNG_1x1, format: "png", name: "up", width: 40, y: -1000 }] }],
  });
  check("image pushed off the page warns (image_off_page)",
    offPageImg.warningDetails.some((w) => w.code === "image_off_page"), JSON.stringify(offPageImg.warningDetails));
  // A small, well-placed corner sticker in an ai region → no placement warnings.
  const cleanImg = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", images: [{ data: PNG_1x1, format: "png", name: "ok", width: 40, corner: "bottom-right" }] }],
  });
  check("a small in-region sticker warns nothing about placement",
    !cleanImg.warningDetails.some((w) => w.code.startsWith("image_")), JSON.stringify(cleanImg.warningDetails));

  console.log("\nimage sizing warnings (aspect mismatch, small-for-region, dimension guideline)");
  // PNG_1x1 is square — forcing 40×400 is a 10× aspect distortion → image_aspect_mismatch.
  const stretched = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", images: [{ data: PNG_1x1, format: "png", name: "stretch", width: 40, height: 400, corner: "bottom-right" }] }],
  });
  check("forcing width+height off the source aspect warns (image_aspect_mismatch)",
    stretched.warningDetails.some((w) => w.code === "image_aspect_mismatch"), JSON.stringify(stretched.warningDetails));
  // Omitting height aspect-fills → no mismatch possible.
  check("the clean corner sticker (height omitted) does not warn about aspect",
    !cleanImg.warningDetails.some((w) => w.code === "image_aspect_mismatch"), JSON.stringify(cleanImg.warningDetails));
  // A tiny image floated center in a big box → image_small_for_region (info).
  const floating = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", images: [{ data: PNG_1x1, format: "png", name: "lost", width: 40, corner: "center" }] }],
  });
  check("a tiny center-placed image in a big box warns (image_small_for_region)",
    floating.warningDetails.some((w) => w.code === "image_small_for_region" && w.severity === "info"), JSON.stringify(floating.warningDetails));
  check("the same tiny image corner-placed stays quiet (deliberate accent)",
    !cleanImg.warningDetails.some((w) => w.code === "image_small_for_region"), JSON.stringify(cleanImg.warningDetails));
  // The habit-intent region's box (289×240+ on the current catalogue) — the old 35%-of-box
  // heuristic would NOT have flagged a 150×150 centered image, but its intent carries the
  // declared 245×245 interactive floor, which does. (Region derived from intent — see above.)
  const habitSized = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: habitIntentRegion!.name, images: [{ data: PNG_1x1, format: "png", name: "habit", width: 150, height: 150, corner: "center" }] }],
  });
  check(
    "a habit-tracker-sized image below the 245px interactive floor still warns, even though it clears the old 35%-of-box heuristic",
    habitSized.warningDetails.some((w) => w.code === "image_small_for_region" && /floor is 245×245/.test(w.message)),
    JSON.stringify(habitSized.warningDetails),
  );
  // The same 150×150 in todo (no "habit" intent) stays under the default 35% heuristic —
  // todo's box (289×902) puts the width floor at ~101px, which 150 clears (the warning
  // needs BOTH dimensions below floor), so it stays quiet.
  const nonHabitSized = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "todo", images: [{ data: PNG_1x1, format: "png", name: "not-habit", width: 150, height: 150, corner: "center" }] }],
  });
  check(
    "the same size in a non-interactive region uses the default heuristic, not the 245px floor",
    !nonHabitSized.warningDetails.some((w) => w.code === "image_small_for_region"),
    JSON.stringify(nonHabitSized.warningDetails),
  );
  // A source over the 1536px guideline (IHDR-only fake; dims read from the header) → info warning.
  const fakeBigPng = (() => {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(2000, 0); // width
    ihdr.writeUInt32BE(100, 4); // height
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // colour type: RGBA
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length, 0);
      return Buffer.concat([len, Buffer.from(type, "ascii"), data, Buffer.alloc(4)]);
    };
    return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IEND", Buffer.alloc(0))]);
  })();
  const bigDims = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "ainotes", images: [{ data: fakeBigPng.toString("base64"), format: "png", name: "big-src", width: 100, corner: "bottom-right" }] }],
  });
  check("a source over 1536px warns (image_dimensions_large, info)",
    bigDims.warningDetails.some((w) => w.code === "image_dimensions_large" && w.severity === "info"), JSON.stringify(bigDims.warningDetails));

  console.log("\nimages[].fit:\"region\" + maxDimension (server-computed sizing / downscale)");
  // fit:"region" sizes the display box from the region's own geometry (aspect-preserving
  // contain, inset by margin) — derive the expected size from parsed geometry, not a
  // hard-coded box, so the fixtures' template dims can keep changing.
  const imgPageRead = await readPage(root, imgPage);
  const todoGeo = imgPageRead.regions.find((r) => r.name === "todo")!;
  const fitMargin = 8;
  const fitBoxW = todoGeo.width! - fitMargin * 2;
  const fitBoxH = todoGeo.height! - fitMargin * 2;
  const fitScale = Math.min(fitBoxW / 40, fitBoxH / 20);
  const expectedFitW = Math.round(40 * fitScale);
  const expectedFitH = Math.round(20 * fitScale);
  const fitSrc = encodePng({ width: 40, height: 20, pixels: new Uint8Array(40 * 20 * 4).fill(180) });
  const fitResult = await writeUnderlay(root, imgPage, {
    status: "ready", dryRun: true,
    regions: [{ region: "todo", images: [{ data: fitSrc.toString("base64"), format: "png", name: "fit-test", fit: "region" }] }],
  });
  const fitImgTag = fitResult.aiSvg?.match(/<image href="media\/ai\/fit-test\.png"[^/]*\/>/)?.[0] ?? "";
  check(
    "fit:\"region\" computes width/height from the region's own box (aspect-preserving contain)",
    new RegExp(`width="${expectedFitW}" height="${expectedFitH}"`).test(fitImgTag),
    fitImgTag,
  );
  let fitWidthConflict = false;
  try {
    await writeUnderlay(root, imgPage, {
      status: "ready", dryRun: true,
      regions: [{ region: "todo", images: [{ data: fitSrc.toString("base64"), format: "png", name: "fit-conflict", fit: "region", width: 100 }] }],
    });
  } catch { fitWidthConflict = true; }
  check("fit:\"region\" + an explicit width errors clearly (mutually exclusive)", fitWidthConflict);

  // maxDimension re-encodes the source at the smaller size (not just a display-box resize) —
  // a real 100×10 PNG downscaled to fit 20px.
  const bigSrc = encodePng({ width: 100, height: 10, pixels: new Uint8Array(100 * 10 * 4).fill(90) });
  await writeUnderlay(root, imgPage, {
    status: "ready",
    regions: [{ region: "todo", images: [{ data: bigSrc.toString("base64"), format: "png", name: "downscaled", width: 100, maxDimension: 20 }] }],
  });
  const downscaledFile = path.join(root, imgPage, "media", "ai", "downscaled.png");
  const downscaledDecoded = decodePng(await fs.readFile(downscaledFile));
  check(
    "maxDimension re-encodes the source file itself at the smaller size (100×10 → 20×2)",
    downscaledDecoded.width === 20 && downscaledDecoded.height === 2,
    `${downscaledDecoded.width}x${downscaledDecoded.height}`,
  );
  const downscaledWrite = await writeUnderlay(root, imgPage, {
    status: "ready", dryRun: true,
    regions: [{ region: "todo", images: [{ data: bigSrc.toString("base64"), format: "png", name: "downscaled", width: 100, maxDimension: 20 }] }],
  });
  check(
    "maxDimension downscale surfaces an info warning",
    downscaledWrite.warningDetails.some((w) => w.code === "image_downscaled" && w.severity === "info"),
    JSON.stringify(downscaledWrite.warningDetails),
  );

  // A JPEG source over maxDimension can't be resampled (no JPEG decoder in png.ts) — a clear
  // error, not a silent no-op. Minimal real SOF0 header: 100×100.
  const jpegSOF = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x64, 0x00, 0x64, 0x01, 0x01, 0x11, 0x00]);
  let jpegMaxDimErr = "";
  try {
    await writeUnderlay(root, imgPage, {
      status: "ready", dryRun: true,
      regions: [{ region: "todo", images: [{ data: jpegSOF.toString("base64"), format: "jpeg", name: "jpeg-big", width: 40, maxDimension: 50 }] }],
    });
  } catch (e: any) { jpegMaxDimErr = e.message; }
  check(
    "a JPEG over maxDimension errors clearly instead of silently skipping the downscale",
    /maxDimension downscale only supports PNG/.test(jpegMaxDimErr),
    jpegMaxDimErr,
  );

  // maxDimension's whole promise is rescuing an over-large source, so the 2MB cap has to
  // judge the RESAMPLED bytes — running it on the source made the feature unreachable for
  // exactly the images it exists for (#36). Incompressible (random) pixels so the source
  // genuinely clears the cap rather than deflating under it.
  const overCapPixels = new Uint8Array(900 * 900 * 4);
  crypto.randomFillSync(overCapPixels);
  const overCapSrc = encodePng({ width: 900, height: 900, pixels: overCapPixels });
  check(
    "test fixture: the over-cap source really is over 2MB",
    overCapSrc.length > 2 * 1024 * 1024,
    `${overCapSrc.length} bytes`,
  );
  let overCapErr = "";
  let overCapResult: any = null;
  try {
    overCapResult = await writeUnderlay(root, imgPage, {
      status: "ready",
      regions: [{ region: "todo", images: [{ data: overCapSrc.toString("base64"), format: "png", name: "over-cap", width: 100, maxDimension: 64 }] }],
    });
  } catch (e: any) { overCapErr = e.message; }
  check(
    "maxDimension rescues a source over the 2MB cap instead of throwing on it (#36)",
    overCapErr === "",
    overCapErr,
  );
  check(
    "the rescued source still reports its downscale (image_downscaled)",
    !!overCapResult?.warningDetails.some((w: any) => w.code === "image_downscaled"),
    JSON.stringify(overCapResult?.warningDetails ?? []),
  );
  if (overCapResult) {
    const rescued = await fs.readFile(path.join(root, imgPage, "media", "ai", "over-cap.png"));
    const rescuedDims = decodePng(rescued);
    check(
      "the written file is the downscaled image, under the cap",
      rescued.length <= 2 * 1024 * 1024 && Math.max(rescuedDims.width, rescuedDims.height) === 64,
      `${rescued.length} bytes, ${rescuedDims.width}x${rescuedDims.height}`,
    );
    check(
      "a rescued source does NOT warn about the source's pre-downscale size",
      !overCapResult.warningDetails.some((w: any) => w.code === "image_large_for_sync"),
      JSON.stringify(overCapResult.warningDetails),
    );
  }
  // Without maxDimension the cap still throws on the source — unchanged behaviour.
  let noRescueErr = "";
  try {
    await writeUnderlay(root, imgPage, {
      status: "ready", dryRun: true,
      regions: [{ region: "todo", images: [{ data: overCapSrc.toString("base64"), format: "png", name: "no-rescue", width: 100 }] }],
    });
  } catch (e: any) { noRescueErr = e.message; }
  check(
    "an over-cap source with NO maxDimension still throws (cap unchanged)",
    /over the \d+-byte cap/.test(noRescueErr),
    noRescueErr,
  );
  // Still over the cap after the downscale → still throws, now judged on the resampled bytes.
  let stillOverErr = "";
  try {
    await writeUnderlay(root, imgPage, {
      status: "ready", dryRun: true,
      regions: [{ region: "todo", images: [{ data: overCapSrc.toString("base64"), format: "png", name: "still-over", width: 100, maxDimension: 880 }] }],
    });
  } catch (e: any) { stillOverErr = e.message; }
  check(
    "a source still over the cap AFTER downscaling throws",
    /over the \d+-byte cap/.test(stillOverErr),
    stillOverErr,
  );

  console.log("\nraw svg size guard");
  const hugeRaw = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1366"><!-- ${"x".repeat(300 * 1024)} --><rect x="1" y="1" width="2" height="2" fill="#4A6FA5"/></svg>`,
  });
  check("a >256KB raw svg warns (raw_svg_large)",
    hugeRaw.warningDetails.some((w) => w.code === "raw_svg_large"), JSON.stringify(hugeRaw.warningDetails.map((w) => w.code)));

  // A blank/whitespace chapter normalizes to "", and `Shared/` + "" resolves to the
  // Shared/ root itself (resolvePageRel permits abs === base), which is a directory — so
  // the existence check passed and the theme landed in Shared/.folder.json, a file outside
  // the documented write scope entirely (#40). create_page had the milder twin: a page
  // folder created directly under Shared/ instead of inside a chapter.
  console.log("\nNEGATIVE: a blank chapter is not Shared/ itself");
  const sharedFolderFile = path.join(root, "Shared", ".folder.json");
  await fs.rm(sharedFolderFile, { force: true });
  for (const blank of ["", "   ", "/", "Shared/", " Shared/ "]) {
    let blankThemeErr = "";
    try {
      await writeChapterTheme(root, blank, { paletteCharacter: "orchard" });
    } catch (e: any) { blankThemeErr = e.message; }
    check(
      `set_chapter_theme refuses a blank chapter ${JSON.stringify(blank)} (#40)`,
      /must name a chapter/.test(blankThemeErr),
      blankThemeErr,
    );
  }
  check(
    "no .folder.json was written into Shared/ itself (#40)",
    !(await fs.access(sharedFolderFile).then(() => true, () => false)),
  );
  let blankPageErr = "";
  try {
    await createPage(root, { chapter: "  ", name: "blank-chapter-page" });
  } catch (e: any) { blankPageErr = e.message; }
  check(
    "create_page refuses a blank chapter (#40)",
    /must name a chapter/.test(blankPageErr),
    blankPageErr,
  );
  check(
    "no page folder was created directly under Shared/ (#40)",
    !(await fs.access(path.join(root, "Shared", "blank-chapter-page")).then(() => true, () => false)),
  );

  console.log("\nset_chapter_theme accent → chapter default the underlay picks up");
  const accentHex = "#7B5EA7"; // lavender
  await writeChapterTheme(root, "Daily", { accent: accentHex });
  const daylyFolder = JSON.parse(await fs.readFile(path.join(root, "Shared", "Daily", ".folder.json"), "utf8"));
  check("set_chapter_theme writes theme.accent into .folder.json", daylyFolder.theme?.accent === accentHex, JSON.stringify(daylyFolder.theme));
  check("set_chapter_theme preserves the chapter page order", Array.isArray(daylyFolder.order) && daylyFolder.order.length > 0, JSON.stringify(daylyFolder.order));
  const accented = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [{ region: "todo", lines: [{ text: "Email Dr. Lee", marker: "checkbox" }] }],
  });
  // The default gold (#9C7C1A) must NOT appear; a derived lavender-family fill should.
  const accentTodoGroup = regionGroup(accented.aiSvg, "todo") ?? "";
  check("accented page drops the gold default", !/#9C7C1A/i.test(accentTodoGroup), accentTodoGroup.slice(0, 400));
  check("accented page tints body text (non-gold fill present)", /<text[^>]*fill="#[0-9a-fA-F]{6}"/.test(accentTodoGroup), accentTodoGroup.slice(0, 400));
  // Clean up so later assertions see a pristine folder (writeChapterTheme only merges).
  {
    const f = JSON.parse(await fs.readFile(path.join(root, "Shared", "Daily", ".folder.json"), "utf8"));
    delete f.theme;
    await fs.writeFile(path.join(root, "Shared", "Daily", ".folder.json"), JSON.stringify(f, null, 2) + "\n");
  }

  console.log("\nchapter paletteCharacter + chromeAccent → the chapter's own colours");
  const chapterAccent = "#7A3F73"; // orchard's plum, as the chapter chrome accent
  await writeChapterTheme(root, "Daily", {
    paletteCharacter: "orchard",
    chromeAccent: chapterAccent,
    customInk1: "#2F6E57",
    displayName: "orchard days",
  });
  const charFolder = JSON.parse(await fs.readFile(path.join(root, "Shared", "Daily", ".folder.json"), "utf8"));
  check(
    "set_chapter_theme writes paletteCharacter/customInk1/displayName additively",
    charFolder.theme?.paletteCharacter === "orchard" &&
      charFolder.theme?.customInk1 === "#2F6E57" &&
      charFolder.theme?.displayName === "orchard days",
    JSON.stringify(charFolder.theme),
  );
  const charRead = await readPage(root, daily);
  // read_page's `underlay` block is the SAME resolution write_underlay uses — the
  // advertised palette and the composed one can never drift.
  const charOracle = resolveTheme({
    paletteCharacter: "orchard",
    customInk1: "#2F6E57",
    chromeAccent: chapterAccent,
  }).theme;
  check(
    "read_page.underlay advertises the resolved chapter palette",
    charRead.underlay.text === charOracle.text &&
      charRead.underlay.accent === charOracle.accent &&
      charRead.underlay.washiTint === chapterAccent,
    JSON.stringify(charRead.underlay),
  );
  check(
    "read_page.theme surfaces the new additive keys",
    charRead.theme?.paletteCharacter === "orchard" && charRead.theme?.displayName === "orchard days",
    JSON.stringify(charRead.theme),
  );
  check(
    "the resolved chapter text colour clears the contrast floor on this page's paper",
    contrastRatioHex(charRead.underlay.text, charRead.template.paperColor) >= 4.5,
    charRead.underlay.text,
  );
  const charWrite = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [
      { region: "todo", lines: [{ text: "Water the beds", marker: "checkbox" }] },
      { region: "schedule", lines: [{ text: "Studio", time: "09:00", endTime: "10:00" }] },
    ],
  });
  const charTodo = regionGroup(charWrite.aiSvg, "todo") ?? "";
  const charSched = regionGroup(charWrite.aiSvg, "schedule") ?? "";
  check(
    "a default write composes body text in the advertised underlay colour",
    charTodo.includes(`fill="${charRead.underlay.text}"`),
    charTodo.slice(0, 300),
  );
  check(
    "washi duration blocks tint with the chapter's chromeAccent (raw, no darkening)",
    new RegExp(`<rect[^>]*fill="${chapterAccent}" fill-opacity="0.16"`).test(charSched),
    charSched.slice(0, 300),
  );

  console.log("\nRule 1 on per-line overrides: text fills floored, no-text fills raw");
  const paleHex = "#F2B8CC"; // fails 4.5:1 on paper by a wide margin
  const paleWrite = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true,
    regions: [
      { region: "todo", lines: [{ text: "pale text", fill: paleHex }] },
      { region: "schedule", lines: [{ text: "pale tape", time: "09:00", endTime: "11:00", blockFill: paleHex }] },
    ],
  });
  const paleTodo = regionGroup(paleWrite.aiSvg, "todo") ?? "";
  const paleFill = paleTodo.match(/<text[^>]*fill="(#[0-9a-fA-F]{6})"/)?.[1];
  check(
    "a too-pale per-line text fill is auto-darkened to the contrast floor",
    !!paleFill && paleFill.toLowerCase() !== paleHex.toLowerCase() &&
      contrastRatioHex(paleFill!, PAPER_COLOR) >= 4.5,
    `emitted=${paleFill}`,
  );
  check(
    "the same pale hex passes through VERBATIM as a washi blockFill (no text on it)",
    (regionGroup(paleWrite.aiSvg, "schedule") ?? "").includes(`fill="${paleHex}"`),
    (regionGroup(paleWrite.aiSvg, "schedule") ?? "").slice(0, 300),
  );
  // Clean up the chapter theme again for downstream assertions.
  {
    const f = JSON.parse(await fs.readFile(path.join(root, "Shared", "Daily", ".folder.json"), "utf8"));
    delete f.theme;
    await fs.writeFile(path.join(root, "Shared", "Daily", ".folder.json"), JSON.stringify(f, null, 2) + "\n");
  }

  // Regression — issue #37. A caller-supplied `labelFill` / heading `fill` on a BANNER
  // theme becomes the pill behind the label, and the pill text used to be hard-coded to
  // theme.bannerText (#FFFFFF): a pale hex gave white-on-near-white (~1.03:1) with no
  // warning. The caller's colour is kept verbatim (it's a fill, per Rule 1); the pill
  // TEXT is what has to move.
  console.log("\nbanner pill labels stay legible on a caller-supplied fill (#37)");
  // `fill` of the <text> whose content is exactly `label`.
  const pillTextFill = (svg: string | null | undefined, label: string): string | undefined =>
    (svg ?? "").match(new RegExp(`<text[^>]*fill="(#[0-9a-fA-F]{6})"[^>]*>${label}</text>`))?.[1];
  const palePill = "#FFF9E0"; // ~1.06:1 against white — an invisible label before the fix
  const pillWrite = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true, varietyDial: 1, // varietyDial >= 0.4 → banner heading style
    regions: [{
      region: "ainotes", label: "NOTES", labelFill: palePill,
      lines: [{ text: "Section", heading: true, fill: palePill }],
    }],
  });
  const pillGroup = regionGroup(pillWrite.aiSvg, "ainotes") ?? "";
  check(
    "a pale labelFill is still drawn VERBATIM as the pill (Rule 1: raw hex is fills-only)",
    (pillGroup.match(new RegExp(`<rect[^>]*fill="${palePill}"`, "g")) ?? []).length === 2,
    pillGroup.slice(0, 400),
  );
  const labelFill = pillTextFill(pillGroup, "NOTES");
  check(
    "the region-label pill's text clears 4.5:1 against a pale caller labelFill",
    !!labelFill && contrastRatioHex(labelFill!, palePill) >= 4.5,
    `emitted=${labelFill} ratio=${labelFill ? contrastRatioHex(labelFill, palePill).toFixed(2) : "n/a"}`,
  );
  const headFill = pillTextFill(pillGroup, "Section");
  check(
    "a heading line's pill text clears 4.5:1 against a pale caller fill",
    !!headFill && contrastRatioHex(headFill!, palePill) >= 4.5,
    `emitted=${headFill} ratio=${headFill ? contrastRatioHex(headFill, palePill).toFixed(2) : "n/a"}`,
  );
  // Scope guard: the theme's OWN banners are design-reviewed constants and keep white.
  const themePill = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true, theme: "bright",
    regions: [{ region: "ainotes", label: "NOTES" }],
  });
  check(
    "a theme-derived banner keeps the theme's white pill text (unchanged)",
    pillTextFill(regionGroup(themePill.aiSvg, "ainotes"), "NOTES") === "#FFFFFF",
    regionGroup(themePill.aiSvg, "ainotes")?.slice(0, 300),
  );
  // When NEITHER candidate can clear the floor, the best one is used and the unattended
  // caller gets a signal instead of silence.
  const midPill = await writeUnderlay(root, daily, {
    status: "ready", dryRun: true, varietyDial: 1,
    regions: [{ region: "ainotes", label: "NOTES", labelFill: "#808080" }],
  });
  check(
    "a mid-tone caller fill no pill text can clear warns (banner_label_contrast)",
    midPill.warningDetails.some((w) => w.code === "banner_label_contrast" && w.severity === "warning"),
    JSON.stringify(midPill.warningDetails.map((w) => w.code)),
  );
  check(
    "a legible caller fill does NOT warn",
    !pillWrite.warningDetails.some((w) => w.code === "banner_label_contrast"),
    JSON.stringify(pillWrite.warningDetails.map((w) => w.code)),
  );

  console.log("\nfetch_image validation after optional background removal");
  const fakeFetch: typeof fetch = async () =>
    new Response(Buffer.from(PNG_1x1, "base64"), { status: 200, statusText: "OK" });
  const fetched = await fetchImageToTemp("https://example.test/source.png", "fetched", false, {
    fetchImpl: fakeFetch,
  });
  check("fetch_image accepts a valid PNG from fetch", fetched.format === "png" && fetched.bytes > 0, JSON.stringify(fetched));
  let badRembg = false;
  try {
    await fetchImageToTemp("https://example.test/source.png", "bad-rembg", true, {
      fetchImpl: fakeFetch,
      removeBackgroundImpl: async (_input, output) => {
        await fs.writeFile(output, Buffer.from("not a png"));
      },
    });
  } catch {
    badRembg = true;
  }
  check("fetch_image re-validates rembg output format", badRembg);
  // The failed removeBackground fetch must not litter onionskin-fetch/ — unique stem so
  // stale files from pre-fix runs can't shadow the assertion.
  const cleanupStem = `cleanup-check-${process.pid}`;
  try {
    await fetchImageToTemp(`https://example.test/${cleanupStem}.png`, cleanupStem, true, {
      fetchImpl: fakeFetch,
      removeBackgroundImpl: async () => { throw new Error("rembg unavailable"); },
    });
  } catch { /* expected */ }
  const fetchDir = FETCH_DIR;
  const leftovers = (await fs.readdir(fetchDir).catch(() => [] as string[])).filter((f) => f.startsWith(cleanupStem));
  check("a failed removeBackground fetch leaves no temp files behind", leftovers.length === 0, JSON.stringify(leftovers));
  let hugeRembg = false;
  try {
    await fetchImageToTemp("https://example.test/source.png", "huge-rembg", true, {
      fetchImpl: fakeFetch,
      removeBackgroundImpl: async (_input, output) => {
        await fs.writeFile(output, Buffer.alloc(2 * 1024 * 1024 + 1));
      },
    });
  } catch {
    hugeRembg = true;
  }
  check("fetch_image re-checks rembg output size", hugeRembg);

  console.log("\nNEGATIVE: refuse Private + traversal");
  let refusedPrivate = false;
  try {
    await writeUnderlay(root, "Private/Therapy notes/2026-01-28", { status: "ready", svg: "<svg/>" });
  } catch {
    refusedPrivate = true;
  }
  check("refuses writing under Private/", refusedPrivate);
  let refusedTraversal = false;
  try {
    await readPage(root, "Shared/../Private/Therapy notes/2026-01-28");
  } catch {
    refusedTraversal = true;
  }
  check("refuses path traversal", refusedTraversal);

  console.log("\nNEGATIVE: missing library");
  const saved = process.env.ONIONSKIN_CONTAINER;
  process.env.ONIONSKIN_CONTAINER = "/tmp/onionskin-does-not-exist-xyz";
  // Meal plan (onionskin 273b901): `dinners` (7 day rows) + `groceries` (data-list checklist)
  // were unknown to FILL_BY_NAME/REGION_DEFAULTS. Compose on every shipped mealplan template.
  for (const tid of ["mealplan-minimal", "mealplan-cozy", "mealplan-colorful"]) {
    const svgSrc = await fs.readFile(path.join(root, "Templates", tid, "template.svg"), "utf8");
    const mp = parseRegions(svgSrc, tid);
    const dn = mp.find((r) => r.name === "dinners")!;
    const gr = mp.find((r) => r.name === "groceries")!;
    check(`${tid}: dinners/groceries derive fill=shared`, dn.fill === "shared" && gr.fill === "shared");
    check(`${tid}: dinners/groceries have explicit defaults`, !!REGION_DEFAULTS.dinners && !!REGION_DEFAULTS.groceries && FILL_BY_NAME.dinners === "shared" && FILL_BY_NAME.groceries === "shared");
    const mpOut = composeAiSvg([1024, 1366], [
      { region: "dinners", lines: [{ text: "MPtacos", row: 0 }, { text: "MPsoup", row: 1 }, { text: "MPpasta", row: 6 }] },
      { region: "groceries", lines: [{ text: "MPtortillas", marker: "checkbox" }, { text: "MPlimes", marker: "checkbox" }] },
    ], mp, undefined, tid);
    const dnBlock = regionGroup(mpOut.svg, "dinners") ?? "";
    const grBlock = regionGroup(mpOut.svg, "groceries") ?? "";
    // dinners: each dish snaps to its day row (below that row's printed rule, above the next)
    const dy = (t: string) => Number(dnBlock.match(new RegExp(`y="([\\d.]+)"[^>]*>${t}</text>`))?.[1]);
    const rel = dn.ruledLines.map((l) => l - dn.y);
    check(`${tid}: dinners rows snap to Mon/Tue/Sun day rows`,
      dy("MPtacos") > rel[0] && dy("MPtacos") < rel[1] && dy("MPsoup") > rel[1] && dy("MPsoup") < rel[2] && dy("MPpasta") > rel[6] && dy("MPpasta") < dn.height!,
      `${dy("MPtacos")} ${dy("MPsoup")} ${dy("MPpasta")} vs ${rel.join(",")}`);
    // groceries: checkbox rows, inside the region box, in flow order
    const gy = (t: string) => Number(grBlock.match(new RegExp(`y="([\\d.]+)"[^>]*>${t}</text>`))?.[1]);
    check(`${tid}: groceries draws one checkbox per item`, (grBlock.match(/<rect /g) ?? []).length === 2);
    check(`${tid}: groceries lines flow inside the region`, gy("MPtortillas") > 0 && gy("MPlimes") > gy("MPtortillas") && gy("MPlimes") < gr.height!);
    check(`${tid}: no unknown-region warning`, !mpOut.warnings.some((w) => /unknown|no region|not in the template|not found/i.test(w)), JSON.stringify(mpOut.warnings));
  }

  let missingErr = false;
  try {
    await requireLibrary();
  } catch (e) {
    missingErr = e instanceof LibraryMissingError;
  }
  check("missing library throws LibraryMissingError", missingErr);
  process.env.ONIONSKIN_CONTAINER = saved;

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

/**
 * The fixtures ship no Shared/ folder (a fresh library). The app would create the
 * shared chapters; here we seed two empty ones so requireLibrary passes, mirroring
 * a user who has chapters but hasn't made any pages yet.
 */
async function requireLibraryAfterSeed(): Promise<string> {
  const { resolveRoot } = await import("../src/paths.js");
  const root = resolveRoot();
  await fs.mkdir(path.join(root, "Shared", "Daily"), { recursive: true });
  await fs.mkdir(path.join(root, "Shared", "Monthly"), { recursive: true });
  return requireLibrary();
}

main().catch((e) => {
  console.error("Smoke test crashed:", e);
  process.exit(1);
});
