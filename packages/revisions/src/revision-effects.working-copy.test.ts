/**
 * A working copy beside its project (project identity working copies W4): the route, marks and lease sections are the
 * working copy's; every cloud call is the project's (I5, I7); a byte copy's first open rotates its record devices,
 * records the hold in its own `.git` and removes its cloud remote (OQ12, OQ19, I9, I13); and a push names the project
 * the directory holds now (R6).
 */
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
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
import { createRevisionActors } from '#revision-effects.js';
import type { RevisionActorsOptions } from '#revision-effects.js';
import { RevisionPortError } from '#revision-port.js';
import type { RevisionPort } from '#revision-port.js';
import { recordedBy, testIdentity, testPerson } from '#test/identity.js';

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
const syncedProject = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'tau-working-copy-'));
  roots.push(root);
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
  await port.setHead('main');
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
    /* An older client put the remote back: the next open removes it again. */
    await later.port.setRemote({ name: 'tau', url: cloudUrl(projectId) });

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
    const { port, actors } = open(copy, { cloudHeld: detected });
    await port.setRemote({
      name: 'github-22',
      url: 'https://github.com/o/r.git',
      provider: 'github',
      repositoryId: '22',
    });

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

  it('should refuse a held copy’s connect before it replaces the remote it has (M3)', async () => {
    const source = await syncedProject();
    const copy = await byteCopy(source);
    const first = open(copy, { cloudHeld: detected });
    await run(first.actors.remote.readRemote, { projectId });
    await first.port.setRemote({
      name: 'github-22',
      url: 'https://github.com/o/r.git',
      provider: 'github',
      repositoryId: '22',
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
