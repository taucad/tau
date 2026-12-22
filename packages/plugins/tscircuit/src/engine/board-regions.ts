/**
 * A board's circuit JSON as regions of its plane, and where on the plane each element shapes the board.
 *
 * Regions are polygons made with Manifold's `CrossSection` booleans, each layer of each side by itself.
 */

import type { CrossSection, ManifoldToplevel, Vec2 } from '@tscircuit/manifold-2d';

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
import { maskExpansion } from '#engine/mask-optics.js';
import type { Box } from '#engine/planar-index.js';
import { alignmentOf, layoutStrokeText } from '#engine/stroke-font.js';

/** As {@link maskExpansion} past an unplated hole. */
const holeMaskExpansion = 0.1;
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

export type Element = Record<string, unknown> & { type: string };
type Point = { x: number; y: number };

/**
 * The elements a board is drawn from, besides its cutouts. {@link collectRegions} draws each and {@link marksOf} says
 * where it lies; both handle every type of this list, or do not compile. One without its place would be drawn nowhere.
 */
export const drawnTypes = [
  'pcb_smtpad',
  'pcb_soldermask_opening',
  'pcb_plated_hole',
  'pcb_via',
  'pcb_hole',
  'pcb_trace',
  'pcb_copper_pour',
  'pcb_silkscreen_path',
  'pcb_silkscreen_line',
  'pcb_silkscreen_rect',
  'pcb_silkscreen_circle',
  'pcb_silkscreen_pill',
  'pcb_silkscreen_oval',
  'pcb_silkscreen_graphic',
  'pcb_silkscreen_text',
] as const;
type DrawnElement = Element & { type: (typeof drawnTypes)[number] };
type InkType = Extract<DrawnElement['type'], `pcb_silkscreen_${string}`>;

const isDrawn = (element: Element): element is DrawnElement => (drawnTypes as readonly string[]).includes(element.type);

export type Side = 'top' | 'bottom';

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

export type Shapes = {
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

/** The 2D primitives regions are made of. */
export const createShapes = (m: ManifoldToplevel): Shapes => {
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

export type BoardRegions = {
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

/**
 * The wire a route's segment between two points is drawn as, as tscircuit's Gerber exporter plots a route: to the next
 * wire or via point on the wire's own layer and width, and from a via on the next wire's.
 */
const wireBetween = (a: Element, b: Element): Element | undefined => {
  const [from, to] = [a['route_type'], b['route_type']];
  if (from === 'wire') {
    return to === 'wire' || to === 'via' ? a : undefined;
  }
  return from === 'via' && to === 'wire' ? b : undefined;
};

/**
 * The regions some elements cover on a board.
 *
 * @param shapes - The board's 2D primitives.
 * @param elements - The elements, in circuit order.
 * @param board - The `pcb_board`.
 * @param barrelWall - The thickness of a drill's plating, millimetres.
 * @returns The regions, which the caller frees.
 */
// oxlint-disable-next-line eslint/max-params -- the elements and the board, and what they are drawn with.
export const collectRegions = (
  shapes: Shapes,
  elements: readonly Element[],
  board: Element,
  barrelWall: number,
): BoardRegions => {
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
  try {
    for (const element of elements.filter((element) => isDrawn(element))) {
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
          // Only the outer layers are drawn: an inner layer's copper is inside the laminate, under no mask.
          const route = Array.isArray(element['route']) ? (element['route'] as Element[]) : [];
          for (let index = 1; index < route.length; index++) {
            const [a, b] = [route[index - 1]!, route[index]!];
            const wire = wireBetween(a, b);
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
          element.type satisfies never;
        }
      }
    }

    for (const side of ['top', 'bottom'] as const) {
      push(side, 'copper', shapes.fill(strokes[side].copper));
      push(side, 'silkscreen', shapes.fill(strokes[side].silkscreen));
    }
  } catch (error) {
    const collected = [
      ...drills,
      ...bores,
      ...barrels,
      ...Object.values(sides).flatMap((side) => Object.values(side).flat()),
    ];
    for (const section of new Set(collected)) {
      section.delete();
    }
    throw error;
  }

  return { drills, bores, barrels, sides };
};

/**
 * The laminate's outline: the board's shape less what is cut out of it.
 *
 * @param shapes - The board's 2D primitives.
 * @param board - The `pcb_board`.
 * @param cutouts - Its `pcb_cutout` elements.
 * @returns The region, which the caller frees.
 */
export const outlineRegion = (shapes: Shapes, board: Element, cutouts: readonly Element[]): CrossSection => {
  const center = (board['center'] ?? { x: 0, y: 0 }) as Point;
  const cuts: CrossSection[] = [];
  // Routed slots, whose strokes are cut in one.
  const slots: Vec2[][] = [];
  let edge: CrossSection | undefined;
  try {
    for (const element of cutouts) {
      const cut = cutoutShape(shapes, element, slots);
      if (cut) {
        cuts.push(cut);
      }
    }
    const slotted = shapes.fill(slots);
    if (slotted) {
      cuts.push(slotted);
    }
    edge =
      shapes.polygon(pointsOf(board['outline'])) ??
      shapes.rect(
        center.x,
        center.y,
        numberOf(board, 'width', 10),
        numberOf(board, 'height', 10),
        0,
        numberOf(board, 'border_radius'),
      );
    if (cuts.length === 0) {
      const whole = edge;
      edge = undefined;
      return whole;
    }
    const cut = shapes.union(cuts);
    const whole = edge;
    return consume(() => whole.subtract(cut), cut);
  } finally {
    edge?.delete();
    for (const cut of cuts) {
      cut.delete();
    }
  }
};

/** The thickness of a board's laminate, millimetres. */
export const thicknessOf = (board: Element): number => numberOf(board, 'thickness', 1.6);

// =============================================================================
// Where an element shapes the board
// =============================================================================

/** An element that shapes a board, or one segment of a trace. */
export type Mark = {
  /** All of the element but what names it, so that equal copper is equal whatever the circuit calls it. */
  readonly element: Element;
  /** What it is part of: copper, openings and drills shape the mask, and ink lies on it. */
  readonly layer: 'feature' | 'ink' | 'cutout';
  readonly sides: readonly Side[];
  /** Boxes that hold all it covers, and for a feature its reach ({@link marksOf}); a long slant has several. */
  readonly boxes: readonly Box[];
};

/** How long a box of a slanted stroke may be, millimetres. */
const slantStep = 0.5;

/** The box that holds some points and all within a margin of them; none without points. */
const boxAround = (points: readonly Point[], margin: number): Box[] => {
  if (points.length === 0) {
    return [];
  }
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of points) {
    [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  }
  return [[x0 - margin, y0 - margin, x1 + margin, y1 + margin]];
};

/** Boxes that hold a stroke of a width along some points. */
export const strokeBoxes = (points: readonly Point[], width: number): Box[] => {
  const half = width / 2;
  if (points.length === 1) {
    return boxAround(points, half);
  }
  return points.slice(1).flatMap((to, index) => {
    const from = points[index]!;
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    const steps = Math.max(1, Math.ceil(Math.min(Math.abs(dx), Math.abs(dy)) / slantStep));
    return Array.from({ length: steps }, (_, step): Box => {
      const [ax, ay] = [from.x + (dx * step) / steps, from.y + (dy * step) / steps];
      const [bx, by] = [from.x + (dx * (step + 1)) / steps, from.y + (dy * (step + 1)) / steps];
      return [Math.min(ax, bx) - half, Math.min(ay, by) - half, Math.max(ax, bx) + half, Math.max(ay, by) + half];
    });
  });
};

/** The box that holds a rectangle turned about its centre, and all within a margin of it. */
const turnedBox = (
  { x, y }: Point,
  { width, height, rotation = 0 }: { width: number; height: number; rotation?: number },
  margin: number,
): Box => {
  const angle = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
  const [halfX, halfY] = [(width * cos + height * sin) / 2 + margin, (width * sin + height * cos) / 2 + margin];
  return [x - halfX, y - halfY, x + halfX, y + halfY];
};

const padBoxes = (pad: Element, margin: number): Box[] => {
  if (pad['shape'] === 'polygon') {
    return boxAround(pointsOf(pad['points']), margin);
  }
  const diameter = pad['shape'] === 'circle' ? 2 * numberOf(pad, 'radius') : 0;
  const [width, height] = [diameter || numberOf(pad, 'width'), diameter || numberOf(pad, 'height')];
  const at = { x: numberOf(pad, 'x'), y: numberOf(pad, 'y') };
  return [turnedBox(at, { width, height, rotation: numberOf(pad, 'ccw_rotation') }, margin)];
};

/** The centre of an element's drill, which lies in the drill; none for one that has no drill. */
export const drillCenterOf = (element: Element): Point | undefined => {
  switch (element.type) {
    case 'pcb_via':
    case 'pcb_hole': {
      return { x: numberOf(element, 'x'), y: numberOf(element, 'y') };
    }
    case 'pcb_plated_hole': {
      return {
        x: numberOf(element, 'x') + numberOf(element, 'hole_offset_x'),
        y: numberOf(element, 'y') + numberOf(element, 'hole_offset_y'),
      };
    }
    default: {
      return undefined;
    }
  }
};

/** The square that holds a drill, however it is turned. */
const drillBox = (hole: Element, at: Point, margin: number): Box => {
  const width = numberOf(hole, 'hole_width');
  const slot = Math.hypot(width, numberOf(hole, 'hole_height', width));
  const size = Math.max(numberOf(hole, 'hole_diameter'), slot);
  return turnedBox(at, { width: size, height: size }, margin);
};

const platedHoleBoxes = (hole: Element, margin: number): Box[] => {
  const at = { x: numberOf(hole, 'x'), y: numberOf(hole, 'y') };
  const outline = pointsOf(hole['pad_outline']).map(({ x, y }) => ({ x: at.x + x, y: at.y + y }));
  const diameter = numberOf(hole, 'outer_diameter');
  const pad = {
    width: Math.max(diameter, numberOf(hole, 'outer_width'), numberOf(hole, 'rect_pad_width')),
    height: Math.max(diameter, numberOf(hole, 'outer_height'), numberOf(hole, 'rect_pad_height')),
    rotation: numberOf(hole, 'ccw_rotation', numberOf(hole, 'rect_ccw_rotation')),
  };
  return [turnedBox(at, pad, margin), ...boxAround(outline, margin), drillBox(hole, drillCenterOf(hole) ?? at, margin)];
};

const pourBoxes = (pour: Element, margin: number): Box[] => {
  switch (pour['shape']) {
    case 'brep': {
      return boxAround(ringOf((pour['brep_shape'] as BrepShape | undefined)?.outer_ring?.vertices), margin);
    }
    case 'polygon': {
      return boxAround(refineTracedArcs(pointsOf(pour['points']), presentationArcResolution), margin);
    }
    default: {
      return [
        turnedBox(
          (pour['center'] ?? { x: 0, y: 0 }) as Point,
          {
            width: numberOf(pour, 'width'),
            height: numberOf(pour, 'height'),
            rotation: numberOf(pour, 'rotation'),
          },
          margin,
        ),
      ];
    }
  }
};

const inkBoxes = (ink: Element, type: InkType): Box[] => {
  const center = (ink['center'] ?? { x: 0, y: 0 }) as Point;
  const stroke = numberOf(ink, 'stroke_width', 0.1);
  const [width, height] = [numberOf(ink, 'width'), numberOf(ink, 'height')];
  const rotation = numberOf(ink, 'ccw_rotation');
  switch (type) {
    case 'pcb_silkscreen_path': {
      return strokeBoxes(pointsOf(ink['route']), stroke);
    }
    case 'pcb_silkscreen_line': {
      const [from, to] = [
        { x: numberOf(ink, 'x1'), y: numberOf(ink, 'y1') },
        { x: numberOf(ink, 'x2'), y: numberOf(ink, 'y2') },
      ];
      return strokeBoxes([from, to], stroke);
    }
    case 'pcb_silkscreen_rect': {
      return [turnedBox(center, { width, height }, stroke / 2)];
    }
    case 'pcb_silkscreen_circle': {
      const size = 2 * numberOf(ink, 'radius');
      return [turnedBox(center, { width: size, height: size }, stroke / 2)];
    }
    case 'pcb_silkscreen_pill': {
      return [turnedBox(center, { width, height, rotation }, silkOutlineWidth / 2)];
    }
    case 'pcb_silkscreen_oval': {
      const size = { width: 2 * numberOf(ink, 'radius_x'), height: 2 * numberOf(ink, 'radius_y'), rotation };
      return [turnedBox(center, size, silkOutlineWidth / 2)];
    }
    case 'pcb_silkscreen_graphic': {
      return boxAround(ringOf((ink['brep_shape'] as BrepShape | undefined)?.outer_ring?.vertices), 0);
    }
    case 'pcb_silkscreen_text': {
      const { segments, strokeWidth } = textSegments(ink);
      return boxAround(segments.flat(), strokeWidth / 2);
    }
  }
};

/** What names an element or ties it to the rest of the circuit, and draws nothing. */
const naming = /_(?:ids?|key)$|^port_hints$/u;
const unnamed = (element: Element): Element =>
  Object.fromEntries(Object.entries(element).filter(([name]) => !naming.test(name))) as Element;

const bothSides = ['top', 'bottom'] as const;

/** The sides an element of one side lies on. */
const sideOf = (element: Element): Side[] => layersOf(element).slice(0, 1);

/**
 * What of a circuit shapes a board, and where: everything {@link collectRegions} draws, each trace by its segments.
 *
 * @param elements - The circuit JSON.
 * @param reach - How far copper, and an opening or a drill, shape the mask beyond themselves, millimetres.
 * @returns The marks, in circuit order.
 */
export const marksOf = (
  elements: readonly Element[],
  reach: { readonly copper: number; readonly opening: number },
): Mark[] =>
  elements.flatMap((element): Mark[] => {
    if (element.type === 'pcb_cutout') {
      return [{ element: unnamed(element), layer: 'cutout', sides: bothSides, boxes: [] }];
    }
    if (!isDrawn(element)) {
      return [];
    }
    const feature = (boxes: readonly Box[], sides: readonly Side[] = sideOf(element)): Mark[] => [
      { element: unnamed(element), layer: 'feature', sides, boxes },
    ];
    // An opening is wider than its pad.
    const around = (opening: number): number => Math.max(reach.copper, opening + reach.opening);
    const at = { x: numberOf(element, 'x'), y: numberOf(element, 'y') };
    switch (element.type) {
      case 'pcb_smtpad': {
        return feature(padBoxes(element, around(numberOf(element, 'soldermask_margin', maskExpansion))));
      }
      case 'pcb_soldermask_opening': {
        return feature(padBoxes(element, reach.opening));
      }
      case 'pcb_plated_hole': {
        return feature(platedHoleBoxes(element, around(maskExpansion)), bothSides);
      }
      case 'pcb_via': {
        const size = Math.max(numberOf(element, 'outer_diameter', 0.6), numberOf(element, 'hole_diameter', 0.3));
        const box = turnedBox(at, { width: size, height: size }, around(maskExpansion));
        return feature([box], bothSides);
      }
      case 'pcb_hole': {
        return feature([drillBox(element, at, around(holeMaskExpansion))], bothSides);
      }
      case 'pcb_trace': {
        const route = Array.isArray(element['route']) ? (element['route'] as Element[]) : [];
        return route.slice(1).flatMap((to, index): Mark[] => {
          const from = route[index]!;
          const wire = wireBetween(from, to);
          const layer = wire?.['layer'];
          if (!wire || (layer !== 'top' && layer !== 'bottom')) {
            return [];
          }
          const ends = [from, to].map((point) => ({ x: numberOf(point, 'x'), y: numberOf(point, 'y') }));
          const width = Math.max(
            numberOf(wire, 'width', 0.15),
            numberOf(wire, 'start_width'),
            numberOf(wire, 'end_width'),
          );
          return [
            {
              element: { type: 'pcb_trace', route: [unnamed(from), unnamed(to)] },
              layer: 'feature',
              sides: [layer],
              boxes: strokeBoxes(ends, width + 2 * reach.copper),
            },
          ];
        });
      }
      case 'pcb_copper_pour': {
        return feature(pourBoxes(element, reach.copper));
      }
      default: {
        return [
          {
            element: unnamed(element),
            layer: 'ink',
            sides: sideOf(element),
            boxes: inkBoxes(element, element.type),
          },
        ];
      }
    }
  });
