/**
 * Project directories: discovery, adoption, journal commit and permanent delete.
 *
 * Extracted from `WorkspaceFileService` unchanged (charter D5/D14, W7). These
 * four operations are the project-directory *lifecycle*, not content: they scan
 * configured storage roots for each project directory's `tau.json`, parse and serialize the
 * manifest, resolve generated identity through shared actors, and write a journal snapshot or remove a verified directory —
 * always through a named authority operation holding the logical-project and
 * canonical-physical locks (authority Rules 5, 8 and 12).
 *
 * It is the one module in this library that names `ProjectManifest`: the router
 * above it routes paths and the mechanism below it moves bytes, so neither
 * parses the product's manifest (review Finding 6, boundary rule
 * `project-manifest`).
 *
 * Unmasked on purpose. Project-directory lifecycle is one of the three trusted
 * compositions authority Rule 16 admits to the unmasked authority — it must
 * read and remove a `tau.json` and everything beside it, including the control
 * plane a composed view refuses.
 *
 * @module
 */

import { z } from 'zod';
import { createAsyncLogic, toPromise } from 'xstate';
import {
  convertLegacyProjectManifestBytes,
  createProjectIdentityActor,
  createProjectIdentityResolver,
  createProjectManifestConversionActor,
  parseProjectIdentityBytes,
  projectIdentityPath,
  serializeProjectIdentity,
} from '@taucad/project-core/identity';
import type {
  InitializeProjectIdentityInput,
  ProjectIdentityRecord,
  ProjectIdentityResult,
  ProjectIdentityResolver,
  ProjectManifestConversionInput,
} from '@taucad/project-core/identity';
import { migratedWorkingCopyId, workingCopyKeysSchema } from '@taucad/project-core/project-id';
import {
  parseProjectManifestBytes,
  projectIdSchema,
  projectManifestSchemaUrl,
  projectToManifest,
  readProjectManifestBytes,
  serializeProjectManifest,
} from '@taucad/types';
import { idPrefix } from '@taucad/types/constants';
import { generatePrefixedId } from '@taucad/utils/id';
import type {
  CheckedFileWriteResult,
  FileWritePrecondition,
  FileSystemBackend,
  ProjectId,
  ProjectManifest,
  ProjectManifestParseIssue,
  WorkingCopyId,
} from '@taucad/types';
import { assertRootedPath, isSafeRelativePath, joinRelativePath } from '@taucad/utils/path';
import type { FileSystemProvider, WorkspaceMutationContext } from '#types.js';
import type { BatchEntry } from '#changeset.js';
import type {
  CommitPendingProjectDirectoryInput,
  CommitPendingProjectDirectoryResult,
  PermanentDeleteProjectDirectoryInput,
  PermanentDeleteProjectDirectoryResult,
  ProjectLocator,
  ProjectRootConfiguration,
  RootState,
  StorageRootConfig,
  WorkspaceScope,
} from '#mount-table.js';
import type { ProviderRegistry } from '#provider-registry.js';
import type { ResourceQueue } from '#resource-queue.js';
import type { ChangeNotification, CrossTabCoordinator, PhysicalAuthority } from '#cross-tab-coordinator.js';
import type { MutationPipeline } from '#mutation-pipeline.js';
import { isProjectDirectoryPath } from '#mutation-pipeline.js';
import type { ProjectIndexes } from '#project-index/project-indexes.js';
import { readDirectoryEntries } from '#backend/directory-entries.js';
import {
  isDurableScope,
  isInsideRealPath,
  isSameRootFolder,
  projectLocatorFor,
  resolveRootFolder,
  rootFolderOf,
} from '#backend/scope.js';
import type { RootFolder } from '#backend/scope.js';
import { remoteUrlsOf } from '#git-config-remotes.js';
import { isNotFoundError } from '#workspace-errors.js';
import { projectRoute } from '#project-routes.js';
import {
  importStagingDirectory,
  importStagingFolder,
  isTauControlPath,
  ownsImportTarget,
  placeStagedControl,
  readStagedImport,
  releaseStagedImport,
} from '#importer/staging.js';
import type { ImportStagingPort, StagedImport } from '#importer/staging.js';
import { importFactsPath } from '#importer/facts.js';
import type { ImportFactsRecord, RecordedImportEntry, StagedImportEntry } from '#importer/facts.js';
import { isReservedImportPath } from '#importer/path-policy.js';
import { directoryConcurrency, mapConcurrent } from '#concurrency.js';
import { workerTimings } from '#worker-timings.js';
import type { IndexVersion, ProjectDirectoryIndex } from '#project-directory-index.js';
import { foldPathSpelling } from '#path-fold.js';
import { withWriteScope } from '#write-seam.js';
import { entryIdsKey } from '#entry-ids.js';
import type { RowIds } from '#backend/trust-table.js';

/** Declaration or generated-identity failure affecting one discovery entry. @public */
export type ProjectDiscoveryIssue =
  | ProjectManifestParseIssue
  | { readonly code: 'identity-invalid'; readonly message: string }
  | { readonly code: 'identity-unavailable'; readonly message: string }
  | { readonly code: 'identity-conflict'; readonly expectedProjectId: ProjectId; readonly actualProjectId: ProjectId };

/** What one immediate child directory of a discovery root holds, as far as project identity goes. @public */
export type ProjectDirectoryReading =
  | { readonly kind: 'not-a-project' }
  | {
      readonly kind: 'identified';
      /* Branded where the identity record is read (`parseProjectIdentityBytes`), so every entry built from it is too. */
      readonly projectId: ProjectId;
      readonly manifest: ProjectManifest;
      readonly issue?: ProjectManifestParseIssue;
    }
  | { readonly kind: 'adoptable'; readonly manifest: ProjectManifest; readonly issue: ProjectManifestParseIssue }
  | { readonly kind: 'invalid'; readonly issue: ProjectDiscoveryIssue };

/** A provider whose host copies a person's chosen source into it (the desktop node client, W7.4). */
/**
 * When a discovered project's `tau.json` last changed, or nothing when its provider cannot say: a failed stat or a
 * synthesised zero leaves the time out rather than inventing one.
 *
 * @param provider - The provider of the copy's root, as the scan resolved it.
 * @param locator - The copy.
 * @returns The manifest's modification time in milliseconds, when known.
 */
const manifestModifiedAt = async (
  provider: FileSystemProvider | undefined,
  locator: ProjectLocator,
): Promise<number | undefined> => {
  try {
    const stat = await provider?.stat(`${locator.relativeDirectory}/tau.json`);
    return stat !== undefined && stat.mtimeMs > 0 ? stat.mtimeMs : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Whether every path a batch names is under an import's staging (`.tau/staging/`), which the import's lease guards,
 * not a lock set: such a batch is labelled unscoped at the write seam. A batch that also names a path in a project
 * directory (an in-place import's entries, its owner marker) runs under that directory's lock, so it is scoped.
 */
const onlyImportStaging = (entries: readonly BatchEntry[]): boolean =>
  entries.every((entry) =>
    (entry.op === 'move' ? [entry.from, entry.to] : [entry.path]).every(
      (path) => path === importStagingFolder || path.startsWith(`${importStagingFolder}/`),
    ),
  );

/** One exact physical directory: its storage root and its canonical path inside it. */
type PhysicalDirectory = Readonly<{ storageRootKey: string; providerBasePath: string }>;

type HostImportCopier = Readonly<{ copyFromImportGrant: NonNullable<ImportStagingPort['copyHost']> }>;

/** What the sweep answers for a directory it could not read. */
const unknownIdentity = '\0unknown';

/**
 * Directories one walk reads at once, two files each. A full read, the audit, a sweep and a pass's re-reads of
 * unretained directories read through a lane's view (FW4), which admits their provider calls a few at a time, so over
 * those this bounds only the calls queued.
 */
const manifestProbeConcurrency = 64;

/**
 * Directories with evidence a warm pass re-reads at once, interactively (FW4 review m8): the listing waits on them, so
 * they are not ranked behind background work, but 16 directories (32 reads) is the most they keep unranked in flight,
 * where the walks above kept 128 before the lanes. A pass after one mutation reads a handful; a burst of evidence on
 * hundreds of directories reads them 16 at a time.
 */
const evidenceReadConcurrency = 16;

/**
 * The lane a `verifyAbsent` sweep reads in (FW4): `sweep`, its own bounded window, for a person waiting on it; or
 * `background`, promoted while it holds the id's lock, for the orphan sweep nobody waits on.
 *
 * @public
 */
export type VerifyAbsentLane = 'sweep' | 'background';

/** Resolved identity kept separate from the authored declaration. @public */
export type ResolvedProjectManifest = {
  readonly projectId: ProjectId;
  readonly manifest: ProjectManifest;
};

/** Read-only verification of an already installed project binding. @public */
export type ProjectRouteVerification =
  | {
      readonly status: 'verified';
      readonly project: ResolvedProjectManifest;
      /**
       * The root of the directory the bytes were read from: the one the route bound when it was read. An authority
       * older than this field leaves it and `providerBasePath` out, so a caller that needs a particular copy proven
       * treats their absence as no proof.
       */
      readonly storageRootKey?: string;
      /** That directory under its root, as a discovery locator's `relativeDirectory` names it. */
      readonly providerBasePath?: string;
    }
  | { readonly status: 'discovery-required' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'superseded' };

/**
 * Validated or quarantined result from project discovery.
 *
 * An identified entry's optional `issue` marks a degraded manifest: the
 * identity routes, `manifest` is the normalized strict view, and the bytes
 * on disk still need an explicit Repair.
 *
 * No status depends on another directory (project identity blueprint I1): two directories that carry one id are two
 * `valid` entries, each at its own locator. Which of them a route binds is the library's question.
 *
 * @public
 */
export type ProjectDiscoveryEntry =
  | {
      readonly status: 'valid';
      readonly projectId: ProjectId;
      readonly manifest: ProjectManifest;
      readonly locator: ProjectLocator;
      readonly issue?: ProjectManifestParseIssue;
      /** When this copy's `tau.json` last changed; read only while another directory carries the same id. */
      readonly modifiedAt?: number;
    }
  | {
      /**
       * The project is discoverable here, but its persisted route still points
       * at a storage root this pass could not observe, so re-pointing would be
       * unsafe. Synthesized by the UI reconciliation layer — the worker scan
       * never emits it.
       */
      readonly status: 'route-blocked';
      readonly projectId: ProjectId;
      readonly manifest: ProjectManifest;
      readonly locator: ProjectLocator;
      readonly issue?: ProjectManifestParseIssue;
    }
  | {
      readonly status: 'adoption-required';
      readonly manifest: ProjectManifest;
      readonly locator: ProjectLocator;
      readonly issue: ProjectManifestParseIssue;
    }
  | {
      readonly status: 'invalid';
      readonly locator: ProjectLocator;
      readonly issue: ProjectDiscoveryIssue;
    };

/** Completeness of one configured physical-root scan. @public */
export type ProjectRootDiscoveryStatus =
  | {
      readonly status: 'complete';
      readonly root: StorageRootConfig;
    }
  | {
      readonly status: 'inaccessible';
      readonly root: StorageRootConfig;
      readonly reason: string;
      /**
       * Set when this root is one folder with another configured root that the pass read (project identity OQ10): the
       * key of that root, under which this one's directories are listed, and `reason` is `alias`. Its directories are
       * observed through that root, so a caller that asks whether every directory was observed may count this root as
       * observed when that root is `complete`. It is still not `complete` itself: nothing it holds is judged gone from
       * it.
       */
      readonly aliasOf?: string;
    };

/** Complete project-discovery result. Entries never imply an unreported root was empty. @public */
export type ProjectDiscoveryResult = {
  readonly entries: readonly ProjectDiscoveryEntry[];
  readonly roots: readonly ProjectRootDiscoveryStatus[];
};

/** One configured discovery root, resolved to the scope and root key its scan uses. @public */
export type ResolvedDiscoveryRoot = {
  root: ProjectRootConfiguration['roots'][number];
  scope: WorkspaceScope;
  storageRootKey: string;
};

const directoryHandleSchema = z.custom<FileSystemDirectoryHandle>(
  (value) => value !== null && typeof value === 'object' && !Array.isArray(value),
);
const pendingProjectScopeSchema = z
  .discriminatedUnion('backend', [
    z.object({ backend: z.literal('webaccess'), directoryHandle: directoryHandleSchema, workspaceId: z.string() }),
    z.object({ backend: z.literal('indexeddb') }),
    z.object({ backend: z.literal('opfs') }),
    z.object({ backend: z.literal('node'), path: z.string() }),
    z.object({ backend: z.literal('memory'), storageRootKey: z.string() }),
  ])
  .superRefine((scope, context) => {
    if (!isDurableScope(scope)) {
      context.addIssue({ code: 'custom', message: 'Pending project commits require durable storage.' });
    }
  })
  .transform((scope): StorageRootConfig => scope as unknown as StorageRootConfig);
const pendingProjectFileDescriptorSchema = z.object({
  content: z.instanceof(Uint8Array),
  mode: z.enum(['100644', '100755']).optional(),
});

/** Complete runtime boundary for direct and bridged pending-project commits. @public */
export const pendingProjectCommitInputSchema: z.ZodType<CommitPendingProjectDirectoryInput> = z
  .object({
    projectId: projectIdSchema,
    providerBasePath: z.string(),
    scope: pendingProjectScopeSchema,
    files: z.record(z.string(), pendingProjectFileDescriptorSchema),
    manifest: z.instanceof(Uint8Array),
    /* Read as a string: which kind of key it is depends on the project id beside it (I15). */
    // oxlint-disable-next-line tau-lint/branded-id-field -- the transform below parses the key into its kind.
    routeId: z.string().optional(),
    staging: z.object({ operationId: z.string().regex(/^[\w-]{1,128}$/u) }).optional(),
  })
  .superRefine((input, context) => {
    try {
      if (
        assertRootedPath(input.providerBasePath) !== input.providerBasePath ||
        !isProjectDirectoryPath(input.providerBasePath)
      ) {
        context.addIssue({
          code: 'custom',
          path: ['providerBasePath'],
          message: 'Pending project target must be a canonical project directory',
        });
      }
    } catch {
      context.addIssue({
        code: 'custom',
        path: ['providerBasePath'],
        message: 'Pending project target must be a canonical project directory',
      });
    }

    const treePaths = new Set(['tau.json', projectIdentityPath]);
    for (const relativePath of Object.keys(input.files)) {
      if (!isSafeRelativePath(relativePath)) {
        context.addIssue({
          code: 'custom',
          path: ['files', relativePath],
          message: 'Pending project file path is unsafe',
        });
        continue;
      }
      try {
        assertRootedPath(relativePath);
      } catch {
        context.addIssue({
          code: 'custom',
          path: ['files', relativePath],
          message: 'Pending project file path must be canonical',
        });
        continue;
      }
      /* Every spelling a filesystem resolves onto the manifest or the identity (case, trailing dots, streams). */
      if (isReservedImportPath(relativePath)) {
        context.addIssue({
          code: 'custom',
          path: ['files', relativePath],
          message: 'Pending project files cannot contain a manifest or generated identity',
        });
      }
      treePaths.add(relativePath);
    }
    for (const treePath of treePaths) {
      let parent = treePath.slice(0, treePath.lastIndexOf('/'));
      while (parent.length > 0) {
        if (treePaths.has(parent)) {
          context.addIssue({
            code: 'custom',
            path: ['files', treePath],
            message: 'Pending project file path collides with an ancestor',
          });
          break;
        }
        parent = parent.slice(0, parent.lastIndexOf('/'));
      }
    }
  })
  .transform(({ routeId, ...input }, context) => {
    if (routeId === undefined) {
      return input;
    }
    /* The route and the project are one pair (I15): a minted key, or the project id's own migrated key. */
    const keys = workingCopyKeysSchema.safeParse({ workingCopyId: routeId, projectId: input.projectId });
    if (!keys.success) {
      context.addIssue({
        code: 'custom',
        path: ['routeId'],
        message: 'Pending project route does not name the project',
      });
      return z.NEVER;
    }
    return { ...input, routeId: keys.data.workingCopyId };
  });

/** The last segment of a root-relative directory, clamped to the manifest's name bound. */
const basenameOf = (directory: string): string => (directory.split('/').at(-1) ?? directory).slice(0, 200);

/** A reading, and whether the bytes read determined it: false for an I/O failure other than a not-found (A2 g). */
type DirectoryRead = Readonly<{ reading: ProjectDirectoryReading; determined: boolean }>;

/**
 * Whether no configured root of a discovery carries an id (index-contract review A1). `unknown` when a root was not
 * available or a read failed with anything but not-found: that proves nothing.
 *
 * @public
 */
export type ProjectAbsence =
  | { readonly status: 'absent' }
  | { readonly status: 'present'; readonly locators: readonly ProjectLocator[] }
  | { readonly status: 'unknown'; readonly reason: string };

/**
 * What a probe read at one known location of an id (fast-path FW3): `held` when its manifest reads and its identity
 * names the id (or, with no identity record, a legacy manifest declares it); `vacant` when the bytes say otherwise (gone,
 * no manifest, another id); `unknown` when its root is not available or a read failed with anything but not-found.
 * Only `held` proves a copy; `unknown` proves nothing either way.
 *
 * @public
 */
export type ProjectProbeLocation = Readonly<{ locator: ProjectLocator; status: 'held' | 'vacant' | 'unknown' }>;

/**
 * A probe (fast-path FW3): locations of `projectId`, the caller's `locators` and with `known` the discovery index's,
 * each read under the id's lock, `except` left out; and, with `root`, a fresh listing of that root's child names.
 *
 * @public
 */
export type ProjectDirectoryProbeRequest = Readonly<{
  projectId?: ProjectId;
  locators?: readonly ProjectLocator[];
  /** Also probe every directory the discovery index last read carrying the id (`locationsOf`). */
  known?: boolean;
  except?: Readonly<{ storageRootKey: string; relativeDirectory: string }>;
  /** Locations under a pending delete, which prove nothing and are left out (FW3 review M2). */
  exclude?: ReadonlyArray<Readonly<{ storageRootKey: string; relativeDirectory: string }>>;
  /** A configured root, by key, whose child names to list afresh: what allocating a new project's directory reads. */
  root?: string;
}>;

/**
 * What a probe read (fast-path FW3). `names` is set only when a root was asked for and could be listed.
 *
 * @public
 */
export type ProjectDirectoryProbe = Readonly<{
  locations: readonly ProjectProbeLocation[];
  names?: readonly string[];
}>;

/**
 * What a probe read, inside the authority: `vacant-declared` is `vacant` with a manifest present (a declaration that
 * does not parse, or an identity that does not name the id), told apart from a husk so only it is named to the person
 * (review round 3). It leaves the authority as `vacant`.
 */
type ProbedLocation = Readonly<{ locator: ProjectLocator; status: ProjectProbeLocation['status'] | 'vacant-declared' }>;

/** A location the authority probes: the root it is in and the directory under it. */
type ProbeTarget = Readonly<{ storageRootKey: string; relativeDirectory: string; locator?: ProjectLocator }>;

/** What a discovery root's live channels say about how its index is kept current (A3). @public */
export type DiscoveryRootChannels = Readonly<{
  /** The root has a snapshot source a poll can walk. */
  snapshot: boolean;
  /** A native observer is delivering. */
  native: boolean;
  /** The interval between the last two discovery-wide polls, when known. */
  pollPeriodMilliseconds?: number;
}>;

/** How long the audit takes to re-read every warm directory once (A4). @public */
export const discoveryAuditIntervalMilliseconds = 10 * 60_000;

/** A shared root served from the index is complete only inside its freshness window (A3). */
const freshnessWindow = (channels: DiscoveryRootChannels | undefined): number => {
  if (channels?.snapshot === true && channels.native) {
    return 5 * 60_000;
  }
  if (channels?.snapshot === true) {
    /* The page walks a whole unobserved folder every fifth poll: every 10 s focused, every 50 s blurred. The period is
     * the time between two such walks, clamped to that cadence, so a longer gap (a hidden tab) never stretches the
     * window (review m3) and a shorter one never shrinks it below what the page's walks keep (review N4). */
    const pollPeriod = Math.min(Math.max(channels.pollPeriodMilliseconds ?? 10_000, 10_000), 50_000);
    return Math.max(3 * pollPeriod, 30_000);
  }
  return discoveryAuditIntervalMilliseconds;
};

type DirectoryAuthority = {
  readonly provider: FileSystemProvider;
  readonly directory: string;
  readonly scope: WorkspaceScope;
  readonly storageRootKey: string;
  readonly alreadyLocked?: boolean;
};

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * A notice fact that names one physical path of a root for a sibling's discovery index (A2 b): its logical path is
 * the root's, so no tab routes it, and its physical authority is the path itself.
 *
 * @param storageRootKey - The root.
 * @param providerPath - The directory, or a file under it.
 * @returns The fact.
 */
const namedDirectoryFact = (storageRootKey: string, providerPath: string): ChangeNotification => ({
  type: 'directory-change',
  path: '/',
  authority: { storageRootKey, providerBasePath: assertRootedPath(providerPath) },
});

/**
 * The discovery entry a directory's reading lists, or none for a directory that is not a project.
 *
 * @param reading - What the directory holds.
 * @param locator - Where it is.
 * @returns The entry.
 */
const discoveryEntryOf = (
  reading: ProjectDirectoryReading,
  locator: ProjectLocator,
): ProjectDiscoveryEntry | undefined => {
  switch (reading.kind) {
    case 'not-a-project': {
      return undefined;
    }
    case 'identified': {
      return reading.issue === undefined
        ? { status: 'valid', projectId: reading.projectId, manifest: reading.manifest, locator }
        : { status: 'valid', projectId: reading.projectId, manifest: reading.manifest, locator, issue: reading.issue };
    }
    case 'adoptable': {
      return { status: 'adoption-required', manifest: reading.manifest, locator, issue: reading.issue };
    }
    case 'invalid': {
      return { status: 'invalid', locator, issue: reading.issue };
    }
  }
};

/**
 * The logical locks of an operation on one copy's route: `project:<projectId>`, which every Tau writer of the id holds,
 * and `project:<routeId>`, which every write through the copy's route holds (the mutation pipeline derives it from the
 * route). While every route id is its project id's migrated key the two are one lock.
 *
 * The project lock is what makes these operations safe: two copy deletes of one id under different routes each prove
 * the other under it, so they run in turn (`project-directories.test.ts`, "serializes copy deletes"). The route lock
 * adds no exclusion today: every caller also holds the directory's physical lock, which a write through the route
 * claims shared on its parents (the mutation pipeline's rooted hierarchy), so a write and these operations already
 * exclude each other there. It is kept so a route's operations stay serialized on its own name when W7 lets an
 * operation reach a copy without its directory's lock.
 *
 * @returns One or two lock names, without repeats.
 */
const projectLocks = (keys: Readonly<{ routeId: WorkingCopyId; projectId: ProjectId }>): string[] => [
  ...new Set([`project:${keys.projectId}`, `project:${keys.routeId}`]),
];

/**
 * The project-directory lifecycle over the authority's own collaborators.
 *
 * @public
 */
export class ProjectDirectories {
  private readonly _registry: ProviderRegistry;
  private readonly _observedIdentityResolver: ProjectIdentityResolver;
  private readonly _lifetime = new AbortController();
  private readonly _resourceQueue: ResourceQueue;
  private readonly _crossTabCoordinator: CrossTabCoordinator;
  private readonly _pipeline: MutationPipeline;
  private readonly _projectIndexes: ProjectIndexes;
  /** The configured discovery roots, owned by the authority's mount lifecycle. */
  private readonly _discoveryRoots: () => readonly ResolvedDiscoveryRoot[];
  /** A root's published state; a root that is not `available` is never scanned (blueprint D1). */
  private readonly _rootState: (storageRootKey: string) => RootState | 'pending' | undefined;
  /**
   * Retire one logical project route the authority installed, as a delete must. With `boundTo`, only while the route
   * is mounted on that exact directory: another copy of the id keeps the route it holds.
   */
  private readonly _revokeProjectRoute: (path: string, notifyPeers: boolean, boundTo?: PhysicalDirectory) => void;
  /** The discovery index: a listing cache that nominates and never decides (FW2). */
  private readonly _index: ProjectDirectoryIndex<ProjectDirectoryReading>;
  /** A root's live channels, from the external-change ingest. */
  private readonly _rootChannels: (storageRootKey: string) => DiscoveryRootChannels | undefined;
  /** One snapshot poll of a root that can be polled; resolves whether it ran. */
  private readonly _validateRoot: (storageRootKey: string) => Promise<boolean>;
  /** Resolves once a root's observer and poll baseline are in place, before its first read (A2 e, A3). */
  private readonly _channelsArmed: (storageRootKey: string) => Promise<void>;
  /** Tell the page what an audit found: the root's listing changed with no other evidence (A4). */
  private readonly _onAuditChange: (storageRootKey: string) => void;
  /** When each root's audit cycle began. */
  private readonly _auditCycles = new Map<string, number>();
  /** When each root's audit last completed a whole cycle. */
  private readonly _auditCompleted = new Map<string, number>();
  /** The project id a remote URL names when it is this deployment's repository URL (OQ11); none restores nothing. */
  private readonly _repositoryProjectId: ((remoteUrl: string) => string | undefined) | undefined;
  /** The roots that hold a registered route, preferred when two roots are one folder (OQ10, review M2 c). */
  private readonly _routedRoots: () => ReadonlySet<string>;
  private readonly _routesAt: ((storageRootKey: string, directory: string) => readonly string[]) | undefined;
  /** The roots the last pass found to be one folder with a root it read, each to that root's key (OQ10). */
  private _aliasRoots: ReadonlyMap<string, string> = new Map();

  /**
   * Create the project-directory lifecycle over the authority's collaborators.
   *
   * @param options - Provider registry, queues, pipeline, index and the two authority-owned accessors the lifecycle reads and revokes through.
   */
  public constructor(options: {
    registry: ProviderRegistry;
    resourceQueue: ResourceQueue;
    crossTabCoordinator: CrossTabCoordinator;
    pipeline: MutationPipeline;
    projectIndexes: ProjectIndexes;
    discoveryRoots: () => readonly ResolvedDiscoveryRoot[];
    /** A root's admission state; `pending` while a non-Home root is still being admitted. */
    rootState?: (storageRootKey: string) => RootState | 'pending' | undefined;
    revokeProjectRoute: (path: string, notifyPeers: boolean, boundTo?: PhysicalDirectory) => void;
    index: ProjectDirectoryIndex<ProjectDirectoryReading>;
    rootChannels?: (storageRootKey: string) => DiscoveryRootChannels | undefined;
    validateRoot?: (storageRootKey: string) => Promise<boolean>;
    channelsArmed?: (storageRootKey: string) => Promise<void>;
    onAuditChange?: (storageRootKey: string) => void;
    /** The project id a git remote URL names when it is this deployment's own repository URL (project identity OQ11). */
    repositoryProjectId?: (remoteUrl: string) => string | undefined;
    /** The storage roots a registered project route names: of two roots that are one folder, the one read (OQ10). */
    routedRoots?: () => ReadonlySet<string>;
    /** The project routes staged on one physical directory (W7): what an identity write there names. */
    routesAt?: (storageRootKey: string, directory: string) => readonly string[];
  }) {
    this._observedIdentityResolver = createProjectIdentityResolver({
      capacity: 0,
      actors: {
        readIdentity: createAsyncLogic<ProjectIdentityRecord | undefined, { locationKey: string }>({
          run: async () => {
            throw new Error('Observed identity resolution requires an already-read record.');
          },
        }),
        mintIdentity: createAsyncLogic<string, { locationKey: string }>({
          run: async () => {
            throw new Error('Observed identity resolution never generates identity.');
          },
        }),
        initializeIdentity: createAsyncLogic<ProjectIdentityRecord, InitializeProjectIdentityInput>({
          run: async () => {
            throw new Error('Observed identity resolution never initializes storage.');
          },
        }),
      },
    });
    this._observedIdentityResolver.actor.start();
    this._registry = options.registry;
    this._resourceQueue = options.resourceQueue;
    this._crossTabCoordinator = options.crossTabCoordinator;
    this._pipeline = options.pipeline;
    this._projectIndexes = options.projectIndexes;
    this._discoveryRoots = options.discoveryRoots;
    this._rootState = options.rootState ?? (() => undefined);
    this._revokeProjectRoute = options.revokeProjectRoute;
    this._index = options.index;
    this._rootChannels = options.rootChannels ?? (() => undefined);
    this._validateRoot = options.validateRoot ?? (async () => false);
    this._channelsArmed = options.channelsArmed ?? (async () => undefined);
    this._onAuditChange = options.onAuditChange ?? (() => undefined);
    this._repositoryProjectId = options.repositoryProjectId;
    this._routedRoots = options.routedRoots ?? (() => new Set());
    this._routesAt = options.routesAt;
  }

  /** Stop the bounded owner when its filesystem authority is disposed. */
  public dispose(): void {
    this._lifetime.abort();
    this._observedIdentityResolver.actor.stop();
  }

  /**
   * Discover physical project manifests. A project is any immediate child
   * directory of a configured root carrying `tau.json`; dot-prefixed children
   * hold app state and are never scanned.
   *
   * One directory is never listed twice (project identity OQ10, I10). Since only immediate children are read, it can be
   * reached twice only through two roots that are one folder, or, on a disk host, through a link to a directory another
   * name reaches. So each available root is compared once with the roots before it (`isSameEntry` for a picked web
   * folder, the real path on disk), and of roots that are one folder only one is scanned: the first in the list that
   * holds a registered route, else the first in the list (review M2 c). The list is in workspace-id order, which says
   * nothing about the folder, so a route is what keeps one root read from pass to pass and its rows where they are.
   * While that root is away the other is the only one available and is read as any root is; when it comes back, the
   * other is an alias again and its directories are unavailable, never gone. The others are reported `inaccessible`
   * with the reason `alias` and `aliasOf` naming the root read, never as empty. Then copies of one id, and directories
   * that carry no id, on a disk host are compared by real path, and a directory reached by a second name is listed
   * once, under its own name. Both cost roots and copies, never a read per project.
   *
   * @returns Manifests and per-root completeness from the configured physical roots.
   */
  public async listProjectManifests(): Promise<ProjectDiscoveryResult> {
    const discovered: ProjectDiscoveryEntry[] = [];
    const roots: ProjectRootDiscoveryStatus[] = [];
    /** The provider of each root this pass completed, for the copies told apart by time. */
    const providers = new Map<string, FileSystemProvider>();
    /** Each disk root's real path, for the copies compared by real path. */
    const realRoots = new Map<string, string>();
    /** Each root's provider, or why it is not read, before any is read: which of two roots is read needs both. */
    const opened = new Map<string, Readonly<{ provider: FileSystemProvider }> | Readonly<{ reason: string }>>();
    const folders: Array<Readonly<{ storageRootKey: string; folder: RootFolder }>> = [];
    /* oxlint-disable eslint/no-await-in-loop -- Root passes are deliberately serialized to bound filesystem-handle and IndexedDB pressure. */
    for (const { scope, storageRootKey } of this._discoveryRoots()) {
      /* A root that is lost, hung or still being admitted is reported by its state without resolving its provider, so
       * it cannot hold Home's project list. */
      const state = this._rootState(storageRootKey);
      if (state !== undefined && state !== 'available') {
        opened.set(storageRootKey, { reason: state });
        continue;
      }
      /* Home's scan still waits for every root's folder (review round 2, nit, left as it is): on desktop Home is a disk
       * root served by the same host as the others, and it may itself be the alias of a later root that holds routes, so
       * which roots are read is known only once all are compared. A real path that stalls stalls that host's reads as
       * any of its calls would. */
      try {
        const provider = await this._registry.getProvider(scope);
        opened.set(storageRootKey, { provider });
        const folder = await rootFolderOf(scope, provider);
        folders.push({ storageRootKey, folder });
        if (folder !== undefined && 'realPath' in folder) {
          realRoots.set(storageRootKey, folder.realPath);
        }
      } catch (error) {
        opened.set(storageRootKey, { reason: errorMessage(error) });
      }
    }
    const aliases = await this._aliasesOf(folders);
    this._aliasRoots = aliases;
    for (const resolvedRoot of this._discoveryRoots()) {
      const { root, storageRootKey } = resolvedRoot;
      /* Home is the first root and is read first. */
      const open = opened.get(storageRootKey);
      if (open === undefined || 'reason' in open) {
        roots.push({ status: 'inaccessible', root, reason: open?.reason ?? 'The root is not configured.' });
        continue;
      }
      const { provider } = open;
      const aliasOf = aliases.get(storageRootKey);
      if (aliasOf !== undefined) {
        roots.push({ status: 'inaccessible', root, reason: 'alias', aliasOf });
        continue;
      }
      const readings = await this._passRoot(resolvedRoot, provider);
      if (readings.status === 'inaccessible') {
        roots.push({ status: 'inaccessible', root, reason: readings.reason });
        continue;
      }
      for (const [directory, reading] of readings.readings) {
        const entry = discoveryEntryOf(reading, projectLocatorFor(root, storageRootKey, assertRootedPath(directory)));
        if (entry !== undefined) {
          discovered.push(entry);
        }
      }
      providers.set(storageRootKey, provider);
      roots.push({ status: 'complete', root });
    }
    /* oxlint-enable eslint/no-await-in-loop -- End bounded serial root scan. */
    const linked = await this._linkedCopies(discovered, providers, realRoots);
    if (linked.size > 0) {
      discovered.splice(0, discovered.length, ...discovered.filter((entry) => !linked.has(entry)));
    }

    const priority: Record<Exclude<FileSystemBackend, 'memory'>, number> = {
      indexeddb: 0,
      opfs: 1,
      webaccess: 2,
      // Disk beats every browser engine: on desktop it is the only real root.
      node: 3,
    };
    discovered.sort((left, right) => {
      const backendOrder = priority[left.locator.backend] - priority[right.locator.backend];
      if (backendOrder !== 0) {
        return backendOrder;
      }
      const rootOrder = left.locator.storageRootKey.localeCompare(right.locator.storageRootKey);
      if (rootOrder !== 0) {
        return rootOrder;
      }
      return left.locator.relativeDirectory.localeCompare(right.locator.relativeDirectory);
    });

    const occurrenceCount = new Map<string, number>();
    for (const entry of discovered) {
      if (entry.status === 'valid') {
        occurrenceCount.set(entry.projectId, (occurrenceCount.get(entry.projectId) ?? 0) + 1);
      }
    }
    /* Only copies that share an id are told apart by time: one stat each, never one per project. The time is a field
     * of each copy's own entry; its status stays `valid` (I1). */
    const entries = await Promise.all(
      discovered.map(async (entry): Promise<ProjectDiscoveryEntry> => {
        if (entry.status !== 'valid' || (occurrenceCount.get(entry.projectId) ?? 0) <= 1) {
          return entry;
        }
        const { storageRootKey, relativeDirectory } = entry.locator;
        const indexed = this._index.entry(storageRootKey, relativeDirectory);
        let modifiedAt = indexed?.modifiedAt;
        if (indexed === undefined || !('modifiedAt' in indexed)) {
          const version = this._index.version(storageRootKey, relativeDirectory);
          modifiedAt = await manifestModifiedAt(providers.get(storageRootKey), entry.locator);
          this._index.installModifiedAt(storageRootKey, relativeDirectory, { version, modifiedAt });
        }
        return modifiedAt === undefined ? entry : { ...entry, modifiedAt };
      }),
    );
    return { entries, roots };
  }

  /**
   * Prove from storage whether any configured root still carries `projectId` (index-contract review A1): the one
   * question that needs every directory, and the one the index is never asked. Under `project:<id>`, which every Tau
   * writer of the id holds; every configured root must be available, each root's names are listed afresh, and each
   * directory's identity record is read through handles resolved for the sweep. A directory with no identity record
   * counts by the id discovery would give it from `tau.json` (a legacy manifest's) or from its repository's own remote
   * (OQ11), writing nothing: a modern declaration with neither would be minted a new id, which is never this one. Any
   * failure but a not-found answers `unknown`. What the sweep reads is evidence: a directory or a name the index has otherwise is read again by the
   * next pass.
   *
   * The sweep's reads run in `lane` (FW4): `sweep`, its own bounded window, for a person waiting on it (a delete, an
   * adopt, an import), and `background` for the orphan sweep nobody waits on. The lane only orders provider calls below
   * the id's lock: every read the answer rests on is still made under it.
   *
   * @param projectId - The id.
   * @param options - `alreadyLocked` when the caller holds `project:<id>`; `except` a directory to leave out (adopt's);
   *   `lane`, `sweep` when omitted.
   * @returns `absent`, `present` with every directory that carries the id, or `unknown`.
   */
  public async verifyAbsent(
    projectId: ProjectId,
    options?: Readonly<{ alreadyLocked?: boolean; except?: PhysicalDirectory; lane?: VerifyAbsentLane }>,
  ): Promise<ProjectAbsence> {
    if (!projectIdSchema.safeParse(projectId).success) {
      throw new TypeError(`Invalid project id: ${JSON.stringify(projectId)}`);
    }
    const sweep = async (): Promise<ProjectAbsence> => {
      workerTimings.count('discovery.identitySweep');
      const locators: ProjectLocator[] = [];
      const roots = this._discoveryRoots();
      /* Every root must be available, or the answer is unknown: checked before any I/O, so a lost folder costs the
       * other roots no read (review M4). */
      for (const { storageRootKey } of roots) {
        const state = this._rootState(storageRootKey);
        if (state !== undefined && state !== 'available') {
          return { status: 'unknown', reason: `root ${state}` };
        }
      }
      /* oxlint-disable eslint/no-await-in-loop -- Roots are swept one after another, as a pass reads them. */
      for (const { root, scope, storageRootKey } of roots) {
        let provider: FileSystemProvider;
        try {
          /* A background sweep holds `project:<id>` across tabs, which an interactive operation may be waiting on, and
           * no lock layer here says cheaply whether one is (Web Locks' `query()` is asynchronous and cross-tab, the
           * resource queue counts no waiters per key). So it is promoted while it holds the lock: its calls wait only
           * for the lane's four slots, never on aging. The bound: the lock is held for one sweep's I/O, a listing per
           * root and one identity read per directory four at a time (about 97 rounds of calls on the 386-directory
           * profile), however busy the interactive lane is (FW4 review m6, re-review C). */
          provider =
            options?.lane === 'background'
              ? this._registry.backgroundOperation(await this._registry.getProvider(scope), { promoted: true })
              : await this._registry.getLaneProvider(scope, 'sweep');
        } catch (error) {
          return { status: 'unknown', reason: errorMessage(error) };
        }
        const names = await this._listNames(provider);
        if (!Array.isArray(names)) {
          return { status: 'unknown', reason: errorMessage(names.error) };
        }
        this._compareNames(storageRootKey, names);
        const swept = names.filter(
          (name) => options?.except?.storageRootKey !== storageRootKey || options.except.providerBasePath !== name,
        );
        try {
          await provider.refresh?.(swept);
        } catch (error) {
          return { status: 'unknown', reason: errorMessage(error) };
        }
        for (let offset = 0; offset < swept.length; offset += manifestProbeConcurrency) {
          const ids = await Promise.all(
            swept.slice(offset, offset + manifestProbeConcurrency).map(async (name) => {
              const id = await this._sweptIdentity(provider, name);
              const entry = this._index.entry(storageRootKey, name);
              const entryId = entry?.reading.kind === 'identified' ? entry.reading.projectId : undefined;
              if (id !== unknownIdentity && entry !== undefined && id !== entryId) {
                this._index.note(storageRootKey, [name]);
              }
              return [name, id] as const;
            }),
          );
          if (ids.some(([, id]) => id === unknownIdentity)) {
            return { status: 'unknown', reason: 'A directory could not be read.' };
          }
          for (const [name, id] of ids) {
            if (id === projectId) {
              locators.push(projectLocatorFor(root, storageRootKey, assertRootedPath(name)));
            }
          }
        }
      }
      /* oxlint-enable eslint/no-await-in-loop -- End serial root sweep. */
      return locators.length === 0 ? { status: 'absent' } : { status: 'present', locators };
    };
    if (options?.alreadyLocked === true) {
      return sweep();
    }
    if (options?.lane === 'background') {
      /* A promoted sweep yields before it takes its lock: one call's wait for the lane, aging behind interactive calls
       * as any background call does, so consecutive orphan sweeps never run back to back past them (re-review C). It is
       * the discovery lane's, on no root, so a root's stall accounting neither delays it nor is reset by it
       * (re-verification F), and a failure of it is an answer like any other (H). */
      try {
        await this._registry.ioScheduler.runBackground('discovery', () => undefined);
      } catch (error) {
        return { status: 'unknown', reason: errorMessage(error) };
      }
    }
    const locks = [`project:${projectId}`];
    return this._crossTabCoordinator.withLocks(locks, async () => this._resourceQueue.queueForMany(locks, sweep));
  }

  /**
   * Read known locations of an id from storage (fast-path FW3, `probe`): the caller's `locators` and the directories
   * the discovery index last read carrying the id (`locationsOf`), `except` left out, each under the id's lock and its
   * own physical lock, as `verifyProjectRoute` reads a route. Nothing is decided from the index: it only nominates, and
   * each location's answer is the bytes read now. What a probe reads is evidence for the index. A location found holding
   * the id that is `except` itself, reached by another name (a link to it, or a root that is one folder with its own),
   * is left out, and one that cannot be told apart from it answers `unknown` (review B1). With `root`, the root's child
   * names are listed afresh as well, for a new project's directory to be allocated against.
   *
   * @param request - The id and its nominations, and the root whose names to list.
   * @returns Each location's answer, and the root's names when they could be listed.
   */
  public async probeProjectDirectories(request: ProjectDirectoryProbeRequest): Promise<ProjectDirectoryProbe> {
    const { projectId } = request;
    if (projectId !== undefined && !projectIdSchema.safeParse(projectId).success) {
      throw new TypeError(`Invalid project id: ${JSON.stringify(projectId)}`);
    }
    const names = request.root === undefined ? undefined : await this._rootNames(request.root);
    const named = names === undefined ? {} : { names };
    if (projectId === undefined) {
      return { locations: [], ...named };
    }
    const targets = this._nominations(projectId, {
      locators: request.locators ?? [],
      except: [...(request.except === undefined ? [] : [request.except]), ...(request.exclude ?? [])],
      known: request.known === true,
    });
    if (targets.length === 0) {
      return { locations: [], ...named };
    }
    const locks = [
      `project:${projectId}`,
      ...targets
        .filter((target) => isProjectDirectoryPath(target.relativeDirectory))
        .map((target) => `${target.storageRootKey}:${target.relativeDirectory}`),
    ];
    const { except } = request;
    const locations = await this._crossTabCoordinator.withLocks(locks, async () =>
      this._resourceQueue.queueForMany(locks, async () => {
        const read = await this._probe(projectId, targets);
        const probed = read.map(
          ({ locator, status }): ProjectProbeLocation => ({
            locator,
            status: status === 'vacant-declared' ? 'vacant' : status,
          }),
        );
        return except === undefined ? probed : this._besidesTarget(probed, except);
      }),
    );
    return { locations, ...named };
  }

  /**
   * Re-read the next warm directories from content with no evidence asking (A4), and the root's names at the start of
   * each root's cycle. A reading that differs from the index's entry is installed, counted under its root's kind and
   * reported, since no evidence moved the page's epoch for it. A root whose cycle completes was compared with storage
   * as a whole from when the cycle began.
   *
   * @param share - The share of each root's directories to re-read, from 0 to 1; a whole cycle when omitted.
   * @returns When every warm root last completed a whole cycle (the oldest of them), or undefined while one has not
   *   completed one yet. The rolling audit reports its own cycles, so the caller runs an overdue whole cycle only when
   *   the rolling one fell behind (review M3).
   */
  public async auditDiscovery(share?: number): Promise<number | undefined> {
    let oldestCycle = Number.POSITIVE_INFINITY;
    /* oxlint-disable eslint/no-await-in-loop -- The audit is background work: one directory batch at a time. */
    for (const { scope, storageRootKey } of this._discoveryRoots()) {
      const view = this._index.view(storageRootKey);
      const state = this._rootState(storageRootKey);
      if (view?.currency !== 'warm' || (state !== undefined && state !== 'available')) {
        continue;
      }
      const completed = await this._auditRoot({ scope, storageRootKey, view }, share);
      /* A root whose audit failed this time is left out: it would hold every other root's cycle back (review N1). */
      if (completed !== undefined) {
        oldestCycle = Math.min(oldestCycle, completed);
      }
    }
    /* oxlint-enable eslint/no-await-in-loop -- End audit. */
    return Number.isFinite(oldestCycle) ? oldestCycle : undefined;
  }

  /**
   * Give an `adoption-required` project directory a Tau identity in place,
   * writing the recovered declaration discovery showed and preserving its generated identity. Service-side because the
   * write must re-establish adoptability under the same physical lock every
   * other project mutation takes — a UI-side read/modify/write could adopt a
   * directory a sibling tab just repaired.
   *
   * @param locator - Discovery locator of the directory to adopt.
   * @param options - `id` restores the identity this exact directory's route was bound to; absent mints a fresh one.
   * @returns The declaration now on disk and its separately resolved identity.
   */
  public async adoptProjectDirectory(
    locator: ProjectLocator,
    options?: { readonly id?: ProjectId },
  ): Promise<ResolvedProjectManifest> {
    const path = assertRootedPath(locator.relativeDirectory);
    if (path !== locator.relativeDirectory || !isProjectDirectoryPath(path)) {
      throw new TypeError(`Adoption target must be a canonical project directory: ${locator.relativeDirectory}`);
    }
    if (options?.id !== undefined && !projectIdSchema.safeParse(options.id).success) {
      throw new TypeError(`Invalid project id: ${JSON.stringify(options.id)}`);
    }
    const root = this._discoveryRoots().find((candidate) => candidate.storageRootKey === locator.storageRootKey);
    if (root === undefined) {
      throw new TypeError(`Adoption target is not a configured discovery root: ${locator.storageRootKey}`);
    }
    const provider = await this._registry.getProvider(root.scope);
    const physicalLock = `${locator.storageRootKey}:${path}`;
    /* A remembered id is restored under its project lock, which every Tau writer of the id holds, so no delete of its
     * last copy can decide meanwhile that none remains (blueprint, mutation protocols step 8). */
    const locks = options?.id === undefined ? [physicalLock] : [`project:${options.id}`, physicalLock];
    return this._crossTabCoordinator.withLocks(locks, async () =>
      this._resourceQueue.queueForMany(locks, async () => {
        const authority = {
          provider,
          directory: path,
          scope: root.scope,
          storageRootKey: locator.storageRootKey,
          alreadyLocked: true,
        };
        const reading = await this._readProjectDirectory(authority);
        if (reading.kind !== 'adoptable') {
          throw new TypeError(`Project directory is not adoptable: ${path}`);
        }
        /* Storage decides (A1): the id is restored only while no other directory carries it; otherwise one is minted. */
        const absence =
          options?.id === undefined
            ? undefined
            : await this.verifyAbsent(options.id, {
                alreadyLocked: true,
                except: { storageRootKey: locator.storageRootKey, providerBasePath: path },
                lane: 'sweep',
              });
        const restored = absence?.status === 'absent' ? options?.id : undefined;
        const identity = await this._resolveIdentity({
          ...authority,
          preferredProjectId: restored,
          alreadyLocked: true,
        });
        if (identity.status !== 'resolved') {
          throw new Error(`Project identity could not be established: ${JSON.stringify(identity)}`);
        }
        const manifest = projectToManifest(reading.manifest);
        /* The manifest, in a scope naming its path under the directory lock (and the project lock when an id is
         * restored) held here: origin `edit` (the writer table). */
        await withWriteScope(provider, { paths: [`${path}/tau.json`] }, async () =>
          provider.writeFile(`${path}/tau.json`, serializeProjectManifest(manifest)),
        );
        this._crossTabCoordinator.notifyChanges([
          { type: 'directory-change', path: '/', authority: this._scopedPhysicalAuthority(root.scope, '') },
          namedDirectoryFact(locator.storageRootKey, `${path}/tau.json`),
        ]);
        return { projectId: identity.projectId, manifest };
      }),
    );
  }

  /**
   * Permanently remove one exact physical project directory. Identity is
   * re-established under the same project-wide lock that all logical project
   * mutations acquire, so no write can race the verification/delete window.
   * Other directories that carry the same id are untouched, and so is the
   * project route while it is mounted on one of them.
   *
   * Under the same hold of `project:<id>` it also answers what is left of the id (fast-path FW3, step 5): the other
   * known locations are probed and, when none holds the id, the identity sweep decides, so no copy can come or go
   * between the removal and the answer for any Tau writer, all of which hold that lock. With `copy` set (the journal
   * waived the Trash because another copy was proven), a surviving copy is proven again from storage before anything
   * is removed, and the delete is refused when none holds the id: two deletes of the last two copies, each proven by
   * the other, leave one.
   *
   * The removal takes every entry but the two identity markers, then the manifest, and the identity record last, as a
   * commit writes the manifest last. A directory found with no manifest is a removal this authority began and is
   * finished when it holds nothing, or nothing but an identity record naming the id; anything else is left alone.
   *
   * @param input - Exact project identity, physical path, and storage scope; `copy` and the caller's `locations`.
   * @returns Identity-safe deletion outcome, with the directories that still hold the id or why none is known to.
   */
  public async permanentlyDeleteProjectDirectory(
    input: PermanentDeleteProjectDirectoryInput,
  ): Promise<PermanentDeleteProjectDirectoryResult> {
    const { projectId, routeId } = input;
    if (!projectIdSchema.safeParse(projectId).success) {
      throw new TypeError(`Invalid project id: ${JSON.stringify(projectId)}`);
    }
    /* The route id is checked with the project id, as its pair: an in-process caller is held to the rule the bridge
     * parses, so no other project's route is ever revoked in this one's name. */
    if (!workingCopyKeysSchema.safeParse({ workingCopyId: routeId, projectId }).success) {
      throw new TypeError(`Invalid route id: ${JSON.stringify(routeId)}`);
    }
    const path = assertRootedPath(input.providerBasePath);
    if (path !== input.providerBasePath) {
      throw new TypeError('Permanent delete target must already be canonical.');
    }
    if (!isProjectDirectoryPath(path)) {
      throw new TypeError('Permanent delete target must be an immediate child of the workspace root.');
    }
    // `StorageRootConfig` has no ephemeral member, but an untyped RPC caller can
    // still deliver one, and this operation must never run against it.
    if (!isDurableScope(input.scope)) {
      throw new TypeError('Permanent project deletion requires durable storage.');
    }
    const scope: StorageRootConfig = { ...input.scope };
    const provider = await this._registry.getProvider(scope);
    /* The route this copy is mounted at, revoked only while it is mounted on this directory (audit row 4). */
    const logicalRoot = projectRoute(routeId);
    const storageRootKey = this._registry.resolveStorageRootKey(scope);
    const physicalLock = `${storageRootKey}:${path}`;
    const locks = [...projectLocks(input), physicalLock];
    const target: PhysicalDirectory = { storageRootKey, providerBasePath: path };
    return this._crossTabCoordinator.withLocks(locks, async () =>
      this._resourceQueue.queueForMany(locks, async (): Promise<PermanentDeleteProjectDirectoryResult> => {
        /* The other known locations, taken before the removal forgets the target's entry. */
        const leftOut = {
          target,
          excluded: new Set((input.exclude ?? []).map((left) => `${left.storageRootKey}\0${left.relativeDirectory}`)),
        };
        /* A location under a pending delete of its own is not counted: its removal may already be under way (M2). It is
         * not counted as absent either: one left out makes a refusal `unknown` (review N2). */
        const nominated = this._nominations(projectId, {
          locators: input.locations ?? [],
          except: [{ storageRootKey, relativeDirectory: path }],
          known: true,
        });
        const others = nominated.filter(
          (other) => !leftOut.excluded.has(`${other.storageRootKey}\0${other.relativeDirectory}`),
        );
        const leftOutNominated = others.length < nominated.length;
        await provider.refresh?.([path]);
        if (!(await provider.exists(path))) {
          this._contradicted(storageRootKey, path, (reading) => reading.kind === 'not-a-project');
          return { status: 'absent', ...(await this._remaining(projectId, others, leftOut)) };
        }

        const manifestPath = `${path}/tau.json`;
        let removal: Readonly<{ manifest?: Uint8Array<ArrayBuffer>; identity: Uint8Array<ArrayBuffer> }>;
        if (await provider.exists(manifestPath)) {
          const manifest = await provider.readFile(manifestPath);
          let identity: ProjectIdentityRecord | undefined;
          let identityBytes: Uint8Array<ArrayBuffer>;
          try {
            identityBytes = await provider.readFile(`${path}/${projectIdentityPath}`);
            identity = parseProjectIdentityBytes(identityBytes);
          } catch {
            this._contradicted(storageRootKey, path, (reading) => reading.kind !== 'identified');
            return { status: 'unidentifiable' };
          }
          if (identity.projectId !== projectId) {
            const actual = identity.projectId;
            this._contradicted(
              storageRootKey,
              path,
              (reading) => reading.kind !== 'identified' || reading.projectId === actual,
            );
            return { status: 'identity-mismatch', actualProjectId: identity.projectId };
          }
          removal = { manifest, identity: identityBytes };
        } else {
          const interrupted = await this._interruptedRemoval(provider, path, projectId);
          if (interrupted.kind === 'foreign') {
            this._contradicted(storageRootKey, path, (reading) => reading.kind !== 'identified');
            return { status: 'unidentifiable' };
          }
          if (interrupted.kind !== 'finish') {
            /* Nothing names the id here, so nothing of it is deleted (review m2): the husk goes, and the answer is
             * that the directory was already gone. */
            await this._removeHusk(provider, path);
            return { status: 'absent', ...(await this._remaining(projectId, others, leftOut)) };
          }
          removal = { identity: interrupted.identity };
        }

        /* The waiver of the Trash rests on a copy that holds the id now, under this lock, and not on what the journal
         * was told: a copy another tab removed since this delete's proof leaves this one in place. A directory whose
         * removal already began is no longer a copy anyone counts, so finishing it waives nothing. */
        let proven: readonly ProjectLocator[] | undefined;
        if (input.copy === true && removal.manifest !== undefined) {
          const survivors = await this._survivors(projectId, others, { ...leftOut, leftOutNominated });
          if (survivors.status !== 'held') {
            return survivors.unavailable.length === 0
              ? { status: 'copy-unproven', reason: survivors.status }
              : { status: 'copy-unproven', reason: survivors.status, unavailable: survivors.unavailable };
          }
          proven = survivors.locators;
        }

        this._revokeProjectRoute(logicalRoot, true, target);
        const separator = path.lastIndexOf('/');
        const physicalParent = separator === -1 ? '' : path.slice(0, separator);
        const authorityParent = physicalParent === '' ? '/' : `/${physicalParent}`;
        const parentAuthority = this._scopedPhysicalAuthority(scope, physicalParent);
        let completed = false;
        let present = true;
        let version: IndexVersion | undefined;
        let existsError: unknown;
        try {
          await this._deleteProjectDirectory({ provider, directoryPath: path, ...removal });
          completed = true;
        } finally {
          if (completed) {
            /* Every write of the removal has settled: what the check below reads is installed if nothing moved since. */
            version = this._index.version(storageRootKey, path);
            try {
              present = await provider.exists(path);
            } catch (error) {
              /* Unknown is not gone; the caller still learns why (a lapsed permission stays workspace-unavailable). */
              existsError = error;
            }
          }
          /* Only what the removal did, and only to the indexes that read or hold the directory: every other project's
           * stays warm (fast-path FW5). A removal that threw or left the directory in place records no removal: the
           * indexes re-read it and every view hears it changed. */
          const outcome = completed && !present ? 'removed' : 'unsettled';
          this._projectIndexes.forgetRemovedDirectory({ provider, path }, outcome);
          /* Every view that shows the directory hears it, the Home connection's alias included (FW5 review M2); the root
           * summary below stays the discovery epoch's signal and the only one for a copy no mount shows. */
          this._pipeline.publishRemovedDirectory({ storageRootKey, provider, providerPath: path, outcome });
          this._pipeline.emitChangeEvent({ type: 'directoryChanged', path: authorityParent, backend: scope.backend });
          /* The root fact is for an older tab; the named one tells a sibling's index which directory went (A2 b). */
          this._crossTabCoordinator.notifyChanges([
            { type: 'directory-change', path: authorityParent, authority: parentAuthority },
            namedDirectoryFact(storageRootKey, path),
          ]);
        }
        if (existsError instanceof Error) {
          throw existsError;
        }
        if (present || version === undefined) {
          throw new Error(`Permanent delete did not remove ${path}`);
        }
        this._index.installGone(storageRootKey, path, version);
        return {
          status: 'deleted',
          ...(proven === undefined ? await this._remaining(projectId, others, leftOut) : { remaining: proven }),
        };
      }),
    );
  }

  /**
   * Commit one durable pending-operation snapshot to its exact physical
   * project directory. The manifest is the commit marker and is always
   * written last.
   *
   * The commit publishes no bus event — the route is not mounted until the
   * caller configures it — so a mutation origin has nothing to tag.
   *
   * @param input - Owned journal snapshot and exact target locator.
   * @param _context - Mutation origin metadata, which the unmounted commit does not publish.
   * @returns Replay-safe commit outcome.
   */
  public async commitPendingProjectDirectory(
    input: CommitPendingProjectDirectoryInput,
    _context?: WorkspaceMutationContext,
  ): Promise<CommitPendingProjectDirectoryResult> {
    const { path, files, manifest, scope, storageRootKey, projectId, routeId, staging } =
      this._validatePendingProjectCommit(input);
    const provider = await this._registry.getProvider(scope);
    /* The route the committed directory will mount at: its row's key (W7), or a pre-W7 journal's migrated key. */
    const logicalRoot = projectRoute(routeId ?? migratedWorkingCopyId(projectId));
    const physicalLock = `${storageRootKey}:${path}`;
    const locks = [`project:${projectId}`, physicalLock];

    return this._crossTabCoordinator.withLocks(locks, async () =>
      this._resourceQueue.queueForMany(locks, async () => {
        let mutationBegan = false;
        try {
          await provider.refresh?.([path]);
          /* A staging written straight into this directory (where a move would copy) is the directory's residue. */
          const staged = staging === undefined ? undefined : await readStagedImport(provider, staging.operationId);
          if (staged?.inPlace !== undefined && staged.inPlace !== path) {
            throw new TypeError(`The staged import ${staged.operationId} was written for another directory.`);
          }
          /* Written in place, the directory is the import's only while its owner marker names the operation. */
          const stagedInPlace = staged?.inPlace === path;
          if (stagedInPlace && !(await ownsImportTarget(provider, path, staged.operationId))) {
            throw new TypeError(`The project folder ${path} no longer belongs to the import ${staged.operationId}.`);
          }
          if (await provider.exists(path)) {
            const targetStat = await provider.stat(path);
            if (targetStat.type !== 'dir') {
              throw new TypeError(`Pending project target is not a directory: ${path}`);
            }
            const existingManifestPath = `${path}/tau.json`;
            if (await provider.exists(existingManifestPath)) {
              const existing = readProjectManifestBytes(await provider.readFile(existingManifestPath));
              let identity: ProjectIdentityRecord | undefined;
              try {
                identity = await this._readIdentity({ provider, directory: path, scope, storageRootKey });
              } catch {
                return { status: 'unidentifiable-manifest' };
              }
              if (!existing.success || identity === undefined) {
                return { status: 'unidentifiable-manifest' };
              }
              if (identity.projectId !== projectId) {
                return { status: 'identity-mismatch', actualProjectId: identity.projectId };
              }
              /* A commit that stopped after its manifest left its staging: the project is whole, so it goes now. */
              if (staging !== undefined) {
                await this._removeStaging(provider, staging.operationId);
              }
              return { status: 'already-committed' };
            }
            let residueIdentity: ProjectIdentityRecord | undefined;
            try {
              residueIdentity = await this._readIdentity({ provider, directory: path, scope, storageRootKey });
            } catch {
              return { status: 'unidentifiable-manifest' };
            }
            if (residueIdentity === undefined && !stagedInPlace) {
              return { status: 'unidentifiable-manifest' };
            }
            if (residueIdentity !== undefined && residueIdentity.projectId !== projectId) {
              return { status: 'identity-mismatch', actualProjectId: residueIdentity.projectId };
            }
            mutationBegan = true;
            /* A staged import's residue is the entries an earlier attempt already moved in: they stay. */
            if (staging === undefined) {
              await this._clearProjectDirectoryContents(provider, path);
            }
          }

          mutationBegan = true;
          /* The project directory itself, under its exclusive physical token: the path rule puts the directory
           * itself outside the versioned tree, so this scope carries no gate today, only the mark sub-lane 2 writes. */
          await withWriteScope(provider, { paths: [path] }, async () => provider.mkdir(path, { recursive: true }));
          this._projectIndexes.removeDirectory(logicalRoot);
          const identity = await this._resolveIdentity({
            provider,
            directory: path,
            scope,
            storageRootKey,
            preferredProjectId: projectId,
            alreadyLocked: true,
          });
          if (identity.status !== 'resolved') {
            throw new Error(`Pending project identity could not be established: ${JSON.stringify(identity)}`);
          }

          /* The payload lands in bounded batches, then the manifest — the commit
           * marker — alone, after every payload byte applied (D2 phases). Each batch is one scope under the commit's
           * lock set, as a changeset is (the writer table). */
          const commitPhase = async (entries: readonly BatchEntry[]): Promise<void> => {
            const receipts = await this._pipeline.applyUnlocked(provider, entries);
            const failure = receipts.find(({ outcome }) => outcome !== 'applied');
            if (failure !== undefined) {
              throw failure.error instanceof Error ? failure.error : new Error('Pending project commit failed.');
            }
          };
          let importFacts: BatchEntry[] = [];
          if (staging !== undefined) {
            if (staged === undefined) {
              throw new Error(`The staged import ${staging.operationId} is gone.`);
            }
            const written = new Set(files.map(([relativePath]) => relativePath));
            const placed = await this._placeStagedImport({ provider, staged, target: path, written });
            /* A linked import's `.git`, which the revisions authority fetched into the staging: moved, never written here (I6). */
            await placeStagedControl(provider, staged.operationId, path);
            /* Each file's mtime as placed: the index takes a fact only for a file still at exactly this (size, mtime). */
            const observed = await mapConcurrent(placed, directoryConcurrency, async (entry) =>
              provider.stat(`${path}/${entry.path}`).catch(() => undefined),
            );
            const entries: RecordedImportEntry[] = [];
            for (const [index, entry] of placed.entries()) {
              const stat = observed[index];
              if (stat?.type === 'file' && stat.size === entry.size) {
                entries.push({ ...entry, mtimeMs: stat.mtimeMs });
              }
            }
            const record: ImportFactsRecord = {
              version: 1,
              operationId: staged.operationId,
              pin: staged.pin,
              at: Date.now(),
              entries,
            };
            importFacts = [
              {
                op: 'write',
                path: `${path}/${importFactsPath}`,
                data: new TextEncoder().encode(JSON.stringify(record)),
              },
            ];
          }
          await commitPhase([
            ...files.map(
              ([relativePath, descriptor]): BatchEntry => ({
                op: 'write',
                path: `${path}/${relativePath}`,
                data: descriptor.content,
                ...(descriptor.mode === undefined ? {} : { mode: descriptor.mode }),
              }),
            ),
            ...importFacts,
          ]);
          /* The staging lets go of the directory before the manifest makes it a project, so none names a committed one.
           * Its intent is under the staging, guarded by the import's lease (unscoped); the owner marker it removes is in
           * the directory, under the commit's lock set (scoped). */
          if (staging !== undefined) {
            await releaseStagedImport({ provider, apply: this._stagingApply(provider) }, staging.operationId);
          }
          await commitPhase([{ op: 'write', path: `${path}/tau.json`, data: manifest }]);
          /* Every write of the commit has settled: its own check below is the directory's reading (A2 f). */
          const version = this._index.version(storageRootKey, path);
          const committedBytes = await provider.readFile(`${path}/tau.json`);
          const committed = parseProjectManifestBytes(committedBytes);
          const committedIdentity = await this._readIdentity({ provider, directory: path, scope, storageRootKey });
          if (!committed.success || committedIdentity?.projectId !== projectId) {
            throw new Error(`Pending project manifest verification failed for ${projectId}`);
          }
          const read = readProjectManifestBytes(committedBytes);
          if (read.success && read.issue === undefined) {
            this._index.install(storageRootKey, path, {
              version,
              reading: { kind: 'identified', projectId, manifest: read.data },
              determined: true,
            });
          }

          if (staging !== undefined) {
            await this._removeStaging(provider, staging.operationId);
          }

          this._crossTabCoordinator.notifyDirectoryChange(logicalRoot, this._scopedPhysicalAuthority(scope, path));
          return { status: 'committed' };
        } catch (error) {
          if (mutationBegan) {
            this._projectIndexes.removeDirectory(logicalRoot);
            this._crossTabCoordinator.notifyDirectoryChange(logicalRoot, this._scopedPhysicalAuthority(scope, path));
          }
          throw error;
        }
      }),
    );
  }

  /**
   * Where an import stages on one durable storage root (charter D12): the
   * root's provider and the unlocked batch apply over it. Staging is private
   * to its operation, under the reserved `.tau/staging/` folder no discovery
   * or index reads, so it takes no lock; the commit takes the project's. An
   * import written straight into its project directory claims, writes and
   * removes that directory under the lock its commit takes (`exclusive`), so
   * neither interleaves with a create of the same folder.
   *
   * @param scope - A durable storage root.
   * @returns The staging port.
   * @throws TypeError for a scope that is not durable.
   */
  public async importStaging(scope: StorageRootConfig): Promise<ImportStagingPort> {
    const parsed = pendingProjectScopeSchema.safeParse(scope);
    if (!parsed.success) {
      throw new TypeError(parsed.error.issues[0]?.message ?? 'An import stages on durable storage only.');
    }
    const provider = await this._registry.getProvider(parsed.data);
    const storageRootKey = this._registry.resolveStorageRootKey(parsed.data);
    /* A desktop node root's host copies what a person chose on it straight into the staging (W7.4). */
    const { copyFromImportGrant } = provider as Partial<Pick<HostImportCopier, 'copyFromImportGrant'>>;
    return {
      provider,
      /* A batch under the staging, which the import's lease guards, is unscoped; an in-place import's batch writes the
       * project directory under the directory lock `exclusive` takes, so it is scoped. */
      apply: this._stagingApply(provider),
      ...(typeof copyFromImportGrant === 'function'
        ? { copyHost: async (grant, entries) => copyFromImportGrant.call(provider, grant, entries) }
        : {}),
      exclusive: async <Result>(path: string, work: () => Promise<Result>): Promise<Result> => {
        const physicalLock = `${storageRootKey}:${path}`;
        return this._crossTabCoordinator.withLocks([physicalLock], async () =>
          this._resourceQueue.queueForMany([physicalLock], work),
        );
      },
    };
  }

  /**
   * Verify declaration and identity without conversion, adoption or repair.
   * @param input - Captured exact-mount provider and its physical lock identity.
   * @returns Verified bytes or a truthful fallback outcome; topology fencing belongs to the service.
   */
  public async verifyProjectRoute(input: {
    readonly routeId: WorkingCopyId;
    readonly projectId: ProjectId;
    readonly provider: FileSystemProvider;
    readonly directory: string;
    readonly storageRootKey: string;
  }): Promise<ProjectRouteVerification> {
    const directory = assertRootedPath(input.directory);
    const locks = [...projectLocks(input), `${input.storageRootKey}:${directory}`];
    return this._crossTabCoordinator.withLocks(locks, async () =>
      this._resourceQueue.queueForMany(locks, async (): Promise<ProjectRouteVerification> => {
        try {
          await input.provider.refresh?.([directory]);
          const manifestBytes = await input.provider.readFile(joinRelativePath(directory, 'tau.json'));
          const manifest = parseProjectManifestBytes(manifestBytes);
          if (!manifest.success) {
            this._contradicted(input.storageRootKey, directory, (reading) => reading.kind !== 'identified');
            return { status: 'discovery-required' };
          }
          const identityBytes = await input.provider.readFile(joinRelativePath(directory, projectIdentityPath));
          let identity: ProjectIdentityRecord;
          try {
            identity = parseProjectIdentityBytes(identityBytes);
          } catch {
            this._contradicted(input.storageRootKey, directory, (reading) => reading.kind !== 'identified');
            return { status: 'discovery-required' };
          }
          /* What the read found is evidence: an entry it contradicts is read again by the next pass (A2 i). */
          const found = identity.projectId;
          this._contradicted(
            input.storageRootKey,
            directory,
            (reading) =>
              reading.kind === 'identified' &&
              reading.projectId === found &&
              (found !== input.projectId ||
                reading.issue !== undefined ||
                JSON.stringify(reading.manifest) === JSON.stringify(manifest.data)),
          );
          return identity.projectId === input.projectId
            ? {
                status: 'verified',
                project: { projectId: input.projectId, manifest: manifest.data },
                storageRootKey: input.storageRootKey,
                providerBasePath: directory,
              }
            : { status: 'discovery-required' };
        } catch (error) {
          if (!isNotFoundError(error)) {
            return { status: 'unavailable' };
          }
          this._contradicted(input.storageRootKey, directory, (reading) => reading.kind !== 'identified');
          return { status: 'discovery-required' };
        }
      }),
    );
  }

  /**
   * Which roots are one folder with another (OQ10): each root is compared once with the first root of each folder before
   * it, so a pair is compared at most once. Of each folder's roots, the first in the list that holds a registered route
   * is read, else the first in the list (review M2 c), and every other is mapped to it.
   *
   * @param folders - Each available root's folder identity, in list order.
   * @returns Each root not to read, to the key of the root read for its folder.
   */
  private async _aliasesOf(
    folders: ReadonlyArray<Readonly<{ storageRootKey: string; folder: RootFolder }>>,
  ): Promise<ReadonlyMap<string, string>> {
    const groups: string[][] = [];
    const firstFolders: RootFolder[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- Stops at the first folder that is the same; one comparison per pair. */
    for (const { storageRootKey, folder } of folders) {
      let group: string[] | undefined;
      if (folder !== undefined) {
        for (const [index, first] of firstFolders.entries()) {
          if (await isSameRootFolder(first, folder)) {
            group = groups[index];
            break;
          }
        }
      }
      if (group === undefined) {
        groups.push([storageRootKey]);
        firstFolders.push(folder);
      } else {
        group.push(storageRootKey);
      }
    }
    /* oxlint-enable eslint/no-await-in-loop -- End pairwise comparison. */
    const aliases = new Map<string, string>();
    const routed = this._routedRoots();
    for (const group of groups) {
      const read = group.find((storageRootKey) => routed.has(storageRootKey)) ?? group[0];
      for (const storageRootKey of group) {
        if (read !== undefined && storageRootKey !== read) {
          aliases.set(storageRootKey, read);
        }
      }
    }
    return aliases;
  }

  /**
   * The disk entries that reach a directory another entry already reaches (OQ10). Only candidates are compared, by one
   * real-path call each: copies of one id, and entries that carry no id (asking to be adopted, or invalid) when there
   * are two or more of the same status, since a link to such a directory has no id to tell it by (review m4). Of each
   * group that is one directory, the entry listed under its own name is kept (else the first). A real path that cannot
   * be read keeps its entry: unknown is never taken for the same.
   *
   * @param entries - The pass's entries, in root order.
   * @param providers - Each completed root's provider.
   * @param realRoots - Each disk root's real path.
   * @returns The entries to leave out.
   */
  private async _linkedCopies(
    entries: readonly ProjectDiscoveryEntry[],
    providers: ReadonlyMap<string, FileSystemProvider>,
    realRoots: ReadonlyMap<string, string>,
  ): Promise<Set<ProjectDiscoveryEntry>> {
    /* What tells candidates apart before any real path is read: the id, or for an entry with none its status. */
    const kindOf = (entry: ProjectDiscoveryEntry): string =>
      entry.status === 'valid' || entry.status === 'route-blocked' ? `id\0${entry.projectId}` : entry.status;
    const onDisk = entries.filter((entry) => realRoots.has(entry.locator.storageRootKey));
    const counts = new Map<string, number>();
    for (const entry of onDisk) {
      counts.set(kindOf(entry), (counts.get(kindOf(entry)) ?? 0) + 1);
    }
    const copies = onDisk.filter((entry) => (counts.get(kindOf(entry)) ?? 0) > 1);
    const linked = new Set<ProjectDiscoveryEntry>();
    if (copies.length === 0) {
      return linked;
    }
    const located = await Promise.all(
      copies.map(async (entry) => {
        const { storageRootKey, relativeDirectory } = entry.locator;
        try {
          return { entry, real: await providers.get(storageRootKey)?.realPath?.(relativeDirectory) };
        } catch {
          return { entry, real: undefined };
        }
      }),
    );
    const groups = new Map<string, Array<(typeof located)[number]>>();
    for (const copy of located) {
      if (copy.real !== undefined) {
        const key = `${kindOf(copy.entry)}\0${copy.real}`;
        groups.set(key, [...(groups.get(key) ?? []), copy]);
      }
    }
    /* Listed under its own name: its real path is its root's real path, one separator and its name. A root at a
     * volume's root (`/`, `D:\`) already ends in its separator, which is not doubled (review m2). */
    const isDirect = ({ entry, real }: (typeof located)[number]): boolean => {
      const root = (realRoots.get(entry.locator.storageRootKey) ?? '').replace(/[/\\]+$/u, '');
      const separator = real?.charAt(root.length);
      return (
        (separator === '/' || separator === '\\') && real === `${root}${separator}${entry.locator.relativeDirectory}`
      );
    };
    for (const group of groups.values()) {
      if (group.length > 1) {
        const kept = group.find((copy) => isDirect(copy)) ?? group[0];
        for (const copy of group) {
          if (copy !== kept) {
            linked.add(copy.entry);
          }
        }
      }
    }
    return linked;
  }

  /**
   * The id a directory's repository's own remote names (OQ11): the remote whose URL is this deployment's repository
   * URL, whatever it is called. `undefined` when no remote names one, when two name different ids, or when the host
   * gave no URL test; {@link unknownIdentity} when the git config could not be read for any reason but not-found.
   *
   * @param provider - The directory's root provider.
   * @param directory - The project directory, relative to its root, whose `.git/config` is read.
   * @returns The id, nothing, or unknown.
   */
  private async _remoteIdentity(provider: FileSystemProvider, directory: string): Promise<string | undefined> {
    const projectIdOf = this._repositoryProjectId;
    if (projectIdOf === undefined) {
      return undefined;
    }
    let config: string;
    try {
      config = new TextDecoder().decode(await provider.readFile(`${directory}/.git/config`));
    } catch (error) {
      return isNotFoundError(error) ? undefined : unknownIdentity;
    }
    const named = new Set(
      remoteUrlsOf(config).flatMap((url) => {
        const parsed = projectIdSchema.safeParse(projectIdOf(url));
        return parsed.success ? [parsed.data] : [];
      }),
    );
    return named.size === 1 ? [...named][0] : undefined;
  }

  /**
   * One root's share of the audit.
   *
   * @param root - The root, its scope and its index view.
   * @param share - The share of its directories to re-read; all when omitted.
   * @returns When the root last completed a whole cycle, `-Infinity` while it has not completed one, or undefined when its
   *   audit could not run this time (its provider or its listing failed), which says nothing about its cycle (review N1).
   */
  private async _auditRoot(
    root: Readonly<{
      scope: WorkspaceScope;
      storageRootKey: string;
      view: NonNullable<ReturnType<ProjectDirectoryIndex<ProjectDirectoryReading>['view']>>;
    }>,
    share: number | undefined,
  ): Promise<number | undefined> {
    const { scope, storageRootKey, view } = root;
    {
      /* The audit is background work: its listings and reads wait for the lane (FW4). */
      let provider: FileSystemProvider;
      try {
        provider = this._registry.backgroundOperation(await this._registry.getProvider(scope));
      } catch {
        return undefined;
      }
      const channels = this._rootChannels(storageRootKey);
      const kind =
        provider.capabilities.externallyEdited === true
          ? channels?.native === true
            ? 'observed'
            : 'polled'
          : 'exclusive';
      let mismatched = false;
      if (!this._auditCycles.has(storageRootKey)) {
        this._auditCycles.set(storageRootKey, this._index.now());
        const namesVersion = this._index.namesVersion(storageRootKey);
        const names = await this._listNames(provider);
        if (!Array.isArray(names)) {
          this._auditCycles.delete(storageRootKey);
          return undefined;
        }
        const before = view.namesListed ? view.names.join('\0') : undefined;
        /* A listing evidence overtook is not installed, and says nothing about the index (FW4 review m9). */
        if (
          this._index.installNames(storageRootKey, namesVersion, names) &&
          before !== undefined &&
          names.join('\0') !== before
        ) {
          mismatched = true;
          this._index.countAuditMismatch(kind);
        }
      }
      const count = share === undefined ? Number.POSITIVE_INFINITY : Math.max(1, Math.ceil(view.names.length * share));
      const batch = this._index.auditBatch(storageRootKey, count);
      const dirty = new Set(this._index.view(storageRootKey)?.dirty);
      const audited = batch.names.filter((name) => !dirty.has(name));
      workerTimings.count('discovery.auditRead', audited.length);
      for (let offset = 0; offset < audited.length; offset += manifestProbeConcurrency) {
        // oxlint-disable-next-line no-await-in-loop -- One bounded batch of directories at a time.
        const outcomes = await Promise.all(
          audited.slice(offset, offset + manifestProbeConcurrency).map(async (name) => {
            const version = this._index.version(storageRootKey, name);
            const { reading, determined } = await this._readDirectory({
              provider,
              scope,
              storageRootKey,
              directory: assertRootedPath(name),
            });
            return this._index.install(storageRootKey, name, { version, reading, determined });
          }),
        );
        for (const outcome of outcomes) {
          if (outcome.status === 'installed' && outcome.changed) {
            mismatched = true;
            this._index.countAuditMismatch(kind);
          }
        }
      }
      if (batch.wrapped) {
        this._index.validated(storageRootKey, this._auditCycles.get(storageRootKey) ?? this._index.now());
        this._auditCycles.delete(storageRootKey);
        this._auditCompleted.set(storageRootKey, this._index.now());
      }
      if (mismatched) {
        this._onAuditChange(storageRootKey);
      }
      return this._auditCompleted.get(storageRootKey) ?? Number.NEGATIVE_INFINITY;
    }
  }

  /**
   * One root's part of a pass (FW2). A root with no warm index (never read, reset since, past the bounds, or written by
   * other programs with no channel to report them) is read in full. Otherwise a root other programs write is validated
   * first when it is past its freshness window (A3), its child names are listed again when evidence unlisted them, and
   * only the directories with evidence are read. Every read installs under the version rule.
   *
   * @param resolvedRoot - The root.
   * @param provider - Its provider.
   * @returns Each child directory and its reading, sorted; or why the root could not be listed.
   */
  private async _passRoot(
    resolvedRoot: ResolvedDiscoveryRoot,
    provider: FileSystemProvider,
  ): Promise<
    | Readonly<{ status: 'complete'; readings: ReadonlyArray<readonly [string, ProjectDirectoryReading]> }>
    | Readonly<{ status: 'inaccessible'; reason: string }>
  > {
    const { scope, storageRootKey } = resolvedRoot;
    await this._channelsArmed(storageRootKey);
    const channels = this._rootChannels(storageRootKey);
    const externallyEdited = provider.capabilities.externallyEdited === true;
    const authority = { provider, scope, storageRootKey };
    let view = this._index.view(storageRootKey);
    if (view?.currency === 'warm' && externallyEdited && channels !== undefined) {
      if (this._index.now() - view.validatedAt > freshnessWindow(channels) && channels.snapshot) {
        await this._validateRoot(storageRootKey);
        view = this._index.view(storageRootKey);
      }
      if (view !== undefined && this._index.now() - view.validatedAt > freshnessWindow(channels)) {
        /* No snapshot source, or its poll failed: the audit's read, which is a full one. */
        view = undefined;
      }
    }
    if (
      view?.currency !== 'warm' ||
      (externallyEdited && (channels === undefined || (!channels.snapshot && !channels.native)))
    ) {
      const startedAt = this._index.now();
      const namesVersion = this._index.beginColdRead(storageRootKey);
      workerTimings.count('discovery.fullRead');
      /* A full read is background work (FW4): each of its provider calls waits for the lane, so an interactive call
       * waits behind at most the few it admitted. Every capture is still taken before its call is issued. */
      const background = this._registry.backgroundOperation(provider);
      const names = await this._listNames(background);
      if (!Array.isArray(names)) {
        this._index.cold(storageRootKey, 'reset');
        return { status: 'inaccessible', reason: errorMessage(names.error) };
      }
      this._index.installNames(storageRootKey, namesVersion, names);
      const readings = await this._readDirectories({ ...authority, provider: background }, names);
      this._index.warmed(storageRootKey, startedAt);
      return { status: 'complete', readings };
    }
    let { names } = view;
    if (!view.namesListed) {
      const namesVersion = this._index.namesVersion(storageRootKey);
      const listed = await this._listNames(provider);
      if (!Array.isArray(listed)) {
        return { status: 'inaccessible', reason: errorMessage(listed.error) };
      }
      /* A listing that evidence overtook is not installed; this pass lists it with the names own writes added since. */
      names = this._index.installNames(storageRootKey, namesVersion, listed)
        ? listed
        : [...new Set([...listed, ...(this._index.view(storageRootKey)?.names ?? [])])].sort();
    }
    const current = this._index.view(storageRootKey);
    const dirty = new Set(current?.dirty);
    const notRetained = new Set(current?.unretained);
    /* Evidence names the directories the listing waits on: interactive, 16 at a time. A directory the index did not
     * retain (past its budget) has no evidence and is read on every pass: background work (FW4 review m8). */
    const unretained = names.filter(
      (name) => notRetained.has(name) || (!dirty.has(name) && this._index.entry(storageRootKey, name) === undefined),
    );
    const [evidenced, rest] = await Promise.all([
      this._readDirectories(
        authority,
        names.filter((name) => dirty.has(name) && !notRetained.has(name)),
        evidenceReadConcurrency,
      ),
      unretained.length === 0
        ? []
        : this._readDirectories({ ...authority, provider: this._registry.backgroundOperation(provider) }, unretained),
    ]);
    const read = new Map([...evidenced, ...rest]);
    return {
      status: 'complete',
      readings: names.flatMap((name) => {
        const reading = read.get(name) ?? this._index.entry(storageRootKey, name)?.reading;
        return reading === undefined ? [] : [[name, reading] as const];
      }),
    };
  }

  /** The root's child directories, dot-prefixed ones excluded, sorted; or the error the listing threw. */
  private async _listNames(provider: FileSystemProvider): Promise<string[] | Readonly<{ error: unknown }>> {
    workerTimings.count('discovery.listing');
    try {
      /* Entry kinds come from the listing, so files never cost a `stat`, and dotdirs are excluded by name alone. */
      const entries = await readDirectoryEntries(provider, '');
      return entries
        .filter((entry) => entry.kind === 'dir' && !entry.name.startsWith('.'))
        .map((entry) => entry.name)
        .sort();
    } catch (error) {
      return { error };
    }
  }

  /**
   * Read directories of one root, a bounded number at a time, and install each under the counters it took before its
   * first I/O. One unreadable child does not blank its root: it is reported in place and stays dirty.
   */
  private async _readDirectories(
    authority: Omit<DirectoryAuthority, 'directory'>,
    names: readonly string[],
    width = manifestProbeConcurrency,
  ): Promise<Array<readonly [string, ProjectDirectoryReading]>> {
    const read: Array<readonly [string, ProjectDirectoryReading]> = [];
    /* oxlint-disable eslint/no-await-in-loop -- Chunked awaits bound the read concurrency; the input order is kept. */
    for (let offset = 0; offset < names.length; offset += width) {
      const chunk = await Promise.all(
        names.slice(offset, offset + width).map(async (name) => {
          const version = this._index.version(authority.storageRootKey, name);
          const { reading, determined } = await this._readDirectory({
            ...authority,
            directory: assertRootedPath(name),
          });
          this._index.install(authority.storageRootKey, name, { version, reading, determined });
          return [name, reading] as const;
        }),
      );
      read.push(...chunk);
    }
    /* oxlint-enable eslint/no-await-in-loop -- End bounded directory reads. */
    return read;
  }

  /** The id a directory carries as the sweep reads it: its record's, or a legacy manifest's; unknown on a failure. */
  private async _sweptIdentity(provider: FileSystemProvider, name: string): Promise<string | undefined> {
    let identityBytes: Uint8Array<ArrayBuffer> | undefined;
    try {
      identityBytes = await provider.readFile(`${name}/${projectIdentityPath}`);
    } catch (error) {
      if (!isNotFoundError(error)) {
        return unknownIdentity;
      }
    }
    if (identityBytes !== undefined) {
      try {
        return parseProjectIdentityBytes(identityBytes).projectId;
      } catch {
        /* Discovery lists an unparseable record as invalid, carrying no id. */
        return undefined;
      }
    }
    let manifestBytes: Uint8Array<ArrayBuffer>;
    try {
      manifestBytes = await provider.readFile(`${name}/tau.json`);
    } catch (error) {
      return isNotFoundError(error) ? undefined : unknownIdentity;
    }
    const legacy = convertLegacyProjectManifestBytes(manifestBytes);
    if (legacy.success) {
      return legacy.data.projectId;
    }
    /* A declaration discovery would give an identity to takes back its remote's id, as discovery would restore it. One
     * that does not parse is listed with no id, but its repository still names one: it counts as that id too, or as
     * unknown when the config cannot be read, so the sweep never answers that no directory carries it (review m1). */
    return this._remoteIdentity(provider, name);
  }

  /**
   * A fresh listing of a root's child directories is evidence: names it differs from the index's on are unlisted.
   *
   * @param storageRootKey - The root.
   * @param names - Its child directories, as listed now.
   */
  private _compareNames(storageRootKey: string, names: readonly string[]): void {
    const indexed = this._index.view(storageRootKey);
    if (indexed?.currency === 'warm' && indexed.namesListed) {
      const listed = new Set(names);
      const differing = [
        ...names.filter((name) => !indexed.names.includes(name)),
        ...indexed.names.filter((name) => !listed.has(name)),
      ];
      if (differing.length > 0) {
        this._index.note(storageRootKey, ['', ...differing]);
      }
    }
  }

  /**
   * Every child name of a configured root, dot-prefixed ones excluded, listed now: the names a new project's directory
   * must not take, files as much as directories. Undefined when the root is not configured, not available or cannot be
   * listed.
   *
   * @param storageRootKey - The root.
   * @returns Its child names, sorted, or undefined.
   */
  private async _rootNames(storageRootKey: string): Promise<string[] | undefined> {
    const root = this._discoveryRoots().find((candidate) => candidate.storageRootKey === storageRootKey);
    const state = this._rootState(storageRootKey);
    if (root === undefined || (state !== undefined && state !== 'available')) {
      return undefined;
    }
    let entries: Awaited<ReturnType<typeof readDirectoryEntries>>;
    try {
      const provider = await this._registry.getProvider(root.scope);
      workerTimings.count('discovery.listing');
      entries = await readDirectoryEntries(provider, '');
    } catch {
      return undefined;
    }
    const visible = entries.filter((entry) => !entry.name.startsWith('.'));
    this._compareNames(
      storageRootKey,
      visible
        .filter((entry) => entry.kind === 'dir')
        .map((entry) => entry.name)
        .sort(),
    );
    return visible.map((entry) => entry.name).sort();
  }

  /**
   * The known locations of an id (fast-path FW3, `K(P)`): the caller's nominations, then, with `known`, every directory
   * the index last read carrying the id (`locationsOf`), each once, `except` left out, and none under a root the last
   * pass found to be an alias of another (OQ10).
   *
   * @param projectId - The id.
   * @param nominated - The caller's locators, the directories to leave out, and whether to add the index's.
   * @returns The locations to probe.
   */
  private _nominations(
    projectId: ProjectId,
    nominated: Readonly<{
      locators: readonly ProjectLocator[];
      except: ReadonlyArray<Readonly<{ storageRootKey: string; relativeDirectory: string }>>;
      known: boolean;
    }>,
  ): ProbeTarget[] {
    const { locators, except, known } = nominated;
    const targets: ProbeTarget[] = [];
    const seen = new Set<string>();
    for (const left of except) {
      seen.add(`${left.storageRootKey}\0${left.relativeDirectory}`);
    }
    const add = (target: ProbeTarget): void => {
      const key = `${target.storageRootKey}\0${target.relativeDirectory}`;
      /* A root the last pass found to be one folder with a root it read names that root's directories again: it is not
       * probed (review B1). Should the folders have parted since, the sweep, which lists every root, still reads it. */
      if (!seen.has(key) && !this._aliasRoots.has(target.storageRootKey)) {
        seen.add(key);
        targets.push(target);
      }
    };
    for (const locator of locators) {
      add({ storageRootKey: locator.storageRootKey, relativeDirectory: locator.relativeDirectory, locator });
    }
    if (known) {
      for (const { storageRootKey, name } of this._index.find(
        (reading) => reading.kind === 'identified' && reading.projectId === projectId,
      )) {
        add({ storageRootKey, relativeDirectory: name });
      }
    }
    return targets;
  }

  /**
   * Read each target under locks the caller holds: `project:<id>`, which every Tau writer of the id holds, so no Tau
   * writer moves a copy of the id while these reads run.
   *
   * @param projectId - The id.
   * @param targets - The locations.
   * @returns Each location's answer.
   */
  private async _probe(projectId: ProjectId, targets: readonly ProbeTarget[]): Promise<ProbedLocation[]> {
    const roots = this._discoveryRoots();
    const probed = await Promise.all(
      targets.map(async (target): Promise<ProbedLocation | undefined> => {
        const root = roots.find((candidate) => candidate.storageRootKey === target.storageRootKey);
        const locator =
          target.locator ??
          (root === undefined
            ? undefined
            : projectLocatorFor(root.root, target.storageRootKey, target.relativeDirectory));
        if (locator === undefined) {
          return undefined;
        }
        const state = root === undefined ? undefined : this._rootState(root.storageRootKey);
        if (
          root === undefined ||
          (state !== undefined && state !== 'available') ||
          !isProjectDirectoryPath(target.relativeDirectory) ||
          assertRootedPath(target.relativeDirectory) !== target.relativeDirectory
        ) {
          return { locator, status: 'unknown' };
        }
        let provider: FileSystemProvider;
        try {
          provider = await this._registry.getProvider(root.scope);
        } catch {
          return { locator, status: 'unknown' };
        }
        return {
          locator,
          status: await this._probeOne(provider, projectId, {
            storageRootKey: target.storageRootKey,
            directory: target.relativeDirectory,
          }),
        };
      }),
    );
    return probed.filter((location) => location !== undefined);
  }

  /**
   * Whether one directory holds `projectId`, read now and writing nothing: its manifest and its identity record, two
   * reads, as a route verification reads them. A not-found is a fact; any other failure is `unknown`. The answer is
   * evidence for the index: a held reading is installed under the version rule, and an entry the bytes contradict is
   * marked so the next pass reads it again.
   *
   * @param provider - The directory's root's provider.
   * @param projectId - The id.
   * @param at - The root and the directory under it.
   * @returns `held`, `vacant` (`vacant-declared` when a manifest is present) or `unknown`.
   */
  private async _probeOne(
    provider: FileSystemProvider,
    projectId: ProjectId,
    at: Readonly<{ storageRootKey: string; directory: string }>,
  ): Promise<ProbedLocation['status']> {
    const { storageRootKey, directory } = at;
    workerTimings.count('discovery.probe');
    const version = this._index.version(storageRootKey, directory);
    try {
      await provider.refresh?.([directory]);
    } catch {
      return 'unknown';
    }
    const [manifestResult, identityResult] = await Promise.allSettled([
      provider.readFile(`${directory}/tau.json`),
      provider.readFile(`${directory}/${projectIdentityPath}`),
    ]);
    if (manifestResult.status === 'rejected') {
      if (!isNotFoundError(manifestResult.reason)) {
        return 'unknown';
      }
      /* Gone, not a project, adoptable, or a removal interrupted after its manifest: no copy. */
      this._contradicted(storageRootKey, directory, (reading) => reading.kind !== 'identified');
      return 'vacant';
    }
    const manifest = manifestResult.value;
    const legacy = convertLegacyProjectManifestBytes(manifest);
    const legacyId = legacy.success ? legacy.data.projectId : undefined;
    if (identityResult.status === 'rejected') {
      if (!isNotFoundError(identityResult.reason)) {
        return 'unknown';
      }
      /* No record: a legacy manifest carries its id; a modern one would be minted a new id, never this one. */
      this._contradicted(
        storageRootKey,
        directory,
        (reading) => reading.kind !== 'identified' || reading.projectId === legacyId,
      );
      return legacyId === projectId ? 'held' : 'vacant-declared';
    }
    let found: string;
    try {
      found = parseProjectIdentityBytes(identityResult.value).projectId;
    } catch {
      this._contradicted(storageRootKey, directory, (reading) => reading.kind !== 'identified');
      return 'vacant-declared';
    }
    const read = readProjectManifestBytes(manifest);
    if (found !== projectId || (!read.success && legacyId === undefined)) {
      this._contradicted(
        storageRootKey,
        directory,
        (reading) => reading.kind !== 'identified' || (reading.projectId === found && found !== projectId),
      );
      return 'vacant-declared';
    }
    /* Installed only under a name the root's listing holds exactly: on a volume that folds case, a locator spelled
     * another way reads a listed directory's bytes, and installing them would list it twice (review nit). */
    if (read.success && this._index.hasName(storageRootKey, directory)) {
      this._index.install(storageRootKey, directory, {
        version,
        reading: {
          kind: 'identified',
          projectId,
          manifest: read.data,
          ...(read.issue === undefined ? {} : { issue: read.issue }),
        },
        determined: true,
      });
    } else {
      this._contradicted(storageRootKey, directory, (reading) => reading.kind === 'identified');
    }
    return 'held';
  }

  /**
   * Which other directories still hold the id, read under the hold of `project:<id>` the caller has (fast-path FW3,
   * step 5): the known locations are probed, and only when none holds the id and none was unreadable does the identity
   * sweep decide; what it finds is probed in turn, so a husk is never named (review m1). A location that could not be
   * read, or a sweep that finds the id only in husks, proves nothing either way, so the answer is then `unknown`.
   *
   * @param projectId - The id.
   * @param targets - Its other known locations.
   * @param leftOut - The deleted directory, and the locations under a pending delete.
   * @returns The directories read holding the id, or why none is known to.
   */
  private async _remaining(
    projectId: ProjectId,
    targets: readonly ProbeTarget[],
    leftOut: Readonly<{ target: PhysicalDirectory; excluded: ReadonlySet<string> }>,
  ): Promise<Readonly<{ remaining: readonly ProjectLocator[]; absence?: 'absent' | 'unknown' }>> {
    const probed = await this._probe(projectId, targets);
    const held = probed.filter((location) => location.status === 'held').map((location) => location.locator);
    if (held.length > 0) {
      return { remaining: held };
    }
    if (probed.some((location) => location.status === 'unknown')) {
      return { remaining: [], absence: 'unknown' };
    }
    const swept = await this._sweptCopies(projectId, { except: leftOut.target, excluded: leftOut.excluded, probed });
    if (swept.held.length > 0) {
      return { remaining: swept.held.map((location) => location.locator) };
    }
    return { remaining: [], absence: swept.unknown || swept.present ? 'unknown' : 'absent' };
  }

  /**
   * The copies that let a delete waive the Trash, proven now under the hold of `project:<id>` the caller has (fast-path
   * FW3, copy proof held through the journal): the known locations other than the target, probed; and when none holds
   * the id (after a reload the index knows none), the identity sweep's directories other than the target, each probed in
   * turn, since only a directory read whole proves a copy. A held location counts only when a fresh listing of its root
   * names it exactly and it is not the target under another spelling (review M1): on a volume that folds case, a
   * locator spelled differently reads the target's own files. Nor is it the target under another name (review B1): a
   * link to the target, or the target reached through a root that is one folder with its own. `held` names the copies; otherwise `absent`, or `unknown`
   * with the locations that could not be read, which proves nothing.
   *
   * @param projectId - The id.
   * @param targets - Its other known locations.
   * @param leftOut - The target, which neither the sweep nor a probe counts, and the locations under a pending delete.
   * @returns The copies proven, or why none is.
   */
  private async _survivors(
    projectId: ProjectId,
    targets: readonly ProbeTarget[],
    leftOut: Readonly<{ target: PhysicalDirectory; excluded: ReadonlySet<string>; leftOutNominated: boolean }>,
  ): Promise<
    Readonly<
      | { status: 'held'; locators: readonly ProjectLocator[] }
      | { status: 'absent' | 'unknown'; unavailable: readonly ProjectLocator[] }
    >
  > {
    const { target, excluded } = leftOut;
    const probed = await this._probe(projectId, targets);
    const unreadable = probed.filter((location) => location.status === 'unknown').map((location) => location.locator);
    let unknown = unreadable.length > 0 || leftOut.leftOutNominated;
    /* Only a held copy in the target's own root can be the target under another spelling (review M1); one in another
     * root needs no listing (review budget). */
    const listed = await this._listedExactly(
      probed.filter(
        (location) => location.status === 'held' && location.locator.storageRootKey === target.storageRootKey,
      ),
      target,
    );
    unreadable.push(...listed.unreadable);
    unknown ||= listed.unreadable.length > 0;
    /* A held location that is the target reached by another name is the target: never a copy (review B1). */
    const besides = await this._otherFolders(
      [
        ...probed
          .filter((location) => location.status === 'held' && location.locator.storageRootKey !== target.storageRootKey)
          .map((location) => location.locator),
        ...listed.held,
      ],
      { storageRootKey: target.storageRootKey, relativeDirectory: target.providerBasePath },
    );
    const { held } = besides;
    /* A folder that holds the target proves nothing, but it was read: it is not named to reconnect (review round 3). */
    unreadable.push(...besides.unreadable);
    unknown ||= besides.unreadable.length > 0 || besides.holders.length > 0;
    if (held.length === 0) {
      /* The sweep listed each root's names in this same hold, so what it finds needs no listing again; a name it
       * found is exact, and the target is left out of it by name, but not by another name, so that is checked too. */
      const swept = await this._sweptCopies(projectId, { except: target, excluded, probed });
      const sweptBesides = await this._otherFolders(
        swept.held.map((location) => location.locator),
        { storageRootKey: target.storageRootKey, relativeDirectory: target.providerBasePath },
      );
      held.push(...sweptBesides.held);
      /* A directory the sweep finds carrying the id that a probe cannot prove whole keeps the answer unknown. One with a
       * manifest (a clone whose declaration does not parse, tied to the id by its remote) is named so the person learns
       * which folder does (review round 2, m-c); a husk is not, since no reconnect makes it a copy (review round 3). */
      unreadable.push(
        ...swept.unreadable,
        ...swept.unproven.filter(({ status }) => status === 'vacant-declared').map(({ locator }) => locator),
        ...sweptBesides.unreadable,
      );
      unknown ||=
        swept.unknown ||
        swept.leftOut ||
        swept.unproven.length > 0 ||
        sweptBesides.unreadable.length > 0 ||
        sweptBesides.holders.length > 0;
    }
    if (held.length > 0) {
      return { status: 'held', locators: held };
    }
    return { status: unknown ? 'unknown' : 'absent', unavailable: unreadable };
  }

  /**
   * The directories the identity sweep finds carrying the id, other than `except`, the ones under a pending delete and
   * the ones already probed, each probed in turn: a husk (an identity record with no manifest) is not a copy (m1).
   *
   * @param projectId - The id.
   * @param leftOut - The target, the locations under a pending delete, and what was probed already.
   * @returns The held copies, the unreadable locations, the ones found carrying the id that no probe proves a copy, and
   *   whether the sweep itself could not answer.
   */
  private async _sweptCopies(
    projectId: ProjectId,
    leftOut: Readonly<{
      except: PhysicalDirectory;
      excluded: ReadonlySet<string>;
      probed: readonly ProbedLocation[];
    }>,
  ): Promise<
    Readonly<{
      held: ProbedLocation[];
      unreadable: ProjectLocator[];
      unproven: ProbedLocation[];
      unknown: boolean;
      present: boolean;
      leftOut: boolean;
    }>
  > {
    const { except, excluded, probed } = leftOut;
    const absence = await this.verifyAbsent(projectId, { alreadyLocked: true, except, lane: 'sweep' });
    if (absence.status !== 'present') {
      return {
        held: [],
        unreadable: [],
        unproven: [],
        unknown: absence.status === 'unknown',
        present: false,
        leftOut: false,
      };
    }
    const keyOf = (locator: Readonly<{ storageRootKey: string; relativeDirectory: string }>): string =>
      `${locator.storageRootKey}\0${locator.relativeDirectory}`;
    const probedKeys = new Set(probed.map(({ locator }) => keyOf(locator)));
    const swept = await this._probe(
      projectId,
      absence.locators
        .filter((locator) => !probedKeys.has(keyOf(locator)) && !excluded.has(keyOf(locator)))
        .map((locator) => ({
          storageRootKey: locator.storageRootKey,
          relativeDirectory: locator.relativeDirectory,
          locator,
        })),
    );
    return {
      held: swept.filter((location) => location.status === 'held'),
      unreadable: swept.filter((location) => location.status === 'unknown').map((location) => location.locator),
      unproven: swept.filter((location) => location.status === 'vacant' || location.status === 'vacant-declared'),
      unknown: false,
      present: true,
      leftOut: absence.locators.some((locator) => excluded.has(keyOf(locator))),
    };
  }

  /**
   * Keep the held locations a fresh listing of their root names exactly, and that are not the target under another
   * spelling (review M1). One listing per root involved; a root that cannot be listed proves none of its locations.
   *
   * @param held - The locations probes read holding the id.
   * @param target - The directory being deleted.
   * @returns The locations that stand, and those whose root could not be listed.
   */
  private async _listedExactly(
    held: readonly ProbedLocation[],
    target: PhysicalDirectory,
  ): Promise<Readonly<{ held: ProjectLocator[]; unreadable: ProjectLocator[] }>> {
    const roots = this._discoveryRoots();
    const byRoot = new Map<string, ProjectLocator[]>();
    for (const { locator } of held) {
      byRoot.set(locator.storageRootKey, [...(byRoot.get(locator.storageRootKey) ?? []), locator]);
    }
    const kept: ProjectLocator[] = [];
    const unreadable: ProjectLocator[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- One listing per root, one after another, as a pass reads them. */
    for (const [storageRootKey, locators] of byRoot) {
      const root = roots.find((candidate) => candidate.storageRootKey === storageRootKey);
      let names: string[] | Readonly<{ error: unknown }> = { error: new Error('The root is not configured.') };
      if (root !== undefined) {
        try {
          names = await this._listNames(await this._registry.getProvider(root.scope));
        } catch (error) {
          names = { error };
        }
      }
      if (!Array.isArray(names)) {
        unreadable.push(...locators);
        continue;
      }
      const listed = new Set(names);
      for (const locator of locators) {
        const isTarget =
          storageRootKey === target.storageRootKey &&
          foldPathSpelling(locator.relativeDirectory) === foldPathSpelling(target.providerBasePath);
        if (listed.has(locator.relativeDirectory) && !isTarget) {
          kept.push(locator);
        }
      }
    }
    /* oxlint-enable eslint/no-await-in-loop -- End of the listings. */
    return { held: kept, unreadable };
  }

  /**
   * Leave out the held locations that are the target itself reached by another name (review B1). On a disk host each
   * location's real path is compared with the target's: one call per location and one for the target, only for
   * locations already read holding the id, never per directory. A picked web folder has no link to follow, so there a
   * location is the target when its root is one folder with the target's (`isSameEntry`, no I/O) and its name folds to
   * the target's. A location whose real path, or the target's, cannot be read is not counted as a copy and is returned
   * as unreadable: unknown is never taken for another directory.
   *
   * @param held - The locations read holding the id.
   * @param target - The directory being removed, or that a probe leaves out.
   * @returns The locations that are other directories, those that could not be read or placed against the target, and
   *   those that hold the target, which cannot be told apart from it.
   */
  private async _otherFolders(
    held: readonly ProjectLocator[],
    target: Readonly<{ storageRootKey: string; relativeDirectory: string }>,
  ): Promise<Readonly<{ held: ProjectLocator[]; unreadable: ProjectLocator[]; holders: ProjectLocator[] }>> {
    if (held.length === 0) {
      return { held: [], unreadable: [], holders: [] };
    }
    const roots = this._discoveryRoots();
    const opened = new Map<
      string,
      Promise<Readonly<{ provider: FileSystemProvider; folder: RootFolder }> | undefined>
    >();
    const open = async (storageRootKey: string) => {
      let found = opened.get(storageRootKey);
      if (found === undefined) {
        const root = roots.find((candidate) => candidate.storageRootKey === storageRootKey);
        found = (async () => {
          if (root === undefined) {
            return undefined;
          }
          try {
            const provider = await this._registry.getProvider(root.scope);
            /* A root with no real paths is told apart by its folder alone, which reads nothing (a picked web folder's
             * handle); a disk root is compared by its entries' real paths instead. */
            const folder = provider.realPath === undefined ? await rootFolderOf(root.scope, provider) : undefined;
            return { provider, folder };
          } catch {
            return undefined;
          }
        })();
        opened.set(storageRootKey, found);
      }
      return found;
    };
    let targetReal: Promise<string | undefined> | undefined;
    const realOfTarget = async (provider: FileSystemProvider): Promise<string | undefined> => {
      targetReal ??= (async () => {
        try {
          return await provider.realPath?.(target.relativeDirectory);
        } catch {
          return undefined;
        }
      })();
      return targetReal;
    };
    const targetRoot = await open(target.storageRootKey);
    const verdicts = await Promise.all(
      held.map(async (locator): Promise<'other' | 'same' | 'unknown' | 'holds'> => {
        const at = await open(locator.storageRootKey);
        if (at === undefined || targetRoot === undefined) {
          return 'unknown';
        }
        if (at.provider.realPath !== undefined && targetRoot.provider.realPath !== undefined) {
          let real: string | undefined;
          try {
            real = await at.provider.realPath(locator.relativeDirectory);
          } catch {
            return 'unknown';
          }
          const own = await realOfTarget(targetRoot.provider);
          if (own === undefined) {
            return 'unknown';
          }
          /* A copy inside the target goes with it, so it is the target's (review round 2, B1-nested); one that holds the
           * target cannot be told apart from it, and proves nothing. */
          if (real === own || isInsideRealPath(real, own)) {
            return 'same';
          }
          return isInsideRealPath(own, real) ? 'holds' : 'other';
        }
        if (at.provider.realPath !== undefined || targetRoot.provider.realPath !== undefined) {
          /* A disk root and a browser engine never share a folder. */
          return 'other';
        }
        const sameName = foldPathSpelling(locator.relativeDirectory) === foldPathSpelling(target.relativeDirectory);
        const sameRoot =
          locator.storageRootKey === target.storageRootKey ||
          this._aliasRoots.get(locator.storageRootKey) === target.storageRootKey ||
          this._aliasRoots.get(target.storageRootKey) === locator.storageRootKey ||
          (await isSameRootFolder(at.folder, targetRoot.folder));
        if (sameRoot) {
          return sameName ? 'same' : 'other';
        }
        /* Two picked folders may nest (review round 2, B1-nested): a copy whose root is inside the target is the
         * target's; one that holds the target's root under the copy proves nothing, nor does a pair the browser cannot
         * place. A root with no handle (Home's engine, memory) is never inside a picked folder. */
        if (at.folder === undefined || targetRoot.folder === undefined) {
          return 'other';
        }
        const down = await resolveRootFolder(targetRoot.folder, at.folder);
        const up = down === 'unknown' ? down : await resolveRootFolder(at.folder, targetRoot.folder);
        if (down === 'unknown' || up === 'unknown') {
          return 'unknown';
        }
        const under = (path: readonly string[] | 'outside', directory: string): boolean =>
          path !== 'outside' && path.length > 0 && foldPathSpelling(path[0] ?? '') === foldPathSpelling(directory);
        if (under(down, target.relativeDirectory) || (down !== 'outside' && down.length === 0 && sameName)) {
          return 'same';
        }
        return under(up, locator.relativeDirectory) ? 'holds' : 'other';
      }),
    );
    return {
      held: held.filter((_, index) => verdicts[index] === 'other'),
      unreadable: held.filter((_, index) => verdicts[index] === 'unknown'),
      holders: held.filter((_, index) => verdicts[index] === 'holds'),
    };
  }

  /**
   * A probe's answers with the held locations that are `except` reached by another name left out, and those that
   * cannot be told apart from it answered `unknown` (review B1).
   *
   * @param probed - Each location's answer.
   * @param except - The directory the probe leaves out.
   * @returns The answers.
   */
  private async _besidesTarget(
    probed: readonly ProjectProbeLocation[],
    except: Readonly<{ storageRootKey: string; relativeDirectory: string }>,
  ): Promise<ProjectProbeLocation[]> {
    const { held, unreadable, holders } = await this._otherFolders(
      probed.filter((location) => location.status === 'held').map((location) => location.locator),
      except,
    );
    return probed.flatMap((location): ProjectProbeLocation[] => {
      if (location.status !== 'held' || held.includes(location.locator)) {
        return [location];
      }
      return unreadable.includes(location.locator) || holders.includes(location.locator)
        ? [{ locator: location.locator, status: 'unknown' }]
        : [];
    });
  }

  /**
   * What a directory with no manifest is to a removal of `projectId` (fast-path FW3; review M2): the removal takes the
   * manifest first, so a directory whose identity record names the id is one this authority began removing, whatever
   * else it still holds, and the record with the journal row for this exact directory is the proof a replay finishes it
   * on (`finish`). One holding nothing, or nothing but an empty state directory, names no id (`empty`). Anything else,
   * a `.tau` that is a file included, is not provably the id's (`foreign`). Names compare folded, as the removal's own
   * clear does.
   *
   * @param provider - The directory's root's provider.
   * @param path - The directory.
   * @param projectId - The id the removal was for.
   * @returns `finish` with the identity bytes, `empty` or `foreign`.
   */
  private async _interruptedRemoval(
    provider: FileSystemProvider,
    path: string,
    projectId: ProjectId,
  ): Promise<Readonly<{ kind: 'finish'; identity: Uint8Array<ArrayBuffer> } | { kind: 'empty' | 'foreign' }>> {
    const fold = (name: string): string => name.toLowerCase();
    const entries = await readDirectoryEntries(provider, path);
    const state = entries.find((entry) => fold(entry.name) === '.tau');
    if (state === undefined) {
      return { kind: entries.length === 0 ? 'empty' : 'foreign' };
    }
    if (state.kind !== 'dir') {
      return { kind: 'foreign' };
    }
    let identity: Uint8Array<ArrayBuffer> | undefined;
    try {
      identity = await provider.readFile(joinRelativePath(path, projectIdentityPath));
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
    }
    if (identity !== undefined) {
      try {
        return parseProjectIdentityBytes(identity).projectId === projectId
          ? { kind: 'finish', identity }
          : { kind: 'foreign' };
      } catch {
        return { kind: 'foreign' };
      }
    }
    const inside = await readDirectoryEntries(provider, joinRelativePath(path, state.name));
    return { kind: entries.length === 1 && inside.length === 0 ? 'empty' : 'foreign' };
  }

  /**
   * Remove a directory that holds nothing, or nothing but an empty state directory.
   *
   * @param provider - The directory's root's provider.
   * @param path - The directory.
   */
  private async _removeHusk(provider: FileSystemProvider, path: string): Promise<void> {
    const entries = await readDirectoryEntries(provider, path);
    /* Under the delete's exclusive physical token on the directory, so a prefix scope, not an unscoped one. */
    await withWriteScope(provider, { paths: [], prefixes: [path], origin: 'remove-root' }, async () => {
      await Promise.all(entries.map(async (entry) => provider.rmdir(joinRelativePath(path, entry.name))));
      await provider.rmdir(path);
    });
  }

  /**
   * An authority read of a directory found what `consistent` says the index's entry should be, or not: an entry it
   * contradicts is dirty and the root's names unlisted, so the next pass reads it again (A2 i).
   */
  private _contradicted(
    storageRootKey: string,
    directory: string,
    consistent: (reading: ProjectDirectoryReading) => boolean,
  ): void {
    const name = directory.split('/')[0] ?? directory;
    const entry = this._index.entry(storageRootKey, name);
    if (entry !== undefined && !consistent(entry.reading)) {
      this._index.note(storageRootKey, ['', name]);
    }
  }

  private async _readIdentity(authority: DirectoryAuthority): Promise<ProjectIdentityRecord | undefined> {
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await authority.provider.readFile(`${authority.directory}/${projectIdentityPath}`);
    } catch (error) {
      if (isNotFoundError(error)) {
        return undefined;
      }
      throw error;
    }
    try {
      return parseProjectIdentityBytes(bytes);
    } catch (error) {
      throw Object.assign(new Error(`Invalid project identity: ${errorMessage(error)}`), { code: 'IDENTITY_INVALID' });
    }
  }

  private async _resolveIdentity(
    input: DirectoryAuthority & {
      readonly preferredProjectId?: ProjectId;
      readonly initialIdentity?: { readonly record: ProjectIdentityRecord | undefined };
      readonly manifestBytes?: Uint8Array<ArrayBuffer>;
      readonly alreadyLocked?: boolean;
      readonly signal?: AbortSignal;
    },
  ): Promise<ProjectIdentityResult> {
    if (input.initialIdentity?.record !== undefined) {
      return this._observedIdentityResolver.resolve({
        locationKey: `${input.storageRootKey}:${input.directory}`,
        mode: 'read',
        initialIdentity: input.initialIdentity,
        ...(input.preferredProjectId === undefined ? {} : { preferredProjectId: input.preferredProjectId }),
      });
    }
    const signal =
      input.signal === undefined ? this._lifetime.signal : AbortSignal.any([this._lifetime.signal, input.signal]);
    if (signal.aborted) {
      return { status: 'failed', message: 'Project identity resolution was canceled.' };
    }
    const actor = createProjectIdentityActor({
      input: {
        locationKey: `${input.storageRootKey}:${input.directory}`,
        mode: 'ensure',
        ...(input.preferredProjectId === undefined ? {} : { preferredProjectId: input.preferredProjectId }),
        ...(input.initialIdentity === undefined ? {} : { initialIdentity: input.initialIdentity }),
      },
      actors: {
        readIdentity: createAsyncLogic<ProjectIdentityRecord | undefined, { locationKey: string }>({
          run: async ({ signal }) => {
            const identity = await this._readIdentity(input);
            signal.throwIfAborted();
            return identity;
          },
        }),
        mintIdentity: createAsyncLogic<string, { locationKey: string }>({
          run: async ({ signal }) => {
            signal.throwIfAborted();
            return generatePrefixedId(idPrefix.project);
          },
        }),
        initializeIdentity: createAsyncLogic<ProjectIdentityRecord, InitializeProjectIdentityInput>({
          run: async ({ input: candidate, signal }) => {
            const record: ProjectIdentityRecord = { version: 1, projectId: projectIdSchema.parse(candidate.projectId) };
            const path = `${input.directory}/${projectIdentityPath}`;
            const result = await this._checkedWrite({
              ...input,
              projectId: candidate.projectId,
              path,
              data: serializeProjectIdentity(record),
              preconditions: [
                { path, expected: null },
                ...(input.manifestBytes === undefined
                  ? []
                  : [{ path: `${input.directory}/tau.json`, expected: input.manifestBytes }]),
              ],
              signal,
            });
            signal.throwIfAborted();
            if (result.status === 'applied') {
              return record;
            }
            const winner = await this._readIdentity(input);
            signal.throwIfAborted();
            if (winner === undefined) {
              throw new Error(
                'The project declaration changed while its identity was being initialized. Retry discovery.',
              );
            }
            return winner;
          },
        }),
      },
    });
    const cancel = (): void => {
      actor.send({ type: 'cancel' });
    };
    signal.addEventListener('abort', cancel, { once: true });
    actor.start();
    try {
      return await toPromise(actor);
    } finally {
      signal.removeEventListener('abort', cancel);
      actor.stop();
    }
  }

  private async _checkedWrite(
    input: DirectoryAuthority & {
      readonly projectId: ProjectId;
      readonly path: string;
      readonly data: Uint8Array<ArrayBuffer>;
      readonly preconditions: readonly FileWritePrecondition[];
      readonly alreadyLocked?: boolean;
      readonly signal: AbortSignal;
    },
  ): Promise<CheckedFileWriteResult> {
    const physicalLock = `${input.storageRootKey}:${input.directory}`;
    const run = async (): Promise<CheckedFileWriteResult> => {
      input.signal.throwIfAborted();
      if (!input.provider.capabilities.writable) {
        throw new Error('Project identity persistence is unavailable on this read-only storage.');
      }
      /* A scope naming the path, under the lock this write holds: the directory lock (cross-tab, or the caller's when
       * `alreadyLocked`) for the compare below; with the provider's own `writeFileChecked`, only the in-tab queue (or
       * the caller's locks) plus the provider's fence. Origin `edit` (the writer table). The identity record is outside
       * the versioned tree by the path rule; a converted manifest's `tau.json` is not. */
      const scope = { paths: [input.path] };
      const { writeFileChecked } = input.provider;
      if (writeFileChecked !== undefined) {
        return withWriteScope(input.provider, scope, async () =>
          writeFileChecked.call(input.provider, {
            path: input.path,
            data: input.data,
            preconditions: input.preconditions,
          }),
        );
      }
      const conflicts = [];
      for (const precondition of input.preconditions) {
        let actual: Exclude<FileWritePrecondition['expected'], string>;
        try {
          // oxlint-disable-next-line no-await-in-loop -- Compare every expected byte under the held physical lock.
          actual = await input.provider.readFile(precondition.path);
        } catch (error) {
          if (!isNotFoundError(error)) {
            throw error;
          }
          actual = null;
        }
        const expected =
          typeof precondition.expected === 'string'
            ? new TextEncoder().encode(precondition.expected)
            : precondition.expected;
        const matches =
          actual === null
            ? expected === null
            : actual.byteLength === expected?.byteLength && actual.every((byte, index) => byte === expected[index]);
        if (!matches) {
          conflicts.push({ path: precondition.path, actual });
        }
      }
      if (conflicts.length > 0) {
        return { status: 'conflict', conflicts };
      }
      input.signal.throwIfAborted();
      await withWriteScope(input.provider, scope, async () => input.provider.writeFile(input.path, input.data));
      return { status: 'applied', content: input.data };
    };
    const locked = async (): Promise<CheckedFileWriteResult> =>
      input.alreadyLocked === true ? run() : this._resourceQueue.queueForMany([physicalLock], run);
    // Native checked writes own their authority fence. Browser providers without
    // that primitive require Web Locks; best-effort exclusion is insufficient.
    const result =
      input.provider.writeFileChecked === undefined
        ? await this._crossTabCoordinator.withRequiredLocks(input.alreadyLocked === true ? [] : [physicalLock], locked)
        : await locked();
    if (result.status === 'applied') {
      const relativePath = input.path.slice(input.directory.length + 1);
      /* An identity write names the path under each route staged on its directory (W7): a working copy's route is its
       * row's key, which the project id does not spell. A directory no route binds yet names its migrated route. */
      const routes = this._routesAt?.(input.storageRootKey, input.directory) ?? [];
      const logicalPaths = (routes.length === 0 ? [projectRoute(migratedWorkingCopyId(input.projectId))] : routes).map(
        (route) => `${route}/${relativePath}`,
      );
      for (const logicalPath of logicalPaths) {
        this._projectIndexes.invalidate(logicalPath);
      }
      if (input.alreadyLocked !== true) {
        for (const logicalPath of logicalPaths) {
          this._pipeline.emitChangeEvent({ type: 'fileWritten', path: logicalPath, backend: input.scope.backend });
        }
        this._crossTabCoordinator.notifyChanges([
          { type: 'directory-change', path: '/', authority: this._scopedPhysicalAuthority(input.scope, '') },
          namedDirectoryFact(input.storageRootKey, input.path),
        ]);
      }
    }
    return result;
  }

  private async _readProjectDirectory(authority: DirectoryAuthority): Promise<ProjectDirectoryReading> {
    const { reading } = await this._readDirectory(authority);
    return reading;
  }

  /**
   * Read what one directory holds, and whether the bytes determined it (A2 g): a read that failed with anything but
   * not-found, a listing that threw, an identity that could not be read or established, or a conversion that raced is
   * uncertainty, and the index keeps the directory dirty so the next pass reads it again.
   */
  private async _readDirectory(authority: DirectoryAuthority): Promise<DirectoryRead> {
    const { provider, directory } = authority;
    /* What a read leads to under the identity's locks (an identity established, a legacy declaration converted) is made
     * on the interactive provider: a lane only orders reads, and must never stretch a lock (FW4 review m4). */
    const exact = { ...authority, provider: this._registry.inLane(provider, 'interactive') };
    workerTimings.count('discovery.directoryRead');
    const [manifestResult, identityResult] = await Promise.allSettled([
      provider.readFile(`${directory}/tau.json`),
      this._readIdentity(authority),
    ]);
    if (manifestResult.status === 'rejected') {
      if (!isNotFoundError(manifestResult.reason)) {
        return {
          reading: {
            kind: 'invalid',
            issue: { code: 'manifest-unreadable', message: errorMessage(manifestResult.reason) },
          },
          determined: false,
        };
      }
      workerTimings.count('discovery.listing');
      let entries: Awaited<ReturnType<typeof readDirectoryEntries>>;
      try {
        entries = await readDirectoryEntries(provider, directory);
      } catch (error) {
        /* Gone is a fact; any other failure of the listing is uncertainty, not a directory with no project. */
        return { reading: { kind: 'not-a-project' }, determined: isNotFoundError(error) };
      }
      if (!entries.some((entry) => entry.kind === 'dir' && entry.name === '.tau')) {
        return { reading: { kind: 'not-a-project' }, determined: true };
      }
      const mainFile = entries
        .filter((entry) => entry.kind === 'file' && /^main\.[^.]+$/.test(entry.name))
        .map((entry) => entry.name)
        .sort()[0];
      return {
        determined: true,
        reading: {
          kind: 'adoptable',
          manifest: {
            $schema: projectManifestSchemaUrl,
            name: basenameOf(directory),
            description: '',
            tags: [],
            assets: { main: { entryPath: mainFile ?? 'main.ts' } },
          },
          issue: { code: 'manifest-missing' },
        },
      };
    }
    if (identityResult.status === 'rejected') {
      const error: unknown = identityResult.reason;
      const invalid =
        typeof error === 'object' && error !== null && 'code' in error && error.code === 'IDENTITY_INVALID';
      return {
        reading: {
          kind: 'invalid',
          issue: { code: invalid ? 'identity-invalid' : 'identity-unavailable', message: errorMessage(error) },
        },
        determined: invalid,
      };
    }
    const bytes = manifestResult.value;
    const read = readProjectManifestBytes(bytes);
    const legacy = read.success ? undefined : convertLegacyProjectManifestBytes(bytes);
    if (legacy?.success === true) {
      const { projectId, manifest } = legacy.data;
      const nextBytes = serializeProjectManifest(manifest);
      const actor = createProjectManifestConversionActor({
        input: { projectId },
        actors: {
          establishIdentity: createAsyncLogic<ProjectIdentityResult, ProjectManifestConversionInput>({
            run: async ({ input, signal }) => {
              const result = await this._resolveIdentity({
                ...exact,
                preferredProjectId: input.projectId,
                initialIdentity: { record: identityResult.value },
                manifestBytes: bytes,
                signal,
              });
              signal.throwIfAborted();
              return result;
            },
          }),
          replaceManifest: createAsyncLogic<'converted' | 'unchanged' | 'conflict', ProjectManifestConversionInput>({
            run: async ({ input, signal }) => {
              const identityBytes = await exact.provider.readFile(`${directory}/${projectIdentityPath}`);
              signal.throwIfAborted();
              if (parseProjectIdentityBytes(identityBytes).projectId !== input.projectId) {
                return 'conflict';
              }
              const result = await this._checkedWrite({
                ...exact,
                projectId: input.projectId,
                path: `${directory}/tau.json`,
                data: nextBytes,
                preconditions: [
                  { path: `${directory}/tau.json`, expected: bytes },
                  { path: `${directory}/${projectIdentityPath}`, expected: identityBytes },
                ],
                signal,
              });
              signal.throwIfAborted();
              if (result.status === 'applied') {
                return 'converted';
              }
              // A failed precondition can be an identity replacement even when
              // another writer already published the same declaration bytes.
              return result.status === 'unchanged' ? 'unchanged' : 'conflict';
            },
          }),
        },
      });
      const cancel = (): void => {
        actor.send({ type: 'cancel' });
      };
      this._lifetime.signal.addEventListener('abort', cancel, { once: true });
      actor.start();
      if (this._lifetime.signal.aborted) {
        cancel();
      }
      try {
        const result = await toPromise(actor);
        if (result.status === 'converted' || result.status === 'unchanged') {
          return { reading: { kind: 'identified', projectId, manifest }, determined: true };
        }
        if (
          result.status === 'conflict' &&
          identityResult.value !== undefined &&
          identityResult.value.projectId !== projectId
        ) {
          return {
            reading: {
              kind: 'invalid',
              issue: {
                code: 'identity-conflict',
                expectedProjectId: projectId,
                actualProjectId: identityResult.value.projectId,
              },
            },
            determined: true,
          };
        }
        return {
          reading: {
            kind: 'invalid',
            issue: {
              code: 'identity-unavailable',
              message:
                result.status === 'failed'
                  ? result.message
                  : 'Project declaration changed during conversion. Retry discovery.',
            },
          },
          determined: false,
        };
      } finally {
        this._lifetime.signal.removeEventListener('abort', cancel);
        actor.stop();
      }
    }
    if (!read.success) {
      return { reading: { kind: 'invalid', issue: read.issue }, determined: true };
    }
    if (
      identityResult.value === undefined &&
      (read.issue?.code === 'manifest-invalid-json' || read.issue?.code === 'manifest-unknown-schema')
    ) {
      return { reading: { kind: 'invalid', issue: read.issue }, determined: true };
    }
    /* A missing identity record takes back the id the repository's own remote names (OQ11), through the same write
     * that would otherwise record a fresh one. A config that cannot be read decides nothing: no id is written. */
    const restored = identityResult.value === undefined ? await this._remoteIdentity(provider, directory) : undefined;
    if (restored === unknownIdentity) {
      return {
        reading: {
          kind: 'invalid',
          issue: { code: 'identity-unavailable', message: 'The repository configuration could not be read.' },
        },
        determined: false,
      };
    }
    const identity = await this._resolveIdentity({
      ...exact,
      initialIdentity: { record: identityResult.value },
      manifestBytes: bytes,
      ...(restored === undefined ? {} : { preferredProjectId: projectIdSchema.parse(restored) }),
    });
    switch (identity.status) {
      case 'resolved': {
        return {
          reading: {
            kind: 'identified',
            projectId: identity.projectId,
            manifest: read.data,
            ...(read.issue === undefined ? {} : { issue: read.issue }),
          },
          determined: true,
        };
      }
      case 'conflict': {
        return {
          reading: {
            kind: 'invalid',
            issue: {
              code: 'identity-conflict',
              expectedProjectId: identity.expectedProjectId,
              actualProjectId: identity.actualProjectId,
            },
          },
          determined: true,
        };
      }
      case 'failed': {
        return {
          reading: { kind: 'invalid', issue: { code: 'identity-unavailable', message: identity.message } },
          determined: false,
        };
      }
      case 'missing': {
        return {
          reading: {
            kind: 'invalid',
            issue: { code: 'identity-unavailable', message: 'Project identity has not been persisted.' },
          },
          determined: false,
        };
      }
    }
  }

  private _validatePendingProjectCommit(input: CommitPendingProjectDirectoryInput): {
    path: string;
    files: Array<readonly [string, { readonly content: Uint8Array<ArrayBuffer>; readonly mode?: '100644' | '100755' }]>;
    manifest: Uint8Array<ArrayBuffer>;
    scope: StorageRootConfig;
    storageRootKey: string;
    projectId: ProjectId;
    routeId: WorkingCopyId | undefined;
    staging: { readonly operationId: string } | undefined;
  } {
    const parsedInput = pendingProjectCommitInputSchema.safeParse(input);
    if (!parsedInput.success) {
      throw new TypeError(parsedInput.error.issues[0]?.message ?? 'Pending project commit input is invalid');
    }
    const manifest = new Uint8Array(parsedInput.data.manifest);
    const parsedManifest = parseProjectManifestBytes(manifest);
    if (!parsedManifest.success) {
      throw new TypeError('Pending project commit manifest is invalid');
    }
    const { projectId } = parsedInput.data;
    const scope: StorageRootConfig = { ...parsedInput.data.scope };
    const storageRootKey = this._registry.resolveStorageRootKey(scope);
    const path = parsedInput.data.providerBasePath;
    const files: Array<
      readonly [string, { readonly content: Uint8Array<ArrayBuffer>; readonly mode?: '100644' | '100755' }]
    > = [];
    for (const [relativePath, { content, mode }] of Object.entries(parsedInput.data.files)) {
      const ownedContent = new Uint8Array(content);
      files.push([relativePath, { content: ownedContent, ...(mode === undefined ? {} : { mode }) }]);
    }

    return {
      path,
      files: files.sort(([left], [right]) => left.localeCompare(right)),
      manifest,
      scope,
      storageRootKey,
      projectId,
      routeId: parsedInput.data.routeId,
      staging: parsedInput.data.staging,
    };
  }

  /**
   * Remove an import's staging once its project is whole. The project does
   * not depend on it, so a removal that fails is left to the next sweep,
   * which finds it owned by nothing (W7). The staging is guarded by the
   * import's lease, not the commit's lock set, so the removal is unscoped.
   */
  private async _removeStaging(provider: FileSystemProvider, operationId: string): Promise<void> {
    const directory = importStagingDirectory(operationId);
    try {
      if (!(await provider.exists(directory))) {
        return;
      }
      const receipts = await this._stagingApply(provider)([
        { op: 'delete', path: directory, kind: 'dir', recursive: true },
      ]);
      const failure = receipts.find(({ outcome }) => outcome !== 'applied');
      if (failure !== undefined) {
        console.warn(`[ProjectDirectories] The staging ${directory} is left for the sweep.`, failure.error);
      }
    } catch (error) {
      console.warn(`[ProjectDirectories] The staging ${directory} is left for the sweep.`, error);
    }
  }

  /**
   * Put a staged import's files in the project. Staged under `tree/` (where a
   * move is a metadata operation) they move, as bounded changesets: every
   * directory first, then the moves. Written in place (where a move would
   * copy) they are already there, and each is checked by its size, except
   * those under `.tau`, which wait in `tree/` and move in here, so the pending
   * folder never looks adoptable. No byte is written again either way, beyond
   * those few `.tau` files a copying rename writes twice (I2, I3). Replay-safe: an entry no longer in
   * staging was moved by an earlier attempt, and must be at the target with
   * its recorded size.
   *
   * @returns The entries the project now holds from the import, with their facts.
   */
  private async _placeStagedImport(input: {
    readonly provider: FileSystemProvider;
    readonly staged: StagedImport;
    readonly target: string;
    readonly written: ReadonlySet<string>;
  }): Promise<StagedImportEntry[]> {
    const { provider, staged, target, written } = input;
    const entries = staged.entries.filter((entry) => !written.has(entry.path));
    /* The ledger is on disk, so its paths are held to the rules `files` is held to, in every spelling. */
    for (const { path } of entries) {
      if (!isSafeRelativePath(path) || isReservedImportPath(path)) {
        throw new TypeError(`A staged import path is not a project file: ${path}`);
      }
    }
    /* One write scope for the placement's paths (the writer table): its folders, moves and modes are marked once, and
     * its record's read-back writes their rows. */
    const placed = new Set<string>();
    for (const { path } of entries) {
      placed.add(`${target}/${path}`);
      for (let slash = path.lastIndexOf('/'); slash > 0; slash = path.lastIndexOf('/', slash - 1)) {
        placed.add(`${target}/${path.slice(0, slash)}`);
      }
    }
    /* Written in place, all but `.tau` is already there; `.tau` (and, staged to move, everything) moves from `tree/`. */
    const moves = staged.inPlace === undefined ? entries : entries.filter(({ path }) => isTauControlPath(path));
    const fixed = staged.inPlace === undefined ? [] : entries.filter(({ path }) => !isTauControlPath(path));
    const tree = `${staged.directory}/tree`;
    const present = await mapConcurrent(moves, directoryConcurrency, async (entry) =>
      provider.exists(`${tree}/${entry.path}`),
    );
    /* The staging's ids for the files this scope moves into place, its sole writes (E1b, ruling 22), so the record puts
     * them in their rows and a trusted root takes them unread. An entry an earlier attempt moved, or one written in
     * place, is not written here: its row carries no ids, so it is measured. A scope that throws records nothing. */
    const ids: Record<string, RowIds> = {};
    for (const [index, entry] of moves.entries()) {
      if (present[index] === true) {
        ids[`${target}/${entry.path}`.replaceAll(/^\/+|\/+$/gu, '')] = {
          blobOid: entry.facts.blobOid,
          sha256: entry.facts.sha256,
        };
      }
    }
    return withWriteScope(provider, { paths: [...placed], [entryIdsKey]: ids }, async () => {
      const isAt = async (entry: StagedImportEntry): Promise<boolean> => {
        const stat = await provider.stat(`${target}/${entry.path}`).catch(() => undefined);
        return stat?.type === 'file' && stat.size === entry.size;
      };
      const missing = (entry: StagedImportEntry): Error => new Error(`A staged import entry is missing: ${entry.path}`);
      if (moves.length > 0) {
        const directories = new Set<string>();
        for (const { path } of moves) {
          const slash = path.lastIndexOf('/');
          if (slash > 0) {
            directories.add(path.slice(0, slash));
          }
        }
        /* Only the deepest folders: a recursive mkdir makes every ancestor. */
        const ancestors = new Set<string>();
        for (const directory of directories) {
          for (let slash = directory.indexOf('/'); slash > 0; slash = directory.indexOf('/', slash + 1)) {
            ancestors.add(directory.slice(0, slash));
          }
        }
        const leaves = [...directories].filter((directory) => !ancestors.has(directory));
        const settle = async (batch: readonly BatchEntry[], what: string): Promise<void> => {
          const receipts = await this._pipeline.applyUnlocked(provider, batch, { scoped: true });
          const failure = receipts.find(({ outcome }) => outcome !== 'applied');
          if (failure !== undefined) {
            throw failure.error instanceof Error ? failure.error : new Error(`The staged import's ${what} failed.`);
          }
        };
        await settle(
          leaves.map((directory) => ({ op: 'mkdir', path: `${target}/${directory}`, recursive: true })),
          'folders',
        );
        const moving: StagedImportEntry[] = [];
        const moved: StagedImportEntry[] = [];
        for (const [index, entry] of moves.entries()) {
          (present[index] === true ? moving : moved).push(entry);
        }
        await settle(
          moving.map((entry) => ({
            op: 'move',
            from: `${tree}/${entry.path}`,
            to: `${target}/${entry.path}`,
            replace: true,
          })),
          'moves',
        );
        const arrived = await mapConcurrent(moved, directoryConcurrency, isAt);
        const lost = moved.find((_, index) => arrived[index] !== true);
        if (lost !== undefined) {
          throw missing(lost);
        }
      }
      const inPlace = await mapConcurrent(fixed, directoryConcurrency, isAt);
      const absent = fixed.find((_, index) => inPlace[index] !== true);
      if (absent !== undefined) {
        throw missing(absent);
      }
      const executable = entries.filter((entry) => entry.mode === '100755');
      if (provider.setFileMode !== undefined) {
        await mapConcurrent(executable, directoryConcurrency, async (entry) =>
          provider.setFileMode?.(`${target}/${entry.path}`, '100755'),
        );
      }
      return entries;
    });
  }

  /**
   * The unlocked batch apply an import's staging writes through: unscoped for a batch only under the staging, scoped
   * for one that names a project directory, which its caller holds the lock of.
   *
   * @param provider - The storage root's provider.
   * @returns The apply.
   */
  private _stagingApply(provider: FileSystemProvider): ImportStagingPort['apply'] {
    return async (entries) => this._pipeline.applyUnlocked(provider, entries, { unscoped: onlyImportStaging(entries) });
  }

  private _scopedPhysicalAuthority(scope: WorkspaceScope, providerBasePath: string): PhysicalAuthority {
    return {
      storageRootKey: this._registry.resolveStorageRootKey(scope),
      providerBasePath: assertRootedPath(providerBasePath),
    };
  }

  private async _clearProjectDirectoryContents(provider: FileSystemProvider, directoryPath: string): Promise<void> {
    const stateDirectory = joinRelativePath(directoryPath, '.tau');
    const removal = async (entries: readonly string[], parent: string, kept: ReadonlySet<string>): Promise<void> => {
      const receipts = await this._pipeline.applyUnlocked(
        provider,
        entries
          .filter((entry) => !kept.has(entry.toLowerCase()))
          .map((entry) => ({ op: 'delete', path: joinRelativePath(parent, entry), recursive: true })),
      );
      const failure = receipts.find(({ outcome }) => outcome !== 'applied');
      if (failure !== undefined) {
        throw failure.error instanceof Error ? failure.error : new Error('Project directory removal failed.');
      }
    };
    /* The identity record stays until every sibling is gone: two batches, the state directory's last. */
    await removal(await provider.readdir(directoryPath), directoryPath, new Set(['tau.json', '.tau']));
    if (await provider.exists(stateDirectory)) {
      await removal(await provider.readdir(stateDirectory), stateDirectory, new Set(['project.json']));
    }
  }

  /**
   * Remove a verified project directory: the manifest first, then every entry but the identity record, then the
   * identity record and the directory (fast-path FW3; review M2). A directory under removal is therefore never listed or
   * held as a copy at any step, and a removal cut short leaves one whose identity record still names the id, which a
   * replay recognises and finishes. A failed step puts the identity record back if it went, never the manifest: a gutted
   * directory must not look whole again.
   *
   * @param input - The provider, the directory, and the identity bytes verified before it, if any.
   */
  private async _deleteProjectDirectory(input: {
    provider: FileSystemProvider;
    directoryPath: string;
    manifest?: Uint8Array<ArrayBuffer>;
    identity?: Uint8Array<ArrayBuffer>;
  }): Promise<void> {
    const { provider, directoryPath, manifest, identity } = input;
    const manifestPath = joinRelativePath(directoryPath, 'tau.json');
    const identityPath = joinRelativePath(directoryPath, projectIdentityPath);
    const stateDirectory = joinRelativePath(directoryPath, '.tau');
    /* The removal of the whole project, its restore of the identity record included, is one subtree: it drops the
     * root's rows and marks (origin `remove-root`). */
    await withWriteScope(provider, { paths: [], prefixes: [directoryPath], origin: 'remove-root' }, async () => {
      if (manifest !== undefined) {
        await provider.unlink(manifestPath);
      }
      try {
        await this._clearProjectDirectoryContents(provider, directoryPath);
        if (await provider.exists(identityPath)) {
          await provider.unlink(identityPath);
        }
        if (await provider.exists(stateDirectory)) {
          await provider.rmdir(stateDirectory);
        }
        await provider.rmdir(directoryPath);
      } catch (error) {
        try {
          if (
            identity !== undefined &&
            (await provider.exists(directoryPath)) &&
            !(await provider.exists(identityPath))
          ) {
            await provider.writeFile(identityPath, identity);
          }
        } catch {
          // Preserve the original removal failure; durable journal remains for retry.
        }
        throw error;
      }
    });
  }
}
