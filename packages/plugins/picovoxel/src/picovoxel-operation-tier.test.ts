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
/** Each wrapped facade's own methods, as the kernel keeps them for the tier's stand-ins. */
const originals = new WeakMap<Readonly<Record<string, unknown>>, Map<string, (...arguments_: unknown[]) => unknown>>();
const unrouted = (facade: Readonly<Record<string, unknown>>, name: string) => originals.get(facade)!.get(name)!;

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
    const own = new Map<string, (...arguments_: unknown[]) => unknown>();
    originals.set(facade, own);
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(facade))) {
      const method: unknown = descriptor.value;
      if (name !== 'dispose' && typeof method === 'function') {
        own.set(name, method as (...arguments_: unknown[]) => unknown);
        const operation = `${kind}.${name}`;
        facade[name] = (...arguments_: unknown[]): unknown => {
          const current = route.build!;
          if (current.internal()) {
            return wrap((method as (...a: unknown[]) => unknown).apply(facade, arguments_));
          }
          route.calls.push(operation);
          return wrap(
            current.call({
              operation,
              receiver: facade,
              arguments: arguments_,
              invoke: (args) => wrap((method as (...a: unknown[]) => unknown).apply(facade, args)),
            }),
          );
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
    expect(tier.entries(key).map(({ voxels }) => voxels.lane)).toEqual(['exact']);
    expect(tier.entries('serial|exact|0.5')).toEqual([]);
    tier.drop('multi');
    expect(tier.session(key)).toBe(pico);
    tier.drop('serial');
    expect(tier.session(key)).toBeUndefined();
    expect(() => tier.begin({ key, pico, lane: 'fast', version: 'test' })).toThrow(/no resident session/u);
    pico.dispose();
  });
});

describe('fast-to-exact sharing', () => {
  const exactKey = residentSessionKey({ artifact: 'serial', lane: 'exact', voxelSize: 0.5 });

  /** A tier with a fast and an exact session on one runtime, as a serial host holds them. */
  const openPair = async (donorRuntime: PicoRuntime = runtime) => {
    const tier = createOperationTier({ capacity: 2 ** 30, unrouted });
    const fast = await donorRuntime.createPico({ voxelSize: 0.5, lane: 'fast', memoryWarningBytes: 0 });
    const exact = await runtime.createPico({ voxelSize: 0.5, lane: 'exact', memoryWarningBytes: 0 });
    tier.adopt(key, fast);
    tier.adopt(exactKey, exact);
    return { tier, fast, exact };
  };

  /** One exact build on the pair's exact session. */
  const exactBuild = <Result>(tier: OperationTier, exact: Pico, model: (pico: Pico) => Result) => {
    const calls: string[] = [];
    const handle = tier.begin({ key: exactKey, pico: exact, lane: 'exact', version: 'test' });
    const result = model(instrument(handle, calls)(exact));
    handle.endMain();
    return { result, handle, calls };
  };

  /**
   * Make every timed call look `step` milliseconds long: a large step makes each recorded entry worth a copy, a zero
   * step makes every copy cost more than the time it would replace.
   */
  const clock = (step: number) => {
    let now = 0;
    return vi.spyOn(performance, 'now').mockImplementation(() => {
      now += step;
      return now;
    });
  };

  /** The reference: the same model built in a fresh exact session. */
  const reference = async <Result>(model: (pico: Pico) => Result): Promise<Result> => {
    const fresh = await runtime.createPico({ voxelSize: 0.5, lane: 'exact', memoryWarningBytes: 0 });
    try {
      return model(fresh);
    } finally {
      fresh.dispose();
    }
  };

  const hash = (voxels: Voxels): string => voxels.gridHash().hash;

  it('should serve an exact build from the fast session, copying only the grid it returns', async () => {
    const timer = clock(1e9);
    const { tier, fast, exact } = await openPair();
    build(tier, fast, (session) => holes(session, 3));
    const { result, handle, calls } = exactBuild(tier, exact, (session) => holes(session, 3));
    // The author's calls are counted as they were made, as in the fast build.
    expect([...calls]).toEqual(build(tier, fast, (session) => holes(session, 3)).calls);
    route.build = handle;
    // Every call returned a stand-in; nothing ran in the exact session yet.
    expect(exact.allocated.voxels).toBe(0);
    expect(result.lane).toBe('exact');
    expect(exact.allocated.voxels).toBe(0);
    expect(hash(result)).toBe(await reference((session) => hash(holes(session, 3))));
    expect(handle.end()).toMatchObject({
      hits: 0,
      misses: 0,
      served: 5,
      declined: 0,
      copied: 1,
      refusedTainted: 0,
      entries: 1,
    });
    // The copied grid is an entry of the exact session: the next exact build hits it without a donor.
    const again = exactBuild(tier, exact, (session) => holes(session, 3));
    expect(again.handle.end()).toMatchObject({ hits: 1, served: 4, copied: 0 });
    timer.mockRestore();
    fast.dispose();
    exact.dispose();
  });

  it('should recompute a grid whose copy would cost more than the time it stands for, and count it declined', async () => {
    const timer = clock(0);
    const { tier, fast, exact } = await openPair();
    build(tier, fast, (session) => holes(session, 3));
    const { result, handle } = exactBuild(tier, exact, (session) => hash(holes(session, 3)));
    expect(result).toBe(await reference((session) => hash(holes(session, 3))));
    expect(handle.end()).toMatchObject({ misses: 0, served: 0, declined: 5, copied: 0, entries: 5 });
    timer.mockRestore();
    fast.dispose();
    exact.dispose();
  });

  it('should copy between runtimes, from a fast session on the multi artifact', async () => {
    const timer = clock(1e9);
    const { createPicoRuntime } = await import('picovoxel/multi');
    const multi = await createPicoRuntime();
    const { tier, fast, exact } = await openPair(multi);
    build(tier, fast, (session) => holes(session, 3));
    const { result, handle } = exactBuild(tier, exact, (session) => hash(holes(session, 3)));
    expect(result).toBe(await reference((session) => hash(holes(session, 3))));
    expect(handle.end()).toMatchObject({ served: 5, copied: 1 });
    timer.mockRestore();
    fast.dispose();
    exact.dispose();
    multi.dispose();
  });

  it('should run the tainted offset family in the exact session and serve what is untainted', async () => {
    const timer = clock(1e9);
    const { tier, fast, exact } = await openPair();
    const model = (session: Pico) => {
      const sphere = session.createVoxels({ shape: 'sphere', radius: 4 });
      return [sphere.offset({ distance: 0.5 }), sphere.offset({ distance: 1, fastRenorm: false })];
    };
    build(tier, fast, model);
    const { result, handle } = exactBuild(tier, exact, (session) => model(session).map((voxels) => hash(voxels)));
    expect(result).toEqual(await reference((session) => model(session).map((voxels) => hash(voxels))));
    // The default offset keys `fastRenorm` on in the fast session and off here, so it runs; the explicit one is shared.
    expect(handle.end()).toMatchObject({ misses: 1, served: 2, refusedTainted: 0 });
    timer.mockRestore();
    fast.dispose();
    exact.dispose();
  });

  it('should hand a repeated key the same stand-in, and serve nothing from another voxel size', async () => {
    const timer = clock(1e9);
    const { tier, fast, exact } = await openPair();
    const coarse = await runtime.createPico({ voxelSize: 1, lane: 'fast', memoryWarningBytes: 0 });
    const coarseKey = residentSessionKey({ artifact: 'serial', lane: 'fast', voxelSize: 1 });
    tier.adopt(coarseKey, coarse);
    const sphere = (session: Pico) => session.createVoxels({ shape: 'sphere', radius: 4 });
    const handle = tier.begin({ key: coarseKey, pico: coarse, lane: 'fast', version: 'test' });
    sphere(instrument(handle, [])(coarse));
    handle.endMain();
    handle.end();
    const missed = exactBuild(tier, exact, sphere);
    expect(missed.handle.end()).toMatchObject({ misses: 1, served: 0 });
    build(tier, fast, (session) => sphere(session).offset({ distance: 1, fastRenorm: false }));
    const repeated = exactBuild(tier, exact, (session) => {
      const first = sphere(session).offset({ distance: 1, fastRenorm: false });
      return first === sphere(session).offset({ distance: 1, fastRenorm: false });
    });
    expect(repeated.result).toBe(true);
    expect(repeated.handle.end()).toMatchObject({ hits: 3, served: 1, copied: 0 });
    timer.mockRestore();
    coarse.dispose();
    fast.dispose();
    exact.dispose();
  });

  it('should never make an entry of a served grid whose raw handle or metadata the author reaches', async () => {
    const timer = clock(1e9);
    const { tier, fast, exact } = await openPair();
    const sphere = (session: Pico) => session.createVoxels({ shape: 'sphere', radius: 4 });
    build(tier, fast, sphere);
    // A handle read after the copy evicts the copied entry.
    const read = exactBuild(tier, exact, (session) => typeof sphere(session).handle);
    expect(read.result).toBe('bigint');
    expect(read.handle.end()).toMatchObject({ served: 1, copied: 1, entries: 0, evictions: 1 });
    // A metadata write before anything materialized the grid: the copy is the build's own and goes with it.
    const written = exactBuild(tier, exact, (session) => {
      const served = sphere(session);
      const { metadata } = served;
      metadata.set('note', 'authored');
      return served.volume > 0;
    });
    expect(written.result).toBe(true);
    expect(written.handle.end()).toMatchObject({ served: 1, entries: 0 });
    expect(exact.allocated.voxels).toBe(0);
    timer.mockRestore();
    fast.dispose();
    exact.dispose();
  });

  it('should mutate a private copy of a served grid and never the entry it came from', async () => {
    const timer = clock(1e9);
    const { tier, fast, exact } = await openPair();
    const sphere = (session: Pico) => session.createVoxels({ shape: 'sphere', radius: 4 });
    build(tier, fast, sphere);
    const { handle } = exactBuild(tier, exact, (session) => {
      sphere(session).densifyInterior();
    });
    expect(handle.end()).toMatchObject({ served: 1, copied: 1, entries: 0 });
    expect(exact.allocated.voxels).toBe(0);
    expect(fast.allocated.voxels).toBe(1);
    timer.mockRestore();
    fast.dispose();
    exact.dispose();
  });

  it('should hand a served grid to a call that takes it inside an option object', async () => {
    const timer = clock(1e9);
    const { tier, fast, exact } = await openPair();
    const sphere = (session: Pico) => session.createVoxels({ shape: 'sphere', radius: 4 });
    build(tier, fast, sphere);
    const { result, handle } = exactBuild(tier, exact, (session) => {
      const field = session.createScalarField({ from: sphere(session) });
      return field.bounds().min.length;
    });
    expect(result).toBe(3);
    expect(handle.end()).toMatchObject({ served: 1, copied: 1, entries: 1 });
    timer.mockRestore();
    fast.dispose();
    exact.dispose();
  });

  it('should keep a consumed receiver for a recompute and release it with the build', async () => {
    const timer = clock(0);
    const { tier, fast, exact } = await openPair();
    const model = (session: Pico) =>
      session
        .createVoxels({ shape: 'sphere', radius: 4 })
        .clone()
        .offset({ distance: 1, fastRenorm: false, consume: true });
    build(tier, fast, model);
    const { result, handle } = exactBuild(tier, exact, (session) => hash(model(session)));
    expect(result).toBe(await reference((session) => hash(model(session))));
    expect(handle.end()).toMatchObject({ declined: 2, served: 0 });
    expect(exact.allocated.voxels).toBe(2);
    timer.mockRestore();
    fast.dispose();
    exact.dispose();
  });

  it('should refuse a served grid that outlives its build unmaterialized', async () => {
    const timer = clock(1e9);
    const { tier, fast, exact } = await openPair();
    const sphere = (session: Pico) => session.createVoxels({ shape: 'sphere', radius: 4 });
    build(tier, fast, sphere);
    const { result, handle } = exactBuild(tier, exact, sphere);
    handle.end();
    expect(tier.identity(result)).toBeUndefined();
    expect(() => result.bounds()).toThrow(/after its build ended/u);
    timer.mockRestore();
    fast.dispose();
    exact.dispose();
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

  describe('fast-to-exact sharing', () => {
    const fastSession = { dispose: vi.fn() } as unknown as Pico;
    const exactSession = { dispose: vi.fn() } as unknown as Pico;
    const fastKey = residentSessionKey({ artifact: 'multi', lane: 'fast', voxelSize: 1 });
    const exactKey = residentSessionKey({ artifact: 'serial', lane: 'exact', voxelSize: 1 });
    /** A stand-in grid: a facade with a size, a provenance and one method. */
    const grid = (lane: 'exact' | 'fast'): Facade => ({
      memUsage: 8,
      get lane() {
        return lane;
      },
      union: vi.fn(() => 'union'),
      dispose: vi.fn(),
    });
    const pair = (unroutedLookup?: typeof unrouted): OperationTier => {
      const tier = createOperationTier({ capacity: 2 ** 30, ...(unroutedLookup ? { unrouted: unroutedLookup } : {}) });
      tier.adopt(fastKey, fastSession);
      tier.adopt(exactKey, exactSession);
      return tier;
    };
    const create = (receiver: Pico): Omit<FacadeCall, 'invoke'> => ({
      operation: 'Pico.createVoxels',
      receiver: receiver as unknown as Facade,
      arguments: [{ radius: 1 }],
    });
    /** Fill the fast session with one grid of the given provenance. */
    const donate = (tier: OperationTier, lane: 'exact' | 'fast'): void => {
      const handle = tier.begin({ key: fastKey, pico: fastSession, lane: 'fast', version: 'test' });
      handle.call({ ...create(fastSession), invoke: () => grid(lane) });
      handle.endMain();
      handle.end();
    };

    it('should run a call whose fast entry carries fast provenance, and count the refusal', () => {
      const tier = pair();
      donate(tier, 'fast');
      const handle = tier.begin({ key: exactKey, pico: exactSession, lane: 'exact', version: 'test' });
      handle.call({ ...create(exactSession), invoke: () => grid('exact') });
      handle.endMain();
      expect(handle.end()).toMatchObject({ misses: 1, served: 0, refusedTainted: 1 });
    });

    it('should replace stand-ins nested in arrays and option records, and leave everything else as it is', () => {
      const timer = vi.spyOn(performance, 'now').mockReturnValue(0);
      const tier = pair();
      donate(tier, 'exact');
      const handle = tier.begin({ key: exactKey, pico: exactSession, lane: 'exact', version: 'test' });
      const recomputed = grid('exact');
      const stand = handle.call({ ...create(exactSession), invoke: () => recomputed }) as Facade;
      let deep: unknown = stand;
      for (let level = 0; level < 10; level++) {
        deep = [deep];
      }
      const plain = { plain: 1 };
      const numbers = [2];
      const map = new Map();
      const query = vi.fn((values: unknown[]) => values);
      const received = handle.call({
        operation: 'Voxels.bounds',
        receiver: grid('exact'),
        arguments: [[stand, 1], { from: stand }, plain, numbers, map, deep, stand],
        invoke: query,
      }) as unknown[];
      expect(received.slice(0, 6)).toEqual([[recomputed, 1], { from: recomputed }, plain, numbers, map, deep]);
      expect(received[2]).toBe(plain);
      expect(received[3]).toBe(numbers);
      expect(received[6]).toBe(recomputed);
      handle.endMain();
      expect(handle.end()).toMatchObject({ served: 0, declined: 1, entries: 1 });
      timer.mockRestore();
    });

    it('should delegate a stand-in method to its grid as the grid carries it without an unrouted lookup', () => {
      const timer = vi.spyOn(performance, 'now').mockReturnValue(0);
      const tier = pair();
      donate(tier, 'exact');
      const handle = tier.begin({ key: exactKey, pico: exactSession, lane: 'exact', version: 'test' });
      const recomputed = grid('exact');
      const stand = handle.call({ ...create(exactSession), invoke: () => recomputed }) as Facade;
      expect((stand['union'] as () => unknown)()).toBe('union');
      expect(recomputed['union']).toHaveBeenCalledOnce();
      handle.endMain();
      handle.end();
      timer.mockRestore();
    });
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
