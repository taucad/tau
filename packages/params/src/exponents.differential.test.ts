// @vitest-environment node
/**
 * Differential test of the solver for units against the Lean model `specs/lean/Exponents.lean` (FM-R10).
 *
 * The corpus is regenerated from its seed and byte-compared with the committed trace; the solver then takes in the same
 * equations and answers the same questions, and its lines must equal the Lean goldens. `FORMAL_UPDATE=1` rewrites the
 * trace; the oracle's header is the line format.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createExponents, fraction, plus, powerOfUnknown, settled } from '#exponents.js';
import type { Form, Fraction } from '#exponents.js';

const corpusFile = fileURLToPath(new URL('../specs/lean/corpus/exponents.trace', import.meta.url));
const updating = process.env['FORMAL_UPDATE'] === '1';

const textOf = ({ top, bottom }: Fraction): string => (bottom === 1n ? String(top) : `${top}/${bottom}`);
const formText = ({ parts, constant }: Form): string =>
  [...parts.map(([unknown, factor]) => `${unknown}*${textOf(factor)}`), textOf(constant)].join(' ');

// ponytail: a Lehmer generator; a new one rewrites the corpus.
const randomOf = (seed: number) => {
  let state = seed;
  return (below: number): number => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
};

type Case = Readonly<{ equations: readonly Form[]; questions: readonly Form[] }>;

const generate = (seed: number, count: number): Case[] => {
  const below = randomOf(seed);
  const factor = (): Fraction => fraction(below(9) - 4, [1, 1, 1, 2, 3][below(5)] ?? 1);
  const form = (size: number, unknowns: number): Form => {
    let sum = settled(factor());
    for (let index = 0; index < size; index++) {
      sum = plus(sum, factor(), powerOfUnknown(below(unknowns)));
    }
    return sum;
  };
  return Array.from({ length: count }, () => {
    const unknowns = 2 + below(5);
    return {
      equations: Array.from({ length: below(unknowns + 3) }, () => form(1 + below(3), unknowns)),
      questions: [
        ...Array.from({ length: unknowns }, (_, unknown) => powerOfUnknown(unknown)),
        form(2, unknowns),
        form(3, unknowns),
      ],
    };
  });
};

const cases = generate(20_261_229, 2000);

describe('Exponents differential (Lean goldens)', () => {
  it('should regenerate the committed corpus', () => {
    const text = `${cases
      .flatMap(({ equations, questions }, index) => [
        `T e${index}`,
        ...equations.map((form) => `EQ ${formText(form)}`),
        ...questions.map((form) => `POWER ${formText(form)}`),
      ])
      .join('\n')}\n`;
    if (updating) {
      writeFileSync(corpusFile, text);
    }

    expect(text).toBe(readFileSync(corpusFile, 'utf8'));
  });

  it.skipIf(updating)('should match the Lean goldens', () => {
    const lean = readFileSync(corpusFile.replace('.trace', '.expected'), 'utf8').split('\n').filter(Boolean);
    const typescript = cases.flatMap(({ equations, questions }, index) => {
      const system = createExponents();
      return [
        `T e${index}`,
        ...equations.map((form) => (system.take(form) ? 'E taken' : 'E clash')),
        ...questions.map((form) => {
          const power = system.powerOf(form);
          return `P ${power ? textOf(power) : 'open'}`;
        }),
      ];
    });

    expect(typescript).toEqual(lean);
  });
});
