import { describe, expect, it } from 'vitest';

import { faceFlag, faceKind } from '#constants.js';
import { posedTransform } from '#corpus.test-support.js';
import { identityTransform } from '#input.js';
import { crossSurface, intersectRay } from '#intersect.js';
import type { RayHit } from '#intersect.js';
import {
  booleansInput,
  cubeFaces,
  cubePart,
  encode,
  partOf,
  sectionsOf,
  spherePart,
  squareLoop,
  tableInput,
} from '#synthetic.test-support.js';
import type { CurveSpec } from '#synthetic.test-support.js';
import { evaluateSurface, readSurface } from '#surface.js';
import type { Vector3 } from '#surface.js';
import { partWordsOf } from '#table.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';
import type { FaceTableInput } from '#input.js';

const tableOf = (input: FaceTableInput): FaceTable => {
  const read = readFaceTable(encode(input), { strict: true });
  if (!read.ok) {
    throw new Error(read.issues.map((issue) => issue.message).join('; '));
  }
  return read.value;
};

const down = [0, 0, -1] as const;

/**
 * A Bézier set in one row of patches along `u`, each over `[i, i + 1] × [0, 1]`.
 *
 * @param degrees - The patch degrees.
 * @param patches - Each patch's homogeneous poles `(x·w, y·w, z·w, w)`, `u` fastest.
 * @param loops - The trim loops; none for an untrimmed face.
 * @returns The table.
 */
const patchTable = (
  degrees: readonly [number, number],
  patches: readonly number[][],
  loops: CurveSpec[][] = [],
): FaceTable => {
  const count = patches.length;
  const surface = Float32Array.from([
    ...Array.from({ length: 16 }, () => 0),
    ...patches.flatMap((poles, index) => [index, index + 1, 0, 1, ...poles]),
  ]);
  surface.set([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const words = new Uint32Array(surface.buffer);
  words.set([...degrees, 1, count], 12);
  const face = {
    kind: faceKind.bezierSet,
    surface: words,
    flags: loops.length === 0 ? faceFlag.untrimmed : 0,
    box: [0, count, 0, 1] as const,
    loops,
  };
  return tableOf(tableInput([partOf('patches', sectionsOf([face], undefined), { closed: false })]));
};

/** One patch from its poles in space, all of weight 1. */
const polynomialPatch = (
  degrees: readonly [number, number],
  poles: readonly number[][],
  loops?: CurveSpec[][],
): FaceTable => patchTable(degrees, [poles.flatMap((pole) => [...pole, 1])], loops);

/** The outline of a parameter box, as a trim loop. */
const boxLoop = ([u0, u1, v0, v1]: readonly [number, number, number, number]): CurveSpec[] => {
  const corners = [
    [u0, v0],
    [u1, v0],
    [u1, v1],
    [u0, v1],
  ] as const;
  return corners.map((from, index) => ({ type: 'line', from, to: corners[(index + 1) % 4]! }));
};

/**
 * One rational patch: the quarter of a flat ring between two radii, degree 2 around it and 1 across. Its points are
 * known in closed form: `z = 0`, and a radius between the two.
 */
const quarterRing = (inner: number, outer: number): FaceTable =>
  patchTable(
    [2, 1],
    [
      [inner, outer].flatMap((radius) =>
        [
          [radius, 0, 1],
          [radius, radius, Math.SQRT1_2],
          [0, radius, 1],
        ].flatMap(([x, y, w]) => [x! * w!, y! * w!, 0, w!]),
      ),
    ],
  );

/** A cylinder of radius 10 from `z = 0` to `10`, in four quarter turns from the `x` axis, trimmed to a box. */
const closedCylinder = (box: Parameters<typeof boxLoop>[0] = [0, 4, 0, 1]): FaceTable => {
  const corners = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
    [1, 0],
  ] as const;
  const quarters = [0, 2, 4, 6].map((first) =>
    [0, 10].flatMap((z) =>
      [1, Math.SQRT1_2, 1].flatMap((w, index) => {
        const [x, y] = corners[first + index]!;
        return [10 * x * w, 10 * y * w, z * w, w];
      }),
    ),
  );
  return patchTable([2, 1], quarters, [boxLoop(box)]);
};

/** `S(u, v) = ((u − v)(u − ¼), (u − v)(v − ¾), u + v − 6(u − v))`: its diagonal is a straight line along `z`. */
const patchHoldingAnAxis = (loops?: CurveSpec[][]): FaceTable =>
  polynomialPatch(
    [2, 2],
    [
      [0, 0, 0],
      [-0.125, -0.375, -2.5],
      [0.75, -0.75, -5],
      [0.125, 0.375, 3.5],
      [-0.25, 0.25, 1],
      [0.375, 0.125, -1.5],
      [0.25, -0.25, 7],
      [-0.375, -0.125, 4.5],
      [0, 0, 2],
    ],
    loops,
  );

describe('intersectRay', () => {
  it('hits the top face of the cube at its face parameters', () => {
    const hit = intersectRay(tableOf(tableInput()), [5, 3, 50], down);
    expect(hit).toMatchObject({ instance: 0, part: 0, face: 1 });
    expect(hit?.t).toBeCloseTo(40, 9);
    expect(hit?.u).toBeCloseTo(5, 9);
    expect(hit?.v).toBeCloseTo(3, 9);
  });

  it('reports a miss outside the trim and beyond tMax', () => {
    const table = tableOf(tableInput());
    expect(intersectRay(table, [15, 5, 50], down)).toBeUndefined();
    expect(intersectRay(table, [5, 5, 50], down, { tMax: 39 })).toBeUndefined();
  });

  it('passes through an inner loop to the face behind it', () => {
    const faces = cubeFaces();
    const hole: CurveSpec[] = squareLoop(2).map((curve) =>
      curve.type === 'line'
        ? {
            ...curve,
            from: [curve.from[0] + 4, curve.from[1] + 4],
            to: [curve.to[0] + 4, curve.to[1] + 4],
          }
        : curve,
    );
    faces[1] = {
      ...faces[1]!,
      loops: [
        squareLoop(10),
        hole
          .toReversed()
          .map((curve) => (curve.type === 'line' ? { ...curve, from: curve.to, to: curve.from } : curve)),
      ],
    };
    const table = tableOf(tableInput([cubePart(faces)]));
    const hit = intersectRay(table, [5, 5, 50], down);
    expect(hit).toMatchObject({ face: 0 });
    expect(hit?.t).toBeCloseTo(50, 9);
    expect(intersectRay(table, [3, 5, 50], down)).toMatchObject({ face: 1 });
  });

  it('maps a ray into a posed instance', () => {
    const table = tableOf(
      tableInput([cubePart()], {
        instances: [
          { part: 0, transform: identityTransform },
          { part: 0, transform: posedTransform },
        ],
      }),
    );
    const hit = intersectRay(table, [25, 3, 50], down);
    expect(hit).toMatchObject({ instance: 1, part: 0, face: 1 });
    expect(hit?.point[0]).toBeCloseTo(25, 5);
    expect(hit?.point[1]).toBeCloseTo(3, 5);
    expect(hit?.point[2]).toBeCloseTo(10, 5);
    // Part point (3, 5, 10): the instance turned x into y.
    expect(hit?.u).toBeCloseTo(3, 5);
    expect(hit?.v).toBeCloseTo(5, 5);
    const side = intersectRay(table, [25, -50, 5], [0, 1, 0]);
    expect(side).toMatchObject({ instance: 1, face: 4 });
    expect(side?.t).toBeCloseTo(50, 5);
  });

  it('hits an untrimmed sphere over its whole parameter box', () => {
    const table = tableOf(tableInput([spherePart()]));
    for (const direction of [down, [0, 0, 1], [1, 0, 0], [-0.6, 0.8, 0]] as const) {
      const origin = direction.map((value) => -value * 50) as [number, number, number];
      const hit = intersectRay(table, origin, direction);
      expect(hit?.t).toBeCloseTo(45, 6);
      expect(Math.hypot(...hit!.point)).toBeCloseTo(5, 6);
    }
  });

  it.each([
    ['along the normal', [0, 0, -1]],
    ['at a slant', [0.6, 0.3, -0.5]],
    ['4 degrees off the surface', [0.8, -0.6, -0.07]],
  ] as const)('hits a ribbon narrower than the sag of its own curve everywhere, %s', (_, direction) => {
    // 0.02 mm wide on a 7.5 mm radius: over a twelfth of the quarter turn the curve sags 0.016 mm from its chord, so a
    // search seeded from flat triangles of that size starts none on most of the ribbon.
    const table = quarterRing(7.5, 7.52);
    const missed: number[] = [];
    for (let step = 1; step < 200; step++) {
      const angle = (step / 200) * (Math.PI / 2);
      const target = [7.51 * Math.cos(angle), 7.51 * Math.sin(angle), 0] as const;
      const origin = target.map((value, axis) => value - 40 * direction[axis]!) as [number, number, number];
      const hit = intersectRay(table, origin, direction);
      if (hit === undefined || Math.hypot(...hit.point.map((value, axis) => value - target[axis]!)) > 1e-5) {
        missed.push(step);
      }
    }
    expect(missed).toEqual([]);
  });

  it('meets a ribbon at both edges and nowhere outside them', () => {
    const table = quarterRing(7.5, 7.52);
    for (const [radius, isHit] of [
      [7.4999, false],
      [7.5001, true],
      [7.5199, true],
      [7.5201, false],
    ] as const) {
      const hit = intersectRay(table, [radius * Math.cos(0.7), radius * Math.sin(0.7), 40], down);
      expect(hit !== undefined, `radius ${radius}`).toBe(isHit);
    }
  });

  it('returns no hit for a ray that lies in a Bézier patch, along a parameter line or not', () => {
    expect(intersectRay(quarterRing(5, 10), [-20, 5, 0], [1, 0.1, 0])).toBeUndefined();
    const flat = [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
    ];
    const square = polynomialPatch([1, 1], flat);
    expect(intersectRay(square, [-1, 0.5, 0], [1, 0, 0])).toBeUndefined();
    expect(intersectRay(square, [0.3, -1, 0], [0, 1, 0])).toBeUndefined();
    // The saddle z = x·y / 10 holds the straight line z = x / 2 at y = 5.
    const saddle = polynomialPatch(
      [1, 1],
      flat.map(([x, y]) => [x! * 10, y! * 10, x! * y! * 10]),
    );
    expect(intersectRay(saddle, [-5, 5, -2.5], [1, 0, 0.5])).toBeUndefined();
  });

  it('hits a closed Bézier face on its seam', () => {
    const table = closedCylinder();
    const missed: number[] = [];
    for (let step = 1; step < 100; step++) {
      const z = step / 10;
      // Past the seam, the ray would report the far side at t = 40.
      const hit = intersectRay(table, [30, 0, z], [-1, 0, 0]);
      if (hit === undefined || Math.abs(hit.t - 20) > 1e-5) {
        missed.push(z);
      }
    }
    expect(missed).toEqual([]);
  });

  it('finds both crossings of a ray just inside a silhouette', () => {
    // The parabolic cylinder z = −x² over x, y in [−1, 1]: a ray 1e-8 mm under its top crosses it at x = ±1e-4.
    const table = polynomialPatch(
      [2, 1],
      [-1, 1].flatMap((y) => [
        [-1, y, -1],
        [0, y, 1],
        [1, y, -1],
      ]),
    );
    for (const slope of [0.3, 0.45, 0.7]) {
      const direction = [1, slope, 0] as const;
      expect(intersectRay(table, [-10, -10 * slope, -1e-8], direction)?.t).toBeCloseTo(10 - 1e-4, 6);
      expect(intersectRay(table, [0, 0, -1e-8], direction)?.t).toBeCloseTo(1e-4, 6);
      expect(intersectRay(table, [2e-4, 2e-4 * slope, -1e-8], direction)).toBeUndefined();
    }
  });

  it('finds the nearer crossing on a patch that the ray sees almost edge on', () => {
    const poles = [
      [4.623211860656738, -1.0484230518341064, -9.376388549804688, 1.2519298791885376],
      [15.944920539855957, -2.202788829803467, 8.401801109313965, 1.3216354846954346],
      [-2.214218854904175, 24.221094131469727, -5.603835582733154, 1.8861541748046875],
      [6.505099296569824, 7.058340072631836, 4.568812847137451, 1.015558123588562],
    ];
    const hit = intersectRay(
      patchTable([1, 1], [poles.flat()]),
      [-1.152367213912909, -11.655882538703793, -26.141600768589388],
      [0.07487790916252664, 0.6558307852463428, 0.7511852500166745],
    );
    // The far crossing is at t = 30.
    expect(hit?.t).toBeCloseTo(28.558213, 5);
  });

  it('throws where a curve of the patch along the ray may hide the first hit, and only there', () => {
    const table = patchHoldingAnAxis();
    // The diagonal spans t = 3 to 5 from above, and a separate crossing lies in front of it at t = 1.
    const hit = intersectRay(table, [0, 0, 5], down);
    expect(hit?.t).toBeCloseTo(1, 9);
    expect(hit?.u).toBeCloseTo(0.25, 9);
    expect(hit?.v).toBeCloseTo(0.75, 9);
    // From below the diagonal comes first.
    const cast = (): unknown => intersectRay(table, [0, 0, -5], [0, 0, 1]);
    expect(cast).toThrow(RangeError);
    expect(cast).toThrow(/undecided.*instance 0, part 0, face 0/);
    expect(intersectRay(table, [0, 0, -5], [0, 0, 1], { tMax: 4 })).toBeUndefined();
    // A filter is told that this is no point, and can pass it by for its instance or its face alone.
    const isPast = ({ t, isUndecided }: RayHit): boolean => isUndecided ?? t > 8;
    expect(() => intersectRay(table, [0, 0, -5], [0, 0, 1], { accept: isPast })).toThrow(RangeError);
    expect(() => intersectRay(table, [0, 0, -5], [0, 0, 1], { accept: (hit) => !hit.isUndecided })).not.toThrow();
    // Trimmed to a box around the separate crossing, the face does not hold the diagonal.
    const trimmed = patchHoldingAnAxis([boxLoop([0.2, 0.3, 0.7, 0.8])]);
    expect(intersectRay(trimmed, [0, 0, -5], [0, 0, 1])?.t).toBeCloseTo(9, 9);
  });

  it('takes a direction too short to square', () => {
    const table = quarterRing(5, 10);
    expect(intersectRay(table, [6, 3, 1], [0, 0, -1e-170])?.t).toBeCloseTo(1e170, -165);
  });

  it('reports a point on the ray at any weight ratio', () => {
    // One pole of weight 1e8: elsewhere on the patch the largest weight says nothing about a length.
    const poles = [
      [0, 0, 0, 1],
      [10, 0, 3, 1],
      [0, 10, 5, 1],
      [10, 10, 0, 1e8],
    ].map(([x, y, z, w]) => [x! * w!, y! * w!, z! * w!, w!]);
    const table = patchTable([1, 1], [poles.flat()]);
    const surface = readSurface(partWordsOf(table, 0), 0)!;
    for (const [x, y] of [
      [2, 1],
      [4, 3],
      [7, 2],
    ] as const) {
      const hit = intersectRay(table, [x, y, 50], down)!;
      const point = evaluateSurface(surface, hit.u, hit.v)!;
      expect(Math.hypot(...point.map((value, axis) => value - hit.point[axis]!))).toBeLessThan(1e-8);
    }
  });

  it('skips hidden instances unless asked, and never draws operands on their own', () => {
    const hidden = tableOf(
      tableInput([cubePart()], {
        instances: [{ part: 0, transform: identityTransform, hidden: true }],
      }),
    );
    expect(intersectRay(hidden, [5, 5, 50], down)).toBeUndefined();
    expect(intersectRay(hidden, [5, 5, 50], down, { includeHidden: true })).toMatchObject({ instance: 0 });
    const booleans = tableOf(booleansInput());
    // The sphere operand (radius 5) sits at (10, 10, 10); only the result cube (instance 0) is drawn at rest.
    // (10, 10) itself is the cube's corner, a trim boundary, so the rays stay off it.
    expect(intersectRay(booleans, [5, 5, 50], down)).toMatchObject({
      instance: 0,
      face: 1,
    });
    expect(intersectRay(booleans, [12, 12, 50], down)).toBeUndefined();
    expect(intersectRay(booleans, [14, 10, 50], down)).toBeUndefined();
    expect(intersectRay(booleans, [12, 12, 50], down, { includeHidden: true })).toBeUndefined();
  });
});

describe('intersectRay with an accept filter', () => {
  it('passes any number of hits by and answers with the nearest one taken', () => {
    const count = 100;
    const table = tableOf(
      tableInput([cubePart()], {
        instances: Array.from({ length: count }, (_, index) => ({
          part: 0,
          transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -20 * index],
        })),
      }),
    );
    const last = intersectRay(table, [5, 5, 50], down, { accept: ({ instance }) => instance >= count - 2 });
    expect(last).toMatchObject({ instance: count - 2, face: 1 });
    expect(last?.t).toBeCloseTo(40 + 20 * (count - 2), 3);
    // The filter sees the point too, as a clip plane needs it: the far side of a cube whose near side is cut away.
    expect(intersectRay(table, [5, 5, 50], down, { accept: ({ point }) => point[2] < 5 })?.t).toBeCloseTo(50, 5);
    expect(intersectRay(table, [5, 5, 50], down, { accept: () => false })).toBeUndefined();
  });
});

describe('crossSurface', () => {
  it('gives every crossing with the surface, trimmed off or not', () => {
    // Half a turn of the cylinder is trimmed off, and with it the crossing at x = -10.
    const half = closedCylinder([0, 1, 0, 1]);
    const ray = [
      [30, 1, 5],
      [-1, 0, 0],
    ] as const;
    expect(intersectRay(half, ...ray)?.t).toBeCloseTo(30 - Math.sqrt(99), 5);
    const crossings = crossSurface(half, { part: 0, face: 0 }, ...ray);
    expect(crossings?.map(({ t }) => t).toSorted((a, b) => a - b)).toEqual([
      expect.closeTo(30 - Math.sqrt(99), 5),
      expect.closeTo(30 + Math.sqrt(99), 5),
    ]);
  });

  it('finds every crossing with a torus, however near each other', () => {
    // Radii 5 and 1, about z.
    const table = tableOf(
      tableInput([
        partOf(
          'torus',
          sectionsOf(
            [
              {
                kind: faceKind.torus,
                surface: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 5, 1],
                flags: faceFlag.untrimmed,
                box: [0, 2 * Math.PI, 0, 2 * Math.PI],
                loops: [],
              },
            ],
            [],
          ),
        ),
      ]),
    );
    const crossingsOf = (...ray: readonly [Vector3, Vector3]) =>
      crossSurface(table, { part: 0, face: 0 }, ...ray)
        ?.map(({ t }) => t)
        .toSorted((a, b) => a - b);
    expect(crossingsOf([0, 0, 0], [1, 0, 0])).toEqual([expect.closeTo(4, 9), expect.closeTo(6, 9)]);
    expect(crossingsOf([-10, 0, 0], [2, 0, 0])).toEqual([2, 3, 7, 8].map((t): unknown => expect.closeTo(t, 9)));
    // A billionth under the top of the tube it goes in and out twice, each time within a ten-thousandth.
    const apart = Math.sqrt(1 - (1 - 1e-9) ** 2);
    expect(crossingsOf([-10, 0, 1 - 1e-9], [1, 0, 0])).toEqual(
      [5 - apart, 5 + apart, 15 - apart, 15 + apart].map((t): unknown => expect.closeTo(t, 7)),
    );
    expect(crossingsOf([-10, 0, 1], [1, 0, 0])).toBeUndefined();
    expect(crossingsOf([-10, 0, 1.001], [1, 0, 0])).toEqual([]);
  });

  it('finds the same crossings for a direction of any length', () => {
    const cube = tableOf(tableInput([cubePart()]));
    for (const table of [cube, quarterRing(5, 10)]) {
      const [x, y] = table === cube ? [5, 5] : [5, 6];
      const place = { part: 0, face: table === cube ? 1 : 0 };
      const height = table === cube ? 11 : 1;
      const [crossing] = crossSurface(table, place, [x, y, height], [0, 0, -1e10])!;
      expect(crossing!.t * 1e10).toBeCloseTo(1, 9);
    }
  });

  it('has no answer for a ray along the surface', () => {
    expect(crossSurface(quarterRing(5, 10), { part: 0, face: 0 }, [-20, 5, 0], [1, 0.1, 0])).toBeUndefined();
    expect(crossSurface(quarterRing(5, 10), { part: 0, face: 0 }, [5, 6, 3], down)).toHaveLength(1);
    const cube = tableOf(tableInput([cubePart()]));
    expect(crossSurface(cube, { part: 0, face: 1 }, [5, 5, 10], [1, 0, 0])).toBeUndefined();
    expect(crossSurface(cube, { part: 0, face: 1 }, [5, 5, 11], [1, 0, 0])).toEqual([]);
  });
});
