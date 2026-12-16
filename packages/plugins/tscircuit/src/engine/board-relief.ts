/**
 * Relief surfaces of the presentation board: smooth height fields over a 2D region, built from offset rings.
 *
 * A region and a few insets (or outsets) of it are nested rings. The band between each pair of consecutive rings is
 * triangulated with earcut, every vertex takes a height from the ring it lies on (found by exact coordinate) or from a
 * caller's height function, and the surface gets smooth, area-weighted normals. Two board features use it:
 *
 * - the mask over copper, bevelled from the laminate mask's height at a trace's outline to the ridge top at a small
 *   inset ({@link maskBevel}), so a trace's edge is a sloped, highlight-catching band, not a vertical step;
 * - solder joints (`solderJoint` in `solder-fillets.ts`), whose meniscus falls from a termination to the pad's
 *   edge.
 *
 * Coordinates are the board frame: millimetres, x and y as in circuit JSON, and the height measured outward from a
 * reference plane the caller chooses. It lives in the lazily loaded engine so the toolkit stays small.
 */

import type { Document, Material, Node } from '@gltf-transform/core';
import earcut from 'earcut';
import type { CrossSection, ManifoldToplevel, SimplePolygon, Vec2 } from '@tscircuit/manifold-2d';

/** A triangulated height field: board-frame positions `[x, y, h, ...]`, unit normals and CCW (outward) triangles. */
export type Relief = {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
};

/** The topology of nested ring bands, before heights: vertex coordinates, ring membership and triangles. */
export type RingBands = {
  /** `[x, y, ...]` per vertex. */
  readonly xy: Float64Array;
  /** The ring whose contour holds each vertex, or `-1` when it lies on none (found by distance instead). */
  readonly ring: Int32Array;
  /** Whether each vertex belongs to the innermost ring's own flat surface ({@link ringBands} `flatTop`). */
  readonly plateau: Uint8Array<ArrayBuffer>;
  /** Three vertex indices per triangle, counter-clockwise seen from outside (+h). */
  readonly indices: Uint32Array;
  /** Pairs of vertex indices along the outer ring's contours, in contour order, for a skirt wall. */
  readonly skirt: Uint32Array;
};

/**
 * A vertex's key for ring membership: its coordinates to 1 nm. Booleans hand back a ring's vertices through Clipper's
 * fixed-point coordinates, so they match a ring's own vertices to well under that, not bit for bit.
 */
const vertexKey = (x: number, y: number): string => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;

/** Twice the signed area of a contour; positive for counter-clockwise (an outer contour in Manifold's convention). */
const signedArea = (contour: SimplePolygon): number => {
  let area = 0;
  for (let index = 0, previous = contour.length - 1; index < contour.length; previous = index++) {
    const [ax, ay] = contour[previous]!;
    const [bx, by] = contour[index]!;
    area += ax * by - bx * ay;
  }
  return area;
};

const insideContour = (contour: SimplePolygon, x: number, y: number): boolean => {
  let inside = false;
  for (let index = 0, previous = contour.length - 1; index < contour.length; previous = index++) {
    const [ax, ay] = contour[index]!;
    const [bx, by] = contour[previous]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) {
      inside = !inside;
    }
  }
  return inside;
};

/**
 * The nearest point on the edges of some contours.
 * @param contours - The contours.
 * @param x - The point's x.
 * @param y - The point's y.
 * @returns The nearest point's x and y, and its distance in millimetres.
 */
export const nearestOnContours = (
  contours: readonly SimplePolygon[],
  x: number,
  y: number,
): [number, number, number] => {
  let nearest: [number, number, number] = [x, y, Number.POSITIVE_INFINITY];
  for (const contour of contours) {
    for (let index = 0, previous = contour.length - 1; index < contour.length; previous = index++) {
      const [ax, ay] = contour[previous]!;
      const [bx, by] = contour[index]!;
      const dx = bx - ax;
      const dy = by - ay;
      const length = dx * dx + dy * dy;
      const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length));
      const [px, py] = [ax + t * dx, ay + t * dy];
      const distance = Math.hypot(x - px, y - py);
      if (distance < nearest[2]) {
        nearest = [px, py, distance];
      }
    }
  }
  return nearest;
};

/**
 * Distance from a point to the nearest edge of some contours.
 * @param contours - The contours.
 * @param x - The point's x.
 * @param y - The point's y.
 * @returns Millimetres.
 */
export const distanceToContours = (contours: readonly SimplePolygon[], x: number, y: number): number =>
  nearestOnContours(contours, x, y)[2];

/**
 * Whether a point lies inside a region given as contours (outer counter-clockwise, holes clockwise).
 * @param contours - The region's contours.
 * @param x - The point's x.
 * @param y - The point's y.
 * @returns `true` inside.
 */
export const insideContours = (contours: readonly SimplePolygon[], x: number, y: number): boolean => {
  let winding = 0;
  for (const contour of contours) {
    if (insideContour(contour, x, y)) {
      winding += signedArea(contour) > 0 ? 1 : -1;
    }
  }
  return winding > 0;
};

/**
 * Triangulates one region piece (an outer contour with its holes) with earcut and appends counter-clockwise triangles.
 * @param contours - The piece's contours, from `CrossSection.toPolygons()` of a decomposed piece.
 * @param indexOf - The mesh index of a contour vertex.
 * @param out - Triangle indices to append to.
 */
const triangulatePiece = (contours: SimplePolygon[], indexOf: (point: Vec2) => number, out: number[]): void => {
  const outers = contours.filter((contour) => signedArea(contour) > 0);
  const holes = contours.filter((contour) => signedArea(contour) < 0);
  for (const outer of outers) {
    const own =
      outers.length === 1
        ? holes
        : holes.filter((hole) => hole.length > 0 && insideContour(outer, hole[0]![0], hole[0]![1]));
    const rings = [outer, ...own];
    const flat: number[] = [];
    const holeStarts: number[] = [];
    const points: Vec2[] = [];
    for (const [ringIndex, contour] of rings.entries()) {
      if (ringIndex > 0) {
        holeStarts.push(points.length);
      }
      for (const point of contour) {
        flat.push(point[0], point[1]);
        points.push(point);
      }
    }
    const triangles = earcut(flat, holeStarts, 2);
    for (let index = 0; index + 2 < triangles.length; index += 3) {
      const a = points[triangles[index]!]!;
      const b = points[triangles[index + 1]!]!;
      const c = points[triangles[index + 2]!]!;
      const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (area === 0) {
        continue;
      }
      const [ia, ib, ic] = [indexOf(a), indexOf(b), indexOf(c)];
      if (area > 0) {
        out.push(ia, ib, ic);
      } else {
        out.push(ia, ic, ib);
      }
    }
  }
};

/**
 * Triangulates the bands between nested rings: `rings[0]` minus `rings[1]`, `rings[1]` minus `rings[2]`, and so on,
 * then the innermost ring itself. Vertices shared by two bands are one vertex, so the surface is connected and its
 * normals smooth across ring boundaries. Each vertex records the ring whose contour holds it, by exact coordinate.
 *
 * @param rings - Outer to inner; each lies inside the one before. The caller keeps ownership.
 * @param options - `flatTop`: the innermost ring's surface gets its own vertices (a crease at its edge), so a wide flat
 *   top keeps an upward normal instead of interpolating the slope's.
 * @returns The bands' topology.
 */
export const ringBands = (
  rings: readonly CrossSection[],
  { flatTop = false }: { flatTop?: boolean } = {},
): RingBands => {
  const xy: number[] = [];
  const ringOf: number[] = [];
  const plateauOf: number[] = [];
  const triangles: number[] = [];
  const membership = new Map<string, number>();
  const contoursOf = rings.map((ring) => ring.toPolygons());
  for (const [ring, contours] of contoursOf.entries()) {
    for (const contour of contours) {
      for (const [x, y] of contour) {
        const key = vertexKey(x, y);
        if (!membership.has(key)) {
          membership.set(key, ring);
        }
      }
    }
  }
  // A vertex rounded across a grid line: look in the neighbouring cells.
  const ringNear = (x: number, y: number): number => {
    const [gx, gy] = [Math.round(x * 1e6), Math.round(y * 1e6)];
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const ring = membership.get(`${gx + dx},${gy + dy}`);
        if (ring !== undefined) {
          return ring;
        }
      }
    }
    return -1;
  };
  const shared = new Map<string, number>();
  const plateau = new Map<string, number>();
  const vertex = (map: Map<string, number>, isPlateau: boolean) => (point: Vec2) => {
    const key = vertexKey(point[0], point[1]);
    let index = map.get(key);
    if (index === undefined) {
      index = ringOf.length;
      map.set(key, index);
      xy.push(point[0], point[1]);
      ringOf.push(membership.get(key) ?? ringNear(point[0], point[1]));
      plateauOf.push(isPlateau ? 1 : 0);
    }
    return index;
  };
  const triangulate = (region: CrossSection, indexOf: (point: Vec2) => number): void => {
    const pieces = region.decompose();
    try {
      for (const piece of pieces) {
        triangulatePiece(piece.toPolygons(), indexOf, triangles);
      }
    } finally {
      for (const piece of pieces) {
        piece.delete();
      }
    }
  };
  for (let ring = 0; ring + 1 < rings.length; ring++) {
    const band = rings[ring]!.subtract(rings[ring + 1]!);
    try {
      triangulate(band, vertex(shared, false));
    } finally {
      band.delete();
    }
  }
  const innermost = rings.at(-1);
  if (innermost) {
    triangulate(innermost, flatTop ? vertex(plateau, true) : vertex(shared, false));
  }
  const skirt: number[] = [];
  const outerVertex = vertex(shared, false);
  for (const contour of contoursOf[0] ?? []) {
    for (let index = 0, previous = contour.length - 1; index < contour.length; previous = index++) {
      skirt.push(outerVertex(contour[previous]!), outerVertex(contour[index]!));
    }
  }
  return {
    xy: Float64Array.from(xy),
    ring: Int32Array.from(ringOf),
    plateau: Uint8Array.from(plateauOf),
    indices: Uint32Array.from(triangles),
    skirt: Uint32Array.from(skirt),
  };
};

/**
 * Triangulates a region on a square grid for a smooth height field: whole cells as two triangles, cells the region's
 * outline crosses clipped to it, so every triangle is compact and a curved surface sampled on it has no long slivers
 * (which ring bands make along a long straight edge). The plateau, when given, is triangulated on its own vertices,
 * as `ringBands`' `flatTop` keeps it, and stays out of the grid.
 *
 * @param m - The Manifold module, to clip the outline's cells.
 * @param region - The region (the caller keeps ownership).
 * @param options - `spacing`: the cell size; `plateau`: the flat inner region, inside `region`.
 * @returns The topology; every vertex's ring is `-1`, and `skirt` holds the region's outline as the triangles meet it.
 */
export const gridBands = (
  m: ManifoldToplevel,
  region: CrossSection,
  { spacing, plateau }: { spacing: number; plateau?: CrossSection },
): RingBands => {
  const xy: number[] = [];
  const plateauOf: number[] = [];
  const triangles: number[] = [];
  const indexMaps = [new Map<string, number>(), new Map<string, number>()];
  const vertex = (isPlateau: 0 | 1) => (point: Vec2) => {
    const key = vertexKey(point[0], point[1]);
    const map = indexMaps[isPlateau]!;
    let index = map.get(key);
    if (index === undefined) {
      index = plateauOf.length;
      map.set(key, index);
      xy.push(point[0], point[1]);
      plateauOf.push(isPlateau);
    }
    return index;
  };
  const triangulate = (section: CrossSection, indexOf: (point: Vec2) => number): void => {
    const pieces = section.decompose();
    try {
      for (const piece of pieces) {
        triangulatePiece(piece.toPolygons(), indexOf, triangles);
      }
    } finally {
      for (const piece of pieces) {
        piece.delete();
      }
    }
  };
  const wet = plateau ? region.subtract(plateau) : region;
  try {
    // A plateau covering the whole region leaves no grid (and an empty region no finite bounds).
    const contours = wet.isEmpty() ? [] : wet.toPolygons();
    const bounds = contours.length === 0 ? { min: [0, 0], max: [0, 0] } : wet.bounds();
    const [x0, y0] = [bounds.min[0], bounds.min[1]];
    const columns = Math.max(1, Math.ceil((bounds.max[0] - x0) / spacing));
    const rows = Math.max(1, Math.ceil((bounds.max[1] - y0) / spacing));
    const gridX = (column: number): number => (column === columns ? bounds.max[0] : x0 + column * spacing);
    const gridY = (row: number): number => (row === rows ? bounds.max[1] : y0 + row * spacing);
    const cellOf = (value: number, origin: number, count: number): number =>
      Math.min(Math.max(Math.floor((value - origin) / spacing), 0), count - 1);
    // The cells an outline edge's bounding box touches: these are clipped, the rest are whole or empty.
    const crossed = new Set<number>();
    for (const contour of contours) {
      for (let index = 0, previous = contour.length - 1; index < contour.length; previous = index++) {
        const [ax, ay] = contour[previous]!;
        const [bx, by] = contour[index]!;
        for (
          let column = cellOf(Math.min(ax, bx), x0, columns);
          column <= cellOf(Math.max(ax, bx), x0, columns);
          column++
        ) {
          for (let row = cellOf(Math.min(ay, by), y0, rows); row <= cellOf(Math.max(ay, by), y0, rows); row++) {
            crossed.add(row * columns + column);
          }
        }
      }
    }
    const indexOf = vertex(0);
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const [left, right, bottom, top] = [gridX(column), gridX(column + 1), gridY(row), gridY(row + 1)];
        if (crossed.has(row * columns + column)) {
          const cell = m.CrossSection.square([right - left, top - bottom]).translate([left, bottom]);
          const clipped = cell.intersect(wet);
          try {
            triangulate(clipped, indexOf);
          } finally {
            cell.delete();
            clipped.delete();
          }
        } else if (insideContours(contours, (left + right) / 2, (bottom + top) / 2)) {
          const [a, b, c, d] = [
            indexOf([left, bottom]),
            indexOf([right, bottom]),
            indexOf([right, top]),
            indexOf([left, top]),
          ];
          triangles.push(a, b, c, a, c, d);
        }
      }
    }
  } finally {
    if (wet !== region) {
      wet.delete();
    }
  }
  if (plateau) {
    const inside = plateau.intersect(region);
    try {
      triangulate(inside, vertex(1));
    } finally {
      inside.delete();
    }
  }
  // The skirt follows the triangles' own edges along the region's outline, so it meets them without a crack.
  const outline = region.toPolygons();
  const uses = new Map<string, number>();
  for (let triangle = 0; triangle < triangles.length; triangle += 3) {
    for (let corner = 0; corner < 3; corner++) {
      const [a, b] = [triangles[triangle + corner]!, triangles[triangle + ((corner + 1) % 3)]!];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  const skirt: number[] = [];
  for (let triangle = 0; triangle < triangles.length; triangle += 3) {
    for (let corner = 0; corner < 3; corner++) {
      const [a, b] = [triangles[triangle + corner]!, triangles[triangle + ((corner + 1) % 3)]!];
      if (uses.get(a < b ? `${a},${b}` : `${b},${a}`) !== 1) {
        continue;
      }
      const [mx, my] = [(xy[a * 2]! + xy[b * 2]!) / 2, (xy[a * 2 + 1]! + xy[b * 2 + 1]!) / 2];
      if (distanceToContours(outline, mx, my) < 1e-5) {
        skirt.push(a, b);
      }
    }
  }
  return {
    xy: Float64Array.from(xy),
    ring: new Int32Array(plateauOf.length).fill(-1),
    plateau: Uint8Array.from(plateauOf),
    indices: Uint32Array.from(triangles),
    skirt: Uint32Array.from(skirt),
  };
};

/**
 * Gives ring bands their heights and normals.
 *
 * @param bands - The topology ({@link ringBands}).
 * @param heights - The height of each vertex.
 * @param skirtBase - When given, a vertical wall runs from this height up to the outer ring's contours, facing out, so
 *   the surface closes against whatever it stands on.
 * @returns The relief.
 */
export const reliefOf = (bands: RingBands, heights: Float64Array, skirtBase?: number): Relief => {
  const vertexCount = bands.ring.length;
  const skirtEdges = skirtBase === undefined ? 0 : bands.skirt.length / 2;
  const total = vertexCount + skirtEdges * 4;
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const accumulated = new Float64Array(vertexCount * 3);
  for (let index = 0; index < vertexCount; index++) {
    positions[index * 3] = bands.xy[index * 2]!;
    positions[index * 3 + 1] = bands.xy[index * 2 + 1]!;
    positions[index * 3 + 2] = heights[index]!;
  }
  const { indices } = bands;
  for (let triangle = 0; triangle + 2 < indices.length; triangle += 3) {
    const [a, b, c] = [indices[triangle]!, indices[triangle + 1]!, indices[triangle + 2]!];
    const ux = bands.xy[b * 2]! - bands.xy[a * 2]!;
    const uy = bands.xy[b * 2 + 1]! - bands.xy[a * 2 + 1]!;
    const uz = heights[b]! - heights[a]!;
    const vx = bands.xy[c * 2]! - bands.xy[a * 2]!;
    const vy = bands.xy[c * 2 + 1]! - bands.xy[a * 2 + 1]!;
    const vz = heights[c]! - heights[a]!;
    // Area-weighted: the cross product's length is twice the triangle's area.
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const corner of [a, b, c]) {
      const offset = corner * 3;
      accumulated.set(
        [accumulated[offset]! + nx, accumulated[offset + 1]! + ny, accumulated[offset + 2]! + nz],
        offset,
      );
    }
  }
  for (let index = 0; index < vertexCount; index++) {
    const [nx, ny, nz] = [accumulated[index * 3]!, accumulated[index * 3 + 1]!, accumulated[index * 3 + 2]!];
    const length = Math.hypot(nx, ny, nz);
    if (bands.plateau[index] === 1 || length === 0) {
      normals[index * 3 + 2] = 1;
    } else {
      normals[index * 3] = nx / length;
      normals[index * 3 + 1] = ny / length;
      normals[index * 3 + 2] = nz / length;
    }
  }
  const all = [...indices];
  if (skirtBase !== undefined) {
    let next = vertexCount;
    for (let edge = 0; edge < skirtEdges; edge++) {
      const a = bands.skirt[edge * 2]!;
      const b = bands.skirt[edge * 2 + 1]!;
      const [ax, ay, bx, by] = [bands.xy[a * 2]!, bands.xy[a * 2 + 1]!, bands.xy[b * 2]!, bands.xy[b * 2 + 1]!];
      const length = Math.hypot(bx - ax, by - ay);
      if (length === 0) {
        continue;
      }
      // Outward for a counter-clockwise outer contour and for a clockwise hole alike.
      const [nx, ny] = [(by - ay) / length, -(bx - ax) / length];
      const corners: Array<[number, number, number]> = [
        [ax, ay, skirtBase],
        [bx, by, skirtBase],
        [bx, by, heights[b]!],
        [ax, ay, heights[a]!],
      ];
      for (const [offset, corner] of corners.entries()) {
        positions.set(corner, (next + offset) * 3);
        normals.set([nx, ny, 0], (next + offset) * 3);
      }
      all.push(next, next + 1, next + 2, next, next + 2, next + 3);
      next += 4;
    }
  }
  return { positions, normals, indices: Uint32Array.from(all) };
};

/** Segments per full turn of a round join in the relief's offsets: smooth at a few tens of micrometres. */
const reliefJoinSegments = 16;

/**
 * The mask over copper with a bevelled edge: from `foot` at the region's outline it rises along a quarter-sine profile
 * (steep at the foot, rounding over at the top) to `top` at an inset of `width`, and is flat inside that. The outline
 * closes down to `base` with a skirt wall.
 *
 * @param region - The mask over copper (the caller keeps ownership).
 * @param profile - Heights and the bevel's width, in millimetres; `steps` inset rings (2 or 3) round the profile.
 * @returns The relief, or `undefined` for an empty region.
 */
export const maskBevel = (
  region: CrossSection,
  { base, foot, top, width, steps = 3 }: { base: number; foot: number; top: number; width: number; steps?: number },
): Relief | undefined => {
  if (region.isEmpty()) {
    return undefined;
  }
  const insets = Array.from({ length: steps }, (_, step) => (width * (step + 1)) / steps);
  const rings: CrossSection[] = [region];
  try {
    for (const inset of insets) {
      const ring = region.offset(-inset, 'Round', 2, reliefJoinSegments);
      if (ring.isEmpty()) {
        ring.delete();
        break;
      }
      rings.push(ring);
    }
    const ringHeights = [0, ...insets].map((inset) => foot + (top - foot) * Math.sin((Math.PI / 2) * (inset / width)));
    const bands = ringBands(rings, { flatTop: true });
    const ringContours = rings.map((ring) => ring.toPolygons());
    const heights = new Float64Array(bands.ring.length);
    for (let index = 0; index < heights.length; index++) {
      let ring = bands.ring[index]!;
      if (ring < 0) {
        // A vertex the band boolean made: it lies on the nearer of the rings.
        const [x, y] = [bands.xy[index * 2]!, bands.xy[index * 2 + 1]!];
        let nearest = Number.POSITIVE_INFINITY;
        for (const [candidate, contours] of ringContours.entries()) {
          const distance = distanceToContours(contours, x, y);
          if (distance < nearest) {
            nearest = distance;
            ring = candidate;
          }
        }
      }
      // The innermost ring is shallower than `width` where a feature is too narrow for every inset.
      heights[index] = ringHeights[bands.plateau[index] === 1 ? rings.length - 1 : ring]!;
    }
    return reliefOf(bands, heights, base);
  } finally {
    for (const ring of rings.slice(1)) {
      ring.delete();
    }
  }
};

/**
 * Append board-frame height fields as one smooth-shaded, indexed primitive. Heights are measured outward from `offset`
 * above the core face of `side`; the bottom side mirrors them.
 * @param document - The glTF document.
 * @param node - The board node the primitive joins.
 * @param name - The accessors' name prefix.
 * @param reliefs - Height fields in the board frame.
 * @param placement - The side, the board's half thickness, the base height above the core face and the material.
 */
// oxlint-disable-next-line eslint/max-params -- as `addSlab`: a surface, its side and height, and a material.
export const addRelief = (
  document: Document,
  node: Node,
  name: string,
  reliefs: readonly Relief[],
  { side, half, offset, material }: { side: 'top' | 'bottom'; half: number; offset: number; material: Material },
): void => {
  const vertexCount = reliefs.reduce((total, relief) => total + relief.positions.length / 3, 0);
  const indexCount = reliefs.reduce((total, relief) => total + relief.indices.length, 0);
  if (indexCount === 0) {
    return;
  }
  const sign = side === 'top' ? 1 : -1;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  // 16-bit indices when they fit: half the index bytes of a board's relief.
  const indices = vertexCount <= 0xff_ff ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
  let vertexBase = 0;
  let indexBase = 0;
  for (const relief of reliefs) {
    const count = relief.positions.length / 3;
    for (let vertex = 0; vertex < count; vertex++) {
      const [x, y, h] = relief.positions.subarray(vertex * 3, vertex * 3 + 3) as unknown as [number, number, number];
      const [nx, ny, nz] = relief.normals.subarray(vertex * 3, vertex * 3 + 3) as unknown as [number, number, number];
      // PCB (x, y, z) to the converter's scene (-x, z, y); the bottom side mirrors z.
      positions.set([-x, sign * (half + offset + h), y], (vertexBase + vertex) * 3);
      normals.set([-nx, sign * nz, ny], (vertexBase + vertex) * 3);
    }
    const base = vertexBase;
    for (let index = 0; index < relief.indices.length; index += 3) {
      const [a, b, c] = [0, 1, 2].map((corner) => relief.indices[index + corner]! + base) as [number, number, number];
      // Mirroring reverses the winding.
      indices.set(side === 'top' ? [a, b, c] : [a, c, b], indexBase + index);
    }
    vertexBase += count;
    indexBase += relief.indices.length;
  }
  const buffer = document.getRoot().listBuffers()[0] ?? document.createBuffer();
  const primitive = document
    .createPrimitive()
    .setMaterial(material)
    .setAttribute(
      'POSITION',
      document.createAccessor(`${name}-position`).setType('VEC3').setArray(positions).setBuffer(buffer),
    )
    .setAttribute(
      'NORMAL',
      document.createAccessor(`${name}-normal`).setType('VEC3').setArray(normals).setBuffer(buffer),
    )
    .setIndices(document.createAccessor(`${name}-index`).setType('SCALAR').setArray(indices).setBuffer(buffer));
  let target = node.getMesh();
  if (!target) {
    target = document.createMesh('pcb');
    node.setMesh(target);
  }
  target.addPrimitive(primitive);
};

/** The mask's bevel over copper: its width from a copper edge to the ridge top, at most, millimetres. */
const maskBevelWidth = 0.04;
/** The bevel stays under this fraction of the narrowest trace's width, so a thin trace keeps a flat top. */
const maskBevelShare = 0.38;

/**
 * Append one side's mask over copper, bevelled ({@link maskBevel}) from the laminate mask's height at the copper's
 * outline to the ridge top, as liquid photoimageable mask thins over a trace's corner.
 *
 * @param document - The glTF document.
 * @param node - The board node the primitive joins.
 * @param region - The side's mask over copper (the caller keeps ownership).
 * @param bevel - The side, the board's half thickness, the mask's heights over laminate (`foot`) and over copper
 *   (`top`) above the core face, the circuit JSON (whose narrowest trace on the side bounds the bevel's width) and the
 *   material.
 */
// oxlint-disable-next-line eslint/max-params -- as `addRelief`: a surface, where it goes, and its profile and material.
export const addMaskBevel = (
  document: Document,
  node: Node,
  region: CrossSection,
  bevel: {
    side: 'top' | 'bottom';
    half: number;
    foot: number;
    top: number;
    elements: ReadonlyArray<{ type: string }>;
    material: Material;
  },
): void => {
  const { side, half, foot, top, elements, material } = bevel;
  let narrowest = Number.POSITIVE_INFINITY;
  for (const element of elements as ReadonlyArray<Record<string, unknown>>) {
    const route: unknown = element['route'];
    if (element['type'] === 'pcb_trace' && Array.isArray(route)) {
      for (const point of route as Array<Record<string, unknown>>) {
        const { width } = point;
        if (point['route_type'] === 'wire' && (point['layer'] === 'bottom') === (side === 'bottom')) {
          narrowest = Math.min(narrowest, typeof width === 'number' && width > 0 ? width : 0.15);
        }
      }
    }
  }
  const relief = maskBevel(region, {
    base: 0,
    foot,
    top,
    width: Math.min(maskBevelWidth, maskBevelShare * narrowest),
  });
  if (relief) {
    addRelief(document, node, `${side}-mask-copper`, [relief], { side, half, offset: 0, material });
  }
};
