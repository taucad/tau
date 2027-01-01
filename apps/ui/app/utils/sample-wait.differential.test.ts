// @vitest-environment node
/**
 * Differential test of the order in which a drag sample's wait is decided, against the Lean model
 * `specs/lean/SampleWait.lean`. The corpus is every case there is, and an answer says how often the sample was planned.
 *
 * `ui:formal:lean` regenerates the goldens and fails on stale ones, so this test needs no Lean. `FORMAL_UPDATE=1`
 * rewrites the trace, and `node tools/formal/src/cli.ts update apps/ui` the goldens; the header of `TableWaitOracle.lean`
 * is the line-format reference.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isSampleHeld } from '#utils/sample-wait.js';
import type { SampleWaitFacts } from '#utils/sample-wait.js';

const corpusFile = (extension: string): string =>
  fileURLToPath(new URL(`../../specs/lean/corpus/sample-waits.${extension}`, import.meta.url));
const updating = process.env['FORMAL_UPDATE'] === '1';

const awaits: Readonly<Record<string, SampleWaitFacts['awaited']>> = { n: undefined, c: 'check', p: 'program' };
const bits = [0, 1];
const trace = [
  'T waits',
  ...Object.keys(awaits).flatMap((awaited) =>
    bits.flatMap((scrubbed) =>
      bits.flatMap((drawn) => bits.map((expected) => `H ${awaited} ${scrubbed} ${drawn} ${expected}`)),
    ),
  ),
];

const answerTo = (line: string): string => {
  const [kind, awaited, scrubbed, drawn, expected] = line.split(' ');
  if (kind !== 'H') {
    return line;
  }
  let plans = 0;
  const planned = (answer: string | undefined) => (): boolean => {
    plans += 1;
    return answer === '1';
  };
  const isHeld = isSampleHeld({
    awaited: awaits[awaited!],
    isScrubbed: scrubbed === '1',
    isDrawn: planned(drawn),
    isDrawExpected: planned(expected),
  });
  return `H ${Number(isHeld)} ${plans}`;
};

describe('SampleWait differential (Lean goldens)', () => {
  it('should have every case in the committed corpus', () => {
    const text = `${trace.join('\n')}\n`;
    if (updating) {
      writeFileSync(corpusFile('trace'), text);
    }
    expect(text).toBe(readFileSync(corpusFile('trace'), 'utf8'));
  });

  it.skipIf(updating)('should match the Lean goldens', () => {
    const lean = readFileSync(corpusFile('expected'), 'utf8').split('\n').filter(Boolean);
    expect(trace.map((line) => answerTo(line))).toEqual(lean);
  });
});
