import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as latticelibrary from 'picovoxel/latticelibrary';
import * as numerics from 'picovoxel/numerics';
import * as shapekernel from 'picovoxel/shapekernel';
import * as slicing from 'picovoxel/slicing';
import * as root from 'picovoxel';
import type { Pico, PicoRuntime, Voxels } from 'picovoxel';
import { createOperationTier, operationEffects, residentSessionKey } from '#picovoxel-operation-tier.js';
import type { FacadeCall, OperationTier, OperationTierBuild } from '#picovoxel-operation-tier.js';

type Facade = Record<string | symbol, unknown>;

/** The kernel's facade names, read from methods only (as `picovoxel.kernel.ts` reads them). */
const facadeKinds: ReadonlyArray<readonly [string, string]> = [
  ['createVoxels', 'Pico'],
  ['createPico', 'PicoRuntime'],
  ['streamMesh', 'Voxels'],
  ['shellVoxels', 'Mesh'],
  ['addBeam', 'Lattice'],
  ['addVertex', 'PolyLine'],
  ['getVoxels', 'VdbFile'],
  ['traverse', 'Field'],
  ['typeOf', 'Metadata'],
];
const kindOf = (value: Facade): string =>
  facadeKinds.find(([method]) => typeof value[method] === 'function')?.[1] ?? 'Facade';

const ownMethods = (value: Facade): string[] =>
  Object.entries(Object.getOwnPropertyDescriptors(value))
    .filter(([name, descriptor]) => name !== 'dispose' && typeof descriptor.value === 'function')
    .map(([name]) => name);

/** The build the wrapped facades route to, as the kernel routes them to its current render. */
const route: { build?: OperationTierBuild; calls: string[] } = { calls: [] };
/** Wrapped once for good, like the kernel's facades: an entry a later build hits keeps routing to that build. */
const wrapped = new WeakSet();

/**
 * Route a facade object through the current tier build the way the kernel's wrapper does: every method through `call`,
 * the `metadata` and `handle` getters through `read`, and every facade result wrapped in turn.
 */
const instrument = (build: OperationTierBuild, calls: string[]) => {
  route.build = build;
  route.calls = calls;
  const wrap = <Value>(value: Value): Value => {
    if (typeof value !== 'object' || value === null || wrapped.has(value)) {
      return value;
    }
    const facade = value as Facade;
    if (typeof facade['dispose'] !== 'function') {
      return value;
    }
    wrapped.add(facade);
    const kind = kindOf(facade);
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(facade))) {
      const method: unknown = descriptor.value;
      if (name !== 'dispose' && typeof method === 'function') {
        const operation = `${kind}.${name}`;
        facade[name] = (...arguments_: unknown[]): unknown => {
          const current = route.build!;
          if (current.internal()) {
            return wrap((method as (...a: unknown[]) => unknown).apply(facade, arguments_));
          }
          route.calls.push(operation);
          return current.call({
            operation,
            receiver: facade,
            arguments: arguments_,
            invoke: (args) => wrap((method as (...a: unknown[]) => unknown).apply(facade, args)),
          });
        };
      } else if ((name === 'metadata' || name === 'handle') && descriptor.get) {
        const getter = descriptor.get;
        Object.defineProperty(facade, name, {
          configurable: true,
          get: () => {
            const read: unknown = wrap(getter.call(facade) as unknown);
            route.build!.read(facade, name, read);
            return read;
          },
        });
      }
    }
    return value;
  };
  return wrap;
};

let runtime: PicoRuntime;
const key = residentSessionKey({ artifact: 'serial', lane: 'fast', voxelSize: 0.5 });

beforeAll(async () => {
  runtime = await root.createPicoRuntime();
});
afterAll(() => {
  runtime.dispose();
});

const openTier = async (capacity = 2 ** 30): Promise<{ tier: OperationTier; pico: Pico }> => {
  const tier = createOperationTier({ capacity });
  const pico = await runtime.createPico({ voxelSize: 0.5, lane: 'fast', memoryWarningBytes: 0 });
  tier.adopt(key, pico);
  return { tier, pico };
};

/** One build of a model on the tier: begin, run `model` on the wrapped session, end. */
const build = <Result>(
  tier: OperationTier,
  pico: Pico,
  model: (pico: Pico) => Result,
): { result: Result; report: ReturnType<OperationTierBuild['end']>; calls: string[] } => {
  const calls: string[] = [];
  const handle = tier.begin({ key, pico, lane: 'fast', version: 'test' });
  const wrapped = instrument(handle, calls)(pico);
  const result = model(wrapped);
  handle.endMain();
  const report = handle.end();
  return { result, report, calls };
};

const holes = (pico: Pico, boreRadius: number): Voxels => {
  const sphere = pico.createVoxels({ shape: 'sphere', radius: 6 });
  const bore = pico.createVoxels({ shape: 'beam', start: [0, 0, -8], end: [0, 0, 8], radius: boreRadius });
  const cross = pico.createVoxels({ shape: 'beam', start: [-8, 0, 0], end: [8, 0, 0], radius: 1 });
  return sphere.subtract(bore).subtract(cross);
};

describe('effect table', () => {
  it('should classify every method of every facade object the PicoVoxel surface hands out', async () => {
    const pico = await runtime.createPico({ voxelSize: 0.5, lane: 'fast', memoryWarningBytes: 0 });
    try {
      const voxels = pico.createVoxels({ shape: 'sphere', radius: 2 });
      const objects: Facade[] = [
        pico as unknown as Facade,
        runtime as unknown as Facade,
        voxels as unknown as Facade,
        voxels.toMesh() as unknown as Facade,
        pico.createLattice() as unknown as Facade,
        pico.createPolyLine() as unknown as Facade,
        pico.createVdb() as unknown as Facade,
        pico.createScalarField() as unknown as Facade,
        pico.createVectorField() as unknown as Facade,
        voxels.metadata as unknown as Facade,
      ];
      const surface = objects.flatMap((value) => ownMethods(value).map((name) => `${kindOf(value)}.${name}`));
      expect(new Set(objects.map((value) => kindOf(value))).size).toBe(9);
      expect(surface.filter((operation) => operationEffects[operation] === undefined)).toEqual([]);
      // No stale rows: every classified method still exists.
      expect(Object.keys(operationEffects).filter((operation) => !surface.includes(operation))).toEqual([]);
    } finally {
      pico.dispose();
    }
  });

  it('should name every helper export of the public subpaths, which reach PicoVoxel only through facades they are given', () => {
    // A new export fails here until it is read: one that held a facade, a raw handle or a session of its own would
    // need a row in the effect table.
    const exports = {
      picovoxel: Object.keys(root).sort(),
      shapekernel: Object.keys(shapekernel).sort(),
      latticelibrary: Object.keys(latticelibrary).sort(),
      numerics: Object.keys(numerics).sort(),
      slicing: Object.keys(slicing).sort(),
    };
    expect(exports).toEqual({
      latticelibrary: [
        'BodyCentreLattice',
        'BoundaryBeamThickness',
        'CellBasedBeamThickness',
        'CombinedTrafo',
        'ConformalCellArray',
        'ConstantBeamThickness',
        'CuboidCell',
        'FullVoidLogic',
        'FullWallLogic',
        'FunctionalScaleTrafo',
        'GlobalFuncBeamThickness',
        'ImplicitLidinoid',
        'ImplicitModular',
        'ImplicitRadialGyroid',
        'ImplicitRandomizedSchwarzPrimitive',
        'ImplicitSchwarzDiamond',
        'ImplicitSchwarzPrimitive',
        'ImplicitSplitVoidGyroid',
        'ImplicitSplitWallGyroid',
        'NegativeHalfWallLogic',
        'NegativeVoidLogic',
        'OctahedronLattice',
        'PositiveHalfWallLogic',
        'PositiveVoidLogic',
        'RadialTrafo',
        'RandomDeformationField',
        'RandomSplineLattice',
        'RawGyroidTpmsPattern',
        'RawLidinoidTpmsPattern',
        'RawSchwarzDiamondTpmsPattern',
        'RawSchwarzPrimitiveTpmsPattern',
        'RawTransitionTpmsPattern',
        'RegularCellArray',
        'RegularUnitCell',
        'ScaleTrafo',
        'conformalShowcaseShapes',
      ],
      numerics: [
        'TWO_PI',
        'cylindrical',
        'frame',
        'mat4',
        'overhang',
        'polar',
        'quat',
        'rad',
        'scalar',
        'spherical',
        'tolerances',
        'vec2',
        'vec3',
      ],
      picovoxel: [
        'PicoError',
        'createPico',
        'createPicoRuntime',
        'emptyBounds',
        'isEmptyBounds',
        'meshToStlBytes',
        'surfaceNormalFieldExtractor',
        'vectorFieldMerge',
      ],
      shapekernel: [
        'BaseBox',
        'BaseCone',
        'BaseCylinder',
        'BaseLens',
        'BasePipe',
        'BasePipeSegment',
        'BaseRevolve',
        'BaseRing',
        'BaseShape',
        'BaseSphere',
        'ControlPointSpline',
        'CylindricalControlSpline',
        'Distribution',
        'Frames',
        'GenericContour',
        'ImplicitGenus',
        'ImplicitGyroid',
        'ImplicitSphere',
        'ImplicitSuperEllipsoid',
        'LatticeManifold',
        'LatticePipe',
        'LineModulation',
        'MeshBuilder',
        'SurfaceModulation',
        'TangentialControlSpline',
        'createRandom',
        'frame',
        'inverseGrid',
        'localFrame',
        'meshUtility',
        'sh',
        'splineOps',
        'uf',
        'vecOps',
      ],
      slicing: ['contoursFromSdf', 'detectWinding', 'sliceToSvg', 'sliceVoxels', 'slicesFromCli', 'slicesToCli'],
    });
  });
});

describe('live operation tier', () => {
  it('should answer repeated operations from resident entries and run only the changed ones', async () => {
    const { tier, pico } = await openTier();
    const first = build(tier, pico, (session) => holes(session, 3));
    expect(first.report).toMatchObject({ hits: 0, misses: 5, missesSeenBefore: 0, opaque: 0, entries: 5 });

    const repeat = build(tier, pico, (session) => holes(session, 3));
    expect(repeat.report).toMatchObject({ hits: 5, misses: 0, entries: 5 });
    expect(repeat.result).toBe(first.result);
    // Calls are still made and counted: the tier answers them.
    expect(repeat.calls).toEqual(first.calls);

    // A leaf edit: the bore and the two subtracts downstream of it.
    const leaf = build(tier, pico, (session) => holes(session, 2.5));
    expect(leaf.report).toMatchObject({ hits: 2, misses: 3, missesSeenBefore: 0, entries: 8 });
    expect(pico.allocated.voxels).toBe(8);
    pico.dispose();
  });

  it('should write the same grid on a hit as a fresh session writes', async () => {
    const { tier, pico } = await openTier();
    build(tier, pico, (session) => holes(session, 3));
    const hit = build(tier, pico, (session) => holes(session, 3).gridHash().hash);
    const fresh = await runtime.createPico({ voxelSize: 0.5, lane: 'fast', memoryWarningBytes: 0 });
    expect(hit.result).toBe(holes(fresh, 3).gridHash().hash);
    fresh.dispose();
    pico.dispose();
  });

  it('should keep entries alive through an author dispose and dispose everything else the build made', async () => {
    const { tier, pico } = await openTier();
    build(tier, pico, (session) => {
      const result = holes(session, 3);
      const mesh = result.toMesh();
      mesh.bounds();
      result.dispose();
      return mesh;
    });
    // The mesh and the author's dispose are gone; the five entries stay.
    expect(pico.allocated.voxels).toBe(5);
    expect(pico.allocated.meshes).toBe(0);
    pico.dispose();
  });

  it('should run the pure path when an entry is consumed', async () => {
    const { tier, pico } = await openTier();
    const model = (session: Pico) => {
      const sphere = session.createVoxels({ shape: 'sphere', radius: 4 });
      return sphere.offset({ distance: 1, consume: true }).gridHash().hash;
    };
    const first = build(tier, pico, model);
    const second = build(tier, pico, model);
    expect(second.report).toMatchObject({ hits: 2, misses: 0 });
    expect(second.result).toBe(first.result);
    pico.dispose();
  });

  it('should keep a consumed receiver that is an entry and release one that is not', async () => {
    const { tier, pico } = await openTier();
    build(tier, pico, (session) => session.createVoxels({ shape: 'sphere', radius: 4 }).offset({ distance: 1 }));
    // A hit on `offset` whose receiver is a fresh clone (not an entry): the author's consume is honoured.
    const second = build(tier, pico, (session) => {
      const sphere = session.createVoxels({ shape: 'sphere', radius: 4 });
      const copy = sphere.clone();
      copy.offset({ distance: 1, consume: true });
      return copy;
    });
    expect(second.report).toMatchObject({ hits: 2, misses: 0 });
    expect(pico.allocated.voxels).toBe(2);
    pico.dispose();
  });

  it('should count an operation on an operand without lineage as opaque and never cache it', async () => {
    const { tier, pico } = await openTier();
    const model = (session: Pico) => {
      const field = session.createScalarField();
      field.set([0, 0, 0], 1);
      const sphere = session.createVoxels({ shape: 'sphere', radius: 3 });
      return sphere.withImplicit({ sdf: (x: number) => x - 1, boundsMin: [-2, -2, -2], boundsMax: [2, 2, 2] });
    };
    const first = build(tier, pico, model);
    expect(first.report).toMatchObject({ misses: 1, opaque: 1, entries: 1 });
    const second = build(tier, pico, model);
    expect(second.report).toMatchObject({ hits: 1, misses: 0, opaque: 1, entries: 1 });
    pico.dispose();
  });

  it('should evict an entry whose metadata the author writes, and one whose raw handle it reads', async () => {
    const { tier, pico } = await openTier();
    build(tier, pico, (session) => holes(session, 3));
    const written = build(tier, pico, (session) => {
      const result = holes(session, 3);
      result.metadata.set('note', 'written');
      return result;
    });
    expect(written.report).toMatchObject({ hits: 5, entries: 4 });
    const again = build(tier, pico, (session) => holes(session, 3));
    expect(again.report).toMatchObject({ hits: 4, misses: 1, missesSeenBefore: 1, entries: 5 });
    const raw = build(tier, pico, (session) => {
      const sphere = session.createVoxels({ shape: 'sphere', radius: 6 });
      return sphere.handle;
    });
    expect(raw.report).toMatchObject({ hits: 1, entries: 4 });
    expect(pico.allocated.voxels).toBe(4);
    pico.dispose();
  });

  it('should evict an entry an unclassified call receives, and drop the identity of its result', async () => {
    const { tier, pico } = await openTier();
    build(tier, pico, (session) => session.createVoxels({ shape: 'sphere', radius: 3 }));
    const mutated = build(tier, pico, (session) => {
      const sphere = session.createVoxels({ shape: 'sphere', radius: 3 });
      sphere.densifyInterior();
      return sphere.offset({ distance: 1 });
    });
    expect(mutated.report).toMatchObject({ hits: 1, misses: 0, opaque: 1, entries: 0 });
    pico.dispose();
  });

  it('should key a lattice by its beams and a mesh by its arrays', async () => {
    const { tier, pico } = await openTier();
    const model = (session: Pico, radius: number) => {
      const lattice = session.createLattice();
      lattice.addBeam({ start: [0, 0, 0], end: [4, 0, 0], radius });
      lattice.addSphere({ center: [4, 0, 0], radius });
      const mesh = session.createMesh({
        vertices: new Float32Array([0, 0, 0, 3, 0, 0, 0, 3, 0, 0, 0, 3]),
        triangles: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
      });
      return [lattice.toVoxels(), mesh.toVoxels()];
    };
    expect(build(tier, pico, (session) => model(session, 1)).report).toMatchObject({ misses: 2 });
    expect(build(tier, pico, (session) => model(session, 1)).report).toMatchObject({ hits: 2, misses: 0 });
    expect(build(tier, pico, (session) => model(session, 1.5)).report).toMatchObject({ hits: 1, misses: 1 });
    pico.dispose();
  });

  it('should key the offset family by its effective options', async () => {
    const { tier, pico } = await openTier();
    const model = (session: Pico, options: Readonly<Record<string, boolean>>) =>
      session.createVoxels({ shape: 'sphere', radius: 3 }).offset({ distance: 1, ...options });
    build(tier, pico, (session) => model(session, {}));
    // The fast session defaults `fastRenorm` on, so an explicit `true` is the same operation.
    expect(build(tier, pico, (session) => model(session, { fastRenorm: true })).report).toMatchObject({ hits: 2 });
    expect(build(tier, pico, (session) => model(session, { fastRenorm: false })).report).toMatchObject({
      hits: 1,
      misses: 1,
    });
    pico.dispose();
  });

  it('should release the least recently used entries over its capacity when a build ends', async () => {
    const { tier, pico } = await openTier(1);
    build(tier, pico, (session) => session.createVoxels({ shape: 'sphere', radius: 3 }));
    const next = build(tier, pico, (session) => session.createVoxels({ shape: 'sphere', radius: 4 }));
    // Entries the ending build used stay, even over the cap.
    expect(next.report).toMatchObject({ misses: 1, entries: 1, evictions: 1 });
    expect(pico.allocated.voxels).toBe(1);
    const back = build(tier, pico, (session) => session.createVoxels({ shape: 'sphere', radius: 3 }));
    expect(back.report).toMatchObject({ misses: 1, missesSeenBefore: 1 });
    pico.dispose();
  });

  it('should hold every resident session under one cap, releasing other sessions first', async () => {
    const tier = createOperationTier({ capacity: 1 });
    const coarse = await runtime.createPico({ voxelSize: 0.5, lane: 'fast', memoryWarningBytes: 0 });
    const fine = await runtime.createPico({ voxelSize: 0.25, lane: 'fast', memoryWarningBytes: 0 });
    const fineKey = residentSessionKey({ artifact: 'serial', lane: 'fast', voxelSize: 0.25 });
    tier.adopt(key, coarse);
    tier.adopt(fineKey, fine);
    build(tier, coarse, (session) => session.createVoxels({ shape: 'sphere', radius: 3 }));
    const calls: string[] = [];
    const handle = tier.begin({ key: fineKey, pico: fine, lane: 'fast', version: 'test' });
    instrument(handle, calls)(fine).createVoxels({ shape: 'sphere', radius: 3 });
    handle.endMain();
    expect(handle.end()).toMatchObject({ misses: 1, entries: 1, evictions: 1 });
    expect(coarse.allocated.voxels).toBe(0);
    expect(tier.sessions().map(({ key: sessionKey, entries }) => [sessionKey, entries])).toEqual([
      [key, 0],
      [fineKey, 1],
    ]);
  });

  it('should keep a resident session alive when the author disposes it', async () => {
    const { tier, pico } = await openTier();
    build(tier, pico, (session) => {
      const sphere = session.createVoxels({ shape: 'sphere', radius: 3 });
      session.dispose();
      return sphere;
    });
    const again = build(tier, pico, (session) => session.createVoxels({ shape: 'sphere', radius: 3 }));
    expect(again.report).toMatchObject({ hits: 1, misses: 0, entries: 1 });
    expect(pico.allocated.voxels).toBe(1);
  });

  it('should never key the kernel calls after main', async () => {
    const { tier, pico } = await openTier();
    const calls: string[] = [];
    const handle = tier.begin({ key, pico, lane: 'fast', version: 'test' });
    const session = instrument(handle, calls)(pico);
    session.createVoxels({ shape: 'sphere', radius: 3 });
    handle.endMain();
    session.createVoxels({ shape: 'sphere', radius: 3 }).trim({ min: [0, 0, 0], max: [1, 1, 1] });
    expect(handle.end()).toMatchObject({ hits: 0, misses: 1, entries: 1 });
    expect(pico.allocated.voxels).toBe(1);
    pico.dispose();
  });

  it('should list its sessions and forget an artifact on a recycle', async () => {
    const { tier, pico } = await openTier();
    build(tier, pico, (session) => session.createVoxels({ shape: 'sphere', radius: 3 }));
    expect(tier.session(key)).toBe(pico);
    const listed = tier.sessions();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ key, entries: 1 });
    expect(listed[0]!.bytes).toBeGreaterThan(0);
    tier.drop('multi');
    expect(tier.session(key)).toBe(pico);
    tier.drop('serial');
    expect(tier.session(key)).toBeUndefined();
    expect(() => tier.begin({ key, pico, lane: 'fast', version: 'test' })).toThrow(/no resident session/u);
    pico.dispose();
  });
});

describe('operation keys', () => {
  /** A stand-in voxel result: a facade with an estimated size. */
  const voxels = (): Facade => ({ memUsage: 8, dispose: vi.fn() });
  const session = { dispose: vi.fn() } as unknown as Pico;
  const sessionKey = residentSessionKey({ artifact: 'serial', lane: 'fast', voxelSize: 1 });

  /** Run one build of `calls` on a fresh build handle and return its report. */
  const run = (tier: OperationTier, calls: ReadonlyArray<Omit<FacadeCall, 'invoke'> & Partial<FacadeCall>>) => {
    const handle = tier.begin({ key: sessionKey, pico: session, lane: 'fast', version: 'test' });
    const results = calls.map((call) => handle.call({ invoke: () => voxels(), ...call }));
    handle.endMain();
    return { report: handle.end(), results, handle };
  };
  const openKeys = (): OperationTier => {
    const tier = createOperationTier({ capacity: 2 ** 30 });
    tier.adopt(sessionKey, session);
    return tier;
  };
  const create = (argument: unknown): Omit<FacadeCall, 'invoke'> => ({
    operation: 'Pico.createVoxels',
    receiver: session as unknown as Facade,
    arguments: [argument],
  });

  it.each([
    ['numbers, keeping -0 apart from 0', { radius: 0 }, { radius: -0 }],
    ['strings', { shape: 'sphere' }, { shape: 'box' }],
    ['booleans', { flag: true }, { flag: false }],
    ['undefined and null', { value: undefined }, { value: null }],
    [
      'long number arrays by their bytes',
      { points: Array.from({ length: 17 }, (_, i) => i) },
      { points: Array.from({ length: 17 }, (_, i) => i + 1) },
    ],
    [
      'typed arrays at any offset and length',
      { bytes: new Uint8Array(new ArrayBuffer(16), 1, 7) },
      { bytes: new Uint8Array(new ArrayBuffer(16), 1, 6) },
    ],
    [
      'typed arrays by their words',
      { floats: new Float32Array([1, 2, 3, 4, 5]) },
      { floats: new Float32Array([1, 2, 3, 4, 6]) },
    ],
    [
      'records without a prototype',
      Object.assign(Object.create(null) as Record<string, unknown>, { a: 1 }),
      Object.assign(Object.create(null) as Record<string, unknown>, { a: 2 }),
    ],
  ])('should key %s, and repeat an equal one', (_name, first, second) => {
    const tier = openKeys();
    expect(run(tier, [create(first), create(second)]).report).toMatchObject({ misses: 2, hits: 0 });
    expect(run(tier, [create(first), create(second)]).report).toMatchObject({ misses: 0, hits: 2 });
  });

  it.each([
    ['a function', { sdf: () => 0 }],
    ['a symbol', { tag: Symbol('tag') }],
    ['a class instance', { at: new Map() }],
    ['a facade without lineage', { operand: { dispose: vi.fn() } }],
    ['nesting past the depth limit', { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: 1 } } } } } } } } } }],
  ])('should never key an argument holding %s', (_name, argument) => {
    const tier = openKeys();
    expect(run(tier, [create(argument), create(argument)]).report).toMatchObject({ opaque: 2, hits: 0, misses: 0 });
  });

  it('should keep no entry for a result that is not a new facade object', () => {
    const tier = openKeys();
    const { report, results } = run(tier, [{ ...create({ radius: 1 }), invoke: () => 42 }]);
    expect(results).toEqual([42]);
    expect(report).toMatchObject({ misses: 1, entries: 0 });
  });

  it('should run a call nested in another call as its implementation, unkeyed', () => {
    const tier = openKeys();
    const handle = tier.begin({ key: sessionKey, pico: session, lane: 'fast', version: 'test' });
    const inner = vi.fn(() => voxels());
    handle.call({
      ...create({ radius: 1 }),
      invoke: () => handle.call({ ...create({ radius: 2 }), invoke: inner }),
    });
    handle.read(session as unknown as Facade, 'handle', 0);
    handle.endMain();
    expect(inner).toHaveBeenCalledOnce();
    expect(handle.end()).toMatchObject({ misses: 1, entries: 1 });
  });

  it('should treat a method it does not know as opaque, evicting an entry it receives', () => {
    const tier = openKeys();
    const [entry] = run(tier, [create({ radius: 1 })]).results as Facade[];
    const { report, results } = run(tier, [
      create({ radius: 1 }),
      { operation: 'Voxels.newInAFutureRelease', receiver: entry!, arguments: [entry, 3], invoke: () => voxels() },
    ]);
    expect(report).toMatchObject({ hits: 1, entries: 0, evictions: 1 });
    expect(results[1]).not.toBe(entry);
  });

  it('should drop a builder whose receiver or arguments it cannot name', () => {
    const tier = openKeys();
    const lattice: Facade = { dispose: vi.fn() };
    const unnamed = run(tier, [
      { operation: 'Lattice.addBeam', receiver: lattice, arguments: [{ radius: 1 }], invoke: () => undefined },
      { operation: 'Lattice.toVoxels', receiver: lattice, arguments: [] },
    ]);
    expect(unnamed.report).toMatchObject({ opaque: 1 });
    const keyed = run(tier, [
      { operation: 'Pico.createLattice', receiver: session as unknown as Facade, arguments: [], invoke: () => lattice },
      { operation: 'Lattice.addBeam', receiver: lattice, arguments: [{ sdf: () => 0 }], invoke: () => undefined },
      { operation: 'Lattice.toVoxels', receiver: lattice, arguments: [] },
    ]);
    expect(keyed.report).toMatchObject({ opaque: 1 });
  });

  it('should key an offset called without options by the lane default', () => {
    const tier = openKeys();
    const [sphere] = run(tier, [create({ radius: 1 })]).results as Facade[];
    const offset = { operation: 'Voxels.offset', receiver: sphere!, arguments: [] };
    expect(run(tier, [create({ radius: 1 }), offset]).report).toMatchObject({ hits: 1, misses: 1 });
    expect(run(tier, [create({ radius: 1 }), offset]).report).toMatchObject({ hits: 2, misses: 0 });
  });

  it('should bind only a facade a metadata getter hands out', () => {
    const tier = openKeys();
    const handle = tier.begin({ key: sessionKey, pico: session, lane: 'fast', version: 'test' });
    handle.read(session as unknown as Facade, 'metadata', undefined);
    handle.endMain();
    expect(handle.end()).toMatchObject({ entries: 0 });
  });

  it('should report a resident session whose dispose throws when it drops it', () => {
    const tier = createOperationTier({ capacity: 1 });
    tier.adopt(sessionKey, {
      dispose: () => {
        throw new Error('teardown failed');
      },
    } as unknown as Pico);
    expect(tier.drop()).toBe(false);
    expect(tier.sessions()).toEqual([]);
  });
});
