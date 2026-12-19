// @vitest-environment node
/**
 * The tracer in the plugin (charter W31): the trace replays the rewritten bundle against the operation tier the
 * untraced build filled, runs no cacheable operation, and reports a level and a reason for every parameter.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { evaluateScalarProgram } from '@taucad/scalar-core';
import * as replicad from 'replicad';
import type { Shape3D } from 'replicad';
import {
  buildPlain,
  buildWithTier,
  createProjectVm,
  exampleFiles,
  freshTier,
  initReplicad,
  traceLastBuild,
} from '#tracer/trace.test-utils.js';

vi.setConfig({ testTimeout: 120_000 });

beforeAll(async () => {
  await initReplicad();
}, 120_000);

const hollowBox = `
import { drawRoundedRectangle } from 'replicad';
import type { Shape3D } from 'replicad';

export const defaultParams = { width: 40, length: 30, height: 20, cornerRadius: 4, thickness: 2, spare: 7 };

export default function main(p = defaultParams): Shape3D {
  const outer = drawRoundedRectangle(p.width, p.length, p.cornerRadius).sketchOnPlane().extrude(p.height);
  return outer.shell(p.thickness, (f) => f.inPlane('XY', p.height));
}
`;

/** The shape's mesh, for parity. */
const meshOf = (shape: unknown): string => {
  const mesh = (shape as Shape3D).mesh({
    tolerance: 0.01,
    angularTolerance: 0.1,
  });
  return JSON.stringify([[...mesh.vertices], [...mesh.triangles], mesh.faceGroups]);
};

describe('traceReplicadBuild', () => {
  it('answers the charter example from the tier with the build geometry and a reason for every parameter', async () => {
    const vm = await createProjectVm({ 'project/main.ts': hollowBox });
    const tier = freshTier();
    const build = await buildWithTier(vm, tier, { entry: 'project/main.ts' });
    const computedByBuild = tier.stats().misses;
    const trace = await traceLastBuild(vm, tier, build);
    if (!('isLibraryObject' in replicad)) {
      // A seam without clause logs cannot prove what a finder callback selected: the shell runs opaque (I11).
      expect([trace.outcome, trace.detail]).toEqual([
        'parity-unavailable',
        'Shape.shell cannot be keyed (finder callback without clause logs)',
      ]);
      return;
    }

    expect([trace.outcome, trace.detail]).toEqual(['answered', undefined]);
    expect(trace.replay?.hits).toBeGreaterThan(0);
    expect(computedByBuild).toBeGreaterThan(0);
    // The replay's shape is an alias of the build's entry: the same mesh (I11).
    expect(meshOf(trace.delivered?.[0])).toBe(meshOf(build.value));
    const levels = Object.fromEntries(trace.slots.map((slot) => [slot.pointer, [slot.level, slot.reason]]));
    expect(levels).toEqual({
      '/width': ['first-order', 'no-rule'],
      '/length': ['first-order', 'no-rule'],
      '/height': ['first-order', 'no-guard'],
      '/cornerRadius': ['first-order', 'no-rule'],
      '/thickness': ['first-order', 'no-rule'],
      '/spare': ['structural', 'unused-at-base'],
    });
    expect(trace.slots.find((slot) => slot.pointer === '/height')?.detail).toBe('finder:Finder.inPlane');
  });

  it('refuses a model that takes another branch when its parameters are traced (trace-diverged)', async () => {
    const divergent = `
import { makeCylinder } from 'replicad';
export const defaultParams = { radius: 10 };
export default function main(p = defaultParams) {
  // Object.is sees the traced scalar, not its value: the traced run asks for a cylinder the build never made.
  const radius = Object.is(p.radius, 10) ? 10 : 20;
  return makeCylinder(radius, 5);
}
`;
    const vm = await createProjectVm({ 'project/main.ts': divergent });
    const tier = freshTier();
    const build = await buildWithTier(vm, tier, { entry: 'project/main.ts' });
    const { misses } = tier.stats();
    const trace = await traceLastBuild(vm, tier, build);
    expect(trace.outcome).toBe('trace-diverged');
    expect(trace.detail).toMatch(/ran no operation/u);
    expect(trace.pose).toBeUndefined();
    expect(trace.slots).toEqual([
      expect.objectContaining({
        pointer: '/radius',
        level: 'structural',
        reason: 'trace-diverged',
      }),
    ]);
    // Refused before it ran: the tier computed nothing during the replay.
    expect(tier.stats().misses).toBe(misses);
  });

  it('reports an escape with its source site in the author text', async () => {
    const escaping = `
import { makeBox, makeCylinder } from 'replicad';

type Params = { size: number; height: number };
export const defaultParams: Params = { size: 10, height: 4 };

export default function main(p: Params = defaultParams) {
  const label: string = \`size-\${p.size}\`;
  const body = makeBox([0, 0, 0], [label.length, p.size, p.height]);
  return body.fuse(makeCylinder(1, p.height));
}
`;
    const vm = await createProjectVm({ 'project/main.ts': escaping });
    const tier = freshTier();
    const build = await buildWithTier(vm, tier, { entry: 'project/main.ts' });
    const trace = await traceLastBuild(vm, tier, build);
    expect(trace.outcome).toBe('answered');
    const size = trace.slots.find((slot) => slot.pointer === '/size');
    expect(size).toMatchObject({ level: 'structural', reason: 'escape' });
    // Line 8 of the TypeScript file, where the template hole is: the site survives esbuild's TypeScript removal.
    expect(size?.detail).toContain('project/main.ts:8:');
    expect(trace.escapes).toEqual([
      expect.objectContaining({
        category: 'string',
        pointers: ['/size'],
        site: expect.stringMatching(/^project\/main\.ts:8:/u) as unknown,
      }),
    ]);
    expect(trace.slots.find((slot) => slot.pointer === '/height')).toMatchObject({ level: 'first-order' });
  });

  it('refuses a replay whose operation the tier no longer keeps (parity-unavailable)', async () => {
    const vm = await createProjectVm({ 'project/main.ts': hollowBox });
    // No entry survives: every result is evicted as soon as it is admitted.
    const tier = freshTier(0);
    const build = await buildWithTier(vm, tier, { entry: 'project/main.ts' });
    const trace = await traceLastBuild(vm, tier, build);
    expect(trace.outcome).toBe('parity-unavailable');
    expect(trace.slots.every((slot) => slot.level === 'structural' && slot.reason === 'parity-unavailable')).toBe(true);
  });

  it('refuses a replay whose receiver came from a raw OpenCascade builder (parity-unavailable, unkeyed receiver)', async () => {
    // The edge is built outside the seam, so the tier has no recipe for it and cannot key an operation on it.
    const rawEdge = `
import { cast, getOC } from 'replicad';
import type { Edge } from 'replicad';
export const defaultParams = { length: 20, lift: 5 };
export default function main(p = defaultParams) {
  const oc = getOC();
  const builder = new oc.BRepBuilderAPI_MakeEdge(new oc.gp_Pnt(0, 0, 0), new oc.gp_Pnt(p.length, 0, 0));
  const edge = cast(builder.Edge()) as Edge;
  return edge.translate([0, 0, p.lift]);
}
`;
    const vm = await createProjectVm({ 'project/main.ts': rawEdge });
    const tier = freshTier();
    const build = await buildWithTier(vm, tier, { entry: 'project/main.ts' });
    const trace = await traceLastBuild(vm, tier, build);
    expect(trace.outcome).toBe('parity-unavailable');
    expect(trace.detail).toMatch(/^\S+\.translate cannot be keyed \(receiver Edge/u);
    expect(trace.slots.map(({ pointer, level, reason }) => [pointer, level, reason])).toEqual([
      ['/length', 'structural', 'parity-unavailable'],
      ['/lift', 'structural', 'parity-unavailable'],
    ]);
    expect(trace.slots.every((slot) => slot.detail === trace.detail)).toBe(true);
  });

  it('refuses a replay whose callback operation the library never keyed (parity-unavailable, unkeyed step)', async () => {
    // The callback is evaluated in JavaScript and the library keys no step after it (PA-2 question 1). A seam fix
    // that keys this function's interpolation step on its sampled points changes this case to answered.
    const parametric = `
import { sketchParametricFunction } from 'replicad';
export const defaultParams = { radius: 10, height: 4 };
export default function main(p = defaultParams) {
  return sketchParametricFunction((t: number) => [p.radius * Math.cos(Math.PI * t), p.radius * Math.sin(Math.PI * t)], {}, { pointsCount: 16 });
}
`;
    const vm = await createProjectVm({ 'project/main.ts': parametric });
    const tier = freshTier();
    const build = await buildWithTier(vm, tier, { entry: 'project/main.ts' });
    const trace = await traceLastBuild(vm, tier, build);
    if ('isLibraryObject' in replicad) {
      // A seam that registers library objects keys the interpolation step on its sampled points: the replay is answered.
      expect(trace.outcome).toBe('answered');
      return;
    }
    expect(trace.outcome).toBe('parity-unavailable');
    expect(trace.detail).toBe('sketchParametricFunction ran without a keyed step');
    expect(trace.slots.map(({ pointer, level, reason }) => [pointer, level, reason])).toEqual([
      ['/radius', 'structural', 'parity-unavailable'],
      ['/height', 'structural', 'parity-unavailable'],
    ]);
    expect(trace.slots.every((slot) => slot.detail === trace.detail)).toBe(true);
  });

  it('marks count, equality and toggles structural with their reasons', async () => {
    const model = `
import { makeBox } from 'replicad';
export const defaultParams = { count: 3, mode: 1, gap: 2, size: 5, hollow: false };
export default function main(p = defaultParams) {
  let shape = makeBox([0, 0, 0], [p.size, p.size, p.size]);
  for (let index = 1; index < p.count; index++) {
    shape = shape.fuse(makeBox([index * (p.size + p.gap), 0, 0], [index * (p.size + p.gap) + p.size, p.size, p.size]));
  }
  return p.mode === 1 ? shape : shape.translate(0, 0, 1);
}
`;
    const vm = await createProjectVm({ 'project/main.ts': model });
    const tier = freshTier();
    const build = await buildWithTier(vm, tier, { entry: 'project/main.ts' });
    const trace = await traceLastBuild(vm, tier, build);
    expect(trace.outcome).toBe('answered');
    const byPointer = Object.fromEntries(trace.slots.map((slot) => [slot.pointer, slot]));
    expect(byPointer['/count']).toMatchObject({
      level: 'structural',
      reason: 'count',
    });
    expect(byPointer['/count']?.detail).toMatch(/^project\/main\.ts:6:/u);
    expect(byPointer['/mode']).toMatchObject({
      level: 'structural',
      reason: 'equality',
    });
    expect(byPointer['/gap']).toMatchObject({
      level: 'first-order',
      reason: 'no-rule',
    });
    expect(trace.structural).toEqual([{ pointer: '/hollow', reason: 'toggle' }]);
  });
});

describe('pose programs (A16)', () => {
  const armEntry = 'project/main.ts';
  const angleSets = [
    { j1: 30, j2: -20, j3: 45, j4: 10, j5: -35, j6: 90 },
    { j1: -75, j2: 15, j3: -30, j4: 120, j5: 20, j6: -45 },
    { j1: 0, j2: 60, j3: 0, j4: 0, j5: 0, j6: 0 },
  ] as const;

  /** Vertices of a part's mesh, with each base vertex moved by the 4 by 3 transform. */
  const verticesOf = (shape: unknown, transform?: Float64Array | readonly number[]): Float64Array => {
    const { vertices } = (shape as Shape3D).mesh({
      tolerance: 0.1,
      angularTolerance: 0.5,
    });
    const out = new Float64Array(vertices.length);
    for (let index = 0; index < vertices.length; index += 3) {
      const [x, y, z] = [vertices[index]!, vertices[index + 1]!, vertices[index + 2]!];
      const m = transform ?? [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
      out[index] = m[0]! * x + m[3]! * y + m[6]! * z + m[9]!;
      out[index + 1] = m[1]! * x + m[4]! * y + m[7]! * z + m[10]!;
      out[index + 2] = m[2]! * x + m[5]! * y + m[8]! * z + m[11]!;
    }
    return out;
  };

  it('traces six-axis-arm with the joints as pose parameters and matches a kernel run at three angles', async () => {
    const vm = await createProjectVm(exampleFiles('six-axis-arm'));
    const tier = freshTier();
    const build = await buildWithTier(vm, tier, { entry: armEntry });
    const trace = await traceLastBuild(vm, tier, build);
    if (!('libraryVersion' in replicad)) {
      // A seam whose pens keep the caller's points: the tier cannot name a pen given a point, so its drawings run
      // opaque, as with reuse off (I2, I11).
      expect([trace.outcome, trace.detail]).toEqual([
        'parity-unavailable',
        'draw cannot be keyed (library keeps an argument)',
      ]);
      return;
    }
    expect(trace.outcome).toBe('answered');
    const levels = Object.fromEntries(trace.slots.map((slot) => [slot.pointer, slot.level]));
    expect(levels).toMatchObject({
      '/j1': 'pose',
      '/j2': 'pose',
      '/j3': 'pose',
      '/j4': 'pose',
      '/j5': 'pose',
      '/j6': 'pose',
      '/height': 'first-order',
      '/reach': 'first-order',
    });
    const pose = trace.pose!;
    expect(pose.outputs.length % 12).toBe(0);
    const baseShapes = (build.value as Array<{ shape: unknown }>).map((entry) => entry.shape);
    let worst = 0;
    for (const angles of angleSets) {
      const values: Record<string, number> = {
        ...(build.parameters as Record<string, number>),
        ...angles,
      };
      const slots = pose.slots.map((pointer) => values[pointer.slice(1)]!);
      const registers = evaluateScalarProgram(pose.program, slots);
      const transforms = new Map<number, number[]>();
      for (const output of pose.outputs) {
        const transform = transforms.get(output.instance) ?? Array.from({ length: 12 }, () => 0);
        transform[output.component] = registers[output.reg]!;
        transforms.set(output.instance, transform);
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- each angle set is a kernel run compared in turn.
      const kernel = (await buildPlain(vm, armEntry, values)) as Array<{
        shape: unknown;
      }>;
      for (const [instance, base] of baseShapes.entries()) {
        const predicted = verticesOf(base, transforms.get(instance));
        const actual = verticesOf(kernel[instance]!.shape);
        expect(predicted.length).toBe(actual.length);
        for (const [index, value] of predicted.entries()) {
          worst = Math.max(worst, Math.abs(value - actual[index]!));
        }
      }
    }
    // A16's line is 0 differing pixels; in the plugin, every mesh vertex where the kernel put it, to the 32-bit
    // resolution of mesh vertices at this model's scale (A7's 1e-4 mm).
    expect(worst).toBeLessThan(1e-4);
  });
});
