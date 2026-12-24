/**
 * Replicad kernel Zod schemas — single source of truth.
 *
 * Consumed by `replicad.kernel.ts` for plugin type inference and runtime validation.
 *
 * Shared OCCT tessellation and mesh export fragments come from `@taucad/occt-core`.
 *
 * @public
 */

import { z } from 'zod';
import { coordinateSystemSchema } from '@taucad/runtime/kernel';
import {
  occtQualityGltfExportSchema,
  occtQualityRenderOptionSchema,
  occtQualityStlExportSchema,
} from '@taucad/occt-core';

/**
 * Custom WASM configuration for injecting non-standard builds at runtime.
 * @public
 */
export const replicadWasmConfigSchema = z.object({
  wasmUrl: z.string(),
  wasmBindingsUrl: z.string(),
});

/**
 * Replicad kernel initialization options schema.
 * @public
 */
export const replicadOptionsSchema = z.object({
  wasm: z
    .union([z.enum(['auto', 'single', 'multi']), replicadWasmConfigSchema])
    .optional()
    .default('auto'),
  ocTracing: z.enum(['off', 'summary', 'per-call']).optional().default('off'),
  libraryTracing: z.enum(['off', 'summary', 'per-call']).optional().default('off'),
  withSourceMapping: z.boolean().optional().default(false),
  tessellationInstancing: z.boolean().optional().default(true),
  /**
   * Live operation tier switch. Omitted, the tier runs whenever the runtime's
   * compute reuse is on; `false` is a real off arm that installs no operation
   * cache and builds no key.
   */
  computeReuse: z.boolean().optional(),
  /**
   * Estimated resident bytes the live operation tier keeps across documents (default 256 MiB). Beyond it the least
   * recently used entries without live dependents are evicted, and their native shapes deleted.
   */
  computeReuseBytes: z.number().int().positive().optional(),
  /**
   * Parameter tracing (charter W31, Q10). On by default: the parametric view replays a delivered build with traced
   * parameters against the operation tier. `false` opts the project out; every numeric parameter is then reported
   * `structural` with reason `opted-out`.
   */
  parameterTracing: z.boolean().optional().default(true),
});

/**
 * Replicad render option schema: `tessellation` is a quality preset (default `high`) or explicit
 * tolerances in millimetres and degrees, never both.
 * @public
 */
// oxlint-disable-next-line unicorn-js/prefer-export-from -- `no-barrel-files` forbids the re-export form outside index.ts.
export const replicadRenderSchema = occtQualityRenderOptionSchema;

/**
 * Options of the `brep` view: `tessellation` sets the edge polylines' deflection, as in the model view. `parametric`
 * answers with a `tau.parametric/0` artifact (`TPA0`) in place of the plain face table (`TFT1`): the same table with
 * a level for every parameter and, where the build could be lifted, the program that moves the table's words.
 * @public
 */
export const replicadBrepRenderSchema = occtQualityRenderOptionSchema.extend({
  parametric: z
    .boolean()
    .default(false)
    .describe('Return the parametric artifact: the table with parameter levels and its word program'),
});

/**
 * Replicad per-format export schemas.
 *
 * Mesh exports take a quality preset (default `high`) or explicit tolerances, never both.
 * STEP uses `coordinateSystemSchema` because replicad transforms shapes for STEP.
 * @public
 */
export const replicadExportSchemas = {
  stl: occtQualityStlExportSchema,
  step: coordinateSystemSchema,
  glb: occtQualityGltfExportSchema,
  gltf: occtQualityGltfExportSchema,
} as const satisfies Record<string, z.ZodType>;
