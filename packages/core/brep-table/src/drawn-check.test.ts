/* oxlint-disable no-bitwise -- Face flags are bit fields. */
import { createScalarProgramBuilder, planPreview } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { applyOutputs } from '#apply.js';
import { readParametricArtifact } from '#artifact-read.js';
import type { ArtifactOutput, TracedArtifact } from '#artifact.js';
import { tracedCubeInput } from '#artifact.test-support.js';
import { encodeParametricArtifact } from '#artifact-write.js';
import { faceFlag, faceKind } from '#constants.js';
import { createDrawnCheck, drawnCheckLimit } from '#drawn-check.js';
import type { DrawnFinding } from '#drawn-check.js';
import { unsoundSlots } from '#drawn-slots.js';
import { encode, partOf, sectionsOf, tableInput } from '#synthetic.test-support.js';
import type { CurveSpec, FaceSpec } from '#synthetic.test-support.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';

type Box = readonly [number, number, number, number];
type Curve = Exclude<CurveSpec, { type: 'raw' | 'bezier' }>;

const tableOf = (...faces: readonly FaceSpec[]): FaceTable => {
  // Trusted: some of these faces are what a table may not hold.
  const read = readFaceTable(encode(tableInput([partOf('faces', sectionsOf(faces, []))])), { trusted: true });
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  return read.value;
};

const rectangle = ([u0, u1, v0, v1]: Box): Curve[] => [
  { type: 'line', from: [u0, v0], to: [u1, v0] },
  { type: 'line', from: [u1, v0], to: [u1, v1] },
  { type: 'line', from: [u1, v1], to: [u0, v1] },
  { type: 'line', from: [u0, v1], to: [u0, v0] },
];
const circle = (u: number, v: number, radius: number): Curve[] => [
  { type: 'arc', centre: [u, v], radius, start: 0, sweep: 2 * Math.PI },
];
/** A slot with round ends, of radius 1, its left end around `(u, v)` and its right end 3 farther on. */
const slot = (u: number, v: number): Curve[] => [
  { type: 'line', from: [u, v - 1], to: [u + 3, v - 1] },
  { type: 'arc', centre: [u + 3, v], radius: 1, start: -Math.PI / 2, sweep: Math.PI },
  { type: 'line', from: [u + 3, v + 1], to: [u, v + 1] },
  { type: 'arc', centre: [u, v], radius: 1, start: Math.PI / 2, sweep: Math.PI },
];
const level = (z: number): number[] => [0, 0, z, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const plane = (box: Box, loops: ReadonlyArray<readonly Curve[]> = [rectangle(box)], z = 0): FaceSpec => ({
  kind: faceKind.plane,
  surface: level(z),
  flags: 0,
  box,
  loops,
});
const square: Box = [0, 10, 0, 10];

/** What the check of `base` says of a face when the words of `drawn`, a table of the same structure, stand in it. */
const findingOf = (base: readonly FaceSpec[], drawn: readonly FaceSpec[], face = 0): DrawnFinding | undefined =>
  createDrawnCheck(tableOf(...base)).findingOf(tableOf(...drawn), [[0, face]]);

describe('createDrawnCheck', () => {
  it('finds nothing in a face with holes, nor in one that shares no surface with another', () => {
    const holed = plane(square, [rectangle(square), circle(3, 3, 1), rectangle([6, 8, 6, 8])]);
    const table = tableOf(holed, plane(square, undefined, 5));
    const check = createDrawnCheck(table);
    expect(check.base).toEqual([]);
    expect(
      check.findingOf(table, [
        [0, 0],
        [0, 1],
      ]),
    ).toBeUndefined();
  });

  it.each([
    ['a line', rectangle([0, 10.01, 0, 10])],
    [
      'the belly of an arc',
      [
        { type: 'line', from: [0, 0], to: [10, 0] },
        { type: 'arc', centre: [10, 5], radius: 5, start: -Math.PI / 2, sweep: Math.PI },
        { type: 'line', from: [10, 10], to: [0, 10] },
        { type: 'line', from: [0, 10], to: [0, 0] },
      ] satisfies Curve[],
    ],
  ])('finds %s that leaves the box of its face', (_, outline) => {
    expect(findingOf([plane(square)], [plane(square, [outline])])).toEqual({ test: 'outside', part: 0, face: 0 });
  });

  it('allows a trim outside its box what the validator allows, and a closed direction everything', () => {
    expect(findingOf([plane(square)], [plane(square, [rectangle([0, 10.0005, 0, 10])])])).toBeUndefined();
    const tube = (from: number): FaceSpec => ({
      kind: faceKind.cylinder,
      surface: [...level(0), 5],
      flags: faceFlag.closedU,
      box: [0, 2 * Math.PI, 0, 10],
      loops: [rectangle([from, from + 1, 2, 4])],
    });
    expect(findingOf([tube(1)], [tube(6)])).toBeUndefined();
  });

  it.each([
    ['lines', rectangle([6, 8, 4, 6]), rectangle([6, 12, 4, 6])],
    ['a line and an arc', circle(7, 5, 1), circle(9.5, 5, 1)],
    ['arcs', circle(7, 5, 1), circle(4, 3, 1)],
  ])('finds %s that cross', (_, hole, moved) => {
    const box: Box = [0, 20, 0, 20];
    const faceWith = (second: readonly Curve[]) => plane(box, [rectangle(square), circle(3, 3, 1), second]);
    expect(findingOf([faceWith(hole)], [faceWith(hole)])).toBeUndefined();
    expect(findingOf([faceWith(hole)], [faceWith(moved)])).toEqual({ test: 'crossing', part: 0, face: 0 });
  });

  it('does not call a touch, a joint or a shared line a crossing', () => {
    // The circle touches a side to within the resolution of the test.
    const faceWith = (v: number) => plane(square, [rectangle(square), circle(5, v, 1)]);
    expect(findingOf([faceWith(5)], [faceWith(9.00005)])).toBeUndefined();
    expect(findingOf([faceWith(5)], [faceWith(9.01)])).toBeDefined();
  });

  it('finds the same crossing among more curves than it compares one by one', () => {
    const teeth = (depth: number): Curve[] => {
      const points: Array<[number, number]> = [
        [0, 10],
        [0, 0],
      ];
      for (let index = 0; index < 20; index++) {
        points.push([index / 2 + 0.25, index === 7 ? depth : 1], [index / 2 + 0.5, 0]);
      }
      points.push([10, 10]);
      return points.map((from, index) => ({ type: 'line', from, to: points[(index + 1) % points.length]! }));
    };
    const faceWith = (depth: number) => plane([0, 10, 0, 12], [teeth(depth)]);
    expect(findingOf([faceWith(1)], [faceWith(2)])).toBeUndefined();
    expect(findingOf([faceWith(1)], [faceWith(11)])?.test).toBe('crossing');
  });

  it('finds a hole outside the outline, and one in another hole', () => {
    const box: Box = [0, 30, 0, 30];
    const outline = rectangle(square);
    const base = [plane(box, [outline, circle(3, 3, 1), circle(7, 7, 2)])];
    expect(findingOf(base, [plane(box, [outline, circle(20, 20, 1), circle(7, 7, 2)])])?.test).toBe('hole');
    expect(findingOf(base, [plane(box, [outline, circle(7, 7, 1), circle(7, 7, 2)])])?.test).toBe('hole');
  });

  it.each([
    ['a hole half in the notch of its outline', [rectangle([2, 8, 11, 19])], [rectangle([6, 14, 10, 20])]],
    [
      'a hole half over another of its shape',
      [rectangle([1, 4, 1, 4]), rectangle([5, 8, 1, 4])],
      [rectangle([1, 4, 1, 4]), rectangle([3, 6, 1, 4])],
    ],
    ['a slot half over another of its shape', [slot(2, 2), slot(8, 2)], [slot(2, 2), slot(4, 2)]],
  ])('finds %s, where they cross at no point off their ends', (_, holes, moved) => {
    const box: Box = [0, 20, 0, 20];
    const notched: Curve[] = [
      { type: 'line', from: [0, 0], to: [20, 0] },
      { type: 'line', from: [20, 0], to: [20, 10] },
      { type: 'line', from: [20, 10], to: [10, 10] },
      { type: 'line', from: [10, 10], to: [10, 20] },
      { type: 'line', from: [10, 20], to: [0, 20] },
      { type: 'line', from: [0, 20], to: [0, 0] },
    ];
    const faceWith = (loops: ReadonlyArray<readonly Curve[]>) => plane(box, [notched, ...loops]);
    expect(findingOf([faceWith(holes)], [faceWith(holes)])).toBeUndefined();
    expect(findingOf([faceWith(holes)], [faceWith(moved)])).toEqual({ test: 'hole', part: 0, face: 0 });
  });

  it('finds a hole in the place of another, wherever that is', () => {
    const faceWith = (...holes: ReadonlyArray<readonly Curve[]>) => plane(square, [rectangle(square), ...holes]);
    const base = [faceWith(circle(3, 3, 1), circle(7, 7, 1))];
    for (const u of [2, 3, 4.1, 5.3, 6.7, 8]) {
      expect(findingOf(base, [faceWith(circle(u, 5, 1), circle(u, 5, 1))])?.test, String(u)).toBe('hole');
      const hole = rectangle([u - 1, u + 1, 2.3, 4.9]);
      expect(findingOf(base, [faceWith(hole, hole)])?.test, String(u)).toBe('hole');
    }
  });

  it('sorts the trims and the holes of a face anew at each step', () => {
    const box: Box = [0, 100, 0, 10];
    const row = (second: number, third: number, radius: number): FaceSpec =>
      plane(box, [
        rectangle(box),
        ...Array.from({ length: 30 }, (_, index) =>
          index === 2 ? circle(third, 5, radius) : circle(index === 1 ? second : 3 * index + 2, 5, 1),
        ),
      ]);
    const base = [row(5, 8, 1)];
    // The second goes to the far end, and with it all that an old order would look at next.
    expect(findingOf(base, [row(95, 8, 1)])).toBeUndefined();
    expect(findingOf(base, [row(95, 3, 1)])?.test).toBe('crossing');
    expect(findingOf(base, [row(95, 2, 0.5)])?.test).toBe('hole');
  });

  it('takes the loop flagged as the outer one for the outline, though a hole has grown around it', () => {
    const wide: Box = [-20, 30, -20, 30];
    const base = [plane(square, [rectangle(square), circle(5, 5, 1)])];
    expect(findingOf(base, [plane(wide, [rectangle(square), circle(5, 5, 20)])])?.test).toBe('hole');
  });

  it('compares the holes of a closed face at every whole turn', () => {
    const turn = 2 * Math.PI;
    const tube = (...holes: ReadonlyArray<readonly Curve[]>): FaceSpec => ({
      kind: faceKind.cylinder,
      surface: [...level(0), 5],
      flags: faceFlag.closedU,
      box: [0, turn, 0, 10],
      loops: [rectangle([0, turn, 0, 10]), ...holes],
    });
    const base = [tube(circle(1, 5, 0.2), circle(3, 5, 0.6))];
    // Written a turn on, each hole is where it was; the small one may lie in the other all the same.
    expect(findingOf(base, [tube(circle(1, 5, 0.2), circle(3 + turn, 5, 0.6))])).toBeUndefined();
    expect(findingOf(base, [tube(circle(1, 5, 0.2), circle(1 + turn, 5, 0.6))])?.test).toBe('hole');
    expect(findingOf(base, [tube(circle(1 + turn, 5, 0.2), circle(1, 5, 0.6))])?.test).toBe('hole');
  });

  it('holds against a step each pair of trims or loops that the base does not have, whatever else it has', () => {
    const box: Box = [0, 30, 0, 30];
    const crossed = rectangle([5, 15, 2, 4]);
    const base = plane(box, [rectangle(square), crossed, circle(3, 7, 1)]);
    expect(findingOf([base], [base])).toBeUndefined();
    expect(findingOf([base], [plane(box, [rectangle(square), crossed, circle(9.5, 7, 1)])])?.test).toBe('crossing');
    const away = circle(20, 20, 1);
    const holed = plane(box, [rectangle(square), away, circle(3, 7, 1)]);
    expect(findingOf([holed], [holed])).toBeUndefined();
    expect(findingOf([holed], [plane(box, [rectangle(square), away, circle(25, 7, 1)])])?.test).toBe('hole');
  });

  it('holds a crossing or a hole of the base against no step, and tells of it', () => {
    const box: Box = [0, 30, 0, 30];
    const crossed = plane(box, [rectangle(square), rectangle([5, 15, 2, 4])]);
    const away = plane(box, [rectangle(square), circle(20, 20, 1)]);
    for (const [test, face] of [
      ['crossing', crossed],
      ['hole', away],
    ] as const) {
      const table = tableOf(face);
      const check = createDrawnCheck(table);
      expect(check.base.map((finding) => finding.test)).toContain(test);
      expect(check.findingOf(table, [[0, 0]])?.test).not.toBe(test);
    }
  });

  it('finds two faces of one plane over each other, whichever of them the step wrote', () => {
    const base = [plane(square), plane([12, 20, 0, 10])];
    const drawn = [plane(square), plane([9, 20, 0, 10])];
    const overlap = { test: 'overlap', part: 0, face: 0, other: 1 };
    expect(findingOf(base, drawn, 0)).toEqual(overlap);
    expect(findingOf(base, drawn, 1)).toEqual(overlap);
    // Side by side, and moved off the plane.
    expect(findingOf(base, [plane(square), plane([10, 20, 0, 10])])).toBeUndefined();
    expect(findingOf(base, [plane(square), plane([9, 20, 0, 10], undefined, 1)])).toBeUndefined();
    // One in the hole of the other.
    const ring = plane(square, [rectangle(square), rectangle([2, 8, 2, 8])]);
    expect(findingOf([ring, plane([3, 7, 3, 7])], [ring, plane([2, 8, 2, 8])])).toBeUndefined();
  });

  it.each([
    { name: 'cylinders', kind: faceKind.cylinder, sizes: [5], own: [0, 10], apart: [12, 20], over: [8, 20] },
    { name: 'cones', kind: faceKind.cone, sizes: [5, 0.3], own: [0, 10], apart: [12, 20], over: [8, 20] },
    { name: 'spheres', kind: faceKind.sphere, sizes: [5], own: [-1, 0], apart: [0.5, 1], over: [-0.5, 1] },
    { name: 'tori', kind: faceKind.torus, sizes: [9, 2], own: [0, 1], apart: [2, 3], over: [0.5, 3] },
  ] as const)('finds two faces of one surface over each other, $name', ({ kind, sizes, own, apart, over }) => {
    const face = ([v0, v1]: readonly [number, number], u0: number): FaceSpec => ({
      kind,
      surface: [...level(0), ...sizes],
      flags: 0,
      box: [u0, u0 + 1, v0, v1],
      loops: [rectangle([u0, u0 + 1, v0, v1])],
    });
    const base = [face(own, 0.2), face(apart, 0.4)];
    expect(createDrawnCheck(tableOf(...base)).base).toEqual([]);
    expect(findingOf(base, [face(own, 0.2), face(over, 0.4)])?.test).toBe('overlap');
    // The same angles a whole turn on, and on the other side.
    expect(findingOf(base, [face(own, 0.2), face(over, 0.4 + 2 * Math.PI)])?.test).toBe('overlap');
    expect(findingOf(base, [face(own, 0.2), face(over, 3)])).toBeUndefined();
  });

  it('answers that a step has too much to test, by count', () => {
    const count = Math.ceil(drawnCheckLimit / 38) + 1;
    const table = tableOf(...Array.from({ length: count }, (_, index) => plane(square, undefined, index)));
    const check = createDrawnCheck(table);
    const faces = Array.from({ length: count }, (_, face) => [0, face] as const);
    expect(check.findingOf(table, faces)).toEqual({ test: 'limit', part: 0, face: 0 });
    expect(check.findingOf(table, faces.slice(0, 200))).toBeUndefined();
  });

  it('counts the holes of a face, and has room for a perforated plate', () => {
    const plate = (columns: number, rows: number): FaceTable => {
      const box: Box = [0, 3 * columns + 1, 0, 3 * rows + 1];
      const holes = Array.from({ length: columns * rows }, (_, index) =>
        circle(3 * (index % columns) + 2, 3 * Math.floor(index / columns) + 2, 1),
      );
      return tableOf(plane(box, [rectangle(box), ...holes]));
    };
    const testOf = (table: FaceTable) => createDrawnCheck(table).findingOf(table, [[0, 0]])?.test;
    expect(testOf(plate(16, 15))).toBeUndefined();
    // 860 holes in columns of 43: 46,000 in all, and under the limit but for what the holes' own test takes.
    expect(testOf(plate(20, 43))).toBe('limit');
  });

  it('leaves what is too much to test at the base to the kernel', () => {
    // Rings in one another on one plane: each has a pair with each other.
    const rings = (count: number): FaceTable =>
      tableOf(
        ...Array.from({ length: count }, (_, index) => {
          const radius = index + 1;
          return plane([-radius, radius, -radius, radius], [circle(0, 0, radius), circle(0, 0, radius - 0.5)]);
        }),
      );
    const [few, many] = [rings(50), rings(300)];
    expect(createDrawnCheck(few).findingOf(few, [[0, 49]])).toBeUndefined();
    const check = createDrawnCheck(many);
    expect(check.base).toEqual([]);
    expect(check.findingOf(many, [[0, 299]])?.test).toBe('limit');
  });

  it('answers the same for one face of a part with too many pairs of faces to list', () => {
    const balls = Array.from(
      { length: 700 },
      (_, index): FaceSpec => ({
        kind: faceKind.sphere,
        surface: [20 * index, ...level(0).slice(1), 5],
        flags: faceFlag.untrimmed | faceFlag.closedU,
        box: [0, 2 * Math.PI, -Math.PI / 2, Math.PI / 2],
        loops: [],
      }),
    );
    const table = tableOf(...balls);
    expect(createDrawnCheck(table).findingOf(table, [[0, 3]])?.test).toBe('limit');
  });
});

const tracedCube = (): TracedArtifact => {
  const read = readParametricArtifact(encodeParametricArtifact(tracedCubeInput()));
  if (!read.ok || read.value.capability !== 'traced') {
    throw new Error('the traced cube does not read');
  }
  return read.value;
};

describe('applyOutputs with a check', () => {
  it('refuses a step whose faces are not sound, leaves the table as it was and draws the next', () => {
    const { table, outputs, ...subject } = tracedCube();
    const check = createDrawnCheck(table);
    const planAt = (width: number) => {
      const plan = planPreview({ outputs, ...subject }, { '/width': width });
      if (plan.lane !== 'program') {
        throw new Error('the cube is inside its guards');
      }
      return plan;
    };
    applyOutputs(table, outputs, planAt(12), check);
    const before = Uint32Array.from(table.surfaceBlock);
    // The program writes the box of face 0 and forgets its outline, as a rule with a mistake would.
    expect(() => applyOutputs(table, outputs, planAt(7), check)).toThrow(
      new RangeError('Face 0 of part 0 is not sound (outside): the step needs the kernel.'),
    );
    expect(table.surfaceBlock).toEqual(before);
    expect(applyOutputs(table, outputs, planAt(13), check).faces).toHaveLength(2);
    // Without the check the same step is drawn.
    expect(applyOutputs(table, outputs, planAt(7)).faces).toHaveLength(2);
  });
});

/** Slot 0 moves the origin of face 0 along `z`, slot 1 that of face 1, slot 2 none. */
const programOn = (table: FaceTable) => {
  const builder = createScalarProgramBuilder();
  const outputs: ArtifactOutput[] = [0, 1].map((slot) => ({
    reg: builder.slot(slot),
    part: 0,
    section: 'surfaces',
    word: 12 * slot + 2,
  }));
  const slots = ['/a', '/b', '/c'].map(
    (pointer) =>
      ({
        name: pointer,
        pointer,
        scale: 1,
        base: 0,
        level: 'exact',
        reason: 'lifted',
      }) as const,
  );
  return { table, program: builder.build(), slots, outputs };
};

describe('unsoundSlots', () => {
  it('names every parameter that reaches a face that lies over another at the base', () => {
    expect(unsoundSlots(programOn(tableOf(plane(square), plane([5, 15, 0, 10]))))).toEqual({
      test: 'overlap',
      pointers: ['/a', '/b'],
    });
    expect(unsoundSlots(programOn(tableOf(plane(square), plane([10, 15, 0, 10]))))).toBeUndefined();
    // Neither of the two faces that lie over each other is written.
    const written = [plane(square), plane(square, undefined, 9)];
    expect(
      unsoundSlots(programOn(tableOf(...written, plane(square, undefined, 5), plane(square, undefined, 5)))),
    ).toBeUndefined();
  });

  it('names every parameter that writes a face when a step could write more than is checked in its time', () => {
    const teeth = Array.from({ length: 14_000 }, (_, index): Curve => {
      const at = (step: number): readonly [number, number] => {
        const angle = (2 * Math.PI * step) / 14_000;
        return [5 + 4 * Math.cos(angle), 5 + 4 * Math.sin(angle)];
      };
      return { type: 'line', from: at(index), to: at((index + 1) % 14_000) };
    });
    expect(unsoundSlots(programOn(tableOf(plane(square, [teeth]), plane(square, undefined, 5))))).toEqual({
      test: 'limit',
      pointers: ['/a', '/b'],
    });
  });

  it('says nothing of a program that only moves instances', () => {
    const { table, program, slots, outputs } = tracedCube();
    const posed = outputs.filter(({ instance }) => instance !== undefined);
    expect(unsoundSlots({ table, program, slots, outputs: posed })).toBeUndefined();
  });
});
