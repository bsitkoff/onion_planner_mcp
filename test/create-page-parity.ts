// Regression (#62): a page or chapter this server creates must be the one the app would create.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPage } from '../src/page.js';

const svg = (attrs = '') =>
  `<svg viewBox="0 0 800 1000" xmlns="http://www.w3.org/2000/svg"${attrs}><g id="region-notes" data-region="notes" transform="translate(10,10)"><rect width="100" height="100"/></g></svg>`;

async function library(files: Record<string, string> = {}): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'onion-create-'));
  await fs.writeFile(path.join(root, '.ink-permissions-v1.json'), '{}'); // migrated: Private/ is reachable
  const all: Record<string, string> = {
    'Templates/plain/template.svg': svg(),
    'Templates/reflection-cozy/template.svg': svg(),
    ...files,
  };
  for (const [rel, text] of Object.entries(all)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text);
  }
  return root;
}
const json = async (root: string, rel: string) => JSON.parse(await fs.readFile(path.join(root, rel), 'utf8'));
const text = (root: string, rel: string) => fs.readFile(path.join(root, rel), 'utf8');

// --- item 3: template lookup

for (const id of ['daily', 'monthly', 'todo', 'blank', 'reflection']) {
  test(`built-in "${id}" makes a page in an empty chapter`, async () => {
    const root = await library();
    const r = await createPage(root, { chapter: 'New', name: 'one', template: id });
    assert.equal(r.template, id);
    assert.deepEqual(r.size, [1024, 1366]);
    assert.match(await text(root, `${r.page}/template.svg`), /data-region="/);
  });
}

test('legacy "therapy" is the built-in reflection, as in the app', async () => {
  const root = await library();
  const r = await createPage(root, { chapter: 'New', name: 'one', template: 'therapy' });
  assert.equal(r.template, 'reflection');
  assert.equal((await json(root, 'Shared/New/.folder.json')).permissions.inkReadable, false);
});

test('a built-in id wins over a Templates/ file claiming it', async () => {
  const root = await library({ 'Templates/todo/template.svg': svg() });
  const r = await createPage(root, { chapter: 'New', name: 'one', template: 'todo' });
  assert.deepEqual(r.size, [1024, 1366]);
});

test('imported files resolve by data-template-id, else by file name', async () => {
  const root = await library({
    'Templates/My Import.svg': svg(' data-template-id="camp-list"'),
    'Templates/Pack/Weekend Bag.svg': svg(),
  });
  assert.equal((await createPage(root, { chapter: 'A', name: 'one', template: 'camp-list' })).clonedFrom, 'Templates/My Import.svg');
  assert.equal((await createPage(root, { chapter: 'B', name: 'one', template: 'weekend-bag' })).clonedFrom, 'Templates/Pack/Weekend Bag.svg');
});

test('page-layer files are never templates, and an id cannot leave Templates/', async () => {
  const root = await library({ 'Templates/Pack/stickers.svg': svg(), 'Shared/Real/template.svg': svg() });
  await assert.rejects(createPage(root, { chapter: 'A', name: 'one', template: 'stickers' }), /no catalogue template/);
  await assert.rejects(createPage(root, { chapter: 'A', name: 'one', template: '../Shared/Real' }), /no catalogue template/);
});

// --- item 5: ink permission on a chapter this call creates

test('a new chapter declares whether an AI may read its ink', async () => {
  const root = await library();
  const perm = async (chapter: string, template: string) => {
    const r = await createPage(root, { chapter, name: 'one', template });
    return (await json(root, `${path.dirname(r.page)}/.folder.json`)).permissions;
  };
  assert.deepEqual(await perm('Lists', 'plain'), { inkReadable: true });
  assert.deepEqual(await perm('Feelings', 'reflection-cozy'), { inkReadable: false });
  assert.deepEqual(await perm('Private/Diary', 'plain'), { inkReadable: false });
});

test('a reflection template stays private however its id is spelled', async () => {
  const root = await library({
    'Templates/mine/template.svg': svg(' data-template-id="reflection-mine"'),
    'Templates/My Feelings.svg': svg(' data-template-id="Reflection-Own"'),
  });
  for (const [i, template] of ['Reflection-Cozy', 'REFLECTION-COZY', 'mine', 'Reflection-Own'].entries()) {
    const r = await createPage(root, { chapter: `F${i}`, name: 'one', template });
    assert.equal((await json(root, `Shared/F${i}/.folder.json`)).permissions.inkReadable, false, template);
    // The page records the id the app can look up, not the caller's spelling.
    if (/cozy/i.test(template)) assert.equal((await json(root, `${r.page}/manifest.json`)).template, 'reflection-cozy');
  }
});

test('a new month chapter leaves the permission to the app, which inherits last month\'s', async () => {
  const root = await library();
  await createPage(root, { chapter: '2027-02', name: '2027-02-01', template: 'plain' });
  const f = await json(root, 'Shared/2027-02/.folder.json');
  assert.equal(f.permissions, undefined);
  assert.equal(f.defaultTemplate, undefined);
  assert.equal(f.month, 2);
});

test('an existing chapter never gains a permission it did not have', async () => {
  const root = await library({ 'Shared/Old/.folder.json': '{"title":"Old","order":[]}' });
  await fs.mkdir(path.join(root, 'Shared/Bare'), { recursive: true }); // folder, no config
  for (const c of ['Old', 'Bare']) {
    await createPage(root, { chapter: c, name: 'one', template: 'plain' }, { quietMs: 0 });
    assert.equal((await json(root, `Shared/${c}/.folder.json`)).permissions, undefined, c);
  }
});

test('a chapter config still in iCloud refuses the create', async () => {
  const root = await library({ 'Shared/Cloud/..folder.json.icloud': 'stub' });
  await assert.rejects(createPage(root, { chapter: 'Cloud', name: 'one', template: 'plain' }, { icloud: { waitMs: 20 } }), /downloaded/);
  await assert.rejects(text(root, 'Shared/Cloud/.folder.json'));
  await assert.rejects(text(root, 'Shared/Cloud/one/manifest.json'));
});

// --- completing an interrupted page must keep what already arrived

test('completing a half-arrived page keeps its handwriting, stickers and underlay', async () => {
  const root = await library({
    'Shared/Day/p/ink.svg': '<svg>my handwriting</svg>',
    'Shared/Day/p/stickers.svg': '<svg>my sticker</svg>',
    'Shared/Day/p/ai.svg': '<svg>my underlay</svg>',
  });
  const r = await createPage(root, { chapter: 'Day', name: 'p', template: 'plain' }, { quietMs: 0 });
  assert.equal(r.completed, true);
  assert.equal(await text(root, 'Shared/Day/p/ink.svg'), '<svg>my handwriting</svg>');
  assert.equal(await text(root, 'Shared/Day/p/stickers.svg'), '<svg>my sticker</svg>');
  assert.equal(await text(root, 'Shared/Day/p/ai.svg'), '<svg>my underlay</svg>');
  assert.equal((await json(root, 'Shared/Day/p/manifest.json')).layers.ai.status, 'ready');
});

test('completing a page never writes over a layer still in iCloud', async () => {
  const root = await library({ 'Shared/Day/p/.ink.svg.icloud': 'stub' });
  await createPage(root, { chapter: 'Day', name: 'p', template: 'plain' }, { quietMs: 0 });
  await assert.rejects(text(root, 'Shared/Day/p/ink.svg'), /ENOENT/);
  assert.equal((await json(root, 'Shared/Day/p/manifest.json')).layers.ai.status, 'empty');
});
