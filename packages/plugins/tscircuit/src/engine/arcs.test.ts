// @vitest-environment node

import { describe, expect, it } from 'vitest';

import {
  arcTolerance,
  bulgeArc,
  circlePoints,
  circleSegmentsFor,
  counterClockwise,
  presentationArcResolution,
  ringPoints,
  roundedRectPoints,
  signedArea2,
} from '#engine/arcs.js';
import type { ArcPoint } from '#engine/arcs.js';

/** The largest distance from a circle to the chords of a polygon traced on it. */
const maxSagitta = (points: readonly ArcPoint[], center: ArcPoint, radius: number): number =>
  Math.max(
    ...points.map((point, index) => {
      const next = points[(index + 1) % points.length]!;
      const mid = { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 };
      return radius - Math.hypot(mid.x - center.x, mid.y - center.y);
    }),
  );

/** The largest distance of any point from a circle. */
const offCircle = (points: readonly ArcPoint[], center: ArcPoint, radius: number): number =>
  Math.max(...points.map((point) => Math.abs(Math.hypot(point.x - center.x, point.y - center.y) - radius)));

const area = (points: readonly ArcPoint[]): number => signedArea2(points) / 2;

describe('circleSegmentsFor', () => {
  it('should keep the 32-gon up to the radius it already meets the tolerance at', () => {
    expect(circleSegmentsFor(0.1)).toBe(32);
    expect(circleSegmentsFor(1)).toBe(32);
    expect(circleSegmentsFor(0)).toBe(32);
  });

  it('should trace the 3D board’s pads and vias to 1 µm with at least 64 sides, a multiple of four', () => {
    expect(circleSegmentsFor(0.3, presentationArcResolution)).toBe(64);
    for (const radius of [0.05, 0.3, 0.9, 1.6, 3.3]) {
      const segments = circleSegmentsFor(radius, presentationArcResolution);
      expect(segments % 4).toBe(0);
      expect(segments).toBeGreaterThanOrEqual(64);
      expect(radius * (1 - Math.cos(Math.PI / segments))).toBeLessThanOrEqual(0.001 + 1e-12);
      // The electrical document's resolution is unchanged.
      expect(circleSegmentsFor(radius)).toBeLessThanOrEqual(segments);
    }
  });

  it('should give a large circle enough sides for the tolerance, a multiple of four', () => {
    for (const radius of [1.1, 3.2, 4.25, 20, 150]) {
      const segments = circleSegmentsFor(radius);
      expect(segments % 4).toBe(0);
      expect(radius * (1 - Math.cos(Math.PI / segments))).toBeLessThanOrEqual(arcTolerance);
      // And not more than four sides beyond what it needs.
      expect(radius * (1 - Math.cos(Math.PI / (segments - 4)))).toBeGreaterThan(arcTolerance);
    }
  });
});

describe('bulgeArc', () => {
  it('should read a quarter circle counter-clockwise, its centre left of the chord', () => {
    const arc = bulgeArc({ x: 5, y: 0 }, { x: 0, y: 5 }, Math.tan(Math.PI / 8))!;
    expect(arc.center.x).toBeCloseTo(0, 12);
    expect(arc.center.y).toBeCloseTo(0, 12);
    expect(arc.radius).toBeCloseTo(5, 12);
    expect(arc.start).toBeCloseTo(0, 12);
    expect(arc.sweep).toBeCloseTo(Math.PI / 2, 12);
  });

  it('should leave a straight or zero-length edge straight', () => {
    expect(bulgeArc({ x: 0, y: 0 }, { x: 1, y: 0 }, 0)).toBeUndefined();
    expect(bulgeArc({ x: 1, y: 1 }, { x: 1, y: 1 }, 1)).toBeUndefined();
  });
});

describe('ringPoints', () => {
  it('should trace a positive half circle below a left-to-right chord, on the circle to the tolerance', () => {
    const points = ringPoints([
      { x: -5, y: 0, bulge: 1 },
      { x: 5, y: 0 },
    ]);
    const arc = points.slice(1, -1);
    expect(arc.length).toBeGreaterThan(0);
    // Counter-clockwise from (-5, 0) runs through the bottom of the circle.
    expect(Math.max(...arc.map(({ y }) => y))).toBeLessThan(0);
    expect(Math.min(...points.map(({ y }) => y))).toBeCloseTo(-5, 3);
    expect(offCircle(points, { x: 0, y: 0 }, 5)).toBeLessThan(1e-12);
    // Every chord but the closing diameter stands within the tolerance of the arc.
    const arcChords = points.slice(0, -1).map((point, index) => [point, points[index + 1]!] as const);
    for (const [from, to] of arcChords) {
      const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      expect(5 - Math.hypot(mid.x, mid.y)).toBeLessThanOrEqual(arcTolerance);
    }
    expect(area(points)).toBeCloseTo((Math.PI * 25) / 2, 1);
  });

  it('should trace a negative bulge on the chord’s other side', () => {
    const points = ringPoints([
      { x: -5, y: 0, bulge: -1 },
      { x: 5, y: 0 },
    ]);
    expect(Math.min(...points.map(({ y }) => y))).toBeGreaterThanOrEqual(0);
    expect(Math.max(...points.map(({ y }) => y))).toBeCloseTo(5, 3);
    expect(area(points)).toBeLessThan(0);
  });

  it('should trace a quarter circle within the tolerance', () => {
    const points = ringPoints([
      { x: 0, y: 0 },
      { x: 5, y: 0, bulge: Math.tan(Math.PI / 8) },
      { x: 0, y: 5 },
    ]);
    const arc = points.slice(1);
    expect(offCircle(arc, { x: 0, y: 0 }, 5)).toBeLessThan(1e-12);
    // A quarter disc: no larger than the true one, and short of it by less than the tolerance along the arc.
    const exact = (Math.PI * 25) / 4;
    expect(area(points)).toBeLessThanOrEqual(exact);
    expect(exact - area(points)).toBeLessThan(arcTolerance * ((Math.PI * 5) / 2));
  });

  it('should trace a ring of mixed edges to its analytic area, keeping its winding', () => {
    // A clockwise stadium (14 x 10 rectangle with half-circle ends of radius 5), as tscircuit winds a pour's ring.
    const points = ringPoints([
      { x: -7, y: 5 },
      { x: 7, y: 5, bulge: -1 },
      { x: 7, y: -5 },
      { x: -7, y: -5, bulge: -1 },
    ]);
    const exact = 14 * 10 + Math.PI * 25;
    expect(area(points)).toBeLessThan(0);
    expect(-area(points)).toBeLessThanOrEqual(exact);
    expect(exact + area(points)).toBeLessThan(arcTolerance * Math.PI * 10);
    expect(Math.max(...points.map(({ x }) => x))).toBeCloseTo(12, 3);
    // The straight edges add no points.
    expect(points.filter(({ y }) => Math.abs(y) === 5)).toHaveLength(4);
    // Reading it with the straight edges' bulge left out gives the 14 x 10 rectangle, the old reading's 140 mm².
    expect(
      -area(
        ringPoints([
          { x: -7, y: 5 },
          { x: 7, y: 5 },
          { x: 7, y: -5 },
          { x: -7, y: -5 },
        ]),
      ),
    ).toBe(140);
  });

  it('should skip entries that are not points', () => {
    expect(ringPoints([{ x: 0, y: 0 }, undefined, { x: 'a', y: 1 }, { x: 1, y: 0 }, { x: 1, y: 1 }])).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
    ]);
  });
});

describe('circlePoints and roundedRectPoints', () => {
  it('should trace a circle counter-clockwise within the tolerance', () => {
    const points = circlePoints({ x: 2, y: -3 }, 4.25);
    expect(points).toHaveLength(circleSegmentsFor(4.25));
    expect(points[0]).toEqual({ x: 6.25, y: -3 });
    expect(offCircle(points, { x: 2, y: -3 }, 4.25)).toBeLessThan(1e-12);
    expect(maxSagitta(points, { x: 2, y: -3 }, 4.25)).toBeLessThanOrEqual(arcTolerance);
    expect(area(points)).toBeGreaterThan(0);
  });

  it('should trace a turned rounded rectangle to its analytic area', () => {
    const points = roundedRectPoints({ center: { x: 1, y: 1 }, width: 6, height: 4, rotation: 30, radius: 1.5 });
    const exact = 6 * 4 - (4 - Math.PI) * 1.5 ** 2;
    expect(area(points)).toBeLessThanOrEqual(exact);
    expect(exact - area(points)).toBeLessThan(arcTolerance * 2 * Math.PI * 1.5);
    expect(roundedRectPoints({ center: { x: 0, y: 0 }, width: 2, height: 2 })).toHaveLength(4);
  });
});

describe('counterClockwise', () => {
  it('should reverse a clockwise polygon only', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    expect(counterClockwise(square)).toEqual(square);
    expect(counterClockwise(square.toReversed())).toEqual(square);
  });
});
