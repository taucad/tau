/**
 * Presentation board geometry.
 *
 * Builds the printed circuit board as a stack of real layers from circuit JSON, in place of
 * `circuit-json-to-gltf`'s single textured slab: an FR-4 core, a solder mask that conforms over the
 * copper (raised by the copper's thickness, bevelled at its edges and toned by the mask's translucency), exposed pad
 * finish, silkscreen and plated barrels, each with its own PBR material. Every layer is polygon geometry, so it stays
 * sharp at any zoom and no raster texture is needed. Polygons are built with Manifold's `CrossSection` booleans and
 * extruded to thin solids; the bevelled mask is a height field from the lazily loaded engine
 * (`engine/board-relief.ts`).
 *
 * Coordinates match the converter's scene: Y-up millimetres with scene X = -pcb.x and scene Z = pcb.y,
 * so the converter's component bodies sit on this board unchanged.
 */

import { Document } from '@gltf-transform/core';
import type { Extension, Material, Node } from '@gltf-transform/core';
import {
  laminateColor,
  laminateInOpening,
  maskOverCopper,
  maskOverHole,
  maskThicknessOverCopper,
  maskThicknessOverKnee,
  maskThicknessOverLaminate,
} from '#engine/mask-optics.js';
import { creaseCosine } from '#engine/shading.js';
import { alignmentOf, layoutStrokeText } from '#engine/stroke-font.js';
import {
  circleSegmentsFor,
  counterClockwise,
  presentationArcResolution,
  refineTracedArcs,
  ringPoints,
  roundedRectPoints,
  wireTaperOf,
  wireTaperPoints,
} from '#engine/arcs.js';
import type { CrossSection, ManifoldToplevel, Vec2 } from '@tscircuit/manifold-2d';
import { allExtensions } from '@taucad/geometry-core';
import { sha256String } from '@taucad/runtime/kernel';

import type { BoardColors, Rgb } from '#board-colors.js';
import { boardColorsOf } from '#board-colors.js';
import { compactGeometry } from '#compact-geometry.js';
import type { BoardHeights, BoardSurface, BoardTools } from '#engine/board-units.js';
import { UnitCache } from '#unit-cache.js';

// =============================================================================
// Style
// =============================================================================

/** Exposed-copper surface finish. @public */
export type BoardFinish = 'enig' | 'hasl' | 'bare';

/** Presentation options read from the board view options. @public */
export type BoardPresentationOptions = {
  /** Surface finish of exposed pads; ENIG (gold) by default. */
  finish?: BoardFinish;
};

/**
 * Each finish's base colour (sRGB) and roughness, metallic. ENIG is a flat, uniform, matte gold deposit over
 * micro-etched copper: gold's measured normal-incidence reflectance, linear (1, 0.766, 0.336) (Hoffman 2015, the same
 * gold the component materials give pins), so pads and pins are one gold. Its roughness keeps a pad from mirroring the
 * dark parts of the room around it. Bare copper is micro-etched too: between copper's reflectance, which reads pink,
 * and a brick orange.
 */
const finishColors: Record<BoardFinish, { color: Rgb; roughness: number }> = {
  enig: { color: [1, 0.889, 0.615], roughness: 0.45 },
  hasl: { color: [0.86, 0.87, 0.88], roughness: 0.3 },
  bare: { color: [0.93, 0.62, 0.47], roughness: 0.4 },
};

/** The laminate's colour ({@link laminateColor}), matte as a routed glass-epoxy edge is. */
const coreStyle: { color: Rgb; roughness: number } = {
  color: laminateColor,
  roughness: 0.85,
};

/**
 * The roughness of the laminate's moulded top and bottom faces, matte. Their colour is derived per opening width
 * ({@link laminateInOpening}); the routed edge keeps {@link coreStyle}.
 */
const laminateFaceRoughness = 0.7;

/** Converts sRGB (0–1) to linear, as glTF base colours are linear. */
const toLinear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const linear = (rgb: Rgb): [number, number, number, number] => [
  toLinear(rgb[0]),
  toLinear(rgb[1]),
  toLinear(rgb[2]),
  1,
];

// =============================================================================
// Layer stack (millimetres)
// =============================================================================

const copperThickness = 0.035;
/** The material every exposed pad wears, whichever {@link BoardFinish} it shows. */
const finishMaterialName = 'pcb-finish';
/** The materials plated with the finish: the pads', and the bores' (`engine/bore-wall.ts`), which clones it. */
const platedMaterials: ReadonlySet<string> = new Set([finishMaterialName, 'pcb-barrel']);

/** The exposed pad finish's thickness over the copper: ENIG's 3 to 6 µm of nickel under a gold flash. */
const finishThickness = 0.004;
/**
 * Height of a pad's surface above the core face: the copper and 4 µm of finish plated on it. A part stands on its pads,
 * so every part is seated at this height outward from its side of the board, and no part wall shares height with a
 * pad's finish wall or a mask opening's wall. @public
 */
export const padSurfaceHeight = copperThickness + finishThickness;
const maskThickness = maskThicknessOverLaminate;
const silkscreenThickness = 0.012;
const maskExpansion = 0.05;
const holeMaskExpansion = 0.1;
const barrelWall = 0.025;
/**
 * The sides of a pad's, via's, opening's or stroke end's circle of `radius`: the presentation resolution
 * ({@link presentationArcResolution}), fine enough that a macro view shows no facet.
 */
const segmentsFor = (radius: number): number => circleSegmentsFor(radius, presentationArcResolution);
/** Sides of a stroke end's circle up to the radius where {@link segmentsFor} starts giving more. */
const circleSegments = presentationArcResolution.minSegments;
/** Stroke width of a silkscreen pill or oval outline, which circuit JSON does not give: circuit-to-svg's 0.1 mm. */
const silkOutlineWidth = 0.1;
/**
 * Round ends of a text stroke. Text strokes are under 0.1 mm wide, where a 12-gon is within 2 µm of the circle, and
 * a refined glyph has many of them.
 */
const textCircleSegments = 12;

// =============================================================================
// Circuit JSON access
// =============================================================================

type Element = Record<string, unknown> & { type: string };
type Point = { x: number; y: number };
type Side = 'top' | 'bottom';

const numberOf = (element: Element, key: string, fallback = 0): number => {
  const value = element[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
};

const pointsOf = (value: unknown): Point[] =>
  Array.isArray(value)
    ? value.filter(
        (point): point is Point =>
          typeof point === 'object' &&
          point !== null &&
          typeof (point as Point).x === 'number' &&
          typeof (point as Point).y === 'number',
      )
    : [];

const layersOf = (element: Element): Side[] => {
  const { layers } = element;
  if (Array.isArray(layers)) {
    return (['top', 'bottom'] as const).filter((side) => layers.includes(side));
  }
  return element['layer'] === 'bottom' ? ['bottom'] : ['top'];
};

// =============================================================================
// 2D primitives
// =============================================================================

/** A stroke's width and the side count of its round ends. */
type StrokeEnds = { readonly width: number; readonly segments: number };

type Shapes = {
  readonly m: ManifoldToplevel;
  circle: (x: number, y: number, radius: number) => CrossSection;
  // oxlint-disable-next-line eslint/max-params -- a rectangle's centre, size, rotation and corner radius, as Manifold takes them.
  rect: (x: number, y: number, width: number, height: number, rotation?: number, radius?: number) => CrossSection;
  polygon: (points: Point[]) => CrossSection | undefined;
  /**
   * Append the outline of a round-capped stroke to `contours`, one capsule per segment, built in JavaScript: `stroke`
   * is its width, with ends of {@link segmentsFor} sides, or its width and side count.
   */
  strokeContours: (contours: Vec2[][], points: Point[], stroke: number | StrokeEnds) => void;
  /** One cross-section filling the union of `contours`, or `undefined` when there are none. */
  fill: (contours: Vec2[][]) => CrossSection | undefined;
  union: (parts: CrossSection[]) => CrossSection;
};

/**
 * Derive a value, then free the handles it was derived from, whether the derivation returns or throws.
 * @param derive - Builds the derived value.
 * @param inputs - Handles no longer needed.
 * @returns The derived value.
 */
const consume = <T>(derive: () => T, ...inputs: ReadonlyArray<{ delete: () => void } | undefined>): T => {
  try {
    return derive();
  } finally {
    for (const input of inputs) {
      input?.delete();
    }
  }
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

const createShapes = (m: ManifoldToplevel): Shapes => {
  const empty = (): CrossSection =>
    new m.CrossSection(
      [
        [
          [0, 0],
          [0, 0],
          [0, 0],
        ],
      ],
      'Positive',
    );
  const circle = (x: number, y: number, radius: number): CrossSection => {
    const base = m.CrossSection.circle(Math.max(radius, 1e-4), segmentsFor(radius));
    return consume(() => base.translate([x, y]), base);
  };
  // oxlint-disable-next-line eslint/max-params -- matches `Shapes.rect`.
  const rect = (x: number, y: number, width: number, height: number, rotation = 0, radius = 0): CrossSection => {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2));
    let core: CrossSection;
    if (r > 0) {
      const square = m.CrossSection.square([Math.max(width - 2 * r, 1e-4), Math.max(height - 2 * r, 1e-4)], true);
      core = consume(() => square.offset(r, 'Round', 2, segmentsFor(r)), square);
    } else {
      core = m.CrossSection.square([Math.max(width, 1e-4), Math.max(height, 1e-4)], true);
    }
    const rotated = consume(() => core.rotate(rotation), core);
    return consume(() => rotated.translate([x, y]), rotated);
  };
  // Wound counter-clockwise first, so the positive fill rule fills a clockwise ring (as tscircuit writes a pour's) too.
  const polygon = (points: Point[]): CrossSection | undefined =>
    points.length < 3
      ? undefined
      : new m.CrossSection([counterClockwise(points).map((point): Vec2 => [point.x, point.y])], 'Positive');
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
  const strokeContours = (contours: Vec2[][], points: Point[], stroke: number | StrokeEnds): void => {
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
  const union = (parts: CrossSection[]): CrossSection => (parts.length === 0 ? empty() : m.CrossSection.union(parts));
  return { m, circle, rect, polygon, strokeContours, fill, union };
};

// =============================================================================
// Board features to 2D regions
// =============================================================================

type SideRegions = {
  copper: CrossSection[];
  openings: CrossSection[];
  silkscreen: CrossSection[];
  /** Drills of tented vias, which the mask caps. */
  tents: CrossSection[];
};

type BoardRegions = {
  outline: CrossSection;
  thickness: number;
  /** Drilled holes, cut from the core. */
  drills: CrossSection[];
  /**
   * Finished holes, left open through every layer: a plated drill narrowed by its plating, an unplated drill whole.
   * The plating lines the drill rather than standing in it, so no barrel wall coincides with the core's drilled wall.
   */
  bores: CrossSection[];
  /** Plating rings, from a plated drill's bore out to the drill's wall. */
  barrels: CrossSection[];
  sides: Record<Side, SideRegions>;
};

const smtPadShape = (shapes: Shapes, pad: Element, grow: number): CrossSection | undefined => {
  const x = numberOf(pad, 'x');
  const y = numberOf(pad, 'y');
  const rotation = numberOf(pad, 'ccw_rotation');
  switch (pad['shape']) {
    case 'circle': {
      return shapes.circle(x, y, numberOf(pad, 'radius') + grow);
    }
    case 'pill':
    case 'rotated_pill': {
      const width = numberOf(pad, 'width') + 2 * grow;
      const height = numberOf(pad, 'height') + 2 * grow;
      return shapes.rect(x, y, width, height, rotation, Math.min(width, height) / 2);
    }
    case 'polygon': {
      const polygon = shapes.polygon(pointsOf(pad['points']));
      return polygon && grow > 0 ? consume(() => polygon.offset(grow, 'Round'), polygon) : polygon;
    }
    default: {
      const radius = numberOf(pad, 'corner_radius', numberOf(pad, 'rect_border_radius'));
      return shapes.rect(
        x,
        y,
        numberOf(pad, 'width') + 2 * grow,
        numberOf(pad, 'height') + 2 * grow,
        rotation,
        radius + grow,
      );
    }
  }
};

const platedHoleShapes = (
  shapes: Shapes,
  hole: Element,
  grow: number,
): { pad: CrossSection | undefined; drill: CrossSection | undefined } => {
  const x = numberOf(hole, 'x');
  const y = numberOf(hole, 'y');
  const rotation = numberOf(hole, 'ccw_rotation', numberOf(hole, 'rect_ccw_rotation'));
  const holeX = x + numberOf(hole, 'hole_offset_x');
  const holeY = y + numberOf(hole, 'hole_offset_y');
  const drillOf = (): CrossSection | undefined => {
    if (typeof hole['hole_diameter'] === 'number') {
      return shapes.circle(holeX, holeY, numberOf(hole, 'hole_diameter') / 2);
    }
    const width = numberOf(hole, 'hole_width');
    const height = numberOf(hole, 'hole_height');
    return width > 0 && height > 0
      ? shapes.rect(holeX, holeY, width, height, rotation, Math.min(width, height) / 2)
      : undefined;
  };
  switch (hole['shape']) {
    case 'circle': {
      return {
        pad: shapes.circle(x, y, numberOf(hole, 'outer_diameter') / 2 + grow),
        drill: drillOf(),
      };
    }
    case 'oval':
    case 'pill': {
      const width = numberOf(hole, 'outer_width') + 2 * grow;
      const height = numberOf(hole, 'outer_height') + 2 * grow;
      return {
        pad: shapes.rect(x, y, width, height, rotation, Math.min(width, height) / 2),
        drill: drillOf(),
      };
    }
    case 'hole_with_polygon_pad': {
      const outline = pointsOf(hole['pad_outline']).map((point) => ({
        x: x + point.x,
        y: y + point.y,
      }));
      const pad = shapes.polygon(outline);
      return {
        pad: pad && grow > 0 ? consume(() => pad.offset(grow, 'Round'), pad) : pad,
        drill: drillOf(),
      };
    }
    default: {
      const width = numberOf(hole, 'rect_pad_width', numberOf(hole, 'outer_diameter')) + 2 * grow;
      const height = numberOf(hole, 'rect_pad_height', numberOf(hole, 'outer_diameter')) + 2 * grow;
      return {
        pad: shapes.rect(x, y, width, height, rotation, numberOf(hole, 'rect_border_radius') + grow),
        drill: drillOf(),
      };
    }
  }
};

const npthShape = (shapes: Shapes, hole: Element, grow: number): CrossSection | undefined => {
  const x = numberOf(hole, 'x');
  const y = numberOf(hole, 'y');
  const shape = hole['hole_shape'];
  if (shape === 'circle' || shape === 'round' || typeof hole['hole_diameter'] === 'number') {
    return shapes.circle(x, y, numberOf(hole, 'hole_diameter', numberOf(hole, 'hole_width')) / 2 + grow);
  }
  const width = numberOf(hole, 'hole_width') + 2 * grow;
  const height = numberOf(hole, 'hole_height', width) + 2 * grow;
  const radius = shape === 'rect' || shape === 'square' ? 0 : Math.min(width, height) / 2;
  return width > 0 ? shapes.rect(x, y, width, height, numberOf(hole, 'ccw_rotation'), radius) : undefined;
};

/**
 * Silkscreen text as stroke segments in pcb coordinates (Y up): the font and layout tscircuit's Gerber exporter plots
 * ({@link layoutStrokeText}), so the 3D board's labels are the size and weight that would be printed.
 */
const textSegments = (element: Element): { segments: Array<[Point, Point]>; strokeWidth: number } => {
  const text = typeof element['text'] === 'string' ? element['text'] : '';
  const { segments, strokeWidth } = layoutStrokeText(text, numberOf(element, 'font_size', 1), alignmentOf(element));
  if (segments.length === 0) {
    return { segments: [], strokeWidth: 0 };
  }
  const anchor = (element['anchor_position'] ?? { x: 0, y: 0 }) as Point;
  // Mirrored as the Gerber exporter mirrors: `is_mirrored` when set, else bottom-side text.
  const mirrored = typeof element['is_mirrored'] === 'boolean' ? element['is_mirrored'] : element['layer'] === 'bottom';
  const mirror = mirrored ? -1 : 1;
  const angle = (numberOf(element, 'ccw_rotation') * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const place = ([px, py]: readonly [number, number]): Point => {
    const lx = px * mirror;
    return {
      x: anchor.x + lx * cos - py * sin,
      y: anchor.y + lx * sin + py * cos,
    };
  };
  return {
    segments: segments.map(([a, b]) => [place(a), place(b)]),
    strokeWidth,
  };
};

type BrepShape = {
  outer_ring?: { vertices?: unknown };
  inner_rings?: Array<{ vertices?: unknown }>;
};

/**
 * A B-rep ring's points, its bulged edges traced as arcs.
 * @param vertices - The ring's `vertices`, as circuit JSON holds them.
 * @returns The polygon's points; none when `vertices` is not a list.
 */
/**
 * A B-rep ring's points: each bulged edge traced as its arc, and each run of straight sides that traces an arc (a
 * pour's clearance around a round pad, written as a 32-gon) traced again at the presentation resolution, so a macro
 * view shows no facet ({@link refineTracedArcs}).
 */
const ringOf = (vertices: unknown): Point[] =>
  refineTracedArcs(ringPoints(Array.isArray(vertices) ? (vertices as unknown[]) : []), presentationArcResolution);

/**
 * A B-rep region (a copper pour or a silkscreen graphic): its outer ring less its inner rings, each bulged edge traced
 * as its arc ({@link ringPoints}).
 * @param shapes - The board's 2D primitives.
 * @param brep - The region's rings.
 * @returns The region, or `undefined` when the outer ring is degenerate.
 */
const brepShape = (shapes: Shapes, brep: BrepShape | undefined): CrossSection | undefined => {
  const outer = shapes.polygon(ringOf(brep?.outer_ring?.vertices));
  if (!outer) {
    return undefined;
  }
  const inner = (brep?.inner_rings ?? [])
    .map((ring) => shapes.polygon(ringOf(ring.vertices)))
    .filter((ring) => ring !== undefined);
  if (inner.length === 0) {
    return outer;
  }
  const holes = shapes.union(inner);
  return consume(() => outer.subtract(holes), outer, holes, ...inner);
};

/**
 * An ellipse as a counter-clockwise polygon, traced through points on it at the side count its larger radius takes.
 * @param center - Its centre.
 * @param shape - Its x and y radii and its counter-clockwise turn in degrees.
 * @returns The polygon's points; none when a radius is not positive.
 */
const ellipsePoints = (center: Point, [radiusX, radiusY, rotation]: readonly [number, number, number]): Point[] => {
  if (radiusX <= 0 || radiusY <= 0) {
    return [];
  }
  const segments = segmentsFor(Math.max(radiusX, radiusY));
  const turn = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return Array.from({ length: segments }, (_, index) => {
    const angle = (index * 2 * Math.PI) / segments;
    const [x, y] = [radiusX * Math.cos(angle), radiusY * Math.sin(angle)];
    return { x: center.x + x * cos - y * sin, y: center.y + x * sin + y * cos };
  });
};

/**
 * A board cutout: a circle, a rectangle with its corner radius, a polygon, or a routed slot of `slot_width` along its
 * route, whose strokes are appended to `slots`. A perforated path (`slot_length`, `space_between_slots`) is not cut.
 * @param shapes - The board's 2D primitives.
 * @param cutout - The `pcb_cutout`.
 * @param slots - Where a routed slot's strokes go.
 * @returns The cutout's region; `undefined` for a slot or an unreadable cutout.
 */
const cutoutShape = (shapes: Shapes, cutout: Element, slots: Vec2[][]): CrossSection | undefined => {
  const center = (cutout['center'] ?? { x: 0, y: 0 }) as Point;
  switch (cutout['shape']) {
    case 'circle': {
      const radius = numberOf(cutout, 'radius');
      return radius > 0 ? shapes.circle(center.x, center.y, radius) : undefined;
    }
    case 'rect': {
      const [width, height] = [numberOf(cutout, 'width'), numberOf(cutout, 'height')];
      return width > 0 && height > 0
        ? shapes.rect(
            center.x,
            center.y,
            width,
            height,
            numberOf(cutout, 'rotation'),
            numberOf(cutout, 'corner_radius'),
          )
        : undefined;
    }
    case 'polygon': {
      return shapes.polygon(pointsOf(cutout['points']));
    }
    case 'path': {
      if (cutout['slot_length'] === undefined && cutout['space_between_slots'] === undefined) {
        shapes.strokeContours(slots, pointsOf(cutout['route']), numberOf(cutout, 'slot_width'));
      }
      return undefined;
    }
    default: {
      return undefined;
    }
  }
};

/**
 * Whether the mask caps a via on one side. Vias are tented unless the via (`tented_on_top`, `tented_on_bottom`, or
 * the deprecated `is_tented`) or the board (`default_via_tented_on_top`, `default_via_tented_on_bottom`) says
 * `false`, matching KiCad's default and most fabricators' default output.
 * @param via - The `pcb_via`.
 * @param board - Its `pcb_board`.
 * @param side - The board side.
 * @returns `false` only when the via is to be exposed on that side.
 */
const isTented = (via: Element, board: Element, side: Side): boolean => {
  const flag = via[`tented_on_${side}`] ?? via['is_tented'] ?? board[`default_via_tented_on_${side}`];
  return flag !== false;
};

const collectRegions = (shapes: Shapes, elements: Element[], board: Element): BoardRegions => {
  const sides: Record<Side, SideRegions> = {
    top: { copper: [], openings: [], silkscreen: [], tents: [] },
    bottom: { copper: [], openings: [], silkscreen: [], tents: [] },
  };
  const drills: CrossSection[] = [];
  const bores: CrossSection[] = [];
  const barrels: CrossSection[] = [];
  // Plating lines a drill: the barrel fills the drill's outer `barrelWall` and leaves the bore open inside it.
  const plate = (drill: CrossSection): void => {
    drills.push(drill);
    const bore = drill.offset(-barrelWall, 'Round');
    // A drill too narrow for the wall stays open unplated rather than closing into a solid plug.
    if (bore.isEmpty()) {
      bore.delete();
      bores.push(drill);
      return;
    }
    bores.push(bore);
    barrels.push(drill.subtract(bore));
  };
  // Cutouts are cut from the outline once every element is read; a routed slot's strokes join them then.
  const cutouts: CrossSection[] = [];
  const slots: Vec2[][] = [];
  const push = (side: Side, key: keyof SideRegions, shape: CrossSection | undefined): void => {
    if (shape) {
      sides[side][key].push(shape);
    }
  };
  // Trace and silkscreen strokes are gathered as contours and filled once per side and layer.
  const strokes: Record<Side, Record<'copper' | 'silkscreen', Vec2[][]>> = {
    top: { copper: [], silkscreen: [] },
    bottom: { copper: [], silkscreen: [] },
  };

  // A failure part-way through frees every region collected so far; the caller owns them only on success.
  let outline: CrossSection;
  try {
    for (const element of elements) {
      switch (element.type) {
        case 'pcb_smtpad': {
          const [side = 'top'] = layersOf(element);
          const pad = smtPadShape(shapes, element, 0);
          push(side, 'copper', pad);
          if (element['is_covered_with_solder_mask'] !== true) {
            push(side, 'openings', smtPadShape(shapes, element, numberOf(element, 'soldermask_margin', maskExpansion)));
          }
          break;
        }
        case 'pcb_soldermask_opening': {
          const [side = 'top'] = layersOf(element);
          push(side, 'openings', smtPadShape(shapes, element, 0));
          break;
        }
        case 'pcb_plated_hole': {
          const { pad, drill } = platedHoleShapes(shapes, element, 0);
          const { pad: opening, drill: openingDrill } = platedHoleShapes(shapes, element, maskExpansion);
          openingDrill?.delete();
          const covered = element['is_covered_with_solder_mask'] === true;
          const holeSides = layersOf(element);
          for (const side of holeSides) {
            push(side, 'copper', pad);
            if (!covered) {
              push(side, 'openings', opening);
            }
          }
          // A hole on neither outer layer (inner layers only) draws no pad or opening.
          if (holeSides.length === 0) {
            pad?.delete();
          }
          if (covered || holeSides.length === 0) {
            opening?.delete();
          }
          if (drill) {
            plate(drill);
          }
          break;
        }
        case 'pcb_via': {
          const x = numberOf(element, 'x');
          const y = numberOf(element, 'y');
          const outerRadius = numberOf(element, 'outer_diameter', 0.6) / 2;
          const pad = shapes.circle(x, y, outerRadius);
          const drill = shapes.circle(x, y, numberOf(element, 'hole_diameter', 0.3) / 2);
          plate(drill);
          // A via has a pad on the outer layers it reaches (`layers`), as the Gerber exporter flashes it.
          const { layers } = element;
          const padSides = (['top', 'bottom'] as const).filter(
            (side) => !Array.isArray(layers) || layers.includes(side),
          );
          if (padSides.length === 0) {
            pad.delete();
          }
          for (const side of padSides) {
            push(side, 'copper', pad);
            if (isTented(element, board, side)) {
              push(side, 'tents', drill);
            } else {
              push(side, 'openings', shapes.circle(x, y, outerRadius + maskExpansion));
            }
          }
          break;
        }
        case 'pcb_hole': {
          const drill = npthShape(shapes, element, 0);
          if (drill) {
            drills.push(drill);
            bores.push(drill);
            push('top', 'openings', npthShape(shapes, element, holeMaskExpansion));
            push('bottom', 'openings', npthShape(shapes, element, holeMaskExpansion));
          }
          break;
        }
        case 'pcb_trace': {
          // Plotted as tscircuit's Gerber exporter plots a route: a wire point's segment to the next wire or via
          // point lies on the wire's layer at the wire's width, and a via's segment to the next wire on that wire's.
          // Only the outer layers are drawn: an inner layer's copper is inside the laminate, under no mask.
          const route = Array.isArray(element['route']) ? (element['route'] as Element[]) : [];
          for (let index = 1; index < route.length; index++) {
            const [a, b] = [route[index - 1]!, route[index]!];
            const [aType, bType] = [a['route_type'], b['route_type']];
            let wire: Element | undefined;
            if (aType === 'wire' && (bType === 'wire' || bType === 'via')) {
              wire = a;
            } else if (aType === 'via' && bType === 'wire') {
              wire = b;
            }
            const layer = wire?.['layer'];
            const [from, to] = [
              { x: numberOf(a, 'x'), y: numberOf(a, 'y') },
              { x: numberOf(b, 'x'), y: numberOf(b, 'y') },
            ];
            if (wire && (layer === 'top' || layer === 'bottom') && (from.x !== to.x || from.y !== to.y)) {
              const taper = wire === a ? wireTaperOf(wire) : undefined;
              if (taper) {
                const outline = wireTaperPoints(taper, from, to, presentationArcResolution);
                strokes[layer].copper.push(outline.map(({ x, y }): Vec2 => [x, y]));
              } else {
                shapes.strokeContours(strokes[layer].copper, [from, to], numberOf(wire, 'width', 0.15));
              }
            }
          }
          break;
        }
        case 'pcb_copper_pour': {
          const [side = 'top'] = layersOf(element);
          switch (element['shape']) {
            case 'brep': {
              push(side, 'copper', brepShape(shapes, element['brep_shape'] as BrepShape | undefined));
              break;
            }
            case 'polygon': {
              push(
                side,
                'copper',
                shapes.polygon(refineTracedArcs(pointsOf(element['points']), presentationArcResolution)),
              );
              break;
            }
            case 'rect': {
              const center = (element['center'] ?? { x: 0, y: 0 }) as Point;
              push(
                side,
                'copper',
                shapes.rect(
                  center.x,
                  center.y,
                  numberOf(element, 'width'),
                  numberOf(element, 'height'),
                  numberOf(element, 'rotation'),
                ),
              );
              break;
            }
            default: {
              break;
            }
          }
          break;
        }
        case 'pcb_silkscreen_path': {
          const [side = 'top'] = layersOf(element);
          shapes.strokeContours(
            strokes[side].silkscreen,
            pointsOf(element['route']),
            numberOf(element, 'stroke_width', 0.1),
          );
          break;
        }
        case 'pcb_silkscreen_line': {
          const [side = 'top'] = layersOf(element);
          const points = [
            { x: numberOf(element, 'x1'), y: numberOf(element, 'y1') },
            { x: numberOf(element, 'x2'), y: numberOf(element, 'y2') },
          ];
          shapes.strokeContours(strokes[side].silkscreen, points, numberOf(element, 'stroke_width', 0.1));
          break;
        }
        case 'pcb_silkscreen_rect': {
          const [side = 'top'] = layersOf(element);
          const center = (element['center'] ?? { x: 0, y: 0 }) as Point;
          const width = numberOf(element, 'width');
          const height = numberOf(element, 'height');
          const strokeWidth = numberOf(element, 'stroke_width', 0.1);
          const outer = shapes.rect(center.x, center.y, width + strokeWidth, height + strokeWidth);
          if (element['is_filled'] === true) {
            push(side, 'silkscreen', outer);
          } else {
            const inner = shapes.rect(
              center.x,
              center.y,
              Math.max(width - strokeWidth, 0),
              Math.max(height - strokeWidth, 0),
            );
            push(
              side,
              'silkscreen',
              consume(() => outer.subtract(inner), outer, inner),
            );
          }
          break;
        }
        case 'pcb_silkscreen_circle': {
          const [side = 'top'] = layersOf(element);
          const center = (element['center'] ?? { x: 0, y: 0 }) as Point;
          const radius = numberOf(element, 'radius');
          const strokeWidth = numberOf(element, 'stroke_width', 0.1);
          const outer = shapes.circle(center.x, center.y, radius + strokeWidth / 2);
          if (element['is_filled'] === true) {
            push(side, 'silkscreen', outer);
            break;
          }
          const inner = shapes.circle(center.x, center.y, Math.max(radius - strokeWidth / 2, 0));
          push(
            side,
            'silkscreen',
            consume(() => outer.subtract(inner), outer, inner),
          );
          break;
        }
        case 'pcb_silkscreen_pill':
        case 'pcb_silkscreen_oval': {
          // An outline at circuit-to-svg's stroke: a pill's rounded rectangle, an oval's ellipse.
          const [side = 'top'] = layersOf(element);
          const center = (element['center'] ?? { x: 0, y: 0 }) as Point;
          const outline =
            element.type === 'pcb_silkscreen_pill'
              ? roundedRectPoints(
                  {
                    center,
                    width: numberOf(element, 'width'),
                    height: numberOf(element, 'height'),
                    rotation: numberOf(element, 'ccw_rotation'),
                    radius: Math.min(numberOf(element, 'width'), numberOf(element, 'height')) / 2,
                  },
                  presentationArcResolution,
                )
              : ellipsePoints(center, [
                  numberOf(element, 'radius_x'),
                  numberOf(element, 'radius_y'),
                  numberOf(element, 'ccw_rotation'),
                ]);
          if (outline.length > 0) {
            shapes.strokeContours(strokes[side].silkscreen, [...outline, outline[0]!], silkOutlineWidth);
          }
          break;
        }
        case 'pcb_silkscreen_graphic': {
          if (element['shape'] === 'brep') {
            const [side = 'top'] = layersOf(element);
            push(side, 'silkscreen', brepShape(shapes, element['brep_shape'] as BrepShape | undefined));
          }
          break;
        }
        case 'pcb_cutout': {
          const cutout = cutoutShape(shapes, element, slots);
          if (cutout) {
            cutouts.push(cutout);
          }
          break;
        }
        case 'pcb_silkscreen_text': {
          const [side = 'top'] = layersOf(element);
          const { segments, strokeWidth } = textSegments(element);
          for (const [a, b] of segments) {
            shapes.strokeContours(strokes[side].silkscreen, [a, b], {
              width: strokeWidth,
              segments: textCircleSegments,
            });
          }
          break;
        }
        default: {
          break;
        }
      }
    }

    for (const side of ['top', 'bottom'] as const) {
      push(side, 'copper', shapes.fill(strokes[side].copper));
      push(side, 'silkscreen', shapes.fill(strokes[side].silkscreen));
    }

    const center = (board['center'] ?? { x: 0, y: 0 }) as Point;
    const outlinePoints = pointsOf(board['outline']);
    const edge =
      shapes.polygon(outlinePoints) ??
      shapes.rect(
        center.x,
        center.y,
        numberOf(board, 'width', 10),
        numberOf(board, 'height', 10),
        0,
        numberOf(board, 'border_radius'),
      );
    const slotted = shapes.fill(slots);
    if (slotted) {
      cutouts.push(slotted);
    }
    if (cutouts.length === 0) {
      outline = edge;
    } else {
      const cut = shapes.union(cutouts);
      outline = consume(() => edge.subtract(cut), edge, cut);
    }
  } catch (error) {
    const collected = [
      ...drills,
      ...bores,
      ...barrels,
      ...Object.values(sides).flatMap((side) => Object.values(side).flat()),
      ...cutouts,
    ];
    for (const section of new Set(collected)) {
      section.delete();
    }
    throw error;
  }

  for (const cutout of cutouts) {
    cutout.delete();
  }
  return {
    outline,
    thickness: numberOf(board, 'thickness', 1.6),
    drills,
    bores,
    barrels,
    sides,
  };
};

/** The colour of each layer the board's own colours reach. */
const boardLayerColors = (board: Element) => {
  const colors = boardColorsOf(board);
  return {
    ...colors,
    maskOverCopperColor: maskOverCopper(colors.maskColor),
    bottomMaskOverCopperColor: maskOverCopper(colors.bottomMaskColor),
    maskOverHoleColor: maskOverHole(colors.maskColor),
    bottomMaskOverHoleColor: maskOverHole(colors.bottomMaskColor),
  };
};

// =============================================================================
// Meshing
// =============================================================================

type LayerMaterials = {
  core: Material;
  finish: Material;
  mask: Record<Side, Material>;
  maskOverCopper: Record<Side, Material>;
  maskOverHole: Record<Side, Material>;
  silkscreen: Record<Side, Material>;
};

/**
 * The finish of a liquid photoimageable solder mask: the perceptual roughness of its one optical interface, air to
 * resin. Fabricators sell mask colours glossy by default and matte as an option; a glossy mask (about 70 to 82 gloss
 * units at 60°) shows a light source's mirror image, a satin one (Taiyo describes PSR-4000 green so) blurs it with a
 * matting agent, and a matte one spreads it out. The roughness for each is an estimate. Every mask is satin: its
 * highlight is broad enough to read a trace's relief under an opaque black or white mask without the mirror glare of a
 * glossy coat.
 */
const maskFinishRoughness = { glossy: 0.25, satin: 0.45, matte: 0.8 } as const;
/** The finish every mask has. */
const maskFinish: keyof typeof maskFinishRoughness = 'satin';

/**
 * A liquid photoimageable solder mask. Cured LPI has one optical interface, air to resin, and a pigmented body under
 * it that only scatters. The clear coat is that interface: index 1.5 (F0 0.04, as the glTF coat is defined), at full
 * strength, with the roughness of the mask's finish ({@link maskFinish}). The base under it is the body: diffuse, with
 * its own specular lobe switched off, since there is no second interface inside the resin to reflect from.
 */
const maskRoughness = 0.6;
const maskSpecular = 0;
const maskCoat = { factor: 1, roughness: maskFinishRoughness[maskFinish] } as const;

const createMaterials = (
  document: Document,
  colors: ReturnType<typeof boardLayerColors>,
  options: BoardPresentationOptions,
): LayerMaterials => {
  const specularExtension = allExtensions.find((extension) => extension.EXTENSION_NAME === 'KHR_materials_specular') as
    | (new (document: Document) => Extension)
    | undefined;
  const specular = specularExtension ? document.createExtension(specularExtension) : undefined;
  // oxlint-disable-next-line eslint/max-params -- a material's PBR factors, read as one row per layer below.
  const make = (name: string, rgb: Rgb, roughness: number, metallic = 0, specularFactor?: number): Material => {
    const material = document
      .createMaterial(name)
      .setBaseColorFactor(linear(rgb))
      .setRoughnessFactor(roughness)
      .setMetallicFactor(metallic);
    if (specularFactor !== undefined && specular) {
      const property = (
        specular as unknown as {
          createSpecular: () => { setSpecularFactor: (v: number) => unknown };
        }
      ).createSpecular();
      property.setSpecularFactor(specularFactor);
      material.setExtension('KHR_materials_specular', property as unknown as Parameters<Material['setExtension']>[1]);
    }
    return material;
  };
  const clearcoatExtension = allExtensions.find(
    (extension) => extension.EXTENSION_NAME === 'KHR_materials_clearcoat',
  ) as (new (document: Document) => Extension) | undefined;
  const clearcoat = clearcoatExtension ? document.createExtension(clearcoatExtension) : undefined;
  // A solder mask: the diffuse body under the coat that is its surface.
  const makeMask = (name: string, rgb: Rgb): Material => {
    const material = make(name, rgb, maskRoughness, 0, maskSpecular);
    if (clearcoat) {
      const property = (
        clearcoat as unknown as {
          createClearcoat: () => {
            setClearcoatFactor: (v: number) => unknown;
            setClearcoatRoughnessFactor: (v: number) => unknown;
          };
        }
      ).createClearcoat();
      property.setClearcoatFactor(maskCoat.factor);
      property.setClearcoatRoughnessFactor(maskCoat.roughness);
      material.setExtension('KHR_materials_clearcoat', property as unknown as Parameters<Material['setExtension']>[1]);
    }
    return material;
  };
  const finish = finishColors[options.finish ?? 'enig'];
  return {
    core: make('pcb-core', coreStyle.color, coreStyle.roughness),
    finish: make(finishMaterialName, finish.color, finish.roughness, 1),
    mask: {
      top: makeMask('pcb-mask-top', colors.maskColor),
      bottom: makeMask('pcb-mask-bottom', colors.bottomMaskColor),
    },
    maskOverCopper: {
      top: makeMask('pcb-mask-copper-top', colors.maskOverCopperColor),
      bottom: makeMask('pcb-mask-copper-bottom', colors.bottomMaskOverCopperColor),
    },
    maskOverHole: {
      top: makeMask('pcb-mask-hole-top', colors.maskOverHoleColor),
      bottom: makeMask('pcb-mask-hole-bottom', colors.bottomMaskOverHoleColor),
    },
    silkscreen: {
      top: make('pcb-silkscreen-top', colors.silkColor, 0.65),
      bottom: make('pcb-silkscreen-bottom', colors.bottomSilkColor, 0.65),
    },
  };
};

/**
 * What a pad finish makes of a board's material. The finish is material only: no geometry depends on it.
 *
 * @param materialName - The name of a material {@link buildPresentationBoard} made.
 * @param finish - The finish; ENIG when omitted, as when building.
 * @returns The material's colour and roughness, or `undefined` for a material that is not plated copper.
 * @public
 */
export const boardFinishStyle = (
  materialName: unknown,
  finish: BoardFinish = 'enig',
): { readonly baseColorFactor: [number, number, number, number]; readonly roughnessFactor: number } | undefined => {
  const { color, roughness } = finishColors[finish];
  return typeof materialName === 'string' && platedMaterials.has(materialName)
    ? { baseColorFactor: linear(color), roughnessFactor: roughness }
    : undefined;
};

/**
 * Extrude the laminate and append it to `node`'s mesh, each part flat-shaded in the material given for it, divided by
 * triangle normal: its walls, its top face and its bottom face. A part given none is left out.
 */
const addLaminate: BoardTools['addLaminate'] = ({ document, node }, area, { half, walls, top, bottom }) => {
  if (area.isEmpty() || half <= 0) {
    return;
  }
  const extruded = area.extrude(2 * half);
  const solid = consume(() => extruded.translate([0, 0, -half]), extruded);
  const mesh = solid.getMesh();
  solid.delete();
  const { numProp, vertProperties, triVerts } = mesh;
  const triangleCount = triVerts.length / 3;
  if (triangleCount === 0) {
    return;
  }
  const positions = new Float32Array(triangleCount * 9);
  // Each triangle's area-weighted normal, in the converter's scene frame, and that normal at unit length.
  const areas = new Float64Array(triangleCount * 3);
  const units = new Float64Array(triangleCount * 3);
  // The triangles at each vertex: those of vertex v are `touching[starts[v]]` up to `touching[starts[v + 1]]`.
  const starts = new Int32Array(vertProperties.length / numProp + 1);
  const xyz = new Float64Array(9);
  for (let tri = 0; tri < triangleCount; tri++) {
    for (let corner = 0; corner < 3; corner++) {
      const vertex = triVerts[tri * 3 + corner]!;
      // PCB (x, y, z) to the converter's scene (-x, z, y): a proper rotation, so winding holds.
      xyz[corner * 3] = -vertProperties[vertex * numProp]!;
      xyz[corner * 3 + 1] = vertProperties[vertex * numProp + 2]!;
      xyz[corner * 3 + 2] = vertProperties[vertex * numProp + 1]!;
      starts[vertex + 1]! += 1;
    }
    positions.set(xyz, tri * 9);
    const [ux, uy, uz] = [xyz[3]! - xyz[0]!, xyz[4]! - xyz[1]!, xyz[5]! - xyz[2]!];
    const [vx, vy, vz] = [xyz[6]! - xyz[0]!, xyz[7]! - xyz[1]!, xyz[8]! - xyz[2]!];
    const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(x, y, z) || 1;
    areas[tri * 3] = x;
    areas[tri * 3 + 1] = y;
    areas[tri * 3 + 2] = z;
    units[tri * 3] = x / length;
    units[tri * 3 + 1] = y / length;
    units[tri * 3 + 2] = z / length;
  }
  for (let vertex = 1; vertex < starts.length; vertex++) {
    starts[vertex]! += starts[vertex - 1]!;
  }
  const touching = new Int32Array(triangleCount * 3);
  const filled = starts.slice(0, -1);
  for (const [corner, vertex] of triVerts.entries()) {
    touching[filled[vertex]!] = Math.floor(corner / 3);
    filled[vertex]! += 1;
  }
  // A corner's normal is the mean of the faces at its vertex within the crease angle of its own face, so a round
  // outline's walls shade smoothly while the wall-to-top edge and sharp corners stay crisp.
  const normals = new Float32Array(triangleCount * 9);
  for (let corner = 0; corner < triangleCount * 3; corner++) {
    const own = Math.floor(corner / 3) * 3;
    const vertex = triVerts[corner]!;
    let [x, y, z] = [0, 0, 0];
    for (let at = starts[vertex]!; at < starts[vertex + 1]!; at++) {
      const other = touching[at]! * 3;
      const cosine =
        units[other]! * units[own]! + units[other + 1]! * units[own + 1]! + units[other + 2]! * units[own + 2]!;
      if (cosine >= creaseCosine) {
        x += areas[other]!;
        y += areas[other + 1]!;
        z += areas[other + 2]!;
      }
    }
    const length = Math.hypot(x, y, z);
    normals[corner * 3] = length > 0 ? x / length : units[own]!;
    normals[corner * 3 + 1] = length > 0 ? y / length : units[own + 1]!;
    normals[corner * 3 + 2] = length > 0 ? z / length : units[own + 2]!;
  }
  const buffer = document.getRoot().listBuffers()[0] ?? document.createBuffer();
  let target = node.getMesh();
  if (!target) {
    target = document.createMesh('pcb');
    node.setMesh(target);
  }
  // The top face looks along the board's normal (scene Y), the bottom face against it and a wall across it.
  const partOf = (tri: number): Material | undefined => {
    const up = units[tri * 3 + 1]!;
    if (Math.abs(up) <= 0.5) {
      return walls;
    }
    return up > 0 ? top : bottom;
  };
  for (const material of new Set([walls, top, bottom])) {
    if (!material) {
      continue;
    }
    const kept = Array.from({ length: triangleCount }, (_, tri) => tri).filter((tri) => partOf(tri) === material);
    if (kept.length === 0) {
      continue;
    }
    const pick = (source: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> => {
      const out = new Float32Array(kept.length * 9);
      for (const [index, tri] of kept.entries()) {
        out.set(source.subarray(tri * 9, tri * 9 + 9), index * 9);
      }
      return out;
    };
    const primitive = document
      .createPrimitive()
      .setMaterial(material)
      .setAttribute('POSITION', document.createAccessor().setType('VEC3').setArray(pick(positions)).setBuffer(buffer))
      .setAttribute('NORMAL', document.createAccessor().setType('VEC3').setArray(pick(normals)).setBuffer(buffer));
    target.addPrimitive(primitive);
  }
};

const boardHeights: BoardHeights = {
  finish: padSurfaceHeight,
  foot: maskThickness,
  knee: copperThickness + maskThicknessOverKnee,
  top: copperThickness + maskThicknessOverCopper,
  silkscreen: silkscreenThickness,
  wall: barrelWall,
  mouths: {
    finish: padSurfaceHeight,
    maskOverCopper: copperThickness + maskThicknessOverCopper,
    maskOverLaminate: maskThickness,
  },
};

/** Where a board's pieces are held between builds, and the signal that stops one. @public */
export type BoardBuilding = {
  /** Holds each piece under what it is built from; pieces are shared within one build only when omitted. */
  readonly units?: UnitCache;
  readonly signal?: AbortSignal;
};

/**
 * Builds the geometry of one board, without its materials.
 *
 * @param circuitJson - The settled circuit JSON.
 * @param board - The `pcb_board` to build.
 * @param building - Where the pieces are held, and the signal that stops the work.
 * @returns The board's surfaces, in the converter's scene frame (Y-up millimetres).
 * @public
 */
export const boardSurfacesOf = async (
  circuitJson: ReadonlyArray<{ type: string }>,
  board: { type: string },
  { units = new UnitCache('', Number.POSITIVE_INFINITY), signal }: BoardBuilding = {},
): Promise<BoardSurface[]> => {
  const elements = circuitJson as Element[];
  const { getManifoldModule } = await import('@tscircuit/manifold-2d');
  const manifold = await getManifoldModule();
  const { boardSurfaces } = await import('#engine/board-units.js');
  const { narrowestTrace } = await import('#engine/board-relief.js');
  const regions = collectRegions(createShapes(manifold), elements, board as Element);
  try {
    return await boardSurfaces(
      {
        manifold,
        createDocument: () => new Document(),
        compact: compactGeometry,
        addLaminate,
        unit: async (kind, inputs, build) => units.unit(kind, inputs, build),
        digest: sha256String,
        signal,
      },
      {
        regions,
        half: regions.thickness / 2,
        narrowest: { top: narrowestTrace(elements, 'top'), bottom: narrowestTrace(elements, 'bottom') },
        heights: boardHeights,
      },
    );
  } finally {
    const { outline, drills, bores, barrels, sides } = regions;
    const collected = [
      outline,
      ...drills,
      ...bores,
      ...barrels,
      ...Object.values(sides).flatMap((side) => Object.values(side).flat()),
    ];
    for (const section of new Set(collected)) {
      section.delete();
    }
  }
};

type SurfaceIdentity = Pick<BoardSurface, 'surface' | 'side' | 'opening'>;

/**
 * The laminate's colour on one side of a board, as linear reflectance, where it shows through an opening. A face with
 * no bare laminate at all is hidden everywhere, and takes the colour of a pad's usual clearance.
 */
const laminateFaceColor = (colors: BoardColors, side: Side | undefined, opening: SurfaceIdentity['opening']): Rgb =>
  laminateInOpening(side === 'bottom' ? colors.bottomMaskColor : colors.maskColor, opening?.width ?? maskExpansion);

/**
 * The surfaces a file of a board has. Where both faces of the laminate show through pad and hole clearances only, the
 * geometry holds them joined as well as apart, and which of the two is drawn is a matter of colour: joined, as one
 * primitive, where the masks of both sides make them one colour.
 *
 * @param surfaces - The board's surfaces.
 * @param board - The `pcb_board`, which says its colours.
 * @returns The surfaces to draw, in order.
 * @public
 */
export const drawnSurfaces = <Surface extends SurfaceIdentity>(
  surfaces: readonly Surface[],
  board: { type: string },
): Surface[] => {
  const joined = surfaces.find(({ surface, side }) => surface === 'laminateFace' && side === undefined);
  if (!joined) {
    return [...surfaces];
  }
  const colors = boardColorsOf(board);
  const bottom = laminateFaceColor(colors, 'bottom', joined.opening);
  const isOneColor = laminateFaceColor(colors, 'top', joined.opening).every((value, index) => value === bottom[index]);
  return surfaces.filter(({ surface, side }) => surface !== 'laminateFace' || (side === undefined) === isOneColor);
};

/** What a surface of the board is, for a reader of the file. @public */
export type BoardSurfaceStyle = {
  readonly material: Material;
  /**
   * Its electrical role and, when it has one, its side, so a reader tells the surfaces apart without reading material
   * names (electronics viewer charter, GLB carrier).
   */
  readonly extras: Readonly<Record<string, string>>;
};

/**
 * Makes a board's materials.
 *
 * @param document - The glTF document they join.
 * @param board - The `pcb_board`, which says its colours.
 * @param options - The pad finish.
 * @returns The style of each surface.
 * @public
 */
export const boardStyles = async (
  document: Document,
  board: { type: string },
  options: BoardPresentationOptions = {},
): Promise<(surface: SurfaceIdentity) => BoardSurfaceStyle> => {
  const { barrelMaterial } = await import('#engine/bore-wall.js');
  const colors = boardLayerColors(board as Element);
  const materials = createMaterials(document, colors, options);
  let plating: Material | undefined;
  return ({ surface, side, opening }) => {
    const extras = (role: 'core' | 'barrel' | 'finish' | 'mask' | 'silkscreen'): Record<string, string> => ({
      tauElectricalRole: role,
      ...(side === undefined ? {} : { tauElectricalSide: side }),
    });
    switch (surface) {
      case 'core': {
        return { material: materials.core, extras: extras('core') };
      }
      case 'laminateFace': {
        const name = ['pcb-laminate-face', side, openingName(opening)].filter(Boolean).join('-');
        const material = document
          .createMaterial(name)
          .setBaseColorFactor([...laminateFaceColor(colors, side, opening), 1])
          .setRoughnessFactor(laminateFaceRoughness)
          .setMetallicFactor(0);
        // The laminate is one body, whichever side of it shows.
        return { material, extras: { tauElectricalRole: 'core' } };
      }
      case 'barrel': {
        plating ??= barrelMaterial(document, materials.finish);
        return { material: plating, extras: extras('barrel') };
      }
      case 'finish': {
        return { material: materials.finish, extras: extras('finish') };
      }
      case 'silkscreen': {
        return { material: materials.silkscreen[side ?? 'top'], extras: extras('silkscreen') };
      }
      // The mask's underside is mask too.
      case 'underside':
      case 'mask': {
        return { material: materials.mask[side ?? 'top'], extras: extras('mask') };
      }
      default: {
        return { material: materials[surface][side ?? 'top'], extras: extras('mask') };
      }
    }
  };
};

/** What tells the wider openings of a side apart in a name; nothing for its clearances. */
const openingName = (opening: SurfaceIdentity['opening']): string | undefined =>
  opening && opening.order > 0 ? `open-${String(opening.order)}` : undefined;

/** What each surface's accessors are called, after its side. */
const surfaceNames: Readonly<Record<BoardSurface['surface'], string>> = {
  core: 'core',
  laminateFace: 'laminate-face',
  barrel: 'barrels',
  finish: 'finish',
  maskOverCopper: 'mask-copper',
  mask: 'mask',
  maskOverHole: 'mask-tent',
  underside: 'mask-underside',
  silkscreen: 'silkscreen',
};

/**
 * Build the layered board for every `pcb_board` in `circuitJson` and return its node, in the
 * converter's scene frame (Y-up millimetres). Returns `undefined` when the circuit has no board.
 *
 * @param document - The glTF document to add the board to.
 * @param circuitJson - The settled circuit JSON.
 * @param options - The pad finish, and where the board's pieces are held.
 * @returns The board node, or `undefined` without a board.
 * @public
 */
export const buildPresentationBoard = async (
  document: Document,
  circuitJson: ReadonlyArray<{ type: string }>,
  options: BoardPresentationOptions & BoardBuilding = {},
): Promise<Node | undefined> => {
  const boards = circuitJson.filter((element) => element.type === 'pcb_board');
  if (boards.length === 0) {
    return undefined;
  }
  const mesh = document.createMesh('pcb');
  const buffer = document.getRoot().listBuffers()[0] ?? document.createBuffer();
  // oxlint-disable-next-line eslint/max-params -- one row per accessor below.
  const accessor = (
    name: string,
    type: 'SCALAR' | 'VEC2' | 'VEC3',
    array: BoardSurface['indices'] | Float32Array<ArrayBuffer>,
  ) => document.createAccessor(name).setType(type).setArray(array).setBuffer(buffer);
  for (const board of boards) {
    // oxlint-disable-next-line no-await-in-loop -- The boards share one engine on one thread.
    const surfaces = await boardSurfacesOf(circuitJson, board, options);
    // oxlint-disable-next-line no-await-in-loop -- As above.
    const styleOf = await boardStyles(document, board, options);
    for (const surface of drawnSurfaces(surfaces, board)) {
      const { positions, normals, coordinates, indices, side, opening } = surface;
      const { material, extras } = styleOf(surface);
      const name = [side, surfaceNames[surface.surface], openingName(opening)].filter(Boolean).join('-');
      const primitive = document
        .createPrimitive()
        .setMaterial(material)
        .setExtras(extras)
        .setAttribute('POSITION', accessor(`${name}-position`, 'VEC3', positions))
        .setAttribute('NORMAL', accessor(`${name}-normal`, 'VEC3', normals))
        .setIndices(accessor(`${name}-index`, 'SCALAR', indices));
      if (coordinates) {
        primitive.setAttribute('TEXCOORD_0', accessor(`${name}-texcoord`, 'VEC2', coordinates));
      }
      mesh.addPrimitive(primitive);
    }
  }
  return document.createNode('pcb').setMesh(mesh);
};
