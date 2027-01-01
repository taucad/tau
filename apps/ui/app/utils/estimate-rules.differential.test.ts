// @vitest-environment node
/**
 * Differential test of when a drag may be estimated against the Lean model `specs/lean/Estimate.lean`.
 *
 * The corpus is regenerated from its seed and compared with the committed `specs/lean/corpus/estimates.trace`; the
 * TypeScript then answers every question, and its lines must equal the Lean goldens `estimates.expected`.
 * `ui:formal:lean` regenerates the goldens and fails on stale ones, so this test needs no Lean. `FORMAL_UPDATE=1`
 * rewrites the trace, and `node tools/formal/src/cli.ts update apps/ui` the goldens; the oracle's header is the
 * line-format reference.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { answersTogether, estimatedParameter, isEstimable } from '#utils/estimate-rules.js';

const corpusFile = (extension: string): string =>
  fileURLToPath(new URL(`../../specs/lean/corpus/estimates.${extension}`, import.meta.url));
const updating = process.env['FORMAL_UPDATE'] === '1';

/** A linear congruential generator (Numerical Recipes); a new one rewrites the corpus. */
const randomOf = (seed: number) => {
  let state = seed;
  return (): number => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
};

const listText = (list: ReadonlyArray<string | number>): string => (list.length === 0 ? '-' : list.join(','));
const listOf = (text: string): string[] => (text === '-' ? [] : text.split(','));

const generate = (seed: number): string[] => {
  const random = randomOf(seed);
  const whole = (below: number): number => Math.floor(random() * below);
  const times = <Value>(count: number, make: () => Value): Value[] => Array.from({ length: count }, make);
  // Mostly the one parameter: two of them are the end of an estimate.
  const pointer = (): number => (random() < 0.9 ? 1 : 2);
  const drags = times(500, () => {
    const shown = times(whole(4), () => (random() < 0.9 ? 7 : 8));
    const changed = times(whole(4), () => listText(times(whole(3), pointer)));
    const firstOrder = [1, 2].filter(() => random() < 0.8);
    const refused = random() < 0.1 ? 1 : 0;
    return `E 7 ${listText(shown)} ${refused} ${listText(firstOrder)} ${changed.join(' ')}`.trimEnd();
  });
  const samples = times(500, () => {
    const answers = times(1 + whole(8), () => `${whole(21) - 10}:${random() < 0.8 ? 0 : 1 + whole(2)}`);
    return `S 1 ${whole(31) - 15} ${listText(times(whole(3), pointer))} ${answers.join(' ')}`;
  });
  return ['T drags', ...drags, 'T samples', ...samples];
};

const answerTo = (line: string): string => {
  const [kind, ...rest] = line.split(' ');
  if (kind === 'E') {
    const [newest, shown, refused, firstOrder, ...changed] = rest;
    const pointer = estimatedParameter({
      newest,
      shown: listOf(shown!),
      isRefused: refused === '1',
      changed: changed.map((list) => listOf(list)),
      isFirstOrder: (other) => listOf(firstOrder!).includes(other),
    });
    return `E ${pointer ?? '-'}`;
  }
  if (kind === 'S') {
    const [pointer, value, changed, ...texts] = rest;
    const answers = texts.map((text) => {
      const [at, structure] = text.split(':');
      return { value: Number(at), structure: structure! };
    });
    const isAllowed = isEstimable(pointer!, { value: Number(value), changed: listOf(changed!) }, answers);
    return `S ${answersTogether(answers)} ${isAllowed ? 1 : 0}`;
  }
  return line;
};

describe('Estimate differential (Lean goldens)', () => {
  const trace = generate(20_261_231);

  it('should regenerate the committed corpus from its seed', () => {
    const text = `${trace.join('\n')}\n`;
    if (updating) {
      writeFileSync(corpusFile('trace'), text);
    }
    expect(text).toBe(readFileSync(corpusFile('trace'), 'utf8'));
  });

  it.skipIf(updating)('should match the Lean goldens', () => {
    const lean = readFileSync(corpusFile('expected'), 'utf8').split('\n').filter(Boolean);
    expect(trace.map((line) => answerTo(line))).toEqual(lean);
    // The corpus reaches both answers of both rules, also with answers of another structure left out of the run.
    expect(lean.filter((line) => line === 'E 1').length).toBeGreaterThan(50);
    expect(lean.filter((line) => line === 'E -').length).toBeGreaterThan(50);
    expect(lean.filter((line) => line.startsWith('S') && line.endsWith('1')).length).toBeGreaterThan(50);
    expect(lean.filter((line) => line.startsWith('S') && line.endsWith('0')).length).toBeGreaterThan(50);
  });
});
