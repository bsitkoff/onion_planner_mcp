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
