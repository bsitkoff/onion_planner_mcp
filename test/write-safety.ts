// Regressions for #79–#82: never rewrite a config that couldn't be read or didn't change,
// keep the on-device composer's content through a merge, and leave syncing folders alone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeUnderlayHabits } from '../src/library.js';
import { createPage, writeChapterTheme, writeUnderlay } from '../src/page.js';
import { mergeRegions } from '../src/svg.js';

const TEMPLATE = `<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">
<g id="region-header" data-region="header" transform="translate(40,20)"><rect width="900" height="160"/></g>
<g id="region-todo" data-region="todo" transform="translate(40,300)"><rect width="400" height="300"/></g>
</svg>`;

async function library(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'onion-safety-'));
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text);
  }
  return root;
}
const read = (root: string, rel: string) => fs.readFile(path.join(root, rel), 'utf8');

// --- #79: unreadable is not absent

test('a theme change refuses a config that is only an iCloud stub', async () => {
  const root = await library({ 'Shared/C/..folder.json.icloud': 'stub' });
  await assert.rejects(writeChapterTheme(root, 'C', { harmony: 'match' }, { icloud: { waitMs: 20 } }), /downloaded/);
  await assert.rejects(read(root, 'Shared/C/.folder.json'), /ENOENT/);
});

test('a theme change refuses a config it cannot read', async () => {
  const root = await library({ 'Shared/C/x': '' });
  await fs.mkdir(path.join(root, 'Shared/C/.folder.json')); // reading a directory fails
  await assert.rejects(writeChapterTheme(root, 'C', { harmony: 'match' }), /unreadable/);
});

test('habits refuse a settings file that is stubbed, unreadable or empty', async () => {
  const stubbed = await library({ '.settings.json.icloud': 'stub' });
  await assert.rejects(writeUnderlayHabits(stubbed, ['water'], { icloud: { waitMs: 20 } }), /downloaded/);
  await assert.rejects(read(stubbed, 'settings.json'), /ENOENT/);
  const empty = await library({ 'settings.json': '' });
  await assert.rejects(writeUnderlayHabits(empty, ['water']), /not valid JSON/);
  assert.equal(await read(empty, 'settings.json'), '');
});

// --- #82: no rewrite when nothing changes

test('an unchanged theme or habit list leaves the file byte for byte', async () => {
  const folder = '{"theme":{"harmony":"match"},  "order":[]}';
  const settings = '{"underlayHabits":["water"],  "x":1}';
  const root = await library({ 'Shared/C/.folder.json': folder, 'settings.json': settings });
  await writeChapterTheme(root, 'C', { harmony: 'match' });
  await writeUnderlayHabits(root, ['water']);
  assert.equal(await read(root, 'Shared/C/.folder.json'), folder);
  assert.equal(await read(root, 'settings.json'), settings);
});

// --- #80: merge keeps what the on-device composer wrote

const DEVICE = `<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">
<g data-author="onionskin-device"/>
<g data-region="header"><image href="media/ai/onionskin-banner.png" x="0" y="0" width="9" height="9"/></g>
<text x="42" y="150">Wednesday, December 23</text>
<g data-region="header"><text x="44" y="170">STORY</text></g>
<image data-region="notes" href="media/ai/onionskin-art.png" x="600" y="900" width="9" height="9"/>
<text x="42" y="900">keep > me</text>
<g data-region="todo"><g><text x="44" y="320">old</text></g></g>
</svg>`;
const SIZE: [number, number] = [1024, 1366];
const fresh = (region: string, word: string) =>
  `<svg viewBox="0 0 1024 1366"><g data-region="${region}"><text>${word}</text></g></svg>`;

test('merging one region keeps every other node, and drops the device marker', () => {
  const { svg, replaced } = mergeRegions(DEVICE, fresh('todo', 'new'), SIZE);
  for (const kept of ['onionskin-banner.png', 'Wednesday', 'STORY', 'onionskin-art.png', 'keep > me', '>new<']) {
    assert.ok(svg.includes(kept), kept);
  }
  assert.ok(!svg.includes('>old<'));
  assert.ok(!svg.includes('data-author="onionskin-device"'), 'an MCP write must read as external to the app');
  assert.deepEqual(replaced, []);
});

test('replacing a region takes all its nodes and its unnamed date text, and says a picture went', () => {
  const boxes = new Map([['header', { x: 40, y: 20, width: 900, height: 160 }]]);
  const { svg, replaced } = mergeRegions(DEVICE, fresh('header', 'mine'), SIZE, boxes);
  for (const gone of ['onionskin-banner.png', 'Wednesday', 'STORY']) assert.ok(!svg.includes(gone), gone);
  assert.ok(svg.includes('>mine<') && svg.includes('keep > me'));
  assert.equal(replaced.length, 1);
});

test('a raw ai.svg with no regions is still replaced, and a malformed one refuses', () => {
  const raw = mergeRegions('<svg viewBox="0 0 1 1"><text>raw</text></svg>', fresh('todo', 'new'), SIZE);
  assert.ok(raw.discardedExisting && !raw.svg.includes('raw'));
  assert.throws(() => mergeRegions('<svg><g data-region="a"><text></svg>', fresh('todo', 'n'), SIZE), /malformed/);
});

test('a merge write on a device page keeps its picture files', async () => {
  const root = await library({
    'Shared/C/p/template.svg': TEMPLATE,
    'Shared/C/p/manifest.json': '{"size":[1024,1366],"layers":{"ai":{"file":"ai.svg","status":"ready"}}}',
    'Shared/C/p/ai.svg': DEVICE,
    'Shared/C/p/media/ai/onionskin-banner.png': 'a',
    'Shared/C/p/media/ai/onionskin-art.png': 'b',
  });
  await writeUnderlay(root, 'Shared/C/p', {
    regions: [{ region: 'todo', lines: [{ text: 'milk' }] }],
    status: 'ready',
    merge: true,
  });
  assert.deepEqual((await fs.readdir(path.join(root, 'Shared/C/p/media/ai'))).sort(), [
    'onionskin-art.png',
    'onionskin-banner.png',
  ]);
});

// --- #81: folders that may still be arriving

const plain = { 'Templates/plain/template.svg': TEMPLATE };

test('a page folder that just changed is not completed', async () => {
  const root = await library({ ...plain, 'Shared/Day/p/ink.svg': '<svg/>' });
  await assert.rejects(createPage(root, { chapter: 'Day', name: 'p', template: 'plain' }), /still\s+be syncing/);
  await assert.rejects(read(root, 'Shared/Day/p/manifest.json'), /ENOENT/);
});

test('a chapter folder that just appeared is not given a config', async () => {
  const root = await library({ ...plain, 'Shared/Arriving/other': '' });
  const r = await createPage(root, { chapter: 'Arriving', name: 'one', template: 'plain' });
  assert.match((r.warnings ?? []).join(), /still be syncing/);
  await assert.rejects(read(root, 'Shared/Arriving/.folder.json'), /ENOENT/);
});

test('a second page in a chapter this server made is ordinary', async () => {
  const root = await library(plain);
  await createPage(root, { chapter: 'New', name: 'one', template: 'plain' });
  await createPage(root, { chapter: 'New', name: 'two', template: 'plain' });
  assert.deepEqual(JSON.parse(await read(root, 'Shared/New/.folder.json')).order, ['one', 'two']);
});

// --- cases from review

test('a second merge still replaces the date heading and role-named nodes', () => {
  const boxes = new Map([
    ['header', { x: 40, y: 20, width: 900, height: 160 }],
    ['ainotes', { x: 40, y: 700, width: 400, height: 200 }],
  ]);
  const device = `<svg viewBox="0 0 1024 1366"><g data-author="onionskin-device"/>
<text x="42" y="150">Wednesday</text>
<g data-region="affirmation"><text x="44" y="720">DEVICE NOTE</text></g>
<image data-region="notes" href="media/ai/onionskin-art.png" x="60" y="800"/>
<circle cx="50" cy="160" r="2"/></svg>`;
  const once = mergeRegions(device, fresh('todo', 'a'), SIZE, boxes).svg;
  const twice = mergeRegions(once, fresh('header', 'b'), SIZE, boxes).svg;
  assert.ok(!twice.includes('Wednesday') && !twice.includes('<circle'));
  assert.ok(twice.includes('DEVICE NOTE'));
  const third = mergeRegions(twice, fresh('ainotes', 'c'), SIZE, boxes).svg;
  assert.ok(!third.includes('DEVICE NOTE') && !third.includes('onionskin-art'));
});

test('a garbled chapter config refuses a create, and a brand-new folder refuses a theme', async () => {
  const root = await library({ ...plain, 'Shared/Bad/.folder.json': '{"deletedDays":["x"', 'Shared/New/o': '' });
  await assert.rejects(createPage(root, { chapter: 'Bad', name: 'x', template: 'plain' }), /not valid JSON/);
  await assert.rejects(writeChapterTheme(root, 'New', { harmony: 'match' }), /still be syncing/);
});

test('a merge never drops what this server wrote earlier on a device page', async () => {
  const root = await library({
    'Shared/C/p/template.svg': TEMPLATE,
    'Shared/C/p/manifest.json': '{"size":[1024,1366],"layers":{"ai":{"file":"ai.svg","status":"ready"}}}',
    'Shared/C/p/ai.svg':
      '<svg viewBox="0 0 1024 1366"><g data-author="onionskin-device"/></svg>',
  });
  const merge = (region: string, text: string) =>
    writeUnderlay(root, 'Shared/C/p', {
      // Centred near the top of its box: its local x/y fall inside the header's box.
      regions: [{ region, lines: [{ text, align: 'center' }] }],
      status: 'ready',
      merge: true,
    });
  await merge('todo', 'milk');
  await merge('header', 'Wednesday');
  const ai = await read(root, 'Shared/C/p/ai.svg');
  assert.ok(ai.includes('milk') && ai.includes('Wednesday'), ai);
});

test('a template region, or a transformed group, is only replaced by name', () => {
  const boxes = new Map([['header', { x: 0, y: 0, width: 900, height: 160 }]]);
  const device = `<svg viewBox="0 0 1024 1366"><g data-author="onionskin-device"/>
<g data-region="ainotes"><text x="44" y="20">BY NAME</text></g>
<g data-region="other" transform="translate(0,900)"><text x="44" y="20">LOCAL</text></g></svg>`;
  const { svg } = mergeRegions(device, fresh('header', 'h'), SIZE, boxes, new Set(['header', 'ainotes']));
  assert.ok(svg.includes('BY NAME') && svg.includes('LOCAL'), svg);
});

test('a merge that says nothing about pictures keeps them; an empty list removes them', async () => {
  const root = await library({
    'Shared/C/p/template.svg': TEMPLATE,
    'Shared/C/p/manifest.json': '{"size":[1024,1366],"layers":{"ai":{"file":"ai.svg","status":"ready"}}}',
    'Shared/C/p/ai.svg':
      '<svg viewBox="0 0 1024 1366"><g data-region="todo" transform="translate(40,300)">' +
      '<image href="media/ai/art.png" x="1" y="2" width="3" height="4"/><text>old</text></g></svg>',
    'Shared/C/p/media/ai/art.png': 'a',
  });
  const merge = (extra: object, text: string) =>
    writeUnderlay(root, 'Shared/C/p', {
      regions: [{ region: 'todo', lines: [{ text }], ...extra }],
      status: 'ready',
      merge: true,
    });
  await merge({}, 'mi\u000blk');
  await merge({}, 'eggs');
  const ai = await read(root, 'Shared/C/p/ai.svg');
  assert.equal(ai.match(/media\/ai\/art\.png/g)?.length, 1);
  assert.ok(ai.includes('eggs') && !ai.includes('>old<') && !ai.includes('milk'));
  assert.equal(await read(root, 'Shared/C/p/media/ai/art.png'), 'a');
  await merge({ images: [] }, 'done');
  assert.ok(!(await read(root, 'Shared/C/p/ai.svg')).includes('art.png'));
  await assert.rejects(read(root, 'Shared/C/p/media/ai/art.png'), /ENOENT/);
});

// --- #87: an evicted config is downloaded before anything refuses

/** iCloud that delivers `text` when asked for `rel`, clearing its stub. */
const delivers = (root: string, rel: string, text: string) => {
  const asked: string[] = [];
  const file = path.join(root, rel);
  return {
    asked,
    icloud: {
      waitMs: 1000,
      download: async (p: string) => {
        asked.push(path.relative(root, p));
        await fs.rm(path.join(path.dirname(file), `.${path.basename(file)}.icloud`));
        await fs.writeFile(file, text);
      },
    },
  };
};

test('a stubbed config is downloaded, then changed with its other keys kept', async () => {
  const root = await library({ 'Shared/C/..folder.json.icloud': 'stub', '.settings.json.icloud': 'stub' });
  const theme = delivers(root, 'Shared/C/.folder.json', '{"order":["a"],"protected":true}');
  await writeChapterTheme(root, 'C', { harmony: 'match' }, theme);
  assert.deepEqual(JSON.parse(await read(root, 'Shared/C/.folder.json')), {
    order: ['a'],
    protected: true,
    theme: { harmony: 'match' },
  });
  const habits = delivers(root, 'settings.json', '{"penWidth":3}');
  await writeUnderlayHabits(root, ['water'], habits);
  assert.deepEqual(JSON.parse(await read(root, 'settings.json')), { penWidth: 3, underlayHabits: ['water'] });
  assert.deepEqual([...theme.asked, ...habits.asked], ['Shared/C/.folder.json', 'settings.json']);
});

test('an evicted config that reads back empty is downloaded, not parsed', async () => {
  const root = await library({ 'settings.json': '' });
  let dataless = true;
  await writeUnderlayHabits(root, ['water'], {
    icloud: {
      isDataless: async () => dataless,
      download: async (p) => { await fs.writeFile(p, '{"penWidth":3}'); dataless = false; },
      waitMs: 1000,
    },
  });
  assert.equal(JSON.parse(await read(root, 'settings.json')).penWidth, 3);
});

test('create_page downloads the chapter config and honours its deleted days', async () => {
  const day = '2026-12-24';
  const files = { ...plain, 'Shared/C/..folder.json.icloud': 'stub' };
  const gone = await library(files);
  await assert.rejects(
    createPage(gone, { chapter: 'C', name: day, template: 'plain' },
      delivers(gone, 'Shared/C/.folder.json', `{"order":[],"deletedDays":["${day}"]}`)),
    /delet/i,
  );
  await assert.rejects(read(gone, `Shared/C/${day}/manifest.json`), /ENOENT/);
  const root = await library(files);
  const r = await createPage(root, { chapter: 'C', name: 'two', template: 'plain' },
    delivers(root, 'Shared/C/.folder.json', '{"order":["one"],"protected":true}'));
  assert.equal(r.warnings, undefined);
  const config = JSON.parse(await read(root, 'Shared/C/.folder.json'));
  assert.deepEqual([config.order, config.protected], [['one', 'two'], true]);
});

// --- #92: pictures kept through a merge

const ART_TEMPLATE = `<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">
<g id="region-header" data-region="header" transform="translate(40,20)"><rect width="900" height="160"/>
<rect data-region="art-header" data-fill="ai" x="560" y="10" width="330" height="140"/></g>
<g id="region-todo" data-region="todo" transform="translate(40,300)"><rect width="400" height="300"/></g>
<g id="region-ainotes" data-region="ainotes" transform="translate(40,700)"><rect width="400" height="300"/></g>
</svg>`;
const image = (name: string, at = 'x="560" y="10" width="330" height="140"') =>
  `<image href="media/ai/${name}" ${at}/>`;
const artPage = (regions: string) =>
  library({
    'Shared/C/p/template.svg': ART_TEMPLATE,
    'Shared/C/p/manifest.json': '{"size":[1024,1366],"layers":{"ai":{"file":"ai.svg","status":"ready"}}}',
    'Shared/C/p/ai.svg': `<svg viewBox="0 0 1024 1366">${regions}</svg>`,
    'Shared/C/p/media/ai/old.png': 'a',
  });
const HEADER_ART = `<g data-region="header" transform="translate(40,20)">${image('old.png')}<text>Wed</text></g>`;
const mergeInto = (root: string, regions: any[]) =>
  writeUnderlay(root, 'Shared/C/p', { regions, status: 'ready', merge: true });
const codes = (r: { warningDetails: { code: string }[] }) => r.warningDetails.map((w) => w.code);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('the art warnings see a picture the merge keeps', async () => {
  const kept = await mergeInto(await artPage(HEADER_ART), [{ region: 'header', lines: [{ text: 'Thursday' }] }]);
  assert.ok(!codes(kept).includes('art_slot_unfilled'), kept.warnings.join());
  const removed = await mergeInto(await artPage(HEADER_ART), [
    { region: 'header', lines: [{ text: 'Thursday' }], images: [] },
  ]);
  assert.ok(codes(removed).includes('art_slot_unfilled'));
  const cleared = await mergeInto(await artPage(HEADER_ART), [{ region: 'header' }]);
  assert.match(cleared.warnings.join(), /clears the region's text and keeps its picture/);
});

test('the page warnings see the regions a merge leaves alone', async () => {
  const two = [{ region: 'todo', lines: [{ text: 'milk' }] }, { region: 'ainotes', lines: [{ text: 'hi' }] }];
  const dressed = codes(await mergeInto(await artPage(HEADER_ART), two));
  assert.ok(!dressed.includes('header_unwritten') && !dressed.includes('page_no_art'), dressed.join());
  const bare = codes(await mergeInto(await artPage(''), two));
  assert.ok(bare.includes('header_unwritten') && bare.includes('page_no_art'));
  // A raw page with no regions is replaced whole, so its picture doesn't count.
  const raw = codes(await mergeInto(await artPage(image('old.png')), two));
  assert.ok(raw.includes('page_no_art') && raw.includes('merge_discarded_raw_svg'));
});

test('text over a kept picture is flagged', async () => {
  const root = await artPage(
    `<g data-region="todo" transform="translate(40,300)">${image('old.png', 'x="0" y="0" width="400" height="300"')}</g>`,
  );
  const r = await mergeInto(root, [{ region: 'todo', lines: [{ text: 'milk' }] }]);
  assert.ok(codes(r).includes('image_competes_with_text'), r.warnings.join());
});

test('a region given twice with new art drops the old art, in either order', async () => {
  const words = { region: 'header', lines: [{ text: 'Thursday' }] };
  const art = () => ({ region: 'header', images: [{ data: PNG, name: 'new', fit: 'contain' }] });
  for (const regions of [[words, art()], [art(), words]]) {
    const root = await artPage(HEADER_ART);
    await mergeInto(root, regions);
    const ai = await read(root, 'Shared/C/p/ai.svg');
    assert.ok(ai.includes('new.png') && ai.includes('Thursday') && !ai.includes('old.png'), ai);
  }
  const root = await artPage(HEADER_ART);
  await mergeInto(root, [words, { region: 'header', lines: [{ text: 'again' }] }]);
  assert.equal((await read(root, 'Shared/C/p/ai.svg')).match(/old\.png/g)?.length, 1);
});

test('a picture in a moved group keeps that group through repeated merges', async () => {
  const nested = `<g transform="translate(9,9)" opacity="0.5"><g transform="scale(.5)">${image('old.png')}</g></g>`;
  const root = await artPage(
    `<g data-region="todo" transform="translate(40,300)"><!-- ${image('ghost.png')} -->` +
      `<g transform="translate(9,9)" opacity="0.5"><text>old</text><g transform="scale(.5)">${image('old.png')}<rect/></g></g>` +
      `${image('flat.png')}</g>`,
  );
  await fs.writeFile(path.join(root, 'Shared/C/p/media/ai/flat.png'), 'b');
  for (const text of ['milk', 'eggs']) await mergeInto(root, [{ region: 'todo', lines: [{ text }] }]);
  const ai = await read(root, 'Shared/C/p/ai.svg');
  assert.ok(ai.includes(nested + image('flat.png')), ai);
  assert.ok(!ai.includes('ghost.png') && !ai.includes('>old<') && !ai.includes('milk') && ai.includes('eggs'));
  assert.equal(await read(root, 'Shared/C/p/media/ai/old.png'), 'a');
});
