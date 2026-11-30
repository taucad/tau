import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeFsProvider } from '#backend/node/provider.js';

/*
 * A Node disk that fills while a batch writes a file in a parent the batch made: `ENOSPC` here is an I/O failure after
 * the batch changed the tree, so its receipt stays `uncertain`. Only OPFS marks its own full-disk refusal (STO-25 E1a
 * fix round 1).
 */

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

it('keeps a Node batch write that hit ENOSPC after making its parent uncertain', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tau-node-enospc-')));
  roots.push(root);
  const provider = new NodeFsProvider(root);
  const full = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  const data = new Blob(['x']);
  Object.defineProperty(data, 'stream', {
    value: () =>
      new ReadableStream({
        pull(controller) {
          controller.error(full);
        },
      }),
  });

  const [receipt] = await provider.applyBatch([{ op: 'write', path: 'made/doc.bin', data }]);

  expect(receipt).toMatchObject({ outcome: 'uncertain', error: { code: 'ENOSPC' } });
});
