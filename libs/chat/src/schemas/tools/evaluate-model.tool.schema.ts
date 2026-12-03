import { z } from 'zod';
import { kernelIssueSchema } from '#schemas/tools/issue.schema.js';
import { sourceRevisionSchema } from '#schemas/tools/source-revision.schema.js';
import { rootedFilePathSchema } from '#schemas/rooted-path.schema.js';
import { parameterOverridesSchema } from '#schemas/tools/parameter.tool.schema.js';
import { screenshotInputSchema } from '#schemas/tools/screenshot.tool.schema.js';

/** @public */
export const evaluateModelInputSchema = z
  .object({
    targetFile: rootedFilePathSchema.describe(
      'The project-relative CAD source file to evaluate; the project entry is `assets.main.entryPath` in tau.json.',
    ),
    includeCapabilities: z.boolean().optional().describe('Include view/export option schemas and reachable targets.'),
    // The default view's options, validated exactly as screenshot validates a view's options.
    options: screenshotInputSchema.shape.options,
    parameters: parameterOverridesSchema.optional(),
  })
  .strict();

const optionMetadataSchema = z.object({
  schema: z.record(z.string(), z.json()),
  defaults: z.record(z.string(), z.json()),
});

const count = z.number().int().nonnegative();

/** @public */
export const tessellationReportSchema = z
  .object({
    triangles: count,
    vertices: count,
    elapsed: z.number().nonnegative(),
    voxelSize: z.number().positive().optional(),
    activeVoxels: count.optional(),
    memoryBytes: count.optional(),
    adaptivity: z.number().positive().lt(1).optional(),
    requested: z.enum(['low', 'medium', 'high', 'extra-high', 'explicit']).optional(),
    linearTolerance: z.number().positive().optional(),
    angularTolerance: z.number().positive().optional(),
    meshes: z
      .object({ reused: count, computed: count })
      .optional()
      .describe('Parts whose mesh the kernel kept from an earlier render at the same tolerances, and parts it meshed.'),
  })
  .describe(
    'Cost of the default view mesh: triangles, vertices and milliseconds to produce it; voxel kernels add voxelSize (mm), activeVoxels and memoryBytes, and adaptivity only when the mesh is adaptive (absent means the uniform mesh; a PicoGK view that sets no meshAdaptivity asks for 0.25 and reports the mesh its runtime delivered, while a PicoVoxel view that sets none meshes at 0.25 on the fast lane and at 0 on the exact lane or under PicoVoxel 0.1.0; exports mesh at 0 unless the export sets meshAdaptivity). Tolerance-meshed kernels add the requested preset or explicit, and the linearTolerance (mm) and angularTolerance (degrees) the mesh was produced at; there is no triangle budget, so the mesh is never coarsened.',
  );

/** @public */
export const buildReportSchema = z
  .object({
    reused: z.boolean().describe('No model code ran: a build kept from an earlier evaluation answered.'),
    elapsed: z.number().nonnegative().describe('Milliseconds the evaluation took.'),
    operations: z
      .object({ reused: count, computed: count })
      .optional()
      .describe('Library operations the model code called: reused from an earlier build, or computed in this one.'),
    costliest: z
      .array(
        z.object({
          operation: z.string().min(1).max(128),
          elapsed: z.number().nonnegative(),
          calls: z.number().int().positive(),
        }),
      )
      .max(3)
      .readonly()
      .optional()
      .describe('The operations that took longest to compute, costliest first, with their milliseconds and calls.'),
  })
  .describe(
    'What the evaluation cost and reused. Editing code that feeds a costly operation recomputes it and everything after it; prefer edits downstream of it when the design allows.',
  );

const millimetrePointSchema = z.object({ x: z.number(), y: z.number(), z: z.number() }).strict();

const admissionEstimateSchema = z.object({ estimated: count, limit: z.number().int().positive() }).strict();

/** @public */
export const modelSummarySchema = z
  .object({
    bounds: z
      .object({
        min: millimetrePointSchema,
        max: millimetrePointSchema,
        size: millimetrePointSchema,
        unit: z.literal('mm'),
      })
      .strict()
      .optional()
      .describe(
        "Axis-aligned box of the default view's mesh in the model's frame, Z up; absent when it draws no triangles.",
      ),
    componentCount: count.describe('Parts: the mesh nodes the default view draws.'),
    triangles: count,
    vertices: count,
    admission: z
      .object({
        triangles: admissionEstimateSchema,
        vertices: admissionEstimateSchema,
        subjectBytes: admissionEstimateSchema,
        warning: z.string().min(1).optional(),
      })
      .strict()
      .optional()
      .describe(
        "What a whole-model GeoSpec loadModel would ask the engine to admit, estimated from the display mesh at 72 bytes per triangle, against the engine's limits; warning names each estimate over its limit, and is also present when the display mesh is adaptive (tessellation.adaptivity above 0), whose estimates are low because subjects export the uniform mesh. A kernel can export a finer subject than it displays, so an estimate within a factor of about two of its limit is uncertain; STEP and region loads are not estimated. Present when the host can read the limits of the engine its test_model uses.",
      ),
  })
  .strict()
  .describe(
    "Facts about the default view's mesh, without a GeoSpec run; volume and every other measurement stay GeoSpec claims.",
  );

/** @public */
export const modelMechanismSchema = z
  .object({
    declared: z.boolean().describe('The source exports a mechanism.'),
    admitted: z
      .boolean()
      .describe("It was admitted against the delivered parts, so the default view's GLB carries it."),
    links: count,
    joints: count,
    couplings: count,
    animations: z.array(z.string()).describe('Animation ids, in authored order.'),
    issues: z
      .array(z.object({ code: z.string(), path: z.string() }).strict())
      .optional()
      .describe(
        'Each mechanism diagnostic once, by code and its path in the mechanism; kernelIssues gives the message.',
      ),
  })
  .strict()
  .describe(
    "The source's mechanism as the default view delivers it. Present when that view carries Tau topology or a mechanism diagnostic was reported.",
  );

/** @public */
export const evaluateModelOutputSchema = z.object({
  status: z
    .enum(['ready', 'error'])
    .describe(
      'ready when the model evaluated, its default view rendered and its geometry is valid; error otherwise, including when a kernel reports a GEOMETRY_INVALID error such as an open solid.',
    ),
  kernelIssues: z.array(kernelIssueSchema).optional().describe('Issues encountered during evaluation or rendering.'),
  sourceRevision: sourceRevisionSchema.optional().describe('Digests of the source this verdict used.'),
  projectRoot: z.string().min(1).optional().describe('Absolute project root targetFile resolved against.'),
  views: z.array(z.string()).optional().describe('Offered view IDs, default first; present when ready.'),
  instances: z.record(z.string(), z.array(z.object({ id: z.string(), title: z.string() }).strict())).optional(),
  exports: z.record(z.string(), z.string()).optional().describe('Export ID to extension; present when ready.'),
  build: buildReportSchema.optional(),
  tessellation: tessellationReportSchema.optional(),
  summary: modelSummarySchema.optional(),
  mechanism: modelMechanismSchema.optional(),
  capabilities: z
    .object({
      views: z.record(z.string(), optionMetadataSchema),
      exports: z.record(z.string(), optionMetadataSchema),
      targets: z.array(z.string()),
    })
    .optional()
    .describe('Requested option metadata and reachable export targets.'),
});

/**
 * The verdict of an evaluation. A rendered model is not ready when a kernel reports its geometry invalid as an
 * error (an open solid): the mesh still reaches the viewer, but nothing downstream can use the body.
 * @param input - Whether the model evaluated and its default view rendered, and every issue reported
 * @returns The evaluate_model status
 * @public
 */
export const evaluateModelStatus = (input: {
  readonly rendered: boolean;
  readonly issues: ReadonlyArray<Readonly<{ code: string; severity: string }>>;
}): EvaluateModelOutput['status'] =>
  input.rendered && !input.issues.some(({ code, severity }) => code === 'GEOMETRY_INVALID' && severity === 'error')
    ? 'ready'
    : 'error';

/** @public */
export type EvaluateModelInput = z.infer<typeof evaluateModelInputSchema>;

/** @public */
export type EvaluateModelOutput = z.infer<typeof evaluateModelOutputSchema>;

/** @public */
export type BuildReport = z.infer<typeof buildReportSchema>;

/** @public */
export type ModelSummary = z.infer<typeof modelSummarySchema>;

/** @public */
export type ModelMechanism = z.infer<typeof modelMechanismSchema>;
