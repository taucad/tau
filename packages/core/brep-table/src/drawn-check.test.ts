/* oxlint-disable no-bitwise -- Face flags are bit fields. */
import { createScalarProgramBuilder, planPreview } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { applyOutputs } from '#apply.js';
import { readParametricArtifact } from '#artifact-read.js';
import type { ArtifactOutput, TracedArtifact } from '#artifact.js';
import { tracedCubeInput } from '#artifact.test-support.js';
import { encodeParametricArtifact } from '#artifact-write.js';
import { faceFlag, faceKind, none } from '#constants.js';
import { createDrawnCheck, drawnCheckLimit } from '#drawn-check.js';
import type { DrawnFinding } from '#drawn-check.js';
import { unsoundSlots } from '#drawn-slots.js';
import { encode, partOf, sectionsOf, tableInput } from '#synthetic.test-support.js';
import type { CurveSpec, EdgeSpec, FaceSpec } from '#synthetic.test-support.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';

type Box = readonly [number, number, number, number];
type Curve = Exclude<CurveSpec, { type: 'raw' | 'bezier' }>;

type Sides = EdgeSpec['faces'];

/** A part with the edges between the given faces. */
const tableWith = (edges: readonly Sides[], ...faces: readonly FaceSpec[]): FaceTable => {
  const lines = edges.map((sides) => ({
    faces: sides,
    points: [
      [0, 0, 0],
      [1, 0, 0],
    ],
  }));
  // Trusted: some of these faces are what a table may not hold.
  const read = readFaceTable(encode(tableInput([partOf('faces', sectionsOf(faces, lines))])), { trusted: true });
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  return read.value;
};

const tableOf = (...faces: readonly FaceSpec[]): FaceTable => tableWith([], ...faces);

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

  it('compares the holes at every whole turn of the second direction too', () => {
    const turn = 2 * Math.PI;
    const tube = (...holes: ReadonlyArray<readonly Curve[]>): FaceSpec => ({
      kind: faceKind.torus,
      surface: [...level(0), 9, 2],
      flags: faceFlag.closedV,
      box: [0, 3, 0, turn],
      loops: [rectangle([0, 3, 0, turn]), ...holes],
    });
    const base = [tube(circle(1.5, 1, 0.2), circle(1.5, 3, 0.6))];
    expect(findingOf(base, [tube(circle(1.5, 1, 0.2), circle(1.5, 3 + turn, 0.6))])).toBeUndefined();
    expect(findingOf(base, [tube(circle(1.5, 1, 0.2), circle(1.5, 1 + turn, 0.6))])?.test).toBe('hole');
    expect(findingOf(base, [tube(circle(1.5, 1 + turn, 0.2), circle(1.5, 1, 0.6))])?.test).toBe('hole');
  });

  it('finds two loops of a closed face that cross a whole turn apart', () => {
    const turn = 2 * Math.PI;
    const faceWith =
      (outline: readonly Curve[], ...more: FaceSpec['loops']) =>
      (...holes: ReadonlyArray<readonly Curve[]>): FaceSpec => ({
        kind: faceKind.cylinder,
        surface: [...level(0), 5],
        flags: faceFlag.closedU,
        box: [0, turn, 0, 10],
        loops: [outline, ...holes, ...more],
      });
    // The point of neither is in the other: they only cross.
    const [hole, near, far] = [circle(1, 5, 0.6), circle(2.1 + turn, 5, 0.6), circle(3 + turn, 5, 0.6)];
    const tube = faceWith(rectangle([0, turn, 0, 10]));
    expect(findingOf([tube(hole, far)], [tube(hole, far)])).toBeUndefined();
    expect(findingOf([tube(hole, far)], [tube(hole, near)])?.test).toBe('hole');
    expect(findingOf([tube(hole, far)], [tube(near, hole)])?.test).toBe('hole');
    // A crossing of the base is held against no step.
    expect(findingOf([tube(hole, near)], [tube(hole, near)])).toBeUndefined();
    // So with a trim that no test reads in the face: a Bézier curve hides no other.
    const curved = faceWith(rectangle([0, turn, 0, 10]), [
      {
        type: 'bezier',
        poles: [
          [5, 1],
          [6, 1],
          [5, 2],
        ],
      },
      { type: 'line', from: [5, 2], to: [5, 1] },
    ]);
    expect(findingOf([curved(hole, far)], [curved(hole, far)])).toBeUndefined();
    expect(findingOf([curved(hole, far)], [curved(hole, near)])?.test).toBe('hole');
    // And with the outline: the top of the hole passes a step of it, and its point does not.
    const stepped = faceWith([
      { type: 'line', from: [0, 0], to: [turn, 0] },
      { type: 'line', from: [turn, 0], to: [turn, 5] },
      { type: 'line', from: [turn, 5], to: [3, 5] },
      { type: 'line', from: [3, 5], to: [3, 10] },
      { type: 'line', from: [3, 10], to: [0, 10] },
      { type: 'line', from: [0, 10], to: [0, 0] },
    ]);
    expect(findingOf([stepped(circle(4.5 + turn, 3, 0.6))], [stepped(circle(4.5 + turn, 4, 0.6))])).toBeUndefined();
    expect(findingOf([stepped(circle(4.5 + turn, 3, 0.6))], [stepped(circle(4.5 + turn, 4.5, 0.6))])?.test).toBe(
      'hole',
    );
  });

  it('tells of each hole out of place in the base, so that it holds none of them against a step', () => {
    const box: Box = [0, 30, 0, 30];
    const base = plane(box, [rectangle(square), circle(20, 20, 1), circle(3, 3, 1), circle(3, 3, 0.5)]);
    expect(findingOf([base], [base])).toBeUndefined();
  });

  it('tells of every two holes of the base that lie in each other, so that it holds none of them against a step', () => {
    const turn = 2 * Math.PI;
    const box: Box = [0, 30, 0, 30];
    const nested = [circle(3, 3, 1), circle(3, 3, 0.5), circle(7, 7, 1), circle(7, 7, 0.5)];
    const flat = plane(box, [rectangle(box), ...nested]);
    expect(findingOf([flat], [flat])).toBeUndefined();
    // And where they lie in each other a whole turn apart.
    const tube: FaceSpec = {
      kind: faceKind.cylinder,
      surface: [...level(0), 5],
      flags: faceFlag.closedU,
      box: [0, turn, 0, 10],
      loops: [
        rectangle([0, turn, 0, 10]),
        circle(1, 3, 0.6),
        circle(1 + turn, 3, 0.2),
        circle(3, 7, 0.6),
        circle(3 + turn, 7, 0.2),
      ],
    };
    expect(findingOf([tube], [tube])).toBeUndefined();
  });

  it('excuses a hole of the base with the outline it was out of, not with another', () => {
    const box: Box = [-5, 30, -5, 30];
    // No loop is flagged as the outer one: the largest is.
    const faceWith = (third: Box): FaceSpec => ({
      ...plane(box, [rectangle(square), circle(20, 20, 1), rectangle(third)]),
      outers: [],
    });
    const base = [faceWith([2, 8, 2, 8])];
    expect(findingOf(base, base)).toBeUndefined();
    expect(findingOf(base, [faceWith([-1, 11, -1, 11])])?.test).toBe('hole');
  });

  it('asks no loop with a Bézier curve what it holds', () => {
    // The right side of the outline bulges: without it, a ray from the moved hole leaves by no trim.
    const faceWith = (u: number): FaceSpec => ({
      ...plane([0, 20, 0, 10]),
      loops: [
        [
          { type: 'line', from: [0, 0], to: [10, 0] },
          {
            type: 'bezier',
            poles: [
              [10, 0],
              [20, 5],
              [10, 10],
            ],
          },
          { type: 'line', from: [10, 10], to: [0, 10] },
          { type: 'line', from: [0, 10], to: [0, 0] },
        ],
        circle(u, 5, 1),
      ],
    });
    expect(findingOf([faceWith(3)], [faceWith(8)])).toBeUndefined();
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

  describe('where two solids touch', () => {
    const turned = (face: FaceSpec): FaceSpec => ({ ...face, flags: face.flags | faceFlag.reversed });
    /** The same plane with its `z` the other way: its `v` runs back. */
    const under = ([u0, u1, v0, v1]: Box): FaceSpec => {
      const box: Box = [u0, u1, -v1, -v0];
      return { ...plane(box), surface: [0, 0, 0, 1, 0, 0, 0, -1, 0, 0, 0, -1] };
    };
    const apart: readonly Sides[] = [
      [0, none],
      [1, none],
    ];
    const overlaps = (edges: readonly Sides[], ...faces: readonly FaceSpec[]) =>
      createDrawnCheck(tableWith(edges, ...faces)).base.flatMap(({ test, face, other }) =>
        test === 'overlap' ? [[face, other]] : [],
      );
    const wide: Box = [5, 15, 0, 10];

    it('finds no overlap in faces that look opposite ways, and one in faces that look the same way', () => {
      expect(overlaps(apart, plane(square), turned(plane(wide)))).toEqual([]);
      expect(overlaps(apart, turned(plane(square)), plane(wide))).toEqual([]);
      expect(overlaps(apart, plane(square), plane(wide))).toEqual([[0, 1]]);
      expect(overlaps(apart, turned(plane(square)), turned(plane(wide)))).toEqual([[0, 1]]);
      // The frame of a plane tells its outside too.
      expect(overlaps(apart, plane(square), under(wide))).toEqual([]);
      expect(overlaps(apart, plane(square), turned(under(wide)))).toEqual([[0, 1]]);
    });

    it.each([
      { name: 'cylinder', kind: faceKind.cylinder, sizes: [5], v: [1, 4] },
      { name: 'cone', kind: faceKind.cone, sizes: [5, 0.3], v: [1, 4] },
      { name: 'sphere', kind: faceKind.sphere, sizes: [5], v: [0.2, 1] },
      { name: 'torus', kind: faceKind.torus, sizes: [9, 2], v: [0.2, 1] },
    ] as const)('takes the outside of a $name from its flag alone, whichever way its axis runs', (round) => {
      const [v0, v1] = round.v;
      const face: FaceSpec = {
        kind: round.kind,
        surface: [...level(0), ...round.sizes],
        flags: 0,
        box: [0.2, 1.2, v0, v1],
        loops: [rectangle([0.2, 1.2, v0, v1])],
      };
      // The same face with `y` and `z` turned round: `u` and `v` run back, and a cone opens the other way.
      const [size, angle] = round.sizes;
      const sizes = angle === undefined ? [size] : [size, round.kind === faceKind.cone ? -angle : angle];
      const back: FaceSpec = {
        ...face,
        surface: [0, 0, 0, 1, 0, 0, 0, -1, 0, 0, 0, -1, ...sizes],
        box: [-1.2, -0.2, -v1, -v0],
        loops: [rectangle([-1.2, -0.2, -v1, -v0])],
      };
      for (const other of [face, back]) {
        expect(overlaps(apart, face, turned(other))).toEqual([]);
        expect(overlaps(apart, face, other)).toEqual([[0, 1]]);
      }
    });

    it('finds the overlap of a solid with itself, whichever way its faces look', () => {
      const faces = [plane(square), turned(plane(wide)), plane(square, undefined, 5), plane(square, undefined, 9)];
      // By one edge, and by a way along edges, given in any order and with a loop in it.
      expect(overlaps([[0, 1]], ...faces)).toEqual([[0, 1]]);
      const way: readonly Sides[] = [
        [3, 1],
        [0, 2],
        [2, 3],
        [3, 0],
      ];
      expect(overlaps(way, ...faces)).toEqual([[0, 1]]);
      const gap: readonly Sides[] = [
        [3, 1],
        [0, 2],
        [2, 2],
      ];
      expect(overlaps(gap, ...faces)).toEqual([]);
    });

    it('calls nothing a contact where no edge names a face: its solid is not known', () => {
      const faces = [plane(square), turned(plane(wide))];
      expect(overlaps([], ...faces)).toEqual([[0, 1]]);
      expect(overlaps([[0, none]], ...faces)).toEqual([[0, 1]]);
      expect(overlaps([[1, none]], ...faces)).toEqual([[0, 1]]);
    });

    it('holds an overlap against a step though the faces touch others, as they did in the base', () => {
      // Three solids: 1 stands on 0 throughout, and 2 comes to lie in 1.
      const edges: readonly Sides[] = [...apart, [2, none]];
      const at = (from: number) =>
        tableWith(edges, plane([0, 40, 0, 10]), turned(plane(square)), turned(plane([from, from + 10, 0, 10])));
      const check = createDrawnCheck(at(20));
      expect(check.base).toEqual([]);
      const all = [0, 1, 2].map((face) => [0, face] as const);
      expect(check.findingOf(at(12), all)).toBeUndefined();
      const overlap = { test: 'overlap', part: 0, face: 1, other: 2 };
      expect(check.findingOf(at(5), all)).toEqual(overlap);
      expect(check.findingOf(at(5), [[0, 2]])).toEqual(overlap);
      expect(check.findingOf(at(20), all)).toBeUndefined();
    });

    it('finds a contact that the base does not have, and keeps one that it has', () => {
      const at = (from: number) => tableWith(apart, plane(square), turned(plane([from, from + 10, 0, 10])));
      // Beside each other, and with a common line: no contact yet.
      for (const from of [20, 10]) {
        const check = createDrawnCheck(at(from));
        expect(check.base).toEqual([]);
        expect(check.findingOf(at(12), [[0, 1]])).toBeUndefined();
        const overlap = { test: 'overlap', part: 0, face: 0, other: 1 };
        expect(check.findingOf(at(5), [[0, 1]])).toEqual(overlap);
        // What a step had is not kept for the next.
        expect(check.findingOf(at(5), [[0, 0]])).toEqual(overlap);
      }
      const check = createDrawnCheck(at(5));
      expect(check.base).toEqual([]);
      expect(check.findingOf(at(3), [[0, 1]])).toBeUndefined();
      expect(check.findingOf(at(20), [[0, 1]])).toBeUndefined();
      expect(check.findingOf(at(5), [[0, 1]])).toBeUndefined();
    });

    it('a contact of one pair excuses no other pair', () => {
      const at = (from: number) =>
        tableWith(
          [...apart, [2, none]],
          plane([0, 30, 0, 10]),
          turned(plane([0, 5, 0, 10])),
          turned(plane([from, from + 10, 0, 10])),
        );
      const check = createDrawnCheck(at(40));
      expect(check.base).toEqual([]);
      expect(check.findingOf(at(40), [[0, 1]])).toBeUndefined();
      expect(check.findingOf(at(15), [[0, 2]])).toEqual({ test: 'overlap', part: 0, face: 0, other: 2 });
    });

    it('looks at each step which way the faces look: a contact of the base excuses nothing else', () => {
      const base = tableWith(apart, plane(square), under(wide));
      const check = createDrawnCheck(base);
      expect(check.base).toEqual([]);
      expect(check.findingOf(base, [[0, 1]])).toBeUndefined();
      const drawn = tableWith(apart, plane(square), plane(wide));
      expect(check.findingOf(drawn, [[0, 1]])?.test).toBe('overlap');
    });
  });

  it('answers that a step has too much to test, by count', () => {
    const count = Math.ceil(drawnCheckLimit / 38) + 1;
    const table = tableOf(...Array.from({ length: count }, (_, index) => plane(square, undefined, index)));
    const check = createDrawnCheck(table);
    const faces = Array.from({ length: count }, (_, face) => [0, face] as const);
    expect(check.findingOf(table, faces)).toEqual({ test: 'limit', part: 0, face: 0 });
    expect(check.findingOf(table, faces.slice(0, 200))).toBeUndefined();
  });

  /** A plate with round holes of radius 1 in rows and columns, 3 apart. */
  const plate = (columns: number, rows: number): FaceTable => {
    const box: Box = [0, 3 * columns + 1, 0, 3 * rows + 1];
    const holes = Array.from({ length: columns * rows }, (_, index) =>
      circle(3 * (index % columns) + 2, 3 * Math.floor(index / columns) + 2, 1),
    );
    return tableOf(plane(box, [rectangle(box), ...holes]));
  };
  const testOf = (table: FaceTable) => createDrawnCheck(table).findingOf(table, [[0, 0]])?.test;

  it('counts the holes of a face, and has room for a perforated plate', () => {
    expect(testOf(plate(16, 15))).toBeUndefined();
    // 1,296 holes: under the limit but for what the holes' own test takes.
    expect(testOf(plate(36, 36))).toBe('limit');
  });

  it('has room for a plate whichever way its holes are in a row', () => {
    expect(testOf(plate(244, 1))).toBeUndefined();
    expect(testOf(plate(1, 244))).toBeUndefined();
    const slots = (isAlongU: boolean): FaceTable => {
      const size = 3 * 120 + 1;
      const box: Box = isAlongU ? [0, size, 0, 10] : [0, 10, 0, size];
      const holes = Array.from({ length: 120 }, (_, index) =>
        rectangle(isAlongU ? [3 * index + 1, 3 * index + 3, 1, 9] : [1, 9, 3 * index + 1, 3 * index + 3]),
      );
      return tableOf(plane(box, [rectangle(box), ...holes]));
    };
    expect(testOf(slots(true))).toBeUndefined();
    expect(testOf(slots(false))).toBeUndefined();
  });

  it('compares what overlaps along the way that it is sorted, as well as across', () => {
    // Stacked along `v`: the boxes of 30 slots are compared along `u` too.
    const box: Box = [0, 40, 0, 100];
    const stack = (u: number, v: number): FaceSpec =>
      plane(box, [
        rectangle(box),
        ...Array.from({ length: 30 }, (_, index) =>
          index === 0 ? rectangle([u, u + 8, v, v + 2]) : rectangle([1, 9, 3 * index + 1, 3 * index + 3]),
        ),
      ]);
    const base = [stack(1, 1)];
    expect(findingOf(base, [stack(20, 40)])).toBeUndefined();
    expect(findingOf(base, [stack(5, 41)])?.test).toBe('crossing');
    expect(findingOf(base, [stack(1, 40)])?.test).toBe('hole');
  });

  it('counts what the tests of the holes take: every trim of a hole with every trim of the other loop', () => {
    const polygon = (corners: ReadonlyArray<readonly [number, number]>): Curve[] =>
      corners.map((from, index) => ({ type: 'line', from, to: corners[(index + 1) % corners.length]! }));
    const round = polygon(
      Array.from({ length: 1000 }, (_, index) => {
        const angle = (2 * Math.PI * index) / 1000;
        return [100 + 100 * Math.cos(angle), 100 + 100 * Math.sin(angle)];
      }),
    );
    const disc = (holes: number): FaceTable =>
      tableOf(
        plane(
          [0, 200, 0, 200],
          [round, ...Array.from({ length: holes }, (_, index) => circle(40 + 3 * index, 100, 1))],
        ),
      );
    expect(testOf(disc(10))).toBeUndefined();
    expect(testOf(disc(40))).toBe('limit');
    // Two triangles, side by side along a diagonal of many trims: their boxes overlap and they do not.
    const halves = (steps: number): FaceTable => {
      const diagonal = (sum: number) =>
        Array.from({ length: steps + 1 }, (_, index): readonly [number, number] => {
          const u = 1 + (8 * index) / steps;
          return [u, sum - u];
        });
      return tableOf(
        plane(square, [
          rectangle(square),
          polygon([[1, 1], ...diagonal(10).toReversed()]),
          polygon([[9.2, 9.2], ...diagonal(10.2)]),
        ]),
      );
    };
    expect(testOf(halves(50))).toBeUndefined();
    expect(testOf(halves(150))).toBe('limit');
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

  it('leaves a face to the kernel when creating the check stops halfway through its pairs', () => {
    const count = 300;
    const discs = tableOf(
      ...Array.from({ length: count }, (_, index) => plane([-1, 1, -1, 1], [circle(0, 0, 1 - index / 1000)])),
    );
    const { base, findingOf: findingAt } = createDrawnCheck(discs);
    const told = new Set(base.map(({ face, other }) => `${String(face)},${String(other)}`));
    for (let face = 0; face < 50; face++) {
      const isTold = Array.from({ length: count - face - 1 }, (_, index) => face + index + 1).every((other) =>
        told.has(`${String(face)},${String(other)}`),
      );
      // Each two discs lie over each other: a face is tested with all of the others, or not drawn.
      expect(isTold || findingAt(discs, [[0, face]])?.test === 'limit', String(face)).toBe(true);
    }
    expect(told.size).toBeGreaterThan(0);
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
    applyOutputs({ table, outputs, values: planAt(12), check });
    const before = Uint32Array.from(table.surfaceBlock);
    // The program writes the box of face 0 and forgets its outline, as a rule with a mistake would.
    expect(() => applyOutputs({ table, outputs, values: planAt(7), check })).toThrow(
      new RangeError('Face 0 of part 0 is not sound (outside): the step needs the kernel.'),
    );
    expect(table.surfaceBlock).toEqual(before);
    expect(applyOutputs({ table, outputs, values: planAt(13), check }).faces).toHaveLength(2);
    // Without the check the same step is drawn.
    expect(applyOutputs({ table, outputs, values: planAt(7) }).faces).toHaveLength(2);
  });

  it('tests a step that writes one face alone', () => {
    const table = tableOf(plane(square));
    // Where the first line ends along `u`.
    const outputs: ArtifactOutput[] = [{ reg: 0, part: 0, section: 'curves', word: 3 }];
    const check = createDrawnCheck(table);
    expect(applyOutputs({ table, outputs, values: [9.5], check }).faces).toEqual([[0, 0]]);
    expect(() => applyOutputs({ table, outputs, values: [11], check })).toThrow(/is not sound \(outside\)/u);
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
    expect(unsoundSlots(programOn(tableOf(plane(square), plane([5, 15, 0, 10]))))).toEqual([
      { test: 'overlap', pointers: ['/a', '/b'] },
    ]);
    expect(unsoundSlots(programOn(tableOf(plane(square), plane([10, 15, 0, 10]))))).toEqual([]);
    // Neither of the two faces that lie over each other is written.
    const written = [plane(square), plane(square, undefined, 9)];
    expect(
      unsoundSlots(programOn(tableOf(...written, plane(square, undefined, 5), plane(square, undefined, 5)))),
    ).toEqual([]);
  });

  it('names every parameter that writes a face when a step could write more than is checked in its time', () => {
    const teeth = Array.from({ length: 14_000 }, (_, index): Curve => {
      const at = (step: number): readonly [number, number] => {
        const angle = (2 * Math.PI * step) / 14_000;
        return [5 + 4 * Math.cos(angle), 5 + 4 * Math.sin(angle)];
      };
      return { type: 'line', from: at(index), to: at((index + 1) % 14_000) };
    });
    expect(unsoundSlots(programOn(tableOf(plane(square, [teeth]), plane(square, undefined, 5))))).toEqual([
      { test: 'limit', pointers: ['/a', '/b'] },
    ]);
    // A step of the first parameter reaches an overlap, one of the second only too much.
    expect(unsoundSlots(programOn(tableOf(plane(square), plane(square, [teeth], 5), plane(square))))).toEqual([
      { test: 'overlap', pointers: ['/a'] },
      { test: 'limit', pointers: ['/b'] },
    ]);
  });

  it('says nothing of a program that only moves instances', () => {
    const { table, program, slots, outputs } = tracedCube();
    const posed = outputs.filter(({ instance }) => instance !== undefined);
    expect(unsoundSlots({ table, program, slots, outputs: posed })).toEqual([]);
  });
});
