/**
 * The browser's revision root (architecture A38).
 *
 * One `projectRevisionsMachine` actor tree per opened project, running **inside
 * the file-manager worker** — the same composition
 * (`createProjectRevisionsActor`) the Node daemon and the Electron utility
 * mount, over `createIsomorphicGitRevisionPort` instead of native Git. The page
 * holds no revision actor: it reads one `RevisionStatus` projection and sends
 * commands, both over the port this module serves.
 *
 * The worker is the only place in the browser that can own it. It already holds
 * the mount table, so it can hand the effects module a rooted provider per
 * checkout route (`/projects/<key>` live, `/checkouts/<key>/<id>` linked —
 * W2's and W4's routes), and it already sees every content change, which is what feeds the
 * `changed` seam.
 */

import { generatePlacementRequestId } from '@taucad/agent-host/wire';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import type { CheckoutId } from '@taucad/project-core/checkout-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import { Topic } from '@taucad/events';
import {
  awaitCheckoutCuts,
  awaitSyncSettled,
  pushExplicitly,
  createProjectRevisionsActor,
  releaseUnplacedTurns,
  describeTurnRelease,
  describeTurnSettlement,
} from '@taucad/revisions/revision-effects';
import type {
  CheckoutCutsOutcome,
  CheckoutsReconnected,
  EditorConflictInput,
  EditorConflictOutcome,
  RevisionConflictRead,
} from '@taucad/revisions/revision-effects';
import type { SyncMachineEmitted } from '@taucad/revisions/sync-machine';
import { selectRevisionStatus } from '@taucad/revisions/project-revisions-machine';
import { autoVersionName } from '@taucad/revisions/publish-machine';
import {
  sameRevisionStatus,
  versionedChangePaths as classifiedChangePaths,
} from '@taucad/revisions/revision-projection';
import { isAmbientCut } from '@taucad/revisions/checkout-machine';
import type {
  CheckoutRecord,
  GitRemoteCredential,
  IsomorphicGitCheckoutOptions,
  KeepalivePushOutcome,
  LargeObjectsReport,
  PlaceholderRequest,
  BranchOperation,
  ProjectReadinessReading,
  ReadOutcome,
  RevisionBranchName,
  RevisionCaptureIdentity,
  RevisionCommitAuthor,
  RevisionDiffEntry,
  RevisionDivergence,
  RevisionGraph,
  RevisionGraphRequest,
  RevisionLogRequest,
  RevisionPort,
  RevisionRow,
  RevisionStatusProjection,
  RevisionStreamHandlers,
  RevisionTag,
  RevisionUserActor,
  CloudHoldGuard,
  WorkingCopyOpened,
} from '@taucad/revisions';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import {
  cleanLargeObjects,
  revisionBranchNameSchema,
  guardCloudHold,
  hasCloudHold,
  PendingError,
  publishFailureMessage,
  publishOverHttp,
  readRemoteStorageOverHttp,
  readRevisionDiff,
  readRevisionGraph,
  readRevisionLog,
  readinessOf,
  registerProjectFailureMessage,
  registerProjectOverHttp,
  registrationOrigin,
  revisionCommitAuthorSchema,
  settleReadiness,
  tauRemoteUrl,
  watchRevisionStream,
  safeModeRefusal,
  withCommitAuthor,
  withoutTauCloud,
} from '@taucad/revisions';
import { requireParameterRecord, serializeParameterRecord } from '@taucad/parameters';
import {
  revisionId,
  revisionIdSchema,
  compareRevisionFile,
  captureRevisionTree,
  diffRevisionTrees,
} from '@taucad/revisions/algorithms';
import type { RevisionFileComparison, RevisionId } from '@taucad/revisions/algorithms';
import type {
  FileMode,
  MountTable,
  PendingObjectSource,
  RootedFileSystem,
  WorkspaceFileService,
} from '@taucad/filesystem';
import { workerTimings } from '@taucad/filesystem';
import { isCloudGitRemoteOf } from '@taucad/project-core/cloud-path';
import { migratedWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { ActorOptions, AnyActorLogic } from 'xstate';
import type { ChangeEvent } from '@taucad/types';
import { describeRevisionFailure } from '@taucad/ui-core/lib/revision-failure-copy';
import { logWorkerTimings } from '@taucad/ui-core/lib/worker-timing-report';
import { randomUuid } from '@taucad/utils/id';
import { sha256BytesSync } from '@taucad/utils/hash';
import { createFileSystemBridgePort, fileSystemBridgeActivity } from '@taucad/fs-bridge';
import type { FileSystemBridgeConnection } from '@taucad/fs-bridge';
import { createTurnPlacementPort } from '@taucad/revisions/turn-placement';
import type { TurnPlacementAdapter } from '@taucad/revisions/turn-placement';
import { IndexedDbStorageProvider } from '#db/indexeddb-storage.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { reportToApi } from '#runtime/observability/report-to-api.js';
import type { ReportingConsent } from '@taucad/telemetry/client';
import { fetchGeoSpecCandidates, publishGeoSpecCandidate } from '@taucad/ui-core/lib/geospec-candidate-git';
import type {
  BranchCreated,
  RevisionToast,
  WorkerRevisionCommand,
  WorkerRevisionEvent,
  WorkerRevisionRequest,
  WorkerRevisionResponse,
  WorkerRevisionResult,
} from '@taucad/revisions-ui/types/revision-worker-protocol';

/**
 * The versioned paths one content-change event touches inside this project.
 *
 * The rule itself is `@taucad/revisions`' (W10.5) and takes the classifier it
 * reads; this worker composes Tau's own layout, so its callers pass the event
 * and the route and nothing else.
 *
 * @param event - One authority-level change event.
 * @param projectRoot - The project's route, e.g. `/projects/p1`.
 * @returns Every versioned project-relative path the event touched.
 * @public
 */
export const versionedChangePaths = (event: ChangeEvent, projectRoot: string): readonly string[] =>
  classifiedChangePaths(event, projectRoot, tauPathPolicy);

/**
 * The revision id a page command names, or `undefined` when the value is not one (ID3). A command answers nothing,
 * so a value the host would refuse as `INVALID_REVISION_REQUEST` is dropped here with a warning rather than thrown
 * where no one catches it.
 *
 * @param command - The command's name, for the warning.
 * @param value - The revision id the page sent.
 * @returns The parsed revision id, or `undefined`.
 */
const commandRevisionId = (command: WorkerRevisionCommand['command'], value: string): RevisionId | undefined => {
  const parsed = revisionIdSchema.safeParse(value);
  if (!parsed.success) {
    console.warn(`[revisions] the ${command} command names no revision id, so it is dropped`);
    return undefined;
  }
  return parsed.data;
};

/**
 * The revision id a page read names (`divergence`, `diff`, `compare`, `tag`), parsed where it arrives (ID3). A read
 * answers, so a value that is not one is refused with the host's `INVALID_REVISION_REQUEST`, which the request frame
 * carries back as its error code, never thrown as a bare parse error.
 *
 * @param value - The id the page sent.
 * @param key - The request field it came in, for the message.
 * @returns The revision id.
 * @throws {Error} With code `INVALID_REVISION_REQUEST` when `value` is not a revision id.
 */
const requestRevisionId = (value: string, key: string): RevisionId => {
  const parsed = revisionIdSchema.safeParse(value);
  if (!parsed.success) {
    throw Object.assign(new Error(`Revision request ${key} is not a revision id.`), {
      code: 'INVALID_REVISION_REQUEST',
    });
  }
  return parsed.data;
};

/**
 * The checkout a page command names, or `undefined` when the value is not one (ID3), with a warning; the command is then
 * refused to the page (`refuseCommand`).
 *
 * @param command - The command's name, for the warning.
 * @param value - The checkout id the page sent.
 * @returns The parsed checkout id, or `undefined`.
 */
const commandCheckoutId = (command: WorkerRevisionCommand['command'], value: string): CheckoutId | undefined => {
  const parsed = checkoutIdSchema.safeParse(value);
  if (!parsed.success) {
    console.warn(`[revisions] the ${command} command names no checkout id, so it is refused`);
    return undefined;
  }
  return parsed.data;
};

/**
 * The branch a page command names, or `undefined` when git would refuse it as a branch name (ID3), with a warning; the
 * command is then refused to the page (`refuseCommand`). A *New branch* or *Rename*'s new name is not read here: it is a person's proposal, which the branch verb
 * refuses in its own words (`BRANCH_NAME_INVALID`) on the toast channel.
 *
 * @param command - The command's name, for the warning.
 * @param value - The branch name the page sent.
 * @returns The parsed branch name, or `undefined`.
 */
const commandBranchName = (
  command: WorkerRevisionCommand['command'],
  value: string,
): RevisionBranchName | undefined => {
  const parsed = revisionBranchNameSchema.safeParse(value);
  if (!parsed.success) {
    console.warn(`[revisions] the ${command} command names no branch, so it is refused`);
    return undefined;
  }
  return parsed.data;
};

/**
 * A checkout or branch name a page read names, parsed where it arrives and refused with `INVALID_REVISION_REQUEST`
 * like a revision id that is not one (ID3).
 *
 * @param schema - The kind's schema.
 * @param value - The value the page sent.
 * @param key - The request field it came in, for the message.
 * @returns The parsed value.
 * @throws {Error} With code `INVALID_REVISION_REQUEST` when `value` does not parse.
 */
const requestValue = <T>(
  schema: Readonly<{ safeParse: (value: unknown) => { success: true; data: T } | { success: false } }>,
  value: string,
  key: string,
): T => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw Object.assign(new Error(`Revision request ${key} is not one this project reads.`), {
      code: 'INVALID_REVISION_REQUEST',
    });
  }
  return parsed.data;
};

/** How long a comparison against the checkout waits for a large object a running fill is fetching (D9). */
const compareWaitMilliseconds = 10_000;

/** The sentence a lost compare-and-swap reads as, in the log (the page's words come from its code). */
const casLostMessage = 'Something else changed this project first. Try again.';

/** What the device saw when it found a copy a byte copy: the record devices it shared (OQ20); W7's row field. @public */
export type CloudHeldDetection = Readonly<{ devices: readonly string[]; unreadable?: true }>;

/**
 * The keys one working copy's revision root is opened under (project identity blueprint, W4): the device's key for the
 * directory, which names its routes, locks and marks, and the project the directory is a copy of, which names it to
 * the cloud. `cloudHeld` carries the record devices the device saw when it found the copy a byte copy (OQ19, OQ20);
 * W7's row field.
 *
 * @public
 */
export type WorkerRevisionCopy = Readonly<{
  workingCopyId: WorkingCopyId;
  projectId: string;
  cloudHeld?: CloudHeldDetection;
}>;

/* A linked checkout's route: its working copy's key, then its id (OQ6), as `@taucad/filesystem` spells it. */
const checkoutRouteOf = (key: string, checkoutId: string): string => `/checkouts/${key}/${checkoutId}`;

/**
 * Where this document materializes one working copy's linked checkouts (S4, D4, W2 review R4; project identity OQ6).
 *
 * The browser port asks for a checkout's provider *while it creates it*, before
 * any projection has reported it, so the route cannot come from the page's
 * `configureProjectRoots` — that call arrives after. The worker installs it
 * directly on the mount table instead, at `/checkouts/<workingCopyId>/<id>`, over
 * the tree the copy's registry records under `.tau/checkouts/<projectId>/` on
 * the **project's own** provider: the dot-prefixed space project discovery
 * never scans, no new storage root, no new capability. The page's own re-issue
 * then re-installs the same route from the projection and makes it durable
 * across every later configuration read. Each tree carries its owner's marker,
 * the copy's directory in the root, so two copies of one project in one root
 * never read each other's trees (I14).
 *
 * @param options - The document's mount table and file service.
 * @returns The port option for one working copy.
 * @public
 */
export const createCheckoutRoutes = (options: {
  readonly mountTable: MountTable;
  readonly fileService: Pick<WorkspaceFileService, 'createRootedFileSystem'>;
}): ((copy: WorkerOpenedCopy) => IsomorphicGitCheckoutOptions) => {
  const { mountTable, fileService } = options;
  return ({ key, projectId, workingCopyId }) => {
    const projectOf = (): NonNullable<ReturnType<MountTable['getExactMount']>> => {
      /* The copy's own route, by its key: a second copy of the project has another (W2, W4). */
      const project = mountTable.getExactMount(`/projects/${key}`);
      if (project === undefined) {
        throw new Error(`Project ${projectId} has no route, so its checkouts have nowhere to live.`);
      }
      return project;
    };
    return {
      projectId,
      ...(workingCopyId === undefined ? {} : { workingCopyId }),
      routePrefix: `/checkouts/${key}`,
      root: (id, tree) => {
        const prefix = checkoutRouteOf(key, id);
        const project = projectOf();
        if (mountTable.getExactMount(prefix) === undefined) {
          mountTable.mount(prefix, project.provider, {
            backend: project.backend,
            ...(project.storageRootKey === undefined ? {} : { storageRootKey: project.storageRootKey }),
            providerBasePath: tree,
            class: 'authored',
          });
        }
        /* The revision layer owns the pointers: its views read placeholders as they are (slice a). */
        return fileService.createRootedFileSystem(prefix, undefined, { placeholders: 'raw' });
      },
      /* Trees are placed and owned in the root the copy's route rides (OQ6), read when asked: the route may mount after
       * the port is built. A copy with no route yet keeps the derived places. */
      trees: () => {
        const opened = mountTable.getExactMount(`/projects/${key}`);
        return opened === undefined ? undefined : { files: opened.provider, owner: opened.providerBasePath };
      },
    };
  };
};

/**
 * The authority's source for pending entries (slice a): a read that meets a
 * placeholder goes through to its object, fetched by oid through the project's
 * revisions and written nowhere. A project root is its live checkout; a
 * `/checkouts/<key>/<id>` mount belongs to the open working copy whose key it
 * names. No open project serving it rejects, which the authority answers
 * with `PENDING`, never pointer text.
 *
 * @param roots - The registry's live roots.
 * @returns The source to hand `WorkspaceFileService.setPendingObjectSource`.
 * @public
 */
export const createPendingObjectSource =
  (roots: () => ReadonlyMap<string, Promise<WorkerProjectRevisions>>): PendingObjectSource =>
  async ({ root, path, pointer, localOnly }, signal, progress) => {
    /* The reader's signal only says it stopped waiting: the fetch it joins is the fill's too, and runs on (I10). */
    const request: PlaceholderRequest = {
      signal,
      onProgress: progress,
      ...(pointer === undefined ? {} : { pointer }),
      ...(localOnly === undefined ? {} : { localOnly }),
    };
    const open = roots();
    const projectRoot = /^\/projects\/([^/]+)$/u.exec(root);
    const live = projectRoot === null ? undefined : open.get(projectRoot[1]!);
    if (live !== undefined) {
      const revisions = await live;
      return revisions.resolvePlaceholder(undefined, path, request);
    }
    /* A linked checkout's route names its working copy, whose root alone knows it (OQ6). */
    const checkout = /^\/checkouts\/([^/]+)\/([^/]+)$/u.exec(root);
    const owner = checkout === null ? undefined : open.get(checkout[1]!);
    /* The route's checkout segment is read as a checkout id; one that is not names no checkout this copy serves. */
    const named = checkout === null ? undefined : checkoutIdSchema.safeParse(checkout[2]).data;
    if (owner !== undefined && named !== undefined) {
      try {
        const revisions = await owner;
        return await revisions.resolvePlaceholder(named, path, request);
      } catch (error) {
        /* Waiting for the object is the authority's to answer; any other failure is the copy not serving it. */
        if (error instanceof PendingError) {
          throw error;
        }
      }
    }
    throw new Error(`No open project serves the large object of ${root}/${path}.`);
  };

/** One project's revision root, as the worker's port protocol drives it. @public */
export type WorkerProjectRevisions = Readonly<{
  /** Request one explicit repository push through the scheduler. */
  pushGithub: (repositoryUrl: string) => Promise<void>;
  /** **Keep in sync** for a copy made outside Tau (OQ1, W9); see `ProjectRevisions.keepInSync`. */
  keepInSync: () => Promise<void>;
  /** The revisions half of **Make a separate project** (W9); answers the project the copy becomes. */
  separateCopy: (proposed: string) => Promise<string>;
  /** The person's **Reconnect** of the linked checkouts this copy keeps unlisted (OQ6, W9); answers what it came to. */
  reconnectCheckouts: () => Promise<CheckoutsReconnected>;
  /** Private candidate artifact operations; each rereads device-local consent. */
  fetchGeoSpecCandidates: () => Promise<ReadonlyArray<Uint8Array<ArrayBuffer>>>;
  publishGeoSpecCandidate: (candidate: Uint8Array<ArrayBuffer>) => Promise<'updated' | 'upToDate' | 'rejected'>;
  /** Every verb: fire-and-forget into the tree. */
  send: (command: WorkerRevisionCommand) => void;
  /**
   * Make a branch and wait for the checkout the registry made for it.
   *
   * The correlated form of `send({ command: 'createBranch' })`. The `branch`
   * child owns the verb — it records the selected tree first when there is
   * something to record (P3) — so this resolves on its settlement and rejects
   * on its refusal, with the port's `code` on the error (P4).
   */
  createBranch: (name: string, from?: string) => Promise<BranchCreated>;
  /**
   * Record what is on disk and wait for the answer (C16, contract §6).
   *
   * The correlated form of `send({ command: 'saveRevision' })`. It resolves
   * once the cut has settled — minted, refused by the I5 gate, or failed — and
   * the scheduler has quiesced, so the `hidden` unload registrant can hold the
   * document open until the close revision is in a push rather than letting
   * `pagehide` offer the *previous* push's pack.
   *
   * Resolves rather than rejects at the bound: after it the durable queue is
   * the guarantee and the next open retries (D28).
   */
  saveRevision: (trigger?: 'save' | 'hidden' | 'close') => Promise<CheckoutCutsOutcome>;
  /** Record an editor's overlapping edit as a conflicted revision, and wait for it (D14). */
  recordEditorConflict: (input: EditorConflictInput) => Promise<EditorConflictOutcome>;
  /** Both sides of one conflicted revision as text (rule 8). */
  readConflict: (revision: string) => Promise<RevisionConflictRead>;
  /** One file with its large-object placeholder resolved to its object, or `pending` (D9). */
  readContent: (
    checkoutId: CheckoutId | undefined,
    path: string,
    options?: Readonly<{ wait?: number }>,
  ) => Promise<ReadOutcome>;
  /** Make these paths physical files; rejects with code `PENDING` for one whose object could not be fetched (D9). */
  materialize: (checkoutId: CheckoutId | undefined, paths: readonly string[]) => Promise<void>;
  /** A placeholder's object for the authority's read-through, fetched by oid and written nowhere (slice a). */
  resolvePlaceholder: (
    checkoutId: CheckoutId | undefined,
    path: string,
    request?: PlaceholderRequest,
  ) => Promise<Uint8Array<ArrayBuffer> | undefined>;
  /** One content-change event on a checkout, already filtered to versioned paths. */
  changed: (checkoutId: CheckoutId, paths: readonly string[]) => void;
  /** Make a version of one revision, or with `number` rename that version at its own ref (S31, B6). */
  tag: (input: Readonly<{ name: string; revisionId: string; note?: string; number?: number }>) => Promise<RevisionTag>;
  /** One branch's history, newest first, with its first-parent `Rev N` (I3). */
  log: (request?: RevisionLogRequest) => Promise<readonly RevisionRow[]>;
  /** Every branch's history in one walk, each row naming the line it is drawn on (D2). */
  graph: (request?: RevisionGraphRequest) => Promise<RevisionGraph>;
  /** How far two heads have gone apart, counted by the port rather than by listing both histories. */
  divergence: (head: string, base: string) => Promise<RevisionDivergence>;
  /** Which paths one revision changed, against `from` or its own first parent. */
  diff: (
    revision: string,
    from?: string,
    options?: Readonly<{ against?: 'checkout' }>,
  ) => Promise<readonly RevisionDiffEntry[]>;
  /** One file's text before and after a revision, for *Compare* (S38). */
  compare: (
    revision: string,
    path: string,
    options?: Readonly<{ from?: string; against?: 'checkout' }>,
  ) => Promise<RevisionFileComparison>;
  /** Every settled revision signal this tree published, in order. */
  subscribeEvents: (listener: (event: WorkerRevisionEvent) => void) => () => void;
  /** The restore child's toasts, which only a page can show. */
  subscribeToasts: (listener: (toast: RevisionToast) => void) => () => void;
  /** The projection as it stands, for a port that has just connected. */
  status: () => RevisionStatusProjection;
  subscribe: (listener: (status: RevisionStatusProjection) => void) => () => void;
  /**
   * The root actor itself, for a caller that must prove it stopped.
   *
   * The registry's own bookkeeping empties before `release()` resolves, so
   * "stopped with no child left running" is only a claim if it is read here.
   * `writeGenerations` is each checkout child's own counter, which is where a
   * `changed` has to land to be a change at all (F9, F4).
   */
  inspect: () => Readonly<{
    status: string;
    children: readonly string[];
    writeGenerations: Readonly<Record<string, number>>;
  }>;
  /**
   * Open this project's placement session (W8 TS-S5): the turn-placement port the resident agent host drives. A newer
   * session fences the older one (TS-R6): its later requests are refused and its tools revoked, and the root keeps
   * its turn actors.
   */
  placementSession: () => Promise<TurnPlacementAdapter<FileSystemBridgeConnection>>;
  /**
   * Pull the remote now for the page (XD3, round 27), through the placement session's own pull, and answer whether
   * this device can pull the chat: `false` where that pull is refused `CHAT_NOT_SHARED` (chat sync off, no remote, no
   * record identity). One rule, the placement's, decides it for the page and for the agent host. With no session yet
   * the pull is made as a remote move would make one; that, or a fenced session, evidences no refusal, so it answers
   * `true`.
   */
  pullRemote: (chatId: ChatId) => Promise<boolean>;
  /** Stop the tree and wait for the store's own creation to finish. */
  release: () => Promise<void>;
}>;

/** Dependencies one project's root needs from its worker. @public */
export type WorkerProjectRevisionsOptions = Readonly<{
  /** The project the directory is a copy of: every cloud call names it (I5). */
  projectId: string;
  /** The device's key for the directory: its routes, locks and marks (I7). The project id when absent. */
  workingCopyId?: WorkingCopyId;
  /** The byte-copy detection the copy's first-open hold step is owed for (OQ19); see `RevisionActorsOptions.cloudHeld`. */
  cloudHeld?: CloudHeldDetection;
  /** Told what each open established about the copy: its own record devices and whether it is held (OQ20). */
  onOpened?: (opened: WorkingCopyOpened) => void;
  port: RevisionPort;
  /** This page load started in safe mode: nothing reaches Tau Cloud (W9 R5). Known at creation, never read live. */
  safeMode?: boolean;
  /** A task-scoped transport with its own abort signal, sharing this project's rooted Git store. */
  candidatePort?: (signal: AbortSignal) => RevisionPort;
  /**
   * Offers the last push again under `keepalive`, for `pagehide` (W13).
   *
   * Injected because the client the port speaks through is built where the
   * document's credential rules are (`file-manager.worker.ts`), and the
   * recorder has to wrap *that* client. Absent, `flushKeepalive` answers
   * `nothingToSend` and the durable queue is the whole guarantee.
   */
  keepalive?: () => Promise<KeepalivePushOutcome>;
  /**
   * Marks the history-set push as the one a `pagehide` re-send may carry (W13).
   *
   * D28/S41 name that POST, and nothing in a receive-pack request says which ref
   * set it carries, so the scheduler marks it rather than a recorder guessing
   * from a URL (review 2 R3, P35).
   */
  recordHistoryPush?: <Result>(run: () => Promise<Result>) => Promise<Result>;
  /** One rooted provider per checkout route; `checkout.root` is that route. */
  filesystem: (root: string) => RootedFileSystem | Promise<RootedFileSystem>;
  /**
   * Observe the versioned content changes under one checkout route.
   *
   * Called once per checkout the registry reports, live and linked, and the
   * returned stop is called when that checkout goes (L2-F4). Absent, only
   * `changed` feeds the tree.
   */
  observe?: (root: string, onChanged: (paths: readonly string[]) => void) => () => void;
  /**
   * Whether `observe` reports every write to a checkout before the write
   * resolves, and a change it lost track of as the root `''` (E1). The change
   * bus does; a stand-in that raises only what it is told to does not.
   */
  completeChanges?: boolean;
  /** Timers and time for this project's revision tree (MC-R4); tests pass a `StepClock`. */
  clock?: ActorOptions<AnyActorLogic>['clock'];
  /** The tree's inspector; development passes the console inspector, tests the harness. */
  inspect?: ActorOptions<AnyActorLogic>['inspect'];
  /**
   * Which API origin this document is signed in to, read per use.
   *
   * The worker has no `window.ENV`, so the page tells it — the same fact the
   * remote credential frame already carries (I8). Publishing needs it twice:
   * for the project's Tau Cloud repository URL and for the publication row the
   * API records. `undefined` means this document is not signed in anywhere, and
   * publishing is refused rather than guessed.
   */
  apiBaseUrl?: () => string | undefined;
  /**
   * The page's resolved telemetry consent, read per sync attempt (runtime observability PR-7, AR-W6-02). The worker
   * cannot read the device preference, the cookie banner or the account, so the page says it on the port; only
   * `granted` reports, and absent (never said) reports nothing.
   */
  telemetryConsent?: () => ReportingConsent | undefined;
  /** Whether this project may hold its `revision` long poll now (RV-W5b F12); every project may without it. */
  attention?: RemoteAttention;
}>;

/**
 * Which of this document's live projects holds its `revision` long poll (RV-W5b F12).
 *
 * Every live project watching at once is up to eight 25 s polls on one origin,
 * past HTTP/1.1's six sockets, and every other API request then waits behind
 * them. So only the focused project streams; the others still push and pull as
 * they always did, they just are not woken by another device. A project that
 * gains focus opens its stream and, once the stream's tail is read, pulls once
 * — tail first, so a push between the two reads is in one of them (a1b). One
 * that loses focus closes its stream. A refused stream stays off (F5) until the
 * remote is watched afresh.
 *
 * @public
 */
export type RemoteAttention = Readonly<{
  /** The page's word on whether this project is the focused one. */
  setFocused: (focused: boolean) => void;
  /**
   * Hold one `watch` of the scheduler's until this project is focused.
   *
   * @param open - Starts the real stream with the handlers it is given.
   * @param handlers - The scheduler's handlers.
   * @returns Ends the watch.
   */
  gate: (open: (handlers: RevisionStreamHandlers) => () => void, handlers: RevisionStreamHandlers) => () => void;
}>;

/**
 * One root's tree write in progress (D10): the entry closure it lands first, the view whose index answers what has
 * landed, whether the closure has, every path the write moves aside or writes, and those of them whose own change has
 * been observed since it began.
 */
export type TreeWriteWatch = {
  closure: readonly string[];
  view?: RootedFileSystem;
  landed: boolean;
  touched: ReadonlySet<string>;
  observed: Set<string>;
  /** The watched paths this write has landed for good (STO-25): its own, never another write's. */
  landedPaths?: Set<string>;
  /** The SHA-256 of the `tau.json` bytes its closure lands, once hashed: what the page's manifest is checked against. */
  manifest?: string;
  /** Set once the filesystem says the write failed: none of its landings is the tree, whatever was latched (I7). */
  failed?: boolean;
};

/**
 * Whether a tree write has landed one path for good (STO-25, I7): a path it removes or writes once its own change has
 * been observed and the index no longer has it arriving; any other once the index has none of it arriving, so a
 * placeholder waits for its object's bytes. Unknown (no view, or no tree expected) is never landed.
 *
 * @param write - The root's tree write.
 * @param path - A checkout-relative path.
 * @returns `true` once the write has landed it.
 */
export const treeWriteLanded = (write: TreeWriteWatch, path: string): boolean =>
  (!write.touched.has(path) || write.observed.has(path)) && write.view?.entriesLanded?.([path]) === true;

/**
 * Start unfocused: the page says which project is focused as it binds it.
 *
 * @returns One project's attention.
 * @public
 */
export const createRemoteAttention = (): RemoteAttention => {
  type Watch = {
    readonly open: (handlers: RevisionStreamHandlers) => () => void;
    readonly handlers: RevisionStreamHandlers;
    stop: (() => void) | undefined;
    refused: boolean;
  };
  let focused = false;
  let held: Watch | undefined;
  const begin = (watch: Watch, pullOnTail: boolean): void => {
    watch.stop = watch.open({
      moved: watch.handlers.moved,
      refused: (error) => {
        watch.refused = true;
        watch.stop = undefined;
        watch.handlers.refused(error);
      },
      watching: () => {
        watch.handlers.watching?.();
        if (pullOnTail) {
          /* A wake-up with nothing named: the scheduler pulls, as for any move. */
          watch.handlers.moved({ generation: 0, refs: [] });
        }
      },
    });
  };
  return {
    setFocused: (next) => {
      if (next === focused) {
        return;
      }
      focused = next;
      const watch = held;
      if (watch === undefined || watch.refused) {
        return;
      }
      if (next) {
        begin(watch, true);
        return;
      }
      watch.stop?.();
      watch.stop = undefined;
    },
    gate: (open, handlers) => {
      const watch: Watch = { open, handlers, stop: undefined, refused: false };
      held = watch;
      if (focused) {
        begin(watch, false);
      } else {
        /* No stream, so no tail for the open pull to wait on. */
        handlers.watching?.();
      }
      return () => {
        watch.stop?.();
        watch.stop = undefined;
        if (held === watch) {
          held = undefined;
        }
      };
    },
  };
};

/* A root's project id as Tau Cloud names it, or none when it does not parse as one (route-key cloud identity D11). */
const cloudProjectOfId = (id: string): ProjectId | undefined => {
  const parsed = projectIdSchema.safeParse(id);
  return parsed.success ? parsed.data : undefined;
};

/**
 * Start one project's revision tree in this worker.
 *
 * @param given - The port and the checkout routes; in safe mode, the port is gated from Tau Cloud.
 * @returns The running tree, its projection and its commands.
 * @public
 */
export const createWorkerProjectRevisions = (given: WorkerProjectRevisionsOptions): WorkerProjectRevisions => {
  /* W9 R5: in safe mode every leg that addresses Tau Cloud is refused before any request, stated, never retried. */
  const { candidatePort } = given;
  const options: WorkerProjectRevisionsOptions =
    given.safeMode === true
      ? {
          ...given,
          port: withoutTauCloud(given.port),
          ...(candidatePort === undefined
            ? {}
            : { candidatePort: (signal: AbortSignal) => withoutTauCloud(candidatePort(signal)) }),
        }
      : given;
  const { projectId } = options;
  /* The directory's key on this device: routes, device state and local locks are its (W4; I7). */
  const routeKey: string = options.workingCopyId ?? projectId;
  /* The project as Tau Cloud names it (route-key cloud identity D11): every cloud call takes it, and a root whose id
   * is not a project id (a route key the page could not resolve) makes none. */
  const cloudProjectId = cloudProjectOfId(projectId);
  /* Whether the copy's open concluded: until it does, a copy found to be a byte copy is held (OQ19, I13). */
  let openConcluded = false;
  let cloudHeld = false;
  /* The linked-checkout records the copy keeps unavailable: the page offers Reconnect only while there are some. */
  let unavailableCheckouts = 0;
  /* Set once the status publisher exists; an open that reports before it has nothing to republish yet. */
  let republishHeld: () => void = () => undefined;
  /* The copy is held now: another client of a shared folder may have held it since its open said otherwise (W9). */
  const heardHeld = (): void => {
    if (!cloudHeld) {
      cloudHeld = true;
      republishHeld();
    }
  };
  const cloudGuard: CloudHoldGuard = {
    held: async () => {
      const held =
        (options.cloudHeld !== undefined && !openConcluded) ||
        (await hasCloudHold(await options.filesystem(`/projects/${routeKey}`)));
      /* The worker's own guarded transports (candidates, compare reads) refuse on this answer: the status follows. */
      if (held && openConcluded) {
        heardHeld();
      }
      return held;
    },
    cloudUrl: () => {
      const apiBaseUrl = options.apiBaseUrl?.();
      return apiBaseUrl === undefined || cloudProjectId === undefined
        ? undefined
        : tauRemoteUrl(apiBaseUrl, cloudProjectId);
    },
    ownCloudRepository: (url) => cloudProjectId !== undefined && isCloudGitRemoteOf(url, cloudProjectId),
  };
  /* The GeoSpec candidate transport reaches the cloud too, so it is held as the root's port is. */
  const candidatePortOf =
    options.candidatePort === undefined
      ? undefined
      : (signal: AbortSignal): RevisionPort => guardCloudHold(options.candidatePort!(signal), cloudGuard);
  /* A compare's tree reads may fetch a large object from the cloud, so they are held as the candidate transport is. */
  const comparePort = guardCloudHold(options.port, cloudGuard);
  const candidateStorage = new IndexedDbStorageProvider();
  const candidateConsent = async (): Promise<boolean> => {
    /* The copy's own library row (audit row 14): its key, or, for a tree started without one, the migrated key of its
     * project id. A tree whose key names no row has given no consent. */
    const parsed = options.workingCopyId === undefined ? projectIdSchema.safeParse(projectId) : undefined;
    const key = options.workingCopyId ?? (parsed?.success === true ? migratedWorkingCopyId(parsed.data) : undefined);
    const state = key === undefined ? undefined : await candidateStorage.getProjectLibraryState(key);
    return state?.syncGeoSpecCandidates === true;
  };
  const candidateRemote = async (publishing: boolean): Promise<string> => {
    if (publishing && published.remote.provider === 'github') {
      throw new Error(
        'Automatic GeoSpec candidate publication is unavailable for GitHub. Use Tau for candidate sharing.',
      );
    }
    if (isDesktopTarget()) {
      throw new Error('GeoSpec candidate sharing is available in the browser only.');
    }
    if (
      published.remote.kind === 'none' ||
      published.remote.phase !== 'connected' ||
      (publishing && published.remote.fetchOnly)
    ) {
      throw new Error('This project has no writable connected Git remote for GeoSpec candidates.');
    }
    const remotes = await options.port.listRemotes();
    const configured = remotes.find((remote) => remote.url === published.remote.url);
    if (configured === undefined) {
      throw new Error('The connected Git remote is unavailable.');
    }
    return configured.name;
  };
  /* The page's latest answer, read per mint so signing in or turning anonymity
   * on changes the next revision and rewrites none of the recorded ones. */
  let person: RevisionUserActor | undefined;
  /* That person's linked forge identity (D33), for the git author line alone: no record carries it (I3). */
  let commitAuthor: RevisionCommitAuthor | undefined;
  /* Who every capture in this document is by (B1, I1), read per mint. There is
   * no fallback id: the page names the person (`setActor`) before it opens the
   * project, so a capture with no person is refused rather than recorded under
   * a stand-in. */
  const identity: RevisionCaptureIdentity = {
    via: 'browser',
    resolve: ({ runId }) => {
      if (person === undefined) {
        throw new Error('This page has not named who its revisions are by yet.');
      }
      /* A cut a run holds is the agent's: `git log`'s author stays the person
       * through `onBehalfOf`, while `Tau-Actor` names the model. */
      return runId === undefined ? person : { kind: 'agent', id: 'agent', runId, onBehalfOf: person };
    },
  };
  /* The page's own answer, read per use: a chat ref written under the wrong
   * device id would overwrite another device's log segment (W17). */
  let device: string | undefined;
  /** Monotonic per checkout, one increment per content-change event (A38, F9). */
  const generations = new Map<string, number>();
  /* The live placement session, if the agent host opened one (TS-S5). */
  let session: TurnPlacementAdapter<FileSystemBridgeConnection> | undefined;
  const listeners = new Topic<RevisionStatusProjection>({ name: 'WorkerProjectRevisions' });
  const events = new Topic<WorkerRevisionEvent>({ name: 'WorkerProjectRevisionEvents' });
  const toasts = new Topic<RevisionToast>({ name: 'WorkerProjectRevisionToasts' });
  /**
   * Answer a page command whose branch or checkout is not one (ID3) on the channel a refused branch verb answers on, so a
   * click never silently does nothing; the page words it from the code.
   *
   * @param operation - The branch verb refused, or `undefined` for a pin.
   * @param branch - The branch the command named, as sent.
   * @param code - `BRANCH_NAME_INVALID` for a branch git would refuse, `INVALID_REVISION_REQUEST` for a checkout id.
   */
  const refuseCommand = (
    operation: BranchOperation | undefined,
    branch: string | undefined,
    code: 'BRANCH_NAME_INVALID' | 'INVALID_REVISION_REQUEST',
  ): void => {
    toasts.emit({
      type: 'error',
      subject: 'branch',
      ...(operation === undefined ? {} : { operation }),
      ...(branch === undefined ? {} : { branch }),
      message:
        code === 'BRANCH_NAME_INVALID'
          ? 'That is not a name a branch can have.'
          : 'That checkout is not one this project has.',
      code,
    });
  };
  /* Each checkout's large-object fill, as the effects last told it; the selected one rides the projection. */
  const largeObjects = new Map<string, LargeObjectsReport>();
  /* Checkouts whose fill has given its word; until then an absent facet is silence, not "filled" (D10). */
  const largeObjectsTold = new Set<string>();
  /* Each checkout's running fill: when it began and how many objects it fetches, for its timing line at the end. */
  const fillWindows = new Map<string, Readonly<{ startedAt: number; objects: number }>>();
  const timeFill = (report: LargeObjectsReport): void => {
    const window = fillWindows.get(report.checkoutId);
    if (report.facet !== undefined && report.facet.phase !== 'failed') {
      if (window === undefined) {
        fillWindows.set(report.checkoutId, { startedAt: workerTimings.now(), objects: report.facet.totalObjects });
      }
      return;
    }
    if (window !== undefined) {
      fillWindows.delete(report.checkoutId);
      /* A failure names its reason: the facet carries it, and without it a dead end cannot be diagnosed. */
      const outcome = report.facet === undefined ? 'fill' : `failed fill (${report.facet.error ?? 'no reason given'})`;
      logWorkerTimings(`${outcome} of ${String(window.objects)} objects`, workerTimings.summarize(window.startedAt));
    }
  };
  /* How many applies are writing each checkout root, as `onApplyingTree` brackets them; rides the projection. */
  const applying = new Map<string, number>();
  /* How many writes of another revision's tree each checkout has begun: each is a new tree for readiness (D10, I7). */
  const treeWrites = new Map<string, number>();
  /* How many host writes (applies and fill flushes) are open on each checkout root. */
  const writing = new Map<string, number>();
  /*
   * D10: each root's tree write in progress, with the entry closure it lands
   * first, and the view whose index answers when that closure has landed.
   * `landed` is set once the index says so, and stays until the write ends.
   */
  const entryClosures = new Map<string, TreeWriteWatch>();
  const entryClosureLanded = (root: string | undefined): boolean => {
    const entry = root === undefined ? undefined : entryClosures.get(root);
    if (entry === undefined || entry.failed === true) {
      return false;
    }
    /*
     * Asked live while the write is open: a write that failed answers `false` from its failure through its rollback,
     * so a latched landing never outlives it (I7). Once the write's expectation has ended, the latch stands.
     */
    const now = entry.view?.entriesLanded?.(entry.closure);
    if (now === true) {
      entry.landed = true;
    }
    return now !== false && entry.landed;
  };
  /*
   * STO-25: the paths open file panes wait on (`watchLanding`), by watcher, and of each root the tree write whose
   * landings speak for it. Only what that write itself proves counts (I7): a path it touches once its own change was
   * observed and the index no longer has it arriving, any other once the index has none of it arriving (a placeholder
   * arrives until its object's bytes do). Kept with the write until the next tree write or a failed one, so a pane
   * never closes again on the same tree; unknown is never landed.
   *
   * A tree write that begins while another still holds the root is the failed one's rollback (`materializeTree`
   * holds the failed write's release across it): it puts the prior tree back, which is not the tree being opened, so
   * no landing is named on that root until every write on it has ended, and none of theirs after.
   */
  const landingWatchers = new Map<string, readonly string[]>();
  const landingWrites = new Map<string, TreeWriteWatch>();
  const closureWrites = new Map<string, number>();
  const recovering = new Set<string>();
  /*
   * Roots whose tree write the filesystem said failed, until every write on the root (its rollback too) is released:
   * the reading is of another tree from the failure on, never the `entryReady` the write had reached (I7).
   */
  const failing = new Set<string>();
  let watchedPaths: ReadonlySet<string> = new Set();
  /* Each watched path the write has newly landed, recorded on it; `true` when any was. */
  const recordLandings = (write: TreeWriteWatch, paths: Iterable<string>): boolean => {
    let added = false;
    if (write.view?.entriesLanded === undefined) {
      return added;
    }
    for (const path of paths) {
      if (write.landedPaths?.has(path) !== true && treeWriteLanded(write, path)) {
        write.landedPaths ??= new Set();
        write.landedPaths.add(path);
        added = true;
      }
    }
    return added;
  };
  const landedOf = (root: string | undefined): readonly string[] | undefined => {
    const write = root === undefined ? undefined : landingWrites.get(root);
    if (
      root === undefined ||
      write === undefined ||
      write.failed === true ||
      watchedPaths.size === 0 ||
      recovering.has(root)
    ) {
      return undefined;
    }
    if (entryClosures.get(root) === write) {
      recordLandings(write, watchedPaths);
    }
    const answered = [...watchedPaths].filter((path) => write.landedPaths?.has(path) === true).toSorted();
    return answered.length === 0 ? undefined : answered;
  };
  /*
   * STO-25: the `tau.json` the root's tree write landed with its entry closure, kept with the write as its landings
   * are: never a failed write's nor a rollback's, and unknown until the closure has landed (I7).
   */
  const entryManifestOf = (root: string | undefined): string | undefined => {
    const write = root === undefined ? undefined : landingWrites.get(root);
    if (root === undefined || write?.manifest === undefined || write.failed === true || recovering.has(root)) {
      return undefined;
    }
    /* While the write is open its landing is asked live; after, the latch it reached stands. */
    const landed = entryClosures.get(root) === write ? entryClosureLanded(root) : write.landed;
    return landed ? write.manifest : undefined;
  };
  const watchEntryClosure = async (
    root: string,
    write: Readonly<{ closure: readonly string[]; touched: readonly string[]; manifest?: Uint8Array<ArrayBuffer> }>,
  ): Promise<void> => {
    const { closure, touched, manifest } = write;
    const entry: TreeWriteWatch = { closure, landed: false, touched: new Set(touched), observed: new Set() };
    entryClosures.set(root, entry);
    /* A new tree: what the last write landed says nothing of this one's. */
    landingWrites.set(root, entry);
    /* Named as the write begins, so its first reading at `entryReady` already carries it; a `tau.json` is small. */
    if (manifest !== undefined) {
      entry.manifest = sha256BytesSync(manifest);
    }
    try {
      entry.view = await options.filesystem(root);
    } catch (error) {
      /* Without the view the reading stays at treeReady until the write ends: late, never wrong (I7). */
      console.warn('[revisions] the entry closure cannot be watched', error);
      return;
    }
    /* The write's end is read again at once: a failed one's landings, and its manifest, stop speaking (I7). */
    const stop = entry.view.onExpectationEnd?.(({ failed }) => {
      stop?.();
      if (failed) {
        entry.failed = true;
        failing.add(root);
      }
      republish();
    });
    republish();
  };
  /* Checkouts whose last write of another revision's tree failed: that tree is never read as written (D10, I7). */
  /* The head each was at when the reading first saw the failure: a new head ends it. */
  const failedTreeWrites = new Map<string, Readonly<{ seen: boolean; head?: string | undefined }>>();
  /* Each checkout's changes observed while a host write held its root: raised once, together, when the last closes. */
  const deferredChanges = new Map<CheckoutId, Readonly<{ root: string; paths: Set<string> }>>();

  const {
    actor,
    settled,
    turns,
    recordEditorConflict,
    readConflict,
    readContent,
    materialize,
    resolvePlaceholder,
    checkLargeObjects,
    pullsChats,
    keepInSync,
    separateCopy,
    reconnectCheckouts,
  } = createProjectRevisionsActor({
    port: withCommitAuthor(options.port, (who) => (who.id === person?.id ? commitAuthor : undefined)),
    projectId,
    ...(options.workingCopyId === undefined ? {} : { workingCopyId: options.workingCopyId }),
    ...(options.cloudHeld === undefined ? {} : { cloudHeld: options.cloudHeld }),
    onOpened: (opened) => {
      openConcluded = true;
      /* The status says whether the copy is held, as each open and each choice reports it (OQ1, W9). */
      cloudHeld = opened.held;
      republishHeld();
      options.onOpened?.(opened);
    },
    onCloudHeld: heardHeld,
    onCheckoutsListed: (unavailable) => {
      if (unavailable !== unavailableCheckouts) {
        unavailableCheckouts = unavailable;
        republishHeld();
      }
    },
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.inspect === undefined ? {} : { inspect: options.inspect }),
    /* Only a feed that sees every write lets a cut skip the files it did not name (E1). */
    completeChanges: options.completeChanges === true && options.observe !== undefined,
    deviceId: () => device,
    ...(options.recordHistoryPush === undefined ? {} : { recordHistoryPush: options.recordHistoryPush }),
    /*
     * The scheduler's three exits need to know whether this document can reach
     * anything (S41). A worker has the events itself — `globalThis` is a
     * `WorkerGlobalScope` and fires `online`/`offline` — so nothing is injected
     * from the page for this one.
     */
    /* D12: the same `.tau/parameters/**` codec the desktop host injects, at every merge. */
    parameters: { read: requireParameterRecord, serialize: serializeParameterRecord },
    /*
     * D13: another device's push wakes this open project over the API's long
     * poll, with this document's session — the same cookie the git routes take.
     * The origin is read per request, so a page that names it later is heard.
     */
    remoteMoves: (input, handlers) => {
      if (options.safeMode === true) {
        /* No long poll to Tau Cloud in safe mode. */
        return () => undefined;
      }
      const open = (streamHandlers: RevisionStreamHandlers): (() => void) =>
        watchRevisionStream(
          {
            projectId: input.projectId,
            apiBaseUrl: () => options.apiBaseUrl?.(),
            auth: () => ({ kind: 'cookie' }),
          },
          streamHandlers,
        );
      return options.attention === undefined ? open(handlers) : options.attention.gate(open, handlers);
    },
    connectivity: (report) => {
      const online = (): void => {
        report(true);
      };
      const offline = (): void => {
        report(false);
      };
      globalThis.addEventListener('online', online);
      globalThis.addEventListener('offline', offline);
      return () => {
        globalThis.removeEventListener('online', online);
        globalThis.removeEventListener('offline', offline);
      };
    },
    identity,
    filesystem: async (checkout) => options.filesystem(checkout.root),
    /* Tau Cloud's repository for this project, from the origin the page named. */
    remoteUrl: (id) => {
      const apiBaseUrl = options.apiBaseUrl?.();
      const remoteProjectId = cloudProjectOfId(id);
      return apiBaseUrl === undefined || remoteProjectId === undefined
        ? undefined
        : tauRemoteUrl(apiBaseUrl, remoteProjectId);
    },
    /* D18: the owner's usage for the Sync region, with the page's own session. */
    remoteStorage: async () => {
      const apiBaseUrl = options.safeMode === true ? undefined : options.apiBaseUrl?.();
      return apiBaseUrl === undefined || cloudProjectId === undefined
        ? undefined
        : readRemoteStorageOverHttp(apiBaseUrl, { kind: 'cookie' }, cloudProjectId);
    },
    /* P51: connecting registers the project before anything asks the remote
     * for an advertisement it would otherwise answer `404`. */
    registerRemoteProject: async (id) => {
      if (options.safeMode === true) {
        throw safeModeRefusal();
      }
      let name: string | undefined;
      try {
        /* The copy's own route, by its key; the cloud is told the project id (I5). */
        const filesystem = await options.filesystem(`/projects/${routeKey}`);
        const manifest = JSON.parse(await filesystem.readFile('tau.json', 'utf8')) as {
          readonly name?: unknown;
        };
        name = typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : undefined;
      } catch {
        /* Registration still makes an empty or incomplete local project
         * recoverable; the API's fallback name is honest until tau.json exists. */
      }
      const apiBaseUrl = options.apiBaseUrl?.();
      if (apiBaseUrl === undefined) {
        /* No origin means no session: the same sentence the API's own 401
         * answers, from the one ladder both hosts read (C6). */
        throw new Error(registerProjectFailureMessage(401));
      }
      const registeredProjectId = cloudProjectOfId(id);
      if (registeredProjectId === undefined) {
        /* A root whose id names no cloud project registers nothing: the cloud would only refuse it. */
        throw new Error(registerProjectFailureMessage(404));
      }
      /* B4c: a project its linked import tied to a GitHub repository says so, so
       * the push check admits the commits Tau did not record (B4). */
      await registerProjectOverHttp(
        apiBaseUrl,
        { kind: 'cookie' },
        {
          id: registeredProjectId,
          name,
          ...registrationOrigin(await options.port.listRemotes()),
        },
      );
    },
    publishPublication: async (input) => {
      if (options.safeMode === true) {
        throw safeModeRefusal();
      }
      const apiBaseUrl = options.apiBaseUrl?.();
      if (apiBaseUrl === undefined) {
        throw new Error(publishFailureMessage(401));
      }
      /* The document's session is the whole credential (I8): nothing is carried
       * through this module and nothing is written under the project. */
      return publishOverHttp(apiBaseUrl, { kind: 'cookie' }, input);
    },
    onChatsProjected: (projected) => {
      /* The merge names chats as other devices stored them: one the chat id kind refuses has no live view to refresh,
       * but it is still listed, so the event is emitted even when no id parses and the page rereads its listing. */
      const chatIds = projected.flatMap((chatId) => chatIdSchema.safeParse(chatId).data ?? []);
      events.emit({ type: 'chats.projected', projectId, chatIds });
    },
    /* Files open before their large objects arrive (the operator's "open the UI, model waits"): the page's viewer waits on this. */
    onLargeObjects: (report) => {
      timeFill(report);
      largeObjectsTold.add(report.checkoutId);
      if (report.facet === undefined) {
        largeObjects.delete(report.checkoutId);
      } else {
        largeObjects.set(report.checkoutId, report);
      }
      republish();
    },
    /*
     * The page's file tree holds its re-reads for a root while an apply writes
     * it, and lists it once after. A fill's flush is left out: it replaces
     * placeholders in place, once a second for minutes, and a hold taken and
     * released per flush re-listed every directory it touched each time.
     */
    onApplyingTree: ({ id, root }, paths, bracket) => {
      const holdsTree = bracket?.purpose !== 'fill';
      const startedAt = workerTimings.now();
      /* A new tree: the old one's fill has ended silently, and the reading waits for the new one's word. */
      if (bracket?.purpose === 'tree') {
        treeWrites.set(id, (treeWrites.get(id) ?? 0) + 1);
        failedTreeWrites.delete(id);
        largeObjectsTold.delete(id);
        largeObjects.delete(id);
        fillWindows.delete(id);
      }
      if (holdsTree) {
        applying.set(root, (applying.get(root) ?? 0) + 1);
      }
      if (bracket?.closure !== undefined) {
        const open = (closureWrites.get(root) ?? 0) + 1;
        closureWrites.set(root, open);
        if (open > 1) {
          /* A rollback inside a failed write: the prior tree, not the one being opened (I7). */
          recovering.add(root);
        }
        // async-iife: bootstrap -- the view is opened once per write; the reading follows as it lands.
        void watchEntryClosure(root, {
          closure: bracket.closure,
          touched: paths,
          /*
           * Only a write of another revision's tree (an open, restore, switch or pull) names its manifest: a write into
           * the checkout's own tree (a turn's apply) is no first view, and whether its closure was read landed before
           * its release would otherwise decide whether it is named (STO-25, I7).
           */
          ...(bracket.manifest === undefined || bracket.purpose !== 'tree' ? {} : { manifest: bracket.manifest }),
        });
      }
      writing.set(root, (writing.get(root) ?? 0) + 1);
      republish();
      let released = false;
      return (outcome) => {
        if (released) {
          return;
        }
        released = true;
        if (bracket?.closure !== undefined) {
          const open = (closureWrites.get(root) ?? 1) - 1;
          if (open > 0) {
            closureWrites.set(root, open);
          } else {
            closureWrites.delete(root);
          }
          const recovered = open === 0 && recovering.delete(root);
          if (open === 0) {
            failing.delete(root);
          }
          if (outcome?.failed === true || recovered) {
            /* A failed write's tree is not the tree, nor a rollback's (I7): nothing either landed opens a pane. */
            landingWrites.delete(root);
          }
        }
        if (bracket?.purpose === 'tree' && outcome?.failed === true) {
          failedTreeWrites.set(id, { seen: false });
        } else if (holdsTree && outcome?.failed !== true) {
          /* A later write that held the tree and landed (a rollback, say) wrote the checkout whole again. */
          failedTreeWrites.delete(id);
        }
        closeWrite(root);
        if (!holdsTree) {
          return;
        }
        /* An apply that wrote nothing has nothing to account for; to the second, a window may include its neighbours. */
        if (paths.length > 0) {
          logWorkerTimings(`apply of ${String(paths.length)} paths`, workerTimings.summarize(startedAt));
        }
        const remaining = (applying.get(root) ?? 1) - 1;
        if (remaining === 0) {
          applying.delete(root);
          entryClosures.delete(root);
        } else {
          applying.set(root, remaining);
        }
        republish();
      };
    },
  });

  /* The last readiness reading: settled here, where the fill and the apply bracket are merged (D10, I7). */
  let readiness: ProjectReadinessReading | undefined;
  const statusOf = (snapshot: ReturnType<typeof actor.getSnapshot>): RevisionStatusProjection => {
    const status = selectRevisionStatus(snapshot);
    const facet = status.checkoutId === undefined ? undefined : largeObjects.get(status.checkoutId)?.facet;
    const applyingRoots = [...applying.keys()].toSorted();
    const landed = landedOf(status.checkoutRoot);
    const entryManifest = entryManifestOf(status.checkoutRoot);
    const merged: RevisionStatusProjection = {
      ...status,
      ...(cloudHeld ? { held: true } : {}),
      ...(unavailableCheckouts > 0 ? { unavailableCheckouts } : {}),
      ...(facet === undefined ? {} : { largeObjects: facet }),
      ...(applyingRoots.length === 0 ? {} : { applyingRoots }),
      ...(landed === undefined ? {} : { landedPaths: landed }),
      ...(entryManifest === undefined ? {} : { entryManifest }),
    };
    if (status.checkoutId !== undefined && failedTreeWrites.has(status.checkoutId)) {
      const failedAt = failedTreeWrites.get(status.checkoutId);
      if (failedAt?.seen === false) {
        failedTreeWrites.set(status.checkoutId, { seen: true, head: status.headRevisionId });
      } else if (failedAt?.head !== status.headRevisionId) {
        failedTreeWrites.delete(status.checkoutId);
      }
    }
    const treeWriteFailed =
      (status.checkoutId !== undefined && failedTreeWrites.has(status.checkoutId)) ||
      (status.checkoutRoot !== undefined && failing.has(status.checkoutRoot));
    readiness = settleReadiness(
      readiness,
      readinessOf(
        {
          ...merged,
          entryClosureLanded: entryClosureLanded(status.checkoutRoot),
          treeWriteFailed,
        },
        status.checkoutId !== undefined && largeObjectsTold.has(status.checkoutId),
        status.checkoutId === undefined ? 0 : (treeWrites.get(status.checkoutId) ?? 0),
      ),
    );
    return { ...merged, readiness: readiness.state, ...(treeWriteFailed ? { treeWriteFailed } : {}) };
  };
  let published: RevisionStatusProjection = statusOf(actor.getSnapshot());
  const republish = (): void => {
    const next = statusOf(actor.getSnapshot());
    if (sameRevisionStatus(published, next)) {
      return;
    }
    published = next;
    listeners.emit(next);
  };
  republishHeld = republish;

  actor.subscribe((snapshot) => {
    /* Settled changes only: the machine passes through `minting`/`dirty` more
     * often than the projection's own fields move, and a page that re-rendered
     * on every internal transition would paint frames nobody asked for. */
    const next = statusOf(snapshot);
    if (sameRevisionStatus(published, next)) {
      return;
    }
    published = next;
    listeners.emit(next);
  });
  /* The three host revision facts, from the machines that emit them — the same
   * three `packages/host/src/revisions.ts` writes into a chat's durable log, in
   * the same schema (S9). */
  actor.on('turnFinalized', (settlement) => {
    // async-iife: bootstrap -- a settlement report never fails a turn; the
    // revision is already recorded and the graph answers either way.
    void (async (): Promise<void> => {
      try {
        events.emit(await describeTurnSettlement(options.port, projectId, settlement));
      } catch {
        /* Reporting only: a page that missed the notice re-reads the graph. */
      }
    })();
  });
  actor.on('turnConflicted', (settlement) => {
    events.emit({
      type: 'turn.conflicted',
      turnId: settlement.turnId,
      runId: settlement.runId,
      chatId: settlement.chatId,
      checkoutId: settlement.checkoutId,
    });
  });
  /* The outcome no settlement carries, emitted by the root itself (W6). */
  actor.on('turnReleased', (event) => {
    const failure = describeTurnRelease(event);
    if (failure === undefined) {
      return;
    }
    events.emit(failure);
    console.error('[revisions] turn', failure.code, failure.reason);
  });
  /*
   * A host write's own change events, one per file, would each re-enter the
   * checkout's comparison and start another capture of the whole tree. Held
   * while the write is open, they reach the checkout as one change naming
   * every path, which is the same content-change fact once (F9: one
   * generation per raised change; a deferred write is late, never lost).
   */
  const observedChange = (checkoutId: CheckoutId, root: string, paths: readonly string[]): void => {
    if ((writing.get(root) ?? 0) === 0) {
      changed(checkoutId, paths);
      return;
    }
    /* A tree write's own files: the reading may reach `entryReady` as its closure lands (D10), and a watched path may
       land; until the index has caught up with a watched path's own change, each change asks again. */
    const entry = entryClosures.get(root);
    if (entry !== undefined) {
      for (const path of paths) {
        if (entry.touched.has(path)) {
          entry.observed.add(path);
        }
      }
      /* Only the watched paths this write has yet to land are asked of the index; a projection is built only when
         the closure may have landed or one of them now has. */
      const owed =
        landingWrites.get(root) === entry && !recovering.has(root)
          ? [...watchedPaths].filter((path) => entry.landedPaths?.has(path) !== true)
          : [];
      if (!entry.landed || (owed.length > 0 && recordLandings(entry, owed))) {
        republish();
      }
    }
    const held = deferredChanges.get(checkoutId) ?? { root, paths: new Set<string>() };
    for (const path of paths) {
      held.paths.add(path);
    }
    deferredChanges.set(checkoutId, held);
  };
  const closeWrite = (root: string): void => {
    const remaining = (writing.get(root) ?? 1) - 1;
    if (remaining > 0) {
      writing.set(root, remaining);
      return;
    }
    writing.delete(root);
    for (const [checkoutId, held] of deferredChanges) {
      if (held.root === root) {
        deferredChanges.delete(checkoutId);
        /* Raised from the write's release, which runs in the apply's own `finally`: a failure here
         * must not replace the apply's error, nor stop the other checkouts' changes. */
        try {
          changed(checkoutId, [...held.paths].toSorted());
        } catch (error) {
          console.error('[revisions] a held change could not be raised', error);
        }
      }
    }
  };
  const changed = (checkoutId: CheckoutId, paths: readonly string[]): void => {
    workerTimings.count('revisions.changed');
    /* One increment per content-change event, whatever its path count: the
     * checkout takes `Math.max` of it across a mint, so a counter that
     * repeated would hide a write that landed during one (F9, F4). */
    const generation = (generations.get(checkoutId) ?? 0) + 1;
    generations.set(checkoutId, generation);
    actor.send({ type: 'changed', checkoutId, paths, generation });
    events.emit({ type: 'checkout.changed', checkoutId, paths });
  };
  /*
   * L2-F4: one observation per checkout, each raising against its own id.
   *
   * A write under a linked checkout's route used to be credited to whichever
   * checkout the workbench showed, and one under the live route while the
   * workbench showed a linked checkout was credited to that one. Reconciled
   * from the registry on every snapshot, so a checkout made or removed later
   * is observed or let go with it.
   */
  const observations = new Map<CheckoutId, () => void>();
  const observeCheckouts = (checkouts: readonly CheckoutRecord[]): void => {
    const { observe } = options;
    if (observe === undefined) {
      return;
    }
    const known = new Set(checkouts.map((checkout) => checkout.id));
    for (const [id, stop] of observations) {
      if (!known.has(id)) {
        stop();
        observations.delete(id);
      }
    }
    for (const checkout of checkouts) {
      if (!observations.has(checkout.id)) {
        observations.set(
          checkout.id,
          observe(checkout.root, (paths) => {
            observedChange(checkout.id, checkout.root, paths);
          }),
        );
      }
    }
  };
  const observing = actor.subscribe((snapshot) => {
    observeCheckouts(snapshot.context.checkouts);
  });
  const stopObserving = (): void => {
    observing.unsubscribe();
    for (const stop of observations.values()) {
      stop();
    }
    observations.clear();
  };
  actor.start();
  published = statusOf(actor.getSnapshot());
  /* W36 D1: each settled push or pull, on the existing telemetry ingest. The desktop's disk host reports its own.
   * PR-7 (AR-W6-02): only under the page's resolved consent, so the switch stops it; `unknown` sends nothing. */
  actor.getSnapshot().children.sync?.on('syncAttempt', (attempt: SyncMachineEmitted & { type: 'syncAttempt' }) => {
    const apiBaseUrl = options.apiBaseUrl?.();
    if (apiBaseUrl === undefined || isDesktopTarget() || options.telemetryConsent?.() !== 'granted') {
      return;
    }
    const { type: _type, durationMilliseconds, ...detail } = attempt;
    reportToApi({
      reportUrl: `${apiBaseUrl}/v1/telemetry/ingest`,
      name: 'observability.syncAttempt',
      duration: durationMilliseconds,
      detail: { ...detail, placement: 'browser' },
    });
  });
  /* After `start`, because the invoked children exist only once the root runs.
   * Restore's toasts are the one thing in this tree that needs a person to see
   * them, so they cross the port rather than being re-derived on the page. */
  const restoreChild = actor.getSnapshot().children.restore;
  restoreChild?.on('toast.restored', (toast) => {
    toasts.emit({
      type: 'restored',
      mode: toast.mode,
      revisionId: toast.revisionId,
      revisionNumber: toast.revisionNumber,
    });
  });
  restoreChild?.on('toast.undone', (toast) => {
    toasts.emit({ type: 'undone', revisionNumber: toast.revisionNumber });
  });
  restoreChild?.on('toast.error', (toast) => {
    toasts.emit({
      type: 'error',
      subject: 'restore',
      message: toast.message,
      ...(toast.code === undefined ? {} : { code: toast.code }),
      ...(toast.revisionNumber === undefined ? {} : { revisionNumber: toast.revisionNumber }),
    });
  });
  /* The branch verbs settle out of sight of the region that started them — a
   * *Discard* the registry refused has no row left to say so on (A25's "no
   * lease removal is silent"). */
  /* D10 answers *Switch* with a refusal the person who asked must see: a verb
   * that quietly does nothing is exactly what "no outcome is silent" forbids
   * (A25, I12; review R3). A re-root moves no file, so no branch verb settles
   * it; it still says so, with the branch to go back to (I11). */
  /*
   * A save that failed says why (I12, W18 DEF-7).
   *
   * The Revisions pane counted it — `attention` — and named nothing, so a cut
   * that died on, say, a missing `Buffer` read as "one change could not be
   * saved" forever. A cut carrying a `turn` is already reported to the chat
   * that asked for it, through the admission the turn refuses; this channel is
   * for the ambient ones nobody is watching a spinner for.
   */
  actor.on('cutFailed', (failure) => {
    if (!isAmbientCut(failure)) {
      return;
    }
    toasts.emit({ type: 'error', subject: 'save', message: failure.reason });
  });
  /*
   * D3: a lost CAS on a save a person asked for is an answer they see, not a count.
   *
   * Only `save`: an operation's own cut is answered by the child that asked,
   * and an `idle`, `hidden` or `close` cut nobody pressed anything for heals
   * itself — the checkout re-reads, rests dirty, and the next window records
   * the same bytes (I5, N6) — so saying so would be noise under two clients.
   */
  actor.on('casLost', (lost) => {
    if (lost.turn !== undefined || lost.trigger !== 'save') {
      return;
    }
    toasts.emit({ type: 'error', subject: 'save', message: casLostMessage, code: 'CAS_LOST' });
  });
  actor.on('nothingToSave', (event) => {
    if (event.trigger === 'save') {
      toasts.emit({ type: 'nothingToSave', ...(event.heldBy === undefined ? {} : { heldBy: event.heldBy }) });
    }
  });
  actor.on('switchRefused', (refusal) => {
    toasts.emit({ type: 'refused', branch: refusal.branch, reason: refusal.reason });
  });
  actor.on('switchResolved', (resolved) => {
    if (resolved.mode === 'reroot') {
      toasts.emit({
        type: 'branch',
        operation: 'switch',
        branch: resolved.branch,
        ...(resolved.from === undefined ? {} : { from: resolved.from }),
      });
    }
  });
  actor.on('childToast', ({ type: _type, ...toast }) => {
    toasts.emit({ ...toast, type: 'notice' });
  });
  /* A conflicted merge is the one outcome that looks like nothing happening:
   * the branch merged into is byte-identical afterwards, on purpose (A22). */
  actor.on('mergeConflicted', (conflicted) => {
    toasts.emit({
      type: 'mergeConflicted',
      branch: conflicted.branch,
      into: conflicted.into,
      paths: conflicted.paths,
    });
  });
  /* The two resolution facts a page has to act on: the marker text an editor
   * opens, and the request that a chat be asked to resolve one (S33, W10). */
  actor.on('conflictMaterialized', (materialized) => {
    toasts.emit({
      type: 'conflictText',
      revisionId: materialized.revisionId,
      path: materialized.path,
      text: materialized.text,
      ours: materialized.ours,
      theirs: materialized.theirs,
    });
  });
  /* C44: the refusal travels the same way the text does, so the pane that asked
   * for a file learns that nothing is coming instead of waiting to assume it. */
  actor.on('conflictMaterializationFailed', (failed) => {
    toasts.emit({
      type: 'conflictTextFailed',
      revisionId: failed.revisionId,
      path: failed.path,
      reason: failed.reason,
    });
  });
  actor.on('turnRequested', (requested) => {
    toasts.emit({
      type: 'resolveWithChat',
      revisionId: requested.revisionId,
      checkoutId: requested.checkoutId,
      paths: requested.paths,
    });
  });
  const branchChild = actor.getSnapshot().children.branch;
  branchChild?.on('toast.branch', (toast) => {
    toasts.emit({
      type: 'branch',
      operation: toast.operation,
      branch: toast.branch,
      ...(toast.checkoutId === undefined ? {} : { checkoutId: toast.checkoutId }),
      ...(toast.checkoutRoot === undefined ? {} : { checkoutRoot: toast.checkoutRoot }),
      ...(toast.from === undefined ? {} : { from: toast.from }),
      ...(toast.saved === undefined ? {} : { saved: toast.saved }),
      ...(toast.revisionId === undefined || toast.before === undefined
        ? {}
        : { revisionId: toast.revisionId, before: toast.before }),
    });
  });
  branchChild?.on('toast.error', (toast) => {
    /* The page phrases the busy refusal from its code like any other (RM-R11). */
    toasts.emit({
      type: 'error',
      subject: 'branch',
      ...(toast.operation === undefined ? {} : { operation: toast.operation }),
      ...(toast.branch === undefined ? {} : { branch: toast.branch }),
      message: toast.message,
      ...(toast.code === undefined ? {} : { code: toast.code }),
    });
  });

  /**
   * Cut the selected checkout for an explicit *Save* and wait for the tree's own answer (C16).
   *
   * The four settled outcomes are the machine's own emissions — minted,
   * refused by the I5 gate or the fresh fence, failed, or lost to another
   * writer's compare-and-swap (D3) — each naming this request (B8: an answer),
   * so no bound waits on it. `hidden` and `close` record every checkout
   * instead, through `awaitCheckoutCuts`: a `close` cut is answered the same
   * way, and only `hidden` keeps a bound, since the page may be frozen (B8).
   *
   * @returns When the cut has settled.
   */
  const awaitSave = async (): Promise<CheckoutCutsOutcome> => {
    const trigger = 'save';
    const { checkoutId } = selectRevisionStatus(actor.getSnapshot());
    if (checkoutId === undefined) {
      throw new Error('The project checkout was not ready before close.');
    }
    const cut = Promise.withResolvers<CheckoutCutsOutcome>();
    /* The answer names this request, so an idle mint or another tab's save never settles it (RM-R1); a save
     * absorbed by a later `hidden` or `close` is still answered under its own id (RM-R2, RV-W2b #4). */
    const requestId = `${trigger}:${randomUuid()}`;
    const matches = (event: Readonly<{ requestId?: string }>): boolean => event.requestId === requestId;
    const subscriptions = [
      actor.on('revisionMinted', (event) => {
        if (matches(event)) {
          cut.resolve('recorded');
        }
      }),
      /* Terminal: the checkout re-reads and rests dirty, so nothing else will
       * answer this request (D3). The toast above already said so. */
      actor.on('casLost', (event) => {
        if (matches(event)) {
          cut.reject(new Error(casLostMessage));
        }
      }),
      actor.on('nothingToSave', (event) => {
        if (matches(event)) {
          cut.resolve(event.heldBy === undefined && event.waitFor === undefined ? 'nothingToRecord' : 'refused');
        }
      }),
      actor.on('cutFailed', (event) => {
        if (matches(event)) {
          cut.reject(new Error(event.reason));
        }
      }),
    ];
    try {
      actor.send({ type: 'cut', requestId, trigger, checkoutId, leaseIds: [] });
      return await cut.promise;
    } finally {
      for (const subscription of subscriptions) {
        subscription.unsubscribe();
      }
    }
  };

  /**
   * The correlated `saveRevision` (C16, contract §6).
   *
   * Resolves rather than rejects: the failure a person can act on has already
   * gone out on the toast channel (`cutFailed` above), and after the bound the
   * durable queue is the guarantee (D28). The caller is an unload registrant
   * whose only question is "may `pagehide` run now".
   *
   * @param trigger - `save`, `hidden` or `close`. Defaults to `save`.
   * @returns When the cut has settled and the scheduler has quiesced.
   */
  /**
   * The correlated *New branch* (P4, contract §6).
   *
   * The `branch` child is the one owner of the verb, and its two settlements
   * are what a caller can act on: the branch exists on a checkout of its own,
   * or it was refused with a code. Name-matched rather than id-matched because
   * the child runs one verb at a time and the name is what the person typed —
   * and matched at all on the refusal too, because the child takes `create` in
   * `idle` only, so an unrelated verb's failure used to settle this one and a
   * dropped `create` never settled at all (review finding 1). Now matched by
   * request id, and the child answers every `create`, a busy one
   * `REVISIONS_BUSY` (W5 RM-R11), so no bound waits on it (B7).
   *
   * @param name - The branch to make.
   * @param from - The revision it starts at, when the caller has one.
   * @returns The checkout the registry made for it.
   */
  const createBranch = async (name: string, from?: string): Promise<BranchCreated> => {
    if (branchChild === undefined) {
      throw Object.assign(new Error('This project has no branch verbs running.'), { code: 'REVISIONS_UNAVAILABLE' });
    }
    const created = Promise.withResolvers<BranchCreated>();
    const requestId = randomUuid();
    const subscriptions = [
      branchChild.on('toast.branch', (toast) => {
        if (toast.requestId !== requestId) {
          return;
        }
        if (toast.checkoutId === undefined || toast.checkoutRoot === undefined) {
          /* A branch with no checkout named is no placement: `''` used to reach
           * `Chat.checkoutId` and leave the chat with nothing to run on (P2,
           * review finding 5). */
          created.reject(
            Object.assign(
              new Error(describeRevisionFailure('branch', 'BRANCH_UNPLACED', { branch: name }).description),
              {
                code: 'BRANCH_UNPLACED',
              },
            ),
          );
          return;
        }
        created.resolve({ branch: name, checkoutId: toast.checkoutId, checkoutRoot: toast.checkoutRoot });
      }),
      branchChild.on('toast.error', (toast) => {
        if (toast.requestId !== requestId) {
          return;
        }
        created.reject(
          Object.assign(new Error(toast.message), ...(toast.code === undefined ? [] : [{ code: toast.code }])),
        );
      }),
    ];
    try {
      actor.send({
        type: 'branch',
        event: { type: 'create', requestId, name, ...(from === undefined ? {} : { from }) },
      });
      return await created.promise;
    } finally {
      for (const subscription of subscriptions) {
        subscription.unsubscribe();
      }
    }
  };

  const saveRevision = async (trigger: 'save' | 'hidden' | 'close' = 'save'): Promise<CheckoutCutsOutcome> => {
    let outcome: CheckoutCutsOutcome = 'refused';
    try {
      /* `hidden` is the browser's close preparation (rule 9), so it records
       * what a close would: every checkout, live and linked (the close ruling). */
      outcome = await (trigger === 'save' ? awaitSave() : awaitCheckoutCuts(actor, trigger));
    } catch {
      /* Reported already; whatever did not record is still on disk for the next cut, and the answer says so. */
    }
    try {
      await awaitSyncSettled(actor);
    } catch {
      /* The queue carries whatever did not reach the remote (D28). */
    }
    return outcome;
  };

  /* The checkout a comparison reads, and its head's modes: of `paths` only when it compares those (S11). */
  const comparisonCheckout = async (paths?: readonly string[]) => {
    const snapshot = actor.getSnapshot();
    const status = selectRevisionStatus(snapshot);
    const checkout = snapshot.context.checkouts.find((entry) => entry.id === status.checkoutId);
    if (checkout === undefined) {
      throw new Error('The selected checkout is unavailable.');
    }
    const [filesystem, basis] = await Promise.all([
      options.filesystem(checkout.root),
      status.headRevisionId === undefined
        ? undefined
        : options.port.readTree(revisionId(status.headRevisionId), {
            largeObjects: 'local',
            ...(paths === undefined ? {} : { paths }),
          }),
    ]);
    if (status.headRevisionId !== undefined && basis === undefined) {
      throw new Error('The checkout head tree is unavailable.');
    }
    return {
      id: checkout.id,
      filesystem,
      mode: (path: string): FileMode => basis?.mode(path) ?? '100644',
    };
  };

  return {
    pushGithub: async (repositoryUrl) => pushExplicitly({ actor, repositoryUrl }),
    keepInSync,
    separateCopy,
    reconnectCheckouts,
    fetchGeoSpecCandidates: async () => {
      if (options.candidatePort === undefined) {
        throw new Error('This host has no bounded candidate transport.');
      }
      const controller = new AbortController();
      const candidateFetchTimeout = setTimeout(() => {
        controller.abort();
      }, 15_000);
      try {
        return await fetchGeoSpecCandidates({
          /* The consent lock and its broadcast are this device's, by the copy's key (audit row 23). */
          projectId: routeKey,
          port: candidatePortOf!(controller.signal),
          filesystem: await options.filesystem(`/projects/${routeKey}`),
          remote: await candidateRemote(false),
          readConsent: candidateConsent,
          signal: controller.signal,
          abort: () => {
            controller.abort();
          },
        });
      } finally {
        clearTimeout(candidateFetchTimeout);
      }
    },
    publishGeoSpecCandidate: async (candidate) => {
      if (options.candidatePort === undefined) {
        throw new Error('This host has no bounded candidate transport.');
      }
      const controller = new AbortController();
      const candidatePublishTimeout = setTimeout(() => {
        controller.abort();
      }, 15_000);
      try {
        return await publishGeoSpecCandidate({
          projectId: routeKey,
          port: candidatePortOf!(controller.signal),
          filesystem: await options.filesystem(`/projects/${routeKey}`),
          remote: await candidateRemote(true),
          candidate,
          identity,
          readConsent: candidateConsent,
          signal: controller.signal,
          abort: () => {
            controller.abort();
          },
        });
      } finally {
        clearTimeout(candidatePublishTimeout);
      }
    },
    send: (command) => {
      switch (command.command) {
        /* The root invokes `restore` as a child and forwards none of its five
         * verbs, so the page reaches it where it lives. */
        case 'restore': {
          const named = commandRevisionId(command.command, command.revisionId);
          if (named !== undefined) {
            actor.getSnapshot().children.restore?.send({ type: 'restore', revisionId: named });
          }
          return;
        }
        case 'undoMerge': {
          const named = commandRevisionId(command.command, command.revisionId);
          if (named !== undefined) {
            actor
              .getSnapshot()
              .children.restore?.send({ type: 'undoMerge', revisionId: named, before: command.before });
          }
          return;
        }
        /* Routed by the root to its `remote` child, so the page still speaks
         * only to the root (A38). */
        case 'connectRemote': {
          actor.send({
            type: 'remote',
            event: {
              type: 'connect',
              kind: command.kind,
              ...(command.url === undefined ? {} : { url: command.url }),
              ...(command.provider === undefined ? {} : { provider: command.provider }),
              ...(command.repositoryId === undefined ? {} : { repositoryId: command.repositoryId }),
              ...(command.fetchOnly === true ? { fetchOnly: true } : {}),
            },
          });
          return;
        }
        case 'disconnectRemote': {
          actor.send({ type: 'remote', event: { type: 'disconnect' } });
          return;
        }
        case 'cancelRemote': {
          actor.send({ type: 'remote', event: { type: 'cancel' } });
          return;
        }
        case 'authorizeRemote': {
          actor.send({ type: 'remote', event: { type: 'authorized' } });
          return;
        }
        case 'syncNow': {
          actor.send({ type: 'syncNow' });
          return;
        }
        case 'sessionChanged': {
          actor.send({ type: 'remote', event: { type: 'sessionChanged' } });
          actor.send({ type: 'sync', event: { type: 'sessionChanged' } });
          /* A large-object fill refused under the last session tries again under this one; a healthy fill ignores it. */
          largeObjects.get(selectRevisionStatus(actor.getSnapshot()).checkoutId ?? '')?.retry();
          return;
        }
        case 'retryLargeObjects': {
          const { checkoutId } = selectRevisionStatus(actor.getSnapshot());
          const running = largeObjects.get(checkoutId ?? '');
          if (running === undefined) {
            /* No fill to retry: the wait is for the fill's word, so the checkout is checked again. */
            // async-iife: bootstrap -- a command answers nothing; a failed check is logged and the next capture checks again.
            void (async (): Promise<void> => {
              try {
                await checkLargeObjects(checkoutId);
              } catch (error) {
                console.warn('[revisions] large objects could not be checked again', error);
              }
            })();
          } else {
            running.retry();
          }
          return;
        }
        case 'prioritizeLargeObjects': {
          largeObjects.get(selectRevisionStatus(actor.getSnapshot()).checkoutId ?? '')?.prioritize(command.paths);
          return;
        }
        case 'watchLanding': {
          if (command.paths.length === 0) {
            landingWatchers.delete(command.watcher);
          } else {
            landingWatchers.set(command.watcher, [...command.paths]);
          }
          watchedPaths = new Set([...landingWatchers.values()].flat());
          republish();
          return;
        }
        case 'recordsChanged': {
          actor.send({ type: 'sync', event: { type: 'recordsChanged' } });
          return;
        }
        /* Routed by the root to the conflicted revision's own child (S33, W10). */
        case 'resolve': {
          const named = commandRevisionId(command.command, command.revisionId);
          if (named !== undefined) {
            actor.send({
              type: 'resolution',
              revisionId: named,
              event: { type: command.side === 'mine' ? 'keepMine' : 'keepTheirs', path: command.path },
            });
          }
          return;
        }
        case 'resolveInEditor': {
          const named = commandRevisionId(command.command, command.revisionId);
          if (named !== undefined) {
            actor.send({
              type: 'resolution',
              revisionId: named,
              event: { type: 'openInEditor', path: command.path },
            });
          }
          return;
        }
        case 'resolvedInEditor': {
          const named = commandRevisionId(command.command, command.revisionId);
          if (named !== undefined) {
            actor.send({
              type: 'resolution',
              revisionId: named,
              event: { type: 'resolvedInEditor', path: command.path, content: command.content },
            });
          }
          return;
        }
        case 'finishResolution': {
          const named = commandRevisionId(command.command, command.revisionId);
          if (named !== undefined) {
            actor.send({ type: 'resolution', revisionId: named, event: { type: 'finish' } });
          }
          return;
        }
        case 'abandonResolution': {
          const named = commandRevisionId(command.command, command.revisionId);
          if (named !== undefined) {
            actor.send({ type: 'resolution', revisionId: named, event: { type: 'abandon' } });
          }
          return;
        }
        case 'askChatToResolve': {
          const named = commandRevisionId(command.command, command.revisionId);
          if (named !== undefined) {
            actor.send({ type: 'resolution', revisionId: named, event: { type: 'askChat' } });
          }
          return;
        }
        /* Routed by the root to its `publish` child (A38): the dialog drives a
         * machine, and the machine owns the push, the name and the row. */
        case 'publishProject': {
          /* No revision, or an empty one, publishes the head, as the host's `publishProject` reads it. */
          const requested = command.revisionId === '' ? undefined : command.revisionId;
          const named = requested === undefined ? undefined : commandRevisionId(command.command, requested);
          if (requested !== undefined && named === undefined) {
            return;
          }
          actor.send({
            type: 'publish',
            event: {
              type: 'publish',
              requestId: randomUuid(),
              ...(command.tag === undefined ? {} : { tag: command.tag }),
              ...(named === undefined ? {} : { revisionId: named }),
            },
          });
          return;
        }
        case 'confirmPublish': {
          /* Only a host has a locale, so a draft nobody named is named here, as the host's `publish` verb names it.
             The page's draft is not validated on the way here, so a missing name reads as empty. */
          const { draft } = command;
          const tag: unknown = draft.tag;
          actor.send({
            type: 'publish',
            event: {
              type: 'confirm',
              draft:
                draft.isAutoNamed === true && (typeof tag === 'string' ? tag : '').trim() === ''
                  ? { ...draft, tag: autoVersionName(new Date()) }
                  : draft,
            },
          });
          return;
        }
        case 'cancelPublish': {
          actor.send({ type: 'publish', event: { type: 'cancel' } });
          return;
        }
        case 'resetPublish': {
          actor.send({ type: 'publish', event: { type: 'reset' } });
          return;
        }
        /* Routed by the root to its `branch` child, which owns the verb's
         * lifecycle — including the confirmation and the failure edge the
         * region used to fake with a boolean (A38). */
        case 'discardBranch': {
          const branch = commandBranchName(command.command, command.branch);
          const checkoutId =
            command.checkoutId === undefined ? undefined : commandCheckoutId(command.command, command.checkoutId);
          if (branch === undefined || (command.checkoutId !== undefined && checkoutId === undefined)) {
            refuseCommand(
              'discard',
              command.branch,
              branch === undefined ? 'BRANCH_NAME_INVALID' : 'INVALID_REVISION_REQUEST',
            );
            return;
          }
          actor.send({
            type: 'branch',
            event: {
              type: 'discard',
              requestId: randomUuid(),
              branch,
              ...(checkoutId === undefined ? {} : { checkoutId }),
            },
          });
          return;
        }
        case 'mergeBranch': {
          const branch = commandBranchName(command.command, command.branch);
          if (branch === undefined) {
            refuseCommand('merge', command.branch, 'BRANCH_NAME_INVALID');
            return;
          }
          actor.send({ type: 'branch', event: { type: 'merge', requestId: randomUuid(), branch } });
          return;
        }
        case 'renameBranch': {
          const branch = commandBranchName(command.command, command.branch);
          if (branch === undefined) {
            refuseCommand('rename', command.branch, 'BRANCH_NAME_INVALID');
            return;
          }
          actor.send({
            type: 'branch',
            event: { type: 'rename', requestId: randomUuid(), branch, name: command.name },
          });
          return;
        }
        case 'pinTo': {
          const checkoutId = commandCheckoutId(command.command, command.checkoutId);
          if (checkoutId === undefined) {
            refuseCommand(undefined, undefined, 'INVALID_REVISION_REQUEST');
            return;
          }
          actor.send({ type: 'pinTo', checkoutId });
          return;
        }
        case 'switch': {
          const branch = commandBranchName(command.command, command.branch);
          if (branch === undefined) {
            refuseCommand('switch', command.branch, 'BRANCH_NAME_INVALID');
            return;
          }
          actor.send({ type: 'switch', requestId: randomUuid(), branch });
          return;
        }
        case 'undo':
        case 'undoOperation': {
          actor.getSnapshot().children.restore?.send({ type: command.command });
          break;
        }
        /*
         * `Mod+S`, the tab going hidden, and the page being unloaded: one verb,
         * three triggers, and the checkout's I5 gate decides whether anything
         * is minted. The cut carries no turn id — nothing is waiting for an
         * answer addressed to a turn — so the root routes it to the selected
         * checkout and the projection reports the outcome.
         */
        case 'setActor': {
          person = command.actor;
          /* Only a forge's no-reply address parses; anything else authors under Tau's (I3). */
          commitAuthor = revisionCommitAuthorSchema.safeParse(command.commitAuthor).data;
          break;
        }
        case 'setDeviceId': {
          device = command.deviceId;
          break;
        }
        case 'flushKeepalive': {
          /* Fire and forget by contract: the document is already going away, so
           * there is nobody left to await this. What it can still do is tell the
           * scheduler the offer was refused, which is a queue entry. */
          // async-iife: bootstrap -- `pagehide` cannot await anything.
          void (async (): Promise<void> => {
            const sent = await options.keepalive?.();
            const outcome: KeepalivePushOutcome = sent ?? { status: 'nothingToSend' };
            if (outcome.status === 'refused') {
              actor.send({ type: 'sync', event: { type: 'pushFailed', reason: outcome.reason } });
            }
          })();
          break;
        }
        case 'saveRevision': {
          /* One implementation, awaited or not: the uncorrelated form is the
           * same cut with nobody listening for its answer (I15). */
          void saveRevision(command.trigger);
          break;
        }
        /* Questions, not events: they are answered on a correlated frame and
         * never reach the tree (see `answerOf`). */
        case 'tag':
        case 'log':
        case 'graph':
        case 'divergence':
        case 'diff':
        case 'compare':
        case 'readConflict':
        case 'readContent':
        case 'materialize':
        case 'recordEditorConflict':
        case 'pullRemote': {
          break;
        }
        case 'fetchGeoSpecCandidates':
        case 'publishGeoSpecCandidate':
        case 'keepInSync':
        case 'separateCopy':
        case 'reconnectCheckouts': {
          break;
        }
        default: {
          const { command: verb, ...input } = command;
          actor.send({ type: verb, ...input } as Parameters<typeof actor.send>[0]);
        }
      }
    },
    changed,
    tag: async (input) => {
      const written = await options.port.tag({
        name: input.name,
        revisionId: requestRevisionId(input.revisionId, 'revisionId'),
        ...(input.note === undefined ? {} : { note: input.note }),
        ...(input.number === undefined ? {} : { number: input.number }),
        ...(person === undefined ? {} : { actor: person }),
      });
      /* A new version or a rename is owed to the remote like any record: the
       * next push carries its tag, even when no revision is made after it (B6). */
      actor.send({ type: 'sync', event: { type: 'recordsChanged' } });
      return written;
    },
    log: async (request) => readRevisionLog(options.port, request),
    graph: async (request) => readRevisionGraph(options.port, request),
    divergence: async (head, base) =>
      options.port.divergence({ head: requestRevisionId(head, 'head'), base: requestRevisionId(base, 'base') }),
    diff: async (requested, requestedFrom, compareOptions) => {
      const revision = requestRevisionId(requested, 'revisionId');
      const from = requestedFrom === undefined ? undefined : requestRevisionId(requestedFrom, 'from');
      if (compareOptions?.against === 'checkout') {
        /* From this device alone: a large object is compared by its pointer, so nothing is fetched to list paths. */
        const original = await options.port.readTree(revision, { largeObjects: 'local' });
        if (original === undefined) {
          throw new Error('The selected revision is unavailable.');
        }
        const checkout = await comparisonCheckout();
        // ponytail: one bounded capture per live list refresh; reuse the checkout capture memo if large projects make this hot.
        const modified = await captureRevisionTree(checkout.filesystem, {
          exclude: (path) => !tauPathPolicy.classify(path).versioned,
          inheritedMode: checkout.mode,
        });
        /* Both sides as a cut records them (D9): a placeholder and the object it stands for are one file, unchanged. */
        return diffRevisionTrees({
          original: cleanLargeObjects(original).tree,
          modified: cleanLargeObjects(modified).tree,
        });
      }
      /* Against the revision's own first parent by default, which the store
       * knows: a caller that remembered a base would diff the wrong tree when a
       * dirty checkout was minted between placement and settlement. */
      const record = await options.port.readRevision(revision);
      return readRevisionDiff(options.port, from ?? record?.parents[0], revision);
    },
    compare: async (requested, path, compareOptions) => {
      const revision = requestRevisionId(requested, 'revisionId');
      const from = compareOptions?.from === undefined ? undefined : requestRevisionId(compareOptions.from, 'from');
      /* S38's second half: the right-hand side is the working copy rather than
       * another revision, so a reader can see what they have changed since the
       * revision they are looking at. One round trip, same viewer. */
      /* One path's objects, never two whole trees (S11): the store reads only the compared path. */
      if (compareOptions?.against === 'checkout') {
        const tree = await comparePort.readTree(revision, { paths: [path] });
        if (tree === undefined) {
          throw new Error('The selected revision is unavailable.');
        }
        const checkout = await comparisonCheckout([path]);
        const { filesystem } = checkout;
        const recorded = tree.get(path);
        let mode = checkout.mode(path);
        /* Through the content read, so a placeholder compares as its object, never as its pointer text (D9). */
        const read = await readContent(checkout.id, path, { wait: compareWaitMilliseconds });
        if (read.outcome === 'pending') {
          throw Object.assign(new Error(`${path} is still downloading.`), { code: 'PENDING' });
        }
        const working = read.outcome === 'bytes' ? read.data : undefined;
        if (working !== undefined) {
          mode = (await filesystem.getFileMode?.(path)) ?? mode;
        }
        return compareRevisionFile({
          original: recorded === undefined ? undefined : { content: recorded, mode: tree.mode(path) ?? '100644' },
          modified: working === undefined ? undefined : { content: working, mode },
        });
      }
      const record = await options.port.readRevision(revision);
      if (record === undefined) {
        throw new Error('The selected revision is unavailable.');
      }
      const base = from ?? record.parents[0];
      const [before, after] = await Promise.all([
        base === undefined ? undefined : comparePort.readTree(base, { paths: [path] }),
        comparePort.readTree(revision, { paths: [path] }),
      ]);
      if (after === undefined || (base !== undefined && before === undefined)) {
        throw new Error('The selected revision tree is unavailable.');
      }
      const original = before?.get(path);
      const modified = after.get(path);
      return compareRevisionFile({
        original: original === undefined ? undefined : { content: original, mode: before?.mode(path) ?? '100644' },
        modified: modified === undefined ? undefined : { content: modified, mode: after.mode(path) ?? '100644' },
      });
    },
    status: () => published,
    subscribe: (listener) => listeners.subscribe(listener),
    subscribeEvents: (listener) => events.subscribe(listener),
    subscribeToasts: (listener) => toasts.subscribe(listener),
    inspect: () => {
      const snapshot = actor.getSnapshot();
      return {
        status: snapshot.status,
        children: Object.keys(snapshot.children),
        writeGenerations: Object.fromEntries(
          Object.entries(snapshot.context.checkoutRefs).map(([id, ref]) => [
            id,
            ref.getSnapshot().context.writeGeneration,
          ]),
        ),
      };
    },
    saveRevision,
    recordEditorConflict,
    readConflict,
    readContent,
    materialize,
    resolvePlaceholder,
    createBranch,
    pullRemote: async (chatId) => {
      const answer = await session?.pull({ requestId: generatePlacementRequestId(), chatId });
      if (answer === undefined) {
        actor.send({ type: 'sync', event: { type: 'remoteMoved', generation: 0, refs: [] } });
      }
      return !(answer?.status === 'refused' && answer.code === 'CHAT_NOT_SHARED');
    },
    placementSession: async () => {
      await session?.fence();
      /* Each attempt's tools are a filesystem bridge over its checkout, sent to the agent host as a transferable. */
      session = createTurnPlacementPort({
        /* Round 27: a pull this device cannot make for the chats is refused, so its host stops waiting for one. */
        revisions: { actor, turns, pullsChats },
        openTools: ({ filesystem }) => createFileSystemBridgePort(filesystem),
        /* W8 diagnostics: each admission's phases and the bridge calls it waited on, ids and milliseconds only,
         * through the console the desktop's diagnostics log already forwards (debug, so a browser hides it). */
        admissionTiming: {
          activity: { bridge: fileSystemBridgeActivity },
          report: (timing) => {
            // oxlint-disable-next-line no-console -- Bounded operational evidence for the host's existing diagnostic sink.
            console.debug(`[turn-placement] ${JSON.stringify(timing)}`);
          },
        },
      });
      return session;
    },
    release: async () => {
      await session?.fence();
      /*
       * The scheduler first, inside its bound (W13 review 2 R2/P33).
       *
       * This runs on the document's last frame — `pagehide`, a route change, a
       * worker being replaced — and stopping the tree cancels whatever the
       * `hidden` flush started. Only a confirmed durable queue write allows
       * the next open to retry unacknowledged work (D28); a persistence failure
       * or unfinished local apply keeps this root available for recovery.
       */
      /* Every checkout no turn holds, live and linked (the close ruling, D6).
       * A refused cut still lets the scheduler push what the others minted,
       * and then keeps the tree: the next close re-attempts the cut. */
      /* A turn still waiting to be placed would hold every checkout from the
       * cuts; a closing document is not going to run it. Abandoned, it
       * releases whatever it is granted, and the placement port refuses its
       * admission (RV-W2b #5, TS-R1). No watcher settle first: the change bus
       * reports every write before the write resolves (E1). */
      releaseUnplacedTurns(actor);
      let refused: Error | undefined;
      try {
        await awaitCheckoutCuts(actor, 'close');
      } catch (error) {
        refused = error instanceof Error ? error : new Error(String(error));
      }
      try {
        await awaitSyncSettled(actor);
      } catch (error) {
        refused ??= error instanceof Error ? error : new Error(String(error));
      }
      if (refused !== undefined) {
        throw refused;
      }
      stopObserving();
      listeners.dispose();
      events.dispose();
      toasts.dispose();
      actor.stop();
      /* Stopping the tree cancels nothing already in flight; the store's own
       * creation is the one effect that outlives it (W3c §7.4). */
      await settled();
    },
  };
};

/** What the registry needs from the worker it runs in. @public */
export type WorkerRevisionRegistryOptions = Readonly<{
  /** This page load started in safe mode: every project's Tau Cloud legs are refused (W9 R5). */
  safeMode?: boolean;
  /** Browser-only scoped candidate transport; absent on native/host-served roots. */
  createCandidatePort?: (
    copy: WorkerOpenedCopy,
    credential: () => GitRemoteCredential | undefined,
    signal: AbortSignal,
  ) => RevisionPort;
  /**
   * Build the port for one project; the worker owns the rooted provider it reads.
   *
   * `credential` reads what the page last sent for this project (S34): the
   * worker constructs the HTTP client, so the options `createGitRemoteTransport`
   * builds have to be handed to it here rather than set on a port that already
   * exists. The worker holds the box; the rule itself lives in
   * `@taucad/revisions` so both legs and the integration pins read the one
   * implementation (W12 review R7).
   *
   * `telemetryConsent` reads the page's last `telemetryConsent` frame for this
   * project, for the port's own load reporters (`observability.projectOpen`,
   * `observability.lfsFetch`): only `granted` reports, and never said reports
   * nothing (runtime observability PR-7 follow-up, AR-W6-02).
   */
  createPort: (
    copy: WorkerOpenedCopy,
    credential: () => GitRemoteCredential | undefined,
    telemetryConsent: () => ReportingConsent | undefined,
  ) => RevisionPort | Promise<RevisionPort>;
  /** Told what each open of a copy established: its own record devices and whether it is held (OQ19, OQ20). */
  opened?: (key: string, opened: WorkingCopyOpened) => void;
  /**
   * Offer one project's last push again under `keepalive`, for `pagehide` (W13).
   *
   * Separate from {@link WorkerRevisionRegistryOptions.createPort} because the
   * recorder wraps the HTTP *client* the worker builds there: the port never
   * sees it. Absent, `flushKeepalive` answers `nothingToSend` and the durable
   * queue is the whole guarantee.
   */
  keepalive?: (projectId: string) => Promise<KeepalivePushOutcome>;
  /** The same recorder, armed around one project's history-set push (W13 P35). */
  recordHistoryPush?: (projectId: string) => (<Result>(run: () => Promise<Result>) => Promise<Result>) | undefined;
  /**
   * This project is closed and whatever the host kept for it can go.
   *
   * The recorder holds a whole pack body, and a document that opens several
   * projects would otherwise keep one per project for its own lifetime (W13
   * review 2 R2, secondary).
   */
  released?: (projectId: string) => void;
  /** Told each status one project's root publishes, from its first, for the host's open telemetry (STO-25). */
  observeStatus?: (projectId: string, status: RevisionStatusProjection) => void;
  /**
   * Told when a page says a project's open reached its first view (STO-25 E0), for the host's open telemetry: the
   * milliseconds from the open's start (the click, or navigation start) as the page's timeline measured them.
   */
  firstViewShown?: (projectId: string, durationMilliseconds: number) => void;
  /** Told when a page says a project's open rendered its model (STO-25 E0), as {@link firstViewShown}. */
  modelRendered?: (projectId: string, durationMilliseconds: number) => void;
  /** One rooted provider per checkout route. */
  filesystem: (root: string) => RootedFileSystem | Promise<RootedFileSystem>;
  /**
   * Observe the versioned content changes under one checkout route.
   *
   * The worker holds the change bus; each project's tree observes one route per
   * checkout, live and linked, and raises one `changed` per event against that
   * checkout (F9 — debounce is the machine's, W6; L2-F4).
   */
  observe: (root: string, onChanged: (paths: readonly string[]) => void) => () => void;
  /** Whether `observe` is the change bus itself, so a cut re-reads only what it reports (E1). */
  completeChanges?: boolean;
  /**
   * This project's filesystem is served by a host that owns its revisions.
   *
   * P31: the browser worker then creates no store of its own for it — one
   * project, one store. The page reads the projection from the host side.
   */
  hostServesRevisions?: (projectId: string) => boolean;
  /**
   * Serve one placement session on the port the page brokered from the resident agent host (W8 TS-S5, W4 T5).
   *
   * The transport is the agent channel's own, injected so this module holds no rpc (R3). Absent, a placement
   * session is refused by closing its port, which its client reads as a dead session.
   */
  servePlacement?: (
    input: Readonly<{
      port: MessagePort;
      projectId: string;
      session: TurnPlacementAdapter<FileSystemBridgeConnection>;
    }>,
  ) => PlacementSessionHandle;
  /** Timers and time for every revision tree this worker opens (MC-R4). */
  clock?: ActorOptions<AnyActorLogic>['clock'];
  /** The trees' inspector; development passes the console inspector, tests the harness. */
  inspect?: ActorOptions<AnyActorLogic>['inspect'];
}>;

/** A served placement session, as the injected transport hands it back. @public */
export type PlacementSessionHandle = Readonly<{ onClose: (handler: () => void) => void }>;

/**
 * One opened copy as the registry's factories see it: `key` is what every map, route and callback of the registry is
 * keyed by (its working-copy id; the project id for a caller that names one copy by its project id), and `projectId`
 * what the cloud is told.
 *
 * @public
 */
export type WorkerOpenedCopy = Readonly<{
  key: string;
  projectId: string;
  workingCopyId?: WorkingCopyId;
  cloudHeld?: CloudHeldDetection;
}>;

/** The worker's revision roots, one per opened working copy. @public */
export type WorkerRevisionRegistry = Readonly<{
  /**
   * Serve one working copy's root on a page port (W4): the copy's keys, or a key alone for a copy whose key is its
   * project id. The registry's other calls name the copy by its key.
   */
  connect: (port: MessagePort, copy: WorkerRevisionCopy | string) => void;
  /**
   * Serve one project's placement session to the resident agent host (W8 TS-S5). The session waits for the page's
   * own revision port, so it never opens a root ahead of the page's routing and credential frames (RV9-F1); while it
   * is live the project's root stays open with no page port, so settlement needs no editor route.
   */
  connectPlacement: (port: MessagePort, projectId: string) => void;
  /**
   * Serve one project's revisions to a reader (the resident agent host's revisions tool, W6 RH-S8; W6.r1 finding 9).
   * A reader never opens a root: it is refused unless the project is already open, it does not keep the root open,
   * its credential frames are ignored (the page owns them), and it is closed when the project closes.
   */
  connectReader: (port: MessagePort, projectId: string) => void;
  /** Test and teardown seam: which projects hold a live root right now. */
  openProjectIds: () => readonly string[];
  /** The live roots themselves, for a caller that must inspect one. */
  roots: () => ReadonlyMap<string, Promise<WorkerProjectRevisions>>;
  stopAll: () => Promise<void>;
}>;

type ProjectEntry = {
  /** The page ports: the root stays open while one is (the refcount). */
  readonly ports: Set<MessagePort>;
  /** Reader ports: served, never counted, closed with the project (W6.r1 finding 9). */
  readonly readers: Set<MessagePort>;
  /** Live placement sessions: the root stays open while one is (TS-S5). */
  readonly placements: Set<PlacementSessionHandle>;
  /** Record what the page last said about reaching a third-party remote (S34, I8). */
  readonly setCredential: (credential: GitRemoteCredential) => void;
  readonly pushGithub: (credential: GitRemoteCredential) => Promise<void>;
  /** Record the API origin alone, which Publish carries and a credential also names. */
  readonly setApiBaseUrl: (apiBaseUrl: string) => void;
  /** Whether this project is the page's focused one, which alone holds the long poll (F12). */
  readonly setFocused: (focused: boolean) => void;
  /** Record the page's resolved telemetry consent, which the sync attempt reporter reads (PR-7). */
  readonly setTelemetryConsent: (consent: ReportingConsent) => void;
  readonly revisions: Promise<WorkerProjectRevisions>;
  readonly unsubscribe: () => void;
};

/**
 * The answer one request frame expects, or `undefined` when it expects none.
 *
 * Four of the verbs are questions (a placement and the three graph reads) and
 * the rest are the tree's own events, which ride the projection. Splitting them
 * here keeps `connect` one branch rather than one per verb.
 *
 * @param tree - The project's running root.
 * @param request - The frame the page sent.
 * @returns The pending answer, or `undefined` for a fire-and-forget verb.
 */
const answerOf = (
  tree: WorkerProjectRevisions,
  request: WorkerRevisionRequest,
): Promise<WorkerRevisionResult> | undefined => {
  switch (request.command) {
    case 'sessionChanged': {
      tree.send(request);
      return Promise.resolve({ kind: 'sessionChanged' } as const);
    }
    case 'log': {
      const { branch, limit, from } = request;
      return tree
        .log({
          ...(branch === undefined ? {} : { branch: requestValue(revisionBranchNameSchema, branch, 'branch') }),
          ...(limit === undefined ? {} : { limit }),
          ...(from === undefined ? {} : { from }),
        })
        .then((rows) => ({ kind: 'log', rows }) as const);
    }
    case 'graph': {
      return tree
        .graph({
          ...(request.branches === undefined
            ? {}
            : {
                branches: request.branches.map((name, index) =>
                  requestValue(revisionBranchNameSchema, name, `branches[${index}]`),
                ),
              }),
          ...(request.limit === undefined ? {} : { limit: request.limit }),
        })
        .then((graph) => ({ kind: 'graph', graph }) as const);
    }
    case 'divergence': {
      return tree
        .divergence(request.head, request.base)
        .then((divergence) => ({ kind: 'divergence', divergence }) as const);
    }
    case 'diff': {
      return tree
        .diff(request.revisionId, request.from, { against: request.against })
        .then((entries) => ({ kind: 'diff', entries }) as const);
    }
    case 'tag': {
      const { command: _verb, id: _id, ...input } = request;
      return tree.tag(input).then((tag) => ({ kind: 'tag', tag }) as const);
    }
    case 'compare': {
      return tree
        .compare(request.revisionId, request.path, {
          ...(request.from === undefined ? {} : { from: request.from }),
          ...(request.against === undefined ? {} : { against: request.against }),
        })
        .then((comparison) => ({ kind: 'comparison', comparison }) as const);
    }
    case 'readConflict': {
      return tree.readConflict(request.revisionId).then((conflict) => ({ kind: 'conflict', conflict }) as const);
    }
    case 'readContent': {
      return tree
        .readContent(
          request.checkoutId === undefined
            ? undefined
            : requestValue(checkoutIdSchema, request.checkoutId, 'checkoutId'),
          request.path,
          request.wait === undefined ? {} : { wait: request.wait },
        )
        .then((content) => ({ kind: 'content', content }) as const);
    }
    case 'materialize': {
      return tree
        .materialize(
          request.checkoutId === undefined
            ? undefined
            : requestValue(checkoutIdSchema, request.checkoutId, 'checkoutId'),
          request.paths,
        )
        .then(() => ({ kind: 'materialized' }) as const);
    }
    case 'keepInSync': {
      return tree.keepInSync().then(() => ({ kind: 'chosen' }) as const);
    }
    case 'separateCopy': {
      return tree
        .separateCopy(request.projectId)
        .then((becomes) => ({ kind: 'separated', projectId: projectIdSchema.parse(becomes) }) as const);
    }
    case 'reconnectCheckouts': {
      return tree
        .reconnectCheckouts()
        .then(({ reconnected, remaining }) => ({ kind: 'reconnected', reconnected, remaining }) as const);
    }
    case 'fetchGeoSpecCandidates': {
      return tree.fetchGeoSpecCandidates().then((candidates) => ({ kind: 'geoSpecCandidates', candidates }) as const);
    }
    case 'publishGeoSpecCandidate': {
      return tree
        .publishGeoSpecCandidate(request.candidate)
        .then((status) => ({ kind: 'geoSpecCandidatePublication', status }) as const);
    }
    /* A question now (C16): the `hidden` unload registrant must be able to wait
     * for the close cut before `pagehide` offers a pack. An uncorrelated frame
     * takes the same path and its answer is simply dropped. */
    case 'saveRevision': {
      return tree.saveRevision(request.trigger).then((outcome) => ({ kind: 'saved', outcome }) as const);
    }
    case 'recordEditorConflict': {
      const { path, base, mine } = request;
      return tree
        .recordEditorConflict({ path, base, mine })
        .then((outcome) => ({ kind: 'editorConflict', outcome }) as const);
    }
    /* A question now too: the page that made the branch places a chat on it, so
     * it needs the checkout rather than a projection diff to guess from. */
    case 'createBranch': {
      return tree.createBranch(request.name, request.from).then((created) => ({ kind: 'branch', ...created }) as const);
    }
    /* A question since round 27: the page holds its composer on the answer, as the agent host's fence does. */
    case 'pullRemote': {
      return tree.pullRemote(request.chatId).then((pulls) => ({ kind: 'pulled', pulls }) as const);
    }
    default: {
      return undefined;
    }
  }
};

/**
 * Serve one revision root per opened project over `MessagePort`s.
 *
 * The root starts with the first port for a project and stops with the last —
 * the page opens exactly one per project route, so that is "started when the
 * project's root is opened and stopped with it" (A38) without a second
 * lifecycle message to keep in step.
 *
 * @param options - The port factory, the checkout routes and the change seam.
 * @returns The registry the worker hands its `revisionsConnect` messages to.
 * @public
 */
export const createWorkerRevisionRegistry = (options: WorkerRevisionRegistryOptions): WorkerRevisionRegistry => {
  const projects = new Map<string, ProjectEntry>();
  /* Placement sessions brokered before the page's own port for their project (RV9-F1). */
  const waitingPlacements = new Map<string, MessagePort[]>();
  /** Each project's release while its last holder's close is in flight. */
  const closing = new Map<string, Promise<void>>();

  const openProject = (copy: WorkerOpenedCopy): ProjectEntry => {
    const projectId = copy.key;
    const existing = projects.get(projectId);
    if (existing !== undefined) {
      return existing;
    }
    const ports = new Set<MessagePort>();
    const readers = new Set<MessagePort>();
    /* Memory only, for as long as the project is open: a credential is never
     * written under a project or a workspace (I8). */
    let credential: GitRemoteCredential | undefined;
    let writeCredential: GitRemoteCredential | undefined;
    /* Held apart from the credential: the origin outlives any one remote, and
     * Publish names it without minting anything (review R4). */
    let apiBaseUrl: string | undefined;
    /* The page's last word; never said means nothing is reported (PR-7). */
    let telemetryConsent: ReportingConsent | undefined;
    const attention = createRemoteAttention();
    const revisions = (async (): Promise<WorkerProjectRevisions> =>
      createWorkerProjectRevisions({
        /* The cloud is told the project; the copy's key names its routes and locks (I5, I7). */
        projectId: copy.projectId,
        ...(copy.workingCopyId === undefined ? {} : { workingCopyId: copy.workingCopyId }),
        ...(copy.cloudHeld === undefined ? {} : { cloudHeld: copy.cloudHeld }),
        ...(options.opened === undefined
          ? {}
          : {
              onOpened: (opened: WorkingCopyOpened) => {
                options.opened?.(projectId, opened);
              },
            }),
        ...(options.safeMode === true ? { safeMode: true } : {}),
        attention,
        port: await options.createPort(
          copy,
          () => writeCredential ?? credential,
          () => telemetryConsent,
        ),
        ...(options.createCandidatePort === undefined
          ? {}
          : {
              candidatePort: (signal: AbortSignal) => options.createCandidatePort!(copy, () => credential, signal),
            }),
        filesystem: options.filesystem,
        observe: options.observe,
        ...(options.completeChanges === undefined ? {} : { completeChanges: options.completeChanges }),
        ...(options.clock === undefined ? {} : { clock: options.clock }),
        ...(options.inspect === undefined ? {} : { inspect: options.inspect }),
        /* The same fact the credential frame carries, read per use: a page that
         * signs in after the project opened publishes without reopening it. */
        apiBaseUrl: () => apiBaseUrl ?? credential?.apiBaseUrl,
        telemetryConsent: () => telemetryConsent,
        ...((): Readonly<{ recordHistoryPush?: <Result>(run: () => Promise<Result>) => Promise<Result> }> => {
          const record = options.recordHistoryPush?.(projectId);
          return record === undefined ? {} : { recordHistoryPush: record };
        })(),
        ...(options.keepalive === undefined
          ? {}
          : {
              keepalive: async (): Promise<KeepalivePushOutcome> => {
                const sent = await options.keepalive?.(projectId);
                return sent ?? { status: 'nothingToSend' };
              },
            }),
      }))();
    let unsubscribe = (): void => undefined;
    // async-iife: bootstrap -- the root is served through `revisions`; this only
    // attaches the two streams once it exists.
    void (async (): Promise<void> => {
      const tree = await revisions;
      const publish = (frame: WorkerRevisionResponse): void => {
        for (const port of [...ports, ...readers]) {
          port.postMessage(frame);
        }
      };
      options.observeStatus?.(projectId, tree.status());
      const subscriptions = [
        tree.subscribe((status) => {
          options.observeStatus?.(projectId, status);
          publish({ type: 'status', status });
        }),
        tree.subscribeEvents((event) => {
          publish({ type: 'event', event });
        }),
        tree.subscribeToasts((toast) => {
          publish({ type: 'toast', toast });
        }),
      ];
      unsubscribe = () => {
        for (const stop of subscriptions) {
          stop();
        }
      };
    })();
    const entry: ProjectEntry = {
      ports,
      readers,
      placements: new Set(),
      pushGithub: async (held) => {
        if (
          writeCredential !== undefined ||
          held.repositoryUrl === undefined ||
          held.authorization === undefined ||
          held.expiresAt === undefined ||
          !Number.isFinite(Date.parse(held.expiresAt)) ||
          Date.parse(held.expiresAt) <= Date.now() ||
          held.origin !== 'https://github.com'
        ) {
          throw new Error('This GitHub push has no valid repository credential, or another push is running.');
        }
        writeCredential = held;
        try {
          const project = await revisions;
          await project.pushGithub(held.repositoryUrl);
        } finally {
          writeCredential = undefined;
        }
      },
      setCredential: (held) => {
        credential = held;
        apiBaseUrl = held.apiBaseUrl;
      },
      setApiBaseUrl: (url) => {
        apiBaseUrl = url;
      },
      setFocused: attention.setFocused,
      setTelemetryConsent: (consent) => {
        telemetryConsent = consent;
      },
      revisions,
      unsubscribe: () => {
        unsubscribe();
      },
    };
    projects.set(projectId, entry);
    return entry;
  };

  const closeProject = async (projectId: string): Promise<void> => {
    const entry = projects.get(projectId);
    if (entry === undefined) {
      return;
    }
    const release = (async (): Promise<void> => {
      const tree = await entry.revisions;
      /* A refused close keeps the entry and its live tree for the next close. */
      await tree.release();
      projects.delete(projectId);
      entry.unsubscribe();
      /* A reader lives no longer than the root it reads. */
      for (const reader of entry.readers) {
        reader.close();
      }
      entry.readers.clear();
      options.released?.(projectId);
    })();
    closing.set(projectId, release);
    try {
      await release;
    } finally {
      closing.delete(projectId);
    }
  };

  /*
   * A port that arrives while the project's release is in flight would join a
   * root that stops under it and be left talking to a stopped tree: a page that
   * reopens a project it just closed, or another tab, would never sync or
   * stream, and a placement session would place turns on nothing. It connects
   * once that close settles, to a fresh root or to the one a refused close
   * kept; its frames wait in the port, which is not started until then.
   */
  const afterClose = (projectId: string, retry: () => void): boolean => {
    const pending = closing.get(projectId);
    if (pending === undefined) {
      return false;
    }
    // async-iife: bootstrap -- the closing port hears the close's outcome; this only waits it out.
    void (async (): Promise<void> => {
      await pending.catch(() => undefined);
      retry();
    })();
    return true;
  };

  /* One placement session on its port; the root closes with its last page port or session, whichever is last. */
  const servePlacementOn = async (entry: ProjectEntry, projectId: string, port: MessagePort): Promise<void> => {
    const tree = await entry.revisions.catch(() => undefined);
    if (tree === undefined || options.servePlacement === undefined) {
      /* No root, so no session: the agent host reads the closed port as a dead session (W4 T6). */
      port.close();
      return;
    }
    const session = await tree.placementSession();
    const handle = options.servePlacement({ port, projectId, session });
    entry.placements.add(handle);
    handle.onClose(() => {
      entry.placements.delete(handle);
      // async-iife: bootstrap -- a closed session has no caller; the root closes with its last holder.
      void (async (): Promise<void> => {
        await session.fence();
        if (entry.ports.size === 0 && entry.placements.size === 0 && projects.get(projectId) === entry) {
          try {
            await closeProject(projectId);
          } catch (error) {
            /* A refused close keeps the tree; the next holder's close re-attempts the cut (RV-W2b #2). */
            console.warn('[revisions] a project could not be closed after its placement session ended', error);
          }
        }
      })();
    });
  };

  type Served = Readonly<{ entry: ProjectEntry; projectId: string; port: MessagePort; reader: boolean }>;
  /* One port's frames: a page port counts toward the root's lifetime and carries the credential; a reader does not. */
  const serve = ({ entry, projectId, port, reader }: Served): void => {
    port.addEventListener('message', ({ data }: MessageEvent<WorkerRevisionRequest>) => {
      // async-iife: bootstrap -- a port frame has no caller to return to; the
      // answer rides the port.
      void (async (): Promise<void> => {
        const tree = await entry.revisions;
        if (data.command === 'close') {
          try {
            if (reader) {
              entry.readers.delete(port);
            } else if (entry.ports.size === 1 && entry.ports.has(port) && entry.placements.size === 0) {
              await closeProject(projectId);
            } else {
              entry.ports.delete(port);
            }
          } catch (error) {
            if (data.id !== undefined) {
              port.postMessage({
                type: 'error',
                id: data.id,
                message: error instanceof Error ? error.message : String(error),
              } satisfies WorkerRevisionResponse);
            }
            return;
          }
          /* The port outlives the release when the caller correlated its
           * close: `project-session.closing` waits for this frame, and a
           * port closed first could not carry it. */
          if (data.id !== undefined) {
            port.postMessage({
              type: 'result',
              id: data.id,
              result: { kind: 'closed' },
            } satisfies WorkerRevisionResponse);
          }
          port.close();
          return;
        }
        if (
          reader &&
          (data.command === 'remoteCredential' || data.command === 'publishProject' || data.command === 'pushGithub')
        ) {
          /* The page's routing and credential frames are the page's (RV9-F1); a reader cannot set or use them. */
          if (data.id !== undefined) {
            port.postMessage({
              type: 'error',
              id: data.id,
              message: "A revisions reader cannot send the project's credential or publish it.",
            } satisfies WorkerRevisionResponse);
          }
          return;
        }
        if (data.command === 'publishProject' && data.apiBaseUrl !== undefined) {
          entry.setApiBaseUrl(data.apiBaseUrl);
        }
        if (data.command === 'pushGithub') {
          const { command: _verb, id, ...held } = data;
          try {
            await entry.pushGithub(held);
            if (id !== undefined) {
              port.postMessage({ type: 'result', id, result: { kind: 'githubPushed' } });
            }
          } catch (error) {
            if (id !== undefined) {
              port.postMessage({
                type: 'error',
                id,
                message: error instanceof Error ? error.message : 'GitHub push failed.',
              });
            }
          }
          return;
        }
        if (data.command === 'remoteCredential') {
          const { command: _verb, id: _id, ...held } = data;
          entry.setCredential(held);
          return;
        }
        if (data.command === 'focus') {
          /* Focus is the page's fact about its projects (F12); a reader has none to give. */
          if (!reader) {
            entry.setFocused(data.focused);
          }
          return;
        }
        if (data.command === 'firstViewShown' || data.command === 'modelRendered') {
          /* What the page shows, like focus: a reader shows nothing. A duration that is not one is no mark. */
          const { durationMilliseconds } = data;
          if (!reader && Number.isFinite(durationMilliseconds) && durationMilliseconds >= 0) {
            const reached = data.command === 'firstViewShown' ? options.firstViewShown : options.modelRendered;
            reached?.(projectId, durationMilliseconds);
          }
          return;
        }
        if (data.command === 'telemetryConsent') {
          /* The page's consent, like focus: a reader has none to give (PR-7). */
          if (!reader) {
            entry.setTelemetryConsent(data.consent);
          }
          return;
        }
        /* A request refused where it arrives (a value that is not the kind it names, ID3) answers as a failed one. */
        let answer: Promise<WorkerRevisionResult> | undefined;
        try {
          answer = answerOf(tree, data);
        } catch (error) {
          answer = Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        if (answer === undefined) {
          tree.send(data);
          return;
        }
        const { id } = data;
        try {
          const result = await answer;
          if (id !== undefined) {
            port.postMessage({ type: 'result', id, result } satisfies WorkerRevisionResponse);
          }
        } catch (error) {
          if (id !== undefined) {
            port.postMessage({
              type: 'error',
              id,
              message: error instanceof Error ? error.message : String(error),
              ...(typeof (error as { code?: unknown }).code === 'string'
                ? { code: (error as { code: string }).code }
                : {}),
            } satisfies WorkerRevisionResponse);
          }
        }
      })();
    });
    port.start();
    // async-iife: bootstrap -- a port that just connected gets the projection
    // it missed.
    void (async (): Promise<void> => {
      const tree = await entry.revisions;
      port.postMessage({ type: 'status', status: tree.status() } satisfies WorkerRevisionResponse);
    })();
  };

  const registry: WorkerRevisionRegistry = {
    connect: (port, given) => {
      const copy: WorkerOpenedCopy =
        typeof given === 'string'
          ? { key: given, projectId: given }
          : {
              key: given.workingCopyId,
              projectId: given.projectId,
              workingCopyId: given.workingCopyId,
              ...(given.cloudHeld === undefined ? {} : { cloudHeld: given.cloudHeld }),
            };
      const projectId = copy.key;
      /* P31: nothing here owns a host-served project's revisions, so nothing
       * here opens a store for it. The port is closed rather than answered,
       * because an empty projection would be a second, wrong answer. */
      if (options.hostServesRevisions?.(projectId) === true) {
        port.close();
        return;
      }
      if (
        afterClose(projectId, () => {
          registry.connect(port, given);
        })
      ) {
        return;
      }
      const entry = openProject(copy);
      entry.ports.add(port);
      for (const waiting of waitingPlacements.get(projectId) ?? []) {
        // async-iife: bootstrap -- a placement session that waited for this port is served now.
        void servePlacementOn(entry, projectId, waiting);
      }
      waitingPlacements.delete(projectId);
      serve({ entry, projectId, port, reader: false });
    },
    connectReader: (port, projectId) => {
      if (
        afterClose(projectId, () => {
          registry.connectReader(port, projectId);
        })
      ) {
        return;
      }
      const entry = projects.get(projectId);
      if (options.hostServesRevisions?.(projectId) === true || entry === undefined) {
        /* Never opens a root: only the page's own port does, behind its routing and credential frames (RV9-F1). */
        port.close();
        return;
      }
      entry.readers.add(port);
      serve({ entry, projectId, port, reader: true });
    },
    connectPlacement: (port, projectId) => {
      if (options.hostServesRevisions?.(projectId) === true || options.servePlacement === undefined) {
        port.close();
        return;
      }
      if (
        afterClose(projectId, () => {
          registry.connectPlacement(port, projectId);
        })
      ) {
        return;
      }
      const entry = projects.get(projectId);
      if (entry === undefined) {
        /* RV9-F1: only the page's own port opens the root, behind its routing and credential frames. */
        waitingPlacements.set(projectId, [...(waitingPlacements.get(projectId) ?? []), port]);
        return;
      }
      // async-iife: bootstrap -- the session is served on its own port; there is no caller to answer.
      void servePlacementOn(entry, projectId, port);
    },
    openProjectIds: () => [...projects.keys()],
    roots: () => new Map([...projects].map(([projectId, entry]) => [projectId, entry.revisions])),
    stopAll: async () => {
      await Promise.all([...projects.keys()].map(async (projectId) => closeProject(projectId)));
    },
  };
  return registry;
};
