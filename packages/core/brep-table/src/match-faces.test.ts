/**
 * Pairing the faces of large tables. The work is counted, never timed: every comparison of two numbers takes the size of
 * their difference, so the calls of `Math.abs` are its measure.
 */
import { describe, expect, it, vi } from 'vitest';

import { compareOutputs } from '#compare.js';
import { faceFlag, faceKind } from '#constants.js';
import { encode, partOf, sectionsOf, tableInput } from '#synthetic.test-support.js';
import type { CurveSpec, FaceSpec } from '#synthetic.test-support.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';

const tableOf = (faces: readonly FaceSpec[]): FaceTable => {
  const read = readFaceTable(encode(tableInput([partOf('part', sectionsOf(faces, undefined), { closed: false })])));
  if (!read.ok) {
    throw new Error(JSON.stringify(read.issues.slice(0, 3)));
  }
  return read.value;
};
const options = { length: 1e-4, angle: 1e-6, everyWord: true };
const compare = (from: readonly FaceSpec[], to: readonly FaceSpec[]) =>
  compareOutputs({ table: tableOf(from), outputs: [], values: [] }, tableOf(to), options);

type Point = readonly [number, number, number];
const flat = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] as const;
const line = (from: readonly [number, number], to: readonly [number, number]): CurveSpec => ({
  type: 'line',
  from,
  to,
});
const polygon = (points: ReadonlyArray<readonly [number, number]>): CurveSpec[] =>
  points.map((point, index) => line(point, points[(index + 1) % points.length]!));
const circle = ([u, v]: readonly [number, number], radius: number, start = 0): CurveSpec[] => [
  { type: 'arc', centre: [u, v], radius, start, sweep: 2 * Math.PI },
];
const around = (index: number, count: number): number => (2 * Math.PI * index) / count;

/** A triangle of three points, in a plane whose origin is the first. */
const triangle = (a: Point, b: Point, c: Point): FaceSpec => {
  const less = (p: Point): Point => [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const dot = (p: Point, q: Point): number => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const cross = (p: Point, q: Point): Point => [
    p[1] * q[2] - p[2] * q[1],
    p[2] * q[0] - p[0] * q[2],
    p[0] * q[1] - p[1] * q[0],
  ];
  const unit = (p: Point): Point => [p[0] / Math.hypot(...p), p[1] / Math.hypot(...p), p[2] / Math.hypot(...p)];
  const [p, q] = [less(b), less(c)];
  const x = unit(p);
  const z = unit(cross(p, q));
  const y = cross(z, x);
  const points = [
    [0, 0],
    [dot(p, x), 0],
    [dot(q, x), dot(q, y)],
  ] as const;
  return {
    kind: faceKind.plane,
    surface: [...a, ...x, ...y, ...z],
    flags: 0,
    box: [Math.min(0, points[2][0]), Math.max(points[1][0], points[2][0]), 0, points[2][1]],
    loops: [polygon(points)],
  };
};
/** The sides of a pyramid: all meet at its top. */
const pyramid = (count: number): FaceSpec[] =>
  Array.from({ length: count }, (_, index) => {
    const at = (corner: number): Point => [
      50 * Math.cos(around(corner, count)),
      50 * Math.sin(around(corner, count)),
      0,
    ];
    return triangle([0, 0, 80], at(index), at(index + 1));
  });
/** One plane with round holes in rows. */
const plate = (count: number, isReversed = false): FaceSpec[] => {
  const holes = Array.from({ length: count }, (_, index) =>
    circle([(index % 40) * 5 + 5, Math.floor(index / 40) * 5 + 5], 2),
  );
  const corners = [
    [0, 0],
    [210, 0],
    [210, 1000],
    [0, 1000],
  ] as const;
  return [
    {
      kind: faceKind.plane,
      surface: flat,
      flags: 0,
      box: [0, 210, 0, 1000],
      loops: [polygon(corners), ...(isReversed ? holes.toReversed() : holes)],
    },
  ];
};
/** One tube with round windows at one height. */
const drum = (count: number, isReversed = false): FaceSpec[] => {
  const windows = Array.from({ length: count }, (_, index) => {
    const u = around(index, count) + 1e-3;
    const w = 2e-3;
    return polygon([
      [u, 4],
      [u + w, 4],
      [u + w, 6],
      [u, 6],
    ]);
  });
  const rim = polygon([
    [0, 0],
    [2 * Math.PI, 0],
    [2 * Math.PI, 10],
    [0, 10],
  ]);
  return [
    {
      kind: faceKind.cylinder,
      surface: [...flat, 300],
      flags: 0,
      box: [0, 2 * Math.PI, 0, 10],
      loops: [rim, ...(isReversed ? windows.toReversed() : windows)],
    },
  ];
};
/** Tubes about one axis, one in another. */
const tubes = (count: number): FaceSpec[] =>
  Array.from({ length: count }, (_, index) => ({
    kind: faceKind.cylinder,
    surface: [...flat, 1 + index / 10],
    flags: faceFlag.untrimmed,
    box: [0, 2 * Math.PI, 0, 10],
    loops: [],
  }));
/** Bilinear patches that start at one point. */
const petals = (count: number): FaceSpec[] =>
  Array.from({ length: count }, (_, index) => {
    const at = (corner: number, radius: number): Point => [
      radius * Math.cos(around(corner, count)),
      radius * Math.sin(around(corner, count)),
      radius / 10,
    ];
    const surface = new Uint32Array(
      Float32Array.from([
        ...flat,
        1,
        1,
        0,
        1,
        0,
        1,
        0,
        1,
        ...[[0, 0, 0] as const, at(index, 40), at(index + 0.8, 40), at(index + 0.4, 70)].flatMap((pole) => [
          ...pole,
          1,
        ]),
      ]).buffer,
    );
    surface.set([1, 1, 0, 1], 12);
    return { kind: faceKind.bezierSet, surface, flags: faceFlag.untrimmed, box: [0, 1, 0, 1], loops: [] };
  });

describe('matchFaces', () => {
  it.each<[string, (count: number) => [FaceSpec[], FaceSpec[]]]>([
    ['many sides meet at one point', (count) => [pyramid(count), pyramid(count).toReversed()]],
    ['one face has many holes', (count) => [plate(count), plate(count, true)]],
    ['one tube has many windows', (count) => [drum(count), drum(count, true)]],
    ['many tubes share an axis', (count) => [tubes(count), tubes(count).toReversed()]],
    ['many patches start at one point', (count) => [petals(count), petals(count).toReversed()]],
  ])('should take work that grows with the faces where %s', (_, listed) => {
    const [few, many] = [400, 1600].map((count) => {
      const [table, arrived] = listed(count).map((faces) => tableOf(faces)) as [FaceTable, FaceTable];
      let numbers = 0;
      const { abs } = Math;
      const counting = {
        abs: (x: number): number => {
          numbers += 1;
          return abs(x);
        },
      };
      vi.stubGlobal('Math', Object.setPrototypeOf(counting, Math));
      try {
        const found = compareOutputs({ table, outputs: [], values: [] }, arrived, options);
        expect(found).toMatchObject({ differing: [], unattributed: false, relisted: true });
        return numbers;
      } finally {
        vi.unstubAllGlobals();
      }
    }) as [number, number];
    // Four times the faces: 16 times the work, were every pair compared.
    expect(many).toBeLessThan(6 * few);
  });

  it('should still find one side, hole or tube that is another', () => {
    const sides = pyramid(100).toReversed();
    sides[40] = triangle([0, 0, 80.001], [50, 0, 0], [49, 3, 0]);
    expect(compare(pyramid(100), sides).unattributed).toBe(true);
    const [{ loops, ...face }] = plate(100, true) as [FaceSpec];
    const withHole = (hole: CurveSpec[]): FaceSpec[] => [{ ...face, loops: loops.with(50, hole) }];
    expect(compare(plate(100), withHole([...loops[50]!])).unattributed).toBe(false);
    const { centre } = loops[50]![0] as Extract<CurveSpec, { type: 'arc' }>;
    expect(compare(plate(100), withHole(circle(centre, 2.001))).unattributed).toBe(true);
    expect(compare(plate(100), withHole(circle([centre[0], centre[1] + 0.001], 2))).unattributed).toBe(true);
    // One hole there twice, and another not at all.
    expect(compare(plate(100), withHole([...loops[51]!])).unattributed).toBe(true);
    const others = tubes(100).toReversed();
    others[40] = others[41]!;
    expect(compare(tubes(100), others).unattributed).toBe(true);
  });

  /** A blind hole: its wall, its floor and the plane it opens in, cut open at an angle. */
  const hole = (seam: number, floor = 3): FaceSpec[] => {
    const [c, s] = [Math.cos(seam), Math.sin(seam)];
    const disc = (z: number, loops: CurveSpec[][]): FaceSpec => ({
      kind: faceKind.plane,
      surface: [0, 0, z, 1, 0, 0, 0, 1, 0, 0, 0, 1],
      flags: 0,
      box: loops.length > 1 ? [-9, 9, -9, 9] : [-2, 2, -2, 2],
      loops,
    });
    const rim = polygon([
      [-9, -9],
      [9, -9],
      [9, 9],
      [-9, 9],
    ]);
    const wall = polygon([
      [0, floor],
      [2 * Math.PI, floor],
      [2 * Math.PI, 10],
      [0, 10],
    ]);
    return [
      disc(10, [rim, circle([0, 0], 2, seam)]),
      {
        kind: faceKind.cylinder,
        surface: [0, 0, 0, c, s, 0, -s, c, 0, 0, 0, 1, 2],
        flags: 0,
        box: [0, 2 * Math.PI, floor, 10],
        loops: [wall],
      },
      disc(floor, [circle([0, 0], 2, seam)]),
    ];
  };

  it('should agree where the kernel cut a hole open elsewhere and listed it as before', () => {
    const [before, after] = [tableOf(hole(0)), tableOf(hole(Math.PI))];
    expect(after.header.structure).toBe(before.header.structure);
    expect(compare(hole(0), hole(Math.PI))).toMatchObject({ differing: [], unattributed: false, relisted: true });
    expect(compare(hole(0), hole(Math.PI, 3.001)).unattributed).toBe(true);
  });

  it('should say whether a face that differs has trims the writer came near to, and no other', () => {
    const marked = (faces: FaceSpec[], at: number): FaceSpec[] =>
      faces.with(at, { ...faces[at]!, flags: faceFlag.approximatedTrims });
    // The plane it opens in agrees; its wall and its floor do not.
    expect(compare(hole(0), hole(0, 3.001))).toMatchObject({ unattributed: true, approximatedTrims: false });
    expect(compare(marked(hole(0), 0), marked(hole(0, 3.001), 0)).approximatedTrims).toBe(false);
    expect(compare(marked(hole(0), 2), marked(hole(0, 3.001), 2)).approximatedTrims).toBe(true);
    expect(compare(hole(0), marked(hole(0, 3.001).slice(0, 2), 1)).approximatedTrims).toBe(true);
    expect(compare(marked(hole(0), 2), marked(hole(0), 2))).toMatchObject({
      unattributed: false,
      approximatedTrims: false,
    });
  });

  it('should agree where the writer came near to the trims of the same faces in one table alone', () => {
    const flagged = (flags: number) => hole(0).with(2, { ...hole(0)[2]!, flags });
    for (const [some, others] of [
      [hole(0), flagged(faceFlag.approximatedTrims)],
      [flagged(faceFlag.approximatedTrims), hole(0)],
    ] as const) {
      expect(compare(some, others)).toMatchObject({ differing: [], unattributed: false, approximatedTrims: false });
    }
    expect(compare(hole(0), flagged(faceFlag.approximatedTrims + faceFlag.reversed)).unattributed).toBe(true);
  });

  describe('with a surface written another way', () => {
    type Word = readonly [number, number];
    /** A frame that leans, and its words: the origin, `x`, `y` and `z`. */
    const [origin, x, y, z] = [
      [3, -4, 5],
      [2 / 3, 1 / 3, 2 / 3],
      [-2 / 3, 2 / 3, 1 / 3],
      [-1 / 3, -2 / 3, 2 / 3],
    ] as const satisfies readonly Point[];
    const times = (p: Point, by: number): Point => [p[0] * by, p[1] * by, p[2] * by];
    const plus = (p: Point, q: Point): Point => [p[0] + q[0], p[1] + q[1], p[2] + q[2]];
    /** A face with four corners, none of them like another, and through `to` where its other writing has them. */
    const faceOf = (
      kind: number,
      surface: readonly number[],
      how: Readonly<{ to?: (at: Word) => Word; flags?: number }> = {},
    ): FaceSpec[] => {
      const corners = (
        [
          [0.3, 0.2],
          [1.5, 0.2],
          [1.5, 1.1],
          [0.7, 1.1],
          [0.7, 0.6],
          [0.3, 0.6],
        ] as const
      ).map((at) => (how.to ?? ((same: Word) => same))(at));
      const [us, vs] = [corners.map(([u]) => u), corners.map(([, v]) => v)];
      return [
        {
          kind,
          surface,
          flags: how.flags ?? 0,
          box: [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)],
          loops: [polygon(corners)],
        },
      ];
    };
    const frame = [...origin, ...x, ...y, ...z];
    /** The frame looked at from behind: half a turn about its `x`, then `turn` about its own axis. */
    const behind = (turn = 0, slide = 0): number[] => {
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      const back = times(y, -1);
      return [
        ...plus(origin, times(z, slide)),
        ...plus(times(x, c), times(back, s)),
        ...plus(times(x, -s), times(back, c)),
        ...times(z, -1),
      ];
    };
    const same = { differing: [], unattributed: false, relisted: true };
    const over = ([u, v]: Word): Word => [-u - 0.4, -v];
    const lean = 0.4;
    const kinds: ReadonlyArray<[string, number, readonly number[], readonly number[]]> = [
      ['a cylinder', faceKind.cylinder, [7], [7]],
      ['a cone', faceKind.cone, [7, lean], [7, -lean]],
      ['a sphere', faceKind.sphere, [7], [7]],
      ['a torus', faceKind.torus, [7, 2], [7, 2]],
    ];

    it('should agree on a plane that is looked at from behind and reversed, and only with both', () => {
      const own = faceOf(faceKind.plane, frame);
      const to = ([u, v]: Word): Word => [u, -v];
      const { reversed } = faceFlag;
      expect(compare(own, faceOf(faceKind.plane, behind(), { to, flags: reversed }))).toMatchObject(same);
      expect(
        compare(faceOf(faceKind.plane, frame, { flags: reversed }), faceOf(faceKind.plane, behind(), { to })),
      ).toMatchObject(same);
      // The same place, and its other side.
      expect(compare(own, faceOf(faceKind.plane, behind(), { to })).unattributed).toBe(true);
      expect(compare(own, faceOf(faceKind.plane, frame, { flags: reversed })).unattributed).toBe(true);
      // The other side of the axis, and another plane.
      expect(compare(own, faceOf(faceKind.plane, behind(), { flags: reversed })).unattributed).toBe(true);
      expect(compare(own, faceOf(faceKind.plane, behind(0, 0.001), { to, flags: reversed })).unattributed).toBe(true);
    });

    it('should read arcs, bent trims and what is offset from behind too', () => {
      const { reversed } = faceFlag;
      const plane = (sense: number, slip = 0): FaceSpec[] => {
        const [face] = faceOf(faceKind.plane, sense === 1 ? frame : behind(), {
          to: ([u, v]) => [u, sense * v],
          flags: sense === 1 ? 0 : reversed,
        }) as [FaceSpec];
        const [from, sweep] = [0.2, 2];
        const end = (angle: number): Word => [1.1 + 0.15 * Math.cos(angle), sense * (0.4 + 0.15 * Math.sin(angle))];
        const bow: CurveSpec[] = [
          { type: 'arc', centre: [1.1, sense * 0.4], radius: 0.15, start: sense * from, sweep: sense * sweep },
          { type: 'bezier', poles: [end(from + sweep), [1 + slip, sense * 0.3], end(from)] },
        ];
        return [{ ...face, loops: [...face.loops, bow] }];
      };
      expect(compare(plane(1), plane(-1))).toMatchObject(same);
      expect(compare(plane(1), plane(-1, 0.001)).unattributed).toBe(true);
      const offset = ([base]: FaceSpec[], by: number): FaceSpec[] => {
        const surface = new Uint32Array(Float32Array.from([...base!.surface.slice(0, 12), 0, by, 0, 0]).buffer);
        return [base!, { ...base!, kind: faceKind.offsetOf, surface }];
      };
      expect(compare(offset(plane(1), 2), offset(plane(-1), -2))).toMatchObject(same);
      expect(compare(offset(plane(1), 2), offset(plane(-1), 2)).unattributed).toBe(true);
    });

    it.each(kinds)(
      'should agree on %s whose axis points the other way, and on no other',
      (...[, kind, size, turned]) => {
        const own = faceOf(kind, [...frame, ...size]);
        const other = [...behind(0.4), ...turned];
        expect(compare(own, faceOf(kind, other, { to: over }))).toMatchObject(same);
        expect(compare(own, faceOf(kind, other, { to: over, flags: faceFlag.reversed })).unattributed).toBe(true);
        expect(compare(own, faceOf(kind, other, { to: ([u, v]) => [-u - 0.4, v] })).unattributed).toBe(true);
        expect(compare(own, faceOf(kind, other, { to: ([u, v]) => [u, -v] })).unattributed).toBe(true);
        expect(
          compare(own, faceOf(kind, [...behind(0.4), turned[0]! + 0.001, ...turned.slice(1)], { to: over }))
            .unattributed,
        ).toBe(true);
      },
    );

    it('should tell a cone from the one that opens the other way', () => {
      const own = faceOf(faceKind.cone, [...frame, 7, lean]);
      expect(compare(own, faceOf(faceKind.cone, [...behind(0.4), 7, lean], { to: over })).unattributed).toBe(true);
      expect(compare(own, faceOf(faceKind.cone, [...frame, 7, -lean])).unattributed).toBe(true);
    });

    it.each([1, -1])('should agree on a cone counted from elsewhere on its axis (%d)', (sense) => {
      const own = faceOf(faceKind.cone, [...frame, 7, lean]);
      const slide = 3;
      const radius = 7 + slide * Math.tan(lean);
      const at = sense === 1 ? [...plus(origin, times(z, slide)), ...x, ...y, ...z] : behind(0.4, slide);
      const to = ([u, v]: Word): Word => {
        const [round, rise] = [sense === 1 ? u : -u - 0.4, sense * (v - slide / Math.cos(lean))];
        return [round, rise];
      };
      expect(compare(own, faceOf(faceKind.cone, [...at, radius, sense * lean], { to }))).toMatchObject(same);
      // Beside it, and on it but elsewhere.
      expect(compare(own, faceOf(faceKind.cone, [...at, radius + 0.001, sense * lean], { to })).unattributed).toBe(
        true,
      );
      expect(
        compare(own, faceOf(faceKind.cone, [...at, 7, sense * lean], { to: ([u, v]) => to([u, v]) })).unattributed,
      ).toBe(true);
      expect(
        compare(own, faceOf(faceKind.cone, [...at, radius, sense * lean], { to: ([u, v]) => to([u, v + 0.001]) }))
          .unattributed,
      ).toBe(true);
    });
  });
});
