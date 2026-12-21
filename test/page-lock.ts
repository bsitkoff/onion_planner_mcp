// Regression: Bridget's planner jobs run in separate sessions, each with its own server
// process, and merge into the same page. The read → merge → write must not interleave across
// processes, or the later write drops the region the earlier one just added. The lock belongs
// to the OS, so a job that dies holding it can't block the next one.
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearUnderlay, writeUnderlay } from '../src/page.js';

const WRITER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', 'page-writer.ts');
const REL = 'Shared/Test/2026-12-21';
const A = Array.from({ length: 10 }, (_, i) => `a${i}`);
const B = Array.from({ length: 10 }, (_, i) => `b${i}`);
const TEMPLATE = `<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg">
${[...A, ...B].map((n, i) => `<g id="region-${n}" data-region="${n}" data-fill="ai" transform="translate(40,${40 + i * 60})"><rect width="400" height="50"/></g>`).join('\n')}
</svg>`;

async function makePage(): Promise<{ root: string; page: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'onion-lock-'));
  const page = path.join(root, REL);
  await fs.mkdir(page, { recursive: true });
  await fs.writeFile(path.join(page, 'template.svg'), TEMPLATE);
  await fs.writeFile(path.join(page, 'ai.svg'), '<svg viewBox="0 0 1024 1366" xmlns="http://www.w3.org/2000/svg"></svg>\n');
  await fs.writeFile(
    path.join(page, 'manifest.json'),
    JSON.stringify({ size: [1024, 1366], layers: { ai: { file: 'ai.svg', status: 'ready' } } }),
  );
  return { root, page };
}

const ai = (page: string) => fs.readFile(path.join(page, 'ai.svg'), 'utf8');
const missing = (svg: string, names: string[]) => names.filter((n) => !svg.includes(`from ${n}<`));

async function next(child: ChildProcess): Promise<string> {
  const [m] = await once(child, 'message', { signal: AbortSignal.timeout(8000) });
  return m as string;
}

async function withWriters(n: number, body: (...w: ChildProcess[]) => Promise<void>): Promise<void> {
  const kids = Array.from({ length: n }, () => fork(WRITER, { execArgv: ['--import', 'tsx'] }));
  try {
    assert.deepEqual(await Promise.all(kids.map(next)), kids.map(() => 'ready'));
    await body(...kids);
  } finally {
    for (const k of kids) k.kill('SIGKILL');
  }
}

test('a second process waits for the one that holds the page, then keeps its region', async () => {
  const { root, page } = await makePage();
  await withWriters(2, async (a, b) => {
    a.send({ root, rel: REL, regions: ['a0'], pauseAt: 2 });
    assert.equal(await next(a), 'paused');
    let bDone = false;
    const bResult = next(b).then((m) => { bDone = true; return m; });
    b.send({ root, rel: REL, regions: ['b0'] });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(bDone, false, 'b is still waiting');
    a.send('go');
    assert.equal(await next(a), 'done');
    assert.equal(await bResult, 'done');
  });
  assert.deepEqual(missing(await ai(page), ['a0', 'b0']), []);
});

test('two processes writing ten regions each lose no text and no art', async () => {
  const { root, page } = await makePage();
  await withWriters(2, async (a, b) => {
    const results = Promise.all([next(a), next(b)]);
    a.send({ root, rel: REL, regions: A });
    b.send({ root, rel: REL, regions: B });
    assert.deepEqual(await results, ['done', 'done']);
  });
  assert.deepEqual(missing(await ai(page), [...A, ...B]), []);
  const art = await fs.readdir(path.join(page, 'media', 'ai'));
  assert.deepEqual(art.sort(), [...A, ...B].map((n) => `${n}.png`));
});

test('a process killed while holding the page does not block the next write', async () => {
  const { root, page } = await makePage();
  await withWriters(1, async (a) => {
    a.send({ root, rel: REL, regions: ['a0'], pauseAt: 2 });
    assert.equal(await next(a), 'paused');
    a.kill('SIGKILL');
    await once(a, 'exit');
    const start = Date.now();
    await writeUnderlay(root, REL, { status: 'ready', merge: true, regions: [{ region: 'b0', lines: [{ text: 'from b0' }] }] });
    assert.ok(Date.now() - start < 2000, 'went straight through');
  });
  assert.deepEqual(missing(await ai(page), ['b0']), []);
});

test('a page held too long is refused with nothing written; other pages are free', async () => {
  const { root, page } = await makePage();
  const other = 'Shared/Test/2026-12-22';
  await fs.cp(page, path.join(root, other), { recursive: true });
  await withWriters(1, async (a) => {
    a.send({ root, rel: REL, regions: ['a0'], pauseAt: 2 });
    assert.equal(await next(a), 'paused');
    const before = await ai(page);
    const write = { status: 'ready' as const, merge: true, regions: [{ region: 'b0', lines: [{ text: 'from b0' }] }] };
    await assert.rejects(writeUnderlay(root, REL, write, { lockWaitMs: 200 }), /still being updated/);
    await assert.rejects(clearUnderlay(root, REL, { lockWaitMs: 200 }), /still being updated/);
    assert.equal(await ai(page), before);
    await writeUnderlay(root, other, write, { lockWaitMs: 200 });
  });
});

test('writes in the same process take turns too', async () => {
  const { root, page } = await makePage();
  await Promise.all(
    A.map((region) =>
      writeUnderlay(root, REL, { status: 'ready', merge: true, regions: [{ region, lines: [{ text: `from ${region}` }] }] }),
    ),
  );
  assert.deepEqual(missing(await ai(page), A), []);
});
