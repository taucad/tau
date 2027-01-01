// @vitest-environment node
/**
 * Differential test of which two writings of a plane are one face against the Lean model `specs/lean/Writings.lean`.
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

import { isSameSide, senseOf } from '#writings.js';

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
  const normal = (): number[] => [whole(20), whole(20), whole(20)];
  // Every pair of flags for each pair of normals: the same one, its opposite, and another.
  return [
    'T sides',
    ...Array.from({ length: 150 }, (_, index) => {
      const own = normal();
      return [...own, ...(index % 3 === 2 ? normal() : own.map((value) => (index % 3 === 0 ? value : 0 - value)))];
    }).flatMap((normals) => ['0 0', '0 1', '1 0', '1 1'].map((flags) => `O ${unit} ${normals.join(' ')} ${flags}`)),
  ];
};

const answer = (line: string): string => {
  const [command, , ...words] = line.split(' ');
  if (command !== 'O') {
    return line;
  }
  const [x, y, z, u, v, w, reversed, twin] = words.map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const sense = senseOf((x / unit) * (u / unit) + (y / unit) * (v / unit) + (z / unit) * (w / unit));
  return `O ${sense} ${isSameSide(sense, reversed === 1, twin === 1) ? 1 : 0}`;
};

describe('two writings of a plane (Lean goldens)', () => {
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
