import { describe, expect, it, vi } from 'vitest';

import { ContourIndex, PairMap, distanceToSegment } from '#engine/planar-index.js';

type Point = [number, number];

/** A repeatable stream of numbers in `[0, 1)`. */
const randomOf = (seed: number) => (): number => {
  // Park and Miller's minimal generator.
  seed = (seed * 48_271) % 2_147_483_647;
  return seed / 2_147_483_647;
};

const circle = (center: Point, radius: number, count: number): Point[] =>
  Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * 2 * Math.PI;
    return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
  });

const segmentsOf = (contours: readonly Point[][]): Array<[Point, Point]> =>
  contours.flatMap((contour) => contour.map((end, index): [Point, Point] => [contour.at(index - 1)!, end]));

const contours = [
  [
    [-20, -10],
    [20, -10],
    [20, 10],
    [-20, 10],
  ] satisfies Point[],
  ...Array.from({ length: 60 }, (_, index) => circle([(index % 12) * 3 - 16, Math.floor(index / 12) * 3 - 6], 1.1, 40)),
];

describe('ContourIndex', () => {
  const index = new ContourIndex(contours);
  const segments = segmentsOf(contours);
  const random = randomOf(7);
  // Anywhere around the region, and on its corners, where edges tie and the ray meets two of them.
  const points: Point[] = [
    ...Array.from({ length: 600 }, (): Point => [random() * 50 - 25, random() * 30 - 15]),
    ...contours.flat().filter((_, at) => at % 17 === 0),
  ];
  const nearestOf = ([x, y]: Point): number =>
    Math.min(...segments.map(([a, b]) => distanceToSegment(a[0], a[1], b[0], b[1], x, y)));

  it('should measure the distance a search of every edge measures, to the bit', () => {
    for (const point of points) {
      expect(index.distance(...point)).toBe(nearestOf(point));
    }
  });

  it('should answer the limit when no edge is nearer', () => {
    for (const point of points) {
      expect(index.distance(...point, 0.4)).toBe(Math.min(0.4, nearestOf(point)));
    }
  });

  it('should tell inside from outside as a ray across every edge does', () => {
    for (const [x, y] of points) {
      const crossings = segments.filter(
        ([[bx, by], [ax, ay]]) => ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax,
      );
      expect(index.contains(x, y)).toBe(crossings.length % 2 === 1);
    }
  });

  it('should visit few of the edges', () => {
    const hypot = vi.spyOn(Math, 'hypot');
    try {
      for (const point of points) {
        index.distance(...point);
      }
      expect(hypot.mock.calls.length).toBeLessThan((points.length * segments.length) / 20);
    } finally {
      hypot.mockRestore();
    }
  });

  it('should answer for a region without contours', () => {
    const empty = new ContourIndex([]);
    expect(empty.distance(0, 0, 3)).toBe(3);
    expect(empty.contains(0, 0)).toBe(false);
  });
});

describe('PairMap', () => {
  it('should hold what a map keyed by the pair as text holds, as it grows', () => {
    const random = randomOf(3);
    const map = new PairMap(4);
    const expected = new Map<string, number>();
    const pairs = Array.from({ length: 5000 }, (_, index) => {
      const pair: Point = [Math.round(random() * 90) - 45, (Math.round(random() * 90) - 45) * 1e6];
      map.set(...pair, index);
      expected.set(pair.join(','), index);
      return pair;
    });
    for (const pair of pairs) {
      expect(map.get(...pair)).toBe(expected.get(pair.join(',')));
    }
    expect(map.get(0.5, 0)).toBe(-1);
  });

  it('should take minus zero for zero', () => {
    const map = new PairMap();
    map.set(-0, 0, 4);
    expect(map.get(0, -0)).toBe(4);
  });
});
