// @vitest-environment node
/**
 * The guards of what the base decides against the Lean model `specs/lean/Held.lean`: the divisors of a vertex, and the way
 * round of an outline. `brep-lift-core:formal:lean` writes the goldens and fails on stale ones, so this test needs no Lean.
 */
import { scalarGuardMargins } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { committedTrace, fractionOf, goldensOf, isUpdating, randomOf } from '#oracle.test-support.js';
import { areaOf, divisorRoom } from '#room.js';
import type { OutlineSide } from '#room.js';
import { equations } from '#solve.js';
import type { Equation } from '#solve.js';
import { arithmetic, createTape } from '#tape.js';
import type { Term, Vec, Vec2 } from '#tape.js';

const named = 'vertex: its planes keep apart';

/** The guard of a corner of three planes, or of the line of two that a cylinder cuts, as a function of their normals. */
const planesOf = (base: ReadonlyArray<readonly [number, number, number]>): ((values: readonly number[]) => number) => {
  const tape = createTape();
  const math = arithmetic(tape);
  const eq = equations(math);
  const list = base.map((normal, index): Equation => {
    const n = normal.map((value, axis) => tape.slot(index * 3 + axis, value)) as unknown as Vec;
    return eq.plane(n, math.kv([0, 0, 0]));
  });
  let held: Term | undefined;
  const guard = (name: string, value: Term): void => {
    held = name === named ? value : held;
  };
  if (list.length === 3) {
    eq.linear(list[0]!, list[1]!, list[2]!, guard, 'vertex');
  } else {
    const upright = { origin: math.kv([0, 0, 0]), x: math.kv([1, 0, 0]), y: math.kv([0, 1, 0]), z: math.kv([0, 0, 1]) };
    eq.lineQuadric(
      list[0]!,
      list[1]!,
      { kind: 'cylinder', ...upright, radius: math.term(5) },
      [5, 0, 0],
      guard,
      'vertex',
    );
  }
  // With no guard the comparison fails for every case.
  return (values) => (held ? tape.builder.follow(values)()[held.r]! : Number.NaN);
};

const slope = (() => {
  const tape = createTape();
  const math = arithmetic(tape);
  const vector = (at: number): Vec => [tape.slot(at, 0), tape.slot(at + 1, 0), tape.slot(at + 2, 1)];
  const { r } = divisorRoom(math, math.vdot(vector(0), vector(3)));
  return (values: readonly number[]): number => tape.builder.follow(values)()[r]!;
})();

/** A side as numbers: its ends, and of an arc its centre, radius, way round and sweep. */
type Side = readonly number[];

/** The guard of the way round of an outline, as a function of its numbers. The way round of an arc is the script's. */
const wayOf = (base: readonly Side[]): ((now: readonly Side[]) => number) => {
  const tape = createTape();
  const math = arithmetic(tape);
  let count = 0;
  const next = (value: number): Term => tape.slot(count++, value);
  const sides = base.map(([ax, ay, bx, by, cx, cy, r, turn, sweep]): OutlineSide => {
    const [a, b]: [Vec2, Vec2] = [
      [next(ax!), next(ay!)],
      [next(bx!), next(by!)],
    ];
    return turn === undefined
      ? { a, b }
      : { a, b, arc: { c: [next(cx!), next(cy!)], r: next(r!), turn, sweep: next(sweep!) } };
  });
  const { r: register } = math.held(areaOf(math, sides));
  return (now) => tape.builder.follow(now.flatMap((side) => side.filter((_, index) => index !== 7)))()[register]!;
};

const listText = (values: readonly number[]): string => values.map((value) => fractionOf(value)).join(',');

const cases = (() => {
  const random = randomOf(20_270_103);
  const between = (low: number, high: number, step: number): number =>
    Math.round((low + random() * (high - low)) / step) * step;
  const row = (): number[] => Array.from({ length: 3 }, () => between(-1, 1, 1 / 16));
  const corner = planesOf([
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]);
  const pair = planesOf([
    [0, 1, 0],
    [0, 0, 1],
  ]);
  /** A multiple of a row but for up to 2^-8 … 2^-26, so that the planes line up by that much. */
  const beside = (from: readonly number[]): number[] => {
    const off = 2 ** -Math.floor(8 + random() * 19);
    return from.map((value) => value / 2 + between(-1, 1, 1 / 4) * off);
  };
  const rowsText = (rows: readonly number[][]): string => rows.map((values) => listText(values)).join(';');
  const planes = Array.from({ length: 150 }, (_, index) => {
    const [a, b] = [row(), row()];
    const rows = [a, index % 3 === 0 ? b : beside(a), row()];
    return { line: `PLANES ${rowsText(rows)}`, answer: () => corner(rows.flat()), scale: 100 };
  });
  const pairs = Array.from({ length: 150 }, (_, index) => {
    const a = row();
    const rows = [a, index % 3 === 0 ? row() : beside(a)];
    return { line: `PAIR ${rowsText(rows)}`, answer: () => pair(rows.flat()), scale: 100 };
  });
  const slopes = Array.from({ length: 100 }, (_, index) => {
    const a = row();
    const d = index % 3 === 0 ? row() : [-a[1]! + 2 ** -Math.floor(8 + random() * 19), a[0]!, 0];
    return { line: `SLOPE ${rowsText([a, d])}`, answer: () => slope([...a, ...d]), scale: 100 };
  });
  const outline = (turns: readonly number[]): Side[] => {
    const points = turns.map(() => [between(-20, 20, 1 / 8), between(-20, 20, 1 / 8)]);
    return turns.map((turn, index) => [
      ...points[index]!,
      ...points[(index + 1) % points.length]!,
      // The formula is the same for any numbers; those of a true arc are in the tests against the kernel.
      ...(turn === 0
        ? []
        : [between(-20, 20, 1 / 8), between(-20, 20, 1 / 8), between(1, 20, 1 / 8), turn, between(0.5, 6, 1 / 64)]),
    ]);
  };
  const ways = Array.from({ length: 200 }, () => {
    const turns = Array.from({ length: random() < 0.4 ? 2 : 3 }, (_, index) =>
      index === 0 || random() < 0.3 ? (random() < 0.5 ? -1 : 1) : 0,
    );
    const [base, now] = [outline(turns), outline(turns)];
    const text = (sides: readonly Side[]): string => sides.map((side) => listText(side)).join(';');
    return { line: `WAY ${text(base)} ${text(now)}`, answer: () => wayOf(base)(now), scale: 1e4 };
  });
  return [...planes, ...pairs, ...slopes, ...ways];
})();
const lines = cases.map(({ line }) => line);

describe('the guards of what the base decides (Lean goldens)', () => {
  it('should hold every case of the committed trace', () => {
    expect(committedTrace('held', lines)).toEqual(lines);
  });

  it.skipIf(isUpdating)('should give the values of the model', () => {
    const goldens = goldensOf('held').map((line) => {
      const [numerator, denominator] = line.slice(2).split('/').map(Number) as [number, number];
      return numerator / denominator;
    });
    expect(goldens).toHaveLength(lines.length);
    const wrong = cases.flatMap(({ line, answer, scale }, index) => {
      const [got, model] = [answer(), goldens[index]!];
      return Math.abs(got - model) <= 1e-14 * scale ? [] : [{ line, got, model }];
    });
    expect(wrong).toEqual([]);
    // Cases on both sides of each guard.
    const sides = goldens.map(
      (value, index) => `${lines[index]!.split(' ', 1)[0]!} ${String(value > scalarGuardMargins.topology)}`,
    );
    expect(new Set(sides).size).toBe(8);
  });
});
