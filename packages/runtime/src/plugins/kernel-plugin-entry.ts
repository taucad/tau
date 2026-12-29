// oxlint-disable no-barrel-files/no-barrel-files -- package entry path
/**
 * Public author surface for kernels living outside `@taucad/runtime`.
 *
 * Out-of-tree kernels (e.g. `@taucad/openrscad`) consume this entry instead
 * of reaching into the runtime's `#`-prefixed internals. The surface is
 * intentionally minimal: defineKernel, the lifecycle types it touches, and
 * a couple of pure helpers that every existing first-party kernel already
 * depends on.
 *
 * @module
 * @public
 */

export { defineKernelV2 as defineKernel, nonemptyExportFiles } from '#types/runtime-kernel-v2.types.js';
export type {
  Artifact,
  DescribeInput,
  DescribeResult,
  EvaluateInput,
  EvaluateOutput,
  EvaluateResult,
  ExportDeclaration,
  KernelDefinitionV2 as KernelDefinition,
  KernelFactoryV2 as KernelPluginFactory,
  KernelServices,
  RenderInput,
  RenderOutput,
  RenderResult,
  ResolveInput,
  TessellationReport,
  BuildReport,
  KernelBuildReport,
  OperationCost,
  OperationReuse,
  ResolveOutput,
  ViewDeclaration,
  ViewInstance,
  ExportInput,
  ExportOutput,
  KernelExportResult,
} from '#types/runtime-kernel-v2.types.js';
export type {
  KernelExecuteOptions,
  KernelInterrupt,
  KernelInterruptWords,
  KernelFileSystem,
  RealmGroup,
  RealmHold,
  RealmHoldInput,
  RealmResources,
  RuntimeFileSystemBase,
  RuntimeLogger,
  RuntimeLogOptions,
  RuntimeWatchEvent,
  RuntimeWatchRequest,
} from '#types/runtime-kernel.types.js';
export type { ParameterDeclaration } from '@taucad/parameters';

export type {
  ErrorLocation,
  KernelErrorResult,
  KernelIssue,
  KernelIssueType,
  KernelStackFrame,
  KernelSuccessResult,
} from '#types/runtime.types.js';

export type { KernelPlugin } from '#plugins/plugin-types.js';
export { createKernelError, createKernelSuccess } from '#kernels/kernel-helpers.js';
// A kernel that offers a field view returns `createFieldRender(...)` from `render` (field contract v0).
export { createFieldRender, fieldMimeType, fieldViewId } from '@taucad/field-core';
export type { FieldRender } from '@taucad/field-core';
export {
  bindKernelModuleCode,
  convertRawIssuesToKernelIssues,
  createKernelParameterDeclaration,
  createKernelModuleShim,
  enrichIssueLocation,
  extractDefaultParameters,
  isRecordObject,
  loadBinaryFile,
  portableKernelModuleCode,
  registerKernelModule,
  toVmEntryPath,
} from '#kernels/kernel-module-helpers.js';
export {
  declareAuthoredParameters,
  describeModuleParameters,
  registerParamsModule,
} from '#kernels/authored-parameters.js';
export type { DeclareAuthoredParametersInput, DescribeModuleParametersInput } from '#kernels/authored-parameters.js';
export type { RuntimeModuleExports } from '#kernels/kernel-module-helpers.js';
export { checkAbort } from '#framework/cooperative-abort.js';
export { isRenderAbortedError } from '#framework/runtime-operation-errors.js';
export { createRealmGroup } from '#framework/realm-resources.js';
export { named } from '#framework/named.js';
export { getWebAssemblyExceptionConstructor, isWebAssemblyException } from '#framework/wasm-exception.js';
export type { WebAssemblyException } from '#framework/wasm-exception.js';
export {
  createFrameClassifier,
  classifyLibraryFrames,
  demangleStackFrames,
  deriveLocationFromFrames,
  applyLibrarySourceMaps,
  parseStackTrace,
  preserveExportNames,
  resolveSourcePath,
} from '#framework/error-enrichment.js';
export { createKernelLibraryTracer, defineLibraryTracePolicy } from '#framework/kernel-library-tracing.js';
export type { KernelLibraryTraceHandle, KernelLibraryTraceMode } from '#framework/kernel-library-tracing.js';
export { isNode, resolveFileUrl } from '#framework/environment.js';
export { withoutEmscriptenProcessListeners } from '#framework/emscripten-listeners.js';
export { compileWasmStreaming } from '#framework/wasm-loader.js';
export { resolveWasmUrl } from '#framework/wasm-url.js';
export type { MaterializedRender } from '#framework/render-artifact.js';
export { isNotFoundError } from '#filesystem/filesystem-errors.js';
export { asBuffer } from '@taucad/utils/file';
export { hashString, sha256Bytes, sha256String } from '@taucad/utils/hash';
export { resolveImportPath } from '@taucad/utils/import';
export { assertRootedPath, joinRelativePath, resolveRootedPath } from '@taucad/utils/path';
export { jsonSchemaFromJson } from '@taucad/utils/schema';
export { Topic } from '@taucad/events';
export type { TopicOptions, TopicSubscribeOptions, TopicSubscription } from '@taucad/events';
export { coordinateSystemSchema, gltfExportConventionSchema, unitSchema } from '#types/export-option-schemas.js';
export type { CoordinateSystemOptions, UnitOptions } from '#types/export-option-schemas.js';
export { quantity } from '#configuration/zod.js';
export { quantityKinds } from '@taucad/units/quantity';
export type { QuantitySchemaOptions } from '#configuration/zod.js';

export type {
  BuildReuse,
  ComputeAnnouncement,
  ComputeAnnounceResult,
  ComputeBinding,
  ComputeGeneration,
  ComputeGetInput,
  ComputeGetResult,
  ComputePinInput,
  ComputePinResult,
  ComputePutInput,
  ComputePutResult,
  ComputeReleaseInput,
  ComputeRetention,
  ComputeReuseScope,
  ComputeScopeReceipt,
  ComputeScopeSettlement,
  ComputeStore,
  ComputeStoreControl,
  ComputeStoreEngine,
  ComputeStoreEntry,
  ComputeStoreReport,
  ComputeStoreSession,
  ComputeWarmInput,
  ComputeWarmResult,
  CloseComputeScopeInput,
  KernelComputeCapability,
  OpenComputeScopeInput,
  ResidentCacheBinding,
  ResidentCacheStats,
  ResidentExportEntry,
} from '#types/runtime-compute.types.js';
