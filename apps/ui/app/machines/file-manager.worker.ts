/**
 * File-Manager Worker
 *
 * Single entry point for all filesystem access. Every connection (main thread,
 * kernel workers, git) receives a MessagePort that is served by the same
 * WorkspaceFileService instance. Mutations serialize on their logical and physical
 * conflict paths; independent authority subtrees can still run in parallel.
 */

/* oxlint-disable tau-lint/no-direct-indexeddb -- This worker is the browser compute-store authority. */

import { computeEventRelay, exposeFileSystem, workerReadyMessageType, workspaceBridgeService } from '@taucad/fs-bridge';
import { composeView } from '@taucad/filesystem/composed-view';
import { workingCopyKeysSchema } from '@taucad/project-core/project-id';
import { withReadContentOps } from '@taucad/filesystem/content-ops';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import {
  createGitRemoteTransport,
  createIsomorphicGitRevisionPort,
  createRevisionHttpClient,
  recordLastPush,
  sendKeepalivePush,
  tauCatalogueUrl,
  tauRemoteProjectId,
} from '@taucad/revisions';
import type { PushRecorder } from '@taucad/revisions';
import { serveTurnPlacementChannel } from '@taucad/agent-host/channel-client';
import { chatScopeIdSchema } from '@taucad/agent-host/wire';
import { createIndexedDbComputeEngine, exposeComputeStoreChannel, MachineSettingsOwner } from '@taucad/runtime/host';
import { slicingPreferences } from '@taucad/slicer/preferences';
import { providerSettingsDefinitions } from '#machines/machine-settings-definitions.js';
import {
  RootedFileSystemError,
  ChangeEventBus,
  EventCoalescer,
  MountTable,
  ProviderRegistry,
  ResourceQueue,
  reservedIndexPaths,
  WorkspaceFileService,
  workerTimings,
  forwardWorkerTimings,
} from '@taucad/filesystem';
import type { MountEntry, RootedFileSystem, WorkspaceScope } from '@taucad/filesystem';
import type { MachineSettingsService } from '@taucad/types';

import type { kernelTypePackageMaps as KernelTypePackageMaps } from '@taucad/api-extractor/kernel-types';
import type { authoringTypeMaps as AuthoringTypeMaps } from '@taucad/api-extractor/authoring-types';
import type { SyncFsWorkspaceAdapter } from '@taucad/lsp-fs/sync';
import { attachSyncFsServer } from '@taucad/lsp-fs/sync';
import { metaConfig } from '#constants/meta.constants.js';
import { populateBundledTypesMount } from '@taucad/editor-ui/lib/bundled-types-mount';
import type { BundledTypesMountEntry, BundledTypesRoot } from '@taucad/editor-ui/lib/bundled-types-mount';
import { ensureBundledTypesMount } from '@taucad/editor-ui/lib/bundled-types-sentinel';
import { createLazyBundledTypesReads } from '@taucad/editor-ui/lib/bundled-types-lazy';
import { homeBackendFromWorkerName, isSafeModeWorkerName } from '@taucad/files-ui/machines/file-manager-worker-name';
import { repositoryApiUrlFromWorkerName } from '#machines/file-manager-worker-repository.js';
import { listWorkspaceDirectories } from '@taucad/files-ui/machines/file-manager-sync-fs-adapter';
import {
  createCheckoutRoutes,
  createPendingObjectSource,
  createWorkerRevisionRegistry,
  versionedChangePaths,
} from '#machines/file-manager.worker.revisions.js';
import type { CloudHeldDetection } from '#machines/file-manager.worker.revisions.js';
import { dependencyMountRoot } from '@taucad/ui-core/lib/bundled-types-tree.constants';
import { readBuildIdentity } from '#lib/build-identity.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { createRevisionLoadReporter } from '#machines/revision-load-telemetry.js';
import { summarizeLast, withPendingGauge, workerSpanTotals } from '@taucad/ui-core/lib/worker-timing-report';
import { createProjectOpenTimer, markProjectOpen } from '@taucad/project-workspace/utils/project-open-timer';
import type { ProjectOpenTimer } from '@taucad/project-workspace/utils/project-open-timer';
import { createRevisionCompute } from '@taucad/revisions-ui/machines/revision-compute';
import { linkedImportPort, stageLinkedImport } from '@taucad/ui-core/machines/import-linked';
import { importConnectMessageType, serveImportChannel } from '@taucad/ui-core/machines/import-staging';
import { systemSkillsOverlay } from '@taucad/agent-host-ui/workers/system-skills-overlay';
import {
  createNodeFsPortBroker,
  servicesUnavailableCode,
} from '@taucad/files-ui/machines/file-manager-worker-node-port';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { workingCopyOpenedMessageType } from '@taucad/files-ui/filesystem/working-copy-row';
import type { WorkingCopyOpenedMessage } from '@taucad/files-ui/filesystem/working-copy-row';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { routeIdOrUndefined } from '@taucad/project-library/types/project-library.types';

/*
 * Tau #2014: this worker's timeline is its own, so the page cannot read the spans it records. Post each one to the
 * page from the first, which writes it as the same `tau.worker.<span>` measure on its own clock.
 */
forwardWorkerTimings((message) => {
  self.postMessage(message);
});

/**
 * Handshake for the node filesystem backend.
 *
 * The page's node host hands over one port: on desktop the shell brokers a
 * `MessageChannelMain` to the provider host in the services utility and main
 * relays this end through the preload; on a page a `tau serve` daemon served
 * it is a port pumped to the daemon's `files` socket. The FM machine posts it
 * as `{ type: 'nodeFsPort' }` right after constructing this worker. The listener is installed here — before the `/` root mount's
 * top-level await — because a node-backed Home cannot mount without it.
 */
const nodeFsPorts = createNodeFsPortBroker({
  request: () => {
    self.postMessage({ type: 'nodeFsPortRequest' });
  },
});
const nodeFsHomeRoot = Promise.withResolvers<string>();
self.addEventListener(
  'message',
  (event: MessageEvent<{ type?: string; port?: unknown; homeRoot?: unknown; message?: unknown }>) => {
    const { data } = event;
    if (data.type === 'nodeFsPort' && data.port instanceof MessagePort) {
      /* Home's root travels only where Home is on the node host; the daemon that served a page sends none. */
      if (typeof data.homeRoot === 'string') {
        nodeFsHomeRoot.resolve(data.homeRoot);
      }
      nodeFsPorts.deliver(data.port);
    } else if (data.type === 'nodeFsPortError' && typeof data.message === 'string') {
      nodeFsPorts.fail(data.message);
    }
  },
);

const providerRegistry = new ProviderRegistry({
  databasePrefix: metaConfig.databasePrefix,
  // The previous channel died (the registry evicts on close and calls back here), or none arrived yet. The shell
  // forks a fresh services utility on the next `connect()`; the broker backs off between requests and gives up with
  // `SERVICES_UNAVAILABLE`, which it tells the file manager so the start can say so (B7).
  createNodeFsPort: async () => {
    try {
      return await nodeFsPorts.createNodeFsPort();
    } catch (error) {
      if ((error as { code?: unknown }).code === servicesUnavailableCode) {
        self.postMessage({ type: 'nodeFsUnavailable', code: servicesUnavailableCode });
      }
      throw error;
    }
  },
});
/* Each mutation's wait for its claims and its time holding them, for the open's worker timings. */
const resourceQueue = new ResourceQueue({ timings: workerTimings });
const eventBus = new ChangeEventBus();
/*
 * The compute worker's news for every rooted connection's event channel
 * (charter D14, W10). The revision compute worker's one supervisor (W5's
 * `createSupervisedComputeWorker`) owns restarts; it reports each death to
 * `computeEvents.onCrash`, and the bridge only relays it.
 */
const computeEvents = computeEventRelay();
/** One compute worker for every revision store this worker opens (charter D7), started on first use. */
const revisionCompute = createRevisionCompute(computeEvents.onCrash);
eventBus.subscribe(() => {
  workerTimings.count('events.change');
});
const mountTable = new MountTable();

/**
 * Structured envelope sent to the main thread when the worker catches one of
 * its own crashes. Mirrors the `WorkerErrorEnvelope` type the main-thread FM
 * machine listens for in `file-manager-worker-error.ts`. Posting this before
 * the worker re-throws (or before the browser fires the opaque load-failure
 * `error` event) ensures the FM XState machine surfaces a real message
 * instead of `undefined undefined undefined`.
 */
type WorkerErrorEnvelope = {
  type: '__worker_init_error__' | '__worker_runtime_error__';
  phase: string;
  name?: string;
  message: string;
  stack?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
  causeMessage?: string;
};

const stringifyCause = (cause: unknown): string | undefined => {
  if (cause === undefined) {
    return undefined;
  }
  if (cause instanceof Error) {
    return cause.message;
  }
  if (typeof cause === 'string') {
    return cause;
  }
  try {
    return JSON.stringify(cause);
  } catch {
    return Object.prototype.toString.call(cause);
  }
};

const serializeError = (error: unknown): { name?: string; message: string; stack?: string; causeMessage?: string } => {
  if (error instanceof Error) {
    const { name, message, stack, cause } = error;
    return { name, message, stack, causeMessage: stringifyCause(cause) };
  }
  return { message: typeof error === 'string' ? error : JSON.stringify(error) };
};

const postWorkerInitError = (phase: string, error: unknown): void => {
  const envelope: WorkerErrorEnvelope = { type: '__worker_init_error__', phase, ...serializeError(error) };
  self.postMessage(envelope);
  console.error(`[FM-Worker] ${phase} failed:`, error);
};

self.addEventListener('error', (event) => {
  const envelope: WorkerErrorEnvelope = {
    type: '__worker_runtime_error__',
    phase: 'runtime',
    message: event.message || 'Unknown worker runtime error',
    filename: event.filename || undefined,
    lineno: event.lineno || undefined,
    colno: event.colno || undefined,
    stack: event.error instanceof Error ? event.error.stack : undefined,
    name: event.error instanceof Error ? event.error.name : undefined,
  };
  self.postMessage(envelope);
});

self.addEventListener('unhandledrejection', (event) => {
  const envelope: WorkerErrorEnvelope = {
    type: '__worker_runtime_error__',
    phase: 'unhandledrejection',
    ...serializeError(event.reason),
  };
  self.postMessage(envelope);
});

/**
 * Mount `/node_modules` and capture it as the typing feature's own writable
 * handle. The route is read-only to every consumer — the authority refuses an
 * authority-global mutation into it with `BUNDLED_TYPES_WORKSPACE` — so this
 * composition site is the only place a writer for it exists (charter D15).
 *
 * @returns The rooted handle, or `undefined` when the mount is unavailable and
 *   there is nowhere to install declarations.
 */
async function createNodeModulesMount(): Promise<BundledTypesRoot | undefined> {
  try {
    await fileService.mount('/node_modules', {
      backend: 'opfs',
      providerBasePath: 'tau-node-modules',
      class: 'derived',
    });
    console.debug('[FM-Worker] /node_modules mounted on OPFS');
    return fileService.createRootedFileSystem('/node_modules');
  } catch (error) {
    console.warn('[FM-Worker] Failed to mount OPFS /node_modules; bundled types are unavailable', error);
    return undefined;
  }
}

const buildBundledTypesPayload = (
  kernelTypePackageMaps: typeof KernelTypePackageMaps,
  authoringTypeMaps: typeof AuthoringTypeMaps,
): readonly BundledTypesMountEntry[] =>
  [...kernelTypePackageMaps, ...authoringTypeMaps].flatMap((typesMap) =>
    Object.entries(typesMap).map(
      ([packageName, entry]): BundledTypesMountEntry => ({
        packageName,
        content: entry.content,
        files: entry.files,
        packageJson: entry.packageJson,
      }),
    ),
  );

/* Project identity OQ11: this deployment's API base URL, from the name the page started this worker with. */
const repositoryApiUrl = repositoryApiUrlFromWorkerName(self.name);

const fileService = new WorkspaceFileService({
  providerRegistry,
  resourceQueue,
  eventBus,
  mountTable,
  policy: tauPathPolicy,
  /* A project directory with no identity record takes back the id its repository's own remote names. */
  ...(repositoryApiUrl === undefined
    ? {}
    : { repositoryProjectId: (remoteUrl: string) => tauRemoteProjectId(repositoryApiUrl, remoteUrl) }),
});

const t0 = performance.now();
console.debug(`[FM-Worker] module evaluated in ${t0.toFixed(1)}ms`);

/**
 * Physical engine of the system-owned Home workspace, pinned per browser
 * profile and handed over by the FM machine as this worker's name (see
 * `file-manager-worker-name.ts`). The pin itself is owned by main-thread-only
 * `handle-store.ts`, and the root mount below runs during module evaluation,
 * so the name is the only channel that is both authoritative and readable in
 * time.
 */
const homeStorageBackend = homeBackendFromWorkerName(self.name);

// `/` is Home's workspace root: everything the app persists outside a
// configured mount (`/projects/<id>` routes, `/previews/<instance>`,
// `/node_modules`) lands here, so it must follow the same engine pin that
// project discovery scans — otherwise an OPFS-pinned profile would keep
// writing Home-level state (`/.agents/…`) into IndexedDB where nothing looks
// for it.
/**
 * Home's root scope. A node-backed Home blocks here until the shell hands over
 * the brokered port and the absolute `userData/home` path with it.
 */
const resolveHomeRootScope = async (): Promise<WorkspaceScope> => {
  if (homeStorageBackend !== 'node') {
    return { backend: homeStorageBackend };
  }
  return { backend: 'node', path: await nodeFsHomeRoot.promise };
};

try {
  const rootScope = await resolveHomeRootScope();
  const rootProvider = await providerRegistry.getProvider(rootScope);
  mountTable.mount('/', rootProvider, {
    backend: homeStorageBackend,
    storageRootKey: providerRegistry.resolveStorageRootKey(rootScope),
    class: 'authored',
  });
} catch (error) {
  postWorkerInitError(`mount root ${homeStorageBackend} provider`, error);
  throw error;
}

// Fail-soft by contract: the route is either mounted and writable, or absent.
const nodeModules = await createNodeModulesMount();

const installBundledTypes = async (): Promise<void> => {
  if (nodeModules === undefined) {
    return;
  }
  const [{ kernelTypePackageMaps }, { authoringTypeMaps }] = await Promise.all([
    loadCode(async () => import('@taucad/api-extractor/kernel-types')),
    loadCode(async () => import('@taucad/api-extractor/authoring-types')),
  ]);
  const outcome = await ensureBundledTypesMount(
    fileService,
    buildBundledTypesPayload(kernelTypePackageMaps, authoringTypeMaps),
    {
      populate: async (payload) => populateBundledTypesMount(nodeModules, payload),
      buildIdentity: readBuildIdentity(),
    },
  );
  console.debug(`[FM-Worker] bundled types ${outcome} +${(performance.now() - t0).toFixed(1)}ms`);
};
const withLazyBundledTypesReads = createLazyBundledTypesReads(installBundledTypes);

/* The exact mount entry is the authority generation; a replaced route never reuses this cache. */
const settingsOwners = new Map<MountEntry, Map<string, MachineSettingsOwner>>();
const settingsForRoot = (root: string, policy: typeof tauPathPolicy): MachineSettingsService => {
  for (const [generation, roots] of settingsOwners) {
    if (mountTable.resolve(generation.prefix).entry !== generation) {
      for (const owner of roots.values()) {
        owner.dispose();
      }
      settingsOwners.delete(generation);
    }
  }
  const { entry } = mountTable.resolve(root);
  if (!entry) {
    throw new Error('Machine settings root has no admitted mount.');
  }
  let roots = settingsOwners.get(entry);
  if (!roots) {
    roots = new Map();
    settingsOwners.set(entry, roots);
  }
  const key = root;
  let owner = roots.get(key);
  if (!owner) {
    const filesystem = fileService.createRootedFileSystem(root, {
      originClientId: `machine-settings:${key}`,
    });
    // Settings are authored, read-write paths for every consumer, with no overlays.
    // One least-privilege agent view owns their bytes across UI and agent connections.
    const view = composeView({ filesystem }, { consumer: 'agent', policy });
    owner = new MachineSettingsOwner({
      filesystem: view,
      definitions: [...providerSettingsDefinitions, slicingPreferences],
    });
    roots.set(key, owner);
  }
  const captured = owner;
  return {
    readMachineSettings: async (typeId) => {
      if (mountTable.resolve(root).entry !== entry) {
        throw new RootedFileSystemError('ESTALE');
      }
      return captured.read({ typeId });
    },
    editMachineSettings: async (input) => {
      if (mountTable.resolve(root).entry !== entry) {
        throw new RootedFileSystemError('ESTALE');
      }
      return captured.edit(input);
    },
    machineSettingsSettlement: async (operationId) => captured.settlement(operationId),
  };
};

/**
 * The root's index as the language worker's mirror reads it: whole once, then
 * its changes after each change set. A rooted surface without an index offers
 * none, and the worker's slot answers every probe.
 */
const languageIndexSource = (
  rooted: RootedFileSystem,
  root: string,
): Partial<Pick<SyncFsWorkspaceAdapter, 'index'>> => {
  if (rooted.changedSince === undefined || rooted.statTree === undefined || rooted.watchChangeSets === undefined) {
    return {};
  }
  const base = root.endsWith('/') ? root : `${root}/`;
  return {
    index: {
      changedSince: async (since, options) => rooted.changedSince!(since, options),
      statTree: async (path) => rooted.statTree!(path),
      watch: (onChange) => rooted.watchChangeSets!({ paths: [''], recursive: true }, onChange),
      /* What the index never holds besides the policy's unwatched rows: its reserved paths and each nested mount (I9). */
      excluded: () => [
        ...reservedIndexPaths,
        ...mountTable.prefixes.filter((prefix) => prefix.startsWith(base)).map((prefix) => prefix.slice(base.length)),
      ],
    },
  };
};

exposeFileSystem(withPendingGauge(workspaceBridgeService(fileService)), {
  /*
   * Every rooted connection names the surface it reads (architecture L4, W2):
   * `'user'` and `'agent'` get that consumer's composed view, `'working-copy'`
   * gets the checkout itself, because the host's own capture, apply and language
   * planes must read the working copy and never the overlays composed above it
   * (V6). A connection that names neither never reaches here (CI2).
   *
   * Only `'user'` composes the system skills overlay. The page's `'agent'`
   * connections are executors of project code — the editor's kernel runtime
   * (`cad.machine.ts`) and the file manager's runtime bridge
   * (`use-file-manager.tsx`) — and an executor never sees `.agents/skills`
   * (I1). The agent's tools open `'working-copy'` and compose their own overlay
   * above it, as `agent-host.impl.ts` does.
   */
  // oxlint-disable-next-line max-params -- RootedFileSystemHandlerFactory's own arity.
  handlerForRoot: (root, context, consumer, policy) => {
    const filesystem = fileService.createRootedFileSystem(root, context);
    /* A skill bundle belongs to a checkout, not to the dependency mount: the
     * mount is opened as its own root since W11, and composing the overlay there
     * would grow an `.agents` row inside `node_modules`. */
    const overlays = consumer === 'user' && root !== dependencyMountRoot ? [systemSkillsOverlay()] : [];
    const view = consumer === 'working-copy' ? filesystem : composeView({ filesystem }, { consumer, overlays, policy });
    /*
     * The read content operations run here, over the view the connection asked
     * for (charter D2); `search` and `statTree` are already on it, answered from
     * the root's index and masked by the view itself (D3), and so is the
     * mutating porcelain — `copyTree`, `duplicate`, `move`, `bulkMove`,
     * `writeFiles` and the four preflights — which the pipeline executes as one
     * batch and the view mask-checks before any provider I/O (D4).
     */
    const handlers = withReadContentOps(view, policy);
    return withPendingGauge(
      root === dependencyMountRoot
        ? withLazyBundledTypesReads(handlers)
        : Object.assign(handlers, settingsForRoot(root, policy)),
    );
  },
  /* The same layout the views above enforce, so a masked connection is not told
   * about a path it may not read (CI1). */
  policy: tauPathPolicy,
  changeEventBus: eventBus,
  rootStatusEvents: { subscribe: (handler) => fileService.onRootStatusChange(handler) },
  createCoalescer: (deliver, coalescingWindow, onOverflow) =>
    new EventCoalescer(deliver, { coalescingWindow, onOverflow }),
  computeEvents: computeEvents.source,
});

/**
 * One revision root per opened project (A38).
 *
 * The page opens a `MessagePort` per project route and reads the
 * `RevisionStatus` projection over it; the tree itself — `projectRevisionsMachine`
 * and its children over `createIsomorphicGitRevisionPort` — runs here, where the
 * mount table can give each checkout route its own rooted provider and where
 * every content change is already observed.
 *
 * No lease is swept by epoch (W8 TS-S7): the resident agent host reconciles
 * the leases it finds through its placement session, which this registry
 * serves on the port the page brokers (`placementConnect`, TS-S5).
 */
/* One place a linked checkout's files live, for the port that creates them
 * (W7 review R2/P24). Without it `capabilities.checkouts` is false and no
 * browser project can hold a second branch at all. */
const checkoutRoutes = createCheckoutRoutes({ mountTable, fileService });
/*
 * The last push each project made, kept so `pagehide` can offer it again under
 * `keepalive` (W13, A32). The recorder wraps the *client*, so it is built here
 * beside the client and read back by project id.
 */
const pushRecorders = new Map<string, PushRecorder>();
/* STO-25: each open project's open marks, as the page measured them, and its fill from its root opening. */
const projectOpenTimers = new Map<string, ProjectOpenTimer>();
const revisionRegistry = createWorkerRevisionRegistry({
  /* W9 R5: safe mode, read once from the name the page created this worker with. */
  safeMode: isSafeModeWorkerName(self.name),
  /*
   * P31: one project, one store.
   *
   * On a host-served project the Node host serves the filesystem *and* owns the
   * revisions actor system over the project's own `.git/`. A browser revision
   * port here would open a second writer onto that same `.git/` (D29 gave both
   * legs one repository name), recording the same bytes twice and agreeing with
   * neither side —
   * the two-store ceiling W5 §9 recorded. The session injects the host kind at
   * `revisionsConnect`; a host-served project gets no port at all, and its
   * `RevisionStatus` projection comes from the Node side.
   */
  hostServesRevisions: (projectId) => hostServedProjects.has(projectId),
  /* The page keeps the rows: each open's own record devices go to the copy's row there, and its first open ends the
   * row's byte-copy hold, which the copy's own hold record replaces (OQ19, OQ20). Whether the open found the copy held
   * goes too: a choice recorded for a copy that is not held is cleared (W9). */
  opened: (key, opened) => {
    const message: WorkingCopyOpenedMessage = {
      type: workingCopyOpenedMessageType,
      key,
      recordDevices: opened.recordDevices,
      held: opened.held,
    };
    self.postMessage(message);
  },
  createPort: (copy, credential, telemetryConsent) => {
    /* Every map below is the copy's, by its key: two copies of one project are two ports (W4, I7). */
    const projectId = copy.key;
    const recorder = recordLastPush(
      createRevisionHttpClient({ credentials: 'include', ...createGitRemoteTransport(credential) }),
    );
    pushRecorders.set(projectId, recorder);
    /* PR-7 follow-up (AR-W6-02): the project's load entries under the page's resolved consent, read per entry. */
    const reportLoad = createRevisionLoadReporter({
      apiBaseUrl: () => credential()?.apiBaseUrl,
      telemetryConsent,
      isDesktop: isDesktopTarget,
    });
    const openTimer = createProjectOpenTimer({
      /* A held page mark is sent after it was reached: its span window still starts at the open's start. */
      report: ({ durationMilliseconds, heldMilliseconds = 0, ...detail }) => {
        reportLoad('observability.projectOpen', durationMilliseconds, {
          ...detail,
          spans: workerSpanTotals(summarizeLast(durationMilliseconds + heldMilliseconds)),
        });
      },
    });
    projectOpenTimers.set(projectId, openTimer);
    return createIsomorphicGitRevisionPort({
      filesystem: fileService.createRootedFileSystem(`/projects/${projectId}`, undefined, { placeholders: 'raw' }),
      checkouts: checkoutRoutes(copy),
      compute: revisionCompute,
      /*
       * D8: a Tau project's first open reads its hosted catalogue (heads by
       * listing, objects by Range through stored indexes) instead of one
       * `upload-pack` of the whole history. The catalogue request carries the
       * session cookie and the files links carry their own signature; where
       * the catalogue does not answer, the open goes over smart HTTP as before.
       */
      catalogue: { url: (remoteUrl) => tauCatalogueUrl(credential()?.apiBaseUrl, remoteUrl) },
      /* The page's session is a cookie on the API's origin, so `include` is the
       * whole of "this browser is signed in" (I8, S24). The worker never holds
       * a token and never puts one in a URL. A *third-party* remote is reached
       * through the API's git proxy instead, carrying that remote's own
       * credential and never the Tau session — which is the whole of
       * `createGitRemoteTransport` (S34, P17, W12). */
      http: recorder.client,
      /* Load-path audit: the open's hydrate settles after the pull attempt is reported, so it is reported on its own. */
      onLfsFetch: ({ durationMilliseconds, ...detail }) => {
        openTimer.fetchedFromNetwork(detail.transport);
        reportLoad('observability.lfsFetch', durationMilliseconds, {
          ...detail,
          placement: 'browser',
          spans: workerSpanTotals(summarizeLast(durationMilliseconds)),
        });
      },
    });
  },
  createCandidatePort: (copy, credential, signal) =>
    createIsomorphicGitRevisionPort({
      filesystem: fileService.createRootedFileSystem(`/projects/${copy.key}`, undefined, { placeholders: 'raw' }),
      checkouts: checkoutRoutes(copy),
      compute: revisionCompute,
      http: createRevisionHttpClient({
        credentials: 'include',
        ...createGitRemoteTransport(credential),
        signal,
      }),
    }),
  /* The same credential rules as any push: the session cookie for Tau's own
   * origin, and nothing at all for a remote the page never credited. */
  keepalive: async (projectId) => sendKeepalivePush(pushRecorders.get(projectId)?.last(), { credentials: 'include' }),
  /* Which POST the re-send above may carry: the history set's, marked by the
   * scheduler at the moment it pushes it (W13 review 2 R3/P35). */
  recordHistoryPush: (projectId) => pushRecorders.get(projectId)?.record,
  /* A recorded pack is as big as the push was; it goes when the project does. */
  released: (projectId) => {
    pushRecorders.delete(projectId);
    projectOpenTimers.delete(projectId);
  },
  /* STO-25: the applied checkout is where the open's cache is known; `fully_fetched` once its background
   * large-object fill has written the last placeholder. */
  observeStatus: (projectId, status) => {
    const timer = projectOpenTimers.get(projectId);
    if (timer !== undefined) {
      markProjectOpen(timer, status);
    }
  },
  /* STO-25 E0: the page measures the open's marks from its start (the click, or navigation start). */
  firstViewShown: (projectId, durationMilliseconds) => {
    projectOpenTimers.get(projectId)?.firstView(durationMilliseconds);
  },
  modelRendered: (projectId, durationMilliseconds) => {
    projectOpenTimers.get(projectId)?.modelRendered(durationMilliseconds);
  },
  /* The revision layer owns the pointers: its views read placeholders as they are (slice a). */
  filesystem: (root) => fileService.createRootedFileSystem(root, undefined, { placeholders: 'raw' }),
  /* Every write in this worker raises its change event inside the write, so a
   * cut can capture only the paths the bus named (E1). */
  completeChanges: true,
  observe: (root, onChanged) =>
    eventBus.subscribe((event) => {
      const paths = versionedChangePaths(event, root);
      if (paths.length > 0) {
        onChanged(paths);
      }
    }),
  /* W8 TS-S5: the agent channel's own transport, injected so the registry holds no rpc (R3). */
  servePlacement: ({ port, projectId, session }) =>
    serveTurnPlacementChannel({ port, scopeId: chatScopeIdSchema.parse(projectId), session }),
});
/* Slice (a): the authority's reads of a pending entry go through to its object, by oid. */
fileService.setPendingObjectSource(createPendingObjectSource(revisionRegistry.roots));

let languageFsSyncDispose: { dispose(): void } | undefined;
let computeStore: ReturnType<typeof createIndexedDbComputeEngine> | undefined;
/*
 * Compute admission is per **live project**, not per active route (S44).
 *
 * Several projects run agents at once, so one admitted id was the bug: opening
 * B disposed A's channels while A's turn was still computing. The session
 * admits its project on `open` and releases it on `close`, and a project's
 * channels are disposed only by its own release.
 */
const admittedComputeProjectIds = new Set<WorkingCopyId>();
const computeChannels = new Map<string, Set<ReturnType<typeof exposeComputeStoreChannel>>>();
/** Projects whose filesystem is served by a host that owns their revisions (P31). */
const hostServedProjects = new Set<string>();

const disposeComputeChannels = (projectId: WorkingCopyId, reason: string): void => {
  for (const channel of computeChannels.get(projectId) ?? []) {
    channel.dispose(reason);
  }
  computeChannels.delete(projectId);
};

const rejectComputePort = (port: MessagePort, message: string): void => {
  port.postMessage({ error: message });
  port.close();
};

/** The route key a page message names as `projectId`, or `undefined` when it names no working copy. */
const routeKeyOfMessage = (value: unknown): WorkingCopyId | undefined =>
  typeof value === 'string' ? routeIdOrUndefined(value) : undefined;

const openComputeChannel = async (port: MessagePort, named: unknown): Promise<void> => {
  try {
    const projectId = routeKeyOfMessage(named);
    if (projectId === undefined) {
      throw new Error('Compute project identity is required.');
    }
    if (!admittedComputeProjectIds.has(projectId)) {
      throw new Error('Compute store project authority does not match a live project.');
    }
    computeStore ??= createIndexedDbComputeEngine({ factory: globalThis.indexedDB });
    const control = await computeStore.control({ workspace: projectId });
    if (!admittedComputeProjectIds.has(projectId)) {
      throw new Error('Compute store project authority changed while opening the channel.');
    }
    const channel = exposeComputeStoreChannel({
      port,
      engine: computeStore.engine,
      workspace: projectId,
      generation: async () => {
        const report = await control.inspect({});
        return report.generation;
      },
    });
    const channels = computeChannels.get(projectId) ?? new Set();
    channels.add(channel);
    computeChannels.set(projectId, channels);
    channel.onClose(() => channels.delete(channel));
  } catch (error) {
    rejectComputePort(port, error instanceof Error ? error.message : String(error));
  }
};

const runComputeControl = async (data: {
  port: MessagePort;
  projectId: unknown;
  action: unknown;
  budget?: unknown;
  cursor?: unknown;
}): Promise<void> => {
  try {
    const projectId = routeKeyOfMessage(data.projectId);
    if (projectId === undefined) {
      throw new Error('Compute project identity is required.');
    }
    if (!admittedComputeProjectIds.has(projectId)) {
      throw new Error('Compute control project authority does not match a live project.');
    }
    if (data.action !== 'inspect' && data.action !== 'clear' && data.action !== 'collect') {
      throw new Error('Compute control action is invalid.');
    }
    if (
      data.action === 'collect' &&
      (typeof data.budget !== 'number' || !Number.isSafeInteger(data.budget) || data.budget < 1 || data.budget > 1000)
    ) {
      throw new Error('Compute collection budget must be a safe integer from 1 to 1000.');
    }
    if (data.cursor !== undefined && (typeof data.cursor !== 'string' || data.cursor.length > 1024)) {
      throw new Error('Compute collection cursor is invalid.');
    }
    computeStore ??= createIndexedDbComputeEngine({ factory: globalThis.indexedDB });
    const control = await computeStore.control({ workspace: projectId });
    if (!admittedComputeProjectIds.has(projectId)) {
      throw new Error('Compute control project authority changed while opening the store.');
    }
    let result;
    if (data.action === 'inspect') {
      result = await control.inspect({});
    } else if (data.action === 'clear') {
      result = await control.clear({});
    } else {
      result = await control.collect({
        budget: data.budget as number,
        ...(data.cursor ? { cursor: data.cursor } : {}),
      });
    }
    data.port.postMessage({ result });
  } catch (error) {
    data.port.postMessage({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    data.port.close();
  }
};

/**
 * The byte-copy hold a connect message carries for a copy. A hold whose devices do not read as a list of ids is still a
 * hold, marked unreadable so its first-open step is owed whatever devices are current (W7 review).
 */
const cloudHeldDetectionOf = (value: unknown): CloudHeldDetection => {
  const devices: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, 'devices') : undefined;
  const ids = Array.isArray(devices) ? devices.filter((device): device is string => typeof device === 'string') : [];
  const unreadable =
    !Array.isArray(devices) ||
    ids.length !== devices.length ||
    (typeof value === 'object' && value !== null && Reflect.get(value, 'unreadable') === true);
  return { devices: ids, ...(unreadable ? { unreadable: true } : {}) };
};

self.addEventListener(
  'message',
  (
    event: MessageEvent<{
      type?: string;
      buffer?: SharedArrayBuffer;
      port?: MessagePort;
      slotSab?: SharedArrayBuffer;
      arenaSab?: SharedArrayBuffer;
      rootDirectory?: string;
      projectId?: unknown;
      workingCopyId?: unknown;
      cloudHeld?: unknown;
      hostServesRevisions?: unknown;
      action?: unknown;
      budget?: unknown;
      cursor?: unknown;
    }>,
  ) => {
    const { data } = event;
    if (data.type === 'computeStoreAdmission') {
      const routeKey = routeKeyOfMessage(data.projectId);
      if (routeKey !== undefined) {
        admittedComputeProjectIds.add(routeKey);
      }
      return;
    }
    if (data.type === 'computeStoreRelease') {
      const routeKey = routeKeyOfMessage(data.projectId);
      if (routeKey !== undefined) {
        admittedComputeProjectIds.delete(routeKey);
        disposeComputeChannels(routeKey, 'project closed');
        for (const [generation, roots] of settingsOwners) {
          if (generation.routeId === routeKey) {
            for (const owner of roots.values()) {
              owner.dispose();
            }
            settingsOwners.delete(generation);
          }
        }
      }
      return;
    }
    if (data.type === 'revisionsConnect' && data.port instanceof MessagePort) {
      /* W4: the copy's two keys, validated together (OQ3, I15), and whether its first-open hold step is owed. */
      const keys = workingCopyKeysSchema.safeParse({ workingCopyId: data.workingCopyId, projectId: data.projectId });
      if (keys.success) {
        if (data.hostServesRevisions === true) {
          hostServedProjects.add(keys.data.workingCopyId);
        } else {
          hostServedProjects.delete(keys.data.workingCopyId);
        }
        revisionRegistry.connect(data.port, {
          ...keys.data,
          ...(data.cloudHeld === undefined ? {} : { cloudHeld: cloudHeldDetectionOf(data.cloudHeld) }),
        });
      } else {
        data.port.close();
      }
      return;
    }

    /* W8 TS-S5: the resident agent host's placement session and its `revisions` tool reader, brokered by the page. */
    if (
      (data.type === 'placementConnect' || data.type === 'revisionsReaderConnect') &&
      data.port instanceof MessagePort
    ) {
      const routeKey = routeKeyOfMessage(data.projectId);
      if (routeKey === undefined) {
        data.port.close();
      } else if (data.type === 'placementConnect') {
        revisionRegistry.connectPlacement(data.port, routeKey);
      } else {
        revisionRegistry.connectReader(data.port, routeKey);
      }
      return;
    }

    /* W7: a streaming import plans, stages and decodes here, off the page (D12). */
    if (data.type === importConnectMessageType && data.port instanceof MessagePort) {
      serveImportChannel(data.port, {
        importStaging: async (scope) => fileService.importStaging(scope),
        decode: async (request) => revisionCompute.decodeImportEntry(request),
        /* Each written file's one hash, from its read-back, on the compute worker (EQ6, I2). */
        measure: async (bytes, expectedSize) => revisionCompute.measureImportBytes(bytes, expectedSize),
        policy: tauPathPolicy,
        /* What a person chose on the desktop host is listed and copied by that host, by grant (W7.4, I6). */
        hostSources: async () => fileService.importSources(),
        /* A linked repository is fetched here, into the staging, by the revisions authority: `.git` never reaches the page (I6). */
        stageLinked: async (input) =>
          stageLinkedImport({
            ...input,
            revisions: (gitDirectory) =>
              linkedImportPort({
                provider: input.port.provider,
                gitDirectory,
                request: input.request,
                compute: revisionCompute,
              }),
          }),
      });
      return;
    }

    if (data.type === 'computeStoreConnect' && data.port instanceof MessagePort) {
      void openComputeChannel(data.port, data.projectId);
      return;
    }

    if (data.type === 'computeStoreControl' && data.port instanceof MessagePort) {
      void runComputeControl({
        port: data.port,
        projectId: data.projectId,
        action: data.action,
        budget: data.budget,
        cursor: data.cursor,
      });
      return;
    }

    if (
      data.type === 'languageFsSyncAttach' &&
      data.port instanceof MessagePort &&
      data.slotSab instanceof SharedArrayBuffer &&
      data.arenaSab instanceof SharedArrayBuffer &&
      typeof data.rootDirectory === 'string'
    ) {
      languageFsSyncDispose?.dispose();
      const rootedFileSystem = fileService.createRootedFileSystem(data.rootDirectory);
      const workspace: SyncFsWorkspaceAdapter = {
        readFileBytes: async (path) => {
          const bytes = await rootedFileSystem.readFile(path);
          if (typeof bytes === 'string') {
            return new TextEncoder().encode(bytes);
          }
          return bytes;
        },
        stat: async (path) => {
          const stat = await rootedFileSystem.stat(path);
          return { mtimeMs: stat.mtimeMs, isDirectory: stat.type === 'dir' };
        },
        listDirectories: async (path) => listWorkspaceDirectories(rootedFileSystem, path),
        /* The language worker mirrors this root's index (charter D13): presence and versions never cross back here. */
        ...languageIndexSource(rootedFileSystem, data.rootDirectory),
      };
      languageFsSyncDispose = attachSyncFsServer({
        port: data.port,
        slotSab: data.slotSab,
        arenaSab: data.arenaSab,
        workspace,
      });
      console.debug('[FM-Worker] languageFs sync FS attach');
    }
  },
);

console.debug(`[FM-Worker] exposeFileSystem registered at +${(performance.now() - t0).toFixed(1)}ms`);
self.postMessage({ type: workerReadyMessageType });
