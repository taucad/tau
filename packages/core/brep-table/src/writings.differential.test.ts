// @vitest-environment node
/**
 * Differential test of how one surface reads in another writing of it against the Lean model `specs/lean/Writings.lean`.
 *
 * The corpus is regenerated from its seed and compared with the committed `specs/lean/corpus/writings.trace`; the
 * TypeScript then answers every question, and its lines must equal the Lean goldens `writings.expected`.
 * `brep-table-core:formal:lean` regenerates the goldens and fails on stale ones, so this test needs no Lean.
 * `FORMAL_UPDATE=1` rewrites the trace, and `node tools/formal/src/cli.ts update packages/core/brep-table` the goldens;
 * the oracle's header is the line-format reference. The numbers are small dyadic fractions, so the doubles are exact.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { isSameOutside, roundMap, senseOf } from '#writings.js';
import type { ParameterMap } from '#writings.js';

const corpusFile = (extension: string): string =>
  fileURLToPath(new URL(`../specs/lean/corpus/writings.${extension}`, import.meta.url));
const isUpdating = process.env['FORMAL_UPDATE'] === '1';
/** What every number of a line is divided by. */
const unit = 8;

/** A linear congruential generator (Numerical Recipes); a new one rewrites the corpus. */
const randomOf = (seed: number) => {
  let state = seed;
  return (): number => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
};

const generate = (seed: number): string[] => {
  const random = randomOf(seed);
  const whole = (reach: number): number => Math.floor(random() * (2 * reach + 1)) - reach;
  const places = Array.from({ length: 200 }, () =>
    [
      'P',
      unit,
      random() < 0.5 ? unit : -unit,
      whole(50),
      whole(80),
      1 + Math.abs(whole(16)),
      whole(50),
      whole(80),
    ].join(' '),
  );
  // Every pair of flags for each map, one without a turn among them.
  const outsides = Array.from({ length: 100 }, () => [
    whole(9),
    whole(9),
    whole(40),
    whole(9),
    whole(9),
    whole(40),
  ]).flatMap((map) => ['0 0', '0 1', '1 0', '1 1'].map((flags) => `O ${unit} ${map.join(' ')} ${flags}`));
  return ['T places', ...places, 'T outsides', ...outsides];
};

/** A fraction as the oracle prints it. */
const fractionOf = (value: number): string => {
  let [numerator, denominator] = [value, 1];
  while (!Number.isInteger(numerator)) {
    [numerator, denominator] = [numerator * 2, denominator * 2];
  }
  return denominator === 1 ? String(numerator + 0) : `${numerator}/${denominator}`;
};

const answer = (line: string): string => {
  const [command, ...words] = line.split(' ');
  const [, ...numbers] = words.map((word) => Number(word) / unit);
  if (command === 'P') {
    const [sense, turn, along, scale, u, v] = numbers as [number, number, number, number, number, number];
    const [xu, yu, du, xv, yv, dv] = roundMap({ sense, turn, along, scale });
    return `P ${fractionOf(xu * u + yu * v + du)} ${fractionOf(xv * u + yv * v + dv)}`;
  }
  if (command === 'O') {
    const map = numbers.slice(0, 6) as unknown as ParameterMap;
    const [reversed, twin] = words.slice(7).map(Number) as [number, number];
    return `O ${senseOf(map)} ${isSameOutside(map, reversed, twin) ? 1 : 0}`;
  }
  return line;
};

describe('two writings of a surface (Lean goldens)', () => {
  const trace = generate(20_270_104);

  it('should ask what the committed corpus asks', () => {
    if (isUpdating) {
      writeFileSync(corpusFile('trace'), `${trace.join('\n')}\n`);
    }
    expect(readFileSync(corpusFile('trace'), 'utf8')).toBe(`${trace.join('\n')}\n`);
  });

  it.skipIf(isUpdating)('should answer as the model does', () => {
    const goldens = readFileSync(corpusFile('expected'), 'utf8').trimEnd().split('\n');
    expect(trace.map((line) => answer(line))).toEqual(goldens);
  });
});
