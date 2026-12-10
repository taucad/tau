import type { z } from 'zod';
import type { ComputeTransportReceipt, createComputeWorkerTransport } from '#compute-worker-transport.js';
import type { DotnetRequest } from '@taucad/dotnet-kernel-core';
import type { PicogkSession } from '#picogk-session.js';
import { transformGltfExportBytes } from '@taucad/geometry-core';
import {
  asBuffer,
  createKernelError,
  createKernelParameterDeclaration,
  createKernelSuccess,
  defineKernel,
  nonemptyExportFiles,
} from '@taucad/runtime/kernel';
import type { KernelDefinition, KernelServices, KernelIssue, TessellationReport } from '@taucad/runtime/kernel';
import { createExportFile } from '@taucad/runtime/types';

import { picogkArtifactToGlb, picogkTessellation, picogkTessellationSchema } from '#picogk-mesh.js';
import { picogkAnalysisSchema, picogkBuildSchema, picogkResolveSchema } from '#picogk.protocol.js';
import type { PicogkBuild, PicogkMeshing } from '#picogk.protocol.js';
import { picogkExportSchemas, picogkPreviewAdaptivity, picogkRenderSchema } from '#picogk-render.schemas.js';
import { PicogkWorkerError } from '#picogk-worker-error.js';
import { libraryVersionMismatches } from '#project-manifest.js';

/** Immutable mesh evidence retained by the runtime for display and export. @public */
export type PicogkNativeHandle = {
  readonly glb: Uint8Array<ArrayBuffer>;
  readonly authoredFiles?: ReadonlyArray<{
    readonly name: string;
    readonly mimeType: string;
    readonly bytes: Uint8Array<ArrayBuffer>;
  }>;
  /** What the delivered mesh cost, reported with each rendered view. */
  readonly tessellation?: TessellationReport;
};

/** Snapshot of a native handle: its GLB bytes, with the mesh cost when the build reported one. */
type PicogkSerializedHandle =
  | Uint8Array<ArrayBuffer>
  | Readonly<{
      glb: Uint8Array<ArrayBuffer>;
      tessellation?: TessellationReport;
      authoredFiles?: PicogkNativeHandle['authoredFiles'];
    }>;

// Tau metadata remains execution context; the generated root thumbnail is not an execution input.
const tauSystemArtifacts = new Set(['tau.json', 'thumbnail.webp']);

/** Structured issues from environment initialization or shared geometry operations. @internal */
export class PicogkKernelError extends Error {
  public readonly issues: KernelIssue[];

  public constructor(issues: KernelIssue[]) {
    super(issues.map(({ message }) => message).join('; '));
    this.issues = issues;
    this.name = 'PicogkKernelError';
  }
}

const issuesFrom = (error: unknown, fileName?: string): KernelIssue[] => {
  if (error instanceof PicogkWorkerError) {
    return error.issues.map(({ code: workerCode, type: workerType, ...issue }) => ({
      ...issue,
      code: 'RUNTIME',
      type: workerType === 'syntax' || workerType === 'validation' ? 'compilation' : workerType,
      details: { workerCode, workerType },
    }));
  }
  return [
    {
      message: error instanceof Error ? error.message : String(error),
      code: 'RUNTIME',
      type: 'runtime',
      severity: 'error',
      ...(fileName ? { location: { fileName, startLineNumber: 1, startColumn: 1 } } : {}),
    },
  ];
};

const sameMeshing = (requested: PicogkMeshing, applied: PicogkMeshing | undefined): boolean =>
  applied !== undefined && applied.adaptivity === requested.adaptivity && applied.relax === requested.relax;

const meshingUnsupportedIssue = (requested: PicogkMeshing): KernelIssue => ({
  message: `This PicoGK runtime cannot mesh adaptively (meshAdaptivity ${String(requested.adaptivity)}). Set meshAdaptivity to 0 for the uniform mesh, or update the PicoGK runtime.`,
  code: 'RUNTIME',
  type: 'kernel',
  severity: 'error',
  details: { reason: 'meshing-unsupported', meshAdaptivity: requested.adaptivity },
});

/**
 * PG-14: the scene the worker kept after this context's last build, with the inputs that build read. A later
 * evaluation that reads the same inputs asks the worker to mesh that scene again instead of running the model: an
 * export after a Balanced view is the same build at the uniform meshing.
 */
type KeptScene = {
  readonly token: string;
  readonly entryPath: string;
  readonly parameters: string;
  readonly revision: number;
  readonly authoredFiles: NonNullable<PicogkNativeHandle['authoredFiles']>;
};
const keptScenes = new WeakMap<PicogkKernelContext, KeptScene>();

/**
 * D14: contexts whose native worker reported a working set over the host's threshold after its latest delivered build.
 * Recycling there would drop the kept scene that serves the next export or remesh, and the build that crossed the
 * threshold has already peaked. The worker keeps serving that scene, and is recycled at the start of the next build that
 * runs the model, which releases the scene anyway: that build then starts from a fresh worker.
 */
const pendingRecycles = new WeakSet<PicogkKernelContext>();

/**
 * D14: mark the worker for a recycle before the next build that runs the model when the working set it reported is over
 * the host's threshold; until then it keeps serving its kept scene. The mark holds until the worker is recycled: the
 * threshold moves with the host's available memory, so a later report just under it does not mean the worker shrank. A
 * worker that asked to be recycled after this response clears it.
 * @param context - The context whose worker delivered the build.
 * @param result - The delivered build or remesh.
 * @returns Whether the worker is now marked because of this report.
 */
const markPendingRecycle = (
  context: PicogkKernelContext,
  { recycleAfterResponse, metrics: { processWorkingSetBytes } }: PicogkBuild,
): boolean => {
  const overThreshold =
    !recycleAfterResponse &&
    processWorkingSetBytes !== null &&
    context.recycleWorkingSet?.(processWorkingSetBytes) === true;
  if (overThreshold) {
    pendingRecycles.add(context);
  } else if (recycleAfterResponse) {
    pendingRecycles.delete(context);
  }
  return overThreshold;
};

/** Environment-owned resources behind the shared PicoGK behavior. @internal */
export type PicogkKernelContext = {
  readonly mirror: {
    readonly sync: (services: KernelServices) => Promise<readonly string[]>;
    /**
     * Advances whenever a sync changes a mirrored file. Equal readings around two builds mean the second reads
     * exactly what the first read; without it, every evaluation runs the model.
     */
    readonly revision?: () => number;
    readonly cleanup: () => Promise<void>;
  };
  readonly session: Pick<PicogkSession, 'recycle' | 'sampleResident' | 'cleanup'> & {
    /** The browser worker's WebAssembly heap after its latest reply; the native session has none in this realm. */
    readonly observedHeapBytes?: () => number | undefined;
    readonly request: <Result>(
      request: DotnetRequest<Result> & { readonly operationId: KernelServices['operationId'] },
    ) => Promise<Result>;
    readonly readArtifact: (
      result: Pick<PicogkBuild, 'artifactPath' | 'byteLength' | 'sha256'>,
    ) => Promise<Uint8Array<ArrayBuffer>>;
  };
  readonly computeTransport?: ReturnType<typeof createComputeWorkerTransport>;
  /**
   * D14: whether the working set a native worker reports after a build calls for recycling it before the next build
   * that runs the model, as the browser worker is recycled above its heap threshold. Remeshes of the kept scene keep
   * the worker. Without it only the worker's own request recycles.
   */
  readonly recycleWorkingSet?: (workingSetBytes: number) => boolean;
  readonly artifactPath: string;
};

/**
 * How the compute budget sized the build, traced beside the working set the worker reported.
 * @param receipt - The compute job's receipt; it carries the sizing when the limits are sized from the host's memory.
 * @returns Span attributes, or none when the limits are fixed.
 */
const computeMemoryAttributes = ({ memory }: Pick<ComputeTransportReceipt, 'memory'>): Record<string, number> =>
  memory
    ? {
        computeLimitBytes: memory.limitBytes,
        computeCarriedNativeBytes: memory.nativeBytes,
        computeAvailableBytes: memory.availableBytes,
        ...(memory.targetBytes === undefined ? {} : { computeTargetBytes: memory.targetBytes }),
      }
    : {};

/**
 * Bind the existing PicoGK behavior to environment-owned initialization.
 * @internal
 * @param setup - Environment options, cache identity and resource acquisition.
 * @returns The existing kernel capability with environment-specific resource ownership.
 */
/* oxlint-disable typescript/explicit-module-boundary-types -- Preserve defineKernel's exact inferred view/export registration, as in the existing OpenRSCAD factory. */
export const createPicogkKernelDefinition = <OptionsSchema extends z.ZodType>(setup: {
  readonly optionsSchema: OptionsSchema;
  readonly version: string;
  readonly cancellation?: 'cooperative';
  readonly authoredOutputs?: boolean;
  /** The environment's session reports a WebAssembly heap of its own (the browser .NET worker). */
  readonly observesWasmHeap?: boolean;
  readonly initialize: KernelDefinition<
    'picogk',
    readonly ['cs'],
    PicogkKernelContext,
    PicogkNativeHandle,
    PicogkSerializedHandle,
    OptionsSchema,
    typeof picogkRenderSchema,
    Record<never, never>,
    Record<never, never>
  >['initialize'];
}) =>
  defineKernel({
    id: 'picogk',
    extensions: ['cs'],
    name: 'PicogkKernel',
    version: setup.version,
    optionsSchema: setup.optionsSchema,
    evaluateOptionsSchema: picogkRenderSchema,
    // D2: `cancel` stops an in-flight build at the model's next viewer call and keeps the worker warm.
    ...(setup.cancellation === undefined ? {} : { cancellation: setup.cancellation }),
    /* A marching-cubes mesh has no B-rep edges, so the complete native answer to `includeEdges` is
     * the model's own lines and no overlay. Claiming it keeps the fallback dihedral detector, which
     * finds only voxel staircase and scales with the largest meshes Tau renders, off every PicoGK
     * mesh. Topology is not claimed: it is always written and cannot yet be withheld on request. */
    views: { model: { title: 'Model', mimeType: 'model/gltf-binary', content: ['includeEdges'] } },
    exports: {
      ...(setup.authoredOutputs
        ? {
            authoredStl: { title: 'Authored STL files', mimeType: 'model/stl', extension: 'stl' },
            authoredVdb: { title: 'Authored VDB files', mimeType: 'application/vnd.openvdb', extension: 'vdb' },
          }
        : {}),
      glb: {
        title: 'glTF binary',
        mimeType: 'model/gltf-binary',
        extension: 'glb',
        optionsSchema: picogkExportSchemas.glb,
        content: ['includeEdges'],
      },
      gltf: {
        title: 'glTF JSON',
        mimeType: 'model/gltf+json',
        extension: 'gltf',
        optionsSchema: picogkExportSchemas.gltf,
        content: ['includeEdges'],
      },
    },

    async initialize(options, services) {
      return setup.initialize(options, services);
    },

    async resolve({ entryPath }, services, context) {
      try {
        const paths = await context.mirror.sync(services);
        /* The worker's Roslyn parse picks the C# this entry compiles with: its program and every
         * helper. Another program in the project is an independent model, so its edits never
         * re-render this one. Other files stay dependencies: a model may read any project asset. */
        let compiled: ReadonlySet<string> | undefined;
        try {
          const { sources } = await context.session.request({
            operationId: services.operationId,
            method: 'resolve',
            params: { entryPath },
            schema: picogkResolveSchema,
            signal: services.signal,
          });
          compiled = new Set(sources);
        } catch (error) {
          /* An entry the worker cannot select, such as a helper two programs could claim, depends on
           * every file, because any edit can settle it. `analyze` then reports why, located. */
          if (!(error instanceof PicogkWorkerError)) {
            throw error;
          }
        }
        return {
          resolved: paths.filter(
            (path) => !tauSystemArtifacts.has(path) && (!path.endsWith('.cs') || (compiled?.has(path) ?? true)),
          ),
          unresolved: [],
        };
      } catch (error) {
        throw new PicogkKernelError(issuesFrom(error, entryPath));
      }
    },

    async describe({ entryPath }, services, context) {
      await context.mirror.sync(services);
      /* D8: the worker's own stage timings are attributes on the span that measured the request. The
       * span's duration is the total, so nothing here times the call a second time. */
      const span = services.tracer.startSpan('picogk.analyze', { entryPath });
      try {
        const analysis = await context.session.request({
          operationId: services.operationId,
          method: 'analyze',
          params: { entryPath },
          schema: picogkAnalysisSchema,
          signal: services.signal,
        });
        span.end({ ...analysis.timings });
        return createKernelSuccess({
          parameters: createKernelParameterDeclaration(analysis.defaultParameters, analysis.jsonSchema, {
            id: 'urn:taucad:picogk:parameters',
            name: 'PicoGkParameters',
          }),
        });
      } catch (error) {
        return createKernelError(issuesFrom(error, entryPath));
      } finally {
        /* Idempotent: the success path already ended it with its attributes. A failed request must
         * still close it, or the tracer keeps parenting later spans under a span that never ended. */
        span.end();
      }
    },

    async evaluate({ entryPath, parameters, options }, services, context) {
      /* Only an adaptive request crosses the protocol, so an explicit 0 sends the uniform request. An unset value asks
       * for Balanced: whether the worker meshes adaptively is known only from its echo, because the ready frame
       * carries no capability and the published layers predate the echo. */
      const defaulted = options.meshAdaptivity === undefined;
      const adaptivity = options.meshAdaptivity ?? picogkPreviewAdaptivity;
      // The worker protocol still carries OpenVDB's relax pass; Tau always leaves it off (it never improved a mesh).
      const meshing = adaptivity > 0 ? { adaptivity, relax: false } : undefined;
      const paths = await context.mirror.sync(services);
      // D35: the project's own references must name the PicoGK this kernel runs, or it runs differently outside Tau.
      const manifestIssues: KernelIssue[] = [];
      for (const manifest of paths.filter((path) => !path.includes('/') && path.endsWith('.csproj'))) {
        // oxlint-disable-next-line no-await-in-loop -- A project root holds one or two project files.
        const text = await services.filesystem.readFile(manifest, 'utf8');
        manifestIssues.push(...libraryVersionMismatches(manifest, text));
      }
      const revision = context.mirror.revision?.();
      // Equal parameters in another key order only cost a build: the comparison never serves a different scene.
      const inputs = JSON.stringify(parameters);
      const kept = keptScenes.get(context);
      const span = services.tracer.startSpan('picogk.build', { entryPath });
      let computeJob: Awaited<ReturnType<ReturnType<typeof createComputeWorkerTransport>['open']>>;
      try {
        let result: PicogkBuild | undefined;
        // The kept scene this evaluation was served from, when the worker meshed it again instead of running the model.
        let servedFrom: KeptScene | undefined;
        // Whether this build runs on a worker recycled for it, because the previous build left it over the threshold.
        let recycledFirst = false;
        if (kept && kept.revision === revision && kept.entryPath === entryPath && kept.parameters === inputs) {
          try {
            result = await context.session.request({
              operationId: services.operationId,
              method: 'remesh',
              params: { sceneToken: kept.token, ...(meshing ? { meshing } : {}) },
              schema: picogkBuildSchema,
              signal: services.signal,
              cancelMethod: 'cancel',
            });
            servedFrom = kept;
          } catch (error) {
            /* The worker no longer keeps that scene (a recycle, a newer build, a Voxels that changed after it was
             * shown, or a layer that predates remeshing): run the model as before. */
            services.signal.throwIfAborted();
            if (!(error instanceof PicogkWorkerError)) {
              throw error;
            }
            keptScenes.delete(context);
            services.logger.debug(`PicoGK remesh fell back to a build: ${error.message}`);
          }
        }
        if (!result) {
          // A build releases whatever scene the worker kept before it starts.
          keptScenes.delete(context);
          /* D14: a worker left over the threshold is replaced before this build, never mid-build, so the build starts
           * from a fresh worker's memory. Its resident compute records stay in this realm, so the preload below names
           * no session and sends every one to the new worker as a file. */
          if (pendingRecycles.delete(context)) {
            recycledFirst = true;
            context.computeTransport?.recycled();
            await context.session.recycle();
          }
          try {
            computeJob = await context.computeTransport?.open({
              compute: services.compute,
              sessionRoot: context.artifactPath,
              signal: services.signal,
            });
          } catch (error) {
            services.signal.throwIfAborted();
            services.logger.debug(`PicoGK compute preload bypass: ${String(error)}`);
          }
          result = await context.session.request({
            operationId: services.operationId,
            method: 'build',
            params: {
              entryPath,
              parameters,
              ...(computeJob ? { computeReuse: computeJob.request } : {}),
              ...(meshing ? { meshing } : {}),
            },
            schema: picogkBuildSchema,
            signal: computeJob?.signal ?? services.signal,
            // W17: an abort stops the build cooperatively rather than ending the worker generation.
            cancelMethod: 'cancel',
          });
        }
        // The worker's own request (the browser's heap threshold) recycles once this build is delivered.
        const recycle = result.recycleAfterResponse;
        const overThreshold = markPendingRecycle(context, result);
        try {
          if (meshing && !sameMeshing(meshing, result.meshing)) {
            /* A worker that predates adaptive meshing ignores the request and builds the uniform mesh, which its
             * report states by carrying no meshing. The default accepts that mesh, built once; an explicit request,
             * or a worker that echoes other meshing, is refused rather than shown as adaptive. */
            if (!defaulted || result.meshing !== undefined) {
              throw new PicogkKernelError([meshingUnsupportedIssue(meshing)]);
            }
            services.logger.debug('PicoGK worker meshed the default view uniformly: it predates adaptive meshing.');
          }
          const readSpan = services.tracer.startSpan('picogk.artifact-read');
          let artifact;
          try {
            artifact = await context.session.readArtifact(result);
          } finally {
            readSpan.end();
          }
          const transformSpan = services.tracer.startSpan('picogk.glb-transform');
          let glb;
          const issues: KernelIssue[] = [
            ...manifestIssues,
            ...(result.warnings ?? []).map(
              ({ code: workerCode, type: workerType, ...warning }): KernelIssue => ({
                ...warning,
                code: 'INVALID_ANNOTATION',
                type: 'kernel',
                details: {
                  producer: { kernelId: 'picogk' },
                  workerCode,
                  workerType,
                },
              }),
            ),
          ];
          try {
            glb = await picogkArtifactToGlb(artifact, result, (mechanismIssues) => issues.push(...mechanismIssues));
          } finally {
            transformSpan.end();
          }
          services.signal.throwIfAborted();
          let sizing = {};
          if (computeJob) {
            const receipt = await computeJob.delivered(
              result.computeReuseManifest,
              result.metrics.processWorkingSetBytes,
            );
            if (receipt.omission) {
              services.logger.debug(`PicoGK compute result bypass: ${receipt.omission.reason}`);
            }
            computeJob = undefined;
            sizing = computeMemoryAttributes(receipt);
          }
          const { processWorkingSetBytes, ...metrics } = result.metrics;
          span.end({
            ...result.timings,
            ...metrics,
            ...(processWorkingSetBytes === null ? {} : { processWorkingSetBytes }),
            ...sizing,
            ...(servedFrom ? { remeshed: true } : {}),
            ...(recycledFirst ? { recycled: true } : {}),
            ...(overThreshold ? { recyclePending: true } : {}),
          });
          // A remesh runs no model, so it writes no files: the kept build's are the ones this build would write.
          const authoredFiles: Array<NonNullable<PicogkNativeHandle['authoredFiles']>[number]> = servedFrom
            ? [...servedFrom.authoredFiles]
            : [];
          if (setup.authoredOutputs && !servedFrom) {
            for (const output of result.authoredOutputs ?? []) {
              // oxlint-disable-next-line no-await-in-loop -- Transfer one receipt at a time to bound transient chunk memory.
              const bytes = await context.session.readArtifact(output);
              authoredFiles.push({ name: output.name, mimeType: output.mimeType, bytes });
            }
          }
          services.signal.throwIfAborted();
          if (!servedFrom && result.sceneToken !== undefined && revision !== undefined && !recycle) {
            keptScenes.set(context, {
              token: result.sceneToken,
              entryPath,
              parameters: inputs,
              revision,
              authoredFiles,
            });
          }
          const handle: PicogkNativeHandle = {
            glb,
            tessellation: picogkTessellation(result),
            ...(setup.authoredOutputs ? { authoredFiles } : {}),
          };
          return {
            handle,
            issues,
            ...(setup.authoredOutputs
              ? {
                  exports: [
                    'glb',
                    'gltf',
                    ...(authoredFiles.some((file) => file.mimeType === 'model/stl') ? (['authoredStl'] as const) : []),
                    ...(authoredFiles.some((file) => file.mimeType === 'application/vnd.openvdb')
                      ? (['authoredVdb'] as const)
                      : []),
                  ],
                }
              : {}),
          };
        } finally {
          if (recycle) {
            keptScenes.delete(context);
            await computeJob?.failed();
            computeJob = undefined;
            context.computeTransport?.recycled();
            await context.session.recycle();
          }
        }
      } catch (error) {
        await computeJob?.failed();
        throw error instanceof PicogkKernelError ? error : new PicogkKernelError(issuesFrom(error, entryPath));
      } finally {
        span.end();
      }
    },

    /* The report names the mesh a handle holds: no adaptivity is the uniform mesh (also what a worker that predates
     * adaptive meshing answers a default view with), otherwise its adaptivity. An export asking for that same
     * meshing reuses the handle; any other export builds. A snapshot without a report says nothing. */
    effectiveOptions: ({ handle, options }) =>
      handle.tessellation === undefined
        ? undefined
        : {
            ...options,
            meshAdaptivity: handle.tessellation.adaptivity ?? 0,
          },

    async render({ handle }) {
      return { content: handle.glb, ...(handle.tessellation ? { tessellation: handle.tessellation } : {}) };
    },

    async export(input) {
      try {
        if (!input) {
          throw new TypeError('A PicoGK export request is required.');
        }
        if (input.exportId === 'authoredStl' || input.exportId === 'authoredVdb') {
          const mimeType = input.exportId === 'authoredStl' ? 'model/stl' : 'application/vnd.openvdb';
          return {
            files: nonemptyExportFiles(
              (input.handle.authoredFiles ?? [])
                .filter((file) => file.mimeType === mimeType)
                .map((file) => ({ ...file, bytes: new Uint8Array(file.bytes) })),
            ),
          };
        }
        const bytes = await transformGltfExportBytes(input.handle.glb, {
          ...input.options,
          format: input.exportId,
          preserveMeshTopology: true,
        });
        return {
          files: [createExportFile(input.exportId, `model.${input.exportId}`, asBuffer(bytes))],
        };
      } catch (error) {
        throw new PicogkKernelError(issuesFrom(error));
      }
    },

    // A handle without a report snapshots as its GLB bytes alone, as it always has.
    serializeHandle: ({ handle }): PicogkSerializedHandle =>
      handle.tessellation === undefined && handle.authoredFiles === undefined
        ? new Uint8Array(handle.glb)
        : {
            glb: new Uint8Array(handle.glb),
            tessellation: handle.tessellation,
            ...(handle.authoredFiles
              ? { authoredFiles: handle.authoredFiles.map((file) => ({ ...file, bytes: new Uint8Array(file.bytes) })) }
              : {}),
          },
    deserializeHandle: ({ serialized }): PicogkNativeHandle => {
      if (serialized instanceof Uint8Array) {
        return { glb: new Uint8Array(serialized) };
      }
      if (!(serialized.glb instanceof Uint8Array)) {
        throw new TypeError('Invalid PicoGK serialized handle: expected GLB bytes.');
      }
      return {
        glb: new Uint8Array(serialized.glb),
        ...(serialized.authoredFiles !== undefined && serialized.tessellation === undefined
          ? {}
          : { tessellation: picogkTessellationSchema.parse(serialized.tessellation) }),
        ...(serialized.authoredFiles
          ? {
              authoredFiles: serialized.authoredFiles.map((file) => {
                if (!(file.bytes instanceof Uint8Array)) {
                  throw new TypeError('Invalid authored file bytes.');
                }
                return { ...file, bytes: new Uint8Array(file.bytes) };
              }),
            }
          : {}),
      };
    },

    // Observation only: the resident set of the worker's process tree; `heapBytes` stays unimplemented, so recycling
    // and `rendering.heapBytes` are unchanged.
    observedChildResidentBytes: async (context) => context.session.sampleResident(),

    // Observation only (T26): the browser .NET worker's linear memory as of its latest reply. The native kernel omits
    // it and answers through its child-tree sample above; `heapBytes` stays unimplemented in both.
    ...(setup.observesWasmHeap === true
      ? { observedHeapBytes: (context: PicogkKernelContext) => context.session.observedHeapBytes?.() }
      : {}),

    async onDispose(context) {
      try {
        context.computeTransport?.dispose();
      } finally {
        try {
          await context.session.cleanup();
        } finally {
          await context.mirror.cleanup();
        }
      }
    },
  });

/* oxlint-enable typescript/explicit-module-boundary-types */
