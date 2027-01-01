import { interactiveViewContent } from '#lib/interactive-view-content.js';
import { markGeometryReceipt } from '@taucad/viewer/lib/renderer-telemetry';
import { observeKillWork, recordGeometryReceived } from '#lib/kill-work-context.js';
import { recordKillWork } from '#lib/memory-kill-signal.js';
import { createAsyncLogic, createCallbackLogic, setup, types, waitFor } from 'xstate';
import type { ActorRefFrom, AnyActorRef, EnqueueObject, EventObject, SnapshotFrom, SystemRegistry } from 'xstate';
import type { CodeIssue, LogLevel, LogOrigin } from '@taucad/types';
import type {
  Description,
  Evaluation,
  KernelIssue,
  Rendering,
  RuntimeDocument,
  TelemetryBatch,
  TelemetrySpanRecord,
  ViewSubscription,
} from '@taucad/runtime';
import type { ParameterManifest } from '@taucad/parameters';
import { planFieldPreview } from '@taucad/field-core';
import type { FieldPreviewPlan } from '@taucad/field-core';
import { asKnownArtifact, isGpuPresentedArtifact, isKernelIssueCode, readFieldProgram } from '@taucad/runtime/types';
import { safeDispose } from '@taucad/utils/dispose';
import type { LengthSymbol } from '@taucad/viewer/constants/length-units';
import { defaultOperationTimeout } from '@taucad/ui-core/constants/editor.constants';
import { actorIdOf, eventSchemas, fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import { getComputeReuseMode } from '@taucad/ui-core/lib/compute-reuse-preference';
import type { logMachine } from '#machines/logs.machine.js';
import type { fileManagerMachine } from '#machines/file-manager.machine.js';
import type { FileContentService } from '@taucad/fs-client/file-content-service';
import type {
  AppCapabilitiesManifest,
  AppRuntimeClient,
  LazyKernelOptionsFactory,
} from '#types/runtime-client.alias.js';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import type { WorkerCodeLoadError } from '@taucad/ui-core/lib/worker-factory';
import { sha256BytesSync } from '@taucad/utils/hash';
import type { TableCheck } from '@taucad/brep-lift-core/check';
import { workerReplacement, workerReplacementBound } from '#lib/worker-realm-recovery.js';
import { isSampleHeld } from '#utils/sample-wait.js';
import { defaultWorkbenchView } from '#lib/workbench-view.js';
import { subscribeFieldViewSupport } from '#lib/field-view-support.js';
import type { WorkbenchViewId } from '@taucad/workbench';
import {
  answerComparison,
  answerTable,
  awaitedByLane,
  awaitedByStep,
  currentLevels,
  emptyParameterLane,
  isBetweenAnswers,
  isDrawExpected,
  isProgramOfBuild,
  leaveTable,
  noteSample,
  planTableStep,
  setTablePane,
  showTable,
  panesOfPreview,
  tableRequestKey,
  tableWithoutProgram,
  withoutTables,
} from '#machines/parameter-lane.js';
import type {
  AskedTable,
  Build,
  BuildFacts,
  LaneWait,
  ParameterLane,
  ParameterLaneStep,
  ParameterLevels,
  ShownTable,
  TableAnswer,
  TableComparison,
  TablePreview,
  TableRequest,
  TableSample,
} from '#machines/parameter-lane.js';
export type LatestRenderingOutcome = 'success' | 'failure' | undefined;

type CadTag = 'cad-loading' | 'cad-runtime-error';

/**
 * The action of `specs/parameter-lane/ParameterLane.tla` a transition of the parameter lane refines (MC-R27). The rest
 * of the machine is not modelled, and its transitions name none.
 */
type ParameterLaneAction =
  | 'Scrub'
  | 'EstimateAhead'
  | 'Commit'
  | 'Restored'
  | 'Refuse'
  | 'Answered'
  | 'ProgramAnswers'
  | 'PaneShows'
  | 'PaneLeaves'
  | 'Compared';

/**
 * `{ to, meta }` (MC-R27), typed as its transition function.
 * ponytail: alpha.59's `setup` types omit the `{ to, meta }` form the runtime takes; drop the cast when xstate types it.
 */
const refines = <F>(tla: ParameterLaneAction, to: F): F =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- see above.
  ({ meta: { tla }, to }) as unknown as F;

export type CadContext = {
  entryPath: string | undefined;
  screenshot: string | undefined;
  /** What the next render carries beyond the entry, cleared by any other render trigger. */
  parameterRender: ParameterRender | undefined;
  units: { length: LengthSymbol };
  /** Outcome of the latest default-view projection. */
  latestRenderingOutcome: LatestRenderingOutcome;
  /** Last successful default projection retained across later failures. */
  rendering: Rendering | undefined;
  /**
   * A drag sample drawn with no kernel run: a committed field's uniform slots (parameter-record policy rule 6), or the
   * words a BRep table's program computes. Never persisted; the next rendering, or for a table the next table on
   * screen, ends it, as a restore does.
   */
  preview: FieldPreview | TablePreview | undefined;
  /** The program lane of the unit's table views; empty unless a pane reports its tables. */
  parameterLane: ParameterLane;
  /** The evaluation a commit or another edit has superseded, until its successor arrives. */
  supersededEvaluationId: Evaluation['id'] | undefined;
  /** Latest projection verdict, including failures, for operation correlation. */
  lastProjection: Rendering | undefined;
  /** Latest document evaluation, including offered views and exports. */
  evaluation: Evaluation | undefined;
  kernelIssues: Map<string, KernelIssue[]>;
  /**
   * The GPU's issues for the field module on screen, published under the `gpu` diagnostics owner beside the kernel's
   * (blueprint section 4.5). The viewer reports them on each compile; another kind of rendering clears them.
   */
  gpuIssues: readonly KernelIssue[];
  codeIssues: CodeIssue[];
  shouldInitializeKernelOnStart: boolean;
  parentRef?: AnyActorRef;
  logActorRef?: ActorRefFrom<typeof logMachine>;
  fileManagerRef?: ActorRefFrom<typeof fileManagerMachine>;
  kernelOptionsFactory: LazyKernelOptionsFactory;
  fileSystemRoot: string;
  parameterManifest?: ParameterManifest;
  renderPhase: string | undefined;
  telemetryEntries: TelemetrySpanRecord[];
  operationTimeout: number;
  /** The kernel's evaluate options this unit asks for, such as a mesh adaptivity; `{}` takes the kernel's defaults. */
  evaluateOptions: Record<string, unknown>;
  kernelClient?: AppRuntimeClient;
  /** Allocated ownership, not connected readiness. */
  connectingClient?: AppRuntimeClient;
  runtimeCloseError?: Error;
  document?: RuntimeDocument;
  defaultView?: ViewSubscription;
  /**
   * Whether each viewer presenting this unit shows lines, by viewer id. The default view asks for
   * GLB edges while any of them does, or while none has said (captures and previews).
   */
  edgeViewers: Readonly<Record<string, boolean>>;
  /** The evaluation whose BRep table each pane on such a view has on screen, by viewer id. */
  shownTables: Readonly<Record<string, Evaluation['id']>>;
  capabilities?: AppCapabilitiesManifest;
  activeKernelId?: string;
  eventCleanups: Array<() => void>;
  documentCleanups: Array<() => void>;
  /** A park requested during connection or rendering runs after the unit settles. */
  parkWhenIdle: boolean;
  /** Kernel heap above which an idle unit recycles its runtime (device-scaled); `undefined` never recycles. */
  recycleHeapBytes: number | undefined;
  /** Kernel heap reported by this runtime's first and latest renderings; cleared with the runtime. */
  heapWatch: Readonly<{ baseline: number; latest: number }> | undefined;
  /** Invalidates an asynchronous document opening superseded by newer actor intent. */
  openAttempt: number;
  /** Runtime workers replaced since the last connect because their code failed to load (FP10); a local bound. */
  workerReplacements: number;
  /** Milliseconds before the next runtime worker starts, from the page's backoff (`workerReplacement`). */
  workerReplacementDelay: number;
};

type KernelConnectedEvent = {
  type: 'kernelConnected';
  client: AppRuntimeClient;
  cleanups: Array<() => void>;
};

type FileSystemBindingChangedEvent = {
  type: 'filesystemBindingChanged';
};

type CadEvent =
  | {
      type: 'initializeModel';
      entryPath: string;
      parameters?: Record<string, unknown>;
      /** Bytes the first render stages for a kernel that cannot see the files (a desktop ephemeral utility). */
      stage?: Record<string, Uint8Array<ArrayBuffer>>;
    }
  | { type: 'setEntryPath'; entryPath: string }
  | { type: 'commitParameters'; stage: Record<string, Uint8Array<ArrayBuffer>> }
  | { type: 'setPreviewParameters'; parameters: Record<string, unknown> }
  | ({ type: 'scrubParameters' } & TableSample)
  /** Where the pointer is while the kernel answers an earlier sample; without a sample, the drag has none any more. */
  | { type: 'estimateParameters'; sample: TableSample | undefined }
  /** The pane could not draw this preview step, so the kernel answers it. */
  | { type: 'previewRefused'; preview: TablePreview }
  /** A BRep table came on screen in a pane. It leaves when `setViewerEdges` reports the pane without one. */
  | { type: 'tableShown'; viewer: string; shown: ShownTable }
  /** A pane's table view has nothing to put on screen for its build: the view failed, or the viewer refused the table. */
  | { type: 'tableUnavailable'; viewer: string }
  /** A table that came on screen was compared with the program before it, or could not be. */
  | { type: 'tableCompared'; comparison: TableComparison; check: TableCheck | undefined }
  /** The program asked for beside a table on screen, or that there is none. */
  | ({ type: 'tableProgramAnswered' } & TableAnswer)
  | { type: 'restoreParameters' }
  | { type: 'gpuIssuesReported'; issues: readonly KernelIssue[] }
  | { type: 'setCodeIssues'; errors: CadContext['codeIssues'] }
  | { type: 'defaultRendered'; rendering: Rendering }
  | { type: 'documentEvaluated'; evaluation: Evaluation }
  | {
      type: 'defaultViewChanged';
      document: RuntimeDocument;
      view: ViewSubscription | undefined;
    }
  | { type: 'documentDescribed'; description: Description }
  | {
      type: 'documentOpened';
      document: RuntimeDocument;
      defaultView: ViewSubscription | undefined;
      cleanups: Array<() => void>;
      requestId: number;
    }
  | {
      type: 'documentStatusChanged';
      status: 'evaluating' | 'ready' | 'error' | 'closed';
    }
  | {
      type: 'defaultViewStatusChanged';
      status: 'rendering' | 'ready' | 'error' | 'closed';
    }
  | { type: 'parametersParsed'; manifest: ParameterManifest }
  | { type: 'kernelIssue'; errors: KernelIssue[] }
  | { type: 'kernelProgress'; phase: string }
  | { type: 'kernelTelemetry'; batch: TelemetryBatch }
  | {
      type: 'kernelLog';
      level: LogLevel;
      message: string;
      origin?: LogOrigin;
      data?: unknown;
    }
  | { type: 'stateChanged'; state: 'idle' | 'busy' | 'error'; detail?: string }
  | { type: 'setOperationTimeout'; operationTimeout: number }
  /** Replaces the evaluate options and re-evaluates the open document with them. */
  | { type: 'setEvaluateOptions'; evaluateOptions: Record<string, unknown> }
  /** A viewer shows or hides lines; `undefined` when it stops presenting this unit. */
  /** `isTable`: the pane shows a BRep table and reports what it has on screen. */
  /** `shownTable`: the evaluation whose table is on the pane's screen. The next sample of a drag waits for it. */
  | {
      type: 'setViewerEdges';
      viewerId: WorkbenchViewId;
      shown: boolean | undefined;
      isTable?: boolean;
      shownTable?: Evaluation['id'];
    }
  | { type: 'capabilitiesUpdated'; capabilities: AppCapabilitiesManifest }
  | { type: 'activeKernelChanged'; kernelId: string | undefined }
  | { type: 'parkRuntime' }
  | { type: 'resumeRuntime' }
  | { type: 'closeRuntime' }
  | {
      type: 'kernelAllocated';
      client: AppRuntimeClient;
      cleanups: Array<() => void>;
    }
  /** The client's runtime worker could not load its code (its script, or an import inside it): FP10. */
  | {
      type: 'kernelWorkerCodeLoadFailed';
      client: AppRuntimeClient;
      failure: WorkerCodeLoadError;
    }
  | KernelConnectedEvent
  | FileSystemBindingChangedEvent;

type CadEmitted = { type: 'defaultRendered'; rendering: Rendering };

const consoleLogData = (data: unknown): string => {
  if (data === undefined) {
    return '';
  }
  try {
    return ` ${JSON.stringify(data)}`;
  } catch {
    return ' [data is not serialisable]';
  }
};

type CadInput = {
  shouldInitializeKernelOnStart: boolean;
  parentRef?: AnyActorRef;
  logRef?: ActorRefFrom<typeof logMachine>;
  fileManagerRef?: ActorRefFrom<typeof fileManagerMachine>;
  kernelOptionsFactory: LazyKernelOptionsFactory;
  fileSystemRoot: string;
  /** Milliseconds. Create-only seed from the entry's durable record; the actor owns it afterwards. */
  operationTimeout?: number;
  /** Kernel heap in bytes above which the unit recycles its runtime once idle (`runtimeRecycleHeapBytes`). */
  recycleHeapBytes?: number;
};

/**
 * Whether the default view asks for GLB edges: while any viewer shows lines, or while no viewer has
 * said, so captures and previews without a viewer keep them.
 */
export const cadEdgesWanted = (edgeViewers: Readonly<Record<string, boolean>>): boolean => {
  const shown = Object.values(edgeViewers);
  return shown.length === 0 || shown.includes(true);
};

/** Ask an open default view for edges or none; the view's own events report the outcome. */
const requestDefaultViewEdges = async (view: ViewSubscription, includeEdges: boolean): Promise<void> => {
  try {
    await view.update({ content: { includeEdges } });
  } catch {
    // The view closed before the update; its replacement opens with the current answer.
  }
};

/** Release the runtime resources held by one CAD unit. */
export const disposeCadRuntime = (
  context: Pick<
    CadContext,
    'eventCleanups' | 'documentCleanups' | 'document' | 'defaultView' | 'kernelClient' | 'connectingClient'
  >,
): void => {
  for (const cleanup of context.documentCleanups) {
    safeDispose(cleanup);
  }
  safeDispose(() => context.defaultView?.close());
  safeDispose(() => context.document?.close());
  for (const cleanup of context.eventCleanups) {
    safeDispose(cleanup);
  }
  safeDispose(() => context.kernelClient?.terminate());
  if (context.connectingClient !== context.kernelClient) {
    safeDispose(() => context.connectingClient?.terminate());
  }
};

/** Await this unit's owned shutdown before its project drops the actor tree. */
export const closeCadRuntime = async (actor: ActorRefFrom<typeof cadMachine>, signal?: AbortSignal): Promise<void> => {
  actor.send({ type: 'closeRuntime' });
  const snapshot = await waitFor(
    actor,
    (state) => state.matches('runtimeClosed') || state.matches('runtimeCloseFailed'),
    { signal },
  );
  if (snapshot.matches('runtimeCloseFailed')) {
    const error: unknown = snapshot.context.runtimeCloseError;
    if (error instanceof Error) {
      throw error;
    }
    throw new Error('CAD runtime shutdown failed');
  }
};

type ConnectKernelInput = {
  kernelOptionsFactory: LazyKernelOptionsFactory;
  fileManagerRef?: ActorRefFrom<typeof fileManagerMachine>;
  machineRef: AnyActorRef;
  fileSystemRoot: string;
};

type RenderModelInput = {
  client: AppRuntimeClient | undefined;
  /** Whether a newly opened default view should ask for GLB edges. */
  edgesWanted: () => boolean;
  document: RuntimeDocument | undefined;
  machineRef: AnyActorRef;
  requestId: number;
  entryPath: string | undefined;
  parameterRender: ParameterRender | undefined;
  evaluateOptions: Record<string, unknown>;
};

/**
 * What one render carries beyond the entry: initial preview values and staged files, committed
 * sidecar bytes, or a drag sample.
 */
type ParameterRender =
  | Readonly<{ kind: 'commit'; stage: Record<string, Uint8Array<ArrayBuffer>> }>
  | Readonly<{ kind: 'preview'; parameters: Record<string, unknown> }>
  | (Readonly<{ kind: 'scrub' }> & Pick<TableSample, 'parameters' | 'record'>)
  | Readonly<{
      kind: 'initial';
      parameters?: Record<string, unknown>;
      stage?: Record<string, Uint8Array<ArrayBuffer>>;
    }>;

/**
 * A uniform preview of a committed field: the hash of the rendering it applies to, and every slot's value.
 *
 * @public
 */
export type FieldPreview = Readonly<{
  hash: string;
  values: Extract<FieldPreviewPlan, { lane: 'uniforms' }>['values'];
}>;

/** The JSON pointer of each leaf of a drag sample; an array is one leaf, a vector slot's value. */
const samplePointers = (value: unknown, prefix = ''): Array<readonly [string, unknown]> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.entries(value).flatMap(([key, entry]) =>
        samplePointers(entry, `${prefix}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`),
      )
    : [[prefix, value]];

/**
 * The uniform preview of a drag sample, when the committed rendering is a field whose slots hold every changed value
 * as written; otherwise `undefined`, and the sample takes the transient lane.
 */
const planFieldScrub = (
  rendering: Rendering | undefined,
  parameters: Record<string, unknown>,
): FieldPreview | undefined => {
  if (rendering?.success !== true || rendering.transient) {
    return undefined;
  }
  const known = asKnownArtifact(rendering.artifact);
  if (known?.mimeType !== 'model/vnd.tau.field+json') {
    return undefined;
  }
  const changes = Object.fromEntries(samplePointers(parameters));
  if (Object.keys(changes).length === 0) {
    return undefined;
  }
  const plan = planFieldPreview(readFieldProgram(known), changes);
  return plan.lane === 'uniforms' ? { hash: rendering.hash, values: plan.values } : undefined;
};

/** The evaluation of the unit's current values; `undefined` while an edit is on its way. */
const currentEvaluationId = ({ evaluation, supersededEvaluationId }: CadContext): Evaluation['id'] | undefined =>
  evaluation?.id === supersededEvaluationId ? undefined : evaluation?.id;

/** That evaluation and the document it is of. */
const currentBuild = (context: CadContext): Build | undefined => {
  const { document } = context;
  const evaluationId = currentEvaluationId(context);
  return document === undefined || evaluationId === undefined ? undefined : { documentId: document.id, evaluationId };
};

/**
 * Whether the kernel answers the drag in hand. One that went to it for want of a program goes on with the program of its
 * own last build: that build's table is then the one on screen, and no later answer is on its way over a preview. One
 * that the program could not follow, or that a pane refused, stays with the kernel to its end.
 */
const isKernelDrag = (context: CadContext): boolean =>
  context.parameterRender?.kind === 'scrub' &&
  (context.parameterLane.step?.lane === 'kernel' ||
    context.evaluation?.transient !== true ||
    !isProgramOfBuild(context.parameterLane, currentBuild(context)));

/** What the lane has to know of the unit to say what a sample waits for. */
const waitFacts = (context: CadContext) => ({
  viewers: Object.keys(context.edgeViewers),
  defaults: context.parameterManifest?.defaults ?? {},
  build: currentBuild(context),
});

/** Nothing is awaited once the drag is the kernel's to its end, or before the kernel has answered the sample it was sent. */
const isWaitOver = (context: CadContext): boolean =>
  context.parameterRender?.kind === 'scrub' &&
  (context.parameterLane.step?.lane === 'kernel' || context.evaluation?.transient !== true);

/** What a sample that no program draws now waits for. */
const awaitedByScrub = (context: CadContext, sample: TableSample): LaneWait | undefined =>
  isWaitOver(context) ? undefined : awaitedByStep(context.parameterLane, sample, waitFacts(context));

/** The preview of a sample no kernel need answer, or why the kernel answers it. */
const planScrub = (
  context: CadContext,
  sample: TableSample,
): Readonly<{ preview: FieldPreview | TablePreview }> | Readonly<{ step: ParameterLaneStep | undefined }> => {
  const field = planFieldScrub(context.rendering, sample.parameters);
  if (field !== undefined) {
    return { preview: field };
  }
  if (isKernelDrag(context)) {
    return { step: context.parameterLane.step };
  }
  return (
    planTableStep(context.parameterLane, sample, {
      viewers: Object.keys(context.edgeViewers),
      defaults: context.parameterManifest?.defaults ?? {},
    }) ?? { step: undefined }
  );
};

/** Whether a preview is a table's program step, not a field's uniforms. */
const isTablePreview = (preview: CadContext['preview']): preview is TablePreview =>
  preview !== undefined && 'plan' in preview;

/** Whether a preview is an estimate between two of the kernel's answers, whose words no program computed. */
const isEstimate = (
  preview: CadContext['preview'],
): preview is TablePreview & Required<Pick<TablePreview, 'outputs'>> =>
  isTablePreview(preview) && preview.outputs !== undefined;

/**
 * The picture of a sample of the kernel's own drag until the kernel has answered it, where the answers so far make one.
 * Nothing here asks the kernel for anything. An estimate that no longer holds gives way to the last answer.
 */
const estimatePatch = (context: CadContext, sample: TableSample): CadPatch => {
  const { parameterLane: lane, preview, parameterRender } = context;
  if (lane.anchors.builds.length === 0) {
    return {};
  }
  const parameterLane = { ...lane, anchors: { ...lane.anchors, wanted: sample } };
  const viewers = Object.keys(context.edgeViewers);
  // A step of a program stays until its own end, and an estimate while the next answer is on its way to a pane.
  if (isTablePreview(preview) && (!isEstimate(preview) || isBetweenAnswers(lane, viewers))) {
    return { parameterLane };
  }
  const planned = lane.engine?.planEstimate(lane, sample, {
    viewers,
    defaults: context.parameterManifest?.defaults ?? {},
  });
  if (planned === undefined) {
    return { parameterLane, ...(isEstimate(preview) ? { preview: undefined } : {}) };
  }
  return {
    parameterLane,
    preview: parameterRender?.kind === 'scrub' ? planned : { ...planned, isReleased: true },
  };
};

/** The lane once there is no value left that the picture should show ahead of the kernel. */
const withoutWanted = (lane: ParameterLane): ParameterLane =>
  lane.anchors.wanted === undefined ? lane : { ...lane, anchors: { ...lane.anchors, wanted: undefined } };

/** What a change of the panes' tables leaves of the preview: it ends in each pane alone, and with the last of them. */
const tablesPatch = ({ preview }: CadContext, parameterLane: ParameterLane): CadPatch => ({
  parameterLane,
  ...(isTablePreview(preview) && panesOfPreview(parameterLane, preview).length === 0 ? { preview: undefined } : {}),
});

/**
 * The preview of a cancelled drag that a program had taken over from the kernel: the committed values, until their own
 * table is on screen. With none the pane would go back to the table under the preview, which is a sample of the drag.
 */
const cancelledPreview = (context: CadContext): TablePreview | undefined => {
  const { parameterRender, preview } = context;
  if (
    !isTablePreview(preview) ||
    isEstimate(preview) ||
    parameterRender?.kind !== 'scrub' ||
    parameterRender.record === undefined
  ) {
    return undefined;
  }
  const planned = planTableStep(
    context.parameterLane,
    // The kernel's answer is on its way, so a pane that refuses the step asks for no other.
    { parameters: {}, record: parameterRender.record, isKernelFree: true },
    { viewers: Object.keys(context.edgeViewers), defaults: context.parameterManifest?.defaults ?? {} },
  );
  return planned !== undefined && 'preview' in planned ? { ...planned.preview, isReleased: true } : undefined;
};

/** What the lane has to know of the unit's build to take in a table. */
const buildFacts = (context: CadContext): BuildFacts => ({
  evaluationId: currentEvaluationId(context),
  defaults: context.parameterManifest?.defaults ?? {},
  evaluateOptions: context.evaluateOptions,
  dragged: context.parameterRender?.kind === 'scrub' ? context.parameterRender.parameters : undefined,
});

const fallbackCadFailureIssues: readonly KernelIssue[] = Object.freeze([
  Object.freeze({
    message: 'The selected CAD render failed',
    code: 'RUNTIME',
    type: 'runtime',
    severity: 'error',
  }),
]);

const selectIssuesByPrecedence = (
  context: CadContext,
  keys: ReadonlyArray<string | undefined>,
): readonly KernelIssue[] => {
  for (const key of keys) {
    if (!key) {
      continue;
    }
    const issues = context.kernelIssues.get(key);
    if (issues && issues.length > 0) {
      return issues;
    }
  }
  return fallbackCadFailureIssues;
};

const connectKernelActor = fromSafeAsync<KernelConnectedEvent, ConnectKernelInput>(async ({ input, signal }) => {
  const { kernelOptionsFactory: lazyKernelOptionsFactory, fileManagerRef, machineRef, fileSystemRoot } = input;

  if (!fileManagerRef) {
    throw new Error('File manager not initialized');
  }

  // None of the kernel module graph depends on the filesystem, so load it while we wait for it.
  const modules = Promise.all([
    loadCode(async () => import('@taucad/runtime/client')),
    loadCode(async () => import('@taucad/runtime/filesystem')),
    lazyKernelOptionsFactory(),
    loadCode(async () => import('#telemetry/runtime-telemetry.js')),
  ]);
  // oxlint-disable-next-line promise/prefer-await-to-then -- an abort can skip the await below, and an unhandled rejection would take the page with it
  modules.catch(() => undefined);

  const snapshot = await waitFor(fileManagerRef, (state) => state.matches('ready'), { signal });

  if (!snapshot.context.openFileSystemBridge) {
    throw new Error('File manager filesystem bridge is not available');
  }

  const capturedContentService: FileContentService | undefined = snapshot.context.contentService;
  if (!capturedContentService) {
    throw new Error('File manager content service is not available');
  }

  // oxlint-disable-next-line prefer-const -- assigned after lazy imports while the abort teardown must already close over it.
  let client: AppRuntimeClient | undefined;
  const replacementState = { notified: false };
  const cleanups: Array<() => void> = [];
  const fileManagerSubscription = fileManagerRef.subscribe((nextSnapshot) => {
    if (
      replacementState.notified ||
      !nextSnapshot.matches('ready') ||
      !nextSnapshot.context.contentService ||
      nextSnapshot.context.contentService === capturedContentService
    ) {
      return;
    }
    replacementState.notified = true;
    machineRef.send({ type: 'filesystemBindingChanged' });
  });
  cleanups.push(() => {
    fileManagerSubscription.unsubscribe();
  });

  let tornDown = false;
  let ownershipTransferred = false;
  const teardown = () => {
    if (tornDown || ownershipTransferred) {
      return;
    }
    tornDown = true;
    for (const cleanup of cleanups) {
      cleanup();
    }
    client?.terminate();
  };

  signal.addEventListener('abort', teardown, { once: true });

  signal.throwIfAborted();

  const [{ createRuntimeClient }, { fromFileSystemBridge }, resolveKernelOptions, { observeRuntimeClient }] =
    await modules;
  signal.throwIfAborted();

  const computeConnection =
    getComputeReuseMode() === 'durable' && snapshot.context.routeKey
      ? snapshot.context.openComputeBinding?.(snapshot.context.routeKey)
      : undefined;
  if (computeConnection) {
    cleanups.push(computeConnection.dispose);
  }
  const kernelOptions = resolveKernelOptions({
    /* The kernel executes project code the agent wrote, so it reads the agent's
     * own view and never the working copy: the control plane is absent from it and
     * the records Tau keeps are read-only (invariant CI1, W14). */
    fileSystem: fromFileSystemBridge(() => snapshot.context.openFileSystemBridge!(fileSystemRoot, 'agent')),
    compute: computeConnection?.compute,
    /* FP10: the worker's code failed to load. The transport sees only its channel close; the unit replaces the
     * worker. The worker starts after `client` is assigned, so the failure always names it. */
    onWorkerCodeLoadFailure: (failure) => {
      if (client !== undefined) {
        machineRef.send({
          type: 'kernelWorkerCodeLoadFailed',
          client,
          failure,
        });
      }
    },
  });
  client = createRuntimeClient(kernelOptions);

  cleanups.push(
    /* Runtime observability (FR-14): attached before `connect()` so `initialize` is observed. */
    observeRuntimeClient(client, 'editor'),
    /* Crash capture: the step in flight is written to the tab-kill marker as it begins. */
    observeKillWork(client),
    client.on('state', (state) => {
      machineRef.send({ type: 'stateChanged', state });
    }),
    client.on('log', (entry: { level: string; message: string; origin?: LogOrigin; data?: unknown }) => {
      machineRef.send({
        type: 'kernelLog',
        level: entry.level as LogLevel,
        message: entry.message,
        origin: entry.origin,
        data: entry.data,
      });
    }),
    client.on('telemetry', (batch: TelemetryBatch) => {
      machineRef.send({ type: 'kernelTelemetry', batch });
    }),
    client.on('error', (issues) => {
      machineRef.send({ type: 'kernelIssue', errors: [...issues] });
    }),
    client.on('capabilities', (capabilities) => {
      machineRef.send({ type: 'capabilitiesUpdated', capabilities });
    }),
  );

  signal.throwIfAborted();

  machineRef.send({ type: 'kernelAllocated', client, cleanups });
  ownershipTransferred = true;

  await client.connect();
  signal.throwIfAborted();

  const currentSnapshot = fileManagerRef.getSnapshot();
  if (!currentSnapshot.matches('ready') || currentSnapshot.context.contentService !== capturedContentService) {
    if (!replacementState.notified) {
      replacementState.notified = true;
      machineRef.send({ type: 'filesystemBindingChanged' });
    }
    if (!signal.aborted) {
      await new Promise<void>((resolve) => {
        signal.addEventListener(
          'abort',
          () => {
            resolve();
          },
          { once: true },
        );
      });
    }
    signal.throwIfAborted();
  }

  signal.removeEventListener('abort', teardown);

  return { type: 'kernelConnected', client, cleanups };
});

/** What a fresh document opens with; a heap recycle reopens mid-preview and keeps the previewed values. */
const openingParameters = (
  change: ParameterRender | undefined,
): Partial<Pick<Extract<ParameterRender, { kind: 'initial' }>, 'parameters' | 'stage'>> => {
  if (change?.kind === 'preview') {
    return { parameters: change.parameters };
  }
  if (change?.kind !== 'initial') {
    return {};
  }
  return {
    ...(change.parameters === undefined ? {} : { parameters: change.parameters }),
    ...(change.stage === undefined ? {} : { stage: change.stage }),
  };
};

const renderModelActor = fromSafeAsync<void, RenderModelInput>(async ({ input, signal }) => {
  if (!input.client) {
    throw new Error('Kernel client is not connected');
  }
  if (!input.entryPath) {
    throw new Error('No model file is selected');
  }

  if (!input.document) {
    const document = input.client.open({
      source: { path: input.entryPath },
      ...openingParameters(input.parameterRender),
      ...(Object.keys(input.evaluateOptions).length > 0 ? { evaluateOptions: input.evaluateOptions } : {}),
      watch: true,
    });
    let defaultView: ViewSubscription | undefined;
    let kernelId: string | undefined;
    let selectedViewKey = '';
    let viewCleanups: Array<() => void> = [];
    const subscribeView = (view: ViewSubscription): void => {
      viewCleanups = [
        view.on('rendered', (rendering) => {
          const artifact = rendering.success ? asKnownArtifact(rendering.artifact) : undefined;
          if (artifact?.mimeType === 'model/gltf-binary') {
            recordGeometryReceived(artifact.content.byteLength);
            markGeometryReceipt(artifact.content);
          }
          input.machineRef.send({ type: 'defaultRendered', rendering });
        }),
        view.on('status', (status) => {
          input.machineRef.send({ type: 'defaultViewStatusChanged', status });
        }),
      ];
    };
    let lastEvaluation: Evaluation | undefined;
    const followDefaultOffer = (evaluation: Evaluation): void => {
      lastEvaluation = evaluation;
      if (!evaluation.success) {
        return;
      }
      const offer = defaultWorkbenchView(evaluation.views);
      const content = interactiveViewContent({
        mimeType: offer?.mimeType,
        kernelId,
        capabilities: input.client?.capabilities,
        edgesShown: input.edgesWanted(),
      });
      // Keyed on whether the route takes content, not on its value: `setViewerEdges` updates the
      // open view in place, so showing or hiding lines never reopens it.
      const key = `${offer?.id ?? ''}:${Boolean(content)}`;
      if (key === selectedViewKey) {
        return;
      }
      selectedViewKey = key;
      for (const cleanup of viewCleanups) {
        cleanup();
      }
      defaultView?.close();
      defaultView = offer ? document.view(offer.id, content ? { content } : {}) : undefined;
      input.machineRef.send({
        type: 'defaultViewChanged',
        document,
        view: defaultView,
      });
      if (defaultView) {
        subscribeView(defaultView);
      }
    };
    const cleanups = [
      document.on('described', (description) => {
        kernelId = description.kernelId;
        recordKillWork({ kernel: description.kernelId });
        input.machineRef.send({ type: 'documentDescribed', description });
      }),
      document.on('evaluated', (evaluation) => {
        input.machineRef.send({ type: 'documentEvaluated', evaluation });
        followDefaultOffer(evaluation);
      }),
      // Where the viewer turns out not to draw fields (no adapter, a lost WebGPU canvas), the default view moves to the
      // kernel's next readable view, such as a field kernel's meshed model.
      subscribeFieldViewSupport(() => {
        if (lastEvaluation) {
          followDefaultOffer(lastEvaluation);
        }
      }),
      document.on('progress', ({ phase }) => {
        input.machineRef.send({ type: 'kernelProgress', phase });
      }),
      document.on('status', (status) => {
        input.machineRef.send({ type: 'documentStatusChanged', status });
      }),
      () => {
        const failures: unknown[] = [];
        const failedCleanups: Array<() => void> = [];
        for (const cleanup of viewCleanups) {
          try {
            cleanup();
          } catch (error) {
            failures.push(error);
            failedCleanups.push(cleanup);
          }
        }
        viewCleanups = failedCleanups;
        if (failures.length === 1 && failures[0] instanceof Error) {
          throw failures[0];
        }
        if (failures.length > 0) {
          throw new AggregateError(failures, 'CAD view subscription cleanup failed');
        }
      },
    ];
    signal.throwIfAborted();
    input.machineRef.send({
      type: 'documentOpened',
      document,
      defaultView,
      cleanups,
      requestId: input.requestId,
    });
    const outcome = await document.evaluation({ signal });
    if (!outcome.superseded) {
      followDefaultOffer(outcome.evaluation);
    }
    return;
  }

  /* Committed sidecar bytes reach the watched document once; transient drag parameters never
   * become the export baseline. An empty update cancels a drag and restores committed values. */
  const change = input.parameterRender;
  const update =
    change?.kind === 'commit'
      ? { stage: change.stage }
      : change?.kind === 'preview'
        ? { parameters: change.parameters }
        : change?.kind === 'scrub'
          ? { parameters: change.parameters, transient: true }
          : change?.kind === 'initial'
            ? {
                ...(change.parameters === undefined ? {} : { parameters: change.parameters }),
                ...(change.stage === undefined ? {} : { stage: change.stage }),
              }
            : {};
  await input.document.update(update);
});

type TableProgramInput = Readonly<{ machineRef: AnyActorRef }>;

/**
 * Tells of an edit to a file the build read. The worker hears of one too, but evaluates it only after the render it is
 * in, and the document stays `ready` until then. An echo of the bytes that were built is no edit.
 */
const watchBuiltFiles = (
  { fileManagerRef }: CadContext,
  { sourceRevision }: Evaluation,
  onEdited: () => void,
): (() => void) => {
  const files = fileManagerRef?.getSnapshot().context.contentService;
  if (files === undefined || sourceRevision === undefined) {
    return () => undefined;
  }
  const built = Object.keys(sourceRevision.files);
  /** The file now, as a build records it; `undefined` when its bytes cannot be compared, as a large file's cannot. */
  const readRevision = async (path: string): Promise<string | undefined> => {
    // Not the cached bytes: this event can come before the one that drops them.
    const read = await files.rereadOutcome(path);
    if (read.kind === 'orphaned') {
      return 'missing';
    }
    return read.kind === 'text' ? `sha256:${sha256BytesSync(read.content)}` : undefined;
  };
  const watch = files.watchReady({ paths: built }, async (event) => {
    // An event that names no one file says of none that it changed, so a file that cannot be compared is left alone.
    const isNamed = 'path' in event;
    const areEdited = await Promise.all(
      (isNamed ? [event.path] : built).map(async (path) => {
        const revision = await readRevision(path);
        return revision === undefined ? isNamed : revision !== sourceRevision.files[path];
      }),
    );
    if (areEdited.includes(true)) {
      onEdited();
    }
  });
  // With no watch the request still ends with an edit, only later: when the worker evaluates it.
  void Promise.allSettled([watch.ready]);
  return () => {
    watch.dispose();
  };
};

/** Render the build in hand once more with its program: the same evaluation, so no second kernel run (I8). */
const requestTableProgram = async (
  context: CadContext,
  { evaluationId, request }: AskedTable,
  signal: AbortSignal,
): Promise<Extract<Rendering, { success: true }> | undefined> => {
  const { document, evaluation } = context;
  const offer = evaluation?.success ? evaluation.views.find(({ id }) => id === request.view) : undefined;
  if (
    document === undefined ||
    evaluation === undefined ||
    offer?.options?.schema.properties?.['parametric'] === undefined
  ) {
    return undefined;
  }
  const view = document.view(request.view, {
    options: { ...request.options, parametric: true },
    ...(request.instance === undefined ? {} : { instance: request.instance }),
  });
  const edited = new AbortController();
  let stopWatching: (() => void) | undefined;
  try {
    stopWatching = watchBuiltFiles(context, evaluation, () => {
      edited.abort();
    });
    const outcome = await view.rendering({ signal: AbortSignal.any([signal, edited.signal]) });
    return !outcome.superseded && outcome.rendering.success && outcome.rendering.evaluationId === evaluationId
      ? outcome.rendering
      : undefined;
  } finally {
    // Closing the view is also what stops a render an edit has superseded: the runtime stops none by itself.
    view.close();
    stopWatching?.();
  }
};

/**
 * Asks for the program of each build whose table a pane shows or is about to, for as long as the unit is idle: an edit
 * the unit sends leaves `idle`, which stops this actor and its request with it. An edited file ends the request alone. A
 * table that came with its program needs only the arithmetic. A drag the kernel has a part in asks only when its next
 * sample would wait for the answer.
 */
const tableProgramActor = fromSafeAsync<void, TableProgramInput>(async ({ input: { machineRef }, signal }) => {
  const nextTable = ({ context }: Readonly<{ context: CadContext }>): AskedTable | undefined =>
    context.parkWhenIdle ||
    context.evaluation?.success !== true ||
    (context.parameterRender?.kind === 'scrub' && awaitedByScrub(context, context.parameterRender) !== 'program')
      ? undefined
      : tableWithoutProgram(context.parameterLane, currentBuild(context));
  for (;;) {
    let asked: AskedTable | undefined;
    let answer: Omit<TableAnswer, 'asked'> = { rendering: undefined };
    try {
      // oxlint-disable-next-line no-await-in-loop -- one table at a time, as each comes on screen.
      const snapshot = (await waitFor(
        machineRef,
        (state: Readonly<{ context: CadContext }>) => nextTable(state) !== undefined,
        { signal },
      )) as Readonly<{ context: CadContext }>;
      asked = nextTable(snapshot)!;
      const isPlain = asked.shown === undefined;
      // oxlint-disable-next-line no-await-in-loop -- one table at a time, as each comes on screen.
      const rendering = isPlain ? await requestTableProgram(snapshot.context, asked, signal) : undefined;
      if (rendering !== undefined || !isPlain) {
        // oxlint-disable-next-line no-await-in-loop -- the first program brings the arithmetic that uses it.
        const module = await loadCode(async () => import('#machines/parameter-lane-engine.client.js'));
        answer = { rendering, engine: module.parameterLaneEngine };
      }
    } catch {
      // A failed request leaves the table with no program: the kernel lane answers its drags.
    }
    if (signal.aborted || asked === undefined) {
      return;
    }
    machineRef.send({ type: 'tableProgramAnswered', asked, ...answer });
  }
});

/** Makes the lane's comparisons in the table worker, one at a time, each with what the one before it found. */
const compareTablesActor = createCallbackLogic<EventObject, TableProgramInput>(({ input: { machineRef } }) => {
  let current: TableComparison | undefined;
  let isStopped = false;
  const compare = async ({ comparisons: [next], engine, demotions }: ParameterLane): Promise<void> => {
    if (next === undefined || next === current || engine === undefined) {
      return;
    }
    current = next;
    const { previous, arrived, changed, source } = next;
    let check: TableCheck | undefined;
    try {
      check = await engine.checkArrivedBrepTable({ previous, arrived, changed, demotions: demotions[source] ?? {} });
    } catch {
      // The lane then lets go of the program.
    }
    if (!isStopped) {
      machineRef.send({ type: 'tableCompared', comparison: next, check });
    }
  };
  const subscription = machineRef.subscribe(({ context }: Readonly<{ context: CadContext }>) => {
    void compare(context.parameterLane);
  });
  return () => {
    isStopped = true;
    subscription.unsubscribe();
  };
});

/**
 * Draws the unit's table preview in every pane that shows the table, within the send that made the step and with no
 * React render. A step some pane does not draw goes back to the unit in the same turn, so the kernel answers that step
 * and not the next one.
 */
const drawTablePreviewActor = createCallbackLogic<EventObject, TableProgramInput>(({ input: { machineRef } }) => {
  let drawn: TablePreview | undefined;
  let panes: ReadonlyArray<ShownTable['preview']> = [];
  /** The panes that draw the preview from here on; one that has left it gets its committed words back. */
  const keep = (current: typeof panes): void => {
    for (const pane of panes) {
      if (!current.includes(pane)) {
        pane.clear();
      }
    }
    panes = current;
  };
  const subscription = machineRef.subscribe(({ context }: Readonly<{ context: CadContext }>) => {
    const next = isTablePreview(context.preview) ? context.preview : undefined;
    const isDrawn = next?.plan === drawn?.plan;
    drawn = next;
    if (next === undefined) {
      keep([]);
      return;
    }
    // A pane that already has the next table on screen takes no step of the one before.
    const current = panesOfPreview(context.parameterLane, next).map(
      (viewer) => context.parameterLane.shown[viewer]!.preview,
    );
    // A release keeps the plan on screen: only a pane that has come to show the table since still needs it.
    const waiting = isDrawn ? current.filter((pane) => !panes.includes(pane)) : current;
    keep(current);
    const outcomes = waiting.map((pane) => pane.show(next));
    if (outcomes.some((outcome) => outcome !== 'drawn')) {
      machineRef.send({ type: 'previewRefused', preview: next });
    }
  });
  return () => {
    subscription.unsubscribe();
    keep([]);
  };
});

/** Traces retained for the telemetry pane. A root span closes its trace, so the cut is trace-aligned. */
const maxTelemetryTraces = 20;
/** Entry ceiling so one pathological trace cannot grow the retained window without bound. */
const maxTelemetryEntries = 2000;

/**
 * Bound retained telemetry to the most recent traces. `RuntimeTracer` omits
 * `parentSpanId` on a root span and ends a parent after its children, so
 * counting roots backwards finds the boundary between whole traces.
 */
const boundTelemetryEntries = (entries: TelemetrySpanRecord[]): TelemetrySpanRecord[] => {
  const windowed = entries.length > maxTelemetryEntries ? entries.slice(-maxTelemetryEntries) : entries;
  let traces = 0;
  for (let index = windowed.length - 1; index >= 0; index--) {
    if (windowed[index]?.detail?.['parentSpanId'] !== undefined) {
      continue;
    }
    traces++;
    if (traces > maxTelemetryTraces) {
      return windowed.slice(index + 1);
    }
  }
  return windowed;
};

const cadActors = {
  connectKernelActor,
  renderModelActor,
  tableProgramActor,
  drawTablePreviewActor,
  compareTablesActor,
  shutdownKernelActor: createAsyncLogic<
    {
      clientClosed: boolean;
      eventCleanups: Array<() => void>;
      documentCleanups: Array<() => void>;
      attemptedDocumentCleanups: Array<() => void>;
      document: RuntimeDocument | undefined;
      defaultView: ViewSubscription | undefined;
      error?: Error;
    },
    Pick<
      CadContext,
      'kernelClient' | 'connectingClient' | 'eventCleanups' | 'documentCleanups' | 'document' | 'defaultView'
    >
  >({
    run: async ({ input }) => {
      const failures: unknown[] = [];
      const eventCleanups: Array<() => void> = [];
      const documentCleanups: Array<() => void> = [];
      let { document, defaultView } = input;
      let clientClosed = false;
      try {
        await (input.kernelClient ?? input.connectingClient)?.shutdown();
        clientClosed = true;
      } catch (error) {
        failures.push(error);
      }
      for (const cleanup of input.documentCleanups) {
        try {
          cleanup();
        } catch (error) {
          failures.push(error);
          documentCleanups.push(cleanup);
        }
      }
      try {
        defaultView?.close();
        defaultView = undefined;
      } catch (error) {
        failures.push(error);
      }
      try {
        document?.close();
        document = undefined;
      } catch (error) {
        failures.push(error);
      }
      for (const cleanup of input.eventCleanups) {
        try {
          cleanup();
        } catch (error) {
          failures.push(error);
          eventCleanups.push(cleanup);
        }
      }
      const error =
        failures.length === 0
          ? undefined
          : failures.length === 1 && failures[0] instanceof Error
            ? failures[0]
            : new AggregateError(failures, 'CAD runtime cleanup failed');
      return {
        clientClosed,
        eventCleanups,
        documentCleanups,
        attemptedDocumentCleanups: input.documentCleanups,
        document,
        defaultView,
        error,
      };
    },
  }),
};

type CadEnqueue = EnqueueObject<CadEvent, CadEmitted, SystemRegistry, typeof cadActors>;
type CadPatch = Partial<CadContext>;
type ActorIdentity = AnyActorRef;

type CadArgs<EventType extends CadEvent['type']> = Readonly<{
  context: CadContext;
  event: Extract<CadEvent, { type: EventType }>;
}>;

/** Retain late open ownership without adopting a new document during shutdown. */
const retainClosingDocument = ({ context, event }: CadArgs<'documentOpened'>): { context: CadPatch } => ({
  context: {
    documentCleanups: [
      ...context.documentCleanups,
      ...event.cleanups,
      () => event.defaultView?.close(),
      () => {
        event.document.close();
      },
    ],
  },
});
type RenderTrigger = Extract<
  CadEvent,
  {
    type: 'initializeModel' | 'setEntryPath' | 'commitParameters' | 'setPreviewParameters' | 'scrubParameters';
  }
>;

/*
 * R4: why this unit has no kernel, told to the project that owns it.
 *
 * A refusal — the desktop's fork guard, a resolver saying no — rejects the
 * connect and leaves nothing on screen to explain it. The project machine
 * keeps the last word so the sidebar row can say it without reaching into
 * the units; `undefined` on every fresh attempt, because a unit that is
 * trying again is not refused.
 */
const notifyKernelRefusal = (
  context: CadContext,
  enq: CadEnqueue,
  refusal: Readonly<{ self: ActorIdentity; reason: string | undefined }>,
): void => {
  const { self, reason } = refusal;
  if (context.parentRef) {
    enq.sendTo(context.parentRef, {
      type: 'geometryUnit.kernelRefused',
      actorId: actorIdOf(self),
      reason,
    });
  }
};

/** What a unit no longer holds once its document closes: nothing of its tables, whose ids the next worker uses again. */
const withoutDocumentTables = ({ parameterLane, preview }: CadContext): CadPatch => ({
  parameterLane: withoutTables(parameterLane),
  ...(isTablePreview(preview) ? { preview: undefined } : {}),
});

/** Release the kernel. The disposal runs as an effect; the refs clear with the transition. */
const destroyKernel = (context: CadContext, enq: CadEnqueue): CadPatch => {
  const { eventCleanups, documentCleanups, document, defaultView, kernelClient, connectingClient } = context;
  enq(() => {
    disposeCadRuntime({
      eventCleanups,
      documentCleanups,
      document,
      defaultView,
      kernelClient,
      connectingClient,
    });
  });
  return {
    eventCleanups: [],
    documentCleanups: [],
    document: undefined,
    defaultView: undefined,
    kernelClient: undefined,
    connectingClient: undefined,
    heapWatch: undefined,
    ...withoutDocumentTables(context),
  };
};

/*
 * FP10 (PL7 staging verification 2026-11-21, row 5): this unit's runtime worker could not load its code, its script
 * or an import inside it, so the worker, a realm of its own, can never load it. The unit starts another worker within
 * the page's bound and backoff (`workerReplacement`). Past them the page's own recovery has the failure (it reloads an
 * untouched page into the live build), and the unit shows the load failure itself, for which the viewer offers
 * Reload: never only the closed channel the transport saw. A failure from a worker the unit already let go is stale.
 */
const replaceFailedWorker = ({ context, event }: CadArgs<'kernelWorkerCodeLoadFailed'>, enq: CadEnqueue) => {
  if (event.client !== context.kernelClient && event.client !== context.connectingClient) {
    return {};
  }
  const released = destroyKernel(context, enq);
  const replacement = workerReplacement(event.failure.worker);
  if (replacement.replace && context.workerReplacements < workerReplacementBound) {
    return {
      target: '#cad.replacingWorker',
      context: {
        ...released,
        workerReplacements: context.workerReplacements + 1,
        workerReplacementDelay: replacement.replacementDelay,
      },
    };
  }
  const kernelIssues = new Map(context.kernelIssues);
  kernelIssues.set('__connection__', [
    {
      message: event.failure.message,
      code: 'RUNTIME',
      type: 'runtime',
      severity: 'error',
    },
  ]);
  return {
    target: '#cad.error',
    context: { ...released, kernelIssues, workerReplacements: 0 },
  };
};

/*
 * D-RT-03: WebAssembly memory never shrinks, so a runtime keeps the largest heap it ever reached. Recycle it through
 * the park and reconnect path once its heap has passed the device threshold and grown a quarter of that threshold past
 * its first render on this runtime: the first render is what the model itself needs, so a fresh runtime never
 * recycles on it, and a model that needs more than the threshold is rendered rather than recycled in a loop. A drag
 * is never interrupted; the commit that ends it renders on a fresh runtime instead.
 */
const heapRecycleDue = (context: CadContext): boolean => {
  const { recycleHeapBytes, heapWatch } = context;
  return (
    recycleHeapBytes !== undefined &&
    heapWatch !== undefined &&
    heapWatch.latest > recycleHeapBytes &&
    heapWatch.latest > heapWatch.baseline + recycleHeapBytes / 4 &&
    context.parameterRender?.kind !== 'scrub'
  );
};

/** Close a source's document and every default-view listener before opening another source. */
const destroyDocument = (context: CadContext, enq: CadEnqueue): CadPatch => {
  const { documentCleanups, document, defaultView } = context;
  enq(() => {
    for (const cleanup of documentCleanups) {
      safeDispose(cleanup);
    }
    safeDispose(() => defaultView?.close());
    safeDispose(() => document?.close());
  });
  return {
    documentCleanups: [],
    document: undefined,
    defaultView: undefined,
    evaluation: undefined,
    lastProjection: undefined,
    ...withoutDocumentTables(context),
  };
};

/** Record new actor intent so a superseded asynchronous document open can be closed. */
const renderRequestPatch = (context: CadContext, event: RenderTrigger): CadPatch => {
  const bumped = {
    openAttempt: context.openAttempt + 1,
    ...(event.type === 'scrubParameters' ? {} : { supersededEvaluationId: context.evaluation?.id }),
  };
  switch (event.type) {
    case 'initializeModel': {
      return {
        ...bumped,
        entryPath: event.entryPath,
        // Evaluate options belong to the entry's kernel; another entry starts from its defaults.
        ...(event.entryPath === context.entryPath ? {} : { evaluateOptions: {} }),
        codeIssues: [],
        latestRenderingOutcome: undefined,
        parameterManifest: undefined,
        /* The initial stage rides only this render; a later commit or scrub replaces it. */
        parameterRender:
          event.parameters === undefined && event.stage === undefined
            ? undefined
            : {
                kind: 'initial',
                ...(event.parameters ? { parameters: event.parameters } : {}),
                ...(event.stage ? { stage: event.stage } : {}),
              },
      };
    }
    case 'setEntryPath': {
      const kernelIssues = new Map(context.kernelIssues);
      kernelIssues.delete(event.entryPath);
      return {
        ...bumped,
        entryPath: event.entryPath,
        // Evaluate options belong to the entry's kernel; another entry starts from its defaults.
        ...(event.entryPath === context.entryPath ? {} : { evaluateOptions: {} }),
        // The staged bytes belong to the entry that was open; the new entry re-supplies its own.
        parameterRender: undefined,
        latestRenderingOutcome: undefined,
        codeIssues: [],
        kernelIssues,
      };
    }
    /* Persistence has already landed these bytes; carrying them makes the runtime observe the
     * revision it is about to be told about, so the sidecar's watch event renders nothing. */
    case 'commitParameters': {
      return {
        ...bumped,
        parameterRender: { kind: 'commit', stage: event.stage },
        // A value typed, or drawn by the program alone: what an earlier drag last wanted is not what is committed.
        ...(context.parameterRender?.kind === 'scrub' ? {} : { parameterLane: withoutWanted(context.parameterLane) }),
        ...(isTablePreview(context.preview) ? { preview: { ...context.preview, isReleased: true } } : {}),
        latestRenderingOutcome: undefined,
      };
    }
    case 'setPreviewParameters': {
      return {
        ...bumped,
        parameterRender: { kind: 'preview', parameters: event.parameters },
        ...(isTablePreview(context.preview) ? { preview: { ...context.preview, isReleased: true } } : {}),
        latestRenderingOutcome: undefined,
      };
    }
    case 'scrubParameters': {
      return {
        ...bumped,
        parameterRender: { kind: 'scrub', parameters: event.parameters, record: event.record },
        latestRenderingOutcome: undefined,
      };
    }
  }
};

/** Record the lane that answered a drag sample, where a program could have. */
const withLaneStep = (context: CadContext, step: ParameterLaneStep | undefined): CadPatch =>
  step === undefined && context.parameterLane.step === undefined
    ? {}
    : { parameterLane: { ...context.parameterLane, step } };

/**
 * How many builds of its own a drag waits for the program of, before it stays with the kernel: a drag whose programs all
 * take longer than the wait should not stop at every step.
 */
const vainWaitLimit = 3;

/**
 * What the lane keeps of a sample that nothing planned. While a program or a check is on its way the drag is free to go
 * on with the program later; when nothing promises one, or its waits have run out, the kernel has it to its end.
 */
const unplannedPatch = (context: CadContext, sample: TableSample): CadPatch => {
  const { parameterLane } = context;
  if (parameterLane.tablePanes.length === 0) {
    return withLaneStep(context, undefined);
  }
  const awaited = awaitedByScrub(context, sample);
  const isFirst = context.parameterRender?.kind !== 'scrub';
  const vainWaits = isFirst ? 0 : parameterLane.vainWaits + (awaited === 'program' ? 1 : 0);
  const isOpen = awaited !== undefined && vainWaits < vainWaitLimit;
  return {
    parameterLane: { ...parameterLane, vainWaits, step: isOpen ? undefined : { lane: 'kernel', causes: [] } },
  };
};

/** A render-triggering event: record it and go where the state sends it. */
const renderRequest =
  (target?: string, options: Readonly<{ reenter?: boolean; destroy?: boolean }> = {}) =>
  ({ context, event }: Readonly<{ context: CadContext; event: RenderTrigger }>, enq: CadEnqueue) => {
    /* A hidden unit keeps the latest intent for reconnect, but may not restart
     * an in-flight render just because a parameter sidecar settled. */
    const parkPending = context.parkWhenIdle;
    const destroyed = options.destroy === true && !parkPending ? destroyKernel(context, enq) : {};
    const replaced =
      event.type === 'initializeModel' || event.type === 'setEntryPath'
        ? destroyDocument({ ...context, ...destroyed }, enq)
        : {};
    return {
      ...(target === undefined || parkPending ? {} : { target }),
      ...(options.reenter === true && !parkPending ? { reenter: true } : {}),
      context: {
        ...destroyed,
        ...replaced,
        ...renderRequestPatch({ ...context, ...destroyed, ...replaced }, event),
      },
    };
  };

/**
 * A drag sample: a preview when a committed field's slots hold it or the program of the table on screen answers it (no
 * kernel runs and the state stays), otherwise a transient render like any other trigger, in the same transition.
 */
const scrubRequest =
  (target?: string, options: Readonly<{ reenter?: boolean; destroy?: boolean }> = {}) =>
  (
    args: Readonly<{
      context: CadContext;
      event: Extract<CadEvent, { type: 'scrubParameters' }>;
    }>,
    enq: CadEnqueue,
  ) => {
    const { context } = args;
    const planned = planScrub(context, args.event);
    if ('preview' in planned) {
      return {
        context: {
          preview: planned.preview,
          ...(isTablePreview(planned.preview) ? withLaneStep(context, { lane: 'program' }) : {}),
        },
      };
    }
    const requested = renderRequest(target, options)(args, enq);
    const patch =
      planned.step === undefined
        ? unplannedPatch(context, args.event)
        : withLaneStep({ ...context, ...requested.context }, planned.step);
    const next = { ...requested.context, ...patch };
    return { ...requested, context: { ...next, ...estimatePatch({ ...context, ...next }, args.event) } };
  };

/** The step a pane refused, rendered by the kernel instead; dropped when only a kernel-free sample was allowed. */
const refusedPreview =
  (target?: string, options: Readonly<{ reenter?: boolean }> = {}) =>
  (
    { context, event }: Readonly<{ context: CadContext; event: Extract<CadEvent, { type: 'previewRefused' }> }>,
    enq: CadEnqueue,
  ) => {
    if (isEstimate(event.preview)) {
      const { parameterLane } = context;
      // The kernel has the drag already, and its last answer is what there is to show.
      return context.preview === event.preview
        ? {
            context: {
              preview: undefined,
              parameterLane: { ...parameterLane, anchors: { ...parameterLane.anchors, isRefused: true } },
            },
          }
        : {};
    }
    // A pane beside this one may have refused it first, or a newer sample replaced it.
    if (context.preview !== event.preview) {
      return {};
    }
    const step: ParameterLaneStep = { lane: 'kernel', causes: [], refused: true };
    // The kernel's table is on its way, for a cancel's values as for a commit's: what is under the step is shown till then.
    if (event.preview.isKernelFree || event.preview.isReleased === true) {
      return { context: { ...withLaneStep(context, step), preview: undefined } };
    }
    if (context.parameterLane.step?.lane === 'kernel') {
      return {};
    }
    const { parameters, record } = event.preview;
    const requested = renderRequest(target, options)(
      { context, event: { type: 'scrubParameters', parameters, record } },
      enq,
    );
    const next = { ...context, ...requested.context };
    return { ...requested, context: { ...requested.context, ...withLaneStep(next, step) } };
  };

/** Record issues against the entry this unit renders; nothing to key them by without one. */
const withEntryIssues = (
  context: CadContext,
  update: (issues: Map<string, KernelIssue[]>, entryPath: string) => void,
): Map<string, KernelIssue[]> => {
  if (!context.entryPath) {
    return context.kernelIssues;
  }
  const next = new Map(context.kernelIssues);
  update(next, context.entryPath);
  return next;
};

const kernelLog = ({ context, event }: CadArgs<'kernelLog'>, enq: CadEnqueue) => {
  const logMethod = event.level === 'error' ? console.error : event.level === 'warn' ? console.warn : console.debug;
  const origin = typeof event.origin === 'string' ? event.origin : 'worker';
  enq(() => {
    logMethod(`[Kernel:${origin}] ${event.message}${consoleLogData(event.data)}`);
  });
  if (context.logActorRef) {
    const storedOrigin = context.entryPath ? { ...event.origin, file: context.entryPath } : event.origin;
    enq.sendTo(context.logActorRef, {
      type: 'addLog',
      message: event.message,
      options: { level: event.level, origin: storedOrigin, data: event.data },
    });
  }
  return {};
};

const kernelTelemetry = ({ context, event }: CadArgs<'kernelTelemetry'>) => {
  /* The producer and its clock anchor are batch fields on the wire, and this store outlives the
   * batch: fold them into each span so a recycled client's `spanId` 0 cannot parent under the
   * previous client's (I5). This is the same record the JSONL sink writes. */
  const { origin, epoch } = event.batch;
  const arrived = event.batch.entries.map((entry) => ({
    ...entry,
    origin,
    epoch,
  }));
  return {
    context: {
      telemetryEntries: boundTelemetryEntries([...context.telemetryEntries, ...arrived]),
    },
  };
};

/** Signals every connected unit takes, whatever its render state. */
const runtimeSignals = {
  kernelLog,
  kernelProgress: ({ event }: CadArgs<'kernelProgress'>) => ({
    context: { renderPhase: event.phase },
  }),
  kernelTelemetry,
  capabilitiesUpdated: ({ event }: CadArgs<'capabilitiesUpdated'>) => ({
    context: { capabilities: event.capabilities },
  }),
  activeKernelChanged: ({ context, event }: CadArgs<'activeKernelChanged'>) => ({
    context: {
      activeKernelId: event.kernelId,
      // Another kernel's evaluate options mean nothing to this one.
      ...(event.kernelId === context.activeKernelId ? {} : { evaluateOptions: {} }),
    },
  }),
};

/** Results and issues a unit with a kernel records in every state after connecting. */
const resultSignals = {
  ...runtimeSignals,
  setCodeIssues: ({ event }: CadArgs<'setCodeIssues'>) => ({
    context: { codeIssues: event.errors },
  }),
  defaultRendered: ({ context, event }: CadArgs<'defaultRendered'>, enq: CadEnqueue) => {
    // A successful export-only build offers no default projection. Its automatic
    // VIEW_UNAVAILABLE reply must not turn the document's success into failure.
    if (context.evaluation?.success && context.evaluation.views.length === 0) {
      return {};
    }
    if (!event.rendering.transient) {
      enq.emit({ type: 'defaultRendered', rendering: event.rendering });
    }
    const combinedIssues = [...(context.evaluation?.issues ?? [])];
    for (const issue of event.rendering.issues) {
      if (
        !combinedIssues.some(
          (existing) =>
            existing.code === issue.code &&
            existing.message === issue.message &&
            existing.type === issue.type &&
            existing.severity === issue.severity,
        )
      ) {
        combinedIssues.push(issue);
      }
    }
    if (!event.rendering.success) {
      const patch: CadPatch = {
        lastProjection: event.rendering,
        preview: undefined,
        latestRenderingOutcome: 'failure',
        kernelIssues: withEntryIssues(context, (issues, entryPath) => {
          issues.set(entryPath, combinedIssues);
        }),
      };
      return {
        context: patch,
      };
    }
    const { heapBytes } = event.rendering;
    const patch: CadPatch = {
      rendering: event.rendering,
      lastProjection: event.rendering,
      // The committed artifact carries the dragged values; a later preview plans against it. A table's preview stays
      // until the pane has the new table on screen, or the old values would flash between the two.
      ...(isTablePreview(context.preview) ? {} : { preview: undefined }),
      // A GPU presenter's issues belong to the kind it draws: a new rendering of that kind keeps them, any other clears.
      ...(isGpuPresentedArtifact(event.rendering.artifact) &&
      (!context.rendering?.success || context.rendering.artifact.mimeType === event.rendering.artifact.mimeType)
        ? {}
        : { gpuIssues: [] }),
      latestRenderingOutcome: 'success',
      ...(heapBytes === undefined
        ? {}
        : {
            heapWatch: {
              baseline: context.heapWatch?.baseline ?? heapBytes,
              latest: heapBytes,
            },
          }),
      kernelIssues: withEntryIssues(context, (issues, entryPath) => {
        if (combinedIssues.length > 0) {
          issues.set(entryPath, combinedIssues);
        } else {
          issues.delete(entryPath);
        }
      }),
    };
    return { context: patch };
  },
  documentEvaluated: refines('Answered', ({ context, event }: CadArgs<'documentEvaluated'>) => {
    const { document, parameterRender } = context;
    const patch: CadPatch = {
      evaluation: event.evaluation,
      // The document tells only of its last update, which this sample was.
      ...(event.evaluation.transient && document !== undefined && parameterRender?.kind === 'scrub'
        ? {
            parameterLane: noteSample(
              context.parameterLane,
              { documentId: document.id, evaluationId: event.evaluation.id },
              parameterRender,
            ),
          }
        : {}),
      // No sample is sent while a build runs, so one that ends after a program's step was made was asked for after it.
      ...(event.evaluation.transient && isTablePreview(context.preview) && !isEstimate(context.preview)
        ? {
            preview: {
              ...context.preview,
              laterBuilds: [...(context.preview.laterBuilds ?? []), event.evaluation.id],
            },
          }
        : {}),
      ...(event.evaluation.success && event.evaluation.views.length === 0
        ? {
            rendering: undefined,
            preview: undefined,
            latestRenderingOutcome: 'success',
          }
        : {}),
      // A failed build brings no table to end the preview with.
      ...(event.evaluation.success
        ? {}
        : {
            latestRenderingOutcome: 'failure',
            ...(isTablePreview(context.preview) ? { preview: undefined } : {}),
          }),
      supersededEvaluationId: undefined,
      kernelIssues: withEntryIssues(context, (issues, entryPath) => {
        if (event.evaluation.issues.length > 0) {
          issues.set(entryPath, [...event.evaluation.issues]);
        } else {
          issues.delete(entryPath);
        }
      }),
    };
    return { context: patch };
  }),
  documentDescribed: ({ event }: CadArgs<'documentDescribed'>) => ({
    context: {
      activeKernelId: event.description.kernelId,
      ...(event.description.success ? { parameterManifest: event.description.parameters } : {}),
    },
  }),
  tableProgramAnswered: refines('ProgramAnswers', ({ context, event }: CadArgs<'tableProgramAnswered'>) =>
    event.asked.documentId === context.document?.id
      ? { context: { parameterLane: answerTable(context.parameterLane, event, buildFacts(context)) } }
      : {},
  ),
  parametersParsed: ({ event }: CadArgs<'parametersParsed'>) => ({
    context: { parameterManifest: event.manifest },
  }),
  kernelIssue: ({ context, event }: CadArgs<'kernelIssue'>) => ({
    context: {
      kernelIssues: withEntryIssues(context, (issues, entryPath) => {
        issues.set(entryPath, event.errors);
      }),
    },
  }),
};

/**
 * Whether the unit's default view has yet to answer for the evaluation in hand: the build is not over until it has. An
 * evaluation that offers no view (an export-only model), or a unit with no default view, owes none.
 *
 * @param context - The unit's context.
 * @returns `true` while the default view's rendering of this evaluation is on its way.
 */
const isDefaultViewOwed = ({ defaultView, evaluation, lastProjection }: CadContext): boolean =>
  defaultView !== undefined &&
  evaluation?.success === true &&
  evaluation.views.length > 0 &&
  lastProjection?.evaluationId !== evaluation.id;

/** Follow the runtime's own state report, from wherever it is not already. */
const errorMessageOf = (error: unknown, fallback: string): string =>
  error instanceof Error || error instanceof DOMException ? error.message : fallback;

/**
 * CAD Machine -- Autonomous Kernel Topology
 *
 * 4-state display machine: connecting | idle | rendering | error
 *
 * The worker self-schedules rendering internally. The main thread is a
 * display-only consumer of geometry results and worker state changes.
 * Debouncing is handled in the worker (500ms for files, 50ms for params).
 * Render timeout is enforced by the RuntimeClient via SharedArrayBuffer.
 */
export const cadMachine = setup({
  schemas: {
    context: types<CadContext>(),
    events: eventSchemas<CadEvent>(),
    input: types<CadInput>(),
    emitted: eventSchemas<CadEmitted>(),
    tags: types<CadTag>(),
  },
  actors: cadActors,
  delays: {
    workerReplacementDelay: ({ context }) => context.workerReplacementDelay,
  },
}).createMachine({
  id: 'cad',
  version: '1',
  context: ({ input }) => ({
    entryPath: undefined,
    screenshot: undefined,
    units: { length: 'mm' },
    parameterRender: undefined,
    latestRenderingOutcome: undefined,
    rendering: undefined,
    preview: undefined,
    parameterLane: emptyParameterLane,
    supersededEvaluationId: undefined,
    lastProjection: undefined,
    evaluation: undefined,
    kernelIssues: new Map(),
    gpuIssues: [],
    codeIssues: [],
    shouldInitializeKernelOnStart: input.shouldInitializeKernelOnStart,
    parentRef: input.parentRef,
    logActorRef: input.logRef,
    fileManagerRef: input.fileManagerRef,
    kernelOptionsFactory: input.kernelOptionsFactory,
    fileSystemRoot: input.fileSystemRoot,
    parameterManifest: undefined,
    renderPhase: undefined,
    telemetryEntries: [],
    operationTimeout: input.operationTimeout ?? defaultOperationTimeout,
    evaluateOptions: {},
    kernelClient: undefined,
    document: undefined,
    defaultView: undefined,
    edgeViewers: {},
    shownTables: {},
    capabilities: undefined,
    activeKernelId: undefined,
    eventCleanups: [],
    documentCleanups: [],
    parkWhenIdle: false,
    recycleHeapBytes: input.recycleHeapBytes,
    heapWatch: undefined,
    openAttempt: 0,
    workerReplacements: 0,
    workerReplacementDelay: 0,
  }),
  invoke: [
    { src: 'drawTablePreviewActor', input: ({ self }) => ({ machineRef: self }) },
    { src: 'compareTablesActor', input: ({ self }) => ({ machineRef: self }) },
  ],
  exit: ({ context }, enq) => ({ context: destroyKernel(context, enq) }),
  on: {
    closeRuntime: {
      target: '.runtimeClosing',
      context: { runtimeCloseError: undefined },
    },
    kernelAllocated: ({ event }) => ({
      context: {
        connectingClient: event.client,
        eventCleanups: event.cleanups,
      },
    }),
    kernelWorkerCodeLoadFailed: replaceFailedWorker,
    stateChanged: ({ event }) => (event.state === 'error' ? { target: '.error' } : {}),
    documentOpened: ({ context, event }, enq) => {
      if (event.requestId !== context.openAttempt || context.parkWhenIdle) {
        enq(() => {
          for (const cleanup of event.cleanups) {
            safeDispose(cleanup);
          }
          event.defaultView?.close();
          event.document.close();
        });
        return {};
      }
      return {
        context: {
          document: event.document,
          defaultView: event.defaultView,
          documentCleanups: event.cleanups,
        },
      };
    },
    defaultViewChanged: ({ context, event }) =>
      context.document === event.document ? { context: { defaultView: event.view } } : {},
    documentStatusChanged: ({ context, event }) => {
      if (event.status === 'evaluating') {
        return { target: '.rendering.active' };
      }
      if (event.status === 'error') {
        return { target: '.error' };
      }
      if (event.status === 'ready') {
        /* An evaluated document whose default view has yet to answer for it is still one build: idle between the two
         * would end a viewer's wait and start another. */
        return { target: isDefaultViewOwed(context) ? '.rendering.active' : '.idle' };
      }
      return {};
    },
    defaultViewStatusChanged: ({ context, event }) => {
      if (context.evaluation?.success && context.evaluation.views.length === 0) {
        return {};
      }
      if (event.status === 'rendering') {
        return { target: '.rendering.active' };
      }
      if (event.status === 'error') {
        return { target: '.error' };
      }
      if (event.status === 'ready') {
        return { target: '.idle' };
      }
      return {};
    },
    parkRuntime: { context: { parkWhenIdle: true } },
    resumeRuntime: { context: { parkWhenIdle: false } },
    tableShown: refines('PaneShows', ({ context, event }) => {
      if (event.shown.documentId !== context.document?.id) {
        return {};
      }
      const patch = tablesPatch(context, showTable(context.parameterLane, event, buildFacts(context)));
      const next = { ...context, ...patch };
      const { wanted } = next.parameterLane.anchors;
      if (wanted !== undefined) {
        // The answer is of an earlier sample than the picture was at: from it, the picture goes on where it was.
        return { context: { ...patch, ...estimatePatch(next, wanted) } };
      }
      // A commit can bring the very bytes the drag ended on.
      const { rendering, content } = event.shown;
      const isEnded = isEstimate(next.preview) && !rendering.transient && next.preview.content === content;
      return { context: { ...patch, ...(isEnded ? { preview: undefined } : {}) } };
    }),
    estimateParameters: refines('EstimateAhead', ({ context, event }) => {
      if (context.parameterRender?.kind !== 'scrub') {
        return {};
      }
      if (event.sample !== undefined) {
        return { context: estimatePatch(context, event.sample) };
      }
      const { parameterLane, preview } = context;
      return {
        context: {
          parameterLane: withoutWanted(parameterLane),
          ...(isEstimate(preview) ? { preview: undefined } : {}),
        },
      };
    }),
    /* The pane may still draw the table before, but it is not this build's: the kernel answers until one comes. */
    tableUnavailable: refines('PaneLeaves', ({ context, event }) => ({
      context: tablesPatch(context, leaveTable(context.parameterLane, event.viewer)),
    })),
    tableCompared: refines('Compared', ({ context, event }) => ({
      context: { parameterLane: answerComparison(context.parameterLane, event.comparison, event.check) },
    })),
    gpuIssuesReported: ({ event }) => ({
      context: { gpuIssues: event.issues },
    }),
    restoreParameters: refines('Restored', ({ context }) =>
      // The committed rendering is still the kernel's last unless a sample reached it: ending the drag needs no render
      // then, whether its preview is still drawn or a pane refused it.
      context.parameterRender?.kind === 'scrub'
        ? {
            ...(context.parkWhenIdle ? {} : { target: '.rendering.submitting' }),
            context: {
              openAttempt: context.openAttempt + 1,
              parameterRender: undefined,
              supersededEvaluationId: context.evaluation?.id,
              preview: cancelledPreview(context),
              latestRenderingOutcome: undefined,
              // Whatever is drawn now: a sample's table that comes late is not to bring the cancelled value back.
              ...estimatePatch(
                { ...context, parameterRender: undefined },
                { parameters: {}, record: context.parameterRender.record ?? {} },
              ),
            },
          }
        : { context: { preview: undefined } },
    ),
    /* Re-entering from the root runs the root's `exit`, which releases the
     * kernel; releasing it here as well would dispose the same client twice,
     * because this transition reads the context from before that exit (S12). */
    filesystemBindingChanged: { target: '.connecting', reenter: true },
    setViewerEdges: ({ context, event }, enq) => {
      const { [event.viewerId]: _previous, ...others } = context.edgeViewers;
      const edgeViewers = event.shown === undefined ? others : { ...others, [event.viewerId]: event.shown };
      const wanted = cadEdgesWanted(edgeViewers);
      const view = context.defaultView;
      const requested = view?.request.content?.includeEdges;
      // Only a view whose route takes edges carries an explicit `includeEdges`.
      if (view && requested !== undefined && requested !== wanted) {
        enq(() => {
          // async-iife: fire-and-forget; the view's own events report the new rendering.
          void requestDefaultViewEdges(view, wanted);
        });
      }
      const parameterLane = setTablePane(context.parameterLane, event.viewerId, event.isTable === true);
      const { [event.viewerId]: _shown, ...otherTables } = context.shownTables;
      const shownTables =
        event.shownTable === undefined ? otherTables : { ...otherTables, [event.viewerId]: event.shownTable };
      return { context: { edgeViewers, shownTables, ...tablesPatch(context, parameterLane) } };
    },
    setOperationTimeout: ({ context, event }, enq) => {
      const client = context.kernelClient;
      enq(() => {
        client?.setOperationTimeout(event.operationTimeout);
      });
      return { context: { operationTimeout: event.operationTimeout } };
    },
    setEvaluateOptions: ({ context, event }, enq) => {
      const { document } = context;
      // A document not open yet takes them when it opens.
      enq(async () => {
        try {
          await document?.update({ evaluateOptions: event.evaluateOptions });
        } catch {
          // A refused or superseded update reports through the evaluation; nothing to do here.
        }
      });
      return { context: { evaluateOptions: event.evaluateOptions } };
    },
  },
  initial: 'connecting',
  states: {
    runtimeClosing: {
      on: {
        closeRuntime: {},
        kernelWorkerCodeLoadFailed: {},
        filesystemBindingChanged: {},
        restoreParameters: {},
        stateChanged: {},
        documentStatusChanged: {},
        defaultViewStatusChanged: {},
        defaultViewChanged: {},
        documentOpened: retainClosingDocument,
      },
      invoke: {
        src: 'shutdownKernelActor',
        input: ({ context }) => ({
          kernelClient: context.kernelClient,
          connectingClient: context.connectingClient,
          eventCleanups: context.eventCleanups,
          documentCleanups: context.documentCleanups,
          document: context.document,
          defaultView: context.defaultView,
        }),
        onDone: ({ context, event }) => {
          const pendingCleanups = context.documentCleanups.filter(
            (cleanup) => !event.output.attemptedDocumentCleanups.includes(cleanup),
          );
          return {
            target: event.output.error
              ? 'runtimeCloseFailed'
              : pendingCleanups.length > 0
                ? 'runtimeClosing'
                : 'runtimeClosed',
            reenter: pendingCleanups.length > 0,
            context: {
              ...(event.output.clientClosed ? { kernelClient: undefined, connectingClient: undefined } : {}),
              eventCleanups: event.output.eventCleanups,
              documentCleanups: [...event.output.documentCleanups, ...pendingCleanups],
              document: event.output.document,
              defaultView: event.output.defaultView,
              runtimeCloseError: event.output.error,
            },
          };
        },
        onError: ({ event }) => ({
          target: 'runtimeCloseFailed',
          context: {
            runtimeCloseError:
              event.error instanceof Error
                ? event.error
                : new Error(errorMessageOf(event.error, 'CAD shutdown failed')),
          },
        }),
      },
    },
    runtimeClosed: {
      entry: ({ context, self }, enq) => {
        if (context.parentRef) {
          enq.sendTo(context.parentRef, {
            type: 'geometryUnit.runtimeClosed',
            unit: self,
          });
        }
        return {};
      },
      on: {
        closeRuntime: {},
        kernelWorkerCodeLoadFailed: {},
        filesystemBindingChanged: {},
        restoreParameters: {},
        stateChanged: {},
        documentStatusChanged: {},
        defaultViewStatusChanged: {},
        defaultViewChanged: {},
        documentOpened: (args) => ({
          ...retainClosingDocument(args),
          target: 'runtimeClosing',
        }),
      },
    },
    runtimeCloseFailed: {
      on: {
        kernelWorkerCodeLoadFailed: {},
        filesystemBindingChanged: {},
        restoreParameters: {},
        stateChanged: {},
        documentStatusChanged: {},
        defaultViewStatusChanged: {},
        defaultViewChanged: {},
        documentOpened: retainClosingDocument,
      },
    },
    connecting: {
      tags: ['cad-loading'],
      /* R4: a unit that is trying again is not refused. */
      entry: ({ context, self }, enq) => {
        notifyKernelRefusal(context, enq, { self, reason: undefined });
      },
      invoke: {
        id: 'connectKernelActor',
        src: 'connectKernelActor',
        input: ({ context, self }) => ({
          kernelOptionsFactory: context.kernelOptionsFactory,
          fileSystemRoot: context.fileSystemRoot,
          fileManagerRef: context.fileManagerRef,
          machineRef: self,
        }),
        onDone: { target: 'idle' },
        onError: ({ context, event, self }, enq) => {
          const errorMessage = errorMessageOf(event.error, 'Failed to connect kernel');
          const kernelIssues = new Map(context.kernelIssues);
          kernelIssues.set('__connection__', [
            {
              message: errorMessage,
              code: 'RUNTIME',
              type: 'runtime',
              severity: 'error',
            },
          ]);
          notifyKernelRefusal(context, enq, { self, reason: errorMessage });
          return { target: 'error', context: { kernelIssues } };
        },
      },
      on: {
        kernelConnected: ({ context, event }, enq) => {
          const { client } = event;
          const { operationTimeout } = context;
          enq(() => {
            client.setOperationTimeout(operationTimeout);
          });
          if (context.parkWhenIdle) {
            return {
              target: 'parked',
              context: {
                ...destroyKernel(
                  {
                    ...context,
                    kernelClient: client,
                    eventCleanups: event.cleanups,
                  },
                  enq,
                ),
                parkWhenIdle: false,
              },
            };
          }
          return {
            target: context.entryPath ? '#cad.rendering.submitting' : 'idle',
            context: {
              kernelClient: event.client,
              connectingClient: undefined,
              eventCleanups: event.cleanups,
              workerReplacements: 0,
            },
          };
        },
        initializeModel: renderRequest(),
        setEntryPath: renderRequest(),
        ...runtimeSignals,
      },
    },

    /* FP10: the runtime worker's code failed to load; the next worker starts after the page's backoff. */
    replacingWorker: {
      tags: ['cad-loading'],
      after: {
        workerReplacementDelay: { target: 'connecting' },
      },
      on: {
        parkRuntime: { target: 'parked', context: { parkWhenIdle: false } },
        initializeModel: renderRequest(),
        setEntryPath: renderRequest(),
        commitParameters: refines('Commit', renderRequest()),
        setPreviewParameters: renderRequest(),
        scrubParameters: refines('Scrub', scrubRequest()),
        previewRefused: refines('Refuse', refusedPreview()),
        restoreParameters: ({ context }) => ({
          context: {
            openAttempt: context.openAttempt + 1,
            parameterRender: undefined,
            preview: undefined,
            latestRenderingOutcome: undefined,
          },
        }),
        setCodeIssues: resultSignals.setCodeIssues,
      },
    },

    idle: {
      invoke: {
        src: 'tableProgramActor',
        input: ({ self }) => ({ machineRef: self }),
      },
      always: ({ context }, enq) => {
        if (context.parkWhenIdle) {
          return {
            target: 'parked',
            context: { ...destroyKernel(context, enq), parkWhenIdle: false },
          };
        }
        /* Keeps the frame, entry and session, and renders the current intent again on a fresh runtime. */
        return heapRecycleDue(context) ? { target: 'connecting', context: destroyKernel(context, enq) } : undefined;
      },
      on: {
        /* R3: release the kernel process while retaining geometry, editor state and
         * session. An in-flight render finishes before a pending park takes effect. */
        parkRuntime: ({ context }, enq) => ({
          target: 'parked',
          context: { ...destroyKernel(context, enq), parkWhenIdle: false },
        }),
        initializeModel: renderRequest('#cad.rendering.submitting'),
        setEntryPath: renderRequest('#cad.rendering.submitting'),
        commitParameters: refines('Commit', renderRequest('#cad.rendering.submitting')),
        setPreviewParameters: renderRequest('#cad.rendering.submitting'),
        scrubParameters: refines('Scrub', scrubRequest('#cad.rendering.submitting')),
        previewRefused: refines('Refuse', refusedPreview('#cad.rendering.submitting')),
        ...resultSignals,
      },
    },

    buffering: {
      tags: ['cad-loading'],
      on: {
        initializeModel: renderRequest('#cad.rendering.submitting'),
        setEntryPath: renderRequest('#cad.rendering.submitting'),
        commitParameters: refines('Commit', renderRequest('#cad.rendering.submitting')),
        setPreviewParameters: renderRequest('#cad.rendering.submitting'),
        scrubParameters: refines('Scrub', scrubRequest('#cad.rendering.submitting')),
        previewRefused: refines('Refuse', refusedPreview('#cad.rendering.submitting')),
        ...resultSignals,
      },
    },

    rendering: {
      tags: ['cad-loading'],
      initial: 'active',
      exit: () => ({ context: { renderPhase: undefined } }),
      states: {
        submitting: {
          invoke: {
            src: 'renderModelActor',
            input: ({ context, self }) => ({
              client: context.kernelClient,
              edgesWanted: () => cadEdgesWanted(self.getSnapshot().context.edgeViewers),
              entryPath: context.entryPath,
              parameterRender: context.parameterRender,
              evaluateOptions: context.evaluateOptions,
              document: context.document,
              machineRef: self,
              requestId: context.openAttempt,
            }),
            onDone: { target: '#cad.idle' },
            onError: ({ context, event }) => {
              const entryPath = context.entryPath ?? '__render__';
              const errorCode =
                event.error &&
                typeof event.error === 'object' &&
                'code' in event.error &&
                isKernelIssueCode(event.error.code)
                  ? event.error.code
                  : 'RUNTIME';
              const kernelIssues = new Map(context.kernelIssues);
              kernelIssues.set(entryPath, [
                {
                  message: errorMessageOf(event.error, 'Failed to render model'),
                  code: errorCode,
                  type: 'runtime',
                  severity: 'error',
                },
              ]);
              return { target: '#cad.error', context: { kernelIssues } };
            },
          },
          on: {},
        },
        active: {},
      },
      on: {
        initializeModel: renderRequest('#cad.rendering.submitting', {
          reenter: true,
        }),
        setEntryPath: renderRequest('#cad.rendering.submitting', {
          reenter: true,
        }),
        commitParameters: refines(
          'Commit',
          renderRequest('#cad.rendering.submitting', {
            reenter: true,
          }),
        ),
        setPreviewParameters: renderRequest('#cad.rendering.submitting', {
          reenter: true,
        }),
        scrubParameters: refines(
          'Scrub',
          scrubRequest('#cad.rendering.submitting', {
            reenter: true,
          }),
        ),
        previewRefused: refines(
          'Refuse',
          refusedPreview('#cad.rendering.submitting', {
            reenter: true,
          }),
        ),
        ...resultSignals,
      },
    },

    /**
     * No kernel client, everything else intact (R3).
     *
     * The kernel process is gone; the entry path, geometry, issues and telemetry
     * this unit already has stay, so returning is a reconnect and not a reload.
     * `connecting` adopts the desktop's warm spare, and compute reuse (`durable`)
     * renders the first frame from cache.
     */
    parked: {
      on: {
        resumeRuntime: {
          target: 'connecting',
          context: { parkWhenIdle: false },
        },
        /* Changes while parked retarget the unit; rendering happens on resume. */
        setEntryPath: renderRequest(),
        commitParameters: refines('Commit', renderRequest()),
        setPreviewParameters: renderRequest(),
        scrubParameters: refines('Scrub', scrubRequest()),
        previewRefused: refines('Refuse', refusedPreview()),
        /* The root's `restoreParameters` renders, and there is no client to render
         * with: take the intent (drop the staged values) and leave the render to
         * the reconnect, instead of failing into `error` (V1-4). */
        restoreParameters: ({ context }) => ({
          context: {
            openAttempt: context.openAttempt + 1,
            parameterRender: undefined,
            preview: undefined,
            latestRenderingOutcome: undefined,
          },
        }),
        setCodeIssues: resultSignals.setCodeIssues,
      },
    },

    error: {
      tags: ['cad-runtime-error'],
      /* No table will come to end the preview with. One from before the failure still can, and no estimate goes on
       * from it. */
      entry: ({ context }) => ({
        context: {
          parameterLane: withoutWanted(context.parameterLane),
          ...(isTablePreview(context.preview) ? { preview: undefined } : {}),
        },
      }),
      always: ({ context }, enq) =>
        context.parkWhenIdle
          ? {
              target: 'parked',
              context: { ...destroyKernel(context, enq), parkWhenIdle: false },
            }
          : undefined,
      on: {
        parkRuntime: ({ context }, enq) => ({
          target: 'parked',
          context: { ...destroyKernel(context, enq), parkWhenIdle: false },
        }),
        /* Every way a parked unit can fall into `error` ends here, so the session's
         * next resume has to be heard from `error` too, or the unit dead-ends
         * until an unrelated entry change arrives (V1-4). */
        resumeRuntime: ({ context }, enq) => ({
          target: 'connecting',
          context: { ...destroyKernel(context, enq), parkWhenIdle: false },
        }),
        initializeModel: renderRequest('connecting', { destroy: true }),
        setEntryPath: renderRequest('connecting', { destroy: true }),
        setPreviewParameters: renderRequest('connecting', { destroy: true }),
        /* The watched document builds the committed record itself. What ends here is the drag whose last value failed:
         * its successors would else keep the kernel lane, with no program asked for. */
        commitParameters: refines('Commit', ({ event }) => ({
          context: { parameterRender: { kind: 'commit', stage: event.stage } },
        })),
        ...resultSignals,
      },
    },
  },
});

type CadSnapshot = SnapshotFrom<typeof cadMachine>;

/**
 * What a unit's running build is doing, in the order a build does it: `starting` its runtime, `bundling` the sources,
 * `evaluating` the model, then `viewing`, rendering the evaluated model's default view.
 */
export type CadBuildStep = 'starting' | 'bundling' | 'evaluating' | 'viewing';

/** The runtime's phases before it runs the model's own code. */
const bundlingPhases: ReadonlySet<string | undefined> = new Set([undefined, 'queued', 'resolvingDeps', 'bundling']);

/**
 * The step of the build a viewer waits for, or `undefined` when none runs (as {@link selectCadLoadingPhase} says).
 *
 * @param snapshot - The unit's snapshot.
 * @returns The running step.
 */
export const selectCadBuildStep = (snapshot: CadSnapshot): CadBuildStep | undefined => {
  const phase = selectCadLoadingPhase(snapshot);
  if (phase !== 'rendering') {
    return phase === undefined ? undefined : 'starting';
  }
  if (isDefaultViewOwed(snapshot.context)) {
    return 'viewing';
  }
  return bundlingPhases.has(snapshot.context.renderPhase) ? 'bundling' : 'evaluating';
};

/** Select the canonical issues for the latest failed CAD result without allocating a derived view model. */
export const selectCadFailureIssues = (snapshot: CadSnapshot): readonly KernelIssue[] | undefined => {
  if (snapshot.context.latestRenderingOutcome === 'failure') {
    return selectIssuesByPrecedence(snapshot.context, [snapshot.context.entryPath, '__render__', '__connection__']);
  }
  if (!snapshot.hasTag('cad-runtime-error')) {
    return undefined;
  }
  return selectIssuesByPrecedence(snapshot.context, ['__connection__', snapshot.context.entryPath, '__render__']);
};

/**
 * The phase a viewer shows while the CAD actor is busy, or `undefined` when it is not.
 *
 * A drag sample renders under the same tag but is a live preview, not a load, so it shows no phase.
 */
export const selectCadLoadingPhase = (snapshot: CadSnapshot): 'buffering' | 'connecting' | 'rendering' | undefined => {
  if (!snapshot.hasTag('cad-loading')) {
    return undefined;
  }
  if (snapshot.matches('connecting') || snapshot.matches('replacingWorker')) {
    return 'connecting';
  }
  if (snapshot.context.parameterRender?.kind === 'scrub') {
    return undefined;
  }
  return snapshot.matches('buffering') ? 'buffering' : 'rendering';
};

/** Select one entry's kernel issues. A factory because the entry path is the caller's, not the machine's. */
export const selectCadEntryIssues =
  (entryPath: string) =>
  (snapshot: CadSnapshot): readonly KernelIssue[] | undefined =>
    snapshot.context.kernelIssues.get(entryPath);

export const selectCadOperationTimeout = (snapshot: CadSnapshot): number => snapshot.context.operationTimeout;
/** The kernel evaluate options the unit asks for. */
export const selectCadEvaluateOptions = (snapshot: CadSnapshot): Record<string, unknown> =>
  snapshot.context.evaluateOptions;

export const selectCadRendering = (snapshot: CadSnapshot): Rendering | undefined => snapshot.context.rendering;
export const selectCadGpuIssues = (snapshot: CadSnapshot): readonly KernelIssue[] => snapshot.context.gpuIssues;
export const selectCadFieldPreview = ({ context }: CadSnapshot): FieldPreview | undefined =>
  isTablePreview(context.preview) ? undefined : context.preview;
/** The words a table's program computed for the drag in hand: an unconfirmed picture, never the model. */
export const selectCadTablePreview = ({ context }: CadSnapshot): TablePreview | undefined =>
  isTablePreview(context.preview) && !isEstimate(context.preview) ? context.preview : undefined;
/** Whether the drag in hand can have a picture between the kernel's answers, so the unit wants every sample of it. */
export const selectCadHasAnchors = ({ context }: CadSnapshot): boolean =>
  context.parameterLane.anchors.builds.length > 0;
/** The preview one pane draws: none once its own next table is on screen, whatever the panes beside it still show. */
export const selectCadPanePreview = (snapshot: CadSnapshot, viewer: string): TablePreview | undefined => {
  const { preview } = snapshot.context;
  return isTablePreview(preview) && panesOfPreview(snapshot.context.parameterLane, preview).includes(viewer)
    ? preview
    : undefined;
};
/**
 * Whether a preview is a drag no one has committed: a capture taken now would pass it off as the model (I3). An estimate
 * is no model even once its value is committed.
 */
export const isUncommittedPreview = (preview: TablePreview | undefined): boolean =>
  preview !== undefined && (preview.isReleased !== true || isEstimate(preview));
/** Whether a pane has reported a BRep table, so a drag sample carries what the program lane reads. */
export const selectCadHasTable = ({ context }: CadSnapshot): boolean =>
  Object.keys(context.parameterLane.shown).length > 0;
/**
 * Whether a pane has yet to show the table of the drag's last sample. The unit is idle once its default view is drawn, and
 * another kernel run would end the pane's own view of this one: a pointer that keeps moving would seldom give it a table.
 */
export const selectIsTableOwed = ({ context }: CadSnapshot): boolean => {
  const { evaluation, parameterRender, shownTables } = context;
  return (
    parameterRender?.kind === 'scrub' &&
    evaluation?.success === true &&
    evaluation.transient &&
    Object.values(shownTables).some((evaluationId) => evaluationId !== evaluation.id)
  );
};
/**
 * Whether a rendering that has come for a pane is late: a sample's table, after the unit's next answer, in a pane that
 * draws a program's step made after that sample was sent. It would take the step's place until a newer table comes. One
 * that is newer than the step is not late, or a drag past a guard would stand still where tables load slower than the
 * kernel builds. Without a step any table is the best picture there is.
 */
export const selectCadIsTableLate =
  (viewer: string, { transient, evaluationId }: Pick<Rendering, 'transient' | 'evaluationId'>) =>
  (snapshot: CadSnapshot): boolean => {
    const { evaluation, preview } = snapshot.context;
    return (
      transient &&
      evaluationId !== evaluation?.id &&
      isTablePreview(preview) &&
      !isEstimate(preview) &&
      preview.laterBuilds?.includes(evaluationId) !== true &&
      selectCadPanePreview(snapshot, viewer) !== undefined
    );
  };
/** What the second request answered for a pane's table, if anything yet. */
export const selectCadTableAnswer =
  (request: TableRequest) =>
  ({ context }: CadSnapshot): ParameterLane['answers'][string] | undefined =>
    context.parameterLane.answers[tableRequestKey(request)];
/**
 * What a drag of each parameter does now and why, by JSON pointer; empty while no pane is on a table view. `record` is
 * the one a drag's samples carry; pass the same object while it has not changed.
 */
export const selectCadParameterLevels = (snapshot: CadSnapshot, record: TableSample['record']): ParameterLevels => {
  const { context } = snapshot;
  return currentLevels(context.parameterLane, {
    viewers: Object.keys(context.edgeViewers),
    defaults: context.parameterManifest?.defaults ?? {},
    record,
    isKernelDrag: isKernelDrag(context),
    // `error` hears no drag sample.
    isFailed: snapshot.matches('error'),
  });
};
/** The lane that answered the last drag step where a program could have, and why it was the kernel's. */
export const selectCadParameterLaneStep = ({ context }: CadSnapshot): ParameterLaneStep | undefined =>
  context.parameterLane.step;
/**
 * The committed rendering when it is a field, whose uniform parameters preview without a kernel run (WP-05). It reads
 * the media type alone, because a selector runs on every snapshot; whether a sample fits the slots is
 * {@link isKernelFreeSample}'s question.
 */
const selectCadFieldRendering = (snapshot: CadSnapshot): Rendering | undefined => {
  const { rendering } = snapshot.context;
  return rendering?.success === true &&
    !rendering.transient &&
    rendering.artifact.mimeType === 'model/vnd.tau.field+json'
    ? rendering
    : undefined;
};
/**
 * Whether a drag sample would be drawn with no kernel run: a field's slots hold every changed value as written (no
 * unit text, an integer for an integer slot), or the program of the table on screen answers it.
 */
export const isKernelFreeSample = ({ context }: CadSnapshot, sample: TableSample): boolean =>
  'preview' in planScrub(context, sample);
/**
 * Whether a drag sample is held rather than sent to the kernel: the program of the build in hand would draw it, and only
 * that program's arrival or a check is missing. A drag the kernel already answers does not pause for a check.
 */
export const isSampleAwaitingProgram = (snapshot: CadSnapshot, sample: TableSample): boolean => {
  const { context } = snapshot;
  const facts = waitFacts(context);
  return isSampleHeld({
    awaited: isWaitOver(context) ? undefined : awaitedByLane(context.parameterLane, facts),
    isScrubbed: context.parameterRender?.kind === 'scrub',
    isDrawn: () => isKernelFreeSample(snapshot, sample),
    isDrawExpected: () => isDrawExpected(context.parameterLane, sample, facts),
  });
};
/** Whether some drag samples of this unit may need no kernel: what it shows is a field, or a table with its program. */
export const selectCadHasKernelFreeLane = (snapshot: CadSnapshot): boolean => {
  const { shown, program } = snapshot.context.parameterLane;
  return (
    selectCadFieldRendering(snapshot) !== undefined ||
    (program !== undefined && Object.values(shown).some(({ content }) => content === program.content))
  );
};
export const selectCadEvaluation = (snapshot: CadSnapshot): Evaluation | undefined => snapshot.context.evaluation;
export const selectCadDocument = (snapshot: CadSnapshot): RuntimeDocument | undefined => snapshot.context.document;
export const selectCadUnits = (snapshot: CadSnapshot): CadContext['units'] => snapshot.context.units;
export const selectCadKernelClient = (snapshot: CadSnapshot): AppRuntimeClient | undefined =>
  snapshot.context.kernelClient;
export const selectIsCadLoading = (snapshot: CadSnapshot): boolean => snapshot.hasTag('cad-loading');

/** Capabilities advertised by the connected runtime. */
export const selectCadCapabilities = (snapshot: CadSnapshot): AppCapabilitiesManifest | undefined =>
  snapshot.context.capabilities;
/** Kernel owning the current document description. */
export const selectCadActiveKernelId = (snapshot: CadSnapshot): string | undefined => snapshot.context.activeKernelId;
