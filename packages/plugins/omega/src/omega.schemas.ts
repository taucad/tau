import { isAbsolute } from 'node:path';

import { z } from 'zod';

const absolutePath = z.string().min(1).refine(isAbsolute, 'Expected an absolute path');

/**
 * The sandboxed `omega` executable, its digest and the closure root the sandbox may read.
 * @public
 */
export const omegaClosureSchema = z.strictObject({
  executablePath: absolutePath,
  executableSha256: z.string().regex(/^[\da-f]{64}$/iu, 'Expected a SHA-256 digest'),
  runtimePath: absolutePath,
});

/**
 * `omega`'s options: an optional explicit closure (otherwise the kernel binds to its sealed closure when it
 * initializes) and the host's bounds. `omega()` with no options is a complete listing.
 * @public
 */
export const omegaOptionsSchema = z.strictObject({
  closure: omegaClosureSchema.optional(),
  /** Milliseconds. Zero waits for completion or cancellation. */
  requestTimeout: z.number().int().nonnegative().default(0),
  /** Optional host policy; by default only the representable byte length is bounded. */
  maxArtifactBytes: z.number().int().positive().default(Number.MAX_SAFE_INTEGER),
  /**
   * Milliseconds the full worker may spend finding a box for one evaluation; zero keeps the `@scene` cube. Only a
   * full (cgo) worker has an evaluator; the compile-only worker ignores it.
   */
  boundsBudget: z.number().int().nonnegative().default(0),
  /** `distance.stepScale` of every artifact: Omega fields are conservative with rare steep spots. */
  stepScale: z.number().positive().max(1).default(0.7),
});

/**
 * Per-evaluation options: `gradient` asks Omega for the analytic gradient entry, which multiplies module size (by 2
 * to 18 on the measured models) and is refused above the module limit.
 * @public
 */
export const omegaEvaluateOptionsSchema = z.strictObject({
  gradient: z.boolean().default(false),
  multiBody: z.enum(['nearest', 'union']).default('nearest'),
});

/**
 * Options of the `glb` export, meshed by Omega's own mesher in a full worker.
 * @public
 */
export const omegaGlbExportSchema = z.strictObject({
  /** Octree depth of Omega's dual-contouring mesher, 4 to 11; Omega's own default is 9. */
  subdivision: z.number().int().min(4).max(11).default(7),
  algorithm: z.enum(['mdc-repair', 'mdc', 'marching-cubes']).default('mdc-repair'),
});
