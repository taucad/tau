// @vitest-environment node
/**
 * The two guards of a Gauss-Newton root against the Lean model `specs/lean/Root.lean`, for which the error of a point
 * that passes both is proved. `brep-lift-core:formal:lean` writes the goldens and fails on stale ones, so this test
 * needs no Lean.
 *
 * The equations here leave what they are told to and have the gradients they are told, wherever the point is, so the
 * guards are read for any case and not only where the solve ends.
 */
import { describe, expect, it } from 'vitest';

import { committedTrace, fractionOf, goldensOf, isUpdating, randomOf } from '#oracle.test-support.js';
import { equations } from '#solve.js';
import type { Equation } from '#solve.js';
import { arithmetic, createTape } from '#tape.js';
import type { Term } from '#tape.js';

/** The gradients at the base: the first three have the largest determinant, which is above zero. */
const baseRows = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
  [0.5, 0, 0.5],
  [0, 0.5, 0.25],
  [0.25, 0, 0],
  [0, 0, 0.5],
  [0.25, 0.25, 0],
] as const;

/** The guards of a solve of `count` equations, as functions of the gradients, row by row, and of the residuals. */
const guardsOf = (count: number, radius: number): ((values: readonly number[]) => Record<'left' | 'apart', number>) => {
  const tape = createTape();
  const math = arithmetic(tape);
  const list = baseRows.slice(0, count).map((row, index): Equation => {
    const [x, y, z] = row.map((value, axis) => tape.slot(index * 3 + axis, value)) as [Term, Term, Term];
    const left = tape.slot(count * 3 + index, 0);
    return { f: () => left, g: () => [x, y, z] };
  });
  const guards = new Map<string, number>();
  equations(math).newton(list, [0, 0, 0], (_name, { r }, source) => guards.set(source, r), 'root', radius);
  return (values) => {
    const registers = tape.builder.follow(values)();
    return { left: registers[guards.get('solve')!]!, apart: registers[guards.get('topology')!]! };
  };
};

const radii = [0.25, 1, 90.5] as const;
const solves = [3, 4, 5, 6, 8].flatMap((count) =>
  radii.map((radius) => ({ count, radius, guards: guardsOf(count, radius) })),
);

const cases = (() => {
  const random = randomOf(20_270_101);
  const between = (low: number, high: number, step: number): number =>
    Math.round((low + random() * (high - low)) / step) * step;
  const sideOf = ([ax, ay, az, bx, by, bz, cx, cy, cz]: readonly number[]): number =>
    ax! * (by! * cz! - bz! * cy!) - ay! * (bx! * cz! - bz! * cx!) + az! * (bx! * cy! - by! * cx!);
  return Array.from({ length: 360 }, (_, index) => {
    const { count, radius, guards } = solves[index % solves.length]!;
    let rows: number[] = [];
    while (rows.length === 0 || sideOf(rows) === 0) {
      rows = Array.from({ length: count * 3 }, () => between(-1, 1, 1 / 16));
    }
    // In steps of 2^-40 mm, from nothing to half over the limit, and sometimes as far as the contract allows.
    const most = random() < 0.2 ? 1e-6 : 6e-11;
    const residuals = Array.from({ length: count }, () => between(-most, most, 2 ** -40));
    return { count, radius, rows, residuals, answer: () => guards([...rows, ...residuals]) };
  });
})();
const listText = (values: readonly number[]): string => values.map((value) => fractionOf(value)).join(',');
const lines = cases.flatMap(({ count, radius, rows, residuals }) => [
  `LEFT ${listText(residuals)}`,
  `APART ${Array.from({ length: count }, (_, at) => listText(rows.slice(at * 3, at * 3 + 3))).join(';')} ${fractionOf(radius)}`,
]);

describe('the guards of a Gauss-Newton root (Lean goldens)', () => {
  it('should hold every case of the committed trace', () => {
    expect(committedTrace('root', lines)).toEqual(lines);
  });

  it.skipIf(isUpdating)('should give the values of the model', () => {
    const goldens = goldensOf('root').map((line) => {
      const [numerator, denominator] = line.slice(2).split('/').map(Number) as [number, number];
      return numerator / denominator;
    });
    expect(goldens).toHaveLength(lines.length);
    const wrong = cases.flatMap(({ radius, residuals, answer }, index) => {
      const { left, apart } = answer();
      const [modelLeft, modelApart] = goldens.slice(index * 2, index * 2 + 2) as [number, number];
      const isLeft = Math.abs(left - modelLeft) <= 1e-15 * Math.max(4e-11, ...residuals.map((x) => Math.abs(x)));
      // The guard is a square root, so its own square has lost a few digits of what it is made of.
      const isApart = Math.abs(apart * Math.abs(apart) - modelApart) <= 1e-12 * radius * radius;
      return isLeft && isApart
        ? []
        : [{ lines: lines.slice(index * 2, index * 2 + 2), left, modelLeft, apart, modelApart }];
    });
    expect(wrong).toEqual([]);
    // Cases on both sides of each guard.
    expect(new Set(goldens.map((value, index) => `${String(index % 2)} ${String(value > 0)}`)).size).toBe(4);
  });
});
