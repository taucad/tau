import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import { createMockKernelRuntime } from '@taucad/runtime-testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CacheRequiredError,
  canonicalizeComputeAction,
  contentDigest,
  digestAction,
  digestContent,
} from '@taucad/cache-core';
import type { ComputeAction } from '@taucad/cache-core';
import type {
  ComputeGeneration,
  ComputeStoreEntry,
  ComputeReuseScope,
  ComputeScopeSettlement,
  KernelComputeCapability,
} from '@taucad/runtime/kernel';
import { decodeStoredEnvelope, encodeStoredEnvelope } from '#compute-stored-envelope.js';
import { createComputeWorkerTransport } from '#compute-worker-transport.js';
import { createPicogkComputeReuse } from '#picogk-compute-reuse.js';
import { createPicogkKernelDefinition } from '#picogk-kernel-definition.js';
import type { PicogkKernelContext } from '#picogk-kernel-definition.js';
import { picogkRenderSchema } from '#picogk-render.schemas.js';
import { picogkOptionsSchema } from '#picogk.schemas.js';
import {
  checkComputeRecord,
  computeNamespace,
  createCanonicalFragments,
  floatBits,
  parseComputeManifest,
  readComputeManifest,
  readComputeResult,
  validateCanonicalFragments,
  validateComputeAction,
  validateLayoutBytes,
  validateMeshBytes,
} from '#picogk-compute-contract.js';

// A pass-through, so a test can make the shared per-record check refuse one preload entry.
vi.mock(import('#picogk-compute-contract.js'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, checkComputeRecord: vi.fn(actual.checkComputeRecord) };
});

const asset = contentDigest({ value: `sha256:${'a'.repeat(64)}` });
const producer = { id: 'picogk-test', version: '1', implementationAssets: [asset] };
const environment = { arithmetic: 'float32-ordered', profile: 'test' };
const options = { producer, environment, maxEncodedBytes: 1_000_000, maxNativeBytes: 1_000_000, maxEntries: 8 };
const { signal } = new AbortController();
const roots: string[] = [];
const temporary = async () => {
  const root = await mkdtemp(join(tmpdir(), 'tau-picogk-compute-'));
  roots.push(root);
  return root;
};
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
  vi.restoreAllMocks();
});
const makeRecord = async (value = 1): Promise<ComputeStoreEntry & { nativeBytes: number; computeDuration: number }> => {
  const action: ComputeAction = {
    schemaVersion: 1,
    namespace: computeNamespace,
    producer,
    environment,
    operation: 'voxels.sign-equal',
    inputs: [
      { kind: 'content', role: 'left', digest: asset },
      { kind: 'content', role: 'right', digest: asset },
    ],
    arguments: {},
    codec: { id: 'picogk.bool', version: '2' },
  };
  const bytes = encodeStoredEnvelope({
    body: new Uint8Array([value]),
    family: 'bool',
    nativeAllowance: 0,
    maximumEncoded: 1024,
  });
  return {
    action,
    bytes,
    actionDigest: await digestAction({ action }),
    contentDigest: await digestContent({ bytes }),
    mediaType: 'application/vnd.picogk.bool',
    determinism: 'byte-exact',
    nativeBytes: 0,
    computeDuration: 3,
  };
};
// A public scope contract fixture: its deferred tail makes retirement and required errors observable.
const capabilityFixture = (generation = 1, warmFailure?: Error) => {
  const tail = Promise.withResolvers<ComputeScopeSettlement>();
  const close = vi.fn<ComputeReuseScope['close']>(() => ({ settled: tail.promise }));
  const scope: ComputeReuseScope = {
    generation: generation as ComputeGeneration,
    warm: vi.fn<ComputeReuseScope['warm']>(async () => {
      if (warmFailure) {
        throw warmFailure;
      }
      return { status: 'imported', imported: [], omitted: [], bytes: 0 };
    }),
    announce: vi.fn<ComputeReuseScope['announce']>(({ entries }) => ({
      admitted: entries.flatMap((entry) =>
        entry.kind === 'action' && entry.computeDuration >= 1 ? [entry.digest] : [],
      ),
      rejected: [],
    })),
    close,
  };
  const compute: KernelComputeCapability = {
    status: 'on',
    mode: 'memory',
    evaluate: vi.fn(),
    openScope: vi.fn(() => scope),
  };
  return {
    compute,
    scope,
    close,
    tail,
    settle: () => {
      tail.resolve({ status: 'published', published: [], omitted: [], conflicts: [] });
    },
  };
};
type DeliveredRecord = Awaited<ReturnType<typeof makeRecord>>;
// A voxel union whose envelope declares `allowance` while the worker reports `nativeBytes` as its actual charge.
const makeVoxelRecord = async (input: {
  readonly tag: number;
  readonly allowance: number;
  readonly nativeBytes: number;
  readonly computeDuration: number;
  readonly left?: DeliveredRecord;
}): Promise<DeliveredRecord> => {
  const action: ComputeAction = {
    schemaVersion: 1,
    namespace: computeNamespace,
    producer,
    environment,
    operation: 'voxels.union',
    inputs: [
      input.left
        ? { kind: 'action', role: 'left', digest: input.left.actionDigest }
        : { kind: 'content', role: 'left', digest: asset },
      {
        kind: 'content',
        role: 'right',
        digest: contentDigest({ value: `sha256:${input.tag.toString(16).padStart(64, '0')}` }),
      },
    ],
    arguments: {},
    codec: { id: 'picogk.vdb-stream', version: '2' },
  };
  const bytes = encodeStoredEnvelope({
    body: new Uint8Array(16).fill(input.tag),
    family: 'vdb',
    nativeAllowance: input.allowance,
    maximumEncoded: 1024,
  });
  return {
    action,
    bytes,
    actionDigest: await digestAction({ action }),
    contentDigest: await digestContent({ bytes }),
    mediaType: 'application/vnd.picogk.vdb',
    determinism: 'equivalent',
    nativeBytes: input.nativeBytes,
    computeDuration: input.computeDuration,
  };
};
const writeManifest = async (root: string, records: DeliveredRecord[]) => {
  const wire = await Promise.all(
    records.map(async (record) => {
      const filename = `${record.contentDigest.slice(7)}.${record.mediaType === 'application/vnd.picogk.vdb' ? 'vdb' : 'bool'}`;
      await writeFile(join(root, filename), record.bytes);
      const { bytes, ...entry } = record;
      return { ...entry, canonicalAction: canonicalizeComputeAction(record.action), filename, size: bytes.byteLength };
    }),
  );
  const manifest = {
    version: 1,
    generation: 1,
    producer,
    environment,
    ...createCanonicalFragments(options),
    records: wire,
  };
  const path = join(root, 'result.json');
  await writeFile(path, JSON.stringify(manifest));
  return { path, manifest, context: { sessionRoot: root, generation: 1, ...options, signal } };
};

describe('PicoGK persisted framing and operation contracts', () => {
  it.each(['vdb', 'mesh', 'bool', 'layout'] as const)(
    'should retain a bounded body view and exact allowance for %s',
    (family) => {
      const nativeAllowance = family === 'vdb' || family === 'mesh' ? 64 : 0;
      const bytes = encodeStoredEnvelope({
        body: new Uint8Array([0, 1, 2]),
        family,
        nativeAllowance,
        maximumEncoded: 67,
      });
      const decoded = decodeStoredEnvelope({ bytes, family, maximumEncoded: 67, maximumNative: 64 });
      expect(decoded.body).toEqual(new Uint8Array([0, 1, 2]));
      expect(decoded.body.buffer).toBe(bytes.buffer);
      expect(decoded.nativeAllowance).toBe(nativeAllowance);
      expect(decoded.semanticBodyDigest).toMatch(/^sha256:[a-f\d]{64}$/u);
    },
  );
  it('should reject wrong framing, family, flags, SHA and overflow before exposing a body', () => {
    const bytes = encodeStoredEnvelope({
      body: new Uint8Array([1]),
      family: 'bool',
      nativeAllowance: 0,
      maximumEncoded: 65,
    });
    for (const offset of [0, 8, 12, 16, 24, 32, 64]) {
      const corrupt = new Uint8Array(bytes);
      corrupt[offset] = (corrupt[offset] ?? 0) + 1;
      expect(() =>
        decodeStoredEnvelope({ bytes: corrupt, family: 'bool', maximumEncoded: 65, maximumNative: 64 }),
      ).toThrow(TypeError);
    }
    expect(() => decodeStoredEnvelope({ bytes, family: 'mesh', maximumEncoded: 65, maximumNative: 0 })).toThrow(
      TypeError,
    );
    expect(() => decodeStoredEnvelope({ bytes, family: 'bool', maximumEncoded: 64, maximumNative: 0 })).toThrow(
      TypeError,
    );
    expect(() =>
      encodeStoredEnvelope({ body: bytes, family: 'bool', nativeAllowance: -1, maximumEncoded: 1000 }),
    ).toThrow(TypeError);
    expect(() => encodeStoredEnvelope({ body: bytes, family: 'bool', nativeAllowance: 0, maximumEncoded: 64 })).toThrow(
      TypeError,
    );
    expect(() => decodeStoredEnvelope({ bytes, family: 'bool', maximumEncoded: Number.NaN, maximumNative: 0 })).toThrow(
      TypeError,
    );
  });
  it('should retain float32 signs, rounding and distinct algorithm identities', async () => {
    expect(floatBits(-0)).toBe('80000000');
    expect(floatBits(0)).toBe('00000000');
    expect(floatBits(1 / 3)).toBe('3eaaaaab');
    expect(() => floatBits(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    expect(() => floatBits(Number.MAX_VALUE)).toThrow(TypeError);
    const { action } = await makeRecord();
    expect(() => {
      validateComputeAction(action);
    }).not.toThrow();
    expect(() => {
      validateComputeAction({
        ...action,
        inputs: [...action.inputs]
          .reverse()
          .map((operand, index) => ({ ...operand, role: index === 0 ? 'right' : 'left' })),
      });
    }).toThrow(TypeError);
    expect(() => {
      validateComputeAction({ ...action, arguments: { callback: true } });
    }).toThrow();
    expect(() => {
      validateComputeAction({ ...action, codec: { id: 'picogk.layout', version: '2' } });
    }).toThrow(TypeError);
    const fragments = createCanonicalFragments({ producer, environment: { 日本: 'é', value: [true, null, 1e-7] } });
    expect(() => {
      validateCanonicalFragments({ producer, environment: { 日本: 'é', value: [true, null, 1e-7] }, ...fragments });
    }).not.toThrow();
    expect(() => {
      validateCanonicalFragments({ producer, environment, ...fragments });
    }).toThrow(TypeError);
  });
  it('should reject invalid mesh placement, index topology and layout stability while preserving infinity sentinels', () => {
    const mesh = new Uint8Array(84 + 36 + 12),
      view = new DataView(mesh.buffer);
    view.setUint32(0, 0x31_50_4b_50, true);
    view.setUint32(4, 1, true);
    view.setUint32(8, 3, true);
    view.setUint32(12, 3, true);
    for (let index = 0; index < 16; index++) {
      view.setFloat32(20 + index * 4, index % 5 === 0 ? 1 : 0, true);
    }
    expect(() => {
      validateMeshBytes(mesh);
    }).not.toThrow();
    view.setUint32(120, 3, true);
    expect(() => {
      validateMeshBytes(mesh);
    }).toThrow(TypeError);
    view.setUint32(120, 0, true);
    view.setFloat32(32, 1, true);
    expect(() => {
      validateMeshBytes(mesh);
    }).toThrow(TypeError);
    const layout = new Uint8Array(64),
      layoutView = new DataView(layout.buffer);
    layout.set(new TextEncoder().encode('PKLAY001'));
    layoutView.setUint32(8, 1, true);
    layoutView.setUint32(12, 1, true);
    layoutView.setFloat32(40, Number.POSITIVE_INFINITY, true);
    expect(() => {
      validateLayoutBytes(layout);
    }).not.toThrow();
    layoutView.setFloat32(40, Number.NaN, true);
    expect(() => {
      validateLayoutBytes(layout);
    }).toThrow(TypeError);
    layoutView.setFloat32(40, 0, true);
    layoutView.setUint32(16, 3, true);
    expect(() => {
      validateLayoutBytes(layout);
    }).toThrow(TypeError);
  });
  it('should reject foreign, duplicate, mismatched, symlinked and corrupt manifests atomically', async () => {
    const root = await temporary(),
      foreign = await temporary(),
      record = await makeRecord();
    const fixture = await writeManifest(root, [record]);
    expect(await readComputeManifest(fixture)).toEqual([record]);
    const outside = await writeManifest(foreign, [record]);
    await expect(readComputeManifest({ ...fixture, path: outside.path })).rejects.toThrow(TypeError);
    await writeFile(fixture.path, JSON.stringify({ ...fixture.manifest, generation: 2 }));
    await expect(readComputeManifest(fixture)).rejects.toThrow(TypeError);
    await writeFile(
      fixture.path,
      JSON.stringify({ ...fixture.manifest, records: [...fixture.manifest.records, ...fixture.manifest.records] }),
    );
    await expect(readComputeManifest(fixture)).rejects.toThrow(TypeError);
    // A record file named for another codec family is refused.
    await writeFile(
      fixture.path,
      JSON.stringify({
        ...fixture.manifest,
        records: fixture.manifest.records.map((wire) => ({ ...wire, filename: `${wire.contentDigest.slice(7)}.vdb` })),
      }),
    );
    await expect(parseComputeManifest(fixture)).rejects.toThrow('Compute action/codec identity mismatch.');
    await writeFile(fixture.path, JSON.stringify(fixture.manifest));
    const filename = fixture.manifest.records[0]?.filename;
    if (!filename) {
      throw new Error('Missing record');
    }
    await writeFile(join(root, filename), new Uint8Array(record.bytes.length));
    await expect(readComputeManifest(fixture)).rejects.toThrow(TypeError);
    await rm(join(root, filename));
    await symlink(join(foreign, filename), join(root, filename));
    await expect(readComputeManifest(fixture)).rejects.toThrow(TypeError);
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(
      readComputeManifest({ ...fixture, context: { ...fixture.context, signal: cancelled.signal } }),
    ).rejects.toThrow();
  });
});

describe('PicoGK bounded resident binding and lifecycle', () => {
  it('should preserve late export bytes through disposal and release them at the returned settlement boundary', async () => {
    const adapter = createPicogkComputeReuse(options),
      fixture = capabilityFixture(),
      record = await makeRecord();
    const job = await adapter.openJob({ compute: fixture.compute, signal });
    if (!job) {
      throw new Error('Missing job');
    }
    expect(await job.acceptDelivered([record])).toEqual([record.actionDigest]);
    record.bytes.fill(0);
    const receipt = job.finish('delivered');
    adapter.dispose();
    expect(adapter.resident.stats().encodedBytes).toEqual({ status: 'known', bytes: 65 });
    const exported = await adapter.resident.exportEntries({ digests: [record.actionDigest], signal });
    expect(
      decodeStoredEnvelope({
        bytes: exported.entries[0]?.bytes ?? new Uint8Array(),
        family: 'bool',
        maximumEncoded: 1024,
        maximumNative: 0,
      }).body,
    ).toEqual(new Uint8Array([1]));
    fixture.settle();
    await receipt.settled;
    expect(adapter.resident.stats().encodedBytes).toEqual({ status: 'known', bytes: 0 });
    await expect(adapter.openJob({ compute: fixture.compute, signal })).rejects.toThrow('disposed');
  });
  it('should rollback failed output and fence a clear or cancellation before delivery', async () => {
    const adapter = createPicogkComputeReuse(options),
      fixture = capabilityFixture(),
      record = await makeRecord();
    const job = await adapter.openJob({ compute: fixture.compute, signal });
    if (!job) {
      throw new Error('Missing job');
    }
    await job.acceptDelivered([record]);
    const receipt = job.finish('failed');
    expect(adapter.resident.contains({ digest: record.actionDigest })).toBe(false);
    fixture.settle();
    await receipt.settled;
    const nextFixture = capabilityFixture(),
      next = await adapter.openJob({ compute: nextFixture.compute, signal });
    if (!next) {
      throw new Error('Missing job');
    }
    adapter.resident.clear({ generation: 2 as ComputeGeneration });
    expect(next.signal.aborted).toBe(true);
    expect(() => next.preload()).toThrow();
    await expect(next.acceptDelivered([record])).rejects.toThrow();
    const closed = next.finish('cancelled');
    nextFixture.settle();
    await closed.settled;
    expect(adapter.resident.stats().logicalBytes).toBe(0);
    adapter.dispose();
  });
  it('should validate the whole batch before mutation and omit low-cost, conflicting or over-budget records', async () => {
    const adapter = createPicogkComputeReuse(options),
      fixture = capabilityFixture(),
      record = await makeRecord();
    const job = await adapter.openJob({ compute: fixture.compute, signal });
    if (!job) {
      throw new Error('Missing job');
    }
    await expect(job.acceptDelivered([record, record])).rejects.toThrow(TypeError);
    expect(adapter.resident.stats().entries).toBe(0);
    await expect(job.acceptDelivered([{ ...record, nativeBytes: -1 }])).rejects.toThrow(TypeError);
    expect(await job.acceptDelivered([{ ...record, computeDuration: 0 }])).toEqual([]);
    expect(await job.acceptDelivered([record])).toEqual([record.actionDigest]);
    const conflict = await makeRecord(0);
    expect(await job.acceptDelivered([conflict])).toEqual([]);
    expect(adapter.resident.stats().omissions).toBeGreaterThan(0);
    const result = await adapter.resident.importEntries({
      entries: [{ ...record, action: { ...record.action, producer: { ...producer, version: 'wrong' } } }],
      signal,
    });
    expect(result.omitted).toEqual([record.actionDigest]);
    const receipt = job.finish('delivered');
    fixture.settle();
    await receipt.settled;
    adapter.dispose();
    const small = createPicogkComputeReuse({ ...options, maxEncodedBytes: 65 });
    const omitted = await small.resident.importEntries({ entries: [record], signal });
    expect(omitted.omitted).toEqual([record.actionDigest]);
    small.dispose();
  });
  it('should return the off path without opening a scope and preserve required warm failures', async () => {
    const adapter = createPicogkComputeReuse(options);
    expect(await adapter.openJob({ compute: { status: 'off' }, signal })).toBeUndefined();
    const failure = new CacheRequiredError('required store unavailable'),
      fixture = capabilityFixture(1, failure);
    await expect(adapter.openJob({ compute: fixture.compute, signal })).rejects.toBe(failure);
    expect(fixture.close).toHaveBeenCalledWith({ outcome: 'failed' });
    fixture.settle();
    adapter.dispose();
    expect(() => createPicogkComputeReuse({ ...options, maxEntries: -1 })).toThrow(TypeError);
  });
});

describe('PicoGK generation and bounded eviction boundaries', () => {
  it('should evict the oldest distinct action and export omissions without losing the retained action', async () => {
    const adapter = createPicogkComputeReuse({ ...options, maxEntries: 1 });
    const first = await makeRecord();
    const action: ComputeAction = {
      ...first.action,
      inputs: [
        ...first.action.inputs.slice(0, 1),
        { kind: 'content', role: 'right', digest: contentDigest({ value: `sha256:${'b'.repeat(64)}` }) },
      ],
    };
    const second = { ...first, action, actionDigest: await digestAction({ action }) };
    const imported = await adapter.resident.importEntries({ entries: [first, second], signal });
    expect(imported.imported).toEqual([first.actionDigest, second.actionDigest]);
    expect(adapter.resident.stats().evictions).toBe(1);
    expect(adapter.resident.contains({ digest: first.actionDigest })).toBe(false);
    const exported = await adapter.resident.exportEntries({
      digests: [first.actionDigest, second.actionDigest],
      signal,
    });
    expect(exported.omitted).toEqual([first.actionDigest]);
    const repeated = await adapter.resident.importEntries({ entries: [second], signal });
    expect(repeated.imported).toEqual([second.actionDigest]);
    expect(adapter.resident.stats().entries).toBe(1);
    const wrongContent = await adapter.resident.importEntries({
      entries: [{ ...second, contentDigest: asset }],
      signal,
    });
    expect(wrongContent.omitted).toEqual([second.actionDigest]);
    const wrongAction = await adapter.resident.importEntries({
      entries: [{ ...second, actionDigest: first.actionDigest }],
      signal,
    });
    expect(wrongAction.omitted).toEqual([first.actionDigest]);
    adapter.dispose();
  });
  it('should reject stale scopes and abort active work when the adapter retires', async () => {
    const adapter = createPicogkComputeReuse(options);
    adapter.resident.clear({ generation: 2 as ComputeGeneration });
    const stale = capabilityFixture(1);
    await expect(adapter.openJob({ compute: stale.compute, signal })).rejects.toThrow('Stale');
    expect(stale.close).toHaveBeenCalledWith({ outcome: 'failed' });
    stale.settle();
    const fixture = capabilityFixture(2);
    const job = await adapter.openJob({ compute: fixture.compute, signal });
    if (!job) {
      throw new Error('Missing job');
    }
    adapter.dispose();
    expect(job.signal.aborted).toBe(true);
    expect(() => job.preload()).toThrow('disposed');
    const receipt = job.finish('cancelled');
    expect(() => job.finish('cancelled')).toThrow('already closed');
    fixture.settle();
    await receipt.settled;
  });
  it('should fence generation changes while an asynchronous import validates a record', async () => {
    const adapter = createPicogkComputeReuse(options);
    const record = await makeRecord();
    const pending = adapter.resident.importEntries({ entries: [record], signal });
    adapter.resident.clear({ generation: 2 as ComputeGeneration });
    expect(await pending).toEqual({ imported: [], omitted: [record.actionDigest] });
    expect(adapter.resident.stats().entries).toBe(0);
    adapter.dispose();
  });
});

describe('PicoGK worker request directory ownership', () => {
  it('should remove only each owned UUID directory before persistence settles and bound repeated Go requests', async () => {
    const root = await temporary(),
      transport = createComputeWorkerTransport(options);
    await writeFile(join(root, 'scene.bin'), new Uint8Array([3, 1, 4]));
    for (let iteration = 0; iteration < 12; iteration++) {
      const fixture = capabilityFixture();

      // oxlint-disable-next-line no-await-in-loop -- Each Go must finish ownership retirement before the next request.
      const job = await transport.open({ compute: fixture.compute, sessionRoot: root, signal });
      if (!job) {
        throw new Error('Missing job');
      }
      expect(job.request.preloadManifest).toMatch(/compute-[a-f\d-]{36}\/preload.json$/u);

      // oxlint-disable-next-line no-await-in-loop -- Retire each owned directory before inspecting the next one.
      const receipt = await job.delivered(undefined);

      // oxlint-disable-next-line no-await-in-loop -- Inspect the retired request before the next Go.
      const paths = await readdir(root);
      expect(paths.filter((name) => name.startsWith('compute-'))).toEqual([]);
      fixture.settle();

      // oxlint-disable-next-line no-await-in-loop -- Observe each retirement tail in order.
      await receipt.settled;
    }
    expect(new Uint8Array(await readFile(join(root, 'scene.bin')))).toEqual(new Uint8Array([3, 1, 4]));
    transport.dispose();
  });
  it('should preload durable store entries that carry requiredContent as exact worker records', async () => {
    const root = await temporary(),
      transport = createComputeWorkerTransport(options),
      fixture = capabilityFixture(),
      record = await makeRecord();
    // The shape a durable engine's `get` returns (sqlite and indexeddb attach the storage closure).
    const stored: ComputeStoreEntry = {
      action: record.action,
      actionDigest: record.actionDigest,
      contentDigest: record.contentDigest,
      mediaType: record.mediaType,
      bytes: record.bytes,
      requiredContent: [asset],
      determinism: record.determinism,
    };
    expect(await transport.resident.importEntries({ entries: [stored], signal })).toEqual({
      imported: [record.actionDigest],
      omitted: [],
    });
    const job = await transport.open({ compute: fixture.compute, sessionRoot: root, signal });
    if (!job) {
      throw new Error('Missing job');
    }
    const preload = JSON.parse(await readFile(job.request.preloadManifest, 'utf8')) as {
      records: Array<Record<string, unknown>>;
    };
    // The worker's reader requires exactly these record fields (ComputeWorkerSession.cs `Fields`).
    expect(preload.records.map((entry) => Object.keys(entry).toSorted())).toEqual([
      [
        'action',
        'actionDigest',
        'canonicalAction',
        'computeDuration',
        'contentDigest',
        'determinism',
        'filename',
        'mediaType',
        'nativeBytes',
        'size',
      ],
    ]);
    const filename = String(preload.records[0]?.['filename']);
    expect(new Uint8Array(await readFile(join(job.request.preloadManifest, '..', filename)))).toEqual(record.bytes);
    const receipt = await job.delivered(undefined);
    expect(receipt.omission).toBeUndefined();
    fixture.settle();
    await receipt.settled;
    transport.dispose();
  });
  it('should publish validated bytes after delivery, omit corrupt optional results and clean cancelled requests', async () => {
    const root = await temporary(),
      transport = createComputeWorkerTransport(options),
      fixture = capabilityFixture();
    const job = await transport.open({ compute: fixture.compute, sessionRoot: root, signal });
    if (!job) {
      throw new Error('Missing job');
    }
    await writeManifest(join(job.request.preloadManifest, '..'), [await makeRecord()]);
    const delivered = await job.delivered(job.request.resultManifest);
    expect(delivered.omission).toBeUndefined();
    expect(transport.resident.stats().entries).toBe(1);
    fixture.settle();
    await delivered.settled;
    const corruptFixture = capabilityFixture(),
      corrupt = await transport.open({ compute: corruptFixture.compute, sessionRoot: root, signal });
    if (!corrupt) {
      throw new Error('Missing job');
    }
    const omitted = await corrupt.delivered(join(root, 'result.json'));
    expect(omitted.omission?.boundary).toBe('result');
    expect(corruptFixture.close).toHaveBeenCalledWith({ outcome: 'failed' });
    corruptFixture.settle();
    await omitted.settled;
    const cancel = new AbortController(),
      cancelFixture = capabilityFixture(),
      cancelled = await transport.open({ compute: cancelFixture.compute, sessionRoot: root, signal: cancel.signal });
    if (!cancelled) {
      throw new Error('Missing job');
    }
    cancel.abort(new Error('user cancelled'));
    await expect(cancelled.delivered(undefined)).rejects.toThrow('user cancelled');
    cancelFixture.settle();
    const paths = await readdir(root);
    expect(paths.filter((name) => name.startsWith('compute-'))).toEqual([]);
    transport.dispose();
  });
});

describe('PicoGK ranked delivery, publication-independent residency and native charges', () => {
  it('should deliver the records that fit ranked by native time replaced, reading only the kept records', async () => {
    const root = await temporary();
    const costly = await makeVoxelRecord({ tag: 1, allowance: 800, nativeBytes: 400, computeDuration: 50 });
    const cheap = await makeVoxelRecord({ tag: 2, allowance: 800, nativeBytes: 400, computeDuration: 5 });
    const middle = await makeVoxelRecord({ tag: 3, allowance: 600, nativeBytes: 300, computeDuration: 20 });
    const fixture = await writeManifest(root, [cheap, costly, middle]);
    // Charged at their 2,200 allowance bytes, these records would all be refused; at 1,100 actual bytes the cheapest drops.
    const native = { ...fixture, context: { ...fixture.context, maxNativeBytes: 1000 } };
    expect(await readComputeManifest(native)).toEqual([costly, middle]);
    // The dropped record is never read: its missing file does not refuse the result.
    await rm(join(root, `${cheap.contentDigest.slice(7)}.vdb`));
    expect(await readComputeManifest(native)).toEqual([costly, middle]);
    await writeFile(join(root, `${cheap.contentDigest.slice(7)}.vdb`), cheap.bytes);
    // The encoded budget ranks the same way: the costliest record keeps its place.
    const encoded = { ...fixture, context: { ...fixture.context, maxEncodedBytes: costly.bytes.byteLength + 1 } };
    expect(await readComputeManifest(encoded)).toEqual([costly]);
    expect(await readComputeManifest({ ...fixture, context: { ...fixture.context, maxNativeBytes: 0 } })).toEqual([]);
  });
  it('should refuse a charge above its decode allowance and accept one below it', async () => {
    const root = await temporary();
    const below = await makeVoxelRecord({ tag: 4, allowance: 900, nativeBytes: 1, computeDuration: 2 });
    expect(await readComputeManifest(await writeManifest(root, [below]))).toEqual([below]);
    const above = await makeVoxelRecord({ tag: 5, allowance: 900, nativeBytes: 901, computeDuration: 2 });
    await expect(readComputeManifest(await writeManifest(root, [above]))).rejects.toThrow('exceeds its allowance');
  });
  it('should keep delivered records resident when the store declines to publish them', async () => {
    const adapter = createPicogkComputeReuse(options),
      fixture = capabilityFixture(),
      record = await makeVoxelRecord({ tag: 6, allowance: 900, nativeBytes: 300, computeDuration: 9 });
    // The runtime's pending budget admits nothing for publication.
    vi.mocked(fixture.scope.announce).mockReturnValue({ admitted: [], rejected: [] });
    const job = await adapter.openJob({ compute: fixture.compute, signal });
    if (!job) {
      throw new Error('Missing job');
    }
    expect(await job.acceptDelivered([record])).toEqual([]);
    expect(adapter.resident.contains({ digest: record.actionDigest })).toBe(true);
    const receipt = job.finish('delivered');
    fixture.settle();
    await receipt.settled;
    const nextFixture = capabilityFixture(),
      next = await adapter.openJob({ compute: nextFixture.compute, signal });
    if (!next) {
      throw new Error('Missing job');
    }
    expect(next.preload()).toEqual([record]);
    // A failed Go still rolls back what it added, published or not.
    const failed = capabilityFixture(),
      other = await makeVoxelRecord({ tag: 7, allowance: 900, nativeBytes: 300, computeDuration: 9 });
    next.finish('delivered');
    nextFixture.settle();
    const rollback = await adapter.openJob({ compute: failed.compute, signal });
    if (!rollback) {
      throw new Error('Missing job');
    }
    vi.mocked(failed.scope.announce).mockReturnValue({ admitted: [], rejected: [] });
    expect(await rollback.acceptDelivered([other])).toEqual([]);
    expect(adapter.resident.contains({ digest: other.actionDigest })).toBe(true);
    const closed = rollback.finish('failed');
    expect(adapter.resident.contains({ digest: other.actionDigest })).toBe(false);
    expect(adapter.resident.contains({ digest: record.actionDigest })).toBe(true);
    failed.settle();
    await closed.settled;
    adapter.dispose();
  });
  it('should preload by actual native bytes, charge store imports their allowance and keep a dependent whose input dropped', async () => {
    const root = await temporary(),
      transport = createComputeWorkerTransport({ ...options, maxNativeBytes: 1000 }),
      fixture = capabilityFixture();
    const job = await transport.open({ compute: fixture.compute, sessionRoot: root, signal });
    if (!job) {
      throw new Error('Missing job');
    }
    // `base` is the cheapest record, so the ranking drops it while `dependent`, which consumes it, stays.
    const base = await makeVoxelRecord({ tag: 8, allowance: 900, nativeBytes: 450, computeDuration: 3 });
    const dependent = await makeVoxelRecord({
      tag: 9,
      allowance: 900,
      nativeBytes: 400,
      computeDuration: 40,
      left: base,
    });
    const sibling = await makeVoxelRecord({ tag: 10, allowance: 900, nativeBytes: 400, computeDuration: 30 });
    await writeManifest(join(job.request.preloadManifest, '..'), [base, dependent, sibling]);
    const delivered = await job.delivered(job.request.resultManifest);
    expect(delivered.omission).toBeUndefined();
    fixture.settle();
    await delivered.settled;
    expect(transport.resident.contains({ digest: base.actionDigest })).toBe(false);
    expect(transport.resident.contains({ digest: dependent.actionDigest })).toBe(true);
    // A durable import carries no reported charge, so its 900-byte allowance applies and it does not fit beside 800 actual bytes.
    const imported = await makeVoxelRecord({ tag: 11, allowance: 900, nativeBytes: 900, computeDuration: 0 });
    const warmed = await transport.resident.importEntries({ entries: [imported], signal });
    expect(warmed.imported).toEqual([imported.actionDigest]);
    const nextFixture = capabilityFixture(),
      next = await transport.open({ compute: nextFixture.compute, sessionRoot: root, signal });
    if (!next) {
      throw new Error('Missing job');
    }
    const preload = JSON.parse(await readFile(next.request.preloadManifest, 'utf8')) as {
      records: Array<{ actionDigest: string; nativeBytes: number; filename: string }>;
    };
    // Charged at their 1,800 allowance bytes only one would fit; at 800 actual bytes both do.
    expect(preload.records.map(({ actionDigest, nativeBytes }) => [actionDigest, nativeBytes])).toEqual([
      [dependent.actionDigest, 400],
      [sibling.actionDigest, 400],
    ]);
    // Residency keeps the stored bytes exact: the worker receives the delivered envelope unchanged.
    expect(
      new Uint8Array(await readFile(join(next.request.preloadManifest, '..', preload.records[0]!.filename))),
    ).toEqual(dependent.bytes);
    const receipt = await next.delivered(undefined);
    nextFixture.settle();
    await receipt.settled;
    // A later delivery that reports a charge for an imported entry replaces its allowance.
    const thirdFixture = capabilityFixture(),
      third = await transport.open({ compute: thirdFixture.compute, sessionRoot: root, signal });
    if (!third) {
      throw new Error('Missing job');
    }
    await writeManifest(join(third.request.preloadManifest, '..'), [
      { ...imported, nativeBytes: 100, computeDuration: 7 },
    ]);
    const recharged = await third.delivered(third.request.resultManifest);
    expect(recharged.omission).toBeUndefined();
    thirdFixture.settle();
    const fourthFixture = capabilityFixture(),
      fourth = await transport.open({ compute: fourthFixture.compute, sessionRoot: root, signal });
    if (!fourth) {
      throw new Error('Missing job');
    }
    const charged = JSON.parse(await readFile(fourth.request.preloadManifest, 'utf8')) as {
      records: Array<{ actionDigest: string; nativeBytes: number }>;
    };
    expect(charged.records.find((record) => record.actionDigest === imported.actionDigest)?.nativeBytes).toBe(100);
    await fourth.delivered(undefined);
    fourthFixture.settle();
    transport.dispose();
  });
});

describe('PicoGK resident set passed by reference and validated once', () => {
  const session = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';
  const restarted = '1a2b3c4d-5e6f-4a0b-9c1d-2e3f4a5b6c7d';
  // The worker's result shape: its records plus the session it holds them in and the references it could not resolve.
  const writeResult = async (
    directory: string,
    records: DeliveredRecord[],
    report: { readonly session?: string; readonly unresolved?: readonly string[] },
  ) => {
    const { path } = await writeManifest(directory, records);
    const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    await writeFile(path, JSON.stringify({ ...manifest, ...report }));
  };
  type Preload = { session?: string; records: Array<{ actionDigest: string; filename: string }> };
  const openJob = async (transport: ReturnType<typeof createComputeWorkerTransport>, root: string, generation = 1) => {
    const fixture = capabilityFixture(generation);
    const job = await transport.open({ compute: fixture.compute, sessionRoot: root, signal });
    if (!job) {
      throw new Error('Missing job');
    }
    const preload = JSON.parse(await readFile(job.request.preloadManifest, 'utf8')) as Preload;
    const directory = join(job.request.preloadManifest, '..');
    const names = await readdir(directory);
    const files = names.filter((name) => name !== 'preload.json').toSorted();
    return { fixture, job, preload, directory, files };
  };
  const close = async (
    opened: Awaited<ReturnType<typeof openJob>>,
    records?: DeliveredRecord[],
    report: { readonly session?: string; readonly unresolved?: readonly string[] } = {},
  ) => {
    if (records) {
      await writeResult(opened.directory, records, report);
    }
    const receipt = await opened.job.delivered(records ? opened.job.request.resultManifest : undefined);
    expect(receipt.omission).toBeUndefined();
    opened.fixture.settle();
    await receipt.settled;
  };
  const fileOf = (record: DeliveredRecord) => `${record.contentDigest.slice(7)}.vdb`;

  it('should name the worker session and omit held files, sending them again after a restart, an unresolved reference or a lost result', async () => {
    const root = await temporary(),
      transport = createComputeWorkerTransport(options);
    const first = await makeVoxelRecord({ tag: 21, allowance: 900, nativeBytes: 100, computeDuration: 5 });
    const second = await makeVoxelRecord({ tag: 22, allowance: 900, nativeBytes: 100, computeDuration: 6 });
    // A worker that reports no session (a layer that predates it) is always sent every file.
    const legacy = await openJob(transport, root);
    expect(legacy.preload.session).toBeUndefined();
    await close(legacy, [first]);
    const unnamed = await openJob(transport, root);
    expect(unnamed.preload.session).toBeUndefined();
    expect(unnamed.files).toEqual([fileOf(first)]);
    await close(unnamed, [second], { session, unresolved: [] });
    // The worker holds both records now: the preload names its session and writes neither file.
    const held = await openJob(transport, root);
    expect(held.preload.session).toBe(session);
    expect(held.preload.records.map(({ actionDigest }) => actionDigest).toSorted()).toEqual(
      [first.actionDigest, second.actionDigest].toSorted(),
    );
    expect(held.files).toEqual([]);
    // The self-check parses the manifest without reading record files, so absent files are not refused.
    await close(held, [], { session, unresolved: [second.actionDigest] });
    // The unresolved record is sent in full; the resolved one stays by reference.
    const resent = await openJob(transport, root);
    expect(resent.preload.session).toBe(session);
    expect(resent.files).toEqual([fileOf(second)]);
    // A worker that restarted holds only what was sent as files and what it wrote.
    await close(resent, [], { session: restarted, unresolved: [] });
    const afterRestart = await openJob(transport, root);
    expect(afterRestart.preload.session).toBe(restarted);
    expect(afterRestart.files).toEqual([fileOf(first)]);
    // A build without a result forgets the held set.
    await close(afterRestart);
    const forgotten = await openJob(transport, root);
    expect(forgotten.preload.session).toBeUndefined();
    expect(forgotten.files).toEqual([fileOf(first), fileOf(second)].toSorted());
    await close(forgotten, [], { session, unresolved: [] });
    // A failed build forgets it too.
    const failing = await openJob(transport, root);
    expect(failing.files).toEqual([]);
    const failed = await failing.job.failed();
    failing.fixture.settle();
    await failed.settled;
    const afterFailure = await openJob(transport, root);
    expect(afterFailure.preload.session).toBeUndefined();
    await close(afterFailure, [], { session, unresolved: [] });
    // So does an unreadable result.
    const corrupt = await openJob(transport, root);
    expect(corrupt.files).toEqual([]);
    await writeFile(corrupt.job.request.resultManifest, '{}');
    const omitted = await corrupt.job.delivered(corrupt.job.request.resultManifest);
    expect(omitted.omission?.boundary).toBe('result');
    corrupt.fixture.settle();
    await omitted.settled;
    const afterCorrupt = await openJob(transport, root);
    expect(afterCorrupt.preload.session).toBeUndefined();
    await close(afterCorrupt, [], { session, unresolved: [] });
    // A new generation starts from an empty resident set and names no session.
    transport.resident.clear({ generation: 2 as ComputeGeneration });
    const next = await openJob(transport, root, 2);
    expect(next.preload).toMatchObject({ records: [] });
    expect(next.preload.session).toBeUndefined();
    await close(next);
    transport.dispose();
  });
  it('should read a result session and unresolved list and refuse a malformed one', async () => {
    const root = await temporary(),
      record = await makeVoxelRecord({ tag: 23, allowance: 900, nativeBytes: 100, computeDuration: 5 });
    const { path, context } = await writeManifest(root, [record]);
    expect(await readComputeResult({ context, path })).toEqual({
      records: [record],
      session: undefined,
      unresolved: [],
    });
    await writeResult(root, [record], { session, unresolved: [record.actionDigest] });
    expect(await readComputeResult({ context, path })).toEqual({
      records: [record],
      session,
      unresolved: [record.actionDigest],
    });
    await writeResult(root, [record], { session: 'not-a-session' });
    await expect(readComputeResult({ context, path })).rejects.toThrow();
    await writeResult(root, [record], { unresolved: ['not-a-digest'] });
    await expect(readComputeResult({ context, path })).rejects.toThrow();
    // The manifest parser checks identity and actions without reading any record file.
    await writeResult(root, [record], { session });
    await rm(join(root, fileOf(record)));
    const parsed = await parseComputeManifest({ context, path });
    expect(parsed.session).toBe(session);
    await expect(readComputeResult({ context, path })).rejects.toThrow();
  });
  it('should accept an entry identical to a resident one without re-validation and check every other entry', async () => {
    const adapter = createPicogkComputeReuse(options),
      fixture = capabilityFixture(),
      record = await makeVoxelRecord({ tag: 24, allowance: 900, nativeBytes: 100, computeDuration: 5 });
    expect(await adapter.resident.importEntries({ entries: [record], signal })).toEqual({
      imported: [record.actionDigest],
      omitted: [],
    });
    // The same entry again keeps the resident copy.
    expect(
      await adapter.resident.importEntries({ entries: [{ ...record, bytes: new Uint8Array(record.bytes) }], signal }),
    ).toEqual({
      imported: [record.actionDigest],
      omitted: [],
    });
    // Other metadata is not identical, so the entry is validated, and validation refuses labels its codec does not carry.
    const relabelled: ComputeStoreEntry[] = [
      { ...record, mediaType: 'application/vnd.picogk.bool' },
      { ...record, determinism: 'byte-exact' },
    ];
    for (const entry of relabelled) {
      // oxlint-disable-next-line no-await-in-loop -- Each import is observed alone.
      const result = await adapter.resident.importEntries({ entries: [entry], signal });
      expect(result.omitted).toEqual([record.actionDigest]);
    }
    // Same digests with other bytes or another action are validated and refused.
    const altered = new Uint8Array(record.bytes);
    altered[altered.length - 1] = 0xff;
    for (const entry of [
      { ...record, bytes: altered },
      { ...record, action: { ...record.action, arguments: { extra: true } } },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- Each import is observed alone.
      const result = await adapter.resident.importEntries({ entries: [entry], signal });
      expect(result.omitted).toEqual([record.actionDigest]);
    }
    // A record the confined reader returned is accepted as read; a copy of it is validated again.
    const root = await temporary(),
      other = await makeVoxelRecord({ tag: 25, allowance: 900, nativeBytes: 100, computeDuration: 5 });
    const [read] = await readComputeManifest(await writeManifest(root, [other]));
    const job = await adapter.openJob({ compute: fixture.compute, signal });
    if (!job || !read) {
      throw new Error('Missing job');
    }
    await expect(job.acceptDelivered([{ ...read, contentDigest: record.contentDigest }])).rejects.toThrow(TypeError);
    expect(await job.acceptDelivered([read])).toEqual([other.actionDigest]);
    const receipt = job.finish('delivered');
    fixture.settle();
    await receipt.settled;
    adapter.dispose();
  });
  it('should refuse a relabelled store entry, so a fresh session preloads the others instead of bypassing', async () => {
    const root = await temporary(),
      transport = createComputeWorkerTransport(options),
      record = await makeVoxelRecord({ tag: 26, allowance: 900, nativeBytes: 100, computeDuration: 5 }),
      other = await makeVoxelRecord({ tag: 27, allowance: 900, nativeBytes: 100, computeDuration: 5 });
    // An entry another writer relabelled is never admitted, whichever label it carries.
    expect(
      await transport.resident.importEntries({
        entries: [
          { ...record, mediaType: 'application/vnd.picogk.bool' },
          { ...other, determinism: 'byte-exact' },
          record,
        ],
        signal,
      }),
    ).toEqual({ imported: [record.actionDigest], omitted: [record.actionDigest, other.actionDigest] });
    const opened = await openJob(transport, root);
    expect(opened.preload.records.map(({ actionDigest }) => actionDigest)).toEqual([record.actionDigest]);
    expect(opened.files).toEqual([fileOf(record)]);
    await close(opened);
    transport.dispose();
  });
  it('should evict a resident entry the preload self-check would refuse and preload the others', async () => {
    const root = await temporary(),
      transport = createComputeWorkerTransport(options),
      first = await makeVoxelRecord({ tag: 28, allowance: 900, nativeBytes: 100, computeDuration: 5 }),
      second = await makeVoxelRecord({ tag: 29, allowance: 900, nativeBytes: 100, computeDuration: 5 });
    await transport.resident.importEntries({ entries: [first, second], signal });
    // The shared check refuses the first entry when the preload is written, as it would an entry admitted under an
    // older or divergent check.
    vi.mocked(checkComputeRecord).mockImplementationOnce(() => {
      throw new TypeError('Compute action/codec identity mismatch.');
    });
    const opened = await openJob(transport, root);
    expect(opened.preload.records.map(({ actionDigest }) => actionDigest)).toEqual([second.actionDigest]);
    expect(transport.resident.contains({ digest: first.actionDigest })).toBe(false);
    expect(transport.resident.stats().evictions).toBe(1);
    await close(opened);
    // The entry stays evicted, and the next preload carries the rest.
    const next = await openJob(transport, root);
    expect(next.preload.records.map(({ actionDigest }) => actionDigest)).toEqual([second.actionDigest]);
    await close(next);
    transport.dispose();
  });
  it('should forget the held set when a build runs without compute reuse', async () => {
    const root = await temporary(),
      transport = createComputeWorkerTransport(options),
      record = await makeVoxelRecord({ tag: 30, allowance: 900, nativeBytes: 100, computeDuration: 5 });
    const opened = await openJob(transport, root);
    await close(opened, [record], { session, unresolved: [] });
    const named = await openJob(transport, root);
    expect(named.preload.session).toBe(session);
    await close(named, [], { session, unresolved: [] });
    // Compute switched off: the worker gets no compute request and drops its records, so the next preload sends files.
    expect(await transport.open({ compute: { status: 'off' }, sessionRoot: root, signal })).toBeUndefined();
    const afterOff = await openJob(transport, root);
    expect(afterOff.preload.session).toBeUndefined();
    expect(afterOff.files).toEqual([fileOf(record)]);
    await close(afterOff, [], { session, unresolved: [] });
    // A preload that could not be written: that build runs without compute reuse too.
    const fixture = capabilityFixture();
    await expect(
      transport.open({ compute: fixture.compute, sessionRoot: join(root, 'missing'), signal }),
    ).rejects.toThrow();
    fixture.settle();
    const afterFailure = await openJob(transport, root);
    expect(afterFailure.preload.session).toBeUndefined();
    expect(afterFailure.files).toEqual([fileOf(record)]);
    await close(afterFailure);
    transport.dispose();
  });
});

describe('PicoGK compute limits sized from host memory', () => {
  const session = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';
  it('should evict the records that save the least native time per byte when the limits shrink, charging reported bytes or the decode allowance', async () => {
    const adapter = createPicogkComputeReuse(options),
      fixture = capabilityFixture();
    // A store import reports no charge, so its 900-byte allowance counts, and no native time, so it goes first.
    const imported = await makeVoxelRecord({ tag: 44, allowance: 900, nativeBytes: 900, computeDuration: 0 });
    const warmed = await adapter.resident.importEntries({ entries: [imported], signal });
    expect(warmed.imported).toEqual([imported.actionDigest]);
    // The oldest delivered record saves the most native time: a base model's records outlive later, cheaper ones.
    const delivered = await Promise.all(
      [
        [41, 50],
        [42, 5],
        [43, 20],
      ].map(async ([tag, computeDuration]) =>
        makeVoxelRecord({ tag: tag!, allowance: 900, nativeBytes: 300, computeDuration: computeDuration! }),
      ),
    );
    const job = await adapter.openJob({ compute: fixture.compute, signal });
    if (!job) {
      throw new Error('Missing job');
    }
    expect(job.limits).toEqual({ maxEncodedBytes: 1_000_000, maxNativeBytes: 1_000_000 });
    await job.acceptDelivered(delivered);
    const receipt = job.finish('delivered');
    fixture.settle();
    await receipt.settled;
    const all = [imported, ...delivered];
    const resident = () => all.filter(({ actionDigest }) => adapter.resident.contains({ digest: actionDigest }));
    // More memory evicts nothing.
    adapter.resize({ maxEncodedBytes: 2_000_000, maxNativeBytes: 2_000_000 });
    expect(resident()).toEqual(all);
    // Less memory evicts the least valuable until the native charge fits: 900 + 3 × 300 = 1,800 → 900.
    adapter.resize({ maxEncodedBytes: 2_000_000, maxNativeBytes: 1200 });
    expect(resident()).toEqual(delivered);
    expect(adapter.resident.stats().evictions).toBe(1);
    // And until the encoded bytes fit: the record that saves 5 ms goes, not the oldest.
    adapter.resize({ maxEncodedBytes: adapter.resident.stats().logicalBytes - 1, maxNativeBytes: 1200 });
    expect(resident()).toEqual([delivered[0], delivered[2]]);
    expect(adapter.resident.stats().evictions).toBe(2);
    // The next job opens under the smaller limits, and a delivery over them is refused.
    const nextFixture = capabilityFixture(),
      next = await adapter.openJob({ compute: nextFixture.compute, signal });
    if (!next) {
      throw new Error('Missing job');
    }
    expect(next.limits.maxNativeBytes).toBe(1200);
    const over = await Promise.all(
      [45, 46].map(async (tag) => makeVoxelRecord({ tag, allowance: 900, nativeBytes: 700, computeDuration: 5 })),
    );
    await expect(next.acceptDelivered(over)).rejects.toThrow('Delivered compute budget exceeded');
    next.finish('failed');
    nextFixture.settle();
    // A record whose decode allowance the worker would now refuse goes, though its 300 actual bytes would fit.
    adapter.resize({ maxEncodedBytes: 2_000_000, maxNativeBytes: 899 });
    expect(resident()).toEqual([]);
    expect(() => {
      adapter.resize({ maxEncodedBytes: -1, maxNativeBytes: 1 });
    }).toThrow(TypeError);
    adapter.dispose();
  });

  it('should carry the sized limits to the worker, send held records again after they change and report what it carried', async () => {
    const root = await temporary();
    let sized = { maxEncodedBytes: 1_000_000, maxNativeBytes: 1_000_000 };
    const state = { limitBytes: 1_000_000, nativeBytes: 300, availableBytes: 8000, targetBytes: 6000 };
    const memory = { limits: vi.fn(() => sized), observe: vi.fn(), state: vi.fn(() => state), recycled: vi.fn() };
    const transport = createComputeWorkerTransport({ ...options, memory });
    const first = await makeVoxelRecord({ tag: 51, allowance: 100, nativeBytes: 100, computeDuration: 5 });
    const second = await makeVoxelRecord({ tag: 52, allowance: 200, nativeBytes: 200, computeDuration: 6 });
    const build = async (
      records: DeliveredRecord[] | undefined,
      workingSetBytes?: Parameters<NonNullable<Awaited<ReturnType<typeof transport.open>>>['delivered']>[1],
      unresolved: readonly string[] = [],
    ) => {
      const fixture = capabilityFixture();
      const job = await transport.open({ compute: fixture.compute, sessionRoot: root, signal });
      if (!job) {
        throw new Error('Missing job');
      }
      const directory = join(job.request.preloadManifest, '..');
      const preload = JSON.parse(await readFile(job.request.preloadManifest, 'utf8')) as {
        session?: string;
        records: Array<{ actionDigest: string }>;
      };
      const names = await readdir(directory);
      const files = names.filter((name) => name !== 'preload.json');
      if (records) {
        const { path } = await writeManifest(directory, records);
        const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
        await writeFile(path, JSON.stringify({ ...manifest, session, unresolved }));
      }
      const receipt = await job.delivered(records ? job.request.resultManifest : undefined, workingSetBytes);
      expect(receipt.omission).toBeUndefined();
      // Each receipt carries the budget's sizing after the build.
      expect(receipt.memory).toEqual(state);
      fixture.settle();
      await receipt.settled;
      return { request: job.request, preload, files };
    };
    const opening = await build([first], 3000);
    expect(opening.request).toMatchObject({ maxEncodedBytes: 1_000_000, maxNativeBytes: 1_000_000 });
    expect(memory.observe).toHaveBeenLastCalledWith({ session, nativeBytes: 100, workingSetBytes: 3000 });
    // Same limits: the held record is named by reference, and the worker carried it beside its new result.
    const warm = await build([second]);
    expect(warm.preload.session).toBe(session);
    expect(warm.files).toEqual([]);
    expect(memory.observe).toHaveBeenLastCalledWith({ session, nativeBytes: 300, workingSetBytes: undefined });
    // A record the worker no longer held was not carried.
    await build([], 4000, [first.actionDigest]);
    expect(memory.observe).toHaveBeenLastCalledWith({ session, nativeBytes: 200, workingSetBytes: 4000 });
    await build([second], null);
    // Memory got tight: the record saving the least native time per byte is evicted to fit 250 native bytes, and the one kept is sent as a file because
    // the worker validated its held copy under the old limits.
    sized = { maxEncodedBytes: 500_000, maxNativeBytes: 250 };
    const tight = await build(undefined);
    expect(tight.request).toMatchObject(sized);
    expect(tight.preload.session).toBeUndefined();
    expect(tight.preload.records.map(({ actionDigest }) => actionDigest)).toEqual([second.actionDigest]);
    expect(tight.files).toEqual([`${second.contentDigest.slice(7)}.vdb`]);
    expect(transport.resident.contains({ digest: first.actionDigest })).toBe(false);
    // A build without a result measures nothing.
    expect(memory.observe).toHaveBeenCalledTimes(4);
    // A recycled worker's last working set is the old process's: the budget is told, so it does not answer it.
    expect(memory.recycled).not.toHaveBeenCalled();
    transport.recycled();
    expect(memory.recycled).toHaveBeenCalledOnce();
    transport.dispose();
  });
});

describe('PicoGK resident records across a desktop worker recycle (D14)', () => {
  // One triangle: 9 positions, 9 normals and 3 indices.
  const triangle = (() => {
    const bytes = new Uint8Array(84);
    const view = new DataView(bytes.buffer);
    for (const [index, value] of [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1].entries()) {
      view.setFloat32(index * 4, value, true);
    }
    for (const [index, value] of [0, 1, 2].entries()) {
      view.setUint32(72 + index * 4, value, true);
    }
    return bytes;
  })();
  const sessions = ['0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e', '1a2b3c4d-5e6f-4a0b-9c1d-2e3f4a5b6c7d'];
  const gibibyte = 2 ** 30;

  it('should send every resident record to the recycled worker as a file, so its first build hits them', async () => {
    const root = await temporary(),
      record = await makeVoxelRecord({ tag: 61, allowance: 900, nativeBytes: 100, computeDuration: 5 });
    // The C# worker at the process boundary: it resolves a preload record it still holds by session, or from its file.
    const worker = { generation: 0, holds: new Set<string>(), hits: [] as number[], unresolved: [] as string[][] };
    const request = vi.fn(
      async ({ params }: { readonly params: { readonly computeReuse?: { preloadManifest: string } } }) => {
        const preloadPath = params.computeReuse?.preloadManifest;
        if (preloadPath === undefined) {
          throw new Error('Expected a compute request.');
        }
        const directory = dirname(preloadPath);
        const preload = JSON.parse(await readFile(preloadPath, 'utf8')) as {
          session?: string;
          records: Array<{ actionDigest: string; filename: string }>;
        };
        const present = new Set(await readdir(directory));
        const session = sessions[worker.generation]!;
        let hits = 0;
        const unresolved: string[] = [];
        for (const { actionDigest, filename } of preload.records) {
          if ((preload.session === session && worker.holds.has(actionDigest)) || present.has(filename)) {
            hits += 1;
            worker.holds.add(actionDigest);
          } else {
            unresolved.push(actionDigest);
          }
        }
        worker.hits.push(hits);
        worker.unresolved.push(unresolved);
        // The first build computes the record and writes it; later builds hit it and write nothing.
        const written = worker.hits.length === 1 ? [record] : [];
        const { path } = await writeManifest(directory, written);
        const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
        await writeFile(path, JSON.stringify({ ...manifest, session, unresolved }));
        for (const { actionDigest } of written) {
          worker.holds.add(actionDigest);
        }
        return {
          artifactPath: '/private/model.tau-mesh',
          byteLength: triangle.byteLength,
          sha256: createHash('sha256').update(triangle).digest('hex'),
          prototypes: [
            {
              id: 'prototype:1',
              kind: 'triangles',
              positionOffset: 0,
              positionCount: 9,
              normalOffset: 36,
              normalCount: 9,
              indexOffset: 72,
              indexCount: 3,
              indexComponentType: 5125,
            },
          ],
          occurrences: [
            {
              id: 'component:picogk-1',
              prototypeId: 'prototype:1',
              name: 'Part',
              color: [1, 1, 1, 1],
              metallic: 0,
              roughness: 1,
              matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            },
          ],
          recycleAfterResponse: false,
          timings: {
            compileCacheHit: true,
            sourceRead: 0,
            parse: 0,
            analyze: 0,
            emit: 0,
            libraryInitialize: 0,
            entryPointInvoke: 0,
            meshConstruction: 0,
            meshExtraction: 0,
            normalGeneration: 0,
            artifactWrite: 0,
            unload: 0,
          },
          // The first build leaves the worker over the threshold; the restarted one stays under it.
          metrics: {
            managedHeapBytes: 0,
            picoGkNativeBytes: 0,
            processWorkingSetBytes: worker.generation === 0 ? 7 * gibibyte : gibibyte,
          },
          voxelSize: 0.5,
          computeReuseManifest: path,
        };
      },
    );
    const recycle = vi.fn(async () => {
      worker.generation += 1;
      worker.holds.clear();
    });
    const context: PicogkKernelContext = {
      mirror: { sync: vi.fn(async () => ['main.cs']), cleanup: vi.fn(async () => undefined) },
      session: {
        request: request as unknown as PicogkKernelContext['session']['request'],
        readArtifact: vi.fn(async () => new Uint8Array(triangle)),
        recycle,
        sampleResident: vi.fn(async () => undefined),
        cleanup: vi.fn(async () => undefined),
      },
      computeTransport: createComputeWorkerTransport(options),
      recycleWorkingSet: (workingSetBytes) => workingSetBytes > 4 * gibibyte,
      artifactPath: root,
    };
    const factory = createPicogkKernelDefinition({
      optionsSchema: picogkOptionsSchema,
      version: 'test-recycle',
      initialize: async () => context,
    });
    const definition = await resolveRuntimePluginDefinition(
      'kernel',
      factory({ closure: { workerExecutable: '/worker', workerSha256: 'a'.repeat(64), resourceFiles: [] } }),
    );
    const fixture = capabilityFixture();
    fixture.settle();
    const services = { ...createMockKernelRuntime(), compute: fixture.compute };
    const uniform = picogkRenderSchema.parse({ meshAdaptivity: 0 });
    const glbs = [];
    for (let build = 0; build < 3; build++) {
      // oxlint-disable-next-line no-await-in-loop -- The worker serves one build at a time.
      const result = await definition.evaluate(
        { entryPath: 'main.cs', parameters: {}, options: uniform },
        services,
        context,
      );
      expect(result.issues).toEqual([]);
      glbs.push(result.handle.glb);
    }
    /* The first build left the worker over the threshold, so the second recycled it before it started, never mid-build.
     * The restarted worker stayed under it, so the third build ran on it. */
    expect(recycle).toHaveBeenCalledOnce();
    expect(recycle.mock.invocationCallOrder[0]).toBeGreaterThan(request.mock.invocationCallOrder[0]!);
    expect(recycle.mock.invocationCallOrder[0]).toBeLessThan(request.mock.invocationCallOrder[1]!);
    // The restarted worker named no session and read the record from its file: a hit. Then it held it by session.
    expect(worker.hits).toEqual([0, 1, 1]);
    expect(worker.unresolved).toEqual([[], [], []]);
    expect(context.computeTransport?.resident.contains({ digest: record.actionDigest })).toBe(true);
    // The delivered geometry is the same before and after the recycle.
    expect(glbs[1]).toEqual(glbs[0]);
    expect(glbs[2]).toEqual(glbs[0]);
    context.computeTransport?.dispose();
  });
});
