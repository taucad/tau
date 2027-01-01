/** What the tests against the Lean models of `specs/lean` share: `LiftOracle.lean` holds the line format. */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const corpusDirectory = fileURLToPath(new URL('../specs/lean/corpus/', import.meta.url));

/** Whether the traces are written anew, before the oracle has answered them. */
export const isUpdating = process.env['FORMAL_UPDATE'] === '1';

/**
 * The committed trace of a corpus; with `FORMAL_UPDATE=1` it is written first.
 * @param name - The corpus.
 * @param lines - The lines it should have.
 * @returns The lines it has.
 */
export const committedTrace = (name: string, lines: readonly string[]): string[] => {
  const file = `${corpusDirectory}${name}.trace`;
  if (isUpdating) {
    writeFileSync(file, `${lines.join('\n')}\n`);
  }
  return readFileSync(file, 'utf8').split('\n').filter(Boolean);
};

/**
 * What the model answers to a corpus.
 * @param name - The corpus.
 * @returns The lines.
 */
export const goldensOf = (name: string): string[] =>
  readFileSync(`${corpusDirectory}${name}.expected`, 'utf8').split('\n').filter(Boolean);

/**
 * A number as the oracle reads it: exact for a short dyadic fraction.
 * @param value - The number.
 * @returns Its numerator and denominator.
 */
export const fractionOf = (value: number): string => {
  let denominator = 1;
  while (!Number.isInteger(value * denominator)) {
    denominator *= 2;
  }
  return `${String(value * denominator + 0)}/${String(denominator)}`;
};

/* eslint-disable no-bitwise -- mulberry32 is bit mixing */
/**
 * Random numbers that are the same in every run: mulberry32; a new generator rewrites the corpora.
 * @param seed - The seed.
 * @returns A function that gives the next number, from 0 up to 1.
 */
export const randomOf = (seed: number): (() => number) => {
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
