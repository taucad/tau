// @vitest-environment node
/**
 * Differential test of what the `anchors` lane decides against the Lean model `specs/lean/Anchors.lean`.
 *
 * The corpus is regenerated from its seed and compared with the committed `specs/lean/corpus/base.trace`; the TypeScript
 * then answers every question, and its lines must equal the Lean goldens `base.expected`. `brep-table-core:formal:lean`
 * regenerates the goldens and fails on stale ones, so this test needs no Lean. `FORMAL_UPDATE=1` rewrites the trace, and
 * `node tools/formal/src/cli.ts update packages/core/brep-table` the goldens; the oracle's header is the line-format
 * reference.
 *
 * The numbers are small dyadic fractions, and the places of a list are such that their middle is one too, so the doubles
 * decide on exact numbers, ties included. The weights alone are rounded, and are compared within 1e-12 of themselves.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  admittedAnswers,
  anchorWeights,
  chosenAnswers,
  combined,
  isReordered,
  isTogether,
  isTurned,
  orderLimit,
  reach,
  still,
} from '#anchor-rules.js';

const corpusFile = (extension: string): string =>
  fileURLToPath(new URL(`../specs/lean/corpus/base.${extension}`, import.meta.url));
const updating = process.env['FORMAL_UPDATE'] === '1';

/** A linear congruential generator (Numerical Recipes); a new one rewrites the corpus. */
const randomOf = (seed: number) => {
  let state = seed;
  return (): number => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
};

type Point = readonly [number, number, number];

const generate = (seed: number): string[] => {
  const random = randomOf(seed);
  const whole = (below: number): number => Math.floor(random() * below);
  const pick = <Value>(values: readonly Value[]): Value => values[whole(values.length)]!;
  const times = <Value>(count: number, make: (index: number) => Value): Value[] =>
    Array.from({ length: count }, (_, index) => make(index));
  const point = (step: number, reached: number): Point => {
    const axis = (): number => step * (whole(2 * reached + 1) - reached);
    return [axis(), axis(), axis()];
  };
  const moved = (points: readonly Point[], stretch: number, by: Point): Point[] =>
    points.map(([x, y, z]) => [x * stretch + by[0], y * stretch + by[1], z * stretch + by[2]]);
  const rolled = <Value>(list: readonly Value[], by: number): Value[] =>
    list.map((_, i) => list[(i + by) % list.length]!);
  const swapped = <Value>(list: readonly Value[], i: number, j: number): Value[] =>
    list.map((entry, at) => (at === i ? list[j]! : at === j ? list[i]! : entry));
  const spaced = (...parts: ReadonlyArray<string | number | readonly Point[]>): string =>
    parts.map((part) => (typeof part === 'object' ? part.map((place) => place.join(' ')).join(' ') : part)).join(' ');

  const answers = times(300, () =>
    spaced('A', ...times(1 + whole(8), () => `${whole(6)}:${random() < 0.7 ? 0 : 1 + whole(2)}`)),
  );
  const pictures = times(400, () => {
    if (random() < 0.3) {
      // On the reach, and next to it.
      const [from, step] = [whole(9) - 4, pick([-3, -1, 1, 2])];
      return spaced('V', 4, from + pick([-33, -32, -31, 31, 32, 33]) * step, from, from + step);
    }
    const values = new Set(times(1 + whole(8), () => whole(41) - 20));
    return spaced('V', 4, whole(61) - 30, ...values);
  });
  const orders = times(400, () => {
    const count = 2 + whole(6);
    // Steps of 1/1024 lie about what counts as still.
    const scale = pick([1, 1, 1024]);
    const before = times(count, () => point(count, scale === 1 ? 6 : 1));
    const by = random() < 0.5 ? point(count, 50) : ([0, 0, 0] as const);
    const after = pick([
      () => before,
      () => moved(before, whole(4), by),
      () => moved(swapped(before, 0, 1 + whole(count - 1)), 1, by),
      () => moved(rolled(before, 1 + whole(count - 1)), 1, by),
      () => moved(before, 1, by).map(([x, y, z], i): Point => [i === 0 ? x + count * whole(9) : x, y, z]),
      () => times(count, () => point(count, 6)),
    ])();
    return spaced('R', scale, count, before, after);
  });
  // Turned by one place, no two of a ring gain by changing places: only all of them together do.
  const rings = times(100, () => {
    const [count, corners] = pick<readonly [number, readonly Point[]]>([
      [
        4,
        [
          [1, 0, 0],
          [0, 1, 0],
          [-1, 0, 0],
          [0, -1, 0],
        ],
      ],
      [
        6,
        [
          [1, -1, 0],
          [1, 0, -1],
          [0, 1, -1],
          [-1, 1, 0],
          [-1, 0, 1],
          [0, -1, 1],
        ],
      ],
    ]);
    const before = moved(corners, count * (1 + whole(5)), point(count, 9));
    const after = moved(rolled(before, pick([0, 1, count - 1])), 1, point(count, 50));
    return spaced('R', 1, count, before, after);
  });
  const loops = times(400, () => {
    const [first, count, rest] = [whole(3), 1 + whole(7), whole(3)];
    const scale = pick([1, 1, 1024]);
    const all = (): Point[] => times(first + count + rest, () => point(1, scale === 1 ? 6 : 1));
    const before = all();
    const loop = before.slice(first, first + count);
    const by = random() < 0.5 ? point(1, 3) : ([0, 0, 0] as const);
    const changed = pick([
      () => loop,
      () => moved(loop, 1, by),
      () => moved(rolled(loop, whole(count)), 1, by),
      () => loop.toReversed(),
      () => all().slice(0, count),
    ])();
    // What else the part has moves as well, and is none of the loop's business.
    return spaced('L', scale, first, count, before, [...all().slice(0, first), ...changed, ...all().slice(0, rest)]);
  });
  const many = orderLimit + 1;
  const row = times(many, (index): Point => [many * index, 0, 0]);
  const pictured = times(400, () => {
    const lists = times(1 + whole(3), () => 1 + whole(4));
    const bound = pick([3, 5, 6, 7, 9]);
    // Each about a corner of its own; (0, 3, 4) and (2, 3, 6) are 5 and 7 away to the last bit.
    const steps: readonly Point[] = [
      [0, 0, 0],
      [1, 1, 1],
      [0, 3, 4],
      [2, 3, 6],
      [2, 1, 2],
      [4, 4, 2],
    ];
    const corners = lists.flatMap((count) => {
      const centre = point(1, 20);
      return times(count, (index) =>
        random() < 0.03 ? '-' : spaced(moved([index === 0 ? [0, 0, 0] : pick(steps)], pick([-1, 1]), centre)),
      );
    });
    let next = 0;
    const meetings = lists.map((count) => times(count, () => next++).join(','));
    return spaced('M', bound, meetings.join('/'), ...corners);
  });
  return [
    'T answers',
    ...answers,
    'T pictures',
    ...pictures,
    'T orders',
    ...orders,
    'T rings',
    ...rings,
    'T loops',
    ...loops,
    'T more-than-are-looked-at',
    spaced('R', 1, many, row, moved(row, 2, [0, 0, 0])),
    spaced('R', 1, many, row, moved(row, 1, [many, 0, 0])),
    spaced('L', 1, 0, many, row, moved(row, 1, [1, 0, 0])),
    'T corners',
    ...pictured,
  ];
};

const bit = (value: boolean): string => (value ? '1' : '0');

const answersTo = (line: string): string[] => {
  const [kind, ...rest] = line.split(' ');
  const scaled = (from: number): number[] => rest.slice(from).map((word) => Number(word) / Number(rest[0]));
  switch (kind) {
    case 'A': {
      const answers = rest.map((text) => {
        const [value, structure] = text.split(':');
        return { value: Number(value), structure: structure! };
      });
      return [['A', ...admittedAnswers(answers)].join(' ')];
    }
    case 'V': {
      const [value, ...values] = scaled(1);
      const chosen = chosenAnswers(values, value!);
      return chosen === undefined
        ? ['V -']
        : [
            ['V', ...chosen].join(' '),
            [
              'W',
              ...anchorWeights(
                chosen.map((index) => values[index]!),
                value!,
              ),
            ].join(' '),
          ];
    }
    case 'R': {
      const places = scaled(2);
      return [`R ${bit(isReordered(places.slice(0, places.length / 2), places.slice(places.length / 2)))}`];
    }
    case 'L': {
      const places = scaled(3);
      const loop = { first: Number(rest[1]), count: Number(rest[2]) };
      return [`L ${bit(isTurned(places.slice(0, places.length / 2), places.slice(places.length / 2), loop))}`];
    }
    case 'M': {
      const corners = rest
        .slice(2)
        .flatMap((word) => (word === '-' ? [Number.NaN, Number.NaN, Number.NaN] : Number(word)));
      const meetings = rest[1]!.split('/').map((list) => list.split(',').map(Number));
      return [`M ${bit(isTogether(corners, meetings, Number(rest[0])))}`];
    }
    default: {
      return [line];
    }
  }
};

const numberOf = (text: string): number => {
  const [over, under = '1'] = text.split('/');
  return Number(over) / Number(under);
};
const weightsOf = (lines: readonly string[]): number[] =>
  lines
    .filter((line) => line.startsWith('W '))
    .flatMap((line) =>
      line
        .split(' ')
        .slice(1)
        .map((text) => numberOf(text)),
    );
const decisionsOf = (lines: readonly string[]): string[] =>
  lines.map((line) => (line.startsWith('W ') ? `W of ${line.split(' ').length - 1}` : line));

describe('Anchors differential (Lean goldens)', () => {
  const trace = generate(20_261_231);

  it('should regenerate the committed corpus from its seed, for the limits the model has', () => {
    const text = `${trace.join('\n')}\n`;
    if (updating) {
      writeFileSync(corpusFile('trace'), text);
    }
    expect({ combined, reach, still, orderLimit }).toEqual({ combined: 3, reach: 32, still: 1e-6, orderLimit: 1024 });
    expect(text).toBe(readFileSync(corpusFile('trace'), 'utf8'));
  });

  it.skipIf(updating)('should match the Lean goldens', () => {
    const lean = readFileSync(corpusFile('expected'), 'utf8').split('\n').filter(Boolean);
    const typescript = trace.flatMap((line) => answersTo(line));
    expect(decisionsOf(typescript)).toEqual(decisionsOf(lean));
    const [weights, exact] = [weightsOf(typescript), weightsOf(lean)];
    expect(
      weights.filter((weight, index) => !(Math.abs(weight - exact[index]!) <= 1e-12 * Math.abs(exact[index]!))),
    ).toEqual([]);
    // The corpus reaches both answers of every rule many times.
    for (const line of ['V -', 'R 0', 'R 1', 'L 0', 'L 1', 'M 0', 'M 1']) {
      expect(lean.filter((other) => other === line).length, line).toBeGreaterThan(50);
    }
  });
});
