import { contentDigest, digestContent } from '@taucad/cache-core';
import type { CacheCodec, ComputeAction } from '@taucad/cache-core';
import type { KernelIssue } from '#types/runtime.types.js';

/** What the store keeps for one model used by another kernel: its GLB and the warnings its kernel gave. */
export type StoredModelMesh = {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly issues: readonly KernelIssue[];
};

const codecIdentity = { id: '@taucad/runtime/model-mesh', version: '1' } as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The store action of one model mesh, named by the hash of everything the mesh was made from. */
export const modelMeshAction = (dependencyHash: string): ComputeAction => ({
  schemaVersion: 1,
  namespace: '@taucad/runtime/model-mesh',
  producer: { id: '@taucad/runtime/model-mesh', version: '1', implementationAssets: [] },
  operation: 'render',
  inputs: [
    {
      kind: 'content',
      role: 'runtime-dependency-set',
      digest: contentDigest({ value: `sha256:${dependencyHash}`, name: 'model dependency hash' }),
    },
  ],
  arguments: {},
  environment: {},
  codec: codecIdentity,
});

/** The GLB is a content leaf of its own, so equal meshes are stored once. */
export const modelMeshCodec: CacheCodec<StoredModelMesh> = {
  ...codecIdentity,
  mediaType: 'application/vnd.taucad.model-mesh+json',
  async encode({ value }) {
    const bytes = new Uint8Array(value.bytes);
    const digest = await digestContent({ bytes });
    return {
      bytes: new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, digest, issues: value.issues })),
      content: [bytes],
      digests: [digest],
    };
  },
  async decode({ bytes, signal, readContent }) {
    const root: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isRecord(root) || root['schemaVersion'] !== 1 || typeof root['digest'] !== 'string') {
      throw new TypeError('Invalid stored model mesh.');
    }
    const digest = contentDigest({ value: root['digest'], name: 'model mesh' });
    const mesh = await readContent?.({ digest });
    signal.throwIfAborted();
    if (!mesh || !Array.isArray(root['issues'])) {
      throw new Error('Missing model mesh content.');
    }
    // The codec above wrote these issues; the store verified the bytes.
    return { bytes: new Uint8Array(mesh), issues: root['issues'] as KernelIssue[] };
  },
};
