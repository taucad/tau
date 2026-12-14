/* oxlint-disable no-barrel-files/no-barrel-files -- public package entry */
export { omega, omega as plugin } from '#omega.plugin.js';

export { omegaKernel } from '#omega.kernel.js';
export type { OmegaHandle } from '#omega.kernel.js';
export { adaptOmega, fieldMimeType, lintFieldModule, OmegaAdapterRefusal, omegaFieldLimits } from '#omega-adapter.js';
export type { OmegaAdaptation, OmegaAdapterOptions, OmegaFieldProgram, OmegaFieldUniform } from '#omega-adapter.js';
export {
  omegaClosureSchema,
  omegaEvaluateOptionsSchema,
  omegaGlbExportSchema,
  omegaOptionsSchema,
} from '#omega.schemas.js';
export { omegaLaunchSet, omegaNative } from '#native.js';
