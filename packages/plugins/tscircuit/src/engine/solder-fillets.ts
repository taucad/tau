/**
 * Volume-conserving solder joints for the presentation board (S1–S4 of the PCB render audit's progress report).
 *
 * A reflowed joint is a concave meniscus: solder wets the pad and climbs the part's termination or lead. Per pad of a
 * placed part this module measures where the part's lowest metal meets the pad (the contact footprint, as the
 * alignment check reads contacts) and how high that metal stands (the termination height), then builds a height field
 * over the pad that falls from a wetting height at the footprint's edge to nothing at the pad's edge. The wetting
 * height is one fraction, within 25–75 %, of the termination height where the meniscus meets it (IPC-A-610 class 2
 * toe fillets), so a gull-wing lead's short toe and its tall heel each get their own; that fraction and the
 * meniscus's curvature are solved so the solder's volume equals the paste printed on the pad after reflow. Under the
 * termination a thin layer stays hidden. A through-hole lead gets the same meniscus as a concave cone from the annular ring up the lead.
 *
 * Board frame as in `alignment.ts`: millimetres, x and y as in circuit JSON, z up from the board's mid-plane. Heights
 * of the returned relief are measured outward from the pad's copper top. It lives in the lazily loaded engine.
 */

import type { Document, Material, Node } from '@gltf-transform/core';
import type { CrossSection, ManifoldToplevel, SimplePolygon, Vec2 } from '@tscircuit/manifold-2d';

import { contactBand } from '#engine/alignment.js';
import type { BoardMesh, PartMetal } from '#engine/alignment.js';
import {
  addRelief,
  distanceToContours,
  insideContours,
  nearestOnContours,
  reliefOf,
  gridBands,
} from '#engine/board-relief.js';
import type { Relief } from '#engine/board-relief.js';

type Element = Record<string, unknown> & { type: string };

const numberOf = (element: Element, key: string): number => {
  const value = element[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
};

/** Stencil thickness, millimetres: a common 5 mil (0.12 mm) foil. */
export const stencilThickness = 0.12;

/** Reflow keeps about half of printed paste's volume as metal (SAC305 paste is about 50 % metal by volume). */
export const reflowShrink = 0.5;

/** Without a paste aperture, the aperture is the pad less 10 % (a typical stencil reduction). */
export const defaultApertureRatio = 0.9;

/** The wetting height's range as a fraction of the termination height: IPC-A-610 class 2 toe fillets. */
export const wettingRange = { min: 0.25, max: 0.75 } as const;

/** The hidden solder layer under a termination, millimetres. */
const hiddenLayer = 0.01;

/**
 * The deepest the layer over the footprint may grow to hold paste the fillet cannot, as a share of the termination's
 * own height there (it stays inside an end cap or a foot, and fills a castellation's hollow), and at least this, mm.
 */
const hiddenLayerShare = 0.5;
const hiddenLayerMax = 0.05;

/** A part's metal this far above the copper over a pad is not touching it, millimetres. */
const contactReach = 0.3;

/** Termination heights are kept in this range, millimetres. */
const terminationRange = { min: 0.05, max: 1.5 } as const;

/** A through-hole side with no protruding lead still gets a joint for a lead this tall, millimetres. */
const nominalLeadProtrusion = 0.3;

/** Grid cells across a pad's shorter side for its joint's surface. */
const gridCells = 14;

/** The joint grid's cell size bounds, mm: fine on a small chip's pad, coarse enough on a large one. */
const gridSpacing = { min: 0.025, max: 0.08 } as const;

/** Segments per full turn of a footprint offset's rounded corners. */
const footprintJoinSegments = 24;

/**
 * The meniscus curvature exponents searched: 1 would be a straight, flat-faced chamfer, so the flattest kept is still
 * visibly concave; larger is more concave. Beyond 4 a small volume against a tall termination would make a thin spike,
 * so a joint with too little paste wets lower instead.
 */
const exponentRange = { min: 1.4, preferred: 2, max: 4 } as const;

/**
 * Solder climbs a termination no higher than this many times the termination's own height over its footprint (a
 * gull-wing foot's thickness, a chip end cap's height), and never needs to be held lower than `climbFloor`: a lead's
 * heel rising into its bend, or a module's castellation, does not draw the paste up its whole height.
 */
const climbRatio = 2;
const climbFloor = 0.3;

/** One pad of a placed part. */
export type SolderPad = {
  /** The exposed copper the solder wets: the pad within its mask opening (a through-hole pad keeps its drill). */
  readonly region: CrossSection;
  /** Surface mount, or a plated through-hole with its drill. */
  readonly drill?: { readonly x: number; readonly y: number; readonly radius: number };
  /** Paste aperture area, mm². */
  readonly pasteArea: number;
  /** Board-frame z of the pad's copper top. */
  readonly copperTop: number;
  /** `1` on the top side, `-1` on the bottom: which way is out of the board. */
  readonly outward: 1 | -1;
  /** Half the board's thickness: through-hole leads are found inside `|z| <` this. */
  readonly boardHalf: number;
  /** How far below the copper top the pad's wall reaches (the copper's thickness), for the skirt. */
  readonly depth: number;
};

/** A solved joint. */
export type SolderJoint = {
  readonly relief: Relief;
  /** Volume of the mesh above the copper top, mm³. */
  readonly volume: number;
  /** The paste volume it was solved for, mm³. */
  readonly target: number;
  /** The wetting height as a fraction of the termination height where the meniscus meets it. */
  readonly wetting: number;
  /** The tallest termination height the meniscus meets, measured from the copper top, mm. */
  readonly termination: number;
};

/** The paste volume a pad holds after reflow: aperture area × stencil × shrink. */
export const pasteVolume = (pasteArea: number): number => pasteArea * stencilThickness * reflowShrink;

/** Closes gaps between a termination's contact faces narrower than this, mm, so they wet as one footprint. */
const contactWeld = 0.02;

/**
 * The plan of a termination's contact faces: their union, welded across hairline gaps. It keeps the termination's own
 * outline, concave where the part's metal is (a castellation's half-hole stays open, so solder fills it), where a
 * convex hull would bridge it.
 * @param m - The Manifold module.
 * @param faces - The contact faces in plan.
 * @returns The plan, or `undefined` when it has no area.
 */
const contactSection = (
  m: ManifoldToplevel,
  faces: ReadonlyArray<readonly [Vec2, Vec2, Vec2]>,
): CrossSection | undefined => {
  const polygons: Vec2[][] = [];
  for (const [a, b, c] of faces) {
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(area) > 1e-12) {
      polygons.push(area > 0 ? [a, b, c] : [a, c, b]);
    }
  }
  if (polygons.length === 0) {
    return undefined;
  }
  const union = new m.CrossSection(polygons, 'Positive');
  const grown = union.offset(contactWeld, 'Miter');
  const plan = grown.offset(-contactWeld, 'Miter');
  union.delete();
  grown.delete();
  if (plan.isEmpty()) {
    plan.delete();
    return undefined;
  }
  return plan;
};

/** A contact footprint, and the termination's height above the copper top at a point of the footprint's edge. */
type Contact = {
  readonly footprint: CrossSection;
  readonly topAt: (x: number, y: number) => number;
  /** The termination's own height over the footprint's middle, mm. */
  readonly own: number;
};

const inTriangle = ([x, y]: Vec2, [a, b, c]: readonly [Vec2, Vec2, Vec2]): boolean => {
  const d1 = (x - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (y - b[1]);
  const d2 = (x - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (y - c[1]);
  const d3 = (x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1]);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};

/** The cell of the grid that finds metal near a point, mm. */
const heightGridCell = 0.1;

/** Metal of a termination is looked for this far around its pad, mm. */
const terminationSearch = 0.3;

/** Metal this close in plan to a point of the footprint's edge counts toward the termination's height there, mm. */
const terminationReach = 0.03;

/** Where a termination's height is sampled around a point of the footprint's edge: the point and a 0.15 mm ring. */
const meniscusSpread: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  ...Array.from({ length: 6 }, (_, index): [number, number] => [
    0.15 * Math.cos((index * Math.PI) / 3),
    0.15 * Math.sin((index * Math.PI) / 3),
  ]),
];

/**
 * Where a surface-mount part's lowest metal meets a pad, and how high that metal stands: the contacts are the faces
 * within `contactBand` of the lowest point over the pad (as `measureAlignment` reads them), their hull clipped to the
 * pad is the footprint, and the highest metal over the footprint is the termination's top.
 */
const surfaceContact = (
  m: ManifoldToplevel,
  pad: SolderPad,
  { part, contours }: { part: BoardMesh; contours: SimplePolygon[] },
) => {
  const bounds = pad.region.bounds();
  const { positions, triangles } = part;
  const heightOf = (vertex: number): number => (positions[vertex * 3 + 2]! - pad.copperTop) * pad.outward;
  const pointOf = (vertex: number): Vec2 => [positions[vertex * 3]!, positions[vertex * 3 + 1]!];
  const centre: Vec2 = [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2];
  const over: number[] = [];
  const near: number[] = [];
  let lowest = Number.POSITIVE_INFINITY;
  for (let triangle = 0; triangle + 2 < triangles.length; triangle += 3) {
    const [a, b, c] = [triangles[triangle]!, triangles[triangle + 1]!, triangles[triangle + 2]!];
    const [pa, pb, pc] = [pointOf(a), pointOf(b), pointOf(c)];
    const [left, right] = [Math.min(pa[0], pb[0], pc[0]), Math.max(pa[0], pb[0], pc[0])];
    const [low, high] = [Math.min(pa[1], pb[1], pc[1]), Math.max(pa[1], pb[1], pc[1])];
    if (
      right < bounds.min[0] - terminationSearch ||
      left > bounds.max[0] + terminationSearch ||
      high < bounds.min[1] - terminationSearch ||
      low > bounds.max[1] + terminationSearch
    ) {
      continue;
    }
    near.push(triangle);
    if (right < bounds.min[0] || left > bounds.max[0] || high < bounds.min[1] || low > bounds.max[1]) {
      continue;
    }
    const centroid: Vec2 = [(pa[0] + pb[0] + pc[0]) / 3, (pa[1] + pb[1] + pc[1]) / 3];
    const touches =
      [pa, pb, pc, centroid].some((point) => insideContours(contours, point[0], point[1])) ||
      inTriangle(centre, [pa, pb, pc]);
    if (!touches) {
      continue;
    }
    over.push(triangle);
    lowest = Math.min(lowest, heightOf(a), heightOf(b), heightOf(c));
  }
  if (over.length === 0 || lowest > contactReach) {
    return undefined;
  }
  const contacts: number[] = [];
  for (const triangle of over) {
    const corners = [triangles[triangle]!, triangles[triangle + 1]!, triangles[triangle + 2]!];
    if (corners.every((vertex) => heightOf(vertex) <= lowest + contactBand)) {
      contacts.push(triangle);
    }
  }
  const contactPlan = contactSection(
    m,
    contacts.map((triangle) => [0, 1, 2].map((corner) => pointOf(triangles[triangle + corner]!)) as [Vec2, Vec2, Vec2]),
  );
  if (!contactPlan) {
    return undefined;
  }
  const footprint = contactPlan.intersect(pad.region);
  contactPlan.delete();
  if (footprint.area() < 1e-4) {
    footprint.delete();
    return undefined;
  }
  // The termination's top near a point: the highest metal whose plan comes within reach of it (a chip's end cap, a
  // gull-wing lead's thin foot at its toe or its leg rising at its heel, a module's castellation). Where no metal is
  // near, as beside a castellation on a module's laminate edge, solder does not climb.
  // The termination is the metal joined to the contacts (by shared corner positions): an end cap, a lead, a
  // castellation, but not a module's shield or another body's metal standing over the pad.
  const keyOf = (vertex: number): string =>
    [0, 1, 2].map((axis) => Math.round(positions[vertex * 3 + axis]! * 1e4)).join(',');
  const byCorner = new Map<string, number[]>();
  for (const triangle of near) {
    for (let corner = 0; corner < 3; corner++) {
      const key = keyOf(triangles[triangle + corner]!);
      const list = byCorner.get(key);
      if (list) {
        list.push(triangle);
      } else {
        byCorner.set(key, [triangle]);
      }
    }
  }
  const joined = new Set(contacts);
  const queue = [...contacts];
  while (queue.length > 0) {
    const triangle = queue.pop()!;
    for (let corner = 0; corner < 3; corner++) {
      for (const next of byCorner.get(keyOf(triangles[triangle + corner]!)) ?? []) {
        if (!joined.has(next)) {
          joined.add(next);
          queue.push(next);
        }
      }
    }
  }
  const plans = [...joined].map((triangle) => {
    const corners = [triangles[triangle]!, triangles[triangle + 1]!, triangles[triangle + 2]!] as const;
    return {
      plan: corners.map((vertex) => pointOf(vertex)) as [Vec2, Vec2, Vec2],
      top: Math.max(...corners.map((vertex) => heightOf(vertex))),
    };
  });
  // A grid over the pad's surroundings, so a height query reads only the metal near it.
  const [gridX, gridY] = [bounds.min[0] - terminationSearch - 0.2, bounds.min[1] - terminationSearch - 0.2];
  const columns = Math.ceil((bounds.max[0] - bounds.min[0] + 2 * terminationSearch + 0.4) / heightGridCell) + 1;
  const rows = Math.ceil((bounds.max[1] - bounds.min[1] + 2 * terminationSearch + 0.4) / heightGridCell) + 1;
  const cellOf = (value: number, origin: number, count: number): number =>
    Math.min(Math.max(Math.floor((value - origin) / heightGridCell), 0), count - 1);
  const grid: Array<Array<(typeof plans)[number]>> = Array.from({ length: columns * rows }, () => []);
  for (const entry of plans) {
    const xs = entry.plan.map((point) => point[0]);
    const ys = entry.plan.map((point) => point[1]);
    const c0 = cellOf(Math.min(...xs) - terminationReach, gridX, columns);
    const c1 = cellOf(Math.max(...xs) + terminationReach, gridX, columns);
    const r0 = cellOf(Math.min(...ys) - terminationReach, gridY, rows);
    const r1 = cellOf(Math.max(...ys) + terminationReach, gridY, rows);
    for (let column = c0; column <= c1; column++) {
      for (let row = r0; row <= r1; row++) {
        grid[row * columns + column]!.push(entry);
      }
    }
  }
  const metalTopAt = (x: number, y: number): number => {
    let top = Number.NEGATIVE_INFINITY;
    for (const { plan, top: candidate } of grid[cellOf(y, gridY, rows) * columns + cellOf(x, gridX, columns)]!) {
      if (candidate > top && (inTriangle([x, y], plan) || distanceToContours([plan], x, y) <= terminationReach)) {
        top = candidate;
      }
    }
    return top;
  };
  // The termination's own height: the metal over the footprint's middle.
  const middle = footprint.bounds();
  const own = metalTopAt((middle.min[0] + middle.max[0]) / 2, (middle.min[1] + middle.max[1]) / 2);
  const climb = Math.max(climbRatio * (Number.isFinite(own) ? own : 0), climbFloor);
  // Surface tension spreads a meniscus along a termination: the height it climbs to at a point is the metal's height
  // averaged over the metal in a small neighbourhood, so a castellation's edges or a lead's bend give an even rise, not
  // a fin. Where no metal is near, as on a module's laminate edge, solder does not climb.
  const topAt = (x: number, y: number): number => {
    let total = 0;
    let hits = 0;
    for (const [dx, dy] of meniscusSpread) {
      const top = metalTopAt(x + dx, y + dy);
      if (Number.isFinite(top)) {
        total += Math.min(top, climb);
        hits++;
      }
    }
    return hits > 0 ? total / hits : terminationRange.min;
  };
  return { footprint, topAt, own: Number.isFinite(own) ? own : 0 } satisfies Contact;
};

/**
 * Where a through-hole lead stands in its drill: its widest reach from the drill's centre inside the board, as a
 * round footprint, and how far it protrudes beyond the copper on the pad's side.
 */
const leadContact = (
  m: ManifoldToplevel,
  pad: SolderPad & { drill: NonNullable<SolderPad['drill']> },
  part: BoardMesh | undefined,
) => {
  const { drill } = pad;
  let radius = 0;
  let protrusion = 0;
  const positions = part?.positions ?? [];
  const triangles = part?.triangles ?? [];
  const inColumn = (x: number, y: number): number => {
    const reach = Math.hypot(x - drill.x, y - drill.y);
    return reach <= drill.radius + 0.02 ? reach : Number.NaN;
  };
  for (let vertex = 0; vertex * 3 + 2 < positions.length; vertex++) {
    const [x, y, z] = [positions[vertex * 3]!, positions[vertex * 3 + 1]!, positions[vertex * 3 + 2]!];
    const reach = inColumn(x, y);
    if (Number.isNaN(reach)) {
      continue;
    }
    if (Math.abs(z) < pad.boardHalf) {
      radius = Math.max(radius, reach);
    }
    protrusion = Math.max(protrusion, (z - pad.copperTop) * pad.outward);
  }
  // A straight lead has vertices only at its ends: where its edges cross the board's mid-plane places it.
  for (let triangle = 0; triangle + 2 < triangles.length; triangle += 3) {
    for (let corner = 0; corner < 3; corner++) {
      const a = triangles[triangle + corner]!;
      const b = triangles[triangle + ((corner + 1) % 3)]!;
      const [za, zb] = [positions[a * 3 + 2]!, positions[b * 3 + 2]!];
      if (za * zb < 0) {
        const t = za / (za - zb);
        const reach = inColumn(
          positions[a * 3]! + t * (positions[b * 3]! - positions[a * 3]!),
          positions[a * 3 + 1]! + t * (positions[b * 3 + 1]! - positions[a * 3 + 1]!),
        );
        if (!Number.isNaN(reach)) {
          radius = Math.max(radius, reach);
        }
      }
    }
  }
  const leadRadius = radius > 0 ? Math.min(radius, drill.radius - 0.02) : drill.radius * 0.5;
  const circle = m.CrossSection.circle(Math.max(leadRadius, 0.02), footprintJoinSegments);
  const footprint = circle.translate([drill.x, drill.y]);
  circle.delete();
  const termination = radius > 0 && protrusion > terminationRange.min ? protrusion : nominalLeadProtrusion;
  return { footprint, topAt: () => termination, own: 0 } satisfies Contact;
};

/**
 * How far a meniscus runs from a point of the footprint's edge, in the direction of a vertex beyond it, to where it
 * leaves the pad. A pad edge that the vertex lies on does not end it: along a pad's side the meniscus still falls
 * towards the toe, not to nothing at once, so the solder's edge there is a curve, not a wall.
 * @param contours - The pad's contours.
 * @param ray - `from`, the nearest point of the footprint's edge; `through`, the vertex; `reach`, their distance.
 * @returns The distance from `from` to the pad's edge along that direction, at least `reach`.
 */
const meniscusRun = (
  contours: readonly SimplePolygon[],
  { from, through, reach }: { from: Vec2; through: Vec2; reach: number },
): number => {
  const [dx, dy] = [(through[0] - from[0]) / reach, (through[1] - from[1]) / reach];
  let run = Number.POSITIVE_INFINITY;
  for (const contour of contours) {
    for (let index = 0, previous = contour.length - 1; index < contour.length; previous = index++) {
      const [ax, ay] = contour[previous]!;
      const [bx, by] = contour[index]!;
      if (distanceToContours([[contour[previous]!, contour[index]!]], through[0], through[1]) < 1e-7) {
        continue;
      }
      const [ex, ey] = [bx - ax, by - ay];
      const denominator = dx * ey - dy * ex;
      if (Math.abs(denominator) < 1e-12) {
        continue;
      }
      // Ray from + s·d meets segment a + u·e.
      const s = ((ax - from[0]) * ey - (ay - from[1]) * ex) / denominator;
      const u = ((ax - from[0]) * dy - (ay - from[1]) * dx) / denominator;
      if (u >= 0 && u <= 1 && s >= reach - 1e-9) {
        run = Math.min(run, s);
      }
    }
  }
  return Number.isFinite(run) ? Math.max(run, reach) : reach;
};

/**
 * The meniscus's shape: 1 at the footprint's edge, 0 at the pad's edge, concave for `exponent` above 1.
 * @param t - Normalised distance from the footprint (0) to the pad's edge (1).
 * @param exponent - The curvature.
 */
const meniscus = (t: number, exponent: number): number => (1 - t) ** exponent;

/** Relaxation passes over a joint's surface, and how far each moves a vertex towards its neighbours' mean. */
const relaxPasses = 3;
const relaxRate = 0.5;

/** Passes that average a joint's normals with their neighbours', so a clipped cell's sliver leaves no glint. */
const normalPasses = 2;

/** Each vertex's neighbours over a mesh's triangles. */
const neighboursOf = (indices: Uint32Array, count: number): number[][] => {
  const neighbours: number[][] = Array.from({ length: count }, () => []);
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    for (let corner = 0; corner < 3; corner++) {
      const [a, b] = [indices[triangle + corner]!, indices[triangle + ((corner + 1) % 3)]!];
      if (!neighbours[a]!.includes(b)) {
        neighbours[a]!.push(b);
        neighbours[b]!.push(a);
      }
    }
  }
  return neighbours;
};

/**
 * Smooths a joint's meniscus by Laplacian relaxation over its grid: each vertex not on the pad's edge (`t` 1) or the
 * plateau (`t` -1) moves towards the mean of its neighbours, and one on the footprint's edge (`t` 0) towards the mean of
 * its neighbours along that edge.
 * @param neighbours - Each vertex's neighbours.
 * @param heights - Heights per vertex, relaxed in place.
 * @param t - Each vertex's normalised distance from the footprint.
 */
const relaxMeniscus = (neighbours: readonly number[][], heights: Float64Array, t: Float64Array): void => {
  const count = heights.length;
  const next = new Float64Array(count);
  for (let pass = 0; pass < relaxPasses; pass++) {
    for (let index = 0; index < count; index++) {
      // A vertex on the footprint's edge relaxes along that edge only, so the wetting line stays on the termination.
      const around = t[index] === 0 ? neighbours[index]!.filter((other) => t[other] === 0) : neighbours[index]!;
      if (t[index]! < 0 || t[index]! >= 1 || around.length === 0) {
        next[index] = heights[index]!;
        continue;
      }
      let sum = 0;
      for (const other of around) {
        sum += heights[other]!;
      }
      next[index] = heights[index]! + relaxRate * (sum / around.length - heights[index]!);
    }
    heights.set(next);
  }
};

/**
 * Averages a joint's meniscus normals with their meniscus neighbours' (the plateau keeps its own), in place.
 * @param neighbours - Each vertex's neighbours.
 * @param normals - The relief's normals; the first `t.length` are the surface's.
 * @param t - Each vertex's normalised distance from the footprint, `-1` on the plateau.
 */
const smoothNormals = (neighbours: readonly number[][], normals: Float32Array, t: Float64Array): void => {
  const count = t.length;
  const next = new Float32Array(count * 3);
  for (let pass = 0; pass < normalPasses; pass++) {
    for (let index = 0; index < count; index++) {
      let [x, y, z] = [normals[index * 3]!, normals[index * 3 + 1]!, normals[index * 3 + 2]!];
      if (t[index]! >= 0) {
        for (const other of neighbours[index]!) {
          if (t[other]! >= 0) {
            x += normals[other * 3]!;
            y += normals[other * 3 + 1]!;
            z += normals[other * 3 + 2]!;
          }
        }
      }
      const length = Math.hypot(x, y, z) || 1;
      next.set([x / length, y / length, z / length], index * 3);
    }
    normals.set(next);
  }
};

/**
 * Builds the solder joint on one pad of a placed part.
 *
 * @param m - The Manifold module.
 * @param pad - The pad.
 * @param part - The placed part's metal in the board frame (`boardMeshOfNode`), when it has a model.
 * @returns The joint, or `undefined` when the part's metal does not reach the pad (no contact to wet).
 */
export const solderJoint = (
  m: ManifoldToplevel,
  pad: SolderPad,
  part: BoardMesh | undefined,
): SolderJoint | undefined => {
  if (pad.region.isEmpty()) {
    return undefined;
  }
  const padContours = pad.region.toPolygons();
  const contact = pad.drill
    ? leadContact(m, { ...pad, drill: pad.drill }, part)
    : part
      ? surfaceContact(m, pad, { part, contours: padContours })
      : undefined;
  if (!contact) {
    return undefined;
  }
  const owned: CrossSection[] = [contact.footprint];
  try {
    const footprintContours = contact.footprint.toPolygons();
    // A grid fine enough that the meniscus's curve is smooth across the pad: a few tens of cells along its shorter side.
    const bounds = pad.region.bounds();
    const shorter = Math.min(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1]);
    const spacing = Math.min(Math.max(shorter / gridCells, gridSpacing.min), gridSpacing.max);
    const bands = gridBands(m, pad.region, { spacing, plateau: contact.footprint });
    // A point's normalised distance from the footprint's edge (0) to the pad's edge (1), and the termination's height
    // where the meniscus through it meets the footprint.
    const profileAt = (x: number, y: number): [number, number] => {
      const [footX, footY, distance] = nearestOnContours(footprintContours, x, y);
      const fromFootprint = insideContours(footprintContours, x, y) ? 0 : distance;
      // How far the meniscus through this point runs: from the footprint, through the point, to the pad's edge.
      const run =
        fromFootprint === 0
          ? 0
          : meniscusRun(padContours, { from: [footX, footY], through: [x, y], reach: fromFootprint });
      const top = Math.min(Math.max(contact.topAt(footX, footY), terminationRange.min), terminationRange.max);
      return [fromFootprint === 0 ? 0 : Math.min(fromFootprint / run, 1), top];
    };
    const count = bands.plateau.length;
    const t = new Float64Array(count);
    const terminations = new Float64Array(count);
    let termination = 0;
    for (let index = 0; index < count; index++) {
      if (bands.plateau[index] === 1) {
        t[index] = -1;
        continue;
      }
      [t[index], terminations[index]] = profileAt(bands.xy[index * 2]!, bands.xy[index * 2 + 1]!);
      termination = Math.max(termination, terminations[index]!);
    }
    // Volume of a piecewise-linear height field: each triangle's plan area times its corners' mean height.
    const { indices } = bands;
    const areas = new Float64Array(indices.length / 3);
    for (let triangle = 0; triangle < areas.length; triangle++) {
      const [a, b, c] = [indices[triangle * 3]!, indices[triangle * 3 + 1]!, indices[triangle * 3 + 2]!];
      const [ax, ay] = [bands.xy[a * 2]!, bands.xy[a * 2 + 1]!];
      const [ux, uy] = [bands.xy[b * 2]! - ax, bands.xy[b * 2 + 1]! - ay];
      const [vx, vy] = [bands.xy[c * 2]! - ax, bands.xy[c * 2 + 1]! - ay];
      areas[triangle] = (ux * vy - uy * vx) / 2;
    }
    const volumeOf = (heightAt: (vertex: number) => number): number => {
      let volume = 0;
      for (const [triangle, area] of areas.entries()) {
        const [a, b, c] = [indices[triangle * 3]!, indices[triangle * 3 + 1]!, indices[triangle * 3 + 2]!];
        volume += (area * (heightAt(a) + heightAt(b) + heightAt(c))) / 3;
      }
      return volume;
    };
    const target = pasteVolume(pad.pasteArea);
    // The fillet's volume per unit wetting fraction, for a curvature.
    const fillet = (exponent: number): number =>
      volumeOf((vertex) => (t[vertex]! < 0 ? 0 : terminations[vertex]! * meniscus(t[vertex]!, exponent)));
    const plateauArea = volumeOf((vertex) => (t[vertex]! < 0 ? 1 : 0));
    let hidden = pad.drill ? 0 : hiddenLayer;
    let exponent: number = exponentRange.preferred;
    let wetting = (target - hidden * plateauArea) / fillet(exponent);
    // Solve the curvature at a clamped wetting fraction so the volume still matches: a flatter (straighter) meniscus
    // holds more, a more concave one less.
    const solve = (fraction: number, from: number, to: number): number => {
      // Volume falls as the exponent rises.
      let [flatter, rounder] = [Math.min(from, to), Math.max(from, to)];
      for (let step = 0; step < 24; step++) {
        const middle = (flatter + rounder) / 2;
        if (fraction * fillet(middle) + hidden * plateauArea > target) {
          flatter = middle;
        } else {
          rounder = middle;
        }
      }
      return (flatter + rounder) / 2;
    };
    if (wetting > wettingRange.max) {
      wetting = wettingRange.max;
      exponent = solve(wetting, exponentRange.preferred, exponentRange.min);
      const shortfall = target - wetting * fillet(exponent) - hidden * plateauArea;
      if (shortfall > 0 && plateauArea > 0 && !pad.drill) {
        // The flattest meniscus cannot hold it: the rest stands over the footprint, inside the termination or filling
        // a castellation's hollow.
        hidden = Math.min(hidden + shortfall / plateauArea, Math.max(hiddenLayerMax, hiddenLayerShare * contact.own));
      }
    } else if (wetting < wettingRange.min) {
      wetting = wettingRange.min;
      exponent = solve(wetting, exponentRange.preferred, exponentRange.max);
      // Too little paste even for the most concave meniscus kept: keep the volume and let the wetting height fall.
      if (wetting * fillet(exponent) + hidden * plateauArea > target) {
        wetting = Math.max((target - hidden * plateauArea) / fillet(exponent), 0);
      }
    }
    const heights = new Float64Array(count);
    for (let index = 0; index < count; index++) {
      heights[index] = t[index]! < 0 ? hidden : wetting * terminations[index]! * meniscus(t[index]!, exponent);
    }
    // Surface tension leaves no crease: relax the meniscus where the distance field folds (along a castellation's
    // middle, at a footprint's corner), keeping the pad's edge on the copper and the solved volume.
    const neighbours = neighboursOf(bands.indices, count);
    relaxMeniscus(neighbours, heights, t);
    const solved = volumeOf((vertex) => (t[vertex]! < 0 ? 0 : heights[vertex]!));
    const wanted = target - hidden * plateauArea;
    if (solved > 0 && wanted > 0) {
      for (const [index, height] of heights.entries()) {
        if (t[index]! >= 0) {
          heights[index] = (height * wanted) / solved;
        }
      }
    }
    const relief = reliefOf(bands, heights, -pad.depth);
    smoothNormals(neighbours, relief.normals, t);
    return {
      relief,
      volume: volumeOf((vertex) => heights[vertex]!),
      target,
      wetting,
      termination,
    };
  } finally {
    for (const section of owned) {
      section.delete();
    }
  }
};

/**
 * The paste aperture area of each SMD pad with `pcb_solder_paste`, mm², by `pcb_smtpad_id`.
 * @param elements - The circuit JSON.
 * @returns Summed aperture areas.
 */
export const pasteAreas = (elements: readonly Element[]): Map<string, number> => {
  const areas = new Map<string, number>();
  for (const element of elements) {
    const id = element['pcb_smtpad_id'];
    if (element.type !== 'pcb_solder_paste' || typeof id !== 'string') {
      continue;
    }
    const width = numberOf(element, 'width');
    const height = numberOf(element, 'height');
    const radius = Math.min(width, height) / 2;
    const area =
      element['shape'] === 'circle'
        ? Math.PI * numberOf(element, 'radius') ** 2
        : element['shape'] === 'pill' || element['shape'] === 'rotated_pill'
          ? width * height - (4 - Math.PI) * radius * radius
          : width * height;
    if (area > 0) {
      areas.set(id, (areas.get(id) ?? 0) + area);
    }
  }
  return areas;
};

/** A plated hole's drill as a circle: an oval or rectangular drill by its smaller extent. */
const drillCircleOf = (hole: Element): { x: number; y: number; radius: number } | undefined => {
  const x = numberOf(hole, 'x') + numberOf(hole, 'hole_offset_x');
  const y = numberOf(hole, 'y') + numberOf(hole, 'hole_offset_y');
  const radius =
    typeof hole['hole_diameter'] === 'number'
      ? numberOf(hole, 'hole_diameter') / 2
      : Math.min(numberOf(hole, 'hole_width'), numberOf(hole, 'hole_height')) / 2;
  return radius > 0 ? { x, y, radius } : undefined;
};

/** A populated pad as the board collects it: its copper shape and the circuit JSON element it came from. */
export type PadSource = { readonly shape: CrossSection; readonly element: Element };

/** Where a side's pads sit on the board, and how their joints are sized and wetted. */
export type PadJointContext = {
  /** The side's mask openings: a joint wets only exposed copper. */
  readonly openings: CrossSection;
  /** The board outline, which a through-hole joint keeps its drill within. */
  readonly outline: CrossSection;
  /** The board less its drills, which bounds a surface-mount joint. */
  readonly boardArea: CrossSection;
  readonly side: 'top' | 'bottom';
  /** Half the board's thickness. */
  readonly half: number;
  /** The copper's thickness. */
  readonly depth: number;
  /** The side's exposed copper, which shows the finish where no joint covers it. */
  readonly exposed: CrossSection;
  /** The circuit JSON, for the pads' paste apertures ({@link pasteAreas}). */
  readonly elements: readonly Element[];
  /** A placed part's metal in the board frame, by `pcb_component_id`. */
  readonly meshOf: PartMetal;
  /** Takes ownership of a cross-section this builds, so the board frees it. */
  readonly own: (section: CrossSection) => CrossSection;
  /** The glTF document and board node the joints join, as one primitive. */
  readonly document: Document;
  readonly node: Node;
  /** The solder material, made on first use. */
  readonly material: () => Material;
};

/**
 * Builds the joints of one side's populated pads and adds them to the board as `<side>-solder`.
 *
 * @param m - The Manifold module.
 * @param pads - The side's populated pads.
 * @param context - The side's openings, the board and the parts.
 * @returns The exposed copper the joints leave to the finish.
 */
export const padJoints = (m: ManifoldToplevel, pads: readonly PadSource[], context: PadJointContext): CrossSection => {
  const { openings, outline, boardArea, exposed, side, half, depth, elements, meshOf, own } = context;
  const outward = side === 'top' ? 1 : -1;
  const pastes = pasteAreas(elements);
  const reliefs: Relief[] = [];
  const regions: CrossSection[] = [];
  for (const { shape, element } of pads) {
    const drill = element.type === 'pcb_plated_hole' ? drillCircleOf(element) : undefined;
    // A through-hole joint fills its drill around the lead, so it keeps the drill; a pad wets its exposed copper.
    const region = own(own(shape.intersect(openings)).intersect(drill ? outline : boardArea));
    const padId = element['pcb_smtpad_id'];
    const pasteArea =
      (typeof padId === 'string' ? pastes.get(padId) : undefined) ??
      (region.area() - (drill ? Math.PI * drill.radius ** 2 : 0)) * defaultApertureRatio;
    const componentId = element['pcb_component_id'];
    const joint = solderJoint(
      m,
      {
        region,
        ...(drill ? { drill } : {}),
        pasteArea,
        copperTop: outward * (half + depth),
        outward,
        boardHalf: half,
        depth,
      },
      typeof componentId === 'string' ? meshOf(componentId) : undefined,
    );
    if (joint) {
      reliefs.push(joint.relief);
      regions.push(region);
    }
  }
  if (regions.length === 0) {
    return exposed;
  }
  addRelief(context.document, context.node, `${side}-solder`, reliefs, {
    side,
    half,
    offset: depth,
    material: context.material(),
  });
  const covered = own(own(m.CrossSection.union(regions)).intersect(exposed));
  return own(exposed.subtract(covered));
};
