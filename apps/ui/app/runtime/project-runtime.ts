/**
 * The project runtime: one root that owns a project's actors with no React (app state orchestration charter D4, D5,
 * D8, D23; plan § 4 A6a; inventory rows S11, S13 to S16).
 *
 * `createProjectRuntime` builds what `ProjectProvider` (`hooks/use-project.tsx`) builds today: the project and editor
 * actors, the parameter service, the parameter observers and the manifest observation. It returns the root unstarted
 * (MC-R4) with the current parameter service beside it, as a port, since the runtime rebuilds it when the file
 * manager's connections change. Starting the root sends the editor `load`, which a mount effect sends
 * today; stopping it releases every subscription and each geometry unit's kernel runtime, which the provider's unmount
 * effect does today. The parameter service is not closed on stop, except on the shared profile without a preview
 * service, because the project session owns its final close (as the provider leaves it today).
 *
 * Host objects (the parameter service, the file-manager facade, the library) live in the closures of the root's
 * callback children, never in its context (D4). The root's context holds the two child refs, the manifest
 * observation's health and the first fault its root `onError` caught (MC-R12, D23).
 *
 * `ProjectProvider` builds one through the app runtime's lease store (A6b); A6d loads it lazily from the session. The
 * runtime also owns the producer set a leave, close or unload flush walks (R3-F5, row S40), so a runtime child can
 * register in it without a mount, and reports its first fault once through the app runtime's one fault hook (D23).
 *
 * @module
 */
import { chatIdSchema } from '@taucad/project-core/chat-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import type { ChatSessionStore } from '#services/chat-session-store.js';
import { createActor, createCallbackLogic, setup, types, waitFor } from 'xstate';
import type {
  Actor,
  ActorOptions,
  ActorRefFrom,
  AnyActorRef,
  AnyActorLogic,
  CallbackActorLogic,
  EventObject,
  InputFrom,
  SnapshotFrom,
  StateValue,
} from 'xstate';
import { toast } from 'sonner';
import { reportAppRuntimeFault } from '#runtime/app-runtime-faults.js';
import { Topic } from '@taucad/events';
import { parameterRecordInputValues } from '@taucad/parameters';
import { projectToManifest, readProjectManifestBytes, serializeProjectManifest } from '@taucad/types';
import type { Project } from '@taucad/types';
import { ObservationService } from '@taucad/fs-client/observation-service';
import type { FileContentService } from '@taucad/fs-client/file-content-service';
import { fileContentBytes } from '@taucad/fs-client/file-content-service';
import { isMemoryConstrainedDevice, runtimeRecycleHeapBytes } from '@taucad/ui-core/lib/device-memory-class';
import { getComputeReuseMode } from '@taucad/ui-core/lib/compute-reuse-preference';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { resolveRenderTimeout } from '@taucad/ui-core/constants/editor.constants';
import { createParameterSetService } from '@taucad/ui-core/services/parameter-set-service';
import type { ParameterSetService } from '@taucad/ui-core/services/parameter-set-service';
import { eventSchemas, fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import type { MachineActors } from '@taucad/ui-core/lib/xstate.lib';
import type { EditorState, EditorStateInput } from '@taucad/ui-core/types/editor.types';
import { metaConfig } from '#constants/meta.constants.js';
import { store as preferenceStore } from '#hooks/use-cookie.js';
import { recordInteraction } from '#lib/kill-work-context.js';
import { recordMemoryBreadcrumb } from '#lib/memory-kill-signal.js';
import { canOpenCloudProject, isCloudProjectPending, tauCloudIntent } from '#lib/tau-cloud-intent.js';
import { peekRevisionClient } from '@taucad/revisions-ui/services/revision-client-registry';
import { noteManifestReconciled } from '#lib/manifest-reconciliation.js';
import {
  createProjectManifestChangeObserver,
  ensureFocusedChatForProject,
  mayCreateChat,
  parameterStageForSettlement,
  resolveScopedProjectManifest,
  shouldDispatchParameterSettlement,
} from '#runtime/project-runtime.helpers.js';
import type { ParameterFilesClient } from '#hooks/use-file-manager.js';
import type { ProjectKernelSelection } from '#hooks/use-project-kernel-options.js';
import { localKernelOptions } from '#constants/local-kernel-options.js';
import { chatWorkingCopyOf, routeIdOf } from '@taucad/project-library/types/project-library.types';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { projectMachine } from '#machines/project.machine.js';
import type {
  ProjectContext,
  ProjectLoadInput,
  ProjectRetrievedEvent,
  ViewRecordSessionActorInput,
} from '#machines/project.machine.js';
import { editorMachine } from '#machines/editor.machine.js';
import { disposeCadRuntime } from '#machines/cad.machine.js';
import type { fileManagerMachine } from '#machines/file-manager.machine.js';
import type { ChatStorage } from '@taucad/project-library/types/chat-storage.types';
import { startViewRecordSession } from '#workbench-records/view-record-session.js';
import type { EntriesRecordSession } from '#workbench-records/entries-record-session.js';
import type { ViewRecordPortsHandle } from '#workbench-records/view-record-session.js';
import { confirmFlush } from '#workbench-records/record-health.js';
import { followOwedWrite } from '#workbench-records/owed-writes.js';
import { flushWorkbenchLayout, workbenchLayoutMachine } from '#workbench-records/workbench-layout.machine.js';
import type { WorkbenchLayoutInput } from '#workbench-records/workbench-layout.machine.js';
import {
  createLayoutBridgeLogic,
  createProjectLayoutHost,
  createProjectShellPort,
} from '#runtime/project-runtime.layout.js';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import type { AdmissionFactsInput, AdmissionKit, ProjectAdmissionPorts } from '#runtime/project-runtime.admission.js';
import type {
  LayoutBridgeInput,
  ProjectLayoutHost,
  ProjectShellPort,
  WorkbenchLayoutRef,
} from '#runtime/project-runtime.layout.js';

/** The editor writes the project's records; `shared` shows a project without saving editor state or chats. */
export type ProjectRuntimeProfile = 'editor' | 'shared';

/**
 * The library calls the runtime makes (A2 supplies the implementation; tests pass a fake): touching the project on
 * activity, the chat-file methods of the focused-chat ensure, the editor-state record, and the listings a change
 * invalidates.
 */
export type ProjectRuntimeLibrary = Readonly<
  Pick<ChatStorage, 'getChatRecordsForResource' | 'createNavigationRepairChat'> & {
    /** Mark the working copy active: its own library row (project identity blueprint, audit row 14). */
    touchProject: (workingCopyId: WorkingCopyId) => Promise<unknown>;
    /** The working copy's layout (audit row 13). */
    getEditorState: (workingCopyId: WorkingCopyId) => Promise<EditorState | undefined>;
    updateEditorState: (editorState: EditorStateInput) => Promise<unknown>;
    /** The project listing changed: today `invalidateQueries({ queryKey: ['projects'] })`. */
    invalidateProjectListing: () => Promise<unknown>;
    /** A project's chat listing changed: today `invalidateQueries({ queryKey: ['chats', routeKey] })`. */
    invalidateChatListing: (routeKey: WorkingCopyId) => Promise<unknown>;
  }
>;

/** A value that can change: the current value, and a listener called after each change. */
export type ObservablePort<T> = Readonly<{
  get: () => T;
  subscribe: (listener: () => void) => () => void;
}>;

/**
 * The parts of the project's file manager the runtime reads. The root directory and the content service are read
 * from the file-manager actor's snapshot. The parameter client is a port because it is built outside that actor and
 * replaced when the filesystem's connections are (a new bridge opener): A6b feeds it from the file-manager provider,
 * and A6c from the session's file-manager child.
 */
export type ProjectRuntimeFileManager = Readonly<{
  fileManagerRef: ActorRefFrom<typeof fileManagerMachine>;
  parameterFiles: ObservablePort<ParameterFilesClient>;
}>;

type ProjectMachineInput = NonNullable<InputFrom<typeof projectMachine>>;
type ProjectRef = ActorRefFrom<typeof projectMachine>;

/** The project's own loader, replacing its actors wholesale: a project that is not on disk loads from its source. */
export type ProjectRuntimeProvide = Readonly<{
  actors: Pick<MachineActors<typeof projectMachine>, 'loadProjectActor'>;
}>;

/**
 * The profile and how the project loads. The editor profile loading from disk always runs each view's record session
 * over the ports every view shares (charter G6b) and the project's entries record session (A9), so it must be given
 * them; a project with its own loader, and a shared workbench, keep neither.
 */
export type ProjectRuntimeProfileOptions =
  | Readonly<{
      profile: 'editor';
      provide?: undefined;
      viewRecordPorts: ViewRecordPortsHandle;
      entriesRecord: EntriesRecordSession;
    }>
  | Readonly<{
      profile: 'editor';
      provide: ProjectRuntimeProvide;
      viewRecordPorts?: undefined;
      entriesRecord?: undefined;
    }>
  | Readonly<{
      profile: 'shared';
      provide?: ProjectRuntimeProvide;
      viewRecordPorts?: undefined;
      entriesRecord?: undefined;
    }>;

export type ProjectRuntimeOptions = Readonly<{
  /** The open copy's route key (the field keeps its historical name): the project machine's `routeKey`. */
  projectId: WorkingCopyId;
  fileManager: ProjectRuntimeFileManager;
  library: ProjectRuntimeLibrary;
  /** Omitted, the project runs the local kernel with the current reuse preference (the converter's case today). */
  kernelSelection?: Pick<ProjectKernelSelection, 'kernelOptionsFactory'>;
  /** The rest of the project machine's input. */
  input?: Omit<ProjectMachineInput, 'routeKey' | 'fileManagerRef' | 'fileSystemRoot' | 'kernelOptionsFactory'>;
  /** The chat the route asked for when the editor is created. */
  requestedChatId?: ChatId;
  /** A preview's own parameter service: used instead of building one, and its values reach the kernel as previews. */
  previewParameterService?: ParameterSetService;
  /** The chat store, told of a chat the focused-chat ensure created empty so it shows empty at once (A12, I21). */
  chatSessions?: Pick<ChatSessionStore, 'noteCreatedEmpty'>;
  /**
   * The admission fold's ports, given only while the `admissionOrder` flag is on (STO-25 E2c): the runtime then spawns
   * the fold and the child that feeds it. Omitted, neither exists and every pane mounts as it always has.
   */
  admission?: ProjectAdmissionPorts;
}> &
  ProjectRuntimeProfileOptions &
  Pick<ActorOptions<AnyActorLogic>, 'clock' | 'inspect' | 'onRejectedEvent'>;

type ProjectRuntimeInput = Readonly<{
  projectId: WorkingCopyId;
  profile: ProjectRuntimeProfile;
  project: ProjectMachineInput;
  editor: NonNullable<InputFrom<typeof editorMachine>>;
  /**
   * A project that writes view records has a workbench layout (A8b). It starts before the editor has loaded its lanes,
   * so it awaits them: the bridge seeds them once the editor is ready.
   */
  layout?: Omit<WorkbenchLayoutInput, 'workbenchOpen' | 'lanes' | 'awaitsLanes'> | undefined;
  /** Whether the runtime spawns the admission fold (the `admissionOrder` flag, E2c). */
  admission?: boolean;
}>;

export type ProjectRuntimeContext = {
  projectId: WorkingCopyId;
  profile: ProjectRuntimeProfile;
  projectRef: ProjectRef;
  editorRef: ActorRefFrom<typeof editorMachine>;
  /** The workbench layout of a project that writes view records (A8b); spawned with the root. */
  layoutRef: WorkbenchLayoutRef | undefined;
  /**
   * The admission fold's kit (E2c), while the `admissionOrder` flag is on: `pending` until its chunk has loaded and the
   * fold runs, then the kit, never replaced. `undefined` with the flag off, or when its chunk could not load: every pane
   * then mounts as it always has.
   */
  admission: AdmissionKit | 'pending' | undefined;
  /** Why `tau.json` is not being followed, while its observation is closed or failed. */
  manifestObservationError: string | undefined;
  /** The first defect the root `onError` caught; later ones are usually its consequences (MC-R12, D23). */
  fault: string | undefined;
};

export type ProjectRuntimeEvent =
  | Readonly<{ type: 'retryManifestObservation' }>
  | Readonly<{ type: 'manifestObservationChanged'; error: string | undefined }>
  /** A parameter entry's resolve settled: a preview's resolved values go to its kernel (A6b). */
  | Readonly<{ type: 'parameterEntryResolved'; entryPath: string }>
  /** The admission fold's chunk loaded and the fold runs (E2c), or the chunk could not load. */
  | Readonly<{ type: 'admissionStarted'; kit: AdmissionKit | undefined }>;

/** The public alphabet, in union order. */
export const projectRuntimeEventTypes = [
  'retryManifestObservation',
  'manifestObservationChanged',
  'parameterEntryResolved',
  'admissionStarted',
] as const satisfies ReadonlyArray<ProjectRuntimeEvent['type']>;

/** The (state, event) pairs the runtime root leaves unanswered (MC-R17): none. */
export const projectRuntimeIgnoredEvents: ReadonlyArray<readonly [state: string, eventType: string]> = [];

/** What the parameter observers child receives: a resolve that settled, whose preview values it publishes. */
export type ParameterObserversEvent = Readonly<{ type: 'publishPreviewParameters'; entryPath: string }>;

/** What the manifest observation child receives. */
export type ManifestObservationEvent = Readonly<{ type: 'refresh' }>;

/** Input of the children that follow the project actor. */
export type ProjectChildInput = Readonly<{ project: ProjectRef }>;

type ProjectChildLogic<Received extends EventObject = Readonly<{ type: 'never' }>> = CallbackActorLogic<
  Received,
  ProjectChildInput
>;

/* Each slot's default keeps nothing: a callback driver may default to a no-op (MC-R8). The factory provides them. */
const parameterObservers: ProjectChildLogic<ParameterObserversEvent> = createCallbackLogic<
  ParameterObserversEvent,
  ProjectChildInput
>(() => undefined);
const manifestObservation: ProjectChildLogic<ManifestObservationEvent> = createCallbackLogic<
  ManifestObservationEvent,
  ProjectChildInput
>(() => undefined);
const libraryEvents: ProjectChildLogic = createCallbackLogic<{ type: 'never' }, ProjectChildInput>(() => undefined);
const resources: ProjectChildLogic = createCallbackLogic<{ type: 'never' }, ProjectChildInput>(() => undefined);
const parameterServiceOwner: CallbackActorLogic<{ type: 'never' }> = createCallbackLogic<{ type: 'never' }>(
  () => undefined,
);
const entriesRecord: ProjectChildLogic = createCallbackLogic<{ type: 'never' }, ProjectChildInput>(() => undefined);
const renderTimeout: ProjectChildLogic = createCallbackLogic<{ type: 'never' }, ProjectChildInput>(() => undefined);
const layoutBridge: CallbackActorLogic<{ type: 'never' }, LayoutBridgeInput> = createCallbackLogic<
  { type: 'never' },
  LayoutBridgeInput
>(() => undefined);

type AdmissionLoaderInput = Omit<AdmissionFactsInput, 'admission'>;
type AdmissionLoaderLogic = CallbackActorLogic<{ type: 'never' }, AdmissionLoaderInput>;
const admissionLoader: AdmissionLoaderLogic = createCallbackLogic<{ type: 'never' }, AdmissionLoaderInput>(
  () => undefined,
);

/**
 * How long the fold's chunk may take to load before every gate opens as with the flag off (E2c). The app's one
 * `loadCode` deadline: the agent host worker's `implementationLoadDeadline` (chat performance plan WP-03; launch audit
 * PERF-9). Milliseconds.
 */
const admissionLoadDeadline = 30_000;

/**
 * The admission fold's child (E2c): it loads the fold's own chunk, starts the fold and its facts there, and hands the
 * root the kit, or `undefined` when the chunk did not load in time. The code is optional: a failed load never reloads
 * the page. Only the `admissionOrder` flag spawns it, so the fold is
 * on no critical path. Its stop stops the fold.
 */
const createAdmissionLoaderLogic = (ports: ProjectAdmissionPorts | undefined): AdmissionLoaderLogic =>
  createCallbackLogic<{ type: 'never' }, AdmissionLoaderInput>(({ input, sendBack }) => {
    if (ports === undefined) {
      return undefined;
    }
    const run: { stopped: boolean; stop: (() => void) | undefined } = { stopped: false, stop: undefined };
    // async-iife: bootstrap -- the chunk's arrival starts the fold; its failure leaves the panes to mount as before.
    void (async () => {
      try {
        const { startAdmission } = await loadCode(async () => import('#runtime/project-runtime.admission.js'), {
          optional: true,
          deadline: admissionLoadDeadline,
        });
        if (!run.stopped) {
          run.stop = startAdmission(ports, input, (kit) => {
            sendBack({ type: 'admissionStarted', kit });
          });
        }
      } catch {
        if (!run.stopped) {
          sendBack({ type: 'admissionStarted', kit: undefined });
        }
      }
    })();
    return () => {
      run.stopped = true;
      run.stop?.();
    };
  });

export const projectRuntimeActors = {
  project: projectMachine,
  editor: editorMachine,
  parameterObservers,
  manifestObservation,
  libraryEvents,
  resources,
  parameterServiceOwner,
  renderTimeout,
  entriesRecord,
  workbenchLayout: workbenchLayoutMachine,
  layoutBridge,
  admission: admissionLoader,
};

const describeFault = (error: unknown): string =>
  String(typeof error === 'object' && error !== null && 'message' in error ? error.message : error);

/**
 * The root's `onError` and each invoked child's own (MC-R12): the runtime records the fault, keeps the first and keeps
 * running. The first is reported once through the app runtime's one fault hook (D23); later ones are usually its
 * consequences, so they are neither kept nor reported.
 */
const recordFault = (
  {
    context,
    event,
  }: Readonly<{ context: Readonly<{ fault: string | undefined }>; event: Readonly<{ error: unknown }> }>,
  enq: (effect: (error: unknown) => void, error: unknown) => void,
) => {
  if (context.fault !== undefined) {
    return { context: { fault: context.fault } };
  }
  enq(reportAppRuntimeFault, event.error);
  return { context: { fault: describeFault(event.error) } };
};

/**
 * The project runtime's root. Its children are the project and editor actors (spawned with the root, so their refs
 * are in context from the first snapshot) and four callback actors that live as long as it does.
 */
export const projectRuntimeMachine = setup({
  schemas: {
    context: types<ProjectRuntimeContext>(),
    events: eventSchemas<ProjectRuntimeEvent>(),
    input: types<ProjectRuntimeInput>(),
  },
  actors: projectRuntimeActors,
}).createMachine({
  id: 'project-runtime',
  version: '1',
  // A defect is recorded and the runtime keeps running: the first is kept and reported once, since later ones are
  // usually its consequences (MC-R12, D23, B2).
  onError: recordFault,
  context: ({ input, spawn, actors }) => {
    const editorRef = spawn(actors.editor, { id: 'editor', input: input.editor });
    // The editor's lanes are its defaults until `load` hydrates them: the layout awaits the ones it loads.
    const { desktopLayout } = editorRef.getSnapshot().context.panelState;
    const lanes = { chat: desktopLayout.chatOpen, workbench: desktopLayout.workbenchOpen };
    const projectRef = spawn(actors.project, { id: 'project', input: input.project });
    /* E2c: the fold's child exists only with the `admissionOrder` flag; it lives as long as the root, beside the actors
     * its facts follow, and the fold with it. */
    if (input.admission === true) {
      spawn(actors.admission, { id: 'admission', input: { editor: editorRef, project: projectRef } });
    }
    return {
      projectId: input.projectId,
      profile: input.profile,
      projectRef,
      editorRef,
      layoutRef:
        input.layout === undefined
          ? undefined
          : spawn(actors.workbenchLayout, {
              id: 'workbenchLayout',
              input: { ...input.layout, workbenchOpen: lanes.workbench, lanes, awaitsLanes: true },
            }),
      admission: input.admission === true ? 'pending' : undefined,
      manifestObservationError: undefined,
      fault: undefined,
    };
  },
  // The runtime's start is the editor's `load` (row S14).
  entry: ({ context }, enq) => {
    enq.sendTo(context.editorRef, { type: 'load' });
  },
  on: {
    retryManifestObservation: ({ children }, enq) => {
      const observation = children['manifestObservation'];
      if (observation !== undefined) {
        enq.sendTo(observation, { type: 'refresh' });
      }
      return {};
    },
    manifestObservationChanged: ({ context, event }) =>
      context.manifestObservationError === event.error ? {} : { context: { manifestObservationError: event.error } },
    parameterEntryResolved: ({ children, event }, enq) => {
      const observers = children['parameterObservers'];
      if (observers !== undefined) {
        enq.sendTo(observers, { type: 'publishPreviewParameters', entryPath: event.entryPath });
      }
      return {};
    },
    // E2c: the fold runs; a chunk that could not load leaves the panes to mount as they always have.
    admissionStarted: ({ context, event }) =>
      context.admission === 'pending' ? { context: { admission: event.kit } } : {},
  },
  initial: 'running',
  states: {
    running: {
      // The project and editor actors spawned in context stop first; of the invoked children the owner stops first,
      // so a file-manager change during the root's stop cannot rebuild after the shared close.
      invoke: [
        { id: 'parameterServiceOwner', src: 'parameterServiceOwner', onError: recordFault },
        {
          id: 'renderTimeout',
          src: 'renderTimeout',
          input: ({ context }) => ({ project: context.projectRef }),
          onError: recordFault,
        },
        {
          id: 'layoutBridge',
          src: 'layoutBridge',
          input: ({ context }) => ({ editor: context.editorRef, layout: context.layoutRef }),
          onError: recordFault,
        },
        {
          id: 'parameterObservers',
          src: 'parameterObservers',
          input: ({ context }) => ({ project: context.projectRef }),
          onError: recordFault,
        },
        {
          id: 'manifestObservation',
          src: 'manifestObservation',
          input: ({ context }) => ({ project: context.projectRef }),
          onError: recordFault,
        },
        {
          id: 'libraryEvents',
          src: 'libraryEvents',
          input: ({ context }) => ({ project: context.projectRef }),
          onError: recordFault,
        },
        {
          id: 'resources',
          src: 'resources',
          input: ({ context }) => ({ project: context.projectRef }),
          onError: recordFault,
        },
        {
          id: 'entriesRecord',
          src: 'entriesRecord',
          input: ({ context }) => ({ project: context.projectRef }),
          onError: recordFault,
        },
      ],
    },
  },
});

export type ProjectRuntimeActor = Actor<typeof projectRuntimeMachine>;
export type ProjectRuntimeSnapshot = SnapshotFrom<typeof projectRuntimeMachine>;

/** One producer: it writes what it holds and settles, rejecting when it cannot confirm it saved. */
type ProjectProducerFlush = () => Promise<void>;

/**
 * The producer set a leave, close or unload flush walks (R3-F5, row S40; the flush-ownership table of plan § 4 A7). Each
 * producer writes what it holds and settles; `flushAll` runs every registered producer at once and rejects with every
 * refusal, so one producer that cannot confirm its records never hides another's.
 */
export type ProjectRuntimeProducers = Readonly<{
  /**
   * Add a producer to the set.
   *
   * @param flush - Writes what the producer holds; rejects when it cannot confirm it saved.
   * @returns The removal. Registering the same function twice keeps it once.
   */
  register: (flush: () => Promise<void>) => () => void;
  /**
   * Flush every registered producer and wait for each to settle.
   *
   * @returns Resolves when every producer confirmed; rejects with an `AggregateError` of every refusal otherwise.
   */
  flushAll: () => Promise<void>;
}>;

/** A built project runtime: the unstarted root, the parameter service its children share, and its producer set. */
export type ProjectRuntime = Readonly<{
  actor: ProjectRuntimeActor;
  /** The workbench layout's host, for a project that writes view records (A8b): the shell feeds its facts here. */
  layout: ProjectLayoutHost | undefined;
  /** The focused workspace's handlers for the editor's open and reveal events (A8b). */
  shell: ProjectShellPort;
  parameterService: ObservablePort<ParameterSetService>;
  producers: ProjectRuntimeProducers;
  /**
   * Hand a preview's runtime the service its scope rebuilt (a new worker opener): the observers rebind to it, as the
   * provider's memo followed the prop. The scope owns and closes the services; a runtime built without one ignores it.
   */
  replacePreviewParameterService: (service: ParameterSetService) => void;
}>;

/**
 * Owe the page a write while a project or editor store waits for its debounce, writes, or repairs its manifest (A7c,
 * D26 as amended), until the store stops.
 *
 * @param store - The project or editor store.
 * @internal
 */
export const oweWhileStoring = (store: Pick<AnyActorRef, 'subscribe'>): void => {
  const owes = followOwedWrite();
  store.subscribe({
    next: (snapshot: Readonly<{ matches: (value: StateValue) => boolean }>) => {
      owes(
        snapshot.matches({ ready: { storing: 'pending' } }) ||
          snapshot.matches({ ready: { storing: 'writing' } }) ||
          snapshot.matches({ ready: { storing: 'repairing' } }),
      );
    },
    complete: () => {
      owes(false);
    },
    error: () => {
      owes(false);
    },
  });
};

/**
 * Build a project's producer set. It is a host object of the runtime, beside its root and never in its context (D4).
 *
 * @returns The set.
 */
export const createProjectRuntimeProducers = (): ProjectRuntimeProducers => {
  /* A producer set awaited as a whole, not an event fan-out: `flushAll` needs every producer's own settlement. */
  const producers = new Set<ProjectProducerFlush>();
  return {
    register: (flush) => {
      producers.add(flush);
      return () => {
        producers.delete(flush);
      };
    },
    flushAll: async () => {
      const outcomes = await Promise.allSettled([...producers].map(async (flush) => flush()));
      const failures = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
      if (failures.length > 0) {
        const reasons = failures.map((failure) => failure.reason as unknown);
        throw new AggregateError(
          reasons,
          reasons
            .map((reason) => (reason instanceof Error ? reason.message : 'Workbench records are not confirmed saved.'))
            .join(' '),
        );
      }
    },
  };
};

/** The runtime's current parameter service, which its owner child replaces. */
type ParameterServiceHolder = ObservablePort<ParameterSetService> &
  Readonly<{ replace: (next: ParameterSetService) => void }>;

const createParameterServiceHolder = (initial: ParameterSetService): ParameterServiceHolder => {
  let current = initial;
  const changes = new Topic<void>({ name: 'project-runtime-parameter-service' });
  return {
    get: () => current,
    subscribe: (listener) => changes.subscribe(listener),
    replace: (next) => {
      current = next;
      changes.emit();
    },
  };
};

/* Readers for React and for the session: the only way anything outside reads the root (MC-R25). */
export const selectProjectRef = (snapshot: ProjectRuntimeSnapshot): ProjectRef => snapshot.context.projectRef;
export const selectEditorRef = (snapshot: ProjectRuntimeSnapshot): ActorRefFrom<typeof editorMachine> =>
  snapshot.context.editorRef;
export const selectWorkbenchLayoutRef = (snapshot: ProjectRuntimeSnapshot): WorkbenchLayoutRef | undefined =>
  snapshot.context.layoutRef;
/** The admission fold's kit, `pending` until it runs, while the `admissionOrder` flag is on (E2c). */
export const selectAdmission = (snapshot: ProjectRuntimeSnapshot): AdmissionKit | 'pending' | undefined =>
  snapshot.context.admission;
export const selectManifestObservationError = (snapshot: ProjectRuntimeSnapshot): string | undefined =>
  snapshot.context.manifestObservationError;
export const selectProjectRuntimeFault = (snapshot: ProjectRuntimeSnapshot): string | undefined =>
  snapshot.context.fault;

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Parameter operation failed.';

/**
 * The parameter observers (row S13): each geometry unit's set actor settles into its kernel, and a preview's values
 * reach the kernel as previews. Rebuilt whenever the project's geometry units change, as the provider's effect is.
 *
 * @param options - The parameter service and, for a preview, its own service.
 * @returns The observers' callback logic.
 */
export const createParameterObserversLogic = (
  options: Readonly<{
    parameterService: ObservablePort<ParameterSetService>;
    /** A preview's: its resolved values reach the kernel as temporary parameters instead of committed stages. */
    publishesPreviewParameters?: boolean;
  }>,
): ProjectChildLogic<ParameterObserversEvent> => {
  const publishesPreviewParameters = options.publishesPreviewParameters === true;
  return createCallbackLogic<ParameterObserversEvent, ProjectChildInput>(({ input: { project }, receive }) => {
    /* The service the observers are bound to: a rebuilt service rebinds them, as the provider's effect re-runs. */
    let parameterService = options.parameterService.get();
    /* Keyed by entry path but bound to one actor: a retired and re-created set actor at the same path gets a fresh
     * subscription. */
    const observers = new Map<string, Readonly<{ actor: unknown; unsubscribe: () => void }>>();
    const previewValuesByRuntime = new WeakMap<WeakKey, string>();

    const publishPreviewParameters = (entryPath: string): void => {
      if (!publishesPreviewParameters) {
        return;
      }
      const cadRef = project.getSnapshot().context.geometryUnits.get(entryPath);
      const snapshot = parameterService.snapshot(entryPath);
      if (cadRef === undefined || snapshot === undefined) {
        return;
      }
      const runtime = cadRef.getSnapshot();
      const { document } = runtime.context;
      if (document === undefined || !runtime.can({ type: 'setPreviewParameters', parameters: {} })) {
        return;
      }
      const parameters = parameterRecordInputValues(snapshot.entry);
      const signature = JSON.stringify(parameters);
      if (previewValuesByRuntime.get(document) === signature) {
        return;
      }
      previewValuesByRuntime.set(document, signature);
      cadRef.send({ type: 'setPreviewParameters', parameters });
    };

    const observeParameters = (entryPath: string): void => {
      const actor = parameterService.actor(entryPath);
      const existing = observers.get(entryPath);
      if (actor === undefined || existing?.actor === actor) {
        return;
      }
      existing?.unsubscribe();
      const subscription = actor.on('settled', ({ outcome }) => {
        performance.mark('tau:parameter-settled', { detail: { entryPath } });
        const cadRef = project.getSnapshot().context.geometryUnits.get(entryPath);
        const current = parameterService.snapshot(entryPath);
        if (cadRef === undefined || current === undefined) {
          return;
        }
        if (publishesPreviewParameters) {
          if (shouldDispatchParameterSettlement(outcome)) {
            publishPreviewParameters(entryPath);
          }
          return;
        }
        const stage = parameterStageForSettlement({ entryPath, outcome, bytes: current.bytes ?? undefined });
        if (stage !== undefined) {
          /* Only the bytes the authority just persisted travel: the runtime resolves the values from them. */
          performance.mark('tau:parameter-dispatch', { detail: { entryPath } });
          recordMemoryBreadcrumb('render');
          recordInteraction('parameter');
          cadRef.send({ type: 'commitParameters', stage });
        }
      });
      observers.set(entryPath, {
        actor,
        unsubscribe: () => {
          subscription.unsubscribe();
        },
      });
    };

    const observeUnits = (geometryUnits: ProjectContext['geometryUnits']): (() => void) => {
      const observeAll = (): void => {
        for (const entryPath of geometryUnits.keys()) {
          observeParameters(entryPath);
          publishPreviewParameters(entryPath);
        }
      };
      const runtimeSubscriptions = [...geometryUnits].map(([entryPath, cadRef]) =>
        cadRef.subscribe(() => {
          publishPreviewParameters(entryPath);
        }),
      );
      observeAll();
      const unsubscribeActors = parameterService.subscribeActors(observeAll);
      for (const [entryPath, { unsubscribe }] of observers) {
        if (!geometryUnits.has(entryPath)) {
          unsubscribe();
          observers.delete(entryPath);
        }
      }
      return () => {
        unsubscribeActors();
        for (const subscription of runtimeSubscriptions) {
          subscription.unsubscribe();
        }
        for (const { unsubscribe } of observers.values()) {
          unsubscribe();
        }
        observers.clear();
      };
    };

    /* A resolve that settled: its values reach a preview's kernel, as the provider published them after `resolve`. */
    receive((event) => {
      publishPreviewParameters(event.entryPath);
    });
    let { geometryUnits } = project.getSnapshot().context;
    let release = observeUnits(geometryUnits);
    const projectSubscription = project.subscribe((snapshot) => {
      if (snapshot.context.geometryUnits === geometryUnits) {
        return;
      }
      release();
      ({ geometryUnits } = snapshot.context);
      release = observeUnits(geometryUnits);
    });
    const unsubscribeService = options.parameterService.subscribe(() => {
      const next = options.parameterService.get();
      if (next === parameterService) {
        return;
      }
      release();
      parameterService = next;
      release = observeUnits(geometryUnits);
    });
    return () => {
      unsubscribeService();
      projectSubscription.unsubscribe();
      release();
    };
  });
};

/** The `tau.json` bytes the project's last load read, and the project it parsed from them, with no issue. @public */
export type LoadedProjectManifest = Readonly<{ project: Project; bytes: Uint8Array<ArrayBuffer> }>;

/**
 * The manifest observation (row S15): while the project is ready and its file manager has a content service,
 * `tau.json` is followed, a change reloads the project and an unreadable one is reported. Its health reaches the root
 * as `manifestObservationChanged`, and `refresh` retries it.
 *
 * A project ready with the very project its last load parsed is equal to the bytes that load read, so those bytes are
 * recorded as its reconciled manifest as the observation starts (STO-25): a Tau Cloud open's viewer opens on them
 * without waiting for the observation's own first read, which the open's apply holds back. The observation's reads
 * then record what they find, as before.
 *
 * @param options - The project id, its file manager, and what the project's last load read.
 * @returns The observation's callback logic.
 */
export const createManifestObservationLogic = (
  options: Readonly<{
    projectId: WorkingCopyId;
    fileManagerRef: ProjectRuntimeFileManager['fileManagerRef'];
    loadedManifest?: () => LoadedProjectManifest | undefined;
  }>,
): ProjectChildLogic<ManifestObservationEvent> => {
  const { projectId, fileManagerRef, loadedManifest } = options;
  return createCallbackLogic<ManifestObservationEvent, ProjectChildInput>(
    ({ input: { project }, sendBack, receive }) => {
      const observe = (
        contentService: FileContentService,
      ): Readonly<{ observation: ObservationService<void>; release: () => void }> => {
        const observer = createProjectManifestChangeObserver({
          onSettled: () => {
            const routeKey = routeIdOf(projectId);
            if (
              isCloudProjectPending(routeKey) &&
              canOpenCloudProject(routeKey) &&
              peekRevisionClient(projectId)?.status()?.sync.hasAppliedRemote === true
            ) {
              tauCloudIntent.set(routeKey, undefined);
            }
          },
          getCurrent: () => {
            const { project: current, manifestIssue } = project.getSnapshot().context;
            return { project: current, issue: manifestIssue };
          },
          reload: () => {
            project.send({ type: 'reloadProject' });
          },
          report: (issue) => {
            project.send({ type: 'manifestIssueObserved', issue });
          },
          /* STO-25: a model surface renders from the first view once this is the manifest the tree write landed. */
          onReconciled: (bytes) => {
            noteManifestReconciled(projectId, bytes);
          },
        });
        const observation = new ObservationService({
          resource: 'tau.json',
          invalidate: observer.invalidate,
          read: async (read) =>
            observer.check({
              readManifest: async () =>
                fileContentBytes({
                  path: 'tau.json',
                  result: await read.observe(contentService.observeContent('tau.json')),
                }),
            }),
        });
        const updateHealth = (): void => {
          const snapshot = observation.getSnapshot();
          if (snapshot.status === 'ready') {
            sendBack({ type: 'manifestObservationChanged', error: undefined });
          } else if (snapshot.status === 'closed' || snapshot.status === 'error') {
            sendBack({ type: 'manifestObservationChanged', error: snapshot.error });
          }
        };
        const unsubscribe = observation.subscribe(updateHealth);
        const lease = observation.acquire();
        return {
          observation,
          release: () => {
            unsubscribe();
            observer.dispose();
            lease.release();
            /* Nothing follows the manifest now: what it was found to be no longer stands. */
            noteManifestReconciled(projectId, undefined);
          },
        };
      };

      let current:
        | Readonly<{ contentService: FileContentService; observation: ObservationService<void>; release: () => void }>
        | undefined;
      const sync = (): void => {
        const contentService = project.getSnapshot().matches('ready')
          ? fileManagerRef.getSnapshot().context.contentService
          : undefined;
        if (current?.contentService === contentService) {
          return;
        }
        current?.release();
        if (contentService !== undefined) {
          /* Identity, not equality: only the project the load parsed from these bytes is known to be theirs (I7). */
          const loaded = loadedManifest?.();
          const { project: held, manifestIssue } = project.getSnapshot().context;
          if (loaded !== undefined && held === loaded.project && manifestIssue === undefined) {
            noteManifestReconciled(projectId, loaded.bytes);
          }
        }
        current = contentService === undefined ? undefined : { contentService, ...observe(contentService) };
      };
      // `refresh` is the one event this child takes.
      receive(() => {
        current?.observation.refresh();
      });
      const projectSubscription = project.subscribe(sync);
      const fileManagerSubscription = fileManagerRef.subscribe(sync);
      sync();
      return () => {
        projectSubscription.unsubscribe();
        fileManagerSubscription.unsubscribe();
        current?.release();
        current = undefined;
      };
    },
  );
};

/**
 * The project's two emits go to the library (row S14): an update invalidates the project listing, and activity touches
 * the project first. A project with no library row (a shared workbench, or a project with its own loader such as the
 * converter's) reports neither.
 *
 * @param options - The project id, whether it has a library row, and the library.
 * @returns The library events' callback logic.
 */
export const createLibraryEventsLogic = (
  options: Readonly<{ projectId: WorkingCopyId; libraryRow: boolean; library: ProjectRuntimeLibrary }>,
): ProjectChildLogic => {
  const { projectId, libraryRow, library } = options;
  return createCallbackLogic<{ type: 'never' }, ProjectChildInput>(({ input: { project } }) => {
    if (!libraryRow) {
      return undefined;
    }
    const updated = project.on('projectUpdated', () => {
      void library.invalidateProjectListing();
    });
    const activity = project.on('projectActivity', () => {
      // async-iife: bootstrap -- an emitted-event handler cannot await the touch before the listing refresh.
      void (async () => {
        /* The route's working copy: its key is the route's own, read with no row (W7). */
        await library.touchProject(routeIdOf(projectId));
        await library.invalidateProjectListing();
      })();
    });
    return () => {
      updated.unsubscribe();
      activity.unsubscribe();
    };
  });
};

/** The render timeout's storage name, the one Settings → Viewer writes through `useCookie`. */
const renderTimeoutStorageName = `${metaConfig.cookiePrefix}${cookieName.renderTimeout}`;

/**
 * The device's render timeout (Settings → Viewer) as a runtime child: the project gets it at start, before its load
 * opens a geometry unit, and again on each change, so one choice reaches every open project.
 *
 * @returns The child's callback logic.
 */
export const createRenderTimeoutLogic = (): ProjectChildLogic =>
  createCallbackLogic<{ type: 'never' }, ProjectChildInput>(({ input: { project } }) => {
    const send = (): void => {
      const operationTimeout = resolveRenderTimeout(preferenceStore.get(renderTimeoutStorageName));
      project.send({ type: 'setOperationTimeout', operationTimeout });
    };
    send();
    return preferenceStore.subscribe(renderTimeoutStorageName, send);
  });

/**
 * The entries record session as a runtime child (plan § 4 A9, rows S24 and S25): it starts with the runtime, follows
 * the project's geometry units, and registers its flush in the runtime's producer set at its start (D12), so the leave,
 * close and unload flushes reach it with nothing mounted.
 *
 * @param options - The session and the runtime's producer set.
 * @returns The child's callback logic.
 */
export const createEntriesRecordLogic = (
  options: Readonly<{ session: EntriesRecordSession; producers: ProjectRuntimeProducers }>,
): ProjectChildLogic => {
  const { session, producers } = options;
  return createCallbackLogic<{ type: 'never' }, ProjectChildInput>(({ input: { project } }) =>
    session.start({ project, producers }),
  );
};

/**
 * What the runtime releases when it stops: each geometry unit's kernel runtime (a root stop runs no machine exit), and
 * on the shared profile without a preview service, the parameter service it built.
 *
 * @param options - The parameter service and whether this runtime closes it.
 * @returns The resources' callback logic.
 */
export const createResourcesLogic = (
  options: Readonly<{ parameterService: ObservablePort<ParameterSetService>; closesParameterService: boolean }>,
): ProjectChildLogic => {
  const { parameterService, closesParameterService } = options;
  return createCallbackLogic<{ type: 'never' }, ProjectChildInput>(({ input: { project } }) => () => {
    for (const unit of project.getSnapshot().context.geometryUnits.values()) {
      disposeCadRuntime(unit.getSnapshot().context);
    }
    if (closesParameterService) {
      // async-iife: bootstrap -- a callback's cleanup cannot await the service's close.
      void (async () => {
        try {
          await parameterService.get().close();
        } catch (error) {
          toast.error(error instanceof Error ? error.message : 'Parameter service could not close.');
        }
      })();
    }
  });
};

/** What a parameter service is built over: it is rebuilt when any of them changes, as the provider's memo is. */
type ParameterServiceSource = Readonly<{
  rootDirectory: string;
  client: ParameterFilesClient;
  contentService: FileContentService | undefined;
}>;

const readParameterServiceSource = (fileManager: ProjectRuntimeFileManager): ParameterServiceSource => {
  const { rootDirectory, contentService } = fileManager.fileManagerRef.getSnapshot().context;
  return { rootDirectory, client: fileManager.parameterFiles.get(), contentService };
};

const sameParameterServiceSource = (a: ParameterServiceSource, b: ParameterServiceSource): boolean =>
  a.rootDirectory === b.rootDirectory && a.client === b.client && a.contentService === b.contentService;

/** Build a parameter service over one source; its watches read that source's content service. */
const buildParameterService = ({
  rootDirectory,
  client,
  contentService,
}: ParameterServiceSource): ParameterSetService =>
  createParameterSetService({
    rootDirectory,
    client,
    watchReady: (request, onEvent) => {
      if (!contentService) {
        throw new Error('The parameter filesystem is not ready.');
      }
      const watch = contentService.watchReady(request, onEvent);
      return {
        ready: watch.ready,
        closed: (async () => {
          await watch.closed;
        })(),
        unsubscribe: watch.dispose,
      };
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
  });

/**
 * The parameter service's owner: it rebuilds the service when the file manager's root, content service or parameter
 * client changes, and closes the one it replaced, as `ProjectProvider` does today. It never closes the current one:
 * the project session owns the final close.
 *
 * @param options - The file manager, the holder of the current service and the source it was built over.
 * @returns The owner's callback logic.
 */
export const createParameterServiceOwnerLogic = (
  options: Readonly<{
    fileManager: ProjectRuntimeFileManager;
    holder: ParameterServiceHolder;
    source: ParameterServiceSource;
  }>,
): CallbackActorLogic<{ type: 'never' }> => {
  const { fileManager, holder } = options;
  let { source } = options;
  return createCallbackLogic<{ type: 'never' }>(() => {
    const sync = (): void => {
      const next = readParameterServiceSource(fileManager);
      if (sameParameterServiceSource(source, next)) {
        return;
      }
      source = next;
      const previous = holder.get();
      holder.replace(buildParameterService(next));
      // async-iife: bootstrap -- a listener cannot await the replaced service's close.
      void (async () => {
        try {
          await previous.close();
        } catch (error) {
          toast.error(errorMessage(error));
        }
      })();
    };
    const unsubscribeClient = fileManager.parameterFiles.subscribe(sync);
    const fileManagerSubscription = fileManager.fileManagerRef.subscribe(sync);
    sync();
    return () => {
      unsubscribeClient();
      fileManagerSubscription.unsubscribe();
    };
  });
};

/**
 * Build a project runtime, unstarted (MC-R4). Its owner starts it once and stops it when the project goes away.
 *
 * @param options - The project, its file manager and library, the profile, the kernel selection and the actor
 *   options tests inject.
 * @returns The unstarted root, the parameter service its children share and its producer set.
 */
export function createProjectRuntime(options: ProjectRuntimeOptions): ProjectRuntime {
  const { projectId, fileManager, library, profile, provide, previewParameterService, viewRecordPorts, chatSessions } =
    options;
  const producers = createProjectRuntimeProducers();
  const { fileManagerRef } = fileManager;
  const fileSystemRoot = fileManagerRef.getSnapshot().context.rootDirectory;
  const kernelOptionsFactory =
    options.kernelSelection?.kernelOptionsFactory ?? localKernelOptions(projectId, undefined, getComputeReuseMode());

  /* A preview's own service is used as given and never rebuilt; otherwise the owner child rebuilds this one. */
  const parameterSource = readParameterServiceSource(fileManager);
  const parameterService = createParameterServiceHolder(
    previewParameterService ?? buildParameterService(parameterSource),
  );

  /* What the project's last load read (STO-25): the manifest observation records it once the project is ready with it. */
  let loadedManifest: LoadedProjectManifest | undefined;
  const projectActors = {
    loadProjectActor: fromSafeAsync<ProjectRetrievedEvent, ProjectLoadInput>(async ({ input }) => {
      loadedManifest = undefined;
      const readySnapshot = await waitFor(fileManagerRef, (state) => state.matches('ready'));
      const { contentService } = readySnapshot.context;
      if (!contentService) {
        throw new Error(`Project content service is unavailable for ${input.routeKey}`);
      }
      const { project, issue, bytes } = await resolveScopedProjectManifest({
        contentService,
        routeKey: input.routeKey,
      });
      loadedManifest = issue === undefined ? { project, bytes } : undefined;
      return { type: 'projectRetrieved', project, ...(issue === undefined ? {} : { issue }) };
    }),
    writeProjectActor: fromSafeAsync(async ({ input }) => {
      const { contentService } = fileManagerRef.getSnapshot().context;
      if (!contentService) {
        throw new Error('File manager content service is not ready');
      }
      if (!input.repair) {
        // Re-read: an implicit write must never replace a degraded manifest (R4).
        const current = await contentService.resolve('tau.json', { forceText: true });
        if (current.kind === 'text') {
          const read = readProjectManifestBytes(current.content);
          if (!read.success || read.issue !== undefined) {
            throw new Error('tau.json needs repair before Tau can change it. Repair it, or fix it in the editor.');
          }
        }
      }
      await contentService.write('tau.json', serializeProjectManifest(projectToManifest(input.project)), 'machine');
    }),
  } satisfies Partial<MachineActors<typeof projectMachine>>;

  /* A project that writes view records has a workbench layout, as a child that outlives any mount (A8b, I13). */
  const layoutHost =
    viewRecordPorts === undefined
      ? undefined
      : createProjectLayoutHost({
          projectId,
          ports: viewRecordPorts,
          ...(options.clock === undefined ? {} : { clock: options.clock }),
        });

  const shell = createProjectShellPort();

  /* Only the editor loading from disk writes view records (G6b), and only it is given the ports (by its options' type). */
  const providedProject =
    provide === undefined
      ? layoutHost === undefined
        ? projectMachine.provide({ actors: projectActors })
        : projectMachine.provide({
            actors: {
              ...projectActors,
              viewRecord: createCallbackLogic<{ type: 'never' }, ViewRecordSessionActorInput>(({ input: session }) =>
                startViewRecordSession({
                  viewId: session.viewId,
                  graphics: session.graphics,
                  ports: layoutHost.viewRecordPorts,
                }),
              ),
            },
          })
      : projectMachine.provide({ actors: provide.actors });

  /*
   * Only the editor loading from disk has a library row. A shared workbench, and a project with its own loader (the
   * converter's transient project), read and write no editor state, chat or activity of the library: a write would
   * leave a record no row owns.
   */
  const libraryRow = profile === 'editor' && provide === undefined;

  const providedEditor = editorMachine.provide({
    actors: {
      loadEditorStateActor: fromSafeAsync(async ({ input }) => {
        if (!libraryRow) {
          return { type: 'editorStateRetrieved', state: undefined };
        }
        /* The route's working copy: its key is the route's own, read with no row (W7). */
        const state = await library.getEditorState(routeIdOf(input.projectId));
        return { type: 'editorStateRetrieved', state };
      }),
      saveEditorStateActor: fromSafeAsync(async ({ input }) => {
        if (!libraryRow) {
          return;
        }
        await library.updateEditorState({ ...input.editorState, workingCopyId: routeIdOf(input.projectId) });
      }),
      ensureFocusedChatActor: fromSafeAsync(async ({ input }) => {
        if (!libraryRow) {
          return { type: 'focusedChatEnsured', focusedChatId: chatIdSchema.parse(`shared:${input.projectId}`) };
        }
        return ensureFocusedChatForProject({
          /* The route's key names the working copy whose chats these are (audit row 24). */
          copy: chatWorkingCopyOf(input.projectId),
          requestedChatId: input.requestedChatId,
          persistedChatId: input.persistedChatId,
          worker: library,
          canCreateChat: () =>
            mayCreateChat(
              peekRevisionClient(input.projectId)?.status(),
              isCloudProjectPending(routeIdOf(input.projectId)),
              canOpenCloudProject(routeIdOf(input.projectId)),
            ),
          onCreatedChat: (chatId) => {
            chatSessions?.noteCreatedEmpty(input.projectId, chatId);
            void library.invalidateChatListing(routeIdOf(input.projectId));
          },
        });
      }),
    } satisfies Partial<MachineActors<typeof editorMachine>>,
  });

  const machine = projectRuntimeMachine.provide({
    actors: {
      project: providedProject,
      editor: providedEditor,
      parameterObservers: createParameterObserversLogic({
        parameterService,
        publishesPreviewParameters: previewParameterService !== undefined,
      }),
      manifestObservation: createManifestObservationLogic({
        projectId,
        fileManagerRef,
        loadedManifest: () => loadedManifest,
      }),
      libraryEvents: createLibraryEventsLogic({ projectId, libraryRow, library }),
      resources: createResourcesLogic({
        parameterService,
        closesParameterService: profile === 'shared' && previewParameterService === undefined,
      }),
      parameterServiceOwner:
        previewParameterService === undefined
          ? createParameterServiceOwnerLogic({ fileManager, holder: parameterService, source: parameterSource })
          : parameterServiceOwner,
      renderTimeout: createRenderTimeoutLogic(),
      entriesRecord:
        options.entriesRecord === undefined
          ? entriesRecord
          : createEntriesRecordLogic({ session: options.entriesRecord, producers }),
      layoutBridge: createLayoutBridgeLogic({ shell, host: layoutHost }),
      workbenchLayout: layoutHost?.logic ?? workbenchLayoutMachine,
      admission: createAdmissionLoaderLogic(options.admission),
    },
  });

  const { clock, inspect, onRejectedEvent } = options;
  // An explicit `undefined` would replace xstate's own default, so only what was given is passed on.
  const actor = createActor(machine, {
    ...(clock === undefined ? {} : { clock }),
    ...(inspect === undefined ? {} : { inspect }),
    ...(onRejectedEvent === undefined ? {} : { onRejectedEvent }),
    input: {
      projectId,
      profile,
      project: {
        routeKey: projectId,
        fileManagerRef,
        fileSystemRoot,
        kernelOptionsFactory,
        recycleHeapBytes: runtimeRecycleHeapBytes(isMemoryConstrainedDevice()),
        ...options.input,
      },
      editor: {
        projectId,
        ...(options.requestedChatId === undefined ? {} : { requestedChatId: options.requestedChatId }),
      },
      layout: layoutHost === undefined ? undefined : layoutHost.input,
      admission: options.admission !== undefined,
    },
  });
  /* The layout registers its flush at creation (A8b; the flush-ownership table of plan § 4 A7): every leave, close and
   * unload flush that walks the set settles the layout's owed edit, with no workbench mounted. */
  const layoutRef = selectWorkbenchLayoutRef(actor.getSnapshot());
  if (layoutRef !== undefined) {
    producers.register(async () =>
      confirmFlush(async () => flushWorkbenchLayout(layoutRef), 'Pane layout is not confirmed saved.'),
    );
  }
  /* A7c: the view record sessions' flush is in the set from creation too, so the same flushes settle every view's owed
   * settings with nothing mounted; `ViewSettingsSyncHost` registered it from an effect before. */
  if (viewRecordPorts !== undefined) {
    producers.register(async () => viewRecordPorts.flush());
  }
  /* A7c (D26 as amended): the project and editor stores debounce their writes too, so the page owes one while either
   * waits to write or writes, which holds `beforeunload`'s producer stage; the unload flush writes both stores. */
  const { projectRef, editorRef } = actor.getSnapshot().context;
  oweWhileStoring(projectRef);
  oweWhileStoring(editorRef);
  return {
    actor,
    layout: layoutHost,
    shell,
    parameterService: { get: parameterService.get, subscribe: parameterService.subscribe },
    producers,
    replacePreviewParameterService: (service) => {
      if (previewParameterService !== undefined && service !== parameterService.get()) {
        parameterService.replace(service);
      }
    },
  };
}
