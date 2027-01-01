// @vitest-environment node
/**
 * Differential test of the check of a drawn step against the Lean model `specs/lean/drawn/DrawnTable.lean`.
 *
 * The corpus is regenerated from its seed and byte-compared with the committed `specs/lean/drawn/corpus/<corpus>.trace`;
 * `createDrawnCheck` then reads each case as a table of 32-bit words, and what it finds must equal the Lean goldens
 * `<corpus>.expected`. `brep-table-core:formal:lean` regenerates the goldens with the oracle and fails on stale ones, so
 * this test needs no Lean. `FORMAL_UPDATE=1` rewrites the traces; the oracle's header is the line-format reference.
 *
 * Every number of the corpus is a whole number of 520ths, directions included, so the model has the exact values of
 * what the table rounds to 32 bits. Angles are not in the model: the last test holds the ends and the box that an arc's
 * angles give against the validator's.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { faceFlag, faceKind, none } from '#constants.js';
import { createDrawnCheck } from '#drawn-check.js';
import { curveBox } from '#records.js';
import { encode, partOf, sectionsOf, tableInput } from '#synthetic.test-support.js';
import type { CurveSpec, EdgeSpec, FaceSpec } from '#synthetic.test-support.js';
import { partWordsOf } from '#table.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';

const corpusDirectory = fileURLToPath(new URL('../specs/lean/drawn/corpus/', import.meta.url));
const updating = process.env['FORMAL_UPDATE'] === '1';

// ponytail: mulberry32; a new generator rewrites the corpus.
/* eslint-disable no-bitwise -- mulberry32 is bit mixing */
const randomOf = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};
/* eslint-enable no-bitwise -- end of mulberry32 */

/** The unit of every length: lengths are eighths, directions 65ths. */
const unit = 520;
const eighth = 65;

type Point = readonly [number, number];
type Trim =
  | Readonly<{ kind: 'line'; from: Point; to: Point }>
  /** From direction `from` counter-clockwise to `to`, in 65ths; written the other way round when `isTurned`. */
  | Readonly<{ kind: 'arc'; centre: Point; eighths: number; from: Point; to: Point; isTurned: boolean }>;
type Face = Readonly<{
  box: readonly [number, number, number, number];
  origin: readonly [number, number, number];
  x: Point;
  isFlipped: boolean;
  loops: ReadonlyArray<readonly Trim[]>;
  /** The loops flagged as the outer one. */
  outers: readonly number[];
}>;
type Case = Readonly<{
  faces: readonly [Face, Face];
  /** By face, its flag `reversed`. */
  reversed: readonly [boolean, boolean];
  /** Whether an edge joins the two. */
  isJoined: boolean;
  /** Where the base has the second face, in the same plane. */
  was: Face['origin'];
}>;

const quadrant: readonly Point[] = [
  [65, 0],
  [63, 16],
  [60, 25],
  [56, 33],
  [52, 39],
  [39, 52],
  [33, 56],
  [25, 60],
  [16, 63],
];
/** Unit vectors in 65ths, counter-clockwise. */
const directions: readonly Point[] = [
  ...quadrant,
  ...quadrant.map(([u, v]): Point => [-v, u]),
  ...quadrant.map(([u, v]): Point => [-u, -v]),
  ...quadrant.map(([u, v]): Point => [v, -u]),
];

const at = ([u, v]: Point, eighths: number, [x, y]: Point): Point => [u + eighths * x, v + eighths * y];
const closed = (corners: readonly Point[]): Trim[] =>
  corners.map((from, index) => ({ kind: 'line', from, to: corners[(index + 1) % corners.length]! }));

const moved = (loop: readonly Trim[], by: number): readonly Trim[] => {
  const on = ([u, v]: Point): Point => [u + by, v];
  return loop.map((trim) =>
    trim.kind === 'line' ? { ...trim, from: on(trim.from), to: on(trim.to) } : { ...trim, centre: on(trim.centre) },
  );
};

const generate = (seed: number, count: number): Case[] => {
  const random = randomOf(seed);
  const below = (n: number): number => Math.floor(random() * n);
  const between = (low: number, high: number): number => low + below(high - low + 1);
  const point = (reach: number): Point => [eighth * between(-reach, reach), eighth * between(-reach, reach)];

  /** A closed loop no farther than `eighths` from a point, along either axis. */
  const loop = (centre: Point, eighths: number, kind = below(7)): Trim[] => {
    const first = below(directions.length);
    const arc = (from: number, to: number): Extract<Trim, { kind: 'arc' }> => ({
      kind: 'arc',
      centre,
      eighths,
      from: directions[from % directions.length]!,
      to: directions[to % directions.length]!,
      isTurned: random() < 0.5,
    });
    const step = between(4, 32);
    switch (kind) {
      case 0: {
        const [w, h] = [eighth * between(1, eighths), eighth * between(1, eighths)];
        const [u, v] = centre;
        return closed([
          [u - w, v - h],
          [u + w, v - h],
          [u + w, v + h],
          [u - w, v + h],
        ]);
      }
      case 1: {
        return [arc(first, first)];
      }
      case 2: {
        return [arc(first, first + step), arc(first + step, first)];
      }
      case 3: {
        const [from, to] = [first, first + step].map((index) =>
          at(centre, eighths, directions[index % directions.length]!),
        ) as [Point, Point];
        return [{ kind: 'line', from: to, to: from }, arc(first, first + step)];
      }
      case 4: {
        // A lens of two circles, or the crescent that is left: only an arc that bends inward lets two loops of arcs cross
        // on one side of their circles' centres alone.
        const to = first + between(4, 17);
        const [p, q] = [first, to].map((index) => at(centre, eighths, directions[index % directions.length]!)) as [
          Point,
          Point,
        ];
        return [
          random() < 0.3 ? arc(first, to) : arc(to, first),
          { ...arc(first + 18, to + 18), centre: [p[0] + q[0] - centre[0], p[1] + q[1] - centre[1]] },
        ];
      }
      case 5: {
        // A slot with round ends.
        const [u, v] = centre;
        const radius = Math.max(1, Math.floor(eighths / 2));
        const half = eighth * (eighths - radius);
        const height = eighth * radius;
        const cap = (middle: number, from: Point, to: Point): Trim => ({
          kind: 'arc',
          centre: [middle, v],
          eighths: radius,
          from,
          to,
          isTurned: random() < 0.5,
        });
        const [top, bottom]: [Point, Point] = [
          [0, 65],
          [0, -65],
        ];
        return [
          { kind: 'line', from: [u - half, v - height], to: [u + half, v - height] },
          cap(u + half, bottom, top),
          { kind: 'line', from: [u + half, v + height], to: [u - half, v + height] },
          cap(u - half, top, bottom),
        ];
      }
      default: {
        return closed(
          Array.from({ length: 6 }, (_, index) =>
            at(centre, between(Math.ceil(eighths / 3), eighths), directions[(first + 6 * index) % directions.length]!),
          ),
        );
      }
    }
  };

  const face = (): Face => {
    const centre = point(3);
    const size = between(16, 40);
    // A box too small, now and then.
    const reach = eighth * (random() < 0.15 ? size - between(1, 4) : size);
    const holes = Array.from({ length: below(4) }, (_, index) => {
      const [u, v] = point(random() < 0.8 ? Math.ceil(size / 2) : size + 8);
      // Off the grid of the outlines, and of each other: a point on a loop is neither in nor out of it.
      return loop([centre[0] + u + 7 + 12 * index, centre[1] + v + 11 + 9 * index], between(2, 8));
    });
    if (random() < 0.15) {
      // Two holes of one shape, one over the other along their level edges, or in its place.
      const first = loop([centre[0] + 3, centre[1] + 5], 6, random() < 0.5 ? 0 : 5);
      holes.push(first, [...moved(first, random() < 0.3 ? 0 : between(1, 80))]);
    }
    // The outline is not always the first loop.
    const place = random() < 0.5 ? 0 : below(holes.length + 1);
    const loops = [...holes.slice(0, place), loop(centre, size), ...holes.slice(place)];
    const flags = random();
    const other = below(loops.length);
    return {
      box: [centre[0] - reach, centre[0] + reach, centre[1] - reach, centre[1] + reach],
      origin: [0, 0, 0],
      x: [65, 0],
      isFlipped: false,
      loops,
      outers: flags < 0.7 ? [place] : flags < 0.8 ? [] : flags < 0.9 ? [other] : [place, other],
    };
  };

  // Of its own seed: the faces are the same with it and without it.
  const sides = randomOf(seed + 1);
  const moves = randomOf(seed + 2);
  return Array.from({ length: count }, (): Case => {
    const [u, v] = point(48);
    const faces: Case['faces'] = [
      face(),
      {
        ...face(),
        origin: [u, v, random() < 0.1 ? eighth : 0],
        x: directions[below(directions.length)]!,
        isFlipped: random() < 0.5,
      },
    ];
    // A third stay, a third come from near the first face's place, and a third from where the two are apart.
    const way = Math.floor(moves() * 3);
    const before = (now: number): number =>
      way === 0 ? now : eighth * (way === 1 ? Math.floor(moves() * 17) - 8 : 200);
    return {
      faces,
      reversed: [sides() < 0.5, sides() < 0.5],
      isJoined: sides() < 0.3,
      was: [before(u), before(v), faces[1].origin[2]],
    };
  });
};

const endsOf = (trim: Trim): readonly [Point, Point] =>
  trim.kind === 'line'
    ? [trim.from, trim.to]
    : [at(trim.centre, trim.eighths, trim.from), at(trim.centre, trim.eighths, trim.to)];
const spanOf = (from: Point, to: Point): string => {
  const side = from[0] * to[1] - from[1] * to[0];
  return from[0] === to[0] && from[1] === to[1] ? 'whole' : side >= 0 ? 'minor' : 'major';
};
const frameOf = ({ x: [c, s], isFlipped }: Face): readonly number[] => [
  c,
  s,
  0,
  ...(isFlipped ? [s, -c, 0] : [-s, c, 0]),
];

const text = (values: readonly number[], denominator = unit): string =>
  values.map((value) => `${String(value)}/${String(denominator)}`).join(' ');

const traceLines = (name: string, { faces, reversed, isJoined, was }: Case): string[] => [
  `T ${name}`,
  ...(isJoined ? ['J'] : []),
  ...faces.flatMap((face, side) => [
    `F ${text(face.box)}`,
    `P ${text(face.origin)} ${text(frameOf(face), eighth)}`,
    ...(side === 1 ? [`W ${text(was)}`] : []),
    ...(reversed[side] ? ['R'] : []),
    ...face.loops.flatMap((loop, index) => [
      `O ${face.outers.includes(index) ? '1' : '0'}`,
      ...loop.map((trim) =>
        trim.kind === 'line'
          ? `L ${text(endsOf(trim).flat())}`
          : `A ${text([...trim.centre, trim.eighths * eighth, ...endsOf(trim).flat()])} ${spanOf(trim.from, trim.to)}`,
      ),
    ]),
  ]),
  'FACES',
  'BOTH',
];

const curveOf = (trim: Trim): CurveSpec => {
  const lengths = ([u, v]: Point): Point => [u / unit, v / unit];
  if (trim.kind === 'line') {
    return { type: 'line', from: lengths(trim.from), to: lengths(trim.to) };
  }
  const [start, end] = [trim.from, trim.to].map(([u, v]) => Math.atan2(v, u)) as [number, number];
  const sweep = end > start ? end - start : end - start + 2 * Math.PI;
  return {
    type: 'arc',
    centre: lengths(trim.centre),
    radius: trim.eighths / 8,
    ...(trim.isTurned ? { start: end, sweep: -sweep } : { start, sweep }),
  };
};

const tableOf = ({ faces, reversed, isJoined }: Case): FaceTable => {
  const specs = faces.map((face, side): FaceSpec => {
    const [box, frame] = [face.box.map((value) => value / unit), frameOf(face).map((value) => value / eighth)];
    return {
      kind: faceKind.plane,
      surface: [...face.origin.map((value) => value / unit), ...frame, 0, 0, face.isFlipped ? -1 : 1],
      flags: reversed[side] ? faceFlag.reversed : 0,
      box: box as [number, number, number, number],
      loops: face.loops.map((loop) => loop.map((trim) => curveOf(trim))),
      outers: face.outers,
    };
  });
  const sides: ReadonlyArray<EdgeSpec['faces']> = isJoined
    ? [[0, 1]]
    : [
        [0, none],
        [1, none],
      ];
  const edges = sides.map(
    (pair): EdgeSpec => ({
      faces: pair,
      points: [
        [0, 0, 0],
        [1, 0, 0],
      ],
    }),
  );
  // Trusted: most of these faces are not ones that a table may hold.
  const read = readFaceTable(encode(tableInput([partOf('faces', sectionsOf(specs, edges))])), { trusted: true });
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  return read.value;
};

type ArcSpec = Extract<CurveSpec, { type: 'arc' }>;

/** A plane face with a box and one loop: an arc, and the line back from its end. */
const tableOfArc = (arc: ArcSpec, box: readonly [number, number, number, number]): FaceTable => {
  const [from, to] = [arc.start + arc.sweep, arc.start].map(
    (angle): Point => [arc.centre[0] + arc.radius * Math.cos(angle), arc.centre[1] + arc.radius * Math.sin(angle)],
  ) as [Point, Point];
  const spec: FaceSpec = {
    kind: faceKind.plane,
    surface: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
    flags: 0,
    box,
    loops: [[arc, { type: 'line', from, to }]],
  };
  const read = readFaceTable(encode(tableInput([partOf('arc', sectionsOf([spec], []))])), { trusted: true });
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  return read.value;
};

const typescriptLines = (name: string, entry: Case): string[] => {
  const [first, second] = entry.faces;
  const { base, findingOf } = createDrawnCheck(tableOf({ ...entry, faces: [first, { ...second, origin: entry.was }] }));
  const drawn = tableOf(entry);
  const has = (test: string, face: number): string =>
    base.some((finding) => finding.test === test && finding.face === face) ? '1' : '0';
  return [
    `T ${name}`,
    ...[0, 1].map((face) => `F ${has('outside', face)} ${has('crossing', face)} ${has('hole', face)}`),
    // A step stops at its first finding, so each face is written alone. What is wrong in one face is known from the base,
    // but for a trim outside its box.
    `S ${base.some(({ test }) => test === 'overlap') ? '1' : '0'} ${[0, 1].every((face) => findingOf(drawn, [[0, face]])) ? '1' : '0'}`,
  ];
};

const corpora = [{ name: 'base', seed: 20_261_231, count: 400 }] as const;

describe('DrawnTable differential (Lean goldens)', () => {
  for (const corpus of corpora) {
    const cases = generate(corpus.seed, corpus.count);
    const traceFile = `${corpusDirectory}${corpus.name}.trace`;

    it(`should regenerate the committed ${corpus.name} corpus from seed ${corpus.seed}`, () => {
      const lines = `${cases.flatMap((entry, index) => traceLines(`c${index}`, entry)).join('\n')}\n`;
      if (updating) {
        writeFileSync(traceFile, lines);
      }

      expect(lines).toBe(readFileSync(traceFile, 'utf8'));
    });

    it.skipIf(updating)(`should match the Lean goldens on the ${corpus.name} corpus`, () => {
      const lean = readFileSync(`${corpusDirectory}${corpus.name}.expected`, 'utf8').split('\n').filter(Boolean);
      const typescript = cases.flatMap((entry, index) => typescriptLines(`c${index}`, entry));
      const first = typescript.findIndex((line, index) => line !== lean[index]);

      expect(first === -1 ? undefined : { line: first + 1, typescript: typescript[first], lean: lean[first] }).toBe(
        undefined,
      );
      expect(typescript).toHaveLength(lean.length);
      // Each answer is there in numbers, so no test passes for want of a case.
      for (const line of ['F 0 0 0', 'F 1 0 0', 'F 0 1 0', 'F 0 0 1', 'S 0 0', 'S 0 1', 'S 1 0', 'S 1 1']) {
        expect(lean.filter((other) => other === line).length, line).toBeGreaterThan(9);
      }
    });
  }

  it('should read the ends and the extent of an arc from its angles as the validator does', () => {
    const random = randomOf(1);
    for (let index = 0; index < 100; index += 1) {
      const sweep = (random() < 0.5 ? -1 : 1) * (0.1 + random() * 6);
      const arc: ArcSpec = { type: 'arc', centre: [1, 2], radius: 3, start: random() * 20 - 10, sweep };
      const isOutside = (box: readonly [number, number, number, number]) =>
        createDrawnCheck(tableOfArc(arc, box)).base.some(({ test }) => test === 'outside');
      const extent = curveBox(partWordsOf(tableOfArc(arc, [-9, 9, -9, 9]), 0), 0);
      expect(isOutside(extent)).toBe(false);
      for (const side of extent.keys()) {
        // The slack is a ten-thousandth of the box: at most 6e-4.
        const less = extent.map((value, other) => (other === side ? value + (side % 2 === 0 ? 2e-3 : -2e-3) : value));
        expect(isOutside(less as [number, number, number, number]), `${index}, side ${side}`).toBe(true);
      }
    }
  });
});
