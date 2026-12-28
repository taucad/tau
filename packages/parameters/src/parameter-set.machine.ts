import { parameterRequestIdSchema } from '@taucad/project-core/parameter-request-id';
import type { ParameterRequestId } from '@taucad/project-core/parameter-request-id';
import { createActor, createCallbackLogic, createAsyncLogic, setup, types } from 'xstate';
import type { ActorRefFrom, EnqueueObject } from 'xstate';
import { parameterEntryPath } from '@taucad/types';
import type { CheckedFileWrite, CheckedFileWriteResult, JSONValue } from '@taucad/types';
import { commitParameterChange, loadParameterSnapshot } from '#authority.js';
import type { ParameterAuthority } from '#authority.js';
import { eventSchemas } from '#machine-schemas.js';
import type { ParameterManifest, ParameterResolutionOptions } from '#manifest.js';
import { fieldValue, planParameterChange } from '#planning.js';
import { changedFieldPointers, sameValue, setPointer } from '#values.js';
import type { ParameterChange } from '#planning.js';
import { sameRecordBytes } from '#record.js';
import type { ParameterSnapshot } from '#snapshot.js';
import { sameRequestDelivery, validRequestShape, validTarget } from '#request.js';
import type {
  ParameterSetOutcome,
  ParameterSetRequest,
  ParameterSetRequestBase,
  ParameterSetTarget,
  ParameterSetPlanResult,
} from '#types.js';

/** Input for the one actor that sequences edits to a parameter target. @public */
export type ParameterSetMachineInput = Readonly<{
  target: ParameterSetTarget;
  resolution?: ParameterResolutionOptions;
}>;
/** Effects receive an immutable target and explicit semantic resolution options. @public */
export type ParameterSetLoadInput = ParameterSetMachineInput & Readonly<{ current?: ParameterSnapshot }>;
/** Serializable parameter workflow state; no promise map or hidden evidence cache. @public */
export type ParameterSetMachineContext = ParameterSetMachineInput &
  Readonly<{
    current?: ParameterSnapshot;
    active?: ParameterSetRequest;
    activeBase?: ParameterSetRequestBase;
    /** Bounded FIFO; a final displaces any queued edit for its field, a transient only a transient. */
    pending: readonly ParameterSetRequest[];
    carriedBases: Readonly<Record<string, ParameterSetRequestBase>>;
    /**
     * Per field, the editor whose value edit last committed here and the value it left. An editor's own
     * write is never a conflict for that editor's next edit of the field.
     */
    lineage: Readonly<Record<string, ParameterFieldLineage>>;
    change?: Extract<ParameterChange, { status: 'prepared' }>;
    outcome?: ParameterSetOutcome;
    refresh?: 'record' | 'manifest';
    closing: boolean;
    attempts: number;
    diagnostic?: Readonly<{ code: string; message: string }>;
  }>;
/** The editor whose value edit last committed to one field, and the value that edit left. @public */
export type ParameterFieldLineage = Readonly<{ editor: string; value: JSONValue }>;
/** Commands and authority notifications for one fixed target. @public */
export type ParameterSetMachineEvent =
  | Readonly<{ type: 'submit'; request: ParameterSetRequest }>
  | Readonly<{ type: 'resolve'; resolution?: ParameterResolutionOptions }>
  | Readonly<{ type: 'watch.changed' }>
  /** `code` names why observation ended; without one the diagnostic is `WATCH_FAILED`. */
  | Readonly<{ type: 'watch.error'; message: string; code?: WatchFailureCode }>
  | Readonly<{ type: 'confirm'; requestId: ParameterRequestId; fingerprint: string }>
  | Readonly<{ type: 'cancel'; requestId: ParameterRequestId }>
  | Readonly<{ type: 'close'; invalidDrafts?: readonly string[] }>;
/** Why a host's observation of the sidecar failed; `WATCH_RESET` (events lost) re-arms and reloads instead of disconnecting. @public */
export type WatchFailureCode = 'WATCH_FAILED' | 'WATCH_RESET' | 'WATCH_CLOSED';
/** Native command results remain observable even across immediate state transitions. @public */
export type ParameterSetEmission =
  | Readonly<{
      type: 'settled';
      outcome: ParameterSetOutcome;
      request: ParameterSetRequest;
      /** Authority identity when the command settled, so a rejected editor can adopt it. */
      current?: ParameterSetRequest['expected'];
    }>
  /** A confirm or cancel that names no command this actor holds; never a settlement of a submitted request. */
  | Readonly<{ type: 'command-rejected'; outcome: Extract<ParameterSetOutcome, { status: 'rejected' }> }>
  | Readonly<{ type: 'loaded'; current: ParameterSnapshot }>
  | Readonly<{
      type: 'confirmation-required';
      requestId: ParameterRequestId;
      fingerprint: string;
      confirmation: Extract<ParameterSetPlanResult, { status: 'confirmation-required' }>;
    }>
  | Readonly<{ type: 'closed' }>
  | Readonly<{ type: 'close-blocked'; invalidDrafts: readonly string[] }>;

const loadParameterSet = createAsyncLogic<ParameterSnapshot, ParameterSetLoadInput>({
  run: async () => {
    throw new Error('loadParameterSet actor not provided');
  },
});
const commitParameterSet = createAsyncLogic<CheckedFileWriteResult, Extract<ParameterChange, { status: 'prepared' }>>({
  run: async () => {
    throw new Error('commitParameterSet actor not provided');
  },
});
const observeParameterSet = createCallbackLogic<ParameterSetMachineEvent, ParameterSetTarget>(() => () => undefined);
const planParameterSet = createAsyncLogic<
  ParameterChange,
  Readonly<{ current: ParameterSnapshot; request: ParameterSetRequest }>
>({ run: async ({ input }) => planParameterChange(input) });
type ParameterSetActorMap = Readonly<{
  loadParameterSet: typeof loadParameterSet;
  commitParameterSet: typeof commitParameterSet;
  observeParameterSet: typeof observeParameterSet;
  planParameterSet: typeof planParameterSet;
}>;
const rejected = (requestId: ParameterRequestId, code: string, message: string): ParameterSetOutcome => ({
  status: 'rejected',
  requestId,
  code,
  message,
});
/* A request the owner cannot read is still answered: under its own id when that much is readable. */
const unreadableRequestId = parameterRequestIdSchema.parse('unknown');
const submittedId = (request: unknown): ParameterRequestId =>
  typeof request === 'object' && request !== null && 'requestId' in request
    ? (parameterRequestIdSchema.safeParse(request.requestId).data ?? unreadableRequestId)
    : unreadableRequestId;
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Parameter operation failed.';
const errorDiagnostic = (
  error: unknown,
  fallback = 'RESOLUTION_FAILED',
): Readonly<{ code: string; message: string }> => ({
  code: typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : fallback,
  message: errorMessage(error),
});
// Pending commands beyond this bound are refused `BUSY` with the editor's draft intact. Newer
// commands for the same field displace older queued ones, so a burst never needs a deep queue.
const pendingLimit = 8;
// Commands for the same field (or the same group operation) displace each other while queued.
const fieldKey = (group: string, pointer: string): string => JSON.stringify(['value', group, pointer]);
const pressureKey = (request: ParameterSetRequest): string => {
  const { operation } = request;
  switch (operation.kind) {
    case 'native-value':
    case 'unit-value': {
      return fieldKey(operation.group, operation.pointer);
    }
    default: {
      return JSON.stringify([operation.kind, operation.group]);
    }
  }
};
/**
 * Index of the queued command a new one replaces, or -1 to append. A queued command has not been
 * planned or written. A final supersedes any queued value edit for its field; a transient only
 * supersedes another transient, so a drag sample never drops a queued release.
 */
const displacedIndex = (pending: readonly ParameterSetRequest[], request: ParameterSetRequest): number => {
  const index = pending.findLastIndex((item) => pressureKey(item) === pressureKey(request));
  if (index === -1) {
    return -1;
  }
  const valueEdit = request.operation.kind === 'native-value' || request.operation.kind === 'unit-value';
  if (valueEdit && request.pressure === 'final') {
    return index;
  }
  return pending[index]!.pressure === 'transient' ? index : -1;
};
const canonicalResolution = (resolution: ParameterResolutionOptions | undefined): string => {
  const { mode, ...rest } = resolution ?? {};
  return JSON.stringify(
    Object.entries(mode === 'declared-only' ? { ...rest, mode } : rest).toSorted(([left], [right]) =>
      left.localeCompare(right),
    ),
  );
};
const cancelledSettlement = (request: ParameterSetRequest): ParameterSetEmission => ({
  type: 'settled',
  request,
  outcome: { status: 'cancelled-before-apply', requestId: request.requestId },
});
/**
 * Settle an uncertain checked write by reading the record back. Equal to the bytes we meant to
 * write, the intended state holds; still equal to the bytes we planned from, the write never
 * landed; anything else is a foreign write over an unknown outcome.
 */
const recoveredOutcome = (
  context: ParameterSetMachineContext,
  reloaded: ParameterSnapshot,
): Extract<ParameterSetOutcome, { status: 'committed' | 'known-not-applied-failure' | 'indeterminate' }> => {
  const { requestId } = context.active!;
  const change = context.change!;
  if (sameRecordBytes(reloaded.bytes, change.write.data)) {
    return { status: 'committed', requestId, revision: reloaded.identity, write: 'reconciled' };
  }
  if (sameRecordBytes(reloaded.bytes, change.write.preconditions[0]?.expected ?? null)) {
    return {
      status: 'known-not-applied-failure',
      requestId,
      code: 'WRITE_FAILED',
      message: 'The parameter record still holds the bytes this change was planned from.',
    };
  }
  return {
    status: 'indeterminate',
    requestId,
    code: 'UNKNOWN_APPLICATION',
    message: 'The parameter record holds bytes this actor did not write; the write outcome is unknown.',
  };
};

const knownRefusal = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'applicationState' in error &&
  error.applicationState === 'known-not-applied';

type ParameterSetEnqueue = EnqueueObject<ParameterSetMachineEvent, ParameterSetEmission>;
type ParameterSetPatch = Partial<ParameterSetMachineContext>;
type Submit = Extract<ParameterSetMachineEvent, { type: 'submit' }>;
type Close = Extract<ParameterSetMachineEvent, { type: 'close' }>;
type Resolve = Extract<ParameterSetMachineEvent, { type: 'resolve' }>;
type Cancel = Extract<ParameterSetMachineEvent, { type: 'cancel' }>;
type WatchError = Extract<ParameterSetMachineEvent, { type: 'watch.error' }>;

const isUncertain = (context: ParameterSetMachineContext): boolean =>
  context.outcome?.status === 'indeterminate' && context.outcome.code === 'RECOVERY_FAILED';
const isInvalidClose = (event: Close): boolean => (event.invalidDrafts?.length ?? 0) > 0;
const isSameResolution = (context: ParameterSetMachineContext, event: Resolve): boolean =>
  canonicalResolution(event.resolution) === canonicalResolution(context.resolution);
const isSameDelivery = (context: ParameterSetMachineContext, request: ParameterSetRequest): boolean =>
  [context.active, ...context.pending].some((queued) => queued !== undefined && sameRequestDelivery(queued, request));
const isCollision = (context: ParameterSetMachineContext, request: ParameterSetRequest): boolean =>
  [context.active, ...context.pending].some((queued) => queued?.requestId === request.requestId);
const isQueueAvailable = (context: ParameterSetMachineContext, request: ParameterSetRequest): boolean =>
  !context.closing &&
  validRequestShape(request) &&
  (context.pending.length < pendingLimit || displacedIndex(context.pending, request) !== -1);
const isConfirmed = (
  context: ParameterSetMachineContext,
  event: Extract<ParameterSetMachineEvent, { type: 'confirm' }>,
) =>
  context.active?.requestId === event.requestId && context.change?.confirmation?.planFingerprint === event.fingerprint;

const accept = (request: ParameterSetRequest): ParameterSetPatch => ({
  active: structuredClone(request),
  activeBase: undefined,
  attempts: 0,
  outcome: undefined,
});

const queue = (
  context: ParameterSetMachineContext,
  request: ParameterSetRequest,
  enq: ParameterSetEnqueue,
): ParameterSetPatch => {
  const index = displacedIndex(context.pending, request);
  if (index === -1) {
    return { pending: [...context.pending, structuredClone(request)] };
  }
  const displaced = context.pending[index]!;
  const carriedBase = context.carriedBases[displaced.requestId] ?? displaced.base ?? request.base;
  const carriedBases = { ...context.carriedBases };
  Reflect.deleteProperty(carriedBases, displaced.requestId);
  if (carriedBase !== undefined) {
    carriedBases[request.requestId] = carriedBase;
  }
  enq.emit(cancelledSettlement(displaced));
  return { pending: context.pending.with(index, structuredClone(request)), carriedBases };
};

const dequeue = (context: ParameterSetMachineContext): ParameterSetPatch => {
  const active = context.pending[0];
  const carriedBases = { ...context.carriedBases };
  const activeBase = active === undefined ? undefined : carriedBases[active.requestId];
  if (active !== undefined) {
    Reflect.deleteProperty(carriedBases, active.requestId);
  }
  return {
    active,
    activeBase,
    pending: context.pending.slice(1),
    carriedBases,
    attempts: 0,
    outcome: undefined,
  };
};

const isValueEdit = (
  request: ParameterSetRequest,
): request is ParameterSetRequest & { operation: Extract<ParameterSetRequest['operation'], { pointer: string }> } =>
  request.operation.kind === 'native-value' || request.operation.kind === 'unit-value';

/**
 * The base the active command was submitted with, or the one a command it displaced carried. A carried
 * base keeps the value and binding the displaced edit was made from, but the write is the active
 * command's own, so its editor is the active command's.
 */
const activeRequestBase = (context: ParameterSetMachineContext): ParameterSetRequestBase | undefined => {
  const carried = context.activeBase;
  if (carried === undefined) {
    return context.active?.base;
  }
  const { editor: _carriedEditor, ...rest } = carried;
  const editor = context.active?.base?.editor;
  return editor === undefined ? rest : { ...rest, editor };
};

type GroupEdit = Extract<ParameterSetRequest['operation'], { kind: 'replace-group-values' }>;

/** Whether the field still holds what `editor` last committed to it, and that value. */
const ownValue = (
  context: ParameterSetMachineContext,
  field: Readonly<{ group: string; pointer: string; editor: string }>,
): Readonly<{ value: ParameterFieldLineage['value'] }> | undefined => {
  const own = context.lineage[fieldKey(field.group, field.pointer)];
  return own?.editor === field.editor && sameValue(fieldValue(context.current!, field.group, field.pointer), own.value)
    ? { value: own.value }
    : undefined;
};

/**
 * A group edit carries one base for every field. For each field it changes that still holds the
 * editor's own last write, that write is the field's base, exactly as for a single-field edit.
 */
const plannedGroupEdit = (context: ParameterSetMachineContext, operation: GroupEdit): GroupEdit => {
  const { base, editor, group, values } = operation;
  if (base === undefined || editor === undefined) {
    return operation;
  }
  let rebased = base;
  for (const pointer of changedFieldPointers(base, values)) {
    const own = ownValue(context, { group, pointer, editor });
    if (own !== undefined) {
      rebased = setPointer(rebased, pointer, own.value);
    }
  }
  return { ...operation, base: rebased };
};

/**
 * The request the planner checks. When the field still holds what the same editor last committed to
 * it, that value is the base: the editor built on its own write, whatever its view showed. The view
 * reads the authority through a deferred projection, so the base it sends can trail its own commits.
 */
const plannedRequest = (context: ParameterSetMachineContext): ParameterSetRequest => {
  const request = context.active!;
  const { operation } = request;
  if (operation.kind === 'replace-group-values') {
    return { ...request, operation: plannedGroupEdit(context, operation) };
  }
  const base = activeRequestBase(context);
  if (base?.editor === undefined || !isValueEdit(request)) {
    return base === undefined ? request : { ...request, base };
  }
  const own = ownValue(context, {
    group: request.operation.group,
    pointer: request.operation.pointer,
    editor: base.editor,
  });
  return { ...request, base: own === undefined ? base : { ...base, value: own.value } };
};

/** Record who last wrote each field a committed edit changed; an edit without an editor leaves no lineage. */
const recordLineage = (context: ParameterSetMachineContext): ParameterSetPatch => {
  const request = context.active;
  const { current } = context;
  if (request === undefined || context.outcome?.status !== 'committed' || current === undefined) {
    return {};
  }
  const { operation } = request;
  const written = isValueEdit(request)
    ? {
        group: request.operation.group,
        pointers: [request.operation.pointer],
        editor: activeRequestBase(context)?.editor,
      }
    : operation.kind === 'replace-group-values' && operation.base !== undefined
      ? {
          group: operation.group,
          pointers: changedFieldPointers(operation.base, operation.values),
          editor: operation.editor,
        }
      : undefined;
  if (written === undefined) {
    return {};
  }
  const lineage = { ...context.lineage };
  for (const pointer of written.pointers) {
    const key = fieldKey(written.group, pointer);
    const value = fieldValue(current, written.group, pointer);
    if (written.editor === undefined || value === undefined) {
      Reflect.deleteProperty(lineage, key);
    } else {
      lineage[key] = { editor: written.editor, value };
    }
  }
  return { lineage };
};

const clear = (context: ParameterSetMachineContext): ParameterSetPatch =>
  isUncertain(context) ? {} : { active: undefined, activeBase: undefined, attempts: 0, change: undefined };

/** Leave the uncertain lockout: the command already settled, so only the stale evidence goes. */
const clearUncertain = {
  active: undefined,
  activeBase: undefined,
  attempts: 0,
  change: undefined,
  outcome: undefined,
} satisfies ParameterSetPatch;

const refresh = (context: ParameterSetMachineContext): ParameterSetPatch => ({ refresh: context.refresh ?? 'record' });

const resolve = (event: Resolve): ParameterSetPatch => ({ refresh: 'manifest', resolution: event.resolution });

const closing = (context: ParameterSetMachineContext, enq: ParameterSetEnqueue): ParameterSetPatch => {
  for (const request of context.pending) {
    enq.emit(cancelledSettlement(request));
  }
  return { closing: true, pending: [], carriedBases: {} };
};

const cancelPending = (
  context: ParameterSetMachineContext,
  event: Cancel,
  enq: ParameterSetEnqueue,
): ParameterSetPatch => {
  const index = context.pending.findIndex((request) => request.requestId === event.requestId);
  if (index !== -1) {
    enq.emit(cancelledSettlement(context.pending[index]!));
    const carriedBases = { ...context.carriedBases };
    Reflect.deleteProperty(carriedBases, context.pending[index]!.requestId);
    return { pending: context.pending.toSpliced(index, 1), carriedBases };
  }
  if (context.active?.requestId !== event.requestId) {
    enq.emit({
      type: 'command-rejected',
      outcome: {
        status: 'rejected',
        requestId: event.requestId,
        code: 'UNKNOWN_REQUEST',
        message: 'No matching parameter operation is pending.',
      },
    });
  }
  return {};
};

const failPending = (context: ParameterSetMachineContext, enq: ParameterSetEnqueue): ParameterSetPatch => {
  for (const request of context.pending) {
    enq.emit({
      type: 'settled',
      request,
      outcome: rejected(request.requestId, 'LOAD_FAILED', 'Parameter authority could not be loaded.'),
    });
  }
  return context.pending.length > 0 ? { pending: [], carriedBases: {} } : {};
};

const cancelled = (context: ParameterSetMachineContext): ParameterSetPatch => ({
  outcome: { status: 'cancelled-before-apply', requestId: context.active!.requestId },
});

const emitOutcome = (context: ParameterSetMachineContext, enq: ParameterSetEnqueue): void => {
  enq.emit({
    type: 'settled',
    request: context.active!,
    outcome: context.outcome!,
    ...(context.current === undefined ? {} : { current: context.current.identity }),
  });
};

const refuseSubmission = (
  enq: ParameterSetEnqueue,
  event: Submit,
  refusal: Readonly<{ code: string; message: string }>,
): void => {
  enq.emit({
    type: 'settled',
    request: event.request,
    outcome: rejected(submittedId(event.request), refusal.code, refusal.message),
  });
};

const refuseInvalid = (enq: ParameterSetEnqueue, event: Submit): void => {
  refuseSubmission(enq, event, { code: 'INVALID_REQUEST', message: 'Invalid parameter command.' });
};

const blockClose = (enq: ParameterSetEnqueue, event: Close): void => {
  enq.emit({ type: 'close-blocked', invalidDrafts: event.invalidDrafts ?? [] });
};

/* A close with invalid drafts is refused where it stands; any other close drains the queue and leaves for `target`. */
const closeTo =
  (target: string) =>
  ({ context, event }: Readonly<{ context: ParameterSetMachineContext; event: Close }>, enq: ParameterSetEnqueue) => {
    if (isInvalidClose(event)) {
      blockClose(enq, event);
      return {};
    }
    return { target, context: closing(context, enq) };
  };

const watchFailed = ({
  message,
  code = 'WATCH_FAILED',
}: WatchError): Readonly<{ code: WatchFailureCode; message: string }> => ({
  code,
  message,
});
const watchFailureCodes: ReadonlySet<string> = new Set<WatchFailureCode>([
  'WATCH_FAILED',
  'WATCH_RESET',
  'WATCH_CLOSED',
]);

/*
 * A reset only says sidecar events were lost while the watch went on: re-arm it and reload, keeping any command not
 * yet written, which is planned again against the fresh record. Every other watch failure disconnects.
 */
const isWatchReset = (event: WatchError): boolean => event.code === 'WATCH_RESET';
const rearm = { target: '#parameter-set.open', reenter: true } as const;
const watchErrorTo = ({ event }: Readonly<{ event: WatchError }>) =>
  isWatchReset(event) ? rearm : { target: 'disconnected', context: { diagnostic: watchFailed(event) } };

/* A command not yet written, overtaken by a new semantic context. */
const staleManifest = (context: ParameterSetMachineContext): ParameterSetPatch => ({
  outcome: rejected(context.active!.requestId, 'STALE_MANIFEST', 'Semantic context changed before commit.'),
});

/* A command not yet written, overtaken by a failed observation. */
const disconnectedBeforeCommit = (context: ParameterSetMachineContext, event: WatchError): ParameterSetPatch => ({
  diagnostic: watchFailed(event),
  outcome: rejected(context.active!.requestId, 'DISCONNECTED', 'Authority observation failed before commit.'),
});

/* The verbs `planning` and `confirmation` share: nothing has been written yet. */
const unwrittenCommandHandlers = {
  cancel: (
    { context, event }: Readonly<{ context: ParameterSetMachineContext; event: Cancel }>,
    enq: ParameterSetEnqueue,
  ) =>
    context.active?.requestId === event.requestId
      ? { target: 'settled', context: cancelled(context) }
      : { context: cancelPending(context, event, enq) },
  close: (
    { context, event }: Readonly<{ context: ParameterSetMachineContext; event: Close }>,
    enq: ParameterSetEnqueue,
  ) => {
    if (isInvalidClose(event)) {
      blockClose(enq, event);
      return {};
    }
    const drained = closing(context, enq);
    return { target: 'settled', context: { ...drained, ...cancelled({ ...context, ...drained }) } };
  },
  resolve: ({ context, event }: Readonly<{ context: ParameterSetMachineContext; event: Resolve }>) => {
    if (isSameResolution(context, event)) {
      return {};
    }
    const resolved = { ...context, ...resolve(event) };
    return { target: 'settled', context: { ...resolve(event), ...staleManifest(resolved) } };
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- XState event name
  'watch.error': ({
    context,
    event,
  }: Readonly<{
    context: ParameterSetMachineContext;
    event: Extract<ParameterSetMachineEvent, { type: 'watch.error' }>;
  }>) =>
    isWatchReset(event)
      ? rearm
      : { target: 'settled', context: { ...refresh(context), ...disconnectedBeforeCommit(context, event) } },
};

const parameterSetMachineDefinition = setup({
  schemas: {
    context: types<ParameterSetMachineContext>(),
    input: types<ParameterSetMachineInput>(),
    events: eventSchemas<ParameterSetMachineEvent>(),
    emitted: eventSchemas<ParameterSetEmission>(),
  },
  actors: { loadParameterSet, commitParameterSet, observeParameterSet, planParameterSet },
}).createMachine({
  id: 'parameter-set',
  context: ({ input }) => ({
    ...input,
    pending: [],
    carriedBases: {},
    lineage: {},
    refresh: undefined,
    closing: false,
    attempts: 0,
  }),
  initial: 'validating',
  states: {
    validating: {
      always: ({ context }) => (validTarget(context.target) ? { target: 'open' } : { target: 'invalidInput' }),
    },
    invalidInput: { type: 'final' },
    open: {
      invoke: { src: 'observeParameterSet', input: ({ context }) => context.target },
      initial: 'loading',
      on: {
        submit: ({ context, event }, enq) => {
          if (!validRequestShape(event.request)) {
            refuseInvalid(enq, event);
            return {};
          }
          if (isSameDelivery(context, event.request)) {
            return {};
          }
          if (isCollision(context, event.request)) {
            refuseSubmission(enq, event, {
              code: 'REQUEST_ID_COLLISION',
              message: 'Request ID was reused with different content.',
            });
            return {};
          }
          if (isQueueAvailable(context, event.request)) {
            return { context: queue(context, event.request, enq) };
          }
          refuseSubmission(enq, event, { code: 'BUSY', message: 'A parameter command is already pending.' });
          return {};
        },
        resolve: ({ context, event }) =>
          isSameResolution(context, event) ? { context: refresh(context) } : { context: resolve(event) },
        'watch.changed': { context: ({ context }) => refresh(context) },
        'watch.error': {
          context: ({ event }) => ({ diagnostic: watchFailed(event), refresh: 'manifest' }),
        },
        close: ({ context, event }, enq) => {
          if (isInvalidClose(event)) {
            blockClose(enq, event);
            return {};
          }
          return { context: closing(context, enq) };
        },
        cancel: ({ context, event }, enq) => ({ context: cancelPending(context, event, enq) }),
        confirm: ({ event }, enq) => {
          enq.emit({
            type: 'command-rejected',
            outcome: {
              status: 'rejected',
              requestId: event.requestId,
              code: 'STALE_PLAN',
              message: 'No matching confirmation is pending.',
            },
          });
          return {};
        },
      },
      states: {
        loading: {
          entry: () => ({ context: { refresh: undefined } }),
          invoke: {
            src: 'loadParameterSet',
            input: ({ context }) => ({ target: context.target, resolution: context.resolution }),
            onDone: ({ event }, enq) => {
              enq.emit({ type: 'loaded', current: event.output });
              return { target: 'route', context: { current: event.output, diagnostic: undefined } };
            },
            onError: ({ context, event }, enq) => ({
              target: 'disconnected',
              context: { ...failPending(context, enq), diagnostic: errorDiagnostic(event.error) },
            }),
          },
          on: {
            'watch.error': watchErrorTo,
            resolve: ({ context, event }) =>
              isSameResolution(context, event) ? {} : { target: 'loading', reenter: true, context: resolve(event) },
            close: closeTo('#parameter-set.closed'),
          },
        },
        refreshing: {
          entry: () => ({ context: { refresh: undefined } }),
          invoke: {
            src: 'loadParameterSet',
            input: ({ context }) => ({
              target: context.target,
              resolution: context.resolution,
              current: context.current,
            }),
            onDone: ({ context, event }, enq) => {
              const changed =
                context.current === undefined ||
                !sameRecordBytes(event.output.bytes, context.current.bytes) ||
                event.output.identity.manifestRevision !== context.current.identity.manifestRevision;
              if (!changed) {
                return { target: 'route', context: { diagnostic: undefined } };
              }
              enq.emit({ type: 'loaded', current: event.output });
              return { target: 'route', context: { current: event.output, diagnostic: undefined } };
            },
            onError: ({ context, event }, enq) => ({
              target: 'disconnected',
              context: { ...failPending(context, enq), diagnostic: errorDiagnostic(event.error) },
            }),
          },
          on: {
            'watch.error': watchErrorTo,
            resolve: ({ context, event }) =>
              isSameResolution(context, event) ? {} : { target: 'loading', context: resolve(event) },
            close: closeTo('#parameter-set.closed'),
          },
        },
        route: {
          always: ({ context }) => {
            if (isUncertain(context)) {
              return { target: 'uncertain' };
            }
            if (context.closing) {
              return { target: '#parameter-set.closed' };
            }
            /* A reset that arrived while a write was in flight re-arms once the write has settled. */
            if (context.diagnostic?.code === 'WATCH_RESET') {
              return { ...rearm, context: { diagnostic: undefined } };
            }
            if (watchFailureCodes.has(context.diagnostic?.code ?? '')) {
              return { target: 'disconnected' };
            }
            if (context.refresh === 'manifest') {
              return { target: 'loading' };
            }
            if (context.refresh !== undefined) {
              return { target: 'refreshing' };
            }
            // A command an authority change interrupted is re-planned against the fresh record,
            // never rejected: only `base` decides whether the field itself moved under it.
            if (context.active !== undefined) {
              return { target: 'planning' };
            }
            if (context.pending.length > 0) {
              return { target: 'planning', context: dequeue(context) };
            }
            return { target: 'ready' };
          },
        },
        ready: {
          on: {
            submit: ({ event }, enq) => {
              if (validRequestShape(event.request)) {
                return { target: 'planning', context: accept(event.request) };
              }
              refuseInvalid(enq, event);
              return {};
            },
            resolve: ({ context, event }) =>
              isSameResolution(context, event)
                ? { target: 'refreshing' }
                : { target: 'loading', context: resolve(event) },
            'watch.changed': { target: 'refreshing' },
            'watch.error': watchErrorTo,
            close: closeTo('#parameter-set.closed'),
          },
        },
        planning: {
          invoke: {
            src: 'planParameterSet',
            input: ({ context }) => ({ current: context.current!, request: plannedRequest(context) }),
            onDone: ({ context, event }) => {
              const plan = event.output;
              switch (plan.status) {
                case 'rejected': {
                  return {
                    target: 'settled',
                    context: { outcome: rejected(context.active!.requestId, plan.code, plan.message) },
                  };
                }
                case 'unchanged': {
                  return {
                    target: 'settled',
                    context: {
                      outcome: {
                        status: 'committed',
                        requestId: context.active!.requestId,
                        revision: context.current!.identity,
                        write: 'durable-no-op',
                      },
                    },
                  };
                }
                default: {
                  return {
                    target: plan.confirmation === undefined ? 'applying' : 'confirmation',
                    context: { change: plan },
                  };
                }
              }
            },
            onError: {
              target: 'settled',
              context: ({ context, event }) => ({
                outcome: rejected(context.active!.requestId, 'INVALID_OPERATION', errorMessage(event.error)),
              }),
            },
          },
          on: {
            ...unwrittenCommandHandlers,
            // Re-read and plan the same command again; the write never started, so nothing is lost.
            'watch.changed': { target: 'refreshing' },
          },
        },
        confirmation: {
          entry: ({ context }, enq) => {
            enq.emit({
              type: 'confirmation-required',
              requestId: context.active!.requestId,
              fingerprint: context.change!.confirmation!.planFingerprint,
              confirmation: context.change!.confirmation!,
            });
          },
          on: {
            confirm: ({ context, event }) =>
              isConfirmed(context, event)
                ? {
                    target: 'applying',
                    context: {
                      change: { ...context.change!, confirmed: context.change!.confirmation!.planFingerprint },
                    },
                  }
                : undefined,
            ...unwrittenCommandHandlers,
            // Re-plan against the fresh record; the caller is asked to confirm the new plan instead
            // of losing the command, and the stale plan fingerprint can no longer be confirmed.
            'watch.changed': { target: 'refreshing' },
          },
        },
        applying: {
          invoke: {
            src: 'commitParameterSet',
            input: ({ context }) => context.change!,
            onDone: ({ context, event }) => {
              if (event.output.status === 'conflict') {
                return context.attempts >= 2
                  ? {
                      target: 'settled',
                      context: {
                        outcome: rejected(
                          context.active!.requestId,
                          'RECORD_CONFLICT',
                          'The parameter record changed during three checked write attempts.',
                        ),
                      },
                    }
                  : { target: 'route', context: { attempts: context.attempts + 1, refresh: 'record' } };
              }
              return {
                target: 'settled',
                context: {
                  current: context.change!.proposed,
                  outcome: {
                    status: 'committed',
                    requestId: context.active!.requestId,
                    revision: context.change!.proposed.identity,
                    write: event.output.status === 'applied' ? 'applied' : 'authority-no-op',
                  },
                },
              };
            },
            onError: ({ context, event }) =>
              knownRefusal(event.error)
                ? {
                    target: 'settled',
                    context: {
                      outcome: {
                        status: 'known-not-applied-failure',
                        requestId: context.active!.requestId,
                        ...errorDiagnostic(event.error, 'APPLY_REFUSED'),
                      },
                    },
                  }
                : { target: 'recovering' },
          },
        },
        recovering: {
          invoke: {
            src: 'loadParameterSet',
            input: ({ context }) => ({ target: context.target, resolution: context.resolution }),
            onDone: {
              target: 'settled',
              context: ({ context, event }) => ({
                current: event.output,
                refresh: undefined,
                outcome: recoveredOutcome(context, event.output),
              }),
            },
            onError: {
              target: 'settled',
              context: ({ context, event }) => ({
                outcome: {
                  status: 'indeterminate',
                  requestId: context.active!.requestId,
                  code: 'RECOVERY_FAILED',
                  message: errorMessage(event.error),
                },
              }),
            },
          },
        },
        settled: {
          entry: ({ context }, enq) => {
            emitOutcome(context, enq);
            return { context: { ...recordLineage(context), ...clear(context) } };
          },
          always: { target: 'route' },
        },
        uncertain: {
          entry: ({ context }, enq) => ({ context: { ...failPending(context, enq), closing: false } }),
          on: {
            // The command already settled as indeterminate; recovering means reloading the record
            // and accepting commands again, never settling that command a second time.
            resolve: { target: 'loading', context: ({ event }) => ({ ...resolve(event), ...clearUncertain }) },
            'watch.changed': { target: 'loading', context: clearUncertain },
            close: {
              context: {
                diagnostic: { code: 'WRITE_UNCERTAIN', message: 'The previous write outcome remains uncertain.' },
              },
            },
            submit: ({ event }, enq) => {
              refuseSubmission(enq, event, {
                code: 'WRITE_UNCERTAIN',
                message: 'Resolve the previous write outcome before submitting another command.',
              });
              return {};
            },
          },
        },
        disconnected: {
          entry: ({ context }, enq) => ({ context: failPending(context, enq) }),
          on: {
            resolve: { target: '#parameter-set.open', reenter: true, context: ({ event }) => resolve(event) },
            'watch.changed': { target: '#parameter-set.open', reenter: true },
            close: closeTo('#parameter-set.closed'),
            submit: ({ event }, enq) => {
              enq.emit({
                type: 'settled',
                request: event.request,
                outcome: rejected(event.request.requestId, 'DISCONNECTED', 'Reload parameters before submitting.'),
              });
              return {};
            },
          },
        },
      },
    },
    closed: {
      type: 'final',
      entry: ({ context }, enq) => {
        const drained = failPending(context, enq);
        enq.emit({ type: 'closed' });
        return { context: drained };
      },
    },
  },
});

type ParameterSetMachineDefinition = typeof parameterSetMachineDefinition;

/**
 * The type of {@link parameterSetMachine}, named so declarations reference it rather than inline it.
 *
 * @public
 */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type, typescript/consistent-type-definitions -- an interface, not a type alias: declarations reference an interface by name and would expand an alias (K-17)
export interface ParameterSetMachine extends ParameterSetMachineDefinition {}

/** One native actor wraps pure planning, one checked commit, and bounded uncertain-write recovery. @public */
export const parameterSetMachine: ParameterSetMachine = parameterSetMachineDefinition;

/**
 * Subscribe before sending one command; all sequencing and settlement belong to the actor.
 * @param actor - The parameter-set actor that owns the target.
 * @param request - The command to submit.
 * @returns The command's settlement; rejects if the actor stops before settling it.
 * @public
 */
export const submitParameterRequest = async (
  actor: ActorRefFrom<typeof parameterSetMachine>,
  request: ParameterSetRequest,
): Promise<ParameterSetOutcome> => {
  if (actor.getSnapshot().status !== 'active') {
    return rejected(request.requestId, 'CLOSED', 'Parameter actor is closed.');
  }
  return new Promise((resolve, reject) => {
    const outcome = actor.on('settled', (event) => {
      if (sameRequestDelivery(event.request, request)) {
        outcome.unsubscribe();
        lifecycle.unsubscribe();
        resolve(event.outcome);
      }
    });
    const lifecycle = actor.subscribe({
      complete: () => {
        outcome.unsubscribe();
        reject(new Error('Parameter actor closed without settling its command.'));
      },
      error: (error) => {
        outcome.unsubscribe();
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    });
    actor.send({ type: 'submit', request });
  });
};

/**
 * The actor set a host provides for `parameterSetMachine`.
 *
 * XState v6's `provide` infers the map from its argument, so an inline actor gets its input and
 * output types from this annotation rather than from the machine.
 *
 * @public
 */
export type ParameterSetActors = {
  [K in keyof ParameterSetActorMap]: ParameterSetActorMap[K];
};

/**
 * One watch on a sidecar, as {@link ParameterFiles.watchReady} returns it.
 *
 * @public
 */
export type ParameterWatch = Readonly<{
  /** Settles once events flow; rejects when the watch cannot open. */
  ready: Promise<void>;
  /**
   * Settles when the watch ends without `unsubscribe`, which fails the actor `WATCH_CLOSED`. A watch that cannot end
   * on its own returns one that never settles.
   */
  closed: Promise<void>;
  unsubscribe(): void;
}>;

/**
 * Byte and watch access over one root's view. Every path is the target's root-relative sidecar path.
 *
 * @public
 */
export type ParameterFiles = Readonly<{
  /** Watch the sidecar. An event of type `reset` means events were lost; any other type is a change. */
  watchReady(
    request: Readonly<{ paths: string[] }>,
    onEvent: (event: Readonly<{ type: string }>) => void,
  ): ParameterWatch;
  exists(path: string): Promise<boolean>;
  readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  writeFileChecked(write: CheckedFileWrite): Promise<CheckedFileWriteResult>;
}>;

/**
 * What {@link createParameterSetActor} needs for one target.
 *
 * @public
 */
export type ParameterSetActorInput = ParameterSetMachineInput &
  Readonly<{
    files: ParameterFiles;
    /**
     * The manifest each load reads against. An agent host re-resolves, because the agent edits
     * sources between reads; a host that already holds the current manifest returns it.
     */
    resolve(
      target: ParameterSetTarget,
      signal: AbortSignal,
      resolution?: ParameterResolutionOptions,
    ): Promise<ParameterManifest>;
  }>;

/**
 * A started {@link parameterSetMachine} actor.
 *
 * @public
 */
export type ParameterSetActor = ActorRefFrom<ParameterSetMachine>;

// A watch whose open threw is one whose `ready` rejects, so both reach the actor the same way.
const openWatch = (
  files: ParameterFiles,
  path: string,
  onEvent: (event: Readonly<{ type: string }>) => void,
): ParameterWatch => {
  try {
    return files.watchReady({ paths: [path] }, onEvent);
  } catch (error) {
    return {
      ready: Promise.reject(error instanceof Error ? error : new Error(String(error))),
      /* It never opened, so `ready` reports it; it cannot also close. */
      closed: new Promise<void>(() => {
        /* Never settles. */
      }),
      unsubscribe: () => undefined,
    };
  }
};

/**
 * Start the one parameter-set actor for a target over a host's files. The sidecar watch opens
 * before the first read, and every read waits for it, so no change between arming and reading is
 * lost. A watch reset (lost events) re-arms the watch and reloads, planning any command not yet written again; one
 * that arrives while a write is in flight does so once the write settles. An unexpected close fails the actor with
 * `WATCH_CLOSED`; the next `resolve` re-arms and reloads.
 *
 * @param input - The target, the host's files over its root, and the manifest resolver.
 * @returns The started actor.
 * @public
 * @example <caption>A host that re-resolves on every load</caption>
 * ```typescript
 * import { createParameterSetActor } from '@taucad/parameters/set-machine';
 * import type { ParameterFiles } from '@taucad/parameters/set-machine';
 * import type { ParameterManifest } from '@taucad/parameters';
 *
 * declare const files: ParameterFiles;
 * declare const resolveManifest: (entry: string, signal: AbortSignal) => Promise<ParameterManifest>;
 *
 * const actor = createParameterSetActor({
 *   target: { authority: 'local', root: '/project', entry: 'main.ts' },
 *   files,
 *   resolve: async ({ entry }, signal) => resolveManifest(entry, signal),
 * });
 * actor.send({ type: 'resolve' });
 * ```
 */
export const createParameterSetActor = (input: ParameterSetActorInput): ParameterSetActor => {
  const { files, resolve, ...machineInput } = input;
  const sidecar = parameterEntryPath(input.target.entry);
  let observer: ((event: ParameterSetMachineEvent) => void) | undefined;
  const onEvent = (event: Readonly<{ type: string }>): void => {
    observer?.(
      event.type === 'reset'
        ? { type: 'watch.error', code: 'WATCH_RESET', message: 'Parameter watch reset.' }
        : { type: 'watch.changed' },
    );
  };
  let prearmed: ParameterWatch | undefined = openWatch(files, sidecar, onEvent);
  let armed = prearmed.ready;
  const authority: ParameterAuthority = {
    path: () => sidecar,
    read: async (_target, signal) => {
      await armed;
      signal.throwIfAborted();
      return (await files.exists(sidecar)) ? files.readFile(sidecar) : null;
    },
    writeChecked: async ({ signal, ...write }) => {
      signal?.throwIfAborted();
      return files.writeFileChecked(write);
    },
  };
  const actors: Pick<ParameterSetActors, 'loadParameterSet' | 'commitParameterSet' | 'observeParameterSet'> = {
    loadParameterSet: createAsyncLogic({
      run: async ({ input: load, signal }) =>
        loadParameterSnapshot({
          target: load.target,
          authority,
          manifest: resolve,
          ...(load.resolution === undefined ? {} : { resolution: load.resolution }),
          signal,
        }),
    }),
    commitParameterSet: createAsyncLogic({
      run: async ({ input: change, signal }) => commitParameterChange({ change, authority, signal }),
    }),
    observeParameterSet: createCallbackLogic(({ sendBack }) => {
      let active = true;
      const fail = (event: Omit<WatchError, 'type'>): void => {
        if (active) {
          sendBack({ type: 'watch.error', ...event });
        }
      };
      observer = sendBack;
      const watch = prearmed ?? openWatch(files, sidecar, onEvent);
      prearmed = undefined;
      armed = watch.ready;
      const reportReady = async (): Promise<void> => {
        try {
          await watch.ready;
        } catch (error) {
          fail({ message: errorMessage(error) });
        }
      };
      // async-iife: report a watch that cannot open to the actor.
      void reportReady();
      const reportClosed = async (): Promise<void> => {
        try {
          await watch.closed;
        } catch {
          /* A watch that fails closes too; `unsubscribe` below rejects it with an abort, which `fail` drops. */
        }
        fail({ code: 'WATCH_CLOSED', message: 'Parameter watch closed.' });
      };
      // async-iife: a live authority treats a watch that ends on its own as a failure.
      void reportClosed();
      return () => {
        active = false;
        observer = undefined;
        watch.unsubscribe();
      };
    }),
  };
  return createActor(parameterSetMachine.provide({ actors }), { input: machineInput }).start();
};
