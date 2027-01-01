/**
 * Replicad operations in the lift's rule vocabulary (charter W33, I5: the lift names no kernel).
 *
 * The lift interprets a stack machine, so the stream is written in dependency order from each delivered shape, not in
 * call order, and a value used twice is written twice. An operation is mapped only for the argument forms its rule
 * covers. Every other form, and every operation without a rule, is written under a name the rule table does not hold,
 * with every parameter that reaches it: the lift then leaves those parameters at most `first-order` (D27).
 *
 * @internal
 */
import type { LiftRuleName, LiftScriptGuard, TracedOperation as LiftOperation } from '@taucad/brep-lift-core';
import type { ScalarReason } from '@taucad/scalar-core';
import { Scalar, nodeOf } from '@taucad/scalar-core/tracer';
import type { ScalarNode } from '@taucad/scalar-core/tracer';
import type { Origins } from '#tracer/object-origins.js';

/** One finder clause the replay resolved: its name and its arguments as user code passed them. @internal */
export type TracedClause = { readonly op: string; readonly args: unknown[] };

/**
 * One edge a finder asked a callback of the script about: where its middle is, what the callback said, and the values
 * that stay above zero while the tests that led there have their outcome.
 * @internal
 */
export type AskedEdge = { point?: readonly number[]; kept?: boolean; readonly tests: ScalarNode[] };

/** One operation of the replay, as user code called it. @internal */
export type TracedOperation = {
  readonly op: string;
  readonly receiver: unknown;
  readonly args: readonly unknown[];
  result?: unknown;
  /** Finder clauses resolved while the operation ran, in order. */
  readonly clauses: TracedClause[];
  /** Parameters of what its callbacks returned. */
  readonly returned?: Set<number>;
  /** Library objects its callbacks returned. */
  readonly handed?: unknown[];
  /** Whether its callback is known to keep nothing of what the library answered it. */
  readonly isQuiet?: boolean;
  /** The edges a `when` asked its callback about, while all the callback did was test their middles. */
  asked?: AskedEdge[] | undefined;
  /** Filters its finder held once the callback returned; undefined when the callback did not return that finder. */
  filters?: number;
};

/** What the lift reads of a Replicad trace. Nothing in it is a shape. @internal */
export type ReplicadLiftStream = {
  readonly operations: readonly LiftOperation[];
  readonly guards: readonly LiftScriptGuard[];
  /** Parameter pointers by the tracer's index. */
  readonly parameters: readonly string[];
  /** Parameters whose dependence the stream cannot carry: the level they may have at most, and why. */
  readonly limits: ReadonlyArray<
    Readonly<{
      pointer: string;
      level: 'first-order' | 'structural';
      reason: ScalarReason;
      detail: string;
      /** The parameter reaches something beside the shapes, which says nothing of the shapes themselves. */
      isBeside?: true;
    }>
  >;
  /** Parameters behind a test of the script that only a lift can hold: structural unless one makes them exact. */
  readonly held: ReadonlySet<string>;
};

/** The names this module writes, and the rule each stands for. @internal */
export const replicadLiftRules: ReadonlyMap<string, LiftRuleName> = new Map<string, LiftRuleName>([
  ['draw', 'draw'],
  ['Pen.lineTo', 'pen.lineTo'],
  ['Pen.line', 'pen.line'],
  ['Pen.hLine', 'pen.hLine'],
  ['Pen.vLine', 'pen.vLine'],
  ['Pen.hLineTo', 'pen.hLineTo'],
  ['Pen.vLineTo', 'pen.vLineTo'],
  ['Pen.tangentArc', 'pen.tangentArc'],
  ['Pen.tangentArcTo', 'pen.tangentArcTo'],
  ['Pen.threePointsArcTo', 'pen.threePointsArcTo'],
  ['Pen.sagittaArc', 'pen.sagittaArc'],
  ['Pen.movePointerTo', 'pen.moveTo'],
  ['Pen.bezierCurveTo', 'pen.bezierTo'],
  ['Pen.close', 'pen.close'],
  ['Pen.closeWithMirror', 'pen.closeWithMirror'],
  ['Drawing.mirror', 'drawing.mirror'],
  ['Drawing.mirror in a line', 'drawing.mirrorInLine'],
  ['Drawing.translate', 'drawing.translate'],
  ['Drawing.fuse', 'drawing.fuse'],
  ['Drawing.cut', 'drawing.cut'],
  ['Drawing.scale', 'drawing.scale'],
  ['Drawing.offset', 'drawing.offset'],
  ['drawRectangle', 'drawing.rectangle'],
  ['drawRoundedRectangle', 'drawing.roundedRectangle'],
  ['drawCircle', 'drawing.circle'],
  ['Drawing.sketchOnPlane', 'sketch.onPlane'],
  ['Sketch.extrude', 'solid.extrude'],
  ['Sketch.revolve', 'solid.revolve'],
  ['Shape.shell', 'solid.shell'],
  ['Shape.fillet', 'solid.fillet'],
  ['Shape.chamfer', 'solid.chamfer'],
  ['Shape.translate', 'solid.translate'],
  ['Shape.rotate', 'solid.rotate'],
  ['Shape.mirror', 'solid.mirror'],
  ['Shape.fuse', 'solid.fuse'],
  ['Shape.cut', 'solid.cut'],
  ['Shape.intersect', 'solid.intersect'],
  ['makeCompound', 'solid.group'],
  ['makeSphere', 'solid.sphere'],
  ['FaceFinder.inPlane', 'faces.inPlane'],
  ['FaceFinder.parallelTo', 'faces.parallelTo'],
  ['FaceFinder.inBox', 'faces.inBox'],
  ['EdgeFinder.inPlane', 'edges.inPlane'],
  ['EdgeFinder.inDirection', 'edges.inDirection'],
  ['EdgeFinder.parallelTo', 'edges.parallelTo'],
  ['EdgeFinder.inBox', 'edges.inBox'],
  ['EdgeFinder.ofLength', 'edges.ofLength'],
  ['EdgeFinder.ofCurveType', 'edges.ofCurveType'],
  ['EdgeFinder.when', 'edges.when'],
]);

/** Operations the stream holds at most; past it the rest is one operation with no rule. */
const operationLimit = 4096;
/** Depth of the shape graph the walk follows at most. */
const depthLimit = 1024;

type Value = Scalar | number;
const isValue = (value: unknown): value is Value => typeof value === 'number' || value instanceof Scalar;
const isPoint = (value: unknown, length: number): value is readonly Value[] =>
  Array.isArray(value) && value.length === length && value.every((item) => isValue(item));
const isConstant = (value: unknown, expected: readonly number[]): boolean =>
  Array.isArray(value) && value.length === expected.length && expected.every((item, index) => value[index] === item);
const isObject = (value: unknown): value is WeakKey => typeof value === 'object' && value !== null;
const isPlain = (value: WeakKey): boolean => {
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

/** Every scalar in a value: arrays and plain objects, as the seam resolves them. */
const scalarsIn = (value: unknown, into: Set<number>, depth = 0): void => {
  const traced = nodeOf(value);
  if (traced) {
    for (const index of traced.parameters) {
      into.add(index);
    }
  } else if (depth <= 6 && isObject(value) && (Array.isArray(value) || isPlain(value))) {
    for (const item of Object.values(value)) {
      scalarsIn(item, into, depth + 1);
    }
  }
};

/** Objects an argument holds by reference: the shapes, sketches and pens an operation reads. */
const objectsIn = (value: unknown, into: Set<unknown>, depth = 0): void => {
  if (!isObject(value) || value instanceof Scalar || depth > 6) {
    return;
  }
  if (Array.isArray(value) || isPlain(value)) {
    for (const item of Object.values(value)) {
      objectsIn(item, into, depth + 1);
    }
  } else {
    into.add(value);
  }
};

/** The same argument with every scalar replaced. */
const replaced = (value: unknown, by: (node: ScalarNode) => unknown): unknown => {
  const traced = nodeOf(value);
  if (traced) {
    return by(traced);
  }
  return Array.isArray(value) ? value.map((item: unknown) => replaced(item, by)) : value;
};

/** A step of the stream: the values it reads, first to last, then the operations it writes. */
type Step = Readonly<{ inputs: readonly unknown[]; writes: readonly LiftOperation[] }>;

const trailing = (args: readonly unknown[], from: number): boolean =>
  args.slice(from).every((value) => value === undefined);

/** Filters each certified clause adds to its finder. */
const clauseFilters: Readonly<Record<string, number>> = {
  inPlane: 2,
  inDirection: 1,
  parallelTo: 1,
  inBox: 1,
  ofLength: 1,
  ofCurveType: 1,
  when: 1,
};
const planeNames = new Set(['XY', 'XZ', 'YZ', 'ZX', 'YX', 'ZY']);
const finderPlanes = new Set(['XY', 'XZ', 'YZ']);
const axisNames = new Set(['X', 'Y', 'Z']);

const clauseIsCovered = (name: string, args: readonly unknown[]): boolean => {
  switch (name) {
    case 'inPlane': {
      return planeNames.has(args[0] as string) && (args[1] === undefined || isValue(args[1])) && trailing(args, 2);
    }
    case 'inDirection': {
      return (axisNames.has(args[0] as string) || isPoint(args[0], 3)) && trailing(args, 1);
    }
    case 'parallelTo': {
      return finderPlanes.has(args[0] as string) && trailing(args, 1);
    }
    case 'inBox': {
      return isPoint(args[0], 3) && isPoint(args[1], 3) && trailing(args, 2);
    }
    case 'ofLength': {
      return isValue(args[0]) && trailing(args, 1);
    }
    case 'ofCurveType': {
      return typeof args[0] === 'string' && trailing(args, 1);
    }
    default: {
      return false;
    }
  }
};

/** Parameter nodes for the parameters that reach an operation the rules do not cover. */
const parameterNodes = (indices: ReadonlySet<number>): unknown[] =>
  [...indices].toSorted((a, b) => a - b).map((label) => ({ value: 0, op: 'parameter', operands: [], label }));

/**
 * The clauses of a consuming operation. The lift certifies a selection from its clauses, so a selection the recorded
 * clauses do not describe exactly (a predicate, a combinator, an argument form without a rule) is written as one
 * clause that has no rule: its parameters stay `no-guard`.
 */
const clausesOf = (operation: TracedOperation, finder: 'FaceFinder' | 'EdgeFinder'): LiftOperation[] => {
  const clauses = operation.clauses.map(({ op, args }) => ({ name: op.slice('Finder.'.length), args }));
  const filters = clauses.reduce((sum, { name }) => sum + (clauseFilters[name] ?? Number.NaN), 0);
  const covered =
    operation.filters === filters &&
    clauses.length > 0 &&
    clauses.every(
      ({ name, args }) =>
        (name === 'when' ? operation.asked !== undefined : clauseIsCovered(name, args)) &&
        replicadLiftRules.has(`${finder}.${name}`),
    );
  if (covered) {
    return clauses.map(({ name, args }) => ({
      op: `${finder}.${name}`,
      args: name === 'when' ? operation.asked! : args,
    }));
  }
  const reached = new Set<number>();
  scalarsIn(
    clauses.map(({ args }) => args),
    reached,
  );
  // No plane argument parses, so the lift certifies no element of this selection.
  return [{ op: `${finder}.inPlane`, args: ['no rule for this selection', ...parameterNodes(reached)] }];
};

/** The standard plane whose normal is a direction the library is given; undefined for any that is along no axis. */
const planeAcross = (direction: unknown = 'Z'): string | undefined => {
  const named = typeof direction === 'string' && axisNames.has(direction);
  const vector: unknown = named ? ['X', 'Y', 'Z'].map((axis) => Number(axis === direction)) : direction;
  if (!Array.isArray(vector) || vector.length !== 3 || !vector.every((item) => typeof item === 'number')) {
    return undefined;
  }
  const along = vector.findIndex(Boolean);
  return vector.filter(Boolean).length === 1
    ? [
        ['YZ', 'ZY'],
        ['ZX', 'XZ'],
        ['XY', 'YX'],
      ][along]![vector[along]! > 0 ? 0 : 1]
    : undefined;
};

/** One number less another, as the lift reads it. */
const difference = (a: Value, b: Value): unknown => {
  const [left, right] = [a, b].map((value) => nodeOf(value) ?? (value as number)) as [
    ScalarNode | number,
    ScalarNode | number,
  ];
  const valueOf = (value: ScalarNode | number): number => (typeof value === 'number' ? value : value.value);
  const value = valueOf(left) - valueOf(right);
  return typeof left === 'number' && typeof right === 'number' ? value : { value, op: 'sub', operands: [left, right] };
};

/** A number times a constant, as the lift reads it. */
const product = (a: Value, by: number): unknown => {
  const node = nodeOf(a);
  return node ? { value: node.value * by, op: 'mul', operands: [node, by] } : (a as number) * by;
};

/** What turns the Z axis to a constant direction that is along no axis; undefined for one that is no direction. */
const turnTo = (direction: unknown): LiftOperation | undefined => {
  if (!Array.isArray(direction) || direction.length !== 3 || !direction.every((item) => typeof item === 'number')) {
    return undefined;
  }
  const [x, y, z] = direction as [number, number, number];
  const across = Math.hypot(x, y);
  return across === 0
    ? undefined
    : { op: 'Shape.rotate', args: [(Math.atan2(across, z) * 180) / Math.PI, [0, 0, 0], [-y, x, 0]] };
};

/** Direct mappings, by operation; undefined when the argument form has no rule. */
const mapOperation = (operation: TracedOperation): Step | undefined => {
  const { op, receiver, args } = operation;
  const keep = (...inputs: readonly unknown[]): Step => ({ inputs, writes: [{ op, args }] });
  switch (op) {
    case 'Shape.clone':
    case 'Drawing.clone': {
      return { inputs: [receiver], writes: [] };
    }
    case 'drawRectangle':
    case 'drawRoundedRectangle': {
      if (!isValue(args[0]) || !isValue(args[1]) || !trailing(args, 3)) {
        return undefined;
      }
      if (args[2] === undefined || args[2] === 0) {
        return { inputs: [], writes: [{ op: 'drawRectangle', args: [args[0], args[1]] }] };
      }
      return isValue(args[2]) ? { inputs: [], writes: [{ op: 'drawRoundedRectangle', args }] } : undefined;
    }
    case 'drawPolysides': {
      const [radius, count, sagitta = 0] = args;
      if (
        !isValue(radius) ||
        !Number.isInteger(count) ||
        !((count as number) > 2) ||
        sagitta !== 0 ||
        !trailing(args, 3)
      ) {
        return undefined;
      }
      // As the library draws it: from the corner on the y axis, one straight side after another.
      const corners = Array.from({ length: count as number }, (_, index) => {
        const angle = -((Math.PI * 2) / (count as number)) * index;
        return [product(radius, Math.sin(angle)), product(radius, Math.cos(angle))];
      });
      return {
        inputs: [],
        writes: [
          { op: 'draw', args: [corners.at(-1)] },
          ...corners.slice(0, -1).map((corner) => ({ op: 'Pen.lineTo', args: [corner] })),
          { op: 'Pen.close', args: [] },
        ],
      };
    }
    case 'drawCircle': {
      return isValue(args[0]) && trailing(args, 1) ? keep() : undefined;
    }
    case 'Drawing.mirror': {
      if (args[2] === 'plane' && isPoint(args[0], 2) && (args[1] === undefined || isPoint(args[1], 2))) {
        return trailing(args, 3)
          ? {
              inputs: [receiver],
              writes: [{ op: 'Drawing.mirror in a line', args: args[1] ? [args[0], args[1]] : [args[0]] }],
            }
          : undefined;
      }
      const centred = args[2] === undefined || args[2] === 'center';
      return isPoint(args[0], 2) && args[1] === undefined && centred && trailing(args, 3)
        ? { inputs: [receiver], writes: [{ op, args: [args[0]] }] }
        : undefined;
    }
    case 'Drawing.translate': {
      const [x, y = 0] = args;
      const vector = isPoint(x, 2) && trailing(args, 1) ? x : isPoint([x, y], 2) && trailing(args, 2) && [x, y];
      return vector ? { inputs: [receiver], writes: [{ op, args: [vector] }] } : undefined;
    }
    case 'Drawing.scale': {
      return isValue(args[0]) && isPoint(args[1], 2) && trailing(args, 2) ? keep(receiver) : undefined;
    }
    case 'Drawing.offset': {
      // A corner it opens gets an arc, as is the default: a sharp or a cut one has no rule.
      const { lineJoinType = 'round', ...others } = (args[1] ?? {}) as { lineJoinType?: unknown };
      return isValue(args[0]) && lineJoinType === 'round' && Object.keys(others).length === 0 && trailing(args, 2)
        ? { inputs: [receiver], writes: [{ op, args: [args[0]] }] }
        : undefined;
    }
    case 'Drawing.fuse':
    case 'Drawing.cut': {
      return args.length > 0 && trailing(args, 1)
        ? { inputs: [receiver, args[0]], writes: [{ op, args: [] }] }
        : undefined;
    }
    case 'Drawing.sketchOnPlane': {
      const plane = args[0] === undefined || planeNames.has(args[0] as string);
      const from = args[1] === undefined || isValue(args[1]) || isPoint(args[1], 3);
      return plane && from && trailing(args, 2) ? keep(receiver) : undefined;
    }
    case 'Sketch.extrude':
    case 'CompoundSketch.extrude':
    case 'Sketches.extrude': {
      return isValue(args[0]) && trailing(args, 1)
        ? { inputs: [receiver], writes: [{ op: 'Sketch.extrude', args }] }
        : undefined;
    }
    case 'Sketch.revolve': {
      const [axis = 'Z'] = args;
      const name = ['X', 'Y', 'Z'].find(
        (item, at) =>
          axis === item ||
          isConstant(
            axis,
            [0, 1, 2].map((index) => Number(index === at)),
          ),
      );
      return name !== undefined && trailing(args, 1)
        ? { inputs: [receiver], writes: [{ op, args: name === 'Z' ? [] : [name] }] }
        : undefined;
    }
    case 'Shape.shell': {
      return isValue(args[0]) && typeof args[1] === 'function' && trailing(args, 2)
        ? { inputs: [receiver], writes: [{ op, args: [args[0]] }, ...clausesOf(operation, 'FaceFinder')] }
        : undefined;
    }
    case 'Shape.fillet':
    case 'Shape.chamfer': {
      // An object, two distances or a distance and an angle with the face they are of, has no rule.
      if (!isValue(args[0]) || !(args[1] === undefined || typeof args[1] === 'function') || !trailing(args, 2)) {
        return undefined;
      }
      const clauses = args[1] === undefined ? [] : clausesOf(operation, 'EdgeFinder');
      return { inputs: [receiver], writes: [{ op, args: [args[0]] }, ...clauses] };
    }
    case 'Shape.rotate': {
      const [angle, position, direction] = args;
      const axis = axisNames.has(direction as string)
        ? ['X', 'Y', 'Z'].map((name) => Number(name === direction))
        : (direction ?? [0, 0, 1]);
      return isValue(angle) && (position === undefined || isPoint(position, 3)) && isPoint(axis, 3) && trailing(args, 3)
        ? { inputs: [receiver], writes: [{ op, args: [angle, position ?? [0, 0, 0], axis] }] }
        : undefined;
    }
    case 'Shape.mirror': {
      const plane = args[0] ?? 'YZ';
      return planeNames.has(plane as string) && (args[1] === undefined || isPoint(args[1], 3)) && trailing(args, 2)
        ? { inputs: [receiver], writes: [{ op, args: [plane, args[1] ?? [0, 0, 0]] }] }
        : undefined;
    }
    case 'makeSphere': {
      return isValue(args[0]) && trailing(args, 1) ? keep() : undefined;
    }
    case 'Shape.translate': {
      const [x, y, z = 0] = args;
      const vector = isPoint(x, 3) && trailing(args, 1) ? x : isPoint([x, y, z], 3) && trailing(args, 3) && [x, y, z];
      return vector ? { inputs: [receiver], writes: [{ op, args: [vector] }] } : undefined;
    }
    case 'Shape.translateX':
    case 'Shape.translateY':
    case 'Shape.translateZ': {
      const vector = ['X', 'Y', 'Z'].map((axis) => (op.endsWith(axis) ? args[0] : 0));
      return isValue(args[0]) && trailing(args, 1)
        ? { inputs: [receiver], writes: [{ op: 'Shape.translate', args: [vector] }] }
        : undefined;
    }
    case 'makeCompound': {
      const [shapes] = args;
      return Array.isArray(shapes) && shapes.length > 0 && trailing(args, 1)
        ? { inputs: shapes as unknown[], writes: shapes.slice(1).map(() => ({ op, args: [] })) }
        : undefined;
    }
    case 'Shape.fuseAll':
    case 'Shape.cutAll': {
      const [others] = args;
      if (!Array.isArray(others) || others.length === 0 || !trailing(args, 1)) {
        return undefined;
      }
      // The others are on the stack above the receiver, so they are joined first: a cut takes all of them out at once.
      const last = op === 'Shape.cutAll' ? 'Shape.cut' : 'Shape.fuse';
      const joins = others.slice(1).map(() => ({ op: 'Shape.fuse', args: [] }));
      return { inputs: [receiver, ...(others as unknown[])], writes: [...joins, { op: last, args: [] }] };
    }
    case 'Shape.fuse':
    case 'Shape.intersect':
    case 'Shape.cut': {
      return args.length > 0 && trailing(args, 1)
        ? { inputs: [receiver, args[0]], writes: [{ op, args: [] }] }
        : undefined;
    }
    case 'makeBaseBox': {
      return isPoint(args, 3)
        ? {
            inputs: [],
            writes: [
              { op: 'drawRectangle', args: [args[0], args[1]] },
              { op: 'Drawing.sketchOnPlane', args: [] },
              { op: 'Sketch.extrude', args: [args[2]] },
            ],
          }
        : undefined;
    }
    case 'makeBox': {
      const [from, to] = args;
      if (!isPoint(from, 3) || !isPoint(to, 3) || !trailing(args, 2)) {
        return undefined;
      }
      return {
        inputs: [],
        writes: [
          { op: 'draw', args: [[from[0], from[1]]] },
          { op: 'Pen.hLineTo', args: [to[0]] },
          { op: 'Pen.vLineTo', args: [to[1]] },
          { op: 'Pen.hLineTo', args: [from[0]] },
          { op: 'Pen.close', args: [] },
          { op: 'Drawing.sketchOnPlane', args: ['XY', from[2]] },
          { op: 'Sketch.extrude', args: [difference(to[2]!, from[2]!)] },
        ],
      };
    }
    case 'makeCylinder': {
      const [radius, height, location, direction] = args;
      const plane = planeAcross(direction);
      const turn = plane ? undefined : turnTo(direction);
      if (
        !isValue(radius) ||
        !isValue(height) ||
        !(plane ?? turn) ||
        !(location === undefined || isPoint(location, 3))
      ) {
        return undefined;
      }
      return {
        inputs: [],
        writes: [
          { op: 'drawCircle', args: [radius] },
          { op: 'Drawing.sketchOnPlane', args: [plane ?? 'XY'] },
          { op: 'Sketch.extrude', args: [height] },
          ...(turn ? [turn] : []),
          ...(location === undefined ? [] : [{ op: 'Shape.translate', args: [location] }]),
        ],
      };
    }
    default: {
      return undefined;
    }
  }
};

/** A pen operation in the form its rule covers. */
const mapPen = ({ op, args }: TracedOperation): LiftOperation | undefined => {
  switch (op) {
    case 'draw': {
      const covered = (args[0] === undefined || isPoint(args[0], 2)) && trailing(args, 1);
      return covered ? { op, args: args[0] === undefined ? [] : [args[0]] } : undefined;
    }
    case 'Pen.lineTo':
    case 'Pen.tangentArcTo': {
      return isPoint(args[0], 2) && trailing(args, 1) ? { op, args } : undefined;
    }
    case 'Pen.threePointsArcTo': {
      return isPoint(args[0], 2) && isPoint(args[1], 2) && trailing(args, 2) ? { op, args } : undefined;
    }
    case 'Pen.movePointerTo': {
      return isPoint(args[0], 2) && trailing(args, 1) ? { op, args } : undefined;
    }
    case 'Pen.quadraticBezierCurveTo':
    case 'Pen.cubicBezierCurveTo': {
      const size = op === 'Pen.cubicBezierCurveTo' ? 3 : 2;
      return trailing(args, size) && Array.from({ length: size }, (_, at) => args[at]).every((item) => isPoint(item, 2))
        ? { op: 'Pen.bezierCurveTo', args }
        : undefined;
    }
    case 'Pen.sagittaArc': {
      return isPoint(args, 3) ? { op, args } : undefined;
    }
    case 'Pen.hSagittaArc':
    case 'Pen.vSagittaArc': {
      const [distance, sagitta] = args;
      const run = op === 'Pen.hSagittaArc' ? [distance, 0] : [0, distance];
      return isPoint(args, 2) ? { op: 'Pen.sagittaArc', args: [...run, sagitta] } : undefined;
    }
    case 'Pen.line':
    case 'Pen.tangentArc': {
      return isValue(args[0]) && isValue(args[1]) && trailing(args, 2) ? { op, args } : undefined;
    }
    case 'Pen.hLine':
    case 'Pen.vLine':
    case 'Pen.hLineTo':
    case 'Pen.vLineTo': {
      return isValue(args[0]) && trailing(args, 1) ? { op, args } : undefined;
    }
    case 'Pen.close':
    case 'Pen.closeWithMirror': {
      return trailing(args, 0) ? { op, args: [] } : undefined;
    }
    default: {
      return undefined;
    }
  }
};

/** The records a value's parameters are found from. @internal */
export type ReachInput = {
  readonly operations: readonly TracedOperation[];
  readonly origins: Origins;
  /** How many parameters the trace has. */
  readonly count: number;
};

/** The operations that made a value, and the parameters that reach it through them. @internal */
export type Reach = {
  readonly producer: ReadonlyMap<unknown, TracedOperation>;
  /** Operations that changed a value in place. */
  readonly changes: ReadonlyMap<unknown, readonly TracedOperation[]>;
  /**
   * Every parameter that reaches values through the operations that made and changed them: all of them when nothing
   * recorded says where one came from.
   * @param roots - The values; plain data is read for the objects and scalars it holds.
   * @param through - Collects the operations passed on the way.
   */
  readonly reaching: (roots: Iterable<unknown>, through?: Set<TracedOperation>) => Set<number>;
};

/**
 * Follow values back to the parameters that may have shaped them.
 * @param input - The replay's records.
 * @returns The operations by value, and the walk over them.
 * @internal
 */
export const reachOf = ({ operations, origins, count }: ReachInput): Reach => {
  const producer = new Map<unknown, TracedOperation>();
  const changes = new Map<unknown, TracedOperation[]>();
  for (const operation of operations) {
    const { op, receiver, result } = operation;
    if ((isObject(receiver) && result === receiver) || op.startsWith('set:')) {
      changes.set(receiver, [...(changes.get(receiver) ?? []), operation]);
    } else if (isObject(result) && origins.get(result) !== 'unknown' && !producer.has(result)) {
      producer.set(result, operation);
    }
  }
  const reaching: Reach['reaching'] = (roots, through) => {
    const parameters = new Set<number>();
    const seen = new Set<unknown>();
    const pending: unknown[] = [];
    const take = (value: unknown): void => {
      const objects = new Set<unknown>();
      scalarsIn(value, parameters);
      objectsIn(value, objects);
      pending.push(...objects);
    };
    const visit = (operation: TracedOperation): void => {
      if (seen.has(operation)) {
        return;
      }
      seen.add(operation);
      through?.add(operation);
      take([operation.receiver, operation.args, operation.handed, operation.clauses.map(({ args }) => args)]);
      for (const index of operation.returned ?? []) {
        parameters.add(index);
      }
    };
    for (const root of roots) {
      take(root);
    }
    while (pending.length > 0) {
      const value = pending.pop();
      if (seen.has(value)) {
        continue;
      }
      seen.add(value);
      const maker = producer.get(value);
      const shaped = origins.get(value);
      if (maker !== undefined) {
        visit(maker);
      }
      if (shaped !== undefined && shaped !== 'unknown') {
        for (const given of shaped) {
          take(given);
        }
      } else if (maker === undefined) {
        // Nothing recorded says where it came from: anything the build read may have shaped it.
        for (let index = 0; index < count; index++) {
          parameters.add(index);
        }
      }
      for (const change of changes.get(value) ?? []) {
        visit(change);
      }
    }
    return parameters;
  };
  return { producer, changes, reaching };
};

/** Input of `liftStream`. @internal */
export type LiftStreamInput = {
  readonly operations: readonly TracedOperation[];
  readonly reach: Reach;
  /** Values of calls the library may refuse at other parameters, in no recorded operation. */
  readonly asked: readonly unknown[];
  /** Finder clauses user code resolved outside an operation (`new EdgeFinder().inPlane(…).find(shape)`). */
  readonly looseClauses: readonly TracedClause[];
  /** Shapes whose faces or edges user code read. */
  readonly elementOwners: readonly unknown[];
  /** The shapes `main` returned, in order. */
  readonly delivered: readonly unknown[];
  /** What `main` returned. */
  readonly returned: unknown;
  /** Delivered shapes whose transform chain the pose program writes, and the operations of those chains. */
  readonly posed: ReadonlyMap<unknown, ReadonlySet<TracedOperation>>;
  readonly parameters: readonly string[];
  readonly guards: ReadonlyArray<Readonly<{ value: ScalarNode | number; kind: string }>>;
};

/**
 * Write a replay's operations as the lift reads them.
 * @param input - The replay's records.
 * @returns The stream.
 * @internal
 */
// oxlint-disable-next-line max-lines-per-function -- one walk over the shape graph and what it cannot carry.
export const liftStream = (input: LiftStreamInput): ReplicadLiftStream => {
  const { producer, changes, reaching } = input.reach;
  /** Operations a delivered shape goes through. */
  const shown = new Set<TracedOperation>();

  const operations: LiftOperation[] = [];
  const write = (...added: readonly LiftOperation[]): void => {
    // The lift reads the nodes behind the script's numbers.
    operations.push(...added.map((item) => ({ ...item, args: replaced(item.args, (node) => node) as unknown[] })));
  };
  const withoutRule = (name: string, roots: readonly unknown[]): void => {
    write({ op: `${name} (no rule)`, args: parameterNodes(reaching(roots, shown)) });
  };

  const penOperations = (pen: unknown): readonly TracedOperation[] | undefined => {
    const maker = producer.get(pen);
    return maker?.op === 'draw' ? [maker, ...(changes.get(pen) ?? [])] : undefined;
  };

  // oxlint-disable-next-line max-params -- a value, the chain whose arguments stay at the base, and the depth.
  const walk = (value: unknown, posed: ReadonlySet<TracedOperation>, depth: number): void => {
    const operation = producer.get(value);
    if (operation === undefined) {
      withoutRule('a value no operation made', [value]);
      return;
    }
    shown.add(operation);
    const name = operation.op;
    if (depth > depthLimit || operations.length > operationLimit || (changes.get(value)?.length ?? 0) > 0) {
      withoutRule(name, [value]);
      return;
    }
    if (name === 'Pen.close' || name === 'Pen.closeWithMirror') {
      const drawn = penOperations(operation.receiver);
      const mapped = drawn && [...drawn, operation].map((item) => mapPen(item));
      for (const item of drawn ?? []) {
        shown.add(item);
      }
      if (mapped?.every((item) => item !== undefined)) {
        write(...mapped);
      } else {
        const unmapped = drawn?.[mapped?.indexOf(undefined) ?? 0]?.op;
        withoutRule(unmapped ?? name, [operation.receiver]);
      }
      return;
    }
    const step = mapOperation(operation);
    if (step === undefined) {
      // What it acted on stays on the stacks, so the lift knows which of its numbers may move a face.
      const { receiver } = operation;
      if (producer.has(receiver)) {
        walk(receiver, posed, depth + 1);
      }
      withoutRule(name, [value]);
      return;
    }
    for (const item of step.inputs) {
      walk(item, posed, depth + 1);
    }
    write(
      ...(posed.has(operation)
        ? step.writes.map((item) => ({ ...item, args: replaced(item.args, ({ value: base }) => base) as unknown[] }))
        : step.writes),
    );
  };

  for (const shape of input.delivered) {
    walk(shape, input.posed.get(shape) ?? new Set(), 0);
  }
  const limits: Array<ReplicadLiftStream['limits'][number]> = [];
  const limit = (indices: ReadonlySet<number>, entry: Omit<ReplicadLiftStream['limits'][number], 'pointer'>): void => {
    for (const index of indices) {
      const pointer = input.parameters[index];
      if (pointer !== undefined) {
        limits.push({ pointer, ...entry });
      }
    }
  };
  // An operation can fail at other parameters. Where a shape shows its result, a rule's guards say where; anywhere else
  // the script may have caught the failure, and no guard holds that branch.
  for (const operation of input.operations) {
    if (!shown.has(operation) && !operation.op.endsWith('.clone')) {
      limit(reaching([operation.receiver, operation.args, operation.result]), {
        level: 'first-order',
        reason: 'no-guard',
        detail: `${operation.op} may fail, and no shape shows its result`,
      });
    }
  }
  const held = new Set<string>();
  for (const { asked } of input.operations) {
    for (const { parameters, reads } of asked?.flatMap(({ tests }) => tests) ?? []) {
      for (const index of [...parameters, ...reads]) {
        held.add(input.parameters[index]!);
      }
    }
  }
  limit(reaching(input.asked), {
    level: 'first-order',
    reason: 'no-guard',
    detail: 'the script asks the library something it may refuse',
  });
  const selected = reaching(input.elementOwners);
  for (const clause of input.looseClauses) {
    scalarsIn(clause.args, selected);
  }
  limit(selected, { level: 'first-order', reason: 'no-guard', detail: 'the script reads faces or edges itself' });
  const attributes = new Set<number>();
  scalarsIn(input.returned, attributes);
  limit(attributes, {
    level: 'structural',
    reason: 'escape',
    detail: 'a value returned beside a shape',
    isBeside: true,
  });

  return {
    operations,
    parameters: input.parameters,
    guards: input.guards.map(({ value, kind }) => ({ value, detail: kind })),
    limits,
    held,
  };
};
