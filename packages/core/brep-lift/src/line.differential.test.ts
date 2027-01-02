// @vitest-environment node
/**
 * Where a line crosses a quadric against the Lean model `specs/lean/Line.lean`, which proves that the two crossings are
 * the two roots in the order of the base, whatever sign `b` has. `brep-lift-core:formal:lean` writes the goldens and fails
 * on stale ones, so this test needs no Lean.
 */
import { describe, expect, it } from 'vitest';

import { committedTrace, fractionOf, goldensOf, isUpdating, randomOf } from '#oracle.test-support.js';
import { crossings } from '#solve.js';
import { arithmetic, createTape } from '#tape.js';

/** Both crossings as functions of `a`, `b`, `c` and the root of the discriminant, for a sign of `b` at the base. */
const crossingsOf = (side: number): ((values: readonly number[]) => readonly [number, number]) => {
  const tape = createTape();
  const [a, b, c, root] = [1, 2 * side, 0.75, 1] as const;
  const [first, second] = crossings(
    arithmetic(tape),
    [tape.slot(0, a), tape.slot(1, b), tape.slot(2, c)],
    tape.slot(3, root),
  )!;
  return (values) => {
    const registers = tape.builder.follow(values)();
    return [registers[first.r]!, registers[second.r]!];
  };
};
const solves = [1, -1].map((side) => ({ side, answer: crossingsOf(side) }));

/**
 * Lines whose two crossings are short dyadic numbers, so that the model answers for the exact discriminant. In two of three
 * one crossing is near the foot of the line, down to 2^-44 mm of it: there `b` is the root of the discriminant but for its
 * last digits.
 */
const cases = (() => {
  const random = randomOf(20_270_102);
  const signOf = (): number => (random() < 0.5 ? -1 : 1);
  return Array.from({ length: 300 }, (_, index) => {
    const a = signOf() * 2 ** -Math.floor(random() * 12);
    const far = (signOf() * (1 + Math.floor(random() * 127))) / 8;
    const near =
      index % 3 === 0 ? (signOf() * (1 + Math.floor(random() * 127))) / 8 : signOf() * 2 ** -Math.floor(random() * 45);
    const { side, answer } = solves[index % 2]!;
    const values = [a, -a * (far + near), a * far * near, Math.abs(a * (far - near))] as const;
    return { side, values, answer, isDouble: far === near };
  }).filter(({ isDouble }) => !isDouble);
})();
/**
 * Lines whose foot is the middle of the two crossings, where `b` is zero of either sign, and lines nearly along a side of a
 * cone, where `a` is down to 2^-40 and the far crossing as far as that puts it: from either side at the base.
 */
const edges = [1, -1].flatMap((side) => {
  const { answer } = solves.find((solve) => solve.side === side)!;
  const middle = [0, -0].flatMap((b) =>
    [1, -1, 0.25].map((a) => ({ side, answer, values: [a, b, -a * 9, Math.abs(a) * 6] as const })),
  );
  // One crossing at `near`, the other where `a * far` is 1 or -1.
  const flat = [-20, -30, -40].flatMap((power) =>
    [1, -1].flatMap((sign) =>
      [0.75, -3].map((near) => {
        const a = sign * 2 ** power;
        return { side, answer, values: [a, -(1 + a * near), near, Math.abs(1 - a * near)] as const };
      }),
    ),
  );
  return [...middle, ...flat];
});
const lines = [...cases, ...edges].map(({ side, values }) =>
  ['CROSS', ...[...values, side].map((value) => fractionOf(value))].join(' '),
);

describe('where a line crosses a quadric (Lean goldens)', () => {
  it('should hold every case of the committed trace', () => {
    expect(committedTrace('line', lines)).toEqual(lines);
  });

  it.skipIf(isUpdating)('should give the crossings of the model to their last digits', () => {
    const goldens = goldensOf('line').map((line) => {
      const [numerator, denominator] = line.slice(2).split('/').map(Number) as [number, number];
      return numerator / denominator;
    });
    expect(goldens).toHaveLength(2 * lines.length);
    const wrong = [...cases, ...edges].flatMap(({ values, answer }, index) => {
      const model = goldens.slice(index * 2, index * 2 + 2);
      const got = answer(values);
      return got.every((value, at) => Math.abs(value - model[at]!) <= 1e-15 * Math.abs(model[at]!))
        ? []
        : [{ line: lines[index], got, model }];
    });
    expect(wrong).toEqual([]);
    // Both signs of `b`, each against both signs at the base.
    expect(new Set(cases.map(({ side, values }) => `${String(side)} ${String(Math.sign(values[1]))}`)).size).toBe(4);
  });
});
