/**
 * Silkscreen checks: label problems that are in the circuit JSON, and so would be fabricated as drawn, reported as
 * kernel warnings instead of being hidden or clipped in a view.
 *
 * Each text is measured as tscircuit's Gerber exporter plots it ({@link layoutStrokeText}): its ink box is the extent
 * of its stroke segments widened by half the stroke width, placed as the 3D board places it (mirrored on the bottom
 * side unless `is_mirrored` says otherwise, then turned by `ccw_rotation` about its anchor). Every warning carries the
 * board position it concerns in `details.center`, in the circuit's millimetres, as tscircuit's own diagnostics do.
 */

import type { KernelIssue } from '@taucad/runtime/types';
import { alignmentOf, glyphSegments, layoutStrokeText } from '#engine/stroke-font.js';

type Point = readonly [number, number];
type Element = Readonly<Record<string, unknown>>;

/** What a silkscreen warning reports, as `details.kind`. */
export type SilkscreenCheckKind =
  | 'silkscreen-over-pad'
  | 'silkscreen-overlap'
  | 'silkscreen-small-text'
  | 'silkscreen-upside-down'
  | 'silkscreen-missing-glyph'
  | 'silkscreen-missing-designator';

/** The smallest `font_size` reported as legible, in millimetres. */
export const minimumTextHeight = 0.8;

/** The thinnest stroke reported as printable, in millimetres; text strokes are drawn at the Gerber exporter's ratio. */
export const minimumLineWidth = 0.1;

/** A pad's copper as a polygon, or as a capsule (a circle when both ends meet) of the given radius. */
type Shape =
  | { readonly kind: 'polygon'; readonly points: readonly Point[] }
  | {
      readonly kind: 'capsule';
      readonly ends: readonly [Point, Point];
      readonly radius: number;
    };

type Label = {
  readonly element: Element;
  readonly id: string;
  readonly text: string;
  readonly layer: string;
  readonly box: readonly Point[];
  readonly center: Point;
};

const numberOf = (element: Element, key: string, fallback = 0): number => {
  const value = element[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
};

const stringOf = (element: Element, key: string): string | undefined => {
  const value = element[key];
  return typeof value === 'string' ? value : undefined;
};

const pointOf = (value: unknown): Point | undefined => {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { x, y } = value as { x?: unknown; y?: unknown };
  return typeof x === 'number' && typeof y === 'number' ? [x, y] : undefined;
};

const round = (value: number): number => Math.round(value * 1e4) / 1e4;

const centerOf = ([x, y]: Point): { x: number; y: number } => ({
  x: round(x),
  y: round(y),
});

/**
 * Places points given about an origin.
 *
 * @param origin - Where the origin goes.
 * @param degrees - The counter-clockwise turn about the origin.
 * @returns A function placing one point: turned by `degrees`, then moved to `origin`.
 */
const placer =
  (origin: Point, degrees: number) =>
  ([x, y]: Point): Point => {
    const angle = (degrees * Math.PI) / 180;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    return [origin[0] + x * cos - y * sin, origin[1] + x * sin + y * cos];
  };

const rectangle = ({ center, size, degrees }: { center: Point; size: Point; degrees: number }): Shape => {
  const [w, h] = [size[0] / 2, size[1] / 2];
  const place = placer(center, degrees);
  return {
    kind: 'polygon',
    points: (
      [
        [-w, -h],
        [w, -h],
        [w, h],
        [-w, h],
      ] as const
    ).map((point) => place(point)),
  };
};

/**
 * A pill of the given outer size: a capsule along its longer side.
 *
 * @param pad - The pill's centre, outer size and counter-clockwise turn in degrees.
 * @returns The capsule.
 */
const pill = (pad: { center: Point; size: Point; degrees: number }): Shape => {
  const { center, size, degrees } = pad;
  const radius = Math.min(size[0], size[1]) / 2;
  const reach = Math.max(size[0], size[1]) / 2 - radius;
  const along: Point = size[0] >= size[1] ? [reach, 0] : [0, reach];
  const place = placer(center, degrees);
  return {
    kind: 'capsule',
    ends: [place([-along[0], -along[1]]), place(along)],
    radius,
  };
};

const polygonOf = (value: unknown, offset: Point): Shape | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const points = value.map((point) => pointOf(point)).filter((point) => point !== undefined);
  return points.length >= 3
    ? {
        kind: 'polygon',
        points: points.map(([x, y]) => [x + offset[0], y + offset[1]] as const),
      }
    : undefined;
};

/**
 * The copper of an SMT pad or the annular pad of a plated hole.
 *
 * @param element - A `pcb_smtpad` or `pcb_plated_hole`.
 * @returns Its shape, or `undefined` for a shape this does not know.
 */
const padShape = (element: Element): Shape | undefined => {
  const center: Point = [numberOf(element, 'x'), numberOf(element, 'y')];
  const degrees = numberOf(element, 'ccw_rotation');
  const shape = stringOf(element, 'shape');
  if (element['type'] === 'pcb_smtpad') {
    const size: Point = [numberOf(element, 'width'), numberOf(element, 'height')];
    if (shape === 'circle') {
      return {
        kind: 'capsule',
        ends: [center, center],
        radius: numberOf(element, 'radius'),
      };
    }
    if (shape === 'pill' || shape === 'rotated_pill') {
      return pill({ center, size, degrees });
    }
    if (shape === 'polygon') {
      return polygonOf(element['points'], [0, 0]);
    }
    return rectangle({ center, size, degrees });
  }
  if (shape === 'circle') {
    return {
      kind: 'capsule',
      ends: [center, center],
      radius: numberOf(element, 'outer_diameter') / 2,
    };
  }
  if (shape === 'pill' || shape === 'oval' || shape === 'rotated_pill') {
    return pill({
      center,
      size: [numberOf(element, 'outer_width'), numberOf(element, 'outer_height')],
      degrees,
    });
  }
  if (shape === 'hole_with_polygon_pad') {
    return polygonOf(element['pad_outline'], center);
  }
  if (typeof element['rect_pad_width'] === 'number') {
    return rectangle({
      center,
      size: [numberOf(element, 'rect_pad_width'), numberOf(element, 'rect_pad_height')],
      degrees: numberOf(element, 'rect_ccw_rotation', degrees),
    });
  }
  return undefined;
};

const cross = (o: Point, a: Point, b: Point): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/**
 * Whether two segments cross, touching ends excluded.
 *
 * @param ab - One segment.
 * @param cd - The other segment.
 * @returns `true` when they cross.
 */
const segmentsCross = (ab: readonly [Point, Point], cd: readonly [Point, Point]): boolean => {
  const [[a, b], [c, d]] = [ab, cd];
  const [d1, d2, d3, d4] = [cross(c, d, a), cross(c, d, b), cross(a, b, c), cross(a, b, d)];
  return d1 * d2 < 0 && d3 * d4 < 0;
};

const contains = (polygon: readonly Point[], [x, y]: Point): boolean => {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const [xi, yi] = polygon[index]!;
    const [xj, yj] = polygon[previous]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
};

const edgesOf = (polygon: readonly Point[]): Array<readonly [Point, Point]> =>
  polygon.map((point, index) => [point, polygon[(index + 1) % polygon.length]!] as const);

const polygonsOverlap = (a: readonly Point[], b: readonly Point[]): boolean => {
  const centroid = (polygon: readonly Point[]): Point => [
    polygon.reduce((sum, [x]) => sum + x, 0) / polygon.length,
    polygon.reduce((sum, [, y]) => sum + y, 0) / polygon.length,
  ];
  return (
    edgesOf(a).some((edge) => edgesOf(b).some((other) => segmentsCross(edge, other))) ||
    // With no crossing edges, the polygons are apart or one holds the other, and then holds its vertices.
    contains(b, centroid(a)) ||
    contains(a, centroid(b)) ||
    contains(b, a[0]!) ||
    contains(a, b[0]!)
  );
};

const pointToSegment = (p: Point, [a, b]: readonly [Point, Point]): number => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
};

const segmentToSegment = (s: readonly [Point, Point], t: readonly [Point, Point]): number =>
  segmentsCross(s, t)
    ? 0
    : Math.min(pointToSegment(s[0], t), pointToSegment(s[1], t), pointToSegment(t[0], s), pointToSegment(t[1], s));

/**
 * Whether a label's box overlaps a pad's copper by more than touching.
 *
 * @param box - The label's ink box.
 * @param shape - The pad's copper.
 * @returns `true` when they overlap.
 */
const boxOverlapsShape = (box: readonly Point[], shape: Shape): boolean => {
  if (shape.kind === 'polygon') {
    return polygonsOverlap(box, shape.points);
  }
  return contains(box, shape.ends[0]) || edgesOf(box).some((edge) => segmentToSegment(edge, shape.ends) < shape.radius);
};

const labelOf = (element: Element): Label | undefined => {
  const text = stringOf(element, 'text') ?? '';
  const anchor = pointOf(element['anchor_position']) ?? [0, 0];
  const { segments, strokeWidth } = layoutStrokeText(text, numberOf(element, 'font_size', 1), alignmentOf(element));
  if (segments.length === 0) {
    return undefined;
  }
  const xs = segments.flatMap(([a, b]) => [a[0], b[0]]);
  const ys = segments.flatMap(([a, b]) => [a[1], b[1]]);
  const half = strokeWidth / 2;
  // Mirrored as the Gerber exporter mirrors: `is_mirrored` when set, else bottom-side text.
  const mirrored = typeof element['is_mirrored'] === 'boolean' ? element['is_mirrored'] : element['layer'] === 'bottom';
  const mirror = mirrored ? -1 : 1;
  const [left, right] = [Math.min(...xs) - half, Math.max(...xs) + half].map((x) => x * mirror);
  const [bottom, top] = [Math.min(...ys) - half, Math.max(...ys) + half];
  const place = placer(anchor, numberOf(element, 'ccw_rotation'));
  const box = (
    [
      [left!, bottom],
      [right!, bottom],
      [right!, top],
      [left!, top],
    ] as const
  ).map((point) => place(point));
  return {
    element,
    id: stringOf(element, 'pcb_silkscreen_text_id') ?? '',
    text,
    layer: stringOf(element, 'layer') ?? 'top',
    box,
    center: place([(left! + right!) / 2, (bottom + top) / 2]),
  };
};

/**
 * Where a finding is, for its message: two texts can read alike, and hosts merge issues with one message.
 *
 * @param layer - The side.
 * @param center - The board position in millimetres.
 * @returns The side and position in parentheses.
 */
const at = (layer: string, [x, y]: Point): string => `(${layer}, at ${x.toFixed(2)}, ${y.toFixed(2)} mm)`;

const quoted = (text: string): string => JSON.stringify(text.replaceAll('\n', ' '));

const warning = (
  message: string,
  details: { kind: SilkscreenCheckKind; center: Point } & Record<string, unknown>,
): KernelIssue => ({
  message,
  code: 'RUNTIME',
  type: 'runtime',
  severity: 'warning',
  details: {
    producer: 'tscircuit',
    ...details,
    center: centerOf(details.center),
  },
});

const textDetails = (label: Pick<Label, 'id' | 'text' | 'layer'>): Record<string, string> => ({
  pcbSilkscreenTextId: label.id,
  text: label.text,
  layer: label.layer,
});

const overPadIssues = (labels: readonly Label[], circuitJson: readonly Element[]): KernelIssue[] => {
  const pads = circuitJson.flatMap((element) => {
    if (
      (element['type'] !== 'pcb_smtpad' && element['type'] !== 'pcb_plated_hole') ||
      element['is_covered_with_solder_mask'] === true
    ) {
      return [];
    }
    const shape = padShape(element);
    const layers =
      element['type'] === 'pcb_smtpad'
        ? [stringOf(element, 'layer') ?? 'top']
        : Array.isArray(element['layers'])
          ? (element['layers'] as unknown[])
          : ['top', 'bottom'];
    const id = stringOf(element, 'pcb_smtpad_id') ?? stringOf(element, 'pcb_plated_hole_id') ?? '';
    return shape === undefined ? [] : [{ id, shape, layers }];
  });
  return labels.flatMap((label) => {
    const hits = pads.filter((pad) => pad.layers.includes(label.layer) && boxOverlapsShape(label.box, pad.shape));
    if (hits.length === 0) {
      return [];
    }
    const count = hits.length === 1 ? 'an exposed pad' : `${hits.length} exposed pads`;
    return [
      warning(
        `Silkscreen ${quoted(label.text)} ${at(label.layer, label.center)} is printed over ${count}; a fabricator clips silkscreen at mask openings, so part of it will not print.`,
        {
          kind: 'silkscreen-over-pad',
          center: label.center,
          ...textDetails(label),
          pads: hits.map(({ id }) => id),
        },
      ),
    ];
  });
};

const overlapIssues = (labels: readonly Label[]): KernelIssue[] => {
  const issues: KernelIssue[] = [];
  for (const [index, label] of labels.entries()) {
    for (const other of labels.slice(index + 1)) {
      if (other.layer !== label.layer || !polygonsOverlap(label.box, other.box)) {
        continue;
      }
      const center: Point = [(label.center[0] + other.center[0]) / 2, (label.center[1] + other.center[1]) / 2];
      issues.push(
        warning(`Silkscreen ${quoted(label.text)} and ${quoted(other.text)} overlap ${at(label.layer, center)}.`, {
          kind: 'silkscreen-overlap',
          center,
          layer: label.layer,
          texts: [label.text, other.text],
          pcbSilkscreenTextIds: [label.id, other.id],
        }),
      );
    }
  }
  return issues;
};

const textIssues = (element: Element, label: Label | undefined): KernelIssue[] => {
  const text = stringOf(element, 'text') ?? '';
  const fontSize = numberOf(element, 'font_size', 1);
  const anchor = pointOf(element['anchor_position']) ?? [0, 0];
  const layer = stringOf(element, 'layer') ?? 'top';
  const where = {
    center: label?.center ?? anchor,
    ...textDetails({ id: stringOf(element, 'pcb_silkscreen_text_id') ?? '', text, layer }),
  };
  const place = at(layer, where.center);
  const issues: KernelIssue[] = [];
  const { strokeWidth } = layoutStrokeText('', fontSize);
  if (fontSize < minimumTextHeight || strokeWidth < minimumLineWidth) {
    issues.push(
      warning(
        `Silkscreen ${quoted(text)} ${place} is ${round(fontSize)} mm text plotted with a ${round(strokeWidth)} mm line; text under ${minimumTextHeight} mm or a line under ${minimumLineWidth} mm may not print legibly.`,
        {
          kind: 'silkscreen-small-text',
          ...where,
          fontSize,
          lineWidth: round(strokeWidth),
        },
      ),
    );
  }
  const turn = ((numberOf(element, 'ccw_rotation') % 360) + 360) % 360;
  if (Math.abs(turn - 180) < 1e-6) {
    issues.push(
      warning(`Silkscreen ${quoted(text)} ${place} is upside down (rotated 180°).`, {
        kind: 'silkscreen-upside-down',
        ...where,
        ccwRotation: numberOf(element, 'ccw_rotation'),
      }),
    );
  }
  const missing = [...new Set([...text].filter((char) => char.trim() !== '' && glyphSegments(char).length === 0))];
  if (missing.length > 0) {
    issues.push(
      warning(
        `Silkscreen ${quoted(text)} ${place} uses characters the silkscreen font lacks (${missing.map((char) => quoted(char)).join(', ')}); they will not be printed.`,
        { kind: 'silkscreen-missing-glyph', ...where, characters: missing },
      ),
    );
  }
  return issues;
};

/**
 * One small-text warning per side: boards often print every label at one small size, so a warning per text would
 * bury the other checks. A side with several small texts gets a single warning at the smallest, naming them all.
 */
const smallTextSummary = (issues: readonly KernelIssue[]): KernelIssue[] => {
  const bySide = new Map<string, KernelIssue[]>();
  for (const issue of issues) {
    const layer = String((issue.details as { layer?: string }).layer ?? 'top');
    bySide.set(layer, [...(bySide.get(layer) ?? []), issue]);
  }
  return [...bySide].map(([layer, sideIssues]) => {
    if (sideIssues.length === 1) {
      return sideIssues[0]!;
    }
    const detailsOf = (issue: KernelIssue): { text: string; fontSize: number; lineWidth: number; center: Point } => {
      const details = issue.details as {
        text: string;
        fontSize: number;
        lineWidth: number;
        center: { x: number; y: number };
      };
      return { ...details, center: [details.center.x, details.center.y] };
    };
    const smallest = sideIssues.map((issue) => detailsOf(issue)).sort((a, b) => a.fontSize - b.fontSize)[0]!;
    return warning(
      `${sideIssues.length} silkscreen texts on the ${layer} side are under ${minimumTextHeight} mm or plotted with a line under ${minimumLineWidth} mm and may not print legibly; the smallest is ${quoted(smallest.text)} ${at(layer, smallest.center)} at ${round(smallest.fontSize)} mm with a ${smallest.lineWidth} mm line.`,
      {
        kind: 'silkscreen-small-text',
        center: smallest.center,
        layer,
        text: smallest.text,
        fontSize: smallest.fontSize,
        lineWidth: smallest.lineWidth,
        count: sideIssues.length,
        texts: sideIssues.map((issue) => detailsOf(issue).text),
      },
    );
  });
};

const designatorIssues = (circuitJson: readonly Element[], texts: readonly Element[]): KernelIssue[] => {
  const printed = new Set(texts.map((element) => (stringOf(element, 'text') ?? '').trim()));
  const names = new Map(
    circuitJson
      .filter((element) => element['type'] === 'source_component')
      .map((element) => [stringOf(element, 'source_component_id'), stringOf(element, 'name')] as const),
  );
  return circuitJson.flatMap((element) => {
    if (element['type'] !== 'pcb_component') {
      return [];
    }
    const name = names.get(stringOf(element, 'source_component_id'));
    if (name === undefined || name === '' || printed.has(name)) {
      return [];
    }
    return [
      warning(`${name} has no reference designator on the silkscreen.`, {
        kind: 'silkscreen-missing-designator',
        center: pointOf(element['center']) ?? [0, 0],
        components: [name],
        pcbComponentId: stringOf(element, 'pcb_component_id') ?? '',
      }),
    ];
  });
};

/**
 * Checks a settled circuit's silkscreen and reports each problem as a warning with its board position in
 * `details.center`: a label printed over an exposed pad, two labels on one side that overlap, text under
 * {@link minimumTextHeight} or plotted with a line under {@link minimumLineWidth} (one warning per side), upside-down text (`ccw_rotation`
 * 180), characters the stroke font lacks, and a placed component whose name no silkscreen text prints.
 *
 * @param circuitJson - The settled circuit JSON.
 * @returns The warnings, grouped by check.
 */
export const silkscreenIssues = (circuitJson: ReadonlyArray<{ readonly type: string }>): KernelIssue[] => {
  const elements = circuitJson as readonly Element[];
  const texts = elements.filter((element) => element['type'] === 'pcb_silkscreen_text');
  const labelled = texts.map((element) => [element, labelOf(element)] as const);
  const labels = labelled.map(([, label]) => label).filter((label) => label !== undefined);
  const perText = labelled.map(([element, label]) => textIssues(element, label));
  const byKind = (kind: SilkscreenCheckKind): KernelIssue[] =>
    perText.flat().filter((issue) => (issue.details as { kind?: string }).kind === kind);
  return [
    ...overPadIssues(labels, elements),
    ...overlapIssues(labels),
    ...byKind('silkscreen-upside-down'),
    ...byKind('silkscreen-missing-glyph'),
    ...smallTextSummary(byKind('silkscreen-small-text')),
    ...designatorIssues(elements, texts),
  ];
};
