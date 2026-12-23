// render_page (#58): a page as an image. The gate, the layer choice and the "library is never
// touched" rule run against a stand-in renderer that records what it was given; the last tests
// use the real one and are skipped until `npm run build:renderer` has been run.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INK_PERMISSIONS_MARKER } from '../src/paths.js';
import { decodePng, encodePng } from '../src/png.js';
import { renderPage } from '../src/render.js';

const svg = (body: string) => `<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
const PNG = Buffer.from(encodePng({ width: 2, height: 2, pixels: Buffer.alloc(16, 200) }));

async function library(opts: { inkReadable?: boolean; aiStatus?: string; ai?: string; ink?: string } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'onion-render-lib-'));
  const page = path.join(root, 'Shared/Ch/p1');
  await fs.mkdir(path.join(page, 'media/ai'), { recursive: true });
  await fs.writeFile(path.join(root, INK_PERMISSIONS_MARKER), '{"version":"1"}');
  await fs.writeFile(
    path.join(root, 'Shared/Ch/.folder.json'),
    JSON.stringify({ order: ['p1'], permissions: { inkReadable: opts.inkReadable ?? true } }),
  );
  await fs.writeFile(path.join(page, 'manifest.json'), JSON.stringify({
    title: 'P1', template: 'blank', created: '2026-12-01T10:00:00Z', modified: '2026-12-01T10:00:00Z',
    size: [1024, 1366],
    layers: {
      template: { file: 'template.svg', z: 0 },
      ai: { file: 'ai.svg', z: 1, status: opts.aiStatus ?? 'ready' },
      stickers: { file: 'stickers.svg', z: 2 },
      ink: { file: 'ink.svg', z: 3 },
    },
  }));
  await fs.writeFile(path.join(page, 'template.svg'), svg('<rect x="0" y="0" width="100" height="100" fill="#ff0000"/>'));
  await fs.writeFile(path.join(page, 'ai.svg'), opts.ai ?? svg('<rect x="200" y="0" width="100" height="100" fill="#00ff00"/>'));
  await fs.writeFile(path.join(page, 'stickers.svg'), svg(''));
  await fs.writeFile(path.join(page, 'ink.svg'), opts.ink ?? svg('<path d="M400 0H500V100H400Z" fill="#0000ff"/>'));
  await fs.writeFile(path.join(page, 'media/ai/art.png'), PNG);
  return { root, page };
}

/** A renderer that saves a listing of the page folder it was handed, then writes a small PNG. */
async function fakeRenderer(png: Uint8Array = PNG) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onion-render-bin-'));
  await fs.writeFile(path.join(dir, 'out.png'), png);
  await fs.writeFile(path.join(dir, 'rmexport'),
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\n(cd "$3/$5" && find . -type f | sort) > "${dir}/files"\ncp "$3/$5/manifest.json" "${dir}/manifest"\ncat "$3/$5"/ai.svg > "${dir}/ai" 2>/dev/null\ncp "${dir}/out.png" "$7"\n`);
  await fs.chmod(path.join(dir, 'rmexport'), 0o755);
  const read = (f: string) => fs.readFile(path.join(dir, f), 'utf8');
  return { dir, args: async () => (await read('args')).trim().split('\n'), files: async () => (await read('files')).trim().split('\n'), manifest: async () => JSON.parse(await read('manifest')), ai: () => read('ai') };
}

async function snapshot(dir: string) {
  const out: Record<string, string> = {};
  for (const f of (await fs.readdir(dir, { recursive: true })).sort()) {
    const s = await fs.stat(path.join(dir, f));
    out[f] = `${s.size} ${s.mtimeMs}`;
  }
  return out;
}

test('refuses a chapter whose ink is private, whichever layers are asked for', async () => {
  const { root } = await library({ inkReadable: false });
  const r = await fakeRenderer();
  await assert.rejects(renderPage(root, 'Shared/Ch/p1', {}, { rendererDir: r.dir }), /render_page refused/);
  await assert.rejects(renderPage(root, 'Shared/Ch/p1', { layers: ['ai'] }, { rendererDir: r.dir }), /render_page refused/);
  assert.equal(existsSync(path.join(r.dir, 'args')), false, 'the renderer never ran');
});

// A therapy chapter like Katie's: closed by its type before the app migrated the library, and
// closed afterwards unless the user opened it. A missing or garbled permission is never a yes.
for (const [name, migrated, folder] of [
  ['reflection chapter with no permission set, library not migrated', false, { title: 'Katie', defaultTemplate: 'reflection' }],
  ['reflection chapter with no permission set, library migrated', true, { title: 'Katie', defaultTemplate: 'reflection' }],
  ['ordinary chapter with no permission set, library migrated', true, { title: 'Notes' }],
  ['garbled permission, library migrated', true, { title: 'Katie', permissions: { inkReadable: 'yes' } }],
  ['unreadable .folder.json, library migrated', true, null],
] as const) {
  test(`closed to AI: ${name}`, async () => {
    const { root } = await library();
    if (!migrated) await fs.rm(path.join(root, INK_PERMISSIONS_MARKER));
    await fs.writeFile(path.join(root, 'Shared/Ch/.folder.json'), folder ? JSON.stringify(folder) : '{oops');
    const r = await fakeRenderer();
    for (const layers of [undefined, ['template'], ['ai'], ['stickers'], ['ink']] as any[]) {
      await assert.rejects(renderPage(root, 'Shared/Ch/p1', { layers }, { rendererDir: r.dir }), /render_page refused/);
    }
    assert.equal(existsSync(path.join(r.dir, 'args')), false, 'the renderer never ran');
  });
}

test('refuses paths outside the chapters', async () => {
  const { root } = await library();
  const r = await fakeRenderer();
  await assert.rejects(renderPage(root, 'Templates/daily', {}, { rendererDir: r.dir }), /Refusing/);
  await assert.rejects(renderPage(root, 'Shared/../settings', {}, { rendererDir: r.dir }), /Illegal path/);
});

test('draws every layer by default from a copy, and leaves the library and temp folder clean', async () => {
  const { root } = await library();
  const r = await fakeRenderer();
  const before = await snapshot(root);
  const res = await renderPage(root, 'Shared/Ch/p1', {}, { rendererDir: r.dir });
  assert.deepEqual(res.layers, ['template', 'ai', 'stickers', 'ink']);
  assert.deepEqual(res.warnings, []);
  assert.equal(res.mimeType, 'image/png');
  assert.deepEqual([res.width, res.height], [2, 2]);
  const args = await r.args();
  assert.ok(!args[2].startsWith(root), 'the renderer is not pointed at the library');
  assert.equal(existsSync(args[2]), false, 'the copy is deleted');
  assert.deepEqual(await snapshot(root), before);
});

test('layers picks what is handed to the renderer', async () => {
  const { root } = await library();
  const r = await fakeRenderer();
  const res = await renderPage(root, 'Shared/Ch/p1', { layers: ['ink'] }, { rendererDir: r.dir });
  assert.deepEqual(res.layers, ['ink']);
  assert.deepEqual(await r.files(), ['./ink.svg', './manifest.json']);
});

test('an unready underlay is left out by default and drawn when named', async () => {
  const { root } = await library({ aiStatus: 'refreshing' });
  const r = await fakeRenderer();
  assert.deepEqual((await renderPage(root, 'Shared/Ch/p1', {}, { rendererDir: r.dir })).layers, ['template', 'stickers', 'ink']);
  assert.deepEqual((await renderPage(root, 'Shared/Ch/p1', { layers: ['ai'] }, { rendererDir: r.dir })).layers, ['ai']);
  assert.equal((await r.manifest()).layers.ai.status, 'ready', 'the copy is marked ready so the renderer draws it');
});

test('copies referenced art and reports art that is missing or outside the page', async () => {
  const { root } = await library({
    ai: svg('<image href="media/ai/art.png" x="0" y="0" width="9" height="9"/><image href="media/ai/gone.png" width="9" height="9"/><image href="../../../.ink-permissions-v1.json" width="9" height="9"/>'),
  });
  const r = await fakeRenderer();
  const res = await renderPage(root, 'Shared/Ch/p1', { layers: ['ai'] }, { rendererDir: r.dir });
  assert.deepEqual(await r.files(), ['./ai.svg', './image-1', './manifest.json']);
  assert.deepEqual([...(await r.ai()).matchAll(/href="([^"]*)"/g)].map((m) => m[1]), ['image-1', '', '']);
  assert.deepEqual(res.warnings, [
    'ai.svg: image not drawn: media/ai/gone.png',
    'ai.svg: image not drawn: ../../../.ink-permissions-v1.json',
  ]);
});

test('a symlink out of the page is not followed', async () => {
  const { root, page } = await library({ ai: svg('<image href="media/ai/link.png" width="9" height="9"/>') });
  await fs.symlink(path.join(root, 'Shared/Ch/.folder.json'), path.join(page, 'media/ai/link.png'));
  const r = await fakeRenderer();
  const res = await renderPage(root, 'Shared/Ch/p1', { layers: ['ai'] }, { rendererDir: r.dir });
  assert.deepEqual(res.warnings, ['ai.svg: image not drawn: media/ai/link.png']);
});

// The renderer opens whatever a layer links to, so a layer must never reach it with a link to
// anything but our own copies: one planted in an open chapter would show a closed one's photos.
const climb = '../'.repeat(20);
const ESCAPES: Record<string, (target: string) => string> = {
  'plain ..': (t) => svg(`<image href="${climb}${t}" width="100" height="100"/>`),
  'xlink:href': (t) => svg(`<image xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="${climb}${t}" width="100" height="100"/>`),
  'character references': (t) => svg(`<image href="${climb.replaceAll('.', '&#46;')}${t}" width="100" height="100"/>`),
  'single quotes and a > in another attribute': (t) => svg(`<image id="a>b" href='${climb}${t}' width="100" height="100"/>`),
  'a decoy href inside another attribute': (t) => svg(`<image id='href="' href='${climb}${t}' width="100" height="100"/>`),
  'after a comment holding a quote': (t) => svg(`<!-- <image href=" --><image href="${climb}${t}" width="100" height="100"/>`),
  'an entity from a DOCTYPE': (t) => `<!DOCTYPE svg [<!ENTITY up "${climb}">]>` + svg(`<image href="&up;${t}" width="100" height="100"/>`),
};
for (const [name, layer] of Object.entries(ESCAPES)) {
  test(`a link out of the page never reaches the renderer: ${name}`, async () => {
    const { root } = await library();
    const secret = path.join(root, 'Private/Closed/p/photo.png');
    await fs.mkdir(path.dirname(secret), { recursive: true });
    await fs.writeFile(secret, PNG);
    await fs.writeFile(path.join(root, 'Shared/Ch/p1/ai.svg'), layer(secret.slice(1)));
    const r = await fakeRenderer();
    const res = await renderPage(root, 'Shared/Ch/p1', { layers: ['ai'] }, { rendererDir: r.dir });
    assert.ok(!(await r.ai()).includes('photo.png'), 'the link is gone');
    assert.ok(!(await r.files()).some((f) => f.includes('image-')), 'nothing was copied');
    assert.equal(res.warnings.length, 1);
  });
}

test('the copy is deleted when the renderer fails', async () => {
  const { root } = await library();
  const r = await fakeRenderer();
  await fs.writeFile(path.join(r.dir, 'rmexport'), `#!/bin/sh\necho "$3" > "${r.dir}/args"\necho boom >&2\nexit 2\n`);
  await assert.rejects(renderPage(root, 'Shared/Ch/p1', {}, { rendererDir: r.dir }), /rmexport failed: boom/);
  assert.equal(existsSync((await r.args())[0]), false);
});

test('says so when a layer is broken instead of returning a silently blank one', async () => {
  const { root } = await library({ ai: '<svg><rect></svg>' });
  const r = await fakeRenderer();
  const res = await renderPage(root, 'Shared/Ch/p1', {}, { rendererDir: r.dir });
  assert.deepEqual(res.layers, ['template', 'stickers', 'ink']);
  assert.match(res.warnings[0], /ai\.svg is not valid SVG/);
});

test('a layer still in iCloud is an error, not a blank', async () => {
  const { root } = await library();
  const r = await fakeRenderer();
  await assert.rejects(
    renderPage(root, 'Shared/Ch/p1', { layers: ['ink'] }, {
      rendererDir: r.dir, icloud: { isDataless: async () => true, download: async () => {}, waitMs: 1 },
    }),
    /ink\.svg can't be read right now/,
  );
});

test('the longest side is capped', async () => {
  const { root } = await library();
  const r = await fakeRenderer();
  const scale = async (maxEdge?: number) => {
    await renderPage(root, 'Shared/Ch/p1', { maxEdge }, { rendererDir: r.dir });
    return Number((await r.args()).at(-1));
  };
  assert.equal(await scale(), 1568 / 1366);
  assert.equal(await scale(9999), 2048 / 1366);
});

test('explains how to build a missing renderer', async () => {
  const { root } = await library();
  await assert.rejects(renderPage(root, 'Shared/Ch/p1', {}, { rendererDir: '/nonexistent' }), /npm run build:renderer/);
});

test('a big picture comes back as a JPEG under the size limit', { skip: process.platform !== 'darwin' }, async () => {
  const { root } = await library();
  const pixels = randomBytes(520 * 520 * 4); // noise doesn't compress, so the PNG is over the limit
  const r = await fakeRenderer(encodePng({ width: 520, height: 520, pixels }));
  const res = await renderPage(root, 'Shared/Ch/p1', {}, { rendererDir: r.dir });
  assert.equal(res.mimeType, 'image/jpeg');
  assert.ok(res.image.length <= 700_000, `${res.image.length}`);
  assert.deepEqual([res.width, res.height], [520, 520]);
});

// --- the real renderer ---

const REAL = fileURLToPath(new URL('../.renderer', import.meta.url));
const skip = !existsSync(path.join(REAL, 'rmexport')) && 'renderer not built (npm run build:renderer)';

/** Colour at a page-space point, as "#rrggbb". */
function at(res: { image: Buffer; width: number }, x: number, y: number): string {
  const png = decodePng(res.image);
  const k = res.width / 1024;
  const i = (Math.round(y * k) * png.width + Math.round(x * k)) * 4;
  return '#' + [0, 1, 2].map((c) => png.pixels[i + c].toString(16).padStart(2, '0')).join('');
}

test('real renderer: layers land where they should, and only the ones asked for', { skip }, async () => {
  const { root } = await library();
  const all = await renderPage(root, 'Shared/Ch/p1');
  assert.deepEqual([all.width, all.height], [1175, 1568]);
  assert.deepEqual([at(all, 50, 50), at(all, 250, 50), at(all, 450, 50)], ['#ff0000', '#00ff00', '#0000ff']);
  const ink = await renderPage(root, 'Shared/Ch/p1', { layers: ['ink'] });
  const paper = at(ink, 800, 800);
  assert.deepEqual([at(ink, 50, 50), at(ink, 250, 50), at(ink, 450, 50)], [paper, paper, '#0000ff']);
});

test('real renderer: art in the page is drawn, art outside it is not', { skip }, async () => {
  const { root } = await library({ ai: svg('<image href="media/ai/art.png" x="0" y="0" width="100" height="100"/>') });
  const purple = encodePng({ width: 2, height: 2, pixels: Buffer.from([...Array(4)].flatMap(() => [128, 0, 128, 255])) });
  await fs.writeFile(path.join(root, 'Shared/Ch/p1/media/ai/art.png'), purple);
  const shown = await renderPage(root, 'Shared/Ch/p1', { layers: ['ai'] });
  assert.equal(at(shown, 50, 50), '#800080');
  const secret = path.join(root, 'Private/Closed/p/photo.png');
  await fs.mkdir(path.dirname(secret), { recursive: true });
  await fs.writeFile(secret, purple);
  for (const [name, layer] of Object.entries(ESCAPES)) {
    await fs.writeFile(path.join(root, 'Shared/Ch/p1/ai.svg'), layer((await fs.realpath(secret)).slice(1)));
    const res = await renderPage(root, 'Shared/Ch/p1', { layers: ['ai'] });
    assert.equal(at(res, 50, 50), at(res, 800, 800), name);
  }
});
