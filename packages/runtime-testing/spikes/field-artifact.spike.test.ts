/**
 * SPIKE S-01 (docs/research/wgsl-kernel-gpu-render-output-blueprint.md, section 10). Disposable evidence, not production.
 *
 * Question: does a field artifact string survive the runtime unchanged?
 *
 * A stub kernel returns contract v0's `envelope.json` under `model/vnd.taucad.field+json`. The envelope is driven
 * through the public client over the in-process transport (a real `MessageChannel`), through the real
 * `geometryCache` middleware with a memory store and with a durable SQLite store, and through a worker thread.
 *
 * Run from `packages/runtime-testing`:
 *   pnpm vitest run spikes/field-artifact.spike.test.ts --config vitest.config.ts
 */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';
import type { WorkerOptions } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { asKnownArtifact, createRuntimeClient } from '@taucad/runtime/client';
import type { Rendering } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { createSqliteComputeEngine, fromSqlite } from '@taucad/runtime/node';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { nodeWorkerTransport } from '@taucad/runtime/transport/node';
import { defineRuntime } from '@taucad/runtime/worker';
// The middleware package depends on this package for its own tests, so the spike reaches it by path.
import { geometryCache, gltfEdgeDetection } from '../../plugins/middleware/src/index.js';
import { createTestRuntimeClient } from '#kernel-testing.utils.js';
import {
  createFieldStubCounters,
  createFieldStubKernel,
  envelopeText,
  fieldMimeType,
} from './field-artifact.spike.kernel.js';

/** SHA-256 of `/mnt/project-files/wgsl-kernel/contract-v0/envelope.json` as read on 2026-12-14. */
const contractEnvelopeSha256 = '939d06e9a06d79c0e24e208fe47caf12c5897a3c23e94d04396ee13423c93977';
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

const source = { entry: 'main.fieldstub', files: { 'main.fieldstub': 'fn field(p: vec3f) -> f32 { return 1.0; }' } };

type SuccessfulRendering = Extract<Rendering, { success: true }>;
type Envelope = { module: { hash: string }; uniforms: { hash: string; values: Record<string, number> } };

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    // oxlint-disable-next-line no-await-in-loop -- clients and stores close in reverse creation order.
    await cleanup();
  }
});

type Compute = Parameters<typeof inProcessTransport>[0]['compute'];
type Middleware = NonNullable<Parameters<typeof defineRuntime>[0]['middleware']>;

const createClient = (input: {
  counters?: ReturnType<typeof createFieldStubCounters>;
  compute?: Compute;
  middleware?: Middleware;
  snapshots?: boolean;
}) => {
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({
        kernels: [createFieldStubKernel({ counters: input.counters, snapshots: input.snapshots })],
        middleware: input.middleware ?? [geometryCache()],
      }),
      fileSystem: fromMemoryFs(),
      ...(input.compute ? { compute: input.compute } : {}),
    }),
  });
  cleanups.push(async () => client.shutdown());
  return client;
};

/** One agent-style call: open unwatched, render the `field` view, close. */
const renderField = async (
  client: { open: ReturnType<typeof createClient>['open'] },
  parameters?: Record<string, unknown>,
): Promise<SuccessfulRendering> => {
  const document = client.open({ source, watch: false, ...(parameters ? { parameters } : {}) });
  const view = document.view('field');
  try {
    const outcome = await view.rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(`Expected a successful rendering: ${JSON.stringify(outcome)}`);
    }
    return outcome.rendering;
  } finally {
    view.close();
    document.close();
  }
};

const contentOf = (rendering: SuccessfulRendering): string => {
  const { content } = rendering.artifact;
  if (typeof content !== 'string') {
    throw new TypeError(`Expected string content, received ${content.constructor.name}`);
  }
  return content;
};

describe('SPIKE S-01: a field artifact through the runtime', () => {
  it('uses a fixture that is byte-equal to the contract envelope', () => {
    expect(sha256(envelopeText)).toBe(contractEnvelopeSha256);
    // The envelope holds non-ASCII text (an em dash in a library comment), so byte equality is a UTF-8 claim.
    expect(Buffer.byteLength(envelopeText, 'utf8')).toBe(6074);
    expect(envelopeText.length).toBe(6070);
  });

  it('delivers the envelope byte-equal as a successful rendering of an unknown kind', async () => {
    const client = createClient({ compute: { mode: 'memory' } });
    const rendering = await renderField(client);

    expect(rendering.success).toBe(true);
    expect(rendering.view).toBe('field');
    expect(rendering.issues).toEqual([]);
    expect(rendering.transient).toBe(false);
    expect(rendering.artifact.mimeType).toBe(fieldMimeType);
    expect(typeof rendering.artifact.content).toBe('string');
    expect(contentOf(rendering)).toBe(envelopeText);
    expect(Buffer.from(contentOf(rendering), 'utf8').equals(Buffer.from(envelopeText, 'utf8'))).toBe(true);
    expect(sha256(contentOf(rendering))).toBe(contractEnvelopeSha256);
    // Today's narrowing knows SVG and GLB only: the third kind stays opaque and does not throw.
    expect(asKnownArtifact(rendering.artifact)).toBeUndefined();
    expect(rendering.artifact.units).toBeUndefined();
    expect(rendering.artifact.tessellation).toBeUndefined();
  });

  it('delivers the same bytes through `createTestRuntimeClient` with no middleware at all', async () => {
    const client = createTestRuntimeClient({
      runtime: defineRuntime({ kernels: [createFieldStubKernel()] }),
      files: { 'main.fieldstub': 'unchanged' },
    });
    cleanups.push(async () => client.shutdown());
    const document = client.open({ source: { path: 'main.fieldstub' }, watch: false });
    const view = document.view('field');
    const outcome = await view.rendering();
    view.close();
    document.close();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(`Expected a successful rendering: ${JSON.stringify(outcome)}`);
    }
    expect(outcome.rendering.artifact.mimeType).toBe(fieldMimeType);
    expect(contentOf(outcome.rendering)).toBe(envelopeText);
    expect(asKnownArtifact(outcome.rendering.artifact)).toBeUndefined();
  });

  it('is untouched by the GLB edge-detection middleware of the browser roster', async () => {
    const client = createClient({ compute: { mode: 'memory' }, middleware: [geometryCache(), gltfEdgeDetection()] });
    const rendering = await renderField(client);
    expect(contentOf(rendering)).toBe(envelopeText);
    expect(rendering.issues).toEqual([]);
  });

  it('answers a repeat from the geometry cache with the same hash and bytes', async () => {
    const counters = createFieldStubCounters();
    const client = createClient({ counters, compute: { mode: 'memory' } });

    const first = await renderField(client);
    const second = await renderField(client);
    const third = await renderField(client);

    expect(second.hash).toBe(first.hash);
    expect(third.hash).toBe(first.hash);
    expect(contentOf(second)).toBe(envelopeText);
    expect(contentOf(third)).toBe(envelopeText);
    // Cache hit: three open-render-close calls, one model run and one render.
    expect(counters).toMatchObject({ builds: 1, renders: 1 });
    // Each call is its own request and evaluation; only the artifact is shared.
    expect(new Set([first.evaluationId, second.evaluationId, third.evaluationId]).size).toBe(3);
  });

  it('answers a repeat from the cache for a kernel that cannot snapshot its handle', async () => {
    const counters = createFieldStubCounters();
    const client = createClient({ counters, compute: { mode: 'memory' }, snapshots: false });
    const first = await renderField(client);
    const second = await renderField(client);
    expect(second.hash).toBe(first.hash);
    expect(contentOf(second)).toBe(envelopeText);
    expect(counters.renders).toBe(1);
  });

  it('keeps `Rendering.hash` stable when the kernel really runs twice (compute off, two clients)', async () => {
    const counters = createFieldStubCounters();
    const first = await renderField(createClient({ counters, compute: { mode: 'off' } }));
    const second = await renderField(createClient({ counters, compute: { mode: 'off' } }));
    expect(counters).toMatchObject({ builds: 2, renders: 2 });
    expect(second.hash).toBe(first.hash);
    expect(contentOf(second)).toBe(contentOf(first));
  });

  it('changes `Rendering.hash` and only the values hash when a uniform value changes', async () => {
    const counters = createFieldStubCounters();
    const client = createClient({ counters, compute: { mode: 'memory' } });

    const base = await renderField(client);
    const wider = await renderField(client, { width: 61 });
    const baseAgain = await renderField(client, { width: 60 });

    expect(wider.hash).not.toBe(base.hash);
    const baseEnvelope = JSON.parse(contentOf(base)) as Envelope;
    const widerEnvelope = JSON.parse(contentOf(wider)) as Envelope;
    expect(widerEnvelope.uniforms.values['width']).toBe(61);
    expect(widerEnvelope.module.hash).toBe(baseEnvelope.module.hash);
    expect(widerEnvelope.uniforms.hash).not.toBe(baseEnvelope.uniforms.hash);
    // `Rendering.hash` is an identity over the request (source, kernel, parameters, options), not a content hash:
    // an explicit default (`width: 60`) and an omitted parameter are the same bytes. Record whether they hash alike.
    expect(contentOf(baseAgain)).toBe(envelopeText);
    expect({ explicitDefaultSharesHash: baseAgain.hash === base.hash, builds: counters.builds }).toMatchInlineSnapshot(`
      {
        "builds": 2,
        "explicitDefaultSharesHash": true,
      }
    `);
  });

  it('delivers a transient parameter sample on a live document as a new rendering with a new hash', async () => {
    const counters = createFieldStubCounters();
    const client = createClient({ counters, compute: { mode: 'memory' } });
    const document = client.open({ source, watch: false });
    const view = document.view('field');
    try {
      const committed = await view.rendering();
      if (committed.superseded || !committed.rendering.success) {
        throw new Error('Expected a committed rendering');
      }
      const hashes: string[] = [committed.rendering.hash];
      for (const width of [61, 62, 63]) {
        // oxlint-disable-next-line no-await-in-loop -- a drag sends its samples in order.
        const updated = await document.update({ parameters: { width }, transient: true });
        expect(updated.superseded).toBe(false);
        // oxlint-disable-next-line no-await-in-loop -- a drag sends its samples in order.
        const outcome = await view.rendering();
        if (outcome.superseded || !outcome.rendering.success) {
          throw new Error('Expected a transient rendering');
        }
        expect(outcome.rendering.transient).toBe(true);
        const envelope = JSON.parse(contentOf(outcome.rendering)) as Envelope;
        expect(envelope.uniforms.values['width']).toBe(width);
        expect(envelope.module.hash).toBe((JSON.parse(envelopeText) as Envelope).module.hash);
        hashes.push(outcome.rendering.hash);
      }
      expect(new Set(hashes).size).toBe(4);
      // Today every drag sample is a kernel run: this is the cost the uniform preview lane removes.
      expect(counters.builds).toBe(4);
    } finally {
      view.close();
      document.close();
    }
  });

  it('survives a durable SQLite store and a second client that never ran the kernel', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tau-field-spike-'));
    const store = createSqliteComputeEngine({ directory });
    cleanups.push(async () => {
      await store.dispose();
      await rm(directory, { recursive: true, force: true });
    });
    const compute = { mode: 'durable', store: fromSqlite({ store, workspace: '/field-spike' }) } as const;

    const firstCounters = createFieldStubCounters();
    const first = createClient({ counters: firstCounters, compute });
    const firstRendering = await renderField(first);
    await first.shutdown();

    const secondCounters = createFieldStubCounters();
    const second = createClient({ counters: secondCounters, compute });
    const secondRendering = await renderField(second);

    expect(firstCounters).toMatchObject({ builds: 1, renders: 1 });
    expect(secondRendering.hash).toBe(firstRendering.hash);
    expect(contentOf(secondRendering)).toBe(envelopeText);
    expect(sha256(contentOf(secondRendering))).toBe(contractEnvelopeSha256);
    expect(typeof secondRendering.artifact.content).toBe('string');
    // The second worker took the artifact from the store: its kernel rendered nothing.
    expect(secondCounters.renders).toBe(0);
    expect({ secondBuilds: secondCounters.builds, secondRestores: secondCounters.restores }).toMatchInlineSnapshot(`
      {
        "secondBuilds": 0,
        "secondRestores": 0,
      }
    `);
  });

  it('crosses a worker thread byte-equal with the same hash as the in-process transport', async () => {
    /** Runs the `.ts` worker entry under tsx; the transport's own `workerCtor` seam. */
    class TsxWorker extends NodeWorker {
      public constructor(url: string | URL, options?: WorkerOptions) {
        super(url, { ...options, execArgv: ['--import', 'tsx'] });
      }
    }
    const threaded = createRuntimeClient({
      transport: nodeWorkerTransport({
        url: new URL('field-artifact.spike.worker.ts', import.meta.url),
        workerCtor: TsxWorker,
        fileSystem: fromMemoryFs(),
      }),
    });
    cleanups.push(async () => threaded.shutdown());
    const overThread = await renderField(threaded);
    const overThreadAgain = await renderField(threaded);
    const inProcess = await renderField(createClient({ compute: { mode: 'memory' } }));

    expect(overThread.artifact.mimeType).toBe(fieldMimeType);
    expect(contentOf(overThread)).toBe(envelopeText);
    expect(sha256(contentOf(overThread))).toBe(contractEnvelopeSha256);
    expect(asKnownArtifact(overThread.artifact)).toBeUndefined();
    expect(overThreadAgain.hash).toBe(overThread.hash);
    expect(overThread.hash).toBe(inProcess.hash);
  }, 60_000);
});
