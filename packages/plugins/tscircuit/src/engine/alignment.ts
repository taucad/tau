/**
 * Whether a placed part model sits on its own copper (invariant I6 of the part-alignment audit).
 *
 * The converter places every model from a transform; nothing in it checks that the model's leads go through the
 * part's holes or that its contacts land on the part's pads. This module measures that after conversion, from the
 * model's vertices in the board frame and the part's own copper, so the kernel can refuse a model that misses its
 * copper (`model-misaligned`) and the corpus gate can record every part's residual.
 *
 * Two rules, chosen by what the model does at the board:
 *
 * - **Through-hole** (some vertex reaches more than {@link penetrationDepth} into the board from the part's mounting
 *   surface): wherever the model crosses the board's mid-plane, and wherever it has a vertex inside the board's core,
 *   it must lie inside one of the part's drills, plated or not (pegs go into NPTH holes). The residual is the largest
 *   distance of such a point outside every drill. Nothing passes through a board except through a hole, so a lead
 *   beside its hole is a residual of at least the lead's offset less the drill clearance; legs that splay or clinch
 *   beyond the far side do not count. A model that enters a board with no drills residuals by how deep it sinks.
 * - **Surface-mount** (nothing reaches into the board): the contacts are the vertices within {@link contactBand} of the
 *   model's lowest point, with the faces they bound, and every copper pad of the part (SMD pads, polygon pads included,
 *   and plated-hole rings, which covers castellated modules) must have a contact on it. The residual is the largest distance from a pad to
 *   its nearest contact. This direction tolerates bodies, standoffs and tabs that touch the board off the pads, and
 *   detects a model that misses a pad; it cannot see a shift smaller than a lead's overlap with its pad.
 *
 * Parts it does not judge (`unjudged`): no copper, no vertices, or copper of a shape it cannot read.
 *
 * Board frame: millimetres, x and y as in circuit JSON, z up from the board's mid-plane, so the top copper is at
 * `+thickness / 2`. The converter's GLB is Y-up millimetres with board x along −X and board y along +Z.
 *
 * It lives in the lazily loaded engine so the toolkit stays small.
 */

import type { Node as GltfNode, Primitive as GltfPrimitive } from '@gltf-transform/core';

/** Millimetres. A vertex this far or further into the board from the mounting surface is a lead, peg or tab. */
export const penetrationDepth = 0.3;

/** Millimetres. Vertices this close to a model's lowest point are its contacts with the board. */
export const contactBand = 0.12;

/**
 * Millimetres. The largest residual a part may have and still count as aligned:
 *
 * - `tht`: where it crosses the board, a lead may stand 0.15 mm outside its drill: 0.1 mm for tessellation and nominal
 *   modelling, plus 0.05 mm because a coarse model may draw a lead wider than it is (jscad-electronics' pushbutton
 *   legs, drawn 0.34 mm off their drill centre, stand 0.11 mm outside it). Aligned KiCad models measure 0.01 mm or
 *   less; KiCad drills clear their leads by 0.2 mm or more, so the smallest placement error this misses is about
 *   0.3 mm.
 * - `smd`: a contact may stand 0.25 mm off its pad: the margin of the audit, which covers lead feet drawn short of
 *   their pad's toe and tessellated rounding; a model that misses a pad by more is off its footprint.
 */
export const alignmentTolerance = { tht: 0.15, smd: 0.25 } as const;

/** A copper or drill outline in the board frame. */
export type Region =
  | { readonly shape: 'circle'; readonly x: number; readonly y: number; readonly radius: number }
  | {
      readonly shape: 'rect' | 'pill';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      /** Degrees, counter-clockwise. */
      readonly rotation: number;
    }
  | { readonly shape: 'polygon'; readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }> };

/** A part's copper: the drills leads may pass through, and the pads contacts may land on. */
export type PartCopper = {
  readonly drills: readonly Region[];
  readonly pads: readonly Region[];
};

/** The outcome of {@link measureAlignment}; `residual` is in millimetres, rounded to 0.01. */
export type PartAlignment =
  | { readonly rule: 'tht' | 'smd'; readonly residual: number; readonly aligned: boolean }
  | { readonly rule: 'unjudged'; readonly reason: 'no-copper' | 'no-vertices' | 'unread-copper' };

type Element = { readonly type: string } & Record<string, unknown>;

const numberOf = (element: Element, ...keys: string[]): number | undefined => {
  for (const key of keys) {
    const value: unknown = element[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return undefined;
};

const pointsOf = (value: unknown): Array<{ x: number; y: number }> | undefined => {
  if (!Array.isArray(value) || value.length < 3) {
    return undefined;
  }
  const points = value.flatMap((point: unknown) =>
    typeof point === 'object' &&
    point !== null &&
    typeof Reflect.get(point, 'x') === 'number' &&
    typeof Reflect.get(point, 'y') === 'number'
      ? [{ x: Reflect.get(point, 'x') as number, y: Reflect.get(point, 'y') as number }]
      : [],
  );
  return points.length === value.length ? points : undefined;
};

/** A rect, pill or circle at a point, from its width and height; a square pill or oval is a circle. */
const outline = (
  shape: 'rect' | 'pill',
  { x, y, width, height, rotation }: { x: number; y: number; width?: number; height?: number; rotation: number },
): Region | undefined =>
  width === undefined || height === undefined || width <= 0 || height <= 0
    ? undefined
    : shape === 'pill' && width === height
      ? { shape: 'circle', x, y, radius: width / 2 }
      : { shape, x, y, width, height, rotation };

/** The drill of a plated hole or NPTH hole: where a lead may pass through the board. */
export const drillOf = (element: Element): Region | undefined => {
  const x = (numberOf(element, 'x') ?? Number.NaN) + (numberOf(element, 'hole_offset_x') ?? 0);
  const y = (numberOf(element, 'y') ?? Number.NaN) + (numberOf(element, 'hole_offset_y') ?? 0);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return undefined;
  }
  const shape = element.type === 'pcb_hole' ? element['hole_shape'] : (element['hole_shape'] ?? element['shape']);
  const diameter = numberOf(element, 'hole_diameter');
  const rotation = numberOf(element, 'hole_ccw_rotation', 'ccw_rotation') ?? 0;
  const width = numberOf(element, 'hole_width');
  const height = numberOf(element, 'hole_height');
  switch (shape) {
    case 'circle':
    case 'circular_hole_with_rect_pad': {
      return diameter === undefined ? undefined : { shape: 'circle', x, y, radius: diameter / 2 };
    }
    case 'square':
    case 'rect': {
      return outline('rect', { x, y, width: width ?? diameter, height: height ?? diameter, rotation });
    }
    // An oval drill is drawn as a pill: never smaller than the true outline, so it cannot refuse an aligned lead.
    case 'oval':
    case 'pill':
    case 'rotated_pill':
    case 'pill_hole_with_rect_pad':
    case 'rotated_pill_hole_with_rect_pad': {
      return outline('pill', { x, y, width: width ?? diameter, height: height ?? diameter, rotation });
    }
    default: {
      return diameter === undefined ? undefined : { shape: 'circle', x, y, radius: diameter / 2 };
    }
  }
};

/** The copper of an SMD pad or a plated hole's ring: where a contact may land. */
export const padOf = (element: Element): Region | undefined => {
  const polygon = pointsOf(element['points']);
  if (polygon) {
    return { shape: 'polygon', points: polygon };
  }
  const x = numberOf(element, 'x');
  const y = numberOf(element, 'y');
  if (x === undefined || y === undefined) {
    return undefined;
  }
  const outlinePoints = pointsOf(element['pad_outline']);
  if (outlinePoints) {
    // `hole_with_polygon_pad`: the outline is relative to the hole.
    return { shape: 'polygon', points: outlinePoints.map((point) => ({ x: x + point.x, y: y + point.y })) };
  }
  const rotation = numberOf(element, 'rect_ccw_rotation', 'ccw_rotation') ?? 0;
  const radius = numberOf(element, 'radius');
  const outerDiameter = numberOf(element, 'outer_diameter');
  switch (element['shape']) {
    case 'circle': {
      const r = radius ?? (outerDiameter === undefined ? undefined : outerDiameter / 2);
      return r === undefined ? undefined : { shape: 'circle', x, y, radius: r };
    }
    case 'rect':
    case 'rotated_rect': {
      return outline('rect', {
        x,
        y,
        width: numberOf(element, 'width'),
        height: numberOf(element, 'height'),
        rotation,
      });
    }
    case 'pill':
    case 'oval':
    case 'rotated_pill': {
      return outline('pill', {
        x,
        y,
        width: numberOf(element, 'width', 'outer_width'),
        height: numberOf(element, 'height', 'outer_height'),
        rotation,
      });
    }
    case 'circular_hole_with_rect_pad':
    case 'pill_hole_with_rect_pad':
    case 'rotated_pill_hole_with_rect_pad': {
      return outline('rect', {
        x,
        y,
        width: numberOf(element, 'rect_pad_width'),
        height: numberOf(element, 'rect_pad_height'),
        rotation,
      });
    }
    default: {
      return undefined;
    }
  }
};

/**
 * A part's drills and pads from its circuit JSON elements (those of its `pcb_component`), or `undefined` when one of
 * them has a shape this module cannot read (the part is then not judged).
 */
export const partCopper = (elements: readonly Element[]): PartCopper | undefined => {
  const drills: Region[] = [];
  const pads: Region[] = [];
  for (const element of elements) {
    if (element.type === 'pcb_smtpad') {
      const pad = padOf(element);
      if (!pad) {
        return undefined;
      }
      pads.push(pad);
    } else if (element.type === 'pcb_plated_hole' || element.type === 'pcb_hole') {
      const drill = drillOf(element);
      const pad = element.type === 'pcb_plated_hole' ? padOf(element) : undefined;
      if (!drill || (element.type === 'pcb_plated_hole' && !pad)) {
        return undefined;
      }
      drills.push(drill);
      if (pad) {
        pads.push(pad);
      }
    }
  }
  return { drills, pads };
};

// =============================================================================
// Distances
// =============================================================================

type Point = { readonly x: number; readonly y: number };
type Segment = readonly [Point, Point];

const distanceToSegment = (point: Point, [a, b]: Segment): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length));
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
};

/** How far a point lies outside a region, in millimetres; 0 inside or on it. */
export const distanceOutside = (region: Region, px: number, py: number): number => {
  switch (region.shape) {
    case 'circle': {
      return Math.max(0, Math.hypot(px - region.x, py - region.y) - region.radius);
    }
    case 'rect':
    case 'pill': {
      const angle = (-region.rotation * Math.PI) / 180;
      const dx = px - region.x;
      const dy = py - region.y;
      const u = Math.abs(dx * Math.cos(angle) - dy * Math.sin(angle));
      const v = Math.abs(dx * Math.sin(angle) + dy * Math.cos(angle));
      if (region.shape === 'rect') {
        return Math.hypot(Math.max(0, u - region.width / 2), Math.max(0, v - region.height / 2));
      }
      const radius = Math.min(region.width, region.height) / 2;
      const half = Math.max(region.width, region.height) / 2 - radius;
      const [along, across] = region.width >= region.height ? [u, v] : [v, u];
      return Math.max(0, Math.hypot(Math.max(0, along - half), across) - radius);
    }
    case 'polygon': {
      const { points } = region;
      let inside = false;
      let nearest = Number.POSITIVE_INFINITY;
      for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
        const a = points[index]!;
        const b = points[previous]!;
        if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) {
          inside = !inside;
        }
        nearest = Math.min(nearest, distanceToSegment({ x: px, y: py }, [a, b]));
      }
      return inside ? 0 : nearest;
    }
  }
};

/** Segments per quarter circle when a round outline is traced as a polygon. */
const arcSegments = 8;

/** A region's outline as a polygon: a circle or pill's arcs traced through their points (inscribed). */
const outlineOf = (region: Region): ReadonlyArray<{ readonly x: number; readonly y: number }> => {
  switch (region.shape) {
    case 'polygon': {
      return region.points;
    }
    case 'circle': {
      return Array.from({ length: arcSegments * 4 }, (_, index) => {
        const angle = (index * Math.PI) / (arcSegments * 2);
        return { x: region.x + region.radius * Math.cos(angle), y: region.y + region.radius * Math.sin(angle) };
      });
    }
    case 'rect':
    case 'pill': {
      const angle = (region.rotation * Math.PI) / 180;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      const local: Array<[number, number]> = [];
      if (region.shape === 'rect') {
        local.push(
          [-region.width / 2, -region.height / 2],
          [region.width / 2, -region.height / 2],
          [region.width / 2, region.height / 2],
          [-region.width / 2, region.height / 2],
        );
      } else {
        const radius = Math.min(region.width, region.height) / 2;
        const half = Math.max(region.width, region.height) / 2 - radius;
        const wide = region.width >= region.height;
        for (const end of [1, -1]) {
          for (let index = 0; index <= arcSegments * 2; index++) {
            const theta = (index * Math.PI) / (arcSegments * 2) - Math.PI / 2;
            const along = end * (half + radius * Math.cos(theta));
            const across = end * radius * Math.sin(theta);
            local.push(wide ? [along, across] : [across, along]);
          }
        }
      }
      return local.map(([u, v]) => ({ x: region.x + u * cos - v * sin, y: region.y + u * sin + v * cos }));
    }
  }
};

const crosses = ([a, b]: Segment, [c, d]: Segment): boolean => {
  const side = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
};

/** How far a segment lies outside a region (its traced outline, {@link outlineOf}); 0 when they meet. */
const segmentOutside = (region: Region, outline: readonly Point[], segment: Segment): number => {
  const [a, b] = segment;
  let nearest = Math.min(distanceOutside(region, a.x, a.y), distanceOutside(region, b.x, b.y));
  for (let index = 0, previous = outline.length - 1; index < outline.length && nearest > 0; previous = index++) {
    const edge: Segment = [outline[previous]!, outline[index]!];
    if (crosses(segment, edge)) {
      return 0;
    }
    nearest = Math.min(nearest, distanceToSegment(edge[1], segment));
  }
  return nearest;
};

/** Whether a point lies in a triangle (on its edges included). */
const inTriangle = (point: Point, [a, b, c]: readonly [Point, Point, Point]): boolean => {
  const d1 = (point.x - b.x) * (a.y - b.y) - (a.x - b.x) * (point.y - b.y);
  const d2 = (point.x - c.x) * (b.y - c.y) - (b.x - c.x) * (point.y - c.y);
  const d3 = (point.x - a.x) * (c.y - a.y) - (c.x - a.x) * (point.y - a.y);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};

/** A point well inside a region, to find a region that lies wholly inside a contact face. */
const innerPoint = (region: Region): { x: number; y: number } =>
  region.shape === 'polygon'
    ? {
        x: region.points.reduce((total, point) => total + point.x, 0) / region.points.length,
        y: region.points.reduce((total, point) => total + point.y, 0) / region.points.length,
      }
    : { x: region.x, y: region.y };

const nearestOutside = (regions: readonly Region[], px: number, py: number): number => {
  let nearest = Number.POSITIVE_INFINITY;
  for (const region of regions) {
    nearest = Math.min(nearest, distanceOutside(region, px, py));
    if (nearest === 0) {
      return 0;
    }
  }
  return nearest;
};

// =============================================================================
// Measurement
// =============================================================================

const rounded = (value: number): number => Math.round(value * 100) / 100;

type Face = readonly [Point, Point, Point];

/** How far a pad lies from the nearest contact: a contact vertex, or a contact face that reaches it. */
const padContactDistance = (pad: Region, contacts: readonly number[], faces: readonly Face[]): number => {
  let nearest = Number.POSITIVE_INFINITY;
  for (let index = 0; index < contacts.length && nearest > 0; index += 2) {
    nearest = Math.min(nearest, distanceOutside(pad, contacts[index]!, contacts[index + 1]!));
  }
  if (nearest === 0 || faces.length === 0) {
    return nearest;
  }
  const inner = innerPoint(pad);
  const outline = outlineOf(pad);
  const xs = outline.map((point) => point.x);
  const ys = outline.map((point) => point.y);
  const [left, right, low, high] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  for (const face of faces) {
    // A face whose bounds lie farther from the pad's than the nearest contact found cannot be nearer.
    const faceXs = face.map((point) => point.x);
    const faceYs = face.map((point) => point.y);
    const gapX = Math.max(left - Math.max(...faceXs), Math.min(...faceXs) - right, 0);
    const gapY = Math.max(low - Math.max(...faceYs), Math.min(...faceYs) - high, 0);
    if (Math.hypot(gapX, gapY) >= nearest) {
      continue;
    }
    if (inTriangle(inner, face)) {
      return 0;
    }
    for (let edge = 0; edge < 3 && nearest > 0; edge++) {
      nearest = Math.min(nearest, segmentOutside(pad, outline, [face[edge]!, face[(edge + 1) % 3]!]));
    }
    if (nearest === 0) {
      return 0;
    }
  }
  return nearest;
};

/** A model's triangles in the board frame: millimetres, flat positions and triangle vertex indices. */
export type BoardMesh = {
  /** `[x, y, z, x, y, z, ...]`. */
  readonly positions: ArrayLike<number>;
  /** Three per triangle. */
  readonly triangles: ArrayLike<number>;
};

/** Where a part is mounted: its surface height, which way is into the board (`-1` on the top layer), the thickness. */
export type Mount = { readonly surface: number; readonly inward: 1 | -1; readonly thickness: number };

/**
 * Where a through-hole model passes through the board: the points where its triangle edges cross the board's
 * mid-plane, and its vertices inside the board's core. A straight lead has vertices only at its ends, so its
 * crossing is what places it; legs that splay or clinch beyond the far side do not count.
 */
const boardCrossings = ({ positions, triangles }: BoardMesh, depthOf: (index: number) => number, mount: Mount) => {
  const middle = mount.thickness / 2;
  const samples: number[] = [];
  const count = Math.floor(positions.length / 3);
  for (let index = 0; index < count; index++) {
    const depth = depthOf(index);
    if (depth >= penetrationDepth && depth <= mount.thickness - penetrationDepth) {
      samples.push(positions[index * 3]!, positions[index * 3 + 1]!);
    }
  }
  for (let triangle = 0; triangle + 2 < triangles.length; triangle += 3) {
    for (let corner = 0; corner < 3; corner++) {
      const a = triangles[triangle + corner]!;
      const b = triangles[triangle + ((corner + 1) % 3)]!;
      const depthA = depthOf(a) - middle;
      const depthB = depthOf(b) - middle;
      if (a < b && depthA * depthB < 0) {
        const t = depthA / (depthA - depthB);
        samples.push(
          positions[a * 3]! + t * (positions[b * 3]! - positions[a * 3]!),
          positions[a * 3 + 1]! + t * (positions[b * 3 + 1]! - positions[a * 3 + 1]!),
        );
      }
    }
  }
  return samples;
};

/**
 * Measures a placed model against its part's copper.
 *
 * @param mesh - The model's triangles in the board frame ({@link boardMeshOfNode}).
 * @param copper - The part's copper ({@link partCopper}).
 * @param mount - The part's mounting surface, which way is into the board, and the board's thickness.
 * @returns The rule applied, the residual and whether it is within {@link alignmentTolerance}.
 */
export const measureAlignment = (mesh: BoardMesh, copper: PartCopper, mount: Mount): PartAlignment => {
  if (copper.drills.length === 0 && copper.pads.length === 0) {
    return { rule: 'unjudged', reason: 'no-copper' };
  }
  const { positions } = mesh;
  const count = Math.floor(positions.length / 3);
  if (count === 0) {
    return { rule: 'unjudged', reason: 'no-vertices' };
  }
  // Depth below the mounting surface, into the board positive.
  const depthOf = (index: number): number => (positions[index * 3 + 2]! - mount.surface) * mount.inward;
  let deepest = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < count; index++) {
    deepest = Math.max(deepest, depthOf(index));
  }
  if (deepest > penetrationDepth) {
    if (copper.drills.length === 0) {
      // Nothing may enter a board without a hole: the residual is how far the model sinks into it.
      const residual = Math.min(deepest, mount.thickness);
      return { rule: 'tht', residual: rounded(residual), aligned: false };
    }
    const samples = boardCrossings(mesh, depthOf, mount);
    let residual = 0;
    for (let index = 0; index < samples.length; index += 2) {
      residual = Math.max(residual, nearestOutside(copper.drills, samples[index]!, samples[index + 1]!));
    }
    return { rule: 'tht', residual: rounded(residual), aligned: residual <= alignmentTolerance.tht };
  }
  // The contacts: vertices, and the triangles whose corners all are, within the band above the lowest point. A coarse
  // model (a box) touches a pad with a face whose corners lie beyond it.
  const inBand = (index: number): boolean => depthOf(index) >= deepest - contactBand;
  const contacts: number[] = [];
  for (let index = 0; index < count; index++) {
    if (inBand(index)) {
      contacts.push(positions[index * 3]!, positions[index * 3 + 1]!);
    }
  }
  const faces: Face[] = [];
  const { triangles } = mesh;
  const pointAt = (index: number): Point => ({ x: positions[index * 3]!, y: positions[index * 3 + 1]! });
  for (let triangle = 0; triangle + 2 < triangles.length; triangle += 3) {
    const [a, b, c] = [triangles[triangle]!, triangles[triangle + 1]!, triangles[triangle + 2]!];
    if (inBand(a) && inBand(b) && inBand(c)) {
      faces.push([pointAt(a), pointAt(b), pointAt(c)]);
    }
  }
  let residual = 0;
  for (const pad of copper.pads) {
    residual = Math.max(residual, padContactDistance(pad, contacts, faces));
  }
  return { rule: 'smd', residual: rounded(residual), aligned: residual <= alignmentTolerance.smd };
};

/**
 * A converter part node's triangles in the board frame ({@link measureAlignment}), with every descendant's.
 *
 * @param node - A part node of circuit-json-to-gltf's GLB (Y-up millimetres), or of a GLB that scales it.
 * @param scale - Board millimetres per scene unit: 1 for the converter's GLB, 1000 for a metre-scaled export.
 * @param include - Which primitives to read (every one by default), such as only a model's metal.
 * @returns The merged mesh.
 */
export const boardMeshOfNode = (
  node: GltfNode,
  scale = 1,
  include: (primitive: GltfPrimitive) => boolean = () => true,
): BoardMesh => {
  const positions: number[] = [];
  const triangles: number[] = [];
  const visit = (current: GltfNode): void => {
    const m = current.getWorldMatrix();
    for (const primitive of current.getMesh()?.listPrimitives() ?? []) {
      if (!include(primitive)) {
        continue;
      }
      const position = primitive.getAttribute('POSITION');
      const array = position?.getArray();
      if (!position || !array) {
        continue;
      }
      const base = positions.length / 3;
      for (let index = 0; index < position.getCount(); index++) {
        const [x, y, z] = [array[index * 3]!, array[index * 3 + 1]!, array[index * 3 + 2]!];
        const sceneX = m[0] * x + m[4] * y + m[8] * z + m[12];
        const sceneY = m[1] * x + m[5] * y + m[9] * z + m[13];
        const sceneZ = m[2] * x + m[6] * y + m[10] * z + m[14];
        positions.push(-sceneX * scale, sceneZ * scale, sceneY * scale);
      }
      // Triangle lists only (glTF mode 4, the converter's); other modes keep their vertices without edges.
      if (primitive.getMode() === 4) {
        const indices = primitive.getIndices()?.getArray();
        const total = indices ? indices.length : position.getCount();
        for (let index = 0; index < total; index++) {
          triangles.push(base + (indices ? indices[index]! : index));
        }
      }
    }
    for (const child of current.listChildren()) {
      visit(child);
    }
  };
  visit(node);
  return { positions: Float64Array.from(positions), triangles: Uint32Array.from(triangles) };
};

/** A placed part's metal in the board frame, looked up by its `pcb_component_id`. */
export type PartMetal = (pcbComponentId: string) => BoardMesh | undefined;

/**
 * Each placed part's metal in the board frame, read on first request: the primitives whose material is metallic
 * (leads, end caps, pins), or the whole model when it has none. Solder joints wet it.
 *
 * @param nodes - The converter's part nodes, by `cad_component_id`.
 * @param elements - The circuit JSON, whose `cad_component`s name each node's `pcb_component_id`.
 * @returns The lookup, by `pcb_component_id`.
 */
export const partMetal = (
  nodes: ReadonlyMap<string, GltfNode>,
  elements: ReadonlyArray<{ type: string }>,
): PartMetal => {
  const byPart = new Map<unknown, GltfNode | undefined>();
  for (const element of elements as Element[]) {
    const id = element['cad_component_id'];
    if (element.type === 'cad_component' && typeof id === 'string') {
      byPart.set(element['pcb_component_id'], nodes.get(id));
    }
  }
  const isMetal = (primitive: GltfPrimitive): boolean => (primitive.getMaterial()?.getMetallicFactor() ?? 0) >= 0.5;
  const meshes = new Map<string, BoardMesh | undefined>();
  return (pcbComponentId) => {
    if (!meshes.has(pcbComponentId)) {
      const node = byPart.get(pcbComponentId);
      const metal = node && boardMeshOfNode(node, 1, isMetal);
      meshes.set(pcbComponentId, node && metal?.positions.length === 0 ? boardMeshOfNode(node) : metal);
    }
    return meshes.get(pcbComponentId);
  };
};
