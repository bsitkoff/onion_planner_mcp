// A separate server process for test/page-lock.ts, driven over IPC. `pauseAt` = N stops the
// write at its Nth look at ai.svg (1: the early read, 2: the read under the page lock) until
// the parent says "go".
import { writeUnderlay } from '../../src/page.js';
import { encodePng } from '../../src/png.js';

const ART = Buffer.from(encodePng({ width: 4, height: 4, pixels: new Uint8Array(64).fill(255) })).toString('base64');

interface Job { root: string; rel: string; regions: string[]; pauseAt?: number }

process.on('message', async (job: Job | 'go') => {
  if (job === 'go') return;
  let looks = 0;
  try {
    for (const region of job.regions) {
      await writeUnderlay(
        job.root,
        job.rel,
        { status: 'ready', merge: true, regions: [{ region, lines: [{ text: `from ${region}` }], images: [{ data: ART, name: region, width: 10 }] }] },
        {
          icloud: {
            isDataless: async () => {
              if (++looks === job.pauseAt) {
                const go = new Promise<void>((r) => process.on('message', (m) => m === 'go' && r()));
                process.send!('paused');
                await go;
              }
              return false;
            },
          },
        },
      );
    }
    process.send!('done');
  } catch (e: any) {
    process.send!(`error: ${e.message}`);
  }
});
process.send!('ready');
