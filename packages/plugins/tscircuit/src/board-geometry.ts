/**
 * Presentation board geometry.
 *
 * Builds the printed circuit board as a stack of real layers from circuit JSON, in place of
 * `circuit-json-to-gltf`'s single textured slab: an FR-4 core, a solder mask that conforms over the
 * copper (raised by the copper's thickness, bevelled at its edges and toned by the mask's translucency), exposed pad
 * finish, reflowed solder joints on the pads of placed parts, silkscreen and plated barrels, each with its own PBR
 * material. Every layer is polygon geometry, so it stays sharp at any zoom and no raster texture is needed. Polygons
 * are built with Manifold's `CrossSection` booleans and extruded to thin solids; the bevelled mask and the solder
 * joints are height fields from the lazily loaded engine (`engine/board-relief.ts`, `engine/solder-fillets.ts`).
 *
 * Coordinates match the converter's scene: Y-up millimetres with scene X = -pcb.x and scene Z = pcb.y,
 * so the converter's component bodies sit on this board unchanged.
 */

import type { Document, Extension, Material, Node } from '@gltf-transform/core';
import { lineAlphabet } from '#engine/alphabet.js';
import type { BoardMesh } from '#engine/alignment.js';
import type { CrossSection, ManifoldToplevel, Vec2 } from '@tscircuit/manifold-2d';
import { allExtensions } from '@taucad/geometry-core';

import type { Rgb } from '#board-colors.js';
import { boardColorsOf } from '#board-colors.js';

// =============================================================================
// Style
// =============================================================================

/** Exposed-copper surface finish. @public */
export type BoardFinish = 'enig' | 'hasl' | 'bare';

/** Whether placed parts' pads carry reflowed solder (`assembled`) or show the bare board's finish. @public */
export type BoardAssembly = 'assembled' | 'bare';

/** Presentation options read from the board view options. @public */
export type BoardPresentationOptions = {
  /** Surface finish of exposed pads; ENIG (gold) by default. */
  finish?: BoardFinish;
  /** Solder on the pads that a placed part covers; assembled by default. */
  assembly?: BoardAssembly;
  /**
   * Solder joints on an assembled board's populated pads; on by default. Off, no joint is computed and those pads
   * show the finish. A bare board has no solder whatever this says.
   */
  solder?: boolean;
};

/** The placed parts a board's solder joints wet. @public */
export type BoardParts = {
  /**
   * A placed part's metal (or, without metal, its whole model) in the board frame, by `pcb_component_id`; read only
   * when solder joints are built.
   */
  meshOf: (pcbComponentId: string) => BoardMesh | undefined;
};

/** Whether a board's populated pads get solder joints: assembled (the default) and solder on (the default). */
const solderJointsEnabled = (options: BoardPresentationOptions): boolean =>
  (options.assembly ?? 'assembled') === 'assembled' && options.solder !== false;

const finishColors: Record<BoardFinish, { color: Rgb; roughness: number }> = {
  enig: { color: [0.98, 0.78, 0.42], roughness: 0.24 },
  hasl: { color: [0.86, 0.87, 0.88], roughness: 0.3 },
  bare: { color: [0.85, 0.47, 0.32], roughness: 0.3 },
};

/** Reflowed SAC (tin-silver-copper) solder: a bright, slightly blue grey, a little rougher than HASL. */
const solderStyle: { color: Rgb; roughness: number } = { color: [0.75, 0.76, 0.78], roughness: 0.35 };

/**
 * Natural (unpigmented) FR-4: woven E-glass in an epoxy resin, which a routed edge shows as a pale cream to
 * yellow-green (NEMA LI 1 grade FR-4 is sold as "natural" in that tone; the board appearance audit's fabricator
 * photos show the same). Not a spectrophotometer measurement: the value sits in that tone at about 57° hue, kept
 * clearly off the ENIG finish's 39° so a board edge never reads as gold plating. Matte, as a routed glass-epoxy
 * edge is.
 */
const coreStyle: { color: Rgb; roughness: number } = { color: [0.77, 0.76, 0.58], roughness: 0.85 };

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
const maskThickness = 0.022;
const silkscreenThickness = 0.012;
const maskExpansion = 0.05;
const holeMaskExpansion = 0.1;
const barrelWall = 0.025;
const circleSegments = 32;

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

type Shapes = {
  readonly m: ManifoldToplevel;
  circle: (x: number, y: number, radius: number) => CrossSection;
  // oxlint-disable-next-line eslint/max-params -- a rectangle's centre, size, rotation and corner radius, as Manifold takes them.
  rect: (x: number, y: number, width: number, height: number, rotation?: number, radius?: number) => CrossSection;
  polygon: (points: Point[]) => CrossSection | undefined;
  /** Append the outline of a round-capped stroke to `contours`, one capsule per segment, built in JavaScript. */
  strokeContours: (contours: Vec2[][], points: Point[], width: number) => void;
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
    const base = m.CrossSection.circle(Math.max(radius, 1e-4), circleSegments);
    return consume(() => base.translate([x, y]), base);
  };
  // oxlint-disable-next-line eslint/max-params -- matches `Shapes.rect`.
  const rect = (x: number, y: number, width: number, height: number, rotation = 0, radius = 0): CrossSection => {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2));
    let core: CrossSection;
    if (r > 0) {
      const square = m.CrossSection.square([Math.max(width - 2 * r, 1e-4), Math.max(height - 2 * r, 1e-4)], true);
      core = consume(() => square.offset(r, 'Round', 2, circleSegments), square);
    } else {
      core = m.CrossSection.square([Math.max(width, 1e-4), Math.max(height, 1e-4)], true);
    }
    const rotated = consume(() => core.rotate(rotation), core);
    return consume(() => rotated.translate([x, y]), rotated);
  };
  const polygon = (points: Point[]): CrossSection | undefined =>
    points.length < 3 ? undefined : new m.CrossSection([points.map((point): Vec2 => [point.x, point.y])], 'Positive');
  // `CrossSection.circle` vertices for a unit radius, read once per build so a stroke's capsules
  // use the same points as the circles they replace.
  let unitCircle: Vec2[] | undefined;
  const circleContour = (x: number, y: number, radius: number): Vec2[] => {
    if (!unitCircle) {
      const unit = m.CrossSection.circle(1, circleSegments);
      unitCircle = unit.toPolygons()[0] ?? [];
      unit.delete();
    }
    const r = Math.max(radius, 1e-4);
    return unitCircle.map(([px, py]): Vec2 => [r * px + x, r * py + y]);
  };
  const strokeContours = (contours: Vec2[][], points: Point[], width: number): void => {
    if (points.length === 0 || width <= 0) {
      return;
    }
    const radius = width / 2;
    if (points.length === 1) {
      contours.push(circleContour(points[0]!.x, points[0]!.y, radius));
      return;
    }
    for (let index = 1; index < points.length; index++) {
      const a = points[index - 1]!;
      const b = points[index]!;
      contours.push(convexHull([...circleContour(a.x, a.y, radius), ...circleContour(b.x, b.y, radius)]));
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
  maskColor: Rgb;
  bottomMaskColor: Rgb;
  maskOverCopperColor: Rgb;
  bottomMaskOverCopperColor: Rgb;
  silkColor: Rgb;
  bottomSilkColor: Rgb;
  drills: CrossSection[];
  barrels: CrossSection[];
  sides: Record<Side, SideRegions>;
  /** Each side's populated pads (their shapes are in `copper` too), with the element each came from. */
  solderPads: Record<Side, SolderPadSource[]>;
};

type SolderPadSource = { shape: CrossSection; element: Element };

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
      return { pad: shapes.circle(x, y, numberOf(hole, 'outer_diameter') / 2 + grow), drill: drillOf() };
    }
    case 'oval':
    case 'pill': {
      const width = numberOf(hole, 'outer_width') + 2 * grow;
      const height = numberOf(hole, 'outer_height') + 2 * grow;
      return { pad: shapes.rect(x, y, width, height, rotation, Math.min(width, height) / 2), drill: drillOf() };
    }
    case 'hole_with_polygon_pad': {
      const outline = pointsOf(hole['pad_outline']).map((point) => ({ x: x + point.x, y: y + point.y }));
      const pad = shapes.polygon(outline);
      return { pad: pad && grow > 0 ? consume(() => pad.offset(grow, 'Round'), pad) : pad, drill: drillOf() };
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

/** The stroke-font text that circuit-to-svg draws for knockout silkscreen, in pcb coordinates (Y up). */
const alphabetBounds = (() => {
  let maxX = 0;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const segments of Object.values(lineAlphabet)) {
    for (const segment of segments) {
      maxX = Math.max(maxX, segment.x1, segment.x2);
      minY = Math.min(minY, segment.y1, segment.y2);
      maxY = Math.max(maxY, segment.y1, segment.y2);
    }
  }
  return { width: maxX, height: maxY - minY };
})();

/**
 * Glyph height per unit of `font_size`: the cap height of the Arial text circuit-to-svg's PCB view draws at that font
 * size, so the 3D board's labels are the size the PCB view shows.
 */
const silkscreenGlyphHeight = 0.72;

/**
 * Stroke width per unit of glyph height. Fabricated silkscreen uses a line about 1/6 to 1/8 of the text height
 * (KiCad's default is 1.0 mm text with a 0.15 mm line); a fixed minimum width would fill small labels' counters.
 */
const silkscreenStrokeRatio = 1 / 7;

const textSegments = (element: Element): { segments: Array<[Point, Point]>; strokeWidth: number } => {
  const text = typeof element['text'] === 'string' ? element['text'] : '';
  const fontSize = numberOf(element, 'font_size', 1);
  const glyphHeight = fontSize * silkscreenGlyphHeight;
  const scale = glyphHeight / alphabetBounds.height;
  const spacing = alphabetBounds.width * 0.2;
  const advance = (alphabetBounds.width + spacing) * scale;
  const space = advance * 0.6;
  const lineHeight = scale * alphabetBounds.height * 1.1;
  const lines = text.split('\n');
  const raw: Array<[Point, Point]> = [];
  for (const [lineIndex, line] of lines.entries()) {
    let width = 0;
    for (const char of line) {
      width += char === ' ' ? space : advance;
    }
    width = width > 0 ? width - spacing * scale : 0;
    let cursor = -width / 2;
    const baseline = ((lines.length - 1) / 2 - lineIndex) * lineHeight - (scale * alphabetBounds.height) / 2;
    for (const char of line) {
      if (char === ' ') {
        cursor += space;
        continue;
      }
      for (const segment of lineAlphabet[char] ?? lineAlphabet[char.toUpperCase()] ?? []) {
        raw.push([
          { x: cursor + segment.x1 * scale, y: baseline + segment.y1 * scale },
          { x: cursor + segment.x2 * scale, y: baseline + segment.y2 * scale },
        ]);
      }
      cursor += advance;
    }
  }
  if (raw.length === 0) {
    return { segments: [], strokeWidth: 0 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [a, b] of raw) {
    minX = Math.min(minX, a.x, b.x);
    maxX = Math.max(maxX, a.x, b.x);
    minY = Math.min(minY, a.y, b.y);
    maxY = Math.max(maxY, a.y, b.y);
  }
  const alignment = typeof element['anchor_alignment'] === 'string' ? element['anchor_alignment'] : 'center';
  const anchorX = alignment.endsWith('left') ? minX : alignment.endsWith('right') ? maxX : (minX + maxX) / 2;
  const anchorY = alignment.startsWith('top') ? maxY : alignment.startsWith('bottom') ? minY : (minY + maxY) / 2;
  const anchor = (element['anchor_position'] ?? { x: 0, y: 0 }) as Point;
  const mirror = element['layer'] === 'bottom' || element['is_mirrored'] === true ? -1 : 1;
  const angle = (numberOf(element, 'ccw_rotation') * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const place = (point: Point): Point => {
    const lx = (point.x - anchorX) * mirror;
    const ly = point.y - anchorY;
    return { x: anchor.x + lx * cos - ly * sin, y: anchor.y + lx * sin + ly * cos };
  };
  return { segments: raw.map(([a, b]) => [place(a), place(b)]), strokeWidth: glyphHeight * silkscreenStrokeRatio };
};

type BrepShape = { outer_ring?: { vertices?: unknown }; inner_rings?: Array<{ vertices?: unknown }> };

/**
 * A copper pour's outer ring less its inner rings.
 * @param shapes - The board's 2D primitives.
 * @param brep - The pour's rings.
 * @returns The pour region, or `undefined` when the outer ring is degenerate.
 */
const brepPourShape = (shapes: Shapes, brep: BrepShape): CrossSection | undefined => {
  const outer = shapes.polygon(pointsOf(brep.outer_ring?.vertices));
  if (!outer) {
    return undefined;
  }
  const inner = (brep.inner_rings ?? [])
    .map((ring) => shapes.polygon(pointsOf(ring.vertices)))
    .filter((ring) => ring !== undefined);
  if (inner.length === 0) {
    return outer;
  }
  const holes = shapes.union(inner);
  return consume(() => outer.subtract(holes), outer, holes, ...inner);
};

/** Keys of a `cad_component` that give it a body: a model file or asset, JSCAD, or a footprint string to draw from. */
const modelKeys = [
  'model_obj_url',
  'model_stl_url',
  'model_3mf_url',
  'model_gltf_url',
  'model_glb_url',
  'model_step_url',
  'model_wrl_url',
  'model_asset',
  'model_jscad',
  'footprinter_string',
] as const;

/**
 * The `pcb_component`s that a placed part covers: each has a `cad_component` with a model. Their pads carry solder on
 * an assembled board; the pads of unpopulated footprints keep the finish.
 * @param elements - The circuit JSON.
 * @returns The ids of the populated `pcb_component`s.
 */
const populatedComponents = (elements: Element[]): Set<string> => {
  const populated = new Set<string>();
  for (const element of elements) {
    const id = element['pcb_component_id'];
    if (element.type === 'cad_component' && typeof id === 'string' && modelKeys.some((key) => Boolean(element[key]))) {
      populated.add(id);
    }
  }
  return populated;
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
  const solderPads: Record<Side, SolderPadSource[]> = { top: [], bottom: [] };
  const populated = populatedComponents(elements);
  const isPopulated = (element: Element): boolean => {
    const id = element['pcb_component_id'];
    return typeof id === 'string' && populated.has(id);
  };
  const drills: CrossSection[] = [];
  const barrels: CrossSection[] = [];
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
          if (pad && isPopulated(element)) {
            solderPads[side].push({ shape: pad, element });
          }
          if (element['is_covered_with_solder_mask'] !== true) {
            push(side, 'openings', smtPadShape(shapes, element, numberOf(element, 'soldermask_margin', maskExpansion)));
          }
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
            if (pad && isPopulated(element)) {
              solderPads[side].push({ shape: pad, element });
            }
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
            drills.push(drill);
            const wall = drill.offset(barrelWall, 'Round');
            barrels.push(consume(() => wall.subtract(drill), wall));
          }
          break;
        }
        case 'pcb_via': {
          const x = numberOf(element, 'x');
          const y = numberOf(element, 'y');
          const outerRadius = numberOf(element, 'outer_diameter', 0.6) / 2;
          const pad = shapes.circle(x, y, outerRadius);
          const drill = shapes.circle(x, y, numberOf(element, 'hole_diameter', 0.3) / 2);
          drills.push(drill);
          for (const side of ['top', 'bottom'] as const) {
            push(side, 'copper', pad);
            if (isTented(element, board, side)) {
              push(side, 'tents', drill);
            } else {
              push(side, 'openings', shapes.circle(x, y, outerRadius + maskExpansion));
            }
          }
          const wall = drill.offset(barrelWall, 'Round');
          barrels.push(consume(() => wall.subtract(drill), wall));
          break;
        }
        case 'pcb_hole': {
          const drill = npthShape(shapes, element, 0);
          if (drill) {
            drills.push(drill);
            push('top', 'openings', npthShape(shapes, element, holeMaskExpansion));
            push('bottom', 'openings', npthShape(shapes, element, holeMaskExpansion));
          }
          break;
        }
        case 'pcb_trace': {
          const route = Array.isArray(element['route']) ? (element['route'] as Element[]) : [];
          let run: Point[] = [];
          let runLayer: Side | undefined;
          let runWidth = 0;
          const flush = (): void => {
            if (runLayer && run.length > 1) {
              shapes.strokeContours(strokes[runLayer].copper, run, runWidth);
            }
            run = [];
          };
          for (const point of route) {
            if (point['route_type'] !== 'wire') {
              flush();
              runLayer = undefined;
              continue;
            }
            const layer: Side = point['layer'] === 'bottom' ? 'bottom' : 'top';
            if (layer !== runLayer) {
              flush();
              runLayer = layer;
            }
            runWidth = Math.max(runWidth, numberOf(point, 'width', 0.15));
            run.push({ x: numberOf(point, 'x'), y: numberOf(point, 'y') });
          }
          flush();
          break;
        }
        case 'pcb_copper_pour': {
          const [side = 'top'] = layersOf(element);
          switch (element['shape']) {
            case 'brep': {
              push(side, 'copper', brepPourShape(shapes, element['brep_shape'] as BrepShape));
              break;
            }
            case 'polygon': {
              push(side, 'copper', shapes.polygon(pointsOf(element['points'])));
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
          const inner = shapes.circle(center.x, center.y, Math.max(radius - strokeWidth / 2, 0));
          push(
            side,
            'silkscreen',
            consume(() => outer.subtract(inner), outer, inner),
          );
          break;
        }
        case 'pcb_silkscreen_text': {
          const [side = 'top'] = layersOf(element);
          const { segments, strokeWidth } = textSegments(element);
          for (const [a, b] of segments) {
            shapes.strokeContours(strokes[side].silkscreen, [a, b], strokeWidth);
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
    outline =
      shapes.polygon(outlinePoints) ??
      shapes.rect(
        center.x,
        center.y,
        numberOf(board, 'width', 10),
        numberOf(board, 'height', 10),
        0,
        numberOf(board, 'border_radius'),
      );
  } catch (error) {
    const collected = [...drills, ...barrels, ...Object.values(sides).flatMap((side) => Object.values(side).flat())];
    for (const section of new Set(collected)) {
      section.delete();
    }
    throw error;
  }

  return {
    outline,
    thickness: numberOf(board, 'thickness', 1.6),
    ...boardColorsOf(board),
    drills,
    barrels,
    sides,
    solderPads,
  };
};

// =============================================================================
// Meshing
// =============================================================================

type LayerMaterials = {
  core: Material;
  finish: Material;
  /** Made on first use, so a board without joints carries no solder material. */
  solder: () => Material;
  mask: Record<Side, Material>;
  maskOverCopper: Record<Side, Material>;
  silkscreen: Record<Side, Material>;
};

/**
 * A lacquered solder mask: a matte base under a thin, soft clear coat. A flat, glossy board mirrors a whole
 * panel of the viewer's camera-locked room environment and blows out to white; orbiting cannot move that
 * highlight. So the base stays matte, with a specular factor that puts F0 near 0.02, below a real polymer's
 * 0.04 (a deliberate legibility choice, not a measured property), and a weak, blurred coat adds the sheen
 * of a lacquered board without mirroring the room.
 */
const maskRoughness = 0.6;
const maskSpecular = 0.5;
const maskCoat = { factor: 0.15, roughness: 0.25 } as const;

const createMaterials = (
  document: Document,
  regions: BoardRegions,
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
  // A solder mask: the matte base with its specular factor, under the lacquer coat.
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
  let solder: Material | undefined;
  return {
    core: make('pcb-core', coreStyle.color, coreStyle.roughness),
    finish: make('pcb-finish', finish.color, finish.roughness, 1),
    solder: () => {
      solder ??= make('pcb-solder', solderStyle.color, solderStyle.roughness, 1);
      return solder;
    },
    mask: {
      top: makeMask('pcb-mask-top', regions.maskColor),
      bottom: makeMask('pcb-mask-bottom', regions.bottomMaskColor),
    },
    maskOverCopper: {
      top: makeMask('pcb-mask-copper-top', regions.maskOverCopperColor),
      bottom: makeMask('pcb-mask-copper-bottom', regions.bottomMaskOverCopperColor),
    },
    silkscreen: {
      top: make('pcb-silkscreen-top', regions.silkColor, 0.65),
      bottom: make('pcb-silkscreen-bottom', regions.bottomSilkColor, 0.65),
    },
  };
};

/** Extrude a region between two board heights and append it to `mesh` as one flat-shaded primitive. */
// oxlint-disable-next-line eslint/max-params -- one slab is a region, a height span and a material, read as a row per layer.
const addSlab = (
  document: Document,
  node: Node,
  name: string,
  region: CrossSection,
  z0: number,
  z1: number,
  material: Material,
): void => {
  if (region.isEmpty() || z1 <= z0) {
    return;
  }
  const extruded = region.extrude(z1 - z0);
  const solid = consume(() => extruded.translate([0, 0, z0]), extruded);
  const mesh = solid.getMesh();
  solid.delete();
  const { numProp, vertProperties, triVerts } = mesh;
  const triangleCount = triVerts.length / 3;
  if (triangleCount === 0) {
    return;
  }
  const positions = new Float32Array(triangleCount * 9);
  const normals = new Float32Array(triangleCount * 9);
  for (let tri = 0; tri < triangleCount; tri++) {
    const corners: Array<[number, number, number]> = [];
    for (let corner = 0; corner < 3; corner++) {
      const vertex = triVerts[tri * 3 + corner]!;
      const px = vertProperties[vertex * numProp]!;
      const py = vertProperties[vertex * numProp + 1]!;
      const pz = vertProperties[vertex * numProp + 2]!;
      // PCB (x, y, z) to the converter's scene (-x, z, y): a proper rotation, so winding holds.
      corners.push([-px, pz, py]);
    }
    const [a, b, c] = corners as [[number, number, number], [number, number, number], [number, number, number]];
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    for (let corner = 0; corner < 3; corner++) {
      const offset = tri * 9 + corner * 3;
      positions.set(corners[corner]!, offset);
      normals[offset] = nx;
      normals[offset + 1] = ny;
      normals[offset + 2] = nz;
    }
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
    );
  let target = node.getMesh();
  if (!target) {
    target = document.createMesh('pcb');
    node.setMesh(target);
  }
  target.addPrimitive(primitive);
};

/**
 * Build the layered board for every `pcb_board` in `circuitJson` and return its node, in the
 * converter's scene frame (Y-up millimetres). Returns `undefined` when the circuit has no board.
 *
 * @param document - The glTF document to add the board to.
 * @param circuitJson - The settled circuit JSON.
 * @param options - Finish, assembly state and solder, and `parts`: reads the placed parts' meshes, which solder joints
 *   wet, only when joints are built (without it populated pads keep the finish).
 * @returns The board node, or `undefined` without a board.
 * @public
 */
export const buildPresentationBoard = async (
  document: Document,
  circuitJson: ReadonlyArray<{ type: string }>,
  { parts, ...options }: BoardPresentationOptions & { parts?: (() => Promise<BoardParts>) | undefined } = {},
): Promise<Node | undefined> => {
  const elements = circuitJson as Element[];
  const boards = elements.filter((element) => element.type === 'pcb_board');
  if (boards.length === 0) {
    return undefined;
  }
  const { getManifoldModule } = await import('@tscircuit/manifold-2d');
  const m = await getManifoldModule();
  const { addMaskBevel } = await import('#engine/board-relief.js');
  const enabled = solderJointsEnabled(options) && parts;
  const joints = enabled ? await import('#engine/solder-fillets.js') : undefined;
  const placed = enabled ? await parts() : undefined;
  const meshOf = placed?.meshOf;
  const shapes = createShapes(m);
  const root = document.createNode('pcb');

  for (const board of boards) {
    const regions = collectRegions(shapes, elements, board);
    // Every region and intermediate cross-section of this board is freed once its slabs are meshed.
    const owned = new Set<CrossSection>([
      regions.outline,
      ...regions.drills,
      ...regions.barrels,
      ...Object.values(regions.sides).flatMap((side) => Object.values(side).flat()),
    ]);
    const own = (section: CrossSection): CrossSection => {
      owned.add(section);
      return section;
    };
    try {
      const materials = createMaterials(document, regions, options);
      const { outline, thickness } = regions;
      const half = thickness / 2;
      const drills = own(shapes.union(regions.drills));
      const boardArea = own(outline.subtract(drills));

      addSlab(document, root, 'core', boardArea, -half, half, materials.core);
      addSlab(
        document,
        root,
        'barrels',
        own(own(shapes.union(regions.barrels)).intersect(outline)),
        -half - copperThickness,
        half + copperThickness,
        materials.finish,
      );

      for (const side of ['top', 'bottom'] as const) {
        const {
          copper: copperParts,
          openings: openingParts,
          silkscreen: silkParts,
          tents: tentParts,
        } = regions.sides[side];
        const copper = own(own(shapes.union(copperParts)).intersect(boardArea));
        const openings = own(shapes.union(openingParts));
        // A tented via's mask caps its drill, level with the mask over its pad.
        const tents = own(own(own(shapes.union(tentParts)).intersect(outline)).subtract(openings));
        const raised = own(copper.add(tents));
        const maskArea = own(own(boardArea.add(tents)).subtract(openings));
        const maskOnCopper = own(maskArea.intersect(raised));
        const maskOnLaminate = own(maskArea.subtract(raised));
        const exposed = own(copper.intersect(openings));
        // Solder joints on the populated pads whose part's metal reaches them; every other pad keeps the finish.
        const finished =
          joints && meshOf
            ? joints.padJoints(m, regions.solderPads[side], {
                openings,
                outline,
                boardArea,
                exposed,
                side,
                half,
                depth: copperThickness,
                elements,
                meshOf,
                own,
                document,
                node: root,
                material: materials.solder,
              })
            : exposed;
        const silk = own(own(shapes.union(silkParts)).intersect(maskArea));
        // Heights measured outward from the core face; the bottom side mirrors them.
        const span = (from: number, to: number): [number, number] =>
          side === 'top' ? [half + from, half + to] : [-half - to, -half - from];
        addSlab(document, root, `${side}-finish`, finished, ...span(0, copperThickness + 0.004), materials.finish);
        // The mask is conformal: over copper it rises from the core face to the copper's thickness plus its own, so
        // a trace's sides are mask. Its edge is bevelled: from the laminate mask's height at the copper's outline it
        // rounds up to the ridge top over a few tens of micrometres, as liquid photoimageable mask thins over a
        // trace's corner, so a glossy board catches a highlight along each trace. No copper is drawn under the mask,
        // so no copper wall can show beside the thinner mask over the laminate.
        addMaskBevel(document, root, maskOnCopper, {
          side,
          half,
          foot: maskThickness,
          top: copperThickness + maskThickness,
          elements,
          material: materials.maskOverCopper[side],
        });
        addSlab(document, root, `${side}-mask`, maskOnLaminate, ...span(0, maskThickness), materials.mask[side]);
        // Silkscreen is ink printed on the mask, so it follows the mask: one ink thickness above the mask over
        // copper and over laminate. Each slab starts at the mask top rather than inside the board, so the viewer's
        // slope-scaled depth bias, which pushes the board's faces back at grazing angles, has no buried silk wall to
        // reveal through the mask in front of it.
        const silkOnCopper = own(silk.intersect(raised));
        const silkOnLaminate = own(silk.subtract(raised));
        addSlab(
          document,
          root,
          `${side}-silkscreen`,
          silkOnLaminate,
          ...span(maskThickness, maskThickness + silkscreenThickness),
          materials.silkscreen[side],
        );
        addSlab(
          document,
          root,
          `${side}-silkscreen-copper`,
          silkOnCopper,
          ...span(copperThickness + maskThickness, copperThickness + maskThickness + silkscreenThickness),
          materials.silkscreen[side],
        );
      }
    } finally {
      for (const section of owned) {
        section.delete();
      }
    }
  }
  return root;
};
