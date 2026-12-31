// @vitest-environment node
/**
 * Differential test of the composition and joint rules against the Lean models `specs/lean/Usd.lean` and
 * `specs/lean/UsdJoints.lean`.
 *
 * The corpus is regenerated from its seed and byte-compared with the committed trace; the rules then answer every
 * question, and their lines must equal the Lean golden. `usd:formal:lean` regenerates the golden with the oracle and
 * fails on a stale one, so this test needs no Lean. `FORMAL_UPDATE=1` rewrites the trace; the oracle's header is the
 * line format. Every number is a small dyadic fraction, so the doubles are exact.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { applyListOp, arcOrder, compareArcs } from '#composition.js';
import type { ArcPlace } from '#composition.js';
import { jointPositions, jointsBelow } from '#joint-rules.js';
import type { JointLink } from '#joint-rules.js';
import type { ListOp } from '#usda-layer.js';

const corpusDirectory = fileURLToPath(new URL('../specs/lean/corpus/', import.meta.url));
const updating = process.env['FORMAL_UPDATE'] === '1';

// ponytail: mulberry32; a new generator rewrites the corpus.
/* oxlint-disable no-bitwise -- mulberry32 is bit mixing */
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
/* oxlint-enable no-bitwise -- end of mulberry32 */

type Item = Readonly<{ key: string; mark: string }>;
type Case = Readonly<{
  joints: readonly JointLink[];
  arcs: readonly [ArcPlace, ArcPlace];
  weaker: readonly Item[];
  edits: ListOp<Item>;
}>;

const generate = (seed: number, count: number): Case[] => {
  const random = randomOf(seed);
  const below = (n: number): number => Math.floor(random() * n);
  const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;
  let marks = 0;
  const items = (most: number): Item[] =>
    Array.from({ length: below(most + 1) }, () => {
      marks += 1;
      return { key: pick(['a', 'b', 'c', 'd', 'e']), mark: String(marks) };
    });
  const place = (): ArcPlace => ({ arc: pick(arcOrder), depth: below(3), order: below(3) });
  return Array.from({ length: count }, (): Case => {
    marks = 0;
    const size = 1 + below(6);
    // Links go mostly to an earlier joint, so that circles are there but are not all there is.
    const link = (at: number): number => (random() < 0.8 && at > 0 ? below(at) : below(size));
    const joints = Array.from({ length: size }, (_, at): JointLink => {
      const [isLed, isCarried] = [random() < 0.6, random() < 0.7];
      return {
        own: (below(17) - 8) / 2,
        ...(isLed ? { follows: { leader: link(at), ratio: pick([-2, -1, -0.5, 0, 0.5, 1, 2]) } } : {}),
        ...(isCarried ? { below: link(at) } : {}),
      };
    });
    const weaker = items(5).filter(({ key }, at, all) => all.findIndex((one) => one.key === key) === at);
    const edits: ListOp<Item> =
      random() < 0.15
        ? { explicit: items(4) }
        : Object.fromEntries(
            (['delete', 'add', 'prepend', 'append', 'reorder'] as const).flatMap((edit) =>
              random() < 0.45 ? [[edit, items(3)]] : [],
            ),
          );
    return { joints, arcs: [place(), place()], weaker, edits };
  });
};

const number = (value: number): string => {
  let denominator = 1;
  while (!Number.isInteger(value * denominator)) {
    denominator *= 2;
  }
  return `${String(value * denominator + 0)}/${String(denominator)}`;
};
const list = (items: readonly Item[] | undefined): string =>
  items && items.length > 0 ? items.map(({ key, mark }) => `${key}:${mark}`).join(',') : '.';
const arc = (place: ArcPlace): string => `${arcOrder.indexOf(place.arc)} ${place.depth} ${place.order}`;

const traceLines = ({ joints, arcs, weaker, edits }: Case, name: number): string[] => [
  `T ${name}`,
  ...joints.map(
    ({ own, follows, below }) =>
      `J ${number(own)} ${follows?.leader ?? '-'} ${number(follows?.ratio ?? 0)} ${below ?? '-'}`,
  ),
  'POSITIONS',
  ...joints.map((_, at) => `BELOW ${at}`),
  'BELOW -',
  `ARC ${arc(arcs[0])} ${arc(arcs[1])}`,
  `LIST ${list(weaker)} ${edits.explicit ? list(edits.explicit) : '-'} ${(['delete', 'add', 'prepend', 'append', 'reorder'] as const).map((edit) => list(edits[edit])).join(' ')}`,
];

const typescriptLines = ({ joints, arcs, weaker, edits }: Case, name: number): string[] => {
  const { positions, goesRound } = jointPositions(joints);
  const way = compareArcs(arcs[0], arcs[1]);
  return [
    `T ${name}`,
    `P ${goesRound ? 1 : 0} ${positions.map((one) => number(one)).join(' ')}`,
    ...[...joints.keys(), undefined].map((start) => `B ${jointsBelow(joints, start)?.join(',') ?? 'round'}`),
    `A ${way < 0 ? '<' : way > 0 ? '>' : '='}`,
    `L ${list(applyListOp(weaker, edits, ({ key }) => key))}`,
  ];
};

describe('USD rules differential (Lean goldens)', () => {
  const cases = generate(20_261_231, 500);

  it('regenerates the committed corpus', () => {
    const trace = `${cases.flatMap((one, at) => traceLines(one, at)).join('\n')}\n`;
    const path = `${corpusDirectory}base.trace`;
    if (updating) {
      writeFileSync(path, trace);
    }
    expect(trace).toBe(readFileSync(path, 'utf8'));
  });

  it('decides what the models decide', () => {
    const golden = readFileSync(`${corpusDirectory}base.expected`, 'utf8').trimEnd().split('\n');
    expect(cases.flatMap((one, at) => typescriptLines(one, at))).toEqual(golden);
    // The corpus must hold what the rules are about.
    expect(golden.filter((line) => line.startsWith('P 1')).length).toBeGreaterThan(50);
    expect(golden.filter((line) => line === 'B round').length).toBeGreaterThan(50);
  });
});
