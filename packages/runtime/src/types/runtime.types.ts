/**
 * Runtime Types
 *
 * Shared types for runtime operations used across the codebase.
 * Includes error types, result types, and provider types.
 *
 * For worker-specific types (dependencies, runtime, input types, middleware),
 * see runtime-kernel.types.ts.
 */

import type { ContentDigest } from '@taucad/cache-core';
import type { backendProviders, kernelProviders } from '@taucad/types/constants';
import type { ExportFidelity, ExportFile } from '@taucad/types';
import type { ExportOffer, ViewOffer } from '#client/runtime-document.types.js';
import type { JSONSchema7 } from '@taucad/json-schema';
import type { ParameterDeclaration, ParameterManifest } from '@taucad/parameters';
import type {
  CollectFormatMap,
  CollectKernelIds,
  ExportContentFor,
  KernelPlugin,
  KnownSourceFormats,
  KnownTargetFormats,
  KnownTranscoderIds,
  MergeExportMap,
  MiddlewarePlugin,
  RenderContentFor,
  RenderOptionsFor,
  RuntimePluginPermissions,
  TranscoderPlugin,
} from '#plugins/plugin-types.js';
import type { TransportDescriptor } from '#transport/runtime-transport-descriptor.types.js';
import type { KernelIssueCode } from '#types/kernel-issue-codes.js';
import type { RuntimeContentInput, RuntimeContentKey } from '#types/runtime-content.types.js';

// =============================================================================
// Error Types
// =============================================================================

/**
 * Classification for stack frame origin.
 * - `user` -- the developer's project code. Visible by default. Used for editor error markers.
 * - `library` -- third-party CAD libraries the user imported (replicad, @jscad/modeling). Visible by default.
 * - `framework` -- runtime worker infrastructure (Proxy traps, bundler, esbuild). Hidden by default.
 * - `runtime` -- V8/Emscripten/WASM boundary frames, `node:` internals, native code. Hidden by default.
 * @public
 */
export type FrameContext = 'user' | 'library' | 'framework' | 'runtime';

/**
 * Stack frame captured during a kernel error, enriched with source mapping and visibility context for error reporting UI.
 * @public
 */
export type KernelStackFrame = {
  fileName?: string;
  functionName?: string;
  lineNumber?: number;
  columnNumber?: number;
  source?: string;
  /** Classification of the frame's origin for visibility and error location purposes */
  context?: FrameContext;
};

/**
 * Source location for an error (file, line, column range) used for editor markers and navigation.
 * @public
 */
export type ErrorLocation = {
  fileName: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber?: number;
  endColumn?: number;
};

/**
 * Classification of the origin or cause of a kernel issue for filtering and display.
 * @public
 */
export type KernelIssueType = 'compilation' | 'runtime' | 'kernel' | 'connection' | 'unknown';

/**
 * Severity level for kernel issues, used for prioritization and UI presentation.
 * @public
 */
export type IssueSeverity = 'error' | 'warning' | 'info';

/**
 * What a capacity limit refused, in the producer's own unit.
 *
 * `KernelIssue.details` stays `unknown`: a producer opts in with
 * `satisfies ResourceLimitDetails`, and a reader checks the shape before it
 * trusts it, so an older or third-party producer yields no limit details rather
 * than a guessed number. A supervisor that kills a host for a limit reports the
 * same shape as the host exit's `exceeded`.
 *
 * @public
 *
 * @example <caption>Report the limit a build refused</caption>
 * ```typescript
 * import type { KernelIssue, ResourceLimitDetails } from '@taucad/runtime/types';
 *
 * const issue: KernelIssue = {
 *   message: 'The SDF expression compiles to more instructions than PicoVoxel allows.',
 *   code: 'RESOURCE_LIMIT',
 *   severity: 'error',
 *   details: {
 *     limit: 'picovoxel.tape.instructions',
 *     unit: '{instruction}',
 *     maximum: 65_536,
 *     demand: { kind: 'unknown' },
 *     origin: 'default',
 *   } satisfies ResourceLimitDetails,
 * };
 * ```
 */
export type ResourceLimitDetails = Readonly<{
  /** Stable id `{owner}.{limit}`, such as `picovoxel.tape.instructions` or `host.utility.resident`. */
  limit: string;
  /** UCUM unit of `maximum` and `demand`: `By`, `{triangle}`, `{instance}`, `ms`. */
  unit: string;
  /** The effective limit that applied. */
  maximum: number;
  /** What the refused work needed. Unknown is not zero. */
  demand: Readonly<{ kind: 'measured' | 'estimated'; value: number }> | Readonly<{ kind: 'unknown' }>;
  /** Where `maximum` came from. */
  origin: 'default' | 'host-option' | 'profile';
}>;

/**
 * A check the kernel placed in a view: the id of the marker that a view's own document draws for this issue, such as
 * `marker:3` in a board drawing's electrical document.
 *
 * Like {@link ResourceLimitDetails}, a producer opts in with `satisfies IssueMarkerDetails` beside its other details,
 * and a reader checks the shape before it offers to show the marker (the viewer's `readIssueMarker`). The id is scoped to the
 * evaluation that reported the issue; an issue without one has nothing to show on the canvas.
 *
 * @public
 *
 * @example <caption>Report a check that the board view marks</caption>
 * ```typescript
 * import type { IssueMarkerDetails, KernelIssue } from '@taucad/runtime/types';
 *
 * const issue: KernelIssue = {
 *   message: 'Pads C4.1 and C4.2 are 0.08 mm apart; the minimum is 0.1 mm.',
 *   code: 'RUNTIME',
 *   severity: 'error',
 *   details: { marker: 'marker:0' } satisfies IssueMarkerDetails,
 * };
 * ```
 */
export type IssueMarkerDetails = Readonly<{
  /** The marker's id in the view's document. */
  marker: string;
}>;

/**
 * Diagnostic produced by a kernel operation — displayed in the editor's
 * problem panel and used for error markers. The `code` discriminator is
 * the canonical classification surface; consumers must never inspect
 * `message` to decide how to handle an issue.
 *
 * @public
 */
export type KernelIssue = {
  message: string;
  /**
   * Typed discriminator used by every consumer — `RuntimeClient`, the UI,
   * telemetry — to classify the issue. Replaces all
   * `issue.message.startsWith(...)` patterns.
   */
  code: KernelIssueCode;
  location?: ErrorLocation;
  stack?: string;
  stackFrames?: KernelStackFrame[];
  details?: unknown;
  type?: KernelIssueType;
  severity: IssueSeverity;
};

// =============================================================================
// Result Types
// =============================================================================

/**
 * The exact source a request-scoped kernel operation read, in the digest vocabulary that
 * `ParameterManifest.identity.sourceFiles` already uses.
 *
 * `files` covers the entry **and** its resolved dependency closure: one entry per project source
 * file the operation resolved, keyed by rooted path, valued with the SHA-256 digest of the bytes
 * this operation read, or `'missing'` for an import that resolved to no file. It is the closure the
 * operation actually hashed, so it excludes `node_modules` and anything the kernel never read.
 *
 * Comparing it with the digest a write reported for the same path is what makes a stale answer
 * self-diagnosing (blueprint R4, invariant I5).
 * @public
 */
export type SourceRevision = Readonly<{
  /** Rooted path of the entry file the operation evaluated. */
  entry: string;
  /** Content digest per rooted source path; `'missing'` where the import resolved to no file. */
  files: Readonly<Record<string, ContentDigest | 'missing'>>;
}>;

/**
 * Successful kernel operation outcome. Non-fatal warnings are preserved in `issues` alongside the operation data.
 * @public
 */
export type KernelSuccessResult<T> = {
  success: true;
  data: T;
  issues: KernelIssue[];
  serializedNativeHandle?: unknown;
  /**
   * The source revision this result was computed from.
   *
   * Populated by the request-scoped operations (`evaluateModel`, `getParameters`, `exportModel`,
   * `snapshotSource`); absent on autonomous preview results and on results produced before any
   * closure was resolved.
   */
  sourceRevision?: SourceRevision;
  /**
   * Produce the durable native-handle snapshot on demand (D12).
   *
   * No display render reads a snapshot, so a kernel that can make one hands over this thunk and
   * pays for it only where something asks: an export, a reheat, or a cache write. It resolves
   * `undefined` once the handle it would read has been disposed, and is stripped from every
   * published result — it is a function, and functions do not cross the wire.
   */
  serializeNativeHandleSnapshot?: () => unknown;
};

/**
 * Failed kernel operation outcome. Inspect `issues` for error messages, source locations, and stack traces.
 * @public
 */
export type KernelErrorResult = {
  success: false;
  issues: KernelIssue[];
  /**
   * The source revision the failing operation had already resolved, when it got that far.
   *
   * A failure is the case provenance matters most for — "render failed" against bytes the caller
   * has since replaced reads exactly like a failure against the current ones.
   */
  sourceRevision?: SourceRevision;
};

/**
 * Discriminated union returned by all kernel operations. Branch on `success` to access data or error diagnostics.
 * @public
 */
export type KernelResult<T> = KernelSuccessResult<T> | KernelErrorResult;

// =============================================================================
// Provider Types
// =============================================================================

/**
 * Application-recognized first-party CAD kernel identifier.
 * @public
 */
export type KernelProvider = (typeof kernelProviders)[number];
/**
 * Backend provider identifier for geometry export and processing pipelines.
 * @public
 */
export type BackendProvider = (typeof backendProviders)[number];

/**
 * All recognized first-party kernel IDs.
 * @public
 */
export type KnownKernelProvider = KernelProvider;

/**
 * A kernel's name, which its author chooses in `defineKernel`, so it is not an id kind.
 * Provides intellisense for first-party kernels while accepting arbitrary
 * third-party IDs (e.g. `'manifold'`, `'cadquery'`) without type errors.
 * @public
 */
export type KernelProviderName = KnownKernelProvider | (string & {});
/** @deprecated Use {@link KernelProviderName}. @public */
export type { KernelProviderName as KernelProviderId };

/**
 * A single runtime worker registration.
 * Bundles the kernel module URL and initialization options together.
 * Array position in `KernelModules` determines selection priority.
 * @public
 */
export type KernelRegistration = {
  id: KernelProviderName;
  options?: Record<string, unknown>;
  /** File extensions this kernel handles (e.g. ['scad'], ['ts', 'js']). '*' is a catch-all. */
  extensions?: string[];
  /** For JS/TS kernels: regex to match against file content to determine if this kernel handles it. */
  detectImport?: RegExp;
  /**
   * Bare-specifier module names this kernel provides (e.g. ['replicad'], ['@jscad/modeling']).
   * Used by the framework for bundle-based transitive detection: the bundler's detectImports()
   * reports which modules are imported, and the framework matches them against these names
   * to select the correct kernel.
   */
  builtinModuleNames?: string[];
  /**
   * URL of the defineKernel module for this kernel.
   * The runtime worker dynamically imports this module to load the kernel.
   */
  kernelModuleUrl: string;
};

/**
 * Ordered array of runtime worker registrations.
 * Position determines selection priority (first match wins).
 * @public
 */
export type KernelModules = KernelRegistration[];

// =============================================================================
// Middleware Options Types
// =============================================================================

/**
 * A single middleware registration.
 * The worker dynamically imports the module at `url` and resolves it
 * as a KernelMiddleware. Options are validated against the middleware's
 * optionsSchema, with the schema providing defaults for missing fields.
 * @public
 */
export type MiddlewareRegistration = {
  /** URL of the middleware module (obtained via `?url` import at build time) */
  url: string;
  /** Whether this middleware is active. Defaults to `true`. */
  enabled?: boolean;
  /** Options validated against the middleware's optionsSchema */
  options?: Record<string, unknown>;
};

/**
 * Ordered array of middleware registrations.
 * Position determines onion-model wrapping order (first = outermost).
 * @public
 */
export type MiddlewareRegistrations = MiddlewareRegistration[];

// =============================================================================
// Bundler Options Types
// =============================================================================

/**
 * A single bundler registration.
 * The worker dynamically imports the module at `bundlerModuleUrl` and resolves it
 * as a BundlerDefinition. The `extensions` field declares which file types this
 * bundler handles; the framework routes detectImports/bundle calls accordingly.
 * @public
 */
export type BundlerRegistration = {
  /** URL of the bundler module (obtained via `?url` import at build time) */
  bundlerModuleUrl: string;
  /** File extensions this bundler handles */
  extensions: string[];
  /** Bundler-specific options passed to initialize() */
  options?: Record<string, unknown>;
};

/**
 * Array of bundler registrations.
 * The framework selects the appropriate bundler by matching file extension.
 * @public
 */
export type BundlerRegistrations = BundlerRegistration[];

// =============================================================================
// Operation Result Types
// =============================================================================

/** Internal result of replaying evaluation to restore a native handle. @public */
export type CreateGeometryResult = KernelResult<undefined>;

/**
 * Outcome of extracting customizer parameters from a CAD script, used to render the parameter editor UI.
 * @public
 */
export type GetParameterDeclarationsResult = KernelResult<ParameterDeclaration>;

/** Admitted effective parameter manifest returned after the complete middleware chain. @public */
export type GetParametersResult = KernelResult<ParameterManifest>;

/**
 * Outcome of inferring a human-readable name from a CAD script, used as the default project title.
 * @public
 */
export type ExtractNameResult = KernelResult<string | undefined>;

/**
 * Outcome of exporting CAD geometry to a downloadable file format (STL, STEP, glTF, etc.).
 * @public
 */
export type ExportGeometryResult = KernelResult<ExportFile[]>;

// =============================================================================
// Capabilities Manifest Types
// =============================================================================

type RuntimeCapabilityRegistrationCommon = {
  readonly id: string;
  readonly permissions?: RuntimePluginPermissions;
};

/**
 * One transcoded route a kernel export feeds: `document.export(targetFormat)` writes the export, then the transcoder
 * converts it. The route's option and content forms stay on {@link CapabilitiesManifest.routes}.
 * @public
 */
export type DeclaredExportRoute = Readonly<{
  targetFormat: string;
  transcoderId: NonNullable<ExportRoute['transcoderId']>;
  fidelity: ExportFidelity;
}>;

/** A view a kernel declares: its ID, title and media type, known before the kernel loads. @public */
export type DeclaredView<Id extends string = string, Mime extends string = string> = Readonly<
  Pick<ViewOffer<Id>, 'id' | 'title'> & { mimeType: Mime }
>;

/**
 * An export a kernel declares, with its file shape (media type and extension) and the transcoded routes it feeds.
 * `routes` lists the formats `document.export(targetFormat)` makes from this export through a transcoder; it is absent
 * when the export serves none, such as when another export writes that format directly.
 * @public
 */
export type DeclaredExport<
  Id extends string = string,
  Mime extends string = string,
  Extension extends string = string,
> = Readonly<
  Pick<ExportOffer<Id>, 'id' | 'title'> & {
    mimeType: Mime;
    extension: Extension;
    routes?: readonly DeclaredExportRoute[];
  }
>;

type MimeOf<Declaration> = Declaration extends { readonly mimeType: infer Mime extends string } ? Mime : string;
type ExtensionOf<Declaration> = Declaration extends { readonly extension: infer Extension extends string }
  ? Extension
  : string;

// oxlint-disable @typescript-eslint/no-explicit-any -- infer requires existential plugin slots, as `KernelViews` does.
/** The declared views of one kernel plugin, narrowed to its view IDs when its type carries them. */
type DeclaredViewsOf<Kernel> =
  Kernel extends KernelPlugin<any, any, any, any, any, any, any, infer Views>
    ? unknown extends Views
      ? DeclaredView
      : string extends keyof Views
        ? DeclaredView
        : { [Id in keyof Views & string]: DeclaredView<Id, MimeOf<Views[Id]>> }[keyof Views & string]
    : DeclaredView;

/** The declared exports of one kernel plugin, narrowed to its export IDs when its type carries them. */
type DeclaredExportsOf<Kernel> =
  Kernel extends KernelPlugin<any, any, any, any, any, any, any, any, infer Exports>
    ? unknown extends Exports
      ? DeclaredExport
      : string extends keyof Exports
        ? DeclaredExport
        : {
            [Id in keyof Exports & string]: DeclaredExport<Id, MimeOf<Exports[Id]>, ExtensionOf<Exports[Id]>>;
          }[keyof Exports & string]
    : DeclaredExport;
// oxlint-enable @typescript-eslint/no-explicit-any

type RuntimeKernelRegistration<Kernel> = Kernel extends {
  readonly id: infer Id extends string;
  readonly extensions: infer Extensions extends readonly string[];
}
  ? RuntimeCapabilityRegistrationCommon & {
      readonly kind: 'kernel';
      readonly id: Id;
      readonly extensions: Extensions;
      /** The kernel's {@link KernelPlugin.builtinDependencies}. */
      readonly builtinDependencies?: Readonly<Record<string, string>>;
      /**
       * Every view the kernel declares, in declaration order (the first is its default view). An evaluation can offer
       * fewer: `evaluation.views` is the list for one model. Absent from a worker that predates the field.
       */
      readonly views?: ReadonlyArray<DeclaredViewsOf<Kernel>>;
      /**
       * Every export the kernel declares, with its file shape and the transcoded routes it feeds. An evaluation can
       * offer fewer: `evaluation.exports` is the list for one model. Absent from a worker that predates the field.
       */
      readonly exports?: ReadonlyArray<DeclaredExportsOf<Kernel>>;
    }
  : never;

/** One capability registration surfaced through the capabilities manifest. @public */
export type RuntimeCapabilityRegistration<
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any -- variance over concrete kernel registrations
  Kernels extends ReadonlyArray<KernelPlugin<any, any, any, any, any, any>> = KernelPlugin[],
> =
  | RuntimeKernelRegistration<Kernels[number]>
  | (RuntimeCapabilityRegistrationCommon & {
      readonly kind: 'middleware' | 'bundler' | 'transcoder';
    });

/**
 * A single export route exposed by the worker. Represents either a direct
 * kernel export (when {@link ExportRoute.transcoderId} is `undefined` and
 * `sourceFormat === targetFormat`) or a single-hop transcoder-routed export.
 *
 * Routes are ordered in {@link CapabilitiesManifest.routes} by manifest preference:
 * the framework selects the first matching route for a target format, optionally
 * narrowed by a kernel hint via {@link RuntimeClient.bestRouteFor}.
 *
 * The `Kernels` and `Transcoders` generics flow as a top-level type bag through
 * {@link RuntimeClient}, allowing each leaf field (`targetFormat`, `kernelId`,
 * `sourceFormat`, `transcoderId`, `defaults`) to project narrowly via the
 * `Known*` helper types in `@taucad/runtime`. Wide defaults preserve today's
 * `FileExtension`/`string`/`Record<string, unknown>` shape so the on-wire
 * manifest type emitted by the worker stays unchanged.
 *
 * @template Kernels - Tuple of registered `KernelPlugin`s (carries `FormatMap`/`Id`)
 * @template Transcoders - Tuple of registered `TranscoderPlugin`s (carries `EdgeMap`/`Id`)
 * @template Format - Specific target format (defaults to the union of all known targets)
 * @template Kernel - Specific kernel id (defaults to the union of all known kernel ids)
 * @public
 */
// oxlint-disable @typescript-eslint/no-explicit-any -- variance: bag projection over heterogeneous tuples
export type ExportRoute<
  Kernels extends ReadonlyArray<KernelPlugin<any, any, any, any, any, any>> = KernelPlugin[],
  Middleware extends ReadonlyArray<MiddlewarePlugin<any, any, any>> = MiddlewarePlugin[],
  Transcoders extends ReadonlyArray<TranscoderPlugin<any, any, any, any, any>> = TranscoderPlugin[],
  Format extends KnownTargetFormats<Kernels, Transcoders> = KnownTargetFormats<Kernels, Transcoders>,
  Kernel extends CollectKernelIds<Kernels> = CollectKernelIds<Kernels>,
> = {
  targetFormat: Format;
  kernelId: Kernel;
  sourceFormat: KnownSourceFormats<Kernels>;
  transcoderId?: KnownTranscoderIds<Transcoders>;
  fidelity: ExportFidelity;
  exportOptions: {
    schema: JSONSchema7;
    defaults: Format extends keyof MergeExportMap<
      CollectFormatMap<ReadonlyArray<Extract<Kernels[number], KernelPlugin<any, any, Kernel, any, any>>>>,
      Transcoders
    >
      ? MergeExportMap<
          CollectFormatMap<ReadonlyArray<Extract<Kernels[number], KernelPlugin<any, any, Kernel, any, any>>>>,
          Transcoders
        >[Format]
      : Record<string, unknown>;
  };
  /** Framework content supported by this exact concrete route. Omitted when empty. */
  content?: ContentCapability<ExportContentFor<Kernels, Middleware, Transcoders, Format, Kernel>>;
};
// oxlint-enable @typescript-eslint/no-explicit-any

/**
 * Pre-computed JSON Schema and defaults for a kernel's render options.
 * Indexed by kernel id in {@link CapabilitiesManifest.renderCapabilities} for O(1)
 * lookup of the active kernel's render-option form.
 *
 * The `Kernel` generic narrows `defaults` to the specific render options
 * inferred from the registered kernel's `render.optionsSchema` via
 * {@link RenderOptionsFor}.
 *
 * @template Kernels - Tuple of registered `KernelPlugin`s
 * @template Kernel - Specific kernel id (defaults to the union of all known kernel ids)
 * @public
 */
// oxlint-disable @typescript-eslint/no-explicit-any -- variance: bag projection over heterogeneous tuples
export type RenderCapability<
  Kernels extends ReadonlyArray<KernelPlugin<any, any, any, any, any, any>> = KernelPlugin[],
  Middleware extends ReadonlyArray<MiddlewarePlugin<any, any, any>> = MiddlewarePlugin[],
  Kernel extends CollectKernelIds<Kernels> = CollectKernelIds<Kernels>,
> = {
  renderOptions: {
    schema: JSONSchema7;
    defaults: RenderOptionsFor<Kernels, Kernel>;
  };
  /** Framework content supported by this kernel's composed render route. */
  content?: ContentCapability<RenderContentFor<Kernels, Middleware, Kernel>>;
  /** Cooperative cancellation support for in-flight renders. */
  cancellation?: 'cooperative';
  /**
   * The schema and defaults of the kernel's evaluate options; absent when it declares none. A request-scoped export
   * opens its document with the export's own values for these keys, so its first evaluation is the export's build.
   */
  evaluateOptions?: { schema: JSONSchema7; defaults: Record<string, unknown> };
};
// oxlint-enable @typescript-eslint/no-explicit-any

/**
 * Complete capabilities manifest emitted by the worker during initialization
 * and re-emitted whenever the runtime's resolved capabilities change.
 *
 * Consumers are encouraged to access this manifest only through the helpers
 * exposed on {@link RuntimeClient} (`routesFor`, `bestRouteFor`) so framework
 * tiebreak rules stay encapsulated.
 *
 * The `Kernels` and `Transcoders` generics flow from {@link RuntimeClient} so
 * route fields and per-kernel render schemas narrow to exactly the registered
 * plugins. Wide defaults reproduce the on-wire manifest shape emitted by the
 * worker.
 *
 * @template Kernels - Tuple of registered `KernelPlugin`s
 * @template Transcoders - Tuple of registered `TranscoderPlugin`s
 * @public
 */
// oxlint-disable @typescript-eslint/no-explicit-any -- variance: bag projection over heterogeneous tuples
export type CapabilitiesManifest<
  Kernels extends ReadonlyArray<KernelPlugin<any, any, any, any, any, any>> = KernelPlugin[],
  Middleware extends ReadonlyArray<MiddlewarePlugin<any, any, any>> = MiddlewarePlugin[],
  Transcoders extends ReadonlyArray<TranscoderPlugin<any, any, any, any, any>> = TranscoderPlugin[],
> = {
  registrations: ReadonlyArray<RuntimeCapabilityRegistration<Kernels>>;
  routes: ReadonlyArray<ExportRoute<Kernels, Middleware, Transcoders>>;
  // Inline the per-kernel schema shape (rather than referencing
  // `RenderCapability<Kernels, K>`) so the mapped-type expansion does not
  // bind the named generic invariantly. This preserves narrow → wide
  // assignability at the structural level: every narrow
  // `{ <id>?: { schema; defaults } }` collapses cleanly into the wide
  // index signature `{ [x: string]?: { schema; defaults } }`.
  renderCapabilities: {
    [K in CollectKernelIds<Kernels>]?: {
      renderOptions: {
        schema: JSONSchema7;
        defaults: RenderOptionsFor<Kernels, K>;
      };
      content?: ContentCapability<RenderContentFor<Kernels, Middleware, K>>;
      /** Cooperative cancellation support for in-flight renders. */
      cancellation?: 'cooperative';
      /** The schema and defaults of the kernel's evaluate options; absent when it declares none. */
      evaluateOptions?: { schema: JSONSchema7; defaults: Record<string, unknown> };
    };
  };
};
// oxlint-enable @typescript-eslint/no-explicit-any

/**
 * Transport-side capabilities surfaced under
 * {@link RuntimeCapabilities.transport}. Carries the diagnostic descriptor
 * the transport publishes through `client.describe()`. Diagnostic overlays
 * read this without branching on transport identity.
 *
 * @public
 */
export type TransportCapabilities = {
  readonly descriptor: TransportDescriptor;
};

/**
 * Kernel-derived capabilities and diagnostic transport descriptor exposed at
 * {@link RuntimeClient.capabilities}. Whether external file edits trigger a
 * document evaluation depends on the filesystem adapter's `watch` support.
 *
 * @template Kernels - Tuple of registered `KernelPlugin`s
 * @template Transcoders - Tuple of registered `TranscoderPlugin`s
 * @public
 */
// oxlint-disable @typescript-eslint/no-explicit-any -- variance: bag projection over heterogeneous tuples
export type RuntimeCapabilities<
  Kernels extends ReadonlyArray<KernelPlugin<any, any, any, any, any>> = KernelPlugin[],
  Middleware extends ReadonlyArray<MiddlewarePlugin<any, any, any>> = MiddlewarePlugin[],
  Transcoders extends ReadonlyArray<TranscoderPlugin<any, any, any, any, any>> = TranscoderPlugin[],
> = CapabilitiesManifest<Kernels, Middleware, Transcoders> & {
  readonly transport: TransportCapabilities;
};
// oxlint-enable @typescript-eslint/no-explicit-any

/** JSON Schema plus operation defaults for the content keys on one route. @public */
export type ContentCapability<Keys extends RuntimeContentKey = RuntimeContentKey> = {
  schema: JSONSchema7;
  defaults: Pick<RuntimeContentInput, Keys>;
};
