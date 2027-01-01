import { describe, expect, it } from 'vitest';

import { combineAnchors } from '#anchors.js';
import type { TableAnchor } from '#anchors.js';
import { applyOutputs } from '#apply.js';
import { curveType, faceKind } from '#constants.js';
import { cubeFaces, encode, partOf, rotateZ, sectionsOf, squareLoop, tableInput } from '#synthetic.test-support.js';
import type { FaceSpec } from '#synthetic.test-support.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';
import type { FaceTableInput } from '#input.js';

const tableOf = (input: FaceTableInput): FaceTable => {
  const read = readFaceTable(encode(input));
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  return read.value;
};
const partsOf = (...faces: ReadonlyArray<readonly FaceSpec[]>) =>
  faces.map((part, index) => partOf(`part-${index}`, sectionsOf(part, [])));

/** What the newest anchor's table holds once the picture at a value is written into it. */
const drawnAt = (anchors: readonly TableAnchor[], value: number): FaceTable | undefined => {
  const words = combineAnchors(anchors);
  const outputs = words?.valuesAt(value);
  if (words === undefined || outputs === undefined) {
    return undefined;
  }
  const read = readFaceTable(Uint8Array.from(anchors[0]!.table.bytes));
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  applyOutputs({
    table: read.value,
    outputs: words.outputs,
    values: { lane: 'program', slots: new Float64Array(0), outputs, moved: [] },
  });
  return read.value;
};

const cube = (size: number): TableAnchor => ({ value: size, table: tableOf(tableInput(partsOf(cubeFaces(size)))) });

/** A cube turned about `z` by the parameter, in radians: its instance's words follow a curve. */
const turned = (angle: number): TableAnchor => ({
  value: angle,
  table: tableOf(tableInput(partsOf(cubeFaces()), { instances: [{ part: 0, transform: rotateZ(angle, [0, 0, 0]) }] })),
});

const plate = (loops: FaceSpec['loops'], size = 100, z = 0): FaceSpec => ({
  kind: faceKind.plane,
  surface: [0, 0, z, 1, 0, 0, 0, 1, 0, 0, 0, 1],
  flags: 0,
  box: [0, size, 0, size],
  loops: [squareLoop(size), ...loops],
});
const hole = (centre: readonly [number, number], start = 0, sweep = -2 * Math.PI): FaceSpec['loops'][number] => [
  { type: 'arc', centre, radius: 5, start, sweep: sweep / 2 },
  { type: 'arc', centre, radius: 5, start: start + sweep / 2, sweep: sweep / 2 },
];
const plateAt = (value: number, loops: FaceSpec['loops']): TableAnchor => ({
  value,
  table: tableOf(tableInput(partsOf([plate(loops)]))),
});

describe('combineAnchors', () => {
  it('should draw what the kernel would where every word follows the parameter linearly, on both sides of the anchors', () => {
    const anchors = [cube(12), cube(10)];
    for (const size of [8, 10, 11, 12, 15]) {
      expect(drawnAt(anchors, size)!.surfaceBlock).toEqual(cube(size).table.surfaceBlock);
    }
  });

  it('should take a parabola through three answers, which follows a curve closer than the line through two', () => {
    const [newest, before, first] = [turned(0.4), turned(0.2), turned(0)];
    const errorOf = (anchors: readonly TableAnchor[]): number => {
      const [drawn, built] = [drawnAt(anchors, 0.5)!, turned(0.5).table].map((table) =>
        table.floats(-1, 'instances').slice(4, 16),
      );
      return Math.max(...drawn!.map((word, index) => Math.abs(word - built![index]!)));
    };
    const [held, line, parabola] = [
      Math.abs(Math.sin(0.5) - Math.sin(0.4)),
      errorOf([newest, before]),
      errorOf([newest, before, first]),
    ];
    expect(line).toBeLessThan(held / 5);
    expect(parabola).toBeLessThan(line / 5);
  });

  it('should combine the newest answer with the two nearest to the value, whenever they came', () => {
    const far = turned(3);
    const near = drawnAt([turned(0.4), turned(0.2), turned(0.3)], 0.35)!;
    expect(drawnAt([turned(0.4), far, turned(0.2), turned(0.3)], 0.35)!.surfaceBlock).toEqual(near.surfaceBlock);
  });

  it('should count an answer the pointer came back to once', () => {
    const once = drawnAt([turned(0.4), turned(0.2), turned(0)], 0.3)!;
    expect(drawnAt([turned(0.4), turned(0.2), turned(0), turned(0.2), turned(0)], 0.3)!.surfaceBlock).toEqual(
      once.surfaceBlock,
    );
  });

  it('should have nothing to combine with one answer, with two at one value, or with none', () => {
    expect(combineAnchors([])).toBeUndefined();
    expect(combineAnchors([cube(10)])).toBeUndefined();
    expect(combineAnchors([cube(10), cube(10)])).toBeUndefined();
  });

  it('should never blend two structures: an answer of another one takes no part', () => {
    const drilled = plateAt(3, [hole([30, 30])]);
    const plain = plateAt(2, []);
    expect(drilled.table.header.structure).not.toBe(plain.table.header.structure);
    expect(combineAnchors([drilled, plain])).toBeUndefined();
    const words = combineAnchors([plateAt(4, [hole([40, 30])]), drilled, plain]);
    expect(words!.outputs.length).toBeGreaterThan(0);
    expect(drawnAt([plateAt(4, [hole([40, 30])]), drilled, plain], 5)!.surfaceBlock).toEqual(
      plateAt(5, [hole([50, 30])]).table.surfaceBlock,
    );
  });

  describe('one structure whose things are listed in another order', () => {
    const swapped = (faces: readonly FaceSpec[]): FaceSpec[] => [faces[1]!, faces[0]!, ...faces.slice(2)];
    const refused = (newest: FaceTableInput, before: FaceTableInput): void => {
      const [a, b] = [tableOf(newest), tableOf(before)];
      // The signature does not tell them apart, which is why the order is looked at.
      expect(a.header.structure).toBe(b.header.structure);
      expect(
        combineAnchors([
          { value: 2, table: a },
          { value: 1, table: b },
        ]),
      ).toBeUndefined();
    };

    it('should refuse two faces that change places', () => {
      refused(tableInput(partsOf(cubeFaces(11))), tableInput(partsOf(swapped(cubeFaces(10)))));
    });

    it('should refuse two holes that change places, and three that go round', () => {
      const [a, b, c] = [hole([20, 20]), hole([80, 20]), hole([50, 70])];
      refused(tableInput(partsOf([plate([a, b])])), tableInput(partsOf([plate([b, a])])));
      refused(tableInput(partsOf([plate([a, b, c])])), tableInput(partsOf([plate([b, c, a])])));
    });

    it('should refuse a loop that starts at another corner', () => {
      const [first, ...others] = squareLoop(100);
      const face = { ...plate([]), loops: [[...others, first!]] };
      refused(tableInput(partsOf([plate([])])), tableInput(partsOf([face])));
    });

    it('should refuse parts, and instances of one part, that change places', () => {
      const [low, high] = [[plate([])], [plate([], 100, 50)]];
      refused(tableInput(partsOf(low, high)), tableInput(partsOf(high, low)));
      const at = (x: number) => ({ part: 0, transform: rotateZ(0, [x, 0, 0]) });
      const instances = [at(0), at(40)];
      refused(
        tableInput(partsOf(cubeFaces()), { instances }),
        tableInput(partsOf(cubeFaces()), { instances: instances.toReversed() }),
      );
    });

    it('should refuse four instances that go round a square, however far all of them moved', () => {
      const corners = [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ] as const;
      const square = (from: number, shift: number) => ({
        instances: corners.map((_, index) => {
          const [x, y] = corners[(index + from) % 4]!;
          return { part: 0, transform: rotateZ(0, [x + shift, y + shift, 0]) };
        }),
      });
      refused(tableInput(partsOf(cubeFaces()), square(0, 0)), tableInput(partsOf(cubeFaces()), square(1, 100)));
      const [near, far] = [0, 100].map((shift) => tableOf(tableInput(partsOf(cubeFaces()), square(0, shift))));
      expect(
        combineAnchors([
          { value: 2, table: far! },
          { value: 1, table: near! },
        ]),
      ).toBeDefined();
    });

    it('should not take a long way for another order', () => {
      const row = (step: number): FaceSpec['loops'] => [1, 2, 3].map((index) => hole([index * step, 50]));
      // Each hole passes the place the next one had.
      expect(drawnAt([plateAt(28, row(28)), plateAt(10, row(10))], 20)!.surfaceBlock).toEqual(
        plateAt(20, row(20)).table.surfaceBlock,
      );
    });
  });

  it('should take an arc whose start angle was written a whole turn on for the arc it is', () => {
    const at = (value: number, start: number) => plateAt(value, [hole([value, 50], start)]);
    const drawn = drawnAt([at(40, -3.1), at(30, 2 * Math.PI - 3.1)], 50)!;
    const [curves, built] = [drawn, at(50, -3.1).table].map((table) => table.floats(0, 'curves'));
    expect(drawn.words(0, 'curves')[4 * 8]).toBe(curveType.arc);
    expect(curves![4 * 8 + 1]).toBeCloseTo(50, 4);
    expect(curves![4 * 8 + 4]).toBeCloseTo(built![4 * 8 + 4]!, 5);
  });

  it('should refuse an arc that goes round the other way: half way between the two it would be a point', () => {
    const at = (value: number, sweep: number) => plateAt(value, [hole([50, 50], 0, sweep)]);
    const [forth, back] = [at(40, 2 * Math.PI), at(30, -2 * Math.PI)];
    expect(forth.table.header.structure).toBe(back.table.header.structure);
    expect(combineAnchors([forth, back])).toBeUndefined();
  });

  it('should refuse a picture whose faces come apart, and one far past its anchors', () => {
    // Two faces that meet in an edge: it is a length along the one's turning axis, and the other's origin.
    const torn = (value: number, [y0, y1]: readonly [number, number] = [0, 0]): TableAnchor => {
      const [x, z] = [Math.cos(value), Math.sin(value)];
      const length = 100 * (1 + value);
      const tilted = { ...plate([], length), surface: [0, y0, 0, x, 0, z, 0, 1, 0, -z, 0, x] };
      const across = { ...plate([]), surface: [length * x, y1, length * z, 0, 0, 1, 0, 1, 0, -1, 0, 0] };
      return { value, table: tableOf(tableInput(partsOf([tilted, across]))) };
    };
    const words = combineAnchors([torn(1.2), torn(0)]);
    expect(words!.valuesAt(1.2)).toBeDefined();
    expect(words!.valuesAt(0.6)).toBeUndefined();
    // Corners that meet to within the table's tolerance, on either side of a border of the grid they are looked up in.
    const beside = [4.9e-4, 5.1e-4] as const;
    expect(combineAnchors([torn(1.2, beside), torn(0, beside)])!.valuesAt(0.6)).toBeUndefined();

    const cubes = combineAnchors([cube(12), cube(10)]);
    expect(cubes!.valuesAt(12 + 2 * 32)).toBeDefined();
    expect(cubes!.valuesAt(12 + 2 * 33)).toBeUndefined();
  });

  it('should move a face drawn at a distance from another one along with it, and see that its edges still meet', () => {
    const shelled = (z: number): TableAnchor => {
      const base = { ...plate([]), surface: [0, 0, z, 1, 0, 0, 0, 1, 0, 0, 0, 1] };
      const frame = [...base.surface, 0, 2, 0, 0];
      const offset = {
        ...plate([]),
        kind: faceKind.offsetOf,
        surface: new Uint32Array(Float32Array.from(frame).buffer),
      };
      const side = { ...plate([]), surface: [0, 0, z + 2, 1, 0, 0, 0, 0, 1, 0, -1, 0] };
      return { value: z, table: tableOf(tableInput(partsOf([base, offset, side]))) };
    };
    expect(drawnAt([shelled(20), shelled(10)], 40)?.surfaceBlock).toEqual(shelled(40).table.surfaceBlock);
  });

  it('should leave a picture of more words than a frame has time for to the kernel', () => {
    const many = (value: number): TableAnchor => ({
      value,
      table: tableOf(
        tableInput(partsOf(cubeFaces()), {
          instances: Array.from({ length: 8193 }, (_, x) => ({ part: 0, transform: rotateZ(0, [20 * x, value, 0]) })),
        }),
      ),
    });
    expect(combineAnchors([many(2), many(1)])).toBeUndefined();
  });

  it('should write nothing into the answers it was given', () => {
    const anchors = [turned(0.4), turned(0.2), turned(0)];
    const before = anchors.map(({ table }) => Uint32Array.from(table.surfaceBlock));
    combineAnchors(anchors)!.valuesAt(0.5);
    expect(anchors.map(({ table }) => table.surfaceBlock)).toEqual(before);
  });
});
