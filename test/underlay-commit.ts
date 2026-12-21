// Regression (#60 item 2 + the fetch_image tail). ai.svg, manifest.json and media/ai/ are
// separate files, so a write that fails partway must leave the page as it was: nothing on
// disk changes until the whole update is ready, the manifest goes last, and art is only
// garbage-collected once the manifest is committed.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mock, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { clearUnderlay, fetchImageToTemp, writeUnderlay } from '../src/page.js';
import { encodePng } from '../src/png.js';

const TEMPLATE = `<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">
<g id="region-todo" data-region="todo" transform="translate(40,100)"><rect width="400" height="300"/></g>
<g id="region-ainotes" data-region="ainotes" transform="translate(40,500)"><rect width="400" height="200"/></g>
</svg>`;
const EXISTING_AI = `<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">
  <g data-region="todo"><image href="media/ai/art.png" x="0" y="0" width="10" height="10"/></g>
  <g data-region="ainotes"><text>old note</text></g>
</svg>
`;
const REL = 'Shared/Test/2026-12-21';
const OLD_ART = 'old art bytes';

function png(shade: number): string {
  const pixels = new Uint8Array(4 * 4 * 4).fill(shade);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  return Buffer.from(encodePng({ width: 4, height: 4, pixels })).toString('base64');
}

async function makePage(): Promise<{ root: string; page: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'onion-commit-'));
  const page = path.join(root, REL);
  await fs.mkdir(path.join(page, 'media', 'ai'), { recursive: true });
  await fs.writeFile(path.join(page, 'template.svg'), TEMPLATE);
  await fs.writeFile(path.join(page, 'ai.svg'), EXISTING_AI);
  await fs.writeFile(path.join(page, 'media', 'ai', 'art.png'), OLD_ART);
  await fs.writeFile(
    path.join(page, 'manifest.json'),
    JSON.stringify({ size: [1024, 1366], layers: { ai: { file: 'ai.svg', status: 'ready' } } }),
  );
  return { root, page };
}

const art = (page: string) => fs.readFile(path.join(page, 'media', 'ai', 'art.png'), 'utf8');
const ai = (page: string) => fs.readFile(path.join(page, 'ai.svg'), 'utf8');
async function leftovers(dir: string): Promise<string[]> {
  return (await fs.readdir(dir, { recursive: true })).filter((f) => f.includes('.tmp-'));
}

/** Run `body` with every rename onto manifest.json failing, as if the process died there. */
async function withManifestCommitFailing(body: () => Promise<void>): Promise<void> {
  const real = fs.rename;
  const m = mock.method(fs, 'rename', async (from: string, to: string) => {
    if (path.basename(to) === 'manifest.json') throw new Error('simulated crash');
    return real(from, to);
  });
  try {
    await body();
  } finally {
    m.mock.restore();
  }
}

test('a manifest that turns unreadable mid-write leaves ai.svg and its art untouched', async () => {
  const { root, page } = await makePage();
  await assert.rejects(
    writeUnderlay(
      root,
      REL,
      { status: 'ready', merge: true, regions: [{ region: 'todo', lines: [{ text: 'new' }] }] },
      {
        icloud: {
          // Runs after the up-front manifest check, before anything is written.
          isDataless: async () => {
            await fs.writeFile(path.join(page, 'manifest.json'), '{ half a manif');
            return false;
          },
        },
      },
    ),
  );
  assert.equal(await ai(page), EXISTING_AI);
  assert.equal(await art(page), OLD_ART);
  assert.deepEqual(await leftovers(page), []);
});

test('art is not garbage-collected when the manifest commit fails', async () => {
  const { root, page } = await makePage();
  await withManifestCommitFailing(async () => {
    await assert.rejects(
      writeUnderlay(root, REL, { status: 'ready', regions: [{ region: 'todo', lines: [{ text: 'new' }] }] }),
      /simulated crash/,
    );
  });
  assert.equal(await art(page), OLD_ART);
  assert.deepEqual(await leftovers(page), []);
});

test('clear_underlay keeps the art when the manifest commit fails', async () => {
  const { root, page } = await makePage();
  await withManifestCommitFailing(async () => {
    await assert.rejects(clearUnderlay(root, REL), /simulated crash/);
  });
  assert.equal(await art(page), OLD_ART);
});

test('a refused write never overwrites existing art of the same name', async () => {
  const { root, page } = await makePage();
  await assert.rejects(
    writeUnderlay(root, REL, {
      status: 'ready',
      merge: true,
      regions: [
        { region: 'todo', images: [{ data: png(10), name: 'art', width: 10 }] },
        { region: 'no-such-region', lines: [{ text: 'x' }] },
      ],
    }),
    /no-such-region/,
  );
  assert.equal(await art(page), OLD_ART);
  assert.equal(await ai(page), EXISTING_AI);
});

test('a successful write still replaces the art, drops orphans and sets the status', async () => {
  const { root, page } = await makePage();
  await writeUnderlay(root, REL, {
    status: 'ready',
    merge: true,
    regions: [{ region: 'todo', images: [{ data: png(10), name: 'fresh', width: 10 }] }],
  });
  assert.deepEqual(await fs.readdir(path.join(page, 'media', 'ai')), ['fresh.png']);
  assert.match(await ai(page), /old note/);
  assert.match(await ai(page), /media\/ai\/fresh\.png/);
  const manifest = JSON.parse(await fs.readFile(path.join(page, 'manifest.json'), 'utf8'));
  assert.equal(manifest.layers.ai.status, 'ready');
  assert.ok(manifest.layers.ai.updated);
});

test('cleanup leaves another process\'s in-progress art alone', async () => {
  const { root, page } = await makePage();
  const staged = path.join(page, 'media', 'ai', 'other.png.tmp-999-0');
  await fs.writeFile(staged, 'half written');
  await writeUnderlay(root, REL, { status: 'ready', regions: [{ region: 'todo', lines: [{ text: 'new' }] }] });
  assert.equal(await fs.readFile(staged, 'utf8'), 'half written');
  await assert.rejects(art(page), 'the orphaned art itself is still removed');
});

/** Point fetch_image at a local server (it only accepts https URLs), keeping its fetch options. */
async function withServer(
  handler: http.RequestListener,
  body: (fetchImpl: typeof fetch) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  try {
    await body((_url, init) => fetch(`http://127.0.0.1:${port}/`, init));
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

test('fetch_image gives up on a download that stalls', { timeout: 5000 }, async () => {
  await withServer(
    (_req, res) => {
      res.writeHead(200);
      res.write('start'); // …and never finishes
    },
    async (fetchImpl) => {
      await assert.rejects(
        fetchImageToTemp('https://example.test/slow.png', 'slow', false, { fetchImpl, timeoutMs: 100 }),
        /timed out/,
      );
    },
  );
});

test('fetch_image stops reading once the 2 MB cap is passed', { timeout: 5000 }, async () => {
  let closedEarly = false;
  await withServer(
    (_req, res) => {
      res.writeHead(200);
      const timer = setInterval(() => res.write(Buffer.alloc(512 * 1024)), 5); // endless
      res.on('close', () => {
        clearInterval(timer);
        closedEarly = true;
      });
    },
    async (fetchImpl) => {
      await assert.rejects(
        fetchImageToTemp('https://example.test/huge.png', 'huge', false, { fetchImpl, timeoutMs: 4000 }),
        /too large/,
      );
      await new Promise((r) => setTimeout(r, 100));
      assert.ok(closedEarly, 'the connection was dropped, not drained');
    },
  );
});
