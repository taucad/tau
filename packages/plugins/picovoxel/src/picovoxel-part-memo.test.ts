import { describe, expect, it, vi } from 'vitest';
import type { GlbNode } from '@taucad/geometry-core';
import { createMockKernelRuntime } from '@taucad/runtime-testing';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import type { Pico, Voxels } from 'picovoxel';

import { createPartMemo, createPartRun, measureVoxels, memoizedStl, partKey } from '#picovoxel-part-memo.js';
import type { PartMesh } from '#picovoxel-part-memo.js';
import type { PicovoxelShapeSnapshot } from '#picovoxel.geometry.js';
import { picovoxelKernel } from '#picovoxel.kernel.js';
import type { PicovoxelOptionsInput, PicovoxelRegion } from '#picovoxel.schemas.js';

const definition = await resolveRuntimePluginDefinition('kernel', picovoxelKernel());
type RenderInput = Parameters<NonNullable<typeof definition.render>>[0];
type ExportInput = Parameters<NonNullable<typeof definition.export>>[0];

type MainModule = { readonly default: (pico: Pico, parameters: Record<string, unknown>) => unknown };

const mesh = (bytes: number, lane: PartMesh['lane'] = 'fast'): PartMesh => ({
  vertices: new Float32Array(bytes / 8),
  triangles: new Uint32Array(bytes / 8),
  lane,
  voxels: { activeVoxels: 1, memoryBytes: 2 },
});

const node = (positions: Float32Array<ArrayBuffer>): GlbNode => ({
  name: 'part',
  primitives: [
    { mode: 4, positions, normals: new Float32Array(positions.length), indices: new Uint32Array(3), material: {} },
  ],
});

describe('createPartMemo', () => {
  it('should keep a mesh under its key and name its delivered vertices', () => {
    const memo = createPartMemo(1024);
    const kept = mesh(64);
    memo.store('a', kept);
    memo.store('a', mesh(64));

    expect(memo.mesh('a')).toMatchObject({ vertices: kept.vertices, voxels: kept.voxels });
    expect(memo.keyOf(kept.vertices)).toBe('a');
    expect(memo.mesh('b')).toBeUndefined();
    expect(memo.totals()).toEqual({ entries: 1, bytes: 64 });
  });

  it('should evict the least recently used entries beyond its budget and refuse one larger than the budget', () => {
    const memo = createPartMemo(128);
    memo.store('a', mesh(64));
    memo.store('b', mesh(64));
    // Reading `a` makes `b` the least recently used.
    memo.mesh('a');
    memo.store('c', mesh(64));
    memo.store('huge', mesh(256));

    expect([memo.mesh('a'), memo.mesh('b'), memo.mesh('c'), memo.mesh('huge')].map(Boolean)).toEqual([
      true,
      false,
      true,
      false,
    ]);
    expect(memo.totals()).toEqual({ entries: 2, bytes: 128 });
  });

  it('should keep one packed node per part and options, and build a repeated part afresh', () => {
    const memo = createPartMemo(1024);
    const kept = mesh(64);
    memo.store('a', kept);
    const build = vi.fn(() => node(new Float32Array(4)));

    const first = memo.node({ part: 'a', extra: 'x', seen: new Set(), build });
    const repeat = memo.node({ part: 'a', extra: 'x', seen: new Set(), build });
    const seen = new Set(['a']);
    const duplicate = memo.node({ part: 'a', extra: 'x', seen, build });
    const unkeyed = memo.node({ part: undefined, extra: 'x', seen: new Set(), build });
    const evicted = memo.node({ part: 'gone', extra: 'x', seen: new Set(), build });

    expect(repeat).toBe(first);
    expect(duplicate).not.toBe(first);
    expect(unkeyed).not.toBe(first);
    expect(evicted).not.toBe(first);
    expect(build).toHaveBeenCalledTimes(4);
    // The node's own arrays count; the part's shared arrays are already counted.
    expect(memo.totals().bytes).toBe(64 + 16 + 16 + 12);
  });

  it('should not count a node array that is the part own vertex array', () => {
    const memo = createPartMemo(1024);
    const kept = mesh(64);
    memo.store('a', kept);
    memo.node({
      part: 'a',
      extra: 'x',
      seen: new Set(),
      build: () => ({
        name: 'part',
        primitives: [
          {
            mode: 4,
            positions: kept.vertices,
            indices: kept.triangles,
            texCoords: [new Float32Array(2)],
            material: {},
          },
        ],
      }),
    });

    expect(memo.totals().bytes).toBe(64 + 8);
  });

  it('should serve STL bytes as copies so a transfer never detaches the memo', () => {
    const memo = createPartMemo(1024);
    memo.store('a', mesh(64));
    const build = vi.fn(() => new Uint8Array([1, 2, 3]));

    const first = memo.stl({ part: 'a', extra: 'x', build });
    structuredClone(first, { transfer: [first.buffer] });
    const second = memo.stl({ part: 'a', extra: 'x', build });
    const unkeyed = memo.stl({ part: undefined, extra: 'x', build });
    const evicted = memo.stl({ part: 'gone', extra: 'x', build });

    expect([...second]).toEqual([1, 2, 3]);
    expect(build).toHaveBeenCalledTimes(3);
    expect([unkeyed, evicted].map((bytes) => bytes.length)).toEqual([3, 3]);
    expect(memoizedStl(undefined, { part: 'a', extra: 'x', build }).length).toBe(3);
    expect(memoizedStl(memo, { part: 'a', extra: 'x', build }).length).toBe(3);
    expect(build).toHaveBeenCalledTimes(4);
  });

  it('should evict a node-heavy entry with its nodes when the budget runs out', () => {
    const memo = createPartMemo(100);
    memo.store('a', mesh(32));
    memo.store('b', mesh(32));
    memo.node({ part: 'b', extra: 'x', seen: new Set(), build: () => node(new Float32Array(8)) });

    expect(memo.mesh('a')).toBeUndefined();
    expect(memo.mesh('b')).toBeDefined();
  });

  it('should spell a key from every input its mesh depends on', () => {
    const base = { identity: 'L1', voxelSize: 0.5, provenance: 'fast', meshing: [null, false, 'fast'] };
    expect(partKey(base)).toBe('["L1",0.5,"fast",null,[null,false,"fast"]]');
    expect(partKey({ ...base, provenance: undefined, region: { min: [0, 0, 0], max: [1, 1, 1] } })).toBe(
      '["L1",0.5,null,{"min":[0,0,0],"max":[1,1,1]},[null,false,"fast"]]',
    );
  });
});

describe('measureVoxels', () => {
  const part = { index: 0, name: 'Part' };
  const field = (memoryBytes: number) =>
    ({
      lane: 'fast',
      isEmpty: false,
      memUsage: memoryBytes,
      gridHash: () => ({ hash: 'h', activeVoxels: 7, insideTiles: 0, insideOffVoxels: 0 }),
      trim: () => ({ isEmpty: true }),
    }) as unknown as Voxels;
  const meshed = () =>
    ({
      name: 'Part',
      vertices: new Float32Array(9),
      triangles: new Uint32Array(3),
      lane: 'fast',
    }) satisfies PicovoxelShapeSnapshot;

  it('should key an unnamed part by its grid hash and read its figures fresh on a hit', () => {
    const parts = createPartMemo();
    const run = () =>
      createPartRun(
        { parts, identity: () => undefined },
        { voxelSize: 1, session: { lane: 'fast', adaptive: false }, hashMaxBytes: 100 },
      );
    const input = { part, appearance: {}, region: undefined, hashMaxBytes: 100, mesh: meshed };
    const first = measureVoxels(field(10), { ...input, memo: run() })!;
    const second = measureVoxels(field(20), { ...input, memo: run() })!;

    expect(second.shape.vertices).toBe(first.shape.vertices);
    expect(second.voxels).toEqual({ activeVoxels: 7, memoryBytes: 20 });
  });

  it('should leave a grid too large to count unkeyed', () => {
    const parts = createPartMemo();
    const memo = createPartRun(
      { parts, identity: () => undefined },
      { voxelSize: 1, session: { lane: 'fast', adaptive: false }, hashMaxBytes: 5 },
    );
    const measured = measureVoxels(field(10), {
      part,
      appearance: {},
      region: undefined,
      memo,
      hashMaxBytes: 5,
      mesh: meshed,
    })!;

    expect(measured.voxels).toEqual({ memoryBytes: 10 });
    expect(parts.totals().entries).toBe(0);
  });

  it('should drop a part the region misses', () => {
    const region: PicovoxelRegion = { min: [0, 0, 0], max: [1, 1, 1] };
    expect(
      measureVoxels(field(10), { part, appearance: {}, region, memo: undefined, hashMaxBytes: 5, mesh: meshed }),
    ).toBeUndefined();
  });
});

describe('picovoxel per-part memo in the kernel', () => {
  const createRuntime = (module: MainModule) => {
    const runtime = createMockKernelRuntime();
    return Object.assign(runtime, {
      bundler: {
        ...runtime.bundler,
        registerModule: vi.fn(),
        bundle: vi.fn(async () => ({ code: 'b', issues: [], success: true, dependencies: [], unresolvedPaths: [] })),
      },
      execute: vi.fn(async () => ({ success: true, value: module }) as const),
    });
  };

  /** Every `picovoxel.render-output` span's end attributes. */
  const outputs = (runtime: ReturnType<typeof createRuntime>): Array<Record<string, unknown>> => {
    const started = runtime.tracer.startSpan.mock.calls as Array<[string, Record<string, unknown>?]>;
    const handles = runtime.tracer.startSpan.mock.results as Array<{
      value: { end: { mock: { calls: Array<[Record<string, unknown>?]> } } };
    }>;
    return started.flatMap(([name], index) =>
      name === 'picovoxel.render-output' ? [handles[index]!.value.end.mock.calls[0]?.[0] ?? {}] : [],
    );
  };

  /** A worker that renders `module` repeatedly, with its GLB and STL bytes. */
  const worker = async (module: MainModule, options: PicovoxelOptionsInput = {}) => {
    const runtime = createRuntime(module);
    const context = await definition.initialize(
      definition.optionsSchema!.parse({ wasm: 'serial', ...options }),
      runtime,
    );
    const build = async (
      parameters: Record<string, unknown> = {},
      region?: PicovoxelRegion,
      lane: 'fast' | 'exact' = 'fast',
    ) => {
      const result = await definition.evaluate(
        {
          entryPath: 'main.ts',
          parameters: { voxelSize: 1, ...parameters },
          options: { meshAdaptivity: 0, lane, ...(region === undefined ? {} : { region }) },
        },
        runtime,
        context,
      );
      const view = await definition.render!(
        { handle: result.handle, view: 'model', options: {} } as unknown as RenderInput,
        runtime,
        context,
      );
      const stl = await definition.export!(
        {
          exportId: 'stl',
          options: definition.exports.stl.optionsSchema.parse({
            lane,
            ...(region === undefined ? {} : { region }),
          }),
          handle: result.handle,
        } as ExportInput,
        runtime,
        context,
      );
      return {
        handle: result.handle,
        glb: [...(view as { content: Uint8Array<ArrayBuffer> }).content],
        stl: (stl as unknown as { files: Array<{ bytes: Uint8Array<ArrayBuffer> }> }).files.map((file) => [
          ...file.bytes,
        ]),
      };
    };
    return { runtime, context, build, dispose: async () => definition.onDispose!(context) };
  };

  // Three unchanged parts and one that follows `size`, as lead-screw's edits do.
  const assembly: MainModule = {
    default: (pico, { size = 1.5 }) => [
      ...Array.from({ length: 3 }, (_, index) => ({
        name: `Fixed ${index}`,
        shape: pico.createVoxels({ shape: 'sphere', radius: 2 + index }),
      })),
      { name: 'Moving', shape: pico.createVoxels({ shape: 'sphere', radius: size as number }) },
    ],
  };

  it('should mesh only the parts an edit changed and write the bytes of a whole write', async () => {
    const memo = await worker(assembly);
    const off = await worker(assembly, { computeReuse: false });
    try {
      const first = await memo.build();
      const edited = await memo.build({ size: 2.5 });
      const reverted = await memo.build();

      expect(outputs(memo.runtime).map(({ partsMeshed, partsReused }) => [partsMeshed, partsReused])).toEqual([
        [4, 0],
        [1, 3],
        [0, 4],
      ]);
      // A memoized part is delivered as the arrays the memo keeps.
      expect(edited.handle.shapes[0]!.vertices).toBe(first.handle.shapes[0]!.vertices);
      expect(memo.context.partMemo!.totals().entries).toBe(5);
      // One at a time: a worker builds in sequence.
      const wholes = [await off.build(), await off.build({ size: 2.5 }), await off.build()];
      expect([first, edited, reverted].map(({ glb, stl }) => ({ glb, stl }))).toEqual(
        wholes.map(({ glb, stl }) => ({ glb, stl })),
      );
      expect(outputs(off.runtime).every(({ partsReused }) => partsReused === 0)).toBe(true);
      expect(off.context.partMemo).toBeUndefined();
    } finally {
      await memo.dispose();
      await off.dispose();
    }
  });

  it('should export the same GLB with the memo on and off', async () => {
    const memo = await worker(assembly);
    const off = await worker(assembly, { computeReuse: false });
    const glbOf = async ({ runtime, context, build }: Awaited<ReturnType<typeof worker>>) => {
      const { handle } = await build({}, undefined, 'exact');
      const exported = await definition.export!(
        { exportId: 'glb', options: definition.exports.glb.optionsSchema.parse({}), handle } as ExportInput,
        runtime,
        context,
      );
      return [...(exported as unknown as { files: Array<{ bytes: Uint8Array<ArrayBuffer> }> }).files[0]!.bytes];
    };
    try {
      await memo.build({}, undefined, 'exact');
      expect(await glbOf(memo)).toEqual(await glbOf(off));
      expect(outputs(memo.runtime).at(-1)).toMatchObject({ partsMeshed: 0, partsReused: 4 });
    } finally {
      await memo.dispose();
      await off.dispose();
    }
  });

  it('should deliver one field under two names from fresh copies, as a whole write does', async () => {
    const twice: MainModule = {
      default: (pico) => {
        const ball = pico.createVoxels({ shape: 'sphere', radius: 3 });
        return [
          { name: 'Left', shape: ball },
          { name: 'Right', shape: ball },
        ];
      },
    };
    const memo = await worker(twice);
    const off = await worker(twice, { computeReuse: false });
    try {
      await memo.build();
      const repeat = await memo.build();
      const whole = await off.build();

      const [left, right] = repeat.handle.shapes;
      expect(right!.vertices).not.toBe(left!.vertices);
      expect(right!.vertices).toEqual(left!.vertices);
      expect(repeat.glb).toEqual(whole.glb);
      expect(repeat.stl).toEqual(whole.stl);
      expect(outputs(memo.runtime).at(-1)).toMatchObject({ partsMeshed: 0, partsReused: 2 });
    } finally {
      await memo.dispose();
      await off.dispose();
    }
  });

  it('should key a part the tier cannot name by its grid hash and write the bytes of a whole write', async () => {
    // A JavaScript SDF is opaque to the tier: its field has no lineage.
    const sdf: MainModule = {
      default: (pico) =>
        pico.createVoxels({
          shape: 'implicit',
          boundsMin: [-4, -4, -4],
          boundsMax: [4, 4, 4],
          sdf: (x: number, y: number, z: number) => Math.hypot(x, y, z) - 3,
        }),
    };
    const memo = await worker(sdf);
    const off = await worker(sdf, { computeReuse: false });
    try {
      await memo.build();
      const repeat = await memo.build();
      const whole = await off.build();

      expect(outputs(memo.runtime).map(({ partsReused }) => partsReused)).toEqual([0, 1]);
      expect(repeat.glb).toEqual(whole.glb);
      expect(repeat.handle.tessellation).toEqual(
        expect.objectContaining({ activeVoxels: whole.handle.tessellation!.activeVoxels }),
      );
    } finally {
      await memo.dispose();
      await off.dispose();
    }
  });

  it('should key a cropped part by its region', async () => {
    const memo = await worker(assembly);
    const off = await worker(assembly, { computeReuse: false });
    const region: PicovoxelRegion = { min: [-10, -10, 0], max: [10, 10, 10] };
    try {
      await memo.build({}, region);
      const repeat = await memo.build({}, region);
      const uncropped = await memo.build();
      const whole = await off.build({}, region);

      expect(outputs(memo.runtime).map(({ partsReused }) => partsReused)).toEqual([0, 4, 0]);
      expect(repeat.glb).toEqual(whole.glb);
      expect(uncropped.glb).not.toEqual(repeat.glb);
    } finally {
      await memo.dispose();
      await off.dispose();
    }
  });
});
