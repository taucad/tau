/**
 * Relief surfaces of the presentation board: smooth height fields over a 2D region, built from offset rings.
 *
 * A region and a few insets (or outsets) of it are nested rings. The band between each pair of consecutive rings is
 * triangulated (earcut, then Delaunay flips), every vertex takes a height from the ring it lies on (found by exact coordinate) or from a
 * caller's height function, and the surface gets smooth, area-weighted normals. The mask uses it, filleted on the
 * laminate up to a conductor's knee and rounded over it to the ridge top ({@link maskProfile}), so a trace's edge is a
 * sloped, highlight-catching band, not a vertical step. A tented via's mask is a dimple over its
 * drill ({@link maskDimple}), and silkscreen is draped over that surface ({@link drape}), as ink printed on a cured
 * mask follows it.
 *
 * Coordinates are the board frame: millimetres, x and y as in circuit JSON, and the height measured outward from a
 * reference plane the caller chooses. It lives in the lazily loaded engine so the toolkit stays small.
 */

import type { Document, Material, Node } from '@gltf-transform/core';
import earcut from 'earcut';
import type { CrossSection, SimplePolygon, Vec2 } from '@tscircuit/manifold-2d';

import { creaseCosine } from '#engine/shading.js';

/** A triangulated height field: board-frame positions `[x, y, h, ...]`, unit normals and CCW (outward) triangles. */
export type Relief = {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  /** The band of each triangle ({@link RingBands} `band`); a wall takes the band of the surface it hangs from. */
  readonly band?: Int32Array;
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
  /** Pairs of vertex indices along the surface's open edges, for a skirt wall. */
  readonly skirt: Uint32Array;
  /** The band of each triangle: `n` between rings `n` and `n + 1`, the innermost ring's index for its own surface. */
  readonly band?: Int32Array;
  /** The band of the triangle each skirt edge belongs to. */
  readonly skirtBand?: Int32Array;
  /** Whether each vertex belongs to the level apron around the outer ring ({@link ringBands} `apron`). */
  readonly apron?: Uint8Array<ArrayBuffer>;
  /** The apron's triangles, counter-clockwise seen from outside (+h); empty without an apron. */
  readonly apronIndices?: Uint32Array;
  /** Pairs of apron vertex indices along the apron's open edges, for its skirt wall. */
  readonly apronSkirt?: Uint32Array;
  /**
   * `[x, y, ...]` per vertex: the outward direction of the level contour through it, `[0, 0]` for a vertex on none.
   */
  readonly direction?: Float32Array;
  /**
   * Per vertex, the profile's slope there (height per millimetre outward), `NaN` where unknown: with `direction`, the
   * vertex's normal is the true profile's ({@link reliefOf}).
   */
  readonly slope?: Float64Array;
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
const nearestOnContours = (contours: readonly SimplePolygon[], x: number, y: number): [number, number, number] => {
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
const distanceToContours = (contours: readonly SimplePolygon[], x: number, y: number): number =>
  nearestOnContours(contours, x, y)[2];

/**
 * Signed distance from a point to the region some contours bound (even-odd): negative inside, positive outside.
 * @param contours - The region's contours.
 * @param x - The point's x.
 * @param y - The point's y.
 * @returns Millimetres.
 */
const signedDistanceToContours = (contours: readonly SimplePolygon[], x: number, y: number): number => {
  let inside = false;
  for (const contour of contours) {
    if (insideContour(contour, x, y)) {
      inside = !inside;
    }
  }
  const distance = distanceToContours(contours, x, y);
  return inside ? -distance : distance;
};

/**
 * Flips shared edges until the triangulation is constrained Delaunay (Lawson's algorithm); edges only one triangle
 * uses stay. Earcut clips an ear wherever one is valid, so in the band between two rings of a round shape it leaves
 * triangles with all three corners on one ring: level facets across what should be a slope, and a faceted surface.
 * The Delaunay triangulation of a band has every triangle span its two rings.
 *
 * @param points - The vertices.
 * @param triangles - Vertex indices in counter-clockwise triples; rewritten in place.
 */
const delaunayFlip = (points: readonly Vec2[], triangles: number[]): void => {
  const count = triangles.length / 3;
  const size = points.length;
  const owner = new Map<number, number>();
  for (let slot = 0; slot < triangles.length; slot++) {
    const next = slot % 3 === 2 ? slot - 2 : slot + 1;
    owner.set(triangles[slot]! * size + triangles[next]!, slot);
  }
  // The slot of the triangle across each edge, or -1 on the boundary.
  const across = new Int32Array(triangles.length).fill(-1);
  for (let slot = 0; slot < triangles.length; slot++) {
    const next = slot % 3 === 2 ? slot - 2 : slot + 1;
    across[slot] = owner.get(triangles[next]! * size + triangles[slot]!) ?? -1;
  }
  const pending: number[] = [];
  for (let slot = 0; slot < triangles.length; slot++) {
    // An edge more than two triangles use (a degenerate cut) is left as a boundary.
    if (across[slot]! >= 0 && across[across[slot]!] !== slot) {
      across[slot] = -1;
    }
  }
  for (let slot = 0; slot < triangles.length; slot++) {
    if (across[slot]! > slot) {
      pending.push(slot);
    }
  }
  const link = (slot: number, other: number): void => {
    across[slot] = other;
    if (other >= 0) {
      across[other] = slot;
    }
  };
  // Lawson's flips end; the cap is for a rounding error that would trade one edge back and forth.
  let budget = count * 8 + 64;
  while (pending.length > 0 && budget > 0) {
    const ab = pending.pop()!;
    const ba = across[ab]!;
    if (ba < 0) {
      continue;
    }
    const bc = ab % 3 === 2 ? ab - 2 : ab + 1;
    const ca = bc % 3 === 2 ? bc - 2 : bc + 1;
    const ad = ba % 3 === 2 ? ba - 2 : ba + 1;
    const db = ad % 3 === 2 ? ad - 2 : ad + 1;
    const [va, vb, vc, vd] = [triangles[ab]!, triangles[bc]!, triangles[ca]!, triangles[db]!];
    const [a, b, c, d] = [points[va]!, points[vb]!, points[vc]!, points[vd]!];
    const [ax, ay, bx, by, cx, cy] = [a[0] - d[0], a[1] - d[1], b[0] - d[0], b[1] - d[1], c[0] - d[0], c[1] - d[1]];
    const [al, bl, cl] = [ax * ax + ay * ay, bx * bx + by * by, cx * cx + cy * cy];
    // Positive when `d` is inside the circle through the counter-clockwise `a`, `b`, `c`.
    const inCircle = ax * (by * cl - bl * cy) - ay * (bx * cl - bl * cx) + al * (bx * cy - by * cx);
    if (inCircle <= 1e-9 * (al + bl + cl) ** 2) {
      continue;
    }
    // The quad `a`, `d`, `b`, `c` is convex when both new triangles turn counter-clockwise.
    if (ax * cy - ay * cx >= 0 || cx * by - cy * bx >= 0) {
      continue;
    }
    budget--;
    // `(a, b, c)` and `(b, a, d)` become `(d, c, a)` and `(c, d, b)`: the shared edge is now `c`-`d`.
    const [outerBc, outerCa, outerAd, outerDb] = [across[bc]!, across[ca]!, across[ad]!, across[db]!];
    triangles[ab] = vd;
    triangles[bc] = vc;
    triangles[ca] = va;
    triangles[ba] = vc;
    triangles[ad] = vd;
    triangles[db] = vb;
    link(ab, ba);
    link(bc, outerCa);
    link(ca, outerAd);
    link(ad, outerDb);
    link(db, outerBc);
    pending.push(bc, ca, ad, db);
  }
};

/** A triangle no taller than this over its longest side is degenerate, millimetres: well under any feature, well over rounding. */
const degenerateHeight = 1e-5;

/**
 * Triangulates one region piece (an outer contour with its holes) and appends counter-clockwise triangles: with
 * earcut, then, for a piece of a slope, {@link delaunayFlip}.
 * @param contours - The piece's contours, from `CrossSection.toPolygons()` of a decomposed piece.
 * @param target - `indexOf`, the mesh index of a contour vertex; `out`, the triangle indices to append to; `sloped`,
 *   whether the piece's vertices differ in height, so that its triangles' shape shows.
 */
const triangulatePiece = (
  contours: SimplePolygon[],
  { indexOf, out, sloped }: { indexOf: (point: Vec2) => number; out: number[]; sloped: boolean },
): void => {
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
    const triangles: number[] = [];
    const cut = earcut(flat, holeStarts, 2);
    for (let index = 0; index + 2 < cut.length; index += 3) {
      const [ia, ib, ic] = [cut[index]!, cut[index + 1]!, cut[index + 2]!];
      const [a, b, c] = [points[ia]!, points[ib]!, points[ic]!];
      const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      const longest = Math.max(
        Math.hypot(b[0] - a[0], b[1] - a[1]),
        Math.hypot(c[0] - b[0], c[1] - b[1]),
        Math.hypot(a[0] - c[0], a[1] - c[1]),
      );
      // A triangle of collinear corners: a boolean's zero-width spike along a clip edge, which only rounding keeps
      // from being flat. Kept, it would stand as a sliver wall in the surface's material and leave the skirt
      // doubled back over itself along that edge.
      if (Math.abs(area) <= degenerateHeight * longest) {
        continue;
      }
      if (area > 0) {
        triangles.push(ia, ib, ic);
      } else {
        triangles.push(ia, ic, ib);
      }
    }
    if (sloped) {
      delaunayFlip(points, triangles);
    }
    for (const corner of triangles) {
      out.push(indexOf(points[corner]!));
    }
  }
};

/**
 * Triangulates the bands between nested rings: `rings[0]` minus `rings[1]`, `rings[1]` minus `rings[2]`, and so on,
 * then the innermost ring itself. Vertices shared by two bands are one vertex, so the surface is connected and its
 * normals smooth across ring boundaries. Each vertex records the ring whose contour holds it, by exact coordinate, and
 * each triangle the band it belongs to. The skirt runs along the surface's open edges: the edges no other triangle
 * runs the other way, so a wall has a vertex wherever the surface has one on its edge (no T-junction where an inner
 * ring meets a clipped outline).
 *
 * @param rings - Outer to inner; each lies inside the one before. The caller keeps ownership.
 * @param options - `flatTop`: the innermost ring's surface gets its own vertices (a crease at its edge), so a wide flat
 *   top keeps an upward normal instead of interpolating the slope's. `cut`: a region left out of every band, whose
 *   rim vertices lie on no ring (the caller fills it with another surface). `apron`: a level region around the outer
 *   ring, sharing its edge (the mask over laminate around the mask's profile). Its vertices on that edge take the
 *   bands' coordinates exactly, so the two surfaces meet without a crack and need no wall between them: a hidden wall
 *   there stands right behind the visible surface, and the viewer's slope-scaled depth bias, which pushes a grazing
 *   face back further than one facing the camera, lets it show through along the seam as a jagged line. The skirt then
 *   runs only along the open edges of the bands and the apron together. `levels`: the unclipped outlines the rings
 *   were clipped from, for ring membership.
 * @returns The bands' topology.
 */
export const ringBands = (
  rings: readonly CrossSection[],
  {
    flatTop = false,
    cut,
    apron,
    levels,
  }: { flatTop?: boolean; cut?: CrossSection; apron?: CrossSection; levels?: readonly CrossSection[] } = {},
): RingBands => {
  const xy: number[] = [];
  const ringOf: number[] = [];
  const plateauOf: number[] = [];
  const triangles: number[] = [];
  const bandOf: number[] = [];
  const membership = new Map<string, number>();
  // Membership comes from the unclipped levels when the rings were clipped: a vertex on the clip's edge lies on no
  // level, so it is found by distance instead.
  const membershipContours = (levels ?? rings).map((ring) => ring.toPolygons());
  // Each contour vertex's outward direction: the mean of its two edges' outward normals (right of the direction of
  // travel, for a counter-clockwise outer contour and a clockwise hole alike).
  const directions = new Map<string, [number, number]>();
  for (const [ring, contours] of membershipContours.entries()) {
    for (const contour of contours) {
      for (const [index, [x, y]] of contour.entries()) {
        const key = vertexKey(x, y);
        if (membership.has(key)) {
          continue;
        }
        membership.set(key, ring);
        const [px, py] = contour[(index + contour.length - 1) % contour.length]!;
        const [nx, ny] = contour[(index + 1) % contour.length]!;
        const [ax, ay] = [y - py, px - x];
        const [bx, by] = [ny - y, x - nx];
        const [la, lb] = [Math.hypot(ax, ay) || 1, Math.hypot(bx, by) || 1];
        const [dx, dy] = [ax / la + bx / lb, ay / la + by / lb];
        const length = Math.hypot(dx, dy);
        directions.set(key, length > 1e-9 ? [dx / length, dy / length] : [0, 0]);
      }
    }
  }
  // A vertex rounded across a grid line: look in the neighbouring cells.
  const keyNear = (x: number, y: number): string | undefined => {
    const [gx, gy] = [Math.round(x * 1e6), Math.round(y * 1e6)];
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const key = `${gx + dx},${gy + dy}`;
        if (membership.has(key)) {
          return key;
        }
      }
    }
    return undefined;
  };
  const direction: number[] = [];
  const shared = new Map<string, number>();
  const plateau = new Map<string, number>();
  const vertex = (map: Map<string, number>, isPlateau: boolean) => (point: Vec2) => {
    const key = vertexKey(point[0], point[1]);
    let index = map.get(key);
    if (index === undefined) {
      index = ringOf.length;
      map.set(key, index);
      xy.push(point[0], point[1]);
      const found = membership.has(key) ? key : keyNear(point[0], point[1]);
      ringOf.push(found === undefined ? -1 : membership.get(found)!);
      direction.push(...(found === undefined ? [0, 0] : directions.get(found)!));
      plateauOf.push(isPlateau ? 1 : 0);
    }
    return index;
  };
  const triangulate = (
    whole: CrossSection,
    { indexOf, sloped, band }: { indexOf: (point: Vec2) => number; sloped: boolean; band: number },
  ): void => {
    const region = cut && !cut.isEmpty() ? whole.subtract(cut) : whole;
    const pieces = region.decompose();
    try {
      for (const piece of pieces) {
        triangulatePiece(piece.toPolygons(), { indexOf, out: triangles, sloped });
      }
      while (bandOf.length < triangles.length / 3) {
        bandOf.push(band);
      }
    } finally {
      for (const piece of pieces) {
        piece.delete();
      }
      if (region !== whole) {
        region.delete();
      }
    }
  };
  for (let ring = 0; ring + 1 < rings.length; ring++) {
    const band = rings[ring]!.subtract(rings[ring + 1]!);
    try {
      triangulate(band, { indexOf: vertex(shared, false), sloped: true, band: ring });
    } finally {
      band.delete();
    }
  }
  const innermost = rings.at(-1);
  if (innermost) {
    triangulate(innermost, {
      indexOf: flatTop ? vertex(plateau, true) : vertex(shared, false),
      sloped: false,
      band: rings.length - 1,
    });
  }
  return withSkirt(
    {
      xy,
      ring: ringOf,
      plateau: plateauOf,
      triangles,
      band: bandOf,
      direction,
      twinOf: (key) => shared.get(key) ?? plateau.get(key),
      cutRim: cut && !cut.isEmpty() ? cut.toPolygons() : undefined,
    },
    apron,
  );
};

/**
 * How far an open edge's midpoint may lie off an opposite open edge for the two to be one seam split differently,
 * millimetres: over a boolean's rounding and a dropped nearly collinear vertex, under any gap that could show.
 */
const seamTolerance = 5e-4;

/**
 * Which open edges no opposite open edge overlaps ({@link withSkirt}): an edge is matched when its midpoint lies on an
 * open edge that runs the other way.
 * @param xy - The vertices.
 * @param lists - Lists of open edges, as vertex index pairs.
 * @returns For each list, whether each of its edges is unmatched.
 */
const overlapUnmatched = (xy: readonly number[], lists: ReadonlyArray<readonly number[]>): boolean[][] => {
  const edges: Array<[number, number, number, number]> = lists.flatMap((list) =>
    Array.from({ length: list.length / 2 }, (_, edge): [number, number, number, number] => {
      const [from, to] = [list[edge * 2]!, list[edge * 2 + 1]!];
      return [xy[from * 2]!, xy[from * 2 + 1]!, xy[to * 2]!, xy[to * 2 + 1]!];
    }),
  );
  const cells = new Map<number, number[]>();
  for (const [index, edge] of edges.entries()) {
    registerSegment(cells, edge, index);
  }
  let offset = 0;
  return lists.map((list) => {
    const flags = Array.from({ length: list.length / 2 }, (_, local) => {
      const [ax, ay, bx, by] = edges[offset + local]!;
      const [mx, my] = [(ax + bx) / 2, (ay + by) / 2];
      const [dx, dy] = [bx - ax, by - ay];
      const length = Math.hypot(dx, dy);
      const [cx, cy] = [Math.floor(mx / gridCell), Math.floor(my / gridCell)];
      for (let ix = cx - 1; ix <= cx + 1; ix++) {
        for (let iy = cy - 1; iy <= cy + 1; iy++) {
          for (const other of cells.get(cellKey(ix, iy)) ?? []) {
            const [px, py, qx, qy] = edges[other]!;
            const [ex, ey] = [qx - px, qy - py];
            const otherLength = Math.hypot(ex, ey);
            if (other === offset + local || length === 0 || otherLength === 0) {
              continue;
            }
            // Opposite directions, and the midpoint on the other edge.
            if ((dx * ex + dy * ey) / (length * otherLength) > -0.999) {
              continue;
            }
            if (
              distanceToContours(
                [
                  [
                    [px, py],
                    [qx, qy],
                  ],
                ],
                mx,
                my,
              ) < seamTolerance
            ) {
              return false;
            }
          }
        }
      }
      return true;
    });
    offset += list.length / 2;
    return flags;
  });
};

/**
 * Closes ring bands: a level apron around them when one is given ({@link ringBands} `apron`), with its own vertices
 * at the twin band vertices' coordinates, and the skirts of the bands and the apron along their open edges only.
 * @param bands - The bands' arrays so far (extended in place), the band vertex with a key, and the cut's contours.
 * @param apron - The apron's region, if any (the caller keeps ownership).
 * @returns The topology.
 */
const withSkirt = (
  {
    xy,
    ring: ringOf,
    plateau: plateauOf,
    triangles,
    band,
    direction,
    twinOf,
    cutRim,
  }: {
    xy: number[];
    ring: number[];
    plateau: number[];
    triangles: number[];
    band: number[];
    direction: number[];
    twinOf: (key: string) => number | undefined;
    cutRim?: SimplePolygon[];
  },
  apron: CrossSection | undefined,
): RingBands => {
  const skirt: number[] = [];
  const skirtBand: number[] = [];
  const onCutRim = cutRim ? nearContours(cutRim, 1e-6) : undefined;
  const bandCount = ringOf.length;
  // The apron: level, with its own vertices (a crease at the seam, an upward normal across it), each at the
  // coordinates of the band vertex with its key, so both surfaces share the seam's positions bit for bit.
  const apronMap = new Map<string, number>();
  const apronVertex = (point: Vec2): number => {
    const key = vertexKey(point[0], point[1]);
    let index = apronMap.get(key);
    if (index === undefined) {
      const twin = twinOf(key);
      index = ringOf.length;
      apronMap.set(key, index);
      xy.push(twin === undefined ? point[0] : xy[twin * 2]!, twin === undefined ? point[1] : xy[twin * 2 + 1]!);
      ringOf.push(0);
      plateauOf.push(0);
      direction.push(0, 0);
    }
    return index;
  };
  const apronTriangles: number[] = [];
  const pieces = apron?.decompose() ?? [];
  try {
    for (const piece of pieces) {
      triangulatePiece(piece.toPolygons(), { indexOf: apronVertex, out: apronTriangles, sloped: false });
    }
  } finally {
    for (const piece of pieces) {
      piece.delete();
    }
  }
  // An edge is open when no triangle of either surface runs it the other way (matched by position, since the seam's
  // two sides and a flat top's crease are different vertices): the region's outline and the mask openings, not the
  // seam.
  const keyOf = (index: number): string => vertexKey(xy[index * 2]!, xy[index * 2 + 1]!);
  const runs = new Set<string>();
  for (const list of [triangles, apronTriangles]) {
    for (let index = 0; index + 2 < list.length; index += 3) {
      for (let corner = 0; corner < 3; corner++) {
        runs.add(`${keyOf(list[index + corner]!)}>${keyOf(list[index + ((corner + 1) % 3)]!)}`);
      }
    }
  }
  const openEdges = (list: readonly number[], out: number[], owners?: number[]): void => {
    for (let index = 0; index + 2 < list.length; index += 3) {
      for (let corner = 0; corner < 3; corner++) {
        const [from, to] = [list[index + corner]!, list[index + ((corner + 1) % 3)]!];
        if (!runs.has(`${keyOf(to)}>${keyOf(from)}`)) {
          out.push(from, to);
          owners?.push(index / 3);
        }
      }
    }
  };
  // The walls stand on the open edges: the board's outline and the mask openings. A stretch of seam two booleans split
  // differently (one keeps a nearly collinear vertex the other drops) leaves an edge on one side and two on the other,
  // none matched by position; they are matched by overlap instead, since a wall there would stand hidden inside the
  // surface, where the viewer's depth bias shows it through. The cut's rim is not open: another surface fills the cut.
  const bandOpen: number[] = [];
  const owners: number[] = [];
  openEdges(triangles, bandOpen, owners);
  const apronOpen: number[] = [];
  openEdges(apronTriangles, apronOpen);
  const unmatched = overlapUnmatched(xy, [bandOpen, apronOpen]);
  for (let index = 0; index + 1 < bandOpen.length; index += 2) {
    const [from, to] = [bandOpen[index]!, bandOpen[index + 1]!];
    const [x, y] = [(xy[from * 2]! + xy[to * 2]!) / 2, (xy[from * 2 + 1]! + xy[to * 2 + 1]!) / 2];
    if (unmatched[0]![index / 2] && !onCutRim?.(x, y)) {
      skirt.push(from, to);
      skirtBand.push(band[owners[index / 2]!]!);
    }
  }
  const topology = {
    xy: Float64Array.from(xy),
    ring: Int32Array.from(ringOf),
    plateau: Uint8Array.from(plateauOf),
    indices: Uint32Array.from(triangles),
    skirt: Uint32Array.from(skirt),
    band: Int32Array.from(band),
    skirtBand: Int32Array.from(skirtBand),
    direction: Float32Array.from(direction),
  };
  if (!apron) {
    return topology;
  }
  const apronSkirt = apronOpen.filter((_, index) => unmatched[1]![Math.floor(index / 2)]);
  return {
    ...topology,
    apron: Uint8Array.from({ length: ringOf.length }, (_, index) => (index < bandCount ? 0 : 1)),
    apronIndices: Uint32Array.from(apronTriangles),
    apronSkirt: Uint32Array.from(apronSkirt),
  };
};

/**
 * Gives ring bands their heights and normals.
 *
 * @param bands - The topology ({@link ringBands}).
 * @param heights - The height of each vertex.
 * @param skirtBase - When given, a vertical wall runs from this height (one for the surface, or one per vertex) up
 *   to the skirt's edges, facing out, so the surface closes against whatever it stands on.
 * @returns The relief.
 */
export const reliefOf = (bands: RingBands, heights: Float64Array, skirtBase?: number | Float64Array): Relief => {
  const baseAt = (vertex: number): number => (typeof skirtBase === 'number' ? skirtBase : (skirtBase?.[vertex] ?? 0));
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
    const slope = bands.slope?.[index] ?? Number.NaN;
    const [dx, dy] = [bands.direction?.[index * 2] ?? 0, bands.direction?.[index * 2 + 1] ?? 0];
    if (bands.plateau[index] === 1 || length === 0) {
      normals[index * 3 + 2] = 1;
    } else if (Number.isFinite(slope) && (dx !== 0 || dy !== 0)) {
      // On a level contour of a known profile: the true surface's normal, whatever the triangles around the vertex.
      const tilt = Math.hypot(slope, 1);
      normals[index * 3] = (-slope * dx) / tilt;
      normals[index * 3 + 1] = (-slope * dy) / tilt;
      normals[index * 3 + 2] = 1 / tilt;
    } else {
      normals[index * 3] = nx / length;
      normals[index * 3 + 1] = ny / length;
      normals[index * 3 + 2] = nz / length;
    }
  }
  const all = [...indices];
  const bandOf = bands.band ? [...bands.band] : undefined;
  if (skirtBase !== undefined) {
    // Each edge's outward normal: right of its direction, for a counter-clockwise outer contour and a clockwise hole
    // alike. A wall corner shared by two edges within the crease angle takes their mean, so a round outline's wall
    // shades as one curved surface; a sharper corner keeps each edge's own.
    const edgeNormals = new Float64Array(skirtEdges * 2);
    const startsAt = new Map<string, number[]>();
    const endsAt = new Map<string, number[]>();
    const keyOf = (vertex: number): string => vertexKey(bands.xy[vertex * 2]!, bands.xy[vertex * 2 + 1]!);
    for (let edge = 0; edge < skirtEdges; edge++) {
      const a = bands.skirt[edge * 2]!;
      const b = bands.skirt[edge * 2 + 1]!;
      const [dx, dy] = [bands.xy[b * 2]! - bands.xy[a * 2]!, bands.xy[b * 2 + 1]! - bands.xy[a * 2 + 1]!];
      const length = Math.hypot(dx, dy);
      if (length > 0) {
        edgeNormals[edge * 2] = dy / length;
        edgeNormals[edge * 2 + 1] = -dx / length;
      }
      startsAt.set(keyOf(a), [...(startsAt.get(keyOf(a)) ?? []), edge]);
      endsAt.set(keyOf(b), [...(endsAt.get(keyOf(b)) ?? []), edge]);
    }
    const cornerNormal = (edge: number, neighbours: number[] | undefined): [number, number] => {
      const [nx, ny] = [edgeNormals[edge * 2]!, edgeNormals[edge * 2 + 1]!];
      if (neighbours?.length !== 1) {
        return [nx, ny];
      }
      const [mx, my] = [edgeNormals[neighbours[0]! * 2]!, edgeNormals[neighbours[0]! * 2 + 1]!];
      if (nx * mx + ny * my < creaseCosine) {
        return [nx, ny];
      }
      const length = Math.hypot(nx + mx, ny + my);
      return [(nx + mx) / length, (ny + my) / length];
    };
    let next = vertexCount;
    for (let edge = 0; edge < skirtEdges; edge++) {
      const a = bands.skirt[edge * 2]!;
      const b = bands.skirt[edge * 2 + 1]!;
      const [ax, ay, bx, by] = [bands.xy[a * 2]!, bands.xy[a * 2 + 1]!, bands.xy[b * 2]!, bands.xy[b * 2 + 1]!];
      if (Math.hypot(bx - ax, by - ay) === 0) {
        continue;
      }
      const atA = cornerNormal(edge, endsAt.get(keyOf(a)));
      const atB = cornerNormal(edge, startsAt.get(keyOf(b)));
      const corners: Array<[number, number, number, [number, number]]> = [
        [ax, ay, baseAt(a), atA],
        [bx, by, baseAt(b), atB],
        [bx, by, heights[b]!, atB],
        [ax, ay, heights[a]!, atA],
      ];
      for (const [offset, [x, y, h, [nx, ny]]] of corners.entries()) {
        positions.set([x, y, h], (next + offset) * 3);
        normals.set([nx, ny, 0], (next + offset) * 3);
      }
      all.push(next, next + 1, next + 2, next, next + 2, next + 3);
      const owner = bands.skirtBand?.[edge] ?? 0;
      bandOf?.push(owner, owner);
      next += 4;
    }
  }
  return {
    positions,
    normals,
    indices: Uint32Array.from(all),
    ...(bandOf ? { band: Int32Array.from(bandOf) } : {}),
  };
};

/**
 * The triangles of a relief in some of its bands, with only the vertices they use. Positions and normals are copied
 * unchanged, so two parts of one relief shade as one surface across the ring that divides them.
 * @param relief - The relief, with a band per triangle.
 * @param keep - Whether a band's triangles are kept.
 * @returns The part.
 */
const partOfRelief = (relief: Relief, keep: (band: number) => boolean): Relief => {
  const remap = new Map<number, number>();
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let triangle = 0; triangle * 3 + 2 < relief.indices.length; triangle++) {
    if (!keep(relief.band?.[triangle] ?? 0)) {
      continue;
    }
    for (let corner = 0; corner < 3; corner++) {
      const vertex = relief.indices[triangle * 3 + corner]!;
      let index = remap.get(vertex);
      if (index === undefined) {
        index = remap.size;
        remap.set(vertex, index);
        positions.push(...relief.positions.subarray(vertex * 3, vertex * 3 + 3));
        normals.push(...relief.normals.subarray(vertex * 3, vertex * 3 + 3));
      }
      indices.push(index);
    }
  }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    indices: Uint32Array.from(indices),
  };
};

/**
 * Segments per full turn of a round join in the relief's offsets: the board's presentation arcs' 64 (5.6° each), so a
 * fillet around a corner is as smooth as the copper it surrounds.
 */
const reliefJoinSegments = 64;

/**
 * A region with a height profile across its edge: the region and insets of it, outer to inner, each at one height. A
 * point inside is as high as its distance from the region's outline says, linearly between two rings and level
 * inside the last.
 */
type Terrace = {
  /**
   * Outer to inner: the region, then its insets (the region is the caller's and the insets are owned), or, for a
   * profile terrace ({@link profileTerrace}), its levels clipped to a region (all owned).
   */
  readonly rings: CrossSection[];
  /** Each ring's inset from the outline its profile is measured from, millimetres; negative outside it. */
  readonly insets: number[];
  /** Each ring's height. */
  readonly heights: number[];
  /** Whether the terrace owns `rings[0]` too. */
  readonly ownsRings?: boolean;
  /**
   * The unclipped offsets of the outline the profile is measured from, when the rings are those offsets clipped to a
   * region (the mask, cut at the mask openings); owned, except `outline` itself.
   */
  readonly levels?: CrossSection[];
  /** The outline the profile is measured from, the caller's; it is `levels[seam]` when the rings reach it. */
  readonly outline?: CrossSection;
  /** The index in `levels` of `outline`: bands before it lie outside the outline, bands from it on inside. */
  readonly seam?: number;
  /** The profile's height at a signed distance from `outline` (positive outside it), for a vertex on no level. */
  readonly heightAt?: (distance: number) => number;
  /** The profile's slope at a ring's inset: its height per millimetre outward. */
  readonly slopeAt?: (inset: number) => number;
  /** The terrace as drawn ({@link terraceRelief}): its vertices, and the triangles of its height field. */
  field?: { readonly positions: Float32Array; readonly indices: Uint32Array };
};

/**
 * The insets of a region that are not empty, with their heights.
 * @param region - The region (the caller keeps ownership).
 * @param insets - Each ring's inset; the first is 0, for the region itself.
 * @param heights - Each ring's height.
 * @returns The terrace; free it with {@link freeTerrace}.
 */
const terraceOf = (region: CrossSection, insets: readonly number[], heights: readonly number[]): Terrace => {
  const rings: CrossSection[] = [region];
  for (const inset of insets.slice(1)) {
    const ring = region.offset(-inset, 'Round', 2, reliefJoinSegments);
    if (ring.isEmpty()) {
      ring.delete();
      break;
    }
    rings.push(ring);
  }
  return { rings, insets: insets.slice(0, rings.length), heights: heights.slice(0, rings.length) };
};

const freeTerrace = (terrace: Terrace): void => {
  for (const ring of terrace.rings.slice(terrace.ownsRings ? 0 : 1)) {
    ring.delete();
  }
  for (const level of terrace.levels ?? []) {
    if (level !== terrace.outline) {
      level.delete();
    }
  }
};

/**
 * The bands' own part and the apron's part of some ring bands, each with only its vertices: the apron's vertices come
 * after every band vertex ({@link ringBands}).
 * @param bands - The topology, with an apron.
 * @param heights - The height of each vertex.
 * @returns The two parts and their heights.
 */
const splitApron = (
  bands: RingBands,
  heights: Float64Array,
): { own: [RingBands, Float64Array]; apron: [RingBands, Float64Array] } => {
  const first = bands.apron?.indexOf(1) ?? -1;
  const count = first < 0 ? bands.ring.length : first;
  const shift = (indices: Uint32Array | undefined): Uint32Array =>
    (indices ?? new Uint32Array()).map((index) => index - count);
  return {
    own: [
      {
        xy: bands.xy.slice(0, count * 2),
        ring: bands.ring.slice(0, count),
        plateau: bands.plateau.slice(0, count),
        indices: bands.indices,
        skirt: bands.skirt,
        band: bands.band,
        skirtBand: bands.skirtBand,
        direction: bands.direction?.slice(0, count * 2),
        slope: bands.slope?.slice(0, count),
      },
      heights.slice(0, count),
    ],
    apron: [
      {
        xy: bands.xy.slice(count * 2),
        ring: bands.ring.slice(count),
        // Level: an upward normal at every vertex, the seam's included.
        plateau: new Uint8Array(bands.ring.length - count).fill(1),
        indices: shift(bands.apronIndices),
        skirt: shift(bands.apronSkirt),
      },
      heights.slice(count),
    ],
  };
};

/**
 * A terrace as a relief: the bands between its rings, each vertex at its ring's height.
 * @param terrace - The terrace.
 * @param options - `flatTop`, `cut` and `apron` as {@link ringBands} takes them; `base`, the height a skirt wall around
 *   the open edges drops to.
 * @returns The relief; for a profile terrace with a `seam` past its first level, the part inside its outline as
 *   `relief` and the part outside as `fillet`, which shade as one surface; and the apron's (level at the outer ring's
 *   height) when one is given. The terrace keeps its whole height field.
 */
const terraceRelief = (
  terrace: Terrace,
  {
    flatTop = false,
    cut,
    apron,
    base,
  }: { flatTop?: boolean; cut?: CrossSection; apron?: CrossSection; base?: number } = {},
): { relief: Relief; fillet?: Relief; apron?: Relief } => {
  const { rings, heights: ringHeights, levels, outline, seam = 0, heightAt } = terrace;
  const bands = ringBands(rings, { flatTop, cut, apron, levels });
  let ringContours: SimplePolygon[][] | undefined;
  let outlineContours: SimplePolygon[] | undefined;
  const heights = new Float64Array(bands.ring.length);
  for (let index = 0; index < heights.length; index++) {
    let ring = bands.ring[index]!;
    if (ring < 0 && outline && heightAt && bands.apron?.[index] !== 1 && bands.plateau[index] !== 1) {
      // A vertex on the clip's edge or a cut's rim: as high as its signed distance from the outline says.
      outlineContours ??= outline.toPolygons();
      heights[index] = heightAt(
        signedDistanceToContours(outlineContours, bands.xy[index * 2]!, bands.xy[index * 2 + 1]!),
      );
      continue;
    }
    if (bands.apron?.[index] === 1) {
      ring = 0;
    } else if (bands.plateau[index] === 1) {
      // The innermost ring is shallower than the profile's width where a feature is too narrow for every inset.
      ring = rings.length - 1;
    } else if (ring < 0) {
      // A vertex a boolean made: it lies on the nearer of the rings.
      ringContours ??= rings.map((candidate) => candidate.toPolygons());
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
    heights[index] = ringHeights[ring]!;
  }
  // A vertex on a ring of a profile with a known slope faces as the true profile does there, so the shading follows
  // the curve, not the chance diagonals of the bands' triangles (concentric rings of a circle split every quad by an
  // arbitrary diagonal, and area-weighted normals then streak the highlight).
  const { slopeAt } = terrace;
  const shaded = slopeAt
    ? {
        ...bands,
        slope: Float64Array.from(bands.ring, (ring, index) =>
          ring >= 0 && bands.apron?.[index] !== 1 && bands.plateau[index] !== 1
            ? slopeAt(terrace.insets[ring]!)
            : Number.NaN,
        ),
      }
    : bands;
  const parts: { own: [RingBands, Float64Array]; apron?: [RingBands, Float64Array] } = apron
    ? splitApron(shaded, heights)
    : { own: [shaded, heights] };
  const whole = reliefOf(...parts.own, base);
  terrace.field = { positions: whole.positions, indices: bands.indices };
  const split =
    seam > 0
      ? {
          relief: partOfRelief(whole, (band) => band >= seam),
          fillet: partOfRelief(whole, (band) => band < seam),
        }
      : { relief: whole };
  return parts.apron ? { ...split, apron: reliefOf(...parts.apron, base) } : split;
};

/**
 * A height profile across an outline, as a terrace: the outline offset outward and inward (`offsets`, millimetres,
 * positive outward, decreasing), each level clipped to a region and standing at the profile's height there. A point
 * between two levels is interpolated between their heights; inside the last it is level. Measured from the outline
 * and clipped afterwards, a profile ends square where the clip cuts across the outline (a mask opening across a
 * trace) instead of following the cut.
 *
 * An outward round join turns each vertex of a round outline into two points a few micrometres apart, which leaves
 * every long edge of a level shading flat between them; each offset level is simplified ({@link levelSimplify}),
 * which merges those pairs and keeps the round outline's own vertices.
 *
 * @param outline - The outline the profile is measured from (the caller keeps ownership).
 * @param clip - The region the profile covers (the caller keeps ownership).
 * @param profile - `offsets`, one of which is 0 for the outline itself, and `heightAt`, the height at a signed
 *   distance from the outline.
 * @returns The terrace, or `undefined` when the clip leaves nothing of the outermost level.
 */
const profileTerrace = (
  outline: CrossSection,
  clip: CrossSection,
  { offsets, heightAt }: { offsets: readonly number[]; heightAt: (distance: number) => number },
): Terrace | undefined => {
  const levels: CrossSection[] = [];
  const rings: CrossSection[] = [];
  for (const offset of offsets) {
    let level = outline;
    if (offset !== 0) {
      const raw = outline.offset(offset, 'Round', 2, reliefJoinSegments);
      level = raw.simplify(levelSimplify);
      raw.delete();
    }
    const ring = level.intersect(clip);
    if (ring.isEmpty()) {
      ring.delete();
      if (level !== outline) {
        level.delete();
      }
      break;
    }
    levels.push(level);
    rings.push(ring);
  }
  if (rings.length === 0) {
    return undefined;
  }
  return {
    rings,
    ownsRings: true,
    insets: offsets.slice(0, rings.length).map((offset) => -offset),
    heights: offsets.slice(0, rings.length).map((offset) => heightAt(offset)),
    levels,
    outline,
    seam: offsets.indexOf(0),
    heightAt,
    // A central difference over a tenth of a micrometre: the curve's own slope, finite at a vertical tangent.
    slopeAt: (inset) => (heightAt(-inset + 1e-4) - heightAt(-inset - 1e-4)) / 2e-4,
  };
};

/**
 * How far a simplified offset level may stray from the true offset, millimetres ({@link profileTerrace}): 0.25 µm.
 * Dropping one point of a join's pair moves the outline under 0.2 µm; dropping a vertex of a 64-sided circle more than
 * 50 µm in radius moves it more than 0.25 µm, so the level keeps the circle's resolution.
 */
const levelSimplify = 2.5e-4;

/**
 * How far from a tented drill's rim the mask goes on sinking into the hole, and how deep it ends, millimetres.
 * Liquid mask printed over an open via hole has nothing under it there: it runs over the hole's knee and down the
 * barrel and cures as a pit, not a level cap (fabricators describe the resist flowing into the hole and thinning on
 * the ring, and a small opening often left in the middle). No published profile of that pit was found, so these are
 * estimates: a smooth shoulder, level where it leaves the rim and where it reaches the floor, as a cured liquid
 * surface has no crease, as deep as a covered pad stands above the laminate.
 */
const dimpleShoulder = 0.1;
const dimpleDepth = 0.05;

/**
 * The mask over tented drills: from `top` at a drill's rim it sinks along a smoothstep to {@link dimpleDepth} below
 * that at {@link dimpleShoulder} inside the rim, and is level inside that (drawn with a flat top, so the floor's fan
 * of triangles does not share the slope's normals).
 * @param tents - The tented drills (the caller keeps ownership).
 * @param top - The mask's height at a drill's rim.
 * @returns The terrace, or `undefined` without tents.
 */
const dimpleTerrace = (tents: CrossSection, top: number): Terrace | undefined => {
  if (tents.isEmpty()) {
    return undefined;
  }
  const insets = [0, 1, 2, 3, 4].map((step) => (dimpleShoulder * step) / 4);
  return {
    ...terraceOf(
      tents,
      insets,
      insets.map((inset) => {
        const t = inset / dimpleShoulder;
        return top - dimpleDepth * t * t * (3 - 2 * t);
      }),
    ),
    // Rising outward, toward the rim.
    slopeAt: (inset) => {
      const t = Math.min(1, inset / dimpleShoulder);
      return (dimpleDepth * 6 * t * (1 - t)) / dimpleShoulder;
    },
  };
};

// -----------------------------------------------------------------------------
// Draping
// -----------------------------------------------------------------------------

/** Cell size of the lookup grids, millimetres: a few bevel widths. */
const gridCell = 0.1;
const cellKey = (ix: number, iy: number): number => (ix + 0x80_00) * 0x1_00_00 + (iy + 0x80_00);

/**
 * Register a segment in every grid cell it passes near: a point within a quarter cell of the segment is in a cell
 * next to one that holds it.
 * @param cells - The grid.
 * @param segment - The segment's ends, `[ax, ay, bx, by]`.
 * @param item - What to register.
 */
const registerSegment = (
  cells: Map<number, number[]>,
  [ax, ay, bx, by]: readonly [number, number, number, number],
  item: number,
): void => {
  const samples = Math.ceil(Math.hypot(bx - ax, by - ay) / (gridCell / 2)) + 1;
  let last = Number.NaN;
  for (let sample = 0; sample <= samples; sample++) {
    const t = sample / samples;
    const key = cellKey(Math.floor((ax + (bx - ax) * t) / gridCell), Math.floor((ay + (by - ay) * t) / gridCell));
    if (key !== last) {
      last = key;
      const cell = cells.get(key);
      if (!cell) {
        cells.set(key, [item]);
      } else if (cell.at(-1) !== item) {
        cell.push(item);
      }
    }
  }
};

/**
 * Whether a point lies within a tolerance of some contours, looked up in a grid of their segments rather than against
 * every segment: a cut's rim can hold every plated drill of a board.
 * @param contours - The contours.
 * @param tolerance - The distance, millimetres; well under a quarter of {@link gridCell}.
 * @returns The test.
 */
const nearContours = (contours: readonly SimplePolygon[], tolerance: number): ((x: number, y: number) => boolean) => {
  const segments: Array<[number, number, number, number]> = [];
  const cells = new Map<number, number[]>();
  for (const contour of contours) {
    for (let index = 0, previous = contour.length - 1; index < contour.length; previous = index++) {
      const segment: [number, number, number, number] = [...contour[previous]!, ...contour[index]!];
      registerSegment(cells, segment, segments.length);
      segments.push(segment);
    }
  }
  return (x, y) => {
    const [ix, iy] = [Math.floor(x / gridCell), Math.floor(y / gridCell)];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const item of cells.get(cellKey(ix + dx, iy + dy)) ?? []) {
          const [ax, ay, bx, by] = segments[item]!;
          if (
            distanceToContours(
              [
                [
                  [ax, ay],
                  [bx, by],
                ],
              ],
              x,
              y,
            ) <= tolerance
          ) {
            return true;
          }
        }
      }
    }
    return false;
  };
};

/**
 * A terrace's height under a point, read from the surface as drawn, so what lies on it touches it: the sloped
 * triangles of its height field in a grid, interpolated at the point.
 * @param terrace - The terrace, after {@link terraceRelief}.
 * @returns The height at a point, or `undefined` where no sloped triangle holds it.
 */
const fieldHeightOf = (terrace: Terrace): ((x: number, y: number) => number | undefined) => {
  const { field } = terrace;
  if (!field) {
    return () => undefined;
  }
  const { positions, indices } = field;
  const level = terrace.heights.at(-1)!;
  const cells = new Map<number, number[]>();
  const corner = (triangle: number, at: number): [number, number, number] => {
    const vertex = indices[triangle + at]! * 3;
    return [positions[vertex]!, positions[vertex + 1]!, positions[vertex + 2]!];
  };
  for (let triangle = 0; triangle + 2 < indices.length; triangle += 3) {
    const [a, b, c] = [corner(triangle, 0), corner(triangle, 1), corner(triangle, 2)];
    // The level top is large, flat triangles; a point on it needs no lookup.
    if (a[2] === b[2] && b[2] === c[2] && Math.abs(a[2] - level) < 1e-6) {
      continue;
    }
    registerSegment(cells, [a[0], a[1], b[0], b[1]], triangle);
    registerSegment(cells, [b[0], b[1], c[0], c[1]], triangle);
    registerSegment(cells, [c[0], c[1], a[0], a[1]], triangle);
  }
  return (x, y) => {
    const [cx, cy] = [Math.floor(x / gridCell), Math.floor(y / gridCell)];
    let nearest: number | undefined;
    let miss = 1e-3;
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iy = cy - 1; iy <= cy + 1; iy++) {
        for (const triangle of cells.get(cellKey(ix, iy)) ?? []) {
          const [a, b, c] = [corner(triangle, 0), corner(triangle, 1), corner(triangle, 2)];
          const area = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
          if (area === 0) {
            continue;
          }
          const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / area;
          const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / area;
          // How far outside the triangle the point is, in barycentric units; 0 inside.
          const outside = Math.max(0, -u, -v, u + v - 1);
          if (outside < miss) {
            miss = outside;
            nearest = u * a[2] + v * b[2] + (1 - u - v) * c[2];
            if (outside === 0) {
              return nearest;
            }
          }
        }
      }
    }
    return nearest;
  };
};

/**
 * The mask's surface on one side of the board: level at `foot` over laminate, with terraces where it rises over
 * copper and sinks into tented drills. Each later terrace lies inside the first and replaces it there.
 */
export type MaskSurface = { readonly foot: number; readonly terraces: readonly Terrace[] };

/**
 * A layer of even thickness lying on the mask: silkscreen ink, which is printed on the cured mask and follows it over
 * a trace's ridge and into a via's dimple. The region is cut along every terrace ring it crosses, so the layer bends
 * exactly where the mask does; each vertex stands `thickness` above the mask under it, and a wall around the region's
 * outline closes it down to the mask.
 *
 * @param region - The layer's outline (the caller keeps ownership).
 * @param surface - The mask it lies on.
 * @param thickness - The layer's thickness, millimetres.
 * @returns The relief, or `undefined` for an empty region.
 */
export const drape = (region: CrossSection, surface: MaskSurface, thickness: number): Relief | undefined => {
  if (region.isEmpty()) {
    return undefined;
  }
  // Pieces of the region by where they lie: on no terrace (`zone` -1), or on a terrace inside its ring `level`.
  type Piece = { section: CrossSection; zone: number; level: number };
  let pieces: Piece[] = [{ section: region, zone: -1, level: 0 }];
  const release = (piece: Piece): void => {
    if (piece.section !== region) {
      piece.section.delete();
    }
  };
  try {
    for (const [zone, terrace] of surface.terraces.entries()) {
      for (const [level, ring] of terrace.rings.entries()) {
        const next: Piece[] = [];
        for (const piece of pieces) {
          // A terrace's inner rings cut only what its outer ring holds; a later terrace cuts only what the first holds.
          const crossed =
            level === 0 ? zone === 0 || piece.zone >= 0 : piece.zone === zone && piece.level === level - 1;
          if (!crossed) {
            next.push(piece);
            continue;
          }
          const inside = piece.section.intersect(ring);
          const outside = piece.section.subtract(ring);
          release(piece);
          for (const [section, part] of [
            [inside, { zone, level }],
            [outside, { zone: piece.zone, level: piece.level }],
          ] as const) {
            if (section.isEmpty()) {
              section.delete();
            } else {
              next.push({ section, ...part });
            }
          }
        }
        pieces = next;
      }
    }

    const fields = new Map<number, (x: number, y: number) => number | undefined>();
    const heightIn = (piece: Piece, x: number, y: number): number => {
      const terrace = surface.terraces[piece.zone];
      if (!terrace) {
        return surface.foot;
      }
      const { insets, heights } = terrace;
      if (piece.level >= insets.length - 1) {
        return heights.at(-1)!;
      }
      let field = fields.get(piece.zone);
      if (!field) {
        field = fieldHeightOf(terrace);
        fields.set(piece.zone, field);
      }
      // Off the drawn slope by a rounding error: the nearer of the two rings the piece lies between.
      return field(x, y) ?? heights[piece.level]!;
    };

    const xy: number[] = [];
    const mask: number[] = [];
    const triangles: number[] = [];
    const shared = new Map<string, number>();
    for (const piece of pieces) {
      const indexOf = (point: Vec2): number => {
        const key = vertexKey(point[0], point[1]);
        let index = shared.get(key);
        if (index === undefined) {
          index = mask.length;
          shared.set(key, index);
          xy.push(point[0], point[1]);
          mask.push(heightIn(piece, point[0], point[1]));
        }
        return index;
      };
      // Level off the terraces and inside a terrace's last ring; a slope between two rings.
      const terrace = surface.terraces[piece.zone];
      const sloped = terrace !== undefined && piece.level < terrace.insets.length - 1;
      const parts = piece.section.decompose();
      try {
        for (const part of parts) {
          triangulatePiece(part.toPolygons(), { indexOf, out: triangles, sloped });
        }
      } finally {
        for (const part of parts) {
          part.delete();
        }
      }
    }
    // The wall stands on the edges only one triangle uses: the region's outline, cut where the terraces cut it.
    const edgeKey = (a: number, b: number): number => a * mask.length + b;
    const used = new Set<number>();
    for (let index = 0; index + 2 < triangles.length; index += 3) {
      const [a, b, c] = [triangles[index]!, triangles[index + 1]!, triangles[index + 2]!];
      used.add(edgeKey(a, b)).add(edgeKey(b, c)).add(edgeKey(c, a));
    }
    const skirt: number[] = [];
    for (let index = 0; index + 2 < triangles.length; index += 3) {
      const [a, b, c] = [triangles[index]!, triangles[index + 1]!, triangles[index + 2]!];
      for (const [from, to] of [
        [a, b],
        [b, c],
        [c, a],
      ] as const) {
        if (!used.has(edgeKey(to, from))) {
          skirt.push(from, to);
        }
      }
    }
    const bands: RingBands = {
      xy: Float64Array.from(xy),
      ring: new Int32Array(mask.length),
      plateau: new Uint8Array(mask.length),
      indices: Uint32Array.from(triangles),
      skirt: Uint32Array.from(skirt),
    };
    const base = Float64Array.from(mask);
    return reliefOf(
      bands,
      base.map((height) => height + thickness),
      base,
    );
  } finally {
    for (const piece of pieces) {
      release(piece);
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

/**
 * How far above the core face the mask's underside is drawn, as a share of the mask's height over laminate. The mask
 * is a layer resting on the laminate, so its bottom face lies on the core's top; drawn there it would tie with the
 * core's face. Lifted into the mask's own volume, it is what lies behind the mask's surface wherever that surface is
 * seen: where the viewer's slope-scaled depth bias pushes a bevel face seen nearly edge-on back past the board's top,
 * the mask shows there, not the bare laminate as a dotted cream line along the far foot of every trace. Half the
 * mask's height keeps it clear of both faces at the depth buffer's resolution for a board seen from a few
 * millimetres (a 2 µm lift still tied with the core).
 */
const maskUndersideLift = 0.5;

/**
 * The mask's profile across a copper outline, millimetres. Liquid mask levels over the laminate beside a conductor in
 * a concave fillet, climbing to its thinnest cover at the conductor's knee (`maskThicknessOverKnee` above the copper,
 * right on its outline), and rounds over the knee to its full cover on the copper's top. No published profile
 * of the mask beside a trace was found: the fillet's width and the round's are estimates that honour the published
 * thicknesses. The fillet stays inside a pad's mask expansion (0.05 mm), so a pad's own fillet never reaches past its
 * opening.
 */
const maskFilletWidth = 0.04;
/** How far inside a copper outline the mask's round over the knee reaches its full cover, millimetres, at most. */
const maskKneeRound = 0.01;
/** The round stays under this share of the narrowest trace's width, so a thin trace keeps a flat top. */
const maskKneeShare = 0.2;
/**
 * The levels of the mask's profile, as shares of the fillet's width (outside the outline) and of the round's (inside
 * it): three across the fillet, which is curved, two across the round.
 */
const maskFilletSteps = [1, 0.5, 0.2] as const;
const maskKneeSteps = [0.5, 1] as const;

/**
 * The mask's height at a signed distance from a copper outline ({@link maskFilletWidth}): a quadratic fillet over the
 * laminate, level at its foot, and a quadratic round inside the outline, level on the copper's top. The two nearly
 * share a slope at the outline.
 * @param heights - The mask's height over laminate (`foot`), at the knee and over copper (`top`); the fillet's width
 *   and the round's.
 * @returns The height at a signed distance, positive outside the copper.
 */
const maskProfile =
  ({ foot, knee, top, fillet, round }: { foot: number; knee: number; top: number; fillet: number; round: number }) =>
  (distance: number): number => {
    if (distance >= 0) {
      return foot + (knee - foot) * (1 - Math.min(1, distance / fillet)) ** 2;
    }
    const u = Math.min(1, -distance / round);
    return knee + (top - knee) * (2 * u - u * u);
  };

/**
 * Append one side's mask, measured from the copper's outline ({@link maskProfile}): level over the laminate, rising in
 * a fillet to the knee at the copper's outline and over it to the ridge top, as liquid photoimageable mask levels
 * around a conductor, and sunk into a dimple over each tented drill ({@link dimpleTerrace}). Its tone changes on the
 * copper's outline: the part over copper is one primitive in the material over copper, and the fillet and the level
 * mask beyond it (the profile's apron, {@link ringBands}) are one in the material over laminate, the two cut from one
 * surface so they shade as one across the outline. They meet on shared positions with no wall between them, and a
 * wall drops to the core face only along the board's outline and the mask openings. The mask's underside
 * ({@link maskUndersideLift}) closes it from below, inside the mask, off the tented drills.
 *
 * @param document - The glTF document.
 * @param node - The board node the primitives join.
 * @param area - Everything the side's mask covers, tented drills included (the caller keeps ownership).
 * @param mask - The side, the board's half thickness, the mask's heights above the core face over laminate (`foot`),
 *   at the copper's knee (`knee`) and over copper (`top`), the circuit JSON (whose narrowest trace on the side bounds
 *   the knee's round), the copper and tented drills before the mask openings cut them (the outline the profile is
 *   measured from), the tented drills with the material of the mask over them, and the materials over copper and
 *   over laminate.
 * @returns The mask's surface, for {@link addDrapedLayer}; free it with {@link freeMaskSurface}.
 */
// oxlint-disable-next-line eslint/max-params -- as `addRelief`: a surface, where it goes, and its profile and material.
export const addMaskBevel = (
  document: Document,
  node: Node,
  area: CrossSection,
  mask: {
    side: 'top' | 'bottom';
    half: number;
    foot: number;
    knee: number;
    top: number;
    elements: ReadonlyArray<{ type: string }>;
    copper: CrossSection;
    material: Material;
    laminate: Material;
    tents?: { region: CrossSection; material: Material };
  },
): MaskSurface => {
  const { side, half, foot, knee, top, elements, copper, material, laminate, tents } = mask;
  const place = { side, half, offset: 0 } as const;
  let narrowest = Number.POSITIVE_INFINITY;
  for (const element of elements as ReadonlyArray<Record<string, unknown>>) {
    const route: unknown = element['route'];
    if (element['type'] === 'pcb_trace' && Array.isArray(route)) {
      for (const point of route as Array<Record<string, unknown>>) {
        const { width } = point;
        if (point['route_type'] === 'wire' && point['layer'] === side) {
          narrowest = Math.min(narrowest, typeof width === 'number' && width > 0 ? width : 0.15);
        }
      }
    }
  }
  const terraces: Terrace[] = [];
  const round = Math.min(maskKneeRound, maskKneeShare * narrowest);
  const ridge = profileTerrace(copper, area, {
    offsets: [
      ...maskFilletSteps.map((share) => share * maskFilletWidth),
      0,
      ...maskKneeSteps.map((share) => -share * round),
    ],
    heightAt: maskProfile({ foot, knee, top, fillet: maskFilletWidth, round }),
  });
  // Over a tented drill the mask sinks below the core face into the hole, where no laminate is under it.
  const footprint = tents && !tents.region.isEmpty() ? area.subtract(tents.region) : area;
  const floor = terraceOf(footprint, [0], [foot * maskUndersideLift]);
  let underside: Relief;
  try {
    underside = terraceRelief(floor).relief;
  } finally {
    freeTerrace(floor);
    if (footprint !== area) {
      footprint.delete();
    }
  }
  if (ridge) {
    terraces.push(ridge);
    const flat = area.subtract(ridge.levels![0]!);
    try {
      const dimples = tents ? dimpleTerrace(tents.region, top) : undefined;
      const surface = terraceRelief(ridge, {
        flatTop: true,
        cut: dimples ? tents?.region : undefined,
        apron: flat.isEmpty() ? undefined : flat,
        base: 0,
      });
      addRelief(document, node, `${side}-mask-copper`, [surface.relief], { ...place, material });
      const level = [surface.apron, surface.fillet].filter((relief) => relief !== undefined);
      addRelief(document, node, `${side}-mask`, level, { ...place, material: laminate });
      if (dimples && tents) {
        terraces.push(dimples);
        addRelief(document, node, `${side}-mask-tent`, [terraceRelief(dimples, { flatTop: true }).relief], {
          ...place,
          material: tents.material,
        });
      }
    } finally {
      flat.delete();
    }
  } else if (!area.isEmpty()) {
    // No copper under the mask: the mask is level everywhere.
    const level = terraceOf(area, [0], [foot]);
    try {
      addRelief(document, node, `${side}-mask`, [terraceRelief(level, { base: 0 }).relief], {
        ...place,
        material: laminate,
      });
    } finally {
      freeTerrace(level);
    }
  }
  addRelief(document, node, `${side}-mask-underside`, [underside], { ...place, material: laminate });
  return { foot, terraces };
};

/**
 * The rounded top edge of an exposed pad, millimetres: etched copper's sides undercut by about 10 µm at 35 µm copper
 * (an etch factor of 2.5 to 4), plated over by the finish, so a pad's edge is a narrow rounded band that catches the
 * light rather than a razor edge. The width and the drop are estimates in that range.
 */
const finishEdgeWidth = 0.008;
const finishEdgeDrop = 0.008;

/**
 * Append one side's exposed finish with a rounded top edge: level at `top` on the pad, falling along a quarter circle
 * by {@link finishEdgeDrop} over the last {@link finishEdgeWidth} to the copper's outline, and closed down to the core
 * face by a wall. Measured from the copper before the mask openings cut it and clipped to the openings afterwards, a
 * stub's end stays square where an opening cuts across a trace, and a pad the mask defines (an opening inside a pour)
 * has no rounded edge at all.
 *
 * @param document - The glTF document.
 * @param node - The board node the primitive joins.
 * @param exposed - The exposed copper (the caller keeps ownership).
 * @param finish - The side, the board's half thickness, the finish's top above the core face, the copper the profile
 *   is measured from (before the openings cut it; the caller keeps ownership), the material, and `cut`: the plating
 *   rings, left out with no wall at their rim, since the bore wall's knee rounds over them onto the finish there.
 */
// oxlint-disable-next-line eslint/max-params -- as `addRelief`: a surface, where it goes, and its profile and material.
export const addFinish = (
  document: Document,
  node: Node,
  exposed: CrossSection,
  finish: {
    side: 'top' | 'bottom';
    half: number;
    top: number;
    copper: CrossSection;
    material: Material;
    cut?: CrossSection;
  },
): void => {
  const { side, half, top, copper, material, cut } = finish;
  if (exposed.isEmpty()) {
    return;
  }
  const terrace = profileTerrace(copper, exposed, {
    offsets: [0, -0.3 * finishEdgeWidth, -finishEdgeWidth],
    heightAt: (distance) => {
      const u = Math.min(1, Math.max(0, -distance) / finishEdgeWidth);
      return top - finishEdgeDrop * (1 - Math.sqrt(1 - (1 - u) ** 2));
    },
  });
  if (!terrace) {
    return;
  }
  try {
    const { relief } = terraceRelief(terrace, { flatTop: true, base: 0, cut });
    addRelief(document, node, `${side}-finish`, [relief], { side, half, offset: 0, material });
  } finally {
    freeTerrace(terrace);
  }
};

/** Free the rings a {@link MaskSurface} owns. */
export const freeMaskSurface = (surface: MaskSurface): void => {
  for (const terrace of surface.terraces) {
    freeTerrace(terrace);
  }
};

/**
 * Append a layer of even thickness draped on one side's mask ({@link drape}): the silkscreen.
 * @param document - The glTF document.
 * @param node - The board node the primitive joins.
 * @param region - The layer's outline (the caller keeps ownership).
 * @param layer - The mask's surface, the side, the board's half thickness, the layer's thickness and its material.
 */
// oxlint-disable-next-line eslint/max-params -- as `addRelief`: a surface, where it goes, and its profile and material.
export const addDrapedLayer = (
  document: Document,
  node: Node,
  region: CrossSection,
  layer: { surface: MaskSurface; side: 'top' | 'bottom'; half: number; thickness: number; material: Material },
): void => {
  const { surface, side, half, thickness, material } = layer;
  const relief = drape(region, surface, thickness);
  if (relief) {
    addRelief(document, node, `${side}-silkscreen`, [relief], { side, half, offset: 0, material });
  }
};
