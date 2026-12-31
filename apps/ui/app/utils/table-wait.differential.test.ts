// @vitest-environment node
/**
 * Differential test of a drag's wait for a table against the Lean model `specs/lean/TableWait.lean`.
 *
 * The corpus is regenerated from its seed and compared with the committed `specs/lean/corpus/base.trace`; the TypeScript
 * then answers every event, and its lines must equal the Lean goldens `base.expected`. `ui:formal:lean` regenerates the
 * goldens and fails on stale ones, so this test needs no Lean. `FORMAL_UPDATE=1` rewrites the trace, and
 * `node tools/formal/src/cli.ts update apps/ui` the goldens; the oracle's header is the line-format reference.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { nextTableWait, tableWaitAfterLoad, tableWaitLimit } from '#utils/table-wait.js';
import type { TableWait } from '#utils/table-wait.js';

const corpusFile = (extension: string): string =>
  fileURLToPath(new URL(`../../specs/lean/corpus/base.${extension}`, import.meta.url));
const updating = process.env['FORMAL_UPDATE'] === '1';

/** A linear congruential generator (Numerical Recipes); a new one rewrites the corpus. */
const randomOf = (seed: number) => {
  let state = seed;
  return (): number => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
};

type GestureEvent = 'load' | Readonly<{ now: number; isOwed: boolean }>;

const generate = (seed: number, count: number): GestureEvent[][] => {
  const random = randomOf(seed);
  const pick = (values: readonly number[]): number => values[Math.floor(random() * values.length)]!;
  return Array.from({ length: count }, () => {
    let now = Math.floor(random() * 5000);
    const owedShare = pick([0, 0.7, 0.95, 1]);
    return Array.from({ length: 4 + Math.floor(random() * 12) }, (): GestureEvent => {
      if (random() < 0.15) {
        return 'load';
      }
      // Steps that land just short of the limit, on it and past it, as well as those of a drag.
      now += pick([0, 16, 80, 984, 1000, 1999, 2000, 2001]);
      return { now, isOwed: random() < owedShare };
    });
  });
};

const gestures = generate(20_261_231, 400);
const traceLines = gestures.flatMap((events, index) => [
  `T g${index}`,
  ...events.map((event) => (event === 'load' ? 'L' : `F ${event.now} ${event.isOwed ? 1 : 0}`)),
]);
const waitText = (wait: TableWait): string => (wait === undefined ? 'idle' : String(wait));

const typescriptLines = (): string[] =>
  gestures.flatMap((events, index) => {
    let wait: TableWait;
    return [
      `T g${index}`,
      ...events.map((event) => {
        if (event === 'load') {
          wait = tableWaitAfterLoad(wait);
          return `L ${waitText(wait)}`;
        }
        const next = nextTableWait(wait, event);
        wait = next.wait;
        return `F ${next.isHeld ? 1 : 0} ${waitText(wait)}`;
      }),
    ];
  });

describe('TableWait differential (Lean goldens)', () => {
  it('should regenerate the committed corpus from its seed, for the limit the oracle has', () => {
    const text = `${traceLines.join('\n')}\n`;
    if (updating) {
      writeFileSync(corpusFile('trace'), text);
    }
    expect(tableWaitLimit).toBe(2000);
    expect(text).toBe(readFileSync(corpusFile('trace'), 'utf8'));
  });

  it.skipIf(updating)('should match the Lean goldens', () => {
    const lean = readFileSync(corpusFile('expected'), 'utf8').split('\n').filter(Boolean);
    expect(typescriptLines()).toEqual(lean);
    // The corpus reaches a wait that runs out and what follows it.
    expect(lean.filter((line) => line === 'F 0 over').length).toBeGreaterThan(100);
  });
});
