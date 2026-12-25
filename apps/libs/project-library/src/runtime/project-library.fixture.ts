/**
 * Fixtures for tests of the project library.
 *
 * - {@link createProjectListItemFixture}: a listed row with a freshly minted working-copy key, as every row created
 *   after the working-copies store upgrade has (project identity blueprint, OQ3), and {@link migratedProjectListItem}, the
 *   one row keyed by its project id, as a row that upgrade carries over is.
 * - {@link testRootFiles}: a root file facade (A4b), a fixed value a test can replace, as `rootFiles` publishes a new
 *   record client when its worker is replaced.
 * - {@link createLibraryProfile}: the 386-directory library of the project-library fast-path blueprint (FW0), with
 *   every full discovery read, directory re-read, targeted verification, identity sweep and file read the library asks
 *   of the authority counted, so a budget test can hold each mutation to its reads. Its authority keeps a discovery
 *   index as the filesystem's does (FW2): the first pass reads every directory, and a later one re-reads only the
 *   directories this authority's own writes marked. A commit and a delete install their own result, as the filesystem
 *   cost test measures; a change made behind the authority's back reaches no pass.
 */
import { operationIdSchema } from '@taucad/project-core/operation-id';
import type { OperationId } from '@taucad/project-core/operation-id';
import { Topic } from '@taucad/events';
import type { Chat } from '@taucad/chat';
import type {
  ProjectAbsence,
  ProjectDirectoryProbe,
  ProjectDirectoryProbeRequest,
  ProjectProbeLocation,
  ProjectDiscoveryEntry,
  ProjectDiscoveryResult,
  ProjectLocator,
  ProjectRouteKeys,
  ProjectRouteVerification,
  StorageRootConfig,
} from '@taucad/filesystem';
import { parseProjectManifestBytes, projectToManifest, serializeProjectManifest } from '@taucad/types';
import type { ProjectManifest } from '@taucad/types';
import { knownWorkingCopy } from '@taucad/files-ui/filesystem/working-copy-row';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { workspaceIdSchema } from '@taucad/project-core/workspace-id';
import type { WorkspaceId } from '@taucad/project-core/workspace-id';
import { generatePrefixedId, idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import type { ProjectLibraryRootFiles } from '#runtime/project-library.js';
import { resolveStorageRootKey } from '@taucad/filesystem/storage-root-key';
import { appMetaConfig } from '@taucad/ui-core/constants/meta.constants';
import type {
  ProjectLibraryRootFacade,
  ProjectManagerWorker,
  AppUiPreferences,
} from '#types/project-library-io.types.js';
import type {
  ProjectLibraryLocatorUpdate,
  ProjectLibraryState,
  ProjectListItem,
} from '#types/project-library.types.js';
import type { PendingProjectOperation, PendingProjectStorage } from '#types/pending-project-operation.types.js';
import type { ChatStorage } from '#types/chat-storage.types.js';
import { journaledProjectIdSchema } from '#types/journal-ids.js';

/* ------------------------------------------------------------------------------------------------------------------ */
/* Listed rows (project identity blueprint, OQ3). */

/** What a test says of a listed row: its project and name, and any other field it cares about. @public */
export type ProjectListItemFixtureInput = Readonly<{ projectId: ProjectId; name: string }> &
  Partial<Omit<ProjectListItem, '$schema' | 'id' | 'projectId' | 'name'>>;

const listItemFixture = (
  id: WorkingCopyId,
  projectId: ProjectId,
  { projectId: _projectId, ...row }: ProjectListItemFixtureInput,
): ProjectListItem => {
  const locator: ProjectLocator = {
    backend: 'indexeddb',
    storageRootKey: 'indexeddb:tau-',
    relativeDirectory: `/${projectId}`,
  };
  const tags: string[] = [];
  const project = {
    description: '',
    tags,
    assets: { main: { entryPath: 'main.ts' } },
    lastActivityAt: 0,
    locator,
    ...row,
  };
  return { ...project, ...projectToManifest(project), id, projectId };
};

/**
 * A listed row with a freshly minted working-copy key, distinct from every other row's, its project's other copies
 * included. Tests build rows with it, so code that reads `id` where it means `projectId` fails. The project id is
 * parsed by the caller, as a discovered one is.
 *
 * @param input - The row's project id, name and any other field.
 * @returns The row.
 * @public
 */
export const createProjectListItemFixture = (input: ProjectListItemFixtureInput): ProjectListItem =>
  listItemFixture(workingCopyIdSchema.parse(generatePrefixedId(idPrefix.workingCopy)), input.projectId, input);

const migratedProjectId = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'migrated'));

/** The one listed row keyed by its project id, as a row the working-copies store upgrade carries over is. @public */
export const migratedProjectListItem: ProjectListItem = listItemFixture(
  migratedWorkingCopyId(migratedProjectId),
  migratedProjectId,
  { projectId: migratedProjectId, name: 'Migrated' },
);

/**
 * A migrated row's library state, keyed by its project id (project identity blueprint OQ3, W5): what every library row
 * is until the working-copies store mints keys.
 *
 * @param projectId - The row's project id, a valid one.
 * @param fields - The row's other fields.
 * @returns The state.
 * @public
 */
export const migratedLibraryState = (
  projectId: string,
  fields: Omit<ProjectLibraryState, 'workingCopyId' | 'projectId'>,
): ProjectLibraryState => {
  /* A minted key a row this realm read holds names that row's copy (W7); any other key is a migrated row's id. */
  const known = knownWorkingCopy(projectId);
  if (known !== undefined) {
    return { workingCopyId: known.workingCopyId, projectId: known.projectId, ...fields };
  }
  const parsed = projectIdSchema.parse(projectId);
  return { workingCopyId: migratedWorkingCopyId(parsed), projectId: parsed, ...fields };
};

/** A root file facade whose value a test sets. @public */
export type TestRootFiles<Facade extends ProjectLibraryRootFacade = ProjectLibraryRootFacade> =
  ProjectLibraryRootFiles<Facade> & Readonly<{ replace: (fileManager: unknown) => void }>;

/**
 * A root file facade over a test's file manager double.
 *
 * @param fileManager - The double: the parts of the facade the test's rows reach.
 * @returns The facade, and its replacement.
 * @public
 */
export const testRootFiles = <Facade extends ProjectLibraryRootFacade = ProjectLibraryRootFacade>(
  fileManager: unknown,
): TestRootFiles<Facade> => {
  let current = fileManager as Facade;
  const changes = new Topic<void>({ name: 'test-root-files' });
  return {
    get: () => current,
    subscribe: (listener) => changes.subscribe(listener),
    replace: (next) => {
      current = next as Facade;
      changes.emit(undefined);
    },
  };
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* The 386-directory library profile (fast-path blueprint FW0). */

/**
 * How many project directories each root holds, and how many Home projects also have a copy in the folder. The same
 * shape as `operatorDiscoveryProfile` in `@taucad/filesystem`'s test harness, whose cost test measures one scan of it.
 *
 * @public
 */
export type LibraryProfileShape = Readonly<{ home: number; workspace: number; duplicates: number }>;

/** The operator's profile: Home in OPFS with 84 directories, one folder with 302, three ids with a copy in each. @public */
export const operatorLibraryProfile: LibraryProfileShape = { home: 84, workspace: 302, duplicates: 3 };

/** The folder's workspace id in the profile. @public */
export const libraryProfileFolderId: WorkspaceId = workspaceIdSchema.parse('wsp_libraryprofile0000000');

/** The id of the Home project at `index`. @public */
export const libraryProfileHomeId = (index: number): ProjectId =>
  projectIdSchema.parse(`proj_h${String(index).padStart(20, '0')}`);

/** The id of the folder project at `index`. @public */
export const libraryProfileWorkspaceId = (index: number): ProjectId =>
  projectIdSchema.parse(`proj_w${String(index).padStart(20, '0')}`);

/** A route the library keeps for a project, as `handle-store` holds it. */
export type LibraryProfileRoute = (
  | Readonly<{ projectId: string; backend: 'opfs'; providerBasePath: string }>
  | Readonly<{ projectId: string; backend: 'webaccess'; workspaceId: string; providerBasePath: string }>
) &
  /* A working-copy row's key and origin (W7): absent on the profile's own routes, which are migrated rows keyed by
   * their project id. */
  Readonly<{ workingCopyId?: WorkingCopyId; origin?: string; cloudHeld?: unknown }>;

/** What the library asked of the authority since the last reset. @public */
export type LibraryProfileCounts = Readonly<{
  /** Full discovery reads: passes that read every directory of every root, the first one and none after it. */
  scans: number;
  /** Directories a warm pass re-read, each marked by evidence since it was read: two file reads each. */
  directoryReads: number;
  /** Identity sweeps: `verifyAbsent`, a listing of every root and one identity read per directory (FW2). */
  sweeps: number;
  /** Targeted verifications: `verifyProjectRoute`, two file reads of one directory under its locks. */
  verifications: number;
  /**
   * Probed locations (FW3): one known location of an id read under its locks, two file reads, whether the library
   * asked for it or the authority's delete read it under the project's lock.
   */
  probes: number;
  /** Fresh listings of a root's child names (FW3): what allocating a new project's directory reads. */
  listings: number;
  /** Root re-syncs (`syncProjectRoots`); not a discovery read, counted to show its share. */
  rootSyncs: number;
  /**
   * Direct record reads: `recordFiles.readFile` calls, each one file read of a project's `tau.json` outside a scan or
   * a verification, counted whether or not the file exists.
   */
  recordReads: number;
}>;

type ProfileDirectory = {
  readonly root: 'home' | 'workspace';
  readonly relativeDirectory: string;
  readonly projectId: string;
  manifest: ProjectManifest;
};

/** The profile: its state, the doubles the library runs over, and its meter. @public */
export type LibraryProfile = Readonly<{
  shape: LibraryProfileShape;
  /** The root file facade the library follows. */
  rootFiles: TestRootFiles;
  /** The object-store worker double: library rows and the journal. */
  worker: ProjectManagerWorker;
  /** The chat store double: one chat per project, `chat_<projectId>`. */
  chatStore: ChatStorage;
  /** The routes `handle-store` holds; a test's `handle-store` mock reads and writes this map. */
  routes: Map<string, LibraryProfileRoute>;
  /** The locator of a directory in the profile. */
  locatorOf: (root: 'home' | 'workspace', relativeDirectory: string) => ProjectLocator;
  /** The authority's scope of the folder. */
  workspaceScope: StorageRootConfig;
  /** Remove a directory behind the library's back, as another program would: no event reaches the library. */
  removeDirectory: (root: 'home' | 'workspace', relativeDirectory: string) => void;
  /**
   * Run `hook` as each route verification or probe starts, before it reads: another tab or an ungated command acting
   * between the library's own reads. `undefined` removes it.
   */
  onVerification: (hook: ((projectId: string) => void) | undefined) => void;
  /** What the library asked of the authority since the last reset. */
  counts: () => LibraryProfileCounts;
  reset: () => void;
}>;

const notFound = (path: string): Error => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });

const manifestNamed = (name: string): ProjectManifest =>
  projectToManifest({ name, description: '', tags: [], assets: { main: { entryPath: 'main.ts' } } });

/**
 * Build the library profile. Every Home project and every folder project is routed to its own directory; each
 * duplicated id is routed to its Home copy, and its folder copy lists as a working copy of its own (I1). One Home project,
 * `libraryProfileHomeId(shape.duplicates)`, is in the Trash.
 *
 * @param shape - The directories each root holds; the operator's profile by default.
 * @returns The profile.
 * @public
 */
export const createLibraryProfile = (shape: LibraryProfileShape = operatorLibraryProfile): LibraryProfile => {
  const homeRoot: StorageRootConfig = { backend: 'opfs' };
  const workspaceScope = {
    backend: 'webaccess',
    workspaceId: libraryProfileFolderId,
  } as unknown as StorageRootConfig;
  /* `persistentStorageRootKey`'s derivation, without importing the storage module: an app suite that mocks
   * `handle-store` imports this fixture before its mock's values exist. */
  const homeKey = resolveStorageRootKey({ backend: 'opfs' }, appMetaConfig.databasePrefix);
  const workspaceKey = resolveStorageRootKey(
    { backend: 'webaccess', workspaceId: libraryProfileFolderId },
    appMetaConfig.databasePrefix,
  );
  const locatorOf = (root: 'home' | 'workspace', relativeDirectory: string): ProjectLocator =>
    root === 'home'
      ? { backend: 'opfs', storageRootKey: homeKey, relativeDirectory }
      : {
          backend: 'webaccess',
          storageRootKey: workspaceKey,
          relativeDirectory,
          workspaceId: libraryProfileFolderId,
        };

  const directories: ProfileDirectory[] = [];
  const routes = new Map<string, LibraryProfileRoute>();
  const states = new Map<string, ProjectLibraryState>() /* by working copy */;
  for (let index = 0; index < shape.home; index += 1) {
    const projectId = libraryProfileHomeId(index);
    const relativeDirectory = `home-${String(index).padStart(3, '0')}`;
    directories.push({ root: 'home', relativeDirectory, projectId, manifest: manifestNamed(`Home ${index}`) });
    routes.set(projectId, { projectId, backend: 'opfs', providerBasePath: relativeDirectory });
    states.set(projectId, {
      workingCopyId: migratedWorkingCopyId(projectId),
      projectId,
      lastActivityAt: 1_700_000_000_000 + index,
      ...(index === shape.duplicates ? { deletedAt: 1_700_000_100_000 } : {}),
    });
  }
  for (let index = 0; index < shape.duplicates; index += 1) {
    directories.push({
      root: 'workspace',
      relativeDirectory: `copy-${String(index).padStart(3, '0')}`,
      projectId: libraryProfileHomeId(index),
      manifest: manifestNamed(`Home ${index}`),
    });
  }
  for (let index = 0; index < shape.workspace - shape.duplicates; index += 1) {
    const projectId = libraryProfileWorkspaceId(index);
    const relativeDirectory = `folder-${String(index).padStart(3, '0')}`;
    directories.push({ root: 'workspace', relativeDirectory, projectId, manifest: manifestNamed(`Folder ${index}`) });
    routes.set(projectId, {
      projectId,
      backend: 'webaccess',
      workspaceId: libraryProfileFolderId,
      providerBasePath: relativeDirectory,
    });
    states.set(projectId, {
      workingCopyId: migratedWorkingCopyId(projectId),
      projectId,
      lastActivityAt: 1_600_000_000_000 + index,
    });
  }

  const noCounts = {
    scans: 0,
    directoryReads: 0,
    sweeps: 0,
    verifications: 0,
    probes: 0,
    listings: 0,
    rootSyncs: 0,
    recordReads: 0,
  };
  let counts = noCounts;
  const rootOf = (storage: Readonly<{ backend: string }>): 'home' | 'workspace' =>
    storage.backend === 'webaccess' ? 'workspace' : 'home';
  const routedDirectory = (routeKey: string): ProfileDirectory | undefined => {
    const route = routes.get(routeKey);
    return route === undefined
      ? undefined
      : directories.find(
          (directory) =>
            directory.root === rootOf(route) &&
            directory.relativeDirectory === route.providerBasePath &&
            directory.projectId === route.projectId,
        );
  };

  /* The authority's discovery index: what each directory held when last read, and the directories marked since. */
  const keyOf = (directory: Pick<ProfileDirectory, 'root' | 'relativeDirectory'>): string =>
    `${directory.root}\0${directory.relativeDirectory}`;
  let indexed: Map<string, ProfileDirectory> | undefined;
  const marked = new Set<string>();
  const install = (directory: ProfileDirectory): void => {
    indexed?.set(keyOf(directory), { ...directory });
  };

  /* A pass as the authority answers it over its index: every directory, sorted by backend, root and directory. Every
   * copy of an id is `valid` (project identity I1); the library tells the unbound ones apart against its routes. */
  const listProjectManifests = async (): Promise<ProjectDiscoveryResult> => {
    if (indexed === undefined) {
      counts = { ...counts, scans: counts.scans + 1 };
      indexed = new Map(directories.map((directory) => [keyOf(directory), { ...directory }]));
    } else {
      for (const key of marked) {
        counts = { ...counts, directoryReads: counts.directoryReads + 1 };
        const directory = directories.find((candidate) => keyOf(candidate) === key);
        if (directory === undefined) {
          indexed.delete(key);
        } else {
          install(directory);
        }
      }
    }
    marked.clear();
    const listed = [...indexed.values()];
    const sorted = listed.toSorted(
      (left, right) =>
        (left.root === right.root ? 0 : left.root === 'home' ? -1 : 1) ||
        left.relativeDirectory.localeCompare(right.relativeDirectory),
    );
    const entries = sorted.map(
      (directory): ProjectDiscoveryEntry => ({
        status: 'valid',
        projectId: projectIdSchema.parse(directory.projectId),
        manifest: directory.manifest,
        locator: locatorOf(directory.root, directory.relativeDirectory),
      }),
    );
    return {
      entries,
      roots: [
        { status: 'complete', root: homeRoot },
        { status: 'complete', root: workspaceScope },
      ],
    };
  };

  let beforeVerification: ((projectId: string) => void) | undefined;
  /* Storage's answer to "does any directory carry this id", every directory read (index-contract review A1). */
  const verifyAbsent = async (projectId: string): Promise<ProjectAbsence> => {
    counts = { ...counts, sweeps: counts.sweeps + 1 };
    const carrying = directories.filter((directory) => directory.projectId === projectId);
    return carrying.length === 0
      ? { status: 'absent' }
      : {
          status: 'present',
          locators: carrying.map((directory) => locatorOf(directory.root, directory.relativeDirectory)),
        };
  };

  /* The route is addressed by its route id and its directory checked against the project id (project identity W2); the
   * fixture's routes are keyed by their row's key, a profile route's its project id's migrated key (W7). */
  const verifyProjectRoute = async ({ routeId, projectId }: ProjectRouteKeys) => {
    counts = { ...counts, verifications: counts.verifications + 1 };
    beforeVerification?.(projectId);
    const route = routes.get(routeId);
    const directory = route?.projectId === projectId ? routedDirectory(routeId) : undefined;
    if (directory === undefined && route !== undefined) {
      /* A read that contradicts the index marks the directory, so the next pass re-reads it (A2 i). */
      const key = keyOf({ root: rootOf(route), relativeDirectory: route.providerBasePath });
      if (indexed?.has(key) === true) {
        marked.add(key);
      }
    }
    return (
      directory === undefined
        ? { status: 'discovery-required' }
        : {
            status: 'verified',
            project: { projectId, manifest: directory.manifest },
            storageRootKey: locatorOf(directory.root, directory.relativeDirectory).storageRootKey,
            providerBasePath: directory.relativeDirectory,
          }
    ) satisfies ProjectRouteVerification;
  };

  /* Fast-path FW3: a probe reads one location now; the index only nominates. */
  const rootOfLocator = (locator: Readonly<{ storageRootKey: string }>): 'home' | 'workspace' =>
    locator.storageRootKey === homeKey ? 'home' : 'workspace';
  const probeAt = (projectId: string, locator: ProjectLocator): ProjectProbeLocation => {
    counts = { ...counts, probes: counts.probes + 1 };
    const place = { root: rootOfLocator(locator), relativeDirectory: locator.relativeDirectory };
    const directory = directories.find(
      (candidate) => candidate.root === place.root && candidate.relativeDirectory === place.relativeDirectory,
    );
    const key = keyOf(place);
    if (indexed?.has(key) === true && indexed.get(key)?.projectId !== directory?.projectId) {
      /* A read that contradicts the index marks the directory (A2 i). */
      marked.add(key);
    }
    return { locator, status: directory?.projectId === projectId ? 'held' : 'vacant' };
  };
  /* `K(P)`: the given locators and, with `known`, the index's directories carrying the id, `except` left out. */
  const nominations = (
    projectId: string,
    {
      locators,
      known,
      except,
    }: Readonly<{
      locators: readonly ProjectLocator[];
      known: boolean;
      except: Readonly<{ storageRootKey: string; relativeDirectory: string }> | undefined;
    }>,
  ): ProjectLocator[] => {
    const seen = new Set<string>(except === undefined ? [] : [`${except.storageRootKey}\0${except.relativeDirectory}`]);
    const indexedLocators = known
      ? [...(indexed?.values() ?? [])]
          .filter((directory) => directory.projectId === projectId)
          .map((directory) => locatorOf(directory.root, directory.relativeDirectory))
      : [];
    return [...locators, ...indexedLocators].filter((locator) => {
      const key = `${locator.storageRootKey}\0${locator.relativeDirectory}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  };
  const probeProjectDirectories = async (request: ProjectDirectoryProbeRequest): Promise<ProjectDirectoryProbe> => {
    if (request.projectId !== undefined) {
      beforeVerification?.(request.projectId);
    }
    let names: string[] | undefined;
    if (request.root !== undefined) {
      counts = { ...counts, listings: counts.listings + 1 };
      const root = rootOfLocator({ storageRootKey: request.root });
      names = directories
        .filter((directory) => directory.root === root)
        .map((directory) => directory.relativeDirectory);
    }
    const { projectId } = request;
    const locations =
      projectId === undefined
        ? []
        : nominations(projectId, {
            locators: request.locators ?? [],
            known: request.known === true,
            except: request.except,
          })
            .filter(
              (locator) =>
                !(request.exclude ?? []).some(
                  (left) =>
                    left.storageRootKey === locator.storageRootKey &&
                    left.relativeDirectory === locator.relativeDirectory,
                ),
            )
            .map((locator) => probeAt(projectId, locator));
    return names === undefined ? { locations } : { locations, names };
  };
  /* What remains of the id once its directory went, read under the project's lock as the authority reads it. */
  const remainingOf = async (
    projectId: string,
    others: readonly ProjectLocator[],
  ): Promise<Readonly<{ remaining: ProjectLocator[]; absence?: 'absent' | 'unknown' }>> => {
    const held = others.map((locator) => probeAt(projectId, locator)).filter((location) => location.status === 'held');
    if (held.length > 0) {
      return { remaining: held.map((location) => location.locator) };
    }
    const absence = await verifyAbsent(projectId);
    return absence.status === 'present' ? { remaining: [...absence.locators] } : { remaining: [], absence: 'absent' };
  };

  const permanentlyDeleteProjectDirectory = async ({
    projectId,
    providerBasePath,
    scope,
    copy,
    locations,
    exclude,
  }: Readonly<{
    projectId: string;
    providerBasePath: string;
    scope: Readonly<{ backend: string }>;
    copy?: boolean;
    locations?: readonly ProjectLocator[];
    exclude?: ReadonlyArray<Readonly<{ storageRootKey: string; relativeDirectory: string }>>;
  }>) => {
    const root = rootOf(scope);
    const target = locatorOf(root, providerBasePath);
    /* A directory under another pending delete proves nothing (FW3 review M2). */
    const excluded = new Set((exclude ?? []).map((left) => `${left.storageRootKey}\0${left.relativeDirectory}`));
    const others = nominations(projectId, { locators: locations ?? [], known: true, except: target }).filter(
      (locator) => !excluded.has(`${locator.storageRootKey}\0${locator.relativeDirectory}`),
    );
    const index = directories.findIndex(
      (directory) =>
        directory.root === root &&
        directory.relativeDirectory === providerBasePath &&
        directory.projectId === projectId,
    );
    if (index === -1) {
      return { status: 'absent', ...(await remainingOf(projectId, others)) } as const;
    }
    let proven: ProjectLocator[] | undefined;
    if (copy === true) {
      /* The waiver rests on a copy that holds the id now, under the project's lock. */
      proven = others
        .map((locator) => probeAt(projectId, locator))
        .filter((location) => location.status === 'held')
        .map((location) => location.locator);
      /* A nominated copy in the target's own root counts once a fresh listing of that root names it (review M1); one in
       * another root, or one the sweep found, needs no listing. */
      if (proven.some((locator) => rootOfLocator(locator) === root)) {
        counts = { ...counts, listings: counts.listings + 1 };
      }
      if (proven.length === 0) {
        const absence = await verifyAbsent(projectId);
        proven =
          absence.status === 'present'
            ? absence.locators
                .filter((locator) => locator.relativeDirectory !== providerBasePath || rootOfLocator(locator) !== root)
                .filter((locator) => !excluded.has(`${locator.storageRootKey}\0${locator.relativeDirectory}`))
                .map((locator) => probeAt(projectId, locator))
                .filter((location) => location.status === 'held')
                .map((location) => location.locator)
            : [];
      }
      if (proven.length === 0) {
        return { status: 'copy-unproven', reason: excluded.size > 0 ? 'unknown' : 'absent' } as const;
      }
    }
    const [removed] = directories.splice(index, 1);
    /* The delete installs what it verified: the directory is gone. */
    indexed?.delete(keyOf(removed!));
    return {
      status: 'deleted',
      ...(proven === undefined ? await remainingOf(projectId, others) : { remaining: proven }),
    } as const;
  };

  const commitPendingProjectDirectory = async ({
    projectId,
    providerBasePath,
    scope,
    manifest,
  }: Readonly<{
    projectId: string;
    providerBasePath: string;
    scope: Readonly<{ backend: string }>;
    manifest: Uint8Array<ArrayBuffer>;
  }>) => {
    const parsed = parseProjectManifestBytes(manifest);
    if (!parsed.success) {
      throw new Error('The profile commits strict manifests only');
    }
    const committed = { root: rootOf(scope), relativeDirectory: providerBasePath, projectId, manifest: parsed.data };
    directories.push(committed);
    /* The commit installs what it verified. */
    install(committed);
    return { status: 'committed' } as const;
  };

  /* The record client: a routed project's `tau.json`, read and written; every other record is absent or ignored. */
  const manifestPath = /^\/projects\/([^/]+)\/tau\.json$/u;
  const recordFiles = {
    readFile: async (path: string, encoding?: 'utf8') => {
      counts = { ...counts, recordReads: counts.recordReads + 1 };
      const projectId = manifestPath.exec(path)?.[1];
      const directory = projectId === undefined ? undefined : routedDirectory(projectId);
      if (directory === undefined) {
        throw notFound(path);
      }
      const bytes = serializeProjectManifest(directory.manifest);
      return encoding === 'utf8' ? new TextDecoder().decode(bytes) : bytes;
    },
    writeFile: async (path: string, data: Uint8Array<ArrayBuffer> | string) => {
      const projectId = manifestPath.exec(path)?.[1];
      const directory = projectId === undefined ? undefined : routedDirectory(projectId);
      if (directory === undefined) {
        return;
      }
      const parsed = parseProjectManifestBytes(typeof data === 'string' ? new TextEncoder().encode(data) : data);
      if (parsed.success) {
        directory.manifest = parsed.data;
      }
      /* The provider tap marks the directory: the next pass re-reads it. */
      marked.add(keyOf(directory));
    },
    readdir: async (path: string) => {
      throw notFound(path);
    },
    stat: async (path: string) => {
      throw notFound(path);
    },
    exists: async () => false,
    unlink: async () => undefined,
    rmdir: async () => undefined,
  };

  const facade = {
    client: {
      listProjectManifests,
      verifyProjectRoute,
      verifyAbsent,
      probeProjectDirectories,
      permanentlyDeleteProjectDirectory,
      commitPendingProjectDirectory,
      adoptProjectDirectory: async () => {
        throw new Error('Adoption is not part of the profile');
      },
    },
    recordFiles,
    workspace: {
      syncProjectRoots: async () => {
        counts = { ...counts, rootSyncs: counts.rootSyncs + 1 };
      },
    },
    workerChangeChannel: undefined,
    watchRecordFile: () => {
      throw new Error('The profile runs no observation');
    },
    scopedStorage: {},
    readDuplicateProjectFiles: async () => ({}),
  };

  /* The journal and the library rows. */
  const journal: PendingProjectOperation[] = [];
  let operations = 0;
  const nextOperationId = (): OperationId => {
    operations += 1;
    return operationIdSchema.parse(`${idPrefix.operation}_profile${String(operations).padStart(14, '0')}`);
  };
  /* Library rows are keyed by working copy (project identity W5); every row of the profile is a migrated one. */
  const libraryOf = (workingCopyId: WorkingCopyId): ProjectLibraryState =>
    states.get(workingCopyId) ?? { workingCopyId, projectId: projectIdSchema.parse(workingCopyId), lastActivityAt: 0 };
  let preferences: AppUiPreferences = { id: 'singleton', projectDisclosure: {} };
  const worker = {
    getProjectLibraryState: async (workingCopyId: WorkingCopyId) => states.get(workingCopyId),
    getProjectLibraryStates: async (workingCopyIds?: readonly WorkingCopyId[]) =>
      (workingCopyIds ?? [...states.keys()]).flatMap((workingCopyId) => {
        const state = states.get(workingCopyId);
        return state === undefined ? [] : [state];
      }),
    createProjectLibraryState: async (state: ProjectLibraryState) => {
      states.set(state.workingCopyId, state);
      return state;
    },
    createProjectLibraryStates: async (created: readonly ProjectLibraryState[]) => {
      for (const state of created) {
        states.set(state.workingCopyId, state);
      }
      return [...created];
    },
    setProjectLibraryProjectId: async (workingCopyId: WorkingCopyId, projectId: ProjectId) => {
      const state = states.get(workingCopyId);
      if (state !== undefined) {
        states.set(workingCopyId, { ...state, projectId });
      }
      return states.get(workingCopyId);
    },
    setProjectLibraryLocators: async (updates: readonly ProjectLibraryLocatorUpdate[]) => {
      let written = 0;
      for (const { workingCopyId, locator } of updates) {
        const state = states.get(workingCopyId);
        if (state !== undefined) {
          written += 1;
          states.set(workingCopyId, { ...state, locator });
        }
      }
      return written;
    },
    deleteProjectResources: async (workingCopyId: WorkingCopyId) => {
      states.delete(workingCopyId);
    },
    setProjectDisclosure: async () => undefined,
    resumePendingProjectOperationResources: async () => [],
    completePendingProjectOperation: async (operationId: string) => {
      const index = journal.findIndex((operation) => operation.operationId === operationId);
      if (index !== -1) {
        journal.splice(index, 1);
      }
    },
    getPendingProjectOperations: async () => [...journal],
    hasPendingProjectOperationForWorkspace: async () => false,
    prepareProjectCreation: async (request: {
      projectId: string;
      workingCopyId: WorkingCopyId;
      manifest: ProjectManifest;
      storage: PendingProjectStorage;
    }) => {
      const library: ProjectLibraryState = {
        workingCopyId: request.workingCopyId,
        projectId: projectIdSchema.parse(request.projectId),
        lastActivityAt: Date.now(),
      };
      states.set(request.workingCopyId, library);
      const operation = {
        ...request.storage,
        operationId: nextOperationId(),
        kind: 'create',
        projectId: request.projectId,
        manifest: request.manifest,
        library,
        files: {},
        editorState: { workingCopyId: request.workingCopyId },
      } as unknown as PendingProjectOperation;
      journal.push(operation);
      return operation;
    },
    prepareProjectDuplicate: async (request: {
      sourceProjectId: string;
      targetProjectId: string;
      targetWorkingCopyId: WorkingCopyId;
      targetManifest: ProjectManifest;
      storage: PendingProjectStorage;
    }) => {
      const library: ProjectLibraryState = {
        workingCopyId: request.targetWorkingCopyId,
        projectId: projectIdSchema.parse(request.targetProjectId),
        lastActivityAt: Date.now(),
      };
      states.set(request.targetWorkingCopyId, library);
      const operation = {
        ...request.storage,
        operationId: nextOperationId(),
        kind: 'duplicate',
        sourceProjectId: request.sourceProjectId,
        projectId: request.targetProjectId,
        manifest: request.targetManifest,
        library,
        files: {},
        chats: [],
      } as unknown as PendingProjectOperation;
      journal.push(operation);
      return operation;
    },
    beginPermanentDeleteProject: async (
      projectId: string,
      storage: PendingProjectStorage,
      options: Readonly<{ routeId: WorkingCopyId; copy?: boolean }>,
    ) => {
      if (libraryOf(options.routeId).deletedAt === undefined && options.copy !== true) {
        throw new Error('Permanent delete is available only for trashed projects');
      }
      /* One pending permanent delete per project, as the journal's transaction refuses a second. */
      if (journal.some((operation) => operation.kind === 'permanent-delete' && operation.projectId === projectId)) {
        throw new Error(`Permanent delete is already pending for ${projectId}`);
      }
      const operationId = nextOperationId();
      journal.push({
        operationId,
        kind: 'permanent-delete',
        projectId: journaledProjectIdSchema.parse(projectId),
        routeId: options.routeId,
        storage,
        ...(options.copy === true ? { copy: true } : {}),
      });
      return operationId;
    },
    touchProjectActivity: async (workingCopyId: WorkingCopyId, activityAt?: number) => {
      const state = { ...libraryOf(workingCopyId), lastActivityAt: activityAt ?? Date.now() };
      states.set(workingCopyId, state);
      return state;
    },
    trashProject: async (workingCopyId: WorkingCopyId) => {
      const state = { ...libraryOf(workingCopyId), deletedAt: Date.now() };
      states.set(workingCopyId, state);
      return state;
    },
    restoreProject: async (workingCopyId: WorkingCopyId) => {
      const { deletedAt: _deletedAt, ...state } = libraryOf(workingCopyId);
      states.set(workingCopyId, state);
      return state;
    },
    getEditorState: async () => undefined,
    updateEditorState: async () => undefined,
    setGeoSpecCandidateConsent: async (workingCopyId: WorkingCopyId) => libraryOf(workingCopyId),
    getAppUiPreferences: async () => preferences,
  } as unknown as ProjectManagerWorker;
  Object.assign(worker, {
    setProjectDisclosure: async (workingCopyId: WorkingCopyId, expanded: boolean | undefined) => {
      preferences = {
        ...preferences,
        projectDisclosure: {
          ...preferences.projectDisclosure,
          ...(expanded === undefined ? {} : { [workingCopyId]: expanded }),
        },
      };
      return undefined;
    },
  });

  /*
   * One chat per working copy, created on demand, keyed by the copy and its id (project identity W3). A record names the
   * project its copy holds: the one a create named, else the copy's own key, which a migrated row's project id is.
   */
  const chats = new Map<string, Chat>();
  const copyProjects = new Map<string, ProjectId>();
  const chatOf = (workingCopyId: WorkingCopyId, id = `chat_${workingCopyId}`): Chat => {
    const key = `${workingCopyId}/${id}`;
    const existing = chats.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const resourceId = copyProjects.get(workingCopyId) ?? workingCopyId;
    const chat: Chat = {
      id: chatNameSchema.parse(id),
      resourceId: storedProjectIdSchema.parse(resourceId),
      name: 'Chat',
      messages: [],
      createdAt: 0,
      updatedAt: 0,
    };
    chats.set(key, chat);
    return chat;
  };
  const chatStore = {
    createChat: async (
      workingCopyId: WorkingCopyId,
      projectId: ProjectId,
      chat: Readonly<{ id?: string; name?: string }>,
    ) => {
      copyProjects.set(workingCopyId, projectId);
      return chatOf(workingCopyId, chat.id ?? `chat_new_${String(chats.size)}`);
    },
    getChat: async (workingCopyId: WorkingCopyId, chatId: string) => chatOf(workingCopyId, chatId),
    getChatsForResource: async (workingCopyId: WorkingCopyId) => [chatOf(workingCopyId)],
    softDeleteChat: async (workingCopyId: WorkingCopyId, chatId: string) => ({
      ...chatOf(workingCopyId, chatId),
      deletedAt: Date.now(),
    }),
    deleteChat: async (workingCopyId: WorkingCopyId, chatId: string) => {
      chats.delete(`${workingCopyId}/${chatId}`);
    },
    purgeChat: async (workingCopyId: WorkingCopyId, chatId: string) => {
      chats.delete(`${workingCopyId}/${chatId}`);
    },
    touchChatRecency: async (workingCopyId: WorkingCopyId, chatId: string, requestedAt: number) => ({
      ...chatOf(workingCopyId, chatId),
      recencyAt: requestedAt,
    }),
    putChatRecord: async () => undefined,
  } as unknown as ChatStorage;

  return {
    shape,
    rootFiles: testRootFiles(facade),
    worker,
    chatStore,
    routes,
    locatorOf,
    workspaceScope,
    removeDirectory: (root, relativeDirectory) => {
      const index = directories.findIndex(
        (directory) => directory.root === root && directory.relativeDirectory === relativeDirectory,
      );
      if (index !== -1) {
        directories.splice(index, 1);
      }
    },
    onVerification: (hook) => {
      beforeVerification = hook;
    },
    counts: () => counts,
    reset: () => {
      counts = noCounts;
    },
  };
};
