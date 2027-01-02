// @vitest-environment node
/**
 * Differential test of how deep a header is nested against the Lean model `specs/lean/Nesting.lean`.
 *
 * The corpus is regenerated from its seed and compared with the committed `specs/lean/corpus/nesting.trace`; the
 * TypeScript then answers every question, and its lines must equal the Lean goldens `nesting.expected`.
 * `brep-table-core:formal:lean` regenerates the goldens and fails on stale ones, so this test needs no Lean.
 * `FORMAL_UPDATE=1` rewrites the trace, and `node tools/formal/src/cli.ts update packages/core/brep-table` the goldens;
 * the oracle's header is the line-format reference.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { isNestedDeeper } from '#nesting.js';

const corpusFile = (extension: string): string =>
  fileURLToPath(new URL(`../specs/lean/corpus/nesting.${extension}`, import.meta.url));
const isUpdating = process.env['FORMAL_UPDATE'] === '1';

/** A linear congruential generator (Numerical Recipes); a new one rewrites the corpus. */
const randomOf = (seed: number) => {
  let state = seed;
  return (): number => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
};

/** Trees of up to seven levels, and for each every limit round its depth. */
const generate = (seed: number): string[] => {
  const random = randomOf(seed);
  const tree = (levels: number): string => {
    const inner = levels === 0 ? 0 : Math.floor(random() * 4);
    return `(${Array.from({ length: inner }, () => tree(levels - 1)).join('')})`;
  };
  return [
    'T nesting',
    ...Array.from({ length: 60 }, (_, index) => tree(index % 7)).flatMap((text) =>
      Array.from({ length: 9 }, (_, most) => `N ${most} ${text}`),
    ),
  ];
};

/** The tree as JSON: lists and objects in turn, with values beside them that hold nothing. */
const valueOf = (text: string): unknown => {
  const open: unknown[][] = [[]];
  for (const character of text) {
    if (character === '(') {
      open.push([]);
    } else {
      const inner = open.pop()!;
      const entries = [0, ...inner, null, 'text'];
      open.at(-1)!.push(open.length % 2 === 0 ? entries : Object.fromEntries(entries.entries()));
    }
  }
  return open[0]![0];
};

const answer = (line: string): string => {
  const [command, most, tree] = line.split(' ');
  return command === 'N' ? `N ${isNestedDeeper(valueOf(tree!), Number(most)) ? 1 : 0}` : line;
};

describe('how deep a header is nested (Lean goldens)', () => {
  const trace = generate(20_270_105);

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
