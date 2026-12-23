// Regressions for #83–#85: paths stay inside their chapter, a write can't break a page, and
// image inputs are checked before they're read.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listPages } from '../src/library.js';
import { createPage, fetchImageToTemp, readInk, writeUnderlay } from '../src/page.js';

const TEMPLATE = `<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">
<g id="region-todo" data-region="todo" transform="translate(40,100)"><rect width="400" height="300"/></g>
</svg>`;
const MANIFEST = '{"size":[1024,1366],"layers":{"ai":{"file":"ai.svg","status":"ready","userEdited":true}}}';

async function library(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'onion-guard-'));
  for (const chapter of ['Open', 'Closed']) {
    const page = path.join(root, 'Shared', chapter, 'p');
    await fs.mkdir(page, { recursive: true });
    await fs.writeFile(path.join(page, 'template.svg'), TEMPLATE);
    await fs.writeFile(path.join(page, 'manifest.json'), MANIFEST);
    await fs.writeFile(path.join(page, 'ink.svg'), `<svg>${chapter}</svg>`);
    await fs.writeFile(
      path.join(root, 'Shared', chapter, '.folder.json'),
      JSON.stringify({ permissions: { inkReadable: chapter === 'Open' } }),
    );
  }
  return root;
}

test('list_pages refuses a chapter that walks out of the library', async () => {
  await assert.rejects(listPages(await library(), '../Private'), /traversal/);
});

test('a symlinked page or ink layer cannot borrow another chapter permission', async () => {
  const root = await library();
  await fs.symlink(path.join(root, 'Shared/Closed/p'), path.join(root, 'Shared/Open/link'));
  await assert.rejects(readInk(root, 'Shared/Open/link'), /symlink/);
  await fs.rm(path.join(root, 'Shared/Open/p/ink.svg'));
  await fs.symlink(path.join(root, 'Shared/Closed/p/ink.svg'), path.join(root, 'Shared/Open/p/ink.svg'));
  await assert.rejects(readInk(root, 'Shared/Open/p'), /symlink/);
});

test('a page cannot be created inside a page', async () => {
  const root = await library();
  await assert.rejects(createPage(root, { chapter: 'Shared/Open/p', name: 'x' }), /must name a chapter/);
});

test('single-quoted art survives, malformed svg is refused, a hand edit is reported', async () => {
  const root = await library();
  const media = path.join(root, 'Shared/Open/p/media/ai');
  await fs.mkdir(media, { recursive: true });
  await fs.writeFile(path.join(media, 'a.png'), 'x');
  const r = await writeUnderlay(root, 'Shared/Open/p', {
    svg: "<svg viewBox='0 0 1024 1366'><image href='media/ai/a.png'/></svg>",
    status: 'ready',
  });
  assert.deepEqual(await fs.readdir(media), ['a.png']);
  assert.ok(r.warningDetails.some((w) => w.code === 'user_edited_underlay_replaced'));
  await assert.rejects(
    writeUnderlay(root, 'Shared/Open/p', { svg: '<svg><text>a</svg>', status: 'ready' }),
    /well-formed/,
  );
});

test('an image path that is not a small regular file is refused before reading', async () => {
  const root = await library();
  const big = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'onion-big-')), 'big.png');
  await fs.writeFile(big, '');
  await fs.truncate(big, 21 * 1024 * 1024);
  await assert.rejects(
    writeUnderlay(root, 'Shared/Open/p', {
      regions: [{ region: 'todo', images: [{ path: big, width: 10 }] }],
      status: 'ready',
    }),
    /at most 20 MB/,
  );
});

test('fetch_image refuses private hosts, including by redirect', async () => {
  for (const url of ['https://127.0.0.1/a.png', 'https://192.168.1.2/a.png', 'https://[::1]/a.png', 'https://nas.local/a.png']) {
    await assert.rejects(fetchImageToTemp(url), /not a public host/, url);
  }
  const redirect = async () => new Response(null, { status: 302, headers: { location: 'https://10.0.0.1/x.png' } });
  await assert.rejects(
    fetchImageToTemp('https://example.test/a.png', undefined, false, { fetchImpl: redirect as typeof fetch }),
    /not a public host/,
  );
});

test('mistakes the app parser would reject are refused', async () => {
  const root = await library();
  for (const body of ['<image href="a?b=1&c=2"/>', '<text>a&nbsp;b</text>', '<text>\u0001</text>']) {
    await assert.rejects(
      writeUnderlay(root, 'Shared/Open/p', { svg: `<svg viewBox="0 0 1024 1366">${body}</svg>`, status: 'ready' }),
      /well-formed/,
      body,
    );
  }
});

test('a symlinked folder config cannot lend its permission', async () => {
  const root = await library();
  const config = path.join(root, 'Shared/Closed/.folder.json');
  await fs.rm(config);
  await fs.symlink(path.join(root, 'Shared/Open/.folder.json'), config);
  await assert.rejects(readInk(root, 'Shared/Closed/p'), /symlink/);
});
