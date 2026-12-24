import { describe, expect, it } from 'vitest';
import { curveType } from '@taucad/brep-table-core';
import { readTrim, straightTrim, trimRegion } from '#graphics/three/materials/brep-table-measure-trims.js';
import type { Trim } from '#graphics/three/materials/brep-table-measure-trims.js';

const arc = (values: readonly [number, number, number, number, number]): Trim => {
  const curves = new Uint32Array(8);
  const curveFloats = new Float32Array(curves.buffer);
  curveFloats.set(values, 1);
  curves[0] = curveType.arc;
  return readTrim({ curves, curveFloats, trimPoles: new Float32Array() }, 0);
};

/** A Bézier trim from its poles and weights. */
const bezier = (poles: ReadonlyArray<readonly [number, number, number?]>): Trim => {
  const curves = new Uint32Array(8);
  curves[0] = curveType.bezier + (poles.length - 1) * 256;
  const trimPoles = Float32Array.from(poles.flatMap(([u, v, w = 1]) => [u * w, v * w, w]));
  return readTrim({ curves, curveFloats: new Float32Array(curves.buffer), trimPoles }, 0);
};

describe('where a trim meets a line of constant u or v', () => {
  it('finds a dip and its return however near each other they are', () => {
    // `u` is the square of what `t` is past the middle: under a millionth for a five-hundredth of the way.
    const dip = bezier([
      [0.25, 0],
      [-0.25, 0.5],
      [0.25, 1],
    ]);
    const [first, last] = dip.meets('u', 1e-6).toSorted((a, b) => a - b);
    expect(first).toBeCloseTo(0.499, 9);
    expect(last).toBeCloseTo(0.501, 9);
    expect(dip.meets('u', -1e-6)).toEqual([]);
    expect(dip.turns()).toEqual([expect.closeTo(0.5, 9)]);
  });

  it('finds the crossings of a cubic that turns twice in a small part of its way', () => {
    // A cubic with roots 0.4, 0.401 and 0.402, four thousand times as large: read back in 32 bits it still crosses thrice.
    const [a, b, c] = [0.25, 0.3125, 0.375];
    const scale = 2 ** 12;
    const bernstein = [
      -a * b * c,
      (a * b + a * c + b * c - 3 * a * b * c) / 3,
      (2 * (a * b + a * c + b * c) - 3 * a * b * c - (a + b + c)) / 3,
      (1 - a) * (1 - b) * (1 - c),
    ].map((value) => value * scale);
    const trim = bezier(bernstein.map((u, index) => [u, index]));
    const roots = trim.meets('u', 0).toSorted((x, y) => x - y);
    expect(roots).toHaveLength(3);
    expect(roots.map((root) => Math.abs(trim.at(root).u)).every((u) => u < 1e-3)).toBe(true);
  });

  it('finds nothing on a trim that runs along the line', () => {
    const along = bezier([
      [0.1, 0.3],
      [0.5, 0.3, 0.5],
      [0.9, 0.3],
    ]);
    expect(along.turns()).toHaveLength(0);
    expect(straightTrim([0, 1, 5, 1]).meets('v', 1)).toEqual([]);
  });

  it('finds the same places at any common weight', () => {
    const dip = (weight: number): Trim =>
      bezier([
        [0.25, 0, weight],
        [-0.25, 0.5, weight],
        [0.25, 1, weight],
      ]);
    const want = dip(1).meets('u', 1e-6);
    expect(want).toHaveLength(2);
    expect(dip(2 ** 48).meets('u', 1e-6)).toEqual(want);
    expect(dip(2 ** 48).turns()).toEqual(dip(1).turns());
  });

  it('finds the places on an arc, over more than one quarter and either way round', () => {
    const half = arc([0, 0, 2, 0, -Math.PI]);
    expect(half.meets('v', -1).toSorted((a, b) => a - b)).toEqual([expect.closeTo(1 / 6, 6), expect.closeTo(5 / 6, 6)]);
    expect(half.meets('v', 1)).toEqual([]);
    expect(half.turns()).toContainEqual(expect.closeTo(0.5, 6));
  });
});

describe('what trims enclose', () => {
  it('ends at the arc and not at a chord of it', () => {
    const { holds, isNear } = trimRegion([[arc([0, 0, 50, 0, 2 * Math.PI])]]);
    // Halfway between two of 256 points a chord is 0.0038 inside the arc.
    const angle = Math.PI / 256;
    const at = (radius: number): readonly [number, number] => [radius * Math.cos(angle), radius * Math.sin(angle)];
    expect(holds(...at(49.9999))).toBe(true);
    expect(holds(...at(50.0001))).toBe(false);
    expect(isNear(at(49.9), [0.05, 0.05])).toBe(false);
    expect(isNear(at(49.9), [0.2, 0.2])).toBe(true);
  });

  it('is closed where two trims join to within a rounding', () => {
    const { holds } = trimRegion([
      [
        straightTrim([0, 0, 1, 0]),
        straightTrim([1, 0, 1, 0.5]),
        straightTrim([1, 0.50001, 1, 1]),
        straightTrim([1, 1, 0, 1]),
        straightTrim([0, 1, 0, 0]),
      ],
    ]);
    expect(holds(0.5, 0.500005)).toBe(true);
    expect(holds(-0.5, 0.500005)).toBe(false);
    expect(holds(1.5, 0.500005)).toBe(false);
  });
});
