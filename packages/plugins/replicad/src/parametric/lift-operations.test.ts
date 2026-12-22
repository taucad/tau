// @vitest-environment node
/** The operation stream the lift reads, from records as the tracer cache writes them (charter W33). */
import { describe, expect, it } from 'vitest';
import { createScalarTracer, nodeOf } from '@taucad/scalar-core/tracer';
import type { Scalar } from '@taucad/scalar-core/tracer';
import { liftStream, replicadLiftRules } from '#parametric/lift-operations.js';
import type { LiftStreamInput, TracedOperation } from '#parametric/lift-operations.js';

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
  rest: Partial<LiftStreamInput> = {},
) =>
  liftStream({
    operations,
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

  it('leaves out operations that reach no delivered shape', () => {
    const [kept, dropped] = [box('kept', a), box('dropped', b)];
    expect(streamOf([...dropped.records, ...kept.records], [kept.solid]).operations).toHaveLength(3);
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
      [start, step('Pen.hLine', a), step('Pen.sagittaArc', 4, 0, b), close],
      [drawing],
    ).operations;
    expect(unknown.map(({ op }) => op)).toEqual(['Pen.sagittaArc (no rule)']);
    expect(labelsOf(unknown[0]!.args)).toEqual([0, 1]);
  });

  it('writes an operation without a rule under a name the rules do not hold, with every parameter behind it', () => {
    const { solid, records } = box('body', a);
    const result = item('result');
    const operations = [...records, record('Shape.chamfer', { receiver: solid, args: [b], result })];
    const last = streamOf(operations, [result]).operations.at(-1)!;
    expect(replicadLiftRules.has(last.op)).toBe(false);
    expect(labelsOf(last.args)).toEqual([0, 1]);
  });

  it('fuses a drawing with its own mirror, and has no rule for a mirror of another', () => {
    const [left, right] = [box('left', a), box('right', b)];
    const mirror = item('mirror');
    const fused = item('fused');
    const drawings = [left.records[0]!, right.records[0]!];
    const fuse = record('Drawing.fuse', { receiver: left.drawing, args: [mirror], result: fused });
    const mirrorOf = (receiver: unknown) => record('Drawing.mirror', { receiver, args: [[0, 0]], result: mirror });
    const names = (receiver: unknown) =>
      streamOf([...drawings, mirrorOf(receiver), fuse], [fused]).operations.map(({ op }) => op);
    expect(names(left.drawing)).toEqual(['drawRectangle', 'Drawing.mirror', 'Drawing.fuse']);
    expect(names(right.drawing)).toEqual(['Drawing.fuse (no rule)']);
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

  it('has no rule for a shape changed after it was made', () => {
    const { solid, records } = box('body', a);
    const operations = [...records, record('set:Shape.wrapped', { receiver: solid, args: [b] })];
    expect(streamOf(operations, [solid]).operations.map(({ op }) => op)).toEqual(['Sketch.extrude (no rule)']);
  });

  it('carries the parameters of an operation whose failure the script caught', () => {
    const { solid, records } = box('body', 5);
    const last = streamOf(
      [...records, record('Shape.fillet', { receiver: solid, args: [b], failed: true })],
      [solid],
    ).operations.at(-1)!;
    expect(last.op).toBe('Shape.fillet failed and was caught (no rule)');
    expect(labelsOf(last.args)).toEqual([1]);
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
