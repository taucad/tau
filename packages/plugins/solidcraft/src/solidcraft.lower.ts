/**
 * Lowering: rendered SolidCraft Code nodes to Replicad shapes.
 *
 * The beta covers SolidCraft's basic part vocabulary: primitives (`box`, `cylinder`, `cone`, `sphere`, `torus`),
 * sketched solids (`extrude`, `revolve` of `rect`, `roundedRect`, `circle`, `polygon`, `slot`), booleans
 * (`union`/`group`, `difference`/`subtract`, `intersection`/`intersect`), placement (`translate`, `rotate` and every
 * element's `at`/`x`/`y`/`z`), edge finishing (`fillet`, `chamfer` with `edges` selectors), `hole`s and
 * `linearPattern`/`polarPattern`. Each `part` becomes one shape with its PBR material. Assemblies, joints, lofts and
 * native commands fail with a message that names the element.
 */

import type * as Replicad from 'replicad';
import type { Model, ShapeConfig } from '@taucad/replicad/model';
import { where } from '#authoring/element.js';
import type { Node } from '#authoring/element.js';
import { Lin } from '#authoring/params.js';
import { resolveEdges, Sel } from '#authoring/select.js';
import type { ModelEdge, Vec3 } from '#authoring/select.js';
import { resolveMaterial } from '#solidcraft.materials.js';

type Library = typeof Replicad;
type Solid = Replicad.Shape3D;
type Drawing = Replicad.Drawing;

/** A cut that needs the body it goes into: a hole drills through that body's extent. */
type Tool = (target: Solid | undefined) => Solid;

/** What a node leaves: solids that join, and tools that cut whatever they end up in. */
type Lowered = { solids: Solid[]; tools: Tool[] };

type Context = Readonly<{
  r: Library;
  /** Holes and other tools by element id, for `linearPattern seed`. */
  tools: Map<string, Tool>;
}>;

class SolidcraftLoweringError extends Error {
  public override name = 'SolidcraftLoweringError';
}

const fail = (node: Node, message: string): never => {
  throw new SolidcraftLoweringError(`<${node.tag}>${where(node.source)}: ${message}`);
};

// -- props ----------------------------------------------------------------------------------------

const scalar = (value: unknown): number | undefined => {
  if (value instanceof Lin) {
    return value.v;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  return undefined;
};

const numberProperty = (node: Node, ...keys: string[]): number | undefined => {
  for (const key of keys) {
    const raw = node.props[key];
    if (raw === undefined) {
      continue;
    }
    const value = scalar(raw);
    if (value === undefined) {
      fail(node, `${key} must be a finite number.`);
    }
    return value;
  }
  return undefined;
};

const required = (node: Node, label: string, ...keys: string[]): number =>
  numberProperty(node, ...keys) ?? fail(node, `${label} is required (${keys.join(' or ')}).`);

const vec3 = (node: Node, key: string): Vec3 | undefined => {
  const raw = node.props[key];
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length !== 3) {
    return fail(node, `${key} must be [x, y, z].`);
  }
  return raw.map((value: unknown) => scalar(value) ?? fail(node, `${key} must hold numbers.`)) as Vec3;
};

const vec2 = (node: Node, key: string): [number, number] | undefined => {
  const raw = node.props[key];
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length !== 2) {
    return fail(node, `${key} must be [x, y].`);
  }
  return raw.map((value: unknown) => scalar(value) ?? fail(node, `${key} must hold numbers.`)) as [number, number];
};

/** `at` plus `x`, `y`, `z`. */
const placement = (node: Node): Vec3 => {
  const at = vec3(node, 'at') ?? [0, 0, 0];
  return [
    at[0] + (numberProperty(node, 'x') ?? 0),
    at[1] + (numberProperty(node, 'y') ?? 0),
    at[2] + (numberProperty(node, 'z') ?? 0),
  ];
};

const isZero = (v: Vec3): boolean => v[0] === 0 && v[1] === 0 && v[2] === 0;

const radius = (node: Node, label = 'radius'): number => {
  const r = numberProperty(node, 'r', 'radius');
  if (r !== undefined) {
    return r;
  }
  const d = numberProperty(node, 'd', 'diameter');
  return d === undefined ? fail(node, `${label} is required (r, radius, d or diameter).`) : d / 2;
};

// -- shape helpers --------------------------------------------------------------------------------

const moved = (solid: Solid, offset: Vec3): Solid => (isZero(offset) ? solid : solid.translate(offset));

const movedTool =
  (tool: Tool, offset: Vec3): Tool =>
  (target) =>
    moved(tool(target === undefined ? undefined : moved(target.clone(), [-offset[0], -offset[1], -offset[2]])), offset);

/** A tool turned about an axis through the origin. */
const rotatedTool =
  (tool: Tool, angle: number, axis: Vec3): Tool =>
  (target) =>
    tool(target === undefined ? undefined : target.clone().rotate(-angle, [0, 0, 0], axis)).rotate(
      angle,
      [0, 0, 0],
      axis,
    );

const unionAll = (solids: readonly Solid[]): Solid | undefined => {
  let body: Solid | undefined;
  for (const solid of solids) {
    body = body ? body.fuse(solid) : solid;
  }
  return body;
};

/** Joins a lowered group into one body and cuts its tools from it. */
const collapse = (lowered: Lowered): Solid | undefined => {
  const body = unionAll(lowered.solids);
  if (!body) {
    return undefined;
  }
  let cut = body;
  for (const tool of lowered.tools) {
    cut = cut.cut(tool(cut));
  }
  return cut;
};

const merge = (parts: readonly Lowered[]): Lowered => ({
  solids: parts.flatMap(({ solids }) => solids),
  tools: parts.flatMap(({ tools }) => tools),
});

const solidOnly = (solid: Solid): Lowered => ({ solids: [solid], tools: [] });

const bounds = (solid: Solid): [Vec3, Vec3] => {
  const [min, max] = solid.boundingBox.bounds;
  return [
    [min[0], min[1], min[2]],
    [max[0], max[1], max[2]],
  ];
};

// -- primitives -----------------------------------------------------------------------------------

function box(node: Node, { r }: Context): Solid {
  const { size } = node.props;
  let dims: Vec3;
  if (size === undefined) {
    dims = [
      required(node, 'width', 'w', 'width'),
      required(node, 'depth', 'd', 'depth'),
      required(node, 'height', 'h', 'height'),
    ];
  } else if (Array.isArray(size)) {
    dims = vec3(node, 'size')!;
  } else {
    const side = scalar(size) ?? fail(node, 'size must be a number or [x, y, z].');
    dims = [side, side, side];
  }
  if (dims.some((value) => value <= 0)) {
    fail(node, 'every box dimension must be positive.');
  }
  const { center } = node.props;
  const centered: [boolean, boolean, boolean] = Array.isArray(center)
    ? [Boolean(center[0]), Boolean(center[1]), Boolean(center[2])]
    : [center === true, center === true, center === true];
  const at = placement(node);
  const lo = dims.map((dim, i) => at[i]! - (centered[i] ? dim / 2 : 0)) as Vec3;
  return r.makeBox(lo, [lo[0] + dims[0], lo[1] + dims[1], lo[2] + dims[2]]);
}

function cylinder(node: Node, { r }: Context): Solid {
  const rad = radius(node);
  const h = required(node, 'height', 'h', 'height');
  const at = placement(node);
  const z = node.props['center'] === true ? -h / 2 : 0;
  return r.makeCylinder(rad, h, [at[0], at[1], at[2] + z], [0, 0, 1]);
}

/** Revolves an XZ profile (x the radius, y the height) about Z. */
const revolveProfile = (context: Context, points: ReadonlyArray<[number, number]>, angle = 360): Solid => {
  const pen = context.r.draw(points[0]);
  for (const point of points.slice(1)) {
    pen.lineTo(point);
  }
  const sketch = pen.close().sketchOnPlane('XZ') as Replicad.Sketch;
  return sketch.revolve([0, 0, 1], { origin: [0, 0, 0], angle });
};

function cone(node: Node, context: Context): Solid {
  const r1 =
    numberProperty(node, 'r1') ??
    (numberProperty(node, 'd1') === undefined ? undefined : numberProperty(node, 'd1')! / 2);
  const r2 =
    numberProperty(node, 'r2') ?? (numberProperty(node, 'd2') === undefined ? 0 : numberProperty(node, 'd2')! / 2);
  if (r1 === undefined) {
    fail(node, 'r1 or d1 is required.');
  }
  const h = required(node, 'height', 'h', 'height');
  const points: Array<[number, number]> = [[0, 0], [r1!, 0], ...(r2 > 0 ? [[r2, h] as [number, number]] : []), [0, h]];
  const solid = revolveProfile(context, points);
  const at = placement(node);
  return moved(solid, [at[0], at[1], at[2] - (node.props['center'] === true ? h / 2 : 0)]);
}

function sphere(node: Node, { r }: Context): Solid {
  return moved(r.makeSphere(radius(node)), placement(node));
}

function torus(node: Node, context: Context): Solid {
  const major = required(node, 'major radius', 'R');
  const minor = required(node, 'minor radius', 'r');
  if (minor >= major) {
    fail(node, 'r must be smaller than R.');
  }
  const ring = context.r.drawCircle(minor).translate(major, 0).sketchOnPlane('XZ') as Replicad.Sketch;
  return moved(ring.revolve([0, 0, 1], { origin: [0, 0, 0] }), placement(node));
}

// -- sketches -------------------------------------------------------------------------------------

function profile(node: Node, { r }: Context): Drawing {
  const at = vec2(node, 'at') ?? [0, 0];
  const offset: [number, number] = [at[0] + (numberProperty(node, 'x') ?? 0), at[1] + (numberProperty(node, 'y') ?? 0)];
  let drawing: Drawing;
  switch (node.tag) {
    case 'rect':
    case 'roundedRect': {
      const { size } = node.props;
      const [w, h] = Array.isArray(size)
        ? vec2(node, 'size')!
        : size === undefined
          ? [required(node, 'width', 'w', 'width'), required(node, 'height', 'h', 'height')]
          : [scalar(size) ?? fail(node, 'size must be a number or [w, h].'), scalar(size)!];
      const corner = node.tag === 'roundedRect' ? required(node, 'corner radius', 'r', 'radius') : 0;
      drawing = corner > 0 ? r.drawRoundedRectangle(w, h, corner) : r.drawRectangle(w, h);
      if (node.props['center'] === false) {
        drawing = drawing.translate(w / 2, h / 2);
      }
      break;
    }
    case 'circle': {
      drawing = r.drawCircle(radius(node));
      break;
    }
    case 'slot': {
      const length = required(node, 'length', 'length');
      const width = required(node, 'width', 'width');
      drawing = r.drawRoundedRectangle(length, width, width / 2 - 1e-6);
      break;
    }
    case 'polygon': {
      const { points } = node.props;
      if (!Array.isArray(points) || points.length < 3) {
        return fail(node, 'points must list at least three [x, y] points.');
      }
      const xy = points.map((point: unknown) => {
        if (!Array.isArray(point) || point.length !== 2) {
          return fail(node, 'each point must be [x, y].');
        }
        return [scalar(point[0]) ?? fail(node, 'points must hold numbers.'), scalar(point[1])!] as [number, number];
      });
      const pen = r.draw(xy[0]);
      for (const point of xy.slice(1)) {
        pen.lineTo(point);
      }
      drawing = pen.close();
      break;
    }
    default: {
      return fail(node, 'is not a 2D shape: use rect, roundedRect, circle, polygon or slot.');
    }
  }
  return offset[0] === 0 && offset[1] === 0 ? drawing : drawing.translate(offset[0], offset[1]);
}

const profiles = (node: Node, context: Context): Drawing[] => {
  if (node.children.length === 0) {
    fail(node, 'needs at least one 2D shape inside it.');
  }
  return node.children.map((child) => profile(child, context));
};

function extrude(node: Node, context: Context): Solid {
  const distance = required(node, 'height', 'h', 'height', 'distance');
  if (numberProperty(node, 'draft')) {
    fail(node, 'draft is not supported in the Tau beta yet.');
  }
  const plane = (node.props['plane'] as string | undefined) ?? 'XY';
  if (!['XY', 'XZ', 'YZ'].includes(plane)) {
    fail(node, 'plane must be "XY", "XZ" or "YZ".');
  }
  // Replicad's XZ plane faces -Y; SolidCraft extrudes XZ sketches towards +Y.
  const signed = plane === 'XZ' ? -distance : distance;
  const solids = profiles(node, context).map((drawing) => {
    const sketch = drawing.sketchOnPlane(plane as Replicad.PlaneName) as Replicad.Sketch;
    return sketch.extrude(signed);
  });
  return moved(unionAll(solids)!, placement(node));
}

function revolve(node: Node, context: Context): Solid {
  const angle = numberProperty(node, 'angle') ?? 360;
  const solids = profiles(node, context).map((drawing) => {
    const sketch = drawing.sketchOnPlane('XZ') as Replicad.Sketch;
    return sketch.revolve([0, 0, 1], { origin: [0, 0, 0], angle });
  });
  return moved(unionAll(solids)!, placement(node));
}

// -- holes ----------------------------------------------------------------------------------------

/** ISO 273 clearance holes: close, normal and loose fits. */
const clearance: Readonly<Record<string, readonly [number, number, number]>> = {
  'm1.6': [1.7, 1.8, 2],
  m2: [2.2, 2.4, 2.6],
  'm2.5': [2.7, 2.9, 3.1],
  m3: [3.2, 3.4, 3.6],
  m4: [4.3, 4.5, 4.8],
  m5: [5.3, 5.5, 5.8],
  m6: [6.4, 6.6, 7],
  m8: [8.4, 9, 10],
  m10: [10.5, 11, 12],
  m12: [13, 13.5, 14.5],
  m16: [17, 17.5, 18.5],
  m20: [21, 22, 24],
};

const holeDiameter = (node: Node): number => {
  const d = numberProperty(node, 'd', 'diameter');
  if (d !== undefined) {
    return d;
  }
  const { size } = node.props;
  if (typeof size !== 'string') {
    return fail(node, 'needs d, diameter or a screw size such as size="M3".');
  }
  const row = clearance[size.trim().toLowerCase()];
  if (!row) {
    return fail(node, `unknown screw size "${size}".`);
  }
  const fit = (node.props['fit'] as string | undefined) ?? 'normal';
  const fits: Readonly<Record<string, 0 | 1 | 2>> = { close: 0, normal: 1, loose: 2 };
  const index = fits[fit];
  return index === undefined ? fail(node, 'fit must be "close", "normal" or "loose".') : row[index];
};

const unit = (v: Vec3): Vec3 => {
  const length = Math.hypot(...v);
  return [v[0] / length, v[1] / length, v[2] / length];
};

/** A hole along local -Z from the origin, then turned to its direction and moved to its position. */
function hole(node: Node, context: Context): Tool {
  const { r } = context;
  const d = holeDiameter(node);
  const depth = numberProperty(node, 'depth');
  const at = placement(node);
  const given = vec3(node, 'direction');
  const counterbore = node.props['counterbore'] as { d?: unknown; depth?: unknown } | undefined;
  const countersink = node.props['countersink'] as { d?: unknown; angle?: unknown } | undefined;
  if (node.props['head'] !== undefined) {
    fail(node, 'head recesses are not supported in the Tau beta yet; use counterbore or countersink.');
  }
  return (target) => {
    let reach = depth;
    let direction: Vec3 = given ? unit(given) : [0, 0, -1];
    let size = 100;
    if (target) {
      const [lo, hi] = bounds(target);
      size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1);
      // Drill into the body: up from its bottom face, down from anywhere else.
      if (!given && Math.abs(at[2] - lo[2]) < 1e-6 * size + 1e-7) {
        direction = [0, 0, 1];
      }
    }
    reach ??= size * 4;
    const lead = size * 1e-3 + 0.01;
    let tool: Solid = r.makeCylinder(d / 2, reach + lead, [0, 0, -reach], [0, 0, 1]);
    if (counterbore) {
      const boreD = scalar(counterbore.d) ?? fail(node, 'counterbore needs d.');
      const boreDepth = scalar(counterbore.depth) ?? fail(node, 'counterbore needs depth.');
      tool = tool.fuse(r.makeCylinder(boreD / 2, boreDepth + lead, [0, 0, -boreDepth], [0, 0, 1]));
    }
    if (countersink) {
      const sinkD = scalar(countersink.d) ?? fail(node, 'countersink needs d.');
      const angle = scalar(countersink.angle) ?? 90;
      const drop = (sinkD / 2 - d / 2) / Math.tan(((angle / 2) * Math.PI) / 180);
      if (drop > 0) {
        const sink = revolveProfile(context, [
          [0, -drop],
          [d / 2, -drop],
          [sinkD / 2, 0],
          [sinkD / 2, lead],
          [0, lead],
        ]);
        tool = tool.fuse(sink);
      }
    }
    // Turn local -Z onto the direction.
    const down: Vec3 = [0, 0, -1];
    const dot = down[0] * direction[0] + down[1] * direction[1] + down[2] * direction[2];
    if (dot < 1 - 1e-12) {
      const axis: Vec3 =
        dot < -1 + 1e-12
          ? [1, 0, 0]
          : [
              down[1] * direction[2] - down[2] * direction[1],
              down[2] * direction[0] - down[0] * direction[2],
              down[0] * direction[1] - down[1] * direction[0],
            ];
      tool = tool.rotate((Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI, [0, 0, 0], axis);
    }
    return moved(tool, at);
  };
}

// -- finishing ------------------------------------------------------------------------------------

const edgeRecords = (solid: Solid): { list: ModelEdge[]; edges: Replicad.Edge[] } => {
  const { edges } = solid;
  const list = edges.map((edge, index): ModelEdge => {
    const start = edge.startPoint;
    const end = edge.endPoint;
    const mid = edge.pointAt(0.5);
    return {
      index,
      start: [start.x, start.y, start.z],
      end: [end.x, end.y, end.z],
      mid: [mid.x, mid.y, mid.z],
      length: edge.length,
    };
  });
  return { list, edges };
};

function finish(node: Node, context: Context, kind: 'fillet' | 'chamfer'): Lowered {
  const size =
    kind === 'fillet' ? required(node, 'radius', 'radius', 'r') : required(node, 'distance', 'distance', 'd');
  const inner = lowerAll(node.children, context);
  const body = unionAll(inner.solids) ?? fail(node, `needs a solid inside it.`);
  const sel = node.props['edges'];
  if (sel !== undefined && !(sel instanceof Sel)) {
    fail(node, 'edges must be a selector such as edges.vertical().');
  }
  const { list, edges } = edgeRecords(body);
  const chosen = resolveEdges(sel as Sel | undefined, list).map(({ index }) => edges[index]!);
  if (chosen.length === 0) {
    fail(node, 'its edges selector chose no edge.');
  }
  const filter = (finder: Replicad.EdgeFinder) =>
    finder.when(({ element }) => chosen.some((edge) => edge.isSame(element)));
  const finished = kind === 'fillet' ? body.fillet(size, filter) : body.chamfer(size, filter);
  return { solids: [moved(finished, placement(node))], tools: inner.tools };
}

// -- patterns and placement -----------------------------------------------------------------------

function linearPattern(node: Node, context: Context): Lowered {
  const count = Math.round(required(node, 'count', 'count'));
  const step = vec3(node, 'step') ?? [
    numberProperty(node, 'dx') ?? 0,
    numberProperty(node, 'dy') ?? 0,
    numberProperty(node, 'dz') ?? 0,
  ];
  const count2 = Math.round(numberProperty(node, 'count2') ?? 1);
  const step2 = vec3(node, 'step2') ?? [0, 0, 0];
  if (count < 1 || count2 < 1) {
    fail(node, 'count must be at least 1.');
  }
  const { seed } = node.props;
  let base: Lowered;
  let skipFirst = false;
  if (typeof seed === 'string') {
    const tool = context.tools.get(seed) ?? fail(node, `no earlier hole has id "${seed}".`);
    base = { solids: [], tools: [tool] };
    skipFirst = true;
  } else {
    base = lowerAll(node.children, context);
  }
  const copies: Lowered[] = [];
  for (let j = 0; j < count2; j++) {
    for (let i = 0; i < count; i++) {
      if (skipFirst && i === 0 && j === 0) {
        continue;
      }
      const offset: Vec3 = [step[0] * i + step2[0] * j, step[1] * i + step2[1] * j, step[2] * i + step2[2] * j];
      copies.push({
        solids: base.solids.map((solid) => moved(solid.clone(), offset)),
        tools: base.tools.map((tool) => movedTool(tool, offset)),
      });
    }
  }
  return offsetLowered(merge(copies), placement(node));
}

const axisVector = (node: Node, axis: unknown): Vec3 => {
  if (axis === undefined || axis === 'z') {
    return [0, 0, 1];
  }
  if (axis === 'x') {
    return [1, 0, 0];
  }
  if (axis === 'y') {
    return [0, 1, 0];
  }
  return vec3(node, 'axis') ?? fail(node, 'axis must be "x", "y", "z" or [x, y, z].');
};

function polarPattern(node: Node, context: Context): Lowered {
  const count = Math.round(required(node, 'count', 'count'));
  const total = numberProperty(node, 'angle') ?? 360;
  const axis = axisVector(node, node.props['axis']);
  const out = numberProperty(node, 'radius') ?? 0;
  const base = offsetLowered(lowerAll(node.children, context), [out, 0, 0]);
  const stepAngle = Math.abs(total - 360) < 1e-9 ? total / count : count > 1 ? total / (count - 1) : 0;
  const copies: Lowered[] = [];
  for (let i = 0; i < count; i++) {
    const angle = stepAngle * i;
    copies.push({
      solids: base.solids.map((solid) => (angle === 0 ? solid.clone() : solid.clone().rotate(angle, [0, 0, 0], axis))),
      tools: base.tools.map((tool) => (angle === 0 ? tool : rotatedTool(tool, angle, axis))),
    });
  }
  return offsetLowered(merge(copies), placement(node));
}

const offsetLowered = (lowered: Lowered, offset: Vec3): Lowered =>
  isZero(offset)
    ? lowered
    : {
        solids: lowered.solids.map((solid) => moved(solid, offset)),
        tools: lowered.tools.map((tool) => movedTool(tool, offset)),
      };

function rotate(node: Node, context: Context): Lowered {
  let lowered = lowerAll(node.children, context);
  const turn = (angle: number, axis: Vec3) => {
    if (angle !== 0) {
      lowered = {
        solids: lowered.solids.map((solid) => solid.rotate(angle, [0, 0, 0], axis)),
        tools: lowered.tools.map((tool) => rotatedTool(tool, angle, axis)),
      };
    }
  };
  const angle = numberProperty(node, 'angle');
  if (angle !== undefined) {
    turn(angle, axisVector(node, node.props['axis']));
    return lowered;
  }
  const by = vec3(node, 'by') ?? [
    numberProperty(node, 'x') ?? 0,
    numberProperty(node, 'y') ?? 0,
    numberProperty(node, 'z') ?? 0,
  ];
  turn(by[0], [1, 0, 0]);
  turn(by[1], [0, 1, 0]);
  turn(by[2], [0, 0, 1]);
  return lowered;
}

function translate(node: Node, context: Context): Lowered {
  const by = vec3(node, 'by') ?? [0, 0, 0];
  const at = placement(node);
  return offsetLowered(lowerAll(node.children, context), [by[0] + at[0], by[1] + at[1], by[2] + at[2]]);
}

// -- booleans -------------------------------------------------------------------------------------

function difference(node: Node, context: Context): Lowered {
  const [first, ...rest] = node.children;
  if (!first) {
    return fail(node, 'needs a body to cut from as its first child.');
  }
  const target = collapse(lowerOne(first, context)) ?? fail(node, 'its first child must be a solid.');
  const cutters = lowerAll(rest, context);
  let body = target;
  for (const solid of cutters.solids) {
    body = body.cut(solid);
  }
  for (const tool of cutters.tools) {
    body = body.cut(tool(body));
  }
  return offsetLowered(solidOnly(body), placement(node));
}

function intersection(node: Node, context: Context): Lowered {
  const bodies = node.children.map(
    (child) => collapse(lowerOne(child, context)) ?? fail(node, 'every child must be a solid.'),
  );
  const [first, ...rest] = bodies;
  if (!first) {
    return fail(node, 'needs at least one solid.');
  }
  let body = first;
  for (const solid of rest) {
    body = body.intersect(solid);
  }
  return offsetLowered(solidOnly(body), placement(node));
}

function union(node: Node, context: Context): Lowered {
  const body = collapse(lowerAll(node.children, context));
  return body ? offsetLowered(solidOnly(body), placement(node)) : { solids: [], tools: [] };
}

// -- dispatch -------------------------------------------------------------------------------------

const unsupported = new Map<string, string>([
  ['assembly', 'assemblies'],
  ['component', 'assembly components'],
  ['revolute', 'joints'],
  ['linkedDesign', 'linked designs'],
  ['native', 'native SolidCraft commands'],
  ['op', 'profile operations'],
  ['loft', 'lofts'],
  ['section', 'loft sections'],
]);

function lowerOne(node: Node, context: Context): Lowered {
  switch (node.tag) {
    case 'box': {
      return solidOnly(box(node, context));
    }
    case 'cylinder': {
      return solidOnly(cylinder(node, context));
    }
    case 'cone': {
      return solidOnly(cone(node, context));
    }
    case 'sphere': {
      return solidOnly(sphere(node, context));
    }
    case 'torus': {
      return solidOnly(torus(node, context));
    }
    case 'extrude': {
      return solidOnly(extrude(node, context));
    }
    case 'revolve': {
      return solidOnly(revolve(node, context));
    }
    case 'group':
    case 'union': {
      return union(node, context);
    }
    case 'difference':
    case 'subtract': {
      return difference(node, context);
    }
    case 'intersection':
    case 'intersect': {
      return intersection(node, context);
    }
    case 'translate': {
      return translate(node, context);
    }
    case 'rotate': {
      return rotate(node, context);
    }
    case 'fillet': {
      return finish(node, context, 'fillet');
    }
    case 'chamfer': {
      return finish(node, context, 'chamfer');
    }
    case 'hole': {
      const tool = hole(node, context);
      const { id } = node.props;
      if (typeof id === 'string') {
        context.tools.set(id, tool);
      }
      return { solids: [], tools: [tool] };
    }
    case 'linearPattern': {
      return linearPattern(node, context);
    }
    case 'polarPattern': {
      return polarPattern(node, context);
    }
    case 'part': {
      return fail(node, 'parts cannot be nested; put a part at the top of the model.');
    }
    case 'rect':
    case 'roundedRect':
    case 'circle':
    case 'polygon':
    case 'slot': {
      return fail(node, 'a 2D shape belongs inside <extrude> or <revolve>.');
    }
    default: {
      const what = unsupported.get(node.tag);
      return fail(
        node,
        what ? `${what} are not supported in the Tau beta of SolidCraft Code yet.` : 'is not a SolidCraft element.',
      );
    }
  }
}

function lowerAll(nodes: readonly Node[], context: Context): Lowered {
  return merge(nodes.map((node) => lowerOne(node, context)));
}

/**
 * Lower a rendered model to Replicad shapes, one per part, each with its PBR material.
 * @param r - The Replicad library the kernel runs.
 * @param nodes - The model's rendered nodes.
 * @returns A Replicad model.
 */
export function lowerModel(r: Library, nodes: readonly Node[]): Model {
  const context: Context = { r, tools: new Map() };
  const shapes: ShapeConfig[] = [];
  const loose: Node[] = [];
  for (const node of nodes) {
    if (node.tag !== 'part') {
      loose.push(node);
      continue;
    }
    const body = collapse(lowerAll(node.children, context));
    if (!body) {
      fail(node, 'has no solid.');
    }
    const name = (node.props['name'] as string | undefined) ?? (node.props['id'] as string | undefined);
    const material = resolveMaterial(node.props['material']);
    shapes.push({
      shape: moved(body!, placement(node)),
      ...(name ? { name } : {}),
      ...(material ? { material } : {}),
    } as ShapeConfig);
  }
  if (loose.length > 0) {
    const body = collapse(lowerAll(loose, context));
    if (body) {
      shapes.push({ shape: body } as ShapeConfig);
    }
  }
  return { shapes };
}
