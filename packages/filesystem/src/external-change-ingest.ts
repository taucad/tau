/**
 * External-change ingestion: the one consumer of facts about changes this
 * authority did not make (charter D13, D14).
 *
 * Extracted from `WorkspaceFileService` unchanged. Two sources feed it and it
 * treats them the same way: a backend that reports its own changes, and a
 * bounded snapshot poll for one that cannot. Everything after a fact arrives —
 * provider refresh, derivative invalidation, the logical fan-out over every
 * mount projecting the changed physical path, cross-tab notification and the
 * global project-discovery signal — is one serialized sequence per observed
 * root, which is why there is a class here rather than a function per fact.
 *
 * It knows nothing about which backend produced a fact.
 *
 * @module
 */

import type { FileSystemBackend } from '@taucad/types';
import { assertRootedPath, parentDirectory, resolveAuthorityPath } from '@taucad/utils/path';
import type { ExternalChangeFact, FileSystemProvider, PathPolicy } from '#types.js';
import { isChromiumSwapArtifactName } from '#backend/fs-access-provider.js';
import { mapConcurrent } from '#concurrency.js';
import { rootDeadlineCode, rootHostGoneCode, rootStateForError } from '#mount-table.js';
import type {
  MountResolution,
  MountTable,
  RootState,
  RootStatus,
  StorageRootConfig,
  WorkspaceScope,
} from '#mount-table.js';
import type { ProviderRegistry } from '#provider-registry.js';
import type { IoLane } from '#io-scheduler.js';
import type { MutationPipeline } from '#mutation-pipeline.js';
import type { ChangeNotification, CrossTabCoordinator } from '#cross-tab-coordinator.js';
import type { ProjectIndexes } from '#project-index/project-indexes.js';
import { projectIndexDirectory } from '#project-index/index-snapshot.js';
import { isNotFoundError } from '#workspace-errors.js';

/**
 * Rows one directory of a snapshot walk resolves at once. The walk is background work (FW4): the lane admits its
 * browser calls a few at a time, so this bounds only the calls queued.
 */
const externalSnapshotConcurrency = 16;

/**
 * Changed-path budget above which a snapshot diff stops being worth scoping:
 * past this many entries the per-path cache sweeps cost more than one full drop.
 */
const maxLocalizedExternalChanges = 64;

/** Admission deadline of one root other than Home (blueprint D1). */
const rootAdmissionDeadlineMilliseconds = 5000;

/**
 * Probes of roots other than Home in flight at once. Each probe of a dead
 * mount holds a file thread of the process that serves Home (blueprint D1).
 */
const maxConcurrentRootProbes = 2;

/** States a re-check probes again; `conflict` and `error` need a changed configuration. */
const recheckedRootStates: ReadonlySet<RootState> = new Set(['notFound', 'permission', 'unreachable']);

/**
 * A row whose modification time is this close to its capture is unsettled: a change in the same timestamp granule
 * would leave an equal row, so its directory is dirty now and the next poll reports it changed again (discovery index
 * A3; the Project Index's guard, `project-index/project-index.ts`).
 */
export const racyTimestampMilliseconds = 2000;

/**
 * Where the discovery index takes the facts this ingest receives, before its admission filter (discovery index A2 d,
 * A3). Paths are provider-relative.
 *
 * @public
 */
export type DiscoveryEvidence = Readonly<{
  note: (storageRootKey: string, paths: readonly string[]) => void;
  cold: (storageRootKey: string, reason: 'reset' | 'observer') => void;
  invalidateValidation: (storageRootKey: string) => void;
  validated: (storageRootKey: string, at: number) => void;
}>;

/** Snapshot body published when the walked physical root is absent. */
const missingExternalSnapshot = '<missing>';
/** Every fact but `reset`: the ones that name a path the emitters project. */
type PathChangeFact = Exclude<ExternalChangeFact, { kind: 'reset' }>;

type ObservedExternalRoot = {
  readonly storageRootKey: string;
  readonly backend: FileSystemBackend;
  /**
   * The root handle a snapshot poll walks. Present only for a root that can be
   * snapshotted; a root that reports its own changes and carries none is
   * natively observed or nothing.
   */
  readonly directoryHandle?: FileSystemDirectoryHandle;
  readonly provider: FileSystemProvider;
  /** Releases the provider's own observation; absent while it is not armed. */
  unobserve?: () => void;
  /** Releases the provider's report of the changes its recovery made, which arrives whether or not it observes. */
  unrecovered?: () => void;
  nativeActive: boolean;
  readonly pollSnapshots: Map<string, string>;
  tail: Promise<void>;
  /** Settles once the observer is armed and the discovery-wide baseline captured (A2 e, A3). */
  baseline: Promise<void>;
  /** The last discovery-wide walk: when it started and ended, and the interval between the last two. */
  lastWalk?: { startedAt: number; endedAt: number; pollPeriodMilliseconds?: number };
};

/**
 * The root handle a snapshot poll can walk, when the configured root carries one.
 *
 * Read structurally, not by backend name: a root that hands the authority a
 * directory handle can be snapshotted, whichever backend produced it.
 *
 * @param root - One configured discovery root.
 * @returns The handle, or `undefined` when the root cannot be snapshotted.
 */
const snapshotSource = (root: StorageRootConfig): FileSystemDirectoryHandle | undefined =>
  'directoryHandle' in root ? root.directoryHandle : undefined;

type ExternalLogicalMapping = {
  readonly path: string;
  readonly resolution: MountResolution;
};

/** One admitted fact with everything the emitters need resolved once. */
type PreparedExternalFact = {
  readonly fact: PathChangeFact;
  readonly physicalPath: string;
  /**
   * The previous path of a correlated move, when it is one the emitters project: `undefined` for a move from
   * somewhere no fact is ingested for (a write's staging), which is a write of its destination alone.
   */
  readonly oldPhysicalPath: string | undefined;
  readonly mappings: readonly ExternalLogicalMapping[];
  /** Every mount projecting {@link oldPhysicalPath}, each with the kind the move or its index names there. */
  readonly oldMappings: ReadonlyArray<ExternalLogicalMapping & { readonly kind: 'file' | 'dir' | undefined }>;
  readonly knownKinds: ReadonlyMap<MountResolution['entry'], 'file' | 'dir' | undefined>;
};

/** One discovery root staged by `WorkspaceFileService.configureProjectRoots`. @public */
export type StagedDiscoveryRoot = {
  readonly root: StorageRootConfig;
  readonly scope: WorkspaceScope;
  readonly storageRootKey: string;
};

/**
 * Workspace app state (`<root>/.tau/**`, `.git/**`, …): never a project, never
 * an input to discovery, and never worth an external-change fan-out.
 *
 * @param physicalPath - Canonical provider-relative path.
 * @returns Whether the path lives under a dot-prefixed root child.
 */
function isWorkspaceStatePath(physicalPath: string): boolean {
  return physicalPath.split('/')[0]?.startsWith('.') === true;
}

/**
 * The authority's external-change arm: observed-root bookkeeping, native record
 * application, snapshot polling and discovery relevance.
 *
 * @public
 */
export class ExternalChangeIngest {
  private readonly _registry: ProviderRegistry;
  private readonly _mountTable: MountTable;
  private readonly _pipeline: MutationPipeline;
  private readonly _crossTabCoordinator: CrossTabCoordinator;
  private readonly _projectIndexes: ProjectIndexes;
  private readonly _policy: PathPolicy | undefined;
  /** Drops the registry's provider for a root whose physical identity changed. */
  private readonly _disposeStorageRoot: (storageRootKey: string) => void;
  private readonly _observedExternalRoots = new Map<string, ObservedExternalRoot>();
  /** Told of every root-status change made outside a sync or re-check: a late admission. */
  private readonly _onRootStatusChange: ((roots: readonly RootStatus[]) => void) | undefined;
  private readonly _rootStatuses = new Map<string, RootStatus>();
  private readonly _rootErrors = new Map<string, unknown>();
  /** Admissions that have not settled, queued ones included. */
  private readonly _pendingProbes = new Map<string, Promise<void>>();
  private readonly _probeWaiters: Array<() => void> = [];
  private _activeProbes = 0;
  private _batchDepth = 0;
  private _disposed = false;
  private _stagedRoots: readonly StagedDiscoveryRoot[] = [];
  private readonly _discovery: DiscoveryEvidence | undefined;
  /** A counter that makes each unsettled snapshot row differ from every other. */
  private _racyRows = 0;

  /**
   * Create the ingest over the authority's own collaborators.
   *
   * @param options - The registry, mount table, mutation pipeline, cross-tab coordinator, per-root indexes, path policy, pool accessor and storage-root disposer the authority owns.
   */
  public constructor(options: {
    registry: ProviderRegistry;
    mountTable: MountTable;
    pipeline: MutationPipeline;
    crossTabCoordinator: CrossTabCoordinator;
    projectIndexes: ProjectIndexes;
    policy?: PathPolicy;
    disposeStorageRoot: (storageRootKey: string) => void;
    onRootStatusChange?: (roots: readonly RootStatus[]) => void;
    discovery?: DiscoveryEvidence;
  }) {
    this._registry = options.registry;
    this._mountTable = options.mountTable;
    this._pipeline = options.pipeline;
    this._crossTabCoordinator = options.crossTabCoordinator;
    this._projectIndexes = options.projectIndexes;
    this._policy = options.policy;
    this._disposeStorageRoot = options.disposeStorageRoot;
    this._onRootStatusChange = options.onRootStatusChange;
    this._discovery = options.discovery;
  }

  /**
   * Safety-reconcile one routed project, or every observed root when omitted.
   *
   * @param root - Optional routed project root.
   * @returns `true` when every root this call covered is under live native
   *          delivery, which lets the caller poll on a slow safety-net cadence instead.
   */
  public async poll(root?: string): Promise<boolean> {
    if (root === undefined) {
      const states = [...this._observedExternalRoots.values()];
      await Promise.all(states.map(async (state) => this._pollExternalRoot(state)));
      return states.length > 0 && states.every(({ nativeActive }) => nativeActive);
    }
    const resolution = this._mountTable.resolve(root);
    const { entry } = resolution;
    if (entry?.storageRootKey === undefined) {
      return false;
    }
    const state = [...this._observedExternalRoots.values()].find(
      (candidate) => candidate.provider === resolution.provider && candidate.storageRootKey === entry.storageRootKey,
    );
    if (state === undefined) {
      return false;
    }
    await this._pollExternalRoot(state, entry.providerBasePath);
    return state.nativeActive;
  }

  /**
   * Compare one root with storage as a whole now, whatever the poll cadence: the discovery index asks it of a root past
   * its freshness window before a pass publishes the root (A3).
   *
   * @param storageRootKey - The root.
   * @returns Whether a snapshot poll ran and was applied.
   */
  public async validate(storageRootKey: string): Promise<boolean> {
    const state = this._observedExternalRoots.get(storageRootKey);
    if (state?.directoryHandle === undefined) {
      return false;
    }
    try {
      await this._pollExternalRoot(state);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * What reports one root's changes: a snapshot source, a native observer, and the discovery-wide poll's period.
   *
   * @param storageRootKey - The root.
   * @returns The channels, or undefined when nothing observes the root.
   */
  public channels(
    storageRootKey: string,
  ): Readonly<{ snapshot: boolean; native: boolean; pollPeriodMilliseconds?: number }> | undefined {
    const state = this._observedExternalRoots.get(storageRootKey);
    if (state === undefined) {
      return undefined;
    }
    const pollPeriodMilliseconds = state.lastWalk?.pollPeriodMilliseconds;
    return {
      snapshot: state.directoryHandle !== undefined,
      native: state.nativeActive,
      ...(pollPeriodMilliseconds === undefined ? {} : { pollPeriodMilliseconds }),
    };
  }

  /**
   * Settles once a root's observer is armed and its discovery-wide baseline is captured, so the discovery index's
   * first read of the root starts after every channel that could report a change to it (A2 e, A3).
   *
   * @param storageRootKey - The root.
   */
  public async armed(storageRootKey: string): Promise<void> {
    await this._observedExternalRoots.get(storageRootKey)?.baseline;
  }

  /** Release every observed root's native subscription. */
  public dispose(): void {
    this._disposed = true;
    this._stagedRoots = [];
    this._rootStatuses.clear();
    this._rootErrors.clear();
    for (const storageRootKey of this._observedExternalRoots.keys()) {
      this.disconnectRoot(storageRootKey);
    }
  }

  /**
   * Release one root's native subscription and forget its poll baselines.
   *
   * @param storageRootKey - Canonical physical storage-root identity.
   */
  public disconnectRoot(storageRootKey: string): void {
    const state = this._observedExternalRoots.get(storageRootKey);
    this._observedExternalRoots.delete(storageRootKey);
    state?.unobserve?.();
    state?.unrecovered?.();
    if (state !== undefined) {
      state.pollSnapshots.clear();
    }
  }

  /**
   * Take a root out of service because the host that served it is gone: its observation is released and a staged
   * root is published `unreachable`, which a re-check probes again (blueprint D1). Its provider is already disposed
   * by the registry that lost the host. Home is left as it is: it is the one required root, and the authority that
   * lost it is rebuilt with its host (desktop B7).
   *
   * @param storageRootKey - Canonical physical storage-root identity.
   */
  public loseRoot(storageRootKey: string): void {
    const index = this._stagedRoots.findIndex((root) => root.storageRootKey === storageRootKey);
    if (index === 0) {
      return;
    }
    this.disconnectRoot(storageRootKey);
    const staged = this._stagedRoots[index];
    if (staged !== undefined && this._pendingProbes.get(storageRootKey) === undefined) {
      this._setRootStatus(staged, { state: 'unreachable', code: rootHostGoneCode });
    }
  }

  /**
   * Drop a cached webaccess provider whose root the user re-picked, so staging
   * never retains a handle for a different directory entry.
   *
   * @param stagedRoots - Discovery roots this pass staged.
   */
  public async evictReplacedRoots(stagedRoots: readonly StagedDiscoveryRoot[]): Promise<void> {
    for (const staged of stagedRoots) {
      const stagedHandle = snapshotSource(staged.root);
      const observed = this._observedExternalRoots.get(staged.storageRootKey);
      const observedHandle = observed?.directoryHandle;
      if (
        observed === undefined ||
        observedHandle === undefined ||
        stagedHandle === undefined ||
        observedHandle === stagedHandle
      ) {
        continue;
      }
      let sameEntry = false;
      try {
        // oxlint-disable-next-line no-await-in-loop -- Provider staging must not retain a handle for a different entry.
        sameEntry = await observedHandle.isSameEntry(stagedHandle);
      } catch {
        // A failed identity check cannot prove that the cached provider still owns this root.
      }
      if (!sameEntry && this._observedExternalRoots.get(staged.storageRootKey) === observed) {
        this.disconnectRoot(staged.storageRootKey);
        // oxlint-disable-next-line no-await-in-loop -- Do not dispose a provider while an admitted root operation uses it.
        await observed.tail;
        this._disposeStorageRoot(staged.storageRootKey);
      }
    }
  }

  /**
   * Bring observation in line with one staged topology: drop the roots it no
   * longer names and admit the ones it newly names, each on its own.
   *
   * A root is observed when its provider declares `observe()`, when the root
   * carries a snapshot source, or both. Nothing here names a backend: the two
   * capabilities decide, so a new backend that can watch itself needs no edit
   * here and one that cannot is simply never armed (charter D13).
   *
   * Every root settles into a {@link RootStatus} instead of rejecting the call
   * (blueprint D1). Home, `roots[0]`, is awaited in full; every other root gets
   * {@link rootAdmissionDeadlineMilliseconds}, after which it reads
   * `unreachable (ROOT_DEADLINE)` and its admission continues in the
   * background. A root whose probe is still pending is never probed again, so a
   * hung mount cannot hold a later configuration.
   *
   * @param roots - Discovery roots this pass staged, in configuration order.
   * @returns The status of each staged root, in the same order.
   */
  public async syncRoots(roots: readonly StagedDiscoveryRoot[]): Promise<readonly RootStatus[]> {
    this._batchDepth += 1;
    try {
      const retainedKeys = new Set(roots.map(({ storageRootKey }) => storageRootKey));
      await Promise.all(
        [...this._observedExternalRoots.values()]
          .filter(
            (state) =>
              state.directoryHandle === undefined &&
              !state.nativeActive &&
              !this._pendingProbes.has(state.storageRootKey),
          )
          .map(async (state) => {
            await state.tail;
            if (this._observedExternalRoots.get(state.storageRootKey) === state && !state.nativeActive) {
              this.disconnectRoot(state.storageRootKey);
            }
          }),
      );
      for (const storageRootKey of this._observedExternalRoots.keys()) {
        if (!retainedKeys.has(storageRootKey)) {
          this.disconnectRoot(storageRootKey);
        }
      }
      for (const storageRootKey of this._rootStatuses.keys()) {
        if (!retainedKeys.has(storageRootKey)) {
          this._rootStatuses.delete(storageRootKey);
          this._rootErrors.delete(storageRootKey);
        }
      }
      this._stagedRoots = roots;
      await Promise.all(roots.map(async (staged, index) => this._settleRoot(staged, index === 0)));
      return this.rootStatuses();
    } finally {
      this._batchDepth -= 1;
    }
  }

  /**
   * Probe again every staged root that is `notFound`, `permission` or
   * `unreachable` and has no probe pending (blueprint D1's automatic re-check).
   *
   * @param storageRootKeys - Limit the re-check to these roots; every root when omitted.
   * @returns The status of each staged root, in configuration order.
   */
  public async recheckRoots(storageRootKeys?: readonly string[]): Promise<readonly RootStatus[]> {
    this._batchDepth += 1;
    try {
      const wanted = storageRootKeys === undefined ? undefined : new Set(storageRootKeys);
      await Promise.all(
        this._stagedRoots.map(async (staged, index) => {
          const status = this._rootStatuses.get(staged.storageRootKey);
          if (
            status === undefined ||
            !recheckedRootStates.has(status.state) ||
            (wanted !== undefined && !wanted.has(staged.storageRootKey))
          ) {
            return;
          }
          await this._settleRoot(staged, index === 0);
        }),
      );
      return this.rootStatuses();
    } finally {
      this._batchDepth -= 1;
    }
  }

  /**
   * The published status of each staged root, in configuration order.
   *
   * @returns One status per staged root.
   */
  public rootStatuses(): readonly RootStatus[] {
    return this._stagedRoots.map(
      ({ root, storageRootKey }) =>
        this._rootStatuses.get(storageRootKey) ?? {
          storageRootKey,
          backend: root.backend,
          state: 'unreachable',
          code: rootDeadlineCode,
        },
    );
  }

  /**
   * One staged root's state, without probing it.
   *
   * @param storageRootKey - Canonical physical storage-root identity.
   * @returns Its state, or `undefined` when the root is not staged.
   */
  public rootState(storageRootKey: string): RootState | undefined {
    return this._rootStatuses.get(storageRootKey)?.state;
  }

  /**
   * What the last failed admission of one root threw, for the in-process
   * caller that must name it. Never part of a report.
   *
   * @param storageRootKey - Canonical physical storage-root identity.
   * @returns The error, or `undefined` when the root's last probe succeeded.
   */
  public rootError(storageRootKey: string): unknown {
    return this._rootErrors.get(storageRootKey);
  }

  /**
   * Whether a probe of one root has not settled yet.
   *
   * @param storageRootKey - Canonical physical storage-root identity.
   * @returns `true` while the root's admission is pending or queued.
   */
  public isProbePending(storageRootKey: string): boolean {
    return this._pendingProbes.has(storageRootKey);
  }

  /**
   * Settle one root's status: at once when it is already observed, never again
   * while a probe is pending, otherwise by a new probe under the deadline.
   */
  private async _settleRoot(staged: StagedDiscoveryRoot, isHome: boolean): Promise<void> {
    const { storageRootKey } = staged;
    if (this._pendingProbes.has(storageRootKey)) {
      return;
    }
    if (this._observedExternalRoots.has(storageRootKey)) {
      this._setRootStatus(staged, { state: 'available' });
      return;
    }
    const probe = this._probeRoot(staged, isHome);
    if (isHome) {
      await probe;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'deadline'>((resolve) => {
      timer = setTimeout(() => {
        resolve('deadline');
      }, rootAdmissionDeadlineMilliseconds);
    });
    const settled = async (): Promise<'settled'> => {
      await probe;
      return 'settled';
    };
    const outcome = await Promise.race([settled(), deadline]);
    clearTimeout(timer);
    if (outcome === 'deadline' && this._pendingProbes.has(storageRootKey)) {
      this._setRootStatus(staged, { state: 'unreachable', code: rootDeadlineCode });
    }
  }

  /** Start one root's admission, bounded with the other non-Home probes. */
  private async _probeRoot(staged: StagedDiscoveryRoot, isHome: boolean): Promise<void> {
    const { storageRootKey } = staged;
    const run = async (): Promise<void> => {
      // Let the caller record this probe as pending before it can settle.
      await Promise.resolve();
      if (!isHome) {
        await this._acquireProbeSlot();
      }
      try {
        /* A probe queued behind the slots outlives the configuration that asked
         * for it: it admits nothing once the authority is disposed or the root
         * is no longer staged, since nothing would release what it opened. */
        if (this._disposed || !this._stagedRoots.some((root) => root.storageRootKey === storageRootKey)) {
          return;
        }
        await this._admitRoot(staged);
        this._rootErrors.delete(storageRootKey);
        this._setRootStatus(staged, { state: 'available' });
        if (!this._stagedRoots.some((root) => root.storageRootKey === storageRootKey)) {
          this.disconnectRoot(storageRootKey);
        }
      } catch (error) {
        this._rootErrors.set(storageRootKey, error);
        this._setRootStatus(staged, rootStateForError(error));
      } finally {
        if (!isHome) {
          this._releaseProbeSlot();
        }
        if (this._pendingProbes.get(storageRootKey) === probe) {
          this._pendingProbes.delete(storageRootKey);
        }
      }
    };
    const probe = run();
    this._pendingProbes.set(storageRootKey, probe);
    return probe;
  }

  /**
   * Admit one root: resolve its provider and arm what observes it. A root that
   * cannot report its own changes and carries no snapshot source has nothing
   * to arm. A snapshot root arms in the background, because polling covers a
   * native observer that fails.
   */
  private async _admitRoot({ root, scope, storageRootKey }: StagedDiscoveryRoot): Promise<void> {
    const provider = await this._registry.getProvider(scope);
    const directoryHandle = snapshotSource(root);
    if (
      (provider.observe === undefined && directoryHandle === undefined) ||
      this._observedExternalRoots.has(storageRootKey)
    ) {
      return;
    }
    const state: ObservedExternalRoot = {
      storageRootKey,
      backend: root.backend,
      ...(directoryHandle === undefined ? {} : { directoryHandle }),
      provider,
      nativeActive: false,
      pollSnapshots: new Map(),
      tail: Promise.resolve(),
      baseline: Promise.resolve(),
    };
    /* A root admitted again is read from storage: whatever its index held may have changed unobserved meanwhile. */
    this._discovery?.cold(storageRootKey, 'reset');
    this._observedExternalRoots.set(storageRootKey, state);
    /* A replace the provider's recovery completed is a change no write call made: ingested as one, whether or not the
     * provider can observe itself (OPFS on an engine without FileSystemObserver). */
    state.unrecovered = provider.observeRecovery?.((facts) => {
      this._takeDiscoveryEvidence(state, facts);
      const changed = facts.filter((fact): fact is PathChangeFact => fact.kind !== 'reset');
      const ingest = async (): Promise<void> => {
        try {
          await this._queueExternalRootOperation(state, async () => this._applyExternalFacts(state, changed));
        } catch {
          // A root whose facts cannot be applied is reconciled by its next reset or poll.
        }
      };
      // async-iife: bootstrap -- a provider's report cannot await its own serialization.
      void ingest();
    });
    const admission = this._armObservation(state);
    state.baseline = (async () => {
      await admission.catch(() => undefined);
      if (directoryHandle !== undefined && !state.pollSnapshots.has('*')) {
        await this._pollExternalRoot(state).catch(() => undefined);
      }
    })();
    if (directoryHandle === undefined) {
      await admission;
    }
  }

  private async _acquireProbeSlot(): Promise<void> {
    if (this._activeProbes < maxConcurrentRootProbes) {
      this._activeProbes += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this._probeWaiters.push(resolve);
    });
  }

  private _releaseProbeSlot(): void {
    const next = this._probeWaiters.shift();
    if (next === undefined) {
      this._activeProbes -= 1;
      return;
    }
    next();
  }

  /**
   * Record one root's status; outside a sync or re-check, a change is
   * published at once, which is how a late admission attaches itself.
   */
  private _setRootStatus(
    staged: StagedDiscoveryRoot,
    outcome: { readonly state: RootState; readonly code?: string },
  ): void {
    const { storageRootKey, root } = staged;
    if (!this._stagedRoots.some((candidate) => candidate.storageRootKey === storageRootKey)) {
      return;
    }
    const previous = this._rootStatuses.get(storageRootKey);
    if (previous?.state === outcome.state && previous.code === outcome.code) {
      return;
    }
    this._rootStatuses.set(storageRootKey, {
      storageRootKey,
      backend: root.backend,
      state: outcome.state,
      ...(outcome.state === 'available' || outcome.code === undefined ? {} : { code: outcome.code }),
    });
    if (this._batchDepth === 0) {
      this._onRootStatusChange?.(this.rootStatuses());
    }
  }

  /**
   * Arm the provider's own observation for one freshly registered root.
   *
   * Facts that arrive before arming settles are buffered and applied with it, so
   * an edit made during setup is never lost. A provider that resolves
   * `undefined` could not arm but has a polling fallback, so nothing is
   * published; a provider that rejects has no fallback, so the root resets.
   *
   * @param state - The observed-root record this call owns.
   */
  private async _armObservation(state: ObservedExternalRoot): Promise<void> {
    const { storageRootKey, provider } = state;
    const { observe } = provider;
    if (observe === undefined) {
      return;
    }
    const pending: PathChangeFact[] = [];
    let pendingReset = false;
    try {
      const unobserve = await observe.call(provider, (facts) => {
        if (this._observedExternalRoots.get(storageRootKey) !== state) {
          return;
        }
        this._takeDiscoveryEvidence(state, facts);
        if (facts.some(({ kind }) => kind === 'reset')) {
          if (state.nativeActive) {
            this._disableNativeObservation(state);
          } else {
            pendingReset = true;
          }
          return;
        }
        const pathFacts = facts.filter((fact): fact is PathChangeFact => fact.kind !== 'reset');
        if (!state.nativeActive) {
          pending.push(...pathFacts);
          return;
        }
        if (state.unobserve === undefined) {
          return;
        }
        // async-iife: An observer callback cannot await its own serialization.
        void this._handleExternalFacts(state, pathFacts);
      });
      if (unobserve === undefined) {
        return;
      }
      if (this._observedExternalRoots.get(storageRootKey) !== state) {
        unobserve();
        return;
      }
      state.unobserve = unobserve;
      await this._queueExternalRootOperation(state, async () => {
        if (this._observedExternalRoots.get(storageRootKey) !== state) {
          unobserve();
          return;
        }
        if (pendingReset) {
          this._discoveryChannelLost(state);
          await state.provider.refresh?.();
          this._invalidateExternalDerivatives();
          this._emitExternalRootSummaries(state);
          this._emitGlobalDiscoveryChange(state);
        }
        state.nativeActive = true;
        if (pending.length > 0) {
          await this._applyExternalFacts(state, pending.splice(0));
        }
      });
      await this._pollExternalRoot(state);
    } catch (error) {
      this._disableNativeObservation(state);
      if (state.directoryHandle === undefined) {
        await state.tail;
        if (this._observedExternalRoots.get(storageRootKey) === state) {
          this.disconnectRoot(storageRootKey);
        }
        throw error;
      }
    }
  }

  private async _handleExternalFacts(state: ObservedExternalRoot, facts: readonly PathChangeFact[]): Promise<void> {
    try {
      await this._queueExternalRootOperation(state, async () => {
        if (state.unobserve === undefined || !state.nativeActive) {
          return;
        }
        await this._applyExternalFacts(state, facts);
      });
    } catch {
      this._disableNativeObservation(state);
    }
  }

  private async _queueExternalRootOperation(
    state: ObservedExternalRoot,
    operation: () => Promise<void>,
  ): Promise<void> {
    const predecessor = state.tail;
    let release: () => void;
    state.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      try {
        await predecessor;
      } catch {
        // A rejected record must not strand later native or polling facts.
      }
      if (this._observedExternalRoots.get(state.storageRootKey) !== state) {
        return;
      }
      await operation();
    } finally {
      release!();
    }
  }

  private async _pollExternalRoot(state: ObservedExternalRoot, providerBasePath?: string): Promise<void> {
    if (state.directoryHandle === undefined) {
      /* Polling is the fallback for a root that cannot report its own changes.
       * A root with no snapshot source is observed or nothing, so a safety poll
       * of it is a no-op rather than a failure. */
      return;
    }
    const scope = providerBasePath ?? '*';
    const startedAt = Date.now();
    const snapshot = await this._createExternalSnapshot(state, providerBasePath);
    await this._queueExternalRootOperation(state, async () => {
      await this._applyExternalSnapshot(state, scope, snapshot);
      if (scope === '*' && this._observedExternalRoots.get(state.storageRootKey) === state) {
        this._discovery?.validated(state.storageRootKey, startedAt);
      }
    });
    if (scope === '*') {
      const previous = state.lastWalk;
      state.lastWalk = {
        startedAt,
        endedAt: Date.now(),
        ...(previous === undefined ? {} : { pollPeriodMilliseconds: startedAt - previous.startedAt }),
      };
    }
  }

  /**
   * Apply one batch of path-bearing facts to this root.
   *
   * @param state - The observed root the facts belong to.
   * @param facts - Facts as the provider reported them, unfiltered.
   */
  private async _applyExternalFacts(state: ObservedExternalRoot, facts: readonly PathChangeFact[]): Promise<void> {
    const admitted = facts.filter((fact) => {
      const physicalPath = this._physicalPath(fact.path);
      return (
        !this._isChromiumSwapOnlyFact(fact) &&
        !isWorkspaceStatePath(physicalPath) &&
        !(
          this._isUningestedPath(physicalPath) &&
          (fact.from === undefined || this._isUningestedPath(this._physicalPath(fact.from)))
        )
      );
    });
    if (admitted.length === 0) {
      return;
    }
    if (admitted.some(({ kind }) => kind === 'unknown')) {
      await this._reconcileUnknownExternalFacts(state, admitted);
      return;
    }

    const prepared = admitted.map((fact): PreparedExternalFact => {
      const physicalPath = this._physicalPath(fact.path);
      const oldPhysicalPath =
        fact.from === undefined || this._isUntrackedMoveSource(fact.from) ? undefined : this._physicalPath(fact.from);
      const mappings = this._logicalMappingsForPhysicalPath(state, physicalPath);
      const knownKinds = new Map(
        mappings.map(({ path, resolution }) => [resolution.entry, this._projectIndexes.statType(path)] as const),
      );
      /* Kinds are read before the invalidation below drops what the index knew of the old path. */
      const oldMappings =
        oldPhysicalPath === undefined
          ? []
          : this._logicalMappingsForPhysicalPath(state, oldPhysicalPath).map((mapping) => ({
              ...mapping,
              kind: fact.entry ?? this._projectIndexes.statType(mapping.path),
            }));
      return { fact, physicalPath, oldPhysicalPath, mappings, oldMappings, knownKinds };
    });

    const physicalPaths = prepared.flatMap(({ physicalPath, oldPhysicalPath }) =>
      oldPhysicalPath === undefined ? [physicalPath] : [physicalPath, oldPhysicalPath],
    );
    await state.provider.refresh?.(physicalPaths);
    if (this._observedExternalRoots.get(state.storageRootKey) !== state) {
      return;
    }
    this._invalidateExternalDerivatives({ state, physicalPaths });
    let discoveryChanged = false;
    for (const change of prepared) {
      discoveryChanged ||= this._touchesDiscovery(change);
      this._emitExternalFact(state, change);
    }
    if (discoveryChanged) {
      this._emitGlobalDiscoveryChange(state, physicalPaths);
    }
  }

  /**
   * Whether one prepared fact can have changed what project discovery reports.
   *
   * @param change - One prepared fact with its logical mappings.
   * @returns Whether discovery must be republished for this root.
   */
  private _touchesDiscovery(change: PreparedExternalFact): boolean {
    const { fact, physicalPath, oldPhysicalPath, mappings } = change;
    return (
      mappings.length === 0 ||
      this._isDiscoveryRelevantPhysicalPath(physicalPath) ||
      (fact.kind === 'moved' && oldPhysicalPath !== undefined && this._isDiscoveryRelevantPhysicalPath(oldPhysicalPath))
    );
  }

  /**
   * Publish one prepared fact on every mount projecting its physical path, or a
   * root summary when no mount projects it.
   *
   * @param state - The observed root the fact belongs to.
   * @param change - One prepared fact with its logical mappings.
   */
  private _emitExternalFact(state: ObservedExternalRoot, change: PreparedExternalFact): void {
    const { fact, physicalPath, mappings, knownKinds } = change;
    switch (fact.kind) {
      case 'created': {
        if (mappings.length === 0 && !this._isDiscoveryRelevantPhysicalPath(physicalPath)) {
          this._emitExternalRootSummaries(state);
        }
        for (const mapping of mappings) {
          this._emitExternalCreation(mapping, fact.entry);
        }
        return;
      }
      case 'modified': {
        if (mappings.length === 0 && !this._isDiscoveryRelevantPhysicalPath(physicalPath)) {
          this._emitExternalRootSummaries(state);
        }
        for (const mapping of mappings) {
          if (fact.entry === 'file') {
            this._emitExternalFileWrite(mapping);
          } else {
            this._emitExternalDirectorySummary(mapping, mapping.path);
          }
        }
        return;
      }
      case 'deleted': {
        if (mappings.length === 0) {
          this._emitExternalRootSummaries(state);
        }
        for (const mapping of mappings) {
          const kind = knownKinds.get(mapping.resolution.entry);
          if (kind === 'file' || kind === 'dir') {
            this._emitExternalDeletion(mapping, kind);
          } else {
            this._emitExternalDirectorySummary(mapping, parentDirectory(mapping.path));
          }
        }
        return;
      }
      case 'moved': {
        this._emitExternalMove(state, change);
        return;
      }
      default: {
        throw new Error(`Unexpected admitted external fact: ${fact.kind}`);
      }
    }
  }

  /**
   * Publish one move. A move the observer correlated (it named the previous path) is exact: the previous path is
   * gone and the new one holds the entry, on every mount projecting either. One it did not correlate names only a
   * destination whose source could be anywhere, so the root is resummarized instead of guessed at; so is a move
   * neither end of which any mount projects, as for a creation no mount projects.
   *
   * @param state - The observed root the fact belongs to.
   * @param change - One prepared `moved` fact.
   */
  private _emitExternalMove(state: ObservedExternalRoot, change: PreparedExternalFact): void {
    const { fact, physicalPath, oldPhysicalPath, mappings, oldMappings } = change;
    const unprojected =
      mappings.length === 0 &&
      oldMappings.length === 0 &&
      !this._isDiscoveryRelevantPhysicalPath(physicalPath) &&
      (oldPhysicalPath === undefined || !this._isDiscoveryRelevantPhysicalPath(oldPhysicalPath));
    if (fact.from === undefined || unprojected) {
      this._emitExternalRootSummaries(state);
      return;
    }
    /* A directory carries a subtree no single event names: a `directoryCreated` reads as an empty directory and an
     * include filter matches neither end. Each end's parent is resummarized instead, which re-reads the subtree for
     * every watch that can see it, scoped to where the move happened rather than to the whole root. */
    if (fact.entry !== 'file' || oldMappings.some(({ kind }) => kind === 'dir')) {
      const summarized = new Set<string>();
      for (const mapping of [...oldMappings, ...mappings]) {
        const parent = parentDirectory(mapping.path);
        if (!summarized.has(parent)) {
          summarized.add(parent);
          this._emitExternalDirectorySummary(mapping, parent);
        }
      }
      return;
    }
    for (const mapping of oldMappings) {
      if (mapping.kind === undefined) {
        this._emitExternalDirectorySummary(mapping, parentDirectory(mapping.path));
      } else {
        this._emitExternalDeletion(mapping, mapping.kind);
      }
    }
    for (const mapping of mappings) {
      /* A swap file is the provider's own transient: its commit back to the real name publishes the write. */
      const name = mapping.path.split('/').at(-1);
      if (name === undefined || !isChromiumSwapArtifactName(name)) {
        this._emitExternalCreation(mapping, fact.entry);
      }
    }
  }

  /**
   * Whether a move's previous path names nothing the emitters publish: a path no fact is ingested for (a write's
   * staging under the storage root's `.tau`), workspace app state, or a Chromium swap file. A move from one is a
   * write of its destination alone: the source was never visible, so it cannot be seen to go.
   *
   * @param from - The move's previous path, as the provider reported it.
   * @returns Whether no deletion is published for it.
   */
  private _isUntrackedMoveSource(from: string): boolean {
    const physicalPath = this._physicalPath(from);
    const name = physicalPath.split('/').at(-1);
    return (
      isWorkspaceStatePath(physicalPath) ||
      this._isUningestedPath(physicalPath) ||
      (name !== undefined && isChromiumSwapArtifactName(name))
    );
  }

  private _physicalPath(path: string): string {
    return assertRootedPath(path);
  }

  /**
   * Paths no external fact is ingested for, at any depth: the Project Index's
   * own files and what the path policy calls the control plane (a store,
   * import staging). Nothing watches them, and the index's own snapshot write
   * would otherwise come back as an external change that schedules the next.
   *
   * @param physicalPath - Canonical provider-relative path.
   * @returns Whether facts about the path are dropped.
   */
  private _isUningestedPath(physicalPath: string): boolean {
    return (
      `/${physicalPath}/`.includes(`/${projectIndexDirectory}/`) ||
      this._policy?.classify(physicalPath).class === 'control-plane'
    );
  }

  private _isChromiumSwapOnlyFact(fact: PathChangeFact): boolean {
    if (fact.kind === 'unknown') {
      return false;
    }
    const current = fact.path.split('/').at(-1);
    if (current === undefined || !isChromiumSwapArtifactName(current)) {
      return false;
    }
    if (fact.kind !== 'moved' || fact.from === undefined) {
      return true;
    }
    const previous = fact.from.split('/').at(-1);
    return previous !== undefined && isChromiumSwapArtifactName(previous);
  }

  private _logicalMappingsForPhysicalPath(state: ObservedExternalRoot, physicalPath: string): ExternalLogicalMapping[] {
    const mappings: ExternalLogicalMapping[] = [];
    for (const entry of this._mountTable.listMounts()) {
      if (entry.provider !== state.provider || entry.storageRootKey !== state.storageRootKey) {
        continue;
      }
      const base = entry.providerBasePath;
      if (physicalPath !== base && !(base === '' ? physicalPath !== '' : physicalPath.startsWith(`${base}/`))) {
        continue;
      }
      const suffix = base === '' ? physicalPath : physicalPath === base ? '' : physicalPath.slice(base.length + 1);
      const path =
        suffix === ''
          ? entry.prefix
          : entry.prefix === '/'
            ? resolveAuthorityPath(`/${suffix}`)
            : resolveAuthorityPath(`${entry.prefix}/${suffix}`);
      mappings.push({
        path,
        resolution: { provider: state.provider, path: physicalPath, backend: entry.backend, entry },
      });
    }
    return mappings;
  }

  private _emitExternalCreation(mapping: ExternalLogicalMapping, kind: 'file' | 'dir' | undefined): void {
    if (kind === 'file') {
      this._emitExternalFileWrite(mapping);
      return;
    }
    if (kind === 'dir') {
      this._pipeline.emitChangeEvent(
        { type: 'directoryCreated', path: mapping.path, backend: mapping.resolution.backend },
        undefined,
        { operations: [mapping] },
      );
      this._crossTabCoordinator.notifyMutation({
        type: 'mkdir',
        path: mapping.path,
        authority: this._pipeline.physicalAuthority(mapping.resolution),
      });
      return;
    }
    this._emitExternalDirectorySummary(mapping, parentDirectory(mapping.path));
  }

  private _emitExternalFileWrite(mapping: ExternalLogicalMapping): void {
    this._pipeline.emitChangeEvent(
      { type: 'fileWritten', path: mapping.path, backend: mapping.resolution.backend },
      undefined,
      {
        operations: [mapping],
      },
    );
    this._crossTabCoordinator.notifyMutation({
      type: 'write',
      path: mapping.path,
      authority: this._pipeline.physicalAuthority(mapping.resolution),
    });
  }

  private _emitExternalDeletion(mapping: ExternalLogicalMapping, kind: 'file' | 'dir'): void {
    this._pipeline.emitChangeEvent(
      kind === 'file'
        ? { type: 'fileDeleted', path: mapping.path, backend: mapping.resolution.backend }
        : { type: 'directoryDeleted', path: mapping.path, backend: mapping.resolution.backend },
      undefined,
      { operations: [mapping] },
    );
    this._crossTabCoordinator.notifyMutation({
      type: kind === 'file' ? 'delete' : 'rmdir',
      path: mapping.path,
      authority: this._pipeline.physicalAuthority(mapping.resolution),
    });
  }

  private _emitExternalDirectorySummary(mapping: ExternalLogicalMapping, logicalPath: string): void {
    const separator = mapping.resolution.path.lastIndexOf('/');
    const physicalPath =
      logicalPath === mapping.path
        ? mapping.resolution.path
        : separator === -1
          ? ''
          : mapping.resolution.path.slice(0, separator);
    const resolution = { ...mapping.resolution, path: physicalPath };
    this._pipeline.emitChangeEvent(
      { type: 'directoryChanged', path: logicalPath, backend: mapping.resolution.backend },
      undefined,
      { operations: [{ path: logicalPath, resolution }] },
    );
    this._crossTabCoordinator.notifyDirectoryChange(logicalPath, this._pipeline.physicalAuthority(mapping.resolution));
  }

  private _emitExternalRootSummaries(state: ObservedExternalRoot, providerBasePath?: string): void {
    for (const entry of this._mountTable.listMounts()) {
      if (
        entry.provider !== state.provider ||
        entry.storageRootKey !== state.storageRootKey ||
        (providerBasePath !== undefined && entry.providerBasePath !== providerBasePath)
      ) {
        continue;
      }
      this._emitExternalDirectorySummary(
        {
          path: entry.prefix,
          resolution: {
            provider: state.provider,
            path: entry.providerBasePath,
            backend: entry.backend,
            entry,
          },
        },
        entry.prefix,
      );
    }
  }

  private _disableNativeObservation(state: ObservedExternalRoot): void {
    if (this._observedExternalRoots.get(state.storageRootKey) !== state) {
      return;
    }
    state.unobserve?.();
    state.unobserve = undefined;
    state.nativeActive = false;
    this._discoveryChannelLost(state);
    // async-iife: bootstrap — observer callbacks cannot await recovery, but reset facts
    // must remain serialized behind any native/poll operation already in flight.
    void (async (): Promise<void> => {
      try {
        await this._queueExternalRootOperation(state, async () => {
          await state.provider.refresh?.();
          if (this._observedExternalRoots.get(state.storageRootKey) !== state) {
            return;
          }
          this._invalidateExternalDerivatives();
          this._emitExternalRootSummaries(state);
          this._emitGlobalDiscoveryChange(state);
        });
      } catch {
        // Polling remains active and can retry after a provider refresh failure.
      }
    })();
  }

  /**
   * Drop the derivatives an external change invalidated.
   *
   * @param scoped - Root and provider-physical paths whose subtrees changed. Omit
   *                 for a full drop when the change cannot be localized.
   */
  private _invalidateExternalDerivatives(scoped?: {
    state: ObservedExternalRoot;
    physicalPaths: readonly string[];
  }): void {
    if (scoped === undefined) {
      /* A change that cannot be localized leaves every root unknown; each
       * compares in full before its next answer (D5), facts kept where unchanged. */
      this._projectIndexes.invalidate('/');
      return;
    }
    for (const physicalPath of scoped.physicalPaths) {
      for (const { path } of this._logicalMappingsForPhysicalPath(scoped.state, physicalPath)) {
        this._projectIndexes.invalidate(path);
      }
    }
  }

  /**
   * Provider-physical paths whose subtrees differ between two snapshots.
   *
   * @param previous - Snapshot captured on the last pass.
   * @param next - Snapshot captured on this pass.
   * @returns Changed paths, or `undefined` when the diff cannot be localized.
   */
  private _diffExternalSnapshot(previous: string, next: string): string[] | undefined {
    if (previous === missingExternalSnapshot || next === missingExternalSnapshot) {
      return undefined;
    }
    const rowsByPath = (snapshot: string): Map<string, string> =>
      new Map(snapshot === '' ? [] : snapshot.split('\n').map((row) => [row.slice(0, row.indexOf('\0')), row]));
    const previousRows = rowsByPath(previous);
    const nextRows = rowsByPath(next);
    // Every snapshot row is relative to the workspace root, rooted or discovery-wide.
    const changed: string[] = [];
    for (const [relative, row] of previousRows) {
      if (nextRows.get(relative) !== row) {
        changed.push(relative);
      }
    }
    for (const relative of nextRows.keys()) {
      if (!previousRows.has(relative)) {
        changed.push(relative);
      }
    }
    return changed.length > maxLocalizedExternalChanges ? undefined : changed;
  }

  /**
   * Tell this tab and its siblings that discovery may have changed in one root. The root fact is for an older tab;
   * the named facts tell a sibling's discovery index which paths changed (discovery index A2 b). With none named, the
   * sibling's index of the root goes cold.
   */
  private _emitGlobalDiscoveryChange(state: ObservedExternalRoot, physicalPaths: readonly string[] = []): void {
    this._pipeline.emitChangeEvent({ type: 'directoryChanged', path: '/', backend: state.backend });
    const named = physicalPaths.filter((path) => path !== '' && !isWorkspaceStatePath(path));
    const facts = ['', ...named].map(
      (providerBasePath): ChangeNotification => ({
        type: 'directory-change',
        path: '/',
        authority: { storageRootKey: state.storageRootKey, providerBasePath },
      }),
    );
    this._crossTabCoordinator.notifyChanges(facts);
  }

  /**
   * The discovery index's tap on observer records, taken as they arrive and before any filter (A2 d): a path names its
   * directory, a move both of its paths; a record the observer could not describe asks the root to be validated before
   * a pass publishes it again, or makes it cold where it has no snapshot source.
   */
  private _takeDiscoveryEvidence(state: ObservedExternalRoot, facts: readonly ExternalChangeFact[]): void {
    if (this._discovery === undefined) {
      return;
    }
    const paths: string[] = [];
    for (const fact of facts) {
      if (fact.kind === 'reset') {
        continue;
      }
      if (fact.kind === 'unknown') {
        this._discoveryChannelLost(state);
        continue;
      }
      paths.push(fact.path, ...(fact.from === undefined ? [] : [fact.from]));
    }
    if (paths.length > 0) {
      this._discovery.note(state.storageRootKey, paths);
    }
  }

  /** Rows a snapshot captured inside their racy window: their directories are dirty now (A3). */
  private _noteUnsettled(state: ObservedExternalRoot, unsettled: readonly string[]): void {
    if (unsettled.length > 0) {
      this._discovery?.note(state.storageRootKey, unsettled);
    }
  }

  /** An observer stopped or reported what it could not describe: validate the root once, or make it cold. */
  private _discoveryChannelLost(state: ObservedExternalRoot): void {
    if (state.directoryHandle === undefined) {
      this._discovery?.cold(state.storageRootKey, 'observer');
    } else {
      this._discovery?.invalidateValidation(state.storageRootKey);
    }
  }

  private _isDiscoveryRelevantPhysicalPath(path: string): boolean {
    if (isWorkspaceStatePath(path)) {
      return false;
    }
    const [, child, ...deeper] = path.split('/').filter(Boolean);
    return (
      child === undefined ||
      (deeper.length === 0 && (child === 'tau.json' || child === '.tau')) ||
      (child === '.tau' && deeper.length === 1 && deeper[0] === 'project.json')
    );
  }

  /**
   * Walk a root, or one project of it, into snapshot rows.
   *
   * @param state - The observed root.
   * @param providerBasePath - The project to walk; the discovery-wide walk when omitted.
   * @param lane - `background` for a poll or a validation, which ages once as one operation (FW4);
   *   `interactive` for the reconcile of a fact the observer could not describe, which runs inside the root's
   *   operation queue and must not stretch it (FW4 review m7).
   * @returns The rows.
   */
  private async _createExternalSnapshot(
    state: ObservedExternalRoot,
    providerBasePath?: string,
    lane: IoLane = 'background',
  ): Promise<string> {
    const rows: string[] = [];
    type EntryHandle = FileSystemDirectoryHandle | FileSystemFileHandle;
    type IterableDirectoryHandle = FileSystemDirectoryHandle & {
      entries(): AsyncIterableIterator<[string, EntryHandle]>;
    };
    /* A poll's walk is background work (fast path FW4): each browser call it makes, and each directory's listing as
     * one, waits for the lane, so an interactive call waits behind at most the few it admitted. The walk is one
     * operation, so it ages once, not once per serial step. A reconcile's walk is counted as interactive instead. */
    const scheduler = this._registry.ioScheduler;
    const operation = scheduler.operation();
    const background = async <Result>(call: () => Promise<Result>): Promise<Result> => {
      if (lane === 'background') {
        return scheduler.runBackground(state.storageRootKey, call, operation);
      }
      const settle = scheduler.beginInteractive(state.storageRootKey);
      try {
        return await call();
      } finally {
        settle();
      }
    };
    const admittedEntries = async (handle: FileSystemDirectoryHandle): Promise<Array<[string, EntryHandle]>> => {
      const entries = await background(async () => {
        const listed: Array<[string, EntryHandle]> = [];
        for await (const entry of (handle as IterableDirectoryHandle).entries()) {
          if (!isChromiumSwapArtifactName(entry[0])) {
            listed.push(entry);
          }
        }
        return listed;
      });
      return entries.toSorted(([left], [right]) => left.localeCompare(right));
    };
    // Resolve one row per name in chunks, so metadata reads overlap without unbounded handle pressure.
    const resolveRows = async <T>(
      names: readonly T[],
      toRow: (item: T) => Promise<[name: string, row: string | undefined]>,
    ): Promise<Map<string, string>> => {
      const rows = await mapConcurrent(names, externalSnapshotConcurrency, toRow);
      return new Map(rows.filter((row): row is [name: string, row: string] => row[1] !== undefined));
    };
    /* Rows modified within the racy window of this capture: their directories are dirty now (A3). */
    const capturedAt = Date.now();
    const unsettled: string[] = [];
    const fileRow = async (name: string, relative: string, handle: FileSystemFileHandle): Promise<[string, string]> => {
      const file = await background(async () => handle.getFile());
      const readAt = Date.now();
      const row = `${relative}\0file\0${file.size}\0${file.lastModified}`;
      /* Only the discovery-wide walk: its rows are the declarations discovery reads. A rooted poll feeds the Project
       * Index, which keeps its own racy guard. The window runs from the walk's start to this file's read, each widened
       * by a granule: a long walk reads a file well after it began (review N2), and a file dated past its read is not
       * settling, so reporting it on every poll would never let it settle (review m4). */
      if (
        providerBasePath === undefined &&
        file.lastModified > capturedAt - racyTimestampMilliseconds &&
        file.lastModified < readAt + racyTimestampMilliseconds
      ) {
        unsettled.push(relative);
        this._racyRows += 1;
        /* A row no later capture can equal, so the next poll reports it changed again. */
        return [name, `${row}\0racy\0${this._racyRows}`];
      }
      return [name, row];
    };
    const walk = async (handle: FileSystemDirectoryHandle, relative: string): Promise<void> => {
      const childRelative = (name: string): string => (relative === '' ? name : `${relative}/${name}`);
      /* No row for what no fact is ingested for: a diff of it would only echo. */
      const admitted = await admittedEntries(handle);
      const entries = admitted.filter(([name]) => !this._isUningestedPath(childRelative(name)));
      const fileRows = await resolveRows(
        entries.filter((entry): entry is [string, FileSystemFileHandle] => entry[1].kind === 'file'),
        async ([name, child]) => fileRow(name, childRelative(name), child),
      );
      for (const [name, child] of entries) {
        if (child.kind === 'directory') {
          rows.push([childRelative(name), 'dir', 0, 0].join('\0'));
          // oxlint-disable-next-line no-await-in-loop -- Recursive fallback polling is intentionally sequential.
          await walk(child, childRelative(name));
        } else {
          rows.push(fileRows.get(name)!);
        }
      }
    };
    const rootHandle = state.directoryHandle;
    if (rootHandle === undefined) {
      // Reconciling a fact the observer could not describe needs a snapshot; a
      // root without one can only reset, which is what this rejection triggers.
      throw new Error(`Snapshot reconciliation is unavailable for the ${state.storageRootKey} root.`);
    }
    try {
      if (providerBasePath !== undefined) {
        const parts = providerBasePath.split('/').filter(Boolean);
        let handle = rootHandle;
        for (const part of parts) {
          const parent = handle;
          // oxlint-disable-next-line no-await-in-loop -- Directory-handle traversal is necessarily ordered.
          handle = await background(async () => parent.getDirectoryHandle(part));
        }
        await walk(handle, parts.join('/'));
        this._noteUnsettled(state, unsettled);
        return rows.join('\n');
      }
      // App state under a dot-prefixed root child never feeds discovery (F1).
      const rootEntries = await admittedEntries(rootHandle);
      const entries = rootEntries.filter(([name]) => !name.startsWith('.'));
      const topLevelRows = await resolveRows(entries, async ([name, child]) => {
        if (child.kind === 'file') {
          return fileRow(name, name, child);
        }
        // Discovery depends on both declarations and generated identity, including unmounted projects.
        const declarationRows = await Promise.all([
          (async () => {
            try {
              const manifest = await background(async () => child.getFileHandle('tau.json'));
              const [, row] = await fileRow(name, `${name}/tau.json`, manifest);
              return row;
            } catch (error) {
              if (!isNotFoundError(error)) {
                throw error;
              }
              return undefined;
            }
          })(),
          (async () => {
            try {
              const control = await background(async () => child.getDirectoryHandle('.tau'));
              const identity = await background(async () => control.getFileHandle('project.json'));
              const [, row] = await fileRow(name, `${name}/.tau/project.json`, identity);
              return row;
            } catch (error) {
              if (!isNotFoundError(error)) {
                throw error;
              }
              return undefined;
            }
          })(),
        ]);
        const presentRows = declarationRows.filter((row) => row !== undefined);
        return [name, presentRows.length === 0 ? undefined : presentRows.join('\n')];
      });
      for (const [name, child] of entries) {
        if (child.kind === 'file') {
          rows.push(topLevelRows.get(name)!);
          continue;
        }
        rows.push([name, 'dir', 0, 0].join('\0'));
        const manifestRow = topLevelRows.get(name);
        if (manifestRow !== undefined) {
          rows.push(manifestRow);
        }
      }
    } catch (error) {
      if (isNotFoundError(error)) {
        return missingExternalSnapshot;
      }
      throw error;
    }
    this._noteUnsettled(state, unsettled);
    return rows.join('\n');
  }

  private async _reconcileUnknownExternalFacts(
    state: ObservedExternalRoot,
    facts: readonly PathChangeFact[],
  ): Promise<void> {
    const providerBasePaths = new Set<string>();
    for (const fact of facts) {
      const mappings = this._logicalMappingsForPhysicalPath(state, this._physicalPath(fact.path));
      for (const { resolution } of mappings) {
        const providerBasePath = resolution.entry?.providerBasePath;
        if (providerBasePath) {
          providerBasePaths.add(providerBasePath);
        }
      }
    }
    if (providerBasePaths.size !== 1) {
      const next = await this._createExternalSnapshot(state, undefined, 'interactive');
      await this._applyExternalSnapshot(state, '*', next);
      return;
    }
    const providerBasePath = [...providerBasePaths][0]!;
    const next = await this._createExternalSnapshot(state, providerBasePath, 'interactive');
    await this._applyExternalSnapshot(state, providerBasePath, next);
  }

  private async _applyExternalSnapshot(state: ObservedExternalRoot, scope: string, next: string): Promise<void> {
    if (this._observedExternalRoots.get(state.storageRootKey) !== state) {
      return;
    }
    const previous = state.pollSnapshots.get(scope);
    if (previous === undefined) {
      if (scope === '*') {
        /* The baseline: an index read before it could have missed a change no diff will report. */
        this._discovery?.cold(state.storageRootKey, 'reset');
      }
      if (state.nativeActive) {
        await state.provider.refresh?.();
        if (this._observedExternalRoots.get(state.storageRootKey) !== state) {
          return;
        }
        this._invalidateExternalDerivatives();
        this._emitExternalRootSummaries(state, scope === '*' ? undefined : scope);
        this._emitGlobalDiscoveryChange(state);
      }
      state.pollSnapshots.set(scope, next);
      return;
    }
    if (previous === next) {
      return;
    }
    const physicalPaths = this._diffExternalSnapshot(previous, next);
    if (physicalPaths === undefined) {
      if (scope === '*') {
        this._discovery?.cold(state.storageRootKey, 'reset');
      } else {
        this._discovery?.note(state.storageRootKey, [scope]);
      }
    } else {
      this._discovery?.note(state.storageRootKey, physicalPaths);
    }
    await state.provider.refresh?.(physicalPaths);
    if (this._observedExternalRoots.get(state.storageRootKey) !== state) {
      return;
    }
    this._invalidateExternalDerivatives(physicalPaths === undefined ? undefined : { state, physicalPaths });
    this._emitExternalRootSummaries(state, scope === '*' ? undefined : scope);
    this._emitGlobalDiscoveryChange(state, physicalPaths);
    state.pollSnapshots.set(scope, next);
  }
}
