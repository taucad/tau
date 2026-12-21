import { describe, expect, it } from 'vitest';
import {
  admitElectrical,
  electricalNetIdSchema,
  electricalPourIdSchema,
  electricalTraceIdSchema,
} from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import { electricalDocumentText } from '#graphics/metadata/electrical-manifest.test-utils.js';
import { createElectricalEmphasisShapes } from '#graphics/three/electrical-emphasis-geometry.js';

/** A point of the board plane, in millimetres. */
type Point = readonly [number, number];

/**
 * One shape of the copper a tint should cover, as a signed distance: negative inside, positive outside, in millimetres.
 */
type Region = (point: Point) => number;

const segmentRegion =
  (start: Point, end: Point, radius: number): Region =>
  ([x, y]) => {
    const [dx, dy] = [end[0] - start[0], end[1] - start[1]];
    const lengthSquared = dx * dx + dy * dy;
    const t =
      lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((x - start[0]) * dx + (y - start[1]) * dy) / lengthSquared));
    return Math.hypot(x - start[0] - t * dx, y - start[1] - t * dy) - radius;
  };

const strokeRegions = (points: readonly number[], width: number): Region[] =>
  Array.from({ length: points.length / 2 - 1 }, (_, index) =>
    segmentRegion(
      [points[2 * index]!, points[2 * index + 1]!],
      [points[2 * index + 2]!, points[2 * index + 3]!],
      width / 2,
    ),
  );

const circleRegion =
  (center: Point, radius: number): Region =>
  ([x, y]) =>
    Math.hypot(x - center[0], y - center[1]) - radius;

const rectRegion =
  (center: Point, size: Point): Region =>
  ([x, y]) =>
    Math.max(Math.abs(x - center[0]) - size[0] / 2, Math.abs(y - center[1]) - size[1] / 2);

/** What a face's triangles cover, sampled on a grid: their summed area, and per sample how many triangles hold it. */
type Coverage = Readonly<{
  triangleArea: number;
  coveredArea: number;
  maxOverlap: number;
  /** Samples well inside the copper that no triangle holds. */
  missed: number;
  /** Samples outside the copper that a triangle holds. */
  spilled: number;
}>;

/** Grid spacing, in millimetres: a fiftieth of a 0.3 mm trace's width. */
const step = 0.006;
/** How far inside the copper a sample must be to count as missed: the 32-gon's sagitta for the largest radius here. */
const insideMargin = 0.004;
/** How far outside the copper a sample must be to count as spilled: the union's rounding, with room. */
const outsideMargin = 0.0002;

/**
 * Samples a face's triangles on a grid offset from every edge written here.
 *
 * @param triangles - Flat triangles, three `[x, y]` points each.
 * @param regions - The copper the triangles should cover, as the union of these shapes.
 * @returns The coverage.
 */
const sampleCoverage = (triangles: readonly number[], regions: readonly Region[]): Coverage => {
  const xs = triangles.filter((_, index) => index % 2 === 0);
  const ys = triangles.filter((_, index) => index % 2 === 1);
  const [minX, minY] = [Math.min(...xs) - 0.1, Math.min(...ys) - 0.1];
  const [columns, rows] = [
    Math.ceil((Math.max(...xs) + 0.1 - minX) / step),
    Math.ceil((Math.max(...ys) + 0.1 - minY) / step),
  ];
  // Offsets off any edge in board coordinates, so no sample lies on an edge two triangles share.
  const sampleX = (column: number): number => minX + (column + 0.3719) * step;
  const sampleY = (row: number): number => minY + (row + 0.6173) * step;
  const counts = new Uint8Array(columns * rows);
  let triangleArea = 0;
  for (let index = 0; index + 5 < triangles.length; index += 6) {
    const [ax, ay, bx, by, cx, cy] = triangles.slice(index, index + 6) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const doubled = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    triangleArea += Math.abs(doubled) / 2;
    if (doubled === 0) {
      continue;
    }
    const sign = Math.sign(doubled);
    const [c0, c1] = [
      Math.floor((Math.min(ax, bx, cx) - minX) / step),
      Math.ceil((Math.max(ax, bx, cx) - minX) / step),
    ];
    const [r0, r1] = [
      Math.floor((Math.min(ay, by, cy) - minY) / step),
      Math.ceil((Math.max(ay, by, cy) - minY) / step),
    ];
    for (let row = Math.max(r0, 0); row <= Math.min(r1, rows - 1); row++) {
      const y = sampleY(row);
      for (let column = Math.max(c0, 0); column <= Math.min(c1, columns - 1); column++) {
        const x = sampleX(column);
        const sideAb = sign * ((bx - ax) * (y - ay) - (by - ay) * (x - ax));
        const sideBc = sign * ((cx - bx) * (y - by) - (cy - by) * (x - bx));
        const sideCa = sign * ((ax - cx) * (y - cy) - (ay - cy) * (x - cx));
        if (sideAb > 0 && sideBc > 0 && sideCa > 0) {
          counts[row * columns + column]! += 1;
        }
      }
    }
  }
  let [covered, maxOverlap, missed, spilled] = [0, 0, 0, 0];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const count = counts[row * columns + column]!;
      const distance = Math.min(...regions.map((region) => region([sampleX(column), sampleY(row)])));
      covered += count > 0 ? 1 : 0;
      maxOverlap = Math.max(maxOverlap, count);
      missed += count === 0 && distance < -insideMargin ? 1 : 0;
      spilled += count > 0 && distance > outsideMargin ? 1 : 0;
    }
  }
  return {
    triangleArea,
    coveredArea: covered * step * step,
    maxOverlap,
    missed,
    spilled,
  };
};

/**
 * Whether a point lies in or on one of the triangles.
 *
 * @param triangles - Flat triangles.
 * @param point - The point.
 * @returns Whether a triangle holds it.
 */
const holds = (triangles: readonly number[], [x, y]: Point): boolean => {
  for (let index = 0; index + 5 < triangles.length; index += 6) {
    const [ax, ay, bx, by, cx, cy] = triangles.slice(index, index + 6) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const sideAb = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    const sideBc = (cx - bx) * (y - by) - (cy - by) * (x - bx);
    const sideCa = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
    if ((sideAb >= 0 && sideBc >= 0 && sideCa >= 0) || (sideAb <= 0 && sideBc <= 0 && sideCa <= 0)) {
      return true;
    }
  }
  return false;
};

const routePoints = (points: readonly number[]): Point[] =>
  Array.from({ length: points.length / 2 }, (_, index) => [points[2 * index]!, points[2 * index + 1]!] as const);

/**
 * The fixture board with these nets' copper in place of its own.
 *
 * @param patch - The document's `nets`, `pads`, `traces`, `vias` and `pours`.
 * @returns The admitted document.
 */
const documentWith = (patch: Record<string, unknown>): TauElectricalPayload => {
  const outcome = admitElectrical(
    electricalDocumentText({
      nets: [{ id: 'net:VCC', name: 'VCC' }],
      pads: [],
      traces: [],
      vias: [],
      pours: [],
      ...patch,
    }),
  );
  if (outcome.status !== 'admitted') {
    throw new Error(`The fixture was not admitted: ${outcome.issues.map(({ message }) => message).join('; ')}`);
  }
  return outcome.payload;
};

const shapesOf = (document: TauElectricalPayload): ReturnType<typeof createElectricalEmphasisShapes> =>
  createElectricalEmphasisShapes(document, document.boards[0]!);

const expectOneLayerOf = (coverage: Coverage): void => {
  expect(coverage.maxOverlap).toBe(1);
  expect(coverage.missed).toBe(0);
  expect(coverage.spilled).toBe(0);
  // The triangles' areas add up to the area they cover: no two of them overlap.
  expect(Math.abs(coverage.triangleArea - coverage.coveredArea) / coverage.coveredArea).toBeLessThan(0.005);
};

describe('createElectricalEmphasisShapes', () => {
  describe('a trace', () => {
    it('should cover a trace with a 45° bend once, with no triangle over another', () => {
      const points = [0, 0, 2, 0, 2 + Math.SQRT1_2 * 2, Math.SQRT1_2 * 2];
      const document = documentWith({
        traces: [
          {
            id: 'trace:bend',
            net: 'net:VCC',
            layer: 'layer:top',
            width: 0.3,
            points,
          },
        ],
      });

      const { top, bottom } = shapesOf(document).feature(electricalTraceIdSchema.parse('trace:bend'));

      expectOneLayerOf(sampleCoverage(top, strokeRegions(points, 0.3)));
      expect(bottom).toEqual([]);
      for (const point of routePoints(points)) {
        expect(holds(top, point)).toBe(true);
      }
    });

    it('should cover a route with a repeated point, a collinear point and a reversal once', () => {
      const points = [0, 0, 1, 0, 1, 0, 1.5, 0, 1.5, 1, 1.5, 0.5];
      const document = documentWith({
        traces: [
          {
            id: 'trace:route',
            net: 'net:VCC',
            layer: 'layer:top',
            width: 0.15,
            points,
          },
        ],
      });

      const { top } = shapesOf(document).feature(electricalTraceIdSchema.parse('trace:route'));

      expectOneLayerOf(sampleCoverage(top, strokeRegions(points, 0.15)));
      for (const point of routePoints(points)) {
        expect(holds(top, point)).toBe(true);
      }
    });
  });

  describe('a net', () => {
    const pad = { at: [0, 0], size: [1, 0.6] } as const;
    const via = { at: [3, 0], diameter: 0.6 } as const;
    const first = [0, 0, 1.5, 0, 1.5, 1.5];
    const second = [3, 0, 1.5, 1.5];
    const document = documentWith({
      pads: [
        {
          id: 'pad:u1.1',
          component: 'component:u1',
          pin: '1',
          net: 'net:VCC',
          layers: ['layer:top'],
          shape: { type: 'rect', ...pad },
        },
      ],
      traces: [
        {
          id: 'trace:a',
          net: 'net:VCC',
          layer: 'layer:top',
          width: 0.3,
          points: first,
        },
        {
          id: 'trace:b',
          net: 'net:VCC',
          layer: 'layer:top',
          width: 0.3,
          points: second,
        },
      ],
      vias: [
        {
          id: 'via:0',
          net: 'net:VCC',
          ...via,
          drill: 0.3,
          layers: ['layer:top', 'layer:bottom'],
        },
      ],
    });

    it('should cover a pad, a via and two meeting traces once on the top face', () => {
      const { top } = shapesOf(document).nets([electricalNetIdSchema.parse('net:VCC')]);

      expectOneLayerOf(
        sampleCoverage(top, [
          rectRegion(pad.at, pad.size),
          circleRegion(via.at, via.diameter / 2),
          ...strokeRegions(first, 0.3),
          ...strokeRegions(second, 0.3),
        ]),
      );
      for (const point of [...routePoints(first), ...routePoints(second)]) {
        expect(holds(top, point)).toBe(true);
      }
    });

    it('should cover only the via on the bottom face', () => {
      const { bottom } = shapesOf(document).nets([electricalNetIdSchema.parse('net:VCC')]);

      expectOneLayerOf(sampleCoverage(bottom, [circleRegion(via.at, via.diameter / 2)]));
    });
  });

  describe('a pour', () => {
    it('should leave a pour hole open and keep it clockwise or counter-clockwise alike', () => {
      // The outline is written clockwise and the hole counter-clockwise: the even-odd rule reads them either way.
      const outline = [0, 0, 0, 4, 4, 4, 4, 0];
      const hole = [1, 1, 3, 1, 3, 3, 1, 3];
      const document = documentWith({
        pours: [
          {
            id: 'pour:0',
            net: 'net:VCC',
            layer: 'layer:top',
            rings: [outline, hole],
          },
        ],
      });

      const { top } = shapesOf(document).feature(electricalPourIdSchema.parse('pour:0'));

      const outside = rectRegion([2, 2], [4, 4]);
      const inHole = rectRegion([2, 2], [2, 2]);
      expectOneLayerOf(sampleCoverage(top, [(point) => Math.max(outside(point), -inHole(point))]));
      expect(holds(top, [2, 2])).toBe(false);
    });

    it('should cover a trace across a pour hole once, with the pour around it', () => {
      const outline = [0, 0, 4, 0, 4, 4, 0, 4];
      const hole = [1, 1, 3, 1, 3, 3, 1, 3];
      const points = [0.5, 2, 3.5, 2];
      const document = documentWith({
        pours: [
          {
            id: 'pour:0',
            net: 'net:VCC',
            layer: 'layer:top',
            rings: [outline, hole],
          },
        ],
        traces: [
          {
            id: 'trace:across',
            net: 'net:VCC',
            layer: 'layer:top',
            width: 0.3,
            points,
          },
        ],
      });

      const { top } = shapesOf(document).nets([electricalNetIdSchema.parse('net:VCC')]);

      const outside = rectRegion([2, 2], [4, 4]);
      const inHole = rectRegion([2, 2], [2, 2]);
      expectOneLayerOf(
        sampleCoverage(top, [(point) => Math.max(outside(point), -inHole(point)), ...strokeRegions(points, 0.3)]),
      );
      expect(holds(top, [2, 2])).toBe(true);
      expect(holds(top, [2, 1.5])).toBe(false);
    });
  });
});
