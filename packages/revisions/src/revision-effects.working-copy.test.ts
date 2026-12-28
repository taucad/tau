/**
 * A working copy beside its project (project identity working copies W4): the route, marks and lease sections are the
 * working copy's; every cloud call is the project's (I5, I7); a byte copy's first open rotates its record devices,
 * records the hold in its own `.git` and removes its cloud remote (OQ12, OQ19, I9, I13); and a push names the project
 * the directory holds now (R6).
 */
import { githubRepositoryIdSchema } from '#github-repository-id.js';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import { cloudHoldPath } from '#cloud-hold.js';
import type { WorkingCopyOpened } from '#cloud-hold.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import { lfsObjectPath, lfsPointerFor } from '#lfs.js';
import { generatedGitattributesContent, generatedGitattributesPath } from '#workspace-config.js';
import { createRevisionActors } from '#revision-effects.js';
import type { RevisionActorsOptions } from '#revision-effects.js';
import type { LargeObjectsReport } from '#project-revisions.types.js';
import { RevisionPortError } from '#revision-port.js';
import type { Checkout, RevisionPort } from '#revision-port.js';
import { recordedBy, testIdentity, testPerson } from '#test/identity.js';
import { exampleCheckoutId, exampleHostDeviceId } from '#test/example-ids.js';
import { revisionBranchName } from '#revision-authority.js';

const githubRepository22 = githubRepositoryIdSchema.parse('22');

const projectId = projectIdSchema.parse('proj_W4ProjectAAAAAAAAAAAA');
const workingCopyId = workingCopyIdSchema.parse('wc_W4CopyAAAAAAAAAAAAAAA');
const sourceDevice = '00000000-0000-4000-8000-0000000000aa';
const cloudUrl = (id: string): string => `https://api.tau.new/v1/git/${id}.git`;
/* What W7 detects a byte copy by: the record device it shares with its source (OQ20). */
const detected = { devices: [sourceDevice] };

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

const run = async <Output>(actor: unknown, input: unknown): Promise<Output> =>
  new Promise<Output>((resolve, reject) => {
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the actor logic is the machine's own; this drives it directly.
    const running = createActor(actor as Parameters<typeof createActor>[0], { input });
    running.subscribe({
      next: (snapshot) => {
        if (snapshot.status === 'done') {
          // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the output type is the caller's contract.
          resolve(snapshot.output as Output);
        }
        if (snapshot.status === 'error') {
          const failure: unknown = snapshot.error;
          reject(failure instanceof Error ? failure : new Error(String(failure)));
        }
      },
      error: (failure: unknown) => {
        reject(failure instanceof Error ? failure : new Error(String(failure)));
      },
    });
    running.start();
  });

/** A synced project directory: one revision on `main`, a record device of its own and its cloud remote. */
const syncedProject = async (at?: string): Promise<string> => {
  let root = at;
  if (root === undefined) {
    root = await mkdtemp(join(tmpdir(), 'tau-working-copy-'));
    roots.push(root);
  } else {
    await mkdir(root, { recursive: true });
  }
  const files = new NodeFsProvider(root);
  await files.writeFile('main.ts', 'base\n');
  await files.writeFile('.tau/project.json', `${JSON.stringify({ version: 1, projectId })}\n`);
  const port = createIsomorphicGitRevisionPort({ filesystem: files });
  await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  const receipt = await port.writeRevision({
    parents: [],
    tree: new ImmutableRevisionTree([['main.ts', new TextEncoder().encode('base\n')]]),
    provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 11, 1) },
    summary: { generated: 'Main' },
  });
  await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(receipt.commitId) });
  await port.setHead(revisionBranchName('main'));
  await files.writeFile(
    '.git/ops-devices.json',
    JSON.stringify({ version: 1, devices: { [testPerson.id]: sourceDevice } }),
  );
  await port.setRemote({ name: 'tau', url: cloudUrl(projectId) });
  return root;
};

/** A byte copy of a directory, as a file manager makes one. */
const byteCopy = async (source: string): Promise<string> => {
  const parent = await mkdtemp(join(tmpdir(), 'tau-working-copy-copy-'));
  roots.push(parent);
  const target = join(parent, 'copy');
  await cp(source, target, { recursive: true });
  return target;
};

const devicesOf = async (root: string): Promise<Readonly<{ devices: Record<string, string>; retired?: string[] }>> =>
  JSON.parse(await readFile(join(root, '.git/ops-devices.json'), 'utf8')) as Readonly<{
    devices: Record<string, string>;
    retired?: string[];
  }>;

/*
 * The devices a client of this copy minted, by their `.git/ops-device.<id>` markers: one stays the copy's own when the
 * device file loses it to the other client's write (W9).
 */
const markedDevicesOf = async (root: string): Promise<string[]> => {
  const entries = await readdir(join(root, '.git'));
  return entries.filter((entry) => entry.startsWith('ops-device.')).map((entry) => entry.slice('ops-device.'.length));
};

const open = (
  root: string,
  extra: Partial<RevisionActorsOptions> = {},
  wrap: (port: RevisionPort) => RevisionPort = (port) => port,
) => {
  const files = new NodeFsProvider(root);
  const port = createIsomorphicGitRevisionPort({ filesystem: files });
  const actors = createRevisionActors({
    identity: testIdentity,
    port: wrap(port),
    projectId,
    workingCopyId,
    filesystem: () => files,
    remoteUrl: cloudUrl,
    ...extra,
  });
  return { files, port, actors };
};

/** One working copy's port in a storage root, its linked trees beside it under `.tau/checkouts` (OQ6). */
const treesIn = (root: string, directory: string): RevisionPort =>
  createIsomorphicGitRevisionPort({
    filesystem: new NodeFsProvider(join(root, directory)),
    checkouts: {
      projectId,
      routePrefix: `/checkouts/wc-${directory}`,
      root: async (_id, tree) => {
        await mkdir(join(root, tree), { recursive: true });
        return new NodeFsProvider(join(root, tree));
      },
      trees: { files: new NodeFsProvider(root), owner: directory },
    },
  });

const featureOf = async (port: RevisionPort) => {
  const checkouts = await port.listCheckouts!();
  return checkouts.find((checkout) => checkout.branch === revisionBranchName('feature'));
};

describe('a working copy beside its project', () => {
  it('should name its route, marks and lease sections by the working copy and every cloud call by the project (I5, I7)', async () => {
    const root = await syncedProject();
    await createIsomorphicGitRevisionPort({ filesystem: new NodeFsProvider(root) }).removeRemote('tau');
    const requested: string[] = [];
    const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
    if (locks === undefined) {
      throw new Error('Node 24 has a lock manager.');
    }
    vi.stubGlobal('navigator', {
      locks: {
        request: async (name: string, ...rest: unknown[]) => {
          requested.push(name);
          // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the real manager's own overloads.
          return (locks.request as (...args: unknown[]) => Promise<unknown>)(name, ...rest);
        },
        query: async () => locks.query(),
      },
    });
    const registered: string[] = [];
    const urlsAsked: string[] = [];
    const { port, actors } = open(
      root,
      {
        remoteUrl: (id) => {
          urlsAsked.push(id);
          return cloudUrl(id);
        },
        registerRemoteProject: async (id) => {
          registered.push(id);
        },
      },
      (inner) => ({
        ...inner,
        listRemoteRefs: async (remote) => {
          /* The cloud answers `404` until the project is registered (P51). */
          if (registered.length === 0 && JSON.stringify(remote).includes('api.tau.new')) {
            throw new RevisionPortError('REMOTE_NOT_FOUND', 'No repository here yet.');
          }
          return [];
        },
      }),
    );

    const listed = await run<Readonly<{ checkouts: ReadonlyArray<{ kind: string; root: string }> }>>(
      actors.checkouts.listCheckouts,
      { projectId },
    );
    expect(listed.checkouts.find((checkout) => checkout.kind === 'live')?.root).toBe(`/projects/${workingCopyId}`);

    await run(actors.remote.probe, { projectId, kind: 'tau', url: undefined });
    await run(actors.remote.writeRemote, { projectId, kind: 'tau' });
    expect(registered).toStrictEqual([projectId]);
    expect(urlsAsked.every((id) => id === projectId)).toBe(true);
    await expect(port.listRemotes()).resolves.toContainEqual(
      expect.objectContaining({ name: 'tau', url: cloudUrl(projectId) }),
    );

    await run(actors.checkouts.retireLease, { projectId, runId: 'run-1' });
    expect(requested).toContain(`tau:revisions-lease:${workingCopyId}:run-1`);
    expect(requested.filter((name) => name.includes(projectId))).toStrictEqual([]);
  });

  it('should keep the project id as the key of a copy whose host has no working-copy key', async () => {
    const root = await syncedProject();
    const files = new NodeFsProvider(root);
    const actors = createRevisionActors({
      identity: testIdentity,
      port: createIsomorphicGitRevisionPort({ filesystem: files }),
      projectId,
      filesystem: () => files,
    });
    const listed = await run<Readonly<{ checkouts: ReadonlyArray<{ kind: string; root: string }> }>>(
      actors.checkouts.listCheckouts,
      { projectId },
    );
    expect(listed.checkouts.find((checkout) => checkout.kind === 'live')?.root).toBe(
      `/projects/${migratedWorkingCopyId(projectId)}`,
    );
  });

  it('should rotate a byte copy’s record devices, record its hold and remove its cloud remote at first open (OQ12, OQ19, I9)', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    const opened: WorkingCopyOpened[] = [];
    const { port, actors } = open(copy, { cloudHeld: detected, onOpened: (facts) => opened.push(facts) });

    await run(actors.remote.readRemote, { projectId });

    const copied = await devicesOf(copy);
    const kept = await devicesOf(source);
    /* I9: the copy and its source no longer push under one record device. */
    expect(kept.devices[testPerson.id]).toBe(sourceDevice);
    expect(copied.devices[testPerson.id]).not.toBe(sourceDevice);
    expect(copied.retired).toContain(sourceDevice);
    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toStrictEqual({
      version: 1,
      remote: { name: 'tau', url: cloudUrl(projectId) },
    });
    expect(await port.listRemotes()).toStrictEqual([]);
    expect(opened).toStrictEqual([
      {
        recordDevices: { current: [copied.devices[testPerson.id]], retired: [sourceDevice] },
        held: true,
      },
    ]);
    /* The source is untouched: its remote and devices stay its own. */
    expect(
      await createIsomorphicGitRevisionPort({ filesystem: new NodeFsProvider(source) }).listRemotes(),
    ).toHaveLength(1);
  });

  it('should report a copy’s own devices at every open and hold nothing when nothing is owed (OQ20)', async () => {
    const root = await syncedProject();
    const opened: WorkingCopyOpened[] = [];
    const { port, actors } = open(root, { onOpened: (facts) => opened.push(facts) });

    await run(actors.remote.readRemote, { projectId });

    expect(opened).toStrictEqual([{ recordDevices: { current: [sourceDevice], retired: [] }, held: false }]);
    expect(await port.listRemotes()).toHaveLength(1);
    expect(await new NodeFsProvider(root).exists(cloudHoldPath)).toBe(false);
  });

  it('should exchange nothing with the cloud from a held copy in any client that opens it later (I13)', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    const first = open(copy, { cloudHeld: detected });
    await run(first.actors.remote.readRemote, { projectId });
    const { devices: rotatedDevices } = await devicesOf(copy);
    const rotated = rotatedDevices[testPerson.id];

    /* An older client put the remote back: the next open removes it again. */
    await first.port.setRemote({ name: 'tau', url: cloudUrl(projectId) });

    /* A second client on the folder, the command-line host or a cleared store: no flag, no row, the same directory. */
    const network = vi.fn();
    const opened: WorkingCopyOpened[] = [];
    const later = open(copy, { onOpened: (facts) => opened.push(facts) }, (inner) => ({
      ...inner,
      fetch: async (input) => {
        network('fetch');
        return inner.fetch(input);
      },
      push: async (input) => {
        network('push');
        return inner.push(input);
      },
    }));

    await run(later.actors.remote.readRemote, { projectId });
    expect(await later.port.listRemotes()).toStrictEqual([]);
    await expect(run(later.actors.remote.writeRemote, { projectId, kind: 'tau' })).rejects.toMatchObject({
      code: 'CLOUD_HELD',
    });
    await expect(run(later.actors.sync.push, { remote: 'tau', branch: 'main', leases: {} })).rejects.toMatchObject({
      code: 'CLOUD_HELD',
    });
    expect(network).not.toHaveBeenCalled();
    /* The hold is not taken again: the copy keeps the devices its first open gave it. */
    await expect(devicesOf(copy)).resolves.toMatchObject({ devices: { [testPerson.id]: rotated } });
    expect(opened).toStrictEqual([expect.objectContaining({ held: true })]);
  });

  it('should hold a copy that had no cloud remote yet, so its first backup waits for the choice (OQ1)', async () => {
    const source = await syncedProject();
    await createIsomorphicGitRevisionPort({ filesystem: new NodeFsProvider(source) }).removeRemote('tau');
    const copy = await byteCopy(source);
    const { actors } = open(copy, { cloudHeld: detected });

    await run(actors.remote.readRemote, { projectId });

    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toStrictEqual({ version: 1 });
    await expect(run(actors.remote.writeRemote, { projectId, kind: 'tau' })).rejects.toMatchObject({
      code: 'CLOUD_HELD',
    });
  });

  it('should leave a GitHub remote of a held copy alone: only the cloud is held', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    await createIsomorphicGitRevisionPort({ filesystem: new NodeFsProvider(copy) }).setRemote({
      name: 'github-22',
      url: 'https://github.com/o/r.git',
      provider: 'github',
      repositoryId: githubRepository22,
    });
    /* The copy opens as its actors start: what it finds is what the folder held. */
    const { port, actors } = open(copy, { cloudHeld: detected });

    await run(actors.remote.readRemote, { projectId });

    await expect(port.listRemotes()).resolves.toStrictEqual([expect.objectContaining({ name: 'github-22' })]);
  });

  it('should refuse a push when the directory names another project now, before any request (R6)', async () => {
    const root = await syncedProject();
    const pushed = vi.fn();
    const { files, actors } = open(root, {}, (inner) => ({
      ...inner,
      push: async (input) => {
        pushed(input.refs.map((ref) => ref.name));
        return { refs: [] };
      },
    }));

    await run(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} });
    expect(pushed).toHaveBeenCalled();
    pushed.mockClear();

    /* Another client on the folder made it a separate project. */
    await files.writeFile(
      '.tau/project.json',
      `${JSON.stringify({ version: 1, projectId: 'proj_W4OtherAAAAAAAAAAAAAA' })}\n`,
    );
    await expect(run(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} })).rejects.toMatchObject({
      code: 'PROJECT_CHANGED',
    });
    expect(pushed).not.toHaveBeenCalled();
  });

  it('should refuse a fetch when the directory names another project now, before any request (R6, W9)', async () => {
    const root = await syncedProject();
    const fetched = vi.fn();
    const listed = vi.fn();
    /* The listing answers a `main` ref, so only the session's own check can stop the transfer before a request. */
    const { files, actors } = open(root, {}, (inner) => ({
      ...inner,
      listRemoteRefs: async () => {
        listed();
        return [{ name: 'refs/heads/main', head: revisionId('0'.repeat(40)) }];
      },
      fetch: async (input) => {
        fetched(input.remote);
        return inner.fetch(input);
      },
    }));
    /* Another client on the folder made it a separate project: a stale tab must not fetch the original's cloud. */
    await files.writeFile(
      '.tau/project.json',
      `${JSON.stringify({ version: 1, projectId: 'proj_W4OtherAAAAAAAAAAAAAA' })}\n`,
    );

    await expect(
      run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 25_000 }),
    ).rejects.toMatchObject({ code: 'PROJECT_CHANGED' });
    expect(listed).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
  });

  it('should refuse a fetch whose directory changed project after its listing, by the fetch’s own check (R6, W9)', async () => {
    const root = await syncedProject();
    const fetched = vi.fn();
    const { files, actors } = open(root, {}, (inner) => ({
      ...inner,
      /* The listing is answered as the remote would, with no request; another client separates the folder after it. */
      listRemoteRefs: async () => {
        await files.writeFile(
          '.tau/project.json',
          `${JSON.stringify({ version: 1, projectId: 'proj_W4OtherAAAAAAAAAAAAAA' })}\n`,
        );
        return [{ name: 'refs/heads/main', head: revisionId('b'.repeat(40)) }];
      },
      fetch: async (input) => {
        fetched(input.remote);
        return inner.fetch(input);
      },
    }));

    await expect(
      run(actors.sync.fetch, {
        remote: 'tau',
        branch: 'main',
        deadlineMilliseconds: 25_000,
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_CHANGED' });
    expect(fetched).not.toHaveBeenCalled();
  });

  it('should reach no cloud repository of another project through its `tau` remote (W9 review H1)', async () => {
    const root = await syncedProject();
    const separatedId = projectIdSchema.parse('proj_W9SeparatedDDDDDDDDDD');
    const reached = vi.fn();
    const { actors } = open(root, { projectId: separatedId }, (inner) => ({
      ...inner,
      listRemoteRefs: async (...args) => {
        reached('list');
        return inner.listRemoteRefs(...args);
      },
      fetch: async (input) => {
        reached('fetch');
        return inner.fetch(input);
      },
      push: async () => {
        reached('push');
        return { refs: [] };
      },
    }));
    /* Once its session is open, the copy names the project it became, while its `tau` remote is still the
     * original's (an open under the new id unlinks it first, W9 review N3). */
    await run(actors.remote.readRemote, { projectId: separatedId });
    await new NodeFsProvider(root).writeFile(
      '.tau/project.json',
      `${JSON.stringify({ version: 1, projectId: separatedId })}\n`,
    );

    await expect(run(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} })).rejects.toMatchObject({
      code: 'PROJECT_CHANGED',
    });
    await expect(
      run(actors.sync.fetch, {
        remote: 'tau',
        branch: 'main',
        deadlineMilliseconds: 25_000,
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_CHANGED' });
    expect(reached).not.toHaveBeenCalled();
  });

  /*
   * A separated copy that kept the original's remote, under the name `name` (W9 review N4). Its identity is written
   * once the session is open (`separate`): an open under the new id would unlink the remote first (N3), and these rows
   * pin the check every call makes.
   */
  const separatedWithRemote = async (name: string) => {
    const root = await syncedProject();
    const separatedId = projectIdSchema.parse('proj_W9SeparatedDDDDDDDDDD');
    const files = new NodeFsProvider(root);
    const separate = async (): Promise<void> =>
      files.writeFile('.tau/project.json', `${JSON.stringify({ version: 1, projectId: separatedId })}\n`);
    if (name !== 'tau') {
      const port = createIsomorphicGitRevisionPort({ filesystem: files });
      await port.removeRemote('tau');
      await port.setRemote({ name, url: cloudUrl(projectId) });
    }
    const reached = vi.fn();
    const watched = (inner: RevisionPort): RevisionPort => ({
      ...inner,
      listRemoteRefs: async (...args) => {
        reached('list');
        return inner.listRemoteRefs(...args);
      },
      push: async () => {
        reached('push');
        return { refs: [] };
      },
    });
    return { root, separatedId, files, separate, watched, reached };
  };

  it.each(['tau', 'origin'])(
    'should refuse a remote named %s whose address is another project’s cloud repository (W9 review N4)',
    async (name) => {
      const { root, separatedId, separate, watched, reached } = await separatedWithRemote(name);
      const { actors } = open(root, { projectId: separatedId }, watched);
      await run(actors.remote.readRemote, { projectId: separatedId });
      await separate();

      /* Its words say what to do: reopened, the copy is unlinked (N3) and can be backed up as its own project. */
      const pushed = run(actors.sync.push, { remote: name, branch: 'main', leases: {} });
      await expect(pushed).rejects.toMatchObject({ code: 'PROJECT_CHANGED' });
      await expect(pushed).rejects.toThrow('then choose Back up to the cloud');
      expect(reached).not.toHaveBeenCalled();
    },
  );

  it('should refuse it on a host with no working-copy key too: the command line and the daemon (W9)', async () => {
    const { separatedId, files, separate, watched, reached } = await separatedWithRemote('origin');
    const actors = createRevisionActors({
      identity: testIdentity,
      port: watched(createIsomorphicGitRevisionPort({ filesystem: files })),
      projectId: separatedId,
      filesystem: () => files,
      remoteUrl: cloudUrl,
    });
    await run(actors.remote.readRemote, { projectId: separatedId });
    await separate();

    await expect(run(actors.sync.push, { remote: 'origin', branch: 'main', leases: {} })).rejects.toMatchObject({
      code: 'PROJECT_CHANGED',
    });
    expect(reached).not.toHaveBeenCalled();
  });

  it('should let a remote whose address names no project id serve, under any name (W9 review N4)', async () => {
    const root = await syncedProject();
    const pushed = vi.fn();
    const { port, actors } = open(root, {}, (inner) => ({
      ...inner,
      push: async (input) => {
        pushed(input.remote);
        return { refs: [] };
      },
    }));
    await port.setRemote({ name: 'origin', url: 'https://api.tau.new/v1/git/proj-cloud.git' });

    await run(actors.sync.push, { remote: 'origin', branch: 'main', leases: {} });

    expect(pushed).toHaveBeenCalledWith('origin');
  });

  it('should unlink, at open, a copy that is not held from another project’s cloud repository (W9 review N3)', async () => {
    const { root, separatedId, separate } = await separatedWithRemote('origin');
    await separate();
    const github = 'https://github.com/acme/part.git';
    await createIsomorphicGitRevisionPort({ filesystem: new NodeFsProvider(root) }).setRemote({
      name: 'github-22',
      url: github,
    });
    const { port, actors } = open(root, { projectId: separatedId });

    await run(actors.remote.readRemote, { projectId: separatedId });

    await expect(port.listRemotes()).resolves.toStrictEqual([
      expect.objectContaining({ name: 'github-22', url: github }),
    ]);
  });

  /*
   * A person's own linked worktree (`git worktree add`): its `.git` is a pointer file, and the remotes a git that
   * follows it reaches are the main repository's. An identity record there (a host gave the folder an id of its own)
   * names the session's project, yet no remote is the copy's own to remove: the open leaves them, and a push through
   * one is refused.
   */
  it('should unlink nothing at open where `.git` is a pointer file, though the identity record names this project (W9)', async () => {
    const main = await syncedProject();
    const parent = await mkdtemp(join(tmpdir(), 'tau-working-copy-worktree-'));
    roots.push(parent);
    const separatedId = projectIdSchema.parse('proj_W9SeparatedDDDDDDDDDD');
    const worktree = new NodeFsProvider(parent);
    await worktree.writeFile('.git', `gitdir: ${join(main, '.git', 'worktrees', 'feature')}\n`);
    await worktree.writeFile('.tau/project.json', `${JSON.stringify({ version: 1, projectId: separatedId })}\n`);
    const shared = createIsomorphicGitRevisionPort({ filesystem: new NodeFsProvider(main) });
    const removed = vi.fn();
    const { actors } = open(parent, { projectId: separatedId }, () => ({
      ...shared,
      removeRemote: async (name) => {
        removed(name);
        return shared.removeRemote(name);
      },
    }));

    await run(actors.remote.readRemote, { projectId: separatedId }).catch(() => undefined);

    expect(removed).not.toHaveBeenCalled();
    await expect(shared.listRemotes()).resolves.toStrictEqual([
      expect.objectContaining({ name: 'tau', url: cloudUrl(projectId) }),
    ]);
    await expect(run(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} })).rejects.toMatchObject({
      code: 'PROJECT_CHANGED',
    });
  });

  it('should unlink nothing at open in a folder with no identity record, and refuse its mismatched remote (W9)', async () => {
    const root = await syncedProject();
    await rm(join(root, '.tau', 'project.json'));
    const separatedId = projectIdSchema.parse('proj_W9SeparatedDDDDDDDDDD');
    const removed = vi.fn();
    const { port, actors } = open(root, { projectId: separatedId }, (inner) => ({
      ...inner,
      removeRemote: async (name) => {
        removed(name);
        return inner.removeRemote(name);
      },
    }));

    await run(actors.remote.readRemote, { projectId: separatedId });

    expect(removed).not.toHaveBeenCalled();
    await expect(port.listRemotes()).resolves.toStrictEqual([
      expect.objectContaining({ name: 'tau', url: cloudUrl(projectId) }),
    ]);
    await expect(run(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} })).rejects.toMatchObject({
      code: 'PROJECT_CHANGED',
      message:
        'This copy is still linked to another project’s cloud backup. Reopen it, then choose Back up to the cloud.',
    });
  });

  it('should keep, at open, a remote naming this project, and unlink nothing for a stale session (W9 review N3)', async () => {
    const root = await syncedProject();
    const stale = open(root, { projectId: projectIdSchema.parse('proj_W9SeparatedDDDDDDDDDD') });

    await run(stale.actors.remote.readRemote, { projectId: projectIdSchema.parse('proj_W9SeparatedDDDDDDDDDD') });

    await expect(stale.port.listRemotes()).resolves.toStrictEqual([
      expect.objectContaining({ name: 'tau', url: cloudUrl(projectId) }),
    ]);
  });

  it('should keep a `tau` remote saved under an earlier API address that names this project (W9 review H1)', async () => {
    const root = await syncedProject();
    const pushed = vi.fn();
    const { port, actors } = open(root, {}, (inner) => ({
      ...inner,
      push: async (input) => {
        pushed(input.remote);
        return { refs: [] };
      },
    }));
    await port.setRemote({
      name: 'tau',
      url: `https://api.old.tau.new/v1/git/${projectId}.git`,
    });

    await run(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} });

    expect(pushed).toHaveBeenCalled();
  });

  it('should tell its host the copy is held when a cloud call is refused, though its open said it was not (W9)', async () => {
    const root = await syncedProject();
    const heldNow = vi.fn();
    const opened: WorkingCopyOpened[] = [];
    const { files, actors } = open(root, { onCloudHeld: heldNow, onOpened: (facts) => opened.push(facts) });
    await run(actors.remote.readRemote, { projectId });
    expect(opened.at(-1)?.held).toBe(false);
    /* Another client of the shared folder held it since. */
    await files.writeFile(cloudHoldPath, JSON.stringify({ version: 1 }));

    await expect(run(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} })).rejects.toMatchObject({
      code: 'CLOUD_HELD',
    });
    expect(heldNow).toHaveBeenCalled();
  });

  /* W10 review: a hold the open found reaches the host even when the record devices cannot be read. */
  it('should tell its host the copy is held when its open cannot read the record devices (W10)', async () => {
    const root = await syncedProject();
    const heldNow = vi.fn();
    const opened: WorkingCopyOpened[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    /* Written before the actors exist, so no open they start reads the copy before. */
    const files = new NodeFsProvider(root);
    await files.writeFile(cloudHoldPath, JSON.stringify({ version: 1 }));
    await files.writeFile('.git/ops-devices.json', '{');
    const { actors } = open(root, { onCloudHeld: heldNow, onOpened: (facts) => opened.push(facts) });

    await run(actors.remote.readRemote, { projectId }).catch(() => undefined);

    expect(heldNow).toHaveBeenCalled();
    expect(opened).toStrictEqual([]);
    expect(warn).toHaveBeenCalledWith('[revisions] the working copy could not be read at open', expect.anything());
    warn.mockRestore();
  });

  it('should refuse a held copy’s connect before it replaces the remote it has (M3)', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    const first = open(copy, { cloudHeld: detected });
    await run(first.actors.remote.readRemote, { projectId });
    await first.port.setRemote({
      name: 'github-22',
      url: 'https://github.com/o/r.git',
      provider: 'github',
      repositoryId: githubRepository22,
    });

    const later = open(copy);
    await expect(run(later.actors.remote.writeRemote, { projectId, kind: 'tau' })).rejects.toMatchObject({
      code: 'CLOUD_HELD',
    });
    await expect(later.port.listRemotes()).resolves.toStrictEqual([expect.objectContaining({ name: 'github-22' })]);
  });

  it('should ask the cloud nothing for a held copy: no listing, no registration, even before its open settles (M4, I13)', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    const listed = vi.fn();
    const registered = vi.fn(async () => undefined);
    const { actors } = open(copy, { cloudHeld: detected, registerRemoteProject: registered }, (inner) => ({
      ...inner,
      listRemoteRefs: async (...args) => {
        listed(args[0]);
        return inner.listRemoteRefs(...args);
      },
    }));

    /* Asked before anything opened the store: the owed step has not run, and the copy is held already. */
    await expect(
      run(actors.remote.writeRemote, { projectId, kind: 'tau', url: cloudUrl(projectId) }),
    ).rejects.toMatchObject({ code: 'CLOUD_HELD' });
    await expect(run(actors.remote.probe, { projectId, kind: 'tau', url: undefined })).rejects.toMatchObject({
      code: 'CLOUD_HELD',
    });
    expect(listed).not.toHaveBeenCalled();
    expect(registered).not.toHaveBeenCalled();
  });

  it('should refuse a remote of another name whose address is the project’s cloud repository (I13)', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    const sourcePort = createIsomorphicGitRevisionPort({ filesystem: new NodeFsProvider(copy) });
    await sourcePort.removeRemote('tau');
    /* A stock clone names the cloud `origin` (OQ11). */
    await sourcePort.setRemote({ name: 'origin', url: `${cloudUrl(projectId)}/` });
    const pushed = vi.fn();
    const { port, actors } = open(copy, { cloudHeld: detected }, (inner) => ({
      ...inner,
      push: async (input) => {
        pushed(input.remote);
        return { refs: [] };
      },
    }));

    await run(actors.remote.readRemote, { projectId });

    /* The step removed it, and kept its address for the person's choice. */
    await expect(port.listRemotes()).resolves.toStrictEqual([]);
    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toStrictEqual({
      version: 1,
      remote: { name: 'origin', url: `${cloudUrl(projectId)}/` },
    });
    await sourcePort.setRemote({ name: 'origin', url: cloudUrl(projectId) });
    await expect(run(actors.sync.push, { remote: 'origin', branch: 'main', leases: {} })).rejects.toMatchObject({
      code: 'CLOUD_HELD',
    });
    expect(pushed).not.toHaveBeenCalled();
  });

  it('should not hold again a copy whose hold was released, and hold a fresh byte copy of it (M5, OQ20)', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    const first = open(copy, { cloudHeld: detected });
    await run(first.actors.remote.readRemote, { projectId });
    const { devices: rotated } = await devicesOf(copy);
    /* Another profile released it: Keep in sync restored the remote and deleted the record (W9). */
    await rm(join(copy, cloudHoldPath));
    await first.port.setRemote({ name: 'tau', url: cloudUrl(projectId) });

    /* This profile's row still says what it detected: the devices it saw are no longer current here. */
    const stale = open(copy, { cloudHeld: detected });
    await run(stale.actors.remote.readRemote, { projectId });
    expect(await new NodeFsProvider(copy).exists(cloudHoldPath)).toBe(false);
    await expect(stale.port.listRemotes()).resolves.toHaveLength(1);

    /* A byte copy of the released copy shares its current device, and is held. */
    const again = await byteCopy(copy);
    const fresh = open(again, { cloudHeld: { devices: [rotated[testPerson.id]!] } });
    await run(fresh.actors.remote.readRemote, { projectId });
    expect(await new NodeFsProvider(again).exists(cloudHoldPath)).toBe(true);
    await expect(fresh.port.listRemotes()).resolves.toStrictEqual([]);
  });

  /* W7 review: the device's record of the hold could not be read; that is no empty device list, owed only while none
   * is current. */
  it('should take the first-open step for a hold the device could not read, whatever devices are current', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    const { port, actors } = open(copy, { cloudHeld: { devices: [], unreadable: true } });

    await run(actors.remote.readRemote, { projectId });

    expect(await new NodeFsProvider(copy).exists(cloudHoldPath)).toBe(true);
    await expect(port.listRemotes()).resolves.toStrictEqual([]);
  });

  it('should finish a first-open step a crash cut short, in a client with no flag', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    /* The step wrote its record, then the tab closed. */
    await new NodeFsProvider(copy).writeFile(
      cloudHoldPath,
      JSON.stringify({ version: 1, remote: { name: 'tau', url: cloudUrl(projectId) }, completing: true }),
    );
    const { port, actors } = open(copy);

    await run(actors.remote.readRemote, { projectId });

    const { devices, retired } = await devicesOf(copy);
    expect(devices[testPerson.id]).not.toBe(sourceDevice);
    expect(retired).toContain(sourceDevice);
    await expect(port.listRemotes()).resolves.toStrictEqual([]);
    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toStrictEqual({
      version: 1,
      remote: { name: 'tau', url: cloudUrl(projectId) },
    });
  });

  it('should drop the linked-checkout records a held copy inherited at its first open (M1, I14)', async () => {
    const source = await syncedProject();
    const files = new NodeFsProvider(source);
    await files.writeFile(
      '.git/checkouts/inherited.json',
      JSON.stringify({ version: 1, id: 'inherited', branch: 'main' }),
    );
    await files.writeFile(
      '.git/tau-checkouts/placed.json',
      JSON.stringify({ version: 1, id: 'placed', branch: 'main', tree: `.tau/checkouts/${projectId}/placed-1` }),
    );
    const copy = await byteCopy(source);
    const copied = new NodeFsProvider(copy);
    const { actors } = open(copy, { cloudHeld: detected }, () =>
      createIsomorphicGitRevisionPort({
        filesystem: copied,
        checkouts: { projectId, root: () => copied },
      }),
    );

    await run(actors.remote.readRemote, { projectId });

    expect(await copied.exists('.git/checkouts/inherited.json')).toBe(false);
    expect(await copied.exists('.git/tau-checkouts/placed.json')).toBe(false);
    /* The source's own registry is its own. */
    expect(await files.exists('.git/checkouts/inherited.json')).toBe(true);
  });

  for (const meanwhile of [false, true]) {
    it(`should list no linked checkout of a held copy before its inherited records are dropped (R2 M1${meanwhile ? ', source listed meanwhile' : ''})`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'tau-working-copy-trees-'));
      roots.push(root);
      await syncedProject(join(root, 'first'));
      const first = treesIn(root, 'first');
      const created = await first.addCheckout!({
        branch: revisionBranchName('feature'),
        from: await first.readRef('main'),
      });
      await cp(join(root, 'first'), join(root, 'copy'), { recursive: true });
      /* The source is renamed while away: its tree's marker names a directory that is gone. */
      await rename(join(root, 'first'), join(root, 'renamed'));
      const renamed = treesIn(root, 'renamed');
      const calls: string[] = [];
      const { actors } = open(join(root, 'copy'), { cloudHeld: detected }, () => {
        const inner = treesIn(root, 'copy');
        return Object.freeze({
          ...inner,
          listCheckouts: async () => {
            calls.push('list');
            return inner.listCheckouts!();
          },
          forgetCheckouts: async () => {
            calls.push('forget');
            if (meanwhile) {
              /* The source lists while the copy's step runs: it still holds the shared device. */
              await featureOf(renamed);
            }
            await inner.forgetCheckouts!();
          },
        });
      });

      await run(actors.remote.readRemote, { projectId });
      /* The start-up listing, too, waits for the step. */
      await vi.waitFor(() => {
        expect(calls).toContain('list');
      });

      expect(calls[0]).toBe('forget');
      const marker = JSON.parse(await readFile(join(root, `${created.tree!}.owner.json`), 'utf8')) as { owner: string };
      expect(marker.owner).not.toBe('copy');
      await expect(featureOf(renamed)).resolves.toMatchObject({ tree: created.tree });
      await actors.settled();
    });
  }

  it('should fail the open of a copy whose finish of a `completing` hold fails, in a client with no flag (R2 m1, I9)', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    await new NodeFsProvider(copy).writeFile(
      cloudHoldPath,
      JSON.stringify({ version: 1, remote: { name: 'tau', url: cloudUrl(projectId) }, completing: true }),
    );
    const { actors } = open(copy, {}, (inner) =>
      Object.freeze({
        ...inner,
        removeRemote: async () => {
          throw new Error('The remote could not be removed.');
        },
      }),
    );

    await expect(run(actors.remote.readRemote, { projectId })).rejects.toThrow();
    /* Still marked unfinished, so the next open in any client finishes it. */
    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toMatchObject({ completing: true });
  });

  it('should fetch no large object for a held copy while its store names the cloud (R2 M3, I13)', async () => {
    const copy = await mkdtemp(join(tmpdir(), 'tau-working-copy-held-'));
    roots.push(copy);
    const files = new NodeFsProvider(copy);
    const store = createIsomorphicGitRevisionPort({ filesystem: files });
    await store.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await store.setHead(revisionBranchName('main'));
    /* Held by an earlier open: a client with no flag finds the record. */
    await files.writeFile(cloudHoldPath, JSON.stringify({ version: 1 }));
    const reached = vi.fn();
    const reports: LargeObjectsReport[] = [];
    const { actors } = open(copy, { onLargeObjects: (report) => reports.push(report) }, (inner) =>
      Object.freeze({
        ...inner,
        readTree: async (...args: Parameters<RevisionPort['readTree']>) => {
          if (args[1]?.largeObjects !== 'local') {
            reached('readTree');
          }
          return inner.readTree(...args);
        },
        fetchLargeObjects: async () => {
          reached('fetchLargeObjects');
          return new Map();
        },
      }),
    );
    await run(actors.remote.readRemote, { projectId });
    /* An older client put the cloud remote back after the open, and fetched a revision whose large object is not here. */
    await store.setRemote({ name: 'tau', url: cloudUrl(projectId) });
    const part = 'solid part\n';
    const { pointer } = lfsPointerFor(new TextEncoder().encode(part));
    const receipt = await store.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([
        [generatedGitattributesPath, generatedGitattributesContent(undefined)],
        ['main.scad', 'import("models/part.step");\n'],
        ['models/part.step', part],
      ]),
      provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 11, 2) },
      summary: { generated: 'Remote' },
    });
    await store.updateRef({
      name: 'refs/remotes/tau/main',
      expectedHead: undefined,
      head: revisionId(receipt.commitId),
    });
    await files.unlink(`.git/${lfsObjectPath(pointer.oid)}`);

    await expect(run(actors.sync.fastForward, { remote: 'tau', branch: 'main' })).resolves.toMatchObject({
      revisionId: receipt.commitId,
    });

    await vi.waitFor(() => {
      expect(reports.at(-1)?.facet).toMatchObject({ phase: 'failed', paths: ['models/part.step'] });
    });
    expect(reached).not.toHaveBeenCalled();
    /* The failed fill retries on a timer: stopped before its directory goes. */
    await actors.settled();
  });

  it('should refuse a push when the directory’s identity cannot be read, and allow one with no identity (R6)', async () => {
    const root = await syncedProject();
    const pushed = vi.fn();
    const { files, actors } = open(root, {}, (inner) => ({
      ...inner,
      push: async (input) => {
        pushed(input.refs.map((ref) => ref.name));
        return { refs: [] };
      },
    }));
    await files.writeFile('.tau/project.json', '{ torn');
    await expect(run(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} })).rejects.toMatchObject({
      code: 'PROJECT_CHANGED',
    });
    expect(pushed).not.toHaveBeenCalled();

    await files.unlink('.tau/project.json');
    await run(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} });
    expect(pushed).toHaveBeenCalled();
  });
});

describe('the person chooses for a held copy (OQ1, OQ19, W9)', () => {
  const otherProject = projectIdSchema.parse('proj_W9OtherBBBBBBBBBBBBBB');
  const heldCopy = async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    const opened: WorkingCopyOpened[] = [];
    const client = open(copy, { cloudHeld: detected, onOpened: (facts) => opened.push(facts) });
    await run(client.actors.remote.readRemote, { projectId });
    return { copy, opened, ...client };
  };

  it('should restore the recorded cloud remote and delete the hold on Keep in sync, so the cloud is reachable again', async () => {
    const { copy, port, actors, opened } = await heldCopy();
    await expect(run(actors.remote.writeRemote, { projectId, kind: 'tau' })).rejects.toMatchObject({
      code: 'CLOUD_HELD',
    });

    await actors.keepInSync();

    expect(await new NodeFsProvider(copy).exists(cloudHoldPath)).toBe(false);
    await expect(port.listRemotes()).resolves.toContainEqual(
      expect.objectContaining({ name: 'tau', url: cloudUrl(projectId) }),
    );
    expect(opened.at(-1)?.held).toBe(false);
    /* Released: its devices stay rotated, never the source's again (I9). */
    const released = await devicesOf(copy);
    expect(released.devices[testPerson.id]).not.toBe(sourceDevice);
    /* A second Keep in sync, from another tab, finds nothing to do. */
    await actors.keepInSync();
    await expect(port.listRemotes()).resolves.toHaveLength(1);
  });

  it('should restore no remote that is not this project’s own cloud repository', async () => {
    const { copy, port, actors } = await heldCopy();
    await new NodeFsProvider(copy).writeFile(
      cloudHoldPath,
      JSON.stringify({ version: 1, remote: { name: 'tau', url: cloudUrl(otherProject) } }),
    );

    await actors.keepInSync();

    expect(await new NodeFsProvider(copy).exists(cloudHoldPath)).toBe(false);
    await expect(port.listRemotes()).resolves.toStrictEqual([]);
  });

  it('should give a copy with no record device one on Keep in sync, so a stale row cannot hold it again (OQ20)', async () => {
    const source = await syncedProject();
    await rm(join(source, '.git/ops-devices.json'));
    const copy = await byteCopy(source);
    const first = open(copy, { cloudHeld: { devices: [] } });
    await run(first.actors.remote.readRemote, { projectId });
    expect(await new NodeFsProvider(copy).exists(cloudHoldPath)).toBe(true);

    await first.actors.keepInSync();

    /* Another profile's row still says what it detected: no devices on either side. */
    const stale = open(copy, { cloudHeld: { devices: [] } });
    await run(stale.actors.remote.readRemote, { projectId });
    expect(await new NodeFsProvider(copy).exists(cloudHoldPath)).toBe(false);
  });

  it('should hold a separating copy with nothing to restore until it opens as the project it became', async () => {
    const { copy, port, actors, opened } = await heldCopy();
    const { devices: before } = await devicesOf(copy);

    await actors.separateCopy(otherProject);

    /* The remote the hold named is kept, so a Keep in sync before the identity write still restores it. */
    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toStrictEqual({
      version: 1,
      remote: { name: 'tau', url: cloudUrl(projectId) },
      separated: otherProject,
    });
    await expect(port.listRemotes()).resolves.toStrictEqual([]);
    const rotated = await devicesOf(copy);
    expect(rotated.devices[testPerson.id]).not.toBe(before[testPerson.id]);
    expect(opened.at(-1)?.held).toBe(true);

    /* The identity write did not happen yet: an open as the old project is still held, and restores nothing. */
    const stillOld = open(copy);
    await run(stillOld.actors.remote.readRemote, { projectId });
    expect(await new NodeFsProvider(copy).exists(cloudHoldPath)).toBe(true);

    await new NodeFsProvider(copy).writeFile(
      '.tau/project.json',
      `${JSON.stringify({ version: 1, projectId: otherProject })}\n`,
    );
    const reopened: WorkingCopyOpened[] = [];
    const separated = open(copy, { projectId: otherProject, onOpened: (facts) => reopened.push(facts) });
    await run(separated.actors.remote.readRemote, { projectId: otherProject });
    expect(await new NodeFsProvider(copy).exists(cloudHoldPath)).toBe(false);
    expect(reopened.at(-1)?.held).toBe(false);
  });

  it('should separate a copy that was never held: its cloud remote goes and its devices rotate', async () => {
    const root = await syncedProject();
    const { port, actors } = open(root);
    await run(actors.remote.readRemote, { projectId });

    await actors.separateCopy(otherProject);

    await expect(port.listRemotes()).resolves.toStrictEqual([]);
    const { devices, retired } = await devicesOf(root);
    expect(devices[testPerson.id]).not.toBe(sourceDevice);
    expect(retired).toContain(sourceDevice);
  });

  it('should keep the remote another client’s record names when its own step finds the remote already removed (W9)', async () => {
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, ...rest: unknown[]) => (rest.at(-1) as (lock: unknown) => Promise<unknown>)({}),
        query: async () => ({}),
      },
    });
    const source = await syncedProject();
    const copy = await byteCopy(source);
    const gate = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    let first = true;
    /* The second client has read no record and its devices, and lists the remotes only after the first finished. */
    const late = open(copy, { cloudHeld: detected }, (inner) => ({
      ...inner,
      listRemotes: async () => {
        if (first) {
          first = false;
          reached.resolve();
          await gate.promise;
        }
        return inner.listRemotes();
      },
    }));
    const lateOpen = run(late.actors.remote.readRemote, { projectId });
    await reached.promise;
    const early = open(copy, { cloudHeld: detected });
    await run(early.actors.remote.readRemote, { projectId });
    gate.resolve();
    await lateOpen;

    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toStrictEqual({
      version: 1,
      remote: { name: 'tau', url: cloudUrl(projectId) },
    });
  });

  /*
   * Two profiles on one shared folder hold separate locks, and the browser has no exclusive create to stop both taking
   * the first-open step. Whatever the interleaving, the copy ends held, naming its remote, with the inherited device
   * retired and every device either client rotated to kept as its own.
   */
  it('should converge when two clients with separate locks take the first-open step at once (W9)', async () => {
    vi.stubGlobal('navigator', {
      locks: {
        /* Each client its own lock manager: nothing is excluded across them. */
        request: async (_name: string, ...rest: unknown[]) => (rest.at(-1) as (lock: unknown) => Promise<unknown>)({}),
        query: async () => ({}),
      },
    });
    for (let round = 0; round < 4; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- rounds of one race, in turn.
      const source = await syncedProject();
      // oxlint-disable-next-line no-await-in-loop -- as above
      const copy = await byteCopy(source);
      const reported: WorkingCopyOpened[] = [];
      const clients = [0, 1].map(() => open(copy, { cloudHeld: detected, onOpened: (facts) => reported.push(facts) }));

      // oxlint-disable-next-line no-await-in-loop -- as above
      await Promise.all(clients.map(async ({ actors }) => run(actors.remote.readRemote, { projectId })));

      // oxlint-disable-next-line no-await-in-loop -- as above
      const hold: unknown = JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'));
      expect(hold).toStrictEqual({ version: 1, remote: { name: 'tau', url: cloudUrl(projectId) } });
      // oxlint-disable-next-line no-await-in-loop -- as above
      const { devices, retired = [] } = await devicesOf(copy);
      expect(devices[testPerson.id]).not.toBe(sourceDevice);
      /* The copy's own devices as the revisions read them: the file's, and every one a client marked as it minted it. */
      // oxlint-disable-next-line no-await-in-loop -- as above
      const own = new Set([...Object.values(devices), ...retired, ...(await markedDevicesOf(copy))]);
      expect(own).toContain(sourceDevice);
      for (const facts of reported) {
        expect(facts.held).toBe(true);
        for (const device of facts.recordDevices.current) {
          expect(own).toContain(device);
        }
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      await expect(clients[0]!.port.listRemotes()).resolves.toStrictEqual([]);
    }
  });
  it('should reuse the project an earlier separation named, so a retried separation converges (W9)', async () => {
    const { copy, actors } = await heldCopy();
    const retried = projectIdSchema.parse('proj_W9RetriedCCCCCCCCCCCC');

    await expect(actors.separateCopy(otherProject)).resolves.toBe(otherProject);
    /* The page crashed before the identity write; the person chooses again and a new id is proposed. */
    await expect(actors.separateCopy(retried)).resolves.toBe(otherProject);

    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toMatchObject({ separated: otherProject });
  });

  it('should refuse the copy’s own project as a separation target before changing anything (W9 review)', async () => {
    const { copy, port, actors } = await heldCopy();
    const holdBefore = await readFile(join(copy, cloudHoldPath), 'utf8');
    const remotesBefore = await port.listRemotes();

    await expect(actors.separateCopy(projectId)).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' });

    expect(await readFile(join(copy, cloudHoldPath), 'utf8')).toBe(holdBefore);
    await expect(port.listRemotes()).resolves.toStrictEqual(remotesBefore);
    /* A retry whose earlier separation named another project still reuses it, whatever it proposes. */
    await expect(actors.separateCopy(otherProject)).resolves.toBe(otherProject);
    await expect(actors.separateCopy(projectId)).resolves.toBe(otherProject);
  });

  it('should give the remote back on Keep in sync after a separation stopped before its identity write (W9)', async () => {
    const { copy, port, actors } = await heldCopy();
    await actors.separateCopy(otherProject);

    await actors.keepInSync();

    expect(await new NodeFsProvider(copy).exists(cloudHoldPath)).toBe(false);
    await expect(port.listRemotes()).resolves.toContainEqual(
      expect.objectContaining({ name: 'tau', url: cloudUrl(projectId) }),
    );
  });

  /*
   * W9 review N1: Keep in sync over a separation under way, cut short at each of its steps. The record stops naming the
   * separation before the remote comes back, so at every point the copy is its own project, held, and the separation
   * is never finished over the original's remote; a second Keep in sync completes it.
   */
  it.each(['rewrite', 'setRemote', 'delete'] as const)(
    'should leave the copy held under its own project, never a separation to finish, after a crash at %s',
    async (step) => {
      const { copy, actors } = await heldCopy();
      await actors.separateCopy(otherProject);
      const files = new NodeFsProvider(copy);
      let crash = true;
      const crashing = new Proxy(files, {
        get: (target, property) => {
          if (property === 'writeFile' && step === 'rewrite') {
            return async (path: string, ...rest: unknown[]) => {
              if (crash && path.startsWith(`${cloudHoldPath}.`)) {
                crash = false;
                throw new Error('crashed at rewrite');
              }
              return (target.writeFile as (...args: unknown[]) => Promise<void>)(path, ...rest);
            };
          }
          if (property === 'unlink' && step === 'delete') {
            return async (path: string) => {
              if (crash && path === cloudHoldPath) {
                crash = false;
                throw new Error('crashed at delete');
              }
              return target.unlink(path);
            };
          }
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
      const keeping = open(copy, { filesystem: () => crashing }, (inner) => ({
        ...inner,
        setRemote: async (input) => {
          if (crash && step === 'setRemote') {
            crash = false;
            throw new Error('crashed at setRemote');
          }
          return inner.setRemote(input);
        },
      }));

      await expect(keeping.actors.keepInSync()).rejects.toThrow(`crashed at ${step}`);

      /* Cut short before its rewrite, the record still names the separation: the row's mark is gone already, so the
       * library finishes nothing, and the copy is held under its own project as before. */
      expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toStrictEqual({
        version: 1,
        remote: { name: 'tau', url: cloudUrl(projectId) },
        ...(step === 'rewrite' ? { separated: otherProject } : {}),
      });
      expect(await readFile(join(copy, '.tau/project.json'), 'utf8').catch(() => '')).not.toContain(otherProject);
      /* Its identity is never the separation's (the library reads no separation on disk), and every cloud call waits. */
      const again = open(copy);
      await expect(run(again.actors.sync.push, { remote: 'tau', branch: 'main', leases: {} })).rejects.toMatchObject({
        code: 'CLOUD_HELD',
      });
      await again.actors.keepInSync();
      expect(await files.exists(cloudHoldPath)).toBe(false);
      await expect(again.port.listRemotes()).resolves.toStrictEqual([
        expect.objectContaining({ name: 'tau', url: cloudUrl(projectId) }),
      ]);
    },
  );

  /* W9 review N3: the unlink at open never runs while a hold exists; the hold's own record and choice govern it. */
  it('should unlink no remote at open while the copy is held, whatever project its address names', async () => {
    const { copy } = await heldCopy();
    const files = new NodeFsProvider(copy);
    await files.writeFile('.tau/project.json', `${JSON.stringify({ version: 1, projectId })}\n`);
    const elsewhere = cloudUrl(otherProject);
    await createIsomorphicGitRevisionPort({ filesystem: files }).setRemote({ name: 'origin', url: elsewhere });
    const again = open(copy);

    await run(again.actors.remote.readRemote, { projectId });

    expect(await files.exists(cloudHoldPath)).toBe(true);
    await expect(again.port.listRemotes()).resolves.toContainEqual(
      expect.objectContaining({ name: 'origin', url: elsewhere }),
    );
  });

  /* W9 review N2: two sessions of one copy; the first separates it, the second, still on the original, keeps in sync. */
  it('should refuse Keep in sync from a stale session once the copy became a separate project', async () => {
    const { copy, port, actors: stale } = await heldCopy();
    const separating = open(copy);
    await separating.actors.separateCopy(otherProject);
    await new NodeFsProvider(copy).writeFile(
      '.tau/project.json',
      `${JSON.stringify({ version: 1, projectId: otherProject })}\n`,
    );

    await expect(stale.keepInSync()).rejects.toMatchObject({ code: 'PROJECT_CHANGED' });

    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toMatchObject({ separated: otherProject });
    await expect(port.listRemotes()).resolves.toStrictEqual([]);
  });

  it('should publish nothing into the original’s cloud from a copy named for its separation after Keep in sync (W9 review H1)', async () => {
    const { copy, actors } = await heldCopy();
    await actors.separateCopy(otherProject);
    /* The identity write failed; the person chose Keep in sync, which restored the original's remote. */
    await actors.keepInSync();
    const reached = vi.fn();
    const separated = open(copy, { projectId: otherProject }, (inner) => ({
      ...inner,
      listRemoteRefs: async (...args) => {
        reached('list');
        return inner.listRemoteRefs(...args);
      },
      fetch: async (input) => {
        reached('fetch');
        return inner.fetch(input);
      },
      push: async () => {
        reached('push');
        return { refs: [] };
      },
    }));
    /* An older resume then wrote the separation's identity anyway, under a session already open (an open after it
     * unlinks the original's remote first, W9 review N3). */
    await run(separated.actors.remote.readRemote, { projectId: otherProject });
    await new NodeFsProvider(copy).writeFile(
      '.tau/project.json',
      `${JSON.stringify({ version: 1, projectId: otherProject })}\n`,
    );

    await expect(
      run(separated.actors.sync.push, {
        remote: 'tau',
        branch: 'main',
        leases: {},
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_CHANGED' });
    await expect(
      run(separated.actors.sync.fetch, {
        remote: 'tau',
        branch: 'main',
        deadlineMilliseconds: 25_000,
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_CHANGED' });
    expect(reached).not.toHaveBeenCalled();
  });

  it('should keep the hold and refuse Keep in sync where the cloud address cannot be named (W9)', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    const first = open(copy, { cloudHeld: detected });
    await run(first.actors.remote.readRemote, { projectId });
    /* Safe mode, or no API address: the host names no cloud address. */
    const unnamed = open(copy, {
      remoteUrl: () => {
        throw new RevisionPortError('REMOTE_SAFE_MODE', 'Safe mode.');
      },
    });

    await expect(unnamed.actors.keepInSync()).rejects.toMatchObject({ code: 'CLOUD_UNNAMED' });

    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toStrictEqual({
      version: 1,
      remote: { name: 'tau', url: cloudUrl(projectId) },
    });
    await expect(unnamed.port.listRemotes()).resolves.toStrictEqual([]);
  });

  it('should restore only this project’s own cloud address on Keep in sync over a record it cannot parse (W9)', async () => {
    const { copy, port, actors, opened } = await heldCopy();
    await new NodeFsProvider(copy).writeFile(
      cloudHoldPath,
      '{ "version": 2, "remote": "https://elsewhere.example/x.git"',
    );

    await actors.keepInSync();

    expect(await new NodeFsProvider(copy).exists(cloudHoldPath)).toBe(false);
    await expect(port.listRemotes()).resolves.toStrictEqual([
      expect.objectContaining({ name: 'tau', url: cloudUrl(projectId) }),
    ]);
    expect(opened.at(-1)?.held).toBe(false);
  });

  it('should let Make a separate project replace a record it cannot parse (W9)', async () => {
    const { copy, actors } = await heldCopy();
    await new NodeFsProvider(copy).writeFile(cloudHoldPath, 'not json');

    await expect(actors.separateCopy(otherProject)).resolves.toBe(otherProject);

    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toStrictEqual({
      version: 1,
      separated: otherProject,
    });
  });

  it('should keep the remote a record another client wrote during its own step names when it completes (W9)', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    /* Another client already removed the cloud remote, so this one's own record names none. */
    await createIsomorphicGitRevisionPort({ filesystem: new NodeFsProvider(copy) }).removeRemote('tau');
    const { actors } = open(copy, { cloudHeld: detected }, (inner) => ({
      ...inner,
      forgetCheckouts: async () => {
        /* Meanwhile that client's record, naming the remote it removed, lands over this one's. */
        await new NodeFsProvider(copy).writeFile(
          cloudHoldPath,
          JSON.stringify({ version: 1, remote: { name: 'tau', url: cloudUrl(projectId) }, completing: true }),
        );
        await inner.forgetCheckouts?.();
      },
    }));

    await run(actors.remote.readRemote, { projectId });

    expect(JSON.parse(await readFile(join(copy, cloudHoldPath), 'utf8'))).toStrictEqual({
      version: 1,
      remote: { name: 'tau', url: cloudUrl(projectId) },
    });
  });

  /* W9 review: a stale session (the folder became another project, opened and connected since) separates nothing. */
  it('should refuse Make a separate project from a stale session before it changes the repository', async () => {
    const { copy, actors: stale } = await heldCopy();
    const files = new NodeFsProvider(copy);
    await open(copy).actors.separateCopy(otherProject);
    await files.writeFile('.tau/project.json', `${JSON.stringify({ version: 1, projectId: otherProject })}\n`);
    const separated = open(copy, { projectId: otherProject });
    await run(separated.actors.remote.readRemote, { projectId: otherProject });
    await separated.port.setRemote({ name: 'tau', url: cloudUrl(otherProject) });
    const before = await devicesOf(copy);

    await expect(stale.separateCopy(projectIdSchema.parse('proj_W9RetriedCCCCCCCCCCCC'))).rejects.toMatchObject({
      code: 'PROJECT_CHANGED',
    });

    expect(await files.exists(cloudHoldPath)).toBe(false);
    await expect(separated.port.listRemotes()).resolves.toStrictEqual([
      expect.objectContaining({ name: 'tau', url: cloudUrl(otherProject) }),
    ]);
    expect(await devicesOf(copy)).toStrictEqual(before);
  });

  it('should restore, on Keep in sync, a remote recorded under an earlier API address of this project', async () => {
    const { copy, port, actors } = await heldCopy();
    const earlier = `https://api.old.tau.new/v1/git/${projectId}.git`;
    await new NodeFsProvider(copy).writeFile(
      cloudHoldPath,
      JSON.stringify({ version: 1, remote: { name: 'tau', url: earlier } }),
    );

    await actors.keepInSync();

    expect(await new NodeFsProvider(copy).exists(cloudHoldPath)).toBe(false);
    await expect(port.listRemotes()).resolves.toStrictEqual([
      expect.objectContaining({ name: 'tau', url: cloudUrl(projectId) }),
    ]);
  });

  /* W9 review: the session's own log writes under the device the separation made current, never a retired one. */
  it('should write the session’s records under the device the separation made current', async () => {
    const root = await syncedProject();
    const { actors } = open(root, { deviceId: () => exampleHostDeviceId('host-1') });
    await run(actors.remote.readRemote, { projectId });
    await expect(actors.chatDevice()).resolves.toBe(sourceDevice);

    await actors.separateCopy(otherProject);

    const { devices } = await devicesOf(root);
    expect(devices[testPerson.id]).not.toBe(sourceDevice);
    await expect(actors.chatDevice()).resolves.toBe(devices[testPerson.id]);
  });

  /* W9 review: a choice under way is an operation the close waits for. */
  it('should settle the close only once a separation under way has finished', async () => {
    const { copy } = await heldCopy();
    const files = new NodeFsProvider(copy);
    const gate = Promise.withResolvers<void>();
    const paused = Promise.withResolvers<void>();
    const pausing = new Proxy(files, {
      get: (target, property) => {
        if (property === 'writeFile') {
          return async (path: string, ...rest: unknown[]) => {
            if (path.startsWith(`${cloudHoldPath}.`)) {
              paused.resolve();
              await gate.promise;
            }
            return (target.writeFile as (...args: unknown[]) => Promise<void>)(path, ...rest);
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    const separating = open(copy, { filesystem: () => pausing });
    await run(separating.actors.remote.readRemote, { projectId });
    const separation = separating.actors.separateCopy(otherProject);
    await paused.promise;
    const closed = vi.fn();
    const close = (async () => {
      await separating.actors.settled();
      closed();
    })();

    /* Long enough for a close that does not wait to settle. */
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(closed).not.toHaveBeenCalled();
    gate.resolve();
    await expect(separation).resolves.toBe(otherProject);
    await close;
    expect(closed).toHaveBeenCalledOnce();
  });
});

/* W9 review: Reconnect answers what it came to, so the page never reports a Reconnect that took nothing back. */
describe('Reconnect of unavailable linked checkouts (OQ6, W9)', () => {
  const linked = (branch: string): Checkout => ({
    id: exampleCheckoutId(branch),
    projectId,
    root: `/checkouts/${branch}`,
    kind: 'linked',
    branch: revisionBranchName(branch),
    baseRevisionId: undefined,
  });
  it.each([
    { name: 'none', before: [], after: [], remaining: 1, expected: { reconnected: 0, remaining: 1 } },
    { name: 'some', before: [], after: [linked('a')], remaining: 1, expected: { reconnected: 1, remaining: 1 } },
    {
      name: 'all',
      before: [linked('a')],
      after: [linked('a'), linked('b')],
      remaining: 0,
      expected: { reconnected: 1, remaining: 0 },
    },
    {
      name: 'one gone, one back',
      before: [linked('a')],
      after: [linked('b')],
      remaining: 1,
      expected: { reconnected: 1, remaining: 1 },
    },
  ])(
    'should answer how many checkouts came back and how many stay unavailable ($name)',
    async ({ before, after, remaining, expected }) => {
      const root = await syncedProject();
      const { actors } = open(root, {}, (port) => ({
        ...port,
        listCheckouts: async () => before,
        reconnectCheckouts: async () => after,
        unavailableCheckouts: async () => remaining,
      }));

      await expect(actors.reconnectCheckouts()).resolves.toStrictEqual(expected);
      await actors.settled();
    },
  );
});
