/**
 * The plated bore wall of the presentation board: one primitive per board holding the inner surface of every plated
 * drill's plating, from mouth to mouth, with a plating knee where the finish is exposed at the rim and the bore's
 * geometric visibility as glTF texture coordinates for the occlusion lookup ({@link boreOcclusionCoordinate}).
 *
 * The plating's outer face lies back to back with the core's drilled wall and its ends under the pad's finish or
 * mask, so neither is ever seen: only the face into the bore is drawn. Where the finish is exposed, the wall rounds
 * over onto the pad top through a quarter round of the plating's thickness (conformal plating deposited on a drilled
 * corner rounds it to about its own thickness), so the rim is a narrow band turning from the pad's light into the bore
 * rather than a razor edge. Where the mask covers the rim, the wall ends at the core face, under the mask.
 *
 * Coordinates are the board frame (millimetres, x and y as circuit JSON, z up through the board, 0 at its middle) and
 * are written in the converter's scene frame (scene X = -x, Y = z, Z = y).
 */

import type { Document, Material, Node } from '@gltf-transform/core';
import type { CrossSection, SimplePolygon, Vec2 } from '@tscircuit/manifold-2d';

import { boreDepthOf, boreOcclusionCoordinate } from '#engine/bore-occlusion.js';
import { creaseCosine } from '#engine/shading.js';

/** One board side's regions that decide how a bore's mouth ends there (the caller keeps ownership). */
export type BoreSide = {
  /** Exposed pad finish: the wall rounds over onto it. */
  readonly exposed: CrossSection;
  /** Tented drills: the mask closes the mouth. */
  readonly tents: CrossSection;
  /** Outer copper: an open mouth under the mask stands at the mask's height over copper rather than over laminate. */
  readonly copper: CrossSection;
};

/** The heights a bore's mouths stand at, above the core face, millimetres. */
export type BoreMouths = {
  /** The exposed finish's top: the knee ends here. */
  readonly finish: number;
  /** The mask's top over copper, for a mouth the mask surrounds without closing. */
  readonly maskOverCopper: number;
  /** The mask's top over laminate, for a mouth with no pad on that side. */
  readonly maskOverLaminate: number;
};

/** Bands of the plating knee's quarter round: four, so its normal turns 22.5° per band. */
const kneeBands = 4;

/**
 * A slotted bore's straight walls see out of it as a trench does, not as a round hole of the slot's width: a round
 * hole of 1.6 widths matches a long trench's visibility within 15% from 0.3 to 2 widths deep, so straight walls take
 * that diameter and round ends the slot's width.
 */
const trenchDiameter = 1.6;

/**
 * A point's key: its coordinates to 1 nm.
 * @param x - The x coordinate, millimetres.
 * @param y - The y coordinate, millimetres.
 * @returns The key.
 */
const vertexKey = (x: number, y: number): string => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;
/**
 * The entry for a point, searching two grid steps each way for one rounded across a grid line.
 * @param map - Entries by {@link vertexKey}.
 * @param point - The point.
 * @returns The entry, if one lies within 2 nm on each axis.
 */
const findNear = <T>(map: ReadonlyMap<string, T>, [x, y]: Vec2): T | undefined => {
  const [gx, gy] = [Math.round(x * 1e6), Math.round(y * 1e6)];
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      const found = map.get(`${gx + dx},${gy + dy}`);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
};

const distanceToSegment = ([px, py]: Vec2, [ax, ay]: Vec2, [bx, by]: Vec2): number => {
  const [dx, dy] = [bx - ax, by - ay];
  const length = dx * dx + dy * dy;
  const t = length > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};

/** Grid cell of the point-in-region index, millimetres. */
const regionCell = 0.5;

/**
 * Point-in-region tests over a region's contours (even-odd over every contour around the point, which for Manifold's
 * non-overlapping outlines and holes is the positive fill), only against the contours whose bounds hold the point.
 * @param region - The region (the caller keeps ownership).
 * @returns Whether a point lies inside it.
 */
const regionTest = (region: CrossSection): ((point: Vec2) => boolean) => {
  const contours = region.toPolygons();
  const cells = new Map<string, number[]>();
  for (const [index, contour] of contours.entries()) {
    const xs = contour.map(([x]) => x);
    const ys = contour.map(([, y]) => y);
    for (let ix = Math.floor(Math.min(...xs) / regionCell); ix <= Math.floor(Math.max(...xs) / regionCell); ix++) {
      for (let iy = Math.floor(Math.min(...ys) / regionCell); iy <= Math.floor(Math.max(...ys) / regionCell); iy++) {
        const key = `${ix},${iy}`;
        cells.set(key, [...(cells.get(key) ?? []), index]);
      }
    }
  }
  return ([x, y]) => {
    let inside = false;
    for (const index of cells.get(`${Math.floor(x / regionCell)},${Math.floor(y / regionCell)}`) ?? []) {
      const contour = contours[index]!;
      for (let corner = 0, previous = contour.length - 1; corner < contour.length; previous = corner++) {
        const [ax, ay] = contour[corner]!;
        const [bx, by] = contour[previous]!;
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) {
          inside = !inside;
        }
      }
    }
    return inside;
  };
};

/**
 * The narrowest width of a set of points: the least, over the edges of their convex hull, of the farthest point from
 * the edge's line. A round bore's diameter; a slot's width.
 * @param points - The points.
 * @returns The width, millimetres; 0 for fewer than three points not on a line.
 */
const minimumWidth = (points: readonly Vec2[]): number => {
  const turn = (a: Vec2, b: Vec2, c: Vec2): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const sorted = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  const chain = (list: readonly Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const point of list) {
      while (out.length >= 2 && turn(out.at(-2)!, out.at(-1)!, point) <= 0) {
        out.pop();
      }
      out.push(point);
    }
    return out.slice(0, -1);
  };
  const hull = [...chain(sorted), ...chain(sorted.toReversed())];
  let width = Number.POSITIVE_INFINITY;
  for (const [index, a] of hull.entries()) {
    const b = hull[(index + 1) % hull.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length === 0) {
      continue;
    }
    let farthest = 0;
    for (const point of hull) {
      farthest = Math.max(farthest, Math.abs(turn(a, b, point)) / length);
    }
    width = Math.min(width, farthest);
  }
  return Number.isFinite(width) && width > 0 ? width : 0;
};

/** How a bore's mouth ends on one side. */
type Mouth = { kind: 'knee' } | { kind: 'closed' } | { kind: 'open'; height: number };

/**
 * Append the bore wall of every plated drill as one indexed primitive.
 *
 * @param document - The glTF document.
 * @param node - The board node the primitive joins.
 * @param bore - The plating rings, from each bore out to its drill wall, cut by every other hole (the caller keeps
 *   ownership), the open bores (the union of every finished hole), and each side's regions.
 * @param placement - The board's half thickness, the plating's thickness, the mouths' heights and the material.
 * @returns Whether anything was drawn.
 * @public
 */
// oxlint-disable-next-line eslint/max-params -- as `addRelief`: a surface, where it goes, and its profile and material.
export const addBoreWall = (
  document: Document,
  node: Node,
  bore: { barrels: CrossSection; bores: CrossSection; sides: Record<'top' | 'bottom', BoreSide> },
  placement: { half: number; wall: number; mouths: BoreMouths; material: Material; name: string },
): boolean => {
  const { half, wall, mouths, material, name } = placement;
  // Each vertex of an open bore's outline with its neighbours, to recognise the plating's edges that face a bore.
  const boreNeighbours = new Map<string, [Vec2, Vec2]>();
  for (const contour of bore.bores.toPolygons()) {
    for (const [index, point] of contour.entries()) {
      boreNeighbours.set(vertexKey(point[0], point[1]), [
        contour[(index + contour.length - 1) % contour.length]!,
        contour[(index + 1) % contour.length]!,
      ]);
    }
  }
  const onBoreSegment = (vertex: Vec2, other: Vec2): boolean => {
    const neighbours = findNear(boreNeighbours, vertex);
    return neighbours?.some((neighbour) => distanceToSegment(other, vertex, neighbour) < 1e-5) === true;
  };
  const facesBore = (a: Vec2, b: Vec2): boolean => onBoreSegment(a, b) || onBoreSegment(b, a);

  const contours: SimplePolygon[] = bore.barrels.toPolygons();
  // The plating's own vertices, so a knee's top lands on the drill wall's vertex the finish shares.
  const ringVertices = new Map<string, Vec2>();
  for (const contour of contours) {
    for (const point of contour) {
      ringVertices.set(vertexKey(point[0], point[1]), point);
    }
  }
  const tests = {
    top: {
      exposed: regionTest(bore.sides.top.exposed),
      tents: regionTest(bore.sides.top.tents),
      copper: regionTest(bore.sides.top.copper),
    },
    bottom: {
      exposed: regionTest(bore.sides.bottom.exposed),
      tents: regionTest(bore.sides.bottom.tents),
      copper: regionTest(bore.sides.bottom.copper),
    },
  };
  const mouthAt = (side: 'top' | 'bottom', point: Vec2): Mouth => {
    const test = tests[side];
    if (test.exposed(point)) {
      return { kind: 'knee' };
    }
    if (test.tents(point)) {
      return { kind: 'closed' };
    }
    return { kind: 'open', height: test.copper(point) ? mouths.maskOverCopper : mouths.maskOverLaminate };
  };

  const positions: number[] = [];
  const normals: number[] = [];
  const coordinates: number[] = [];
  const indices: number[] = [];
  // Board (x, y, z) to the converter's scene (-x, z, y): a proper rotation, so winding holds.
  const vertex = (point: readonly [number, number, number], normal: readonly [number, number, number], uv: Vec2) => {
    positions.push(-point[0], point[2], point[1]);
    normals.push(-normal[0], normal[2], normal[1]);
    coordinates.push(uv[0], uv[1]);
    return positions.length / 3 - 1;
  };
  const kneeAngles = Array.from({ length: kneeBands + 1 }, (_, band) => ((band / kneeBands) * Math.PI) / 2);
  // A knee point tilted θ from the wall sees half its hemisphere out of the bore plus the share of the rest the tilt
  // turns toward the open sky, ½(1 + sin θ): read from the lookup at the mouth along one axis (0.5) and, along the
  // other, at the depth whose visibility is the remaining ½ sin θ.
  const kneeDepths = kneeAngles.map((theta) => boreDepthOf(Math.sin(theta) / 2));

  for (const contour of contours) {
    const count = contour.length;
    const facing = Array.from({ length: count }, (_, edge) => facesBore(contour[edge]!, contour[(edge + 1) % count]!));
    if (!facing.includes(true)) {
      continue;
    }
    // Each edge's outward normal: right of its direction (Manifold winds outlines counter-clockwise and holes
    // clockwise, the region on the left), which faces into the bore.
    const edgeNormals = Array.from({ length: count }, (_, edge): Vec2 => {
      const [ax, ay] = contour[edge]!;
      const [bx, by] = contour[(edge + 1) % count]!;
      const length = Math.hypot(bx - ax, by - ay) || 1;
      return [(by - ay) / length, (ax - bx) / length];
    });
    const edgeLength = (edge: number): number => {
      const [ax, ay] = contour[edge]!;
      const [bx, by] = contour[(edge + 1) % count]!;
      return Math.hypot(bx - ax, by - ay);
    };
    const width = minimumWidth(
      contour.filter((_, index) => facing[index] === true || facing[(index + count - 1) % count] === true),
    );
    if (width === 0) {
      continue;
    }
    const columns = new Map<string, number[]>();
    // The column of vertices up the wall at `index`, for the bore edge `edge` that starts or ends there.
    const columnAt = (index: number, edge: number): number[] => {
      const [before, after] = [(index + count - 1) % count, index];
      const pair = facing[before]! && facing[after]!;
      const [n1, n2] = [edgeNormals[before]!, edgeNormals[after]!];
      const dot = n1[0] * n2[0] + n1[1] * n2[1];
      const smooth = pair && dot >= creaseCosine;
      const key = smooth ? `${index}` : `${index}:${edge}`;
      const cached = columns.get(key);
      if (cached) {
        return cached;
      }
      const own = edgeNormals[edge]!;
      const normal: Vec2 = smooth
        ? (() => {
            const length = Math.hypot(n1[0] + n2[0], n1[1] + n2[1]);
            return [(n1[0] + n2[0]) / length, (n1[1] + n2[1]) / length];
          })()
        : own;
      // Into the plating, to the drill wall: the miter of both bore edges at a corner of the outline, so a knee's
      // top lands on the drill's own vertex; perpendicular to the one bore edge where the plating's outline turns.
      const miter: Vec2 =
        pair && 1 + dot > 0.5
          ? [(-wall * (n1[0] + n2[0])) / (1 + dot), (-wall * (n1[1] + n2[1])) / (1 + dot)]
          : [-wall * own[0], -wall * own[1]];
      const point = contour[index]!;
      const rim = findNear(ringVertices, [point[0] + miter[0], point[1] + miter[1]]) ?? [
        point[0] + miter[0],
        point[1] + miter[1],
      ];
      const across: Vec2 = [rim[0] - point[0], rim[1] - point[1]];
      const middle: Vec2 = [point[0] + across[0] / 2, point[1] + across[1] / 2];
      const straight =
        (facing[before]! && edgeLength(before) > width / 4) || (facing[after]! && edgeLength(after) > width / 4);
      const diameter = straight ? trenchDiameter * width : width;
      const top = mouthAt('top', middle);
      const bottom = mouthAt('bottom', middle);
      // The mouths' heights for the straight wall's coordinates: a closed mouth reads the lookup's far edge.
      const mouthHeight = (mouth: Mouth): number | undefined =>
        mouth.kind === 'knee' ? mouths.finish : mouth.kind === 'open' ? mouth.height : undefined;
      const [topMouth, bottomMouth] = [mouthHeight(top), mouthHeight(bottom)];
      const wallCoordinate = (z: number): Vec2 => [
        topMouth === undefined
          ? boreOcclusionCoordinate(Number.POSITIVE_INFINITY)
          : boreOcclusionCoordinate((half + topMouth - z) / diameter),
        bottomMouth === undefined
          ? boreOcclusionCoordinate(Number.POSITIVE_INFINITY)
          : boreOcclusionCoordinate((z + half + bottomMouth) / diameter),
      ];
      const wallNormal: [number, number, number] = [normal[0], normal[1], 0];
      // The straight wall: from the knee's foot, a plating thickness below the finish's top, or the core face.
      const ends = {
        top: top.kind === 'knee' ? half + mouths.finish - wall : half,
        bottom: bottom.kind === 'knee' ? -(half + mouths.finish - wall) : -half,
      };
      const wallBottom = vertex([point[0], point[1], ends.bottom], wallNormal, wallCoordinate(ends.bottom));
      const wallTop = vertex([point[0], point[1], ends.top], wallNormal, wallCoordinate(ends.top));
      // A knee point at tilt θ: across the plating by 1 − cos θ of its thickness, up by sin θ, facing the same way.
      const knee = (sign: 1 | -1): number[] =>
        kneeAngles.slice(1).map((theta, band) => {
          const [cos, sin] = [Math.cos(theta), Math.sin(theta)];
          const out =
            band === kneeBands - 1
              ? rim
              : ([point[0] + across[0] * (1 - cos), point[1] + across[1] * (1 - cos)] as Vec2);
          const depth = boreOcclusionCoordinate(kneeDepths[band + 1]!);
          const mouth = boreOcclusionCoordinate(0);
          return vertex(
            [out[0], out[1], sign * (half + mouths.finish - wall + wall * sin)],
            [normal[0] * cos, normal[1] * cos, sign * sin],
            sign === 1 ? [mouth, depth] : [depth, mouth],
          );
        });
      const lower =
        bottom.kind === 'knee' ? knee(-1).toReversed() : Array.from({ length: kneeBands }, () => wallBottom);
      const upper = top.kind === 'knee' ? knee(1) : Array.from({ length: kneeBands }, () => wallTop);
      const column = [...lower, wallBottom, wallTop, ...upper];
      columns.set(key, column);
      return column;
    };
    for (let edge = 0; edge < count; edge++) {
      if (!facing[edge]) {
        continue;
      }
      const a = columnAt(edge, edge);
      const b = columnAt((edge + 1) % count, edge);
      for (let row = 0; row + 1 < a.length; row++) {
        // Seen from the bore, A to B runs left to right with height up: counter-clockwise. A knee row that collapses
        // onto the wall's end (a side with no knee) gives no triangle.
        const quad = [
          [a[row]!, b[row]!, b[row + 1]!],
          [a[row]!, b[row + 1]!, a[row + 1]!],
        ];
        indices.push(...quad.filter((triangle) => new Set(triangle).size === 3).flat());
      }
    }
  }
  if (indices.length === 0) {
    return false;
  }
  const buffer = document.getRoot().listBuffers()[0] ?? document.createBuffer();
  const vertexCount = positions.length / 3;
  const primitive = document
    .createPrimitive()
    .setMaterial(material)
    .setAttribute(
      'POSITION',
      document
        .createAccessor(`${name}-position`)
        .setType('VEC3')
        .setArray(Float32Array.from(positions))
        .setBuffer(buffer),
    )
    .setAttribute(
      'NORMAL',
      document.createAccessor(`${name}-normal`).setType('VEC3').setArray(Float32Array.from(normals)).setBuffer(buffer),
    )
    .setAttribute(
      'TEXCOORD_0',
      document
        .createAccessor(`${name}-texcoord`)
        .setType('VEC2')
        .setArray(Float32Array.from(coordinates))
        .setBuffer(buffer),
    )
    .setIndices(
      document
        .createAccessor(`${name}-index`)
        .setType('SCALAR')
        .setArray(vertexCount <= 0xff_ff ? Uint16Array.from(indices) : Uint32Array.from(indices))
        .setBuffer(buffer),
    );
  let target = node.getMesh();
  if (!target) {
    target = document.createMesh('pcb');
    node.setMesh(target);
  }
  target.addPrimitive(primitive);
  return true;
};
