// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for tests
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectIdSchema, projectToManifest, serializeProjectManifest } from '@taucad/types';
import {
  parseProjectIdentityBytes,
  projectIdentityPath,
  serializeProjectIdentity,
} from '@taucad/project-core/identity';
import { NodeFsProviderClient } from '#backend/node/client.js';
import { isInsideRealPath } from '#backend/scope.js';
import { serveNodeFsProvider } from '#backend/node/host.js';
import { ChangeEventBus } from '#change-event-bus.js';
import { MountTable } from '#mount-table.js';
import type { ProjectLocator, StorageRootConfig } from '#mount-table.js';
import { tauPathPolicy } from '#path-registry.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { createDiscoveryProfile, discoveryProfileWorkspaceId } from '#testing/discovery-profile.js';
import { createMockRootHandle } from '#testing/mock-handle-factory.js';
import { migratedRouteKeys } from '#testing/route-keys.js';
import type { DiscoveryProfile } from '#testing/discovery-profile.js';
import { exampleWorkspaceId } from '#testing/example-ids.js';
import type { FileSystemProvider } from '#types.js';
import { WorkspaceFileService } from '#workspace-file-service.js';

/**
 * Project identity working copies W6: the alias guard and the identity restore. Discovery reads only a root's
 * immediate children, so one directory reached twice is a pair of roots that are one folder, or on a disk host a child
 * linked to a directory another name already reaches (OQ10, I10). A directory whose identity record is missing takes
 * back the id its repository's own remote names, whatever the remote is called (OQ11, F4).
 */

const manifestBytes = (name: string): Uint8Array<ArrayBuffer> =>
  serializeProjectManifest(
    projectToManifest({ name, description: '', tags: [], assets: { main: { entryPath: 'main.ts' } } }),
  );
const identityBytes = (projectId: string): Uint8Array<ArrayBuffer> =>
  serializeProjectIdentity({ version: 1, projectId });

const clonedId = projectIdSchema.parse('proj_clonedclonedclonedclo');
const apiOrigin = 'https://api.tau.test';
/** This deployment's repository URL test, as the page's worker passes it: the id a `/v1/git/<id>.git` URL names. */
const repositoryProjectId = (remoteUrl: string): string | undefined =>
  new RegExp(`^${apiOrigin.replaceAll('.', String.raw`\.`)}/v1/git/([\\w-]+)\\.git$`, 'u').exec(remoteUrl)?.[1];

const gitConfig = (remotes: Readonly<Record<string, string>>): string =>
  [
    '[core]',
    '\trepositoryformatversion = 0',
    ...Object.entries(remotes).flatMap(([name, url]) => [
      `[remote "${name}"]`,
      `\turl = ${url}`,
      `\tfetch = +refs/heads/*:refs/remotes/${name}/*`,
    ]),
    '',
  ].join('\n');

describe('alias guard on a disk host (OQ10)', () => {
  const writeProject = (directory: string, projectId: string): void => {
    mkdirSync(join(directory, '.tau'), { recursive: true });
    writeFileSync(join(directory, 'tau.json'), manifestBytes(projectId));
    writeFileSync(join(directory, projectIdentityPath), identityBytes(projectId));
  };

  /** A node authority over a sandbox: Home, and whatever roots the row adds beside it. */
  const nodeAuthority = (): Readonly<{ sandbox: string; home: string; service: WorkspaceFileService }> => {
    const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'tau-alias-guard-')));
    const home = join(sandbox, 'home');
    mkdirSync(home);
    const { port1, port2 } = new MessageChannel();
    const server = serveNodeFsProvider(port2, {
      policy: tauPathPolicy,
      allowRoot: (candidate) => candidate.startsWith(sandbox),
    });
    const service = new WorkspaceFileService({
      providerRegistry: new ProviderRegistry({ createNodeFsPort: async () => port1 }),
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
      mountTable: new MountTable(),
    });
    onTestFinished(async () => {
      service.dispose();
      await server.close();
      port2.close();
      rmSync(sandbox, { recursive: true, force: true });
    });
    return { sandbox, home, service };
  };

  it('should scan only the earlier of two roots that are one folder, and report the later one as an alias', async () => {
    const { sandbox, home, service } = nodeAuthority();
    const folder = join(sandbox, 'Designs');
    writeProject(join(folder, 'gearbox'), 'proj_gearboxgearboxgearbox');
    const alias = join(sandbox, 'Designs link');
    symlinkSync(folder, alias, 'dir');
    await service.configureProjectRoots({
      projects: [],
      roots: [
        { backend: 'node', path: home },
        { backend: 'node', path: folder },
        { backend: 'node', path: alias },
      ],
    });

    const result = await service.listProjectManifests();

    expect(result.entries.map((entry) => [entry.locator.storageRootKey, entry.locator.relativeDirectory])).toEqual([
      [`node:${folder}`, 'gearbox'],
    ]);
    expect(result.roots).toEqual([
      { status: 'complete', root: { backend: 'node', path: home } },
      { status: 'complete', root: { backend: 'node', path: folder } },
      { status: 'inaccessible', root: { backend: 'node', path: alias }, reason: 'alias', aliasOf: `node:${folder}` },
    ]);
  });

  /* Review M2 (c), m5: which of two roots that are one folder is read is not the order their workspace ids sort in. The
   * root that already holds rows is read, so its rows stay where they are, whichever comes first in the list. */
  it.each([
    ['the later', 2, 1],
    ['the earlier', 1, 2],
  ] as const)(
    'should read the root of two that are one folder that holds rows, when it is %s in the list',
    async (_case, routed, other) => {
      const { sandbox, home, service } = nodeAuthority();
      const folder = join(sandbox, 'Designs');
      const id = 'proj_gearboxgearboxgearbox';
      writeProject(join(folder, 'gearbox'), id);
      const alias = join(sandbox, 'A link');
      symlinkSync(folder, alias, 'dir');
      const roots: StorageRootConfig[] = [
        { backend: 'node', path: home },
        { backend: 'node', path: alias },
        { backend: 'node', path: folder },
      ];
      const routedRoot = roots[routed] as Extract<StorageRootConfig, { backend: 'node' }>;
      await service.configureProjectRoots({
        projects: [{ ...migratedRouteKeys(id), backend: 'node', path: routedRoot.path, providerBasePath: 'gearbox' }],
        roots,
      });

      for (const _pass of [1, 2]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Two passes in turn: the choice holds from pass to pass.
        const result = await service.listProjectManifests();

        expect(result.entries.map((entry) => entry.locator.storageRootKey)).toEqual([`node:${routedRoot.path}`]);
        expect(result.roots[routed]).toMatchObject({ status: 'complete' });
        expect(result.roots[other]).toMatchObject({
          status: 'inaccessible',
          reason: 'alias',
          aliasOf: `node:${routedRoot.path}`,
        });
      }
    },
  );

  it('should list a directory once when a sibling links to it, keeping the directory itself', async () => {
    const { sandbox, home, service } = nodeAuthority();
    const folder = join(sandbox, 'Designs');
    writeProject(join(folder, 'gearbox'), 'proj_gearboxgearboxgearbox');
    writeProject(join(folder, 'bracket'), 'proj_bracketbracketbracket');
    symlinkSync(join(folder, 'gearbox'), join(folder, 'a-gearbox-link'), 'dir');
    await service.configureProjectRoots({
      projects: [],
      roots: [
        { backend: 'node', path: home },
        { backend: 'node', path: folder },
      ],
    });

    const result = await service.listProjectManifests();

    expect(result.entries.map((entry) => entry.locator.relativeDirectory)).toEqual(['bracket', 'gearbox']);
    expect(result.roots.every((root) => root.status === 'complete')).toBe(true);
  });

  /* Review m4: a link to a directory with no identity of its own is listed once too, and nothing is written to it. */
  it.each([
    ['a folder that asks to be adopted', 'adoption-required'],
    ['a declaration that does not parse', 'invalid'],
  ] as const)('should list a directory once when a sibling links to %s', async (_case, status) => {
    const { sandbox, home, service } = nodeAuthority();
    const folder = join(sandbox, 'Designs');
    /* A state directory with no declaration asks to be adopted; a declaration that does not parse is invalid. */
    mkdirSync(join(folder, 'gearbox', '.tau'), { recursive: true });
    if (status === 'invalid') {
      writeFileSync(join(folder, 'gearbox', 'tau.json'), '{ not json');
    }
    symlinkSync(join(folder, 'gearbox'), join(folder, 'a-gearbox-link'), 'dir');
    await service.configureProjectRoots({
      projects: [],
      roots: [
        { backend: 'node', path: home },
        { backend: 'node', path: folder },
      ],
    });

    const result = await service.listProjectManifests();

    expect(result.entries.map((entry) => [entry.locator.relativeDirectory, entry.status])).toEqual([
      ['gearbox', status],
    ]);
    expect(existsSync(join(folder, 'gearbox', projectIdentityPath))).toBe(false);
  });

  /* Review m3: real paths are read for the roots and for copies of one id, never for every directory. */
  it('should read one real path per available disk root and per copy of an id, and none for any other directory', async () => {
    const { sandbox, home, service } = nodeAuthority();
    const folder = join(sandbox, 'Designs');
    writeProject(join(folder, 'gearbox'), 'proj_gearboxgearboxgearbox');
    writeProject(join(folder, 'gearbox copy'), 'proj_gearboxgearboxgearbox');
    for (const name of ['bracket', 'housing', 'spindle', 'cover']) {
      writeProject(join(folder, name), `proj_${name.padEnd(21, name)}`);
    }
    await service.configureProjectRoots({
      projects: [],
      roots: [
        { backend: 'node', path: home },
        { backend: 'node', path: folder },
      ],
    });
    const realPath = vi.spyOn(NodeFsProviderClient.prototype, 'realPath');
    onTestFinished(() => {
      realPath.mockRestore();
    });

    const result = await service.listProjectManifests();

    expect(result.entries).toHaveLength(6);
    expect(realPath.mock.calls.map(([path]) => path).sort()).toEqual(['', '', 'gearbox', 'gearbox copy']);
  });

  /* Review B1: a copy delete skips the Trash only on a different directory read holding the id. A link to the target, or
   * the target reached through a root that is one folder with its own, is the target: it never proves a copy. */
  describe('before a copy delete (review B1)', () => {
    const id = 'proj_gearboxgearboxgearbox';
    const deleteCopy = async (
      service: WorkspaceFileService,
      folder: string,
      locations?: ReadonlyArray<Readonly<{ storageRootKey: string; path: string }>>,
    ) =>
      service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(id),
        providerBasePath: 'gearbox',
        scope: { backend: 'node', path: folder },
        copy: true,
        ...(locations === undefined
          ? {}
          : {
              locations: locations.map(
                ({ storageRootKey, path }): ProjectLocator => ({
                  backend: 'node',
                  storageRootKey,
                  path,
                  relativeDirectory: 'gearbox',
                }),
              ),
            }),
      });

    it('should neither probe a sibling link to the target as a copy nor delete the target on it', async () => {
      const { sandbox, home, service } = nodeAuthority();
      const folder = join(sandbox, 'Designs');
      writeProject(join(folder, 'gearbox'), id);
      writeFileSync(join(folder, 'gearbox', 'main.ts'), 'precious');
      symlinkSync(join(folder, 'gearbox'), join(folder, 'a-link'), 'dir');
      await service.configureProjectRoots({
        projects: [],
        roots: [
          { backend: 'node', path: home },
          { backend: 'node', path: folder },
        ],
      });
      await service.listProjectManifests();

      const probe = await service.probeProjectDirectories({
        projectId: projectIdSchema.parse(id),
        known: true,
        locators: [{ backend: 'node', storageRootKey: `node:${folder}`, path: folder, relativeDirectory: 'a-link' }],
        except: { storageRootKey: `node:${folder}`, relativeDirectory: 'gearbox' },
      });

      expect(probe.locations.filter((location) => location.status === 'held')).toEqual([]);
      await expect(deleteCopy(service, folder)).resolves.toEqual({ status: 'copy-unproven', reason: 'absent' });
      expect(existsSync(join(folder, 'gearbox', 'main.ts'))).toBe(true);
    });

    it.each([
      ['nominated by the caller', true],
      ['found by the identity sweep', false],
    ])(
      'should not delete the target on itself reached through a root that is one folder with its own, %s',
      async (_case, nominated) => {
        const { sandbox, home, service } = nodeAuthority();
        const folder = join(sandbox, 'Designs');
        const alias = join(sandbox, 'Designs link');
        writeProject(join(folder, 'gearbox'), id);
        writeFileSync(join(folder, 'gearbox', 'main.ts'), 'precious');
        symlinkSync(folder, alias, 'dir');
        await service.configureProjectRoots({
          projects: [],
          roots: [
            { backend: 'node', path: home },
            { backend: 'node', path: folder },
            { backend: 'node', path: alias },
          ],
        });
        await service.listProjectManifests();

        const result = await deleteCopy(
          service,
          folder,
          nominated ? [{ storageRootKey: `node:${alias}`, path: alias }] : undefined,
        );

        expect(result).toMatchObject({ status: 'copy-unproven' });
        expect(existsSync(join(folder, 'gearbox', 'main.ts'))).toBe(true);
        /* A root the pass found to be an alias is never probed: its directories are the read root's. */
        const probe = await service.probeProjectDirectories({
          projectId: projectIdSchema.parse(id),
          locators: [{ backend: 'node', storageRootKey: `node:${alias}`, path: alias, relativeDirectory: 'gearbox' }],
        });
        expect(probe.locations).toEqual([]);
      },
    );

    /* Review round 2, B1-nested: a copy whose folder is inside the target goes with it, so it never proves a copy; nor
     * does one that holds the target, which cannot be told apart from it. */
    it('should not delete the target on a sibling link to a directory inside it, nor name that directory remaining', async () => {
      const { sandbox, home, service } = nodeAuthority();
      const folder = join(sandbox, 'Designs');
      writeProject(join(folder, 'gearbox'), id);
      writeProject(join(folder, 'gearbox', 'inner'), id);
      writeFileSync(join(folder, 'gearbox', 'main.ts'), 'precious');
      symlinkSync(join(folder, 'gearbox', 'inner'), join(folder, 'zlink'), 'dir');
      await service.configureProjectRoots({
        projects: [],
        roots: [
          { backend: 'node', path: home },
          { backend: 'node', path: folder },
        ],
      });
      await service.listProjectManifests();

      await expect(deleteCopy(service, folder)).resolves.toEqual({ status: 'copy-unproven', reason: 'absent' });
      expect(existsSync(join(folder, 'gearbox', 'main.ts'))).toBe(true);

      const deleted = await service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(id),
        providerBasePath: 'gearbox',
        scope: { backend: 'node', path: folder },
      });

      expect(deleted).toMatchObject({ status: 'deleted', remaining: [] });
    });

    it('should not delete the target on a directory of a root nested inside it', async () => {
      const { sandbox, home, service } = nodeAuthority();
      const folder = join(sandbox, 'Designs');
      const nested = join(folder, 'gearbox');
      writeProject(nested, id);
      writeProject(join(nested, 'inner'), id);
      writeFileSync(join(nested, 'main.ts'), 'precious');
      await service.configureProjectRoots({
        projects: [],
        roots: [
          { backend: 'node', path: home },
          { backend: 'node', path: folder },
          { backend: 'node', path: nested },
        ],
      });
      await service.listProjectManifests();

      for (const nominated of [true, false]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Nominated, then found by the sweep, in turn.
        const result = await service.permanentlyDeleteProjectDirectory({
          ...migratedRouteKeys(id),
          providerBasePath: 'gearbox',
          scope: { backend: 'node', path: folder },
          copy: true,
          ...(nominated
            ? {
                locations: [
                  { backend: 'node', storageRootKey: `node:${nested}`, path: nested, relativeDirectory: 'inner' },
                ],
              }
            : {}),
        });

        expect(result).toMatchObject({ status: 'copy-unproven' });
        expect(existsSync(join(nested, 'main.ts'))).toBe(true);
      }
    });

    it.each([
      ['nominated by the caller', true],
      ['found by the identity sweep', false],
    ])('should answer unknown, never a copy, for a directory that holds the target, %s', async (_case, nominated) => {
      const { sandbox, home, service } = nodeAuthority();
      const folder = join(sandbox, 'Designs');
      const nested = join(folder, 'gearbox');
      if (nominated) {
        writeProject(nested, id);
      }
      writeProject(join(nested, 'inner'), id);
      writeFileSync(join(nested, 'inner', 'main.ts'), 'precious');
      await service.configureProjectRoots({
        projects: [],
        roots: [
          { backend: 'node', path: home },
          { backend: 'node', path: folder },
          { backend: 'node', path: nested },
        ],
      });
      await service.listProjectManifests();
      /* Written after the pass, so only the sweep finds it. */
      if (!nominated) {
        writeProject(nested, id);
      }
      const holder: ProjectLocator = {
        backend: 'node',
        storageRootKey: `node:${folder}`,
        path: folder,
        relativeDirectory: 'gearbox',
      };

      if (nominated) {
        const probe = await service.probeProjectDirectories({
          projectId: projectIdSchema.parse(id),
          locators: [holder],
          except: { storageRootKey: `node:${nested}`, relativeDirectory: 'inner' },
        });
        expect(probe.locations).toEqual([{ locator: holder, status: 'unknown' }]);
      }
      const result = await service.permanentlyDeleteProjectDirectory({
        ...migratedRouteKeys(id),
        providerBasePath: 'inner',
        scope: { backend: 'node', path: nested },
        copy: true,
        ...(nominated ? { locations: [holder] } : {}),
      });

      /* Review round 3: the holder was read, so no advice to reconnect it is given; it is not named. */
      expect(result).toEqual({ status: 'copy-unproven', reason: 'unknown' });
      expect(existsSync(join(nested, 'inner', 'main.ts'))).toBe(true);
    });

    /* Review round 2, m-b: a real path that cannot be read, the target's or the copy's, proves nothing. */
    it.each([
      ['the target', 'gearbox'],
      ['the copy', 'spare'],
    ])('should not delete the target when the real path of %s cannot be read', async (_case, unreadable) => {
      const { sandbox, home, service } = nodeAuthority();
      const folder = join(sandbox, 'Designs');
      const other = join(sandbox, 'Backup');
      writeProject(join(folder, 'gearbox'), id);
      writeProject(join(other, 'spare'), id);
      await service.configureProjectRoots({
        projects: [],
        roots: [
          { backend: 'node', path: home },
          { backend: 'node', path: folder },
          { backend: 'node', path: other },
        ],
      });
      await service.listProjectManifests();
      const { realPath } = NodeFsProviderClient.prototype;
      const refused = vi.spyOn(NodeFsProviderClient.prototype, 'realPath').mockImplementation(async function (
        this: NodeFsProviderClient,
        path: string,
      ) {
        if (path === unreadable) {
          throw new Error('The host could not read the real path.');
        }
        return realPath.call(this, path);
      });
      onTestFinished(() => {
        refused.mockRestore();
      });

      await expect(deleteCopy(service, folder)).resolves.toMatchObject({
        status: 'copy-unproven',
        reason: 'unknown',
      });
      expect(existsSync(join(folder, 'gearbox'))).toBe(true);
    });

    it('should still delete a copy without the Trash on a different directory that holds the id', async () => {
      const { sandbox, home, service } = nodeAuthority();
      const folder = join(sandbox, 'Designs');
      const other = join(sandbox, 'Backup');
      writeProject(join(folder, 'gearbox'), id);
      writeProject(join(other, 'gearbox'), id);
      symlinkSync(join(folder, 'gearbox'), join(folder, 'a-link'), 'dir');
      await service.configureProjectRoots({
        projects: [],
        roots: [
          { backend: 'node', path: home },
          { backend: 'node', path: folder },
          { backend: 'node', path: other },
        ],
      });
      await service.listProjectManifests();
      const realPath = vi.spyOn(NodeFsProviderClient.prototype, 'realPath');
      onTestFinished(() => {
        realPath.mockRestore();
      });

      const result = await deleteCopy(service, folder);

      expect(result).toMatchObject({ status: 'deleted', remaining: [{ storageRootKey: `node:${other}` }] });
      expect(existsSync(join(folder, 'gearbox'))).toBe(false);
      /* Review m3: one real path for the target and one per location read holding the id (the link the index still
       * nominates, and the copy), none per directory. */
      expect(realPath.mock.calls.map(([path]) => path).sort()).toEqual(['a-link', 'gearbox', 'gearbox']);
    });
  });

  it('should keep both copies of an id that are two directories, as every other copy is kept', async () => {
    const { sandbox, home, service } = nodeAuthority();
    const folder = join(sandbox, 'Designs');
    writeProject(join(folder, 'gearbox'), 'proj_gearboxgearboxgearbox');
    writeProject(join(folder, 'gearbox copy'), 'proj_gearboxgearboxgearbox');
    await service.configureProjectRoots({
      projects: [],
      roots: [
        { backend: 'node', path: home },
        { backend: 'node', path: folder },
      ],
    });

    const result = await service.listProjectManifests();

    expect(result.entries.map((entry) => entry.locator.relativeDirectory)).toEqual(['gearbox', 'gearbox copy']);
  });
});

describe('a disk real path inside another (review round 2, B1-nested)', () => {
  it.each([
    ['/d/gearbox/inner', '/d/gearbox', true],
    [String.raw`D:\d\gearbox\inner`, String.raw`D:\d\gearbox`, true],
    ['/gearbox', '/', true],
    [String.raw`D:\gearbox`, 'D:\\', true],
    ['/d/gearbox', '/d/gearbox', false],
    ['/d/gearbox copy', '/d/gearbox', false],
    ['/d', '/d/gearbox', false],
    /* Review round 3: on a POSIX path a backslash is a character of a name, never a separator. */
    [String.raw`/d/gear\x`, '/d/gear', false],
    [String.raw`\\host\share\gear\x`, String.raw`\\host\share\gear`, true],
  ])('should place %s inside %s: %s', (path, ancestor, inside) => {
    expect(isInsideRealPath(path, ancestor)).toBe(inside);
  });
});

describe('alias guard in the browser (OQ10)', () => {
  const profiles: DiscoveryProfile[] = [];
  afterEach(() => {
    for (const profile of profiles.splice(0)) {
      profile.dispose();
    }
  });

  it('should compare each pair of folders once a pass and scan only the earlier of two that are one folder', async () => {
    const profile = await createDiscoveryProfile({ home: 2, workspace: 3, duplicates: 0 });
    profiles.push(profile);
    const { workspaceScope } = profile;
    if (workspaceScope.backend !== 'webaccess') {
      throw new Error('The profile’s folder is a picked web folder.');
    }
    /* Another workspace row over the same folder: a second handle wrapper of one entry. */
    const sameFolder = (
      workspaceScope.directoryHandle as unknown as { clone: () => FileSystemDirectoryHandle }
    ).clone();
    const alias: StorageRootConfig = {
      backend: 'webaccess',
      workspaceId: exampleWorkspaceId('aliasaliasaliasalias'),
      directoryHandle: sameFolder,
    };
    const isSameEntry = vi.spyOn(sameFolder, 'isSameEntry');
    const earlier = vi.spyOn(workspaceScope.directoryHandle, 'isSameEntry');
    await profile.service.configureProjectRoots({
      ...profile.configuration,
      roots: [...profile.configuration.roots, alias],
    });
    await profile.service.pollExternalChanges();
    isSameEntry.mockClear();
    earlier.mockClear();

    const result = await profile.service.listProjectManifests();

    expect(result.roots.map((root) => [root.root.backend, root.status])).toEqual([
      ['opfs', 'complete'],
      ['webaccess', 'complete'],
      ['webaccess', 'inaccessible'],
    ]);
    expect(result.roots[2]).toMatchObject({ reason: 'alias' });
    expect(result.entries.filter((entry) => entry.locator.backend === 'webaccess')).toHaveLength(3);
    expect(
      result.entries.every(
        (entry) => entry.locator.storageRootKey !== `webaccess:${exampleWorkspaceId('aliasaliasaliasalias')}`,
      ),
    ).toBe(true);
    /* One comparison for the one pair, whichever side asks. */
    expect(isSameEntry.mock.calls.length + earlier.mock.calls.length).toBe(1);
  });

  it('should not delete a picked folder’s project on itself reached through a second row over that folder (review B1)', async () => {
    const profile = await createDiscoveryProfile({ home: 1, workspace: 2, duplicates: 0 });
    profiles.push(profile);
    const { workspaceScope } = profile;
    if (workspaceScope.backend !== 'webaccess') {
      throw new Error('The profile’s folder is a picked web folder.');
    }
    const sameFolder = (
      workspaceScope.directoryHandle as unknown as { clone: () => FileSystemDirectoryHandle }
    ).clone();
    const alias: StorageRootConfig = {
      backend: 'webaccess',
      workspaceId: exampleWorkspaceId('aliasaliasaliasalias'),
      directoryHandle: sameFolder,
    };
    await profile.service.configureProjectRoots({
      ...profile.configuration,
      roots: [...profile.configuration.roots, alias],
    });
    await profile.service.pollExternalChanges();
    await profile.service.listProjectManifests();

    const result = await profile.service.permanentlyDeleteProjectDirectory({
      ...migratedRouteKeys(discoveryProfileWorkspaceId(0)),
      providerBasePath: 'folder-000',
      scope: workspaceScope,
      copy: true,
      locations: [
        {
          backend: 'webaccess',
          storageRootKey: `webaccess:${exampleWorkspaceId('aliasaliasaliasalias')}`,
          workspaceId: exampleWorkspaceId('aliasaliasaliasalias'),
          relativeDirectory: 'folder-000',
        },
      ],
    });

    expect(result).toMatchObject({ status: 'copy-unproven' });
    expect(await profile.service.verifyAbsent(discoveryProfileWorkspaceId(0))).toMatchObject({ status: 'present' });
  });

  /* Review round 2, B1-nested: a second row over a folder inside the target's is the target's, never a copy; a row over
   * a folder that holds the target cannot be told apart from it; and two folders the browser cannot place prove nothing. */
  describe('two rows over nested folders (review round 2, B1-nested)', () => {
    const id = discoveryProfileWorkspaceId(0);
    type MockRoot = ReturnType<typeof createMockRootHandle>;
    const writeInto = async (directory: MockRoot, name: string): Promise<MockRoot> => {
      const handle = await directory.getDirectoryHandle(name, { create: true });
      const state = await handle.getDirectoryHandle('.tau', { create: true });
      const write = async (into: MockRoot, file: string, bytes: Uint8Array<ArrayBuffer>) => {
        const fileHandle = await into.getFileHandle(file, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(bytes);
        await writable.close();
      };
      await write(handle, 'tau.json', manifestBytes('Gearbox'));
      await write(state, projectIdentityPath.slice('.tau/'.length), identityBytes(id));
      return handle;
    };
    const nestedRows = async () => {
      const profile = await createDiscoveryProfile({ home: 1, workspace: 0, duplicates: 0 });
      profiles.push(profile);
      const outer = createMockRootHandle();
      const gearbox = await writeInto(outer, 'gearbox');
      await writeInto(gearbox, 'inner');
      const outerRoot: StorageRootConfig = {
        backend: 'webaccess',
        workspaceId: exampleWorkspaceId('outerouterouterouter'),
        directoryHandle: outer as unknown as FileSystemDirectoryHandle,
      };
      const innerRoot: StorageRootConfig = {
        backend: 'webaccess',
        workspaceId: exampleWorkspaceId('innerinnerinnerinner'),
        directoryHandle: gearbox as unknown as FileSystemDirectoryHandle,
      };
      await profile.service.configureProjectRoots({
        ...profile.configuration,
        roots: [...profile.configuration.roots, outerRoot, innerRoot],
      });
      await profile.service.pollExternalChanges();
      await profile.service.listProjectManifests();
      const locator = (root: StorageRootConfig, relativeDirectory: string): ProjectLocator => {
        if (root.backend !== 'webaccess') {
          throw new Error('A nested row is a connected folder.');
        }
        return {
          backend: 'webaccess',
          storageRootKey: `webaccess:${root.workspaceId}`,
          workspaceId: root.workspaceId,
          relativeDirectory,
        };
      };
      const deleteCopy = async (scope: StorageRootConfig, directory: string, location: ProjectLocator) =>
        profile.service.permanentlyDeleteProjectDirectory({
          ...migratedRouteKeys(id),
          providerBasePath: directory,
          scope,
          copy: true,
          locations: [location],
        });
      return { profile, outer, gearbox, outerRoot, innerRoot, locator, deleteCopy };
    };

    it('should not delete the target on a row over a folder inside it', async () => {
      const { outer, outerRoot, innerRoot, locator, deleteCopy } = await nestedRows();

      await expect(deleteCopy(outerRoot, 'gearbox', locator(innerRoot, 'inner'))).resolves.toMatchObject({
        status: 'copy-unproven',
      });
      await expect(outer.getDirectoryHandle('gearbox')).resolves.toBeDefined();
    });

    it('should answer unknown for a row over a folder that holds the target', async () => {
      const { gearbox, outerRoot, innerRoot, locator, deleteCopy } = await nestedRows();

      const result = await deleteCopy(innerRoot, 'inner', locator(outerRoot, 'gearbox'));

      expect(result).toMatchObject({ status: 'copy-unproven', reason: 'unknown' });
      /* Review round 3: a holder answers unknown for what it contains, not for a read it lacks, so it is not named. */
      expect(result).not.toHaveProperty('unavailable');
      await expect(gearbox.getDirectoryHandle('inner')).resolves.toBeDefined();
    });

    it.each([
      ['has no resolve', undefined],
      [
        'rejects resolve',
        async () => {
          throw new DOMException('gone', 'NotFoundError');
        },
      ],
    ])('should answer unknown when the browser %s for one folder against the other', async (_case, resolve) => {
      const { outer, gearbox, outerRoot, innerRoot, locator, deleteCopy } = await nestedRows();
      for (const handle of [outer, gearbox]) {
        Object.assign(handle, { resolve });
      }

      await expect(deleteCopy(outerRoot, 'gearbox', locator(innerRoot, 'inner'))).resolves.toMatchObject({
        status: 'copy-unproven',
        reason: 'unknown',
      });
      await expect(outer.getDirectoryHandle('gearbox')).resolves.toBeDefined();
    });

    /* Review round 3: a copy in a row over a folder beside the target, inside the same parent, is another directory; only
     * a folder under the target's own name is the target's. */
    it('should still delete without the Trash on a row over a sibling folder of the target inside its root', async () => {
      const { profile, outer, outerRoot, locator, deleteCopy } = await nestedRows();
      const spare = await outer.getDirectoryHandle('spare', { create: true });
      await writeInto(spare, 'gearbox');
      const spareRoot: StorageRootConfig = {
        backend: 'webaccess',
        workspaceId: exampleWorkspaceId('sparesparesparespare'),
        directoryHandle: spare as unknown as FileSystemDirectoryHandle,
      };
      await profile.service.configureProjectRoots({
        ...profile.configuration,
        roots: [...profile.configuration.roots, outerRoot, spareRoot],
      });
      await profile.service.pollExternalChanges();
      await profile.service.listProjectManifests();

      await expect(deleteCopy(outerRoot, 'gearbox', locator(spareRoot, 'gearbox'))).resolves.toMatchObject({
        status: 'deleted',
        remaining: [{ storageRootKey: `webaccess:${exampleWorkspaceId('sparesparesparespare')}` }],
      });
      await expect(outer.getDirectoryHandle('gearbox')).rejects.toThrow();
      await expect(spare.getDirectoryHandle('gearbox')).resolves.toBeDefined();
    });

    it('should still delete without the Trash on a row over a folder apart from the target', async () => {
      const { profile, outer, outerRoot, locator, deleteCopy } = await nestedRows();
      const apart = createMockRootHandle();
      await writeInto(apart, 'gearbox');
      const apartRoot: StorageRootConfig = {
        backend: 'webaccess',
        workspaceId: exampleWorkspaceId('apartapartapartapart'),
        directoryHandle: apart as unknown as FileSystemDirectoryHandle,
      };
      await profile.service.configureProjectRoots({
        ...profile.configuration,
        roots: [...profile.configuration.roots, outerRoot, apartRoot],
      });
      await profile.service.pollExternalChanges();
      await profile.service.listProjectManifests();

      await expect(deleteCopy(outerRoot, 'gearbox', locator(apartRoot, 'gearbox'))).resolves.toMatchObject({
        status: 'deleted',
        remaining: [{ storageRootKey: `webaccess:${exampleWorkspaceId('apartapartapartapart')}` }],
      });
      await expect(outer.getDirectoryHandle('gearbox')).rejects.toThrow();
    });
  });

  it('should scan two different folders', async () => {
    const profile = await createDiscoveryProfile({ home: 1, workspace: 1, duplicates: 0 });
    profiles.push(profile);
    const folder = createMockRootHandle();
    const bracket = await folder.getDirectoryHandle('bracket', { create: true });
    await bracket.getDirectoryHandle('.tau', { create: true });
    const other: StorageRootConfig = {
      backend: 'webaccess',
      workspaceId: exampleWorkspaceId('otherotherotherother'),
      directoryHandle: folder as unknown as FileSystemDirectoryHandle,
    };
    await profile.service.configureProjectRoots({
      ...profile.configuration,
      roots: [...profile.configuration.roots, other],
    });
    await profile.service.pollExternalChanges();

    const result = await profile.service.listProjectManifests();

    expect(result.roots.map((root) => root.status)).toEqual(['complete', 'complete', 'complete']);
    expect(result.entries.map((entry) => entry.locator.storageRootKey)).toContain(
      `webaccess:${exampleWorkspaceId('otherotherotherother')}`,
    );
  });
});

describe('identity restore from the repository’s own remote (OQ11)', () => {
  const authority = async (
    options: Readonly<{ restore?: boolean }> = {},
  ): Promise<Readonly<{ service: WorkspaceFileService; provider: FileSystemProvider }>> => {
    const providerRegistry = new ProviderRegistry({ databasePrefix: `tau-identity-restore-${crypto.randomUUID()}` });
    const root = await providerRegistry.getProvider({ backend: 'memory', storageRootKey: 'memory:root' });
    const mountTable = new MountTable();
    mountTable.mount('/', root, { class: 'authored', backend: 'memory', storageRootKey: 'memory:root' });
    const service = new WorkspaceFileService({
      providerRegistry,
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
      mountTable,
      ...(options.restore === false ? {} : { repositoryProjectId }),
    });
    onTestFinished(() => {
      service.dispose();
    });
    const provider = await providerRegistry.getProvider({ backend: 'indexeddb' });
    await service.configureProjectRoots({ projects: [], roots: [{ backend: 'indexeddb' }] });
    return { service, provider };
  };

  /** A stock clone: the declaration is versioned, the identity record is not, and git names the remote `origin`. */
  const writeClone = async (
    provider: FileSystemProvider,
    directory: string,
    remotes: Readonly<Record<string, string>>,
  ): Promise<void> => {
    await provider.mkdir(directory);
    await provider.writeFile(`${directory}/tau.json`, manifestBytes('Cloned'));
    await provider.writeFile(`${directory}/.git/config`, gitConfig(remotes));
  };

  const recordedId = async (provider: FileSystemProvider, directory: string): Promise<string> =>
    parseProjectIdentityBytes(await provider.readFile(`${directory}/${projectIdentityPath}`)).projectId;

  it.each([
    ['origin', { origin: `${apiOrigin}/v1/git/${clonedId}.git` }],
    ['tau', { tau: `${apiOrigin}/v1/git/${clonedId}.git` }],
    [
      'any name, beside a third-party remote',
      { github: 'https://github.com/a/b.git', mine: `${apiOrigin}/v1/git/${clonedId}.git` },
    ],
  ])('should restore the id a remote named %s names, and write it as the identity record', async (_case, remotes) => {
    const { service, provider } = await authority();
    await writeClone(provider, 'cloned', remotes);

    const result = await service.listProjectManifests();

    expect(result.entries).toMatchObject([{ status: 'valid', projectId: clonedId }]);
    expect(await recordedId(provider, 'cloned')).toBe(clonedId);
  });

  it.each([
    ['a remote on another origin', { origin: `https://api.elsewhere.test/v1/git/${clonedId}.git` }],
    ['no remote', {}],
    [
      'two remotes naming different repositories',
      { origin: `${apiOrigin}/v1/git/${clonedId}.git`, tau: `${apiOrigin}/v1/git/proj_otherotherotherothero.git` },
    ],
  ])('should mint a fresh id with %s', async (_case, remotes) => {
    const { service, provider } = await authority();
    await writeClone(provider, 'cloned', remotes);

    const result = await service.listProjectManifests();

    const [entry] = result.entries;
    expect(entry).toMatchObject({ status: 'valid' });
    expect(entry?.status === 'valid' ? entry.projectId : undefined).not.toBe(clonedId);
  });

  /* Review n2: a linked worktree's `.git` is a file naming the main repository; nothing is restored from it. */
  it('should mint a fresh id for a linked worktree, whose .git is a file', async () => {
    const { service, provider } = await authority();
    await provider.mkdir('cloned');
    await provider.writeFile('cloned/tau.json', manifestBytes('Cloned'));
    await provider.writeFile('cloned/.git', 'gitdir: /elsewhere/.git/worktrees/cloned\n');

    const result = await service.listProjectManifests();

    expect(result.entries).toMatchObject([{ status: 'valid' }]);
    expect(await recordedId(provider, 'cloned')).not.toBe(clonedId);
  });

  it('should mint as before when the host gives no repository URL test', async () => {
    const { service, provider } = await authority({ restore: false });
    await writeClone(provider, 'cloned', { origin: `${apiOrigin}/v1/git/${clonedId}.git` });

    const result = await service.listProjectManifests();

    expect(result.entries).toMatchObject([{ status: 'valid' }]);
    expect(await recordedId(provider, 'cloned')).not.toBe(clonedId);
  });

  it('should never replace an identity record that names another id', async () => {
    const { service, provider } = await authority();
    await writeClone(provider, 'cloned', { origin: `${apiOrigin}/v1/git/${clonedId}.git` });
    await provider.writeFile(`cloned/${projectIdentityPath}`, identityBytes('proj_recordedrecordedrecor'));

    const result = await service.listProjectManifests();

    expect(result.entries).toMatchObject([{ status: 'valid', projectId: 'proj_recordedrecordedrecor' }]);
  });

  it('should write nothing and read the directory again when its git config cannot be read', async () => {
    const { service, provider } = await authority();
    await writeClone(provider, 'cloned', { origin: `${apiOrigin}/v1/git/${clonedId}.git` });
    const readBytes = provider.readFile.bind(provider) as (path: string) => Promise<Uint8Array<ArrayBuffer>>;
    const unreadable = vi.spyOn(provider, 'readFile').mockImplementation((async (path: string) => {
      if (path === 'cloned/.git/config') {
        throw Object.assign(new Error('The file could not be read.'), { name: 'NotReadableError' });
      }
      return readBytes(path);
    }) as FileSystemProvider['readFile']);

    const first = await service.listProjectManifests();

    expect(first.entries).toMatchObject([{ status: 'invalid', issue: { code: 'identity-unavailable' } }]);
    await expect(provider.exists(`cloned/${projectIdentityPath}`)).resolves.toBe(false);
    unreadable.mockRestore();
    const second = await service.listProjectManifests();
    expect(second.entries).toMatchObject([{ status: 'valid', projectId: clonedId }]);
  });

  /* Unknown is never absent: the identity sweep counts a clone by the id discovery would restore to it. */
  it('should count a clone with no identity record as carrying the id its remote names', async () => {
    const { service, provider } = await authority();
    await writeClone(provider, 'cloned', { origin: `${apiOrigin}/v1/git/${clonedId}.git` });

    const absence = await service.verifyAbsent(clonedId);

    expect(absence).toMatchObject({ status: 'present', locators: [{ relativeDirectory: 'cloned' }] });
    await expect(provider.exists(`cloned/${projectIdentityPath}`)).resolves.toBe(false);
  });

  /* Review m1: a clone whose declaration does not parse is never listed with an id, but its remote still names one, so
   * the sweep cannot answer that no directory carries it. */
  it('should not answer absent for an id the remote of a clone with a broken declaration names', async () => {
    const { service, provider } = await authority();
    await writeClone(provider, 'cloned', { origin: `${apiOrigin}/v1/git/${clonedId}.git` });
    await provider.writeFile('cloned/tau.json', '{ not json');

    const absence = await service.verifyAbsent(clonedId);

    expect(absence.status).not.toBe('absent');
    await expect(provider.exists(`cloned/${projectIdentityPath}`)).resolves.toBe(false);
  });

  /* Review round 2, m-c: a copy delete the broken clone leaves unproven names the clone, so the person is told which
   * folder keeps the id's absence unknown. */
  it('should name a clone with a broken declaration that its remote ties to the id when a copy delete is refused', async () => {
    const { service, provider } = await authority();
    await provider.writeFile('gearbox/tau.json', manifestBytes('Gearbox'));
    await provider.writeFile(`gearbox/${projectIdentityPath}`, identityBytes(clonedId));
    await writeClone(provider, 'cloned', { origin: `${apiOrigin}/v1/git/${clonedId}.git` });
    await provider.writeFile('cloned/tau.json', '{ not json');
    await service.listProjectManifests();

    const result = await service.permanentlyDeleteProjectDirectory({
      ...migratedRouteKeys(clonedId),
      providerBasePath: 'gearbox',
      scope: { backend: 'indexeddb' },
      copy: true,
    });

    expect(result).toMatchObject({
      status: 'copy-unproven',
      reason: 'unknown',
      unavailable: [{ relativeDirectory: 'cloned' }],
    });
    await expect(provider.exists('gearbox/tau.json')).resolves.toBe(true);
  });

  /* Review round 3: a husk (an identity record and no manifest) keeps the answer unknown, but no reconnect could make
   * it a copy, so it is not named as the folder to reconnect. */
  it('should keep a copy delete unproven on a husk carrying the id without naming the husk', async () => {
    const { service, provider } = await authority();
    await provider.writeFile('gearbox/tau.json', manifestBytes('Gearbox'));
    await provider.writeFile(`gearbox/${projectIdentityPath}`, identityBytes(clonedId));
    await provider.writeFile(`husk/${projectIdentityPath}`, identityBytes(clonedId));
    await service.listProjectManifests();

    const result = await service.permanentlyDeleteProjectDirectory({
      ...migratedRouteKeys(clonedId),
      providerBasePath: 'gearbox',
      scope: { backend: 'indexeddb' },
      copy: true,
    });

    expect(result).toEqual({ status: 'copy-unproven', reason: 'unknown' });
    await expect(provider.exists('gearbox/tau.json')).resolves.toBe(true);
  });

  /* Review m2: a disk root at a volume's root has a real path that ends in its separator. */
  it.each([
    ['/', '/gearbox'],
    ['D:\\', String.raw`D:\gearbox`],
  ])('should keep the directory listed under its own name when the root’s real path is %s', async (rootReal, real) => {
    const { service, provider } = await authority();
    for (const directory of ['gearbox', 'a-link']) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Fixture setup, one directory after another.
      await provider.writeFile(`${directory}/tau.json`, manifestBytes('Gearbox'));
      // oxlint-disable-next-line eslint/no-await-in-loop -- Fixture setup.
      await provider.writeFile(`${directory}/${projectIdentityPath}`, identityBytes(clonedId));
    }
    /* This root stands for a disk: `a-link` is a link to `gearbox`. */
    Object.assign(provider, { realPath: async (path: string) => (path === '' ? rootReal : real) });

    const result = await service.listProjectManifests();

    expect(result.entries.map((entry) => entry.locator.relativeDirectory)).toEqual(['gearbox']);
  });

  it('should answer unknown, never absent, when a clone’s git config cannot be read', async () => {
    const { service, provider } = await authority();
    await writeClone(provider, 'cloned', { origin: `${apiOrigin}/v1/git/${clonedId}.git` });
    const readBytes = provider.readFile.bind(provider) as (path: string) => Promise<Uint8Array<ArrayBuffer>>;
    vi.spyOn(provider, 'readFile').mockImplementation((async (path: string) => {
      if (path === 'cloned/.git/config') {
        throw Object.assign(new Error('The file could not be read.'), { name: 'NotReadableError' });
      }
      return readBytes(path);
    }) as FileSystemProvider['readFile']);

    await expect(service.verifyAbsent(clonedId)).resolves.toMatchObject({ status: 'unknown' });
  });
});
