// @vitest-environment node
/** The check of a drawn step against the real kernel: what it refuses at the base, and at a step no guard refuses. */
import { applyOutputs, createDrawnCheck, readParametricArtifact } from '@taucad/brep-table-core';
import type { TracedArtifact } from '@taucad/brep-table-core';
import { esbuildBundler } from '@taucad/esbuild';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import { evaluateScalarProgram, planPreview } from '@taucad/scalar-core';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { replicadKernel } from '#replicad.kernel.js';

vi.setConfig({ testTimeout: 120_000 });

const blocks = (from: number): string => `
  import { makeBox, makeCompound } from 'replicad';
  export const defaultParams = { from: ${String(from)}, height: 9, far: 7 };
  export default (p: typeof defaultParams) => makeCompound([
    makeBox([0, 0, 0], [10, 10, 5]),
    makeBox([p.from, 0, 0], [p.from + 10, 8, p.height]),
    makeBox([60, 0, 30], [65, 5, 30 + p.far]),
  ]);
`;
/** A plate whose ring-shaped tool has a hole of its own: the lift follows `width` and has no guard for it. */
const ring = (from: number): string => `
  import { drawCircle, drawRectangle, makeBox, makeCompound } from 'replicad';
  export const defaultParams = { width: 40, far: 7 };
  export default (p: typeof defaultParams) => makeCompound([
    drawRectangle(p.width, 40).cut(drawCircle(8).cut(drawCircle(4))).sketchOnPlane('XY').extrude(5),
    makeBox([${String(from)}, -5, 0], [${String(from)} + 10, 5, 9]),
    makeBox([60, 0, 30], [65, 5, 30 + p.far]),
  ]);
`;
/**
 * Two blocks beside a comb. Its teeth point along the diagonal, so the boxes of all its lines overlap and the check
 * compares each two of them: a step of `tall` writes the whole comb.
 */
const comb = (from: number, teeth: number): string => `
  import { draw, makeBox, makeCompound } from 'replicad';
  export const defaultParams = { height: 9, tall: 7 };
  export default (p: typeof defaultParams) => {
    const pen = draw([-5, -5]);
    for (let tooth = 0; tooth < ${String(teeth)}; tooth++) {
      pen.lineTo([tooth, -tooth]).lineTo([tooth + 400.5, 399.5 - tooth]);
    }
    pen.lineTo([${String(teeth)}, -${String(teeth)}]).lineTo([${String(teeth)} - 5, -${String(teeth)} - 5]);
    return makeCompound([
      makeBox([0, 0, 50], [10, 10, 55]),
      makeBox([${String(from)}, 0, 50], [${String(from)} + 10, 8, 50 + p.height]),
      pen.close().sketchOnPlane('XY').extrude(p.tall),
    ]);
  };
`;
/** A plate with a pin that fills its hole, and a block with a core that fills its closed hollow. */
const filled = `
  import { drawCircle, drawRectangle, makeBaseBox, makeCompound } from 'replicad';
  export const defaultParams = { radius: 4, core: 10 };
  export default (p: typeof defaultParams) => makeCompound([
    drawRectangle(20, 20).cut(drawCircle(p.radius)).sketchOnPlane('XY').extrude(10),
    drawCircle(p.radius).sketchOnPlane('XY').extrude(10),
    makeBaseBox(20, 20, 20).cut(makeBaseBox(p.core, 10, 10).translate([0, 0, 5])).translate([40, 0, 30]),
    makeBaseBox(p.core, 10, 10).translate([40, 0, 35]),
  ]);
`;
const model = (names: string, x: number, body: string): string => `
  import { ${names} } from 'replicad';
  export const defaultParams = { x: ${String(x)} };
  export default (p: typeof defaultParams) => ${body};
`;
/** Solids, or hollows, of one shape that slide over each other on one plane: the kernel makes one of them. By name: the base and the steps. */
const joined: Readonly<Record<string, readonly [source: string, steps: readonly number[]]>> = {
  stacked: [
    model('makeBaseBox', 30, `makeBaseBox(20, 20, 10).fuse(makeBaseBox(20, 20, 10).translate([p.x, 0, 10]))`),
    [19, 15, 10],
  ],
  'side by side': [
    model('makeBaseBox', 30, `makeBaseBox(20, 20, 10).fuse(makeBaseBox(20, 20, 10).translate([20, p.x, 0]))`),
    [19, 10, 5],
  ],
  'drawn side by side': [
    model(
      'drawRectangle',
      30,
      `drawRectangle(20, 20).fuse(drawRectangle(20, 20).translate(20, p.x)).sketchOnPlane().extrude(10)`,
    ),
    [19, 10, 5],
  ],
  'a pin over its bore': [
    model(
      'makeBaseBox, makeCylinder',
      12,
      `makeBaseBox(20, 20, 10).cut(makeCylinder(4, 10)).fuse(makeCylinder(4, 10).translate([0, 0, p.x]))`,
    ),
    [9, 5],
  ],
  'two closed hollows, stacked': [
    model(
      'makeBaseBox',
      10,
      `makeBaseBox(60, 20, 40).cut(makeBaseBox(10, 10, 10).translate([-10, 0, 5]))
        .cut(makeBaseBox(10, 10, 10).translate([p.x, 0, 15]))`,
    ),
    [-0.5, -3, -10],
  ],
};
const client = createRuntimeClient({
  transport: inProcessTransport({
    runtime: defineRuntime({ kernels: [replicadKernel({ wasm: 'single' })], bundlers: [esbuildBundler()] }),
    fileSystem: fromMemoryFs({
      'apart.ts': blocks(20),
      'over.ts': blocks(5),
      'touch.ts': blocks(10),
      'filled.ts': filled,
      'ring-apart.ts': ring(30),
      'ring-over.ts': ring(15),
      'comb-few-over.ts': comb(5, 10),
      'comb-apart.ts': comb(20, 120),
      'comb-over.ts': comb(5, 120),
      ...Object.fromEntries(Object.entries(joined).map(([name, [source]]) => [`${name}.ts`, source])),
    }),
    compute: { mode: 'memory' },
  }),
});
afterAll(async () => client.shutdown());

const tracedOf = async (path: string): Promise<TracedArtifact> => {
  const document = client.open({ source: { path }, watch: false, parameters: {} });
  try {
    const outcome = await document.view('brep', { options: { parametric: true } }).rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(`Expected a table: ${JSON.stringify(outcome)}`);
    }
    const read = readParametricArtifact(outcome.rendering.artifact.content as Uint8Array<ArrayBuffer>);
    if (!read.ok || read.value.capability !== 'traced') {
      throw new Error('Expected a traced artifact');
    }
    return read.value;
  } finally {
    document.close();
  }
};
const levelsOf = ({ slots }: TracedArtifact): Record<string, string> =>
  Object.fromEntries(slots.map(({ name, level, reason }) => [name, `${level}/${reason}`]));

describe('the check of a drawn step', () => {
  it('refuses a step that slides one block of a shape into another, and draws the ones around it', async () => {
    const artifact = await tracedOf('apart.ts');
    expect(levelsOf(artifact)).toEqual({ from: 'exact/lifted', height: 'exact/lifted', far: 'exact/lifted' });
    const { table, outputs } = artifact;
    const check = createDrawnCheck(table);
    expect(check.base).toEqual([]);
    const draw = (from: number) => {
      const plan = planPreview(artifact, { '/from': from });
      if (plan.lane !== 'program') {
        throw new Error(`Expected the program at ${String(from)}`);
      }
      return applyOutputs({ table, outputs, values: plan, check });
    };
    expect(draw(12).faces.length).toBeGreaterThan(0);
    // The two undersides lie over each other, in the kernel's own table too, and no guard says so.
    expect(() => draw(6)).toThrow(/is not sound \(overlap\)/u);
    expect(draw(11).faces.length).toBeGreaterThan(0);
  });

  it('draws solids that touch, and refuses the step that runs one into the other', async () => {
    const touching = await tracedOf('touch.ts');
    // The lift marks the parameter that parts the two; the others keep their drags, and the two touch on.
    expect(levelsOf(touching)).toMatchObject({ height: 'exact/lifted', far: 'exact/lifted' });
    const drawOn = (artifact: TracedArtifact) => {
      const check = createDrawnCheck(artifact.table);
      expect(check.base).toEqual([]);
      return (values: Readonly<Record<string, number>>) => {
        const plan = planPreview(artifact, values);
        if (plan.lane !== 'program') {
          throw new Error(`Expected the program at ${JSON.stringify(values)}`);
        }
        return applyOutputs({ table: artifact.table, outputs: artifact.outputs, values: plan, check });
      };
    };
    expect(drawOn(touching)({ '/height': 12 }).faces.length).toBeGreaterThan(0);
    const draw = drawOn(await tracedOf('apart.ts'));
    expect(draw({ '/from': 10 }).faces.length).toBeGreaterThan(0);
    expect(() => draw({ '/from': 6 })).toThrow(/is not sound \(overlap\)/u);
  });

  it.each(Object.keys(joined))(
    'backs up the guards where solids of one shape slide over each other: %s',
    async (name) => {
      const { table, program, outputs } = await tracedOf(`${name}.ts`);
      const check = createDrawnCheck(table);
      expect(check.base).toEqual([]);
      // The words alone: no guard is asked.
      for (const x of joined[name]![1]) {
        const registers = evaluateScalarProgram(program, [x]);
        expect(() => applyOutputs({ table, outputs, values: registers, check }), String(x)).toThrow(
          /is not sound \(overlap\)/u,
        );
      }
    },
  );

  it('draws a solid that fills a bore or a closed hollow of another', async () => {
    const artifact = await tracedOf('filled.ts');
    expect(levelsOf(artifact)).toEqual({ radius: 'exact/lifted', core: 'exact/lifted' });
    const check = createDrawnCheck(artifact.table);
    expect(check.base).toEqual([]);
    for (const values of [{ '/radius': 5 }, { '/core': 12 }]) {
      const plan = planPreview(artifact, values);
      if (plan.lane !== 'program') {
        throw new Error(`Expected the program at ${JSON.stringify(values)}`);
      }
      expect(
        applyOutputs({ table: artifact.table, outputs: artifact.outputs, values: plan, check }).faces.length,
      ).toBeGreaterThan(0);
    }
  });

  it('offers no drag of what reaches two faces that lie over each other at the base, and keeps the rest', async () => {
    expect(levelsOf(await tracedOf('over.ts'))).toEqual({
      from: 'first-order/check-failed',
      height: 'first-order/check-failed',
      far: 'exact/lifted',
    });
  });

  it('takes `at-base` back too where two faces lie over each other: that base has no sound rate', async () => {
    expect(levelsOf(await tracedOf('ring-apart.ts'))).toEqual({ width: 'first-order/at-base', far: 'exact/lifted' });
    expect(levelsOf(await tracedOf('ring-over.ts'))).toEqual({
      width: 'first-order/check-failed',
      far: 'exact/lifted',
    });
  });

  it('tells of an overlap and of too much to test at once, each for its own parameters', async () => {
    expect(levelsOf(await tracedOf('comb-few-over.ts'))).toEqual({
      height: 'first-order/check-failed',
      tall: 'exact/lifted',
    });
    expect(levelsOf(await tracedOf('comb-apart.ts'))).toEqual({
      height: 'first-order/program-too-large',
      tall: 'first-order/program-too-large',
    });
    expect(levelsOf(await tracedOf('comb-over.ts'))).toEqual({
      height: 'first-order/check-failed',
      tall: 'first-order/program-too-large',
    });
  });
});
