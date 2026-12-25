import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { base64WireToBytes, bytesToBase64Wire } from '#base64-wire.js';

describe('base64 wire', () => {
  it('should round-trip bytes longer than one encoding part', () => {
    const bytes = Uint8Array.from({ length: 70_000 }, (_, index) => index % 256);

    expect(bytesToBase64Wire(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    expect(base64WireToBytes(bytesToBase64Wire(bytes))).toEqual(bytes);
  });

  /* A browser worker's stack is a fraction of a page's. `tools/pnpm/patches/uint8array-extras@1.6.0.patch` keeps each
   * encoding part inside it; without the patch this throws `Maximum call stack size exceeded`. */
  it('should encode 1 MiB within the stack of a worker', async () => {
    const worker = new Worker(
      `const { parentPort } = require('node:worker_threads');
       import(${JSON.stringify(import.meta.resolve('uint8array-extras'))}).then(({ uint8ArrayToBase64 }) =>
         parentPort.postMessage(uint8ArrayToBase64(new Uint8Array(1024 * 1024)).length));`,
      { eval: true, resourceLimits: { stackSizeMb: 0.5 } },
    );
    try {
      const [length] = (await once(worker, 'message')) as [number];
      expect(length).toBe(Math.ceil((1024 * 1024) / 3) * 4);
    } finally {
      await worker.terminate();
    }
  });
});
