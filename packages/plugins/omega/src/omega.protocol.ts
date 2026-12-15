import { z } from 'zod';

/** Wire version of `tau-omega-worker`; bump it with `protocolVersion` in `go/cmd/tau-omega-worker/main.go`. */
export const omegaProtocolVersion = 1;

/** One located problem the worker reports, before it becomes a `KernelIssue`. */
export const omegaIssueSchema = z.object({
  message: z.string(),
  code: z.string(),
  type: z.enum(['syntax', 'compilation', 'runtime', 'kernel', 'validation']),
  severity: z.enum(['error', 'warning', 'info']),
  location: z
    .object({
      fileName: z.string(),
      startLineNumber: z.number().int().positive(),
      startColumn: z.number().int().positive(),
      endLineNumber: z.number().int().positive().optional(),
      endColumn: z.number().int().positive().optional(),
    })
    .optional(),
  /** The GSL package the problem is in, when it is not the document itself. */
  package: z.string().optional(),
});

/** One located problem the worker reports. */
export type OmegaIssue = z.infer<typeof omegaIssueSchema>;

/** The methods a worker shape can serve. `stress` exists only in the test-only probe build. */
export const omegaMethodSchema = z.enum(['describe', 'compile', 'bounds', 'mesh', 'stress']);

/** The worker's first frame: its shape, what it serves and what it was built from. */
export const omegaReadySchema = z.object({
  protocolVersion: z.literal(omegaProtocolVersion),
  type: z.literal('ready'),
  worker: z.literal('tau-omega-worker'),
  /** `compile`: pure Go, describe and compile. `full`: cgo, adds bounds and mesh. */
  shape: z.enum(['compile', 'full']),
  methods: z.array(omegaMethodSchema).min(2),
  omega: z.object({
    path: z.string(),
    version: z.string(),
    sum: z.string(),
    commit: z.string().optional(),
    replacedBy: z.string().optional(),
  }),
  goVersion: z.string(),
  platform: z.string(),
});

/** The worker's first frame. */
export type OmegaReady = z.infer<typeof omegaReadySchema>;

export const omegaResponseSchema = z.object({
  protocolVersion: z.literal(omegaProtocolVersion),
  // oxlint-disable-next-line tau-lint/branded-id-field -- the native-process session assigns and matches the frame id; it is not a Tau entity id.
  requestId: z.string(),
  result: z.unknown().optional(),
  error: z.object({ issues: z.array(omegaIssueSchema).min(1) }).optional(),
});

export const omegaShutdownSchema = z.object({ ok: z.literal(true) });

const spanSchema = z.object({
  startLine: z.number().int(),
  startColumn: z.number().int(),
  endLine: z.number().int(),
  endColumn: z.number().int(),
});

/** One `@range` slider, as Omega's assembler extracts it. */
export const omegaSliderSchema = z.object({
  variableName: z.string().min(1),
  min: z.number(),
  max: z.number(),
  initialValue: z.number(),
  /** Decimal places of the authored literal; the slider step is `10 ** -decimals`. */
  decimals: z.number().int().nonnegative(),
  /** The emitted WGSL argument the literal was lifted into (`gsl_param_<line>_<column>`). */
  paramName: z.string().min(1),
  span: spanSchema,
  /** Seconds: Omega's own host animates the slider through its range with this period. */
  period: z.number().optional(),
});

/** One `@range` slider. */
export type OmegaSlider = z.infer<typeof omegaSliderSchema>;

type UiControl = {
  kind: string;
  // oxlint-disable-next-line typescript/no-restricted-types -- JSON wire value: Go encodes a control without a value as null.
  value: number[] | null;
  params?: Array<{ paramName: string; value: number }> | undefined;
  controls?: UiControl[] | undefined;
};

/** A viewport control (`uiPoint`, `uiDirection`, a colour, a spline) whose values Omega lifts into arguments. */
export const omegaUiControlSchema: z.ZodType<UiControl> = z.lazy(() =>
  z.object({
    kind: z.string(),
    value: z.array(z.number()).nullable(),
    params: z.array(z.object({ paramName: z.string(), value: z.number() })).optional(),
    controls: z.array(omegaUiControlSchema).optional(),
  }),
);

const timingsSchema = z.object({
  read: z.number().nonnegative(),
  assemble: z.number().nonnegative(),
  emit: z.number().nonnegative(),
  cacheHit: z.boolean(),
});

const descriptionShape = {
  source: z.string(),
  sourceHash: z.string().regex(/^[\da-f]{64}$/u),
  sliders: z.array(omegaSliderSchema),
  uiControls: z.array(omegaUiControlSchema),
  /** `@scene(size)`: the cube Omega's own host frames and marches, edge `size` mm about the origin. */
  scene: z.object({ size: z.number(), grid: z.number() }).optional(),
  /** Whether the animation clock changes anything the document shows. */
  usesTime: z.boolean(),
  diagnostics: z.array(omegaIssueSchema),
  timings: timingsSchema,
};

/** `describe`: everything the parameter panel needs, with no WGSL. */
export const omegaDescriptionSchema = z.object(descriptionShape);

/** `describe` result. */
export type OmegaDescription = z.infer<typeof omegaDescriptionSchema>;

const vec3 = z.tuple([z.number(), z.number(), z.number()]);

/** `compile`: Omega's raw WGSL module and the metadata the adapter wraps it with. */
export const omegaCompilationSchema = z.object({
  ...descriptionShape,
  gradient: z.boolean(),
  /** `gsl compile -t wgsl` output: `sdShape` and its optional siblings, every input a function argument. */
  wgsl: z.string().min(1),
  /** `sdShape`'s arguments after `p` and `time`, in order. */
  args: z.array(z.object({ name: z.string().min(1), type: z.string().min(1) })),
  shapeCount: z.number().int().positive(),
  shapeNames: z.array(z.string()),
  /** Boxes of the parts Omega's viewer guards, when they are constant. */
  parts: z.array(z.object({ lo: vec3, hi: vec3 })),
  meshSdfSlots: z.array(z.object({ slot: z.number().int(), assetIndex: z.number().int() })),
  spinodoidSlots: z.array(z.object({ slot: z.number().int(), key: z.string() })),
  gradientNotes: z.array(z.object({ return: z.number().int(), reason: z.string() })),
});

/** `compile` result. */
export type OmegaCompilation = z.infer<typeof omegaCompilationSchema>;

/**
 * `bounds` (full shape only): the tightest box Omega can state, and how it found it. `declared` is taken on trust,
 * `derived` and `proven` are sound, `fit` is a sampled fit that can miss what is thinner than a cell.
 */
export const omegaBoundsSchema = z.object({
  min: vec3,
  max: vec3,
  source: z.enum(['declared', 'derived', 'proven', 'fit']),
  reason: z.string().optional(),
  cellSize: vec3.optional(),
  evals: z.number().int().optional(),
  ms: z.number().nonnegative(),
});

/** `bounds` result. */
export type OmegaBounds = z.infer<typeof omegaBoundsSchema>;

/** `mesh` (full shape only): a binary glTF in the worker's private artifact directory. */
export const omegaMeshSchema = z.object({
  artifactPath: z.string().min(1),
  byteLength: z.number().int().positive(),
  sha256: z.string().regex(/^[\da-f]{64}$/u),
  /** The box that was meshed, `[x0, y0, z0, x1, y1, z1]` in mm. */
  region: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]),
  bodies: z.array(
    z.object({
      name: z.string(),
      index: z.number().int().positive(),
      vertices: z.number().int().nonnegative(),
      triangles: z.number().int().nonnegative(),
      openEdges: z.number().int().nonnegative(),
      nonManifoldEdges: z.number().int().nonnegative(),
      volumeMm3: z.number(),
    }),
  ),
  ms: z.number().nonnegative(),
});

/** `mesh` result. */
export type OmegaMesh = z.infer<typeof omegaMeshSchema>;
