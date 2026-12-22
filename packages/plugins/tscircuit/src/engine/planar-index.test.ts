import { describe, expect, it, vi } from 'vitest';

import type { Box } from '#engine/planar-index.js';
import { BoxIndex, ContourIndex, PairMap, distanceToSegment, gathered } from '#engine/planar-index.js';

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

describe('BoxIndex', () => {
  it('should find the owners a search of every box finds', () => {
    const random = randomOf(5);
    const boxOf = (size: number): Box => {
      const [x, y] = [random() * 30 - 15, random() * 30 - 15];
      return [x, y, x + random() * size, y + random() * size];
    };
    const owned = Array.from({ length: 200 }, (_, index) => [boxOf(index % 10 === 0 ? 12 : 1.5), boxOf(0.5)]);
    const index = new BoxIndex();
    for (const [owner, boxes] of owned.entries()) {
      index.add(owner, boxes);
    }
    for (const margin of [0, 0.4]) {
      for (let query = 0; query < 200; query++) {
        const [x0, y0, x1, y1] = boxOf(3);
        const met = owned.flatMap((boxes, owner) =>
          boxes.some(
            (box) => box[0] <= x1 + margin && box[2] >= x0 - margin && box[1] <= y1 + margin && box[3] >= y0 - margin,
          )
            ? [owner]
            : [],
        );
        expect([...index.meeting([[x0, y0, x1, y1]], margin)].toSorted((a, b) => a - b)).toEqual(met);
      }
    }
  });
});

describe('gathered', () => {
  it('should gather what is linked through others, in order', () => {
    const links = new Map([
      [1, [4]],
      [2, [5]],
      [3, [4]],
      [5, [0]],
    ]);
    expect(gathered(7, (index) => links.get(index) ?? [])).toEqual([[0, 2, 5], [1, 3, 4], [6]]);
  });
});
