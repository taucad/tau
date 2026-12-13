import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { ObjectStorageServiceContract } from '@taucad/api-object-storage';
import { readRetiredManifest } from '#publications/publication-deletion.js';

/** A private store holding one manifest object of `value`, serialized. */
const storageHolding = (value: unknown): Pick<ObjectStorageServiceContract, 'getBlob'> => {
  const bytes = Buffer.from(JSON.stringify(value));
  return {
    getBlob: async () => ({
      body: Readable.from([bytes]),
      contentType: 'application/json',
      etag: 'e',
      contentLength: bytes.byteLength,
    }),
  };
};

const manifest = {
  version: 1,
  entryPath: 'main.ts',
  files: {},
  kernels: [],
  runtime: '@taucad/runtime@0.1.0',
  parameters: {},
  createdAt: '2026-11-01T00:00:00.000Z',
};

describe('readRetiredManifest', () => {
  it('should read back a manifest whose project id predates the project id format', async () => {
    const read = await readRetiredManifest(
      storageHolding({ ...manifest, projectId: 'legacy-repo_7' }),
      'publications/p/a.json',
    );

    expect(read.projectId).toBe('legacy-repo_7');
  });

  it('should reject a manifest with no project id', async () => {
    await expect(readRetiredManifest(storageHolding(manifest), 'publications/p/a.json')).rejects.toThrow(/projectId/u);
  });
});
