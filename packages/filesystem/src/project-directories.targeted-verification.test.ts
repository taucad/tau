// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for tests
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as fc from 'fast-check';
import { projectIdentityPath, serializeProjectIdentity } from '@taucad/project-core/identity';
import { projectToManifest, serializeProjectManifest } from '@taucad/types';
import {
  createDiscoveryProfile,
  discoveryProfileHomeId,
  discoveryProfileWorkspaceId,
} from '#testing/discovery-profile.js';
import type { DiscoveryProfile, DiscoveryProfileShape } from '#testing/discovery-profile.js';
import { ExternalChangeIngest } from '#external-change-ingest.js';
import type { ProjectDirectoryReading } from '#project-directories.js';
import type { PermanentDeleteProjectDirectoryResult, ProjectLocator } from '#mount-table.js';
import type { FileSystemProvider } from '#types.js';
import { isNotFoundError } from '#workspace-errors.js';
import type { WorkspaceId } from '@taucad/project-core/workspace-id';
import { randomUuid } from '@taucad/utils/id';
import { ChangeEventBus } from '#change-event-bus.js';
import { MountTable } from '#mount-table.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { WorkspaceFileService } from '#workspace-file-service.js';
import { ProjectDirectoryIndex } from '#project-directory-index.js';
import { createMockRootHandle } from '#testing/mock-handle-factory.js';
import { migratedRouteKeys } from '#testing/route-keys.js';

/**
 * Targeted verification (project-library fast-path blueprint FW3) on one authority: `probe` reads known locations
 * under the id's locks and decides nothing from the index; the permanent delete answers what remains of the id under
 * the same hold of `project:<id>` as the removal, proves a surviving copy again before it removes anything when the
 * journal waived the Trash, removes the manifest before the identity and finishes a removal it finds interrupted.
 * Invariants S1, S2, S6 and S11 of the blueprint. Each test builds its own profile.
 */

const small: DiscoveryProfileShape = { home: 4, workspace: 4, duplicates: 1 };

const profiles: DiscoveryProfile[] = [];
const profileOf = async (shape: DiscoveryProfileShape = small): Promise<DiscoveryProfile> => {
  const profile = await createDiscoveryProfile(shape);
  profiles.push(profile);
  return profile;
};

const disposers: Array<() => void> = [];
afterEach(() => {
  for (const profile of profiles.splice(0)) {
    profile.dispose();
  }
  for (const dispose of disposers.splice(0)) {
    dispose();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const identity = (projectId: string): Uint8Array<ArrayBuffer> => serializeProjectIdentity({ version: 1, projectId });
const manifest = (name: string): Uint8Array<ArrayBuffer> =>
  serializeProjectManifest(
    projectToManifest({ name, description: '', tags: [], assets: { main: { entryPath: 'main.ts' } } }),
  );
const unreadable = (): Error => Object.assign(new Error('The file could not be read.'), { name: 'NotReadableError' });

type Roots = Readonly<{ home: string; workspace: string; workspaceId: WorkspaceId }>;
const rootsOf = async (profile: DiscoveryProfile): Promise<Roots> => {
  const [home, workspace] = await profile.service.getRootStatuses();
  const scope = profile.workspaceScope;
  if (scope.backend !== 'webaccess') {
    throw new Error('The discovery profile mounts its workspace as a connected folder.');
  }
  return {
    home: home!.storageRootKey,
    workspace: workspace!.storageRootKey,
    workspaceId: scope.workspaceId,
  };
};
const homeAt = (roots: Roots, relativeDirectory: string): ProjectLocator => ({
  backend: 'opfs',
  storageRootKey: roots.home,
  relativeDirectory,
});
const workspaceAt = (roots: Roots, relativeDirectory: string): ProjectLocator => ({
  backend: 'webaccess',
  storageRootKey: roots.workspace,
  relativeDirectory,
  workspaceId: roots.workspaceId,
});

/** Make one root read as not available, as a lost folder does. */
const loseRoot = (storageRootKey: string): void => {
  const { rootState } = ExternalChangeIngest.prototype;
  vi.spyOn(ExternalChangeIngest.prototype, 'rootState').mockImplementation(function (
    this: ExternalChangeIngest,
    key: string,
  ) {
    return key === storageRootKey ? 'notFound' : rootState.call(this, key);
  });
};

/**
 * What a from-scratch read of a root says each child directory carries, read straight from its provider: the identity
 * record's id, or undefined. The authority's index and caches play no part.
 */
const carriedIds = async (provider: FileSystemProvider): Promise<Map<string, string | undefined>> => {
  await provider.refresh?.();
  const carried = new Map<string, string | undefined>();
  for (const name of await provider.readdir('')) {
    if (name.startsWith('.')) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- A from-scratch read, one directory at a time.
      const bytes = await provider.readFile(`${name}/${projectIdentityPath}`);
      carried.set(name, (JSON.parse(new TextDecoder().decode(bytes)) as { projectId: string }).projectId);
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
      carried.set(name, undefined);
    }
  }
  return carried;
};
const directoriesCarrying = async (profile: DiscoveryProfile, projectId: string): Promise<string[]> => {
  const found: string[] = [];
  for (const [root, provider] of [
    ['home', profile.providers.home],
    ['workspace', profile.providers.workspace],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- Roots read one after another.
    for (const [name, id] of await carriedIds(provider)) {
      if (id === projectId) {
        found.push(`${root}:${name}`);
      }
    }
  }
  return found.toSorted();
};
/** The whole copies of an id, read from scratch: a manifest beside an identity record naming it (review m4). */
const wholeCopies = async (profile: DiscoveryProfile, projectId: string): Promise<string[]> => {
  const whole: string[] = [];
  for (const key of await directoriesCarrying(profile, projectId)) {
    const [root, name] = key.split(':') as ['home' | 'workspace', string];
    // oxlint-disable-next-line no-await-in-loop -- A from-scratch read, one directory at a time.
    if (await profile.providers[root].exists(`${name}/tau.json`)) {
      whole.push(key);
    }
  }
  return whole;
};
const keyOfLocator = (roots: Roots, locator: ProjectLocator): string =>
  `${locator.storageRootKey === roots.home ? 'home' : 'workspace'}:${locator.relativeDirectory}`;

describe('probe: storage answers, the index only nominates (FW3, S11)', () => {
  it('should answer held, vacant or unknown for each location from the bytes read now', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);
    const projectId = discoveryProfileHomeId(0);
    await profile.writeBehind('home', 'home-003/tau.json', new TextEncoder().encode('not json'));
    const { readFile } = profile.providers.workspace;
    vi.spyOn(profile.providers.workspace, 'readFile').mockImplementation(async function (
      this: unknown,
      path: string,
      ...rest: unknown[]
    ) {
      if (path.startsWith('folder-000/')) {
        throw unreadable();
      }
      return Reflect.apply(readFile, this, [path, ...rest]) as Promise<Uint8Array<ArrayBuffer>>;
    } as typeof readFile);

    const { locations } = await profile.service.probeProjectDirectories({
      projectId,
      locators: [
        homeAt(roots, 'home-000'),
        workspaceAt(roots, 'copy-000'),
        homeAt(roots, 'home-001'),
        homeAt(roots, 'never-was'),
        homeAt(roots, 'home-003'),
        workspaceAt(roots, 'folder-000'),
      ],
    });

    expect(locations.map(({ locator, status }) => [locator.relativeDirectory, status])).toEqual([
      ['home-000', 'held'],
      ['copy-000', 'held'],
      ['home-001', 'vacant'],
      ['never-was', 'vacant'],
      ['home-003', 'vacant'],
      ['folder-000', 'unknown'],
    ]);
  });

  it('should answer unknown for a location in a root that is not available, and read nothing there', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);
    loseRoot(roots.workspace);

    const { result, cost } = await profile.measure(async () =>
      profile.service.probeProjectDirectories({
        projectId: discoveryProfileHomeId(0),
        locators: [workspaceAt(roots, 'copy-000')],
      }),
    );

    expect(result.locations).toEqual([{ locator: workspaceAt(roots, 'copy-000'), status: 'unknown' }]);
    expect(cost.providers.workspace.total).toBe(0);
  });

  it('should nominate what the index lists, read it, and correct the index from what it read', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);
    const projectId = discoveryProfileHomeId(0);
    /* The index lies: it says home-002 carries the id. The disk says home-002 carries its own. */
    const lie: ProjectDirectoryReading = {
      kind: 'identified',
      projectId,
      manifest: projectToManifest({ name: 'lie', description: '', tags: [], assets: { main: { entryPath: 'm.ts' } } }),
    };
    profile.index.install(roots.home, 'home-002', {
      version: profile.index.version(roots.home, 'home-002'),
      reading: lie,
      determined: true,
    });
    /* And the copy it lists is gone, with no evidence. */
    await profile.removeBehind('workspace', 'copy-000');

    const { locations } = await profile.service.probeProjectDirectories({ projectId, known: true });

    expect(Object.fromEntries(locations.map(({ locator, status }) => [locator.relativeDirectory, status]))).toEqual({
      'home-000': 'held',
      'home-002': 'vacant',
      'copy-000': 'vacant',
    });
    /* What it read is evidence: both contradicted entries are read again by the next pass. */
    expect(profile.index.view(roots.home)?.dirty).toContain('home-002');
    expect(profile.index.view(roots.workspace)?.dirty).toContain('copy-000');
    const { entries } = await profile.service.listProjectManifests();
    expect(
      entries
        .filter((entry) => 'projectId' in entry && entry.projectId === projectId)
        .map((entry) => entry.locator.relativeDirectory),
    ).toEqual(['home-000']);
  });

  it("should list a root's child names afresh, plain folders and files included, and none for a root away", async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);
    await profile.writeBehind('home', 'plain-folder/notes.txt', new TextEncoder().encode('x'));
    await profile.writeBehind('home', 'loose-file.txt', new TextEncoder().encode('x'));

    const { names } = await profile.service.probeProjectDirectories({ root: roots.home });
    loseRoot(roots.workspace);
    const away = await profile.service.probeProjectDirectories({ root: roots.workspace });

    expect(names).toEqual(['home-000', 'home-001', 'home-002', 'home-003', 'loose-file.txt', 'plain-folder']);
    expect(away).toEqual({ locations: [] });
  });
});

describe('the permanent delete answers what remains under its lock (FW3, step 5)', () => {
  /* S1: identity is re-read under the locks; the index plays no part. */
  it('should remove nothing when the index says the id is at the target and the disk says another', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);
    const projectId = discoveryProfileHomeId(0);
    const lie: ProjectDirectoryReading = {
      kind: 'identified',
      projectId,
      manifest: projectToManifest({ name: 'x', description: '', tags: [], assets: { main: { entryPath: 'm.ts' } } }),
    };
    profile.index.install(roots.home, 'home-001', {
      version: profile.index.version(roots.home, 'home-001'),
      reading: lie,
      determined: true,
    });

    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(projectId),
        providerBasePath: 'home-001',
        scope: { backend: 'opfs' },
        copy: true,
      }),
    ).resolves.toEqual({ status: 'identity-mismatch', actualProjectId: discoveryProfileHomeId(1) });
    expect(await directoriesCarrying(profile, discoveryProfileHomeId(1))).toEqual(['home:home-001']);
  });

  it('should refuse a copy delete, removing nothing, when the copy that waived the Trash is gone', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    /* Another tab deleted the Home copy after this tab's proof; the index has not heard. */
    await profile.removeBehind('home', 'home-000');

    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(0)),
        providerBasePath: 'copy-000',
        scope: profile.workspaceScope,
        copy: true,
      }),
    ).resolves.toEqual({ status: 'copy-unproven', reason: 'absent' });
    expect(await directoriesCarrying(profile, discoveryProfileHomeId(0))).toEqual(['workspace:copy-000']);
  });

  it('should refuse a copy delete as unknown when the other copy is in a root that is away', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);
    loseRoot(roots.home);

    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(0)),
        providerBasePath: 'copy-000',
        scope: profile.workspaceScope,
        copy: true,
      }),
    ).resolves.toEqual({ status: 'copy-unproven', reason: 'unknown', unavailable: [homeAt(roots, 'home-000')] });
    expect(await directoriesCarrying(profile, discoveryProfileHomeId(0))).toEqual([
      'home:home-000',
      'workspace:copy-000',
    ]);
  });

  /* After a reload the index is empty: the sweep finds the copy, and a probe proves it, so a replay needs available
   * roots and not a warm index (blueprint, step 5). */
  it('should prove the surviving copy from storage when the index knows none, as after a reload', async () => {
    const profile = await profileOf();
    const roots = await rootsOf(profile);

    const { result, cost } = await profile.measure(async () =>
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(0)),
        providerBasePath: 'copy-000',
        scope: profile.workspaceScope,
        copy: true,
      }),
    );

    expect(result).toEqual({ status: 'deleted', remaining: [homeAt(roots, 'home-000')] });
    expect(cost.counters).toMatchObject({ 'discovery.identitySweep': 1, 'discovery.probe': 1 });
  });

  it('should answer remaining from the probes, or the sweep when none holds the id, and unknown when one could not be read', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);

    /* A sole copy: no known location, the sweep says absent. */
    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(2)),
        providerBasePath: 'home-002',
        scope: { backend: 'opfs' },
      }),
    ).resolves.toEqual({ status: 'deleted', remaining: [], absence: 'absent' });

    /* A copy the index does not list, found by the sweep. */
    await profile.writeBehind('workspace', 'stray/tau.json', manifest('Stray'));
    await profile.writeBehind('workspace', `stray/${projectIdentityPath}`, identity(discoveryProfileHomeId(3)));
    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(3)),
        providerBasePath: 'home-003',
        scope: { backend: 'opfs' },
      }),
    ).resolves.toEqual({ status: 'deleted', remaining: [workspaceAt(roots, 'stray')] });

    /* The known copy cannot be read: proof of nothing either way. */
    const { readFile } = profile.providers.workspace;
    vi.spyOn(profile.providers.workspace, 'readFile').mockImplementation(async function (
      this: unknown,
      path: string,
      ...rest: unknown[]
    ) {
      if (path.startsWith('copy-000/')) {
        throw unreadable();
      }
      return Reflect.apply(readFile, this, [path, ...rest]) as Promise<Uint8Array<ArrayBuffer>>;
    } as typeof readFile);
    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(0)),
        providerBasePath: 'home-000',
        scope: { backend: 'opfs' },
      }),
    ).resolves.toEqual({ status: 'deleted', remaining: [], absence: 'unknown' });
  });

  it('should take the manifest first and the identity record last (review M2)', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const unlinked: string[] = [];
    const { unlink } = profile.providers.home;
    vi.spyOn(profile.providers.home, 'unlink').mockImplementation(async function (this: unknown, path: string) {
      unlinked.push(path);
      return Reflect.apply(unlink, this, [path]);
    } as typeof unlink);
    await profile.writeBehind('home', 'home-002/main.ts', new TextEncoder().encode('export {};'));

    await profile.service.permanentlyDeleteProjectDirectory({
      ...migratedRouteKeys(discoveryProfileHomeId(2)),
      providerBasePath: 'home-002',
      scope: { backend: 'opfs' },
    });

    expect(unlinked[0]).toBe('home-002/tau.json');
    expect(unlinked.at(-1)).toBe(`home-002/${projectIdentityPath}`);
  });
});

/* S4, the interrupted removal: every state a removal can be cut short in, and the replay that finishes it. */
describe('the replay of an interrupted removal (FW3)', () => {
  const projectId = discoveryProfileHomeId(2);
  const states = [
    {
      name: 'part of the contents removed, both markers left',
      write: async (profile: DiscoveryProfile) => {
        await profile.writeBehind('home', 'home-002/src/kept.ts', new TextEncoder().encode('x'));
      },
      remove: [] as string[],
      status: 'deleted',
    },
    {
      name: 'the manifest removed, the identity record left',
      write: async () => undefined,
      remove: ['home-002/tau.json'],
      status: 'deleted',
    },
    {
      /* Review M2: the manifest goes first, so the rest of the contents may still be there. */
      name: 'the manifest removed, contents and the identity record left',
      write: async (profile: DiscoveryProfile) => {
        await profile.writeBehind('home', 'home-002/src/left.ts', new TextEncoder().encode('x'));
        await profile.writeBehind('home', 'home-002/.tau/chats/c/chat.json', new TextEncoder().encode('{}'));
      },
      remove: ['home-002/tau.json'],
      status: 'deleted',
    },
    {
      /* Review m2: no identity record is left to name the id, so the husk is removed and reported absent. */
      name: 'both markers removed, the state directory left',
      write: async () => undefined,
      remove: ['home-002/tau.json', `home-002/${projectIdentityPath}`],
      status: 'absent',
    },
    {
      name: 'everything removed but the directory',
      write: async () => undefined,
      remove: ['home-002/tau.json', 'home-002/.tau'],
      status: 'absent',
    },
    { name: 'the directory removed', write: async () => undefined, remove: ['home-002'], status: 'absent' },
  ] as const;

  it.each(states)('should finish a removal cut short with $name', async ({ write, remove, status }) => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    await write(profile);
    for (const path of remove) {
      // oxlint-disable-next-line no-await-in-loop -- The interrupted state, one entry at a time.
      await profile.removeBehind('home', path);
    }

    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(projectId),
        providerBasePath: 'home-002',
        scope: { backend: 'opfs' },
      }),
    ).resolves.toEqual({ status, remaining: [], absence: 'absent' });
    expect(await profile.providers.home.exists('home-002')).toBe(false);
  });

  it.each([
    {
      name: 'files and no identity record',
      write: async (profile: DiscoveryProfile) => {
        await profile.removeBehind('home', 'home-002/.tau');
        await profile.writeBehind('home', 'home-002/notes.txt', new TextEncoder().encode('keep'));
      },
    },
    {
      name: 'a file where the state directory would be',
      write: async (profile: DiscoveryProfile) => {
        await profile.removeBehind('home', 'home-002/.tau');
        await profile.writeBehind('home', 'home-002/.tau', new TextEncoder().encode('not a directory'));
      },
    },
    {
      name: 'an identity record naming another id',
      write: async (profile: DiscoveryProfile) => {
        await profile.writeBehind('home', `home-002/${projectIdentityPath}`, identity(discoveryProfileHomeId(3)));
      },
    },
  ])('should leave a manifest-less directory holding $name alone', async ({ write }) => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    await profile.removeBehind('home', 'home-002/tau.json');
    await write(profile);

    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(projectId),
        providerBasePath: 'home-002',
        scope: { backend: 'opfs' },
      }),
    ).resolves.toEqual({ status: 'unidentifiable' });
    expect(await profile.providers.home.exists('home-002')).toBe(true);
  });

  /* Review m2: an empty directory that never held the id is not reported as a deletion of it. */
  it('should report an empty directory that never held the id absent', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    await profile.writeBehind('home', 'stranger/x', new Uint8Array());
    await profile.removeBehind('home', 'stranger/x');

    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(3)),
        providerBasePath: 'stranger',
        scope: { backend: 'opfs' },
      }),
    ).resolves.toMatchObject({ status: 'absent' });
  });
});

/* The adversarial review of FW3: what may prove a copy, and what remains. */
describe('only a different, whole directory proves a copy (FW3 review M1, M2, m1)', () => {
  /** Make the folder's provider resolve `FOLDER-000` to `folder-000`, as a case-folding volume does. */
  const foldCase = (profile: DiscoveryProfile): void => {
    const provider = profile.providers.workspace;
    const fold = (path: string): string => path.replace(/^FOLDER-000/u, 'folder-000');
    for (const name of ['readFile', 'exists', 'stat', 'readdir', 'readdirEntries'] as const) {
      const method: unknown = Reflect.get(provider, name);
      if (typeof method === 'function') {
        const folded = async (path: string, ...rest: unknown[]): Promise<unknown> =>
          Reflect.apply(method, provider, [fold(path), ...rest]) as Promise<unknown>;
        Object.defineProperty(provider, name, { configurable: true, writable: true, value: folded });
        onTestFinished(() => {
          Reflect.deleteProperty(provider, name);
        });
      }
    }
    const { refresh } = provider;
    if (refresh !== undefined) {
      vi.spyOn(provider, 'refresh').mockImplementation(async (paths?: readonly string[]) =>
        Reflect.apply(refresh, provider, [paths?.map((path) => fold(path))]),
      );
    }
  };

  /* T1: a locator spelled in another case reads the target's own files on a case-folding root. */
  it('should not count the target, spelled another way, as its own surviving copy', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);
    foldCase(profile);
    const projectId = discoveryProfileWorkspaceId(0);
    const alias = workspaceAt(roots, 'FOLDER-000');

    const result = await profile.service.permanentlyDeleteProjectDirectory({
      ...migratedRouteKeys(projectId),
      providerBasePath: 'folder-000',
      scope: profile.workspaceScope,
      copy: true,
      locations: [alias],
    });

    expect(result).toMatchObject({ status: 'copy-unproven', reason: 'absent' });
    vi.restoreAllMocks();
    expect(await directoriesCarrying(profile, projectId)).toEqual(['workspace:folder-000']);
  });

  it('should not list a directory under another spelling after a probe reads it', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);
    foldCase(profile);

    await profile.service.probeProjectDirectories({
      projectId: discoveryProfileWorkspaceId(0),
      locators: [workspaceAt(roots, 'FOLDER-000')],
    });
    const { entries } = await profile.service.listProjectManifests();

    expect(entries.map((entry) => entry.locator.relativeDirectory)).not.toContain('FOLDER-000');
  });

  /* T4 / M2: a removal cut short in its contents must leave a directory that proves no copy. */
  it('should not let a directory whose removal was cut short prove a copy', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const projectId = discoveryProfileHomeId(0);
    await profile.writeBehind('workspace', 'copy-000/main.ts', new TextEncoder().encode('export {};'));
    const { readdir } = profile.providers.workspace;
    let cut = true;
    vi.spyOn(profile.providers.workspace, 'readdir').mockImplementation(async function (
      this: unknown,
      path: string,
      ...rest: unknown[]
    ) {
      if (path === 'copy-000' && cut) {
        cut = false;
        throw unreadable();
      }
      return Reflect.apply(readdir, this, [path, ...rest]) as Promise<string[]>;
    } as typeof readdir);
    /* Tab 1 deletes the folder copy and dies in its contents. */
    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(projectId),
        providerBasePath: 'copy-000',
        scope: profile.workspaceScope,
        copy: true,
      }),
    ).rejects.toThrow();
    vi.restoreAllMocks();

    /* Tab 2 deletes the Home copy, proven by the folder copy before tab 1 began. */
    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(projectId),
        providerBasePath: 'home-000',
        scope: { backend: 'opfs' },
        copy: true,
      }),
    ).resolves.toMatchObject({ status: 'copy-unproven' });
    expect(await directoriesCarrying(profile, projectId)).toContain('home:home-000');
  });

  it('should finish, on replay, a removal cut short after its manifest', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    await profile.writeBehind('workspace', 'copy-000/main.ts', new TextEncoder().encode('export {};'));
    await profile.removeBehind('workspace', 'copy-000/tau.json');

    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(0)),
        providerBasePath: 'copy-000',
        scope: profile.workspaceScope,
        copy: true,
      }),
    ).resolves.toMatchObject({ status: 'deleted' });
    expect(await profile.providers.workspace.exists('copy-000')).toBe(false);
  });

  it('should leave out a location the caller says is under a pending delete', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);

    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(0)),
        providerBasePath: 'home-000',
        scope: { backend: 'opfs' },
        copy: true,
        exclude: [{ storageRootKey: roots.workspace, relativeDirectory: 'copy-000' }],
      }),
      /* Review N2: a copy it was told to leave out is not proof of absence either: it could not be counted. */
    ).resolves.toEqual({ status: 'copy-unproven', reason: 'unknown' });
    const { locations } = await profile.service.probeProjectDirectories({
      projectId: discoveryProfileHomeId(0),
      known: true,
      exclude: [{ storageRootKey: roots.workspace, relativeDirectory: 'copy-000' }],
    });
    expect(locations.map((location) => location.locator.relativeDirectory)).toEqual(['home-000']);
  });

  it('should name the folder it could not read when it refuses a copy delete', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);
    loseRoot(roots.home);

    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(0)),
        providerBasePath: 'copy-000',
        scope: profile.workspaceScope,
        copy: true,
      }),
    ).resolves.toEqual({ status: 'copy-unproven', reason: 'unknown', unavailable: [homeAt(roots, 'home-000')] });
  });

  /* Review N1: a folder in the permission prompt after a restart, with nothing in the index, cannot be swept, and no
   * known location names it: the answer is unknown, never absent. */
  it('should answer unknown, naming nothing, when the sweep cannot read a root and nothing was nominated', async () => {
    const profile = await profileOf();
    const roots = await rootsOf(profile);
    loseRoot(roots.workspace);

    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(1)),
        providerBasePath: 'home-001',
        scope: { backend: 'opfs' },
        copy: true,
      }),
    ).resolves.toEqual({ status: 'copy-unproven', reason: 'unknown' });
  });

  /* Review budget: the exact listing is paid only where an alias can be the target, a copy in the target's own root
   * that a caller or the index nominated; a copy in another root, or one the sweep listed in the same hold, needs none. */
  it("should list the root of a same-root nominated copy, and only that root's", async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    const roots = await rootsOf(profile);
    await profile.writeBehind('home', 'home-000-copy/tau.json', manifest('Home 0 copy'));
    await profile.writeBehind('home', `home-000-copy/${projectIdentityPath}`, identity(discoveryProfileHomeId(0)));

    const { result, cost } = await profile.measure(async () =>
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(0)),
        providerBasePath: 'home-000',
        scope: { backend: 'opfs' },
        copy: true,
        locations: [homeAt(roots, 'home-000-copy')],
      }),
    );

    expect(result).toMatchObject({ status: 'deleted' });
    expect(cost.counters['discovery.listing']).toBe(1);
    expect(cost.providers.home.listings).toBeGreaterThanOrEqual(1);
    expect(cost.providers.workspace.listings).toBe(0);
  });

  it('should prove a copy the sweep found without listing its root again', async () => {
    const profile = await profileOf();
    const roots = await rootsOf(profile);

    const { result, cost } = await profile.measure(async () =>
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(0)),
        providerBasePath: 'copy-000',
        scope: profile.workspaceScope,
        copy: true,
      }),
    );

    expect(result).toEqual({ status: 'deleted', remaining: [homeAt(roots, 'home-000')] });
    /* The sweep's own listings, one per root, and no other. */
    expect(cost.counters).toMatchObject({ 'discovery.identitySweep': 1, 'discovery.listing': 2 });
  });

  /* T2 / m1: an identity record with no manifest is a husk, not a copy to keep state for. */
  it('should not name a husk the sweep finds as a remaining copy', async () => {
    const profile = await profileOf();
    await profile.service.listProjectManifests();
    await profile.removeBehind('workspace', 'copy-000/tau.json');

    await expect(
      profile.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(discoveryProfileHomeId(0)),
        providerBasePath: 'home-000',
        scope: { backend: 'opfs' },
      }),
    ).resolves.toEqual({ status: 'deleted', remaining: [], absence: 'unknown' });
  });
});

/** The provider calls a fault is injected at. */
const faultedMethods = ['readFile', 'readdir', 'readdirEntries', 'exists', 'unlink', 'rmdir', 'refresh'] as const;

/**
 * Make the `fault`-th provider call across both roots throw, counting from the next call (0: count only), until
 * `restore` puts the providers' own methods back.
 */
const injectFault = (
  profile: DiscoveryProfile,
  fault: number,
): Readonly<{ calls: () => number; restore: () => void }> => {
  const counter = { calls: 0 };
  const wrap = (method: (...arguments_: unknown[]) => Promise<unknown>) =>
    async function (this: unknown, ...arguments_: unknown[]): Promise<unknown> {
      counter.calls += 1;
      if (counter.calls === fault) {
        throw unreadable();
      }
      return Reflect.apply(method, this, arguments_);
    };
  const wrapped: Array<Readonly<{ provider: FileSystemProvider; name: string }>> = [];
  for (const provider of [profile.providers.home, profile.providers.workspace]) {
    for (const name of faultedMethods) {
      const method: unknown = Reflect.get(provider, name);
      if (typeof method === 'function') {
        Object.defineProperty(provider, name, {
          configurable: true,
          writable: true,
          value: wrap(method as (...arguments_: unknown[]) => Promise<unknown>),
        });
        wrapped.push({ provider, name });
      }
    }
  }
  return {
    calls: () => counter.calls,
    restore: () => {
      for (const { provider, name } of wrapped.splice(0)) {
        Reflect.deleteProperty(provider, name);
      }
    },
  };
};

/* S6: a fault at any provider call of the delete. Whatever fails, no directory is removed unless it held the id, no
 * answer claims absence or a remaining copy that a from-scratch read contradicts, and a replay finishes the delete. */
describe('a fault at each provider call of a delete (FW3, S6)', () => {
  const runs = [
    { name: 'a copy, the other copy proven', target: 'copy-000', copy: true, others: ['home:home-000'] },
    { name: 'a sole copy', target: 'home-002', copy: false, others: [] },
  ] as const;

  it.each(runs)(
    'should stay safe and replay to the end for $name',
    async ({ target, copy, others }) => {
      const scopeOf = (profile: DiscoveryProfile) =>
        target.startsWith('copy-') ? profile.workspaceScope : ({ backend: 'opfs' } as const);
      const projectId = target === 'copy-000' ? discoveryProfileHomeId(0) : discoveryProfileHomeId(2);
      const targetKey = `${target.startsWith('copy-') ? 'workspace' : 'home'}:${target}`;
      /* How many provider calls a delete makes with no fault. */
      const baseline = await profileOf();
      await baseline.service.listProjectManifests();
      const counted = injectFault(baseline, 0);
      await baseline.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(projectId),
        providerBasePath: target,
        scope: scopeOf(baseline),
        copy,
      });
      const total = counted.calls();
      counted.restore();
      expect(total).toBeGreaterThan(5);

      for (let fault = 1; fault <= total; fault += 1) {
        // oxlint-disable-next-line no-await-in-loop -- One fresh profile per injected fault.
        const profile = await createDiscoveryProfile(small);
        let injected: ReturnType<typeof injectFault> | undefined;
        try {
          // oxlint-disable-next-line no-await-in-loop -- Setup.
          await profile.service.listProjectManifests();
          // oxlint-disable-next-line no-await-in-loop -- Setup.
          const roots = await rootsOf(profile);
          injected = injectFault(profile, fault);
          let result: PermanentDeleteProjectDirectoryResult | undefined;
          try {
            // oxlint-disable-next-line no-await-in-loop -- The faulted delete.
            result = await profile.service.permanentlyDeleteProjectDirectory({
              ...migratedRouteKeys(projectId),
              providerBasePath: target,
              scope: scopeOf(profile),
              copy,
            });
          } catch {
            result = undefined;
          }
          injected.restore();
          // oxlint-disable-next-line no-await-in-loop -- A from-scratch read.
          const carrying = await directoriesCarrying(profile, projectId);
          const report = `fault ${fault} of ${total}: ${JSON.stringify(result)}; carrying ${JSON.stringify(carrying)}`;
          /* Nothing but the target is ever removed. */
          expect(
            carrying.filter((key) => key !== targetKey),
            report,
          ).toEqual([...others]);
          if (result?.status === 'deleted' || result?.status === 'absent') {
            for (const locator of result.remaining ?? []) {
              expect(carrying, report).toContain(keyOfLocator(roots, locator));
            }
            if (result.absence === 'absent') {
              expect(carrying, report).toEqual([]);
            }
            expect(result.remaining?.length !== 0 || result.absence !== undefined, report).toBe(true);
          }
          if (result?.status === 'copy-unproven') {
            expect(carrying, report).toContain(targetKey);
          }
          /* The replay, healthy, finishes it. */
          // oxlint-disable-next-line no-await-in-loop -- The replay.
          const replay = await profile.service.permanentlyDeleteProjectDirectory({
            ...migratedRouteKeys(projectId),
            providerBasePath: target,
            scope: scopeOf(profile),
            copy,
          });
          // oxlint-disable-next-line no-await-in-loop -- A from-scratch read.
          expect(await directoriesCarrying(profile, projectId), report).toEqual([...others]);
          expect(['deleted', 'absent'], report).toContain(replay.status);
          expect(
            replay.status === 'deleted' || replay.status === 'absent'
              ? (replay.remaining ?? []).map((locator) => keyOfLocator(roots, locator))
              : undefined,
            report,
          ).toEqual([...others]);
        } finally {
          injected?.restore();
          profile.dispose();
        }
      }
    },
    120_000,
  );
});

/*
 * S2 and S11 as a property: for generated folder states (which directories carry the id, across both roots, with
 * copies the index has not heard of) and arbitrary index contents, a delete drops the id's device state (`absent`) only
 * when a from-scratch read finds no directory carrying it, names as remaining only directories that hold it, removes the
 * target only when it held the id, and with `copy` removes nothing unless another copy holds the id afterwards.
 */
describe('what remains, whatever the index holds (FW3, S2 property)', () => {
  it('should answer from storage for any folder state and any index', async () => {
    const projectId = discoveryProfileHomeId(0);
    const other = discoveryProfileHomeId(1);
    const homeDirectories = ['home-000', 'home-001', 'home-002'];
    const workspaceDirectories = ['copy-000', 'folder-000', 'folder-001'];
    const carrier = fc.constantFrom<'id' | 'husk' | 'other' | 'none'>('id', 'husk', 'other', 'none');
    const reading = fc.oneof(
      fc.constant<ProjectDirectoryReading | undefined>(undefined),
      fc.constant<ProjectDirectoryReading>({ kind: 'not-a-project' }),
      fc.constantFrom(projectId, other).map(
        (id): ProjectDirectoryReading => ({
          kind: 'identified',
          projectId: id,
          manifest: projectToManifest({
            name: 'x',
            description: '',
            tags: [],
            assets: { main: { entryPath: 'm.ts' } },
          }),
        }),
      ),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          home: fc.array(carrier, { minLength: 3, maxLength: 3 }),
          workspace: fc.array(carrier, { minLength: 3, maxLength: 3 }),
          indexedHome: fc.array(reading, { minLength: 3, maxLength: 3 }),
          indexedWorkspace: fc.array(reading, { minLength: 3, maxLength: 3 }),
          target: fc.nat({ max: 5 }),
          copy: fc.boolean(),
          route: fc.option(fc.nat({ max: 5 }), { nil: undefined }),
        }),
        async ({ home, workspace, indexedHome, indexedWorkspace, target, copy, route }) => {
          const profile = await createDiscoveryProfile({ home: 3, workspace: 3, duplicates: 1 });
          try {
            await profile.service.listProjectManifests();
            const roots = await rootsOf(profile);
            type Place = Readonly<{ root: 'home' | 'workspace'; name: string; locator: ProjectLocator }>;
            const all: Place[] = [
              ...homeDirectories.map((name): Place => ({ root: 'home', name, locator: homeAt(roots, name) })),
              ...workspaceDirectories.map(
                (name): Place => ({ root: 'workspace', name, locator: workspaceAt(roots, name) }),
              ),
            ];
            const carriers = [...home, ...workspace];
            for (const [index, { root, name }] of all.entries()) {
              const carried = carriers[index];
              // oxlint-disable-next-line no-await-in-loop -- Fixture setup, one directory at a time.
              await (carried === 'none'
                ? profile.removeBehind(root, `${name}/.tau`)
                : profile.writeBehind(
                    root,
                    `${name}/${projectIdentityPath}`,
                    identity(carried === 'other' ? other : projectId),
                  ));
              if (carried === 'husk') {
                /* A removal cut short after its manifest: the identity record names the id, and nothing is whole. */
                // oxlint-disable-next-line no-await-in-loop -- Fixture setup.
                await profile.removeBehind(root, `${name}/tau.json`);
              }
            }
            for (const [index, { root, name }] of all.entries()) {
              const indexed = [...indexedHome, ...indexedWorkspace][index];
              const key = root === 'home' ? roots.home : roots.workspace;
              if (indexed !== undefined) {
                profile.index.install(key, name, {
                  version: profile.index.version(key, name),
                  reading: indexed,
                  determined: true,
                });
              }
            }
            const chosen = all[target]!;
            const before = await directoriesCarrying(profile, projectId);
            const wholeBefore = await wholeCopies(profile, projectId);

            const result = await profile.service.permanentlyDeleteProjectDirectory({
              ...migratedRouteKeys(projectId),
              providerBasePath: chosen.name,
              scope: chosen.root === 'home' ? { backend: 'opfs' } : profile.workspaceScope,
              ...(copy ? { copy: true } : {}),
              ...(route === undefined ? {} : { locations: [all[route]!.locator] }),
            });

            const after = await directoriesCarrying(profile, projectId);
            const wholeAfter = await wholeCopies(profile, projectId);
            const chosenKey = `${chosen.root}:${chosen.name}`;
            const report = `${JSON.stringify(result)} before ${JSON.stringify(before)} after ${JSON.stringify(after)} whole ${JSON.stringify(wholeAfter)}`;
            /* No directory but the target is removed, and the target only while it held the id. */
            expect(after, report).toEqual(
              (carriers[target] === 'id' || carriers[target] === 'husk') && result.status === 'deleted'
                ? before.filter((key) => key !== chosenKey)
                : before,
            );
            if (result.status === 'deleted' || result.status === 'absent') {
              /* Device state is dropped only when a from-scratch read finds no copy. */
              if (result.absence === 'absent') {
                expect(after, report).toEqual([]);
              }
              /* Every remaining copy is a whole copy of the id, never a husk (review m1). */
              for (const locator of result.remaining ?? []) {
                expect(wholeAfter, report).toContain(keyOfLocator(roots, locator));
              }
              /* An empty answer is never silent: it says absent or unknown. */
              expect((result.remaining ?? []).length > 0 || result.absence !== undefined, report).toBe(true);
              /* With the Trash waived, a copy survives any delete that removed something. */
              if (copy && result.status === 'deleted' && carriers[target] === 'id') {
                expect(wholeAfter.length, report).toBeGreaterThan(0);
              }
            }
            if (result.status === 'copy-unproven') {
              /* Refused only when no other whole copy existed, and nothing was removed. */
              expect(
                wholeBefore.filter((key) => key !== chosenKey),
                report,
              ).toEqual([]);
              expect(after, report).toEqual(before);
            }
          } finally {
            profile.dispose();
          }
        },
      ),
      { numRuns: 30, seed: 726_905_399 },
    );
  }, 180_000);
});

/**
 * Two tabs, each its own authority, over one Home in OPFS with a project id in two directories and nowhere else, and
 * Web Locks that exclude across them as the browser's do. Each tab deletes one of the two copies as the library does:
 * probe the other copy, then delete with `copy` only when the probe proved it (without `copy` the journal asks for the
 * Trash, and this project is not in it, so the delete never reaches the authority).
 */
describe('two tabs deleting the last two copies at once (FW3, copy proof held through the journal)', () => {
  const projectId = discoveryProfileHomeId(7);
  type Step = 'aProbe' | 'aDelete' | 'bProbe' | 'bDelete';
  const orders: ReadonlyArray<readonly Step[]> = [
    ['aProbe', 'aDelete', 'bProbe', 'bDelete'],
    ['aProbe', 'bProbe', 'aDelete', 'bDelete'],
    ['aProbe', 'bProbe', 'bDelete', 'aDelete'],
    ['bProbe', 'aProbe', 'aDelete', 'bDelete'],
    ['bProbe', 'aProbe', 'bDelete', 'aDelete'],
    ['bProbe', 'bDelete', 'aProbe', 'aDelete'],
  ];

  /** Exclusive Web Locks shared by both tabs, granted in request order per name. */
  const sharedLocks = (
    jitter?: () => number,
  ): Readonly<{
    request: (name: string, options: unknown, grant: () => Promise<unknown>) => Promise<unknown>;
    query: () => Promise<unknown>;
  }> => {
    const tails = new Map<string, Promise<void>>();
    return {
      request: async (name, _options, grant) => {
        /* Seeded jitter before each request joins its queue: the tabs' lock requests interleave differently per seed. */
        for (let turns = jitter?.() ?? 0; turns > 0; turns -= 1) {
          // oxlint-disable-next-line no-await-in-loop -- Yield to the other tab, one macrotask at a time.
          await new Promise((resolve) => {
            setTimeout(resolve, 0);
          });
        }
        const previous = tails.get(name) ?? Promise.resolve();
        const released = Promise.withResolvers<void>();
        const tail = (async (): Promise<void> => {
          await previous;
          await released.promise;
        })();
        tails.set(name, tail);
        await previous;
        try {
          return await grant();
        } finally {
          released.resolve();
          if (tails.get(name) === tail) {
            tails.delete(name);
          }
        }
      },
      query: async () => ({ held: [], pending: [] }),
    };
  };

  type Tab = Readonly<{ service: WorkspaceFileService; own: string; others: readonly string[] }> & {
    copy: boolean;
    outcome: string;
  };

  /** One tab per copy, each deleting its own copy, over one Home holding those copies and one other project. */
  const tabsOver = async (
    copies: readonly string[],
    jitter?: () => number,
  ): Promise<Readonly<{ tabs: Tab[]; home: ReturnType<typeof createMockRootHandle> }>> => {
    const home = createMockRootHandle();
    for (const name of [...copies, 'other']) {
      const id = name === 'other' ? discoveryProfileHomeId(8) : projectId;
      // oxlint-disable-next-line no-await-in-loop -- Fixture setup.
      const directory = await home.getDirectoryHandle(name, { create: true });
      for (const [path, bytes] of [
        ['tau.json', manifest(name)],
        [projectIdentityPath, identity(id)],
      ] as const) {
        const slash = path.indexOf('/');
        const holder =
          slash === -1
            ? directory
            : // oxlint-disable-next-line no-await-in-loop -- Fixture setup.
              await directory.getDirectoryHandle(path.slice(0, slash), { create: true });
        // oxlint-disable-next-line no-await-in-loop -- Fixture setup.
        const handle = await holder.getFileHandle(path.slice(slash + 1), { create: true });
        // oxlint-disable-next-line no-await-in-loop -- Fixture setup.
        const writable = await handle.createWritable();
        // oxlint-disable-next-line no-await-in-loop -- Fixture setup.
        await writable.write(bytes);
        // oxlint-disable-next-line no-await-in-loop -- Fixture setup.
        await writable.close();
      }
    }
    vi.stubGlobal('FileSystemObserver', undefined);
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => home }, locks: sharedLocks(jitter) });
    const databasePrefix = `tau-two-tab-delete-${randomUuid()}`;
    const tab = async (own: string): Promise<Tab> => {
      const registry = new ProviderRegistry({ databasePrefix });
      const rootKey = `memory:two-tab-${randomUuid()}`;
      const mountTable = new MountTable();
      mountTable.mount('/', await registry.getProvider({ backend: 'memory', storageRootKey: rootKey }), {
        class: 'authored',
        backend: 'memory',
        storageRootKey: rootKey,
      });
      const service = new WorkspaceFileService({
        providerRegistry: registry,
        resourceQueue: new ResourceQueue(),
        eventBus: new ChangeEventBus(),
        mountTable,
        discoveryIndex: new ProjectDirectoryIndex<ProjectDirectoryReading>(),
      });
      await service.configureProjectRoots({
        projects: [{ backend: 'opfs', ...migratedRouteKeys(projectId), providerBasePath: 'copy-a' }],
        roots: [{ backend: 'opfs' }],
      });
      await service.listProjectManifests();
      disposers.push(() => {
        service.dispose();
      });
      return { service, own, others: copies.filter((name) => name !== own), copy: false, outcome: 'not-run' };
    };
    const tabs: Tab[] = [];
    for (const own of copies) {
      // oxlint-disable-next-line no-await-in-loop -- One tab at a time.
      tabs.push(await tab(own));
    }
    return { tabs, home };
  };

  /** What the library does in one tab: probe the other copies, then delete with `copy` only when one was proven. */
  const probeAndDelete = (homeKey: string) => {
    const probe = async (tab: Tab): Promise<void> => {
      const { locations } = await tab.service.probeProjectDirectories({
        projectId,
        locators: tab.others.map((name) => ({ backend: 'opfs', storageRootKey: homeKey, relativeDirectory: name })),
        known: true,
        except: { storageRootKey: homeKey, relativeDirectory: tab.own },
      });
      tab.copy = locations.some((location) => location.status === 'held');
    };
    const remove = async (tab: Tab): Promise<void> => {
      if (!tab.copy) {
        tab.outcome = 'trash-required';
        return;
      }
      const result = await tab.service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(projectId),
        providerBasePath: tab.own,
        scope: { backend: 'opfs' },
        copy: true,
      });
      tab.outcome = result.status;
    };
    return { probe, remove };
  };

  const copiesLeft = async (home: ReturnType<typeof createMockRootHandle>): Promise<string[]> => {
    const left: string[] = [];
    for await (const [name] of home.entries()) {
      left.push(name);
    }
    return left;
  };

  const twoTabs = async (): Promise<Readonly<{ a: Tab; b: Tab; home: ReturnType<typeof createMockRootHandle> }>> => {
    const { tabs, home } = await tabsOver(['copy-a', 'copy-b']);
    return { a: tabs[0]!, b: tabs[1]!, home };
  };

  /* Review m4: every tab runs at once, and seeded jitter at each lock request interleaves them at the lock queue. */
  it.each([2, 3].flatMap((count) => Array.from({ length: 10 }, (_, seed) => ({ count, seed: seed + 1 }))))(
    'should leave a whole copy when $count tabs delete $count copies at once (seed $seed)',
    async ({ count, seed }) => {
      let state = seed;
      const jitter = (): number => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return state % 4;
      };
      const copies = ['copy-a', 'copy-b', 'copy-c'].slice(0, count);
      const { tabs, home } = await tabsOver(copies, jitter);
      const [root] = await tabs[0]!.service.getRootStatuses();
      const { probe, remove } = probeAndDelete(root!.storageRootKey);

      await Promise.all(
        tabs.map(async (tab) => {
          await probe(tab);
          await remove(tab);
        }),
      );

      const listed = await copiesLeft(home);
      const left = listed.filter((name) => copies.includes(name));
      expect(left.length).toBeGreaterThan(0);
      expect(tabs.filter((tab) => tab.outcome === 'deleted')).toHaveLength(count - left.length);
      for (const tab of tabs.filter((candidate) => left.includes(candidate.own))) {
        expect(['copy-unproven', 'trash-required']).toContain(tab.outcome);
      }
    },
  );

  it.each([
    ...orders.map((order) => ({ order: order.join(' → '), steps: order })),
    { order: 'all at once', steps: [] },
  ])('should leave one copy, or ask for the Trash, when they interleave as $order', async ({ steps }) => {
    const { a, b, home } = await twoTabs();
    const [root] = await a.service.getRootStatuses();
    const { probe, remove } = probeAndDelete(root!.storageRootKey);
    if (steps.length === 0) {
      await Promise.all(
        [a, b].map(async (tab) => {
          await probe(tab);
          await remove(tab);
        }),
      );
    } else {
      for (const step of steps) {
        const tab = step.startsWith('a') ? a : b;
        // oxlint-disable-next-line no-await-in-loop -- The interleaving is the test.
        await (step.endsWith('Probe') ? probe(tab) : remove(tab));
      }
    }

    const left = await copiesLeft(home);
    const survivor = left.find((name) => name === 'copy-a' || name === 'copy-b');
    expect(left.filter((name) => name.startsWith('copy-'))).toHaveLength(1);
    const [kept, deleted] = survivor === 'copy-a' ? [a, b] : [b, a];
    expect(deleted.outcome).toBe('deleted');
    expect(['copy-unproven', 'trash-required']).toContain(kept.outcome);
    expect(left).toContain('other');
  });
});
