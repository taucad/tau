import { rpcClientErrorCode } from '@taucad/chat/schemas/rpc';
import type {
  RpcGraphicsClient,
  RpcGraphicsExportModelResult,
  RpcHandlerError,
  RpcImageClient,
  RpcParameterClient,
  RpcRenderOutcome,
  RpcRenderOutcomeEvent,
  RpcRuntimeClient,
  CaptureWorkbenchView,
} from '@taucad/chat/rpc';
import { modelRenderBudget, modelRenderSizeGate } from '@taucad/chat/rpc';
import type { GetParametersOutput } from '@taucad/chat/schemas/tools/parameter';
import { isDefaultCaptureAngles } from '@taucad/chat/schemas/tools/screenshot';
import { evaluateModelStatus } from '@taucad/chat/schemas/tools/evaluate-model';
import type { ModelMechanism, ModelSummary } from '@taucad/chat/schemas/tools/evaluate-model';
import {
  applyParameterOperationOutputSchema,
  getParametersOutputSchema,
  parameterManifestWireSchema,
} from '@taucad/chat/schemas/tools/parameter';
import { asKnownArtifact, isGpuPresentedArtifact } from '@taucad/runtime';
import type { RuntimeClient, ViewOffer, WideViewRequest } from '@taucad/runtime';
import type { ExportFile, KernelIssue, KernelIssueCode, TessellationReport } from '@taucad/runtime/types';
import { waitFor } from 'xstate';
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import type { parameterSetMachine } from '@taucad/parameters/set-machine';
import { assertRootedPath } from '@taucad/utils/path';
import type { ScreenshotAngle, ScreenshotSection } from '@taucad/chat/schemas/tools/screenshot';

import { projectParameterValues } from '#runtime/parameter-values.js';
import { reportModelMechanism } from '#runtime/model-mechanism.js';
import type { RenderedArtifact } from '#runtime/glb-chunks.js';
import { summarizeRenderedModel } from '#runtime/model-summary.js';
import { validateExport } from '#runtime/export-validation.js';
import type { ModelAdmissionLimits } from '#runtime/model-summary.js';
import { poseModelGlb } from '#runtime/model-pose.js';
import { buildImageWarmup, buildModelRenderOptions } from '#runtime/card-look.js';
import type { CardLookOptions } from '#runtime/card-look.js';

import {
  buildCaptureExportOptions,
  buildCardPictureExportOptions,
  cardPictureBudget,
  describeCaptureSection,
  planarMultiAngleNotice,
  resolveCaptureSectionKeep,
} from '#capture/capture-views.js';
import { workbenchViewCamera, workbenchViewSections } from '#capture/capture-workbench-view.js';
import type { CaptureExportOptionsInput, CardPictureExportOptions } from '#capture/capture-views.js';
import { captureFilesToDataUrls } from '#capture/capture-data-urls.js';

const captureSize = 1600;

/** The media the screenshot tool makes pictures of from a mesh or a drawing. */
const capturedMimeTypes: ReadonlySet<string> = new Set(['model/gltf-binary', 'image/svg+xml']);
/** A WGSL field's media type: drawn through the image service's `field` edges. */
const fieldMimeType = 'model/vnd.tau.field+json';

/**
 * Whether the runtime may render a view when a request names none: any view except a GPU-presented kind other than a
 * field, so a BRep table is never the default (D24). It mirrors the runtime's own default (`defaultViewId`).
 */
const isDefaultViewCandidate = (view: Readonly<{ mimeType: string }>): boolean =>
  !isGpuPresentedArtifact(view) || view.mimeType === fieldMimeType;

/**
 * The code an image service's error carries when it refuses a field the probe estimates too costly to march (the
 * image transcoder's render code `cost`): the caller then draws the field's meshed `model` view. @public
 */
export const fieldCostRefusalCode = 'cost';

/**
 * The process guard of a field picture (blueprint section 4.6): nothing inside a renderer stops a shader that never
 * returns, so a host that renders in a worker it can replace gives a field job this many milliseconds and then kills
 * the worker. @public
 */
export const fieldPictureDeadline = 60_000;

/**
 * Await a field picture under {@link fieldPictureDeadline}: past it, `kill` terminates the worker that holds the
 * render and the picture fails with the code `timeout`.
 *
 * @param render - The pending transcode.
 * @param kill - Terminates the worker the transcode runs in.
 * @returns The transcode's result.
 * @public
 */
export const withFieldPictureDeadline = async <Result>(render: Promise<Result>, kill: () => void): Promise<Result> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      kill();
      reject(
        Object.assign(
          new Error(
            `The field picture did not finish in ${String(fieldPictureDeadline / 1000)} s; its renderer was stopped.`,
          ),
          { code: 'timeout' },
        ),
      );
    }, fieldPictureDeadline);
  });
  try {
    return await Promise.race([render, deadline]);
  } finally {
    clearTimeout(timer);
  }
};

/** Whether a field picture was refused as too costly to march, also through the section guidance that wraps it. */
const isFieldCostRefusal = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (('code' in error && error.code === fieldCostRefusalCode) || ('cause' in error && isFieldCostRefusal(error.cause)));

/**
 * Run a capture, and when a section was requested, name what a cut needs in any failure: the
 * renderer caps the cut, which it refuses on an open or degenerate mesh (some kernels' output).
 */
const withSectionGuidance = async <Result>(
  section: ScreenshotSection | undefined,
  capture: () => Promise<Result>,
): Promise<Result> => {
  if (section === undefined) {
    return capture();
  }
  try {
    return await capture();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `The ${section.plane} section at ${section.offset} m could not be rendered: ${reason}. A section caps the cut, which needs a closed mesh without degenerate triangles; capture without section to inspect the outside, or measure the interior with test_model.`,
      { cause: error },
    );
  }
};

/** The result `message`: the workbench view drawn, what a section kept and where a pose put each coordinate. */
const captureMessage = (
  section: ScreenshotSection | undefined,
  posed: Readonly<{ coordinates: Readonly<Record<string, number>>; atLimit: readonly string[] }> | undefined,
  workbench?: readonly string[],
): Readonly<{ message?: string }> => {
  const sentences = [
    ...(workbench ?? []),
    ...(section === undefined ? [] : [describeCaptureSection(section)]),
    ...(posed === undefined
      ? []
      : [
          `Posed: ${
            Object.entries(posed.coordinates)
              .map(([id, value]) => `${id} ${String(Number(value.toPrecision(6)))}`)
              .join(', ') || 'no degrees of freedom'
          }${posed.atLimit.length === 0 ? '' : `; at a limit: ${posed.atLimit.join(', ')}`}.`,
        ]),
  ];
  return sentences.length === 0 ? {} : { message: sentences.join(' ') };
};

/**
 * A saved workbench view as one capture: its raster camera, cuts and display, the identity they add to the image
 * key, the sentences the result `message` opens with, and the canonical angle a preset names; or why it cannot be
 * drawn.
 *
 * @param view - The view the screenshot handler resolved from its record, if any.
 * @returns The capture, a refusal, or `undefined` without a view.
 */
const savedCapture = (
  view: CaptureWorkbenchView | undefined,
):
  | Readonly<{
      status: 'capture';
      workbench: NonNullable<CaptureExportOptionsInput['workbench']>;
      identity: string;
      sentences: readonly string[];
      angle: ScreenshotAngle | undefined;
    }>
  | Readonly<{ status: 'refused'; message: string }>
  | undefined => {
  if (view === undefined) {
    return undefined;
  }
  const camera = workbenchViewCamera(view);
  if (camera.status === 'refused') {
    return camera;
  }
  const sections = workbenchViewSections(view);
  if (sections.status === 'refused') {
    return sections;
  }
  return {
    status: 'capture',
    workbench: { camera: camera.camera, planes: sections.planes, display: view.display },
    identity: `:workbench:${JSON.stringify([view.camera, view.fieldOfView, view.upDirection, view.display, view.section])}`,
    sentences: [
      `Workbench view ${view.id}: ${camera.label}, ${view.fieldOfView === 0 ? 'orthographic' : `${String(view.fieldOfView)}° field of view`}.`,
      ...(sections.description === undefined ? [] : [sections.description]),
      'The grid, pinned measurements and components hidden in the viewer are not drawn.',
    ],
    angle: view.camera.kind === 'preset' ? view.camera.preset : undefined,
  };
};

/** Per-call parameter values as the runtime's caller overrides; absent means the stored group alone. */
const overrides = (
  parameters: Readonly<Record<string, unknown>> | undefined,
): Readonly<{ parameters?: Readonly<Record<string, unknown>> }> =>
  parameters === undefined || Object.keys(parameters).length === 0 ? {} : { parameters };
const glbMagic = 0x46_54_6c_67;
const glbVersion = 2;

/** Runtime surface required by request-scoped agent geometry operations. @public */
export type RuntimeAgentClient = Pick<RuntimeClient, 'describe' | 'capabilities'> & {
  open: (input: Pick<Parameters<RuntimeClient['open']>[0], 'source' | 'parameters' | 'watch' | 'signal'>) => Pick<
    ReturnType<RuntimeClient['open']>,
    'evaluation' | 'export' | 'close'
  > & {
    view: (
      id?: string,
      request?: Pick<WideViewRequest, 'instance' | 'options' | 'content'>,
    ) => Pick<ReturnType<ReturnType<RuntimeClient['open']>['view']>, 'rendering' | 'close'>;
  };
};

/** Existing image-service request injected by each runtime placement. @public */
export type RuntimeAgentImageJob = (
  | Readonly<{
      kind: 'capture';
      identity: string;
      sourceFormat: 'svg';
      sourcePath: string;
      content: string;
      format: 'png';
      exportOptions: Readonly<{
        width: number;
        height: number;
        margin: number;
        background: string;
        axes: boolean;
        scaleBar: boolean;
        lengthSymbol?: string;
      }>;
    }>
  | Readonly<{
      kind: 'capture';
      identity: string;
      sourceFormat: 'glb';
      sourcePath: string;
      geometryHash: string;
      content: Uint8Array<ArrayBuffer>;
      format: 'webp';
      exportOptions: ReturnType<typeof buildCaptureExportOptions>;
    }>
  | Readonly<{
      /** A WGSL field (`model/vnd.tau.field+json`) drawn through the image service's `field` edges (blueprint WP-12). */
      kind: 'capture';
      identity: string;
      sourceFormat: 'field';
      sourcePath: string;
      geometryHash: string;
      /** The field envelope, as the artifact carries it. */
      content: string;
      format: 'webp';
      exportOptions: ReturnType<typeof buildCaptureExportOptions> &
        Readonly<{
          /** `auto` lets the service refuse a costly field with {@link fieldCostRefusalCode}; `field` always marches. */
          route: 'auto' | 'field';
          /** The clock value; the field's default when absent. */
          time?: number;
        }>;
    }>
  | Readonly<{
      /** A delivery card's picture in the card look: an exported or delivered model's render. */
      kind: 'card';
      identity: string;
      sourceFormat: 'glb';
      sourcePath: string;
      geometryHash: string;
      content: Uint8Array<ArrayBuffer>;
      format: 'webp';
      /** A model render, or a capture's card pictures: one per angle, a batch for several. */
      exportOptions: CardLookOptions | CardPictureExportOptions;
    }>
) & { readonly signal?: AbortSignal };

/** Host-specific image execution callback; rendering infrastructure remains placement-owned. @public */
export type RuntimeAgentImageExporter = (job: RuntimeAgentImageJob) => Promise<readonly ExportFile[] | undefined>;

/** Runtime error projection supplied by the embedding RPC host. @public */
export type RuntimeAgentErrorMapper = (error: unknown, targetFile: string) => RpcHandlerError;

/** Inputs for building request-scoped runtime-backed agent RPC clients. @public */
export type CreateRuntimeAgentClientsInput = Readonly<{
  runtime: RuntimeAgentClient | (() => Promise<RuntimeAgentClient>);
  exportImage: RuntimeAgentImageExporter;
  mapRuntimeError: RuntimeAgentErrorMapper;
  /**
   * The admission limits of the GeoSpec engine `test_model` uses on this host, resolving `undefined`
   * when unknown. `evaluate_model` estimates a whole-model load against them; omitted, its summary
   * has no `admission`.
   */
  admissionLimits?: () => Promise<ModelAdmissionLimits | undefined>;
  /** Records what became of each model render; the graphics client's `recordRenderOutcome`. Omitted, none is kept. */
  recordRenderOutcome?: (event: RpcRenderOutcomeEvent) => void;
  /**
   * Start the image runtime as an export or a `send_files` call starts, in parallel with it: one warm-up render
   * ({@link buildImageWarmup}) through `exportImage`, at most one at a time, its outcome ignored. A cold renderer then
   * starts while the model is built, not inside the render budget. Omitted or `false`, the first render starts it.
   */
  warmImageRuntime?: boolean;
}>;

/** Inputs for adapting one host-owned parameter actor per source target. @public */
export type CreateRuntimeParameterAgentClientInput = Readonly<{
  mapRuntimeError: RuntimeAgentErrorMapper;
  /**
   * The current digest of each project file, by rooted path: `sha256:<hex>`, or `'missing'`. With it, a read whose
   * resolved manifest names only unchanged source files answers from the actor's snapshot, without the runtime
   * round-trip a resolve costs while `test_model` holds the runtime (LRP-11). The sidecar is watched, so its values
   * are current either way.
   */
  sourceDigests?: (paths: readonly string[]) => Promise<Readonly<Record<string, string>>>;
  parameterActorFor(
    targetFile: string,
  ): ActorRefFrom<typeof parameterSetMachine> | Promise<ActorRefFrom<typeof parameterSetMachine>>;
}>;

type ParameterSetSnapshot = SnapshotFrom<typeof parameterSetMachine>;

/**
 * The actor's resolved snapshot when nothing its manifest was compiled from has changed, or `undefined` when the
 * read must resolve.
 *
 * @param actor - The target's parameter actor.
 * @param mode - The resolution mode the read asks for.
 * @param sourceDigests - The host's current file digests.
 * @returns The snapshot to answer from, or `undefined`.
 */
const unchangedSnapshot = async (
  actor: ActorRefFrom<typeof parameterSetMachine>,
  mode: string | undefined,
  sourceDigests: CreateRuntimeParameterAgentClientInput['sourceDigests'],
): Promise<ParameterSetSnapshot | undefined> => {
  const snapshot = actor.getSnapshot();
  const { current } = snapshot.context;
  if (
    sourceDigests === undefined ||
    !snapshot.matches({ open: 'ready' }) ||
    current === undefined ||
    (current.manifest.identity.resolution.mode ?? 'default') !== (mode ?? 'default')
  ) {
    return undefined;
  }
  const { sourceFiles } = current.manifest.identity;
  const paths = Object.keys(sourceFiles);
  if (paths.length === 0) {
    return undefined;
  }
  let digests: Readonly<Record<string, string>>;
  try {
    digests = await sourceDigests(paths);
  } catch {
    return undefined;
  }
  // The actor may have moved on while the files were read; only the snapshot that was checked answers.
  return paths.every((path) => digests[path] === sourceFiles[path]) && actor.getSnapshot() === snapshot
    ? snapshot
    : undefined;
};

const unresolvedParameters = (
  diagnostic: Readonly<{ code: string; message: string }>,
  resource: string,
): Readonly<{ success: true } & GetParametersOutput> => ({
  success: true,
  ...getParametersOutputSchema.parse({
    status: 'unresolved',
    diagnostics: [{ ...diagnostic, severity: 'error', resource, schemaPointer: '' }],
  }),
});

/**
 * Adapt native parameter actors to the chat RPC contract without creating another workflow owner.
 * @param input - Target resolver and host error projection.
 * @returns The semantic parameter RPC client.
 * @public
 */
export function createRuntimeParameterAgentClient(input: CreateRuntimeParameterAgentClientInput): RpcParameterClient {
  return {
    async getParameters(request, context) {
      try {
        context?.signal?.throwIfAborted();
        const targetFile = assertRootedPath(request.targetFile);
        const actor = await input.parameterActorFor(targetFile);
        const unchanged = await unchangedSnapshot(actor, request.resolutionMode, input.sourceDigests);
        if (unchanged === undefined) {
          // The actor refreshes bytes for a read in its current mode, so a plan awaiting confirmation survives it.
          actor.send({
            type: 'resolve',
            resolution: request.resolutionMode === undefined ? undefined : { mode: request.resolutionMode },
          });
        }
        const result: ParameterSetSnapshot =
          unchanged ??
          (await waitFor(
            actor,
            (snapshot) =>
              snapshot.matches({ open: 'ready' }) ||
              snapshot.matches({ open: 'confirmation' }) ||
              snapshot.matches({ open: 'disconnected' }) ||
              snapshot.matches({ open: 'uncertain' }) ||
              snapshot.status === 'done',
            { signal: context?.signal },
          ));
        const { current } = result.context;
        const available = result.matches({ open: 'ready' }) || result.matches({ open: 'confirmation' });
        if (!available || current === undefined) {
          return unresolvedParameters(
            result.context.diagnostic ?? {
              code: 'SEMANTICS_UNRESOLVED',
              message: 'Parameter authority is unavailable.',
            },
            targetFile,
          );
        }
        if ((current.manifest.identity.resolution.mode ?? 'default') !== (request.resolutionMode ?? 'default')) {
          return unresolvedParameters(
            {
              code: 'RESOLUTION_SUPERSEDED',
              message: 'A concurrent read changed the admission mode; read again in the mode you need.',
            },
            targetFile,
          );
        }
        // The snapshot's manifest was admitted where it entered this process; reading the sidecar
        // again carries no new semantic evidence, so it is not re-validated per read.
        const { manifest } = current;
        context?.signal?.throwIfAborted();
        const detail = request.detail ?? 'values';
        return {
          success: true,
          ...getParametersOutputSchema.parse({
            status: 'resolved',
            detail,
            ...(detail === 'full'
              ? { manifest: parameterManifestWireSchema.parse(structuredClone(manifest)) }
              : { parameters: structuredClone(projectParameterValues(manifest, current.entry)) }),
            current: structuredClone({ entry: current.entry, identity: current.identity }),
            /* R4/I5: the manifest's own identity already names every source file it was compiled
             * from, so provenance is that identity lifted to the top level, not a second digest. */
            sourceRevision: { entry: targetFile, files: { ...manifest.identity.sourceFiles } },
          }),
        };
      } catch (error) {
        return input.mapRuntimeError(error, request.targetFile);
      }
    },
    async applyParameterOperation(request, context) {
      try {
        context?.signal?.throwIfAborted();
        const targetFile = assertRootedPath(request.targetFile);
        const actor = await input.parameterActorFor(targetFile);
        if (actor.getSnapshot().status !== 'active') {
          throw new Error('Parameter actor is closed.');
        }
        const command =
          request.action === 'propose'
            ? {
                requestId: request.requestId,
                fingerprint: JSON.stringify({
                  targetFile,
                  expected: request.expected,
                  pressure: request.pressure,
                  operation: request.operation,
                }),
                expected: request.expected,
                pressure: request.pressure,
                operation: request.operation,
              }
            : undefined;
        const outcome = await new Promise<unknown>((resolve, reject) => {
          const cleanup = () => {
            settled.unsubscribe();
            rejectedCommand.unsubscribe();
            confirmation.unsubscribe();
            lifecycle.unsubscribe();
            context?.signal?.removeEventListener('abort', onAbort);
          };
          const finish = (value: unknown) => {
            cleanup();
            resolve(value);
          };
          const settled = actor.on('settled', (event) => {
            if (
              event.outcome.requestId === request.requestId &&
              (command === undefined || event.request.fingerprint === command.fingerprint)
            ) {
              finish(event.outcome);
            }
          });
          // A confirm or cancel naming no held command is refused without a settlement.
          const rejectedCommand = actor.on('command-rejected', (event) => {
            if (command === undefined && event.outcome.requestId === request.requestId) {
              finish(event.outcome);
            }
          });
          const confirmation = actor.on('confirmation-required', (event) => {
            if (event.requestId === request.requestId) {
              finish({ ...event.confirmation, requestId: event.requestId });
            }
          });
          const lifecycle = actor.subscribe({
            complete: () => {
              cleanup();
              reject(new Error('Parameter actor closed before settlement.'));
            },
            error: (error) => {
              cleanup();
              reject(error instanceof Error ? error : new Error(String(error)));
            },
          });
          const onAbort = () => {
            actor.send({ type: 'cancel', requestId: request.requestId });
          };
          context?.signal?.addEventListener('abort', onAbort, { once: true });
          if (command !== undefined) {
            actor.send({ type: 'submit', request: command });
          } else if (request.action === 'confirm') {
            actor.send({ type: 'confirm', requestId: request.requestId, fingerprint: request.planFingerprint });
          } else {
            actor.send({ type: 'cancel', requestId: request.requestId });
          }
          if (context?.signal?.aborted) {
            onAbort();
          }
        });
        return {
          success: true,
          outcome: applyParameterOperationOutputSchema.shape.outcome.parse(structuredClone(outcome)),
        };
      } catch (error) {
        return input.mapRuntimeError(error, request.targetFile);
      }
    },
  };
}

const issueMessage = (issues: ReadonlyArray<{ readonly message: string }>, fallback: string): string =>
  issues.map((issue) => issue.message).join('; ') || fallback;

/**
 * Kernel issue codes for caller-supplied options or content the selected route refused: the caller's input, not
 * the model, is wrong.
 */
const optionIssueCodes: ReadonlySet<KernelIssueCode> = new Set([
  'VIEW_OPTIONS_INVALID',
  'EXPORT_OPTIONS_INVALID',
  'RUNTIME_CONTENT_UNSUPPORTED',
]);

/**
 * The runtime content one render asks for. Only `includeEdges: true` is a request: the runtime renders without edges
 * by default, so `false` and omission both leave the edge pass, native or fallback, off for this call.
 */
const edgeContent = (includeEdges: boolean | undefined): Readonly<{ content?: Readonly<{ includeEdges: true }> }> =>
  includeEdges === true ? { content: { includeEdges: true } } : {};

const isOptionIssue = (issue: KernelIssue): boolean => optionIssueCodes.has(issue.code);

/** The framework content keys `export_model` can ask an export for. */
const exportContentKeys = ['includeEdges', 'includeTopology'] as const;
type ExportContentKey = (typeof exportContentKeys)[number];

/**
 * The content keys one export asks for. Only `true` is a request: an export carries neither edge lines nor topology
 * by default, so `false` and omission both leave a key out, and a route without a key refuses only a request for it.
 */
const requestedExportContent = (
  content: Readonly<Partial<Record<ExportContentKey, boolean>>> | undefined,
): readonly ExportContentKey[] => exportContentKeys.filter((key) => content?.[key] === true);

/** Names joined as prose: `glb`, `glb or gltf`, `3mf, glb or gltf`. */
const orList = (items: readonly string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`;

/**
 * What the agent can do about content an export route refused: for each requested key the route lacks, the other
 * exports of the same source whose route carries it, from the runtime's capability manifest. The runtime's issue
 * states the refusal only; the remedy belongs to the tool that reports it to the agent. `undefined` when the route
 * carries every requested key: the refusal then has another cause, such as Draco compression, which the runtime's
 * issue states.
 */
const contentRemedy = async (
  runtime: RuntimeAgentClient,
  request: Readonly<{ path: string; to: string; keys: readonly ExportContentKey[]; signal: AbortSignal | undefined }>,
): Promise<string | undefined> => {
  const { path, to, keys, signal } = request;
  const omit = `Omit ${keys.join(' and ')} for this export.`;
  try {
    const { kernelId } = await runtime.describe({ source: { path }, signal });
    const routes = (runtime.capabilities?.routes ?? []).filter((route) => route.kernelId === kernelId);
    if (routes.length === 0) {
      return omit;
    }
    const carries = (route: (typeof routes)[number], key: ExportContentKey): boolean =>
      Object.hasOwn(route.content?.schema.properties ?? {}, key);
    const lacking = keys.filter((key) => !routes.some((route) => route.targetFormat === to && carries(route, key)));
    if (lacking.length === 0) {
      return undefined;
    }
    return lacking
      .map((key) => {
        const formats = [...new Set(routes.filter((route) => carries(route, key)).map((route) => route.targetFormat))]
          .filter((format) => format !== to)
          .sort();
        return formats.length === 0
          ? `No other export of this source carries ${key}; omit it.`
          : `Export to ${orList(formats)} to keep ${key}, or omit it.`;
      })
      .join(' ');
  } catch {
    /* The refusal stands on its own; only the alternatives are unknown. */
    return omit;
  }
};

const issueErrorCode = (issues: readonly KernelIssue[]) =>
  issues.some((issue) => issue.code === 'AUTHENTICATION_ERROR')
    ? rpcClientErrorCode.authenticationError
    : issues.some((issue) => isOptionIssue(issue))
      ? rpcClientErrorCode.validationError
      : rpcClientErrorCode.unknown;

const requireImageFiles = (
  files: readonly ExportFile[] | undefined,
  options: Readonly<{
    count: number;
    mimeType: 'image/png' | 'image/webp';
    names?: readonly string[];
  }>,
): readonly ExportFile[] => {
  if (
    files?.length !== options.count ||
    files.some(
      (file, index) =>
        file.mimeType !== options.mimeType ||
        file.bytes.byteLength === 0 ||
        (options.names !== undefined && file.name !== options.names[index]),
    )
  ) {
    throw new Error(`Image capture expected ${String(options.count)} non-empty ${options.mimeType} artifact(s)`);
  }
  return files;
};

const assertGlb = (bytes: Uint8Array<ArrayBuffer>): void => {
  if (bytes.byteLength < 12) {
    throw new TypeError('Evaluated GLTF display artifact is not a GLB 2 container');
  }
  const header = new DataView(bytes.buffer, bytes.byteOffset, 12);
  if (
    header.getUint32(0, true) !== glbMagic ||
    header.getUint32(4, true) !== glbVersion ||
    header.getUint32(8, true) !== bytes.byteLength
  ) {
    throw new TypeError('Evaluated GLTF display artifact is not a GLB 2 container');
  }
};

/** The renderer's failure codes a render outcome keeps; any other failure is recorded as `encode`. */
const renderFailureCodes: ReadonlySet<RpcRenderOutcome> = new Set<RpcRenderOutcome>([
  'adapter-unavailable',
  'device-lost',
  'driver-unsupported',
  'gpu',
  'parse',
  'encode',
]);

/** The BRep import family of the render size gate; every other model extension is a mesh. */
const brepExtensions: ReadonlySet<string> = new Set(['step', 'stp', 'iges', 'igs', 'brep']);

const extensionOf = (name: string): string => {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
};

/**
 * What a failed render becomes: `timeout` once the budget fired, the renderer's code when the failure carries one
 * (the image service's `HeadlessImageError`, a host's coded error), otherwise `encode`.
 *
 * @param error - The failure.
 * @param budget - The render's signal: the call's, joined with the budget.
 * @returns The outcome to record.
 */
const renderOutcomeOf = (error: unknown, budget: AbortSignal): RpcRenderOutcome => {
  if (budget.aborted) {
    return 'timeout';
  }
  const code = error !== null && typeof error === 'object' && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && renderFailureCodes.has(code as RpcRenderOutcome)
    ? (code as RpcRenderOutcome)
    : 'encode';
};

/** A model render and what became of it. */
type ModelRender = Readonly<{ render?: ExportFile; outcome: RpcRenderOutcome }>;

/**
 * Build the three geometry RPC clients over one request-scoped runtime adapter.
 * @param input - Runtime, image executor, and host error projection.
 * @returns RPC clients that never read or replace active preview state.
 * @public
 */
export const createRuntimeAgentClients = (
  input: CreateRuntimeAgentClientsInput,
): Readonly<{
  kernelClient: RpcRuntimeClient;
  graphics: RpcGraphicsClient;
  images: RpcImageClient;
}> => {
  const runtimeFor = async (): Promise<RuntimeAgentClient> =>
    typeof input.runtime === 'function' ? input.runtime() : input.runtime;

  let warming: Promise<void> | undefined;
  let warmups = 0;
  /**
   * Send one warm-up render unless one is under way. Its identity is new each time, so a host that caches images by
   * identity still reaches its runtime, which may have been released since the last render. Never throws.
   */
  const warmImageRuntime = (): void => {
    if (input.warmImageRuntime !== true || warming !== undefined) {
      return;
    }
    warmups += 1;
    const warmup = buildImageWarmup();
    const job = {
      kind: 'card',
      identity: `agent-host:image-warmup:${String(warmups)}`,
      sourceFormat: 'glb',
      sourcePath: 'image-warmup.glb',
      geometryHash: 'image-warmup',
      content: warmup.content,
      format: 'webp',
      exportOptions: warmup.exportOptions,
    } as const;
    const warm = async (): Promise<void> => {
      try {
        await input.exportImage(job);
      } catch {
        /* A warm-up that fails leaves the first render to start the runtime, as it did before. */
      }
    };
    const current = warm();
    warming = current;
    /* Cleared once it settles, even when the exporter threw before it returned. */
    const clear = async (): Promise<void> => {
      await current;
      if (warming === current) {
        warming = undefined;
      }
    };
    void clear();
  };

  /**
   * Whether a kernel of this host's runtime opens the file, read from its capability manifest: what makes a file a
   * model whose render a card shows.
   */
  const opensAsModel = (runtime: RuntimeAgentClient, name: string): boolean => {
    const extension = extensionOf(name);
    return (
      extension !== '' &&
      (runtime.capabilities?.registrations ?? []).some(
        (registration) => registration.kind === 'kernel' && registration.extensions.includes(extension),
      )
    );
  };

  /**
   * A document's display GLB: its default view's rendering with edges, what `screenshot` and the viewer draw.
   *
   * @returns The GLB and its geometry hash, or `undefined` when the default view is not a 3D model.
   */
  const displayGlb = async (
    document: ReturnType<RuntimeAgentClient['open']>,
    signal: AbortSignal,
  ): Promise<Readonly<{ content: Uint8Array<ArrayBuffer>; hash: string }> | undefined> => {
    const view = document.view(undefined, { content: { includeEdges: true } });
    try {
      const projected = await view.rendering({ signal });
      if (projected.superseded || !projected.rendering.success) {
        return undefined;
      }
      const artifact = asKnownArtifact(projected.rendering.artifact);
      return artifact?.mimeType === 'model/gltf-binary'
        ? { content: artifact.content, hash: projected.rendering.hash }
        : undefined;
    } finally {
      view.close();
    }
  };

  /** One display GLB through the image port in the card look. Never throws. */
  const renderGlb = async (
    glb: Readonly<{ content: Uint8Array<ArrayBuffer>; hash: string }>,
    sourcePath: string,
    budget: AbortSignal,
  ): Promise<ModelRender> => {
    try {
      const [render] =
        (await input.exportImage({
          kind: 'card',
          identity: `agent-host:card:${sourcePath}:${glb.hash}`,
          sourceFormat: 'glb',
          sourcePath,
          geometryHash: glb.hash,
          content: glb.content,
          format: 'webp',
          exportOptions: buildModelRenderOptions(),
          signal: budget,
        })) ?? [];
      if (budget.aborted) {
        return { outcome: 'timeout' };
      }
      return render === undefined || render.bytes.byteLength === 0
        ? { outcome: 'encode' }
        : { render, outcome: 'made' };
    } catch (error) {
      return { outcome: renderOutcomeOf(error, budget) };
    }
  };

  /**
   * Open a model as a document through its import kernel and render its display GLB. Never throws: a file no kernel
   * opens is `skipped`, one that does not import is `parse`.
   */
  const renderModelSource = async (
    source: Readonly<{ path: string }> | Readonly<{ files: Readonly<Record<string, Uint8Array<ArrayBuffer>>> }>,
    name: string,
    budget: AbortSignal,
  ): Promise<ModelRender> => {
    let document: ReturnType<RuntimeAgentClient['open']> | undefined;
    try {
      const runtime = await runtimeFor();
      budget.throwIfAborted();
      if (!opensAsModel(runtime, name)) {
        return { outcome: 'skipped' };
      }
      document = runtime.open({ source, watch: false, signal: budget });
      const glb = await displayGlb(document, budget);
      if (budget.aborted) {
        return { outcome: 'timeout' };
      }
      return glb === undefined ? { outcome: 'parse' } : await renderGlb(glb, name, budget);
    } catch {
      /* `renderGlb` never throws, so this is the open or the import failing. */
      return { outcome: budget.aborted ? 'timeout' : 'parse' };
    } finally {
      document?.close();
    }
  };

  /**
   * The render of a successful export, before its document closes. The display GLB when the export is the
   * document's default view (a format, no options); otherwise, or when the default view is not a 3D model, the
   * exported file itself through its import kernel, behind the size gate. Under the call's signal and the render
   * budget; never throws.
   */
  const renderExport = async (
    request: Readonly<{
      runtime: RuntimeAgentClient;
      document: ReturnType<RuntimeAgentClient['open']>;
      primary: ExportFile;
      defaultView: boolean;
      sourcePath: string;
      signal: AbortSignal | undefined;
    }>,
  ): Promise<ModelRender> => {
    const { runtime, document, primary, defaultView, sourcePath, signal } = request;
    if (!opensAsModel(runtime, primary.name)) {
      return { outcome: 'skipped' };
    }
    const budget = AbortSignal.any([...(signal === undefined ? [] : [signal]), AbortSignal.timeout(modelRenderBudget)]);
    if (defaultView) {
      const glb = await displayGlb(document, budget).catch(() => undefined);
      if (budget.aborted) {
        return { outcome: 'timeout' };
      }
      if (glb !== undefined) {
        return renderGlb(glb, sourcePath, budget);
      }
    }
    const gate = brepExtensions.has(extensionOf(primary.name)) ? modelRenderSizeGate.brep : modelRenderSizeGate.mesh;
    if (primary.bytes.byteLength > gate) {
      return { outcome: 'too-large' };
    }
    return renderModelSource({ files: { [primary.name]: primary.bytes } }, primary.name, budget);
  };

  const kernelClient: RpcRuntimeClient = {
    async evaluateModel({ targetFile, includeCapabilities, options, parameters }, context) {
      const rooted = assertRootedPath(targetFile);
      let document: ReturnType<RuntimeAgentClient['open']> | undefined;
      try {
        const runtime = await runtimeFor();
        context?.signal?.throwIfAborted();
        /* Every agent document is one request's snapshot, opened unwatched: a watched one is
         * superseded when the watch echo of an edit made just before the call lands mid-evaluation. */
        document = runtime.open({
          source: { path: rooted },
          ...overrides(parameters),
          watch: false,
          signal: context?.signal,
        });
        const outcome = await document.evaluation({ signal: context?.signal });
        if (outcome.superseded) {
          throw new Error('Model evaluation was superseded');
        }
        const { evaluation } = outcome;
        let issues = [...evaluation.issues];
        let { sourceRevision } = evaluation;
        let ready = evaluation.success;
        let tessellation: TessellationReport | undefined;
        let summary: ModelSummary | undefined;
        let rendered: RenderedArtifact | undefined;
        let meshIssues: KernelIssue[] | undefined;
        // The view the runtime renders when none is named: never a BRep table (D24), whatever the kernel's order.
        const defaultView = evaluation.success
          ? evaluation.views.find((offer) => isDefaultViewCandidate(offer))
          : undefined;
        // A field kernel offers its GPU field first and the field meshed as a GLB `model` after it. The summary and
        // mechanism measure that mesh, the one GeoSpec, exports and the slicer read; options go to it.
        const measuredView =
          defaultView?.mimeType === fieldMimeType && evaluation.success
            ? (evaluation.views.find((offer) => offer.mimeType === 'model/gltf-binary') ?? defaultView)
            : defaultView;
        if (evaluation.success && defaultView === undefined && options !== undefined) {
          return {
            success: false,
            errorCode: rpcClientErrorCode.validationError,
            message: 'options apply to the default view, and this model offers no view. Omit options for this file.',
          };
        }
        if (measuredView !== undefined) {
          const view =
            options === undefined && measuredView === defaultView
              ? document.view()
              : document.view(measuredView.id, options === undefined ? {} : { options });
          try {
            const projected = await view.rendering({ signal: context?.signal });
            if (projected.superseded) {
              throw new Error('Default view rendering was superseded');
            }
            // Options the default view refused are the caller's input error, refused as screenshot refuses them.
            const refused = projected.rendering.success
              ? []
              : projected.rendering.issues.filter((issue) => isOptionIssue(issue));
            if (options !== undefined && refused.length > 0) {
              return {
                success: false,
                errorCode: rpcClientErrorCode.validationError,
                message: issueMessage(refused, 'View options were refused'),
              };
            }
            sourceRevision = projected.rendering.sourceRevision ?? sourceRevision;
            if (!projected.rendering.success && measuredView !== defaultView) {
              /* The mesh is a measurement of the field, not its verdict: a host without a mesh backend still validates
               * the field. Its failure is a warning, and the field view below decides the status. */
              meshIssues = projected.rendering.issues.map((issue) => ({
                ...issue,
                severity: 'warning',
                message: `The field's mesh is unavailable, so there is no summary or measurement: ${issue.message}`,
              }));
            } else {
              issues = [...issues, ...projected.rendering.issues];
              ready = projected.rendering.success;
            }
            tessellation = projected.rendering.success ? projected.rendering.artifact.tessellation : undefined;
            rendered = projected.rendering.success ? projected.rendering.artifact : undefined;
            summary = projected.rendering.success
              ? await summarizeRenderedModel({
                  artifact: projected.rendering.artifact,
                  tessellation,
                  admissionLimits: input.admissionLimits,
                })
              : undefined;
          } finally {
            view.close();
          }
        }
        if (meshIssues !== undefined && defaultView !== undefined) {
          const fieldView = document.view();
          try {
            const projected = await fieldView.rendering({ signal: context?.signal });
            if (projected.superseded) {
              throw new Error('Default view rendering was superseded');
            }
            issues = [...issues, ...projected.rendering.issues, ...meshIssues];
            sourceRevision = projected.rendering.sourceRevision ?? sourceRevision;
            ready = projected.rendering.success;
          } finally {
            fieldView.close();
          }
        }
        const mechanism: ModelMechanism | undefined = reportModelMechanism({ artifact: rendered, issues });
        const offered = evaluation.success
          ? {
              // Default first, as the contract publishes them: the runtime's default, then the rest in kernel order.
              views: [
                ...(defaultView === undefined ? [] : [defaultView.id]),
                ...evaluation.views.filter((offer) => offer !== defaultView).map(({ id }) => id),
              ],
              instances: Object.fromEntries(
                evaluation.views
                  .filter(({ instances }) => instances !== undefined)
                  .map(({ id, instances }) => [id, [...(instances ?? [])]]),
              ),
              exports: Object.fromEntries(evaluation.exports.map(({ id, extension }) => [id, extension])),
            }
          : {};
        let capabilities = {};
        if (includeCapabilities && evaluation.success) {
          const description = await runtime.describe({ source: { path: rooted }, signal: context?.signal });
          const routes = runtime.capabilities?.routes.filter((route) => route.kernelId === description.kernelId) ?? [];
          const metadata = (options: ViewOffer['options']) => ({
            schema: Object.fromEntries(Object.entries(options?.schema ?? { type: 'object', properties: {} })),
            defaults: { ...options?.defaults },
          });
          capabilities = {
            capabilities: {
              views: Object.fromEntries(evaluation.views.map(({ id, options }) => [id, metadata(options)])),
              exports: Object.fromEntries(evaluation.exports.map(({ id, options }) => [id, metadata(options)])),
              targets: [
                ...new Set([
                  ...evaluation.exports.map(({ id }) => id),
                  ...evaluation.exports.map(({ extension }) => extension),
                  ...routes.map(({ targetFormat }) => targetFormat),
                ]),
              ],
            },
          };
        }
        context?.signal?.throwIfAborted();
        return {
          success: true,
          status: evaluateModelStatus({ rendered: ready, issues }),
          kernelIssues: issues,
          ...(sourceRevision === undefined ? {} : { sourceRevision }),
          // R18: what the build cost and reused, so an agent sees which code is expensive to edit.
          ...(evaluation.success && evaluation.build !== undefined ? { build: evaluation.build } : {}),
          ...offered,
          ...(tessellation === undefined ? {} : { tessellation }),
          ...(summary === undefined ? {} : { summary }),
          ...(mechanism === undefined ? {} : { mechanism }),
          ...capabilities,
        };
      } catch (error) {
        return input.mapRuntimeError(error, rooted);
      } finally {
        document?.close();
      }
    },
  };

  const graphics: RpcGraphicsClient = {
    async exportModel(
      { targetFile, to, options, content, parameters },
      context,
    ): Promise<RpcGraphicsExportModelResult> {
      const rooted = assertRootedPath(targetFile);
      /* The export's render comes after the build and the export: start the renderer alongside them. */
      warmImageRuntime();
      let document: ReturnType<RuntimeAgentClient['open']> | undefined;
      try {
        const runtime = await runtimeFor();
        context?.signal?.throwIfAborted();
        document = runtime.open({
          source: { path: rooted },
          ...overrides(parameters),
          watch: false,
          signal: context?.signal,
        });
        const requested = requestedExportContent(content);
        const result = await document.export(to, {
          ...(options === undefined ? {} : { options }),
          ...(requested.length === 0 ? {} : { content: Object.fromEntries(requested.map((key) => [key, true])) }),
          signal: context?.signal,
        });
        context?.signal?.throwIfAborted();
        if (result.success) {
          const validation = validateExport(result.files);
          /* A declared export ID or export options can change the geometry: the exported file is drawn then. */
          const evaluated = await document.evaluation({ signal: context?.signal }).catch(() => undefined);
          const declared =
            evaluated !== undefined &&
            !evaluated.superseded &&
            evaluated.evaluation.success &&
            evaluated.evaluation.exports.some(({ id }) => id === to);
          const { render, outcome } = await renderExport({
            runtime,
            document,
            primary: result.files[0],
            defaultView: options === undefined && !declared,
            sourcePath: rooted,
            signal: context?.signal,
          });
          context?.signal?.throwIfAborted();
          return {
            success: true,
            exportId: result.exportId,
            files: [...result.files],
            ...(validation === undefined ? {} : { validation }),
            issues: [...result.issues],
            ...(result.sourceRevision === undefined ? {} : { sourceRevision: result.sourceRevision }),
            ...(render === undefined ? {} : { render }),
            renderOutcome: outcome,
          };
        }
        const message = issueMessage(result.issues, 'Model export failed');
        const refusedContent = result.issues.some((issue) => issue.code === 'RUNTIME_CONTENT_UNSUPPORTED');
        const remedy =
          refusedContent && requested.length > 0
            ? await contentRemedy(runtime, { path: rooted, to, keys: requested, signal: context?.signal })
            : undefined;
        context?.signal?.throwIfAborted();
        return {
          success: false,
          errorCode: issueErrorCode(result.issues),
          message: remedy === undefined ? message : `${message} ${remedy}`,
        };
      } catch (error) {
        return input.mapRuntimeError(error, rooted);
      } finally {
        document?.close();
      }
    },
    async renderModelFile(file, signal) {
      let path: string;
      try {
        path = assertRootedPath(file.path);
      } catch {
        return { outcome: 'skipped' };
      }
      return renderModelSource({ path }, path, signal);
    },
    ...(input.warmImageRuntime === true ? { warmModelRender: warmImageRuntime } : {}),
    ...(input.recordRenderOutcome === undefined ? {} : { recordRenderOutcome: input.recordRenderOutcome }),
  };

  const images: RpcImageClient = {
    async captureImages(captureInput, context) {
      const targetFile = assertRootedPath(captureInput.targetFile);
      let document: ReturnType<RuntimeAgentClient['open']> | undefined;
      try {
        const runtime = await runtimeFor();
        context?.signal?.throwIfAborted();
        document = runtime.open({
          source: { path: targetFile },
          ...overrides(captureInput.parameters),
          watch: false,
          signal: context?.signal,
        });
        const evaluated = await document.evaluation({ signal: context?.signal });
        if (evaluated.superseded) {
          throw new Error('Model evaluation was superseded');
        }
        const { evaluation } = evaluated;
        if (!evaluation.success) {
          return {
            success: false,
            errorCode: issueErrorCode(evaluation.issues),
            message: issueMessage(evaluation.issues, 'Evaluation failed'),
          };
        }
        /*
         * A field kernel offers `field` and its meshed `model`. A picture draws the field (blueprint WP-12) unless the
         * request poses components, which only the mesh has; the image service refuses a field it estimates too costly
         * to march, and the picture then comes from the mesh. Any other model: the first view a picture can be made of.
         */
        const meshView = (
          evaluation.views.find((offer) => capturedMimeTypes.has(offer.mimeType)) ?? evaluation.views[0]
        )?.id;
        const fieldView =
          captureInput.pose === undefined
            ? evaluation.views.find((offer) => offer.mimeType === fieldMimeType)?.id
            : undefined;
        const selectedView = captureInput.view ?? fieldView ?? meshView;
        if (selectedView === undefined) {
          return {
            success: false,
            errorCode: rpcClientErrorCode.unknown,
            message: 'This model offers no view to capture',
          };
        }
        const activeDocument = document;
        const captureFrom = async (
          viewId: string,
          meshFallback: string | undefined,
        ): Promise<Awaited<ReturnType<RpcImageClient['captureImages']>>> => {
          const view = activeDocument.view(viewId, {
            ...(captureInput.instance === undefined ? {} : { instance: captureInput.instance }),
            ...(captureInput.options === undefined ? {} : { options: captureInput.options }),
            ...edgeContent(captureInput.includeEdges),
          });
          try {
            const projected = await view.rendering({ signal: context?.signal });
            if (projected.superseded) {
              throw new Error('View rendering was superseded');
            }
            const { rendering } = projected;
            if (!rendering.success) {
              return {
                success: false,
                errorCode: issueErrorCode(rendering.issues),
                message: issueMessage(rendering.issues, 'Render failed'),
              };
            }
            context?.signal?.throwIfAborted();
            const artifact = asKnownArtifact(rendering.artifact);
            // A picture is drawn from a mesh, a drawing or a field; another GPU-presented kind (a BRep table) has none.
            if (artifact === undefined || (isGpuPresentedArtifact(artifact) && artifact.mimeType !== fieldMimeType)) {
              return {
                success: false,
                errorCode: rpcClientErrorCode.unknown,
                message: `Cannot capture ${rendering.artifact.mimeType}`,
              };
            }
            const provenance =
              rendering.sourceRevision === undefined ? {} : { sourceRevision: rendering.sourceRevision };
            const echo = {
              view: rendering.view,
              ...(rendering.instance === undefined ? {} : { instance: rendering.instance }),
            };
            if (artifact.mimeType === fieldMimeType) {
              if (captureInput.pose !== undefined) {
                return {
                  success: false,
                  errorCode: rpcClientErrorCode.validationError,
                  message: `pose moves components of a mesh; view ${rendering.view} is a GPU field. Omit view to capture the model's mesh, or omit pose.`,
                };
              }
              const saved = savedCapture(captureInput.workbenchView);
              if (saved?.status === 'refused') {
                return { success: false, errorCode: rpcClientErrorCode.validationError, message: saved.message };
              }
              /* A field has no edges to draw. */
              const recipe = {
                angles: captureInput.angles,
                includeEdges: false,
                ...(captureInput.section === undefined ? {} : { section: captureInput.section }),
                ...(saved === undefined ? {} : { workbench: saved.workbench }),
              };
              const exportOptions = buildCaptureExportOptions({ ...recipe, size: captureSize });
              const sectionIdentity =
                captureInput.section === undefined
                  ? ''
                  : `:section:${captureInput.section.plane}:${captureInput.section.offset}:${resolveCaptureSectionKeep(captureInput.section)}`;
              const singleAngle: ScreenshotAngle | undefined = saved === undefined ? 'isometric' : saved.angle;
              const batch = exportOptions.mode === 'batch' ? captureInput.angles : undefined;
              const count = batch?.length ?? 1;
              const names = batch === undefined ? ['render.webp'] : batch.map((id) => `render-${id}.webp`);
              let files: readonly ExportFile[];
              try {
                files = requireImageFiles(
                  await withSectionGuidance(captureInput.section, async () =>
                    input.exportImage({
                      kind: 'capture',
                      identity: `agent-host:${targetFile}:${rendering.hash}:${captureInput.angles.join(',')}:${rendering.view}:${rendering.instance ?? ''}${sectionIdentity}${saved?.identity ?? ''}`,
                      sourceFormat: 'field',
                      sourcePath: targetFile,
                      geometryHash: rendering.hash,
                      content: artifact.content,
                      format: 'webp',
                      signal: context?.signal,
                      exportOptions: { ...exportOptions, route: meshFallback === undefined ? 'field' : 'auto' },
                    }),
                  ),
                  { count, mimeType: 'image/webp', names },
                );
              } catch (error) {
                if (meshFallback !== undefined && isFieldCostRefusal(error)) {
                  return await captureFrom(meshFallback, undefined);
                }
                throw error;
              }
              context?.signal?.throwIfAborted();
              const dataUrls = captureFilesToDataUrls(files);
              return {
                success: true,
                images:
                  batch === undefined
                    ? [{ ...echo, ...(singleAngle === undefined ? {} : { angle: singleAngle }), dataUrl: dataUrls[0]! }]
                    : batch.map((id, index) => ({ ...echo, angle: id, dataUrl: dataUrls[index]! })),
                ...provenance,
                ...captureMessage(captureInput.section, undefined, saved?.sentences),
              };
            }
            if (artifact.mimeType === 'image/svg+xml' && captureInput.section !== undefined) {
              return {
                success: false,
                errorCode: rpcClientErrorCode.validationError,
                message: `section applies to 3D views only; view ${rendering.view} is a 2D drawing. Omit section for this view.`,
              };
            }
            if (artifact.mimeType === 'image/svg+xml' && captureInput.pose !== undefined) {
              return {
                success: false,
                errorCode: rpcClientErrorCode.validationError,
                message: `pose applies to 3D views only; view ${rendering.view} is a 2D drawing. Omit pose for this view.`,
              };
            }
            if (artifact.mimeType === 'image/svg+xml') {
              const files = requireImageFiles(
                await input.exportImage({
                  kind: 'capture',
                  identity: `agent-host:${targetFile}:${rendering.hash}:${rendering.view}:${rendering.instance ?? ''}`,
                  sourceFormat: 'svg',
                  sourcePath: targetFile,
                  content: artifact.content,
                  format: 'png',
                  signal: context?.signal,
                  exportOptions: {
                    width: captureSize,
                    height: captureSize,
                    margin: 0.1,
                    background: '#242424',
                    axes: false,
                    scaleBar: artifact.units !== undefined,
                    ...(artifact.units === undefined ? {} : { lengthSymbol: artifact.units.length }),
                  },
                }),
                { count: 1, mimeType: 'image/png' },
              );
              context?.signal?.throwIfAborted();
              /* A 2D drawing has one canonical view, so each note tells the agent why the 3D-only parts of its request did not apply. */
              const notes = [
                ...(isDefaultCaptureAngles(captureInput.angles) ? [] : [planarMultiAngleNotice(rendering.view)]),
                ...(captureInput.workbenchView === undefined
                  ? []
                  : [
                      `Workbench view ${captureInput.workbenchView.id} selects the 2D view ${rendering.view}; its camera, cuts and display apply to 3D views only.`,
                    ]),
              ];
              return {
                success: true,
                images: [{ ...echo, dataUrl: captureFilesToDataUrls(files)[0]! }],
                ...provenance,
                ...(notes.length === 0 ? {} : { message: notes.join(' ') }),
              };
            }
            assertGlb(artifact.content);
            const posed =
              captureInput.pose === undefined ? undefined : poseModelGlb(artifact.content, captureInput.pose);
            if (posed?.status === 'refused') {
              return { success: false, errorCode: rpcClientErrorCode.validationError, message: posed.message };
            }
            const saved = savedCapture(captureInput.workbenchView);
            if (saved?.status === 'refused') {
              return { success: false, errorCode: rpcClientErrorCode.validationError, message: saved.message };
            }
            const recipe = {
              angles: captureInput.angles,
              ...(captureInput.includeEdges === undefined ? {} : { includeEdges: captureInput.includeEdges }),
              ...(captureInput.section === undefined ? {} : { section: captureInput.section }),
              ...(saved === undefined ? {} : { workbench: saved.workbench }),
            };
            const exportOptions = buildCaptureExportOptions({ ...recipe, size: captureSize });
            // The image service keys captures by identity, so a cut is part of it.
            const sectionIdentity =
              captureInput.section === undefined
                ? ''
                : `:section:${captureInput.section.plane}:${captureInput.section.offset}:${resolveCaptureSectionKeep(captureInput.section)}`;
            /* A pose changes the drawn geometry, so it is part of both keys. */
            const poseKey = captureInput.pose === undefined ? '' : `:pose:${JSON.stringify(captureInput.pose)}`;
            /* A single capture names its canonical angle: the isometric default, or the preset a saved view frames. */
            const singleAngle: ScreenshotAngle | undefined = saved === undefined ? 'isometric' : saved.angle;
            /* Any angle list but the isometric default is one batch, in the order asked; a saved view is one image. */
            const batch = exportOptions.mode === 'batch' ? captureInput.angles : undefined;
            const count = batch?.length ?? 1;
            const names = batch === undefined ? ['render.webp'] : batch.map((id) => `render-${id}.webp`);
            const files = requireImageFiles(
              await withSectionGuidance(captureInput.section, async () =>
                input.exportImage({
                  kind: 'capture',
                  identity: `agent-host:${targetFile}:${rendering.hash}:${captureInput.angles.join(',')}:${rendering.view}:${rendering.instance ?? ''}${sectionIdentity}${saved?.identity ?? ''}${poseKey}`,
                  sourceFormat: 'glb',
                  sourcePath: targetFile,
                  geometryHash: `${rendering.hash}${poseKey}`,
                  content: posed?.content ?? artifact.content,
                  format: 'webp',
                  signal: context?.signal,
                  exportOptions,
                }),
              ),
              { count, mimeType: 'image/webp', names },
            );
            context?.signal?.throwIfAborted();
            const dataUrls = captureFilesToDataUrls(files);
            /* WP6: the same views in the card look, a second job on the same GLB; best effort under its budget. */
            const cardBudget = AbortSignal.any([
              ...(context?.signal === undefined ? [] : [context.signal]),
              AbortSignal.timeout(cardPictureBudget),
            ]);
            const cardFiles = await input
              .exportImage({
                kind: 'card',
                identity: `agent-host:card:${targetFile}:${rendering.hash}:${captureInput.angles.join(',')}:${rendering.view}:${rendering.instance ?? ''}${sectionIdentity}${saved?.identity ?? ''}${poseKey}`,
                sourceFormat: 'glb',
                sourcePath: targetFile,
                geometryHash: `${rendering.hash}${poseKey}`,
                content: posed?.content ?? artifact.content,
                format: 'webp',
                signal: cardBudget,
                exportOptions: buildCardPictureExportOptions(recipe),
              })
              .then((made) =>
                made?.length === count && !cardBudget.aborted ? captureFilesToDataUrls(made) : undefined,
              )
              .catch(() => undefined);
            context?.signal?.throwIfAborted();
            const card = (index: number) =>
              cardFiles?.[index] === undefined ? {} : { cardPicture: { dataUrl: cardFiles[index] } };
            return {
              success: true,
              images:
                batch === undefined
                  ? [
                      {
                        ...echo,
                        ...(singleAngle === undefined ? {} : { angle: singleAngle }),
                        dataUrl: dataUrls[0]!,
                        ...card(0),
                      },
                    ]
                  : batch.map((id, index) => ({ ...echo, angle: id, dataUrl: dataUrls[index]!, ...card(index) })),
              ...provenance,
              ...captureMessage(captureInput.section, posed, saved?.sentences),
            };
          } finally {
            view.close();
          }
        };
        return await captureFrom(
          selectedView,
          selectedView === fieldView && meshView !== fieldView ? meshView : undefined,
        );
      } catch (error) {
        return input.mapRuntimeError(error, targetFile);
      } finally {
        document?.close();
      }
    },
  };

  return { kernelClient, graphics, images };
};
