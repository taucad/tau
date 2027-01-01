// @vitest-environment node
/**
 * Differential test of the count's buckets, its differences and its allowance against the Lean model `specs/lean/ReleaseCheck.lean`.
 *
 * The corpus is regenerated from its seed and compared with the committed `specs/lean/corpus/release-checks.trace`; the
 * TypeScript then answers every question, and its lines must equal the Lean goldens `release-checks.expected`.
 * `ui:formal:lean` regenerates the goldens and fails on stale ones, so this test needs no Lean. `FORMAL_UPDATE=1`
 * rewrites the trace, and `node tools/formal/src/cli.ts update apps/ui` the goldens; the oracle's header is the
 * line-format reference.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { allowanceLimit, allowanceWindow, bucketOf, differenceOf, spendAllowance } from '#utils/release-check-rules.js';
import type { ComparedSize, SendAllowance } from '#utils/release-check-rules.js';

const corpusFile = (extension: string): string =>
  fileURLToPath(new URL(`../../specs/lean/corpus/release-checks.${extension}`, import.meta.url));
const updating = process.env['FORMAL_UPDATE'] === '1';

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
  const whole = (below: number): number => Math.floor(random() * below);
  const values = Array.from({ length: 500 }, () => {
    const edges = [...new Set(Array.from({ length: whole(7) }, () => whole(30)))].sort((a, b) => a - b);
    return `B ${random() < 0.05 ? '-' : whole(32)} ${edges.length === 0 ? '-' : edges.join(',')}`;
  });
  const events = Array.from({ length: 200 }, () => {
    let now = whole(5000);
    // A page that loops, a person who releases often, and steps that end on an allowance's last moment and past it.
    const steps = [
      [0, 1, 100],
      [500, 2000, 4000],
      [0, 29_999, 30_000, 59_999, 60_000, 60_001],
    ][whole(3)]!;
    const times = Array.from({ length: 5 + whole(60) }, () => {
      now += steps[whole(steps.length)]!;
      return now;
    });
    return `A ${times.join(' ')}`;
  });
  const differences = Array.from({ length: 300 }, () => {
    const edges = [...new Set(Array.from({ length: 1 + whole(5) }, () => whole(30)))].sort((a, b) => a - b);
    const value = random() < 0.05 ? '-' : whole(32);
    return `D ${['n', 'a', 'd', 'd'][whole(4)]!} ${whole(2)} ${value} ${whole(12)} ${edges.join(',')}`;
  });
  return ['T values', ...values, 'T events', ...events, 'T differences', ...differences];
};

const answerTo = (line: string): string => {
  const [kind, ...rest] = line.split(' ');
  if (kind === 'B') {
    const [value, edges] = rest;
    return `B ${bucketOf(edges === '-' ? [] : edges!.split(',').map(Number), value === '-' ? Number.NaN : Number(value))}`;
  }
  if (kind === 'D') {
    const [outcome, other, value, least, edges] = rest;
    const outcomes: Record<string, ComparedSize['outcome']> = { n: 'no-claim', a: 'agrees', d: 'differs' };
    return `D ${differenceOf(edges!.split(',').map(Number), Number(least), {
      outcome: outcomes[outcome!]!,
      hasOtherFaces: other === '1',
      maxError: value === '-' ? Number.NaN : Number(value),
    })}`;
  }
  if (kind === 'A') {
    let allowance: SendAllowance;
    const sent = rest.map((time) => {
      const next = spendAllowance(allowance, Number(time));
      allowance = next.allowance;
      return next.isAllowed ? '1' : '0';
    });
    return `A ${sent.join(' ')}`;
  }
  return line;
};

describe('ReleaseCheck differential (Lean goldens)', () => {
  const trace = generate(20_270_101);

  it('should regenerate the committed corpus from its seed, for the allowance the oracle has', () => {
    const text = `${trace.join('\n')}\n`;
    if (updating) {
      writeFileSync(corpusFile('trace'), text);
    }
    expect([allowanceWindow, allowanceLimit]).toEqual([60_000, 20]);
    expect(text).toBe(readFileSync(corpusFile('trace'), 'utf8'));
  });

  it.skipIf(updating)('should match the Lean goldens', () => {
    const lean = readFileSync(corpusFile('expected'), 'utf8').split('\n').filter(Boolean);
    expect(trace.map((line) => answerTo(line))).toEqual(lean);
    // The corpus reaches an allowance that is used up, and one that starts anew after that.
    expect(lean.filter((line) => line.startsWith('A') && line.includes('0')).length).toBeGreaterThan(50);
    expect(lean.filter((line) => line.startsWith('A') && line.includes('0 1')).length).toBeGreaterThan(20);
  });
});
