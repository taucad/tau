import type { FaceTable, PartShadows } from '@taucad/brep-table-core';
import type { guardBooleans } from '#rules/booleans.js';
import type { guardFinders } from '#rules/finder.js';
import type { interpret } from '#rules/interpret.js';
import type { ScalarGuard, ScalarProgram, ScalarReason, ScalarSlot, ScalarStructural } from '@taucad/scalar-core';

/**
 * A traced value as the lift reads it: a plain number, or an expression node. `@taucad/scalar-core/tracer`'s `Scalar`
 * satisfies it as it stands. A parameter node has `op: 'parameter'` and its `label` is the parameter's index in
 * {@link LiftInput.parameters} or its JSON pointer.
 * @public
 */
export type LiftExpression = number | LiftNode;

/**
 * One expression node: its value at the base, the operation (scalar-core's trace operation names) and its operands.
 * @public
 */
export type LiftNode = Readonly<{
  value: number;
  op: string;
  operands: readonly LiftExpression[];
  label?: number | string | undefined;
}>;

/**
 * One recorded operation of a trace, kernel-neutral: the kernel's operation name and its arguments as user code
 * passed them (numbers, expression nodes, strings, and arrays or plain objects of those).
 * @public
 */
export type TracedOperation = Readonly<{
  op: string;
  args: readonly unknown[];
  site?: string;
}>;

/**
 * 64-bit shadows of each part's float words (face-table-v1.md § 12), frame-normalised. In process only.
 * @public
 */
export type Shadows = readonly PartShadows[];

/**
 * A guard the script took at the base: `value` keeps the outcome while it stays above zero, and at zero too when it is
 * zero at the base. It becomes a `script` guard.
 * @public
 */
export type LiftScriptGuard = Readonly<{
  value: LiftExpression;
  detail?: string;
}>;

/**
 * The names of the rule vocabulary. A kernel plugin maps each of its operations to one of these (W33).
 * @public
 */
export type LiftRuleName =
  | 'draw'
  | 'pen.lineTo'
  | 'pen.line'
  | 'pen.hLine'
  | 'pen.vLine'
  | 'pen.hLineTo'
  | 'pen.vLineTo'
  | 'pen.tangentArc'
  | 'pen.tangentArcTo'
  /** An arc to a point through another. */
  | 'pen.threePointsArcTo'
  /** An arc by its run along x and y and how far its middle stands off to the left of the chord. */
  | 'pen.sagittaArc'
  /** The first point of an outline, before anything is drawn. */
  | 'pen.moveTo'
  /** A Bézier curve to a point, and then its poles between, first to last. */
  | 'pen.bezierTo'
  | 'pen.close'
  | 'pen.closeWithMirror'
  | 'drawing.mirror'
  /** Mirrored in the line along a direction through a point. The original stays beneath, as with `drawing.mirror`. */
  | 'drawing.mirrorInLine'
  | 'drawing.fuse'
  | 'drawing.cut'
  | 'drawing.scale'
  | 'drawing.roundedRectangle'
  | 'drawing.rectangle'
  | 'drawing.circle'
  /** A regular polygon by its circumradius and its count of sides, a corner on the y axis. */
  | 'drawing.polygon'
  | 'sketch.onPlane'
  | 'solid.extrude'
  | 'solid.revolve'
  | 'solid.shell'
  | 'solid.fillet'
  | 'solid.sphere'
  /** A box by two opposite corners. */
  | 'solid.box'
  | 'solid.translate'
  /** Turned by degrees about the line through a point along a direction. */
  | 'solid.rotate'
  /** Mirrored in the plane through a point, by its name. */
  | 'solid.mirror'
  | 'solid.fuse'
  | 'solid.cut'
  | 'solid.intersect'
  /** Two solids side by side in one shape, with nothing done to either. */
  | 'solid.group'
  | 'faces.inPlane'
  | 'faces.inDirection'
  | 'faces.parallelTo'
  | 'faces.inBox'
  | 'edges.inPlane'
  | 'edges.inDirection'
  | 'edges.parallelTo'
  | 'edges.inBox'
  | 'edges.ofLength'
  /** A callback of the script: each edge it was asked about, as an {@link AskedEdge}. */
  | 'edges.when';

/**
 * What a script's callback did with one edge at the base. A `read` node in a test whose label ends in `.x`, `.y` or
 * `.z` is that coordinate of `point`: a caller hands over no test of a number of another edge.
 * @public
 */
export type AskedEdge = Readonly<{
  /** The middle of the edge. */
  point: readonly [number, number, number];
  /** Whether the callback kept the edge. */
  kept: boolean;
  /** Values that stay above zero while the tests that led there have their outcome. */
  tests: readonly LiftExpression[];
}>;

/**
 * The rule families of `@taucad/brep-lift-core/rules`, opaque to a caller.
 * @public
 */
export type LiftInterpreter = Readonly<{
  interpret: typeof interpret;
  guardFinders: typeof guardFinders;
  guardBooleans: typeof guardBooleans;
}>;

/**
 * Everything `lift` reads. Nothing here is a kernel type (I5).
 * @public
 */
export type LiftInput = Readonly<{
  /** The kernel's table of the build at the base point. */
  table: FaceTable;
  /** Its 64-bit shadows, one entry a part. */
  shadows: Shadows;
  /**
   * The slots of the build, in program slot order, as the trace leaves them: live slots at any level (the lift sets
   * their level), structural slots with their reason (kept).
   */
  slots: readonly ScalarSlot[];
  /** Parameters with no slot (booleans, text, counts), passed through. */
  structural?: readonly ScalarStructural[];
  /** Parameter pointers by the tracer's parameter index, for parameter nodes whose label is an index. */
  parameters?: readonly string[];
  /** The operation stream, in call order. Finder clauses follow the operation whose selection they make. */
  operations: readonly TracedOperation[];
  /** The rule families: `liftInterpreter` of `@taucad/brep-lift-core/rules`. */
  interpreter: LiftInterpreter;
  /** The kernel plugin's mapping from its operations to the rule vocabulary. Unmapped operations have no rule. */
  rules: ReadonlyMap<string, LiftRuleName>;
  /** The script's inequality guards. */
  guards?: readonly LiftScriptGuard[];
  /** Per part, per face: the table's parameter map (0 the kernel's; bits 0 and 1 patch-linear in u and v). */
  parameterMaps?: ReadonlyArray<Uint8Array<ArrayBuffer> | undefined>;
}>;

/**
 * A word program output, as parametric-v0.md § 5 puts it: a table word of the artifact's own table.
 * @public
 */
export type LiftOutput = Readonly<{
  reg: number;
  part: number;
  section: 'faces' | 'surfaces' | 'curves' | 'trimPoles';
  word: number;
  angle?: true;
}>;

/**
 * The traced artifact without its table (parametric-v0.md § 1): the producer adds the table and the producer fields.
 * @public
 */
export type LiftedArtifact = Readonly<{
  capability: 'traced';
  structure: string;
  slots: readonly ScalarSlot[];
  structural: readonly ScalarStructural[];
  program: ScalarProgram;
  outputs: readonly LiftOutput[];
  guards: readonly ScalarGuard[];
  solves?: ReadonlyArray<
    Readonly<{
      kind: 'gauss-newton';
      iterations: number;
      vertices: number;
      seed: 'base-vertex';
    }>
  >;
  checked: Readonly<{
    base: Readonly<{ maxWordError: number; words: number }>;
  }>;
  notLifted: Readonly<Record<string, number>>;
}>;

/**
 * What the lift did, for the census and the tests.
 * @public
 */
export type LiftStatistics = Readonly<{
  faces: number;
  facesMatched: number;
  ambiguous: number;
  vertices: number;
  linear: number;
  lineQuadric: number;
  newton: number;
  unsolved: number;
  curvesLifted: number;
  curvesKept: number;
  /** Instructions before dead-code removal. */
  instructionsBuilt: number;
}>;

/**
 * The result of `lift`.
 * @public
 */
export type LiftResult = Readonly<{
  artifact: LiftedArtifact;
  /** Slots demoted by the lift, with the reason, for the census. */
  demoted: ReadonlyArray<Readonly<{ pointer: string; reason: ScalarReason; detail?: string }>>;
  statistics: LiftStatistics;
}>;

/**
 * The rule families of version 0.
 * @public
 */
export type LiftFamilyName =
  | 'profile'
  | 'extrude'
  | 'revolve'
  | 'shell'
  | 'fillet-revolved'
  | 'sphere'
  | 'translate'
  | 'turn'
  | 'boolean'
  | 'finder'
  | 'finder-unguarded';
