// @vitest-environment node
/**
 * Differential test of the decisions about a model's formulas against the Lean model `specs/lean/Params.lean` (FM-R10).
 *
 * The corpus is regenerated from its seed and byte-compared with the committed trace; `measuredIn`, `alike`, `valueOf`,
 * `limitsOf`, `roomOf` and `orderOf` then answer every question, and their lines must equal the Lean goldens. `FORMAL_UPDATE=1`
 * rewrites the trace; the oracle's header is the line format. Parameter `i` is `p<i>` here. A limit is a fraction in
 * Lean and the nearest float here, so the golden is divided out before it is compared. Parameters 0 to 3 are the only
 * divisors and hold powers of two, so every other number is exact in both.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { alike, limitsOf, measuredIn, orderOf, roomOf, valueOf } from '#facts.js';
import type { Dimension, Measured, Reading, Term } from '#facts.js';
import { units } from '#units.js';
import type { UnitName } from '#units.js';

const corpusDirectory = fileURLToPath(new URL('../specs/lean/corpus/', import.meta.url));
const updating = process.env['FORMAL_UPDATE'] === '1';

// ponytail: mulberry32; a new generator rewrites the corpus.
/* oxlint-disable no-bitwise -- mulberry32 is bit mixing */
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
/* oxlint-enable no-bitwise -- end of mulberry32 */

type Parameter = { readonly dimension: Dimension | undefined; readonly value: number };
type Case = {
  readonly parameters: readonly Parameter[];
  readonly term: Term;
  readonly pair: readonly [Term, Term];
  readonly parameter: number;
  readonly rule: Term;
  readonly field: Readonly<{ min?: number; max?: number; step?: number }>;
  readonly targets: ReadonlyArray<readonly [target: number, waits: readonly number[]]>;
};

// Units of size 1, so that a number is the same in the model and in the trace.
const given: readonly UnitName[] = ['mm', 'grams', 'deg', 'mm2', 'newtons', 'MPa'];
const kinds: ReadonlyArray<Dimension | undefined> = [
  units.mm.dimension,
  units.mm.dimension,
  units.count.dimension,
  units.grams.dimension,
  units.deg.dimension,
  undefined,
];

const generate = (seed: number, count: number): Case[] => {
  const random = randomOf(seed);
  const below = (n: number): number => Math.floor(random() * n);
  const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;
  const leaf = (): Term => {
    const kind = random();
    if (kind < 0.55) {
      return ['p', `p${below(6)}`];
    }
    return kind < 0.8 ? ['n', below(9) - 2] : ['n', below(9) - 2, pick(given)];
  };
  const term = (depth: number): Term => {
    const kind = depth === 0 ? 0 : random();
    if (kind < 0.2) {
      return leaf();
    }
    const next = (): Term => term(depth - 1);
    if (kind < 0.55) {
      return [pick(['+', '-'] as const), next(), next()];
    }
    if (kind < 0.75) {
      return ['*', next(), next()];
    }
    if (kind < 0.85) {
      return ['/', next(), random() < 0.6 ? ['p', `p${below(4)}`] : ['n', pick([1, 2, 4, 8])]];
    }
    if (kind < 0.92) {
      return ['call', pick(['min', 'max']), next(), next()];
    }
    return kind < 0.96 ? ['-', next()] : ['call', 'abs', next()];
  };
  const rule = (depth: number): Term => {
    const kind = random();
    if (depth > 0 && kind < 0.25) {
      return ['&&', rule(depth - 1), rule(depth - 1)];
    }
    if (depth > 0 && kind < 0.32) {
      return ['||', rule(depth - 1), rule(depth - 1)];
    }
    if (depth > 0 && kind < 0.38) {
      return ['!', rule(depth - 1)];
    }
    return [pick(['<=', '<=', '>=', '<', '>', '=='] as const), term(2), term(2)];
  };
  const fields = randomOf(seed + 1);
  return Array.from({ length: count }, (): Case => {
    const [low, span, step, ends] = [fields(), fields(), fields(), fields()];
    const min = Math.floor(low * 20) - 12;
    const field = {
      ...(ends < 0.8 && { min }),
      ...(ends > 0.2 && { max: min + Math.floor(span * 24) }),
      ...(step < 0.75 && { step: [1, 0.5, 0.25][Math.floor(step * 4)]! }),
    };
    const parameters = Array.from({ length: 6 }, (_, index) => ({
      dimension: pick(kinds),
      value: index < 4 ? pick([1, 2, 4, 8]) : below(20) - 5,
    }));
    const size = below(6);
    return {
      parameters,
      term: term(3),
      pair: [term(2), term(2)],
      parameter: below(6),
      rule: rule(2),
      field,
      targets: Array.from(
        { length: size },
        (_, target) => [target, Array.from({ length: below(3) }, () => below(size + 1))] as const,
      ),
    };
  });
};

const names = new Map<unknown, string>([
  ['+', 'add'],
  ['-', 'sub'],
  ['*', 'mul'],
  ['/', 'div'],
  ['<=', 'le'],
  ['<', 'lt'],
  ['==', 'eq'],
  ['&&', 'and'],
  ['||', 'or'],
]);
const termText = (term: Term): string => {
  switch (term[0]) {
    case 'n': {
      return term[2] ? `g ${term[1]} ${units[term[2]].dimension.join(',')}` : `n ${term[1]}`;
    }
    case 'p': {
      return `p ${term[1].slice(1)}`;
    }
    case 'call': {
      return [term[1], ...term.slice(2).map((child) => termText(child as Term))].join(' ');
    }
    case '!': {
      return `not ${termText(term[1])}`;
    }
    case '>=': {
      return `le ${termText(term[2])} ${termText(term[1])}`;
    }
    case '>': {
      return `lt ${termText(term[2])} ${termText(term[1])}`;
    }
    default: {
      const [op, left, right] = term as readonly ['-', Term, Term?];
      return right ? `${names.get(op)} ${termText(left)} ${termText(right)}` : `neg ${termText(left)}`;
    }
  }
};

const stepText = (step: number | undefined): string => (step === undefined ? '-' : `1/${1 / step}`);

const traceLines = (name: string, entry: Case): string[] => [
  `T ${name}`,
  ...entry.parameters.map(({ dimension, value }, index) => `PAR ${index} ${dimension?.join(',') ?? '-'} ${value}`),
  `UNIT ${termText(entry.term)}`,
  `ALIKE ${termText(entry.pair[0])} ${termText(entry.pair[1])}`,
  `LIMITS ${entry.parameter} ${termText(entry.rule)}`,
  `ROOM ${entry.parameter} ${entry.field.min ?? '-'} ${entry.field.max ?? '-'} ${stepText(entry.field.step)} ${termText(entry.rule)}`,
  ['ORDER', ...entry.targets.map(([target, waits]) => `${target}:${waits.join(',')}`)].join(' '),
];

const measuredText = (measured: Measured): string =>
  measured.status === 'is'
    ? `U is ${measured.dimension.join(',')} ${measured.loose ? 'loose' : 'firm'}`
    : `U ${measured.status}`;

const typescriptLines = (name: string, entry: Case): string[] => {
  const of = (parameter: string): Parameter => entry.parameters[Number(parameter.slice(1))]!;
  const reading: Reading = { dimensionOf: (parameter) => of(parameter).dimension, trigonometry: 'radians' };
  const settings = (parameter: string): number => of(parameter).value;
  const side = (term: Term) => ({ term, is: measuredIn(term, reading) });
  const room = roomOf([{ name: 'rule', value: entry.rule }], `p${entry.parameter}`, settings, entry.field);
  const order = orderOf(new Map(entry.targets.map(([target, waits]) => [String(target), waits.map(String)])));
  return [
    `T ${name}`,
    measuredText(measuredIn(entry.term, reading)),
    measuredText(alike(side(entry.pair[0]), side(entry.pair[1]))),
    [
      'L',
      valueOf(entry.rule, settings),
      ...limitsOf(entry.rule, `p${entry.parameter}`, settings).map(({ side: end, at }) => `${end}:${at + 0}`),
    ].join(' '),
    `R ${room.min === undefined ? '-' : room.min + 0} ${room.max === undefined ? '-' : room.max + 0}`,
    ['O', order.status, ...(order.status === 'ok' ? order.order : order.stuck)].join(' '),
  ];
};

const dividedOut = (line: string): string =>
  line.replaceAll(/(?<=[ :])(-?\d+)\/(\d+)/gu, (_, top: string, bottom: string) =>
    String(Number(top) / Number(bottom)),
  );

const corpora = [{ name: 'base', seed: 20_261_229, count: 1500 }] as const;

describe('Params differential (Lean goldens)', () => {
  for (const corpus of corpora) {
    const cases = generate(corpus.seed, corpus.count);
    const traceFile = `${corpusDirectory}${corpus.name}.trace`;

    it(`should regenerate the committed ${corpus.name} corpus from seed ${corpus.seed}`, () => {
      const text = `${cases.flatMap((entry, index) => traceLines(`c${index}`, entry)).join('\n')}\n`;
      if (updating) {
        writeFileSync(traceFile, text);
      }

      expect(text).toBe(readFileSync(traceFile, 'utf8'));
    });

    it.skipIf(updating)(`should match the Lean goldens on the ${corpus.name} corpus`, () => {
      const lean = readFileSync(`${corpusDirectory}${corpus.name}.expected`, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => dividedOut(line));
      const typescript = cases.flatMap((entry, index) => typescriptLines(`c${index}`, entry));
      const first = typescript.findIndex((line, index) => line !== lean[index]);

      expect(first === -1 ? undefined : { line: first + 1, typescript: typescript[first], lean: lean[first] }).toBe(
        undefined,
      );
      expect(typescript).toHaveLength(lean.length);
    });
  }
});
