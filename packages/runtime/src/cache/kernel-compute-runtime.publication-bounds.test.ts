/**
 * D9, option (d) on (b): deferred publications are bounded per content-derived edit, with an aggregate
 * held-byte guard. Unkeyed tasks keep today's bound of four, pinned in kernel-compute-runtime.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { contentDigest, digestAction } from '@taucad/cache-core';
import type { ActionDigest, CacheCodec, ComputeAction } from '@taucad/cache-core';
import { createComputeCapabilityHost } from '#cache/kernel-compute-runtime.js';
import type { DeferredPublicationKind } from '#cache/kernel-compute-runtime.js';
import type { KernelComputeCapability } from '#types/runtime-compute.types.js';

const implementationDigest = contentDigest({ value: `sha256:${'1'.repeat(64)}` });
const { signal } = new AbortController();
const action = (value: number): ComputeAction => ({
  schemaVersion: 1,
  namespace: 'test.semantic',
  producer: { id: 'test-kernel', version: '1', implementationAssets: [implementationDigest] },
  operation: 'make-box',
  inputs: [],
  arguments: { value },
  environment: { tolerance: 0.001 },
  codec: { id: 'test.value', version: '1' },
});
const codec: CacheCodec<{ readonly label: string; readonly payload?: Uint8Array<ArrayBuffer> }> = {
  id: 'test.value',
  version: '1',
  mediaType: 'application/octet-stream',
  encode: ({ value }) => new TextEncoder().encode(value.label),
  decode: ({ bytes }) => ({ label: new TextDecoder().decode(bytes) }),
};
const mebibyte = 1024 * 1024;

const onCapability = (capability: KernelComputeCapability): Extract<KernelComputeCapability, { status: 'on' }> => {
  if (capability.status !== 'on') {
    throw new Error('Expected an on capability.');
  }
  return capability;
};

type Settled = {
  readonly actionDigest: ActionDigest;
  readonly status: string;
  readonly reason?: string;
  readonly edit?: string;
  readonly kind?: string;
  readonly heldBytes?: number;
};

const createHost = () => {
  const settled: Settled[] = [];
  const host = createComputeCapabilityHost({
    binding: { mode: 'memory' },
    workspace: 'w',
    isIdle: () => false,
    onPublicationSettled: ({ actionDigest, status, reason, edit, kind, heldBytes }) =>
      settled.push({ actionDigest, status, ...(reason === undefined ? {} : { reason }), edit, kind, heldBytes }),
  });
  const evaluate = async (input: {
    readonly value: number;
    readonly edit: string;
    readonly kind: DeferredPublicationKind;
    readonly bytes?: number;
    readonly hold?: string;
    readonly signal?: AbortSignal;
  }) =>
    onCapability(
      host.capability(input.signal ?? signal, undefined, {
        ...(input.hold === undefined ? {} : { hold: input.hold }),
        publication: { edit: input.edit, kind: input.kind },
      }),
    ).evaluate({
      action: action(input.value),
      codec,
      policy: 'best-effort',
      compute: async () => ({
        label: `v${String(input.value)}`,
        ...(input.bytes === undefined ? {} : { payload: new Uint8Array(input.bytes) }),
      }),
    });
  const digest = async (value: number) => digestAction({ action: action(value) });
  return { host, settled, evaluate, digest };
};

/** The #342 burst of one edit: preview build, its mesh, the exact replay, GLB, STL. */
const burst = [
  { kind: 'build', value: 1 },
  { kind: 'mesh', value: 2 },
  { kind: 'build', value: 3 },
  { kind: 'export', value: 4 },
  { kind: 'export', value: 5 },
] as const;

describe('deferred publications per edit (D9)', () => {
  it('should store a whole render-then-export burst of one edit and drop none', async () => {
    const { host, settled, evaluate } = createHost();
    for (const task of burst) {
      // oxlint-disable-next-line no-await-in-loop -- the lane runs one operation at a time.
      await evaluate({ ...task, edit: 'E1' });
    }
    expect(settled, 'nothing drops while the worker is busy').toEqual([]);
    await host.drain();
    expect(settled.map(({ status }) => status)).toEqual(['stored', 'stored', 'stored', 'stored', 'stored']);
  });

  it('should keep an open burst of four and an edit of two, so an editor revert finds the open build stored', async () => {
    // The worker never goes idle between steps: nothing publishes until the drain.
    const { host, settled, evaluate } = createHost();
    const open = [
      { kind: 'build', value: 50 },
      { kind: 'mesh', value: 51 },
      { kind: 'build', value: 52 },
      { kind: 'export', value: 53 },
    ] as const;
    for (const task of open) {
      // oxlint-disable-next-line no-await-in-loop -- the lane runs one operation at a time.
      await evaluate({ ...task, edit: 'open' });
    }
    await evaluate({ value: 54, edit: 'edit', kind: 'build' });
    await evaluate({ value: 55, edit: 'edit', kind: 'mesh' });
    expect(settled, 'six tasks of two edits: none dropped (the bound of four dropped the open build and mesh)').toEqual(
      [],
    );
    await host.drain();
    expect(settled.map(({ edit, kind, status }) => `${edit ?? ''}:${kind ?? ''}:${status}`)).toEqual([
      'open:build:stored',
      'open:mesh:stored',
      'open:build:stored',
      'open:export:stored',
      'edit:build:stored',
      'edit:mesh:stored',
    ]);

    let rebuilt = false;
    const revert = await onCapability(
      host.capability(signal, undefined, { publication: { edit: 'open', kind: 'build' } }),
    ).evaluate({
      action: action(50),
      codec,
      policy: 'best-effort',
      compute: async () => {
        rebuilt = true;
        return { label: 'v50' };
      },
    });
    expect(revert.source).toBe('cache');
    expect(rebuilt).toBe(false);
  });

  it('should hold at most five tasks per edit, dropping its oldest export, then its mesh, never a build', async () => {
    const { host, settled, evaluate, digest } = createHost();
    for (const task of burst) {
      // oxlint-disable-next-line no-await-in-loop -- the lane runs one operation at a time.
      await evaluate({ ...task, edit: 'E1' });
    }
    await evaluate({ value: 6, edit: 'E1', kind: 'export' });
    await evaluate({ value: 7, edit: 'E1', kind: 'export' });
    await evaluate({ value: 8, edit: 'E1', kind: 'export' });
    for (const value of [9, 10, 11, 12]) {
      // oxlint-disable-next-line no-await-in-loop -- the lane runs one operation at a time.
      await evaluate({ value, edit: 'E1', kind: 'build' });
    }
    const dropped = async (value: number, kind: string) => ({
      actionDigest: await digest(value),
      status: 'dropped',
      reason: 'queue-full',
      edit: 'E1',
      kind,
      heldBytes: 0,
    });
    expect(settled).toEqual([
      await dropped(4, 'export'),
      await dropped(5, 'export'),
      await dropped(6, 'export'),
      await dropped(7, 'export'),
      await dropped(8, 'export'),
      await dropped(2, 'mesh'),
    ]);
    // Only builds remain: the count never drops one; the byte guard bounds them (next case).
    await host.drain();
    expect(settled.slice(6).map(({ kind, status }) => `${kind ?? ''}:${status}`)).toEqual(
      Array.from({ length: 6 }, () => 'build:stored'),
    );
  });

  it('should keep the newest two edits, dropping a held-only edit before a committed one', async () => {
    const { settled, evaluate, digest } = createHost();
    await evaluate({ value: 10, edit: 'E1', kind: 'build' });
    await evaluate({ value: 11, edit: 'E1', kind: 'mesh' });
    await evaluate({ value: 12, edit: 'F1', kind: 'build', hold: 'doc:1' });
    await evaluate({ value: 13, edit: 'F2', kind: 'build', hold: 'doc:2' });
    expect(settled.map(({ actionDigest, reason }) => ({ actionDigest, reason }))).toEqual([
      { actionDigest: await digest(12), reason: 'queue-full' },
    ]);
    await evaluate({ value: 14, edit: 'E2', kind: 'build' });
    await evaluate({ value: 15, edit: 'E3', kind: 'build' });
    expect(settled.slice(1).map(({ actionDigest }) => actionDigest)).toEqual([
      await digest(13),
      await digest(10),
      await digest(11),
    ]);
  });

  it('should keep held values under 64 MiB, dropping exports, then meshes, then the older build', async () => {
    const { settled, evaluate, digest } = createHost();
    await evaluate({ value: 20, edit: 'E1', kind: 'build', bytes: 20 * mebibyte });
    await evaluate({ value: 21, edit: 'E1', kind: 'mesh', bytes: 12 * mebibyte });
    await evaluate({ value: 22, edit: 'E1', kind: 'build', bytes: 20 * mebibyte });
    await evaluate({ value: 23, edit: 'E1', kind: 'export', bytes: 16 * mebibyte });
    expect(settled.map(({ actionDigest, reason }) => ({ actionDigest, reason }))).toEqual([
      { actionDigest: await digest(23), reason: 'held-bytes' },
    ]);
    await evaluate({ value: 24, edit: 'E2', kind: 'build', bytes: 30 * mebibyte });
    expect(settled.slice(1).map(({ actionDigest, reason }) => ({ actionDigest, reason }))).toEqual([
      { actionDigest: await digest(21), reason: 'held-bytes' },
      { actionDigest: await digest(20), reason: 'held-bytes' },
    ]);
    expect(settled[0]!.heldBytes).toBe(16 * mebibyte);
  });

  it('should carry each facet its own edit when phases share one signal', async () => {
    const { host, settled, evaluate } = createHost();
    const shared = new AbortController().signal;
    await evaluate({ value: 30, edit: 'E1', kind: 'build', signal: shared });
    await evaluate({ value: 31, edit: 'E2', kind: 'mesh', signal: shared });
    await evaluate({ value: 32, edit: 'E3', kind: 'build', signal: shared });
    expect(settled.map(({ edit, kind }) => ({ edit, kind }))).toEqual([{ edit: 'E1', kind: 'build' }]);
    await host.drain();
    expect(settled.slice(1).map(({ edit, kind, status }) => ({ edit, kind, status }))).toEqual([
      { edit: 'E2', kind: 'mesh', status: 'stored' },
      { edit: 'E3', kind: 'build', status: 'stored' },
    ]);
  });

  it('should queue an outer facet under its own edit and kind after a nested evaluation on its signal', async () => {
    const { host, settled } = createHost();
    const shared = new AbortController().signal;
    const facet = (kind: DeferredPublicationKind) =>
      onCapability(host.capability(shared, undefined, { publication: { edit: 'E1', kind } }));
    await facet('export').evaluate({
      action: action(40),
      codec,
      policy: 'best-effort',
      compute: async () => {
        // The exact build runs inside the export's compute, on the same signal.
        await facet('build').evaluate({
          action: action(41),
          codec,
          policy: 'best-effort',
          compute: async () => ({ label: 'v41' }),
        });
        return { label: 'v40' };
      },
    });
    await host.drain();
    expect(settled.map(({ kind, status }) => `${kind ?? ''}:${status}`)).toEqual(['build:stored', 'export:stored']);
  });

  it('should store every value of an immediate facet before it is returned, however many there are', async () => {
    const { host, settled, digest } = createHost();
    const values = Array.from({ length: 12 }, (_, index) => 100 + index);
    const facet = onCapability(host.capability(signal, undefined, { immediate: true }));
    let computed = 0;
    const evaluate = async (value: number) =>
      facet.evaluate({
        action: action(value),
        codec,
        policy: 'best-effort',
        compute: async () => {
          computed += 1;
          return { label: `v${String(value)}` };
        },
      });
    for (const value of values) {
      // oxlint-disable-next-line no-await-in-loop -- the lane runs one operation at a time.
      await evaluate(value);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const actionDigest = await digest(value);
      expect(settled.at(-1)).toMatchObject({ actionDigest, status: 'stored' });
    }

    // The same operation, before anything was delivered or idle.
    for (const value of values) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      expect(await evaluate(value)).toMatchObject({ source: 'cache', value: { label: `v${String(value)}` } });
    }
    expect(computed).toBe(12);
  });

  it('should not store the values of an immediate facet for a held frame that nobody adopted', async () => {
    const { host, settled } = createHost();
    await onCapability(host.capability(signal, undefined, { immediate: true, hold: 'frame' })).evaluate({
      action: action(200),
      codec,
      policy: 'best-effort',
      compute: async () => ({ label: 'v200' }),
    });
    expect(settled).toEqual([]);
    await host.drain();
    expect(settled.map(({ status }) => status)).not.toContain('stored');
  });
});
