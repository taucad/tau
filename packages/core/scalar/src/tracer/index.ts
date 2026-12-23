/**
 * `@taucad/scalar-core/tracer`: the traced scalar, the runtime rewritten source calls, and the tracer a kernel worker
 * creates for each traced build. The kernel's parameter seam calls `resolve` and `read`.
 */
export { Scalar, isScalar, nodeOf } from '#tracer/scalar.js';
export {
  installScalarRuntime,
  scalarRuntime,
  scalarRuntimeGlobal,
  scalarRuntimeKernelModules,
} from '#tracer/runtime.js';
export { isKernelObject, observeKernelAnswers, observeScalarLeaks } from '#tracer/boundary.js';
export type { KernelAnswer } from '#tracer/boundary.js';
export type { ScalarNode } from '#tracer/scalar.js';
export type { ScalarRuntime } from '#tracer/runtime.js';
export { createScalarTracer } from '#tracer/tracer.js';
export type {
  ScalarCompilation,
  ScalarCompileInput,
  ScalarResolveSite,
  ScalarSite,
  ScalarTraceEscape,
  ScalarTraceGuard,
  ScalarTraceParameter,
  ScalarTraceReport,
  ScalarTracer,
  ScalarTracerOptions,
} from '#tracer/tracer.js';
