// @vitest-environment node
/**
 * Differential test of the rates against the Lean model `specs/lean/Rates.lean` (charter "Differentiable and provable
 * kernels", G2).
 *
 * The corpus is regenerated from its seed and byte-compared with the committed `specs/lean/corpus/<corpus>.trace`;
 * `scalarRates` and `searchReach` then answer every query, and their lines must equal the Lean goldens
 * `<corpus>.expected`. `scalar-core:formal:lean` regenerates the goldens with the oracle and fails on stale ones, so
 * this test needs no Lean. `FORMAL_UPDATE=1` rewrites the traces; the oracle's header is the line-format reference.
 *
 * Every number of the corpus is a small dyadic fraction and every divisor of `div` a power of two, so the doubles are
 * exact and a rate must equal the model's to the last bit. The functions with irrational results are not in the model:
 * the last test holds their slopes against differences.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createScalarEvaluator, evaluateScalarProgram } from '#evaluate.js';
import { scalarOpArity, scalarOpCode, scalarOps } from '#instruction.js';
import type { ScalarRegisterOp } from '#instruction.js';
import type { ScalarProgram } from '#program.js';
import { pullScalarRates, scalarRates, searchReach } from '#rates.js';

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

type Instruction =
  | readonly ['const', number]
  | readonly ['slot', number]
  | readonly [op: ScalarRegisterOp, registers: readonly number[]];
type Case = Readonly<{ slots: readonly number[]; program: readonly Instruction[]; reach: readonly [number, number] }>;

const modelled = ['add', 'sub', 'mul', 'div', 'neg', 'abs', 'min', 'max', 'sel', 'floor', 'mod'] as const;
const values = [-2, -1.5, -1, -0.5, 0, 0, 0.5, 1, 1.5, 2, 3];
const powers = [-2, -1, -0.5, 0.5, 1, 2, 4];

const programOf = (instructions: readonly Instruction[]): ScalarProgram => {
  const constants: number[] = [];
  const args: number[] = [];
  for (const [op, of] of instructions) {
    if (op === 'const') {
      args.push(constants.length);
      constants.push(of);
    } else {
      args.push(...(op === 'slot' ? [of] : of));
    }
  }
  return {
    ops: Uint8Array.from(instructions, ([op]) => scalarOpCode[op]),
    args: Uint32Array.from(args),
    constants: Float64Array.from(constants),
  };
};

const generate = (seed: number, count: number): Case[] => {
  const random = randomOf(seed);
  const below = (n: number): number => Math.floor(random() * n);
  const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;
  return Array.from({ length: count }, (): Case => {
    const slots = [pick(values), pick(values)];
    const program: Instruction[] = [
      ['slot', 0],
      ['slot', 1],
      ['const', pick(values)],
      ['const', pick(powers)],
    ];
    for (let tries = 0; tries < 40 && program.length < 11; tries += 1) {
      const op = pick(modelled);
      const next: Instruction = [op, Array.from({ length: scalarOpArity[op] }, () => below(program.length))];
      const registers = evaluateScalarProgram(programOf([...program, next]), slots);
      const value = registers.at(-1)!;
      const divisor = op === 'div' ? registers[next[1][1]!]! : 1;
      // Doubles stay exact while the numbers are short, and a quotient is short for a power of two.
      if (Number.isInteger(value * 256) && Math.abs(value) < 4096 && Number.isInteger(Math.log2(Math.abs(divisor)))) {
        program.push(next);
      }
    }
    const first = below(4097) / 4096;
    return { slots, program, reach: [first === 0 ? 0.5 : first, first + below(1024) / 1024] };
  });
};

const text = (value: number): string => {
  let denominator = 1;
  while (!Number.isInteger(value * denominator)) {
    denominator *= 2;
  }
  return `${String(value * denominator + 0)}/${String(denominator)}`;
};
const rateText = (rates: Float64Array): string =>
  Array.from(rates, (rate) => (Number.isNaN(rate) ? '-' : text(rate))).join(' ');

const traceLines = (name: string, { slots, program, reach }: Case): string[] => [
  `T ${name}`,
  `S ${slots.map((value) => text(value)).join(' ')}`,
  ...program.map(([op, of]) =>
    op === 'const'
      ? `I const ${text(of)}`
      : op === 'slot'
        ? `I slot ${String(of)}`
        : `I ${op} ${[0, 1, 2].map((index) => of[index] ?? 0).join(' ')}`,
  ),
  'RATES 0',
  'RATES 1',
  `REACH ${text(reach[0])} ${text(reach[1])}`,
];

const typescriptLines = (name: string, { slots, program, reach }: Case): string[] => {
  const words = programOf(program);
  const registers = evaluateScalarProgram(words, slots);
  const { held, failed } = searchReach((share) => share < reach[0] || share >= reach[1]);
  return [
    `T ${name}`,
    ...[0, 1].flatMap((slot) => [
      `U ${rateText(scalarRates(words, registers, slot, 'up'))}`,
      `D ${rateText(scalarRates(words, registers, slot, 'down'))}`,
    ]),
    `H ${text(held)} ${failed === undefined ? '-' : text(failed)}`,
  ];
};

const corpora = [{ name: 'base', seed: 20_261_229, count: 600 }] as const;

describe('Rates differential (Lean goldens)', () => {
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
    });

    // `pull_push` has the two sweeps equal where every step has slopes; this holds the code's two to each other.
    it(`should give backwards what both sides give forwards on the ${corpus.name} corpus`, () => {
      let compared = 0;
      for (const { slots, program } of cases) {
        const words = programOf(program);
        const registers = evaluateScalarProgram(words, slots);
        const sides = [0, 1].map((slot) => [
          scalarRates(words, registers, slot, 'up'),
          scalarRates(words, registers, slot, 'down'),
        ]);
        for (const register of program.keys()) {
          const weights = new Float64Array(program.length);
          weights[register] = 1;
          const pulled = pullScalarRates(words, registers, weights, slots.length);
          for (const [slot, rate] of pulled.entries()) {
            if (!Number.isNaN(rate)) {
              compared += 1;
              expect(sides[slot]!.map((side) => side[register]! + 0)).toEqual([rate + 0, rate + 0]);
            }
          }
        }
      }
      expect(compared).toBeGreaterThan(cases.length);
    });
  }
});

describe('slopes that are not in the model', () => {
  const points: Partial<Record<ScalarRegisterOp, ReadonlyArray<readonly number[]>>> = {
    sqrt: [[0.3], [4]],
    sin: [[0], [1.1], [-2.5]],
    cos: [[0.4], [3]],
    tan: [[0.4], [2.5]],
    asin: [[-0.7], [0.2]],
    acos: [[-0.7], [0.2]],
    atan: [[-3], [0.2]],
    atan2: [
      [1, 2],
      [-1, -2],
      [0, 2],
      [2, 0],
    ],
    pow: [
      [2, 3],
      [0.5, -1.5],
      [3, 0],
    ],
    exp: [[-1], [2]],
    log: [[0.2], [5]],
  };

  it('should cover every instruction that the model leaves out', () => {
    const inModel = new Set<string>(['const', 'slot', ...modelled]);
    expect(Object.keys(points).toSorted()).toEqual(scalarOps.filter((op) => !inModel.has(op)).toSorted());
  });

  it.each(Object.entries(points).flatMap(([op, list]) => list.map((at) => [op as ScalarRegisterOp, at] as const)))(
    '%s at %j',
    (op, at) => {
      const program = programOf([...at.map((_, index) => ['slot', index] as const), [op, [...at.keys()]]]);
      const evaluator = createScalarEvaluator({ program, slots: at });
      const registers = Float64Array.from(evaluator.registers);
      for (const slot of at.keys()) {
        const moved = (by: number): number => evaluateScalarProgram(program, at.with(slot, at[slot]! + by)).at(-1)!;
        const step = 1e-3;
        const difference = (8 * (moved(step) - moved(-step)) - (moved(2 * step) - moved(-2 * step))) / (12 * step);
        for (const side of ['up', 'down'] as const) {
          expect(scalarRates(program, registers, slot, side).at(-1)).toBeCloseTo(difference, 8);
        }
      }
    },
  );
});
