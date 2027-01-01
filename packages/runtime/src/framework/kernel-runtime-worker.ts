/**
 * Kernel Runtime Worker
 *
 * A generic worker that hosts kernel plugins defined by a worker-owned runtime definition.
 * Replaces the pattern of one Worker per kernel with a single Worker per compilation
 * unit that loads only the WASM runtime it needs.
 *
 * Kernel selection:
 * 1. Extension-based fast path: .scad -> OpenRSCAD, .kcl -> KCL
 * 2. Import-based: for .ts/.js files, bundles the entry and inspects imports
 * 3. Caches selection for subsequent renders of the same file
 *
 * This worker extends KernelWorker to reuse all infrastructure:
 * file caching, middleware chain, telemetry, and the MessagePort dispatcher.
 */

// oxlint-disable-next-line import-x/no-unassigned-import -- side-effect: stubs `document` before any bundler modulepreload code runs
import '#framework/worker-preload-polyfill.js';
import type { JSONSchema7 } from '@taucad/json-schema';
import type {
  CreateGeometryResult,
  ExportGeometryResult,
  GetParameterDeclarationsResult,
  KernelIssue,
} from '#types/runtime.types.js';
import type {
  ExportGeometryInput,
  GetDependenciesInput,
  GetParametersInput,
  KernelRuntime,
} from '#types/runtime-kernel.types.js';
import type {
  Artifact,
  EvaluateResult,
  KernelOffers,
  RenderResult,
  RenderOutput,
  ExportOutput,
  KernelDefinitionV2,
  KernelExportDeclarations,
  KernelViewDeclarations,
  ViewInstance,
} from '#types/runtime-kernel-v2.types.js';
import type { ExportOffer, ViewOffer } from '#client/runtime-document.types.js';
import type { GetDependenciesResult } from '#types/runtime-dependency.types.js';
import type { RuntimeSpanTracer } from '#types/runtime-tracer.types.js';
import { carriedKernelIssues, KernelWorker } from '#framework/kernel-worker.js';
import type { EvaluationSlot, KernelBinding, NativeBuildInput, OperationOwner } from '#framework/render-artifact.js';
import { isRenderAbortedError } from '#framework/runtime-operation-errors.js';
import { preserveMethodNames } from '#framework/named.js';
import { isWebAssemblyException } from '#framework/wasm-exception.js';
import { createKernelError } from '#kernels/kernel-helpers.js';
import { admitKernelOptions } from '#framework/kernel-option-admission.js';
import { admitKernelBuildReport } from '#framework/kernel-build-report.js';
import type { KernelPlugin } from '#plugins/plugin-types.js';
import type { RuntimeContentInput, RuntimeContentKey } from '#types/runtime-content.types.js';
import type { RenderRequest } from '#types/runtime-middleware-v2.types.js';
import type { AnyRuntimeDefinition } from '#worker/runtime-definition.js';
import { resolveRuntimeDefinition } from '#worker/runtime-definition.js';
import { resolveRuntimePluginDefinition } from '#plugins/plugin-runtime-definition.js';
import type { ObservedKernelHeap } from '#framework/worker-operation-observer.js';
import type { RuntimePluginDefinitionCarrier } from '#plugins/plugin-runtime-definition.js';
import { RuntimeAlreadyInitializedError } from '#transport/runtime-transport.types.js';
import { sourcePathMatchesExtensions } from '@taucad/utils/file';
import type { z } from 'zod';

type WorkerKernelDefinition = KernelDefinitionV2<
  string,
  readonly string[],
  unknown,
  unknown,
  unknown,
  z.ZodType | undefined,
  z.ZodObject<z.ZodRawShape> | undefined,
  KernelViewDeclarations,
  KernelExportDeclarations
>;

/**
 * Configuration for a kernel plugin within the runtime worker.
 */
type KernelPluginEntry = KernelPlugin<Record<string, unknown>, unknown> &
  RuntimePluginDefinitionCarrier<WorkerKernelDefinition>;

type LoadedKernel = {
  entry: KernelPluginEntry;
  definition: WorkerKernelDefinition;
  ctx: unknown;
  initialized: boolean;
  options: Record<string, unknown>;
};

type RuntimeKernelBinding = KernelBinding<LoadedKernel>;

type RuntimeWorkerOptions = Record<string, never>;

type KernelRuntimeWorkerOptions = {
  readonly runtime: AnyRuntimeDefinition;
};

/**
 * Generic kernel runtime worker.
 * Loads worker-owned kernel definitions and delegates to the active kernel.
 */
/** How a kernel was selected. */
type SelectionMethod = 'regex' | 'bundler' | 'extension' | 'catchall';

type KernelSelection = {
  kernel: LoadedKernel;
  method: SelectionMethod;
};

/** Maximum registered extensions named in an unhandled-extension diagnostic before eliding. */
const listedExtensionLimit = 12;

/** Whether a kernel's digest is one the runtime passes on; any other value counts as none. */
const isArtifactDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[\u0021-\u007E]{1,128}$/u.test(value);

/**
 * The view a request that names none renders: the first offered view that is not a BRep table. A table is reached by
 * choice only, never by default (D24), whatever order the kernel lists its views in.
 */
const defaultViewId = (
  offered: readonly string[],
  views: Readonly<Record<string, Readonly<{ mimeType: string }> | undefined>>,
): string | undefined => offered.find((id) => views[id]?.mimeType !== 'model/vnd.tau.brep-table');

const isViewInstance = (value: unknown): value is ViewInstance =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  value.id.length > 0 &&
  'title' in value &&
  typeof value.title === 'string' &&
  value.title.length > 0;

/**
 * Describe why an entry matched no kernel: its extension and the ones the runtime does handle.
 *
 * @param entryPath - Canonical path of the entry that matched no kernel.
 * @param kernels - Kernel registrations composing the runtime.
 * @returns A diagnostic naming the unhandled extension and the registered ones.
 */
const describeUnhandledExtension = (entryPath: string, kernels: readonly KernelPluginEntry[]): string => {
  const dotIndex = entryPath.lastIndexOf('.');
  const extension = dotIndex > 0 ? entryPath.slice(dotIndex) : entryPath.slice(entryPath.lastIndexOf('/') + 1);
  const handled = [...new Set(kernels.flatMap((kernel) => kernel.extensions))].filter((candidate) => candidate !== '*');
  const listed = handled.slice(0, listedExtensionLimit).join(', ');
  const registered = handled.length > listedExtensionLimit ? `${listed}, …` : `${listed || 'none'}.`;
  return `No kernel handles "${extension}". Registered kernels handle: ${registered} Install a plugin that declares this extension and add it to the runtime definition.`;
};

/** Multi-kernel runtime worker that dynamically selects and delegates to loaded kernel definitions. */
class KernelRuntimeWorker extends KernelWorker<RuntimeWorkerOptions> {
  protected override readonly name = 'KernelRuntimeWorker';
  protected override get deferRenderOptionAdmission(): boolean {
    return true;
  }

  /** The kernel that registered each built-in module during its initialize, by module name. */
  private readonly moduleOwners = new Map<string, string>();

  private readonly runtime: AnyRuntimeDefinition;
  private readonly loadedKernels = new Map<string, LoadedKernel>();
  private activeKernelId: string | undefined;
  /** The kernel the latest owner-bound call ran on; operations bind kernels per owner, not through the active id. */
  private lastOwnerKernel: LoadedKernel | undefined;
  private readonly selectionCache = new Map<string, { id: string; method: SelectionMethod }>();
  private readonly selectionErrors = new Map<string, unknown>();
  private kernelPlugins: readonly KernelPluginEntry[] = [];
  private initialized = false;

  public constructor(options: KernelRuntimeWorkerOptions) {
    super();
    this.runtime = options.runtime;
  }

  /** Initializes the configured runtime and its kernel registrations. */
  public override async initialize(input: {
    callbacks: Parameters<KernelWorker<RuntimeWorkerOptions>['initialize']>[0]['callbacks'];
    transferables: Parameters<KernelWorker<RuntimeWorkerOptions>['initialize']>[0]['transferables'];
    options?: RuntimeWorkerOptions;
    config?: unknown;
  }): Promise<void> {
    if (this.initialized) {
      throw new RuntimeAlreadyInitializedError();
    }
    this.initialized = true;
    try {
      const resolvedRuntime = await resolveRuntimeDefinition(this.runtime, input.config);
      this.assertUniquePluginIds('kernel', resolvedRuntime.kernels);
      this.kernelPlugins = resolvedRuntime.kernels;
      this.loadedKernels.clear();
      this.kernelExportZodSchemasMap.clear();
      this.kernelAmbiguousExportFormatsMap.clear();
      this.kernelRenderZodSchemaMap.clear();
      this.kernelCreateOptionsZodSchemaMap.clear();
      this.kernelExportContentMap.clear();
      this.kernelRenderContentMap.clear();
      this.kernelInitOptionsMap.clear();
      this.kernelImplementationAssetsMap.clear();
      this.activeKernelId = undefined;
      this.lastOwnerKernel = undefined;
      this.selectionCache.clear();
      this.selectionErrors.clear();
      this.configureRuntimePlugins({
        kernels: resolvedRuntime.kernels,
        middleware: resolvedRuntime.middleware,
        bundlers: resolvedRuntime.bundlers,
        transcoders: resolvedRuntime.transcoders,
      });
      await super.initialize(input);
    } catch (error) {
      this.initialized = false;
      throw error;
    }
  }

  // =====================================================================
  // Protected overrides (must precede private methods per linter rules)
  // =====================================================================

  protected override kernelSourceIdentity(owner: OperationOwner): 'files' | 'bundle' {
    return this.lookupKernelForOwner(owner)?.definition.sourceIdentity ?? 'files';
  }

  protected override kernelIdentityOptionsForOwner(
    owner: OperationOwner,
    options: Record<string, unknown>,
    build: Readonly<Record<string, unknown>> | undefined,
  ): Readonly<Record<string, unknown>> | undefined {
    return this.lookupKernelForOwner(owner)?.definition.identityOptions?.(options, build);
  }

  /**
   * An entry's bundle binds the globals of its selected kernel's modules and of modules no kernel
   * claimed at initialize, never another kernel's.
   *
   * @param entryPath - The entry being bundled.
   * @returns The module filter, or `undefined` before the entry has a kernel.
   */
  protected override bundleModuleScope(entryPath: string): ((name: string) => boolean) | undefined {
    const selected = this.selectionCache.get(entryPath)?.id;
    if (selected === undefined) {
      return undefined;
    }
    return (name) => {
      const owner = this.moduleOwners.get(name);
      return owner === undefined || owner === selected;
    };
  }

  protected override async onInitialize(
    _input: { options: RuntimeWorkerOptions },
    _runtime: KernelRuntime,
  ): Promise<void> {
    await Promise.resolve();
  }

  protected override async onCleanup(): Promise<void> {
    for (const kernel of this.loadedKernels.values()) {
      if (!kernel.initialized) {
        continue;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- release each initialized owner independently in load order.
        await kernel.definition.onDispose?.(kernel.ctx);
      } catch (error) {
        this.logger.warn('Kernel cleanup failed', { data: { kernelId: kernel.entry.id, error: String(error) } });
      }
    }
    this.loadedKernels.clear();
    this.activeKernelId = undefined;
    this.lastOwnerKernel = undefined;
    this.selectionCache.clear();
    this.selectionErrors.clear();
  }

  protected override async onGetDependencies(
    input: GetDependenciesInput,
    runtime: KernelRuntime,
  ): Promise<GetDependenciesResult> {
    const owner = await this.createRequestOperationOwner(input, 'request', runtime);
    return this.onGetDependenciesForOwner(owner, input, runtime);
  }

  protected override async onGetDependenciesForOwner(
    owner: OperationOwner,
    input: GetDependenciesInput,
    runtime: KernelRuntime,
  ): Promise<GetDependenciesResult> {
    /* Always the kernel's own resolve, never the selection pass's import detection: a bundled
     * kernel resolves from the bundle its describe and evaluate use next, and the build key can then
     * stand on that bundle's output (R24). */
    const kernel = this.getKernelForOwner(owner);
    if (!kernel) {
      return { resolved: [input.entryPath], unresolved: [] };
    }

    return kernel.definition.resolve(input, runtime, kernel.ctx);
  }

  protected override async onGetParameters(
    input: GetParametersInput,
    runtime: KernelRuntime,
  ): Promise<GetParameterDeclarationsResult> {
    const owner = await this.createRequestOperationOwner(input, 'request', runtime);
    return this.onGetParametersForOwner(owner, input, runtime);
  }

  protected override async onGetParametersForOwner(
    owner: OperationOwner,
    input: GetParametersInput,
    runtime: KernelRuntime,
  ): Promise<GetParameterDeclarationsResult> {
    const selectionError = this.selectionErrors.get(input.entryPath);
    if (selectionError) {
      return createKernelError([this.createKernelBindingIssue(selectionError)]);
    }

    const kernel = this.getKernelForOwner(owner);
    if (!kernel) {
      runtime.logger.warn(`getParameters failed: ${describeUnhandledExtension(input.entryPath, this.kernelPlugins)}`, {
        data: { entryPath: input.entryPath, loadedKernels: [...this.loadedKernels.keys()] },
      });
      return createKernelError([
        {
          message: describeUnhandledExtension(input.entryPath, this.kernelPlugins),
          code: 'KERNEL_CAPABILITY_MISSING',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }

    const result = await kernel.definition.describe(input, runtime, kernel.ctx);
    return result.success ? { success: true, data: result.data.parameters, issues: result.issues } : result;
  }

  protected override async onCreateGeometry(
    input: NativeBuildInput,
    runtime: KernelRuntime,
  ): Promise<CreateGeometryResult> {
    const owner = await this.createRequestOperationOwner(input, 'request', runtime);
    return this.onCreateGeometryForOwner(owner, input, runtime, this.createEvaluationSlot(owner, input.entryPath));
  }

  // oxlint-disable-next-line max-params -- Implements the base owner-bound hook including its evaluation slot.
  protected override async onCreateGeometryForOwner(
    owner: OperationOwner,
    input: NativeBuildInput,
    runtime: KernelRuntime,
    slot: EvaluationSlot,
  ): Promise<CreateGeometryResult> {
    const result = await this.onEvaluateForOwner(owner, input, runtime, slot);
    return result.success
      ? {
          success: true,
          data: undefined,
          issues: result.issues,
          ...(result.serializedHandle === undefined ? {} : { serializedNativeHandle: result.serializedHandle }),
          ...(result.serializeHandleSnapshot === undefined
            ? {}
            : { serializeNativeHandleSnapshot: result.serializeHandleSnapshot }),
        }
      : result;
  }

  // oxlint-disable-next-line max-params -- Implements the base owner-bound hook including its evaluation slot.
  protected override async onEvaluateForOwner(
    owner: OperationOwner,
    input: NativeBuildInput,
    runtime: KernelRuntime,
    slot: EvaluationSlot,
  ): Promise<EvaluateResult> {
    const selectionError = this.selectionErrors.get(input.entryPath);
    if (selectionError) {
      this.selectionErrors.delete(input.entryPath);
      return createKernelError([this.createKernelBindingIssue(selectionError)]);
    }

    const kernel = this.getKernelForOwner(owner);
    if (!kernel) {
      runtime.logger.warn('createGeometry failed: kernel-not-selected', {
        data: { entryPath: input.entryPath, loadedKernels: [...this.loadedKernels.keys()] },
      });
      return createKernelError([
        {
          message: describeUnhandledExtension(input.entryPath, this.kernelPlugins),
          code: 'KERNEL_CAPABILITY_MISSING',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }

    try {
      const kernelRuntime = runtime;
      const output = await kernel.definition.evaluate(
        { entryPath: input.entryPath, parameters: input.parameters, options: input.options ?? {} },
        kernelRuntime,
        kernel.ctx,
      );
      // Own the produced handle before validating offers so a rejected evaluation can release it.
      this.captureNativeHandle(output.handle, owner, slot);
      if (
        output.views !== undefined &&
        (!Array.isArray(output.views) || !output.views.every((id) => typeof id === 'string'))
      ) {
        throw new TypeError(`Kernel ${kernel.entry.id} offered invalid views; expected an array of view IDs.`);
      }
      if (
        output.exports !== undefined &&
        (!Array.isArray(output.exports) || !output.exports.every((id) => typeof id === 'string'))
      ) {
        throw new TypeError(`Kernel ${kernel.entry.id} offered invalid exports; expected an array of export IDs.`);
      }
      const offeredInstances: unknown = output.instances;
      if (
        offeredInstances !== undefined &&
        (typeof offeredInstances !== 'object' || offeredInstances === null || Array.isArray(offeredInstances))
      ) {
        throw new TypeError(`Kernel ${kernel.entry.id} offered invalid instances; expected a view-keyed object.`);
      }
      const viewIds = output.views ?? Object.keys(kernel.definition.views);
      const exportIds = output.exports ?? Object.keys(kernel.definition.exports);
      for (const [kind, ids, declarations] of [
        ['view', viewIds, kernel.definition.views],
        ['export', exportIds, kernel.definition.exports],
      ] as const) {
        const seen = new Set<string>();
        for (const id of ids) {
          if (!Object.hasOwn(declarations, id) || seen.has(id)) {
            throw new TypeError(
              `Kernel ${kernel.entry.id} offered ${seen.has(id) ? 'duplicate' : 'unknown'} ${kind} ${id}.`,
            );
          }
          seen.add(id);
        }
      }
      const firstView = defaultViewId(viewIds, kernel.definition.views);
      if (firstView) {
        const defaultView = kernel.definition.views[firstView];
        const defaultOptions = admitKernelOptions(
          defaultView?.optionsSchema,
          {},
          `Kernel ${kernel.entry.id} default view ${firstView}`,
          'VIEW_OPTIONS_INVALID',
        );
        if (!defaultOptions.success) {
          return createKernelError(defaultOptions.issues);
        }
      }
      const instanceEntries: Array<[string, readonly ViewInstance[]]> = [];
      for (const [id, value] of Object.entries(output.instances ?? {})) {
        const candidate: unknown = value;
        if (
          !viewIds.includes(id) ||
          !Object.hasOwn(kernel.definition.views, id) ||
          kernel.definition.views[id]?.instances !== true
        ) {
          throw new TypeError(
            `Kernel ${kernel.entry.id} offered instances for unavailable or undeclared-instance view ${id}.`,
          );
        }
        if (!Array.isArray(candidate) || !candidate.every((item: unknown) => isViewInstance(item))) {
          throw new TypeError(`Kernel ${kernel.entry.id} offered invalid instances for view ${id}.`);
        }
        if (new Set(candidate.map((item: ViewInstance) => item.id)).size !== candidate.length) {
          throw new TypeError(`Kernel ${kernel.entry.id} offered duplicate instance IDs for view ${id}.`);
        }
        instanceEntries.push([id, candidate.filter((item: unknown) => isViewInstance(item))]);
      }
      const instances = Object.fromEntries(instanceEntries);
      const offers = {
        ...(output.views === undefined ? {} : { views: output.views }),
        ...(output.exports === undefined ? {} : { exports: output.exports }),
        ...(output.instances === undefined ? {} : { instances }),
      };
      slot.offers = offers;
      slot.nativeBuildInput = input;
      slot.kernelBuild = admitKernelBuildReport(output.build);
      const { nativeHandleBytes } = output;
      slot.nativeHandleBytes =
        nativeHandleBytes !== undefined && Number.isSafeInteger(nativeHandleBytes) && nativeHandleBytes >= 0
          ? nativeHandleBytes
          : undefined;
      const defaultView = firstView ? kernel.definition.views[firstView] : undefined;
      if (defaultView) {
        this.kernelRenderMimeTypeMap.set(kernel.entry.id, defaultView.mimeType);
        this.kernelRenderContentMap.set(kernel.entry.id, defaultView.content ?? []);
        if (defaultView.optionsSchema) {
          this.kernelRenderZodSchemaMap.set(kernel.entry.id, defaultView.optionsSchema);
        } else {
          this.kernelRenderZodSchemaMap.delete(kernel.entry.id);
        }
      } else {
        this.kernelRenderMimeTypeMap.delete(kernel.entry.id);
        this.kernelRenderContentMap.delete(kernel.entry.id);
        this.kernelRenderZodSchemaMap.delete(kernel.entry.id);
      }

      const { serializeHandle } = kernel.definition;
      if (serializeHandle) {
        const { handle } = output;
        return {
          success: true,
          data: offers,
          issues: [...(output.issues ?? [])],
          /* D12: the snapshot is an export artifact that no display render reads, and serialising a
           * Replicad or OpenCascade shape is not cheap — so it is produced where someone asks for
           * it: the cache's publication, which the runtime runs only once the worker is idle, or an
           * export. It is not memoised here, so a published snapshot is not retained for the life of
           * the evaluation. The liveness check is load-bearing, not defensive: this thunk outlives
           * the handle, and serialising a disposed kernel shape is a crash. */
          serializeHandleSnapshot: () => {
            if (!this.isEvaluationSlotLive(slot)) {
              return undefined;
            }
            const serialized = serializeHandle({ handle }, kernelRuntime, kernel.ctx);
            if (serialized === undefined || serialized === null) {
              throw new Error('Kernel native-handle snapshot serializer returned null or undefined.');
            }
            return serialized;
          },
        };
      }

      return {
        success: true,
        data: offers,
        issues: [...(output.issues ?? [])],
      };
    } catch (error) {
      if (isRenderAbortedError(error)) {
        throw error;
      }

      const carried = carriedKernelIssues(error);
      if (carried) {
        return { success: false, issues: carried };
      }

      let message: string;
      if (error instanceof Error) {
        message = error.message;
      } else if (isWebAssemblyException(error)) {
        message = 'KernelError: The geometry kernel threw an undecodable C++ exception';
      } else {
        message = String(error);
      }

      return {
        success: false,
        issues: [
          {
            message,
            code: 'KERNEL_BINDING_FAILED',
            type: 'kernel',
            severity: 'error',
          },
        ],
      };
    }
  }

  protected override kernelReads(entryPath: string): boolean {
    return this.kernelPlugins.some(
      ({ extensions }) => !extensions.includes('*') && sourcePathMatchesExtensions(entryPath, extensions),
    );
  }

  protected override kernelStoresNativeHandleForOwner(owner: OperationOwner): boolean {
    return this.getKernelForOwner(owner)?.definition.serializeHandle !== undefined;
  }

  protected override kernelHasMeshPhaseForOwner(owner: OperationOwner): boolean {
    return this.getKernelForOwner(owner)?.definition.render !== undefined;
  }

  protected override getDocumentEvaluateOptionsOffer(owner: OperationOwner): {
    evaluateOptions?: { schema: JSONSchema7; defaults: Record<string, unknown> };
  } {
    const kernel = this.getKernelForOwner(owner);
    const schema = kernel?.definition.evaluateOptionsSchema;
    return schema && Object.keys(schema.shape).length > 0
      ? { evaluateOptions: this.deriveJsonSchema(schema, `evaluate:${kernel.entry.id}`) }
      : {};
  }

  protected override getDocumentViewOffers(owner: OperationOwner, offers?: KernelOffers): readonly ViewOffer[] {
    const kernel = this.getKernelForOwner(owner);
    if (!kernel) {
      return [];
    }
    return (offers?.views ?? Object.keys(kernel.definition.views)).map((id) => {
      const declaration = Object.hasOwn(kernel.definition.views, id) ? kernel.definition.views[id] : undefined;
      if (!declaration) {
        throw new TypeError(`Kernel ${kernel.entry.id} offered unknown view ${id}.`);
      }
      return {
        id,
        title: declaration.title,
        mimeType: declaration.mimeType,
        ...(offers?.instances && Object.hasOwn(offers.instances, id) ? { instances: offers.instances[id] } : {}),
        ...(declaration.optionsSchema
          ? { options: this.deriveJsonSchema(declaration.optionsSchema, `view:${kernel.entry.id}:${id}`) }
          : {}),
      };
    });
  }

  protected override getDocumentExportOffers(owner: OperationOwner, offers?: KernelOffers): readonly ExportOffer[] {
    const kernel = this.getKernelForOwner(owner);
    if (!kernel) {
      return [];
    }
    const declared = Object.entries(kernel.definition.exports).map(([id, { extension }]) => ({ id, extension }));
    const ids = offers?.exports ?? Object.keys(kernel.definition.exports);
    const routesById = this.exportRoutes(
      declared,
      ids.map((id) => ({ id, extension: kernel.definition.exports[id]!.extension })),
    );
    return ids.map((id) => {
      const declaration = kernel.definition.exports[id]!;
      const routes = routesById.get(id) ?? [];
      const content = this.buildContentCapability(
        'export',
        this.getExportContentKeys(owner, declaration.extension, id),
      );
      return {
        id,
        title: declaration.title,
        mimeType: declaration.mimeType,
        extension: declaration.extension,
        ...(declaration.optionsSchema
          ? { options: this.deriveJsonSchema(declaration.optionsSchema, `export:${kernel.entry.id}:${id}`) }
          : {}),
        ...(content ? { content } : {}),
        ...(routes.length > 0 ? { routes } : {}),
      };
    });
  }

  protected override resolveDocumentExportTarget(
    owner: OperationOwner,
    offers: KernelOffers | undefined,
    target: string,
  ): { success: true; format: string; exportId: string } | { success: false; issues: KernelIssue[] } {
    const kernel = this.getKernelForOwner(owner);
    if (kernel && Object.hasOwn(kernel.definition.exports, target)) {
      const offered = offers?.exports ?? Object.keys(kernel.definition.exports);
      if (!offered.includes(target)) {
        return createKernelError([
          {
            code: 'EXPORT_UNKNOWN',
            message: `Export ${target} is unavailable for this evaluation.`,
            type: 'kernel',
            severity: 'error',
          },
        ]);
      }
      return { success: true, format: kernel.definition.exports[target]!.extension, exportId: target };
    }
    const exports = this.getDocumentExportOffers(owner, offers);
    const direct = exports.filter((item) => item.extension === target);
    if (direct.length === 1) {
      return { success: true, format: target, exportId: direct[0]!.id };
    }
    if (direct.length > 1) {
      return createKernelError([
        {
          code: 'EXPORT_AMBIGUOUS',
          message: `Export extension ${target} matches ${direct.map((item) => item.id).join(', ')}; select an export ID.`,
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }
    const route = this.capabilitiesManifest.routes.find(
      (item) => item.kernelId === owner.binding?.kernelId && item.targetFormat === target && item.transcoderId,
    );
    if (route) {
      const source = exports.filter((item) => item.extension === route.sourceFormat);
      if (source.length === 1) {
        return { success: true, format: target, exportId: source[0]!.id };
      }
      if (source.length > 1) {
        return createKernelError([
          {
            code: 'EXPORT_AMBIGUOUS',
            message: `Route ${target} has multiple source exports for ${route.sourceFormat}: ${source.map((item) => item.id).join(', ')}; export an ID, then transcode.`,
            type: 'kernel',
            severity: 'error',
          },
        ]);
      }
    }
    return createKernelError([
      {
        code: 'EXPORT_UNKNOWN',
        message: `Unknown export ${target}. Available: ${exports.map((item) => `${item.id} (${item.extension})`).join(', ') || 'none'}.`,
        type: 'kernel',
        severity: 'error',
      },
    ]);
  }

  protected override getDocumentExportDeclaration(
    owner: OperationOwner,
    exportId: string,
  ): { extension: string; mimeType: string; schema?: z.ZodType; content: readonly RuntimeContentKey[] } | undefined {
    const declaration = this.getKernelForOwner(owner)?.definition.exports[exportId];
    return declaration
      ? {
          extension: declaration.extension,
          mimeType: declaration.mimeType,
          schema: declaration.optionsSchema,
          content: declaration.content ?? [],
        }
      : undefined;
  }

  protected override getNativeRenderContentKeys(owner: OperationOwner, view?: string): readonly RuntimeContentKey[] {
    if (!view) {
      return super.getNativeRenderContentKeys(owner);
    }
    return this.getKernelForOwner(owner)?.definition.views[view]?.content ?? [];
  }

  // oxlint-disable-next-line max-params -- Implements the base owner-bound view selection hook.
  protected override selectDocumentView(
    owner: OperationOwner,
    offers: KernelOffers | undefined,
    requested: string | undefined,
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Null explicitly clears a selected instance on the wire.
    instance: string | null | undefined,
  ):
    | { success: true; selection: { view: string; mimeType: Artifact['mimeType']; instance?: string } }
    | { success: false; issues: KernelIssue[] } {
    const kernel = this.getKernelForOwner(owner);
    const offered = offers?.views ?? Object.keys(kernel?.definition.views ?? {});
    const view = requested ?? defaultViewId(offered, kernel?.definition.views ?? {});
    const declaration =
      view && kernel && Object.hasOwn(kernel.definition.views, view) ? kernel.definition.views[view] : undefined;
    if (!view || !declaration || !offered.includes(view)) {
      return createKernelError([
        {
          message: view ? `View ${view} is unavailable for this evaluation.` : 'This evaluation offers no views.',
          code: view && !declaration ? 'VIEW_UNKNOWN' : 'VIEW_UNAVAILABLE',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }
    const instances = offers?.instances && Object.hasOwn(offers.instances, view) ? offers.instances[view] : undefined;
    const selectedInstance = instance ?? instances?.[0]?.id;
    if (selectedInstance && (!instances || !instances.some((item) => item.id === selectedInstance))) {
      return createKernelError([
        {
          message: `View ${view} does not offer instance ${selectedInstance}.`,
          code: 'VIEW_UNAVAILABLE',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }
    return {
      success: true,
      selection: { view, mimeType: declaration.mimeType, ...(selectedInstance ? { instance: selectedInstance } : {}) },
    };
  }

  // oxlint-disable-next-line max-params -- Implements the base owner-bound hook including its evaluation slot.
  protected override async onRenderForOwner(
    owner: OperationOwner,
    input: RenderRequest & { nativeHandle: unknown },
    runtime: KernelRuntime,
    slot: EvaluationSlot,
  ): Promise<RenderResult> {
    const kernel = this.getKernelForOwner(owner);
    const render = kernel?.definition.render;
    const declaration = kernel?.definition.views[input.view];
    if (!kernel || !render || !declaration || declaration.mimeType !== input.mimeType) {
      return createKernelError([
        {
          message: `No matching render view ${input.view} with media type ${input.mimeType}.`,
          code: 'VIEW_UNKNOWN',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }
    const offeredViews = slot.offers?.views;
    if (offeredViews !== undefined && !offeredViews.includes(input.view)) {
      return createKernelError([
        {
          message: `Kernel ${kernel.entry.id} did not offer view ${input.view} for this evaluation.`,
          code: 'VIEW_UNAVAILABLE',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }
    const admitted = admitKernelOptions(
      declaration.optionsSchema,
      input.options,
      `Kernel ${kernel.entry.id} view ${input.view}`,
      'VIEW_OPTIONS_INVALID',
    );
    if (!admitted.success) {
      return createKernelError(admitted.issues);
    }
    const resolvedOptions: unknown = admitted.options;
    if (typeof resolvedOptions !== 'object' || resolvedOptions === null || Array.isArray(resolvedOptions)) {
      return createKernelError([
        {
          message: `Kernel ${kernel.entry.id} view ${input.view} options must resolve to an object.`,
          code: 'RUNTIME',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }
    try {
      // The registration's exact generic view union is erased at the dynamic worker boundary;
      // the selected declaration, offer, media type and options were checked above.
      const renderSelected = render as (
        input: {
          handle: unknown;
          view: string;
          options: Record<string, unknown>;
          instance?: string;
          content?: RuntimeContentInput;
        },
        services: KernelRuntime,
        context: unknown,
      ) => Promise<RenderOutput>;
      const { issues, digest, ...output } = await renderSelected(
        {
          handle: input.nativeHandle,
          view: input.view,
          options: { ...resolvedOptions },
          ...(input.instance === undefined ? {} : { instance: input.instance }),
          ...(input.content === undefined ? {} : { content: input.content }),
        },
        runtime,
        kernel.ctx,
      );
      return {
        success: true,
        data: {
          ...output,
          mimeType: declaration.mimeType,
          ...(isArtifactDigest(digest) ? { digest } : {}),
        },
        issues: [...(issues ?? [])],
      };
    } catch (error) {
      if (isRenderAbortedError(error)) {
        throw error;
      }
      const carried = carriedKernelIssues(error);
      if (carried) {
        return { success: false, issues: carried };
      }
      return createKernelError([
        {
          message: error instanceof Error ? error.message : String(error),
          code: 'KERNEL_BINDING_FAILED',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }
  }

  protected override async onExportGeometry(
    input: ExportGeometryInput,
    runtime: KernelRuntime,
  ): Promise<ExportGeometryResult> {
    if (!this.activeKernelId) {
      return {
        success: false,
        issues: [
          {
            message: 'No geometry available for export',
            code: 'RUNTIME',
            type: 'runtime',
            severity: 'error',
          },
        ],
      };
    }

    const kernel = this.getActiveKernel();
    return this.exportForKernel(kernel, input, runtime);
  }

  // oxlint-disable-next-line max-params -- Implements the base owner-bound hook including its evaluation slot.
  protected override async onExportGeometryForOwner(
    owner: OperationOwner,
    input: ExportGeometryInput & { exportId?: string },
    runtime: KernelRuntime,
    slot?: EvaluationSlot,
  ): Promise<ExportGeometryResult> {
    const kernel = this.getKernelForOwner(owner);
    if (!kernel) {
      return {
        success: false,
        issues: [
          {
            message: 'No geometry available for export',
            code: 'RUNTIME',
            type: 'runtime',
            severity: 'error',
          },
        ],
      };
    }

    return this.exportForKernel(kernel, input, runtime, slot);
  }

  protected override async isNativeHandleValidForOwner(
    owner: OperationOwner,
    nativeHandle: unknown,
    runtime: KernelRuntime,
  ): Promise<boolean | undefined> {
    const kernel = this.getKernelForOwner(owner);
    if (!kernel?.definition.isHandleValid) {
      return undefined;
    }

    return kernel.definition.isHandleValid({ handle: nativeHandle }, runtime, kernel.ctx);
  }

  // oxlint-disable-next-line max-params -- Implements the base owner-bound hook with the handle's build options.
  protected override effectiveNativeOptionsForOwner(
    owner: OperationOwner,
    nativeHandle: unknown,
    options: Record<string, unknown>,
    runtime: KernelRuntime,
  ): Readonly<Record<string, unknown>> | undefined {
    const kernel = this.getKernelForOwner(owner);
    return kernel?.definition.effectiveOptions?.({ handle: nativeHandle, options }, runtime, kernel.ctx);
  }

  // oxlint-disable-next-line max-params -- Implements the base owner-bound hook including its evaluation slot.
  protected override async deserializeNativeHandleForOwner(
    owner: OperationOwner,
    serializedNativeHandle: unknown,
    runtime: KernelRuntime,
    _slot: EvaluationSlot,
  ): Promise<unknown | undefined> {
    const kernel = this.getKernelForOwner(owner);
    if (!kernel?.definition.deserializeHandle) {
      return undefined;
    }

    const handle = kernel.definition.deserializeHandle({ serialized: serializedNativeHandle }, runtime, kernel.ctx);
    return handle;
  }

  // oxlint-disable-next-line max-params -- Implements the base owner-bound hook including its evaluation slot.
  protected override disposeNativeHandleForOwner(
    owner: OperationOwner,
    nativeHandle: unknown,
    runtime: KernelRuntime,
    _slot: EvaluationSlot,
  ): void {
    const kernel = this.getKernelForOwner(owner);
    if (kernel) {
      kernel.definition.releaseHandle?.({ handle: nativeHandle }, runtime, kernel.ctx);
    }
  }

  protected override observedKernelHeap(): ObservedKernelHeap | undefined {
    const kernel =
      this.lastOwnerKernel ??
      (this.activeKernelId === undefined ? undefined : this.loadedKernels.get(this.activeKernelId));
    if (!kernel?.initialized) {
      return undefined;
    }
    const { definition, ctx } = kernel;
    /* The native child sample hook belongs to the native kernels; it is read where a definition declares it. */
    const sampleChild =
      definition.observedChildResidentBytes === undefined
        ? undefined
        : async (): Promise<number | undefined> => {
            const bytes: unknown = await definition.observedChildResidentBytes?.(ctx);
            return typeof bytes === 'number' ? bytes : undefined;
          };
    return {
      ...(definition.observedHeapBytes === undefined
        ? {}
        : { observedHeapBytes: () => definition.observedHeapBytes?.(ctx) }),
      ...(definition.heapBytes === undefined ? {} : { heapBytes: () => definition.heapBytes?.(ctx) }),
      ...(sampleChild === undefined ? {} : { childResident: sampleChild }),
    };
  }

  protected override kernelHeapBytesForOwner(owner: OperationOwner): number | undefined {
    const kernel = this.getKernelForOwner(owner);
    const bytes = kernel?.initialized ? kernel.definition.heapBytes?.(kernel.ctx) : undefined;
    return typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : undefined;
  }

  protected override async resolveKernelBinding(
    input: { entryPath: string },
    runtime: KernelRuntime,
  ): Promise<RuntimeKernelBinding | undefined> {
    const span = runtime.tracer.startSpan('kernel.select', { file: input.entryPath });
    let selected: { kernelId: string; method: SelectionMethod } | undefined;
    try {
      const selection = await this.selectKernel(input.entryPath, runtime);
      /* A refusal recorded by an earlier selection of this file (a kernel whose initialize threw, such as a native
       * kernel that was not prepared yet) is stale once this selection completes. */
      this.selectionErrors.delete(input.entryPath);
      if (!selection) {
        return undefined;
      }

      /* The selected kernel is on the span because nothing else in a trace says which kernel ran:
       * a desktop host with a resident native engine logs that engine's identity at fork, whatever
       * the render then selects. */
      selected = { kernelId: selection.kernel.entry.id, method: selection.method };
      return {
        kernelId: selection.kernel.entry.id,
        kernelVersion: selection.kernel.definition.version,
        entryPath: input.entryPath,
        kernel: selection.kernel,
      };
    } catch (error) {
      this.selectionErrors.set(input.entryPath, error);
      return undefined;
    } finally {
      span.end(selected);
    }
  }

  protected override publishOperationOwner(owner: OperationOwner): void {
    const nextKernelId = owner.binding?.kernelId;
    if (this.activeKernelId === nextKernelId) {
      return;
    }

    this.activeKernelId = nextKernelId;
  }

  protected override getActiveKernelId(): string | undefined {
    return this.activeKernelId;
  }

  protected override getActiveKernelVersion(): string | undefined {
    return this.activeKernelId ? this.getActiveKernel().definition.version : undefined;
  }

  protected override describeUnselectedKernel(owner: OperationOwner): string {
    return describeUnhandledExtension(owner.file.filename, this.kernelPlugins);
  }

  protected override onFileChanged(_changedPaths: readonly string[]): void {
    this.clearFileDerivedKernelState();
  }

  /** Map the current client's extension route to the v2 export declaration. */
  // oxlint-disable-next-line max-params -- The optional evaluation slot guards selected offers at the export boundary.
  private async exportForKernel(
    kernel: LoadedKernel,
    input: ExportGeometryInput & { content?: RuntimeContentInput; exportId?: string },
    runtime: KernelRuntime,
    slot?: EvaluationSlot,
  ): Promise<ExportGeometryResult> {
    const declared = Object.entries(kernel.definition.exports).filter(
      ([, declaration]) => declaration.extension === input.format,
    );
    const matching = declared.filter(
      ([id]) =>
        (input.exportId === undefined || id === input.exportId) &&
        (slot?.offers?.exports === undefined || slot.offers.exports.includes(id)),
    );
    const selected = matching[0];
    if (matching.length > 1) {
      return createKernelError([
        {
          message: `Kernel ${kernel.entry.id} has multiple exports for ${input.format}: ${matching.map(([id]) => id).join(', ')}.`,
          code: 'EXPORT_AMBIGUOUS',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }
    if (!selected || !kernel.definition.export) {
      return createKernelError([
        {
          message:
            declared.length > 0
              ? `Kernel ${kernel.entry.id} did not offer export format ${input.format} for this evaluation.`
              : `Kernel ${kernel.entry.id} does not declare export format ${input.format}.`,
          code: 'EXPORT_UNKNOWN',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }
    const [exportId] = selected;
    const resolvedOptions: unknown = input.options;
    if (typeof resolvedOptions !== 'object' || resolvedOptions === null || Array.isArray(resolvedOptions)) {
      return createKernelError([
        {
          message: `Kernel ${kernel.entry.id} export ${exportId} options must resolve to an object.`,
          code: 'RUNTIME',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }
    try {
      // The exact export union is erased at this dynamic boundary after declaration,
      // offer and option admission; preserve the selected provider content.
      const exportSelected = kernel.definition.export as (
        input: { handle: unknown; exportId: string; options: Record<string, unknown>; content?: RuntimeContentInput },
        services: KernelRuntime,
        context: unknown,
      ) => Promise<ExportOutput>;
      const output = await exportSelected(
        {
          handle: input.nativeHandle,
          exportId,
          options: { ...resolvedOptions },
          ...(input.content ? { content: input.content } : {}),
        },
        runtime,
        kernel.ctx,
      );
      if (output.files.length === 0) {
        return createKernelError([
          {
            message: `Kernel ${kernel.entry.id} export ${exportId} produced no files.`,
            code: 'EXPORT_ARTIFACT_SET_INVALID',
            type: 'runtime',
            severity: 'error',
          },
        ]);
      }
      return { success: true, data: [...output.files], issues: [...(output.issues ?? [])] };
    } catch (error) {
      if (isRenderAbortedError(error)) {
        throw error;
      }
      // A kernel refusal (an over-budget export's `RESOURCE_LIMIT`) keeps its code and details, as render does.
      const carried = carriedKernelIssues(error);
      if (carried) {
        return { success: false, issues: carried };
      }
      return createKernelError([
        {
          message: error instanceof Error ? error.message : String(error),
          code: 'KERNEL_BINDING_FAILED',
          type: 'kernel',
          severity: 'error',
        },
      ]);
    }
  }

  private clearFileDerivedKernelState(): void {
    this.selectionCache.clear();
    this.selectionErrors.clear();
  }

  // =====================================================================
  // Private methods
  // =====================================================================

  private async createRequestOperationOwner(
    input: GetDependenciesInput | GetParametersInput | NativeBuildInput,
    kind: OperationOwner['kind'],
    runtime: KernelRuntime,
  ): Promise<OperationOwner> {
    const binding = await this.resolveKernelBinding({ entryPath: input.entryPath }, runtime);
    const lastSlash = input.entryPath.lastIndexOf('/');
    return {
      kind,
      file: {
        filename: input.entryPath.slice(lastSlash + 1),
        path: input.entryPath.slice(0, lastSlash),
      },
      binding,
    };
  }

  private getKernelForOwner(owner: OperationOwner): LoadedKernel | undefined {
    const kernel = this.lookupKernelForOwner(owner);
    if (kernel) {
      // The kernel an operation last ran on is the one whose heap its observation reports.
      this.lastOwnerKernel = kernel;
    }
    return kernel;
  }

  private lookupKernelForOwner(owner: OperationOwner): LoadedKernel | undefined {
    const binding = owner.binding as RuntimeKernelBinding | undefined;
    if (binding?.kernel) {
      return binding.kernel;
    }

    if (!binding?.kernelId) {
      return undefined;
    }

    const kernel = this.loadedKernels.get(binding.kernelId);
    return kernel?.definition.version === binding.kernelVersion ? kernel : undefined;
  }

  private async loadKernelModule(config: KernelPluginEntry, tracer: RuntimeSpanTracer): Promise<LoadedKernel> {
    const existing = this.loadedKernels.get(config.id);
    if (existing) {
      return existing;
    }

    const importSpan = tracer.startSpan('kernel.load-module', {
      id: config.id,
    });
    this.logger.debug(`Loading kernel module: ${config.id}`);
    const definition = await resolveRuntimePluginDefinition<WorkerKernelDefinition>('kernel', config);
    importSpan.end();

    // oxlint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard for dynamic import
    if (!definition || typeof definition.resolve !== 'function') {
      throw new Error(`Kernel module ${config.id} does not export a valid KernelDefinition`);
    }

    const rawOptions = config.options ?? {};
    const parsedOptions: unknown = definition.optionsSchema ? definition.optionsSchema.parse(rawOptions) : rawOptions;
    if (typeof parsedOptions !== 'object' || parsedOptions === null || Array.isArray(parsedOptions)) {
      throw new TypeError(`Kernel ${config.id} options schema must produce an object.`);
    }
    const validatedOptions: Record<string, unknown> = { ...parsedOptions };
    const implementationAssets = definition.implementationAssets ?? [];
    await this.verifyImplementationAssets(config.id, implementationAssets);

    const loaded: LoadedKernel = {
      entry: config,
      definition,
      ctx: undefined,
      initialized: false,
      options: validatedOptions,
    };

    this.loadedKernels.set(config.id, loaded);
    const exportFormats = definition.exports;
    const seenExtensions = new Set<string>();
    const ambiguousExtensions = new Set<string>();
    for (const declaration of Object.values(exportFormats)) {
      if (seenExtensions.has(declaration.extension)) {
        ambiguousExtensions.add(declaration.extension);
      }
      seenExtensions.add(declaration.extension);
    }
    this.kernelAmbiguousExportFormatsMap.set(config.id, ambiguousExtensions);

    this.kernelExportZodSchemasMap.set(
      config.id,
      Object.fromEntries(
        Object.values(exportFormats).map((declaration) => [declaration.extension, declaration.optionsSchema]),
      ),
    );
    this.kernelExportContentMap.set(
      config.id,
      Object.fromEntries(
        Object.values(exportFormats).flatMap((declaration) =>
          declaration.content ? [[declaration.extension, declaration.content]] : [],
        ),
      ),
    );
    this.kernelExportMetadataMap.set(
      config.id,
      Object.fromEntries(
        Object.entries(exportFormats).map(([id, declaration]) => [
          declaration.extension,
          { id, mimeType: declaration.mimeType },
        ]),
      ),
    );
    const defaultView = definition.views[defaultViewId(Object.keys(definition.views), definition.views) ?? ''];
    this.kernelAllViewContentMap.set(config.id, [
      ...new Set(Object.values(definition.views).flatMap((view) => view.content ?? [])),
    ]);
    this.kernelRenderContentMap.set(config.id, defaultView?.content ?? []);
    if (defaultView) {
      this.kernelRenderMimeTypeMap.set(config.id, defaultView.mimeType);
    }
    if (definition.cancellation) {
      this.kernelCancellationMap.set(config.id, definition.cancellation);
    }
    this.kernelInitOptionsMap.set(config.id, validatedOptions);
    this.kernelImplementationAssetsMap.set(config.id, implementationAssets);
    if (defaultView?.optionsSchema) {
      this.kernelRenderZodSchemaMap.set(config.id, defaultView.optionsSchema);
    }
    if (definition.evaluateOptionsSchema) {
      this.kernelCreateOptionsZodSchemaMap.set(config.id, definition.evaluateOptionsSchema);
    }

    this.rebuildAndPushCapabilities();

    return loaded;
  }

  private async ensureKernelInitialized(kernel: LoadedKernel, runtime: KernelRuntime): Promise<void> {
    if (kernel.initialized) {
      return;
    }

    this.logger.trace(`Initializing kernel: ${kernel.entry.id}`);

    try {
      const { bundler } = runtime;
      kernel.ctx = await kernel.definition.initialize(kernel.options, {
        ...runtime,
        bundler: {
          ...bundler,
          registerModule: (name, entry) => {
            this.moduleOwners.set(name, kernel.entry.id);
            bundler.registerModule(name, entry);
          },
        },
      });
    } catch (error) {
      // A typed refusal (e.g. KERNEL_REALM_CONFLICT) reaches the client as is; name the refusing kernel on a copy,
      // since one rejected realm creation may reach several kernels.
      const carried = carriedKernelIssues(error);
      if (carried) {
        const [issue, ...rest] = carried;
        const details = typeof issue.details === 'object' && issue.details !== null ? issue.details : {};
        throw Object.assign(new Error(error instanceof Error ? error.message : issue.message, { cause: error }), {
          issues: [{ ...issue, details: { producer: kernel.entry.id, ...details } }, ...rest],
        });
      }
      throw error;
    }
    kernel.initialized = true;
  }

  /**
   * Select the appropriate kernel for a file using three-pass detection:
   * 1. Extension + regex fast path (entry path only)
   * 2. Bundler-assisted detection via detectImports (transitive, no stubs)
   * 3. Catch-all fallback (extensions: ['*'])
   *
   * @param entryPath - Canonical path to the model entry (used as cache key for collision safety)
   * @param runtime - the kernel runtime context for initialization
   * @returns the selected kernel and selection method, or undefined if no kernel matches
   */
  // oxlint-disable-next-line complexity -- Multi-pass kernel selection requires sequential checks
  private async selectKernel(entryPath: string, runtime: KernelRuntime): Promise<KernelSelection | undefined> {
    const cached = this.selectionCache.get(entryPath);
    if (cached) {
      const kernel = this.loadedKernels.get(cached.id);
      if (kernel) {
        return { kernel, method: cached.method };
      }
    }

    let catchAllEntry: KernelPluginEntry | undefined;
    const hasBundlerKernels = this.kernelPlugins.some((c) => c.builtinModuleNames && c.builtinModuleNames.length > 0);

    /* oxlint-disable no-await-in-loop -- Sequential kernel selection: try each config in priority order */

    // Pass 1: Extension + regex fast path
    for (const config of this.kernelPlugins) {
      const isCatchAll = config.extensions.includes('*');
      const extensionMatch = sourcePathMatchesExtensions(entryPath, config.extensions);
      if (!extensionMatch) {
        continue;
      }

      if (isCatchAll && hasBundlerKernels) {
        catchAllEntry = config;
        continue;
      }

      if (!config.detectImport) {
        const kernel = await this.loadKernelModule(config, runtime.tracer);
        await this.ensureKernelInitialized(kernel, runtime);
        this.selectionCache.set(entryPath, {
          id: config.id,
          method: 'extension',
        });
        return { kernel, method: 'extension' };
      }

      const pattern = config.detectImport;
      let importRegex: RegExp;
      if (pattern instanceof RegExp) {
        importRegex = pattern;
      } else {
        if (typeof pattern.source !== 'string' || typeof pattern.flags !== 'string') {
          throw new TypeError(`Kernel "${config.id}" has invalid detectImport metadata.`);
        }
        try {
          importRegex = new RegExp(pattern.source, pattern.flags);
        } catch (error) {
          throw new TypeError(`Kernel "${config.id}" has invalid detectImport metadata.`, { cause: error });
        }
      }

      try {
        const detectSpan = runtime.tracer.startSpan('kernel.detect-import', {
          kernel: config.id,
        });
        const code = await runtime.filesystem.readFile(entryPath, 'utf8');
        detectSpan.end();
        if (!importRegex.test(code)) {
          continue;
        }
      } catch (error) {
        runtime.logger.warn('selectKernel pass 1 (extension/regex) failed', {
          data: { kernel: config.id, entryPath, error: String(error) },
        });
        continue;
      }

      const kernel = await this.loadKernelModule(config, runtime.tracer);
      await this.ensureKernelInitialized(kernel, runtime);
      this.selectionCache.set(entryPath, { id: config.id, method: 'regex' });
      return { kernel, method: 'regex' };
    }

    // Pass 2: Bundler-assisted detection via detectImports
    const fileExtension = entryPath.includes('.') ? entryPath.slice(entryPath.lastIndexOf('.') + 1).toLowerCase() : '';
    const hasBundler = this.hasBundlerForExtension(fileExtension);
    if (hasBundler) {
      const configsWithBuiltins = this.kernelPlugins.filter(
        (c) => c.builtinModuleNames && c.builtinModuleNames.length > 0,
      );

      if (configsWithBuiltins.length > 0) {
        let matchingConfigs: KernelPluginEntry[] = [];

        try {
          const bundler = await this.ensureBundlerForExtension(fileExtension);
          const detectSpan = runtime.tracer.startSpan('kernel.detect-bundle', {
            entryPath,
          });
          const { detectedModules } = await bundler.definition.detectImports(
            { entryPath },
            { signal: runtime.signal },
            bundler.ctx,
          );
          detectSpan.end();

          matchingConfigs = configsWithBuiltins.filter((config) =>
            config.builtinModuleNames!.some((name) =>
              detectedModules.some((detected) => detected === name || detected.startsWith(name + '/')),
            ),
          );
        } catch (error) {
          runtime.logger.warn('selectKernel pass 2 (bundler-detect) failed', {
            data: {
              entryPath,
              configs: configsWithBuiltins.map((c) => c.id),
              error: String(error),
            },
          });
          // Fall through to catch-all
        }

        if (matchingConfigs.length > 0) {
          const primaryConfig = matchingConfigs[0]!;
          const primaryKernel = await this.loadKernelModule(primaryConfig, runtime.tracer);
          await this.ensureKernelInitialized(primaryKernel, runtime);

          for (const config of matchingConfigs.slice(1)) {
            const kernel = await this.loadKernelModule(config, runtime.tracer);
            await this.ensureKernelInitialized(kernel, runtime);
          }

          this.selectionCache.set(entryPath, {
            id: primaryConfig.id,
            method: 'bundler',
          });
          return { kernel: primaryKernel, method: 'bundler' };
        }
      }
    }

    /* oxlint-enable no-await-in-loop -- End sequential kernel selection */

    // Pass 3: Catch-all fallback
    if (catchAllEntry) {
      return this.tryCatchAllKernel(catchAllEntry, { entryPath, runtime });
    }

    return undefined;
  }

  /**
   * Select the catch-all kernel for files that no other kernel matched.
   *
   * @param entry - the kernel module entry to select
   * @returns the selected kernel and selection method
   */
  private async tryCatchAllKernel(
    entry: KernelPluginEntry,
    { entryPath, runtime }: { entryPath: string; runtime: KernelRuntime },
  ): Promise<KernelSelection> {
    const kernel = await this.loadKernelModule(entry, runtime.tracer);
    await this.ensureKernelInitialized(kernel, runtime);

    this.selectionCache.set(entryPath, { id: entry.id, method: 'catchall' });
    return { kernel, method: 'catchall' };
  }

  private getActiveKernel(): LoadedKernel {
    if (!this.activeKernelId) {
      throw new Error('No kernel selected');
    }

    const kernel = this.loadedKernels.get(this.activeKernelId);
    if (!kernel) {
      throw new Error(`Kernel ${this.activeKernelId} not loaded`);
    }

    return kernel;
  }

  private createKernelBindingIssue(error: unknown): KernelIssue {
    // A typed initialisation refusal (e.g. KERNEL_REALM_CONFLICT) keeps its own issue.
    const carried = carriedKernelIssues(error);
    if (carried) {
      return carried[0];
    }
    let message: string;
    if (error instanceof Error) {
      message = error.message;
    } else if (isWebAssemblyException(error)) {
      message = 'KernelError: The geometry kernel threw an undecodable C++ exception';
    } else {
      message = String(error);
    }

    return {
      message,
      code: 'KERNEL_BINDING_FAILED',
      type: 'kernel',
      severity: 'error',
    };
  }
}

preserveMethodNames(KernelRuntimeWorker, ['onCreateGeometry', 'onGetParameters', 'onExportGeometry']);

export { KernelRuntimeWorker };
