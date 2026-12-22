/**
 * Hardware bench kit (W20): what a fixture asks of the analytic proxy programs, counted from its table and a camera on
 * the CPU, so a slow row can be read against a cause: many boxes over each pixel, or many trim curves in each box.
 */
import { cameraOf } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import type { BenchView } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import type { DecodedFace, DecodedTable } from '#bench/brep-gh/brep-gh-table.browser.test.js';

/** The counts of one fixture and view. */
export type FixtureWorkload = {
  /** Faces of each kind. */
  facesByKind: Record<string, number>;
  parts: number;
  /** Trim curves of each type, over every face. */
  trimCurves: { line: number; arc: number; bezier: number };
  /** Trim curves of the analytic faces: the mean and the largest of one face. */
  trimCurvesPerFace: { mean: number; max: number };
  /** Analytic faces' proxy-box fragments over the frame's pixels: how often each pixel runs the hit program. */
  proxyFragmentsPerPixel: number;
  /**
   * Trim curves in the loops of the boxes over a pixel, averaged over the frame: the most one trim test a fragment
   * reads. A fragment that misses its surface or its parameter box reads none; a second root reads them again.
   */
  trimCurvesPerPixel: number;
  /** The share of `trimCurvesPerPixel` that the ten costliest faces make. */
  topTenFacesShare: number;
};

type Point = readonly [number, number];

const turn = (a: Point, b: Point, c: Point): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/**
 * The area of the convex hull of points in the plane.
 *
 * @param points - The points.
 * @returns The area.
 */
export const hullArea = (points: readonly Point[]): number => {
  const sorted = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  const chain = (ordered: readonly Point[]): Point[] => {
    const hull: Point[] = [];
    for (const point of ordered) {
      while (hull.length > 1 && turn(hull.at(-2)!, hull.at(-1)!, point) <= 0) {
        hull.pop();
      }
      hull.push(point);
    }
    return hull.slice(0, -1);
  };
  const hull = [...chain(sorted), ...chain(sorted.toReversed())];
  let doubled = 0;
  for (const [index, point] of hull.entries()) {
    const next = hull[(index + 1) % hull.length]!;
    doubled += point[0] * next[1] - next[0] * point[1];
  }
  return Math.abs(doubled) / 2;
};

/** A box's silhouette in pixels: its corners' hull. The bench's views hold the whole model, so nothing is clipped. */
const boxPixels = (box: readonly number[], view: BenchView, camera: ReturnType<typeof cameraOf>): number => {
  const corners = Array.from({ length: 8 }, (_, corner): Point => {
    const offset = [0, 1, 2].map((axis) => box[axis + (Math.floor(corner / 2 ** axis) % 2) * 3]! - camera.eye[axis]!);
    const along = (axis: readonly number[]): number =>
      offset[0]! * axis[0]! + offset[1]! * axis[1]! + offset[2]! * axis[2]!;
    const depth = along(camera.forward);
    return [
      (along(camera.right) / (depth * camera.tanX)) * 0.5 * view.width,
      (along(camera.up) / (depth * camera.tanY)) * 0.5 * view.height,
    ];
  });
  return hullArea(corners);
};

const freeform = new Set(['bezierSet', 'extrusion', 'revolution']);

const sumOf = (values: readonly number[]): number => {
  let sum = 0;
  for (const value of values) {
    sum += value;
  }
  return sum;
};

const curvesOf = (face: DecodedFace): number => sumOf(face.loops.map((loop) => loop.curves.length));

/**
 * Counts a fixture's work.
 *
 * @param table - The decoded table.
 * @param view - The view the frame rows draw.
 * @returns The counts.
 */
export const workloadOf = (table: DecodedTable, view: BenchView): FixtureWorkload => {
  const camera = cameraOf(view);
  const pixels = view.width * view.height;
  const facesByKind: Record<string, number> = {};
  const trimCurves = { line: 0, arc: 0, bezier: 0 };
  const perFace: number[] = [];
  const costs: number[] = [];
  let fragments = 0;
  for (const part of table.parts) {
    for (const [index, face] of part.faces.entries()) {
      const { kind } = face.surface;
      facesByKind[kind] = (facesByKind[kind] ?? 0) + 1;
      for (const curve of face.loops.flatMap((loop) => loop.curves)) {
        trimCurves[curve.type] += 1;
      }
      const box = part.faceBoxes?.[index];
      if (freeform.has(kind) || !box) {
        continue;
      }
      const curves = curvesOf(face);
      const area = boxPixels(box, view, camera);
      perFace.push(curves);
      fragments += area;
      costs.push(area * curves);
    }
  }
  const total = sumOf(costs);
  const topTen = costs.toSorted((a, b) => b - a).slice(0, 10);
  return {
    facesByKind,
    parts: table.parts.length,
    trimCurves,
    trimCurvesPerFace: {
      mean: perFace.length > 0 ? sumOf(perFace) / perFace.length : 0,
      max: Math.max(0, ...perFace),
    },
    proxyFragmentsPerPixel: fragments / pixels,
    trimCurvesPerPixel: total / pixels,
    topTenFacesShare: total > 0 ? sumOf(topTen) / total : 0,
  };
};
