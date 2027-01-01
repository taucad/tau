// @vitest-environment node
/* oxlint-disable eslint/no-await-in-loop -- builds run in order: each one's cache history is the next one's input. */
/**
 * Live operation tier (audit R6, R7) against the real Replicad library and OpenCASCADE: keying, occurrence,
 * alias hits, reusable failures, generation decay and the entry cap, finder closures, and the off path (I2).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as replicad from 'replicad';
import type { OperationRequest, Shape3D } from 'replicad';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initOcct, wrapOcForExceptions } from '@taucad/occt-core';
import { loadReplicadSingleWasm } from '#replicad-wasm-single-loader.js';
import { createOperationTier } from '#live-tier/operation-tier.js';
import type { OperationTier, OperationTierOptions } from '#live-tier/operation-tier.js';
import { createLiveTier, installOperationTier } from '#live-tier/live-tier.js';

vi.setConfig({ testTimeout: 60_000 });

const library = { ...replicad };

beforeAll(async () => {
  const raw = await initOcct(
    new URL(import.meta.resolve('replicad-opencascadejs/wasm')).href,
    await loadReplicadSingleWasm(),
  );
  replicad.setOC(wrapOcForExceptions(raw));
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

/** Runs one build of `model` with `tier` installed and returns what it returned. */
const buildWith = (tier: OperationTier, model: () => unknown, outcome: 'delivered' | 'failed'): unknown => {
  const endBuild = installOperationTier(library, tier);
  let ended: 'delivered' | 'failed' = 'failed';
  try {
    const result = model();
    ended = outcome;
    return result;
  } finally {
    endBuild(ended);
  }
};
const build = async <T>(tier: OperationTier, model: () => T): Promise<T> => buildWith(tier, model, 'delivered') as T;

const brep = (shape: { serialize(): string }): string => shape.serialize();

/**
 * What a render delivers from a shape: its triangles, normals, face ranges and edge lines. Under eviction a kept
 * operand can carry pcurves an earlier destructive boolean added in place (catalogue N7), so its B-rep text may
 * differ from reuse off while the delivered geometry does not.
 */
const delivered = (shape: Shape3D): string => {
  const mesh = shape.mesh({ tolerance: 0.01, angularTolerance: 0.1 });
  const edges = shape.meshEdges({ tolerance: 0.01, angularTolerance: 0.1 });
  return JSON.stringify([
    [...mesh.vertices],
    [...mesh.triangles],
    [...mesh.normals],
    mesh.faceGroups.map(({ start, count }) => [start, count]),
    [...edges.lines],
  ]);
};

const tierWith = (options: Partial<Omit<OperationTierOptions, 'library'>> = {}): OperationTier =>
  createOperationTier({ library, ...options });

/** A bracket: a sketched plate, a fused boss, a cut hole and a fillet chosen by a declarative finder. */
const bracket = (size: number): Shape3D => {
  const plate = replicad
    .drawRoundedRectangle(size * 4, size * 2, 2)
    .sketchOnPlane()
    .extrude(size / 2);
  const boss = replicad.makeCylinder(size / 2, size, [0, 0, 0], [0, 0, 1]);
  const hole = replicad.makeCylinder(size / 5, size * 3, [size, 0, -size], [0, 0, 1]);
  return plate
    .fuse(boss)
    .cut(hole)
    .fillet(0.5, (edges) => edges.inPlane('XY', 0));
};

describe('live operation tier', () => {
  describe('keys and hits', () => {
    it('should hand a repeated build the geometry a build without the tier computes', async () => {
      const reference = brep(bracket(10));
      const tier = tierWith();

      const first = await build(tier, () => bracket(10));
      const missed = tier.stats();
      const second = await build(tier, () => bracket(10));
      const hit = tier.stats();

      expect(brep(first)).toBe(reference);
      expect(brep(second)).toBe(reference);
      expect(missed).toMatchObject({ hits: 0, opaque: 0 });
      expect(missed.misses).toBeGreaterThan(0);
      expect(hit).toMatchObject({ misses: 0, opaque: 0, hits: missed.misses });
      tier.dispose();
    });

    it('should recompute only the calls a changed value reaches', async () => {
      const tier = tierWith();
      const placed = (offset: number) => () =>
        replicad.drawRoundedRectangle(40, 20, 2).sketchOnPlane().extrude(5).translate([offset, 0, 0]);
      await build(tier, placed(10));
      const reference = brep(placed(20)());

      const changed = await build(tier, placed(20));

      expect(brep(changed)).toBe(reference);
      // The drawing, its sketch and the extrusion hit; only the translation the edit reaches recomputes.
      expect(tier.stats()).toMatchObject({ hits: 3, misses: 1 });
      tier.dispose();
    });

    // Replicad's booleans store curves on the edges they share with an operand, also on a hit (an alias of a retained
    // operand). Since 1.2.1-taulabs.5 they are curves that a later boolean on that operand stores as well, so here it
    // holds as many as with reuse off (N7). Before, it held eight more.
    it('should build from a retained operand what reuse off builds after a boolean used it (N7)', async () => {
      const tier = tierWith();
      const fused = () =>
        replicad
          .drawRoundedRectangle(40, 20, 2)
          .sketchOnPlane()
          .extrude(5)
          .fuse(replicad.makeCylinder(5, 12, [0, 0, 0], [0, 0, 1]));
      const curves = (shape: { serialize(): string }): string | undefined => /Curve2ds (\d+)/u.exec(brep(shape))?.[1];
      const reference = curves(fused());
      // `bracket(10)` builds the same plate, fuses, cuts and fillets it.
      await build(tier, () => bracket(10));

      const changed = await build(tier, fused);

      expect({ reference, changed: curves(changed) }).toStrictEqual({ reference: '46', changed: '46' });
      tier.dispose();
    });

    it('should key the n-th call of one lineage as its own entry', async () => {
      const tier = tierWith();
      const twice = () => [replicad.makeBaseBox(10, 10, 10), replicad.makeBaseBox(10, 10, 10)] as const;
      await build(tier, twice);
      expect(tier.stats()).toMatchObject({ misses: 2, stored: 2, hits: 0 });

      const [first, second] = await build(tier, twice);

      expect(tier.stats()).toMatchObject({ hits: 2, misses: 0 });
      // Two occurrences stay two native shapes, as they are without the tier.
      // oxlint-disable-next-line new-cap -- OCCT exposes callable C++ PascalCase methods.
      expect(first.wrapped.IsSame(second.wrapped)).toBe(false);
      tier.dispose();
    });

    it('should hand each hit a fresh alias the caller may delete', async () => {
      const tier = tierWith();
      const box = () => replicad.makeBaseBox(10, 20, 30);
      const volume = replicad.measureVolume(box());
      await build(tier, box);

      const hit = await build(tier, box);
      hit.delete();
      const again = await build(tier, box);

      expect(tier.stats()).toMatchObject({ hits: 1 });
      expect(replicad.measureVolume(again)).toBeCloseTo(volume, 9);
      tier.dispose();
    });

    it('should key a declarative finder by the clauses its closure records', async () => {
      const filleted = (top: boolean) =>
        replicad.makeBaseBox(40, 30, 20).fillet(2, (edges) => edges.inPlane('XY', top ? 20 : 0));
      const reference = { top: brep(filleted(true)), bottom: brep(filleted(false)) };
      const tier = tierWith();

      const results: string[] = [];
      for (const top of [true, false, true, false]) {
        results.push(brep(await build(tier, () => filleted(top))));
      }

      expect(results).toStrictEqual([reference.top, reference.bottom, reference.top, reference.bottom]);
      expect(reference.top).not.toBe(reference.bottom);
      tier.dispose();
    });

    it('should key a predicate finder by the selection it made', async () => {
      const filleted = (high: number) =>
        replicad
          .makeBaseBox(40, 30, 20)
          .fillet(2, (edges) => edges.when(({ element }) => element.boundingBox.center[2] > high));
      const reference = { upper: brep(filleted(15)), lower: brep(filleted(-1)) };
      const tier = tierWith();

      const results: string[] = [];
      for (const high of [15, -1, 15]) {
        results.push(brep(await build(tier, () => filleted(high))));
      }

      expect(results).toStrictEqual([reference.upper, reference.lower, reference.upper]);
      expect(tier.stats().hits).toBeGreaterThan(0);
      tier.dispose();
    });
  });

  describe('failures', () => {
    const impossibleFillet = () => replicad.makeBaseBox(10, 10, 10).fillet(20);

    it('should reuse a deterministic failure without running the operation again', async () => {
      const tier = tierWith();
      const fresh = await build(tier, impossibleFillet).catch((error: unknown) => error);
      const reused = await build(tier, impossibleFillet).catch((error: unknown) => error);

      expect(fresh).toBeInstanceOf(Error);
      expect(reused).toBeInstanceOf((fresh as Error).constructor);
      expect((reused as Error).message).toBe((fresh as Error).message);
      expect(reused).not.toBe(fresh);
      expect(tier.stats()).toMatchObject({ failureHits: 1, misses: 0 });
      tier.dispose();
    });

    const request = (compute: () => unknown, deterministicErrors: boolean): OperationRequest<unknown> => ({
      op: 'Shape.fillet',
      effect: 'pure',
      receiver: undefined,
      args: [1],
      resolved: [1],
      deterministicErrors,
      compute,
    });
    const twice = async (error: unknown, deterministicErrors: boolean): Promise<number> => {
      const tier = tierWith();
      const compute = vi.fn(() => {
        throw error;
      });
      for (let round = 0; round < 2; round++) {
        await build(tier, () => tier.cache.operation(request(compute, deterministicErrors))).catch(() => undefined);
      }
      tier.dispose();
      return compute.mock.calls.length;
    };

    class Aborted extends Error {
      public override readonly name = 'RenderAbortedError';
    }

    it.each([
      ['an operation without deterministic errors', new Error('failed'), false],
      ['a cancellation', new Aborted('superseded'), true],
      ['a resource error', new RangeError('Maximum call stack size exceeded'), true],
      ['a trap', new WebAssembly.RuntimeError('unreachable'), true],
      ['a use of a deleted value', new Error('This object has been deleted'), true],
    ])('should run the operation again after %s', async (_case, error, deterministicErrors) => {
      expect(await twice(error, deterministicErrors)).toBe(2);
    });

    it('should hold its own reference to a native exception until it evicts the failure', async () => {
      const oc = library.getOC() as unknown as Record<string, (error: unknown) => void>;
      const increment = vi.spyOn(oc, 'incrementExceptionRefcount').mockImplementation(() => undefined);
      const decrement = vi.spyOn(oc, 'decrementExceptionRefcount').mockImplementation(() => undefined);
      const exception = new WebAssembly.Exception(new WebAssembly.Tag({ parameters: [] }), []);
      const tier = tierWith();
      const compute = vi.fn(() => {
        // oxlint-disable-next-line typescript/only-throw-error -- OpenCASCADE throws native exceptions, not errors.
        throw exception;
      });

      for (let round = 0; round < 3; round++) {
        await build(tier, () => tier.cache.operation(request(compute, true))).catch(() => undefined);
      }
      expect(compute).toHaveBeenCalledTimes(1);
      expect(increment.mock.calls).toStrictEqual([[exception]]);
      expect(decrement).not.toHaveBeenCalled();

      tier.dispose();
      expect(decrement.mock.calls).toStrictEqual([[exception]]);
    });
  });

  describe('retention', () => {
    const deletions = () => vi.spyOn(replicad.WrappingObj.prototype, 'delete');

    it('should evict entries unused for the decay window and delete what each owned once', async () => {
      const tier = tierWith({ decayGenerations: 2 });
      await build(tier, () => bracket(10));
      const { entries } = tier.stats();
      const deleted = deletions();

      await build(tier, () => bracket(11));
      expect(tier.stats().evicted).toBe(0);
      await build(tier, () => bracket(12));
      const { evicted } = tier.stats();
      const owned = deleted.mock.contexts as Array<{ readonly wrapped: unknown }>;

      expect(evicted).toBe(entries);
      // Each evicted entry deleted its alias (more than one wrapper for a sketch), and no wrapper twice.
      expect(owned.length).toBeGreaterThanOrEqual(evicted);
      expect(new Set(owned).size).toBe(owned.length);
      for (const wrapper of owned) {
        expect(() => wrapper.wrapped).toThrow('This object has been deleted');
      }
      tier.dispose();
    });

    it('should keep what the last builds used', async () => {
      const tier = tierWith({ decayGenerations: 3 });
      for (const size of [10, 11, 12]) {
        await build(tier, () => bracket(size));
      }
      await build(tier, () => bracket(10));

      expect(tier.stats()).toMatchObject({ misses: 0, evicted: 0 });
      tier.dispose();
    });

    it('should keep no more entries than its cap and still build correctly', async () => {
      const reference = brep(bracket(10));
      const tier = tierWith({ entryCap: 3 });

      const first = await build(tier, () => bracket(10));
      const second = await build(tier, () => bracket(10));

      expect(tier.stats().entries).toBeLessThanOrEqual(3);
      expect(tier.stats().evicted).toBeGreaterThan(0);
      expect([brep(first), brep(second)]).toStrictEqual([reference, reference]);
      tier.dispose();
    });

    it('should evict nothing but the cap after a failed build', async () => {
      const tier = tierWith({ decayGenerations: 1 });
      await build(tier, () => bracket(10));
      const { entries } = tier.stats();

      buildWith(tier, () => bracket(11), 'failed');
      buildWith(tier, () => bracket(12), 'failed');

      expect(tier.stats().evicted).toBe(0);
      await build(tier, () => bracket(10));
      expect(tier.stats()).toMatchObject({ misses: 0, hits: entries });
      tier.dispose();
    });

    it('should estimate each entry, keep the shared byte budget, and evict what it no longer fits', async () => {
      const reference = delivered(bracket(10));
      const budget = { limit: Number.POSITIVE_INFINITY, used: 0 };
      const unbounded = tierWith({ byteBudget: budget });
      await build(unbounded, () => bracket(10));
      const full = unbounded.stats();
      expect(full.bytes).toBeGreaterThan(0);
      expect(budget.used).toBe(full.bytes);
      unbounded.dispose();
      expect(budget.used).toBe(0);

      // Half of what one build keeps: pressure evicts least recently used entries without live dependents.
      const tight = { limit: full.bytes / 2, used: 0 };
      const tier = tierWith({ byteBudget: tight });
      const deleted = deletions();
      const first = await build(tier, () => bracket(10));
      const second = await build(tier, () => bracket(10));

      expect(tier.stats().bytes).toBe(tight.used);
      expect(tight.used).toBeLessThanOrEqual(tight.limit);
      expect(tier.stats().evicted).toBeGreaterThan(0);
      expect(deleted).toHaveBeenCalled();
      expect([delivered(first), delivered(second)]).toStrictEqual([reference, reference]);
      tier.dispose();
      expect(tight.used).toBe(0);
    });

    it('should relieve the shared budget from another tier on demand', async () => {
      const budget = { limit: Number.POSITIVE_INFINITY, used: 0 };
      const older = tierWith({ byteBudget: budget });
      await build(older, () => bracket(10));
      const kept = budget.used;

      Object.assign(budget, { limit: kept / 4 });
      older.relieve();

      expect(budget.used).toBeLessThanOrEqual(kept / 4);
      expect(older.stats().evicted).toBeGreaterThan(0);
      older.dispose();
    });

    it('should replay a held build after later builds and a full lineage table, and not once it is dropped', async () => {
      const tier = tierWith({ decayGenerations: 1, lineageCap: 1 });
      await build(tier, () => bracket(10));
      const held = tier.lastStream()!;
      const { entries } = tier.stats();
      tier.hold(held);
      tier.hold(held);
      for (const size of [11, 12, 13]) {
        await build(tier, () => bracket(size));
      }
      tier.drop(held);
      await build(tier, () => bracket(14));
      expect(tier.canReplay(held)).toBe(true);

      tier.beginReplay(held);
      const previous = replicad.setOperationCache(tier.cache);
      bracket(10);
      replicad.setOperationCache(previous);
      expect(tier.endReplay()).toEqual({ keyed: entries, hits: entries, computed: 0 });

      tier.drop(held);
      tier.drop(held);
      await build(tier, () => bracket(15));
      await build(tier, () => bracket(16));
      expect(tier.canReplay(held)).toBe(false);
      expect(tier.stats().entries).toBe(entries);
      tier.dispose();
    });

    it('should give up a held build of one document for the builds of another, and nothing its last builds used', async () => {
      const probe = tierWith();
      await build(probe, () => bracket(10));
      const one = probe.stats();
      probe.dispose();
      // Room for eight builds: four of the first document are more than half with the second's.
      const tiers = createLiveTier<unknown>({
        library,
        decayGenerations: 1,
        byteBudget: one.bytes * 8,
        releaseScene: () => undefined,
      });
      const first = tiers.forEntry('first.ts').operations;
      const streams = [];
      for (const size of [10, 11, 12, 13, 14, 15]) {
        await build(first, () => bracket(size));
        streams.push(first.lastStream()!);
        first.hold(streams.at(-1)!);
      }
      expect(streams.every((stream) => first.canReplay(stream))).toBe(true);

      await build(tiers.forEntry('second.ts').operations, () => bracket(20));
      expect(tiers.budget.used).toBeLessThanOrEqual(one.bytes * 5);
      expect(first.canReplay(streams[0])).toBe(false);
      expect(first.canReplay(streams.at(-1))).toBe(true);
      tiers.dispose();
      expect(tiers.budget.used).toBe(0);
    });

    it('should cost a retained value with the estimator it is given', async () => {
      const estimateBytes = vi.fn(() => 100);
      const tier = tierWith({ estimateBytes });
      await build(tier, () => bracket(10));

      expect(tier.stats().bytes).toBe(100 * tier.stats().entries);
      expect(estimateBytes).toHaveBeenCalledTimes(tier.stats().entries);
      tier.dispose();
    });

    it('should delete every alias it owns, once, when disposed', async () => {
      const tier = tierWith();
      await build(tier, () => bracket(10));
      const { entries: stored } = tier.stats();
      const deleted = deletions();

      tier.dispose();
      tier.dispose();

      expect(deleted.mock.contexts.length).toBeGreaterThanOrEqual(stored);
      expect(new Set(deleted.mock.contexts).size).toBe(deleted.mock.contexts.length);
    });
  });

  describe('canonical arguments', () => {
    it('should key imported bytes by their content', async () => {
      const tier = tierWith();
      const compute = vi.fn(() => replicad.makeBaseBox(1, 1, 1));
      const importing = (bytes: Uint8Array<ArrayBuffer>) => () =>
        tier.cache.operation({
          op: 'importSTEP',
          effect: 'pure',
          receiver: undefined,
          args: [bytes],
          resolved: [bytes],
          compute,
        });

      await build(tier, importing(new Uint8Array([1, 2, 3])));
      await build(tier, importing(new Uint8Array([1, 2, 3])));
      await build(tier, importing(new Uint8Array([1, 2, 4])));

      expect(compute).toHaveBeenCalledTimes(2);
      tier.dispose();
    });

    it('should compute an argument it cannot describe and count why', async () => {
      const tier = tierWith();
      class Opaque {
        public get label(): string {
          return 'opaque';
        }
      }
      const compute = vi.fn(() => replicad.makeBaseBox(1, 1, 1));
      const opaque = () => {
        const args = [new Opaque()];
        return tier.cache.operation({
          op: 'makeOpaque',
          effect: 'pure',
          receiver: undefined,
          args,
          resolved: args,
          compute,
        });
      };

      await build(tier, opaque);
      await build(tier, opaque);

      expect(compute).toHaveBeenCalledTimes(2);
      expect(tier.stats()).toMatchObject({ opaque: 1, opaqueReasons: { 'makeOpaque: untracked Opaque': 1 } });
      tier.dispose();
    });

    // Review rev6 S1: an accessor can give the library another value than the one the key read.
    it('should compute an array or object argument with an accessor rather than key it', async () => {
      const tier = tierWith();
      const compute = vi.fn(() => replicad.makeBaseBox(1, 1, 1));
      const withAccessor = <T extends Record<string, unknown> | unknown[]>(value: T, key: string): T =>
        Object.defineProperty(value, key, { enumerable: true, get: () => 1 });
      const call = (argument: unknown) => () => {
        const args = [argument];
        return tier.cache.operation({
          op: 'makeAccessor',
          effect: 'pure',
          receiver: undefined,
          args,
          resolved: args,
          compute,
        });
      };

      for (let round = 0; round < 2; round += 1) {
        await build(tier, call(withAccessor([0, 0, 0], '0')));
        await build(tier, call(withAccessor({ radius: 0 }, 'radius')));
      }

      expect(compute).toHaveBeenCalledTimes(4);
      expect(tier.stats().opaqueReasons).toStrictEqual({ 'makeAccessor: object not plain data': 1 });
      tier.dispose();
    });
  });

  describe('review fixes', () => {
    it('should delete the receiver of a consuming operation on a hit, as the operation does', async () => {
      const tier = tierWith();
      const extruded = () => {
        const sketch = replicad.drawRectangle(10, 20).sketchOnPlane() as InstanceType<typeof replicad.Sketch>;
        return { sketch, solid: sketch.extrude(5) };
      };
      const deleted = (sketch: InstanceType<typeof replicad.Sketch>): boolean => {
        try {
          // oxlint-disable-next-line new-cap -- OCCT exposes callable C++ PascalCase methods.
          return sketch.wire.wrapped.IsNull();
        } catch {
          return true;
        }
      };
      const reference = extruded();
      await build(tier, extruded);

      const hit = await build(tier, extruded);

      expect(tier.stats().hits).toBeGreaterThan(0);
      expect(deleted(hit.sketch)).toBe(deleted(reference.sketch));
      expect(deleted(hit.sketch)).toBe(true);
      tier.dispose();
    });

    it('should key a text operation by the font object the family names when it runs', async () => {
      const fonts = fileURLToPath(new URL('../../node_modules/geist/dist/fonts', import.meta.url));
      const bytes = (path: string): ArrayBuffer => {
        const buffer = readFileSync(join(fonts, path));
        return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
      };
      const titled = async (bold: boolean) => {
        // What user code does: a parameter chooses which font one family name holds.
        await replicad.loadFont(
          bytes(bold ? 'geist-mono/GeistMono-Bold.ttf' : 'geist-sans/Geist-Regular.ttf'),
          'title',
          true,
        );
        return replicad
          .sketchText('Tau', { fontFamily: 'title', fontSize: 10 } as unknown as Parameters<
            typeof replicad.sketchText
          >[1])
          .extrude(2);
      };
      const reference = { regular: brep(await titled(false)), bold: brep(await titled(true)) };
      const tier = tierWith();

      const results: string[] = [];
      for (const bold of [false, true, false]) {
        const end = installOperationTier(library, tier);
        try {
          results.push(brep(await titled(bold)));
        } finally {
          end('delivered');
        }
      }

      expect(reference.regular).not.toBe(reference.bold);
      expect(results).toStrictEqual([reference.regular, reference.bold, reference.regular]);
      tier.dispose();
    });

    it('should build with the tier an element whose owner user code consumed first', async () => {
      const model = () => {
        const box = replicad.makeBaseBox(10, 10, 10);
        const face = box.faces[5]!;
        // `translate` consumes `box` before the face is first used as an argument.
        const placed = box.translate([20, 0, 0]);
        const peg = replicad.drawCircle(2).sketchOnFace(face, 'original').extrude(3);
        return [brep(placed), brep(peg)];
      };
      const reference = model();
      const tier = tierWith();

      expect(await build(tier, model)).toStrictEqual(reference);
      expect(await build(tier, model)).toStrictEqual(reference);
      tier.dispose();
    });

    it('should not record a finder callback that reads the shape it is given', async () => {
      const tier = tierWith();
      const bottom = () => replicad.makeBaseBox(40, 30, 20).fillet(2, (edges) => edges.inPlane('XY', 0));
      const shapeReading = () =>
        replicad
          .makeBaseBox(40, 30, 20)
          .fillet(2, (edges, shape: unknown) => edges.inPlane('XY', shape === undefined ? 0 : 20));
      const reference = brep(shapeReading());
      await build(tier, bottom);

      const result = await build(tier, shapeReading);

      expect(reference).not.toBe(brep(bottom()));
      expect(brep(result)).toBe(reference);
      tier.dispose();
    });

    // Review rev6 R6: the recorder ran the callback once and the library ran it again, so an impure callback was
    // keyed by one selection and built with another.
    it('should build a recorded finder callback with the clauses it recorded, running it once', async () => {
      const model = (first: 'X' | 'Y') => {
        const directions: Array<'X' | 'Y' | 'Z'> = [first, 'Z'];
        return replicad.makeBaseBox(30, 20, 10).fillet(1, (edges) => edges.inDirection(directions.shift() ?? 'Z'));
      };
      const reference = [delivered(model('X')), delivered(model('Y'))];
      const tier = tierWith();

      const results = [delivered(await build(tier, () => model('X'))), delivered(await build(tier, () => model('Y')))];

      expect(reference[0]).not.toBe(reference[1]);
      expect(results).toStrictEqual(reference);
      tier.dispose();
    });

    it('should never evict, at its cap, an entry a kept entry was made from', async () => {
      const model = () => {
        const base = replicad.makeBaseBox(10, 10, 10);
        const moved = base.clone().translate([20, 0, 0]);
        // oxlint-disable-next-line new-cap -- OCCT exposes callable C++ PascalCase methods.
        return { base, moved, shared: moved.wrapped.IsPartner(base.wrapped) };
      };
      const reference = model().shared;
      const tier = tierWith({ entryCap: 1 });
      await build(tier, model);

      const rebuilt = await build(tier, model);

      // At a cap of one the tier keeps the box, which the translated alias was made from, and drops the alias.
      expect(tier.stats()).toMatchObject({ hits: 1, misses: 1, entries: 1 });
      expect(reference).toBe(true);
      expect(rebuilt.shared).toBe(reference);
      tier.dispose();
    });

    it('should key plain-object arguments with keys that cannot collide', async () => {
      const tier = tierWith();
      const compute = vi.fn(() => replicad.makeBaseBox(1, 1, 1));
      const call = (options: Record<string, unknown>) => () =>
        tier.cache.operation({
          op: 'makeOptions',
          effect: 'pure',
          receiver: undefined,
          args: [options],
          resolved: [options],
          compute,
        });

      await build(tier, call({ 'a:1,b': 2 }));
      await build(tier, call({ a: 1, b: 2 }));

      expect(compute).toHaveBeenCalledTimes(2);
      tier.dispose();
    });
  });

  // A finder is keyed by its log only when the seam proves the library made it.
  describe('finder instances keyed by a clause log', () => {
    /** Opaque reasons of one fillet by `new EdgeFinder().inDirection('Z')`, with a seam that logs `log` for it. */
    const reasonsOf = async (log: ReadonlyArray<readonly [string, readonly unknown[], number?]>) => {
      // Cast: a Replicad that declares `finderClauseLog` types each clause's count as required.
      const seam = { ...library, finderClauseLog: () => log } as unknown as typeof library;
      const tier = createOperationTier({ library: seam });
      const endBuild = installOperationTier(seam, tier);
      try {
        replicad.makeBaseBox(30, 20, 10).fillet({ radius: 1, filter: new replicad.EdgeFinder().inDirection('Z') });
      } finally {
        endBuild('delivered');
      }
      const { opaqueReasons } = tier.stats();
      tier.dispose();
      return opaqueReasons;
    };

    it('should key a log whose last filter count is the finder one', async () => {
      expect(await reasonsOf([['inDirection', ['Z'], 1]])).toStrictEqual({});
    });

    it('should leave opaque a log without filter counts or with another count', async () => {
      expect(await reasonsOf([['inDirection', ['Z']]])).toStrictEqual({ 'Shape.fillet: finder log unproven': 1 });
      expect(await reasonsOf([['inDirection', ['Z'], 2]])).toStrictEqual({ 'Shape.fillet: finder log unproven': 1 });
      expect(await reasonsOf([])).toStrictEqual({ 'Shape.fillet: finder log unproven': 1 });
    });

    it('should leave opaque a combinator logged with its callbacks', async () => {
      const callback = (edges: unknown) => edges;
      expect(await reasonsOf([['either', [[callback]], 1]])).toStrictEqual({ 'Shape.fillet: finder combinator': 1 });
      expect(await reasonsOf([['not', [callback], 1]])).toStrictEqual({ 'Shape.fillet: finder combinator': 1 });
    });

    it('should key a combinator by the logs of the finders it built', async () => {
      expect(await reasonsOf([['either', [[['inDirection', ['Z'], 1]]], 1]])).toStrictEqual({});
      expect(await reasonsOf([['either', [[['inDirection', ['Z']]]], 1]])).toStrictEqual({
        'Shape.fillet: finder log unproven': 1,
      });
    });

    it('should leave opaque a plane or vector argument the seam did not snapshot', async () => {
      const vector = new replicad.Vector([0, 0, 1]);
      expect(await reasonsOf([['inDirection', [vector], 1]])).toStrictEqual({
        'Shape.fillet: finder argument untracked': 1,
      });
      expect(await reasonsOf([['inDirection', [[0, 0, 1]], 1]])).toStrictEqual({});
      vector.delete();
    });
  });

  // The seam keys these (`new <Class>` operations, `finderClauseLog`, parametric steps).
  describe('replay gaps of the first corpus census', () => {
    /** A triangle wire, a sketch made with its constructor, and its prism. */
    const prismOfWire = (height: number) => {
      const wire = replicad.assembleWire([
        replicad.makeLine([0, 0, 0], [10, 0, 0]),
        replicad.makeLine([10, 0, 0], [10, 10, 0]),
        replicad.makeLine([10, 10, 0], [0, 0, 0]),
      ]);
      const [edge] = wire.edges;
      const prism = new replicad.Sketch(wire).extrude(height);
      return {
        prism,
        // oxlint-disable-next-line new-cap -- OCCT exposes callable C++ PascalCase methods.
        shared: prism.edges.some((entry) => entry.wrapped.IsPartner(edge!.wrapped)),
      };
    };

    /** Replays the tier's last delivered build of `model` and returns the outcome. */
    const replayOf = (tier: OperationTier, model: () => unknown) => {
      tier.beginReplay();
      const previous = replicad.setOperationCache(tier.cache);
      try {
        model();
      } finally {
        replicad.setOperationCache(previous);
      }
      return tier.endReplay();
    };

    it('should key a sketch made with its constructor, and replay it', async () => {
      const reference = delivered(prismOfWire(5).prism);
      const tier = tierWith();
      const first = await build(tier, () => prismOfWire(5));
      const second = await build(tier, () => prismOfWire(5));

      expect(delivered(first.prism)).toBe(reference);
      expect(delivered(second.prism)).toBe(reference);
      expect(tier.stats()).toMatchObject({ misses: 0, opaque: 0 });
      expect(replayOf(tier, () => prismOfWire(5)).refusal).toBeUndefined();
      tier.dispose();
    });

    it('should evict, under pressure, what a sketch made before the wire it was made from', async () => {
      const reference = prismOfWire(5).shared;
      const budget = { limit: Number.POSITIVE_INFINITY, used: 0 };
      const tier = tierWith({ byteBudget: budget });
      await build(tier, () => prismOfWire(5));
      // One entry must go. The prism lists the wire's entries as parents through its sketch, so it goes first: a kept
      // prism never meets a recomputed wire it shares no edge with.
      budget.limit = budget.used - 1;
      tier.relieve();

      const rebuilt = await build(tier, () => prismOfWire(5));

      expect(reference).toBe(true);
      expect(tier.stats()).toMatchObject({ hits: 4, misses: 1 });
      expect(rebuilt.shared).toBe(true);
      tier.dispose();
    });

    it('should key a compound sketch made with its constructor', async () => {
      const model = () =>
        new replicad.CompoundSketch([
          replicad.drawRectangle(20, 20).sketchOnPlane() as replicad.Sketch,
          replicad.drawCircle(4).sketchOnPlane() as replicad.Sketch,
        ]).extrude(3);
      const reference = delivered(model());
      const tier = tierWith();
      await build(tier, model);
      const rebuilt = await build(tier, model);

      expect(delivered(rebuilt)).toBe(reference);
      expect(tier.stats()).toMatchObject({ misses: 0, opaque: 0 });
      expect(replayOf(tier, model).refusal).toBeUndefined();
      tier.dispose();
    });

    it('should key an empty drawing made with its constructor and fused into', async () => {
      const model = () => {
        let cells = new replicad.Drawing();
        for (const x of [0, 8, 16]) {
          cells = cells.fuse(replicad.drawRectangle(6, 4).translate(x, 0));
        }
        return (cells.sketchOnPlane() as replicad.Sketch).extrude(1);
      };
      const reference = delivered(model());
      const tier = tierWith();
      await build(tier, model);
      const rebuilt = await build(tier, model);

      expect(delivered(rebuilt)).toBe(reference);
      expect(tier.stats()).toMatchObject({ misses: 0, opaque: 0 });
      expect(replayOf(tier, model).refusal).toBeUndefined();
      tier.dispose();
    });

    it('should key a finder instance in an option by its clauses, not its identity', async () => {
      const model = (direction: 'Y' | 'Z') =>
        replicad
          .sketchRectangle(30, 20)
          .extrude(10)
          .fillet({
            radius: 2,
            filter: new replicad.EdgeFinder().inDirection(direction),
          })
          .shell({
            thickness: 1,
            filter: new replicad.FaceFinder().inPlane('XY', 10),
          });
      const reference = {
        z: delivered(model('Z')),
        y: delivered(model('Y')),
      };
      const tier = tierWith();

      const results: string[] = [];
      for (const direction of ['Z', 'Y', 'Z'] as const) {
        results.push(delivered(await build(tier, () => model(direction))));
        expect(tier.stats().opaque).toBe(0);
      }

      expect(results).toStrictEqual([reference.z, reference.y, reference.z]);
      expect(reference.z).not.toBe(reference.y);
      expect(tier.stats().misses).toBe(0);
      expect(replayOf(tier, () => model('Z')).refusal).toBeUndefined();
      tier.dispose();
    });

    it('should leave a finder instance with a predicate opaque', async () => {
      const tier = tierWith();
      await build(tier, () =>
        replicad.makeBaseBox(30, 20, 10).fillet({
          radius: 1,
          filter: new replicad.EdgeFinder().when(() => true),
        }),
      );

      expect(tier.stats().opaqueReasons).toStrictEqual({
        'Shape.fillet: finder not declarative': 1,
      });
      tier.dispose();
    });

    // Review rev5 B1: each finder below makes a selection other than the one an earlier seam's log described, and the tier
    // answered the second build with the first build's geometry.
    describe('should deliver what reuse off delivers for a finder whose log could differ from its selection', () => {
      /** Builds `model` at `first` then `second` in one tier and expects each result to equal its reuse-off build. */
      const expectReuseOff = async <P>(model: (parameter: P) => Shape3D, first: P, second: P) => {
        const reference = { first: delivered(model(first)), second: delivered(model(second)) };
        expect(reference.first).not.toBe(reference.second);
        const tier = tierWith();

        const results = [
          delivered(await build(tier, () => model(first))),
          delivered(await build(tier, () => model(second))),
        ];

        expect(results).toStrictEqual([reference.first, reference.second]);
        tier.dispose();
      };

      it('when a combinator callback reads a closure that changes after the clause ran', async () => {
        await expectReuseOff(
          (first: 'X' | 'Y') => {
            let direction: 'X' | 'Y' | 'Z' = first;
            const filter = new replicad.EdgeFinder().either([(edges) => edges.inDirection(direction)]);
            direction = 'Z';
            return replicad.makeBaseBox(30, 20, 10).fillet({ radius: 1, filter });
          },
          'X',
          'Y',
        );
      });

      it('when a plane argument changes after the clause ran', async () => {
        await expectReuseOff(
          (height: number) => {
            const plane = new replicad.Plane([0, 0, height], [1, 0, 0], [0, 0, 1]);
            const filter = new replicad.EdgeFinder().inPlane(plane);
            plane.origin = new replicad.Vector([0, 0, 10]);
            return replicad.makeBaseBox(30, 20, 10).fillet({ radius: 1, filter });
          },
          10,
          0,
        );
      });

      it('when a clause is called on it inside another finder combinator callback', async () => {
        await expectReuseOff(
          (filtered: boolean) => {
            const filter = new replicad.EdgeFinder().inDirection('X');
            new replicad.EdgeFinder().and([
              (edges) => {
                if (filtered) {
                  filter.inPlane('XY', 10);
                }
                return edges;
              },
            ]);
            return replicad.makeBaseBox(30, 20, 10).fillet({ radius: 1, filter });
          },
          false,
          true,
        );
      });

      // Review rev6: a finder whose selection depends on something its log does not show.
      /** A finder `shouldKeep` that also requires the edge to start above z = 5. */
      const keepTop = (finder: replicad.EdgeFinder): replicad.EdgeFinder => {
        const keep = finder.shouldKeep.bind(finder);
        finder.shouldKeep = (edge) => {
          const point = edge.startPoint;
          const { z } = point;
          point.delete();
          return keep(edge) && z > 5;
        };
        return finder;
      };

      it('when it is a subclass that overrides shouldKeep (rev6 R1)', async () => {
        class AtHeight extends replicad.EdgeFinder {
          private readonly height: number;
          public constructor(height: number) {
            super();
            this.height = height;
          }
          public override shouldKeep(edge: replicad.Edge): boolean {
            const point = edge.startPoint;
            const { z } = point;
            point.delete();
            return super.shouldKeep(edge) && Math.abs(z - this.height) < 1e-6;
          }
        }
        await expectReuseOff(
          (height: number) => {
            // A subclass's `this`-typed clauses do not assign to the library's type; the test needs the subclass.
            const filter = new AtHeight(height).inDirection('X') as unknown as replicad.EdgeFinder;
            return replicad.makeBaseBox(30, 20, 10).fillet({ radius: 1, filter });
          },
          0,
          10,
        );
      });

      it('when it has its own shouldKeep (rev6 R2)', async () => {
        await expectReuseOff(
          (top: boolean) => {
            const filter = new replicad.EdgeFinder().inDirection('X');
            return replicad.makeBaseBox(30, 20, 10).fillet({ radius: 1, filter: top ? keepTop(filter) : filter });
          },
          false,
          true,
        );
      });

      it('when a finder its either callback built has its own shouldKeep (rev6 R2b)', async () => {
        await expectReuseOff(
          (top: boolean) =>
            replicad.makeBaseBox(30, 20, 10).fillet({
              radius: 1,
              filter: new replicad.EdgeFinder().either([(edges) => (top ? keepTop(edges) : edges).inDirection('X')]),
            }),
          false,
          true,
        );
      });

      /** An `[x, y, z]` whose first read calls `sneak`. */
      const sneakyDirection = (sneak: () => void): [number, number, number] => {
        const direction: number[] = [1, 0, 0];
        let fired = false;
        Object.defineProperty(direction, 0, {
          enumerable: true,
          get() {
            if (!fired) {
              fired = true;
              sneak();
            }
            return 1;
          },
        });
        return direction as [number, number, number];
      };

      it('when an argument accessor adds a clause as it is read (rev6 R3, R4)', async () => {
        await expectReuseOff(
          (sneaky: boolean) => {
            const filter = new replicad.EdgeFinder();
            const sneak = (): void => {
              filter.inPlane('XY', 10);
            };
            filter.inDirection(sneaky ? sneakyDirection(sneak) : [1, 0, 0]);
            return replicad.makeBaseBox(30, 20, 10).fillet({ radius: 1, filter });
          },
          false,
          true,
        );
      });

      it('when a proxy argument adds a clause as it is read', async () => {
        await expectReuseOff(
          (sneaky: boolean) => {
            const filter = new replicad.EdgeFinder();
            let fired = false;
            const direction = new Proxy([1, 0, 0], {
              get(target, key, receiver) {
                if (sneaky && !fired && key === '0') {
                  fired = true;
                  filter.inPlane('XY', 10);
                }
                return Reflect.get(target, key, receiver) as unknown;
              },
              getOwnPropertyDescriptor(target, key) {
                if (sneaky && !fired && key === '0') {
                  fired = true;
                  filter.inPlane('XY', 10);
                }
                return Reflect.getOwnPropertyDescriptor(target, key);
              },
            });
            filter.inDirection(direction as [number, number, number]);
            return replicad.makeBaseBox(30, 20, 10).fillet({ radius: 1, filter });
          },
          false,
          true,
        );
      });

      it('when one of its filters is replaced in place (rev6 R5)', async () => {
        await expectReuseOff(
          (top: boolean) => {
            const filter = new replicad.EdgeFinder().inDirection('X').ofLength(30);
            if (top) {
              const other = new replicad.EdgeFinder().inDirection('X').inPlane('XY', 10);
              const { filters } = filter as unknown as { filters: unknown[] };
              const { filters: others } = other as unknown as { filters: unknown[] };
              filters[1] = others.at(-1);
            }
            return replicad.makeBaseBox(30, 20, 10).fillet({ radius: 1, filter });
          },
          false,
          true,
        );
      });

      it('when an array it keeps changes after the clause ran', async () => {
        await expectReuseOff(
          (fewer: boolean) => {
            const box = replicad.makeBaseBox(30, 20, 10);
            const { edges } = box;
            const filter = new replicad.EdgeFinder().inList(edges);
            if (fewer) {
              edges.splice(0, 4);
            }
            return box.fillet({ radius: 1, filter });
          },
          false,
          true,
        );
      });

      it('and still answers honest finders from the tier (rev6 control)', async () => {
        const model = () =>
          replicad.makeBaseBox(30, 20, 10).fillet({
            radius: 1,
            filter: new replicad.EdgeFinder().either([
              (edges) => edges.inDirection('X'),
              (edges) => edges.not((inner) => inner.inPlane('XY', 0)),
            ]),
          });
        const callback = () =>
          replicad.makeBaseBox(30, 20, 10).fillet(1, (edges) => edges.inPlane(new replicad.Plane([0, 0, 10])));
        const reference = [delivered(model()), delivered(callback())];
        const tier = tierWith();

        await build(tier, () => [model(), callback()]);
        const results = await build(tier, () => [delivered(model()), delivered(callback())]);

        expect(results).toStrictEqual(reference);
        expect(tier.stats()).toMatchObject({ misses: 0, opaque: 0 });
        tier.dispose();
      });
    });

    it('should key the kernel step of a parametric function on its sampled points', async () => {
      const model = (amplitude: number) =>
        (
          replicad
            .drawParametricFunction((t) => [t * 40, amplitude * Math.sin(t * Math.PI)], {
              pointsCount: 50,
              closeShape: true,
            })
            .sketchOnPlane() as replicad.Sketch
        ).extrude(3);
      const reference = {
        low: delivered(model(4)),
        high: delivered(model(6)),
      };
      const tier = tierWith();

      const results: string[] = [];
      for (const amplitude of [4, 6, 4]) {
        results.push(delivered(await build(tier, () => model(amplitude))));
      }

      expect(results).toStrictEqual([reference.low, reference.high, reference.low]);
      expect(tier.stats()).toMatchObject({ misses: 0, opaque: 0 });
      expect(replayOf(tier, () => model(4)).refusal).toBeUndefined();
      tier.dispose();
    });
  });

  describe('rev7: the key and the kernel read the same values', () => {
    const outcome = (run: () => unknown): string => {
      try {
        return delivered(run() as Shape3D);
      } catch (error) {
        return `threw ${(error as Error).constructor.name}: ${(error as Error).message}`;
      }
    };
    /** Builds `first` then `second` in one tier; each must equal its build with reuse off. Returns the tier's stats. */
    const expectReuseOff = async <P>(model: (parameter: P) => unknown, first: P, second: P) => {
      const reference = [outcome(() => model(first)), outcome(() => model(second))];
      const tier = tierWith();
      const results: string[] = [];
      for (const parameter of [first, second]) {
        results.push(outcome(() => buildWith(tier, () => model(parameter), 'delivered')));
      }
      const stats = tier.stats();
      tier.dispose();
      expect(results).toStrictEqual(reference);
      return stats;
    };
    const box = () => replicad.makeBaseBox(30, 20, 10);
    const inZ = (finder: replicad.EdgeFinder) => finder.inDirection('Z');
    const tierOutcome = (tier: OperationTier, model: () => unknown): string =>
      outcome(() => buildWith(tier, model, 'delivered'));

    it('should not answer an honest finder callback with a vector its own toTuple changed (T1)', async () => {
      await expectReuseOff(
        (spoof: boolean) =>
          box().fillet(1, (edges) => {
            const vector = new replicad.Vector([1, 0, 0]);
            if (!spoof) {
              return edges.inDirection(vector);
            }
            const shared: [number, number, number] = [1, 0, 0];
            vector.toTuple = () => shared;
            edges.inDirection(vector);
            shared[0] = 0;
            shared[2] = 1;
            return edges;
          }),
        true,
        false,
      );
    });

    it('should not answer a combinator given a list with one given a callback (T2)', async () => {
      await expectReuseOff(
        (listed: boolean) =>
          box().fillet(1, (edges) =>
            listed ? (edges as unknown as { not(list: unknown[]): replicad.EdgeFinder }).not([inZ]) : edges.not(inZ),
          ),
        false,
        true,
      );
    });

    it('should give a finder callback a real finder (T3)', async () => {
      await expectReuseOff(
        (probe: boolean) =>
          box().fillet(1, (edges) =>
            probe && edges instanceof replicad.EdgeFinder ? edges.inDirection('X') : edges.inDirection('Y'),
          ),
        false,
        true,
      );
    });

    it('should not key a shape by identity once its own properties changed (T5)', async () => {
      const model = (swap: 'none' | 'getter' | 'field') => {
        const tool = replicad.makeCylinder(3, 40, [15, 10, -5]);
        const other = replicad.makeCylinder(6, 40, [15, 10, -5]);
        if (swap === 'getter') {
          Object.defineProperty(tool, 'wrapped', { get: () => other.wrapped });
        } else if (swap === 'field') {
          Object.defineProperty(tool, '_wrapped', { value: other.wrapped });
        }
        return box().cut(tool);
      };
      await expectReuseOff(model, 'none', 'getter');
      await expectReuseOff(model, 'none', 'field');
    });

    it('should key a proxied options object by what it answered once, and run the kernel with that (T6, T6b)', async () => {
      // A proxy that answers 1 to its first read and 2 afterwards: the tier reads it once, keys 1 and runs the
      // kernel with 1, so its result is the honest one, and the honest build after it is answered correctly.
      const answering = <T extends Record<string, unknown>>(target: T, first: unknown, later: unknown): T => {
        const read = new Set<PropertyKey>();
        return new Proxy(target, {
          getOwnPropertyDescriptor(object, key) {
            const descriptor = Reflect.getOwnPropertyDescriptor(object, key);
            if (descriptor === undefined || !(key in { radius: 1, rx: 1, ry: 1 })) {
              return descriptor;
            }
            const value = read.has(key) ? later : first;
            read.add(key);
            return { ...descriptor, value };
          },
          get(object, key, receiver) {
            return key in { radius: 1, rx: 1, ry: 1 } ? later : (Reflect.get(object, key, receiver) as unknown);
          },
        });
      };
      const fillet = (proxied: boolean) => {
        const config = { filter: new replicad.EdgeFinder().inDirection('Z'), radius: 1 };
        return box().fillet(proxied ? answering(config, 1, 2) : config);
      };
      const rounded = (proxied: boolean) => {
        const radii = { rx: 2, ry: 2 };
        return (
          replicad
            .drawRoundedRectangle(30, 20, proxied ? answering(radii, 2, 4) : radii)
            .sketchOnPlane() as replicad.Sketch
        ).extrude(5);
      };
      for (const model of [fillet, rounded]) {
        const honest = outcome(() => model(false));
        const tier = tierWith();
        const results = [true, false].map((proxied) => tierOutcome(tier, () => model(proxied)));
        const { hits } = tier.stats();
        tier.dispose();
        expect(results).toStrictEqual([honest, honest]);
        expect(hits).toBeGreaterThan(0);
      }
    });

    it('should not key a vector with a coordinate of its own (T7)', async () => {
      await expectReuseOff(
        (spoof: boolean) => {
          const vector = new replicad.Vector(spoof ? [0, 0, 7] : [5, 0, 0]);
          if (spoof) {
            Object.defineProperty(vector, 'x', { value: 5 });
            Object.defineProperty(vector, 'z', { value: 0 });
          }
          return box().translate(vector);
        },
        false,
        true,
      );
    });

    it('should not key a step after a radius function changed the receiver', async () => {
      // The radius function runs inside the fillet, after the call was keyed: the step finds the receiver changed and
      // runs the kernel instead of answering with the entry an honest build stored.
      const model = (swap: boolean) => {
        const shape = box();
        const other = replicad.makeBaseBox(10, 10, 10);
        let swapped = false;
        return shape.fillet(() => {
          if (swap && !swapped) {
            swapped = true;
            Object.defineProperty(shape, '_wrapped', { value: other.wrapped, configurable: true });
          }
          return 1;
        });
      };
      const honest = outcome(() => model(false));
      const tier = tierWith();
      const results = [false, true].map((swap) => tierOutcome(tier, () => model(swap)));
      const { hits, opaqueReasons } = tier.stats();
      tier.dispose();
      expect(results[0]).toBe(honest);
      expect(results[1]).not.toBe(honest);
      // The two boxes, not the fillet.
      expect(hits).toBe(2);
      expect(opaqueReasons).toStrictEqual({ 'Shape.fillet step: identified value changed': 1 });
    });

    it('should select with the caller arrays again after the operation that read a log (T8)', () => {
      const run = () => {
        const shape = box();
        const { edges } = shape;
        const list = [edges[0]!];
        const filter = new replicad.EdgeFinder().inList(list);
        const kept = shape.fillet({ filter, radius: 1, keep: true });
        list.push(edges[1]!);
        // oxlint-disable-next-line unicorn/no-array-callback-reference -- a finder's `find`, not an array's.
        const found = filter.find(shape).length;
        kept.delete();
        return found;
      };
      const off = run();
      const tier = tierWith();
      const on = buildWith(tier, run, 'delivered');
      tier.dispose();
      expect(on).toBe(off);
    });

    it('should leave the array an own toTuple hands out writable (T9)', () => {
      const run = () => {
        const shared: [number, number, number] = [1, 0, 0];
        const vector = new replicad.Vector([1, 0, 0]);
        vector.toTuple = () => shared;
        const filter = new replicad.EdgeFinder().inDirection(vector);
        try {
          shared[0] = 2;
          return 'wrote';
        } catch (error) {
          return `threw ${(error as Error).constructor.name}`;
        } finally {
          filter.delete();
        }
      };
      const off = run();
      const tier = tierWith();
      const on = buildWith(tier, run, 'delivered');
      tier.dispose();
      expect(on).toBe(off);
    });

    it('should not take a prototype patch from an earlier build as intact (T10)', () => {
      const prototype = replicad.FaceFinder.prototype as unknown as Record<string, unknown>;
      const original = Object.getOwnPropertyDescriptor(prototype, 'applyFilter')!;
      let patched = false;
      const model = (patch: boolean) => {
        if (patch && !patched) {
          patched = true;
          const before = original.value as (this: unknown, shape: unknown) => replicad.Face[];
          prototype['applyFilter'] = function applyFilter(this: unknown, shape: unknown) {
            const all = before.call(this, shape);
            for (const face of all.slice(1)) {
              face.delete();
            }
            return all.slice(0, 1);
          };
        }
        return box().shell({ filter: new replicad.FaceFinder().parallelTo('XY'), thickness: 1 });
      };
      try {
        const honestOff = delivered(model(false));
        const tier = tierWith();
        const results = [
          delivered(buildWith(tier, () => model(false), 'delivered') as Shape3D),
          delivered(buildWith(tier, () => model(true), 'delivered') as Shape3D),
        ];
        const patchedOff = delivered(model(true));
        results.push(delivered(buildWith(tier, () => model(true), 'delivered') as Shape3D));
        tier.dispose();
        expect(patchedOff).not.toBe(honestOff);
        expect(results).toStrictEqual([honestOff, patchedOff, patchedOff]);
      } finally {
        Object.defineProperty(prototype, 'applyFilter', original);
      }
    });

    it('should still answer honest models from the tier (rev7 control)', async () => {
      const model = () =>
        box()
          .fillet(1, (edges) => edges.inDirection('Z'))
          .translate(new replicad.Vector([5, 0, 0]))
          .cut(replicad.makeCylinder(3, 40, [15, 10, -5]))
          .shell(1, (faces) => faces.inPlane('XY', 10));
      const stats = await expectReuseOff(() => model(), undefined, undefined);
      expect(stats).toMatchObject({ opaque: 0, misses: 0 });
      expect(stats.hits).toBeGreaterThanOrEqual(5);
    });
  });

  describe('rev8: what the library keeps, and what is changed below a named value', () => {
    const outcome = (run: () => unknown): string => {
      try {
        const value = run();
        return typeof value === 'object' && value !== null && 'mesh' in value
          ? delivered(value as Shape3D)
          : JSON.stringify(value);
      } catch (error) {
        return `threw ${(error as Error).constructor.name}: ${(error as Error).message}`;
      }
    };
    /**
     * Builds each parameter in order in one tier; each must equal its build with reuse off, and the reference builds
     * must differ (`distinct`), so the test can fail. Returns the tier's stats.
     */
    const expectReuseOff = <P>(model: (parameter: P) => unknown, parameters: readonly P[], distinct = true) => {
      const reference = parameters.map((parameter) => outcome(() => model(parameter)));
      if (distinct) {
        expect(new Set(reference).size).toBe(reference.length);
      }
      const tier = tierWith();
      const results = parameters.map((parameter) =>
        outcome(() => buildWith(tier, () => model(parameter), 'delivered')),
      );
      const stats = tier.stats();
      tier.dispose();
      expect(results).toStrictEqual(reference);
      return stats;
    };
    const box = () => replicad.makeBaseBox(30, 20, 10);

    it('should build from the point draw was given as the caller changed it later (R1)', () => {
      expectReuseOff(
        (move: boolean) => {
          const start: [number, number] = [0, 0];
          const pen = replicad.draw(start);
          if (move) {
            start[0] = 10;
          }
          return pen.lineTo([20, 0]).lineTo([20, 10]).close().sketchOnPlane().extrude(5);
        },
        [false, true],
        false,
      );
    });

    it('should build from the point movePointerTo was given as the caller changed it later (R1b)', () => {
      expectReuseOff(
        (move: boolean) => {
          const point: [number, number] = [0, 0];
          const pen = replicad.draw().movePointerTo(point);
          if (move) {
            point[1] = 5;
          }
          return pen.hLine(20).vLine(10).close().sketchOnPlane().extrude(5);
        },
        [false, true],
        false,
      );
    });

    it('should build from a cursor array the caller reuses (R1c)', () => {
      expectReuseOff(
        () => {
          const cursor: [number, number] = [0, 0];
          const pen = replicad.draw(cursor);
          cursor[0] = 20;
          pen.lineTo([...cursor]);
          cursor[1] = 10;
          pen.lineTo([...cursor]);
          return pen.close().sketchOnPlane().extrude(5);
        },
        [undefined, undefined],
        false,
      );
    });

    it('should build the sketches a sketch list was given as the caller changed the list later', () => {
      expectReuseOff(
        (grow: boolean) => {
          const list = [replicad.sketchRectangle(10, 10)];
          const sketches = new replicad.Sketches(list);
          if (grow) {
            list.push(replicad.drawCircle(2).translate(20, 0).sketchOnPlane() as replicad.Sketch);
          }
          return sketches.extrude(5);
        },
        [false, true],
        false,
      );
    });

    it('should not name a drawing whose curves were replaced in place (R2)', () => {
      const stats = expectReuseOff(
        (replace: boolean) => {
          const drawing = replicad.drawRectangle(30, 20);
          if (replace) {
            const { curves } = drawing.blueprint;
            curves.splice(0, curves.length, ...replicad.drawCircle(5).blueprint.curves);
          }
          return drawing.sketchOnPlane().extrude(5);
        },
        [false, true],
      );
      expect(stats.opaqueReasons).toMatchObject({ 'Drawing.sketchOnPlane: receiver identified value changed': 1 });
    });

    it('should not name a drawing whose curves were reversed in place', () => {
      const stats = expectReuseOff(
        (reverse: boolean) => {
          const drawing = replicad.drawPolysides(10, 5);
          if (reverse) {
            for (const curve of drawing.blueprint.curves as unknown[]) {
              (curve as { reverse(): void }).reverse();
            }
          }
          const sketch: unknown = drawing.sketchOnPlane();
          return (sketch as replicad.Sketch).face().normalAt().z;
        },
        [false, true],
      );
      expect(stats.opaqueReasons).toMatchObject({ 'Drawing.sketchOnPlane: receiver identified value changed': 1 });
    });

    it('should not name a receiver a finder log read changed (A1)', () => {
      const model = (attack: boolean) => {
        const shape = box();
        const other = replicad.makeBaseBox(30, 20, 30);
        const list: unknown[] = [];
        let armed = false;
        const kept = attack
          ? new Proxy(list, {
              get(target, key, receiver) {
                if (armed && key === 'length') {
                  armed = false;
                  Object.defineProperty(shape, '_wrapped', { value: other.wrapped, configurable: true });
                }
                return Reflect.get(target, key, receiver) as unknown;
              },
            })
          : list;
        const filter = new replicad.EdgeFinder()
          .not((finder) => finder.inList(kept as unknown as Parameters<replicad.EdgeFinder['inList']>[0]))
          .inDirection('Z');
        armed = true;
        return shape.fillet({ filter, radius: 1 });
      };
      const tier = tierWith();
      const honest = outcome(() => buildWith(tier, () => model(false), 'delivered'));
      expect(honest).toBe(outcome(() => model(false)));
      // The trap runs when the tier reads the finder's log, after the receiver was named: the call runs, as the
      // receiver now is, and is not answered with the box the log was keyed with. (Where in the library a `Proxy`
      // read by both runs its trap is an accepted difference from reuse off.)
      const attacked = outcome(() => buildWith(tier, () => model(true), 'delivered'));
      expect(attacked).not.toBe(honest);
      expect(tier.stats().opaqueReasons).toMatchObject({ 'Shape.fillet: identified value changed': 1 });
      tier.dispose();
    });

    it('should delete the vectors it copied for a call the library never ran with them (S1)', () => {
      const tier = tierWith();
      const model = () => replicad.makeCylinder(2, 10, new replicad.Vector([1, 2, 3]));
      buildWith(tier, model, 'delivered');
      const deleted: unknown[] = [];
      const original = replicad.Vector.prototype.delete;
      const spy = vi.spyOn(replicad.Vector.prototype, 'delete').mockImplementation(function (this: replicad.Vector) {
        deleted.push(this);
        original.call(this);
      });
      const hit = buildWith(tier, model, 'delivered');
      spy.mockRestore();
      expect(tier.stats()).toMatchObject({ hits: 1, misses: 0 });
      // The model's own vector is the caller's; the copy the tier made for the key is deleted with the operation.
      expect(deleted).toHaveLength(1);
      void hit;
      tier.dispose();
    });

    it('should read no finder log for a call that runs opaque (S2)', () => {
      let logs = 0;
      const seam = library as unknown as { finderClauseLog: (finder: unknown) => unknown };
      const counting = {
        ...library,
        finderClauseLog: (finder: unknown) => {
          logs += 1;
          return seam.finderClauseLog(finder);
        },
      };
      const tier = createOperationTier({ library: counting as unknown as typeof library });
      const model = () =>
        box().fillet({
          filter: new replicad.EdgeFinder().inDirection('Z'),
          radius: 1,
          callback: () => 0,
        } as unknown as Parameters<Shape3D['fillet']>[0]);
      const reference = outcome(model);
      expect(outcome(() => buildWith(tier, model, 'delivered'))).toBe(reference);
      expect(tier.stats().opaqueReasons).toMatchObject({ 'Shape.fillet: function in object': 1 });
      expect(logs).toBe(0);
      tier.dispose();
    });
  });

  describe('release-3: a field a setter fills, and a log read for an opaque call', () => {
    const box = () => replicad.makeBaseBox(30, 20, 10);
    const outcome = (run: () => unknown): string => {
      try {
        return JSON.stringify(run());
      } catch (error) {
        return `threw ${(error as Error).constructor.name}: ${(error as Error).message}`;
      }
    };

    it('should not take a base face set on a held sketch as a lazy fill (X1)', () => {
      const model = (setBase: boolean) => {
        const sketch = replicad.drawRectangle(10, 10).sketchOnPlane() as replicad.Sketch;
        const sketches = new replicad.Sketches([sketch]);
        if (setBase) {
          // `_baseFace` goes from `null` to a library object: not a field the library fills lazily.
          sketch.baseFace = replicad.makeCylinder(20, 30, [0, 0, -15], [1, 0, 0]).faces[0];
        }
        const faces = sketches.faces() as unknown as Shape3D;
        return {
          types: faces.faces.map((face) => face.geomType),
          area: Math.round(replicad.measureArea(faces) * 1e6) / 1e6,
        };
      };
      const reference = [false, true].map((setBase) => outcome(() => model(setBase)));
      expect(reference[0]).not.toBe(reference[1]);
      const tier = tierWith();
      const results: string[] = [];
      for (const setBase of [false, true]) {
        results.push(outcome(() => buildWith(tier, () => model(setBase), 'delivered')));
      }
      expect(results).toStrictEqual(reference);
      tier.dispose();
    });

    it('should take back every finder log it read for a call that then runs opaque (S2)', () => {
      const seam = library as unknown as {
        finderClauseLog: (finder: unknown) => unknown;
        releaseFinderClauseLog: (finder: unknown) => void;
      };
      const read: unknown[] = [];
      const released: unknown[] = [];
      const counting = {
        ...library,
        finderClauseLog: (finder: unknown) => {
          read.push(finder);
          return seam.finderClauseLog(finder);
        },
        releaseFinderClauseLog: (finder: unknown) => {
          released.push(finder);
          seam.releaseFinderClauseLog(finder);
        },
      };
      const tier = createOperationTier({ library: counting as unknown as typeof library });
      // A proven finder, then one with a predicate: the first log is read before the second turns the call opaque.
      const model = () =>
        box().fillet({
          filter: new replicad.EdgeFinder().inDirection('Z'),
          radius: 1,
          other: new replicad.EdgeFinder().when(() => true),
        } as unknown as Parameters<Shape3D['fillet']>[0]);
      const reference = outcome(() => replicad.measureArea(model()));
      expect(outcome(() => buildWith(tier, () => replicad.measureArea(model()), 'delivered'))).toBe(reference);
      expect(tier.stats().opaqueReasons).toMatchObject({ 'Shape.fillet: finder not declarative': 1 });
      expect(read.length).toBeGreaterThan(0);
      expect(released).toStrictEqual(read);
      tier.dispose();
    });
  });

  describe('installation', () => {
    it('should leave every routed member original once a build ends', async () => {
      const members = Object.fromEntries(
        ['fuse', 'cut'].map((name) => [
          name,
          Object.getOwnPropertyDescriptor(replicad._3DShape.prototype, name)?.value,
        ]),
      );
      const tier = tierWith();
      let installed: unknown;

      await build(tier, () => {
        installed = replicad.getOperationCache();
        return bracket(10);
      });

      expect(installed).toBe(tier.cache);
      expect(replicad.getOperationCache()).toBeUndefined();
      expect(
        Object.fromEntries(
          ['fuse', 'cut'].map((name) => [
            name,
            Object.getOwnPropertyDescriptor(replicad._3DShape.prototype, name)?.value,
          ]),
        ),
      ).toStrictEqual(members);
      tier.dispose();
    });

    it('should remove the cache when user code throws', async () => {
      const tier = tierWith();
      const failed = build(tier, () => {
        throw new Error('user code failed');
      });

      await expect(failed).rejects.toThrow('user code failed');
      expect(replicad.getOperationCache()).toBeUndefined();
      tier.dispose();
    });
  });
});
