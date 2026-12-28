/**
 * Strokes as filled regions: the one way printed shapes are built for the 3D board, both the board's own (traces,
 * silkscreen lines and text) and the labels on its parts (`engine/markings.ts`).
 *
 * A polyline's segments, and a letter's strokes, overlap at every joint. Extruded one by one they bury walls inside
 * one another whose top edges lie in the shape's surface and fight it for depth. So strokes are only ever collected as
 * contours and filled together: {@link Strokes.fill} gives their union, and the slab and draped-layer builders take
 * that region, never a stroke.
 */

import type { CrossSection, ManifoldToplevel, Vec2 } from '@tscircuit/manifold-2d';

import { circleSegmentsFor, presentationArcResolution } from '#engine/arcs.js';

type Point = { readonly x: number; readonly y: number };

/**
 * The sides of a pad's, via's, opening's or stroke end's circle of `radius`: the presentation resolution
 * ({@link presentationArcResolution}), fine enough that a macro view shows no facet.
 */
export const segmentsFor = (radius: number): number => circleSegmentsFor(radius, presentationArcResolution);
/** Sides of a stroke end's circle up to the radius where {@link segmentsFor} starts giving more. */
const circleSegments = presentationArcResolution.minSegments;
/** A stroke's width and the side count of its round ends. */
type StrokeEnds = { readonly width: number; readonly segments: number };

/** Collects strokes and fills them as one region. */
export type Strokes = {
  /**
   * Append the outline of a round-capped stroke to `contours`, one capsule per segment (a circle for a single point),
   * built in JavaScript: `stroke` is its width, with ends of {@link segmentsFor} sides, or its width and side count.
   */
  strokeContours: (contours: Vec2[][], points: readonly Point[], stroke: number | StrokeEnds) => void;
  /** One cross-section filling the union of `contours`, or `undefined` when there are none. */
  fill: (contours: Vec2[][]) => CrossSection | undefined;
};

/**
 * Cross product of `ab` and `ac`.
 * @param a - The corner.
 * @param b - The first point.
 * @param c - The second point.
 * @returns A positive value when `a`, `b`, `c` turn counter-clockwise.
 */
const turn = (a: Vec2, b: Vec2, c: Vec2): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/**
 * Counter-clockwise convex hull (Andrew's monotone chain), without collinear points: the contour
 * `CrossSection.hull` returns for the same points.
 * @param points - The points to enclose.
 * @returns The hull's vertices.
 */
const convexHull = (points: Vec2[]): Vec2[] => {
  const sorted = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  const lower: Vec2[] = [];
  for (const point of sorted) {
    while (lower.length >= 2 && turn(lower.at(-2)!, lower.at(-1)!, point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper: Vec2[] = [];
  for (const point of sorted.toReversed()) {
    while (upper.length >= 2 && turn(upper.at(-2)!, upper.at(-1)!, point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
};

/**
 * The stroke builder.
 *
 * @param m - The Manifold module.
 * @returns The builder.
 */
export const createStrokes = (m: ManifoldToplevel): Strokes => {
  // `CrossSection.circle` vertices for a unit radius, read once per build so a stroke's capsules
  // use the same points as the circles they replace.
  let unitCircle: Vec2[] | undefined;
  const circleContour = ({ x, y }: Point, radius: number, segments = segmentsFor(radius)): Vec2[] => {
    if (!unitCircle) {
      const unit = m.CrossSection.circle(1, circleSegments);
      unitCircle = unit.toPolygons()[0] ?? [];
      unit.delete();
    }
    const r = Math.max(radius, 1e-4);
    const points =
      segments === circleSegments
        ? unitCircle
        : Array.from({ length: segments }, (_, step): Vec2 => {
            const theta = (step * 2 * Math.PI) / segments;
            return [Math.cos(theta), Math.sin(theta)];
          });
    return points.map(([px, py]): Vec2 => [r * px + x, r * py + y]);
  };
  const strokeContours = (contours: Vec2[][], points: readonly Point[], stroke: number | StrokeEnds): void => {
    const { width, segments } =
      typeof stroke === 'number' ? { width: stroke, segments: segmentsFor(stroke / 2) } : stroke;
    if (points.length === 0 || width <= 0) {
      return;
    }
    const radius = width / 2;
    if (points.length === 1) {
      contours.push(circleContour(points[0]!, radius, segments));
      return;
    }
    for (let index = 1; index < points.length; index++) {
      const a = points[index - 1]!;
      const b = points[index]!;
      contours.push(convexHull([...circleContour(a, radius, segments), ...circleContour(b, radius, segments)]));
    }
  };
  // Overlapping counter-clockwise contours under the positive fill rule are their union.
  const fill = (contours: Vec2[][]): CrossSection | undefined =>
    contours.length === 0 ? undefined : new m.CrossSection(contours, 'Positive');
  return { strokeContours, fill };
};
