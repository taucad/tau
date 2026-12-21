import { BufferGeometry, Float32BufferAttribute, ShapeUtils, Vector2 } from 'three';
import type {
  ElectricalBoard,
  ElectricalLayerId,
  ElectricalNetId,
  ElectricalPad,
  ElectricalPolyline,
  ElectricalPour,
  ElectricalTrace,
  ElectricalVia,
  TauElectricalPayload,
} from '@taucad/electrical';
import type { ElectricalFeatureId } from '#graphics/metadata/electrical-manifest.js';
import { differenceCapPolygon, unionCapPolygons } from '#graphics/three/utils/section-cap-polygon-boolean.js';
import type { CapPolygon, CapRing } from '#graphics/three/utils/section-cap-polygon-types.js';

/*
 * The 3D board's inspect shapes (electronics viewer charter W7): a highlighted net, the selected and the hovered pad,
 * trace, via or pour, built from the document as flat triangles in board millimetres, on each outer face the copper
 * shows through, each tint's triangles covering its copper once. The emphasis overlay lays them just above the board's
 * outermost surface.
 */

/** Segments of a full circle: a via or round pad reads as round at the zoom a person inspects copper at. */
const circleSegments = 32;
/** Segments of a rounded rectangle's quarter corner. */
const cornerSegments = 6;
const degrees = Math.PI / 180;

/** Flat triangles in the board plane, three points of `[x, y]` each, per face of the board. @public */
export type ElectricalFaceTriangles = Readonly<{ top: number[]; bottom: number[] }>;

/** What one face of a shape is drawn on. */
type Faces = Readonly<{ top: boolean; bottom: boolean }>;

/** Each face's shapes, as polygons, until they are drawn as their union. */
type FacePolygons = { top: CapPolygon[]; bottom: CapPolygon[] };

const circleRing = (center: readonly [number, number], radius: number): number[] => {
  const ring: number[] = [];
  for (let index = 0; index < circleSegments; index++) {
    const angle = (index / circleSegments) * Math.PI * 2;
    ring.push(center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle));
  }
  return ring;
};

/**
 * A segment of a trace at its copper width: the stadium of points within `radius` of it, with round ends.
 *
 * @param start - The segment's first point.
 * @param end - Its second point.
 * @param radius - Half the trace's width.
 * @returns Its outline as one flat ring, counter-clockwise.
 */
const capsuleRing = (start: readonly [number, number], end: readonly [number, number], radius: number): number[] => {
  const angle = Math.atan2(end[1] - start[1], end[0] - start[0]);
  const half = circleSegments / 2;
  const ring: number[] = [];
  // Round the far end from the right side to the left, then the near end from the left side back to the right.
  for (const [center, from] of [
    [end, angle - Math.PI / 2],
    [start, angle + Math.PI / 2],
  ] as const) {
    for (let step = 0; step <= half; step++) {
      const at = from + (step / half) * Math.PI;
      ring.push(center[0] + radius * Math.cos(at), center[1] + radius * Math.sin(at));
    }
  }
  return ring;
};

/**
 * A rectangle about its centre, rotated counter-clockwise, its corners rounded to `radius`.
 *
 * @param shape - The rectangle.
 * @returns Its outline as one flat ring.
 */
const roundedRectRing = (
  shape: Readonly<{
    at: readonly [number, number];
    size: readonly [number, number];
    rotation?: number;
    radius?: number;
  }>,
): number[] => {
  const [halfWidth, halfHeight] = [shape.size[0] / 2, shape.size[1] / 2];
  const radius = Math.min(Math.max(shape.radius ?? 0, 0), halfWidth, halfHeight);
  const [cos, sin] = [Math.cos((shape.rotation ?? 0) * degrees), Math.sin((shape.rotation ?? 0) * degrees)];
  const local: Array<readonly [number, number]> = [];
  const corners = [
    [halfWidth - radius, halfHeight - radius, 0],
    [-halfWidth + radius, halfHeight - radius, 90],
    [-halfWidth + radius, -halfHeight + radius, 180],
    [halfWidth - radius, -halfHeight + radius, 270],
  ] as const;
  for (const [x, y, start] of corners) {
    if (radius === 0) {
      local.push([x, y]);
      continue;
    }
    for (let step = 0; step <= cornerSegments; step++) {
      const angle = (start + (step / cornerSegments) * 90) * degrees;
      local.push([x + radius * Math.cos(angle), y + radius * Math.sin(angle)]);
    }
  }
  return local.flatMap(([x, y]) => [shape.at[0] + x * cos - y * sin, shape.at[1] + x * sin + y * cos]);
};

const toVectors = (ring: ElectricalPolyline): Vector2[] =>
  Array.from({ length: Math.floor(ring.length / 2) }, (_, index) => new Vector2(ring[2 * index], ring[2 * index + 1]));

/**
 * Rings by the even-odd rule, the first the outline and the rest holes in it, as a pour and a board outline are written.
 *
 * @param target - Receives the triangles.
 * @param rings - Flat rings.
 */
const pushRings = (target: number[], rings: readonly ElectricalPolyline[]): void => {
  const [outer, ...holes] = rings.map((ring) => toVectors(ring)).filter((ring) => ring.length >= 3);
  if (outer === undefined) {
    return;
  }
  const points = [outer, ...holes].flat();
  for (const [a, b, c] of ShapeUtils.triangulateShape(outer, holes)) {
    const [pa, pb, pc] = [points[a!]!, points[b!]!, points[c!]!];
    target.push(pa.x, pa.y, pb.x, pb.y, pc.x, pc.y);
  }
};

/*
 * A tint marks copper, and copper is the union of its shapes. The tint's material is transparent, so a pixel two of
 * its triangles cover would blend twice: two triangles in one plane do not get the same depth at every pixel, and no
 * depth test keeps the second off. So each face's shapes are collected as rings and drawn as their union, whose
 * triangles do not overlap.
 */

const toRing = (ring: ElectricalPolyline): CapRing =>
  Array.from({ length: Math.floor(ring.length / 2) }, (_, index) => [ring[2 * index]!, ring[2 * index + 1]!] as const);

const fromRing = (ring: CapRing): number[] => ring.flatMap(([x, y]) => [x, y]);

/**
 * A ring wound counter-clockwise.
 *
 * @param points - A ring.
 * @returns The ring, reversed if it winds clockwise.
 */
const positiveRing = (points: CapRing): CapRing => {
  let doubledArea = 0;
  for (const [index, [x, y]] of points.entries()) {
    const [nextX, nextY] = points[(index + 1) % points.length]!;
    doubledArea += x * nextY - nextX * y;
  }
  return doubledArea < 0 ? points.toReversed() : points;
};

/**
 * One shape's outline, wound counter-clockwise, so that shapes add up under the union's nonzero rule.
 *
 * @param ring - A flat ring.
 * @returns The shape as a polygon without holes.
 */
const positivePolygon = (ring: ElectricalPolyline): CapPolygon => [positiveRing(toRing(ring))];

/**
 * Rings by the even-odd rule, the first the outline and the rest holes in it (a pour, a polygon pad), as polygons whose
 * outlines wind counter-clockwise and whose holes wind clockwise, so they add up under the union's nonzero rule.
 *
 * @param rings - Flat rings.
 * @returns The region as polygons.
 */
const evenOddPolygons = (rings: readonly ElectricalPolyline[]): CapPolygon[] => {
  const [outer, ...holes] = rings.map((ring) => toRing(ring)).filter((ring) => ring.length >= 3);
  if (outer === undefined) {
    return [];
  }
  // The difference winds its outlines counter-clockwise and its holes clockwise; with no hole it returns the outline.
  return holes.length === 0
    ? [[positiveRing(outer)]]
    : differenceCapPolygon([[outer]], [holes.map((hole) => [hole])]).multiPolygon;
};

/**
 * The union of one face's shapes as triangles that do not overlap.
 *
 * @param polygons - The shapes, outlines counter-clockwise.
 * @returns Flat triangles.
 */
const unionTriangles = (polygons: CapPolygon[]): number[] => {
  const triangles: number[] = [];
  if (polygons.length === 0) {
    return triangles;
  }
  const union = unionCapPolygons([polygons]);
  // Should the union fail, the shapes are drawn as they are: overlapping, but the copper is still marked.
  for (const polygon of union.multiPolygon.length > 0 ? union.multiPolygon : polygons) {
    pushRings(
      triangles,
      polygon.map((ring) => fromRing(ring)),
    );
  }
  return triangles;
};

/**
 * A trace at its copper width: a capsule per segment, so joints and ends are round as the copper is. The capsules
 * overlap at every joint; the union draws them once.
 *
 * @param target - Receives the trace's polygons.
 * @param trace - The trace.
 */
const collectStroke = (target: CapPolygon[], trace: ElectricalTrace): void => {
  const half = trace.width / 2;
  const { points } = trace;
  if (!(half > 0) || points.length < 2) {
    return;
  }
  if (points.length < 4) {
    target.push(positivePolygon(circleRing([points[0]!, points[1]!], half)));
    return;
  }
  for (let index = 0; index + 3 < points.length; index += 2) {
    const start = [points[index]!, points[index + 1]!] as const;
    const end = [points[index + 2]!, points[index + 3]!] as const;
    const ring = start[0] === end[0] && start[1] === end[1] ? circleRing(start, half) : capsuleRing(start, end, half);
    target.push(positivePolygon(ring));
  }
};

const collectPad = (target: CapPolygon[], pad: ElectricalPad): void => {
  const { shape } = pad;
  switch (shape.type) {
    case 'circle': {
      target.push(positivePolygon(circleRing(shape.at, shape.diameter / 2)));
      break;
    }
    case 'rect': {
      target.push(positivePolygon(roundedRectRing(shape)));
      break;
    }
    case 'polygon': {
      target.push(...evenOddPolygons(shape.rings));
      break;
    }
    case 'unknown': {
      break;
    }
  }
};

/**
 * The faces of the 3D board a set of layers shows on: a side's outer copper layer.
 *
 * @param layers - An object's layers.
 * @param outer - Each side's outer copper layers.
 * @returns Whether the object shows on each face.
 */
const facesOf = (
  layers: readonly ElectricalLayerId[],
  outer: Readonly<{ top: ElectricalLayerId[]; bottom: ElectricalLayerId[] }>,
): Faces => ({
  top: layers.some((layer) => outer.top.includes(layer)),
  bottom: layers.some((layer) => outer.bottom.includes(layer)),
});

/**
 * Builds the inspect shapes of one board of a document.
 *
 * @param document - An admitted document.
 * @param board - The board the shapes are on.
 * @returns Builders for a net's copper, one feature's copper, and the board's whole outline.
 * @public
 */
export const createElectricalEmphasisShapes = (
  document: TauElectricalPayload,
  board: ElectricalBoard,
): Readonly<{
  /** The copper of the nets, on each outer face, as one region per face. */
  nets: (netIds: readonly ElectricalNetId[]) => ElectricalFaceTriangles;
  /** One pad, trace, via or pour, on each outer face it shows on, as one region per face. */
  feature: (featureId: ElectricalFeatureId | undefined) => ElectricalFaceTriangles;
  /** The board's outline less its cutouts, on both faces: what dims the rest of the board. */
  outline: () => ElectricalFaceTriangles;
}> => {
  const outer = {
    top: board.layers.filter((layer) => layer.kind === 'copper' && layer.side === 'top').map(({ id }) => id),
    bottom: board.layers.filter((layer) => layer.kind === 'copper' && layer.side === 'bottom').map(({ id }) => id),
  };
  const firstBoard = document.boards[0]?.id;
  const onBoard = (id: string | undefined): boolean => (id ?? firstBoard) === board.id;
  const componentBoards = new Map(document.components.map((component) => [component.id, component.board]));
  const pads = new Map<string, ElectricalPad>(
    document.pads.filter((pad) => onBoard(componentBoards.get(pad.component))).map((pad) => [pad.id, pad]),
  );
  const traces = new Map<string, ElectricalTrace>(
    document.traces.filter((trace) => onBoard(trace.board)).map((trace) => [trace.id, trace]),
  );
  const vias = new Map<string, ElectricalVia>(
    document.vias.filter((via) => onBoard(via.board)).map((via) => [via.id, via]),
  );
  const pours = new Map<string, ElectricalPour>(
    document.pours.filter((pour) => onBoard(pour.board)).map((pour) => [pour.id, pour]),
  );

  const add = (target: FacePolygons, faces: Faces, collect: (into: CapPolygon[]) => void): void => {
    const polygons: CapPolygon[] = [];
    if (faces.top || faces.bottom) {
      collect(polygons);
    }
    if (faces.top) {
      target.top.push(...polygons);
    }
    if (faces.bottom) {
      target.bottom.push(...polygons);
    }
  };
  const addPad = (target: FacePolygons, pad: ElectricalPad): void => {
    add(target, facesOf(pad.layers, outer), (into) => {
      collectPad(into, pad);
    });
  };
  const addTrace = (target: FacePolygons, trace: ElectricalTrace): void => {
    add(target, facesOf([trace.layer], outer), (into) => {
      collectStroke(into, trace);
    });
  };
  const addVia = (target: FacePolygons, via: ElectricalVia): void => {
    add(target, facesOf(via.layers, outer), (into) => {
      into.push(positivePolygon(circleRing(via.at, via.diameter / 2)));
    });
  };
  const addPour = (target: FacePolygons, pour: ElectricalPour): void => {
    add(target, facesOf([pour.layer], outer), (into) => {
      into.push(...evenOddPolygons(pour.rings));
    });
  };
  const triangulate = (target: FacePolygons): ElectricalFaceTriangles => ({
    top: unionTriangles(target.top),
    bottom: unionTriangles(target.bottom),
  });

  return {
    nets: (netIds) => {
      const target: FacePolygons = { top: [], bottom: [] };
      const wanted = new Set<string>(netIds);
      if (wanted.size === 0) {
        return { top: [], bottom: [] };
      }
      for (const pad of pads.values()) {
        if (pad.net !== undefined && wanted.has(pad.net)) {
          addPad(target, pad);
        }
      }
      for (const via of vias.values()) {
        if (via.net !== undefined && wanted.has(via.net)) {
          addVia(target, via);
        }
      }
      for (const trace of traces.values()) {
        if (trace.net !== undefined && wanted.has(trace.net)) {
          addTrace(target, trace);
        }
      }
      for (const pour of pours.values()) {
        if (pour.net !== undefined && wanted.has(pour.net)) {
          addPour(target, pour);
        }
      }
      return triangulate(target);
    },
    feature: (featureId) => {
      const target: FacePolygons = { top: [], bottom: [] };
      if (featureId === undefined) {
        return { top: [], bottom: [] };
      }
      const pad = pads.get(featureId);
      const trace = traces.get(featureId);
      const via = vias.get(featureId);
      const pour = pours.get(featureId);
      if (pad !== undefined) {
        addPad(target, pad);
      } else if (trace !== undefined) {
        addTrace(target, trace);
      } else if (via !== undefined) {
        addVia(target, via);
      } else if (pour !== undefined) {
        addPour(target, pour);
      }
      return triangulate(target);
    },
    outline: () => {
      const triangles: number[] = [];
      pushRings(triangles, board.outline);
      return { top: triangles, bottom: [...triangles] };
    },
  };
};

/**
 * One geometry from a set of face triangles, each face lifted off the board plane: the top face's at `top`, the bottom
 * face's at `bottom`, in board millimetres along the board's normal.
 *
 * @param triangles - The face triangles.
 * @param heights - Where each face is drawn.
 * @returns The geometry, or `undefined` with nothing to draw.
 * @public
 */
export const createElectricalFaceGeometry = (
  triangles: ElectricalFaceTriangles,
  heights: Readonly<{ top: number; bottom: number }>,
): BufferGeometry | undefined => {
  const count = (triangles.top.length + triangles.bottom.length) / 2;
  if (count === 0) {
    return undefined;
  }
  const positions = new Float32Array(count * 3);
  let offset = 0;
  for (const [face, z] of [
    [triangles.top, heights.top],
    [triangles.bottom, heights.bottom],
  ] as const) {
    for (let index = 0; index + 1 < face.length; index += 2) {
      positions[offset++] = face[index]!;
      positions[offset++] = face[index + 1]!;
      positions[offset++] = z;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.computeBoundingSphere();
  return geometry;
};
