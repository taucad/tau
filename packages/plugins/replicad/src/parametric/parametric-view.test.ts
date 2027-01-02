// @vitest-environment node
/**
 * The parametric artifact through the real runtime (charter W33): `brep` rendered with `parametric`.
 *
 * - X4's three models report X4's levels: 17 numeric parameters `exact`, two booleans structural.
 * - A7: at points inside the guards the program's words equal a fresh kernel build's.
 * - A model without rules degrades with reasons and never fails (I7).
 * - D33: a revolve with a cross hole passes the comparison at commit; a wrong program on it is caught and demoted.
 * - I8: the view extracts each part once, parametric or not, and the plain table stays the default.
 *
 * `TAU_PARAMETRIC_POINTS` sets the points a model is sampled at (default 6; the charter's evidence uses 100).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as LiftCore from '@taucad/brep-lift-core';
import type * as ShapeFunctions from 'replicad/shape-functions';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { esbuildBundler } from '@taucad/esbuild';
import { defineRuntime } from '@taucad/runtime/worker';
import { asKnownArtifact } from '@taucad/runtime/types';
import { readFaceTable, readParametricArtifact } from '@taucad/brep-table-core';
import type { ParametricArtifact, TracedArtifact } from '@taucad/brep-table-core';
import {
  createScalarProgramBuilder,
  planPreview,
  remapScalarNames,
  scalarOpArity,
  scalarOps,
  validateScalarNames,
} from '@taucad/scalar-core';
import type { ScalarName, ScalarRegisterOp } from '@taucad/scalar-core';
import type { AssembledProgram } from '#parametric/assemble.js';
import type * as CommitCheck from '#parametric/commit-check.js';
import { replicadKernel } from '#replicad.kernel.js';
import { exampleFiles } from '#tracer/trace.test-utils.js';

const calls = vi.hoisted(() => ({
  extractor: 0,
  /** Rewrites what the lift returns: a rule that is wrong away from the base. */
  corrupt: undefined as ((result: LiftCore.LiftResult) => LiftCore.LiftResult) | undefined,
  /** Rewrites the program the memo keeps for the next comparison. */
  keep: undefined as ((traced: AssembledProgram) => AssembledProgram) | undefined,
  /** Every comparison at commit, undefined where the program made no claim. */
  comparisons: [] as Array<CommitCheck.CommitComparison | undefined>,
}));

vi.mock('replicad/shape-functions', async (importOriginal) => {
  const original = await importOriginal<typeof ShapeFunctions>();
  return {
    ...original,
    extractFaceTableV1Bytes(...parameters: Parameters<typeof original.extractFaceTableV1Bytes>) {
      calls.extractor++;
      return original.extractFaceTableV1Bytes(...parameters);
    },
  };
});

vi.mock('@taucad/brep-lift-core', async (importOriginal) => {
  const original = await importOriginal<typeof LiftCore>();
  return {
    ...original,
    *liftSteps(input: LiftCore.LiftInput) {
      const result = yield* original.liftSteps(input);
      return calls.corrupt ? calls.corrupt(result) : result;
    },
  };
});

vi.mock('#parametric/commit-check.js', async (importOriginal) => {
  const original = await importOriginal<typeof CommitCheck>();
  return {
    ...original,
    createCommitMemo(): CommitCheck.CommitMemo {
      const memo = original.createCommitMemo();
      return {
        ...memo,
        *compare(commit) {
          const comparison = yield* memo.compare(commit);
          calls.comparisons.push(comparison);
          return comparison;
        },
        keep(commit, traced) {
          memo.keep(commit, traced && calls.keep ? calls.keep(traced) : traced);
        },
      };
    },
  };
});

vi.setConfig({ testTimeout: 600_000 });

const points = Number(process.env['TAU_PARAMETRIC_POINTS'] ?? 6);
const examples = ['hollow-box', 'ibeam', 'drinking-glass'] as const;

const crossHole = `
  import { draw, drawCircle } from 'replicad';
  export const defaultParams = { height: 40, radius: 20, bore: 5 };
  export default (p: typeof defaultParams) => {
    const body = draw([0, 0]).lineTo([p.radius, 0]).lineTo([p.radius, p.height]).lineTo([0, p.height]).close()
      .sketchOnPlane('XZ').revolve();
    return body.cut(drawCircle(p.bore).sketchOnPlane('YZ', -60).extrude(120).translateZ(17));
  };
`;

const sources: Record<string, string> = {
  ...Object.fromEntries(examples.map((name) => [`${name}.ts`, exampleFiles(name)['project/main.ts'] as string])),
  'hole-right.ts': crossHole,
  'hole-wrong.ts': `${crossHole}// wrong`,
  'ruleless.ts': `
    import { makeEllipsoid } from 'replicad';
    export const defaultParams = { radius: 8 };
    export default (p: typeof defaultParams) => makeEllipsoid(p.radius, 5, 6);
  `,
  'loft.ts': `
    import { drawCircle, drawRectangle } from 'replicad';
    export const defaultParams = { top: 8, bottom: 20, height: 15, label: 'x' };
    export default (p: typeof defaultParams) =>
      drawRectangle(p.bottom, p.bottom).sketchOnPlane('XY').loftWith(drawCircle(p.top).sketchOnPlane('XY', p.height));
  `,
  'posed.ts': `
    import { drawRoundedRectangle } from 'replicad';
    export const defaultParams = { width: 20, shift: 5, turn: 30 };
    export default (p: typeof defaultParams) => [
      drawRoundedRectangle(p.width, 12, 2).sketchOnPlane().extrude(6).translate([p.shift, 0, 3]).rotate(p.turn),
    ];
  `,
  'posed-third.ts': `
    import { drawRoundedRectangle } from 'replicad';
    export const defaultParams = { width: 20, shift: 5 };
    export default (p: typeof defaultParams) => [
      drawRoundedRectangle(p.width, 12, 2).sketchOnPlane().extrude(6).translate([p.shift / 3 + 1, 0, 3]),
    ];
  `,
  // `raise > 0` is false at 0 and stays false below: the base stands on the edge of the test.
  'held.ts': `
    import { drawRoundedRectangle } from 'replicad';
    export const defaultParams = { shift: 5, raise: 0 };
    export default (p: typeof defaultParams) => {
      const plate = drawRoundedRectangle(20, 12, 2).sketchOnPlane().extrude(6).translateX(p.shift);
      return p.raise > 0 ? plate.translateZ(p.raise) : plate;
    };
  `,
  'held-loft.ts': `
    import { drawCircle, drawRectangle } from 'replicad';
    export const defaultParams = { shift: 5, raise: 0 };
    export default (p: typeof defaultParams) => {
      const loft = drawRectangle(20, 20).sketchOnPlane('XY').loftWith(drawCircle(8).sketchOnPlane('XY', 15));
      return p.raise > 0 ? loft.translate([p.shift, 0, p.raise]) : loft.translateX(p.shift);
    };
  `,
  'slid.ts': `
    import { drawRoundedRectangle } from 'replicad';
    export const defaultParams = { width: 20, shift: 5 };
    export default (p: typeof defaultParams) =>
      drawRoundedRectangle(p.width, 12, 2).sketchOnPlane().extrude(6).translate([p.shift, 0, 3]);
  `,
  'predicate.ts': `
    import { drawRoundedRectangle } from 'replicad';
    export const defaultParams = { height: 20, wall: 2 };
    export default (p: typeof defaultParams) =>
      drawRoundedRectangle(30, 40, 4).sketchOnPlane().extrude(p.height)
        .shell(p.wall, (f) => f.when(({ element }) => element.center.z > p.height - 1));
  `,
  'combined.ts': `
    import { drawRoundedRectangle } from 'replicad';
    export const defaultParams = { height: 20, wall: 2 };
    export default (p: typeof defaultParams) =>
      drawRoundedRectangle(30, 40, 4).sketchOnPlane().extrude(p.height)
        .shell(p.wall, (f) => f.either([(g) => g.inPlane('XY', p.height)]));
  `,
  'counted.ts': `
    import { drawRoundedRectangle, EdgeFinder } from 'replicad';
    export const defaultParams = { height: 20, depth: 3 };
    export default (p: typeof defaultParams) => {
      const body = drawRoundedRectangle(30, 40, 4).sketchOnPlane().extrude(p.height);
      const found = new EdgeFinder().inPlane('XY', p.height).find(body);
      return found.length > 100 ? body.translateZ(p.depth) : body;
    };
  `,
  'coloured.ts': `
    import { drawRoundedRectangle } from 'replicad';
    export const defaultParams = { height: 21, fade: 0.5 };
    export default (p: typeof defaultParams) =>
      ({ shape: drawRoundedRectangle(30, 40, 4).sketchOnPlane().extrude(p.height), opacity: p.fade });
  `,
  'shared.ts': `
    import { drawRoundedRectangle, makeBaseBox, makeCylinder } from 'replicad';
    export const defaultParams = { width: 24, height: 9 };
    export default (p: typeof defaultParams) => {
      const plate = drawRoundedRectangle(p.width, 18, 3).sketchOnPlane().extrude(p.height);
      return [plate, plate.clone().translateX(50), makeBaseBox(p.width, 5, p.height).translateX(-50)];
    };
  `,
  'plain.ts': `
    import { makeBaseBox } from 'replicad';
    export const defaultParams = { width: 24, height: 9 };
    export default (p: typeof defaultParams) => makeBaseBox(p.width, 5, p.height);
  `,
};
const profile = (parameters: string, points: string, finish = '.extrude(p.d)'): string => `
  import { draw } from 'replicad';
  export const defaultParams = ${parameters};
  export default (p: typeof defaultParams) => draw([0, 0])${points}.close().sketchOnPlane()${finish};
`;
const bracket = '.lineTo([p.w, 0]).lineTo([p.w, p.t]).lineTo([p.t, p.t]).lineTo([p.t, p.h]).lineTo([0, p.h])';
const bracketBase = '{ w: 40, t: 5, h: 30, d: 20 }';
Object.assign(sources, {
  'bracket.ts': profile(bracketBase, bracket),
  'bracket-mirrored.ts': profile(bracketBase, bracket.replaceAll('[p.w', '[-p.w').replaceAll('[p.t', '[-p.t')),
  'wedge-hollow.ts': profile(
    '{ w: 40, t: 5, h: 30, d: 20 }',
    '.lineTo([p.w, 0]).lineTo([p.w, p.t]).lineTo([p.t, p.h]).lineTo([0, p.h])',
    ".extrude(p.d).shell(1, (f) => f.inPlane('XY', p.d))",
  ),
  'notched.ts': profile(
    '{ w: 40, n: 8, h: 30, d: 20 }',
    '.lineTo([p.w, 0]).lineTo([p.w, p.h]).lineTo([p.w - p.n, p.h]).lineTo([p.w - p.n, p.h - p.n]).lineTo([p.n, p.h - p.n]).lineTo([p.n, p.h]).lineTo([0, p.h])',
  ),
  'tapered.ts': profile(
    '{ w: 40, r: 6, h: 30, d: 20 }',
    '.lineTo([p.w, p.r]).lineTo([p.w - p.r, p.h]).lineTo([0, p.h])',
  ),
  'posed-cylinder.ts': `
    import { makeCylinder } from 'replicad';
    export const defaultParams = { r: 5, s: 4 };
    export default (p: typeof defaultParams) => makeCylinder(p.r, 10).translateX(p.s);
  `,
});
sources['posed-cylinder-wrong.ts'] = `${sources['posed-cylinder.ts']!}// wrong`;
sources['bracket-wrong.ts'] = `${sources['bracket.ts']!}// wrong`;
sources['posed-wrong.ts'] = `${sources['posed.ts']!}// wrong`;
sources['revisited.ts'] = `${sources['plain.ts']!}// revisited`;

const clientFor = (options: { compute?: 'memory' | 'off'; parameterTracing?: false } = {}) =>
  createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({
        kernels: [
          replicadKernel({
            wasm: 'single',
            ...(options.parameterTracing === false ? { parameterTracing: false } : {}),
          }),
        ],
        bundlers: [esbuildBundler()],
      }),
      fileSystem: fromMemoryFs(sources),
      ...(options.compute ? { compute: { mode: options.compute } } : {}),
    }),
  });

let client: ReturnType<typeof clientFor>;
beforeAll(() => {
  client = clientFor({ compute: 'memory' });
});
afterEach(() => {
  calls.corrupt = undefined;
  calls.keep = undefined;
});
afterAll(async () => client.shutdown());

type Request = Readonly<{
  parameters?: Record<string, unknown>;
  parametric?: boolean;
  from?: ReturnType<typeof clientFor>;
}>;

/** Build a source at some parameters and render its `brep` view. */
const contentOf = async (path: string, request: Request = {}): Promise<Uint8Array<ArrayBuffer>> => {
  const { parameters, parametric = true, from = client } = request;
  const document = from.open({ source: { path }, watch: false, ...(parameters ? { parameters } : {}) });
  try {
    const view = document.view('brep', parametric ? { options: { parametric } } : undefined);
    const outcome = await view.rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(`Expected a table: ${JSON.stringify(outcome)}`);
    }
    const known = asKnownArtifact(outcome.rendering.artifact);
    if (known?.mimeType !== 'model/vnd.tau.brep-table') {
      throw new Error(`Expected a brep-table artifact, not ${outcome.rendering.artifact.mimeType}`);
    }
    return known.content;
  } finally {
    document.close();
  }
};

const artifactOf = async (path: string, request?: Request): Promise<ParametricArtifact> => {
  const read = readParametricArtifact(await contentOf(path, request), { strict: true });
  if (!read.ok) {
    throw new Error(`${read.issues[0].code}: ${read.issues[0].message}`);
  }
  return read.value;
};

const tracedOf = async (path: string, request?: Request): Promise<TracedArtifact> => {
  const artifact = await artifactOf(path, request);
  if (artifact.capability !== 'traced') {
    throw new Error(`Expected a traced artifact, not ${artifact.capability}: ${JSON.stringify(artifact.slots)}`);
  }
  return artifact;
};

/** Level and reason of every slot, by name. */
const levelsOf = ({ slots }: ParametricArtifact): Record<string, string> =>
  Object.fromEntries(slots.map(({ name, level, reason }) => [name, `${level}/${reason}`]));

/** The largest difference between the program's words at `parameters` and another table's. */
const wordError = (
  artifact: TracedArtifact,
  parameters: Record<string, number>,
  kernel: ParametricArtifact,
): number => {
  const plan = planPreview(
    artifact,
    Object.fromEntries(Object.entries(parameters).map(([name, value]) => [`/${name}`, value])),
  );
  if (plan.lane === 'kernel') {
    throw new Error(`The point is outside the guards: ${JSON.stringify(plan.causes[0])}`);
  }
  let worst = 0;
  for (const [index, output] of artifact.outputs.entries()) {
    if (output.instance === undefined) {
      const difference = Math.abs(
        plan.outputs[index]! - kernel.table.floats(output.part, output.section)[output.word]!,
      );
      const turns = difference % (2 * Math.PI);
      worst = Math.max(worst, output.angle ? Math.min(turns, 2 * Math.PI - turns) : difference);
    }
  }
  return worst;
};

/** Points about the base that move every slot at once, inside the guards. */
const pointsInside = (artifact: TracedArtifact, count: number): Array<Record<string, number>> => {
  let seed = 7;
  const random = (): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  const found: Array<Record<string, number>> = [];
  for (let attempt = 0; attempt < count * 200 && found.length < count; attempt++) {
    const point = Object.fromEntries(artifact.slots.map(({ name, base }) => [name, base * (0.85 + 0.3 * random())]));
    const changed = Object.fromEntries(Object.entries(point).map(([name, value]) => [`/${name}`, value]));
    if (planPreview(artifact, changed).lane === 'program') {
      found.push(point);
    }
  }
  return found;
};

/** Freeze every output that slot `name` moves at its base value: right at the base, wrong everywhere else. */
const frozen =
  (name: string) =>
  (result: LiftCore.LiftResult): LiftCore.LiftResult => {
    const { program, slots, outputs, guards, names } = result.artifact;
    const target = slots.findIndex((slot) => slot.name === name);
    const builder = createScalarProgramBuilder();
    const registers: number[] = [];
    let cursor = 0;
    for (const code of program.ops) {
      const op = scalarOps[code]!;
      const args = [...program.args.subarray(cursor, cursor + scalarOpArity[op])];
      cursor += args.length;
      if (op === 'const') {
        registers.push(builder.constant(program.constants[args[0]!]!));
      } else if (op === 'slot') {
        registers.push(args[0] === target ? builder.constant(slots[target]!.base) : builder.slot(args[0]!));
      } else {
        registers.push(
          builder.emit(
            op as ScalarRegisterOp,
            args.map((register) => registers[register]!),
          ),
        );
      }
    }
    const frozenProgram = builder.build();
    // Some registers hold one constant now, and cannot have two names.
    const kept: ScalarName[] = [];
    for (const name of remapScalarNames(names, registers)) {
      if (validateScalarNames([...kept, name], frozenProgram.ops.length).length === 0) {
        kept.push(name);
      }
    }
    return {
      ...result,
      artifact: {
        ...result.artifact,
        program: frozenProgram,
        outputs: outputs.map((output) => ({ ...output, reg: registers[output.reg]! })),
        guards: guards.map((guard) => ({ ...guard, reg: registers[guard.reg]! })),
        names: kept,
      },
    };
  };

describe('X4 models through the runtime', () => {
  const expected = {
    'hollow-box': ['cornerRadius', 'height', 'length', 'thickness', 'width'],
    ibeam: ['beamHeight', 'beamWidth', 'flangeThickness', 'length', 'rootFilletRadius', 'webThickness'],
    'drinking-glass': ['baseFilletRadius', 'baseRadius', 'height', 'rimFilletRadius', 'topRadius', 'wallThickness'],
  };
  const outputs = { 'hollow-box': 712, ibeam: 844, 'drinking-glass': 272 };

  it.each(examples)('%s: every numeric parameter is exact and the program is right inside its guards', async (name) => {
    const artifact = await tracedOf(`${name}.ts`);
    expect(levelsOf(artifact)).toEqual(Object.fromEntries(expected[name].map((slot) => [slot, 'exact/lifted'])));
    expect(artifact.outputs).toHaveLength(outputs[name]);
    expect(artifact.checked.base.maxWordError).toBeLessThan(1e-9);
    expect(artifact.structural).toEqual(
      name === 'drinking-glass' ? ['/filletBase', '/filletRim'].map((pointer) => ({ pointer, reason: 'toggle' })) : [],
    );

    const sampled = pointsInside(artifact, points);
    expect(sampled).toHaveLength(points);
    let worst = 0;
    const before = calls.comparisons.length;
    for (const point of sampled) {
      // oxlint-disable-next-line no-await-in-loop -- one kernel build at a time.
      const kernel = await tracedOf(`${name}.ts`, { parameters: { ...point } });
      expect(kernel.structure).toBe(artifact.structure);
      worst = Math.max(worst, wordError(artifact, point, kernel));
      // Each of those builds also compared the artifact before it: none was demoted.
      expect(Object.values(levelsOf(kernel))).toEqual(expected[name].map(() => 'exact/lifted'));
    }
    // The comparisons those commits made, in 64-bit words; undefined where one point is outside another's guards.
    const compared = calls.comparisons.slice(before).filter((comparison) => comparison !== undefined);
    const worstAtCommit = Math.max(...compared.map(({ maxWordError }) => maxWordError));
    expect(compared.length).toBeGreaterThan(0);
    expect(worstAtCommit).toBeLessThan(1e-6);
    if (process.env['TAU_PARAMETRIC_POINTS']) {
      console.info(
        `${name}: ${String(points)} points, largest word error ${worst.toExponential(2)} (f32 table words); ` +
          `${String(compared.length)} comparisons at commit, largest ${worstAtCommit.toExponential(2)} (f64 words)`,
      );
    }
    expect(worst).toBeLessThan(1e-4);
  });
});

describe('levels never fail a build', () => {
  it.each([
    ['ruleless.ts', { radius: 'first-order/no-rule' }],
    ['loft.ts', { bottom: 'first-order/no-rule', height: 'first-order/no-rule', top: 'first-order/no-rule' }],
  ])('%s degrades with a reason', async (path, levels) => {
    const artifact = await artifactOf(path);
    expect(artifact.capability).toBe('anchors');
    expect(levelsOf(artifact)).toEqual(levels);
    expect(artifact.slots.every(({ detail }) => detail?.endsWith('(no rule)'))).toBe(true);
  });

  it.each(['held.ts', 'held-loft.ts'])('%s previews from a base on the edge of a script test', async (path) => {
    const artifact = await tracedOf(path);
    expect(artifact.guards.some(({ source }) => source === 'script')).toBe(true);
    expect(planPreview(artifact, { '/shift': 9 }).lane).toBe('program');
    expect(planPreview(artifact, { '/raise': 1 }).lane).toBe('kernel');
  });

  it('gives a posed part a pose program beside its lifted words', async () => {
    const artifact = await tracedOf('posed.ts');
    expect(levelsOf(artifact)).toMatchObject({ shift: 'pose/transform-only', turn: 'pose/transform-only' });
    expect(artifact.outputs.filter(({ instance }) => instance === 0)).toHaveLength(12);
    // The kernel at other poses confirms the predicted transform.
    const moved = await tracedOf('posed.ts', { parameters: { width: 23, shift: 9, turn: 75 } });
    expect(levelsOf(moved)).toEqual(levelsOf(artifact));
    expect(calls.comparisons.at(-1)).toMatchObject({ demoted: [] });
    expect(calls.comparisons.at(-1)!.words).toBeGreaterThan(0);
    expect(calls.comparisons.at(-1)!.maxWordError).toBeLessThan(1e-9);
  });

  it('keeps the lifted words of a slid part exact', async () => {
    const levels = { shift: 'pose/transform-only', width: 'exact/lifted' };
    expect(levelsOf(await tracedOf('slid.ts'))).toEqual(levels);
    expect(levelsOf(await tracedOf('slid.ts', { parameters: { width: 23, shift: 9 } }))).toEqual(levels);
    expect(calls.comparisons.at(-1)).toMatchObject({ demoted: [] });
    expect(calls.comparisons.at(-1)!.words).toBeGreaterThan(100);
    expect(calls.comparisons.at(-1)!.maxWordError).toBeLessThan(1e-9);
  });

  it('carries the names of both programs, and draws by no artifact that says nothing of them', async () => {
    const artifact = await tracedOf('posed-third.ts');
    expect(artifact.producer.lift).toBe('brep-lift/1');
    expect(artifact.names?.some(({ name }) => name === 'given')).toBe(true);
    expect(validateScalarNames(artifact.names!, artifact.program.ops.length)).toEqual([]);
    expect(planPreview(artifact, { '/shift': 9 }).lane).toBe('program');
    const { names: _names, ...silent } = artifact;
    expect(planPreview(silent, { '/shift': 9 })).toEqual({ lane: 'kernel', causes: [{ cause: 'rounding' }] });
  });

  it('demotes a pose the kernel does not confirm', async () => {
    calls.keep = (traced) => ({
      ...traced,
      // The x and y translations swapped: right at the base, where both are 0.
      outputs: traced.outputs.map((output) =>
        output.instance !== undefined && output.component >= 9 && output.component <= 10
          ? { ...output, component: 19 - output.component }
          : output,
      ),
    });
    await tracedOf('posed-wrong.ts');
    const moved = await tracedOf('posed-wrong.ts', { parameters: { width: 20, shift: 9, turn: 30 } });
    expect(levelsOf(moved)).toMatchObject({ shift: 'first-order/check-failed', turn: 'pose/transform-only' });
  });

  it.each(['predicate.ts', 'combined.ts'])('%s: a selection the clauses do not describe is not exact', async (path) => {
    const { height } = levelsOf(await artifactOf(path));
    expect(height).not.toMatch(/^exact/u);
  });

  it('does not trust a selection the script reads itself', async () => {
    expect(levelsOf(await artifactOf('counted.ts'))['height']).toMatch(/^(?:first-order\/no-guard|structural\/)/u);
  });

  it('keeps a value returned beside the shape structural', async () => {
    expect(levelsOf(await artifactOf('coloured.ts'))).toEqual({ fade: 'structural/escape', height: 'exact/lifted' });
  });

  it.each([
    ['includes', '[30].includes(p.width)'],
    ['indexOf', '[30].indexOf(p.width) === 0'],
    ['Set.has', 'new Set([30]).has(p.width)'],
    ['Map.has', 'new Map([[30, 1]]).has(p.width)'],
    ['Object.is', 'Object.is(p.width, 30)'],
    ['Object.values', 'Object.values(p).includes(30)'],
    ['JSON', "JSON.stringify(p).includes('30')"],
    ['a property key', '({ 30: true } as Record<number, boolean>)[p.width]'],
    ['a length the program rounds otherwise', 'Math.hypot(p.width, 60) > 65'],
  ])('is not exact when the script compares by %s', async (_name, test) => {
    const path = `hidden-${String(Object.keys(sources).length)}.ts`;
    sources[path] = `
      import { makeBaseBox } from 'replicad';
      export const defaultParams = { width: 25, height: 9 };
      export default (p: typeof defaultParams) => makeBaseBox(p.width, ${test} ? 12 : 5, p.height);
    `;
    const from = clientFor({ compute: 'memory' });
    try {
      expect(levelsOf(await artifactOf(path, { from }))['width']).toMatch(
        /^structural\/(?:escape|equality|rounding)$/u,
      );
    } finally {
      await from.shutdown();
    }
  });

  it('lifts a shape used twice and the primitives with a rule', async () => {
    expect(levelsOf(await artifactOf('shared.ts'))).toEqual({ height: 'exact/lifted', width: 'exact/lifted' });
  });
});

describe('the comparison at commit (D33)', () => {
  const next = { height: 43, radius: 21, bore: 5.5 };

  it('passes a revolve with a cross hole', async () => {
    const base = await tracedOf('hole-right.ts');
    const moved = await tracedOf('hole-right.ts', { parameters: next });
    expect(moved.structure).toBe(base.structure);
    expect(base.outputs.length).toBeGreaterThan(0);
    expect(levelsOf(moved)).toEqual(levelsOf(base));
    expect(Object.values(levelsOf(moved)).join(' ')).not.toContain('check-failed');
    expect(calls.comparisons.at(-1)).toMatchObject({ demoted: [] });
    expect(calls.comparisons.at(-1)!.words).toBeGreaterThan(20);
    expect(calls.comparisons.at(-1)!.maxWordError).toBeLessThan(1e-9);
  });

  it('catches a wrong program on it, and keeps the demotion for the structure', async () => {
    calls.corrupt = frozen('radius');
    const base = await tracedOf('hole-wrong.ts');
    expect(Object.values(levelsOf(base)).join(' ')).not.toContain('check-failed');
    const moved = await tracedOf('hole-wrong.ts', { parameters: { height: 40, radius: 22, bore: 5 } });
    expect(levelsOf(moved)['radius']).toBe('first-order/check-failed');
    expect(levelsOf(moved)['height']).toBe(levelsOf(base)['height']);
    const later = await tracedOf('hole-wrong.ts', { parameters: { height: 44, radius: 22, bore: 5 } });
    expect(levelsOf(later)['radius']).toBe('first-order/check-failed');
  });
});

/** Freeze only the outputs that write a surface's radius. */
const frozenRadius = (result: LiftCore.LiftResult): LiftCore.LiftResult => {
  const { artifact } = result;
  const radius = artifact.outputs.findIndex(({ section, word }) => section === 'surfaces' && word === 12);
  const held = frozen('r')(result).artifact;
  // Both programs in one: the frozen registers after the right ones.
  const shift = artifact.program.ops.length;
  const args: number[] = [];
  let cursor = 0;
  for (const code of held.program.ops) {
    const op = scalarOps[code]!;
    for (let index = 0; index < scalarOpArity[op]; index++) {
      const value = held.program.args[cursor++]!;
      args.push(op === 'const' ? value + artifact.program.constants.length : op === 'slot' ? value : value + shift);
    }
  }
  return {
    ...result,
    artifact: {
      ...artifact,
      program: {
        ...artifact.program,
        ops: Uint8Array.from([...artifact.program.ops, ...held.program.ops]),
        args: Uint32Array.from([...artifact.program.args, ...args]),
        constants: Float64Array.from([...artifact.program.constants, ...held.program.constants]),
      },
      outputs: artifact.outputs.map((output, index) =>
        index === radius ? { ...output, reg: held.outputs[index]!.reg + shift } : output,
      ),
    },
  };
};

describe('the comparison is of surfaces, not of words', () => {
  // The kernel puts a plane's origin where the wire's points lead it, so it slides in the plane as a parameter moves.
  it.each([
    ['bracket.ts', { w: 45, t: 5, h: 30, d: 20 }],
    ['bracket.ts', { w: 37, t: 6, h: 33, d: 24 }],
    ['bracket-mirrored.ts', { w: 45, t: 6, h: 33, d: 20 }],
    ['wedge-hollow.ts', { w: 45, t: 5, h: 33, d: 20 }],
    ['notched.ts', { w: 45, n: 7, h: 33, d: 21 }],
    ['tapered.ts', { w: 45, r: 7, h: 33, d: 21 }],
  ])('%s keeps its levels at %o', async (path, parameters) => {
    const base = await tracedOf(path);
    expect(Object.values(levelsOf(base)).join(' ')).toContain('exact/lifted');
    const moved = await tracedOf(path, { parameters });
    expect(calls.comparisons.at(-1)).toMatchObject({ demoted: [] });
    expect(calls.comparisons.at(-1)!.maxWordError).toBeLessThan(1e-6);
    expect(levelsOf(moved)).toEqual(levelsOf(base));
  });

  it('still catches a plane that should have moved', async () => {
    calls.corrupt = frozen('w');
    await tracedOf('bracket-wrong.ts');
    const moved = await tracedOf('bracket-wrong.ts', { parameters: { w: 45, t: 5, h: 30, d: 20 } });
    expect(levelsOf(moved)).toMatchObject({ w: 'first-order/check-failed', d: 'exact/lifted' });
  });

  it("compares a posed part's radius", async () => {
    const right = await tracedOf('posed-cylinder.ts');
    expect(levelsOf(right)).toEqual({ r: 'exact/lifted', s: 'pose/transform-only' });
    expect(levelsOf(await tracedOf('posed-cylinder.ts', { parameters: { r: 6, s: 7 } }))).toEqual(levelsOf(right));
    calls.corrupt = frozenRadius;
    await tracedOf('posed-cylinder-wrong.ts');
    const moved = await tracedOf('posed-cylinder-wrong.ts', { parameters: { r: 6, s: 4 } });
    expect(levelsOf(moved)).toMatchObject({ r: 'first-order/check-failed', s: 'pose/transform-only' });
  });
});

describe('the view (I8)', () => {
  it('answers with the plain table unless asked, and extracts each part once either way', async () => {
    const parameters = { width: 31, height: 9 };
    const before = calls.extractor;
    const plain = await contentOf('plain.ts', { parameters, parametric: false });
    const table = readFaceTable(plain, { strict: true });
    expect(table.ok).toBe(true);
    const artifact = await artifactOf('plain.ts', { parameters });
    expect(calls.extractor - before).toBe(1);
    expect(artifact.structure).toBe(table.ok ? table.value.header.structure : '');
  });

  it('keeps the trace of a build it returns to', async () => {
    const first = await artifactOf('revisited.ts');
    await artifactOf('revisited.ts', { parameters: { width: 25, height: 9 } });
    const again = await artifactOf('revisited.ts');
    expect(levelsOf(again)).toEqual(levelsOf(first));
  });

  it.each([
    ['compute reuse is off', { compute: 'off' }, 'structural/parity-unavailable'],
    ['the project opted out', { compute: 'memory', parameterTracing: false }, 'structural/opted-out'],
  ] as const)('gives capability table when %s', async (_case, options, level) => {
    const from = clientFor(options);
    try {
      const artifact = await artifactOf('plain.ts', { from });
      expect(artifact.capability).toBe('table');
      expect(levelsOf(artifact)).toEqual({ height: level, width: level });
    } finally {
      await from.shutdown();
    }
  });
});
