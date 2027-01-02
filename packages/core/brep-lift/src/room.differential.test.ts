// @vitest-environment node
/**
 * The guards that keep room, and what faces say of shells, against the Lean model `specs/lean/Room.lean`.
 * `brep-lift-core:formal:lean` writes the goldens and fails on stale ones, so this test needs no Lean.
 *
 * The numbers that go in are short dyadic fractions, which the oracle reads exactly. Limits such as 0.001 are none, so a
 * guard may differ from the model's by the rounding of its doubles.
 */
import { describe, expect, it } from 'vitest';

import { creditShells, ownersOf, saidBy } from '#credit.js';
import type { ShelledFace } from '#credit.js';
import type { SlotResolver } from '#expression.js';
import { loadModel } from '#fixtures.test-support.js';
import { finish } from '#lift.js';
import { committedTrace, fractionOf, goldensOf, isUpdating, randomOf } from '#oracle.test-support.js';
import {
  aheadOf,
  arcRoom,
  betweenRoom,
  boxRoom,
  capRoom,
  onceRoom,
  pastOf,
  quarterRoom,
  rimRoom,
  ringRoom,
  riseRoom,
  sideRoom,
  trimOf,
  turnRoom,
  wallRoom,
  wayRoom,
} from '#room.js';
import { guardBooleans } from '#rules/booleans.js';
import { interpret } from '#rules/interpret.js';
import { liftInterpreter } from '#rules/interpreter.js';
import { arithmetic, createTape } from '#tape.js';
import type { LiftRuleName, TracedOperation } from '#types.js';

/** One question: the line of the trace, the numbers in it, and what the code answers. */
type Asked = Readonly<{ line: string; size: number; answer: () => number }>;

const { table, shadows } = loadModel('hollow-box');
const math = arithmetic(createTape());
const { term } = math;

/** The guards of a name that the rules write for some operations at their base, as functions of the parameters. */
const guardsOf = (
  name: string,
  base: Readonly<Record<string, number>>,
  operationsOf: (parameters: Readonly<Record<string, unknown>>) => readonly TracedOperation[],
): ((values: readonly number[]) => number[]) => {
  const names = Object.keys(base);
  const tape = createTape();
  const operations = operationsOf(
    Object.fromEntries(names.map((label) => [label, { op: 'parameter', value: base[label]!, operands: [], label }])),
  );
  const resolve: SlotResolver = ({ label }) => {
    const index = names.indexOf(String(label));
    return index === -1 ? undefined : tape.slot(index, base[names[index]!]!);
  };
  const rules = new Map(operations.map(({ op }) => [op, op as LiftRuleName]));
  const read = finish(
    interpret(tape, { table, shadows, slots: [], operations, rules, interpreter: liftInterpreter }, resolve, []),
  );
  const other = tape.builder.follow(names.map((label, index) => base[label]! * 1.0137 + 0.0113 * index));
  const { guards, marks } = finish(
    guardBooleans({
      tape,
      resolve,
      ...read,
      identical: ({ r, v }) => Math.abs(v) < 1e-9 && Math.abs(other()[r]!) < 1e-9,
    }),
  );
  const own = [...read.guards.map((g) => ({ detail: g.name, value: g.value })), ...guards].filter(({ detail }) =>
    detail.endsWith(name),
  );
  if (marks.length > 0 || own.length === 0) {
    throw new Error(`No guard "${name}": ${marks.map(({ detail }) => detail).join('; ')}`);
  }
  return (values) => {
    const registers = tape.builder.follow(values)();
    return own.map(({ value }) => registers[value.r]!);
  };
};
const op = (name: LiftRuleName, ...args: readonly unknown[]): TracedOperation => ({ op: name, args });

/** A plate of 20 by 20 by 10 with a fillet on its upper edges, and a box of 10 by 10 beside it. */
const besideBlend = guardsOf('solids stay apart', { x: 40, r: 2 }, ({ x, r }) => [
  op('drawing.rectangle', 20, 20),
  op('sketch.onPlane'),
  op('solid.extrude', 10),
  op('solid.fillet', r),
  op('edges.inPlane', 'XY', 10),
  op('drawing.rectangle', 10, 10),
  op('sketch.onPlane'),
  op('solid.extrude', 10),
  op('solid.translate', [x, 0, 0]),
  op('solid.fuse'),
]);
/** A tube with a wall of 4, which a second shell hollows; the first guard is of the round sides of the wall. */
const besideHollow = guardsOf('two hollows stay apart', { a: 0.5 }, ({ a }) => [
  op('draw', [0, 0]),
  op('pen.hLineTo', 30),
  op('pen.vLineTo', 40),
  op('pen.hLineTo', 0),
  op('pen.close'),
  op('sketch.onPlane', 'XZ'),
  op('solid.revolve'),
  op('solid.shell', 4),
  op('faces.parallelTo', 'XY'),
  op('solid.shell', a),
  op('faces.inPlane', 'XY', 0),
]);

const generate = (seed: number, count: number): Asked[] => {
  const random = randomOf(seed);
  /** A multiple of a power of two between two numbers. */
  const between = (low: number, high: number, step = 1 / 64): number =>
    Math.round((low + random() * (high - low)) / step) * step;
  const asked = (name: string, args: ReadonlyArray<number | readonly number[]>, answer: () => number): Asked => ({
    line: `${name} ${args.map((item) => (typeof item === 'number' ? fractionOf(item) : item.map((x) => fractionOf(x)).join(','))).join(' ')}`,
    size: Math.max(...args.flat().map((item) => Math.abs(item))),
    answer,
  });
  return Array.from({ length: count }, (_, index) => {
    const [radius, sine, cosine] = [between(0, 9), between(-1, 1), between(-0.9, 1)];
    const [length, trims] = [between(0, 20), [between(0, 9), between(0, 9)].slice(0, random() < 0.3 ? 1 : 2)];
    const shift = random() < 0.5 ? between(0, 2 ** -8, 2 ** -16) : between(0, 2 ** -31, 2 ** -40);
    const [distance, squares] = [between(0, 2 ** -11, 2 ** -20), between(0, 400_000, 1)];
    const [size, farthest] = [between(0, 2, 2 ** -10), between(0, 2000)];
    const [x, r] = [between(12, 60), between(0.5, 8)];
    const a = between(0.25, 3);
    const isBlended = index % 2 === 0;
    return [
      asked('TRIM', [radius, sine, cosine], () => trimOf(math, term(radius), [term(sine), term(cosine)]).v),
      // A turn with no sine is smooth, and has no corner.
      asked(
        'PAST',
        [radius, sine || 1, cosine, Number(isBlended)],
        () => pastOf(math, term(radius), [sine || 1, cosine], isBlended).v,
      ),
      asked('WALL', [length, trims], () => {
        const taken = trims.map((item) => term(item));
        return wallRoom(math, term(length), taken).v;
      }),
      asked('RIM', [shift], () => rimRoom(math, term(shift)).v),
      asked('CAP', [length], () => capRoom(math, term(length)).v),
      asked('BETWEEN', [distance, squares], () => betweenRoom(math, term(distance), term(squares)).v),
      asked('BOX', [size, farthest], () => boxRoom(math, term(size), term(farthest)).v),
      {
        line: `BLEND -10/1,10/1 ${fractionOf(r)} ${fractionOf(x - 5)},${fractionOf(x + 5)} 3/1000`,
        size: 60,
        answer: () => besideBlend([x, r])[0]!,
      },
      { line: `GAP ${fractionOf(26 + a)} ${fractionOf(30 - a)} 1/1000`, size: 40, answer: () => besideHollow([a])[0]! },
    ];
  }).flat();
};

/** Faces that sides of three shells may have made, on four walls. */
const facesOf = (seed: number, count: number): ReadonlyArray<ReadonlyArray<ShelledFace<number, number>>> => {
  const random = randomOf(seed);
  const below = (n: number): number => Math.floor(random() * n);
  return Array.from({ length: count }, () =>
    Array.from({ length: below(5) }, () => ({
      says: random() < 0.75,
      sides: Array.from({ length: 1 + below(3) }, () => ({ shell: below(3), wall: below(4) })),
    })),
  );
};

/** A side of an outline and one of its hollow, from corners on a grid. */
const sidesOf = (seed: number, count: number): Asked[] => {
  const random = randomOf(seed);
  const between = (low: number, high: number): number => Math.round((low + random() * (high - low)) * 64) / 64;
  return Array.from({ length: count }, () => {
    const [a, b, c, d] = Array.from({ length: 4 }, () => [between(-40, 40), between(-40, 40)] as const) as [
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
    ];
    const [side, moved] = [
      [b[0] - a[0], b[1] - a[1]],
      [d[0] - c[0], d[1] - c[1]],
    ] as const;
    const at = ([x, y]: readonly [number, number]) => [term(x), term(y)] as const;
    return {
      line: `AHEAD ${side.map((x) => fractionOf(x)).join(',')} ${moved.map((x) => fractionOf(x)).join(',')}`,
      size: 25_600,
      answer: () => aheadOf(math, { a: at(a), b: at(b) }, { a: at(c), b: at(d) }).v * Math.hypot(...side),
    };
  });
};

/** The faces of a piece and the solids it may be of, by numbers for their surfaces; two are the same by the last digit. */
const piecesOf = (seed: number, count: number) => {
  const random = randomOf(seed);
  const below = (n: number): number => Math.floor(random() * n);
  return Array.from({ length: count }, () => {
    const solids = Array.from({ length: 1 + below(3) }, (_, at) =>
      Array.from({ length: 2 + below(4) }, () => (random() < 0.2 ? 0 : 10 * at) + below(5)),
    );
    // Its faces are on one of them, most of the time, and by chance on the others.
    const own = random() < 0.9 ? solids[below(solids.length)]! : [99];
    const others = solids.flat();
    const faces = Array.from({ length: 1 + below(3) }, () => [
      own[below(own.length)]!,
      ...Array.from({ length: below(4) }, () => others[below(others.length)]!),
    ]);
    return { faces, solids };
  });
};

const sides = sidesOf(20_261_233, 120);
const pieces = piecesOf(20_261_234, 240);
const listsText = (lists: ReadonlyArray<readonly number[]>): string =>
  lists.map((list) => (list.length > 0 ? list.join(',') : '-')).join(';');
/** How far past its end an arc meets a face again, and what it leaves of its circle. */
const arcsOf = (seed: number, count: number): Asked[] => {
  const random = randomOf(seed);
  const between = (low: number, high: number): number => Math.round((low + random() * (high - low)) * 1024) / 1024;
  return Array.from({ length: count }, () => {
    const [past, rest] = [between(-1.5, 1.5), between(0, 6.25)];
    return {
      line: `ONCE ${fractionOf(past)} ${fractionOf(rest)}`,
      size: 7,
      answer: () => onceRoom(math, term(past), term(rest)).v,
    };
  });
};
/** A torus and those it is the offset of: how far the tube is from the axis, and how wide each is. */
const ringsOf = (seed: number, count: number): Asked[] => {
  const random = randomOf(seed);
  const between = (low: number, high: number): number => Math.round((low + random() * (high - low)) * 1024) / 1024;
  return Array.from({ length: count }, (_, index) => {
    const major = between(0.5, 20);
    const minors = Array.from({ length: 1 + (index % 3) }, () => between(0.1, 24));
    return {
      line: `RING ${fractionOf(major)} ${minors.map((minor) => fractionOf(minor)).join(',')}`,
      size: 24,
      answer: () =>
        ringRoom(
          math,
          term(major),
          minors.map((minor) => term(minor)),
        ).v,
    };
  });
};
/** An end past a quarter point; a line that rises about an axis. */
const reviewedOf = (seed: number, count: number): Asked[] => {
  const random = randomOf(seed);
  const between = (low: number, high: number): number => Math.round((low + random() * (high - low)) * 1024) / 1024;
  return Array.from({ length: count }, (_, index) => {
    const line = (name: string, ...values: readonly number[]): string =>
      `${name} ${values.map((value) => fractionOf(value)).join(' ')}`;
    if (index % 2 === 0) {
      const [past, quarter, radius] = [between(-0.125, 1.75), 1.5, between(0.0625, 2)];
      const answer = (): number => quarterRoom(math, [term(past), quarter], term(radius)).v;
      return { line: line('QUARTER', past, quarter, radius), size: 2, answer };
    }
    const [rise, length] = [between(-0.5, 0.5), between(1, 4000)];
    return { line: line('RISE', rise, length), size: 4000, answer: () => riseRoom(math, term(rise), term(length)).v };
  });
};
/** A corner of an offset; an outline with arcs, which the library reads by a point of each. */
const offsetsOf = (seed: number, count: number): Asked[] => {
  const random = randomOf(seed);
  const between = (low: number, high: number, step = 1024): number =>
    Math.round((low + random() * (high - low)) * step) / step;
  return Array.from({ length: count }, (_, index) => {
    if (index % 2 === 0) {
      const [sine, distance] = [between(-0.01, 0.05, 2 ** 20), between(0, 0.02, 2 ** 20)];
      const line = `TURN ${fractionOf(sine)} ${fractionOf(distance)}`;
      return { line, size: 1, answer: () => turnRoom(math, term(sine), term(distance)).v };
    }
    const area = between(0, 4000);
    const arcs = Array.from({ length: index % 4 }, () => [between(1, 30), between(1, 60)] as const);
    const [chords, radii] = [0, 1].map((at) => arcs.map((arc) => fractionOf(arc[at]!)).join(','));
    const answer = (): number => {
      const terms = arcs.map(([chord, radius]) => [term(chord), term(radius)] as const);
      return wayRoom(math, term(area), terms).v;
    };
    return { line: `WAY ${fractionOf(area)} ${chords!} ${radii!}`, size: 12_000, answer };
  });
};
/** A side of an outline that is offset, as it is drawn and as it is moved, and how far. */
const movedOf = (seed: number, count: number): Asked[] => {
  const random = randomOf(seed);
  const below = (high: number): number => Math.round(random() * high * 2 ** 20) / 2 ** 20;
  return Array.from({ length: count }, () => {
    const [drawn, moved, distance] = [below(0.25), below(0.0625), below(200)] as const;
    return {
      line: `SIDE ${[drawn, moved, distance].map((value) => fractionOf(value)).join(' ')}`,
      size: 200,
      answer: () => sideRoom(math, [term(drawn), term(moved)], term(distance)).v,
    };
  });
};
/** An arc of an outline that is offset, by its chord and its radius, of which either may be the shorter. */
const bentOf = (seed: number, count: number): Asked[] => {
  const random = randomOf(seed);
  const below = (high: number): number => Math.round(random() * high * 2 ** 20) / 2 ** 20;
  return Array.from({ length: count }, () => {
    const [chord, radius, moved, distance] = [below(0.25), below(0.25), below(0.0625), below(200)] as const;
    return {
      line: `ARC ${[chord, radius, moved, distance].map((value) => fractionOf(value)).join(' ')}`,
      size: 200,
      answer: () => arcRoom(math, [term(chord), term(radius), term(moved)], term(distance)).v,
    };
  });
};
const questions = [
  ...generate(20_261_231, 120),
  ...arcsOf(20_270_101, 120),
  ...ringsOf(20_270_102, 120),
  ...reviewedOf(20_270_103, 240),
  ...offsetsOf(20_270_104, 240),
  ...movedOf(20_270_105, 120),
  ...bentOf(20_270_106, 120),
];
const builds = facesOf(20_261_232, 120);
const shells = [0, 1, 2];
const sorted = (walls: Iterable<number>): string => [...new Set(walls)].toSorted((a, b) => a - b).join(',');

describe('room for what the kernel makes (Lean goldens)', () => {
  it('should hold every question of the committed traces', () => {
    const lines = questions.map(({ line }) => line);
    expect(committedTrace('room', lines)).toEqual(lines);
    const credits = builds.flatMap((faces, index) => [
      `T b${String(index)}`,
      ...faces.map(
        ({ says, sides }) =>
          `F ${says ? '1' : '0'} ${sides.map(({ shell, wall }) => `${String(shell)}.${String(wall)}`).join(',')}`,
      ),
      ...shells.map((shell) => `CREDIT ${String(shell)}`),
    ]);
    expect(committedTrace('credit', credits)).toEqual(credits);
    const solids = [
      ...sides.map(({ line }) => line),
      ...pieces.map(({ faces, solids: known }) => `OWN ${listsText(faces)} ${listsText(known)}`),
    ];
    expect(committedTrace('solids', solids)).toEqual(solids);
  });

  it.skipIf(isUpdating)('should say of each face what the model says, and of whom', () => {
    const answers = pieces.map(({ faces, solids }) => {
      const known = solids.map((solid) => new Set(solid));
      const owners = ownersOf(faces, known);
      const says = faces.map((face) => saidBy(face, owners, (a, b) => a % 10 === b % 10));
      return `O ${listsText([known.flatMap((solid, at) => (owners.includes(solid) ? [at] : []))])} ${listsText(says)}`;
    });
    expect(answers).toEqual(goldensOf('solids').filter((line) => line.startsWith('O ')));
  });

  it.skipIf(isUpdating).each([
    ['room', questions],
    ['solids', sides],
  ] as const)('should give the values of the model: %s', (corpus, asked) => {
    const goldens = goldensOf(corpus).filter((line) => line.startsWith('R '));
    expect(goldens).toHaveLength(asked.length);
    const wrong = asked.flatMap(({ line, size, answer }, index) => {
      const [numerator, denominator] = goldens[index]!.slice(2).split('/').map(Number) as [number, number];
      const model = numerator / denominator;
      const value = answer();
      return Math.abs(value - model) <= 1e-14 * (1 + size + Math.abs(model)) ? [] : [{ line, value, model }];
    });
    expect(wrong).toEqual([]);
  });

  it.skipIf(isUpdating)('should say of each shell what the model says', () => {
    const goldens = goldensOf('credit').filter((line) => line.startsWith('C '));
    const answers = builds.flatMap((faces) => {
      const credits = creditShells(faces);
      return shells.map((shell) => sorted(credits.get(shell) ?? []));
    });
    expect(answers).toEqual(
      goldens.map((line) =>
        sorted(
          line
            .slice(2)
            .split(',')
            .filter((x) => x !== '-')
            .map(Number),
        ),
      ),
    );
  });
});
