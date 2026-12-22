/**
 * Circular arcs as points, to one real-world tolerance, for every Tau consumer of circuit JSON that draws or records a
 * curve as a polygon: the 3D board (`board-geometry.ts`), the electrical document (`electrical-model.ts`) and the KiCad
 * footprint reader. Consumers that can draw a true arc (an SVG `A` command, a Gerber `G02`/`G03`) do not use it.
 *
 * Every point lies on the true curve and no chord between two points stands more than {@link arcTolerance} off it, so a
 * traced arc is never larger than the true one and loses less than `tolerance × length` of area along it. A full circle
 * takes at least {@link minCircleSegments} sides, the 3D board's long-standing count, so small pads, vias and stroke ends
 * keep the points they had: a 32-gon already meets the tolerance up to a radius of 1.04 mm.
 *
 * A circuit JSON B-rep ring (`brep_shape.outer_ring`, `inner_rings`) is a list of `{ x, y, bulge? }`: the edge from a
 * vertex to the next is straight without a bulge, and otherwise a circular arc whose bulge is `tan(θ / 4)` of its swept
 * angle θ, positive counter-clockwise in the board frame (x right, y up). That is the convention `circuit-json-util`'s
 * `ringPolygon`, `circuit-json-to-gerber` (G03 for a positive bulge) and `circuit-to-svg`'s `ringToPathD` share; a bulge
 * of 1 is a half circle and -1 the half circle on the chord's other side.
 */

/** A point in board millimetres. */
export type ArcPoint = { readonly x: number; readonly y: number };

/**
 * How far, at most, a drawn chord may stand off its true arc: 5 µm. That is the error a 32-gon already gave a 1 mm
 * radius pad, a twentieth of a typical 0.1 mm board-routing tolerance, and five times the electrical document's 1 µm
 * grid, so every curve keeps its shape at any zoom without a large board's outline costing thousands of points.
 */
export const arcTolerance = 0.005;

/** The fewest sides a full circle is drawn with. */
export const minCircleSegments = 32;

/** How finely a curve is traced: the most a chord may stand off its arc, millimetres, and a full circle's fewest sides. */
export type ArcResolution = { readonly tolerance: number; readonly minSegments: number };

/** The shared resolution: {@link arcTolerance} and {@link minCircleSegments}. */
export const arcResolution: ArcResolution = { tolerance: arcTolerance, minSegments: minCircleSegments };

/**
 * The 3D board's resolution for pads, vias, plated holes, their mask openings and trace ends, which a macro view
 * looks at closely and the board's lighting picks out: 1 µm off the arc and at least 64 sides (5.6° per side), so no
 * facet shows in a silhouette or a highlight. It is presentation only; the electrical document and the KiCad reader
 * keep {@link arcResolution}.
 */
export const presentationArcResolution: ArcResolution = { tolerance: 0.001, minSegments: 64 };

/**
 * The number of sides a full circle of `radius` needs for a resolution ({@link arcResolution} by default): at least its
 * fewest sides, and a multiple of four so a circle and a rounded corner stay symmetric about both axes.
 *
 * @param radius - The circle's radius, millimetres.
 * @param resolution - The tolerance and fewest sides.
 * @returns The side count.
 */
export const circleSegmentsFor = (radius: number, resolution: ArcResolution = arcResolution): number => {
  const { tolerance, minSegments } = resolution;
  if (!(radius > tolerance)) {
    return minSegments;
  }
  const step = 2 * Math.acos(1 - tolerance / radius);
  return Math.max(minSegments, 4 * Math.ceil((2 * Math.PI) / step / 4));
};

/**
 * The points of a circular arc after its start, up to and including its end.
 *
 * @param arc - The arc's centre, radius, start angle and signed sweep (radians, positive counter-clockwise).
 * @param resolution - How finely to trace it.
 * @returns The points, the last one at the arc's end.
 */
export const arcPoints = (
  arc: {
    readonly center: ArcPoint;
    readonly radius: number;
    readonly start: number;
    readonly sweep: number;
  },
  resolution: ArcResolution = arcResolution,
): ArcPoint[] => {
  const { center, radius, start, sweep } = arc;
  const steps = Math.max(
    1,
    Math.ceil((Math.abs(sweep) * circleSegmentsFor(radius, resolution)) / (2 * Math.PI) - 1e-9),
  );
  return Array.from({ length: steps }, (_, index) => {
    const angle = start + (sweep * (index + 1)) / steps;
    return { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) };
  });
};

/**
 * A full circle as a counter-clockwise polygon, its first point at angle 0.
 *
 * @param center - The circle's centre.
 * @param radius - Its radius.
 * @returns The polygon's points.
 */
export const circlePoints = (center: ArcPoint, radius: number): ArcPoint[] => {
  const points = arcPoints({ center, radius, start: 0, sweep: 2 * Math.PI });
  // The last point is the first again.
  points.pop();
  return [{ x: center.x + radius, y: center.y }, ...points];
};

/**
 * A rectangle with rounded corners as a counter-clockwise polygon, turned about its centre.
 *
 * @param rect - The centre, the full width and height, the counter-clockwise turn in degrees and the corner radius,
 * clamped to half the shorter side.
 * @param resolution - How finely to trace the corners.
 * @returns The polygon's points; four corners when the radius is 0.
 */
export const roundedRectPoints = (
  rect: {
    readonly center: ArcPoint;
    readonly width: number;
    readonly height: number;
    readonly rotation?: number;
    readonly radius?: number;
  },
  resolution: ArcResolution = arcResolution,
): ArcPoint[] => {
  const { center, width, height, rotation = 0 } = rect;
  const radius = Math.max(0, Math.min(rect.radius ?? 0, width / 2, height / 2));
  const [halfX, halfY] = [width / 2 - radius, height / 2 - radius];
  // Corner centres counter-clockwise from the bottom right, each with the angle its quarter starts at.
  const corners: Array<[number, number, number]> = [
    [halfX, -halfY, -Math.PI / 2],
    [halfX, halfY, 0],
    [-halfX, halfY, Math.PI / 2],
    [-halfX, -halfY, Math.PI],
  ];
  const local = corners.flatMap(([cx, cy, start]): ArcPoint[] =>
    radius > 0
      ? [
          { x: cx + radius * Math.cos(start), y: cy + radius * Math.sin(start) },
          ...arcPoints({ center: { x: cx, y: cy }, radius, start, sweep: Math.PI / 2 }, resolution),
        ]
      : [{ x: cx, y: cy }],
  );
  const turn = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return local.map(({ x, y }) => ({ x: center.x + x * cos - y * sin, y: center.y + x * sin + y * cos }));
};

/**
 * The arc a bulged edge sweeps: its centre, radius, start angle and signed sweep.
 *
 * @param from - The edge's start.
 * @param to - Its end.
 * @param bulge - `tan(θ / 4)` of the swept angle θ, positive counter-clockwise.
 * @returns The arc; `undefined` for a straight or zero-length edge.
 */
export const bulgeArc = (
  from: ArcPoint,
  to: ArcPoint,
  bulge: number,
): { center: ArcPoint; radius: number; start: number; sweep: number } | undefined => {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const chord = Math.hypot(dx, dy);
  if (chord === 0 || bulge === 0 || !Number.isFinite(bulge)) {
    return undefined;
  }
  // The centre lies on the chord's perpendicular bisector, to its left for a positive bulge under a half turn.
  const offset = (1 - bulge * bulge) / (4 * bulge);
  const center = { x: (from.x + to.x) / 2 - dy * offset, y: (from.y + to.y) / 2 + dx * offset };
  return {
    center,
    radius: (chord * (1 + bulge * bulge)) / (4 * Math.abs(bulge)),
    start: Math.atan2(from.y - center.y, from.x - center.x),
    sweep: 4 * Math.atan(bulge),
  };
};

/**
 * A finite number, or `undefined`.
 * @param value - Any value.
 * @returns The value when it is a finite number.
 */
const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/**
 * A circuit JSON B-rep ring as a polygon: its vertices in order, with each bulged edge's arc traced through points on
 * it ({@link arcTolerance}). Entries without a finite `x` and `y` are skipped; the winding is the ring's own.
 *
 * @param vertices - The ring's `vertices`, as circuit JSON holds them.
 * @returns The polygon's points, not repeating the first.
 */
export const ringPoints = (vertices: readonly unknown[]): ArcPoint[] => {
  const ring = vertices.flatMap((vertex) => {
    if (typeof vertex !== 'object' || vertex === null) {
      return [];
    }
    const { x, y, bulge } = vertex as { x?: unknown; y?: unknown; bulge?: unknown };
    const [px, py] = [finite(x), finite(y)];
    return px === undefined || py === undefined ? [] : [{ x: px, y: py, bulge: finite(bulge) ?? 0 }];
  });
  return ring.flatMap((vertex, index): ArcPoint[] => {
    const point = { x: vertex.x, y: vertex.y };
    const arc = bulgeArc(point, ring[(index + 1) % ring.length]!, vertex.bulge);
    // The arc's last point is the next vertex, which that vertex adds itself.
    return arc ? [point, ...arcPoints(arc).slice(0, -1)] : [point];
  });
};

/**
 * Twice the signed area of a polygon: positive when it winds counter-clockwise.
 *
 * @param points - The polygon's points.
 * @returns The shoelace sum.
 */
export const signedArea2 = (points: readonly ArcPoint[]): number => {
  let sum = 0;
  for (const [index, { x, y }] of points.entries()) {
    const next = points[(index + 1) % points.length]!;
    sum += x * next.y - next.x * y;
  }
  return sum;
};

/**
 * A polygon wound counter-clockwise, as a positive fill rule fills it.
 *
 * @param points - The polygon's points, either winding.
 * @returns The same points, reversed when they wound clockwise.
 */
export const counterClockwise = <T extends ArcPoint>(points: readonly T[]): T[] =>
  signedArea2(points) < 0 ? points.toReversed() : [...points];

/** The largest turn between two edges, radians, that a polygon tracing an arc makes at a vertex: 25°. */
const tracedArcMaxTurn = (25 * Math.PI) / 180;

/** The circle through three points, or `undefined` when they are collinear. */
const circleThrough = (a: ArcPoint, b: ArcPoint, c: ArcPoint): { center: ArcPoint; radius: number } | undefined => {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-12) {
    return undefined;
  }
  const [a2, b2, c2] = [a.x ** 2 + a.y ** 2, b.x ** 2 + b.y ** 2, c.x ** 2 + c.y ** 2];
  const center = {
    x: (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d,
    y: (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d,
  };
  return { center, radius: Math.hypot(a.x - center.x, a.y - center.y) };
};

/**
 * A closed polygon with every run of vertices that traces a circular arc in a few straight sides (a pour's clearance
 * around a round pad, which tscircuit writes as a 32-gon without bulges) traced again at a finer resolution. A run is at
 * least three consecutive edges of about one length that turn the same way by about one angle, no more than 25° each,
 * whose vertices all lie on the circle through its ends and its middle to a micrometre or 1% of its radius. A corner,
 * a chamfer or any edge off the run's pattern is kept as it is, and every original vertex at a run's ends stays put.
 *
 * @param points - The polygon's vertices, in either winding, without a closing repeat.
 * @param resolution - How finely to trace the arcs found.
 * @returns The polygon, its traced arcs refined.
 */
export const refineTracedArcs = (points: readonly ArcPoint[], resolution: ArcResolution): ArcPoint[] => {
  const count = points.length;
  if (count < 6) {
    return [...points];
  }
  const at = (index: number): ArcPoint => points[((index % count) + count) % count]!;
  const lengthOf = (index: number): number => Math.hypot(at(index + 1).x - at(index).x, at(index + 1).y - at(index).y);
  // The turn at each vertex: from the edge arriving there to the edge leaving it.
  const turnAt = (index: number): number => {
    const [p, q, r] = [at(index - 1), at(index), at(index + 1)];
    const cross = (q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x);
    const dot = (q.x - p.x) * (r.x - q.x) + (q.y - p.y) * (r.y - q.y);
    return Math.atan2(cross, dot);
  };
  const turns = Array.from({ length: count }, (_, index) => turnAt(index));
  const lengths = Array.from({ length: count }, (_, index) => lengthOf(index));
  // Whether the vertex `index` sits inside an arc-like run: it turns a little, the same way and by about as much as the
  // vertex before it, between two edges of about one length.
  const alike = (index: number): boolean => {
    const [turn, previous] = [turns[index]!, turns[(index - 1 + count) % count]!];
    const [before, after] = [lengths[(index - 1 + count) % count]!, lengths[index]!];
    return (
      Math.abs(turn) > 1e-6 &&
      Math.abs(turn) <= tracedArcMaxTurn &&
      Math.sign(turn) === Math.sign(previous) &&
      Math.abs(turn - previous) <= Math.max(0.035, 0.15 * Math.abs(turn)) &&
      Math.abs(before - after) <= 0.15 * Math.max(before, after) + 0.002
    );
  };
  const flags = Array.from({ length: count }, (_, index) => alike(index));
  if (flags.every(Boolean)) {
    // The whole ring is one traced circle.
    const fit = circleThrough(at(0), at(Math.floor(count / 3)), at(Math.floor((2 * count) / 3)));
    if (!fit || points.some((p) => Math.abs(Math.hypot(p.x - fit.center.x, p.y - fit.center.y) - fit.radius) > 0.002)) {
      return [...points];
    }
    const start = Math.atan2(at(0).y - fit.center.y, at(0).x - fit.center.x);
    const sweep = Math.sign(turns[0]!) * 2 * Math.PI;
    const traced = arcPoints({ ...fit, start, sweep }, resolution);
    traced.pop();
    return [at(0), ...traced];
  }
  // Start the walk at a vertex outside any run, so every run is contiguous in the walk.
  const first = flags.findIndex((flag) => !flag);
  const out: ArcPoint[] = [];
  let index = 0;
  while (index < count) {
    const startIndex = first + index;
    // A run: the vertices after `startIndex` that are alike, up to the vertex where the pattern stops.
    let end = index + 1;
    while (end < count && flags[(first + end) % count]) {
      end++;
    }
    out.push(at(startIndex));
    const inner = end - index - 1;
    if (inner >= 2) {
      const [from, to] = [at(startIndex), at(first + end)];
      const middle = at(first + index + Math.floor((end - index) / 2));
      const fit = circleThrough(from, middle, to);
      const run = Array.from({ length: inner }, (_, step) => at(startIndex + step + 1));
      const tolerance = fit ? Math.max(0.001, 0.01 * fit.radius) : 0;
      if (
        fit &&
        run.every((p) => Math.abs(Math.hypot(p.x - fit.center.x, p.y - fit.center.y) - fit.radius) <= tolerance)
      ) {
        const start = Math.atan2(from.y - fit.center.y, from.x - fit.center.x);
        let sweep = Math.atan2(to.y - fit.center.y, to.x - fit.center.x) - start;
        const direction = Math.sign(turns[(first + index + 1) % count]!);
        if (direction > 0 && sweep <= 0) {
          sweep += 2 * Math.PI;
        } else if (direction < 0 && sweep >= 0) {
          sweep -= 2 * Math.PI;
        }
        const traced = arcPoints({ ...fit, start, sweep }, resolution);
        // The arc's last point is the run's end, which the walk pushes next.
        traced.pop();
        out.push(...traced);
      } else {
        out.push(...run);
      }
    } else {
      for (let step = index + 1; step < end; step++) {
        out.push(at(first + step));
      }
    }
    index = end;
  }
  return out;
};

/**
 * The fewest pieces a curved taper's side is drawn with. A few already meet the tolerance, but turn up to 8° at each
 * joint, which shows as facets up close; 24 keep a teardrop's joints near 2° or less.
 */
const minTaperSteps = 24;

/** A tapered wire of a circuit JSON route: its width runs from `startWidth` to `endWidth` over the segment it starts. */
export type WireTaper = {
  readonly startWidth: number;
  readonly endWidth: number;
  readonly mode: 'linear' | 'quadratic';
};

/**
 * The taper a circuit JSON route point carries (`start_width`, `end_width` and `width_interpolation_mode`, which
 * tscircuit writes for a teardrop), or `undefined` for a wire of one width.
 *
 * @param point - The route point the segment starts at.
 * @returns The taper.
 */
export const wireTaperOf = (point: Readonly<Record<string, unknown>>): WireTaper | undefined => {
  const { start_width: startWidth, end_width: endWidth, width_interpolation_mode: mode } = point;
  return typeof startWidth === 'number' &&
    typeof endWidth === 'number' &&
    startWidth > 0 &&
    endWidth > 0 &&
    (mode === 'linear' || mode === 'quadratic')
    ? { startWidth, endWidth, mode }
    : undefined;
};

/**
 * A tapered wire as a counter-clockwise polygon with round ends, as a wire of one width has. A quadratic taper leaves
 * its narrow end with no slope, `narrow + (wide - narrow) × u²` at the fraction `u` of the way to its wide end:
 * tscircuit's own curve, and the one its Gerber export draws.
 *
 * @param taper - The widths at both ends and the curve between them.
 * @param from - The segment's start.
 * @param to - Its end, apart from the start.
 * @param resolution - How finely to trace the sides and ends.
 * @returns The polygon's points.
 */
// oxlint-disable-next-line eslint/max-params -- a segment's two ends beside its widths and resolution.
export const wireTaperPoints = (
  taper: WireTaper,
  from: ArcPoint,
  to: ArcPoint,
  resolution: ArcResolution = arcResolution,
): ArcPoint[] => {
  const { startWidth, endWidth, mode } = taper;
  const direction = Math.atan2(to.y - from.y, to.x - from.x);
  const [narrow, change] = [Math.min(startWidth, endWidth), Math.abs(endWidth - startWidth)];
  // A chord across 1/n of the parabola `change / 2 × u²` stands `change / 8n²` off it.
  const steps =
    mode === 'linear' ? 1 : Math.max(minTaperSteps, Math.ceil(Math.sqrt(change / (8 * resolution.tolerance))));
  const right: ArcPoint[] = [];
  const left: ArcPoint[] = [];
  for (let step = 0; step <= steps; step++) {
    const along = step / steps;
    const toWide = startWidth <= endWidth ? along : 1 - along;
    const radius = (narrow + change * (mode === 'linear' ? toWide : toWide ** 2)) / 2;
    const [x, y] = [from.x + (to.x - from.x) * along, from.y + (to.y - from.y) * along];
    right.push({ x: x + radius * Math.sin(direction), y: y - radius * Math.cos(direction) });
    left.push({ x: x - radius * Math.sin(direction), y: y + radius * Math.cos(direction) });
  }
  const end = arcPoints(
    { center: to, radius: endWidth / 2, start: direction - Math.PI / 2, sweep: Math.PI },
    resolution,
  );
  const start = arcPoints(
    { center: from, radius: startWidth / 2, start: direction + Math.PI / 2, sweep: Math.PI },
    resolution,
  );
  // Each cap ends on a side's first point, which the side itself supplies.
  return [...right, ...end.slice(0, -1), ...left.toReversed(), ...start.slice(0, -1)];
};
