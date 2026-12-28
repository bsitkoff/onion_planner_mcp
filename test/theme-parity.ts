// Regression (#63): the MCP and the app's on-device composer must resolve a chapter's
// underlay theme by the same rule (app: Features/OnDeviceAI/UnderlayTheme.swift).
//  - A chapter's harmony applies, except `seasonal` on a month chapter and `match`/`complement`
//    on a colourless template: those keep the chapter's own inks (shared cases below).
//  - The default varietyDial is 0.6, not 0.5.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveThemeInput } from '../src/page.js';
import { resolveTheme } from '../src/svg.js';
import { contrastRatioHex, hexToHsl } from '../src/color.js';

async function chapter(folder: Record<string, unknown>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'onion-theme-'));
  const ch = path.join(root, 'Shared', 'Ch');
  await fs.mkdir(path.join(ch, 'p'), { recursive: true });
  await fs.writeFile(path.join(ch, '.folder.json'), JSON.stringify(folder));
  return path.join(ch, 'p');
}

test('paletteCharacter chapter keeps its harmony + varietyDial (PT Home Program case)', async () => {
  const page = await chapter({ theme: { paletteCharacter: 'orchard', harmony: 'seasonal', varietyDial: 0.9 } });
  const t = await resolveThemeInput(page, null, {});
  assert.equal(t.harmony, 'seasonal');
  assert.equal(t.varietyDial, 0.9);
});

test('month chapter drops only harmony "seasonal" (and stays on its month inks)', async () => {
  const page = await chapter({ month: 7, year: 2026, theme: { harmony: 'seasonal', varietyDial: 0.9 } });
  const t = await resolveThemeInput(page, null, {});
  assert.equal(t.harmony, undefined);
  assert.equal(t.varietyDial, undefined);
  assert.equal(t.monthlyMonth, 7);
});

test('month chapter keeps a non-seasonal harmony', async () => {
  const page = await chapter({ month: 7, year: 2026, theme: { harmony: 'warm', varietyDial: 0.2 } });
  const t = await resolveThemeInput(page, null, {});
  assert.equal(t.harmony, 'warm');
  assert.equal(t.varietyDial, 0.2);
});

test('default varietyDial is 0.6, matching the app', () => {
  const pal = ['#C8553D', '#2E7C82', '#F2B8CC'];
  assert.deepEqual(
    resolveTheme({ harmony: 'match', templatePalette: pal, month: 3 }).theme,
    resolveTheme({ harmony: 'match', varietyDial: 0.6, templatePalette: pal, month: 3 }).theme,
  );
});

// The rule itself lives in the app's design/FORMAT.md §4; both writers read these cases.
const FIXTURE = path.join(
  process.env.ONIONSKIN_APP_REPO ?? path.resolve(process.cwd(), '..', 'onionskin'),
  'Onionskin/Tests/Fixtures/theme-parity.json',
);
const fixture = await fs.readFile(FIXTURE, 'utf8').then(JSON.parse, () => null);

test('shared theme fixture is present', { skip: !fixture && 'app checkout has no theme-parity.json' }, () => {
  assert.ok(fixture.cases.length >= 10);
});
for (const c of fixture?.cases ?? []) {
  test(`shared fixture: ${c.name}`, async () => {
    const page = await chapter({ theme: c.theme, ...(c.month ? { year: 2026, month: c.month } : {}) });
    const fill = c.neutralTemplate ? '#FBFAF7' : fixture.templateColor;
    const template = `<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><rect width="5" height="5" fill="${fill}"/></svg>`;
    const input = await resolveThemeInput(page, template, {});
    assert.equal(input.harmony ?? 'ink', c.expect);
    if (c.expect === 'ink') {
      // Painted from the chapter's own inks: the same as if harmony and variety were never set.
      const { harmony: _h, varietyDial: _v, ...own } = input;
      assert.deepEqual(resolveTheme(input).theme, resolveTheme(own).theme);
    }
  });
}

test('a per-call harmony keeps the chapter varietyDial', async () => {
  const page = await chapter({ theme: { paletteCharacter: 'orchard', varietyDial: 0.2 } });
  const t = await resolveThemeInput(page, null, { harmony: 'warm' });
  assert.equal(t.harmony, 'warm');
  assert.equal(t.varietyDial, 0.2);
});

// Issue #73: the smaller differences left after #63. App side: TemplatePalette.dominantHue
// (UnderlayTheme.swift), LibraryStore.underlayTarget, FolderNode.isMonthChapter.
const svgOf = (...fills: string[]) =>
  `<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg">${fills
    .map((f) => `<rect width="5" height="5" fill="${f}"/>`).join('')}</svg>`;

for (const harmony of ['match', 'complement'] as const) {
  test(`${harmony} on a template with only pale pastels keeps the chapter inks`, async () => {
    const page = await chapter({ theme: { paletteCharacter: 'orchard', harmony, varietyDial: 0.9 } });
    // Saturated enough, but lighter than the app's 0.72 lightness limit.
    const t = await resolveThemeInput(page, svgOf('#F2B8CC', '#F1E4C2'), {});
    assert.equal(t.harmony, undefined);
    assert.deepEqual(resolveTheme(t).theme, resolveTheme({ paletteCharacter: 'orchard' }).theme);
  });
}

test('one mid-toned color among pastels is enough for match', async () => {
  const page = await chapter({ theme: { harmony: 'match' } });
  assert.equal((await resolveThemeInput(page, svgOf('#F2B8CC', '#5E8C5A'), {})).harmony, 'match');
});

test('a dim color the app counts is harmonised to, not swapped for the sticker palette', async () => {
  // saturation 0.21, lightness 0.24: colored to the app, near-grey by the raw channel spread
  const page = await chapter({ theme: { harmony: 'match' } });
  const t = await resolveThemeInput(page, svgOf('#4A3D30'), {});
  assert.equal(t.harmony, 'match');
  assert.deepEqual(t.templatePalette, ['#4a3d30']);
  assert.deepEqual(resolveTheme(t).warnings, []);
});

test('a per-call match on a pastel template still applies', async () => {
  const page = await chapter({ theme: {} });
  const t = await resolveThemeInput(page, svgOf('#F2B8CC'), { harmony: 'match' });
  assert.equal(t.harmony, 'match');
  assert.deepEqual(t.templatePalette, ['#f2b8cc']);
});

async function pageNamed(folder: Record<string, unknown>, name: string): Promise<string> {
  const page = path.join(path.dirname(await chapter(folder)), name);
  await fs.mkdir(page);
  return page;
}

test("seasonal uses the page's month, not today's", async () => {
  const theme = { harmony: 'seasonal' };
  const seen = new Set<string>();
  for (const [name, month] of [['2026-01-15', 1], ['2026-04-15', 4], ['2026-07-15', 7], ['2026-10-15', 10]] as const) {
    const t = await resolveThemeInput(await pageNamed({ theme }, name), svgOf('#5E8C5A'), {});
    assert.equal(t.month, month);
    seen.add(resolveTheme(t).theme.accent);
  }
  assert.equal(seen.size, 4); // whatever today is, each season paints differently
});

test("a per-call seasonal uses the page's month too", async () => {
  const t = await resolveThemeInput(await pageNamed({}, '2026-04-15'), null, { harmony: 'seasonal' });
  assert.equal(t.month, 4);
});

test('seasonal falls back to today on a page without a plain date name, as in the app', async () => {
  for (const name of ['packing-list', '2026-04-15-2', '2026-13-01']) {
    const t = await resolveThemeInput(await pageNamed({ theme: { harmony: 'seasonal' } }, name), null, {});
    assert.equal(t.month, undefined, name);
  }
});

test('a chapter with a month but no year is an ordinary chapter', async () => {
  const theme = { paletteCharacter: 'orchard', harmony: 'seasonal' };
  const t = await resolveThemeInput(await pageNamed({ month: 7, theme }, '2026-01-15'), null, {});
  assert.equal(t.monthlyMonth, undefined);
  assert.equal(t.harmony, 'seasonal');
  assert.equal(t.month, 7); // the app takes the chapter's month before the page's
});

test('without a year, the chapter paints from its own inks', async () => {
  const page = await chapter({ month: 7, theme: { paletteCharacter: 'orchard' } });
  assert.deepEqual(
    resolveTheme(await resolveThemeInput(page, null, {})).theme,
    resolveTheme({ paletteCharacter: 'orchard' }).theme,
  );
});

// The app paints `warm`, `cool` and `seasonal` from a fixed hue, whatever the template's colors
// are: UnderlayThemeResolver.themedHue, and MonthlyInkHarmony.seasonHue for the seasons.
type FixedHarmony = 'warm' | 'cool' | 'seasonal';
function paintsFrom(harmony: FixedHarmony, month: number, hue: number): void {
  for (const templatePalette of [['#5E8C5A'], ['#C0374F', '#2E7C82'], []]) {
    const { theme, warnings } = resolveTheme({ harmony, month, varietyDial: 1, templatePalette });
    const near = (hex: string, want: number) => {
      const off = Math.abs(((hexToHsl(hex).h - want + 540) % 360) - 180);
      assert.ok(off <= 2, `${hex} is ${off.toFixed(1)} degrees from ${want % 360}`);
    };
    near(theme.text, hue);
    near(theme.accent, hue);
    near(theme.serif, hue + 30); // the app's secondary
    theme.banners.forEach((b, i) => near(b, hue + [0, 30, 180][i]));
    assert.equal(theme.banners.length, 3);
    assert.deepEqual(warnings, []); // the template plays no part, so nothing fell back
    // White labels sit on the banner pills; text sits on paper.
    for (const b of theme.banners) assert.ok(contrastRatioHex(b, '#FFFFFF') >= 4.5, `pill ${b}`);
    for (const t of [theme.text, theme.serif, theme.accent]) {
      assert.ok(contrastRatioHex(t, '#FFFEFB') >= 4.5, `text ${t}`);
    }
    // The app's mutedText (#170): no strong yellow or olive in the 35-90 degree band.
    for (const c of [theme.serif, ...theme.banners]) {
      const { h, s } = hexToHsl(c);
      assert.ok(h < 35 || h > 90 || s <= 0.28, `${c} reads as mustard`);
    }
  }
}

const SEASON_HUES = [
  [[12, 1, 2], 212], [[3, 4, 5], 142], [[6, 7, 8], 32], [[9, 10, 11], 22],
] as const;
for (const [months, hue] of SEASON_HUES) {
  for (const month of months) {
    test(`seasonal in month ${month} paints the app's season hue ${hue}`, () => paintsFrom('seasonal', month, hue));
  }
}

for (const [harmony, hue] of [['warm', 22], ['cool', 205]] as const) {
  test(`${harmony} paints the app's hue ${hue} in any month (#73)`, () => {
    for (const month of [1, 7]) paintsFrom(harmony, month, hue);
  });
}

// The app looks for color only on the elements it draws (SVGParser.swift), in any quoting and any
// hex length RGB.parseHex reads. `#5E8C5A` counts wherever it is drawn.
const template = (body: string, root = '') =>
  `<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"${root}>${body}</svg>`;
const drawn = {
  'a single-quoted fill': template("<rect width='5' height='5' fill='#5E8C5A'/>"),
  'an 8-digit color': template('<rect width="5" height="5" fill="#5E8C5Aff"/>'),
  'a 4-digit color': template('<path d="M0 0h5" stroke="#585F"/>'),
  'a group stroke': template('<g stroke="#5E8C5A"><line x2="5"/></g>'),
};
const notDrawn = {
  'a comment': template('<!-- <rect fill="#5E8C5A"/> -->'),
  'defs': template('<defs><rect fill="#5E8C5A"/></defs>'),
  'a pattern': template('<pattern id="p"><circle r="1" fill="#5E8C5A"/></pattern>'),
  'the root element': template('<rect width="5" height="5"/>', ' fill="#5E8C5A"'),
  'an element the app drops': template('<linearGradient id="g"><stop stop-color="#000" fill="#5E8C5A"/></linearGradient>'),
  'a data- attribute': template('<rect width="5" height="5" data-fill="#5E8C5A"/>'),
};
for (const [cases, expected] of [[drawn, 'match'], [notDrawn, undefined]] as const) {
  for (const [name, svg] of Object.entries(cases)) {
    test(`template color in ${name} ${expected ? 'counts' : 'does not count'}, as in the app (#73)`, async () => {
      const page = await chapter({ theme: { harmony: 'match' } });
      assert.equal((await resolveThemeInput(page, svg, {})).harmony, expected);
    });
  }
}

test('template color on a nested <svg> counts: the app reads it as a group (#73)', async () => {
  const page = await chapter({ theme: { harmony: 'match' } });
  const svg = template('<svg fill="#5E8C5A"><rect width="1" height="1"/></svg>');
  assert.equal((await resolveThemeInput(page, svg, {})).harmony, 'match');
});

// Harmonising to a color the app doesn't count would paint a hue the app never would.
for (const [name, body] of Object.entries({
  'a pale pastel': '<rect fill="#F2B8CC"/><rect fill="#5E8C5Aff"/>',
  'a commented-out color': "<!-- <rect fill=\"#D02060\"/> --><rect fill='#5E8C5A'/>",
})) {
  test(`a chapter match paints from the counted color, not ${name} (#73)`, async () => {
    const page = await chapter({ theme: { harmony: 'match' } });
    assert.deepEqual((await resolveThemeInput(page, template(body), {})).templatePalette, ['#5e8c5a']);
  });
}
