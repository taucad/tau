import type { KernelIssue } from '#types/runtime.types.js';
import type { GetDependenciesResult } from '#types/runtime-dependency.types.js';

/** Result of bundling one entry and its transitive dependencies. @public */
export type BundleResult = {
  code: string;
  sourceMap?: string;
  issues: KernelIssue[];
  success: boolean;
  dependencies: string[];
  /**
   * The dependencies the code names by path instead of embedding (an imported 3D model is a project-file
   * reference). A build key read from the bundle (`sourceIdentity: 'bundle'`) still reads their content.
   */
  referencedPaths?: string[];
  unresolvedPaths: string[];
};

/** Result of executing bundled code. @public */
export type ExecuteResult<T = unknown> =
  | { success: true; value: T; entryUrl?: string }
  | { success: false; issues: KernelIssue[] };

/** A preloaded module registered with a runtime bundler. @public */
export type BuiltinModule = {
  code: string;
  version: string;
  /** Script global that bundles bind to this module; bound only when `registryExpression` is set. */
  globalName?: string;
  /**
   * The npm package this module comes from, as a project declares it in `package.json`.
   *
   * `name` is the dependency key a model imports (`replicad`). `spec` is the exact npm spec of the
   * package Tau runs: a plain version (`3.4.1`) when the installed package publishes under `name`,
   * or an npm alias (`npm:@taulabs/replicad@1.1.0-taulabs.0`) when Tau runs a differently named
   * package, such as a fork, under that key. A subpath module (`manifold-3d/manifoldCAD`) carries
   * the identity of the package that owns it. Absent for a module with no npm package.
   */
  package?: { readonly name: string; readonly spec: string };
  /** JavaScript expression evaluating to the module's exports, which a bundle binds to `globalName`. */
  registryExpression?: string;
};

/**
 * One project module as a bundler hands it to a kernel's source transform.
 * @public
 */
export type KernelSourceModule = Readonly<{
  /** Root-relative runtime path of the module. */
  path: string;
  /**
   * The module's JavaScript. A bundler that removes TypeScript or JSX syntax before the transform says so in
   * `sourceMap`; otherwise `code` is the project's own text and `lang` names its syntax.
   */
  code: string;
  /** The syntax of `code`; the transform returns the same syntax. */
  lang: 'js' | 'jsx' | 'ts' | 'tsx';
  /** Source map (version 3 JSON) from `code` back to the project's text, when the bundler changed it first. */
  sourceMap?: string;
  /**
   * Parse `code` into an ESTree `Program` whose nodes carry `start` and `end` offsets into `code` (TypeScript-ESTree
   * for `ts` and `tsx`). The bundler's own parser, so a transform adds none.
   */
  parse(code: string): Readonly<{ type: string; start: number; end: number }>;
}>;

/**
 * A source transform a kernel asks the bundler to apply to project modules: files of the project itself, never a
 * package, a built-in module or a remote import. A bundle made with a transform is never served from, or stored
 * in, the cache of untransformed bundles.
 * @public
 */
export type KernelSourceTransform = Readonly<{
  /** Names the transform and its options, for diagnostics. */
  name: string;
  /**
   * Rewrite one project module.
   * @param module - The module, its syntax and the bundler's parser.
   * @returns The rewritten source, in the module's syntax.
   */
  transform(module: KernelSourceModule): string;
}>;

/**
 * Options of one `KernelBundler.bundle` call.
 * @public
 */
export type KernelBundleOptions = Readonly<{
  /** A transform applied to every project module of this bundle. */
  transform?: KernelSourceTransform;
}>;

/** Bundler service exposed to kernels. @public */
export type KernelBundler = {
  /**
   * Identity of the kernel worker this bundler serves. `registerKernelModule` keys built-in
   * modules by it, so workers sharing a realm never resolve each other's modules.
   */
  readonly registryScope?: string;
  bundle(entryPath: string, options?: KernelBundleOptions): Promise<BundleResult>;
  resolveDependencies(entryPath: string): Promise<GetDependenciesResult>;
  registerModule(name: string, entry: BuiltinModule): void;
};
