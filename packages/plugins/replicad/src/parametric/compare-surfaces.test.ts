// @vitest-environment node
/** A plane's record is not unique: the kernel may slide its origin and turn its axes, and the trims follow. */
import { describe, expect, it } from 'vitest';
import type { FaceTable } from '@taucad/brep-table-core';
import type { LiftOutput, Shadows } from '@taucad/brep-lift-core';
import { compareSurfaces } from '#parametric/compare-surfaces.js';

type Part = Shadows[number];

const arcHeader = 1;
const cubicHeader = 2 + 3 * 256;

/** A planar face in z = `height` whose frame starts at `(x, y)` and is turned by `turn`; trims are given in space. */
const planar = ({ x = 0, y = 0, height = 5, turn = 0, radius = 2 } = {}): Part => {
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const toFrame = (px: number, py: number): [number, number] => [
    (px - x) * cos + (py - y) * sin,
    (py - y) * cos - (px - x) * sin,
  ];
  const poles = [
    [0, 0, 1],
    [1, 3, 0.5],
    [4, 3, 0.5],
    [6, 0, 1],
  ].flatMap(([px, py, w]) => [...toFrame(px!, py!).map((value) => value * w!), w!]);
  return {
    // Words 7 to 10: the parameter box, `u0, u1, v0, v1`.
    faces: Float64Array.from({ length: 16 }, (_, word) => [-x, 6 - x, -y, 3 - y][word - 7] ?? Number.NaN),
    surfaces: Float64Array.from([x, y, height, cos, sin, 0, -sin, cos, 0, 0, 0, 1]),
    curves: Float64Array.from(
      [
        [0, ...toFrame(0, 0), ...toFrame(6, 0), 0, 0, 0],
        [arcHeader, ...toFrame(3, 1), radius, 0.25 - turn, 2, 0, 0],
        [cubicHeader, 0, 0, 0, 0, 0, 0, 0],
      ].flat(),
    ),
    trimPoles: Float64Array.from(poles),
  };
};

const sections: Record<string, Uint32Array<ArrayBuffer>> = {
  faces: Uint32Array.from([0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
  loops: Uint32Array.from([0, 3, 1, 0]),
  curves: Uint32Array.from({ length: 24 }, (_, word) => ({ 8: arcHeader, 16: cubicHeader })[word] ?? 0),
};
// oxlint-disable-next-line typescript/consistent-type-assertions -- the comparison reads these three sections only.
const table = { words: (_part: number, name: string) => sections[name]! } as unknown as FaceTable;

const compare = (kernel: Part, outputs: readonly LiftOutput[] = [], registers: readonly number[] = []) => {
  const steps = compareSurfaces({ table, part: 0, base: planar(), kernel, outputs, registers, everyWord: true });
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  return step.value;
};

describe('compareSurfaces', () => {
  it.each([
    ['slid', { x: 7, y: -3 }],
    ['turned', { turn: 0.7 }],
    ['slid and turned', { x: 7, y: -3, turn: -2.4 }],
  ])('finds the same plane and trims when the kernel frame is %s', (_name, frame) => {
    const { registers, unwritten, words, maxWordError } = compare(planar(frame));
    expect(registers).toEqual([]);
    expect(unwritten).toBe(false);
    expect(words).toBeGreaterThan(15);
    expect(maxWordError).toBeLessThan(1e-12);
  });

  it('finds a plane that moved along its normal', () => {
    const found = compare(planar({ x: 7, height: 5.5 }));
    expect(found.unwritten).toBe(true);
    expect(found.maxWordError).toBeCloseTo(0.5, 12);
  });

  it('finds a trim that moved within a slid plane, and blames its writer', () => {
    const output: LiftOutput = { reg: 0, part: 0, section: 'curves', word: 11 };
    expect(compare(planar({ x: 7, radius: 3 }), [output], [3]).registers).toEqual([]);
    const found = compare(planar({ x: 7, radius: 3 }), [output], [2]);
    expect(found).toMatchObject({ registers: [0], unwritten: false, maxWordError: 1 });
  });

  it("finds a pole's weight that nothing wrote", () => {
    const kernel = planar({ x: 7 });
    kernel.trimPoles[5]! += 0.25;
    expect(compare(kernel)).toMatchObject({ unwritten: true, maxWordError: 0.25 });
  });
});
