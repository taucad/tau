// @vitest-environment node
/**
 * `placeVertex` against the Lean model `specs/lean/VertexOwner.lean`: every case of up to two points and two planes.
 * `brep-lift-core:formal:lean` writes the goldens and fails on stale ones, so this test needs no Lean.
 */
import { describe, expect, it } from 'vitest';

import { committedTrace, goldensOf, isUpdating } from '#oracle.test-support.js';
import { placeVertex } from '#owner.js';
import type { Placement, VertexFacts } from '#owner.js';

const bits = ['00', '01', '10', '11'] as const;
const lists: ReadonlyArray<readonly string[]> = [
  [],
  ...bits.map((a) => [a]),
  ...bits.flatMap((a) => bits.map((b) => [a, b])),
];
const sorts = bits.flatMap((a) => [`${a}0`, `${a}1`]);
const planeLists: ReadonlyArray<readonly string[]> = [
  [],
  ...sorts.map((a) => [a]),
  ...sorts.flatMap((a) => sorts.map((b) => [a, b])),
];
const cases = (['one', 'several', 'line'] as const).flatMap((faces) =>
  lists.flatMap((points) => planeLists.map((planes) => ({ faces, points, planes }))),
);
const listText = (list: readonly unknown[]): string => (list.length > 0 ? list.join(',') : '-');

const factsOf = ({ faces, points, planes }: (typeof cases)[number]): VertexFacts => ({
  faces,
  points: points.map((item) => ({ isOwn: item.startsWith('1'), holds: item.endsWith('1') })),
  planes: planes.map((item) => ({
    isOwn: item.startsWith('1'),
    isDiameter: item[1] === '1',
    isReplaced: item.endsWith('1'),
  })),
});
const answerOf = (placed: Placement): string => {
  const used = placed.by === 'point' ? [placed.at] : 'planes' in placed ? placed.planes : [];
  return `P ${placed.by} ${listText(used)} ${listText('marks' in placed ? placed.marks : [])}`;
};

describe('what places a vertex (Lean goldens)', () => {
  it('should hold every case of the committed trace', () => {
    const lines = cases.map(({ faces, points, planes }) => `V ${faces} ${listText(points)} ${listText(planes)}`);
    expect(committedTrace('owner', lines)).toEqual(lines);
  });

  it.skipIf(isUpdating)('should decide as the model does', () => {
    expect(cases.map((item) => answerOf(placeVertex(factsOf(item))))).toEqual(goldensOf('owner'));
  });
});
