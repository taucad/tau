/**
 * Geometry cache keys are equal wherever the kernel's input is equal, and apart wherever it is not.
 *
 * Driven through the public client, the in-process transport, the real `geometryCache` and
 * `parameterFileResolver`, and a probe kernel shaped like PicoVoxel: an artifact option the exact
 * lane never runs, a heap policy no byte depends on, and evaluate options (`lane`, `adaptivity`) that an
 * export overrides. Counts are the kernel's own builds and exports; bytes are what the client delivers.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { parameterEntryPath } from '@taucad/types';
import { defineKernel } from '@taucad/runtime';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromNodeFs } from '@taucad/runtime/filesystem/node';
import { createSqliteComputeEngine, fromSqlite } from '@taucad/runtime/node';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import { geometryCache } from '#geometry-cache.middleware.js';
import { parameterFileResolver } from '#parameter-file-resolver.middleware.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<{ statfs: typeof statfs }>();
  return {
    ...actual,
    statfs: async (...arguments_: Parameters<typeof actual.statfs>) => {
      const stats = await actual.statfs(...arguments_);
      if (typeof arguments_[0] !== 'string' || !basename(arguments_[0]).startsWith('tau-key-hygiene-store-')) {
        return stats;
      }
      if (typeof stats.bsize === 'bigint') {
        return { ...stats, bavail: (8n * 1024n ** 3n) / stats.bsize, blocks: (16n * 1024n ** 3n) / stats.bsize };
      }
      return {
        ...stats,
        bavail: Math.floor((8 * 1024 ** 3) / stats.bsize),
        blocks: Math.floor((16 * 1024 ** 3) / stats.bsize),
      };
    },
  };
});

type Lane = 'fast' | 'exact';
type Handle = { readonly size: number; readonly lane: Lane; readonly adaptivity: number };
type Counters = { builds: Lane[]; exports: number };

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const entry = 'main.probe';
const laneSchema = z.enum(['fast', 'exact']);

const description = {
  schema: {
    $schema: 'https://json-structure.org/meta/extended/v0/#',
    $id: 'urn:taucad:key-hygiene-probe',
    $uses: ['JSONSchemaUnits'],
    name: 'KeyHygieneProbeParameters',
    type: 'object',
    properties: { size: { type: 'double' } },
  },
  defaults: { size: 1 },
} as const;

/**
 * A probe whose output bytes read the parameters and the build's lane and adaptivity, never the artifact or
 * the heap policy. With `identity: true` it declares that, as PicoVoxel does: the artifact is keyed only for a
 * fast build, and the heap policy never.
 */
const createKernel = (counters: Counters, options: { identity: boolean }) =>
  defineKernel({
    id: 'key-hygiene-probe',
    name: 'Key hygiene probe',
    version: '1.0.0',
    extensions: ['probe'],
    optionsSchema: z.object({
      artifact: z.enum(['serial', 'multi']).default('serial'),
      heap: z.number().default(1536),
    }),
    ...(options.identity
      ? {
          identityOptions: ({ artifact }: { artifact: 'serial' | 'multi' }, build?: { lane: Lane }) =>
            build?.lane === 'exact' ? {} : { artifact },
        }
      : {}),
    evaluateOptionsSchema: z.object({ lane: laneSchema.default('fast'), adaptivity: z.number().default(0.25) }),
    views: { model: { title: 'Model', mimeType: 'model/gltf-binary' } },
    exports: {
      step: {
        title: 'STEP',
        mimeType: 'application/step',
        extension: 'step',
        optionsSchema: z.object({ lane: laneSchema.default('exact'), adaptivity: z.number().default(0) }),
      },
    },
    async initialize() {
      return {};
    },
    async resolve({ entryPath }) {
      return { resolved: [entryPath], unresolved: [] };
    },
    async describe() {
      return { success: true, data: { parameters: description }, issues: [] };
    },
    async evaluate({ parameters, options: build }) {
      counters.builds.push(build.lane);
      const size = typeof parameters['size'] === 'number' ? parameters['size'] : Number.NaN;
      const handle: Handle = { size, lane: build.lane, adaptivity: build.adaptivity };
      return { handle, views: ['model'], exports: ['step'], issues: [] };
    },
    async render({ handle }) {
      return {
        content: encoder.encode(`size=${String(handle.size)};${handle.lane};${String(handle.adaptivity)}`),
      };
    },
    serializeHandle({ handle }) {
      return { ...handle };
    },
    deserializeHandle({ serialized }): Handle {
      return z
        .object({ size: z.number(), lane: laneSchema, adaptivity: z.number() })
        .parse(serialized);
    },
    async export({ handle }) {
      counters.exports++;
      return {
        files: [
          {
            name: 'model.step',
            mimeType: 'application/step',
            bytes: encoder.encode(`size=${String(handle.size)};${handle.lane};${String(handle.adaptivity)}`),
          },
        ],
      };
    },
  });

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    // oxlint-disable-next-line no-await-in-loop -- clients and stores close in reverse creation order.
    await cleanup();
  }
});

type Compute = Parameters<typeof inProcessTransport>[0]['compute'];

const createProject = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'tau-key-hygiene-project-'));
  await writeFile(join(directory, entry), 'probe');
  cleanups.push(async () => rm(directory, { recursive: true, force: true }));
  return directory;
};

const createDurableCompute = async (): Promise<Compute> => {
  const directory = await mkdtemp(join(tmpdir(), 'tau-key-hygiene-store-'));
  const store = createSqliteComputeEngine({ directory });
  cleanups.push(async () => {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  return { mode: 'durable', store: fromSqlite({ store, workspace: '/key-hygiene' }) };
};

type HostOptions = {
  project: string;
  compute: Compute;
  kernelOptions?: { artifact?: 'serial' | 'multi'; heap?: number };
  identity?: boolean;
  records?: boolean;
};

/** One host: a client over the project with its own kernel instance and counters. */
const createHost = (options: HostOptions) => {
  const counters: Counters = { builds: [], exports: 0 };
  const kernel = createKernel(counters, { identity: options.identity ?? true })(options.kernelOptions ?? {});
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({
        kernels: [kernel],
        middleware: [...(options.records ? [parameterFileResolver()] : []), geometryCache()],
      }),
      fileSystem: fromNodeFs(options.project),
      compute: options.compute,
    }),
  });
  let open = true;
  const shutdown = async (): Promise<void> => {
    if (open) {
      open = false;
      await client.shutdown();
    }
  };
  cleanups.push(shutdown);

  type Open = { parameters?: Record<string, unknown>; evaluateOptions?: Record<string, unknown> };
  /** One fresh unwatched document per step, as an agent tool call and the SP-6b editor flow open them. */
  const step = async (
    input: Open & { view?: boolean; exportStep?: boolean; exportOptions?: { lane?: Lane; adaptivity?: number } },
  ) => {
    const document = client.open({
      source: { path: entry },
      watch: false,
      ...(input.parameters === undefined ? {} : { parameters: input.parameters }),
      ...(input.evaluateOptions === undefined ? {} : { evaluateOptions: input.evaluateOptions }),
    });
    try {
      let preview: string | undefined;
      if (input.view !== false) {
        const view = document.view('model');
        try {
          const rendered = await view.rendering();
          if (rendered.superseded || !rendered.rendering.success) {
            throw new Error(`Expected a rendering: ${JSON.stringify(rendered)}`);
          }
          const { content } = rendered.rendering.artifact;
          preview = typeof content === 'string' ? content : decoder.decode(content);
        } finally {
          view.close();
        }
      }
      let exported: string | undefined;
      if (input.exportStep) {
        const result = await document.export(
          'step',
          input.exportOptions === undefined ? undefined : { options: input.exportOptions },
        );
        if (!result.success) {
          throw new Error(`Expected a STEP export: ${JSON.stringify(result.issues)}`);
        }
        exported = decoder.decode(result.files[0].bytes);
      }
      return { preview, exported };
    } finally {
      document.close();
    }
  };
  /** The issue codes of a document whose evaluation fails. */
  const failedRendering = async (): Promise<string[]> => {
    const document = client.open({ source: { path: entry }, watch: false });
    const view = document.view('model');
    try {
      const rendered = await view.rendering();
      if (rendered.superseded || rendered.rendering.success) {
        throw new Error('Expected a failed rendering');
      }
      return rendered.rendering.issues.map(({ code }) => code);
    } finally {
      view.close();
      document.close();
    }
  };
  return { counters, step, shutdown, failedRendering };
};

/** The builds and exports a host ran during one step. */
const during = async <Result>(
  counters: Counters,
  run: () => Promise<Result>,
): Promise<{ result: Result; fast: number; exact: number; exports: number }> => {
  const before = { builds: counters.builds.length, exports: counters.exports };
  const result = await run();
  const builds = counters.builds.slice(before.builds);
  return {
    result,
    fast: builds.filter((lane) => lane === 'fast').length,
    exact: builds.filter((lane) => lane === 'exact').length,
    exports: counters.exports - before.exports,
  };
};

const writeRecord = async (project: string, values: Record<string, unknown>): Promise<void> => {
  const path = join(project, parameterEntryPath(entry));
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify({ activeGroup: 'default', groups: { default: { values } } }));
};

describe('geometry cache key hygiene', () => {
  describe('kernel options a build does not read', () => {
    it('should serve a second host exact builds and exports across artifacts and heap policies, bytes equal', async () => {
      const project = await createProject();
      const compute = await createDurableCompute();
      const first = createHost({ project, compute, kernelOptions: { artifact: 'serial', heap: 1536 } });
      const base = await during(first.counters, async () => first.step({ exportStep: true }));
      expect(base).toMatchObject({ fast: 1, exact: 1, exports: 1 });
      expect(base.result).toEqual({ preview: 'size=1;fast;0.25', exported: 'size=1;exact;0' });
      await first.shutdown();

      // Another artifact and another heap: the exact lane keys neither, so its build and export are served.
      const multi = createHost({ project, compute, kernelOptions: { artifact: 'multi', heap: 512 } });
      const crossArtifact = await during(multi.counters, async () => multi.step({ exportStep: true }));
      expect(crossArtifact.result).toEqual(base.result);
      expect(crossArtifact).toMatchObject({ exact: 0, exports: 0 });
      // The fast lane keeps the artifact: a multi-threaded preview is not claimed byte-equal to a serial one.
      expect(crossArtifact.fast).toBe(1);
      await multi.shutdown();

      // The heap policy alone: no key reads it, so the preview is served as well.
      const smallHeap = createHost({ project, compute, kernelOptions: { artifact: 'serial', heap: 512 } });
      const crossHeap = await during(smallHeap.counters, async () => smallHeap.step({ exportStep: true }));
      expect(crossHeap.result).toEqual(base.result);
      expect(crossHeap).toMatchObject({ fast: 0, exact: 0, exports: 0 });
    });

    it('should key every option, as before, for a kernel that declares no identityOptions', async () => {
      const project = await createProject();
      const compute = await createDurableCompute();
      const first = createHost({ project, compute, identity: false, kernelOptions: { heap: 1536 } });
      const base = await during(first.counters, async () => first.step({ exportStep: true }));
      await first.shutdown();

      const second = createHost({ project, compute, identity: false, kernelOptions: { heap: 512 } });
      const rebuilt = await during(second.counters, async () => second.step({ exportStep: true }));
      expect(rebuilt.result).toEqual(base.result);
      expect(rebuilt).toMatchObject({ fast: 1, exact: 1, exports: 1 });
    });
  });

  describe('export key', () => {
    it('should give one export key for every view adaptivity of the same export build', async () => {
      const project = await createProject();
      const host = createHost({ project, compute: { mode: 'memory' } });
      const outputs: string[] = [];
      const counts: Array<{ exact: number; exports: number }> = [];
      for (const adaptivity of [0.25, 0.5, 0]) {
        // oxlint-disable-next-line no-await-in-loop -- each view adaptivity exports in turn.
        const step = await during(host.counters, async () =>
          host.step({ evaluateOptions: { adaptivity }, view: false, exportStep: true }),
        );
        outputs.push(step.result.exported ?? '');
        counts.push({ exact: step.exact, exports: step.exports });
      }
      expect(outputs).toEqual(['size=1;exact;0', 'size=1;exact;0', 'size=1;exact;0']);
      expect(counts).toEqual([
        { exact: 1, exports: 1 },
        { exact: 0, exports: 0 },
        { exact: 0, exports: 0 },
      ]);
    });

    it('should key the export build itself: the view lane is not keyed, an export lane is', async () => {
      const project = await createProject();
      const host = createHost({ project, compute: { mode: 'memory' } });
      await host.step({ view: false, exportStep: true });
      const viewLane = await during(host.counters, async () =>
        host.step({ evaluateOptions: { lane: 'exact', adaptivity: 0.5 }, view: false, exportStep: true }),
      );
      expect(viewLane.result.exported).toBe('size=1;exact;0');
      expect(viewLane.exports).toBe(0);

      const fastExport = await during(host.counters, async () =>
        host.step({ view: false, exportStep: true, exportOptions: { lane: 'fast', adaptivity: 0.5 } }),
      );
      expect(fastExport.result.exported).toBe('size=1;fast;0.5');
      expect(fastExport.exports).toBe(1);
    });
  });

  describe('parameters keyed after the record resolves them', () => {
    it('should serve an editor revert and the export after it with no build, on the open keys', async () => {
      const project = await createProject();
      const host = createHost({ project, compute: { mode: 'memory' }, records: true });
      const opened = await during(host.counters, async () => host.step({ exportStep: true }));
      expect(opened).toMatchObject({ fast: 1, exact: 1, exports: 1 });

      await writeRecord(project, { size: 2 });
      const edit = await during(host.counters, async () => host.step({}));
      expect(edit.result.preview).toBe('size=2;fast;0.25');
      expect(edit.fast).toBe(1);

      // The record now holds the default explicitly: the kernel input equals the open's.
      await writeRecord(project, { size: 1 });
      const revert = await during(host.counters, async () => host.step({ exportStep: true }));
      expect(revert.result).toEqual(opened.result);
      expect(revert).toMatchObject({ fast: 0, exact: 0, exports: 0 });

      // So does an explicit spelling of the default.
      const explicit = await during(host.counters, async () => host.step({ parameters: { size: 1 }, exportStep: true }));
      expect(explicit.result).toEqual(opened.result);
      expect(explicit).toMatchObject({ fast: 0, exact: 0, exports: 0 });
    });

    it('should key a record value apart from an explicit default and serve fresh bytes for each', async () => {
      const project = await createProject();
      await writeRecord(project, { size: 3 });
      const host = createHost({ project, compute: { mode: 'memory' }, records: true });

      // The caller's explicit default wins over the record; an omitted value takes the record's.
      const explicitDefault = await during(host.counters, async () =>
        host.step({ parameters: { size: 1 }, exportStep: true }),
      );
      const omitted = await during(host.counters, async () => host.step({ parameters: {}, exportStep: true }));
      expect(explicitDefault.result).toEqual({ preview: 'size=1;fast;0.25', exported: 'size=1;exact;0' });
      expect(omitted.result).toEqual({ preview: 'size=3;fast;0.25', exported: 'size=3;exact;0' });
      expect(omitted).toMatchObject({ fast: 1, exact: 1, exports: 1 });
    });

    it('should report an unreadable record as the evaluation issue it raised, before any key or build', async () => {
      const project = await createProject();
      const host = createHost({ project, compute: { mode: 'memory' }, records: true });
      const path = join(project, parameterEntryPath(entry));
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, '{invalid');
      expect(await host.failedRendering()).toEqual(['INVALID_RECORD']);
      expect(host.counters.builds).toEqual([]);
    });

    it('should give compute off the same bytes as the cached record flow', async () => {
      const project = await createProject();
      const host = createHost({ project, compute: { mode: 'off' }, records: true });
      const opened = await host.step({ exportStep: true });
      await writeRecord(project, { size: 2 });
      await host.step({});
      await writeRecord(project, { size: 1 });
      const revert = await during(host.counters, async () => host.step({ exportStep: true }));
      expect(revert.result).toEqual(opened);
      expect(revert).toMatchObject({ fast: 1, exact: 1, exports: 1 });
    });
  });
});
