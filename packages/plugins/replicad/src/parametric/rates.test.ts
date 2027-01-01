// @vitest-environment node
/* oxlint-disable eslint/no-await-in-loop, eslint/new-cap -- one kernel builds one model at a time, and OpenCascade names its methods in capitals. */
/**
 * The rates of `@taucad/brep-table-core/rates` against the kernel (charter "Differentiable and provable kernels", G2).
 *
 * The rates come from the artifact of one build; OpenCascade then builds the model twice, a little to each side of
 * every parameter, and measures volume and balance. The two share no code after the first build. `RATES_ALL=1` takes
 * every example, the slow ones too, `RATES_OUT` names a JSON file for what was found, and `RATES_SHIFT=0.03` makes the
 * models at other sizes than their defaults: each parameter with a rate up to that share larger or smaller.
 */
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Shape3D } from 'replicad';
import { readParametricArtifact } from '@taucad/brep-table-core';
import { massRates } from '@taucad/brep-table-core/rates';
import type { MassRate, MassRates, ParameterRate } from '@taucad/brep-table-core/rates';
import { esbuildBundler } from '@taucad/esbuild';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { asKnownArtifact } from '@taucad/runtime/types';
import { defineRuntime } from '@taucad/runtime/worker';
import { replicadKernel } from '#replicad.kernel.js';
import {
  buildPlain,
  createProjectVm,
  defaultParameters,
  exampleFiles,
  exampleNames,
  initReplicad,
  library,
} from '#tracer/trace.test-utils.js';

vi.setConfig({ testTimeout: 1_200_000 });
beforeAll(async () => {
  await initReplicad();
}, 120_000);

type Files = Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>;
const entry = 'project/main.ts';

/** The rates of a model, at its defaults unless told otherwise, or undefined when it has no `brep` view. */
const ratesOf = async (files: Files, parameters?: Record<string, unknown>): Promise<MassRates | undefined> => {
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({ kernels: [replicadKernel({ wasm: 'single' })], bundlers: [esbuildBundler()] }),
      fileSystem: fromMemoryFs(files),
      compute: { mode: 'memory' },
    }),
  });
  try {
    const document = client.open({ source: { path: entry }, watch: false, ...(parameters ? { parameters } : {}) });
    const outcome = await document.view('brep', { options: { parametric: true } }).rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      return undefined;
    }
    const known = asKnownArtifact(outcome.rendering.artifact);
    const read = known?.mimeType === 'model/vnd.tau.brep-table' ? readParametricArtifact(known.content) : undefined;
    return read?.ok ? massRates(read.value) : undefined;
  } finally {
    await client.shutdown();
  }
};

/** Volume and balance as OpenCascade measures the finished shapes. */
const measured = (value: unknown): MassRate => {
  const { shapes: listed = value } = value as { shapes?: unknown };
  const shapes = (Array.isArray(listed) ? listed : [listed]).map((item: unknown) =>
    typeof item === 'object' && item !== null && 'shape' in item ? item.shape : item,
  ) as Shape3D[];
  let volume = 0;
  const moment = [0, 0, 0];
  const oc = library.getOC();
  for (const shape of shapes) {
    // The library asks for a share of 1e-5, which on a free-form face is too coarse for the balance.
    const properties = new oc.GProp_GProps();
    oc.BRepGProp.VolumeProperties(shape.wrapped, properties, 1e-12, false, false);
    const held = properties.Mass();
    const centre = properties.CentreOfMass();
    volume += held;
    for (const [axis, at] of [centre.X(), centre.Y(), centre.Z()].entries()) {
      moment[axis]! += at * held;
    }
    centre.delete();
    properties.delete();
  }
  return { volume, mass: volume, centre: moment.map((item) => item / volume) as [number, number, number] };
};

type Row = Readonly<{
  pointer: string;
  kind: ParameterRate['kind'];
  side?: 'below' | 'above';
  reason?: string;
  volume?: number;
  centre?: number;
}>;

/** Compare every rate of a model with two builds; the differences are shares of the part's size a unit. */
const compare = async (files: Files): Promise<{ rows: Row[]; volume: number }> => {
  let answer = await ratesOf(files);
  if (!answer) {
    return { rows: [], volume: 0 };
  }
  const vm = await createProjectVm(files);
  const bundle = await vm.bundle(entry);
  const executed = await vm.execute(bundle.code);
  const defaults = defaultParameters(executed.success ? executed.value : undefined);
  const share = Number(process.env['RATES_SHIFT'] ?? 0);
  if (share !== 0) {
    for (const [index, { pointer, kind }] of answer.parameters.entries()) {
      const name = pointer.slice(1);
      if (kind !== 'none' && typeof defaults[name] === 'number') {
        // Steps of the golden ratio: no two parameters keep a ratio they had.
        defaults[name] *= 1 + share * (2 * ((index * 0.618 + 0.3) % 1) - 1);
      }
    }
    answer = await ratesOf(files, defaults);
    if (!answer) {
      throw new Error('The model with shifted sizes has no parametric artifact to compare');
    }
  }
  const at = async (pointer: string, by: number): Promise<MassRate> => {
    const parameters = structuredClone(defaults);
    const path = pointer.slice(1).split('/');
    let holder = parameters;
    for (const key of path.slice(0, -1)) {
      holder = holder[key] as Record<string, unknown>;
    }
    holder[path.at(-1)!] = (holder[path.at(-1)!] as number) + by;
    return measured(await buildPlain(vm, entry, parameters));
  };
  const rows: Row[] = [];
  let volume = 0;
  if (answer.mass) {
    const kernel = measured(await buildPlain(vm, entry, defaults));
    volume = Math.abs(kernel.volume / answer.mass.volume - 1);
  }
  for (const parameter of answer.parameters) {
    const { pointer, kind } = parameter;
    if (kind === 'none') {
      rows.push({ pointer, kind, reason: `${parameter.reason}: ${parameter.detail ?? ''}` });
      continue;
    }
    let value: unknown = defaults;
    for (const key of pointer.slice(1).split('/')) {
      value = (value as Record<string, unknown>)[key];
    }
    const from = value as number;
    const size = Math.cbrt(answer.mass!.volume);
    const against = ({ volume: speed, centre }: MassRate, turn: (of: (at: MassRate) => number) => number) => ({
      volume: Math.abs(turn((item) => item.volume) - speed) / Math.max(Math.abs(speed), size ** 2 * 1e-3),
      // In mm a unit, and as a share of a balance that moves faster than that.
      centre:
        Math.max(...centre.map((item, axis) => Math.abs(turn((built) => built.centre[axis]!) - item))) /
        Math.max(1, ...centre.map((item) => Math.abs(item))),
    });
    if (kind === 'smooth') {
      const { rate, below, above } = parameter;
      const least = 1e-3 * Math.max(1, Math.abs(from));
      // A rate that holds at the value alone says nothing of how far the two builds may go.
      const step = above.to === from ? least : Math.min(least, (above.to - from) / 2, (from - below.to) / 2);
      const [up, down] = [await at(pointer, step), await at(pointer, -step)];
      rows.push({ pointer, kind, ...against(rate, (of) => (of(up) - of(down)) / (2 * step)) });
      continue;
    }
    const here = await at(pointer, 0);
    for (const [side, sign] of [
      ['below', -1],
      ['above', 1],
    ] as const) {
      const answered = parameter[side];
      if (answered.kind === 'none') {
        rows.push({ pointer, kind, side, reason: `${answered.reason}: ${answered.detail ?? ''}` });
        continue;
      }
      // Three points on one side, which is exact for a parabola as the two-sided difference is.
      const least = 1e-3 * Math.max(1, Math.abs(from));
      const room = Math.abs(answered.reach.to - from) / 3;
      const step = sign * (room === 0 ? least : Math.min(least, room));
      const [near, far] = [await at(pointer, step), await at(pointer, 2 * step)];
      rows.push({
        pointer,
        kind,
        side,
        ...against(answered.rate, (of) => (4 * of(near) - 3 * of(here) - of(far)) / (2 * step)),
      });
    }
  }
  vm.dispose();
  return { rows, volume };
};

const found: Record<string, unknown> = {};
afterAll(() => {
  const out = process.env['RATES_OUT'];
  if (out) {
    writeFileSync(out, JSON.stringify(found, undefined, 1));
  }
});

const quick = [
  'drinking-glass',
  'hex-screwdriver',
  'hollow-box',
  'ibeam',
  'led-matrix',
  'lego',
  'pot-plant',
  'rao-nozzle',
  'six-axis-arm',
  'staircase',
  't-slot-rail',
  'table',
];
const only = process.env['RATES_ONLY']?.split(',');

describe('rates against two builds', () => {
  it.each(only ?? (process.env['RATES_ALL'] === '1' ? exampleNames() : quick))('%s', async (name) => {
    const { rows, volume } = await compare(exampleFiles(name));
    found[name] = { volume, rows };
    for (const row of rows) {
      if (row.volume !== undefined) {
        const label = `${row.pointer}${row.side ? ` ${row.side}` : ''}`;
        expect(row.volume, `${label}: volume`).toBeLessThan(1e-4);
        expect(row.centre, `${label}: balance`).toBeLessThan(1e-4);
      }
    }
  });
});

it('should follow a free-form side that is extruded, turned, moved and cut', async () => {
  const model = `import { draw, drawCircle } from 'replicad';
export const defaultParams = { width: 24, bulge: 9, height: 15, hole: 4, angle: 20, place: 6 };
export default (p: typeof defaultParams) =>
  draw().hLine(p.width).cubicBezierCurveTo([0, 12], [p.width + 4, p.bulge], [6, 20]).close().sketchOnPlane()
    .extrude(p.height).cut(drawCircle(p.hole / 2).sketchOnPlane().extrude(60).translate([8, 6, -5]))
    .rotate(p.angle, [0, 0, 0], [1, 0, 0]).translate([p.place, 0, 0])
    .fuse(draw([5, 40]).hLine(p.width).quadraticBezierCurveTo([5, 60], [p.bulge, 48]).close()
      .sketchOnPlane('YZ').revolve([0, 1, 0]).translate([0, 0, 200]));
`;
  const { rows } = await compare({ [entry]: model });
  expect(rows).toHaveLength(6);
  for (const { pointer, volume, centre } of rows) {
    expect(volume, `${pointer}: volume`).toBeLessThan(1e-4);
    expect(centre, `${pointer}: balance`).toBeLessThan(1e-4);
  }
});

it.each([
  {
    name: 'a rounded edge over a point in the middle of a side',
    parameters: '{ a: 12, h: 10, r: 2 }',
    model: `draw([0, 0]).hLine(30).vLine(p.a).vLine(30 - p.a).hLine(-30).close().sketchOnPlane().extrude(p.h)
      .fillet(p.r, (e) => e.inPlane('XY', p.h))`,
    kinds: { '/a': 'smooth', '/h': 'smooth', '/r': 'smooth' },
  },
  {
    name: 'a turned profile that comes back to the axis',
    parameters: '{ w: 12, h: 20 }',
    model: `draw([0, 0]).hLine(p.w).vLine(p.h).hLine(-p.w).close().sketchOnPlane('XZ').revolve()`,
    kinds: { '/w': 'none', '/h': 'smooth' },
  },
])('should follow $name', async ({ parameters, model, kinds }) => {
  const { rows } = await compare({
    [entry]: `import { draw } from 'replicad';
export const defaultParams = ${parameters};
export default (p: typeof defaultParams) => ${model};
`,
  });
  expect(Object.fromEntries(rows.map(({ pointer, kind }) => [pointer, kind]))).toEqual(kinds);
  for (const { pointer, kind, volume, centre } of rows) {
    if (kind !== 'none') {
      expect(volume, `${pointer}: volume`).toBeLessThan(1e-4);
      expect(centre, `${pointer}: balance`).toBeLessThan(1e-4);
    }
  }
});

/** A 10 by 20 plate as high as an expression of `p` says. */
const plate = (parameters: string, height: string): Files => ({
  [entry]: `import { drawRectangle } from 'replicad';
export const defaultParams = ${parameters};
export default function main(p = defaultParams) {
  return drawRectangle(10, 20).sketchOnPlane().extrude(${height});
}
`,
});

/** The volume rates of a parameter to each side; `none` where there is none. */
const sidesOf = async (files: Files, pointer: string): Promise<unknown> => {
  const rates = await ratesOf(files);
  const answer = rates?.parameters.find((item) => item.pointer === pointer);
  if (answer?.kind !== 'corner') {
    return answer?.kind === 'smooth' ? answer.rate.volume : answer?.kind;
  }
  return [answer.below, answer.above].map((side) => (side.kind === 'rate' ? side.rate.volume : side.kind));
};

describe('rates where a script turns', () => {
  it.each([
    { name: 'a tie of min', parameters: '{ a: 5, b: 5 }', height: 'Math.min(p.a, p.b)', expected: [200, 0] },
    { name: 'a tie of max', parameters: '{ a: 5, b: 5 }', height: 'Math.max(p.a, p.b)', expected: [0, 200] },
    { name: 'an absolute value at zero', parameters: '{ a: 0 }', height: '5 + Math.abs(p.a)', expected: [-200, 200] },
    { name: 'a value the script rounds', parameters: '{ a: 2.5 }', height: '5 + Math.floor(p.a)', expected: 'none' },
    {
      name: 'a loop count',
      parameters: '{ a: 3 }',
      height: 'Array.from({ length: p.a }, () => 2).reduce((x, y) => x + y, 0)',
      expected: 'none',
    },
    {
      name: 'a test of the script at its edge',
      parameters: '{ a: 0 }',
      height: 'p.a > 0 ? 5 + 2 * p.a : 5',
      expected: [0, 'none'],
    },
  ])('$name', async ({ parameters, height, expected }) => {
    const found = await sidesOf(plate(parameters, height), '/a');
    const near = (item: unknown): unknown => (typeof item === 'number' ? Math.round(item * 1e6) / 1e6 + 0 : item);
    expect(Array.isArray(found) ? found.map((item) => near(item)) : near(found)).toEqual(expected);
  });
});
