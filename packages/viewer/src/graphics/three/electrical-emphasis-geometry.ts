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

/*
 * The 3D board's inspect shapes (electronics viewer charter W7): a highlighted net, the selected and the hovered pad,
 * trace, via or pour, built from the document as flat triangles in board millimetres, on each outer face the copper
 * shows through. The emphasis overlay lays them just above the board's outermost surface.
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

const pushFan = (target: number[], center: readonly [number, number], ring: readonly number[]): void => {
  const count = ring.length / 2;
  for (let index = 0; index < count; index++) {
    const next = (index + 1) % count;
    target.push(center[0], center[1], ring[2 * index]!, ring[2 * index + 1]!, ring[2 * next]!, ring[2 * next + 1]!);
  }
};

const circleRing = (center: readonly [number, number], radius: number): number[] => {
  const ring: number[] = [];
  for (let index = 0; index < circleSegments; index++) {
    const angle = (index / circleSegments) * Math.PI * 2;
    ring.push(center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle));
  }
  return ring;
};

const pushCircle = (target: number[], center: readonly [number, number], radius: number): void => {
  pushFan(target, center, circleRing(center, radius));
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

/**
 * A trace at its copper width: a quad per segment and a disc at every point, so joints and ends are round as the
 * copper is. The pieces overlap; the overlay's depth test draws each pixel once.
 *
 * @param target - Receives the triangles.
 * @param trace - The trace.
 */
const pushStroke = (target: number[], trace: ElectricalTrace): void => {
  const half = trace.width / 2;
  const { points } = trace;
  for (let index = 0; index + 1 < points.length; index += 2) {
    pushCircle(target, [points[index]!, points[index + 1]!], half);
    if (index + 3 >= points.length) {
      continue;
    }
    const [ax, ay, bx, by] = [points[index]!, points[index + 1]!, points[index + 2]!, points[index + 3]!];
    const length = Math.hypot(bx - ax, by - ay);
    if (length === 0) {
      continue;
    }
    const [nx, ny] = [(-(by - ay) / length) * half, ((bx - ax) / length) * half];
    target.push(
      ax + nx,
      ay + ny,
      ax - nx,
      ay - ny,
      bx - nx,
      by - ny,
      ax + nx,
      ay + ny,
      bx - nx,
      by - ny,
      bx + nx,
      by + ny,
    );
  }
};

const pushPad = (target: number[], pad: ElectricalPad): void => {
  const { shape } = pad;
  switch (shape.type) {
    case 'circle': {
      pushCircle(target, shape.at, shape.diameter / 2);
      break;
    }
    case 'rect': {
      pushFan(target, shape.at, roundedRectRing(shape));
      break;
    }
    case 'polygon': {
      pushRings(target, shape.rings);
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
  /** The copper of the nets, on each outer face. */
  nets: (netIds: readonly ElectricalNetId[]) => ElectricalFaceTriangles;
  /** One pad, trace, via or pour, on each outer face it shows on. */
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

  const add = (target: { top: number[]; bottom: number[] }, faces: Faces, push: (into: number[]) => void): void => {
    const triangles: number[] = [];
    if (faces.top || faces.bottom) {
      push(triangles);
    }
    if (faces.top) {
      target.top.push(...triangles);
    }
    if (faces.bottom) {
      target.bottom.push(...triangles);
    }
  };
  const addPad = (target: { top: number[]; bottom: number[] }, pad: ElectricalPad): void => {
    add(target, facesOf(pad.layers, outer), (into) => {
      pushPad(into, pad);
    });
  };
  const addTrace = (target: { top: number[]; bottom: number[] }, trace: ElectricalTrace): void => {
    add(target, facesOf([trace.layer], outer), (into) => {
      pushStroke(into, trace);
    });
  };
  const addVia = (target: { top: number[]; bottom: number[] }, via: ElectricalVia): void => {
    add(target, facesOf(via.layers, outer), (into) => {
      pushCircle(into, via.at, via.diameter / 2);
    });
  };
  const addPour = (target: { top: number[]; bottom: number[] }, pour: ElectricalPour): void => {
    add(target, facesOf([pour.layer], outer), (into) => {
      pushRings(into, pour.rings);
    });
  };

  return {
    nets: (netIds) => {
      const target = { top: [] as number[], bottom: [] as number[] };
      const wanted = new Set<string>(netIds);
      if (wanted.size === 0) {
        return target;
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
      return target;
    },
    feature: (featureId) => {
      const target = { top: [] as number[], bottom: [] as number[] };
      if (featureId === undefined) {
        return target;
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
      return target;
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
