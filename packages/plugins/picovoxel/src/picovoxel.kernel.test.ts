/* oxlint-disable typescript/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as IsolationModule from '@taucad/runtime/cross-origin-isolation';
import type { IsolationStatus } from '@taucad/runtime/cross-origin-isolation';
import type * as KernelModule from '@taucad/runtime/kernel';
import type { KernelIssue } from '@taucad/runtime/types';
import { createNodeIo } from '@taucad/geometry-core';
import type { TauCadTopologyRoot } from '@taucad/geometry-core';
import { createMockKernelRuntime, expectKernelProjectionOrder, glbToDocument } from '@taucad/runtime-testing';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import type {
  CreatePicoOptions,
  CreatePicoRuntimeOptions,
  Mesh,
  Pico,
  PicoRuntime,
  SdfExpression,
  Voxels,
} from 'picovoxel';
import type * as PicovoxelModule from 'picovoxel';

import { picovoxelBuild } from '#picovoxel-build.js';
import { picovoxelBuiltinModuleNames, picovoxelDetectPattern, picovoxelKernel } from '#picovoxel.kernel.js';
import type { PicovoxelOptionsInput, PicovoxelRegion } from '#picovoxel.schemas.js';

type Artifact = 'serial' | 'multi';

const isolation = vi.hoisted(() => ({ status: undefined as IsolationStatus | undefined }));
const abort = vi.hoisted(() => ({ after: Infinity, checks: 0 }));
const registered = vi.hoisted(() => new Map<string, unknown>());
const renderAborted = () => Object.assign(new Error('Render aborted'), { name: 'RenderAbortedError' });
const sessions = vi.hoisted(() => ({
  created: [] as Array<{ artifact: 'serial' | 'multi'; options: CreatePicoOptions; pico: Pico }>,
  runtimes: [] as Array<{
    artifact: 'serial' | 'multi';
    runtime: PicoRuntime;
    options: CreatePicoRuntimeOptions;
    disposed: boolean;
  }>,
  author: [] as Array<{ options: CreatePicoOptions; pico: Pico }>,
  memoryTotal: undefined as number | undefined,
  heapBytes: undefined as number | undefined,
  farBytes: undefined as number | undefined,
  footprintThrows: false,
  disposeThrows: false,
  runtimeDisposeThrows: false,
  failStart: undefined as 'serial' | 'multi' | undefined,
  failStartCode: 'PICO_WASM_INIT_FAILED' as 'PICO_WASM_INIT_FAILED' | 'PICO_OUT_OF_MEMORY',
}));

vi.mock('@taucad/runtime/cross-origin-isolation', async (importOriginal) => {
  const actual = await importOriginal<typeof IsolationModule>();
  return { ...actual, getIsolationStatus: () => isolation.status ?? actual.getIsolationStatus() };
});

// Cooperative cancellation: the framework's abort context is worker-internal, so the test counts the
// kernel's checks and aborts after `abort.after` of them.
vi.mock('@taucad/runtime/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof KernelModule>();
  return {
    ...actual,
    registerKernelModule(...arguments_: Parameters<typeof actual.registerKernelModule>) {
      registered.set(arguments_[1].name, arguments_[1].exports);
      actual.registerKernelModule(...arguments_);
    },
    checkAbort() {
      abort.checks++;
      if (abort.checks > abort.after) {
        throw renderAborted();
      }
    },
  };
});

/** A session whose memory, heap size or dispose the test overrides; the real one otherwise. */
const recordSession = (artifact: Artifact, pico: Pico, options: CreatePicoOptions): Pico => {
  const recorded = new Proxy(pico, {
    get(target, property) {
      if (property === 'memory' && sessions.memoryTotal !== undefined) {
        return { ...target.memory, total: sessions.memoryTotal };
      }
      if (property === 'footprint') {
        if (sessions.footprintThrows) {
          throw new Error('PICO_DISPOSED');
        }
        const { footprint } = target;
        return {
          ...footprint,
          heapBytes: sessions.heapBytes ?? footprint.heapBytes,
          farBytes: sessions.farBytes ?? footprint.farBytes,
        };
      }
      if (property === 'module' && sessions.heapBytes !== undefined) {
        const heap = { byteLength: sessions.heapBytes };
        return new Proxy(target.module, {
          get: (module, key) => (key === 'HEAPU8' ? heap : (Reflect.get(module, key) as unknown)),
        });
      }
      if (property === 'dispose' && sessions.disposeThrows) {
        return () => {
          target.dispose();
          throw new Error('dispose failed');
        };
      }
      return Reflect.get(target, property) as unknown;
    },
  });
  sessions.created.push({ artifact, options, pico: recorded });
  return recorded;
};

const recordArtifact = (artifact: Artifact, actual: typeof PicovoxelModule): typeof PicovoxelModule => ({
  ...actual,
  async createPico(options?: CreatePicoOptions) {
    const pico = await actual.createPico(options);
    sessions.author.push({ options: options ?? {}, pico });
    return pico;
  },
  async createPicoRuntime(options = {}) {
    if (sessions.failStart === artifact) {
      throw new actual.PicoError(sessions.failStartCode, 'The shared memory could not be allocated.');
    }
    const runtime = await actual.createPicoRuntime(options);
    const createSession = runtime.createPico.bind(runtime);
    const dispose = runtime.dispose.bind(runtime);
    const entry = { artifact, runtime, options, disposed: false };
    const recorded = Object.assign(runtime, {
      async createPico(sessionOptions: CreatePicoOptions = {}) {
        return recordSession(artifact, await createSession(sessionOptions), sessionOptions);
      },
      dispose() {
        dispose();
        entry.disposed = true;
        if (sessions.runtimeDisposeThrows) {
          throw new Error('teardown failed');
        }
      },
    });
    sessions.runtimes.push(entry);
    return recorded;
  },
});

vi.mock('picovoxel', async (importOriginal) => recordArtifact('serial', await importOriginal()));
vi.mock('picovoxel/multi', async (importOriginal) => recordArtifact('multi', await importOriginal()));

type MainModule = Record<string, unknown>;

type ExportInput = Parameters<NonNullable<typeof definition.export>>[0];

// A view's default meshing: the uniform mesh.
const uniformMesh = { meshAdaptivity: 0 } as const;
const definition = await resolveRuntimePluginDefinition('kernel', picovoxelKernel());

/**
 * A kernel runtime whose bundler and executor hand the kernel `module` directly, so each test states
 * its model as a JavaScript `main(pico, params)` instead of source text.
 */
const createRuntime = (
  module: MainModule | (() => unknown),
  overrides: { bundleIssues?: KernelIssue[]; executeIssues?: KernelIssue[] } = {},
) => {
  const runtime = createMockKernelRuntime();
  const registerModule = vi.fn<typeof runtime.bundler.registerModule>();
  return Object.assign(runtime, {
    bundler: {
      ...runtime.bundler,
      registerModule,
      bundle: vi.fn(async () =>
        overrides.bundleIssues
          ? { code: '', issues: overrides.bundleIssues, success: false, dependencies: [], unresolvedPaths: [] }
          : { code: 'bundled', issues: [], success: true, dependencies: [], unresolvedPaths: [] },
      ),
    },
    execute: vi.fn(async () => {
      if (overrides.executeIssues) {
        return { success: false, issues: overrides.executeIssues } as const;
      }
      return { success: true, value: typeof module === 'function' ? module() : module } as const;
    }),
  });
};

const initialize = async (options: PicovoxelOptionsInput, runtime = createRuntime({})) =>
  definition.initialize(definition.optionsSchema!.parse(options), runtime);

const evaluate = async (input: {
  module: MainModule | (() => unknown);
  lane?: 'fast' | 'exact';
  wasm?: PicovoxelOptionsInput['wasm'];
  parameters?: Record<string, unknown>;
  region?: PicovoxelRegion;
}) => {
  const runtime = createRuntime(input.module);
  const context = await initialize({ wasm: input.wasm ?? 'serial' }, runtime);
  lastContext = context;
  const result = await definition.evaluate(
    {
      entryPath: 'main.ts',
      parameters: input.parameters ?? {},
      options: {
        ...uniformMesh,
        lane: input.lane ?? 'fast',
        ...(input.region === undefined ? {} : { region: input.region }),
      },
    },
    runtime,
    context,
  );
  return { runtime, context, result };
};

type Context = Awaited<ReturnType<typeof initialize>>;

/** The context of the latest `evaluate` helper call, for a failing build whose context the caller cannot hold. */
let lastContext: Context | undefined;

/**
 * Assert the residency rule a build leaves behind (BP-4): a session the operation tier holds keeps exactly its
 * entries, as voxels, and nothing else; a session it does not hold was disposed with the build.
 *
 * @param context - The kernel context the build ran in.
 * @param pico - The build's session, as recorded.
 */
const expectReleased = (context: Context, pico: Pico): void => {
  const row = context.tier?.sessions().find(({ key }) => context.tier!.session(key) === pico);
  if (row === undefined) {
    expect(() => pico.allocated).toThrow(expect.objectContaining({ code: 'PICO_DISPOSED' }));
    return;
  }
  const { voxels, ...others } = pico.allocated;
  expect(voxels).toBe(row.entries);
  expect(Object.values(others).every((count) => count === 0)).toBe(true);
};

const buildIssues = async (promise: Promise<unknown>): Promise<readonly KernelIssue[]> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return (error as { issues: readonly KernelIssue[] }).issues;
  }
  throw new Error('Expected the build to fail.');
};

/** The context's serial runtime, started if a failed render recycled it. */
const loadRuntimeFor = async (context: Awaited<ReturnType<typeof initialize>>): Promise<PicoRuntime> => {
  const { createPicoRuntime } = await import('picovoxel');
  return context.runtimes.get('serial') ?? createPicoRuntime();
};

const sphere = (radius = 3) => ({
  defaultParams: { voxelSize: 1 },
  default: (pico: Pico): Voxels => pico.createVoxels({ shape: 'sphere', radius }),
});

const offsetSphere = {
  default: (pico: Pico): Voxels => pico.createVoxels({ shape: 'sphere', radius: 3 }).offset({ distance: 0.5 }),
};

const helloCube = (pico: Pico): Mesh =>
  pico.createMesh({
    vertices: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1],
    triangles: [
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ],
  });

const buildFailure: KernelIssue = { message: 'syntax', code: 'BUNDLER_FAILED', severity: 'error' };

const stlHeader = (bytes: Uint8Array<ArrayBuffer>): string => new TextDecoder().decode(bytes.subarray(0, 80)).trimEnd();

beforeEach(() => {
  isolation.status = undefined;
  abort.after = Infinity;
  abort.checks = 0;
  sessions.created.length = 0;
  sessions.runtimes.length = 0;
  sessions.author.length = 0;
  sessions.memoryTotal = undefined;
  sessions.heapBytes = undefined;
  sessions.farBytes = undefined;
  sessions.footprintThrows = false;
  sessions.disposeThrows = false;
  sessions.runtimeDisposeThrows = false;
  sessions.failStart = undefined;
  sessions.failStartCode = 'PICO_WASM_INIT_FAILED';
});

describe('picovoxel kernel', () => {
  describe('identity', () => {
    it('should key the kernel version on the PicoVoxel version, both artifact digests and its scripts', () => {
      expect(definition.version).toMatch(
        /^1\.5\.0\+picovoxel\.[\w.-]+\.serial-[\da-f]{12}\.multi-[\da-f]{12}\.scripts-[\da-f]{12}$/,
      );
    });

    it('should key an exact build by no initialization option and a fast build by its artifact alone (BP-1b)', () => {
      const identity = definition.identityOptions!;
      const options = definition.optionsSchema!.parse({
        wasm: 'multi',
        recycleHeapBytes: 2 ** 29,
        computeReuse: false,
      });
      expect(identity(options, { ...uniformMesh, lane: 'exact' })).toEqual({});
      expect(identity(options, { ...uniformMesh, lane: 'fast' })).toEqual({ wasm: 'multi' });
      expect(identity(options, undefined)).toEqual({ wasm: 'multi' });
    });

    it('should expose neither the session factories nor three to author code', () => {
      expect(picovoxelBuiltinModuleNames).toEqual([
        'picovoxel',
        'picovoxel/latticelibrary',
        'picovoxel/numerics',
        'picovoxel/shapekernel',
        'picovoxel/slicing',
      ]);
    });
    it.each([
      ["import { createMesh } from 'picovoxel';", true],
      ["import { BaseBox } from 'picovoxel/shapekernel';", true],
      ["const pico = await import('picovoxel');", true],
      ["import { TorusKnotGeometry } from 'three';", false],
      ["import { makeBaseBox } from 'replicad';", false],
    ])('should claim %s only when it imports picovoxel (%s)', (source, claimed) => {
      expect(picovoxelDetectPattern.test(source)).toBe(claimed);
    });
  });

  describe('initialize', () => {
    it('should register every author builtin at the PicoVoxel version', async () => {
      const runtime = createRuntime({});
      await initialize({ wasm: 'serial' }, runtime);

      const { version } = JSON.parse(
        readFileSync(fileURLToPath(import.meta.resolve('picovoxel/package.json')), 'utf8'),
      ) as {
        version: string;
      };
      expect(runtime.bundler.registerModule.mock.calls.map(([name, module]) => [name, module.version])).toEqual([
        // The module of units and ranges is Tau's own, for every JavaScript kernel.
        ['@taucad/params', expect.any(String)],
        ...picovoxelBuiltinModuleNames.map((name) => [name, version]),
      ]);
      expect(runtime.logger.log).toHaveBeenCalledWith('PicoVoxel fast-lane WASM variant: serial');
    });

    it('should log why the multi-threaded build is unavailable when auto resolves to serial', async () => {
      isolation.status = { crossOriginIsolated: false, sharedArrayBuffer: false, reason: 'no-coep' };
      const runtime = createRuntime({});
      const context = await initialize({ wasm: 'auto' }, runtime);

      expect(context.wasm).toBe('serial');
      expect(runtime.logger.log).toHaveBeenCalledWith(
        'PicoVoxel fast-lane WASM variant: serial (multi-threaded build unavailable: no-coep)',
      );
    });
  });

  describe('lanes and artifacts', () => {
    it('should open a fast session without an explicit fastRenorm so the lane bundle turns it on', async () => {
      const { result } = await evaluate({ module: offsetSphere, parameters: { voxelSize: 1 } });

      expect(sessions.created).toHaveLength(1);
      expect(sessions.created[0]!.options).toEqual({ voxelSize: 1, lane: 'fast', memoryWarningBytes: 0 });
      // Only a Class-2 op (fastRenorm) gives an offset fast provenance.
      expect(result.handle.shapes[0]!.lane).toBe('fast');
    });

    it('should build exact geometry in an exact session on the serial artifact', async () => {
      const { result } = await evaluate({ module: offsetSphere, lane: 'exact', wasm: 'multi' });

      expect(sessions.created.map(({ artifact, options }) => [artifact, options.lane])).toEqual([['serial', 'exact']]);
      expect(result.handle.shapes[0]!.lane).toBe('exact');
    });

    it('should run the fast lane on the multi-threaded artifact and keep its pool warm until onDispose', async () => {
      const { runtime, context } = await evaluate({ module: sphere(), wasm: 'multi' });
      const [session] = sessions.created;
      const pthread = session!.pico.module.PThread;

      expect(session!.artifact).toBe('multi');
      expect(runtime.logger.debug).toHaveBeenCalledWith(
        expect.stringMatching(/^PicoVoxel session variant=multi pthreads=[1-9]\d* lane=fast$/),
      );
      expect(pthread!.runningWorkers.length).toBeGreaterThan(0);

      // DP10: onDispose terminates the pool; no pthread keeps running.
      await definition.onDispose!(context);
      expect(pthread!.runningWorkers).toHaveLength(0);
      expect(context.runtimes.size).toBe(0);
    }, 60_000);

    it.each([
      ['multi', 1],
      ['serial', 0],
    ] as const)(
      'should hand the client the build interrupt only when the %s words are shared (BP-8)',
      async (wasm, handed) => {
        const runtime = createRuntime(sphere());
        const armInterrupt = vi.fn(
          (_interrupt: { words: { buffer: ArrayBufferLike; index: number }; epoch: number }) => true,
        );
        Object.assign(runtime, { armInterrupt });
        const context = await initialize({ wasm }, runtime);
        await definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
          runtime,
          context,
        );

        expect(armInterrupt).toHaveBeenCalledTimes(handed);
        if (handed > 0) {
          const [interrupt] = armInterrupt.mock.calls[0]!;
          expect(interrupt.words.buffer).toBeInstanceOf(SharedArrayBuffer);
          expect(interrupt.epoch).toBeGreaterThan(0);
        }
        await definition.onDispose!(context);
      },
      60_000,
    );

    it('should report zero pthreads on the serial artifact', async () => {
      const { runtime } = await evaluate({ module: sphere() });

      expect(runtime.logger.debug).toHaveBeenCalledWith('PicoVoxel session variant=serial pthreads=0 lane=fast');
    });

    it('should fail a fast render visibly when an explicit multi request cannot run, and still build exact', async () => {
      const runtime = createRuntime(sphere());
      const context = await initialize({ wasm: 'multi' }, runtime);
      isolation.status = { crossOriginIsolated: false, sharedArrayBuffer: false, reason: 'no-secure-context' };

      const issues = await buildIssues(
        definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
          runtime,
          context,
        ),
      );
      expect(issues).toEqual([
        expect.objectContaining({
          code: 'KERNEL_CAPABILITY_MISSING',
          details: expect.objectContaining({ capability: 'PICOVOXEL_MULTI_UNAVAILABLE', reason: 'no-secure-context' }),
        }),
      ]);
      expect(sessions.created).toHaveLength(0);

      const exact = await definition.evaluate(
        { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'exact' } },
        runtime,
        context,
      );
      expect(exact.handle.shapes).toHaveLength(1);
    });

    // D-RT-18: the serial runtime used to stay warm beside the multi pool, each with its own heap, although on the
    // multi build it serves only exact renders and exports.
    it("should keep only the fast lane's runtime warm and release the serial runtime after an exact render", async () => {
      const runtime = createRuntime(sphere());
      const context = await initialize({ wasm: 'multi' }, runtime);
      const render = async (lane: 'fast' | 'exact') =>
        definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane } },
          runtime,
          context,
        );

      await render('exact');
      expect(context.runtimes.size).toBe(0);
      await render('fast');
      const multi = context.runtimes.get('multi');
      await render('exact');
      await render('fast');

      expect([...context.runtimes.keys()]).toEqual(['multi']);
      expect(context.runtimes.get('multi')).toBe(multi);
      expect(sessions.runtimes.map(({ artifact }) => artifact)).toEqual(['serial', 'multi', 'serial']);
      expect(sessions.runtimes.filter(({ artifact }) => artifact === 'serial').map(({ disposed }) => disposed)).toEqual(
        [true, true],
      );
      // The fast lane keeps one resident session on the warm multi runtime (BP-4); each exact render ran on a fresh
      // serial runtime, whose session went with it.
      expect(sessions.created.map(({ artifact }) => artifact)).toEqual(['serial', 'multi', 'serial']);
      expect(context.tier!.sessions().map(({ key }) => key)).toEqual(['multi|fast|0.5']);
      await definition.onDispose!(context);
    }, 60_000);
  });

  describe('results', () => {
    it('should report its handle snapshot size, the vertex and triangle bytes of every part, to the publication guard', async () => {
      const { result } = await evaluate({
        module: {
          default: (pico: Pico) => [
            { shape: pico.createVoxels({ shape: 'sphere', radius: 3 }), name: 'Ball' },
            { shape: helloCube(pico), name: 'Cube' },
          ],
        },
      });
      const { shapes } = result.handle;
      expect(shapes).toHaveLength(2);
      expect(result.nativeHandleBytes).toBe(
        shapes.reduce((bytes, shape) => bytes + shape.vertices.byteLength + shape.triangles.byteLength, 0),
      );
      expect(result.nativeHandleBytes).toBeGreaterThan(0);
    });

    it.each([
      // eslint-disable-next-line @typescript-eslint/naming-convention -- JSON.stringify invokes this standardized hook name.
      { toJSON: () => null },
      // eslint-disable-next-line @typescript-eslint/naming-convention -- JSON.stringify invokes this standardized hook name.
      { toJSON: () => ({ pbrMetallicRoughness: { roughnessFactor: 2 } }) },
    ])('should reject invalid material produced by JSON serialization %#', async (material) => {
      const issues = await buildIssues(
        evaluate({ module: { default: (pico: Pico) => ({ shape: helloCube(pico), name: 'Pin', material }) } }),
      );
      expect(issues[0]!.message).toMatch(
        /Pin \(output 1\): (material must be an object|material\.pbrMetallicRoughness\.roughnessFactor must be within \[0, 1])/,
      );
    });

    it('should reject invalid resources produced by JSON serialization', async () => {
      const issues = await buildIssues(
        evaluate({
          // eslint-disable-next-line @typescript-eslint/naming-convention -- JSON.stringify invokes this standardized hook name.
          module: { default: () => ({ shapes: [], samplers: [{ wrapS: 10_497, toJSON: () => ({ wrapS: 1 }) }] }) },
        }),
      );
      expect(issues[0]!.message).toContain('model resources: samplers[0].wrapS must be a standard glTF sampler value');
    });

    it('should own JSON metadata and image bytes while omitting undefined object fields', async () => {
      const extras = { nested: { value: 1 }, omitted: undefined, array: [undefined, 2] };
      const data = new Uint8Array([1, 2, 3]);
      const sampler = { wrapS: 10_497, extras };
      const { runtime, context, result } = await evaluate({
        module: { default: () => ({ shapes: [], images: [{ mimeType: 'image/png', data }], samplers: [sampler] }) },
      });
      try {
        expect(result.handle.samplers).toEqual([{ wrapS: 10_497, extras: { nested: { value: 1 }, array: [null, 2] } }]);
        expect(result.handle.images?.[0]?.data).toEqual(data);
        expect(result.handle.images?.[0]?.data).not.toBe(data);
        expect(extras).toHaveProperty('omitted', undefined);
        extras.nested.value = 9;
        data[0] = 9;
        expect(result.handle.samplers?.[0]?.extras).toEqual({ nested: { value: 1 }, array: [null, 2] });
        expect(result.handle.images?.[0]?.data).toEqual(new Uint8Array([1, 2, 3]));
      } finally {
        await definition.onDispose!(context);
        expect(runtime.logger.error).not.toHaveBeenCalled();
      }
    });

    it('should reject a malformed model envelope before capturing its parts', async () => {
      const issues = await buildIssues(evaluate({ module: { default: () => ({ shapes: {} }) } }));

      expect(issues[0]!.message).toContain('model.shapes must be a flat array');
    });

    it.each([null, [], 42])('should reject non-object material %j with its part context', async (material) => {
      const issues = await buildIssues(
        evaluate({ module: { default: (pico: Pico) => ({ shape: helloCube(pico), name: 'Pin', material }) } }),
      );

      expect(issues[0]!.message).toContain('Pin (output 1): material must be an object.');
    });

    it.each([Number.NaN, Number.POSITIVE_INFINITY, 1n, Symbol('metadata'), () => 1])(
      'should reject unsupported material metadata %# before taking a cache snapshot',
      async (value) => {
        const issues = await buildIssues(
          evaluate({
            module: { default: (pico: Pico) => ({ shape: helloCube(pico), material: { extras: { value } } }) },
          }),
        );

        expect(issues[0]!.message).toContain('Shape 1 (output 1):');
        expect(issues[0]!.message).toContain('must contain finite JSON values.');
      },
    );

    it('should reject a material made invalid by toJSON before caching its snapshot', async () => {
      const issues = await buildIssues(
        evaluate({
          module: {
            default: (pico: Pico) => ({
              shape: helloCube(pico),
              name: 'Pin',
              material: {
                pbrMetallicRoughness: { roughnessFactor: 0.5 },
                // eslint-disable-next-line @typescript-eslint/naming-convention -- JSON.stringify requires this method name.
                toJSON() {
                  return { pbrMetallicRoughness: { roughnessFactor: 2 } };
                },
              },
            }),
          },
        }),
      );

      expect(issues.map((issue) => issue.message)).toContainEqual(
        expect.stringContaining('Pin (output 1): material.pbrMetallicRoughness.roughnessFactor'),
      );
    });

    it('should reject a sampler made invalid by toJSON before caching its snapshot', async () => {
      const issues = await buildIssues(
        evaluate({
          module: {
            default: () => ({
              shapes: [],
              samplers: [
                {
                  wrapS: 10_497,
                  // eslint-disable-next-line @typescript-eslint/naming-convention -- JSON.stringify requires this method name.
                  toJSON() {
                    return { wrapS: 42 };
                  },
                },
              ],
            }),
          },
        }),
      );

      expect(issues.map((issue) => issue.message)).toContainEqual(
        expect.stringContaining('model resources: samplers[0].wrapS'),
      );
    });

    it('should retain context when user-authored metadata getters throw non-errors', async () => {
      const materialIssues = await buildIssues(
        evaluate({
          module: {
            default: (pico: Pico) => ({
              shape: helloCube(pico),
              material: {
                get extras() {
                  // oxlint-disable-next-line typescript/only-throw-error -- User-authored getters can throw non-errors; preserve their diagnostic context.
                  throw 'material getter failed';
                },
              },
            }),
          },
        }),
      );
      expect(materialIssues[0]!.message).toContain('Shape 1 (output 1): material getter failed');

      const resourceIssues = await buildIssues(
        evaluate({
          module: {
            default: () => ({
              shapes: [],
              get images() {
                // oxlint-disable-next-line typescript/only-throw-error -- User-authored getters can throw non-errors; preserve their diagnostic context.
                throw 'resource getter failed';
              },
            }),
          },
        }),
      );
      expect(resourceIssues[0]!.message).toContain('model resources: resource getter failed');
    });

    it('should preserve authored labels for mixed descriptors and raw parts after session disposal', async () => {
      const { result } = await evaluate({
        module: {
          default: (pico: Pico) => {
            const mesh = helloCube(pico);
            return [
              { shape: mesh, name: '  Housing / 蓋 🧩  ' },
              { shape: pico.createVoxels({ shape: 'sphere', radius: 2 }), name: 'Mesh' },
              mesh,
              { shape: mesh, name: 'Housing / 蓋 🧩' },
              { shape: mesh, name: '  ' },
              { shape: mesh },
            ];
          },
        },
      });
      expect(result.handle.shapes.map(({ name }) => name)).toEqual([
        'Housing / 蓋 🧩',
        'Mesh',
        'Shape 3',
        'Housing / 蓋 🧩',
        'Shape 5',
        'Shape 6',
      ]);
      expect(result.handle.shapes[0]!.vertices).toEqual(result.handle.shapes[2]!.vertices);
      expect(result.handle.shapes[0]!.triangles).toEqual(result.handle.shapes[2]!.triangles);
      expectReleased(lastContext!, sessions.created[0]!.pico);
    });

    it('should keep a returned mesh and flat arrays of meshes and voxels as numbered shapes', async () => {
      const { result } = await evaluate({
        module: { default: (pico: Pico) => [helloCube(pico), pico.createVoxels({ shape: 'sphere', radius: 2 })] },
      });

      expect(result.handle.shapes.map(({ name }) => name)).toEqual(['Shape 1', 'Shape 2']);
      expect([...result.handle.shapes[0]!.triangles.subarray(0, 3)]).toEqual([0, 2, 1]);
    });

    it('should accept a single named part and retain generated-looking authored labels', async () => {
      for (const name of ['Geometry', 'Shape_0']) {
        // oxlint-disable-next-line no-await-in-loop -- builds share the recorded session list
        const { result } = await evaluate({
          module: { default: (pico: Pico) => ({ shape: helloCube(pico), name }) },
        });
        expect(result.handle.shapes.map((shape) => shape.name)).toEqual([name]);
      }
    });

    it.each([
      [42, 'name must be a string'],
      [null, 'name must be a string'],
      [false, 'name must be a string'],
    ])('should reject descriptor name %j and release the session', async (name, message) => {
      const issues = await buildIssues(
        evaluate({
          module: {
            default: (pico: Pico) => [helloCube(pico), { shape: helloCube(pico), name }],
          },
        }),
      );
      expect(issues[0]).toMatchObject({ code: 'RUNTIME', message: expect.stringContaining(`result 2 ${message}`) });
      expectReleased(lastContext!, sessions.created[0]!.pico);
    });

    it.each([
      [{ shape: null }, 'received null'],
      [{ name: 'Missing' }, 'received undefined'],
      [{ shape: [] }, 'received an array'],
      [{ shape: { shape: null, name: 'Nested' } }, 'received object'],
      [{ children: [] }, 'cannot contain children. Return a flat array of parts'],
    ])('should reject malformed descriptor %j', async (value, message) => {
      const issues = await buildIssues(evaluate({ module: { default: () => [value] } }));
      expect(issues[0]).toMatchObject({ code: 'RUNTIME', message: expect.stringContaining(message) });
      expect(issues[0]!.message).toContain('result 1');
    });

    it('should identify the failing duplicate by label and output index', async () => {
      const issues = await buildIssues(
        evaluate({
          module: {
            default: (pico: Pico) => [
              { shape: helloCube(pico), name: 'Pin' },
              { shape: pico.createVoxels({ shape: 'empty' }), name: 'Pin' },
            ],
          },
        }),
      );
      expect(issues[0]).toMatchObject({
        code: 'RUNTIME',
        message: 'PicoVoxel Pin (output 2) is an empty Voxels field. Return [] for an empty scene.',
      });
    });

    it('should drop exactly-zero-area triangles once, for the viewer and every export (D36)', async () => {
      const { result } = await evaluate({
        module: {
          default: (pico: Pico) => {
            const cube = helloCube(pico);
            // Cube triangles plus one with a repeated index: 13 in, 12 out.
            return pico.createMesh({ vertices: cube.vertices, triangles: [...cube.triangles, 0, 0, 1] });
          },
        },
      });

      expect(result.handle.shapes[0]!.triangles).toHaveLength(36);
    });

    it('should refuse a shape whose every triangle has zero area as empty, not an index-less mesh', async () => {
      const issues = await buildIssues(
        evaluate({
          module: {
            default: (pico: Pico) =>
              pico.createMesh({ vertices: [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0], triangles: [0, 0, 3, 0, 1, 2] }),
          },
        }),
      );

      expect(issues[0]!.message).toBe(
        'PicoVoxel Shape 1 (output 1) is empty: every triangle has zero area. Return [] for an empty scene.',
      );
    });

    it('should treat an empty array as an empty scene', async () => {
      const { result } = await evaluate({ module: { default: () => [] } });

      expect(result.handle.shapes).toEqual([]);
    });

    it('should default the voxel size to half a millimetre', async () => {
      await evaluate({ module: sphere() });

      expect(sessions.created[0]!.options.voxelSize).toBe(0.5);
    });

    it.each([
      [
        { default: () => 42 },
        'PicoVoxel main() result 1 must be Mesh, Voxels or { shape: Mesh | Voxels, name?: string, material?: Material }; received number.',
      ],
      [{ default: () => null }, 'received null.'],
      [{ default: () => [[]] }, 'received an array.'],
      [
        { default: (pico: Pico) => pico.createVoxels({ shape: 'empty' }) },
        'PicoVoxel Shape 1 (output 1) is an empty Voxels field.',
      ],
      [
        { default: (pico: Pico) => pico.createMesh({ vertices: [], triangles: [] }) },
        'PicoVoxel Shape 1 (output 1) is empty. Return [] for an empty scene.',
      ],
      [{ main: () => [] }, 'PicoVoxel source must default-export a main(pico, params) function.'],
    ])('should refuse an invalid result %#', async (module, message) => {
      const issues = await buildIssues(evaluate({ module }).then(({ result }) => result));

      expect(issues[0]!.message).toContain(message);
    });

    it('should refuse source that evaluates to something other than a module', async () => {
      const issues = await buildIssues(evaluate({ module: () => 'not a module' }).then(({ result }) => result));

      expect(issues[0]!.message).toBe('PicoVoxel source must default-export a main(pico, params) function.');
    });

    it('should unwrap a CommonJS-style default namespace', async () => {
      const { result } = await evaluate({ module: { default: { default: () => [] } } });

      expect(result.handle.shapes).toEqual([]);
    });

    it.each([
      [{ voxelSize: -1 }, 'received -1'],
      [{ voxelSize: '1' }, 'received string'],
    ])('should refuse the voxel size %j', async (parameters, message) => {
      const issues = await buildIssues(evaluate({ module: sphere(), parameters }).then(({ result }) => result));

      expect(issues[0]!.message).toBe(
        `PicoVoxel voxelSize must be a positive finite number of millimetres; ${message}.`,
      );
    });
  });

  describe('snapshot validation', () => {
    const meshLike = (vertices: number[], triangles: number[], lane?: string) => ({
      default: (pico: Pico) => {
        const mesh = helloCube(pico);
        return {
          vertices: new Float32Array(vertices),
          triangles: new Uint32Array(triangles),
          toVoxels: mesh.toVoxels,
          ...(lane === undefined ? {} : { lane }),
        };
      },
    });

    it.each([
      [meshLike([0, 0, 0, 1], [0, 0, 0]), 'must contain vertex and triangle triples.'],
      [meshLike([0, 0, 0, 1, 0, Number.NaN, 0, 1, 0], [0, 1, 2]), 'contains a non-finite vertex coordinate.'],
      [meshLike([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 3]), 'triangle index 3 is outside its 3 vertices.'],
    ])('should refuse a malformed mesh %#', async (module, message) => {
      const issues = await buildIssues(evaluate({ module }).then(({ result }) => result));

      expect(issues[0]!.message).toContain(message);
    });

    it('should fall back to the session lane when a mesh carries none', async () => {
      const { result } = await evaluate({
        module: meshLike([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]),
        lane: 'exact',
      });

      expect(result.handle.shapes[0]!.lane).toBe('exact');
    });

    it('should retain an owned buffer without widening an offset mesh view', async () => {
      const vertices = new Float32Array(
        new ArrayBuffer(13 * Float32Array.BYTES_PER_ELEMENT),
        2 * Float32Array.BYTES_PER_ELEMENT,
        9,
      );
      vertices.set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
      const triangles = new Uint32Array(
        new ArrayBuffer(5 * Uint32Array.BYTES_PER_ELEMENT),
        Uint32Array.BYTES_PER_ELEMENT,
        3,
      );
      triangles.set([0, 1, 2]);
      const { result } = await evaluate({
        module: {
          default: (pico: Pico) => ({ vertices, triangles, toVoxels: helloCube(pico).toVoxels }),
        },
      });
      const shape = result.handle.shapes[0]!;

      expect(shape.vertices.buffer).toBe(vertices.buffer);
      expect(shape.vertices.byteOffset).toBe(vertices.byteOffset);
      expect(shape.vertices.length).toBe(vertices.length);
      expect([...shape.vertices]).toEqual([...vertices]);
      expect(shape.triangles.buffer).toBe(triangles.buffer);
      expect(shape.triangles.byteOffset).toBe(triangles.byteOffset);
      expect(shape.triangles.length).toBe(triangles.length);
      expect([...shape.triangles]).toEqual([...triangles]);
    });

    it('should copy vertices that live in a shared buffer', async () => {
      const shared = new Float32Array(new SharedArrayBuffer(36));
      shared.set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
      const indices = new Uint32Array(new SharedArrayBuffer(12));
      indices.set([0, 1, 2]);
      const { result } = await evaluate({
        module: {
          default: (pico: Pico) => ({ vertices: shared, triangles: indices, toVoxels: helloCube(pico).toVoxels }),
        },
      });

      expect(result.handle.shapes[0]!.vertices.buffer).toBeInstanceOf(ArrayBuffer);
      expect(result.handle.shapes[0]!.triangles.buffer).toBeInstanceOf(ArrayBuffer);
      expect(result.handle.shapes[0]!.vertices.buffer).not.toBe(shared.buffer);
      expect(result.handle.shapes[0]!.triangles.buffer).not.toBe(indices.buffer);
    });
  });

  describe('issues', () => {
    it('should keep an out-of-memory code in the details and name the remedy', async () => {
      const picovoxelModule = await import('picovoxel');
      const issues = await buildIssues(
        evaluate({
          module: {
            default: () => {
              throw new picovoxelModule.PicoError('PICO_OUT_OF_MEMORY', 'Failed to allocate.');
            },
          },
        }).then(({ result }) => result),
      );

      expect(issues[0]).toMatchObject({
        code: 'RESOURCE_LIMIT',
        message: expect.stringContaining('increase voxelSize'),
        details: {
          producer: { kernelId: 'picovoxel' },
          picoCode: 'PICO_OUT_OF_MEMORY',
          lane: 'fast',
          artifact: 'serial',
        },
      });
    });

    // I2: the grid pager reports a park or restore that runs out of heap or far-store space as PICO_OUT_OF_MEMORY,
    // which takes the kernel's out-of-memory path: a resource-limit issue, and a recycled runtime.
    it("should take the out-of-memory path for the grid pager's out-of-memory error", async () => {
      const picovoxelModule = await import('picovoxel');
      const runtime = createRuntime({
        default: () => {
          throw new picovoxelModule.PicoError(
            'PICO_OUT_OF_MEMORY',
            'pager: parking a grid ran out of far-store space.',
          );
        },
      });
      const context = await initialize({ wasm: 'serial' }, runtime);
      const issues = await buildIssues(
        definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'exact' } },
          runtime,
          context,
        ),
      );

      expect(issues[0]).toMatchObject({
        code: 'RESOURCE_LIMIT',
        message: expect.stringContaining('pager: parking a grid ran out of far-store space.'),
        details: { picoCode: 'PICO_OUT_OF_MEMORY', lane: 'exact', artifact: 'serial' },
      });
      expect(runtime.logger.debug).toHaveBeenCalledWith('PicoVoxel recycled the serial runtime: the build trapped');
      await definition.onDispose!(context);
    });

    describe('SDF tape limit (T05)', () => {
      const tapeMaximum = 65_536;
      // 11 operations: three products, two sums and the square root.
      const radius: SdfExpression = ['sqrt', ['+', ['*', 'x', 'x'], ['*', 'y', 'y'], ['*', 'z', 'z']]];
      /**
       * A radius-2 sphere whose tape is exactly `operations` long: a 14-operation base (`radius - 2`), or 15 with an
       * `abs` that changes nothing, then two operations (a constant and an add) per `+ 0`.
       */
      const sphereTape = (operations: number): SdfExpression => {
        const [base, baseOperations]: [SdfExpression, number] =
          operations % 2 === 0 ? [['-', radius, 2], 14] : [['-', ['abs', radius], 2], 15];
        const zeros = (operations - baseOperations) / 2;
        expect(Number.isInteger(zeros)).toBe(true);
        return ['+', base, ...Array.from({ length: zeros }, () => 0)];
      };
      const tapeModel = (operations: number) => ({
        defaultParams: { voxelSize: 1 },
        default: (pico: Pico): Voxels =>
          pico.createVoxels({
            shape: 'implicit',
            sdf: sphereTape(operations),
            boundsMin: [-3, -3, -3],
            boundsMax: [3, 3, 3],
          }),
      });

      it.each([tapeMaximum - 1, tapeMaximum])(
        'should build a tape of %i instructions',
        async (operations) => {
          const { context, result } = await evaluate({ module: tapeModel(operations) });
          try {
            expect((result.issues ?? []).filter((issue) => issue.severity === 'error')).toEqual([]);
            expect(result.handle.shapes).toHaveLength(1);
          } finally {
            await definition.onDispose!(context);
          }
        },
        60_000,
      );

      it('should refuse one instruction past the maximum as a typed capacity limit', async () => {
        const issues = await buildIssues(evaluate({ module: tapeModel(tapeMaximum + 1) }).then(({ result }) => result));

        expect(issues[0]).toMatchObject({
          code: 'RESOURCE_LIMIT',
          details: {
            producer: { kernelId: 'picovoxel' },
            picoCode: 'PICO_INVALID_ARGUMENT',
            limit: 'picovoxel.tape.instructions',
            unit: '{instruction}',
            maximum: tapeMaximum,
            demand: { kind: 'unknown' },
            origin: 'default',
          },
        });
      }, 60_000);

      it('should keep any other invalid SDF expression a runtime issue without a limit', async () => {
        const issues = await buildIssues(
          evaluate({
            module: {
              default: (pico: Pico): Voxels =>
                pico.createVoxels({
                  shape: 'implicit',
                  sdf: ['tan', 'x'] as unknown as SdfExpression,
                  boundsMin: [-3, -3, -3],
                  boundsMax: [3, 3, 3],
                }),
            },
          }).then(({ result }) => result),
        );

        expect(issues[0]).toMatchObject({ code: 'RUNTIME', details: { picoCode: 'PICO_INVALID_ARGUMENT' } });
        expect(issues[0]!.details).not.toHaveProperty('limit');
      });
    });

    it('should refuse fast-lane data in an exact build with a typed issue and the Tau remedy', async () => {
      const issues = await buildIssues(
        evaluate({
          module: {
            default: (pico: Pico) =>
              pico.createVoxels({ shape: 'sphere', radius: 1 }).offset({ distance: 1, fastRenorm: true }),
          },
          lane: 'exact',
        }).then(({ result }) => result),
      );

      expect(issues[0]).toMatchObject({
        code: 'REPRESENTATION_UNSUPPORTED',
        message: expect.stringContaining("Regenerate the input with an exact export (lane: 'exact', the default)"),
        details: {
          picoCode: 'PICO_LANE_LOOSENED',
          refusal: 'PICOVOXEL_LANE_LOOSENED',
          picoMessage: expect.stringContaining('fastRenorm'),
          lane: 'exact',
        },
      });
    });

    it('should refuse a LANE=fast STL read by an exact build', async () => {
      const picovoxelModule = await import('picovoxel');
      const fastStl = picovoxelModule.meshToStlBytes(
        new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
        new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
        { acceptLane: 'fast' },
        'fast',
      );
      const issues = await buildIssues(
        evaluate({ module: { default: (pico: Pico) => pico.meshFromStl(fastStl) }, lane: 'exact' }).then(
          ({ result }) => result,
        ),
      );

      expect(issues[0]).toMatchObject({
        code: 'REPRESENTATION_UNSUPPORTED',
        details: { picoCode: 'PICO_LANE_LOOSENED', refusal: 'PICOVOXEL_LANE_LOOSENED' },
      });
    });

    it('should accept the same LANE=fast STL in a fast build', async () => {
      const picovoxelModule = await import('picovoxel');
      const fastStl = picovoxelModule.meshToStlBytes(
        new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
        new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
        { acceptLane: 'fast' },
        'fast',
      );
      const { result } = await evaluate({ module: { default: (pico: Pico) => pico.meshFromStl(fastStl) } });

      expect(result.handle.shapes[0]!.lane).toBe('fast');
    });

    it.each([
      ['an Error', new Error('user bug'), 'user bug'],
      ['a coded non-PicoVoxel Error', Object.assign(new Error('fs bug'), { code: 'ENOENT' }), 'fs bug'],
      ['a thrown string', 'plain failure', 'plain failure'],
    ])('should report %s as a runtime issue without a PicoVoxel code', async (_name, thrown, message) => {
      const issues = await buildIssues(
        evaluate({
          module: {
            default: () => {
              // oxlint-disable-next-line typescript/only-throw-error -- author code may throw a non-Error.
              throw thrown;
            },
          },
        }).then(({ result }) => result),
      );

      expect(issues[0]).toMatchObject({ code: 'RUNTIME', message });
      expect(issues[0]!.details).not.toHaveProperty('picoCode');
    });

    it.each([
      ['bundle', { bundleIssues: [buildFailure] }],
      ['execution', { executeIssues: [buildFailure] }],
    ])('should surface %s failures as build issues', async (_stage, overrides) => {
      const runtime = createRuntime({}, overrides);
      const context = await initialize({ wasm: 'serial' }, runtime);
      const issues = await buildIssues(
        definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
          runtime,
          context,
        ),
      );

      expect(issues[0]).toMatchObject({ message: 'syntax', code: 'BUNDLER_FAILED' });
    });
  });

  describe('memory', () => {
    it('should log memory through the runtime logger and warn above one GiB of native memory', async () => {
      sessions.memoryTotal = 2 ** 31;
      const { runtime } = await evaluate({ module: sphere() });

      expect(runtime.logger.debug).toHaveBeenCalledWith(
        expect.stringMatching(/^PicoVoxel session memory native=2147483648 heap=\d+ far=0 variant=serial$/),
      );
      expect(runtime.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('PicoVoxel held 2147483648 bytes of native memory on the serial artifact.'),
        { data: expect.objectContaining({ nativeBytes: 2 ** 31, artifact: 'serial' }) },
      );
    });

    it('should not warn for an ordinary render', async () => {
      const { runtime } = await evaluate({ module: sphere() });

      expect(runtime.logger.warn).not.toHaveBeenCalled();
    });

    // I6b: grids the pager parked live in its far store, not the heap, so the log reports both.
    it('should report the far store beside the heap', async () => {
      sessions.memoryTotal = 2 ** 31;
      sessions.farBytes = 3 * 2 ** 20;
      const { runtime } = await evaluate({ module: sphere() });

      expect(runtime.logger.debug).toHaveBeenCalledWith(
        expect.stringMatching(/^PicoVoxel session memory native=2147483648 heap=\d+ far=3145728 variant=serial$/),
      );
      expect(runtime.logger.warn).toHaveBeenCalledWith(expect.any(String), {
        data: expect.objectContaining({ farBytes: 3 * 2 ** 20 }),
      });
    });

    it("should run PicoVoxel's grid pager at its default budget, with nothing parked on an ordinary model", async () => {
      let footprint: Pico['footprint'] | undefined;
      await evaluate({
        module: {
          default: (pico: Pico): Voxels => {
            const shape = pico.createVoxels({ shape: 'sphere', radius: 3 });
            ({ footprint } = pico);
            return shape;
          },
        },
      });

      expect(sessions.runtimes.at(-1)!.options).not.toHaveProperty('pager');
      expect(footprint!.pager).toMatchObject({ budgetBytes: 2 ** 31, store: 'ram', parks: 0 });
      expect(footprint!.farBytes).toBe(0);
    });

    it('should read the heap alone from a session author code disposed', async () => {
      sessions.footprintThrows = true;
      const { runtime } = await evaluate({ module: sphere() });

      expect(runtime.logger.debug).toHaveBeenCalledWith(
        expect.stringMatching(/^PicoVoxel session memory native=\d+ heap=\d+ far=0 variant=serial$/),
      );
    });
  });

  describe('runtime lifetime', () => {
    const renderTwice = async (module: MainModule, options: PicovoxelOptionsInput = {}) => {
      const runtime = createRuntime(module);
      const context = await initialize({ wasm: 'serial', ...options }, runtime);
      const render = async () =>
        definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'exact' } },
          runtime,
          context,
        );
      return { runtime, context, render };
    };

    it('should compile and instantiate the WebAssembly module once for two renders (DP9)', async () => {
      const instantiate = vi.spyOn(WebAssembly, 'instantiate');
      const instantiateStreaming = vi.spyOn(WebAssembly, 'instantiateStreaming');
      try {
        const { context, render } = await renderTwice(sphere());
        await render();
        await render();

        expect(instantiate.mock.calls.length + instantiateStreaming.mock.calls.length).toBe(1);
        expect(sessions.runtimes).toHaveLength(1);
        // The second render runs on the first one's resident session (BP-4).
        expect(sessions.created).toHaveLength(1);
        await definition.onDispose!(context);
      } finally {
        instantiate.mockRestore();
        instantiateStreaming.mockRestore();
      }
    });

    it('should hand a recycled runtime the module it already compiled (D20, D31)', async () => {
      const { context, render } = await renderTwice(sphere());
      sessions.heapBytes = 2 ** 31;
      await render();
      sessions.heapBytes = undefined;
      await render();

      const [first, second] = sessions.runtimes;
      expect(second).toBeDefined();
      expect(first!.options.wasmModule).toBeInstanceOf(WebAssembly.Module);
      expect(second!.options.wasmModule).toBe(first!.options.wasmModule);
      await definition.onDispose!(context);
    });

    it('should load each artifact from its explicit asset URL, and the pthread glue by filesystem path (D20)', async () => {
      const runtime = createRuntime(sphere());
      const context = await initialize({ wasm: 'multi' }, runtime);
      const render = async (lane: 'exact' | 'fast') =>
        definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane } },
          runtime,
          context,
        );
      await render('exact');
      await render('fast');

      const [serial, multi] = sessions.runtimes.map(({ options }) => options.wasm as Record<string, unknown>);
      const locate = (overrides: Record<string, unknown> | undefined, path: string): unknown =>
        (overrides!['locateFile'] as (path: string, directory: string) => string)(path, '/glue/');
      expect(locate(serial, 'pico.wasm')).toBe(import.meta.resolve('picovoxel/wasm'));
      expect(locate(serial, 'pico.worker.js')).toBe('/glue/pico.worker.js');
      expect(serial).not.toHaveProperty('mainScriptUrlOrBlob');
      expect(locate(multi, 'pico-multi.wasm')).toBe(import.meta.resolve('picovoxel/multi/wasm'));
      expect(multi!['mainScriptUrlOrBlob']).toBe(fileURLToPath(import.meta.resolve('picovoxel/multi/worker')));
      await definition.onDispose!(context);
    }, 60_000);

    it('should instantiate a module the host compiled instead of compiling its own', async () => {
      const wasmUrl = import.meta.resolve('picovoxel/wasm');
      const hostModule = await WebAssembly.compile(readFileSync(fileURLToPath(wasmUrl)));
      const { runtime, context, render } = await renderTwice(sphere());
      const getCompiledWasmModule = vi.fn((url: string) => (url === wasmUrl ? hostModule : undefined));
      Object.assign(runtime, { getCompiledWasmModule });
      await render();

      expect(getCompiledWasmModule).toHaveBeenCalledWith(wasmUrl);
      expect(sessions.runtimes[0]!.options.wasmModule).toBe(hostModule);
      await definition.onDispose!(context);
    });

    it.each([
      ['an error', new Error('fetch refused')],
      ['a thrown value', 'fetch refused'],
    ])(
      'should report an artifact that cannot be loaded (%s) as a PicoVoxel initialization failure',
      async (_name, thrown) => {
        const { runtime, context, render } = await renderTwice(sphere());
        Object.assign(runtime, {
          getCompiledWasmModule: () => {
            // oxlint-disable-next-line typescript/only-throw-error -- a host may reject with a non-Error value.
            throw thrown;
          },
        });
        const issues = await buildIssues(render());

        expect(issues[0]).toMatchObject({
          message: "PicoVoxel's serial build could not be loaded: fetch refused",
          details: { picoCode: 'PICO_WASM_INIT_FAILED', artifact: 'serial' },
        });
        expect(context.runtimes.size).toBe(0);
      },
    );

    it('should recycle a runtime whose heap passed the threshold and start a fresh one next render', async () => {
      const { runtime, context, render } = await renderTwice(sphere());
      sessions.heapBytes = 2 ** 31;
      await render();
      const [first] = sessions.runtimes;

      expect(context.runtimes.size).toBe(0);
      expect(runtime.logger.debug).toHaveBeenCalledWith(
        'PicoVoxel recycled the serial runtime: its heap reached 2147483648 bytes',
      );
      await expect(first!.runtime.createPico()).rejects.toMatchObject({ code: 'PICO_DISPOSED' });

      sessions.heapBytes = undefined;
      await render();
      expect(sessions.runtimes).toHaveLength(2);
      expect(context.runtimes.size).toBe(1);
      await definition.onDispose!(context);
    });

    it.each([
      ['a WebAssembly trap', () => new WebAssembly.RuntimeError('unreachable')],
      ['an error caused by a trap', () => new Error('failed', { cause: new WebAssembly.RuntimeError('unreachable') })],
    ])('should recycle the runtime after %s and build cleanly on the next render', async (_name, trap) => {
      let trapped = false;
      const { runtime, context, render } = await renderTwice({
        default: (pico: Pico) => {
          if (!trapped) {
            trapped = true;
            throw trap();
          }
          return pico.createVoxels({ shape: 'sphere', radius: 2 });
        },
      });

      const issues = await buildIssues(render());
      expect(issues[0]!.code).toBe('RUNTIME');
      expect(runtime.logger.debug).toHaveBeenCalledWith('PicoVoxel recycled the serial runtime: the build trapped');

      const next = await render();
      expect(next.handle.shapes).toHaveLength(1);
      expect(sessions.runtimes).toHaveLength(2);
      await definition.onDispose!(context);
    });

    it('should recycle the runtime when a session cannot be disposed', async () => {
      // Only a session the operation tier does not hold is disposed with its build.
      const { runtime, context, render } = await renderTwice(sphere(), { computeReuse: false });
      sessions.disposeThrows = true;
      const result = await render();

      expect(result.handle.shapes).toHaveLength(1);
      expect(runtime.logger.debug).toHaveBeenCalledWith(
        'PicoVoxel recycled the serial runtime: a session could not be disposed',
      );
      expect(context.runtimes.size).toBe(0);
    });

    it('should drop a recycled runtime even when its teardown throws', async () => {
      const { runtime, context, render } = await renderTwice(sphere());
      sessions.heapBytes = 2 ** 31;
      sessions.runtimeDisposeThrows = true;
      await render();

      expect(runtime.logger.debug).toHaveBeenCalledWith('PicoVoxel runtime teardown failed: Error: teardown failed');
      expect(context.runtimes.size).toBe(0);
    });

    it('should not keep a runtime that failed to start', async () => {
      const { context, render } = await renderTwice(sphere());
      sessions.failStart = 'serial';
      const issues = await buildIssues(render());

      expect(issues[0]).toMatchObject({ details: { picoCode: 'PICO_WASM_INIT_FAILED', artifact: 'serial' } });
      expect(context.runtimes.size).toBe(0);

      sessions.failStart = undefined;
      const recovered = await render();
      expect(recovered.handle.shapes).toHaveLength(1);
      await definition.onDispose!(context);
    });

    it('should have nothing to recycle when a runtime runs out of memory while starting', async () => {
      const { runtime, render } = await renderTwice(sphere());
      sessions.failStart = 'serial';
      sessions.failStartCode = 'PICO_OUT_OF_MEMORY';
      const issues = await buildIssues(render());

      expect(issues[0]).toMatchObject({ code: 'RESOURCE_LIMIT', details: { picoCode: 'PICO_OUT_OF_MEMORY' } });
      expect(runtime.logger.debug).not.toHaveBeenCalledWith(expect.stringContaining('recycled'));
    });

    it('should release leftover author resources on onDispose and keep going when a teardown throws', async () => {
      const { context, render } = await renderTwice(sphere());
      await render();
      const leftover = { dispose: vi.fn() };
      const broken = {
        dispose: vi.fn(() => {
          throw new Error('teardown failed');
        }),
      };
      context.authorResources.add(broken).add(leftover);
      sessions.runtimeDisposeThrows = true;

      await definition.onDispose!(context);

      expect(broken.dispose).toHaveBeenCalledOnce();
      expect(leftover.dispose).toHaveBeenCalledOnce();
      expect(context.authorResources.size).toBe(0);
      await expect(sessions.runtimes[0]!.runtime.createPico()).rejects.toMatchObject({ code: 'PICO_DISPOSED' });
    });

    it('should dispose every runtime on onDispose and skip one that never started', async () => {
      const runtime = createRuntime(sphere());
      const context = await initialize({ wasm: 'multi' }, runtime);
      await definition.evaluate(
        { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'exact' } },
        runtime,
        context,
      );
      const failed = Promise.reject(new Error('never started'));
      // Observed here so the rejection is handled; onDispose must still skip it.
      await expect(failed).rejects.toThrow('never started');
      context.runtimes.set('multi', failed);

      await definition.onDispose!(context);

      expect(context.runtimes.size).toBe(0);
      await expect(sessions.runtimes[0]!.runtime.createPico()).rejects.toMatchObject({ code: 'PICO_DISPOSED' });
    });
  });

  describe('serial retry (D21)', () => {
    const outOfMemoryOnMulti = async (always = false) => {
      const picovoxelModule = await import('picovoxel');
      return {
        default: (pico: Pico) => {
          if (always || pico.module.PThread) {
            throw new picovoxelModule.PicoError(
              'PICO_OUT_OF_MEMORY',
              'Voxels_hCreateSphere aborted inside WebAssembly.',
            );
          }
          return pico.createVoxels({ shape: 'sphere', radius: 2 });
        },
      };
    };

    it('should rebuild a fast multi render that ran out of memory on the serial build, with a visible warning', async () => {
      const { runtime, context, result } = await evaluate({ module: await outOfMemoryOnMulti(), wasm: 'multi' });

      expect(sessions.created.map(({ artifact, options }) => [artifact, options.lane])).toEqual([
        ['multi', 'fast'],
        ['serial', 'fast'],
      ]);
      expect(result.handle.shapes).toHaveLength(1);
      expect(result.issues).toEqual([
        expect.objectContaining({
          code: 'RESOURCE_LIMIT',
          severity: 'warning',
          message: expect.stringContaining(
            'ran out of WebAssembly memory, so this render was rebuilt on the single-threaded build. Increase voxelSize',
          ),
          details: expect.objectContaining({ picoCode: 'PICO_OUT_OF_MEMORY', retry: 'PICOVOXEL_SERIAL_RETRY' }),
        }),
      ]);
      expect(runtime.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('rebuilt on the single-threaded build'),
        {
          data: { picoCode: 'PICO_OUT_OF_MEMORY' },
        },
      );
      // The trap recycled the multi runtime, and the retry released the serial one (D-RT-18).
      expect(context.runtimes.size).toBe(0);
      await definition.onDispose!(context);
    }, 60_000);

    it('should count only the calls of the serial retry when a superseded retry stops', async () => {
      const picovoxelModule = await import('picovoxel');
      const runtime = createRuntime({
        default: (pico: Pico): Voxels => {
          const sphere = pico.createVoxels({ shape: 'sphere', radius: 4 });
          if (pico.module.PThread) {
            throw new picovoxelModule.PicoError('PICO_OUT_OF_MEMORY', 'Voxels_hOffset aborted inside WebAssembly.');
          }
          return sphere.subtract(pico.createVoxels({ shape: 'sphere', radius: 1 }));
        },
      });
      const context = await initialize({ wasm: 'multi' }, runtime);
      // Check 1 is the multi attempt's call; checks 2 and 3 are the retry's, and check 3 aborts.
      abort.after = 2;

      const aborted = await definition
        .evaluate({ entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } }, runtime, context)
        .catch((error: unknown) => error);

      expect(aborted).toMatchObject({ name: 'RenderAbortedError' });
      expect(runtime.logger.debug).toHaveBeenCalledWith('PicoVoxel stopped a superseded build after 1 PicoVoxel calls');
      await definition.onDispose!(context);
    }, 60_000);

    it('should rebuild on the serial build when the multi build cannot start', async () => {
      sessions.failStart = 'multi';
      const { context, result } = await evaluate({ module: sphere(), wasm: 'multi' });

      expect(sessions.created.map(({ artifact }) => artifact)).toEqual(['serial']);
      expect(result.issues).toEqual([
        expect.objectContaining({
          code: 'KERNEL_CAPABILITY_MISSING',
          severity: 'warning',
          message: expect.stringContaining('could not start'),
          details: expect.objectContaining({ picoCode: 'PICO_WASM_INIT_FAILED' }),
        }),
      ]);
      await definition.onDispose!(context);
    });

    it('should rebuild on the serial build when the multi artifact cannot even be loaded', async () => {
      const runtime = createRuntime(sphere());
      const multiUrl = import.meta.resolve('picovoxel/multi/wasm');
      Object.assign(runtime, {
        getCompiledWasmModule: (url: string) => {
          if (url === multiUrl) {
            throw new Error('fetch refused');
          }
          return undefined;
        },
      });
      const context = await initialize({ wasm: 'multi' }, runtime);
      const result = await definition.evaluate(
        { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
        runtime,
        context,
      );

      expect(sessions.created.map(({ artifact }) => artifact)).toEqual(['serial']);
      expect(result.issues).toEqual([
        expect.objectContaining({ details: expect.objectContaining({ picoCode: 'PICO_WASM_INIT_FAILED' }) }),
      ]);
      await definition.onDispose!(context);
    });

    it('should report both the serial failure and the warning when the rebuild fails too', async () => {
      const issues = await buildIssues(evaluate({ module: await outOfMemoryOnMulti(true), wasm: 'multi' }));

      expect(issues).toEqual([
        expect.objectContaining({ severity: 'error', details: expect.objectContaining({ artifact: 'serial' }) }),
        expect.objectContaining({
          severity: 'warning',
          details: expect.objectContaining({ retry: 'PICOVOXEL_SERIAL_RETRY' }),
        }),
      ]);
    }, 60_000);

    it.each([
      ['an author error on the multi build', 'multi', () => new Error('author bug')],
      ['a serial out-of-memory', 'serial', undefined],
    ] as const)(
      'should not retry %s',
      async (_name, wasm, thrown) => {
        const picovoxelModule = await import('picovoxel');
        const error = thrown?.() ?? new picovoxelModule.PicoError('PICO_OUT_OF_MEMORY', 'aborted');
        const issues = await buildIssues(
          evaluate({
            module: {
              default: () => {
                throw error;
              },
            },
            wasm,
          }),
        );

        expect(issues).toHaveLength(1);
        expect(sessions.created.map(({ artifact }) => artifact)).toEqual([wasm]);
      },
      60_000,
    );
  });

  describe('cooperative cancellation (D21)', () => {
    /**
     * A model whose build aborts after its first call, so the build's interrupt epoch is cancelled and the offset after
     * it stops natively (BP-8). `checks` lets the offset's own pre-call check pass.
     */
    const abortedBeforeOffset = (controller: AbortController, checks: number) => ({
      default: (pico: Pico): Voxels => {
        const sphere = pico.createVoxels({ shape: 'sphere', radius: 4 });
        controller.abort();
        abort.after = abort.checks + checks;
        return sphere.offset({ distance: 1 });
      },
    });

    it('should report a call its interrupt epoch stopped as superseded and reuse what the build finished', async () => {
      const controller = new AbortController();
      const runtime = Object.assign(createRuntime(abortedBeforeOffset(controller, 1)), { signal: controller.signal });
      const context = await initialize({ wasm: 'serial' }, runtime);
      const render = async (signal: AbortSignal) =>
        definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
          Object.assign(runtime, { signal }),
          context,
        );

      const aborted = await render(controller.signal).catch((error: unknown) => error);
      expect(aborted).toMatchObject({ name: 'RenderAbortedError' });
      expect(runtime.logger.debug).toHaveBeenCalledWith('PicoVoxel stopped a superseded build after 2 PicoVoxel calls');
      expectReleased(context, sessions.created[0]!.pico);

      // The next build opens its own epoch: the sphere the stopped build finished is reused, the offset runs.
      abort.after = Infinity;
      runtime.execute.mockResolvedValue({ success: true, value: abortedBeforeOffset(new AbortController(), Infinity) });
      const result = await render(new AbortController().signal);
      expect(result.handle.shapes).toHaveLength(1);
      expect(result.build?.operations).toEqual({ reused: 1, computed: 1 });
      await definition.onDispose!(context);
    });

    it('should fail a build whose call was interrupted while the framework names no superseding render', async () => {
      const controller = new AbortController();
      const runtime = Object.assign(createRuntime(abortedBeforeOffset(controller, Infinity)), {
        signal: controller.signal,
      });
      const context = await initialize({ wasm: 'serial' }, runtime);
      const issues = await buildIssues(
        definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
          runtime,
          context,
        ),
      );
      expect(issues).toEqual([expect.objectContaining({ message: expect.stringContaining('was interrupted') })]);
      await definition.onDispose!(context);
    });

    const sphereMinusBeam = {
      default: (pico: Pico): Voxels => {
        const sphere = pico.createVoxels({ shape: 'sphere', radius: 4 });
        const beam = pico.createVoxels({ shape: 'beam', start: [-5, 0, 0], end: [5, 0, 0], radius: 1 });
        // `equals` returns a primitive; `subtract` takes an operand that must keep its identity.
        expect(sphere.equals(beam)).toBe(false);
        return sphere.subtract(beam);
      },
    };

    it('should check for cancellation before every PicoVoxel call and keep operand identity', async () => {
      const { result } = await evaluate({ module: sphereMinusBeam });

      expect(result.handle.shapes).toHaveLength(1);
      // Two createVoxels calls, equals, subtract, then the kernel's toMesh and its active-voxel count.
      expect(abort.checks).toBe(6);
    });

    it('should stop a superseded build at its next call, free the session, and build cleanly next time', async () => {
      const runtime = createRuntime(sphereMinusBeam);
      const context = await initialize({ wasm: 'serial' }, runtime);
      const render = async () =>
        definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
          runtime,
          context,
        );
      abort.after = 1;

      const aborted = await render().catch((error: unknown) => error);

      expect(aborted).toMatchObject({ name: 'RenderAbortedError' });
      expect(abort.checks).toBe(2);
      // The evidence DP15 reads: where the cooperative check caught the build.
      expect(runtime.logger.debug).toHaveBeenCalledWith('PicoVoxel stopped a superseded build after 1 PicoVoxel calls');
      expectReleased(context, sessions.created[0]!.pico);

      abort.after = Infinity;
      const next = await render();
      expect(next.handle.shapes).toHaveLength(1);
      expect(sessions.runtimes).toHaveLength(1);
      await definition.onDispose!(context);
    });
  });

  describe('author sessions (D21)', () => {
    const authorExports = () => registered.get('picovoxel') as typeof PicovoxelModule;

    it('should track, check and dispose sessions author code creates through the picovoxel builtin', async () => {
      const runtime = createRuntime({});
      const context = await initialize({ wasm: 'serial' }, runtime);
      const { createPico } = authorExports();
      let own: Pico | undefined;
      runtime.execute.mockResolvedValue({
        success: true,
        value: {
          default: async () => {
            own = await createPico({ voxelSize: 1 });
            return own.createVoxels({ shape: 'sphere', radius: 2 });
          },
        },
      });

      const result = await definition.evaluate(
        { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
        runtime,
        context,
      );

      expect(result.handle.shapes).toHaveLength(1);
      expect(sessions.author[0]!.options).toEqual({ memoryWarningBytes: 0, voxelSize: 1 });
      // One createVoxels call, then the kernel's toMesh and its active-voxel count.
      expect(abort.checks).toBe(3);
      expect(() => own!.allocated).toThrow(expect.objectContaining({ code: 'PICO_DISPOSED' }));
      expect(context.authorResources.size).toBe(0);
    });

    it('should track author runtimes and check the sessions they open', async () => {
      const runtime = createRuntime({});
      const context = await initialize({ wasm: 'serial' }, runtime);
      const { createPicoRuntime } = authorExports();
      let ownRuntime: PicoRuntime | undefined;
      runtime.execute.mockResolvedValue({
        success: true,
        value: {
          default: async () => {
            ownRuntime = await createPicoRuntime();
            const own = await ownRuntime.createPico({ voxelSize: 1 });
            return own.createVoxels({ shape: 'sphere', radius: 2 });
          },
        },
      });

      await definition.evaluate(
        { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
        runtime,
        context,
      );

      // One createVoxels call, then the kernel's toMesh and its active-voxel count.
      expect(abort.checks).toBe(3);
      await expect(ownRuntime!.createPico()).rejects.toMatchObject({ code: 'PICO_DISPOSED' });
    });
  });

  describe('leak oracle (DP12)', () => {
    it.each([
      ['success', sphere()],
      [
        'an author throw',
        {
          default: () => {
            throw new Error('author bug');
          },
        },
      ],
      ['an invalid result', { default: () => 42 }],
      [
        'an out-of-memory failure',
        {
          default: (pico: Pico) => {
            pico.createVoxels({ shape: 'sphere', radius: 2 });
            throw new WebAssembly.RuntimeError('unreachable');
          },
        },
      ],
    ])('should free every native object after %s', async (_name, module) => {
      const runtime = createRuntime(module);
      const context = await initialize({ wasm: 'serial' }, runtime);
      await definition
        .evaluate({ entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } }, runtime, context)
        .catch(() => undefined);

      // Nothing but the tier's entries survives the build; a session the tier does not hold went with it.
      expectReleased(context, sessions.created[0]!.pico);
      // A fresh session on the same runtime starts from zero native objects.
      const serialRuntime = await loadRuntimeFor(context);
      const fresh = await serialRuntime.createPico();
      expect(Object.values(fresh.allocated).every((count) => count === 0)).toBe(true);
      fresh.dispose();
      await definition.onDispose!(context);
    });
  });

  describe('describe', () => {
    const describe = async (module: MainModule | (() => never), overrides = {}) => {
      const runtime = createRuntime(module, overrides);
      const context = await initialize({ wasm: 'serial' }, runtime);
      return definition.describe({ entryPath: 'main.ts' }, runtime, context);
    };

    it('should declare voxelSize as a positive length in millimetres', async () => {
      const result = await describe({ defaultParams: { voxelSize: 1, radius: 4 }, default: () => [] });

      expect(result.success).toBe(true);
      const declaration = result.success ? result.data.parameters : undefined;
      expect(declaration?.defaults).toEqual({ voxelSize: 1, radius: 4 });
      expect(declaration?.bindings?.['/voxelSize']).toEqual({
        quantityKind: 'http://qudt.org/vocab/quantitykind/Length',
      });
      expect(declaration?.schema).toMatchObject({
        properties: { voxelSize: { ucumUnit: 'mm', exclusiveMinimum: 0 } },
      });
    });

    it('should leave parameters without a voxel size unannotated', async () => {
      const result = await describe({ defaultParams: { radius: 4 }, default: () => [] });

      expect(result.success).toBe(true);
      expect(JSON.stringify(result)).not.toContain('ucumUnit');
    });

    it('should report bundle, execution and thrown failures', async () => {
      const failure: KernelIssue = { message: 'syntax', code: 'BUNDLER_FAILED', severity: 'error' };
      const bundle = await describe({}, { bundleIssues: [failure] });
      const execute = await describe({}, { executeIssues: [failure] });
      const thrown = await describe(() => {
        throw new Error('boom');
      });
      const thrownString = await describe(() => {
        // oxlint-disable-next-line no-throw-literal, typescript/only-throw-error -- a thrown non-Error.
        throw 'boom';
      });

      expect([bundle, execute].map((result) => !result.success && result.issues[0]!.message)).toEqual([
        'syntax',
        'syntax',
      ]);
      expect(!thrown.success && thrown.issues[0]!.message).toBe('boom');
      expect(!thrownString.success && thrownString.issues[0]!.message).toBe('Failed to extract PicoVoxel parameters.');
    });
  });

  describe('export', () => {
    const exportFrom = async (
      module: MainModule,
      input: { exportId: 'glb' | 'gltf' | 'stl'; options?: Record<string, unknown>; lane?: 'fast' | 'exact' },
    ) => {
      const { runtime, context, result } = await evaluate({ module, lane: input.lane ?? 'exact' });
      const options = { ...definition.exports[input.exportId].optionsSchema.parse(input.options ?? {}) };
      return definition.export!(
        { exportId: input.exportId, options, handle: result.handle } as ExportInput,
        runtime,
        context,
      );
    };

    it('should export an unstamped STL per shape from an exact handle', async () => {
      const result = await exportFrom({ default: helloCube }, { exportId: 'stl' });

      expect(result.files).toHaveLength(1);
      const [file] = result.files;
      expect(file.name).toBe('Shape 1.stl');
      expect(stlHeader(file.bytes)).toBe('PicoGK UNITS=mm');
      expect(file.bytes.byteLength).toBe(84 + 12 * 50);
      expect(new DataView(file.bytes.buffer).getUint32(80, true)).toBe(12);
    });

    it('should make safe unique STL filenames without changing labels or STL geometry', async () => {
      const names = [
        '../Housing',
        'A/B',
        String.raw`a\b`,
        'A_B 2',
        'CON.txt',
        'lpt²',
        'aux',
        '... ',
        'NUL',
        '蓋 🧩',
        'é',
        'e\u0301',
        'x'.repeat(121),
        'x'.repeat(120),
        '🧩'.repeat(31),
        'control\u0000<>:"|?*',
        'NUL .txt',
        'CONIN$',
        'conout$.log',
      ];
      const result = await exportFrom(
        {
          default: (pico: Pico) => {
            const shape = helloCube(pico);
            return names.map((name) => ({ shape, name }));
          },
        },
        { exportId: 'stl' },
      );
      expect(result.files.map((file) => file.name)).toEqual([
        '.._Housing.stl',
        'A_B.stl',
        'a_b 2.stl',
        'A_B 2 2.stl',
        '_CON.txt.stl',
        '_lpt².stl',
        '_aux.stl',
        'Shape 8.stl',
        '_NUL.stl',
        '蓋 🧩.stl',
        'é.stl',
        'e\u0301 2.stl',
        `${'x'.repeat(120)}.stl`,
        `${'x'.repeat(120)} 2.stl`,
        `${'🧩'.repeat(30)}.stl`,
        'control________.stl',
        '_NUL .txt.stl',
        '_CONIN$.stl',
        '_conout$.log.stl',
      ]);
      const raw = await exportFrom({ default: helloCube }, { exportId: 'stl' });
      for (const file of result.files) {
        expect(file.bytes).toEqual(raw.files[0].bytes);
      }
    });

    it('should honour STL units, scale and offset', async () => {
      const result = await exportFrom(
        { default: helloCube },
        { exportId: 'stl', options: { unit: 'cm', scale: 2, offset: [1, 0, 0] } },
      );
      const { bytes } = result.files[0];

      expect(stlHeader(bytes)).toBe('PicoGK UNITS=cm');
      // First triangle, first corner: vertex 0 = (0,0,0) → ((0+1)·2)/10 cm.
      expect(new DataView(bytes.buffer).getFloat32(84 + 12, true)).toBeCloseTo(0.2, 6);
    });

    it('should stamp an explicit fast STL export and any fast-provenance handle', async () => {
      const explicit = await exportFrom({ default: helloCube }, { exportId: 'stl', options: { lane: 'fast' } });
      const provenance = await exportFrom(offsetSphere, { exportId: 'stl', lane: 'fast' });

      expect(stlHeader(explicit.files[0].bytes)).toBe('PicoGK UNITS=mm LANE=fast');
      expect(stlHeader(provenance.files[0].bytes)).toBe('PicoGK UNITS=mm LANE=fast');
    });

    it('should refuse a fast GLB export with a typed issue', async () => {
      const explicit = exportFrom({ default: helloCube }, { exportId: 'glb', options: { lane: 'fast' } });
      const provenance = exportFrom(offsetSphere, { exportId: 'glb', lane: 'fast' });

      await Promise.all(
        [explicit, provenance].map(async (result) =>
          expect(result).rejects.toMatchObject({
            issues: [{ code: 'REPRESENTATION_UNSUPPORTED', details: { refusal: 'PICOVOXEL_LANE_EXPORT' } }],
          }),
        ),
      );
    });

    it('should export an exact GLB in the requested convention', async () => {
      const result = await exportFrom(
        { default: helloCube },
        { exportId: 'glb', options: { coordinateSystem: 'z-up', unit: { length: 'millimeter' } } },
      );
      const document = await glbToDocument(result.files[0].bytes);

      expect(result.files[0].name).toBe('model.glb');
      expect(document.getRoot().listAccessors()[0]!.getMax([0, 0, 0])).toEqual([1, 1, 1]);
    });

    it('should export an empty GLB and refuse an empty STL', async () => {
      const glb = await exportFrom({ default: () => [] }, { exportId: 'glb' });
      const stl = exportFrom({ default: () => [] }, { exportId: 'stl' });

      expect(glb.files).toHaveLength(1);
      await expect(stl).rejects.toMatchObject({
        issues: [{ code: 'RENDER_ARTIFACT_MISSING', message: expect.stringContaining('no shapes to export') }],
      });
    });

    it('should refuse an undeclared format', async () => {
      const { runtime, context, result } = await evaluate({ module: { default: () => [] } });
      const refused = definition.export!(
        { exportId: 'step', options: {}, handle: result.handle } as unknown as ExportInput,
        runtime,
        context,
      );

      await expect(refused).rejects.toMatchObject({ issues: [{ code: 'KERNEL_CAPABILITY_MISSING' }] });
    });
  });

  describe('cost reporting', () => {
    /** Every span the kernel started with this name: its start and end attributes merged, and how often it ended. */
    const spansNamed = (runtime: ReturnType<typeof createRuntime>, name: string): Array<Record<string, unknown>> => {
      const started = runtime.tracer.startSpan.mock.calls as Array<[string, Record<string, unknown>?]>;
      const handles = runtime.tracer.startSpan.mock.results as Array<{
        value: { end: { mock: { calls: Array<[Record<string, unknown>?]> } } };
      }>;
      return started.flatMap(([spanName, attributes], index) => {
        if (spanName !== name) {
          return [];
        }
        const ends = handles[index]!.value.end.mock.calls;
        return [{ ...attributes, ...ends[0]?.[0], ends: ends.length }];
      });
    };

    const latticeModel = {
      default: (pico: Pico): Voxels[] => {
        const lattice = pico.createLattice();
        lattice.addBeam({ start: [0, 0, 0], end: [4, 0, 0], radius: 1 });
        lattice.addBeam({ start: [0, 0, 0], end: [0, 4, 0], radius: 1 });
        return [
          pico.createVoxels({ shape: 'sphere', radius: 3 }).union(lattice.toVoxels()),
          helloCube(pico).toVoxels(),
        ];
      },
    };

    it('should report every PicoVoxel call a build made by facade method and phase, identically on a repeat build', async () => {
      const first = await evaluate({ module: latticeModel, parameters: { voxelSize: 1 } });
      const second = await evaluate({ module: latticeModel, parameters: { voxelSize: 1 } });

      const expected = {
        stage: 'voxels',
        lane: 'fast',
        artifact: 'serial',
        outcome: 'delivered',
        parts: 2,
        'main.calls': 8,
        'kernel.calls': 4,
        'main.Pico.createLattice.calls': 1,
        'main.Lattice.addBeam.calls': 2,
        'main.Pico.createVoxels.calls': 1,
        'main.Lattice.toVoxels.calls': 1,
        'main.Voxels.union.calls': 1,
        'main.Pico.createMesh.calls': 1,
        'main.Mesh.toVoxels.calls': 1,
        'kernel.Voxels.streamMesh.calls': 2,
        'kernel.Voxels.gridHash.calls': 2,
        // Each client's tier starts empty: the four voxel-producing calls miss and stay resident.
        'tier.hits': 0,
        'tier.misses': 4,
        'tier.missesSeenBefore': 0,
        'tier.opaque': 0,
        // A fast build serves nothing: sharing runs from fast sessions to exact builds.
        'tier.served': 0,
        'tier.declined': 0,
        'tier.copied': 0,
        'tier.copiedBytes': 0,
        'tier.refusedTainted': 0,
        'tier.entries': 4,
        'tier.residentBytes': 5_084_480,
        'tier.evictions': 0,
        ends: 1,
      };
      expect(spansNamed(first.runtime, 'picovoxel.run-main')).toEqual([expected]);
      expect(spansNamed(second.runtime, 'picovoxel.run-main')).toEqual([expected]);
      // The model's calls are the build's operations; with nothing resident yet, every one was computed.
      expect(first.result.build).toEqual({ operations: { reused: 0, computed: 8 } });
      expect(second.result.build).toEqual({ operations: { reused: 0, computed: 8 } });
      await definition.onDispose!(first.context);
      await definition.onDispose!(second.context);
    });

    it('should answer a repeat build in one worker from the resident session and report what it reused', async () => {
      const runtime = createRuntime(latticeModel);
      const context = await initialize({ wasm: 'serial' }, runtime);
      const render = async () =>
        definition.evaluate(
          { entryPath: 'main.ts', parameters: { voxelSize: 1 }, options: { ...uniformMesh, lane: 'fast' } },
          runtime,
          context,
        );
      const first = await render();
      const second = await render();
      const [, repeat] = spansNamed(runtime, 'picovoxel.run-main');

      expect(first.build).toEqual({ operations: { reused: 0, computed: 8 } });
      // The four voxel-producing calls hit; the lattice and mesh builders ran again to name their operands.
      expect(second.build).toEqual({ operations: { reused: 4, computed: 4 } });
      expect(repeat).toMatchObject({ 'main.calls': 8, 'tier.hits': 4, 'tier.misses': 0, 'tier.entries': 4 });
      expect(sessions.created).toHaveLength(1);
      expectReleased(context, sessions.created[0]!.pico);
      await definition.onDispose!(context);
      expect(() => sessions.created[0]!.pico.allocated).toThrow(expect.objectContaining({ code: 'PICO_DISPOSED' }));
    });

    it('should answer a voxel-size edit with a full miss on a session of its own (gate Q13)', async () => {
      const runtime = createRuntime(latticeModel);
      const context = await initialize({ wasm: 'serial' }, runtime);
      const render = async (voxelSize: number) =>
        definition.evaluate(
          { entryPath: 'main.ts', parameters: { voxelSize }, options: { ...uniformMesh, lane: 'fast' } },
          runtime,
          context,
        );
      await render(1);
      const edited = await render(0.5);
      const [, resized] = spansNamed(runtime, 'picovoxel.run-main');

      // A session's grids are at one voxel size: none answers another, so every operation runs again.
      expect(edited.build).toEqual({ operations: { reused: 0, computed: 8 } });
      expect(resized).toMatchObject({ 'tier.hits': 0, 'tier.misses': 4, 'tier.missesSeenBefore': 0 });
      expect(context.tier!.sessions().map(({ key }) => key)).toEqual(['serial|fast|1', 'serial|fast|0.5']);
      await definition.onDispose!(context);
    });

    it('should open no resident session and key nothing when the host turns compute reuse off', async () => {
      const runtime = createRuntime(latticeModel);
      const context = await initialize({ wasm: 'serial', computeReuse: false }, runtime);
      const render = async () =>
        definition.evaluate(
          { entryPath: 'main.ts', parameters: { voxelSize: 1 }, options: { ...uniformMesh, lane: 'fast' } },
          runtime,
          context,
        );
      await render();
      const second = await render();

      expect(context.tier).toBeUndefined();
      expect(second.build).toEqual({ operations: { reused: 0, computed: 8 } });
      expect(spansNamed(runtime, 'picovoxel.run-main')[1]).not.toHaveProperty('tier.hits');
      expect(sessions.created).toHaveLength(2);
      expectReleased(context, sessions.created[1]!.pico);
      await definition.onDispose!(context);
    });

    it('should leave the tier idle while the runtime runs with compute reuse off', async () => {
      const runtime = createRuntime(latticeModel);
      Object.assign(runtime.compute, { status: 'off' });
      const context = await initialize({ wasm: 'serial' }, runtime);
      await definition.evaluate(
        { entryPath: 'main.ts', parameters: { voxelSize: 1 }, options: { ...uniformMesh, lane: 'fast' } },
        runtime,
        context,
      );

      expect(context.tier!.sessions()).toEqual([]);
      expectReleased(context, sessions.created[0]!.pico);
      await definition.onDispose!(context);
    });

    it("should keep the ending build's entries even over the host's computeReuseBytes", async () => {
      const runtime = createRuntime(latticeModel);
      const capped = await initialize({ wasm: 'serial', computeReuseBytes: 1 }, runtime);
      await definition.evaluate(
        { entryPath: 'main.ts', parameters: { voxelSize: 1 }, options: { ...uniformMesh, lane: 'fast' } },
        runtime,
        capped,
      );
      // Entries the ending build used stay even over the cap; the next build's end releases them.
      expect(capped.tier!.sessions()[0]).toMatchObject({ entries: 4 });
      await definition.onDispose!(capped);
    });

    it('should report the parts a build meshed, and no mesh for an authored one, on its render-output span', async () => {
      const { runtime, context } = await evaluate({
        module: { default: (pico: Pico) => [pico.createVoxels({ shape: 'sphere', radius: 3 }), helloCube(pico)] },
        lane: 'exact',
        parameters: { voxelSize: 1 },
      });

      expect(spansNamed(runtime, 'picovoxel.render-output')).toEqual([
        {
          stage: 'render-output',
          lane: 'exact',
          outcome: 'delivered',
          parts: 2,
          partsMeshed: 1,
          partsReused: 0,
          ends: 1,
        },
      ]);
      expect(spansNamed(runtime, 'picovoxel.run-main')).toEqual([
        expect.objectContaining({ lane: 'exact', 'main.calls': 2, 'kernel.calls': 2, parts: 2 }),
      ]);
      await definition.onDispose!(context);
    });

    it('should end a superseded build with its outcome and no counts', async () => {
      const runtime = createRuntime(latticeModel);
      const context = await initialize({ wasm: 'serial' }, runtime);
      abort.after = 3;

      const aborted = await definition
        .evaluate({ entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } }, runtime, context)
        .catch((error: unknown) => error);

      expect(aborted).toMatchObject({ name: 'RenderAbortedError' });
      expect(spansNamed(runtime, 'picovoxel.run-main')).toEqual([
        { stage: 'voxels', lane: 'fast', artifact: 'serial', outcome: 'superseded', ends: 1 },
      ]);
      expect(spansNamed(runtime, 'picovoxel.render-output')).toEqual([]);
      expect(runtime.logger.debug).toHaveBeenCalledWith('PicoVoxel stopped a superseded build after 3 PicoVoxel calls');
      await definition.onDispose!(context);
    });

    it('should end a failed build and a failed normalization with outcome failed and no counts', async () => {
      const runtime = createRuntime({ default: () => 42 });
      const context = await initialize({ wasm: 'serial' }, runtime);

      const issues = await buildIssues(
        definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
          runtime,
          context,
        ),
      );

      expect(issues[0]!.message).toContain('must be Mesh, Voxels');
      expect(spansNamed(runtime, 'picovoxel.render-output')).toEqual([
        { stage: 'render-output', lane: 'fast', outcome: 'failed', ends: 1 },
      ]);
      expect(spansNamed(runtime, 'picovoxel.run-main')).toEqual([
        { stage: 'voxels', lane: 'fast', artifact: 'serial', outcome: 'failed', ends: 1 },
      ]);
      await definition.onDispose!(context);
    });

    it('should report only the serial retry calls when the multi build failed', async () => {
      const picovoxelModule = await import('picovoxel');
      const runtime = createRuntime({
        default: (pico: Pico): Voxels => {
          const sphere = pico.createVoxels({ shape: 'sphere', radius: 4 });
          if (pico.module.PThread) {
            throw new picovoxelModule.PicoError('PICO_OUT_OF_MEMORY', 'Voxels_hOffset aborted inside WebAssembly.');
          }
          return sphere.subtract(pico.createVoxels({ shape: 'sphere', radius: 1 }));
        },
      });
      const context = await initialize({ wasm: 'multi' }, runtime);

      const result = await definition.evaluate(
        { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
        runtime,
        context,
      );

      expect(spansNamed(runtime, 'picovoxel.run-main')).toEqual([
        { stage: 'voxels', lane: 'fast', artifact: 'multi', outcome: 'failed', ends: 1 },
        expect.objectContaining({ artifact: 'serial', outcome: 'delivered', 'main.calls': 3, 'kernel.calls': 2 }),
      ]);
      expect(result.build).toEqual({ operations: { reused: 0, computed: 3 } });
      await definition.onDispose!(context);
    }, 60_000);

    it('should end a run-main span as failed when the attempt cannot start its runtime', async () => {
      const runtime = createRuntime(sphere());
      const context = await initialize({ wasm: 'serial' }, runtime);
      sessions.failStart = 'serial';
      sessions.failStartCode = 'PICO_OUT_OF_MEMORY';

      await expect(
        definition.evaluate(
          { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
          runtime,
          context,
        ),
      ).rejects.toMatchObject({ issues: [{ details: { picoCode: 'PICO_OUT_OF_MEMORY' } }] });
      expect(spansNamed(runtime, 'picovoxel.run-main')).toEqual([
        { stage: 'voxels', lane: 'fast', artifact: 'serial', outcome: 'failed', ends: 1 },
      ]);
      expect(spansNamed(runtime, 'picovoxel.render-output')).toEqual([]);
      await definition.onDispose!(context);
    });

    it('reports triangles, vertices, meshing time and the grid with a rendered voxel field', async () => {
      const { runtime, context, result } = await evaluate({ module: sphere(), parameters: { voxelSize: 1 } });
      try {
        const rendered = await definition.render!(
          { handle: result.handle, view: 'model', options: {} },
          runtime,
          context,
        );
        const [shape] = result.handle.shapes;
        expect(rendered.tessellation).toEqual({
          triangles: shape!.triangles.length / 3,
          vertices: shape!.vertices.length / 3,
          elapsed: expect.any(Number) as number,
          voxelSize: 1,
          activeVoxels: expect.any(Number) as number,
          memoryBytes: expect.any(Number) as number,
        });
        expect(rendered.tessellation!.triangles).toBeGreaterThan(0);
        expect(rendered.tessellation!.elapsed).toBeGreaterThanOrEqual(0);
        expect(rendered.tessellation!.activeVoxels).toBeGreaterThan(0);
        expect(rendered.tessellation!.memoryBytes).toBeGreaterThan(0);
      } finally {
        await definition.onDispose!(context);
      }
    });

    it('reports an authored mesh without voxel figures it does not have', async () => {
      const { runtime, context, result } = await evaluate({ module: { default: helloCube } });
      try {
        const rendered = await definition.render!(
          { handle: result.handle, view: 'model', options: {} },
          runtime,
          context,
        );
        expect(rendered.tessellation).toEqual({
          triangles: 12,
          vertices: 8,
          elapsed: expect.any(Number) as number,
          voxelSize: 0.5,
        });
      } finally {
        await definition.onDispose!(context);
      }
    });

    it('keeps the report through a handle snapshot and refuses a malformed one', async () => {
      const { runtime, context, result } = await evaluate({ module: sphere() });
      try {
        const snapshot = structuredClone(definition.serializeHandle!({ handle: result.handle }, runtime, context));
        const fresh = definition.deserializeHandle!({ serialized: snapshot }, runtime, context);
        expect(fresh.tessellation).toEqual(result.handle.tessellation);
        expect(() =>
          definition.deserializeHandle!(
            { serialized: { ...snapshot, tessellation: { ...snapshot.tessellation!, triangles: -1 } } },
            runtime,
            context,
          ),
        ).toThrow('tessellation: triangles must be a nonnegative number');
        const adaptive = { ...snapshot, tessellation: { ...snapshot.tessellation!, adaptivity: 0.5 } };
        expect(definition.deserializeHandle!({ serialized: adaptive }, runtime, context).tessellation).toEqual(
          adaptive.tessellation,
        );
        // A snapshot written while meshRelax existed restores, without the field.
        const older = { ...snapshot, tessellation: { ...snapshot.tessellation!, adaptivity: 0.5, relax: true } };
        expect(
          definition.deserializeHandle!(
            // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- An older snapshot carries the removed relax field.
            { serialized: older as Parameters<NonNullable<typeof definition.deserializeHandle>>[0]['serialized'] },
            runtime,
            context,
          ).tessellation,
        ).toEqual(adaptive.tessellation);
        for (const meshing of [
          { relax: false },
          { adaptivity: 0 },
          { adaptivity: 1, relax: false },
          { adaptivity: 0.5, relax: 'yes' },
        ]) {
          expect(() =>
            definition.deserializeHandle!(
              {
                // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- Deliberately malformed cache bytes exercise restoration's trust boundary.
                serialized: { ...snapshot, tessellation: { ...snapshot.tessellation!, ...meshing } } as Parameters<
                  NonNullable<typeof definition.deserializeHandle>
                >[0]['serialized'],
              },
              runtime,
              context,
            ),
          ).toThrow('adaptivity must be in (0, 1)');
        }
      } finally {
        await definition.onDispose!(context);
      }
    });

    it('refuses an adaptive view on the exact lane and meshes it adaptively on the fast lane', async () => {
      const runtime = createRuntime(sphere());
      const context = await initialize({ wasm: 'serial' }, runtime);
      try {
        const options = { meshAdaptivity: 0.5 } as const;
        expect(
          await buildIssues(
            definition.evaluate(
              { entryPath: 'main.ts', parameters: {}, options: { lane: 'exact', ...options } },
              runtime,
              context,
            ),
          ),
        ).toEqual([
          expect.objectContaining({
            code: 'REPRESENTATION_UNSUPPORTED',
            details: expect.objectContaining({ refusal: 'PICOVOXEL_MESHING_EXACT_LANE', meshAdaptivity: 0.5 }),
          }),
        ]);
        const result = await definition.evaluate(
          { entryPath: 'main.ts', parameters: { voxelSize: 1 }, options: { lane: 'fast', ...options } },
          runtime,
          context,
        );
        expect(result.handle.tessellation).toMatchObject({ adaptivity: 0.5 });
        expect(result.handle.tessellation).not.toHaveProperty('relax');
      } finally {
        await definition.onDispose!(context);
      }
    });

    it('refuses an adaptive view under a PicoVoxel without adaptive meshing', async () => {
      const runtime = createRuntime(sphere());
      const context = await initialize({ wasm: 'serial' }, runtime);
      const installed = picovoxelBuild.version;
      // Simulate PicoVoxel 0.1.0, whose toMesh() takes no options; the kernel reads the version per build.
      (picovoxelBuild as { version: string }).version = '0.1.0';
      try {
        expect(
          await buildIssues(
            definition.evaluate(
              { entryPath: 'main.ts', parameters: {}, options: { lane: 'fast', meshAdaptivity: 0.5 } },
              runtime,
              context,
            ),
          ),
        ).toEqual([
          expect.objectContaining({
            code: 'KERNEL_CAPABILITY_MISSING',
            details: expect.objectContaining({ capability: 'PICOVOXEL_ADAPTIVE_MESHING', version: '0.1.0' }),
          }),
        ]);
        // An unset adaptivity never refuses: under 0.1.0 it is the uniform mesh on the fast lane too.
        const result = await definition.evaluate(
          { entryPath: 'main.ts', parameters: { voxelSize: 1 }, options: { lane: 'fast' } },
          runtime,
          context,
        );
        expect(result.handle.tessellation).not.toHaveProperty('adaptivity');
      } finally {
        (picovoxelBuild as { version: string }).version = installed;
        await definition.onDispose!(context);
      }
    });

    it.each([
      { lane: 'fast', adaptivity: 0.25 },
      { lane: 'exact', adaptivity: undefined },
    ] as const)('meshes an unset adaptivity on the $lane lane at $adaptivity', async ({ lane, adaptivity }) => {
      const runtime = createRuntime(sphere());
      const context = await initialize({ wasm: 'serial' }, runtime);
      try {
        const result = await definition.evaluate(
          { entryPath: 'main.ts', parameters: { voxelSize: 1 }, options: { lane } },
          runtime,
          context,
        );
        if (adaptivity === undefined) {
          expect(result.handle.tessellation).not.toHaveProperty('adaptivity');
          expect(result.handle.tessellation).not.toHaveProperty('relax');
        } else {
          expect(result.handle.tessellation).toMatchObject({ adaptivity });
          expect(result.handle.tessellation).not.toHaveProperty('relax');
        }
      } finally {
        await definition.onDispose!(context);
      }
    });
  });

  describe('mesh and snapshots', () => {
    it.each(['exact', 'fast'] as const)('keeps %s handle projections stable across content requests', async (lane) => {
      const { runtime, context, result } = await evaluate({ module: { default: helloCube }, lane });
      const snapshot = structuredClone(definition.serializeHandle!({ handle: result.handle }, runtime, context));
      const fresh = definition.deserializeHandle!({ serialized: snapshot }, runtime, context);
      const project = async (handle: typeof result.handle, includeEdges: boolean) => {
        const rendered = await definition.render!(
          { handle, view: 'model', options: {}, content: { includeEdges } },
          runtime,
          context,
        );
        return rendered.content;
      };
      const exportModel = async () => {
        const exported = await definition.export!(
          { exportId: 'glb', options: definition.exports.glb.optionsSchema.parse({}), handle: result.handle },
          runtime,
          context,
        );
        return exported.files[0].bytes;
      };
      await expectKernelProjectionOrder({
        renderA: async () => project(result.handle, false),
        renderB: async () => project(result.handle, true),
        freshB: async () => project(fresh, true),
        ...(lane === 'exact' ? { export: exportModel } : {}),
      });
    });

    it('keeps an empty snapshot projection stable', async () => {
      const { runtime, context, result } = await evaluate({ module: { default: () => [] }, lane: 'exact' });
      const fresh = definition.deserializeHandle!(
        { serialized: structuredClone(definition.serializeHandle!({ handle: result.handle }, runtime, context)) },
        runtime,
        context,
      );
      const project = async (handle: typeof result.handle) => {
        const rendered = await definition.render!({ handle, view: 'model', options: {} }, runtime, context);
        return rendered.content;
      };
      await expectKernelProjectionOrder({
        renderA: async () => project(result.handle),
        renderB: async () => project(result.handle),
        freshB: async () => project(fresh),
      });
    });

    it('should mesh a handle to an indexed GLB without edges', async () => {
      const { runtime, context, result } = await evaluate({ module: { default: helloCube } });
      const meshed = await definition.render!(
        { handle: result.handle, view: 'model', options: {}, content: { includeEdges: true } },
        runtime,
        context,
      );
      if (typeof meshed.content === 'string') {
        throw new TypeError('Expected binary PicoVoxel GLB content');
      }
      const document = await glbToDocument(meshed.content);

      expect(
        document
          .getRoot()
          .listMeshes()[0]!
          .listPrimitives()
          .map((primitive) => primitive.getMode()),
      ).toEqual([4]);
    });

    it('should round-trip a native handle through its snapshot', async () => {
      const { runtime, context, result } = await evaluate({ module: { default: helloCube } });
      const snapshot = structuredClone(definition.serializeHandle!({ handle: result.handle }, runtime, context));

      expect(snapshot.shapes[0]?.vertices).toBeInstanceOf(Uint8Array);
      expect(snapshot.shapes[0]?.triangles).toBeInstanceOf(Uint8Array);
      expect(definition.deserializeHandle!({ serialized: snapshot }, runtime, context)).toEqual(result.handle);
    });

    it('should preserve authored and legacy snapshot labels and repair blank restored names', async () => {
      const { runtime, context, result } = await evaluate({ module: { default: helloCube } });
      const snapshot = definition.serializeHandle!({ handle: result.handle }, runtime, context);
      const nativeHandle = definition.deserializeHandle!(
        {
          serialized: {
            shapes: ['  蓋 / Lid  ', 'Mesh', 'Shape 1', ''].map((name) => ({
              ...snapshot.shapes[0]!,
              name,
            })),
          },
        },
        runtime,
        context,
      );
      expect(nativeHandle.shapes.map(({ name }) => name)).toEqual(['蓋 / Lid', 'Mesh', 'Shape 1', 'Shape 4']);
      const exported = await definition.export!(
        { exportId: 'glb', handle: nativeHandle, options: definition.exports.glb.optionsSchema.parse({}) },
        runtime,
        context,
      );
      // The cube has exact provenance in either session lane.
      const document = await glbToDocument(exported.files[0].bytes);
      expect(
        document
          .getRoot()
          .listNodes()
          .map((node) => node.getName()),
      ).toEqual(['蓋 / Lid', 'Mesh', 'Shape 1', 'Shape 4']);
    });

    it.each([
      [undefined, 'expected a shapes array.'],
      [{ shapes: {} }, 'expected a shapes array.'],
      [{ shapes: [{ name: 'Shape 1', vertices: [], triangles: new Uint32Array(), lane: 'exact' }] }, 'shape 0'],
      [
        { shapes: [{ name: 'Shape 1', vertices: new Float32Array(), triangles: new Uint32Array(), lane: 'open' }] },
        'shape 0',
      ],
      [
        { shapes: [{ name: 'Shape 1', vertices: new Uint8Array(3), triangles: new Uint8Array(), lane: 'exact' }] },
        'vertices byte length must be divisible by four',
      ],
      [
        { shapes: [{ name: 'Shape 1', vertices: new Uint8Array(4), triangles: new Uint8Array(), lane: 'exact' }] },
        'vertex/triangle bytes must contain scalar triples',
      ],
    ])('should refuse the malformed snapshot %j', async (snapshot, message) => {
      const { runtime, context } = await evaluate({ module: { default: () => [] } });

      expect(() =>
        definition.deserializeHandle!(
          // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- Deliberately malformed cache bytes exercise restoration's trust boundary.
          {
            serialized: snapshot as Parameters<NonNullable<typeof definition.deserializeHandle>>[0]['serialized'],
          },
          runtime,
          context,
        ),
      ).toThrow(message);
    });
  });
});

describe('PicoVoxel mechanism snapshots and binding', () => {
  const hinge = (base = 'Base', lid = 'Lid') => ({
    schemaVersion: 1,
    units: { length: 'mm', angle: 'deg' },
    root: 'base',
    links: { base: { shapes: [base] }, lid: { shapes: [lid] } },
    joints: { hinge: { type: 'revolute', parent: 'base', child: 'lid', origin: [2, 3, 4], axis: [1, 0, 0] } },
  });
  const readTopology = async (bytes: Uint8Array<ArrayBuffer>) => {
    const io = await createNodeIo();
    const document = await io.readBinary(bytes);
    return document.getRoot().getExtension<TauCadTopologyRoot>('TAU_cad_topology')?.getPayload();
  };
  it.each([
    { label: 'generated', name: undefined, reference: 'Shape 1', valid: false },
    { label: 'blank', name: ' ', reference: 'Shape 1', valid: false },
    { label: 'authored fallback-looking', name: 'Shape 1', reference: 'Shape 1', valid: true },
    { label: 'trimmed Unicode', name: '  蓋 / Lid  ', reference: '蓋 / Lid', valid: true },
  ] as const)('should bind $label labels only with explicit name evidence', async ({ name, reference, valid }) => {
    const { runtime, context, result } = await evaluate({
      module: {
        default: (pico: Pico) => [
          { shape: helloCube(pico), ...(name === undefined ? {} : { name }) },
          { shape: helloCube(pico), name: 'Lid' },
        ],
        mechanism: hinge(reference),
      },
    });
    try {
      const snapshot = structuredClone(definition.serializeHandle!({ handle: result.handle }, runtime, context));
      const restored = definition.deserializeHandle!({ serialized: snapshot }, runtime, context);
      expect(restored).toEqual(result.handle);
      expect(restored.mechanism).not.toBe(result.handle.mechanism);
      const meshed = await definition.render!(
        { handle: restored, view: 'model', options: {}, content: { includeTopology: true } },
        runtime,
        context,
      );
      if (typeof meshed.content === 'string') {
        throw new TypeError('Expected binary topology view');
      }
      const payload = await readTopology(meshed.content);
      expect(payload?.['components']).toHaveLength(2);
      if (valid) {
        expect(payload?.['mechanism']).toMatchObject({ links: { base: { components: ['component:node-0'] } } });
        expect(meshed.issues).toEqual([]);
      } else {
        expect(payload?.['mechanism']).toBeUndefined();
        expect(meshed.issues).toMatchObject([{ code: 'INVALID_REFERENCE', severity: 'warning' }]);
      }
    } finally {
      await definition.onDispose!(context);
    }
  });

  it.each([true, false])(
    'should preserve duplicate parts and reject only an ambiguous referenced name (%s)',
    async (referenced) => {
      const { runtime, context, result } = await evaluate({
        module: {
          default: (pico: Pico) =>
            ['Base', 'Lid', 'Duplicate', 'Duplicate'].map((name) => ({ shape: helloCube(pico), name })),
          mechanism: hinge('Base', referenced ? 'Duplicate' : 'Lid'),
        },
      });
      try {
        const meshed = await definition.render!(
          { handle: result.handle, view: 'model', options: {}, content: { includeTopology: true } },
          runtime,
          context,
        );
        if (typeof meshed.content === 'string') {
          throw new TypeError('Expected binary topology view');
        }
        const payload = await readTopology(meshed.content);
        expect(payload?.['components']).toHaveLength(4);
        expect(result.handle.shapes.map(({ name }) => name)).toEqual(['Base', 'Lid', 'Duplicate', 'Duplicate']);
        if (referenced) {
          expect(payload?.['mechanism']).toBeUndefined();
          expect(meshed.issues).toMatchObject([
            {
              message: expect.stringContaining('More than one returned shape'),
              details: { mechanism: { recovery: 'Give each referenced part a distinct authored name.' } },
            },
          ]);
        } else {
          expect(payload?.['mechanism']).toBeDefined();
          expect(meshed.issues).toEqual([]);
        }
      } finally {
        await definition.onDispose!(context);
      }
    },
  );

  it.each([42, '', 'Wrong'])('should refuse forged authored name evidence %j', async (authoredName) => {
    const { runtime, context, result } = await evaluate({ module: { default: helloCube } });
    try {
      const snapshot = definition.serializeHandle!({ handle: result.handle }, runtime, context);
      // oxlint-disable-next-line typescript/consistent-type-assertions -- Deliberately corrupted cache payload exercises the restoration trust boundary.
      const corrupted = { ...snapshot, shapes: [{ ...snapshot.shapes[0]!, authoredName }] } as typeof snapshot;
      expect(() => definition.deserializeHandle!({ serialized: corrupted }, runtime, context)).toThrow(
        'authoredName must match',
      );
    } finally {
      await definition.onDispose!(context);
    }
  });

  it('should own reader warnings across snapshots and emit them once per preview and export', async () => {
    const { runtime, context, result } = await evaluate({
      module: { default: helloCube, mechanism: { invalid: 1n } },
      lane: 'exact',
    });
    try {
      expect(result.issues).toHaveLength(1);
      const snapshot = definition.serializeHandle!({ handle: result.handle }, runtime, context);
      const restored = definition.deserializeHandle!({ serialized: snapshot }, runtime, context);
      expect(restored.mechanismIssues).toEqual(result.issues);
      expect(restored.mechanismIssues).not.toBe(result.issues);
      const mesh = await definition.render!(
        { handle: restored, view: 'model', options: {}, content: { includeTopology: true } },
        runtime,
        context,
      );
      expect(mesh.issues).toEqual([]);
      const inputs: ExportInput[] = [
        { exportId: 'glb', handle: restored, options: definition.exports.glb.optionsSchema.parse({}) },
        { exportId: 'gltf', handle: restored, options: definition.exports.gltf.optionsSchema.parse({}) },
        { exportId: 'stl', handle: restored, options: definition.exports.stl.optionsSchema.parse({}) },
      ];
      for (const input of inputs) {
        // oxlint-disable-next-line no-await-in-loop -- Exports share one kernel context.
        const exported = await definition.export!(input, runtime, context);
        expect(exported.issues).toEqual(result.issues);
      }
      for (const mechanismIssues of [
        {},
        [{ code: 'RUNTIME', message: 'bad', severity: 'error' }],
        [{ code: 'invented', message: 'bad', severity: 'warning' }],
      ]) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- Deliberately corrupted cache payload exercises warning-envelope validation.
        const corrupted = { ...snapshot, mechanismIssues } as typeof snapshot;
        expect(() => definition.deserializeHandle!({ serialized: corrupted }, runtime, context)).toThrow();
      }
    } finally {
      await definition.onDispose!(context);
    }
  });
});

it('should recycle a mechanism trap and propagate mechanism cancellation after freeing the session', async () => {
  const runtime = createRuntime({
    default: helloCube,
    mechanism: () => {
      throw new WebAssembly.RuntimeError('mechanism trap');
    },
  });
  const context = await initialize({ wasm: 'serial' }, runtime);
  try {
    const result = await definition.evaluate(
      { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'exact' } },
      runtime,
      context,
    );
    expect(result.issues).toMatchObject([{ severity: 'warning', message: expect.stringContaining('mechanism trap') }]);
    expect(context.runtimes.size).toBe(0);
    expect(() => sessions.created[0]!.pico.memory).toThrow(/already been disposed/);
    const aborted = createRuntime({
      default: helloCube,
      mechanism: () => {
        throw renderAborted();
      },
    });
    await expect(
      definition.evaluate(
        { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'exact' } },
        aborted,
        context,
      ),
    ).rejects.toMatchObject({ name: 'RenderAbortedError' });
    expectReleased(context, sessions.created[1]!.pico);
  } finally {
    await definition.onDispose!(context);
  }
});

describe('picovoxel region crop', () => {
  const region: PicovoxelRegion = { min: [-10, -10, 0], max: [10, 10, 10] };
  const halfSphere = {
    defaultParams: { voxelSize: 0.5 },
    default: (pico: Pico) => [
      { name: 'Kept', shape: pico.createVoxels({ shape: 'sphere', radius: 4 }) },
      { name: 'Outside', shape: pico.createVoxels({ shape: 'sphere', center: [40, 0, 0], radius: 2 }) },
    ],
  };
  const zRange = (vertices: Float32Array) => {
    let min = Infinity;
    let max = -Infinity;
    for (let index = 2; index < vertices.length; index += 3) {
      min = Math.min(min, vertices[index]!);
      max = Math.max(max, vertices[index]!);
    }
    return { min, max };
  };
  const exportHandle = async (
    handle: Awaited<ReturnType<typeof evaluate>>['result']['handle'],
    exportId: 'glb' | 'gltf' | 'stl',
    options: Record<string, unknown>,
  ) => {
    const runtime = createRuntime({});
    const context = await initialize({ wasm: 'serial' }, runtime);
    return definition.export!(
      {
        exportId,
        options: { ...definition.exports[exportId].optionsSchema.parse(options) },
        handle,
      } as ExportInput,
      runtime,
      context,
    );
  };

  it('should trim Voxels parts to the box before meshing and drop parts the box misses', async () => {
    const whole = await evaluate({ module: halfSphere, lane: 'exact' });
    const cropped = await evaluate({ module: halfSphere, lane: 'exact', region });

    expect(whole.result.handle).not.toHaveProperty('region');
    expect(whole.result.handle.shapes.map(({ name }) => name)).toEqual(['Kept', 'Outside']);
    expect(zRange(whole.result.handle.shapes[0]!.vertices).min).toBeLessThan(-3);
    expect(cropped.result.handle.region).toEqual(region);
    expect(cropped.result.handle.shapes.map(({ name }) => name)).toEqual(['Kept']);
    const range = zRange(cropped.result.handle.shapes[0]!.vertices);
    expect(range.min).toBeGreaterThanOrEqual(-0.5);
    expect(range.max).toBeGreaterThan(3);
    expect(cropped.result.handle.shapes[0]!.triangles.length).toBeLessThan(
      whole.result.handle.shapes[0]!.triangles.length,
    );
  });

  it('should refuse a Mesh part under a region instead of delivering it whole', async () => {
    const issues = await buildIssues(evaluate({ module: { default: helloCube }, region }));

    expect(issues[0]!.message).toContain(
      'Shape 1 (output 1) is a Mesh, which cannot be cropped to a region without opening its surface.',
    );
  });

  it.each(['glb', 'gltf', 'stl'] as const)(
    'should report the crop box on every %s export of a cropped handle',
    async (format) => {
      const { result } = await evaluate({ module: halfSphere, lane: 'exact', region });
      const exported = await exportHandle(result.handle, format, { region });

      expect(exported.files.length).toBeGreaterThan(0);
      expect(exported.issues).toContainEqual({
        message:
          'PicoVoxel exported only the region min [-10, -10, 0] max [10, 10, 10] mm of this model; geometry outside it was trimmed away.',
        code: 'RESOURCE_LIMIT',
        type: 'runtime',
        severity: 'info',
        details: { producer: { kernelId: 'picovoxel' }, region, format },
      });
    },
  );

  it('should carry no crop notice on a whole-model export', async () => {
    const { result } = await evaluate({ module: halfSphere, lane: 'exact' });
    const exported = await exportHandle(result.handle, 'glb', {});

    expect(exported.issues).toEqual([]);
  });

  it('should refuse an export whose region differs from the handle it was built with', async () => {
    const whole = await evaluate({ module: halfSphere, lane: 'exact' });
    const cropped = await evaluate({ module: halfSphere, lane: 'exact', region });
    const other: PicovoxelRegion = { min: [0, 0, 0], max: [1, 1, 1] };

    await expect(exportHandle(whole.result.handle, 'glb', { region })).rejects.toMatchObject({
      issues: [
        {
          code: 'REPRESENTATION_UNSUPPORTED',
          message: expect.stringContaining('built for the whole model as the requested region'),
          details: { refusal: 'PICOVOXEL_REGION_MISMATCH', requested: region },
        },
      ],
    });
    await expect(exportHandle(cropped.result.handle, 'stl', {})).rejects.toMatchObject({
      issues: [
        {
          message: expect.stringContaining('built for a different region as the whole model'),
          details: { refusal: 'PICOVOXEL_REGION_MISMATCH', built: region },
        },
      ],
    });
    await expect(exportHandle(cropped.result.handle, 'glb', { region: other })).rejects.toMatchObject({
      issues: [{ details: { requested: other, built: region } }],
    });
  });

  it('should keep the region across serialization and refuse a malformed one', async () => {
    const { runtime, context, result } = await evaluate({ module: halfSphere, lane: 'exact', region });
    const serialized = structuredClone(definition.serializeHandle!({ handle: result.handle }, runtime, context));
    const restored = definition.deserializeHandle!({ serialized }, runtime, context);

    expect(restored.region).toEqual(region);
    expect(restored.shapes.map(({ name }) => name)).toEqual(['Kept']);
    expect(() =>
      definition.deserializeHandle!(
        { serialized: { ...serialized, region: { min: [1, 1, 1], max: [0, 0, 0] } } },
        runtime,
        context,
      ),
    ).toThrow('region.min must be below region.max on every axis.');
  });
});

// D-RT-03: PicoVoxel recycles a runtime only past 1.5 GiB of heap, above what an iPhone tab survives (~1.5-2 GB across
// the page, its workers and their heaps); a phone host passes a lower threshold. The voxel size stays the model's
// (graphics-backend policy rule 17).
describe('picovoxel host recycle threshold', () => {
  const mebibyte = 2 ** 20;

  it('should default to recycling past 1.5 GiB', () => {
    expect(definition.optionsSchema!.parse({})).toMatchObject({ recycleHeapBytes: 1.5 * 2 ** 30 });
  });

  // I6b: what the pager parked counts toward the threshold, or paged-out grids would be invisible to it.
  it('should recycle a runtime whose heap and far store together passed the threshold', async () => {
    const runtime = createRuntime(sphere());
    const context = await initialize({ wasm: 'serial', recycleHeapBytes: 512 * mebibyte }, runtime);
    sessions.heapBytes = 400 * mebibyte;
    sessions.farBytes = 200 * mebibyte;
    await definition.evaluate(
      { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
      runtime,
      context,
    );

    expect(context.runtimes.size).toBe(0);
    expect(runtime.logger.debug).toHaveBeenCalledWith(
      `PicoVoxel recycled the serial runtime: its heap and far store reached ${String(600 * mebibyte)} bytes (heap ${String(400 * mebibyte)}, far ${String(200 * mebibyte)})`,
    );
    await definition.onDispose!(context);
  });

  it("should recycle a runtime whose heap passed the host's threshold", async () => {
    const runtime = createRuntime(sphere());
    const context = await initialize({ wasm: 'serial', recycleHeapBytes: 512 * mebibyte }, runtime);
    sessions.heapBytes = 600 * mebibyte;
    await definition.evaluate(
      { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
      runtime,
      context,
    );

    expect(context.runtimes.size).toBe(0);
    expect(runtime.logger.debug).toHaveBeenCalledWith(
      `PicoVoxel recycled the serial runtime: its heap reached ${String(600 * mebibyte)} bytes`,
    );
    sessions.heapBytes = undefined;
    await definition.onDispose!(context);
  });
});

// T26 (PR-1b, AR-W15-01): the observation-only heap hook reads each warm runtime's linear memory and leaves the
// recycle threshold, which reads the session's own heap, exactly as it was.
describe('picovoxel observed heap', () => {
  const mebibyte = 2 ** 20;

  it('should observe no heap before the first render starts a runtime', async () => {
    const context = await initialize({ wasm: 'serial' });

    expect(definition.observedHeapBytes!(context)).toBeUndefined();
    expect(definition.heapBytes).toBeUndefined();
    await definition.onDispose!(context);
  });

  it("should observe the warm runtime's WebAssembly memory after a render, until disposal", async () => {
    const runtime = createRuntime(sphere());
    const context = await initialize({ wasm: 'serial' }, runtime);
    await definition.evaluate(
      { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
      runtime,
      context,
    );
    const observed = definition.observedHeapBytes!(context);

    expect(context.runtimes.size).toBe(1);
    expect(Number.isSafeInteger(observed)).toBe(true);
    expect(observed).toBeGreaterThan(0);
    expect(observed).toBe(sessions.created.at(-1)!.pico.module.HEAPU8.buffer.byteLength);
    await definition.onDispose!(context);
    expect(definition.observedHeapBytes!(context)).toBeUndefined();
  });

  it('should drop the heap of a recycled runtime', async () => {
    const runtime = createRuntime(sphere());
    const context = await initialize({ wasm: 'serial', recycleHeapBytes: 512 * mebibyte }, runtime);
    sessions.heapBytes = 600 * mebibyte;
    await definition.evaluate(
      { entryPath: 'main.ts', parameters: {}, options: { ...uniformMesh, lane: 'fast' } },
      runtime,
      context,
    );

    expect(context.runtimes.size).toBe(0);
    expect(definition.observedHeapBytes!(context)).toBeUndefined();
    sessions.heapBytes = undefined;
    await definition.onDispose!(context);
  });
});
