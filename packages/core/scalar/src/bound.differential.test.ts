// @vitest-environment node
/**
 * Differential test of the bounds of rounding against the Lean model `specs/lean/Bound.lean`.
 *
 * The corpus is regenerated from its seed and byte-compared with the committed `specs/lean/corpus/bound.trace`;
 * `createScalarBounds` then works out the bounds of every program, which must be those of the Lean goldens
 * `bound.expected`. `scalar-core:formal:lean` regenerates the goldens with the oracle and fails on stale ones, so this test
 * needs no Lean. `FORMAL_UPDATE=1` rewrites the trace; the oracle's header is the line-format reference.
 *
 * The registers are given to both sides, those of the library's functions to twelve digits, so the corpus does not change
 * with the engine. The code works its bounds out in doubles: they are the model's to nine digits.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createScalarBounds } from '#bound.js';
import type { ScalarName } from '#contract.js';
import { applyScalarOp, scalarOpArity, scalarOpCode, scalarOps } from '#instruction.js';
import type { ScalarRegisterOp } from '#instruction.js';
import type { ScalarProgram } from '#program.js';

const corpusDirectory = fileURLToPath(new URL('../specs/lean/corpus/', import.meta.url));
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

type Line = Readonly<{ op?: ScalarRegisterOp; of: readonly number[] }>;
type Case = Readonly<{ lines: readonly Line[]; values: readonly number[]; names: readonly ScalarName[] }>;

const registerOps = scalarOps.filter((op): op is ScalarRegisterOp => op !== 'const' && op !== 'slot');
const inLibrary = new Set<ScalarRegisterOp>([
  'sin',
  'cos',
  'atan2',
  'pow',
  'tan',
  'asin',
  'acos',
  'atan',
  'exp',
  'log',
]);
/** The large ones leave bounds that are not small beside the numbers near them. */
const leaves = [0, 0, 0.5, 1, 1, 1.5, -1, -2, 3, 0.25, 2 ** 46, -(2 ** 46), 2 ** 46 + 1, 2 ** 40, 2 ** 50, 2 ** -12];
const steady = (value: number): number => Number(value.toPrecision(12)) + 0;

const programOf = ({ lines, values }: Case): ScalarProgram => ({
  ops: Uint8Array.from(lines, ({ op }) => scalarOpCode[op ?? 'const']),
  args: Uint32Array.from(lines.flatMap(({ op, of }, index) => (op ? of : [index]))),
  constants: Float64Array.from(values),
});

const generate = (seed: number, count: number): Case[] => {
  const random = randomOf(seed);
  const below = (n: number): number => Math.floor(random() * n);
  const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;
  return Array.from({ length: count }, (_, index): Case => {
    const lines: Line[] = [];
    const values: number[] = [];
    const names: ScalarName[] = [];
    const leaf = (value: number): number => {
      lines.push({ of: [] });
      values.push(value);
      return lines.length - 1;
    };
    /** Add an instruction whose value is a number of moderate size, and answer its register. */
    const act = (op: ScalarRegisterOp, of: readonly number[]): number | undefined => {
      const exact = applyScalarOp(
        op,
        of.map((register) => values[register]!),
      );
      const value = inLibrary.has(op) ? steady(exact) : exact + 0;
      if (!Number.isFinite(value) || Math.abs(value) > 2 ** 60 || (value !== 0 && Math.abs(value) < 2 ** -60)) {
        return undefined;
      }
      lines.push({ op, of });
      values.push(value);
      return lines.length - 1;
    };
    const some = (times: number, ops: readonly ScalarRegisterOp[] = registerOps): void => {
      for (let time = 0; time < times; time += 1) {
        const op = pick(ops);
        // Near the end, so that what was lost is read again.
        const near = (): number => Math.max(0, lines.length - 1 - below(random() < 0.6 ? 4 : lines.length));
        act(
          op,
          Array.from({ length: scalarOpArity[op] }, () => near()),
        );
      }
    };
    for (let at = 0; at < 5; at += 1) {
      leaf(pick(leaves));
    }
    // An instruction after some that lose digits, each in turn.
    some(4, ['add', 'sub', 'mul', 'sub']);
    some(3, [registerOps[index % registerOps.length]!]);
    some(3);
    if (index % 3 === 0) {
      // One or two angles, brought to a branch.
      const last = lines.length;
      // Some of a point that rounding moves by a quarter, on either side of the cut.
      const far = leaf(2 ** 50);
      const near = act('sub', [act('add', [leaf(pick([0, 0.25, 1])), far])!, far])!;
      const angle = act('atan2', random() < 0.4 ? [near, leaf(pick([-1, -2, 1]))] : [below(last), below(last)])!;
      const turn = leaf(2 * Math.PI);
      const wrap = (from: number): number => {
        const turns = leaf(pick([0, 1, -1]));
        const reg = act('sub', [from, act('mul', [turns, turn])!]) ?? from;
        if (reg === from) {
          return from;
        }
        const way = act('abs', [act('sub', [reg, leaf(pick([0, 3, -3]))])!])!;
        const branch = act('sub', [leaf(0.9 * Math.PI), way])!;
        names.push({ name: 'turn', reg, angle: from, branch });
        return reg;
      };
      const first = wrap(angle);
      const other = act('atan2', [below(last), below(last)])!;
      wrap(act(pick(['sub', 'add']), [other, pick([first, angle, below(last)])]) ?? other);
    } else if (index % 3 === 1) {
      // A point, what is left of its equations, and how far it is from another.
      const last = lines.length;
      const point = [0, 1, 2].map(() => act('add', [below(last), leaf(pick([0.5, 1, -0.25]))]) ?? leaf(0)) as [
        number,
        number,
        number,
      ];
      const limit = leaf(2 ** -30);
      some(2, ['sub', 'mul', 'add']);
      const residual = act('mul', [lines.length - 1, leaf(pick([0, 2 ** -60, 2 ** -52, 1]))]) ?? leaf(0);
      const isolation = act('add', [
        random() < 0.3 ? below(last) : (act('mul', [pick(point), leaf(2 ** -20)]) ?? residual),
        leaf(pick([0.5, 1, 0])),
      ])!;
      names.push({ name: 'solved', point, limit, residual, isolation, equations: pick([3, 4, 6]) });
    } else {
      const given = below(lines.length);
      if (lines[given]!.op) {
        names.push({ name: 'given', reg: given });
      }
    }
    some(5);
    return { lines, values, names };
  });
};

/** The one number that the rule of a line asks the library for. */
const askedOf = ({ lines, values }: Case, bounds: Float64Array, index: number): number => {
  const { op, of } = lines[index]!;
  const x = values[of[0]!]!;
  const y = values[of[1]!]!;
  const ex = bounds[of[0]!]!;
  const size = Math.abs(x);
  const answer = ((): number => {
    switch (op) {
      case 'sqrt': {
        return Math.sqrt(ex);
      }
      case 'tan': {
        return Math.cos(x);
      }
      case 'asin':
      case 'acos': {
        return Math.sqrt(1 - size - ex - 2 ** -52);
      }
      case 'pow': {
        return size > ex ? Math.log(size) : (size + ex) ** (y - 1);
      }
      default: {
        return 0;
      }
    }
  })();
  return Number.isFinite(answer) ? steady(answer) : 0;
};

const text = (value: number): string => {
  let denominator = 1n;
  let scaled = value;
  while (!Number.isInteger(scaled)) {
    scaled *= 2;
    denominator *= 2n;
  }
  return `${String(BigInt(scaled))}/${String(denominator)}`;
};

const boundsOf = (entry: Case): Float64Array => {
  const pass = createScalarBounds(programOf(entry), entry.names);
  pass.follow(Float64Array.from(entry.values));
  return pass.bounds;
};

const traceLines = (name: string, entry: Case): string[] => {
  const bounds = boundsOf(entry);
  return [
    `T ${name}`,
    ...entry.lines.map(({ op, of }, index) => {
      const value = text(entry.values[index]!);
      const [a = 0, b = 0, c = 0] = of;
      return op
        ? `A ${op} ${String(a)} ${String(b)} ${String(c)} ${value} ${text(askedOf(entry, bounds, index))}`
        : `L ${value}`;
    }),
    ...entry.names.map((given) =>
      given.name === 'given'
        ? `G ${String(given.reg)}`
        : given.name === 'turn'
          ? `W ${String(given.reg)} ${String(given.angle)} ${String(given.branch)}`
          : `P ${given.point.join(' ')} ${String(given.limit)} ${String(given.residual)} ${String(given.isolation)} ${text(Math.sqrt(given.equations))}`,
    ),
    'BOUND',
  ];
};

const numberOf = (said: string): number => {
  const [digits, power] = said.split('p');
  return said === '-' ? Number.POSITIVE_INFINITY : power === undefined ? 0 : Number(digits) * 2 ** Number(power);
};

describe('Bound differential (Lean goldens)', () => {
  const cases = generate(20_270_102, 500);
  const traceFile = `${corpusDirectory}bound.trace`;

  it('should regenerate the committed corpus from its seed', () => {
    const lines = `${cases.flatMap((entry, index) => traceLines(`c${String(index)}`, entry)).join('\n')}\n`;
    if (updating) {
      writeFileSync(traceFile, lines);
    }

    expect(lines).toBe(readFileSync(traceFile, 'utf8'));
  });

  it.skipIf(updating)('should give every register the bound of the model', () => {
    const lean = readFileSync(`${corpusDirectory}bound.expected`, 'utf8').split('\n').filter(Boolean);
    expect(lean).toHaveLength(2 * cases.length);
    const wrong = cases.flatMap((entry, index) => {
      const model = lean[2 * index + 1]!.split(' ').slice(1);
      return [...boundsOf(entry)].flatMap((bound, register) => {
        const expected = numberOf(model[register]!);
        const isSame = bound === expected || Math.abs(bound - expected) <= 1e-9 * expected;
        return isSame ? [] : [{ case: index, register, line: entry.lines[register], bound, expected }];
      });
    });
    expect(wrong.slice(0, 3)).toEqual([]);
  });
});
