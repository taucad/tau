// @vitest-environment node
/** The operation stream the lift reads, from records as the tracer cache writes them (charter W33). */
import { describe, expect, it } from 'vitest';
import { createScalarTracer, nodeOf } from '@taucad/scalar-core/tracer';
import type { Scalar } from '@taucad/scalar-core/tracer';
import { liftStream, reachOf, replicadLiftRules } from '#parametric/lift-operations.js';
import type { LiftStreamInput, TracedOperation } from '#parametric/lift-operations.js';
import type { Origins } from '#tracer/object-origins.js';

/** A shape, sketch or pen, by identity. */
class Item {
  public label = '';
}
const item = (label: string): Item => Object.assign(new Item(), { label });

const tracer = createScalarTracer();
const traced = tracer.parameters({ a: 1, b: 2 }) as unknown as Record<'a' | 'b', Scalar>;
const { a, b } = traced;
/** What the lift reads of them. */
const [nodeA, nodeB] = [nodeOf(a), nodeOf(b)];

type Fields = Partial<Omit<TracedOperation, 'op'>>;
const record = (op: string, fields: Fields = {}): TracedOperation => ({
  op,
  receiver: undefined,
  args: [],
  clauses: [],
  ...fields,
});

const streamOf = (
  operations: readonly TracedOperation[],
  delivered: readonly unknown[],
  { origins = new Map(), ...rest }: Partial<LiftStreamInput> & { readonly origins?: Origins } = {},
) =>
  liftStream({
    operations,
    reach: reachOf({ operations, origins, count: 2 }),
    asked: [],
    delivered,
    looseClauses: [],
    elementOwners: [],
    returned: delivered,
    posed: new Map(),
    parameters: ['/a', '/b'],
    guards: [],
    ...rest,
  });

const labelsOf = (args: readonly unknown[]): unknown[] =>
  args.map((argument) => (argument as { label?: unknown }).label);

/** A box of width `width`, as its records and its solid. */
const box = (name: string, width: Scalar | number) => {
  const [drawing, sketch, solid] = [item(`${name} drawing`), item(`${name} sketch`), item(name)];
  return {
    solid,
    drawing,
    records: [
      record('drawRectangle', { args: [width, 5], result: drawing }),
      record('Drawing.sketchOnPlane', { receiver: drawing, result: sketch }),
      record('Sketch.extrude', { receiver: sketch, args: [3], result: solid }),
    ],
  };
};

describe('liftStream', () => {
  it('writes operands before their operation, whatever order the script made them in', () => {
    const tool = box('tool', b);
    const body = box('body', a);
    const result = item('result');
    const { operations } = streamOf(
      [...tool.records, ...body.records, record('Shape.cut', { receiver: body.solid, args: [tool.solid], result })],
      [result],
    );
    expect(operations.map(({ op, args }) => [op, args[0]])).toEqual([
      ['drawRectangle', nodeA],
      ['Drawing.sketchOnPlane', undefined],
      ['Sketch.extrude', 3],
      ['drawRectangle', nodeB],
      ['Drawing.sketchOnPlane', undefined],
      ['Sketch.extrude', 3],
      ['Shape.cut', undefined],
    ]);
  });

  it('leaves out operations that reach no delivered shape, and limits their parameters: one may fail and be caught', () => {
    const [kept, dropped] = [box('kept', a), box('dropped', b)];
    const { operations, limits } = streamOf([...dropped.records, ...kept.records], [kept.solid]);
    expect(operations).toHaveLength(3);
    expect(new Set(limits.map(({ pointer, level, reason }) => `${pointer} ${level} ${reason}`))).toEqual(
      new Set(['/b first-order no-guard']),
    );
    const copies = [...kept.records, record('Shape.clone', { receiver: kept.solid, result: item('copy') })];
    expect(streamOf(copies, [kept.solid]).limits).toEqual([]);
  });

  it('follows an object no operation made to what the library was asked for it', () => {
    const [body, other] = [box('body', a), box('other', b)];
    const [plane, unknown] = [item('plane'), item('unknown')];
    const operations = [...body.records, ...other.records];
    const { reaching } = reachOf({ operations, origins: new Map([[plane, new Set([body.solid, 5])]]), count: 2 });
    expect([...reaching([plane])]).toEqual([0]);
    expect([...reaching([[other.solid], { at: plane }])].toSorted((x, y) => x - y)).toEqual([0, 1]);
    expect([...reaching([unknown])]).toEqual([0, 1]);
    // An object seen before an operation gave it: the operation did not make it.
    const origins: Origins = new Map<unknown, 'unknown'>([[body.solid, 'unknown']]);
    expect([...reachOf({ operations, origins, count: 2 }).reaching([body.solid])]).toEqual([0, 1]);
    expect(labelsOf(streamOf(operations, [body.solid], { origins }).operations.at(-1)!.args)).toEqual([0, 1]);
  });

  it('carries what a callback of an operation returned', () => {
    const { solid, records } = box('body', 5);
    const result = item('result');
    const fillet = record('Shape.fillet', { receiver: solid, args: [() => b], returned: new Set([1]), result });
    expect(labelsOf(streamOf([...records, fillet], [result]).operations.at(-1)!.args)).toEqual([1]);
    const [drawing, swept] = [item('drawing'), item('swept')];
    const inner = record('drawCircle', { args: [a], result: drawing });
    const sweep = record('Sketch.sweepSketch', {
      receiver: solid,
      args: [() => drawing],
      handed: [drawing],
      result: swept,
    });
    expect(labelsOf(streamOf([...records, inner, sweep], [swept]).operations.at(-1)!.args)).toEqual([0]);
  });

  it('writes a pen in one run, and as one unknown operation when a step has no rule', () => {
    const pen = item('pen');
    const drawing = item('drawing');
    const step = (op: string, ...args: unknown[]) => record(op, { receiver: pen, args, result: pen });
    const close = record('Pen.close', { receiver: pen, result: drawing });
    const start = record('draw', { result: pen });
    expect(streamOf([start, step('Pen.hLine', a), step('Pen.vLine', 4), close], [drawing]).operations).toEqual([
      { op: 'draw', args: [] },
      { op: 'Pen.hLine', args: [nodeA] },
      { op: 'Pen.vLine', args: [4] },
      { op: 'Pen.close', args: [] },
    ]);
    const unknown = streamOf(
      [start, step('Pen.hLine', a), step('Pen.smoothSplineTo', [4, b]), close],
      [drawing],
    ).operations;
    expect(unknown.map(({ op }) => op)).toEqual(['Pen.smoothSplineTo (no rule)']);
    expect(labelsOf(unknown[0]!.args)).toEqual([0, 1]);
  });

  it('writes an operation without a rule under a name the rules do not hold, with every parameter behind it', () => {
    const { solid, records } = box('body', a);
    const result = item('result');
    const operations = [
      ...records,
      record('Shape.chamfer', { receiver: solid, args: [{ distance: b, angle: 30 }], result }),
    ];
    const last = streamOf(operations, [result]).operations.at(-1)!;
    expect(replicadLiftRules.has(last.op)).toBe(false);
    expect(labelsOf(last.args)).toEqual([0, 1]);
  });

  it('writes a drawing that is fused with its own mirror twice', () => {
    const [left, right] = [box('left', a), box('right', b)];
    const mirror = item('mirror');
    const fused = item('fused');
    const drawings = [left.records[0]!, right.records[0]!];
    const fuse = record('Drawing.fuse', { receiver: left.drawing, args: [mirror], result: fused });
    const mirrorOf = (receiver: unknown) => record('Drawing.mirror', { receiver, args: [[0, 0]], result: mirror });
    const names = (receiver: unknown) =>
      streamOf([...drawings, mirrorOf(receiver), fuse], [fused]).operations.map(({ op }) => op);
    const written = ['drawRectangle', 'drawRectangle', 'Drawing.mirror', 'Drawing.fuse'];
    expect(names(left.drawing)).toEqual(written);
    expect(names(right.drawing)).toEqual(written);
  });

  it('should write a box as the extrusion of its floor, as high as its corners are apart', () => {
    const result = item('box');
    const made = (...args: readonly unknown[]) => streamOf([record('makeBox', { args, result })], [result]).operations;
    const operations = made([0, 0, a], [10, 20, b]);
    expect(operations.map(({ op }) => op)).toEqual([
      'draw',
      'Pen.hLineTo',
      'Pen.vLineTo',
      'Pen.hLineTo',
      'Pen.close',
      'Drawing.sketchOnPlane',
      'Sketch.extrude',
    ]);
    expect(operations.at(-1)!.args).toEqual([{ value: 1, op: 'sub', operands: [nodeB, nodeA] }]);
    expect(made([0, 0, 2], [10, 20, 12]).at(-1)!.args).toEqual([10]);
    expect(made([0, 0], [10, 20])).toMatchObject([{ op: 'makeBox (no rule)' }]);
  });

  it.each<[unknown, string | undefined]>([
    [undefined, 'XY'],
    ['X', 'YZ'],
    [[-2, 0, 0], 'ZY'],
    ['Y', 'ZX'],
    [[0, -1, 0], 'XZ'],
    [[0, 0, -1], 'YX'],
    [[0, 0, 0], undefined],
    // Along no axis: drawn upright, and turned.
    [[1, 1, 0], 'XY'],
    [[1, 0], undefined],
    [[a, 0, 0], undefined],
  ])('should draw a cylinder along %j on the plane %s', (direction, plane) => {
    const result = item('cylinder');
    const { operations } = streamOf([record('makeCylinder', { args: [a, 9, [0, 0, 0], direction], result })], [result]);
    expect(operations.find(({ op }) => op === 'Drawing.sketchOnPlane')?.args).toEqual(plane && [plane]);
  });

  it('should turn an upright cylinder to a direction along no axis', () => {
    const result = item('cylinder');
    const { operations } = streamOf([record('makeCylinder', { args: [a, 9, [1, 2, 3], [0, 1, 1]], result })], [result]);
    expect(operations.map(({ op }) => op)).toEqual([
      'drawCircle',
      'Drawing.sketchOnPlane',
      'Sketch.extrude',
      'Shape.rotate',
      'Shape.translate',
    ]);
    expect(operations.at(-2)!.args).toEqual([45, [0, 0, 0], [-1, 0, 0]]);
  });

  it('should draw a polygon of a constant number of straight sides, and no other', () => {
    const result = item('polygon');
    const made = (...args: readonly unknown[]) =>
      streamOf([record('drawPolysides', { args, result })], [result]).operations;
    const operations = made(a, 4);
    expect(operations.map(({ op }) => op)).toEqual(['draw', 'Pen.lineTo', 'Pen.lineTo', 'Pen.lineTo', 'Pen.close']);
    // It ends on the axis the library starts from.
    expect(operations[1]!.args).toEqual([
      expect.arrayContaining([{ value: nodeA!.value, op: 'mul', operands: [nodeA, 1] }]),
    ]);
    expect(made(a, 4, 0)).toHaveLength(5);
    expect(made(a, 4, b)).toMatchObject([{ op: 'drawPolysides (no rule)' }]);
    expect(made(a, b)).toMatchObject([{ op: 'drawPolysides (no rule)' }]);
    expect(made(a, 2)).toMatchObject([{ op: 'drawPolysides (no rule)' }]);
  });

  it('certifies a selection only when the clauses account for every filter', () => {
    const { solid, records } = box('body', 5);
    const result = item('result');
    const clause = (filters: number) =>
      streamOf(
        [
          ...records,
          record('Shape.shell', {
            receiver: solid,
            args: [1, () => undefined],
            clauses: [{ op: 'Finder.inPlane', args: ['XY', a] }],
            filters,
            result,
          }),
        ],
        [result],
      ).operations.at(-1)!;
    expect(clause(2)).toEqual({ op: 'FaceFinder.inPlane', args: ['XY', nodeA] });
    // A third filter: a predicate or a clause the seam did not show.
    expect(clause(3).args[0]).toBe('no rule for this selection');
    expect(labelsOf(clause(3).args.slice(1))).toEqual([0]);
  });

  it('should hand over an offset with round joins alone', () => {
    const [plain, result] = [item('plain'), item('result')];
    const offset = (...args: readonly unknown[]) =>
      streamOf(
        [
          record('drawRectangle', { args: [30, 20], result: plain }),
          record('Drawing.offset', { receiver: plain, args, result }),
        ],
        [result],
      ).operations.at(-1);
    const known = { op: 'Drawing.offset', args: [nodeA] };
    expect(offset(a)).toEqual(known);
    expect(offset(a, {})).toEqual(known);
    expect(offset(a, { lineJoinType: 'round' })).toEqual(known);
    for (const lineJoinType of ['miter', 'bevel']) {
      expect(offset(a, { lineJoinType })).toMatchObject({ op: 'Drawing.offset (no rule)' });
    }
  });

  it('should hand over a chamfer of one distance, and its edges by their type', () => {
    const { solid, records } = box('body', 5);
    const result = item('result');
    const chamfer = (type: unknown) =>
      streamOf(
        [
          ...records,
          record('Shape.chamfer', {
            receiver: solid,
            args: [b, () => undefined],
            clauses: [{ op: 'Finder.ofCurveType', args: [type] }],
            filters: 1,
            result,
          }),
        ],
        [result],
      ).operations.slice(-2);
    expect(chamfer('LINE')).toEqual([
      { op: 'Shape.chamfer', args: [nodeB] },
      { op: 'EdgeFinder.ofCurveType', args: ['LINE'] },
    ]);
    expect(chamfer(3)[1]!.args[0]).toBe('no rule for this selection');
  });

  it('should hand a callback over with what it was asked, or not at all', () => {
    const { solid, records } = box('body', 5);
    const result = item('result');
    const ask = (asked?: TracedOperation['asked']) =>
      streamOf(
        [
          ...records,
          record('Shape.fillet', {
            receiver: solid,
            args: [1, () => undefined],
            clauses: [{ op: 'Finder.when', args: [() => undefined] }],
            filters: 1,
            asked,
            result,
          }),
        ],
        [result],
      );
    const asked = [{ point: [1, 0, 0], kept: true, tests: [nodeA!] }];
    expect(ask(asked).operations.at(-1)).toEqual({ op: 'EdgeFinder.when', args: asked });
    // Only the lift can hold that test.
    expect([...ask(asked).held]).toEqual(['/a']);
    expect(ask().operations.at(-1)!.args[0]).toBe('no rule for this selection');
    expect([...ask().held]).toEqual([]);
  });

  it('has no rule for a shape changed after it was made', () => {
    const { solid, records } = box('body', a);
    const operations = [...records, record('set:Shape.wrapped', { receiver: solid, args: [b] })];
    expect(streamOf(operations, [solid]).operations.map(({ op }) => op)).toEqual(['Sketch.extrude (no rule)']);
  });

  it('limits the parameters of selections the script made and of values beside the shape', () => {
    const { solid, records } = box('body', a);
    const { limits } = streamOf(records, [solid], { elementOwners: [solid], returned: { shape: solid, opacity: b } });
    expect(limits.map(({ pointer, level, reason }) => [pointer, level, reason])).toEqual([
      ['/a', 'first-order', 'no-guard'],
      ['/b', 'structural', 'escape'],
    ]);
  });
});
