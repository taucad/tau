/**
 * The effects behind the machines, over a real port and a real directory.
 *
 * These are the claims the deleted `TurnRevisionRecorder` suite held that
 * survive the move: what a capture may contain, that applying a tree verifies
 * exactly the paths it wrote — refusing a write or a deletion that silently did
 * not land, and settling anyway when something else writes its own files
 * meanwhile — that an overlapping edit is a conflicted turn and a structural one
 * is too rather than a dead actor, and the lease file's own lifecycle. The
 * tree-hash claim is new and load-bearing: the I5 gate compares a host-computed
 * cut against an engine-recorded head, so the two have to be the same id.
 */

import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { projectManifestSchemaUrl, serializeProjectManifest } from '@taucad/project-core';
import { shellExecutionIdSchema } from '@taucad/project-core/shell-execution-id';
import { createActor, createMachine } from 'xstate';

import { AbstractFileSystemProvider } from '@taucad/filesystem/backend';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { captureRevisionTree, ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import type { BatchEntry, BatchOptions, BatchReceipt, FileMode, FileStatEntry } from '@taucad/filesystem';
import { classify, unlistedPathClassification } from '@taucad/filesystem/path-registry';

import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import { cleanLargeObjects, lfsObjectPath, lfsPointerFor } from '#lfs.js';
import { blobOid } from '#tree-id-memo.js';
import type { LargeObjectsReport } from '#project-revisions.types.js';
import { writeChatRef } from '#chat-ref.js';
import { materializeConflict, readConflictTerms } from '#revision-conflict.js';
import { RevisionPortError } from '#revision-port.js';
import { remoteTrackingRef } from '#remotes.js';
import type { Checkout, ConflictRecord, RemoteRef, RevisionPort, RevisionPushInput } from '#revision-port.js';
import { fileHeavyTimeout, gitToolchainOnPath, nativeHarness, removalRetries } from '#test/native-git-harness.js';
import {
  generatedGitattributesContent,
  generatedGitattributesPath,
  generatedIgnoreContent,
  generatedIgnorePath,
  hasGeneratedBlock,
} from '#workspace-config.js';
import { serializeStartRecord, startRecordPath } from '#start-version.js';
import { readRevisionLog } from '#revision-verbs.js';
import { createOpsLog, opsRefName } from '#ops-ref.js';
import { selectRevisionStatus } from '#project-revisions.machine.js';
import {
  createProjectRevisionsActor as createProjectRevisionsActorUntracked,
  createRevisionActors as createRevisionActorsUntracked,
  describeTurnRelease,
  awaitSyncSettled,
  revisionTreeId,
  syncQuiesceMilliseconds,
} from '#revision-effects.js';
import type { RevisionActors, RevisionActorsOptions, RevisionFileSystem } from '#revision-effects.js';
import { StepClock } from '@taucad/xstate-testing/clock';

import type { ParameterRecordCodec, RevisionId } from '#algorithms/index.js';
import type { SyncFetchActorOutput, SyncMergeActorOutput, SyncProjectRecordsActorOutput } from '#sync.machine.js';
import type { RevisionStreamHandlers } from '#revision-stream.js';
import { syncPullDeadlineMilliseconds } from '#sync.machine.js';
import { recordedBy, testIdentity, testPerson } from '#test/identity.js';
import {
  exampleChatId,
  exampleCheckoutId,
  exampleLegacyRunId,
  exampleProjectId,
  exampleRunId,
  exampleTurnId,
  exampleHostDeviceId,
  exampleRecordDeviceId,
} from '#test/example-ids.js';
import type { CheckoutId } from '#revision-ids.types.js';
import { revisionBranchName } from '#revision-authority.js';
import { checkoutIdOfBranch } from '#checkout-id.js';
import { revisionRequestIdSchema } from '#revision-request-id.js';

/*
 * A surface whose primitives a test overrides is driven through them: Node's own batch (D16) stages,
 * renames and syncs below `writeFile`, so an override there would see nothing.
 */
const primitiveBatch = {
  async applyBatch(
    this: RevisionFileSystem,
    entries: readonly BatchEntry[],
    options?: BatchOptions,
  ): Promise<BatchReceipt[]> {
    return AbstractFileSystemProvider.prototype.applyBatch.call(this, entries, options);
  },
};

/** A clock stopped at `time`: these rows read only its `now()`. */
const clockAt = (time: number): StepClock => {
  const clock = new StepClock();
  clock.set(time);
  return clock;
};

const roots: string[] = [];

/* A fixture's effects may still be committing the operation log (B1): wait, then remove. */
const settles: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(settles.splice(0).map(async (settle) => settle()));
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true, ...removalRetries })));
});

const createRevisionActors: typeof createRevisionActorsUntracked = (options) => {
  const actors = createRevisionActorsUntracked(options);
  settles.push(actors.settled);
  return actors;
};

const createProjectRevisionsActor: typeof createProjectRevisionsActorUntracked = (options) => {
  const created = createProjectRevisionsActorUntracked(options);
  settles.push(created.settled);
  return created;
};

type Fixture = {
  readonly root: string;
  readonly filesystem: RevisionFileSystem;
  readonly port: RevisionPort;
  readonly actors: RevisionActors;
  /** Each checkout's own files, as the actors reach them before any wrap. */
  readonly actorFilesystem: (checkout: Checkout) => Promise<RevisionFileSystem>;
};

type ActorSet = Readonly<{
  name: 'isomorphic-git' | 'native-git';
  enabled: boolean;
}>;

type FixtureOptions = Partial<RevisionActorsOptions> & Readonly<{ actorSet?: ActorSet['name'] }>;

const actorSets: readonly ActorSet[] = [
  { name: 'isomorphic-git', enabled: true },
  { name: 'native-git', enabled: gitToolchainOnPath },
];

const captureMainAndLiveTrees = async (port: RevisionPort, filesystem: RevisionFileSystem) => {
  const head = await port.readRef('main');
  const tree = await port.readTree(revisionId(head ?? ''));
  const live = await captureRevisionTree(filesystem, {
    exclude: (path) => !classify(path).versioned,
  });
  return { head, tree: tree?.entries(), live: live.entries() };
};

/**
 * One project directory with a port and an actor set over it.
 *
 * @param files - Files to write before the port is constructed.
 * @param wrap - Wraps the tree the *actors* write through; the port keeps the real one.
 * @param options - Host options plus the revision engine whose real port the actors use.
 * @returns The fixture the cases drive.
 */
const fixture = async (
  files: Readonly<Record<string, string>> = {},
  wrap: (filesystem: RevisionFileSystem) => RevisionFileSystem = (filesystem) => filesystem,
  options: FixtureOptions = {},
): Promise<Fixture> => {
  const { actorSet = 'isomorphic-git', ...extra } = options;
  const native =
    actorSet === 'native-git'
      ? await nativeHarness(exampleProjectId('project-1'), 'tau-revision-effects-native-')
      : undefined;
  const root = native?.root ?? (await mkdtemp(join(tmpdir(), 'tau-revision-effects-')));
  roots.push(root);
  const filesystem = new NodeFsProvider(native?.liveRoot ?? root);
  const linkedRoot =
    native === undefined ? await mkdtemp(join(tmpdir(), 'tau-revision-effects-checkouts-')) : undefined;
  if (linkedRoot !== undefined) {
    roots.push(linkedRoot);
  }
  const linkedFilesystems = new Map<string, RevisionFileSystem>();
  const linkedFilesystem = async (id: string): Promise<RevisionFileSystem> => {
    const existing = linkedFilesystems.get(id);
    if (existing !== undefined) {
      return existing;
    }
    const checkoutRoot = join(linkedRoot ?? '', id);
    await mkdir(checkoutRoot, { recursive: true });
    const created = new NodeFsProvider(checkoutRoot);
    linkedFilesystems.set(id, created);
    return created;
  };
  for (const [path, content] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- a handful of fixture files, written in order.
    await filesystem.writeFile(path, content);
  }
  const port =
    native?.port ??
    createIsomorphicGitRevisionPort({
      filesystem,
      checkouts: { projectId: exampleProjectId('project-1'), root: linkedFilesystem },
    });
  const actorFilesystem = async (checkout: Checkout): Promise<RevisionFileSystem> =>
    native === undefined
      ? checkout.kind === 'live'
        ? filesystem
        : linkedFilesystem(checkout.id)
      : new NodeFsProvider(checkout.root);
  const actors = createRevisionActors({
    identity: testIdentity,
    port,
    projectId: exampleProjectId('project-1'),
    filesystem: async (checkout) => wrap(await actorFilesystem(checkout)),
    ...extra,
  });
  return { root, filesystem, port, actors, actorFilesystem };
};

/** The record device (R1) the conflict-line fixtures record as. */
const recorderDevice = '00000000-0000-4000-8000-00000000000a';

/**
 * Name the record device the test host's person form records under, before any
 * effect reads `.git/ops-devices.json` (B1: every host has a person).
 *
 * @param filesystem - The records filesystem `.git/` lives in.
 * @param device - The record device id.
 */
const ownRecordDevice = async (filesystem: RevisionFileSystem, device: string): Promise<void> => {
  await filesystem.writeFile(
    '.git/ops-devices.json',
    JSON.stringify({ version: 1, devices: { [testPerson.id]: device } }),
  );
};

/** Run one injected promise actor the way its machine would. */
/* Rejection reasons must be real errors; the snapshot's is typed loosely. */
const asError = (failure: unknown): Error => (failure instanceof Error ? failure : new Error(String(failure)));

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
          reject(asError(snapshot.error));
        }
      },
      error: (failure: unknown) => {
        reject(asError(failure));
      },
    });
    running.start();
  });

describe('lifecycle bounds', () => {
  it('keeps close bounded independently of active background transfers (rule 9)', () => {
    expect(syncQuiesceMilliseconds).toBe(12_000);
    expect(syncQuiesceMilliseconds).toBeLessThan(syncPullDeadlineMilliseconds);
  });
});

describe('close cancels background transfers', () => {
  it.each([
    { persistence: 'persisted', operation: 'discovery' },
    { persistence: 'persisted', operation: 'fetch' },
    { persistence: 'stalled', operation: 'fetch' },
    { persistence: 'persisted', operation: 'push' },
    { persistence: 'stalled', operation: 'push' },
  ])('waits for a $persistence durable retry record after aborting $operation', async ({ persistence, operation }) => {
    const context = await fixture();
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', 'local']]),
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: 1 },
      summary: { generated: 'Local work' },
    });
    await context.port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(receipt.commitId) });
    await context.port.setHead(revisionBranchName('main'));
    await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
    const releaseWrite = Promise.withResolvers<void>();
    let writing = false;
    let aborted = false;
    let fetching = false;
    let attempts = 0;
    const { filesystem } = context;
    const writeFile = filesystem.writeFile.bind(filesystem);
    vi.spyOn(filesystem, 'writeFile').mockImplementation(async (path, content) => {
      if (path.startsWith('.git/sync-pending')) {
        writing = true;
        await releaseWrite.promise;
      }
      await writeFile(path, content);
    });
    const transfer = async ({ signal }: Readonly<{ signal?: AbortSignal }>): Promise<never> => {
      fetching = true;
      attempts += 1;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(new Error('Transfer cancelled.'));
          },
          { once: true },
        );
      });
    };
    const { actor } = createProjectRevisionsActor({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async (_remote, options) =>
          operation === 'discovery'
            ? transfer({ signal: options?.signal })
            : operation === 'fetch'
              ? [{ name: 'refs/heads/main', head: revisionId('remote-head') }]
              : [],
        fetch: transfer,
        push: transfer,
      },
      projectId: exampleProjectId('project-1'),
      filesystem: async () => filesystem,
    });
    actor.start();
    try {
      /* The first transfer starts once the actor has opened the store on a real disk. These rows took 0.7-1.0 s on
       * the hosted windows-2025 runner in runs 44012123071 and 44028941814 and 1.5-4.8 s in run 44033552647, where
       * this wait outran `vi.waitFor`'s 1 s default. */
      await vi.waitFor(
        () => {
          expect(fetching).toBe(true);
        },
        { timeout: fileHeavyTimeout(1000) },
      );
      let settled = false;
      const quiesce = (async () => {
        await awaitSyncSettled(actor, persistence === 'stalled' ? 100 : 2100);
        settled = true;
      })();
      const result =
        persistence === 'stalled'
          ? expect(quiesce).rejects.toThrow('close deadline')
          : expect(quiesce).resolves.toBeUndefined();
      await vi.waitFor(() => {
        expect(aborted).toBe(true);
      });
      await vi.waitFor(() => {
        expect(writing).toBe(true);
      });
      expect(settled).toBe(false);
      if (persistence === 'persisted') {
        releaseWrite.resolve();
      }
      await result;
      expect(actor.getSnapshot().status).toBe('active');
      expect(actor.getSnapshot().children.sync?.getSnapshot().context.quiescing).toBe(false);
      if (persistence === 'stalled') {
        releaseWrite.resolve();
        await vi.waitFor(() => {
          expect(selectRevisionStatus(actor.getSnapshot()).sync.state).toBe('queued');
        });
        await expect(awaitSyncSettled(actor)).resolves.toBeUndefined();
        actor.send({ type: 'syncNow' });
        await vi.waitFor(() => {
          expect(attempts).toBe(2);
        });
      }
      if (persistence === 'persisted') {
        expect(JSON.parse(await context.filesystem.readFile('.git/sync-pending', 'utf8'))).toMatchObject({
          entries: [expect.objectContaining({ ref: 'refs/heads/main' })],
        });
      }
    } finally {
      releaseWrite.resolve();
      actor.stop();
    }
  });
});

describe('close distinguishes remote refusal from failed local persistence', () => {
  it.each([
    { operation: 'pull', persistence: 'written' },
    { operation: 'pull', persistence: 'rejected' },
    { operation: 'push', persistence: 'written' },
    { operation: 'push', persistence: 'rejected' },
  ])('allows $operation refusal only with a $persistence retry record', async ({ operation, persistence }) => {
    const context = await fixture();
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', 'local']]),
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: 1 },
      summary: { generated: 'Local' },
    });
    let head = revisionId(receipt.commitId);
    await context.port.updateRef({ name: 'main', expectedHead: undefined, head });
    await context.port.setHead(revisionBranchName('main'));
    await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
    const write = Promise.withResolvers<void>();
    let writing = false;
    let rejectWrite = persistence === 'rejected';
    let transient = false;
    const { filesystem } = context;
    const writeFile = filesystem.writeFile.bind(filesystem);
    vi.spyOn(filesystem, 'writeFile').mockImplementation(async (path, content) => {
      if (path.startsWith('.git/sync-pending')) {
        writing = true;
        await write.promise;
        if (rejectWrite) {
          throw new Error('Retry record disk failure.');
        }
      }
      await writeFile(path, content);
    });
    const refused = new RevisionPortError('REMOTE_DAMAGED', 'Remote repository is damaged.');
    const { actor } = createProjectRevisionsActor({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => {
          if (transient) {
            throw new RevisionPortError('REMOTE_UNAVAILABLE', 'Temporarily unavailable.');
          }
          if (operation === 'pull') {
            throw refused;
          }
          return [];
        },
        push: async () => {
          throw refused;
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => filesystem,
    });
    const mint = async (): Promise<void> => {
      const next = await context.port.writeRevision({
        parents: [head],
        tree: new ImmutableRevisionTree([['main.ts', `${head} changed`]]),
        provenance: { source: 'user', ...recordedBy('ada'), createdAt: 2 },
        summary: { generated: 'Close work' },
      });
      const before = head;
      head = revisionId(next.commitId);
      await context.port.updateRef({ name: 'main', expectedHead: before, head });
      actor.send({
        type: 'sync',
        event: {
          type: 'revisionMinted',
          checkoutId: exampleCheckoutId('live'),
          branch: 'main',
          trigger: 'close',
          revisionId: head,
        },
      });
    };
    actor.start();
    try {
      if (operation === 'pull') {
        await vi.waitFor(() => {
          expect(selectRevisionStatus(actor.getSnapshot()).sync.state).toBe('failed');
        });
        await mint();
      }
      await vi.waitFor(() => {
        expect(writing).toBe(true);
      });
      const closing = (async () => {
        try {
          await awaitSyncSettled(actor);
          return undefined;
        } catch (error) {
          return asError(error);
        }
      })();
      write.resolve();
      const outcome = await closing;
      if (persistence === 'written') {
        expect(outcome).toBeUndefined();
        expect(JSON.parse(await filesystem.readFile('.git/sync-pending', 'utf8'))).toMatchObject({
          entries: [expect.objectContaining({ ref: 'refs/heads/main', head })],
        });
        expect(selectRevisionStatus(actor.getSnapshot()).sync).toMatchObject({ state: 'failed', reason: 'damaged' });
      } else {
        expect(outcome).toBeInstanceOf(Error);
        expect(outcome?.message).toContain('Retry record disk failure');
        expect(actor.getSnapshot().status).toBe('active');
        transient = true;
        actor.send({ type: 'syncNow' });
        await vi.waitFor(() => {
          expect(selectRevisionStatus(actor.getSnapshot()).sync.state).toBe('queued');
        });
        await expect(awaitSyncSettled(actor)).rejects.toThrow('Retry record disk failure');
        transient = false;
        actor.send({ type: 'syncNow' });
        await vi.waitFor(() => {
          expect(selectRevisionStatus(actor.getSnapshot()).sync.state).toBe('failed');
        });
        rejectWrite = false;
        await mint();
        await expect(awaitSyncSettled(actor)).resolves.toBeUndefined();
        expect(actor.getSnapshot().children.sync?.getSnapshot().context.queueWriteError).toBeUndefined();
        expect(JSON.parse(await filesystem.readFile('.git/sync-pending', 'utf8'))).toMatchObject({
          entries: [expect.objectContaining({ ref: 'refs/heads/main', head })],
        });
      }
    } finally {
      write.resolve();
      actor.stop();
    }
  });
});

it('does not restart transport when a correlated request races successful close completion', async () => {
  const context = await fixture();
  await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  const receipt = await context.port.writeRevision({
    parents: [],
    tree: new ImmutableRevisionTree([['main.ts', 'local']]),
    provenance: { source: 'user', ...recordedBy('ada'), createdAt: 1 },
    summary: { generated: 'Local' },
  });
  const head = revisionId(receipt.commitId);
  await context.port.updateRef({ name: 'main', expectedHead: undefined, head });
  await context.port.setHead(revisionBranchName('main'));
  await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
  const discover = Promise.withResolvers<void>();
  let discovering = false;
  let pushes = 0;
  const { actor } = createProjectRevisionsActor({
    identity: testIdentity,
    port: {
      ...context.port,
      listRemoteRefs: async () => {
        discovering = true;
        await discover.promise;
        return [];
      },
      push: async () => {
        pushes += 1;
        return { refs: [{ name: 'refs/heads/main', status: 'updated', head }] };
      },
    },
    projectId: exampleProjectId('project-1'),
    filesystem: () => context.filesystem,
  });
  actor.start();
  let injected = false;
  const subscription = actor.subscribe((snapshot) => {
    const scheduler = snapshot.children.sync?.getSnapshot();
    if (!injected && scheduler?.matches('backedUp') && scheduler.context.quiescing) {
      injected = true;
      actor.send({ type: 'sync', event: { type: 'syncNow', pushId: 'late-publish' } });
    }
  });
  try {
    await vi.waitFor(() => {
      expect(discovering).toBe(true);
    });
    const scheduler = actor.getSnapshot().children.sync;
    const outcomes: string[] = [];
    scheduler?.on('pushSettled', (event) => {
      if (event.pushId === 'late-publish') {
        outcomes.push(event.outcome);
      }
    });
    const closing = awaitSyncSettled(actor);
    discover.resolve();
    await closing;
    expect(injected).toBe(true);
    expect(pushes).toBe(1);
    expect(outcomes).toEqual(['queued']);
    expect(actor.getSnapshot().children.sync?.getSnapshot().matches('backedUp')).toBe(true);
  } finally {
    subscription.unsubscribe();
    discover.resolve();
    actor.stop();
  }
});

it('refuses to cancel a directly composed root without transport ownership', async () => {
  const context = await fixture();
  await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
  let fetching = false;
  let aborted = false;
  const created = createProjectRevisionsActor({
    identity: testIdentity,
    port: {
      ...context.port,
      listRemoteRefs: async (_remote, options) => {
        fetching = true;
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => {
              aborted = true;
              reject(new Error('Stopped.'));
            },
            { once: true },
          );
        });
      },
    },
    projectId: exampleProjectId('project-1'),
    filesystem: () => context.filesystem,
  });
  const actor = createActor(created.actor.logic, { input: { projectId: exampleProjectId('project-1') } });
  actor.start();
  try {
    await vi.waitFor(() => {
      expect(fetching).toBe(true);
    });
    await expect(awaitSyncSettled(actor, 100)).rejects.toThrow('directly composed root');
    expect(aborted).toBe(false);
    expect(actor.getSnapshot().status).toBe('active');
    expect(actor.getSnapshot().children.sync?.getSnapshot().context.quiescing).toBe(false);
  } finally {
    actor.stop();
  }
});

it.each(['live', 'linked'])(
  'close preserves a delayed %s checkout apply after transport grace expires',
  async (kind) => {
    const context = await fixture({ 'tau.json': '{}', 'main.ts': 'base' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const baseTree = await captureRevisionTree(context.filesystem, { exclude: (path) => !classify(path).versioned });
    const base = await context.port.writeRevision({
      parents: [],
      tree: baseTree,
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: 1 },
      summary: { generated: 'Base' },
    });
    await context.port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(base.commitId) });
    await context.port.setHead(revisionBranchName('main'));
    const remote = await context.port.writeRevision({
      parents: [revisionId(base.commitId)],
      tree: new ImmutableRevisionTree(
        baseTree
          .entries()
          .map((entry) => [entry.path, entry.path === 'main.ts' ? 'remote' : entry.content, entry.mode]),
      ),
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: 2 },
      summary: { generated: 'Remote' },
    });
    const head = revisionId(remote.commitId);
    const branch = revisionBranchName(kind === 'linked' ? 'feature' : 'main');
    const linked =
      kind === 'linked' ? await context.port.addCheckout?.({ branch, from: revisionId(base.commitId) }) : undefined;
    const appliedFilesystem = linked === undefined ? context.filesystem : await context.actorFilesystem(linked);
    await context.port.updateRef({ name: `refs/remotes/tau/${branch}`, expectedHead: undefined, head });
    await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
    const apply = Promise.withResolvers<void>();
    let reading = false;
    let pushed = false;
    const { actor } = createProjectRevisionsActor({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () =>
          kind === 'linked'
            ? [
                { name: 'refs/heads/main', head: revisionId(base.commitId) },
                { name: 'refs/heads/feature', head },
              ]
            : [{ name: 'refs/heads/main', head }],
        fetch: async () => ({ refs: [{ name: 'refs/remotes/tau/main', head }] }),
        readTree: async (id, options) => {
          /* The apply's read; the fetch's manifest reading (SP2h) names its one path. */
          if (options?.paths?.join(',') === 'tau.json') {
            return context.port.readTree(id, options);
          }
          if (id === head) {
            reading = true;
            await apply.promise;
          }
          return context.port.readTree(id);
        },
        push: async ({ signal }) => {
          pushed = true;
          return new Promise((_resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => {
                reject(new Error('Transfer cancelled.'));
              },
              { once: true },
            );
          });
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: async (checkout) => context.actorFilesystem(checkout),
    });
    actor.start();
    try {
      await vi.waitFor(() => {
        expect(reading).toBe(true);
      });
      actor.send({ type: 'sync', event: { type: 'close' } });
      vi.useFakeTimers();
      const quiesce = awaitSyncSettled(actor, 2100);
      const result = expect(quiesce).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(100);
      expect(
        actor
          .getSnapshot()
          .children.sync?.getSnapshot()
          /* The live checkout's records run beside its fast-forward (SP2h). */
          .matches({ opening: kind === 'linked' ? 'fetching' : { besideApply: { authored: 'fastForwarding' } } }),
      ).toBe(true);
      actor.send({ type: 'sync', event: { type: 'remoteMoved', generation: 2, refs: [] } });
      actor.send({ type: 'sync', event: { type: 'recordsChanged' } });
      apply.resolve();
      /* Disk work runs on real I/O; only the already-expired grace used fake time. */
      vi.useRealTimers();
      await result;
      expect(pushed).toBe(false);
      expect(actor.getSnapshot().children.sync?.getSnapshot().context.error).toBe(
        'Closing stopped the backup. It continues the next time you open this project.',
      );
      expect(await appliedFilesystem.readFile('main.ts', 'utf8')).toBe('remote');
      expect(await context.port.readRef(branch)).toBe(head);
      expect(actor.getSnapshot().children.sync?.getSnapshot().context.leases[`refs/heads/${branch}`]).toBe(head);
      expect(JSON.parse(await context.filesystem.readFile('.git/sync-pending', 'utf8'))).toMatchObject({
        entries: [expect.objectContaining({ ref: 'refs/heads/main' })],
      });
    } finally {
      vi.useRealTimers();
      apply.resolve();
      actor.stop();
    }
  },
);

/* D18: the Sync region's figure comes from the host, for Tau Cloud only. */
describe('reading remote storage', () => {
  it('should ask the host for Tau Cloud usage and never for a Git remote', async () => {
    const asked: string[] = [];
    const { actors } = await fixture({}, undefined, {
      remoteStorage: async (remote) => {
        asked.push(remote);
        return { used: 340, quota: 1024 };
      },
    });

    expect(await run(actors.remote.readStorage, { remote: 'tau', kind: 'tau' })).toStrictEqual({
      used: 340,
      quota: 1024,
    });
    expect(await run(actors.remote.readStorage, { remote: 'origin', kind: 'git' })).toBeUndefined();
    expect(asked).toStrictEqual(['tau']);
  });
});

describe('the capture memo', () => {
  it('reads a same-size rewrite after the clock steps back, instead of trusting the high-water mark (RV-W4W5a #5)', async () => {
    const realNow = Date.now();
    /* The wall clock ran a minute ahead for the first capture, then was corrected. */
    /* A wall clock that steps back, which a `StepClock` cannot: only `now()` is read here. */
    const steps = new StepClock();
    let reading = realNow + 60_000;
    const clock = {
      setTimeout: steps.setTimeout.bind(steps),
      clearTimeout: steps.clearTimeout.bind(steps),
      now: () => reading,
    };
    const { port, actors, root } = await fixture(
      { 'part.ts': 'zzzz\n' },
      (real) =>
        /* The memo engages only where the tree can be stat'ed in one call, as
         * the workspace views can and the bare provider cannot. */
        Object.assign(Object.create(real) as RevisionFileSystem, {
          statTree: async (): Promise<FileStatEntry[]> => {
            const stat = await real.stat('part.ts');
            return [{ ...stat, path: 'part.ts', name: 'part.ts' }];
          },
        }),
      { clock },
    );
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await run(actors.checkout.captureTree, { checkoutId: exampleCheckoutId('live') });

    reading = realNow;
    /* Written moments ago by the corrected clock: too recent to trust. */
    const writtenAt = new Date(realNow - 500);
    await writeFile(join(root, 'part.ts'), 'aaaa\n');
    await utimes(join(root, 'part.ts'), writtenAt, writtenAt);
    const before = await run<{ treeId: string }>(actors.checkout.captureTree, {
      checkoutId: exampleCheckoutId('live'),
    });
    /* Same size, same timestamp: only the racy-time guard can tell. */
    await writeFile(join(root, 'part.ts'), 'bbbb\n');
    await utimes(join(root, 'part.ts'), writtenAt, writtenAt);
    const after = await run<{ treeId: string }>(actors.checkout.captureTree, { checkoutId: exampleCheckoutId('live') });

    expect(after.treeId).not.toBe(before.treeId);
  }, 30_000);
});

describe('the tree a cut hashes', () => {
  it('computes the object id the engine itself records', async () => {
    const { port, actors } = await fixture({
      'main.ts': 'export const size = 1;\n',
      'src/nested/deep.txt': 'nested\n',
      'src/a.txt': 'a\n',
    });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });

    const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: cut.cutId,
      treeId: cut.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });

    /* `writeRevision` refuses a mismatch, so reaching here is already the
     * claim; the assertion states it where a reader can see it. */
    const record = await port.readRevision(revisionId(written.revisionId));
    expect(record?.treeId).toBe(cut.treeId);
    expect(cut.treeId).toMatch(/^[\da-f]{40}$/u);
  }, 30_000);

  it('leaves out every path the registry does not version', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await filesystem.writeFile('node_modules/left/index.js', 'module.exports = 1;\n');
    await filesystem.writeFile(
      `.tau/runs/${exampleRunId('run-1')}.json`,
      JSON.stringify({
        runId: exampleRunId('run-1'),
        turnId: exampleTurnId('turn-1'),
        chatId: exampleChatId('chat-1'),
        checkoutId: exampleCheckoutId('other'),
        attempt: 1,
        startedAt: 1,
      }),
    );
    await filesystem.writeFile('.tau/cache/blob', 'cached\n');
    await filesystem.writeFile('thumbnail.webp', 'not really an image\n');
    /* EQ1: a vendored repository is the control plane at any depth. Git itself
     * never tracks a nested `.git`; capturing one as ordinary files put its
     * `config` — credentials included — into every revision. */
    await filesystem.writeFile('vendor/lib/.git/config', '[remote "origin"]\n');
    /* G0-3: `classify` answered with the first matching row, so a store under an
     * authored `.tau` control was that row's — authored and *versioned*. The
     * parameter file beside it still arrives, so an empty subtree cannot pass this. */
    await filesystem.writeFile('.tau/parameters/main.ts.json', '{}\n');
    await filesystem.writeFile('.tau/parameters/.git/config', '[remote "origin"]\n');
    /* The project's agent files are its own, at the paths every agent reads; a
     * skill cloned into place brings a `.git` that stays out like any other. */
    await filesystem.writeFile('AGENTS.md', 'Dimensions in millimetres.\n');
    await filesystem.writeFile('.agents/skills/cad/SKILL.md', '---\nname: cad\ndescription: CAD help.\n---\n');
    await filesystem.writeFile('.agents/skills/cad/.git/config', '[remote "origin"]\n');
    /* Their retired `.tau` paths have no row: what a project still keeps there
     * is a reserved `.tau` member, left out of every cut. */
    await filesystem.writeFile('.tau/AGENTS.md', 'Old instructions.\n');
    await filesystem.writeFile('.tau/skills/cad/SKILL.md', '---\nname: cad\n---\n');
    /* G0b-9: a case alias of a reserved path wedged this cut. `classify` called it
     * authored and versioned, so the capture carried it — and `portable-tree`
     * refused the whole tree at commit, with no way out but deleting the file by
     * hand. Folded, it is the records row it resolves to on the disk that holds
     * it, and the cut simply leaves it out. */
    await filesystem.writeFile('Exports/x.step', 'solid alias\n');

    const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: cut.cutId,
      treeId: cut.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });
    const tree = await port.readTree(revisionId(written.revisionId));

    expect(
      tree
        ?.entries()
        .map(({ path }) => path)
        .toSorted(),
    ).toEqual([
      '.agents/skills/cad/SKILL.md',
      '.gitattributes',
      '.gitignore',
      '.tau/parameters/main.ts.json',
      'AGENTS.md',
      'main.ts',
    ]);
  }, 30_000);

  it('refuses a capture whose paths differ only by case', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    /* Only a case-sensitive disk can even produce this; on a case-insensitive
     * one the second write replaces the first and there is nothing to refuse. */
    await filesystem.writeFile('Main.ts', 'export const size = 2;\n');
    const entries = await filesystem.readdir('');

    if (!entries.includes('Main.ts') || !entries.includes('main.ts')) {
      /* A case-insensitive filesystem: the hazard cannot occur here. */
      return;
    }
    await expect(run(actors.checkout.cut, { checkoutId: exampleCheckoutId('live'), trigger: 'save' })).rejects.toThrow(
      /cannot be checked out together on every computer.*Main\.ts/u,
    );
  }, 30_000);

  it('refuses a capture holding one name in two Unicode spellings (L2-F7)', async () => {
    const composed = 'caf\u00E9.ts';
    const decomposed = 'cafe\u0301.ts';
    const { port, actors, filesystem } = await fixture({ [composed]: 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await filesystem.writeFile(decomposed, 'export const size = 2;\n');
    const entries = await filesystem.readdir('');

    if (!entries.includes(composed) || !entries.includes(decomposed)) {
      /* A normalizing filesystem (APFS, HFS+): both spellings name one file, so there is nothing to refuse. */
      return;
    }
    await expect(run(actors.checkout.cut, { checkoutId: exampleCheckoutId('live'), trigger: 'save' })).rejects.toThrow(
      /cannot be checked out together on every computer/u,
    );
  }, 30_000);
});

describe('a turn lease', () => {
  it('writes, reports every lease on its checkout, and retires idempotently', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });

    const first = await run<{ leaseIds: readonly string[] }>(actors.turn.writeLease, {
      key: {
        runId: exampleRunId('run-1'),
        turnId: exampleTurnId('turn-1'),
        chatId: exampleChatId('chat-1'),
        attempt: 1,
      },
      checkoutId: exampleCheckoutId('live'),
      headRevisionId: undefined,
    });
    expect(first.leaseIds).toEqual([exampleRunId('run-1')]);

    /* Leases are plural: a second chat on the same checkout sees both, which is
     * the provenance set a settlement carries (AC9). */
    const secondKey = {
      runId: exampleRunId('run-2'),
      turnId: exampleTurnId('turn-2'),
      chatId: exampleChatId('chat-2'),
      attempt: 1,
    };
    const second = await run<{
      leaseIds: readonly string[];
      held: readonly unknown[];
    }>(actors.turn.writeLease, {
      key: secondKey,
      checkoutId: exampleCheckoutId('live'),
      headRevisionId: undefined,
    });
    /* This turn's own run first: the head of the set is the attribution a mint
     * records, and a directory read has no order of its own. */
    expect(second.leaseIds).toEqual([exampleRunId('run-2'), exampleRunId('run-1')]);
    /* The other attempt holding the checkout, announced as `leaseHeld` (RM-R16). */
    expect(second.held).toEqual([
      { runId: exampleRunId('run-1'), turnId: exampleTurnId('turn-1'), chatId: exampleChatId('chat-1'), attempt: 1 },
    ]);
    expect(JSON.parse(await filesystem.readFile(`.tau/runs/${exampleRunId('run-2')}.json`, 'utf8'))).toMatchObject({
      runId: exampleRunId('run-2'),
      turnId: exampleTurnId('turn-2'),
      chatId: exampleChatId('chat-2'),
      checkoutId: exampleCheckoutId('live'),
      attempt: 1,
    });

    /* Another attempt of the same run leaves the record alone (TS-R5); attempt 0 is a record written before W5. */
    await run(actors.turn.retireLease, {
      key: { ...secondKey, attempt: 2 },
      checkoutId: exampleCheckoutId('live'),
      outcome: 'finalized',
    });
    expect(await filesystem.exists(`.tau/runs/${exampleRunId('run-2')}.json`)).toBe(true);
    await run(actors.turn.retireLease, { key: secondKey, checkoutId: exampleCheckoutId('live'), outcome: 'finalized' });
    /* Retiring one that is already gone resolves: a rejection here would reach
     * the host as a user-visible failure for a non-event (R17). */
    await run(actors.turn.retireLease, { key: secondKey, checkoutId: exampleCheckoutId('live'), outcome: 'finalized' });
    expect(await filesystem.exists(`.tau/runs/${exampleRunId('run-2')}.json`)).toBe(false);
    expect(await filesystem.exists(`.tau/runs/${exampleRunId('run-1')}.json`)).toBe(true);
  }, 30_000);

  /* A stray `acknowledge` reaches the registry with its key: another attempt's or holder's record stays (TS-R5). */
  it('should retire a registry lease only when its record names the retiring attempt', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const key = {
      runId: exampleRunId('run-1'),
      turnId: exampleTurnId('turn-1'),
      chatId: exampleChatId('chat-1'),
      attempt: 1,
    };
    await run(actors.turn.writeLease, { key, checkoutId: exampleCheckoutId('live'), headRevisionId: undefined });

    await run(actors.checkouts.retireLease, {
      projectId: exampleProjectId('project-1'),
      runId: exampleRunId('run-1'),
      key: { ...key, attempt: 0 },
    });
    await run(actors.checkouts.retireLease, {
      projectId: exampleProjectId('project-1'),
      runId: exampleRunId('run-1'),
      key: { ...key, chatId: exampleChatId('chat-2') },
    });
    expect(await filesystem.exists(`.tau/runs/${exampleRunId('run-1')}.json`)).toBe(true);

    await run(actors.checkouts.retireLease, {
      projectId: exampleProjectId('project-1'),
      runId: exampleRunId('run-1'),
      key,
    });
    expect(await filesystem.exists(`.tau/runs/${exampleRunId('run-1')}.json`)).toBe(false);
  }, 30_000);
});

describe('execution custody in turn records', () => {
  const heldExecution = shellExecutionIdSchema.parse('00000000-0000-4000-8000-000000000001');
  const otherExecution = shellExecutionIdSchema.parse('00000000-0000-4000-8000-000000000002');
  const key = {
    runId: exampleRunId('run-1'),
    turnId: exampleTurnId('turn-1'),
    chatId: exampleChatId('chat-1'),
    attempt: 1,
  };
  const recordPath = `.tau/runs/${exampleRunId('run-1')}.json`;

  it('should preserve held records through every effect-level retirement and replacement path', async () => {
    const { actors, filesystem } = await fixture();
    await run(actors.turn.writeLease, { key, checkoutId: exampleCheckoutId('live') });
    expect(await actors.turns.executions.hold({ key, executionId: heldExecution })).toEqual({ status: 'applied' });
    const held = await filesystem.readFile(recordPath, 'utf8');
    await expect(
      run(actors.turn.retireLease, { key, checkoutId: exampleCheckoutId('live'), outcome: 'finalized' }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
    await expect(
      run(actors.turn.retireLease, { key, checkoutId: exampleCheckoutId('live'), outcome: 'finalized' }),
    ).rejects.toThrow('Running work');
    await expect(
      run(actors.checkouts.retireLease, { projectId: exampleProjectId('project-1'), runId: key.runId }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
    await expect(
      run(actors.checkouts.retireLease, { projectId: exampleProjectId('project-1'), runId: key.runId, key }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
    await expect(
      run(actors.turn.writeLease, { key: { ...key, attempt: 2 }, checkoutId: exampleCheckoutId('live') }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
    expect(await filesystem.readFile(recordPath, 'utf8')).toBe(held);
    expect(await actors.turns.executions.release({ key, executionId: heldExecution })).toEqual({ status: 'applied' });
    await run(actors.turn.writeLease, { key: { ...key, attempt: 2 }, checkoutId: exampleCheckoutId('live') });
    expect(await actors.turns.executions.release({ key, executionId: heldExecution })).toMatchObject({
      status: 'refused',
      code: 'TURN_UNKNOWN',
    });
    expect(JSON.parse(await filesystem.readFile(recordPath, 'utf8'))).toMatchObject({ attempt: 2 });
  });

  it('should keep reading an execution an earlier lease held under a name that is not a UUID, and release it by it', async () => {
    const { actors, filesystem } = await fixture();
    await run(actors.turn.writeLease, { key, checkoutId: exampleCheckoutId('live') });
    const stored = JSON.parse(await filesystem.readFile(recordPath, 'utf8')) as Record<string, unknown>;
    await filesystem.writeFile(recordPath, JSON.stringify({ ...stored, executionIds: ['execution', heldExecution] }));

    const [lease] = await actors.turns.leases();
    expect(lease?.executionIds).toEqual(['execution', heldExecution]);
    await expect(
      run(actors.turn.retireLease, { key, checkoutId: exampleCheckoutId('live'), outcome: 'finalized' }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
    const [legacy, current] = lease?.executionIds ?? [];
    expect(await actors.turns.executions.release({ key, executionId: legacy! })).toEqual({ status: 'applied' });
    expect(await actors.turns.executions.release({ key, executionId: current! })).toEqual({ status: 'applied' });
    expect(JSON.parse(await filesystem.readFile(recordPath, 'utf8'))).toMatchObject({ executionIds: [] });
  });

  /* A caller past the type could hand over text the lease reader refuses; the writer refuses it, so reads agree. */
  it.each([
    ['an empty name', ''],
    ['a name over 8192 characters', 'e'.repeat(8193)],
  ])('should refuse to hold %s and leave the record readable', async (_case, executionId) => {
    const { actors, filesystem } = await fixture();
    await run(actors.turn.writeLease, { key, checkoutId: exampleCheckoutId('live') });
    const before = await filesystem.readFile(recordPath, 'utf8');
    const unread = { key, executionId } as unknown as Parameters<RevisionActors['turns']['executions']['hold']>[0];

    expect(await actors.turns.executions.hold(unread)).toMatchObject({ status: 'refused', code: 'TURN_UNKNOWN' });
    expect(await actors.turns.executions.release(unread)).toMatchObject({ status: 'refused', code: 'TURN_UNKNOWN' });
    expect(await filesystem.readFile(recordPath, 'utf8')).toBe(before);
    const [lease] = await actors.turns.leases();
    expect(lease?.executionIds ?? []).toEqual([]);
  });

  it.each([42, ['execution', 'execution'], [''], [1], null])(
    'should block malformed executionIds %j without dropping or replacing its record',
    async (executionIds) => {
      const { actors, filesystem } = await fixture();
      await run(actors.turn.writeLease, { key, checkoutId: exampleCheckoutId('live') });
      const malformed = JSON.stringify({ ...key, checkoutId: exampleCheckoutId('live'), startedAt: 1, executionIds });
      await filesystem.writeFile(recordPath, malformed);
      await expect(actors.turns.leases()).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' });
      await expect(actors.turns.retire(key)).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' });
      expect(await actors.turns.executions.hold({ key, executionId: otherExecution })).toMatchObject({
        status: 'refused',
        code: 'REVISIONS_UNAVAILABLE',
      });
      expect(await filesystem.readFile(recordPath, 'utf8')).toBe(malformed);
    },
  );

  it.each([
    ['headRevisionId', '-option'],
    ['baseRevisionId', ''],
  ])(
    'should block a lease whose %s %j is not a revision id rather than read its checkout as free',
    async (field, head) => {
      const { actors, filesystem } = await fixture();
      await run(actors.turn.writeLease, { key, checkoutId: exampleCheckoutId('live') });
      const corrupt = JSON.stringify({ ...key, checkoutId: exampleCheckoutId('live'), startedAt: 1, [field]: head });
      await filesystem.writeFile(recordPath, corrupt);
      await expect(actors.turns.leases()).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' });
      await expect(actors.turns.retire(key)).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' });
      expect(await filesystem.readFile(recordPath, 'utf8')).toBe(corrupt);
    },
  );

  it.each([
    ['chatId', '../chat-1'],
    ['chatId', String.raw`chat\1`],
    ['chatId', '..'],
    ['chatId', ''],
    ['chatId', 7],
    ['turnId', ''],
  ])('should block a lease whose %s %j is malformed rather than read its checkout as free', async (field, value) => {
    const { actors, filesystem } = await fixture();
    await run(actors.turn.writeLease, { key, checkoutId: exampleCheckoutId('live') });
    const corrupt = JSON.stringify({ ...key, checkoutId: exampleCheckoutId('live'), startedAt: 1, [field]: value });
    await filesystem.writeFile(recordPath, corrupt);
    await expect(actors.turns.leases()).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' });
    await expect(actors.turns.retire(key)).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' });
    expect(await filesystem.readFile(recordPath, 'utf8')).toBe(corrupt);
  });

  /* Before ID2c the agent host took any one path segment as a chat id, so a lease a crashed run left can name its chat
   * that way. The record is read as written: it holds its checkout, and a save elsewhere is not refused over it. */
  it.each(['my chat@1', 'chat+1', 'café'])(
    'should read a lease whose chat %j an earlier build named as holding its checkout',
    async (chatName) => {
      const { port, actors, filesystem } = await fixture({
        'main.ts': 'export const size = 1;\n',
      });
      await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      const legacy = {
        runId: exampleRunId('run-legacy'),
        turnId: exampleTurnId('turn-legacy'),
        chatId: chatName,
        attempt: 0,
      };
      await filesystem.mkdir('.tau/runs', { recursive: true });
      await filesystem.writeFile(
        `.tau/runs/${exampleRunId('run-legacy')}.json`,
        JSON.stringify({
          ...legacy,
          checkoutId: exampleCheckoutId('linked-1'),
          startedAt: 1,
        }),
      );
      const save = async (): Promise<Readonly<Record<string, unknown>>> => {
        const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
          checkoutId: exampleCheckoutId('live'),
          trigger: 'save',
        });
        return run<Readonly<Record<string, unknown>>>(actors.checkout.writeRevision, {
          checkoutId: exampleCheckoutId('live'),
          cutId: cut.cutId,
          treeId: cut.treeId,
          parents: [],
          trigger: 'save',
          leaseIds: [],
        });
      };

      expect(await actors.turns.leases()).toEqual([
        { ...legacy, checkoutId: exampleCheckoutId('linked-1'), startedAt: 1 },
      ]);
      expect(await save()).toMatchObject({ status: 'written' });

      await filesystem.writeFile(
        `.tau/runs/${exampleRunId('run-legacy')}.json`,
        JSON.stringify({
          ...legacy,
          checkoutId: exampleCheckoutId('live'),
          startedAt: 1,
        }),
      );
      await filesystem.writeFile('main.ts', 'export const size = 2;\n');
      expect(await save()).toEqual({ status: 'held', heldBy: legacy });
    },
    30_000,
  );

  /* Before R6 the agent host admitted runs under the `req_` prefix, and its wire took any 1 to 94 printable ASCII
   * characters as a run id, so a lease a crashed run left names its run that way. The record is read as written: it is
   * listed, holds its checkout, and is claimed, settled and released like any other (branded ids ID3). */
  it.each(['req_dEqkkdxpPXcHoK4NPXuTK', 'run:1/2'])(
    'should list, hold and release a lease whose run %j an earlier build named',
    async (runName) => {
      const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
      await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      const runId = exampleLegacyRunId(runName);
      const legacy = { runId, turnId: exampleTurnId('turn-legacy'), chatId: exampleChatId('chat-legacy'), attempt: 1 };
      const legacyPath = `.tau/runs/${encodeURIComponent(runName)}.json`;
      await filesystem.mkdir('.tau/runs', { recursive: true });
      await filesystem.writeFile(
        legacyPath,
        JSON.stringify({ ...legacy, checkoutId: exampleCheckoutId('live'), startedAt: 1 }),
      );

      expect(await actors.turns.leases()).toEqual([{ ...legacy, checkoutId: exampleCheckoutId('live'), startedAt: 1 }]);
      const listed = await run<{ checkouts: ReadonlyArray<{ id: string; leaseRunIds: readonly string[] }> }>(
        actors.checkouts.listCheckouts,
        { projectId: exampleProjectId('project-1') },
      );
      expect(listed.checkouts.find((checkout) => checkout.id === 'live')?.leaseRunIds).toEqual([runId]);

      /* It holds its checkout: a save there is answered as held by its attempt. */
      await filesystem.writeFile('main.ts', 'export const size = 2;\n');
      const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
      });
      expect(
        await run(actors.checkout.writeRevision, {
          checkoutId: exampleCheckoutId('live'),
          cutId: cut.cutId,
          treeId: cut.treeId,
          parents: [],
          trigger: 'save',
          leaseIds: [],
        }),
      ).toEqual({ status: 'held', heldBy: legacy });

      /* This root may adopt it, and its settlement retires it as it would any other run's. */
      expect(await actors.turns.claim(runId)).toBe('free');
      expect(await actors.turns.retire(legacy)).toBe('retired');
      expect(await filesystem.exists(legacyPath)).toBe(false);
      expect(await actors.turns.leases()).toEqual([]);
    },
    30_000,
  );

  it('should release a lease an earlier build left under a legacy run by its run alone', async () => {
    const { actors, filesystem } = await fixture();
    const runId = exampleLegacyRunId('req_dEqkkdxpPXcHoK4NPXuTK');
    await filesystem.mkdir('.tau/runs', { recursive: true });
    await filesystem.writeFile(
      `.tau/runs/${runId}.json`,
      JSON.stringify({ ...key, runId, checkoutId: exampleCheckoutId('live'), startedAt: 1 }),
    );

    await run(actors.checkouts.retireLease, { projectId: exampleProjectId('project-1'), runId });

    expect(await filesystem.exists(`.tau/runs/${runId}.json`)).toBe(false);
  });

  /* A run that no build wrote (a space, a character outside ASCII, longer than 94) is a corrupt record: the listing
   * refuses rather than reading the checkout as free (I7). */
  it.each(['run 1', 'run\u00E9', 'r'.repeat(95)])(
    'should refuse a lease whose run %j is no run name',
    async (runName) => {
      const { actors, filesystem } = await fixture();
      const corruptPath = `.tau/runs/${encodeURIComponent(runName)}.json`;
      await filesystem.mkdir('.tau/runs', { recursive: true });
      await filesystem.writeFile(
        corruptPath,
        JSON.stringify({ ...key, runId: runName, checkoutId: exampleCheckoutId('live'), startedAt: 1 }),
      );

      await expect(actors.turns.leases()).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' });
      expect(await filesystem.exists(corruptPath)).toBe(true);
    },
  );

  it('should block corrupt JSON and retain valid legacy attempt and head normalization', async () => {
    const { actors, filesystem } = await fixture();
    await run(actors.turn.writeLease, { key, checkoutId: exampleCheckoutId('live') });
    await filesystem.writeFile(recordPath, '{');
    await expect(actors.turns.retire(key)).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' });
    expect(await filesystem.readFile(recordPath, 'utf8')).toBe('{');
    await filesystem.writeFile(
      recordPath,
      JSON.stringify({
        runId: key.runId,
        turnId: key.turnId,
        chatId: key.chatId,
        checkoutId: exampleCheckoutId('live'),
        startedAt: 1,
        baseRevisionId: 'legacy-head',
        authorityEpoch: 3,
      }),
    );
    expect(await actors.turns.leases()).toEqual([
      {
        runId: key.runId,
        turnId: key.turnId,
        chatId: key.chatId,
        checkoutId: exampleCheckoutId('live'),
        startedAt: 1,
        attempt: 0,
        headRevisionId: 'legacy-head',
      },
    ]);
    const newExecution = shellExecutionIdSchema.parse('00000000-0000-4000-8000-000000000003');
    expect(await actors.turns.executions.hold({ key, executionId: newExecution })).toMatchObject({
      status: 'refused',
      code: 'TURN_UNKNOWN',
    });
    await run(actors.turn.retireLease, { key, checkoutId: exampleCheckoutId('live'), outcome: 'finalized' });
    expect(await filesystem.exists(recordPath)).toBe(false);
  });
});

describe('settling a turn', () => {
  it('applies the captured tree to the checkout and records it', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const base = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const baseRevision = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: base.cutId,
      treeId: base.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });

    await filesystem.writeFile('main.ts', 'export const size = 2;\n');
    const captured = await run<{ captureId: string }>(actors.turn.capture, {
      checkoutId: exampleCheckoutId('live'),
      turnId: exampleTurnId('turn-1'),
    });
    const merged = await run<{ status: string }>(actors.turn.merge, {
      checkoutId: exampleCheckoutId('live'),
      captureId: captured.captureId,
      baseRevisionId: baseRevision.revisionId,
    });

    expect(merged.status).toBe('recorded');
    expect(await filesystem.readFile('main.ts', 'utf8')).toBe('export const size = 2;\n');
  }, 30_000);

  it('reports an overlapping edit as a conflict, and mints no revision', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const base = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const baseRevision = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: base.cutId,
      treeId: base.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });

    /* The ordinary conflict, not the structural one: the turn and the live tree
     * edited the same line of the same file from the same base. */
    await filesystem.writeFile('main.ts', 'export const size = 2; // the turn\n');
    const captured = await run<{ captureId: string }>(actors.turn.capture, {
      checkoutId: exampleCheckoutId('live'),
      turnId: exampleTurnId('turn-1'),
    });
    await filesystem.writeFile('main.ts', 'export const size = 3; // the workspace\n');
    const merged = await run<{ status: string }>(actors.turn.merge, {
      checkoutId: exampleCheckoutId('live'),
      captureId: captured.captureId,
      baseRevisionId: baseRevision.revisionId,
    });

    expect(merged.status).toBe('conflicted');
    /* Nothing was written over the live tree: the turn conflicts and the
     * workspace keeps exactly what it had. (That a conflicted turn then asks for
     * no cut at all is `turn.machine`'s `retiring → conflicted` path.) */
    expect(await filesystem.readFile('main.ts', 'utf8')).toBe('export const size = 3; // the workspace\n');
  }, 30_000);

  it('refuses to publish when an applied write or deletion silently did not land', async () => {
    const swallowed = new Set(['notes.md']);
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' }, (real) =>
      Object.assign(Object.create(real) as RevisionFileSystem, primitiveBatch, {
        /* A new file is written at its final path in the apply's batch, which
         * drives this surface's own primitives: the write is accepted and kept nowhere. */
        writeFile: async (path: string, data: Parameters<RevisionFileSystem['writeFile']>[1]) =>
          swallowed.has(path) ? undefined : real.writeFile(path, data),
        setFileMode: async (path: string, mode: FileMode) =>
          swallowed.has(path) ? undefined : real.setFileMode?.(path, mode),
      }),
    );
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const base = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const baseRevision = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: base.cutId,
      treeId: base.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });

    /* The turn adds a file; the live tree does not have it, so settling has to
     * write it — and this checkout accepts the call and keeps nothing. */
    await filesystem.writeFile('notes.md', 'the turn wrote this\n');
    const captured = await run<{ captureId: string }>(actors.turn.capture, {
      checkoutId: exampleCheckoutId('live'),
      turnId: exampleTurnId('turn-1'),
    });
    await filesystem.unlink('notes.md');

    await expect(
      run(actors.turn.merge, {
        checkoutId: exampleCheckoutId('live'),
        captureId: captured.captureId,
        baseRevisionId: baseRevision.revisionId,
      }),
    ).rejects.toThrow(/did not keep the paths this change wrote: notes\.md/u);
  }, 30_000);

  /* EQ6, D11: the apply reads back what it wrote and compares the bytes, so a
   * write that landed at the right size with the wrong bytes is caught — no
   * receipt or size and mtime compare could see it. */
  it('refuses to publish when an applied write landed same-size but corrupt', async () => {
    const corrupted = new Set(['notes.md']);
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' }, (real) =>
      Object.assign(Object.create(real) as RevisionFileSystem, primitiveBatch, {
        writeFile: async (path: string, data: Parameters<RevisionFileSystem['writeFile']>[1]) => {
          if (!corrupted.has(path) || typeof data === 'string') {
            return real.writeFile(path, data);
          }
          const flipped = Uint8Array.from(data);
          flipped[0] = ((flipped[0] ?? 0) + 1) % 256;
          return real.writeFile(path, flipped);
        },
      }),
    );
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const base = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const baseRevision = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: base.cutId,
      treeId: base.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });

    await filesystem.writeFile('notes.md', 'the turn wrote this\n');
    const captured = await run<{ captureId: string }>(actors.turn.capture, {
      checkoutId: exampleCheckoutId('live'),
      turnId: exampleTurnId('turn-1'),
    });
    await filesystem.unlink('notes.md');

    await expect(
      run(actors.turn.merge, {
        checkoutId: exampleCheckoutId('live'),
        captureId: captured.captureId,
        baseRevisionId: baseRevision.revisionId,
      }),
    ).rejects.toThrow(/did not keep the paths this change wrote: notes\.md/u);
  }, 30_000);

  it('settles when something else writes its own files between the merge and its verification', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' }, (real) =>
      Object.assign(Object.create(real) as RevisionFileSystem, {
        writeFile: async (path: string, content: Parameters<RevisionFileSystem['writeFile']>[1]) => {
          await real.writeFile(path, content);
          /* The preview pipeline writes into the same root, unfenced, while the
           * settlement is applying its tree. A whole-tree comparison would fail
           * on bytes this write never touched. */
          await real.writeFile('preview.txt', `rendered at ${String(Date.now())}\n`);
        },
      }),
    );
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const base = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const baseRevision = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: base.cutId,
      treeId: base.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });

    await filesystem.writeFile('notes.md', 'the turn wrote this\n');
    const captured = await run<{ captureId: string }>(actors.turn.capture, {
      checkoutId: exampleCheckoutId('live'),
      turnId: exampleTurnId('turn-1'),
    });
    await filesystem.unlink('notes.md');
    const merged = await run<{ status: string }>(actors.turn.merge, {
      checkoutId: exampleCheckoutId('live'),
      captureId: captured.captureId,
      baseRevisionId: baseRevision.revisionId,
    });

    expect(merged.status).toBe('recorded');
    expect(await filesystem.readFile('notes.md', 'utf8')).toBe('the turn wrote this\n');
  }, 30_000);

  it('records the run that minted even when the checkout holds several leases', async () => {
    const { port, actors } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'turn',
    });
    const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: cut.cutId,
      treeId: cut.treeId,
      parents: [],
      trigger: 'turn',
      turn: {
        key: {
          runId: exampleRunId('run-2'),
          turnId: exampleTurnId('turn-2'),
          chatId: exampleChatId('chat-2'),
          attempt: 1,
        },
        turnCut: 'result',
      },
      /* `writeLease` puts the minting turn's own run first; a second chat
       * holding the same checkout must not cost the revision its attribution. */
      leaseIds: [exampleRunId('run-2'), exampleRunId('run-1')],
    });

    /* RM-R9: the attempt and the cut are durable on the revision, and the other lease is named apart. */
    const record = await port.readRevision(revisionId(written.revisionId));
    expect(record?.provenance).toMatchObject({
      source: 'agent',
      runId: exampleRunId('run-2'),
      attempt: 1,
      turnCut: 'result',
      turnId: exampleTurnId('turn-2'),
      heldRunIds: [exampleRunId('run-1')],
    });
  }, 30_000);

  /* A5: a turn's base holds the person's own edits, so it is written as theirs, even beside another run's lease. */
  it('writes a turn base cut as the person’s and its result as the run’s', async () => {
    const person = { kind: 'user', id: 'user-ada', name: 'Ada' } as const;
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' }, undefined, {
      identity: {
        via: 'browser',
        resolve: ({ runId }) =>
          runId === undefined ? person : { kind: 'agent', id: 'agent', runId, onBehalfOf: person },
      },
    });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const key = {
      runId: exampleRunId('run-2'),
      turnId: exampleTurnId('turn-2'),
      chatId: exampleChatId('chat-2'),
      attempt: 1,
    };
    const mint = async (turnCut: 'base' | 'result', parents: readonly string[]): Promise<string> => {
      const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
        checkoutId: exampleCheckoutId('live'),
        trigger: 'turn',
      });
      const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
        checkoutId: exampleCheckoutId('live'),
        cutId: cut.cutId,
        treeId: cut.treeId,
        parents,
        trigger: 'turn',
        turn: { key, turnCut },
        leaseIds: [exampleRunId('run-2'), exampleRunId('run-1')],
      });
      return written.revisionId;
    };
    const base = await mint('base', []);
    await filesystem.writeFile('main.ts', 'export const size = 2;\n');
    const result = await mint('result', [base]);

    const baseRecord = await port.readRevision(revisionId(base));
    expect(baseRecord?.provenance).toMatchObject({
      source: 'user',
      actor: person,
      turnCut: 'base',
      turnId: exampleTurnId('turn-2'),
      capture: 'turn',
    });
    /* The result row is unchanged: the run's, for the person. */
    const resultRecord = await port.readRevision(revisionId(result));
    expect(resultRecord?.provenance).toMatchObject({
      source: 'agent',
      actor: { kind: 'agent', runId: exampleRunId('run-2'), onBehalfOf: person },
      turnCut: 'result',
    });
  }, 30_000);

  /* Q9: a result is titled by the request, one shortened line; a base is an autosave; no request reads "Agent change". */
  it('titles a turn result by the request’s first line, shortened, and a base as an autosave', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const key = {
      runId: exampleRunId('run-3'),
      turnId: exampleTurnId('turn-3'),
      chatId: exampleChatId('chat-3'),
      attempt: 1,
    };
    let size = 1;
    const mint = async (turn: Readonly<{ turnCut: 'base' | 'result'; request?: string }>): Promise<string> => {
      size += 1;
      await filesystem.writeFile('main.ts', `export const size = ${String(size)};\n`);
      const head = await port.readRef('main');
      const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
        checkoutId: exampleCheckoutId('live'),
        trigger: 'turn',
      });
      const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
        checkoutId: exampleCheckoutId('live'),
        cutId: cut.cutId,
        treeId: cut.treeId,
        parents: head === undefined ? [] : [head],
        trigger: 'turn',
        turn: { key, ...turn },
        leaseIds: [exampleRunId('run-3')],
      });
      const record = await port.readRevision(revisionId(written.revisionId));
      return record?.summary.generated ?? '';
    };
    const long = 'Add four M3 mounting bosses to the enclosure floor and check the clearance against the board outline';

    await expect(mint({ turnCut: 'base', request: 'Make the lid walls 2.4 mm' })).resolves.toBe('Autosave');
    await expect(
      mint({ turnCut: 'result', request: '\n  Make the lid   walls 2.4 mm\nand keep the fillets' }),
    ).resolves.toBe('Make the lid walls 2.4 mm');
    await expect(mint({ turnCut: 'result', request: long })).resolves.toBe(
      'Add four M3 mounting bosses to the enclosure floor and check the…',
    );
    await expect(mint({ turnCut: 'result' })).resolves.toBe('Agent change');
    await expect(mint({ turnCut: 'result', request: '   ' })).resolves.toBe('Agent change');
  }, 30_000);

  it('should answer nothingToSave naming the lease when a save finds a lease another tab wrote', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    /* Another tab's record, written after this save captured: its agent bytes may be in the tree. */
    await filesystem.writeFile(
      `.tau/runs/${exampleRunId('run-tab')}.json`,
      JSON.stringify({
        runId: exampleRunId('run-tab'),
        turnId: exampleTurnId('turn-tab'),
        chatId: exampleChatId('chat-tab'),
        checkoutId: exampleCheckoutId('live'),
        attempt: 0,
        startedAt: 1,
      }),
    );

    const written = await run<Readonly<Record<string, unknown>>>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: cut.cutId,
      treeId: cut.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });

    expect(written).toEqual({
      status: 'held',
      heldBy: {
        runId: exampleRunId('run-tab'),
        turnId: exampleTurnId('turn-tab'),
        chatId: exampleChatId('chat-tab'),
        attempt: 0,
      },
    });
  }, 30_000);

  it('reports a structural conflict as a conflicted turn rather than throwing', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    /* The turn adds `notes` as a file while the live tree adds `notes/today.txt`
     * under the same name. Neither tree is invalid; their *merge* is, and
     * `mergeRevisionTrees` throws a `TypeError` building it today (W10 makes it
     * a conflict value). A turn may not die of that. */
    const base = await port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([]),
      provenance: { source: 'user', ...recordedBy('tau-host'), createdAt: Date.now() },
      summary: { generated: 'base' },
    });
    await filesystem.unlink('main.ts');
    await filesystem.writeFile('notes', 'the turn wrote a file\n');
    const captured = await run<{ captureId: string }>(actors.turn.capture, {
      checkoutId: exampleCheckoutId('live'),
      turnId: exampleTurnId('turn-1'),
    });
    await filesystem.unlink('notes');
    await filesystem.writeFile('notes/today.txt', 'the live tree wrote a directory\n');
    const merged = await run<{ status: string }>(actors.turn.merge, {
      checkoutId: exampleCheckoutId('live'),
      captureId: captured.captureId,
      baseRevisionId: base.commitId,
    });

    expect(merged.status).toBe('conflicted');
  }, 30_000);
});

type TreeFact = Readonly<{ type: string; trigger?: string; revisionId?: string; checkoutId?: string }>;

/**
 * The composed project tree over a fixture's port, as a host runs it.
 *
 * A restore is three steps the root routes between its children — the
 * pre-restore cut, the apply, the `restore` cut — so its claims are made
 * through the tree, not by driving one child's actors by hand.
 */
const startTree = async (
  port: RevisionPort,
  filesystem: RevisionFileSystem,
  extra: Partial<RevisionActorsOptions> = {},
) => {
  const { actor, checkLargeObjects } = createProjectRevisionsActor({
    identity: testIdentity,
    port,
    projectId: exampleProjectId('project-1'),
    filesystem: async () => filesystem,
    ...extra,
  });
  const facts: TreeFact[] = [];
  actor.on('*', (event) => {
    facts.push(event as TreeFact);
  });
  actor.start();
  await expect.poll(() => actor.getSnapshot().context.registrySettled, { timeout: 10_000 }).toBe(true);
  const mintedIds = (): readonly string[] =>
    facts.flatMap((fact) => (fact.type === 'revisionMinted' && fact.revisionId !== undefined ? [fact.revisionId] : []));
  /** The `count`th revision a cut with this trigger minted, once it has. */
  const minted = async (trigger: string, count = 1): Promise<string> => {
    const answers = () => facts.filter((fact) => fact.trigger === trigger && fact.type !== 'checkoutStatusChanged');
    await expect.poll(() => answers().length, { timeout: 20_000 }).toBeGreaterThanOrEqual(count);
    const answer = answers()[count - 1];
    if (answer?.type !== 'revisionMinted' || answer.revisionId === undefined) {
      const reason = (answer as { reason?: unknown } | undefined)?.reason;
      throw new Error(
        `The ${trigger} cut answered ${String(answer?.type)}${reason === undefined ? '' : `: ${JSON.stringify(reason)}`}.`,
      );
    }
    return answer.revisionId;
  };
  let saves = 0;
  const save = async (): Promise<string> => {
    saves += 1;
    actor.send({
      type: 'cut',
      requestId: `save-${String(saves)}`,
      trigger: 'save',
      checkoutId: selectRevisionStatus(actor.getSnapshot()).checkoutId,
      leaseIds: [],
    });
    return minted('save', saves);
  };
  return { actor, facts, minted, mintedIds, save, checkLargeObjects };
};

describe('restore, through the machine that owns it', () => {
  it('should materialize original bytes from a pointerised revision tree', async () => {
    const original = 'solid bracket\nendsolid bracket\n';
    const { port, actors, filesystem } = await fixture({ 'models/bracket.step': original });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: cut.cutId,
      treeId: cut.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });
    const { pointer } = lfsPointerFor(new TextEncoder().encode(original));
    expect(await filesystem.readFile(`.git/${lfsObjectPath(pointer.oid)}`, 'utf8')).toBe(original);

    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(written.revisionId) });
    await filesystem.writeFile('models/bracket.step', 'solid changed\nendsolid changed\n');
    const changed = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const second = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: changed.cutId,
      treeId: changed.treeId,
      parents: [written.revisionId],
      trigger: 'save',
      leaseIds: [],
    });
    await port.updateRef({
      name: 'main',
      expectedHead: revisionId(written.revisionId),
      head: revisionId(second.revisionId),
    });
    const plan = await run<{ planId: string }>(actors.restore.computePlan, {
      checkoutId: exampleCheckoutId('live'),
      target: written.revisionId,
    });
    await run(actors.restore.applyPlan, { checkoutId: exampleCheckoutId('live'), planId: plan.planId });

    expect(await filesystem.readFile('models/bracket.step', 'utf8')).toBe(original);
  }, 30_000);

  it('restores by minting a restore revision on main, never a detached head (T3)', async () => {
    const release = vi.fn();
    const onApplyingTree = vi.fn(() => release);
    const { port, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const tree = await startTree(port, filesystem, { onApplyingTree });
    const first = await tree.save();
    /* A second revision that adds a file, so restoring the first is a deletion,
     * which still acts at once: the restore is undoable (I11). */
    await filesystem.writeFile('extra.txt', 'added later\n');
    const second = await tree.save();

    const restoreRef = tree.actor.getSnapshot().children.restore;
    restoreRef?.send({ type: 'restore', revisionId: revisionId(first) });
    /* The first `restore` answer is the pre-restore cut's: a clean tree mints nothing. */
    const restored = await tree.minted('restore', 2);

    /* `main` fast-forwarded to a new revision whose tree is the restored one. */
    await expect(port.readRef('main')).resolves.toBe(restored);
    const record = await port.readRevision(revisionId(restored));
    expect(record?.parents).toEqual([second]);
    const firstRecord = await port.readRevision(revisionId(first));
    expect(record?.treeId).toBe(firstRecord?.treeId);
    expect(record?.provenance).toMatchObject({ source: 'restore', capture: 'restore', restoredFrom: first });
    expect(record?.summary.generated).toBe('Restored V1');
    expect(selectRevisionStatus(tree.actor.getSnapshot())).toMatchObject({
      line: { kind: 'branch', name: 'main' },
      headRevisionId: restored,
    });
    expect(tree.facts.filter((fact) => fact.type === 'checkoutChanged')).toEqual([]);
    expect(await filesystem.exists('extra.txt')).toBe(false);
    /* A restore writes another revision's tree: a new tree for readiness, with the closure it lands first (D10, I7). */
    expect(onApplyingTree).toHaveBeenCalledWith(expect.objectContaining({ id: 'live' }), ['extra.txt'], {
      purpose: 'tree',
      closure: ['tau.json'],
    });
    expect(release).toHaveBeenCalledOnce();
    tree.actor.stop();
  }, 30_000);

  /*
   * C7, I11: a *Switch* asks nobody, so it must lose nothing. The unsaved edit
   * is recorded on the branch being left before the other branch's files are
   * written, and the toast's Undo — a switch back — returns both the files and
   * the branch to where they were.
   */
  it('saves unsaved work on the branch a switch leaves, and switching back returns the files and the branch', async () => {
    const { port, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const tree = await startTree(port, filesystem);
    const first = await tree.save();
    await port.updateRef({ name: 'feature', expectedHead: undefined, head: revisionId(first) });
    const line = () => selectRevisionStatus(tree.actor.getSnapshot()).line;
    /* Unsaved work: the bytes a switch used to ask before replacing. */
    await filesystem.writeFile('main.ts', 'export const size = 2;\n');

    tree.actor.send({ type: 'switch', requestId: revisionRequestIdSchema.parse('switch-1'), branch: 'feature' });
    await expect.poll(line, { timeout: 20_000 }).toEqual({ kind: 'branch', name: 'feature' });
    await expect
      .poll(() => tree.actor.getSnapshot().children.branch?.getSnapshot().value, { timeout: 20_000 })
      .toBe('idle');

    /* `main` moved to a revision that holds the edit, on top of where it was; the files are `feature`'s. */
    const saved = await port.readRef('main');
    expect(saved).not.toBe(first);
    const savedRecord = await port.readRevision(revisionId(String(saved)));
    expect(savedRecord?.parents).toEqual([first]);
    expect(await filesystem.readFile('main.ts', 'utf8')).toBe('export const size = 1;\n');

    tree.actor.send({ type: 'switch', requestId: revisionRequestIdSchema.parse('switch-2'), branch: 'main' });
    await expect.poll(line, { timeout: 20_000 }).toEqual({ kind: 'branch', name: 'main' });
    await expect
      .poll(async () => filesystem.readFile('main.ts', 'utf8'), { timeout: 20_000 })
      .toBe('export const size = 2;\n');
    await expect.poll(() => selectRevisionStatus(tree.actor.getSnapshot()).headRevisionId).toBe(saved);
    /* Going back saved nothing new: `feature` still points where it did. */
    await expect(port.readRef('feature')).resolves.toBe(first);
    tree.actor.stop();
  }, 30_000);

  /*
   * L5: a restore that fails part-way must not leave the reading at treeReady with nothing that can move it. A
   * write that rolled itself back left the checkout whole; one whose rollback failed too is put back by the
   * person's Try again, so the viewer never waits on "Preparing model" with a button that cannot help.
   */
  const failingWrites = async (): Promise<{
    tree: Awaited<ReturnType<typeof startTree>>;
    filesystem: RevisionFileSystem;
    outcomes: Array<{ failed?: boolean } | undefined>;
    first: string;
    fail: (count: number, after?: number) => void;
  }> => {
    let failures = 0;
    let passes = 0;
    const { port, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    const failing = new Proxy(filesystem, {
      get: (target, property, receiver) => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== 'function') {
          return value;
        }
        const bound = (value as (...parameters: unknown[]) => unknown).bind(target);
        if (property === 'applyBatch') {
          return async (...parameters: unknown[]) => {
            if (failures > 0 && passes > 0) {
              passes -= 1;
            } else if (failures > 0) {
              failures -= 1;
              throw new Error('The disk refused the write.');
            }
            return bound(...parameters);
          };
        }
        return bound;
      },
    });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const outcomes: Array<{ failed?: boolean } | undefined> = [];
    const tree = await startTree(port, failing, {
      onApplyingTree: (_place, _paths, bracket) =>
        bracket?.purpose === 'tree'
          ? (outcome) => {
              outcomes.push(outcome);
            }
          : undefined,
    });
    /* A restore to `first` creates one file and replaces another: two changesets, so a failure between them tears. */
    await filesystem.writeFile('extra.txt', 'added\n');
    const first = await tree.save();
    await filesystem.unlink('extra.txt');
    await filesystem.writeFile('main.ts', 'export const size = 2;\n');
    await tree.save();
    return {
      tree,
      filesystem,
      outcomes,
      first,
      fail: (count, after = 0) => {
        failures = count;
        passes = after;
      },
    };
  };

  it('tells a tree write that rolled itself back as whole, not torn', async () => {
    const { tree, filesystem, outcomes, first, fail } = await failingWrites();
    /* The second changeset fails and the rollback lands: the checkout is whole again. */
    fail(1, 1);
    const restoreRef = tree.actor.getSnapshot().children.restore;
    restoreRef?.send({ type: 'restore', revisionId: revisionId(first) });
    await expect.poll(() => outcomes.length, { timeout: 10_000 }).toBeGreaterThan(0);
    await expect.poll(() => restoreRef?.getSnapshot().value, { timeout: 10_000 }).toBe('idle');
    expect(outcomes.some((outcome) => outcome?.failed === true)).toBe(false);
    expect(await filesystem.exists('extra.txt')).toBe(false);
    expect(await filesystem.readFile('main.ts', 'utf8')).toBe('export const size = 2;\n');
    tree.actor.stop();
  }, 30_000);

  it('puts a torn checkout back when the person tries again', async () => {
    const { tree, filesystem, outcomes, first, fail } = await failingWrites();
    /* The second changeset and the rollback both fail: the checkout is torn. */
    fail(2, 1);
    const restoreRef = tree.actor.getSnapshot().children.restore;
    restoreRef?.send({ type: 'restore', revisionId: revisionId(first) });
    await expect.poll(() => outcomes.at(-1)?.failed, { timeout: 10_000 }).toBe(true);
    await expect.poll(() => restoreRef?.getSnapshot().value, { timeout: 10_000 }).toBe('idle');

    await tree.checkLargeObjects(undefined);

    await expect.poll(() => outcomes.at(-1)?.failed, { timeout: 10_000 }).toBe(false);
    expect(await filesystem.exists('extra.txt')).toBe(false);
    expect(await filesystem.readFile('main.ts', 'utf8')).toBe('export const size = 2;\n');
    tree.actor.stop();
  }, 30_000);

  /* D10: a tree write whose fill check fails owes the checkout the fill's word; the next capture gives it. */
  it('checks the fill again at the next capture when a failed tree write leaves its check unanswered', async () => {
    let failWrite = false;
    let failReads = 0;
    const { port, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    const failing = new Proxy(filesystem, {
      get: (target, property, receiver) => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== 'function') {
          return value;
        }
        const bound = (value as (...parameters: unknown[]) => unknown).bind(target);
        if (property === 'applyBatch') {
          return async (...parameters: unknown[]) => {
            if (failWrite) {
              failWrite = false;
              /* The recovery's capture and the fill check that follows both fail. */
              failReads = 2;
              throw new Error('The disk refused the write.');
            }
            return bound(...parameters);
          };
        }
        if (property === 'readdirEntries') {
          return async (...parameters: unknown[]) => {
            if (failReads > 0) {
              failReads -= 1;
              throw new Error('The disk could not be listed.');
            }
            return bound(...parameters);
          };
        }
        return bound;
      },
    });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const reports: LargeObjectsReport[] = [];
    const tree = await startTree(port, failing, { onLargeObjects: (report) => reports.push(report) });
    await filesystem.writeFile('extra.txt', 'added\n');
    const first = await tree.save();
    await filesystem.unlink('extra.txt');
    await tree.save();

    failWrite = true;
    const restoreRef = tree.actor.getSnapshot().children.restore;
    restoreRef?.send({ type: 'restore', revisionId: revisionId(first) });
    await expect.poll(() => failReads === 0 && !failWrite, { timeout: 10_000 }).toBe(true);
    await expect.poll(() => restoreRef?.getSnapshot().value, { timeout: 10_000 }).toBe('idle');
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
    const told = reports.length;

    await filesystem.writeFile('later.ts', 'export const later = true;\n');
    await tree.save();
    await vi.waitFor(() => {
      expect(reports.length).toBeGreaterThan(told);
    });
    expect(reports.at(-1)?.facet).toBeUndefined();
    tree.actor.stop();
  }, 30_000);

  /* D10: the same owed check, for a linked checkout: its next capture gives the fill's word, not only a later pull. */
  it('checks a linked checkout fill again at its next capture when a failed tree write leaves its check unanswered', async () => {
    let failWrite = false;
    let failReads = 0;
    const reports: LargeObjectsReport[] = [];
    const live: { filesystem?: RevisionFileSystem } = {};
    const failing = (filesystem: RevisionFileSystem): RevisionFileSystem =>
      new Proxy(filesystem, {
        get: (target, property, receiver) => {
          const value: unknown = Reflect.get(target, property, receiver);
          if (typeof value !== 'function') {
            return value;
          }
          const bound = (value as (...parameters: unknown[]) => unknown).bind(target);
          if (target === live.filesystem) {
            return bound;
          }
          if (property === 'applyBatch') {
            return async (...parameters: unknown[]) => {
              if (failWrite) {
                failWrite = false;
                /* The recovery's capture and the fill check that follows both fail. */
                failReads = 2;
                throw new Error('The disk refused the write.');
              }
              return bound(...parameters);
            };
          }
          if (property === 'readdirEntries') {
            return async (...parameters: unknown[]) => {
              if (failReads > 0) {
                failReads -= 1;
                throw new Error('The disk could not be listed.');
              }
              return bound(...parameters);
            };
          }
          return bound;
        },
      });
    const { port, filesystem, actors } = await fixture({ 'main.ts': 'export const size = 1;\n' }, failing, {
      onLargeObjects: (report) => reports.push(report),
    });
    live.filesystem = filesystem;
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const first = await port.writeRevision({
      tree: new ImmutableRevisionTree([['main.ts', new TextEncoder().encode('export const size = 1;\n')]]),
      parents: [],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 1 },
      summary: { generated: 'base' },
    });
    const second = await port.writeRevision({
      tree: new ImmutableRevisionTree([
        ['main.ts', new TextEncoder().encode('export const size = 1;\n')],
        ['extra.txt', new TextEncoder().encode('added\n')],
      ]),
      parents: [revisionId(first.commitId)],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 2 },
      summary: { generated: 'extra' },
    });
    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(first.commitId) });
    await port.setHead(revisionBranchName('main'));
    const linked = await port.addCheckout?.({ branch: revisionBranchName('side'), from: revisionId(second.commitId) });
    expect(linked?.kind).toBe('linked');
    const linkedId = linked?.id ?? exampleCheckoutId('none');
    const told = (): number => reports.filter((report) => report.checkoutId === linkedId).length;

    const plan = await run<{ planId: string }>(actors.restore.computePlan, {
      checkoutId: linkedId,
      target: first.commitId,
    });
    failWrite = true;
    await expect(run(actors.restore.applyPlan, { checkoutId: linkedId, planId: plan.planId })).rejects.toThrow(
      'The disk refused the write.',
    );
    await expect.poll(() => failReads === 0 && !failWrite, { timeout: 10_000 }).toBe(true);
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
    const before = told();

    await run(actors.checkout.captureTree, { checkoutId: linkedId });
    await vi.waitFor(() => {
      expect(told()).toBeGreaterThan(before);
    });
    expect(reports.findLast((report) => report.checkoutId === linkedId)?.facet).toBeUndefined();
  }, 30_000);

  /* D10: an owed check samples the checkout's tree writes before it awaits, as `fillSoon` does: a write begun in the gap owns the word. */
  /*
   * Red rows (Brain research/new-project-viewer-stuck-downloading-blueprint.md):
   * a checkout's readiness waits on the fill's word, and these two paths never give it.
   */
  it('tells the fill result for a new linked checkout (E1, L2)', async () => {
    const reports: LargeObjectsReport[] = [];
    const { port, actors } = await fixture({ 'main.ts': 'export const size = 1;\n' }, undefined, {
      onLargeObjects: (report) => reports.push(report),
    });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const first = await port.writeRevision({
      tree: new ImmutableRevisionTree([['main.ts', new TextEncoder().encode('export const size = 1;\n')]]),
      parents: [],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 1 },
      summary: { generated: 'base' },
    });
    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(first.commitId) });
    await port.setHead(revisionBranchName('main'));
    const added = await run<{ checkout: { id: string } }>(actors.checkouts.addCheckout, {
      projectId: exampleProjectId('project-1'),
      branch: 'turn',
      from: first.commitId,
    });
    await vi.waitFor(() => {
      expect(reports).toContainEqual(expect.objectContaining({ checkoutId: added.checkout.id, facet: undefined }));
    });
  }, 30_000);

  it('tells the fill result once a project with no revision gets its first one (E2, L1)', async () => {
    const reports: LargeObjectsReport[] = [];
    const { port, actors } = await fixture({ 'main.ts': 'export const size = 1;\n' }, undefined, {
      onLargeObjects: (report) => reports.push(report),
    });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    /* The first capture, before any revision: the check finds no head. */
    await run(actors.checkout.captureTree, { checkoutId: exampleCheckoutId('live') });
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    const first = await port.writeRevision({
      tree: new ImmutableRevisionTree([['main.ts', new TextEncoder().encode('export const size = 1;\n')]]),
      parents: [],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 1 },
      summary: { generated: 'base' },
    });
    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(first.commitId) });
    await port.setHead(revisionBranchName('main'));
    await run(actors.checkout.captureTree, { checkoutId: exampleCheckoutId('live') });
    await vi.waitFor(() => {
      expect(reports).toContainEqual(
        expect.objectContaining({ checkoutId: exampleCheckoutId('live'), facet: undefined }),
      );
    });
  }, 30_000);

  /*
   * L6: a tree write on a checkout with no head. A pull into an unborn checkout that fails part-way has no
   * `fillFrom` and no head to fill from; its fill still gives its word on the tree it left, never silence.
   */
  it('tells the fill result after a tree write fails on a checkout with no head (L6)', async () => {
    let failWrite = false;
    const reports: LargeObjectsReport[] = [];
    const failing = (filesystem: RevisionFileSystem): RevisionFileSystem =>
      new Proxy(filesystem, {
        get: (target, property, receiver) => {
          const value: unknown = Reflect.get(target, property, receiver);
          if (typeof value !== 'function') {
            return value;
          }
          const bound = (value as (...parameters: unknown[]) => unknown).bind(target);
          if (property === 'applyBatch') {
            return async (...parameters: unknown[]) => {
              if (failWrite) {
                failWrite = false;
                throw new Error('The disk refused the write.');
              }
              return bound(...parameters);
            };
          }
          return bound;
        },
      });
    const { port, actors } = await fixture({}, failing, { onLargeObjects: (report) => reports.push(report) });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await port.setHead(revisionBranchName('main'));
    const remote = await port.writeRevision({
      tree: new ImmutableRevisionTree([['main.ts', new TextEncoder().encode('export const size = 1;\n')]]),
      parents: [],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 1 },
      summary: { generated: 'Remote' },
    });
    await port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: revisionId(remote.commitId) });
    /* The root's start and any capture give their word first: only the failed write's own word is asked for. */
    await run(actors.checkout.captureTree, { checkoutId: exampleCheckoutId('live') });
    await vi.waitFor(() => {
      expect(reports.some((report) => report.checkoutId === exampleCheckoutId('live'))).toBe(true);
    });
    const told = reports.length;

    failWrite = true;
    await expect(run(actors.sync.fastForward, { remote: 'tau', branch: 'main' })).rejects.toThrow(
      'The disk refused the write.',
    );
    expect(await port.readRef('main')).toBeUndefined();
    await vi.waitFor(() => {
      expect(reports.slice(told)).toContainEqual(
        expect.objectContaining({ checkoutId: exampleCheckoutId('live'), facet: undefined }),
      );
    });
  }, 30_000);

  /*
   * L7: a check that throws on a linked checkout is tried again on its own, with backoff. Nothing else need meet
   * the checkout: no capture, pull or edit follows, and its readiness still gets the fill's word.
   */
  it('checks a linked checkout fill again on its own after the check throws (L7)', async () => {
    let failReads = 0;
    const reports: LargeObjectsReport[] = [];
    const live: { filesystem?: RevisionFileSystem } = {};
    const failing = (filesystem: RevisionFileSystem): RevisionFileSystem =>
      new Proxy(filesystem, {
        get: (target, property, receiver) => {
          const value: unknown = Reflect.get(target, property, receiver);
          if (typeof value !== 'function') {
            return value;
          }
          const bound = (value as (...parameters: unknown[]) => unknown).bind(target);
          if (target !== live.filesystem && property === 'readdirEntries') {
            return async (...parameters: unknown[]) => {
              if (failReads > 0) {
                failReads -= 1;
                throw new Error('The disk could not be listed.');
              }
              return bound(...parameters);
            };
          }
          return bound;
        },
      });
    const { port, filesystem, actors } = await fixture({ 'main.ts': 'export const size = 1;\n' }, failing, {
      onLargeObjects: (report) => reports.push(report),
    });
    live.filesystem = filesystem;
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const first = await port.writeRevision({
      tree: new ImmutableRevisionTree([['main.ts', new TextEncoder().encode('export const size = 1;\n')]]),
      parents: [],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 1 },
      summary: { generated: 'base' },
    });
    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(first.commitId) });
    await port.setHead(revisionBranchName('main'));
    /* The new checkout's own check, and the first retry, both throw. */
    failReads = 2;
    const added = await run<{ checkout: { id: string } }>(actors.checkouts.addCheckout, {
      projectId: exampleProjectId('project-1'),
      branch: 'turn',
      from: first.commitId,
    });
    await vi.waitFor(
      () => {
        expect(reports).toContainEqual(expect.objectContaining({ checkoutId: added.checkout.id, facet: undefined }));
      },
      { timeout: 10_000 },
    );
    /* Both failures were spent before the word: the check was tried again, not answered around them. */
    expect(failReads).toBe(0);
  }, 30_000);

  /* A Try again pressed while a tree write runs: the write's own fill gives that tree's word, and no second fill runs. */
  it('starts no second fill when Try again is pressed during a tree write', async () => {
    const gate = { armed: false, entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    const reports: LargeObjectsReport[] = [];
    const live: { filesystem?: RevisionFileSystem } = {};
    const held = (filesystem: RevisionFileSystem): RevisionFileSystem =>
      new Proxy(filesystem, {
        get: (target, property, receiver) => {
          const value: unknown = Reflect.get(target, property, receiver);
          if (typeof value !== 'function') {
            return value;
          }
          const bound = (value as (...parameters: unknown[]) => unknown).bind(target);
          if (target !== live.filesystem && property === 'applyBatch') {
            return async (...parameters: unknown[]) => {
              if (gate.armed) {
                gate.armed = false;
                gate.entered.resolve();
                await gate.release.promise;
              }
              return bound(...parameters);
            };
          }
          return bound;
        },
      });
    const { port, actors, filesystem, actorFilesystem } = await fixture(
      { 'main.ts': 'export const size = 1;\n' },
      held,
      {
        onLargeObjects: (report) => reports.push(report),
      },
    );
    live.filesystem = filesystem;
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const first = await port.writeRevision({
      tree: new ImmutableRevisionTree([['main.ts', new TextEncoder().encode('export const size = 1;\n')]]),
      parents: [],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 1 },
      summary: { generated: 'base' },
    });
    const second = await port.writeRevision({
      tree: new ImmutableRevisionTree([
        ['main.ts', new TextEncoder().encode('export const size = 1;\n')],
        ['extra.txt', new TextEncoder().encode('added\n')],
      ]),
      parents: [revisionId(first.commitId)],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 2 },
      summary: { generated: 'extra' },
    });
    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(first.commitId) });
    await port.setHead(revisionBranchName('main'));
    const linked = await port.addCheckout?.({ branch: revisionBranchName('side'), from: revisionId(second.commitId) });
    expect(linked?.kind).toBe('linked');
    const linkedId = linked?.id ?? exampleCheckoutId('none');
    const linkedFiles = await actorFilesystem(linked ?? expect.fail('The branch has no checkout.'));
    const told = (): LargeObjectsReport[] => reports.filter((report) => report.checkoutId === linkedId);
    await run(actors.checkout.captureTree, { checkoutId: linkedId });
    await vi.waitFor(() => {
      expect(told().length).toBeGreaterThan(0);
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    const before = told().length;

    const plan = await run<{ planId: string }>(actors.restore.computePlan, {
      checkoutId: linkedId,
      target: first.commitId,
    });
    gate.armed = true;
    const restored = run(actors.restore.applyPlan, { checkoutId: linkedId, planId: plan.planId });
    await gate.entered.promise;
    /* The person's Try again, while the write holds the checkout. */
    await actors.checkLargeObjects(linkedId);
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    gate.release.resolve();
    await restored;
    await vi.waitFor(() => {
      expect(told().length).toBeGreaterThan(before);
    });
    /* Settle any second fill, had one started: its reads are real disk reads. */
    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });
    expect(await linkedFiles.exists('extra.txt')).toBe(false);
    expect(told().slice(before)).toEqual([expect.objectContaining({ checkoutId: linkedId, facet: undefined })]);
  }, 30_000);

  /*
   * A linked checkout whose disk the case controls: its listings fail or wait, and its next write fails or waits.
   * The live checkout's disk is left alone.
   */
  const linkedFillCase = async (): Promise<{
    actors: RevisionActors;
    port: RevisionPort;
    control: {
      /** Listings still to fail; each failed listing is one more `failed`. */
      failReads: number;
      failed: number;
      /** Every listing of the linked checkout, failed or not. */
      reads: number;
      /** The next write fails, and arms `failReadsAfterWrite` listings to fail after it. */
      failWrite: boolean;
      failReadsAfterWrite: number;
      readGate?: { entered: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> };
      writeGate?: { entered: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> };
    };
    first: string;
    linkedId: CheckoutId;
    linkedFiles: RevisionFileSystem;
    told: () => LargeObjectsReport[];
  }> => {
    const control: Awaited<ReturnType<typeof linkedFillCase>>['control'] = {
      failReads: 0,
      failed: 0,
      reads: 0,
      failWrite: false,
      failReadsAfterWrite: 0,
    };
    const reports: LargeObjectsReport[] = [];
    const live: { filesystem?: RevisionFileSystem } = {};
    const controlled = (filesystem: RevisionFileSystem): RevisionFileSystem =>
      new Proxy(filesystem, {
        get: (target, property, receiver) => {
          const value: unknown = Reflect.get(target, property, receiver);
          if (typeof value !== 'function') {
            return value;
          }
          const bound = (value as (...parameters: unknown[]) => unknown).bind(target);
          if (target === live.filesystem) {
            return bound;
          }
          if (property === 'applyBatch') {
            return async (...parameters: unknown[]) => {
              const gate = control.writeGate;
              if (gate !== undefined) {
                control.writeGate = undefined;
                gate.entered.resolve();
                await gate.release.promise;
              }
              if (control.failWrite) {
                control.failWrite = false;
                control.failReads = control.failReadsAfterWrite;
                throw new Error('The disk refused the write.');
              }
              return bound(...parameters);
            };
          }
          if (property === 'readdirEntries') {
            return async (...parameters: unknown[]) => {
              control.reads += 1;
              const gate = control.readGate;
              if (gate !== undefined) {
                control.readGate = undefined;
                gate.entered.resolve();
                await gate.release.promise;
              }
              if (control.failReads > 0) {
                control.failReads -= 1;
                control.failed += 1;
                throw new Error('The disk could not be listed.');
              }
              return bound(...parameters);
            };
          }
          return bound;
        },
      });
    const { port, filesystem, actors, actorFilesystem } = await fixture(
      { 'main.ts': 'export const size = 1;\n' },
      controlled,
      { onLargeObjects: (report) => reports.push(report) },
    );
    live.filesystem = filesystem;
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const first = await port.writeRevision({
      tree: new ImmutableRevisionTree([['main.ts', new TextEncoder().encode('export const size = 1;\n')]]),
      parents: [],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 1 },
      summary: { generated: 'base' },
    });
    const second = await port.writeRevision({
      tree: new ImmutableRevisionTree([
        ['main.ts', new TextEncoder().encode('export const size = 1;\n')],
        ['extra.txt', new TextEncoder().encode('added\n')],
      ]),
      parents: [revisionId(first.commitId)],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 2 },
      summary: { generated: 'extra' },
    });
    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(first.commitId) });
    await port.setHead(revisionBranchName('main'));
    const linked = await port.addCheckout?.({ branch: revisionBranchName('side'), from: revisionId(second.commitId) });
    expect(linked?.kind).toBe('linked');
    const linkedId = linked?.id ?? exampleCheckoutId('none');
    const linkedFiles = await actorFilesystem(linked ?? expect.fail('The branch has no checkout.'));
    const told = (): LargeObjectsReport[] => reports.filter((report) => report.checkoutId === linkedId);
    /* The checkout's first word, so each case starts from an answered generation. */
    await run(actors.checkout.captureTree, { checkoutId: linkedId });
    await vi.waitFor(() => {
      expect(told().length).toBeGreaterThan(0);
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    return { actors, port, control, first: first.commitId, linkedId, linkedFiles, told };
  };
  const gate = (): {
    entered: PromiseWithResolvers<void>;
    release: PromiseWithResolvers<void>;
  } => ({
    entered: Promise.withResolvers<void>(),
    release: Promise.withResolvers<void>(),
  });

  /* L7: however many checks throw, one retry waits per checkout; retries never multiply into parallel chains. */
  it('keeps one fill retry waiting per checkout after several checks throw (L7)', async () => {
    const { actors, control, linkedId, told } = await linkedFillCase();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      /* Event-loop turns for 20 real milliseconds, firing what is due: the checks' reads are real disk reads. */
      const settle = async (): Promise<void> => {
        const until = performance.now() + 20;
        while (performance.now() < until) {
          vi.advanceTimersByTime(0);
          // oxlint-disable-next-line no-await-in-loop -- one event-loop turn at a time.
          await new Promise((resolve) => {
            setImmediate(resolve);
          });
        }
      };
      /*
       * A check that throws arms its next step only after it has released what it held, a real disk write, so the
       * clock waits for that: moved on first, the step would be armed late (a retried pass on the Node 24 floor, CI
       * run 45982997323). `before` is the timers waiting before the check started.
       */
      const rearmed = async (before: number): Promise<void> => {
        for (let turn = 0; turn < 200 && control.failReads > 0 && vi.getTimerCount() < before; turn += 1) {
          // oxlint-disable-next-line no-await-in-loop -- until the throwing check has armed its next step.
          await settle();
        }
      };
      const advance = async (milliseconds: number): Promise<void> => {
        for (let elapsed = 0; elapsed < milliseconds; elapsed += 50) {
          const waiting = vi.getTimerCount();
          vi.advanceTimersByTime(50);
          // oxlint-disable-next-line no-await-in-loop -- each step's checks finish before the next is due.
          await settle();
          // oxlint-disable-next-line no-await-in-loop -- and a throwing one has armed its next step.
          await rearmed(waiting);
        }
      };
      const press = async (): Promise<void> => {
        const { failed } = control;
        await actors.checkLargeObjects(linkedId);
        for (let turn = 0; turn < 100 && control.failed === failed; turn += 1) {
          // oxlint-disable-next-line no-await-in-loop -- until the press's own check has thrown.
          await settle();
        }
        expect(control.failed).toBe(failed + 1);
        await rearmed(1);
      };
      control.failReads = Number.POSITIVE_INFINITY;
      /* Three Try agains, 100 ms apart, each check throwing: each arms the first backoff step. */
      await press();
      await advance(100);
      await press();
      await advance(100);
      await press();
      const pressed = control.failed;

      /* Past every press's first step: only the last press's retry runs. */
      await advance(600);
      expect(control.failed).toBe(pressed + 1);
      /* The one chain backs off to its second step, and runs once there. */
      await advance(2000);
      expect(control.failed).toBe(pressed + 2);

      const before = told().length;
      control.failReads = 0;
      /* Its third step, 5 s on. */
      await advance(5500);
      expect(told().slice(before)).toEqual([expect.objectContaining({ checkoutId: linkedId, facet: undefined })]);
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  /* A removed checkout's retry ends with it: no chain of checks of files that are gone. */
  it('checks no fill again for a checkout once it is removed', async () => {
    const { actors, control, linkedId } = await linkedFillCase();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      /* Event-loop turns for 20 real milliseconds, firing what is due: the checks' reads are real disk reads. */
      const settle = async (): Promise<void> => {
        const until = performance.now() + 20;
        while (performance.now() < until) {
          vi.advanceTimersByTime(0);
          // oxlint-disable-next-line no-await-in-loop -- one event-loop turn at a time.
          await new Promise((resolve) => {
            setImmediate(resolve);
          });
        }
      };
      /* The press's check throws: a retry waits, and the generation is unanswered. */
      control.failReads = 1;
      await actors.checkLargeObjects(linkedId);
      for (let turn = 0; turn < 100 && control.failReads > 0; turn += 1) {
        // oxlint-disable-next-line no-await-in-loop -- until the press's own check has thrown.
        await settle();
      }
      expect(control.failReads).toBe(0);
      /* The removal's capture asks for a check; no timer fires until the checkout is gone, so that check runs after. */
      await run(actors.checkouts.removeCheckout, { projectId: exampleProjectId('project-1'), id: linkedId });
      const { reads } = control;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const checks = (): number =>
        warn.mock.calls.filter(([message]) => message === '[revisions] large-object placeholders could not be checked')
          .length;
      /* A minute of backoff: the check the removal asked for may run once, and nothing retries it. */
      for (let elapsed = 0; elapsed < 60_000; elapsed += 250) {
        vi.advanceTimersByTime(250);
        // oxlint-disable-next-line no-await-in-loop -- each step's checks finish before the next is due.
        await settle();
      }
      expect(checks()).toBeLessThanOrEqual(1);
      expect(control.reads - reads).toBeLessThanOrEqual(1);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  }, 60_000);

  /* A Try again during a tree write refused before its bracket: the write gave no word, so the press checks again. */
  it('checks the fill again for a Try again pressed during a tree write refused before its bracket', async () => {
    const { actors, control, first, linkedId, linkedFiles, told } = await linkedFillCase();
    const before = told().length;
    const plan = await run<{ planId: string }>(actors.restore.computePlan, { checkoutId: linkedId, target: first });
    /* Files the head does not hold: the write's `validate` refuses before any bracket opens. */
    await linkedFiles.writeFile('dirty.txt', 'dirty\n');
    const held = gate();
    control.readGate = held;
    const refused = run(actors.restore.applyPlan, { checkoutId: linkedId, planId: plan.planId });
    await held.entered.promise;
    await actors.checkLargeObjects(linkedId);
    held.release.resolve();
    await expect(refused).rejects.toThrow('These files changed while the restore was being prepared.');
    await vi.waitFor(
      () => {
        expect(told().slice(before)).toEqual([expect.objectContaining({ checkoutId: linkedId, facet: undefined })]);
      },
      { timeout: 10_000 },
    );
  }, 30_000);

  /* A Try again during a tree write whose own fill throws: the press waits on that fill, whose retry gives the word. */
  it('tells the fill result after a Try again pressed during a tree write whose own fill throws', async () => {
    const { actors, control, first, linkedId, told } = await linkedFillCase();
    const before = told().length;
    const plan = await run<{ planId: string }>(actors.restore.computePlan, { checkoutId: linkedId, target: first });
    /* The write fails inside its bracket; the recovery's capture and the write's own fill check both throw. */
    control.failWrite = true;
    control.failReadsAfterWrite = 2;
    const held = gate();
    control.writeGate = held;
    const failed = run(actors.restore.applyPlan, { checkoutId: linkedId, planId: plan.planId });
    await held.entered.promise;
    await actors.checkLargeObjects(linkedId);
    held.release.resolve();
    await expect(failed).rejects.toThrow('The disk refused the write.');
    await vi.waitFor(
      () => {
        expect(told().slice(before)).toContainEqual(
          expect.objectContaining({ checkoutId: linkedId, facet: undefined }),
        );
      },
      { timeout: 10_000 },
    );
    expect(control.failReads).toBe(0);
  }, 30_000);

  /* L7 for a tree write's own fill: one that throws is tried again on its own, with no capture to meet it. */
  it('checks a tree write fill again on its own after it throws (L7)', async () => {
    const { actors, control, first, linkedId, told } = await linkedFillCase();
    const before = told().length;
    const plan = await run<{ planId: string }>(actors.restore.computePlan, { checkoutId: linkedId, target: first });
    control.failWrite = true;
    control.failReadsAfterWrite = 2;
    await expect(run(actors.restore.applyPlan, { checkoutId: linkedId, planId: plan.planId })).rejects.toThrow(
      'The disk refused the write.',
    );
    await vi.waitFor(
      () => {
        expect(told().slice(before)).toContainEqual(
          expect.objectContaining({ checkoutId: linkedId, facet: undefined }),
        );
      },
      { timeout: 10_000 },
    );
    expect(control.failReads).toBe(0);
  }, 30_000);

  it('starts no owed fill for a linked checkout once a newer tree write has begun', async () => {
    let failWrite = false;
    let failReads = 0;
    const reports: LargeObjectsReport[] = [];
    const live: { filesystem?: RevisionFileSystem } = {};
    const failing = (filesystem: RevisionFileSystem): RevisionFileSystem =>
      new Proxy(filesystem, {
        get: (target, property, receiver) => {
          const value: unknown = Reflect.get(target, property, receiver);
          if (typeof value !== 'function') {
            return value;
          }
          const bound = (value as (...parameters: unknown[]) => unknown).bind(target);
          if (target === live.filesystem) {
            return bound;
          }
          if (property === 'applyBatch') {
            return async (...parameters: unknown[]) => {
              if (failWrite) {
                failWrite = false;
                /* The recovery's capture and the fill check that follows both fail. */
                failReads = 2;
                throw new Error('The disk refused the write.');
              }
              return bound(...parameters);
            };
          }
          if (property === 'readdirEntries') {
            return async (...parameters: unknown[]) => {
              if (failReads > 0) {
                failReads -= 1;
                throw new Error('The disk could not be listed.');
              }
              return bound(...parameters);
            };
          }
          return bound;
        },
      });
    const { port, filesystem, actors } = await fixture({ 'main.ts': 'export const size = 1;\n' }, failing, {
      onLargeObjects: (report) => reports.push(report),
    });
    live.filesystem = filesystem;
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const first = await port.writeRevision({
      tree: new ImmutableRevisionTree([['main.ts', new TextEncoder().encode('export const size = 1;\n')]]),
      parents: [],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 1 },
      summary: { generated: 'base' },
    });
    const second = await port.writeRevision({
      tree: new ImmutableRevisionTree([
        ['main.ts', new TextEncoder().encode('export const size = 1;\n')],
        ['extra.txt', new TextEncoder().encode('added\n')],
      ]),
      parents: [revisionId(first.commitId)],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 2 },
      summary: { generated: 'extra' },
    });
    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(first.commitId) });
    await port.setHead(revisionBranchName('main'));
    const linked = await port.addCheckout?.({ branch: revisionBranchName('side'), from: revisionId(second.commitId) });
    expect(linked?.kind).toBe('linked');
    const linkedId = linked?.id ?? exampleCheckoutId('none');
    const told = (): number => reports.filter((report) => report.checkoutId === linkedId).length;

    const plan = await run<{ planId: string }>(actors.restore.computePlan, {
      checkoutId: linkedId,
      target: first.commitId,
    });
    failWrite = true;
    await expect(run(actors.restore.applyPlan, { checkoutId: linkedId, planId: plan.planId })).rejects.toThrow(
      'The disk refused the write.',
    );
    await expect.poll(() => failReads === 0 && !failWrite, { timeout: 10_000 }).toBe(true);
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
    const before = told();
    /* The owed check waits on its timer while a restore writes another tree, which gives its own word. */
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await run(actors.checkout.captureTree, { checkoutId: linkedId });
      const again = await run<{ planId: string }>(actors.restore.computePlan, {
        checkoutId: linkedId,
        target: first.commitId,
      });
      await run(actors.restore.applyPlan, { checkoutId: linkedId, planId: again.planId });
      await vi.waitFor(() => {
        expect(told()).toBeGreaterThan(before);
      });
      const written = told();
      vi.runOnlyPendingTimers();
      /* Settle the owed check's work, had it started: its reads are real disk reads. */
      for (let turn = 0; turn < 50; turn += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one event-loop turn at a time.
        await new Promise((resolve) => {
          setImmediate(resolve);
        });
      }
      expect(told()).toBe(written);
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it('mints a dirty checkout before restoring it, and leaves no revision unreachable (I1, L1 probe)', async () => {
    const { port, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const tree = await startTree(port, filesystem);
    const first = await tree.save();
    await filesystem.writeFile('late.ts', 'export const late = true;\n');
    const second = await tree.save();
    /* Unsaved work: the bytes a restore must never discard without minting. */
    await filesystem.writeFile('main.ts', 'export const size = 3;\n');

    const restoreRef = tree.actor.getSnapshot().children.restore;
    restoreRef?.send({ type: 'restore', revisionId: revisionId(first) });
    const before = await tree.minted('restore');
    const restored = await tree.minted('restore', 2);

    /* Two rows: the pre-restore cut (the person's own bytes) and the restore. */
    const beforeRecord = await port.readRevision(revisionId(before));
    expect(beforeRecord?.parents).toEqual([second]);
    expect(beforeRecord?.provenance).toMatchObject({ source: 'user', capture: 'restore' });
    expect(beforeRecord?.provenance.restoredFrom).toBeUndefined();
    const beforeTree = await port.readTree(revisionId(before));
    expect(beforeTree?.has('late.ts')).toBe(true);
    const restoredRecord = await port.readRevision(revisionId(restored));
    expect(restoredRecord?.parents).toEqual([before]);

    /* L1's probe, re-run: a save after the restore moves `main` forward and
     * every revision this tree minted is reachable from a ref — no orphan. */
    await filesystem.writeFile('main.ts', 'export const size = 4;\n');
    const after = await tree.save();
    const afterRecord = await port.readRevision(revisionId(after));
    expect(afterRecord?.parents).toEqual([restored]);
    await expect(port.readRef('main')).resolves.toBe(after);
    const history = await port.log({ heads: [revisionId(after)] });
    const reachable = new Set(history.map((entry) => entry.id));
    expect(tree.mintedIds().filter((id) => !reachable.has(revisionId(id)))).toEqual([]);
    expect(tree.facts.map((fact) => fact.type)).not.toContain('casLost');

    /* *Undo restore* restores the restore row's first parent (D2): the dirty work comes back. */
    restoreRef?.send({ type: 'undo' });
    const undone = await tree.minted('restore', 4);
    const undoneRecord = await port.readRevision(revisionId(undone));
    expect(undoneRecord?.provenance.restoredFrom).toBe(before);
    expect(await filesystem.readFile('main.ts', 'utf8')).toBe('export const size = 3;\n');
    tree.actor.stop();
  }, 60_000);

  it('stays on its line when the target is another branch’s tip (A5)', async () => {
    const { port, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const tree = await startTree(port, filesystem);
    const first = await tree.save();
    await filesystem.writeFile('main.ts', 'export const size = 2;\n');
    const second = await tree.save();
    /* `other` names the first revision, so the old apply would have moved HEAD onto it. */
    await port.updateRef({ name: 'other', expectedHead: undefined, head: revisionId(first) });

    tree.actor.getSnapshot().children.restore?.send({ type: 'restore', revisionId: revisionId(first) });
    const restored = await tree.minted('restore', 2);

    const head = await port.readHead();
    expect(head).toMatchObject({ branch: 'main', head: restored });
    await expect(port.readRef('other')).resolves.toBe(first);
    const restoredRecord = await port.readRevision(revisionId(restored));
    expect(restoredRecord?.parents).toEqual([second]);
    tree.actor.stop();
  }, 30_000);

  it('reads a checkout spawned over a stale tree as dirty, after a first render that waited for nothing (D4)', async () => {
    const { port, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const first = await startTree(port, filesystem);
    await first.save();
    first.actor.stop();
    /* Bytes that changed while no actor watched: a reload over an edited tree. */
    await filesystem.writeFile('main.ts', 'export const size = 5;\n');

    const reopened = await startTree(port, filesystem);

    await expect.poll(() => selectRevisionStatus(reopened.actor.getSnapshot()).dirty, { timeout: 10_000 }).toBe(true);
    reopened.actor.stop();
  }, 30_000);

  it('numbers a restore by the line’s first-parent ordinal and invents none off the line (D5, A9)', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const write = async (parents: readonly string[]): Promise<string> => {
      const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
      });
      const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
        checkoutId: exampleCheckoutId('live'),
        cutId: cut.cutId,
        treeId: cut.treeId,
        parents,
        trigger: 'save',
        leaseIds: [],
      });
      return written.revisionId;
    };
    const first = await write([]);
    await filesystem.writeFile('other.ts', 'export const other = 1;\n');
    /* Another line's revision, recorded between main's two: a whole-graph index
     * would count it and name main's second revision `Rev 3`. */
    const aside = await write([first]);
    await port.updateRef({ name: 'other', expectedHead: undefined, head: revisionId(aside) });
    await filesystem.unlink('other.ts');
    await filesystem.writeFile('main.ts', 'export const size = 2;\n');
    const second = await write([first]);
    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(second) });

    const onLine = await run<{ revisionNumber: number | undefined }>(actors.restore.computePlan, {
      checkoutId: exampleCheckoutId('live'),
      target: second,
    });
    const offLine = await run<{ revisionNumber: number | undefined }>(actors.restore.computePlan, {
      checkoutId: exampleCheckoutId('live'),
      target: aside,
    });

    expect(onLine.revisionNumber).toBe(2);
    expect(offLine.revisionNumber).toBeUndefined();
  }, 30_000);

  it('applies nothing when the files changed after the plan (A3)', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const first = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: cut.cutId,
      treeId: cut.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });
    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(first.revisionId) });
    const plan = await run<{ planId: string }>(actors.restore.computePlan, {
      checkoutId: exampleCheckoutId('live'),
      target: first.revisionId,
    });
    /* A write that lands after the pre-restore cut and the plan. */
    await filesystem.writeFile('main.ts', 'export const size = 9;\n');

    await expect(
      run(actors.restore.applyPlan, { checkoutId: exampleCheckoutId('live'), planId: plan.planId }),
    ).rejects.toMatchObject({
      code: 'CHECKOUT_CONFLICT',
    });
    expect(await filesystem.readFile('main.ts', 'utf8')).toBe('export const size = 9;\n');
  }, 30_000);

  it('applies nothing, in the agent sentence, when a turn took the files between plan and apply (A3, M4)', async () => {
    const { port, actors } = await fixture({ 'main.ts': 'export const size = 1;\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const first = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: cut.cutId,
      treeId: cut.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });
    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(first.revisionId) });
    const plan = await run<{ planId: string }>(actors.restore.computePlan, {
      checkoutId: exampleCheckoutId('live'),
      target: first.revisionId,
    });
    /* Another window's turn leases the checkout between the plan and the apply. */
    await run(actors.turn.writeLease, {
      key: {
        runId: exampleRunId('run-1'),
        turnId: exampleTurnId('turn-1'),
        chatId: exampleChatId('chat-1'),
        attempt: 0,
      },
      checkoutId: exampleCheckoutId('live'),
      headRevisionId: first.revisionId,
    });

    await expect(
      run(actors.restore.applyPlan, { checkoutId: exampleCheckoutId('live'), planId: plan.planId }),
    ).rejects.toMatchObject({
      code: 'LEASE_UNAVAILABLE',
      message: 'An agent is working in this project’s files.',
    });
  }, 30_000);
});

describe('the tree id', () => {
  it('is stable for the same bytes and different for different ones', () => {
    const left = new ImmutableRevisionTree([
      ['a.txt', 'a\n'],
      ['nested/b.txt', 'b\n'],
    ]);
    const right = new ImmutableRevisionTree([
      ['nested/b.txt', 'b\n'],
      ['a.txt', 'a\n'],
    ]);
    const changed = new ImmutableRevisionTree([
      ['a.txt', 'a\n'],
      ['nested/b.txt', 'c\n'],
    ]);

    expect(revisionTreeId(left, 'sha1')).toBe(revisionTreeId(right, 'sha1'));
    expect(revisionTreeId(left, 'sha1')).not.toBe(revisionTreeId(changed, 'sha1'));
    expect(revisionTreeId(left, 'sha1')).not.toBe(
      revisionTreeId(
        new ImmutableRevisionTree([
          ['a.txt', 'a\n', '100755'],
          ['nested/b.txt', 'b\n'],
        ]),
        'sha1',
      ),
    );
    expect(revisionTreeId(new ImmutableRevisionTree([]), 'sha1')).toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904');
  });
});

describe('the checkout registry', () => {
  it('should bracket linked-checkout preparation before either placement outcome', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-revision-admission-'));
    roots.push(root);
    const filesystem = new NodeFsProvider(root);
    const port = createIsomorphicGitRevisionPort({
      filesystem,
      checkouts: { projectId: exampleProjectId('project-1'), root: () => filesystem },
    });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await port.writeRevision({
      tree: new ImmutableRevisionTree([['main.ts', new TextEncoder().encode('one\n')]]),
      parents: [],
      provenance: { source: 'user', ...recordedBy('person-1'), createdAt: 1 },
      summary: { generated: 'base' },
    });
    const head = revisionId(receipt.commitId);
    await port.updateRef({ name: 'refs/heads/main', expectedHead: undefined, head });
    const linked = await port.addCheckout?.({ branch: revisionBranchName('candidate'), from: head });
    expect(linked?.kind).toBe('linked');

    const events: string[] = [];
    let refuse = false;
    const actors = createRevisionActors({
      identity: testIdentity,
      port,
      projectId: exampleProjectId('project-1'),
      filesystem: () => filesystem,
      useFileSystem: async (checkout, operation) => {
        events.push(`open:${checkout.kind}`);
        try {
          if (refuse) {
            throw new Error('candidate admission refused');
          }
          return await operation(filesystem);
        } finally {
          events.push(`close:${checkout.kind}`);
        }
      },
      onPlacement: (placement) => {
        events.push(placement.status);
      },
    });
    /* The root checks every checkout for large-object placeholders as it starts: a reload may show a linked one. */
    await vi.waitFor(() => {
      expect(events.toSorted()).toEqual(['close:linked', 'close:live', 'open:linked', 'open:live']);
    });
    /* The host's first question opens the store, and a line with a head has any Start record dropped from the project directory. */
    events.length = 0;
    await run(actors.checkout.readHead, { checkoutId: exampleCheckoutId('live') });
    expect(events).toEqual(['open:live', 'close:live']);
    events.length = 0;

    await run(actors.turn.prepare, {
      key: {
        turnId: exampleTurnId('turn-1'),
        chatId: exampleChatId('chat-1'),
        runId: exampleRunId('run-1'),
        attempt: 0,
      },
      checkoutId: linked?.id,
    });
    expect(events).toEqual(['open:linked', 'close:linked', 'placed']);

    events.length = 0;
    refuse = true;
    await expect(
      run(actors.turn.prepare, {
        key: {
          turnId: exampleTurnId('turn-2'),
          chatId: exampleChatId('chat-1'),
          runId: exampleRunId('run-2'),
          attempt: 0,
        },
        checkoutId: linked?.id,
      }),
    ).rejects.toThrow('candidate admission refused');
    expect(events).toEqual(['open:linked', 'close:linked', 'refused']);
  });

  /* A25/S36, the offer half: a linked checkout whose branch the live one already
   * contains, untouched for more than a month, is *offered* for removal. The
   * offer is data — W7's pane renders it — and nothing is ever removed silently.
   */
  it('offers a long-merged branch’s checkout for removal, and never the live one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-revision-registry-'));
    roots.push(root);
    const filesystem = new NodeFsProvider(root);
    const port = createIsomorphicGitRevisionPort({
      filesystem,
      checkouts: { projectId: exampleProjectId('project-1'), root: () => filesystem },
    });
    const day = 24 * 60 * 60 * 1000;
    const recordedAt = Date.UTC(2026, 0, 1);
    const actors = createRevisionActors({
      identity: testIdentity,
      port,
      projectId: exampleProjectId('project-1'),
      filesystem: () => filesystem,
      /* Forty days after the revision both branches name. */
      clock: clockAt(recordedAt + 40 * day),
    });

    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await port.setHead(revisionBranchName('main'));
    const receipt = await port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['part.ts', 'one\n']]),
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: recordedAt },
      summary: { generated: 'First' },
    });
    const head = revisionId(receipt.commitId);
    await port.updateRef({ name: 'main', expectedHead: undefined, head });
    await port.addCheckout?.({ branch: revisionBranchName('side'), from: head });

    const listed = await run<{
      checkouts: ReadonlyArray<{ kind: string; branch?: string; removable?: boolean }>;
    }>(actors.checkouts.listCheckouts, { projectId: exampleProjectId('project-1') });
    const live = listed.checkouts.find((checkout) => checkout.kind === 'live');
    const side = listed.checkouts.find((checkout) => checkout.branch === 'side');
    expect(live?.removable).toBeUndefined();
    expect(side?.removable).toBe(true);
  }, 30_000);

  it('keeps a recently merged branch’s checkout, and refuses to discard unsaved work', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-revision-registry-recent-'));
    roots.push(root);
    const filesystem = new NodeFsProvider(root);
    const port = createIsomorphicGitRevisionPort({
      filesystem,
      checkouts: { projectId: exampleProjectId('project-1'), root: () => filesystem },
    });
    const recordedAt = Date.UTC(2026, 0, 1);
    const actors = createRevisionActors({
      identity: testIdentity,
      port,
      projectId: exampleProjectId('project-1'),
      filesystem: () => filesystem,
      clock: clockAt(recordedAt + 60_000),
    });

    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await port.setHead(revisionBranchName('main'));
    await filesystem.writeFile('part.ts', 'one\n');
    const receipt = await port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['part.ts', 'one\n']]),
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: recordedAt },
      summary: { generated: 'First' },
    });
    const head = revisionId(receipt.commitId);
    await port.updateRef({ name: 'main', expectedHead: undefined, head });
    const added = await port.addCheckout?.({ branch: revisionBranchName('side'), from: head });

    const listed = await run<{
      checkouts: ReadonlyArray<{ branch?: string; removable?: boolean }>;
    }>(actors.checkouts.listCheckouts, { projectId: exampleProjectId('project-1') });
    expect(listed.checkouts.find((checkout) => checkout.branch === 'side')?.removable).toBeUndefined();

    // And the tree that has moved on from its head cannot be discarded at all.
    await filesystem.writeFile('part.ts', 'two\n');
    await expect(
      run(actors.checkouts.removeCheckout, { projectId: exampleProjectId('project-1'), id: added?.id ?? '' }),
    ).rejects.toThrow(/not in a revision yet/u);
  }, 30_000);

  /* I11: Close keeps the branch, so the Closed toast's Undo reopens its files at the head it kept. */
  it('reopens a closed branch at the head it kept, whatever base the reopen names', async () => {
    const { port, actors } = await fixture({ 'part.ts': 'one\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await port.setHead(revisionBranchName('main'));
    const write = async (content: string, parents: readonly string[]): Promise<string> => {
      const receipt = await port.writeRevision({
        parents: parents.map((parent) => revisionId(parent)),
        tree: new ImmutableRevisionTree([['part.ts', content]]),
        provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 0, 1) },
        summary: { generated: content.trim() },
      });
      return receipt.commitId;
    };
    const first = await write('one\n', []);
    await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(first) });
    const sideHead = await write('side\n', [first]);
    await port.updateRef({ name: 'side', expectedHead: undefined, head: revisionId(sideHead) });
    const added = await run<{ checkout: { id: string } }>(actors.checkouts.addCheckout, {
      projectId: exampleProjectId('project-1'),
      branch: 'side',
      from: '',
    });

    await run(actors.checkouts.removeCheckout, { projectId: exampleProjectId('project-1'), id: added.checkout.id });
    await expect(port.readRef('side')).resolves.toBe(sideHead);
    const reopened = await run<{
      checkout: { branch?: string; headRevisionId?: string };
    }>(actors.checkouts.addCheckout, {
      projectId: exampleProjectId('project-1'),
      branch: 'side',
      from: first,
    });

    expect(reopened.checkout).toMatchObject({ branch: 'side', headRevisionId: sideHead });
  }, 30_000);
});

for (const actorSet of actorSets) {
  describe.runIf(actorSet.enabled)(`revision ingress safety — ${actorSet.name}`, () => {
    const scaffold = {
      $schema: 'https://tau.new/schemas/tau-v1.json',
      name: 'Remote',
      description: '',
      tags: [],
      assets: { main: { entryPath: 'main.scad' } },
    };
    const remoteManifest = `${JSON.stringify(scaffold)}\n`;
    const editedManifest = `${JSON.stringify({ ...scaffold, description: 'mine' })}\n`;
    const synchronized = async () => {
      const context = await fixture({ 'main.ts': 'base\n' }, (filesystem) => filesystem, {
        actorSet: actorSet.name,
      });
      const { port, filesystem } = context;
      await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      const baseTree = await captureRevisionTree(filesystem, { exclude: (path) => !classify(path).versioned });
      const baseReceipt = await port.writeRevision({
        parents: [],
        tree: baseTree,
        provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 8, 13) },
        summary: { generated: 'Base' },
      });
      const base = revisionId(baseReceipt.commitId);
      await port.updateRef({ name: 'main', expectedHead: undefined, head: base });
      await port.setHead(revisionBranchName('main'));
      const remoteTree = new ImmutableRevisionTree(
        baseTree
          .entries()
          .map((entry) => [entry.path, entry.path === 'main.ts' ? 'remote\n' : entry.content, entry.mode]),
      );
      const remoteReceipt = await port.writeRevision({
        parents: [base],
        tree: remoteTree,
        provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 8, 13, 1) },
        summary: { generated: 'Remote' },
      });
      const remote = revisionId(remoteReceipt.commitId);
      await port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: remote });
      return { ...context, base, baseTree, remote, remoteTree };
    };

    it('fast-forwards an unborn checkout that holds only files the remote already has (E2E-D defect A)', async () => {
      const unborn = async (localProject: string) => {
        const context = await fixture({ 'tau.json': localProject }, (filesystem) => filesystem, {
          actorSet: actorSet.name,
        });
        await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
        await context.port.setHead(revisionBranchName('main'));
        const remoteReceipt = await context.port.writeRevision({
          parents: [],
          tree: new ImmutableRevisionTree([
            ['tau.json', remoteManifest],
            ['main.scad', 'cube(1);\n'],
          ]),
          provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 8, 13) },
          summary: { generated: 'Remote' },
        });
        const remote = revisionId(remoteReceipt.commitId);
        await context.port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: remote });
        return { ...context, remote };
      };

      /* The opener's `tau.json` is the remote's own: nothing here is work, so the pull lands as is. */
      const opened = await unborn(remoteManifest);
      await expect(run(opened.actors.sync.fastForward, { remote: 'tau', branch: 'main' })).resolves.toStrictEqual({
        checkoutId: exampleCheckoutId('live'),
        revisionId: opened.remote,
        treeId: expect.any(String) as string,
      });
      expect(await opened.port.readRef('main')).toBe(opened.remote);
      expect(await opened.filesystem.readFile('main.scad', 'utf8')).toBe('cube(1);\n');

      /* A file the remote holds differently is still work: minted first (rule 6), never overwritten. */
      const edited = await unborn(editedManifest);
      await expect(run(edited.actors.sync.fastForward, { remote: 'tau', branch: 'main' })).resolves.toMatchObject({
        status: 'held',
        hold: 'dirty',
        revisionId: edited.remote,
      });
      expect(await edited.port.readRef('main')).toBeUndefined();
      expect(await edited.filesystem.readFile('tau.json', 'utf8')).toBe(editedManifest);

      /* The placeholder a cloud open writes is setup, not work: the remote's manifest replaces it (e921b3d96). */
      const placeholder = await unborn(`${JSON.stringify(scaffold)}\n`);
      await expect(run(placeholder.actors.sync.fastForward, { remote: 'tau', branch: 'main' })).resolves.toMatchObject({
        checkoutId: exampleCheckoutId('live'),
        revisionId: placeholder.remote,
      });
      expect(await placeholder.filesystem.readFile('tau.json', 'utf8')).toBe(remoteManifest);
    }, 30_000);

    /* W13c + W13d: the same rule for a cut taken before that pull lands (a close, a hidden tab), or before any fetch. */
    it('cuts nothing to save on an unborn checkout that holds only what its open brings', async () => {
      const unbornCut = async (files: Readonly<Record<string, string>>, fetched = true, connected = true) => {
        const context = await fixture(files, (filesystem) => filesystem, { actorSet: actorSet.name });
        await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
        await context.port.setHead(revisionBranchName('main'));
        if (connected) {
          await context.port.setRemote({ name: 'tau', url: 'https://tau.test/v1/git/project-1.git' });
        }
        const remoteReceipt = await context.port.writeRevision({
          parents: [],
          tree: new ImmutableRevisionTree([
            ['tau.json', remoteManifest],
            ['main.scad', 'cube(1);\n'],
          ]),
          provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 8, 13) },
          summary: { generated: 'Remote' },
        });
        if (fetched) {
          await context.port.updateRef({
            name: 'refs/remotes/tau/main',
            expectedHead: undefined,
            head: revisionId(remoteReceipt.commitId),
          });
        }
        return run<{
          treeId: string;
          cutId: string;
          nothingToSave?: boolean;
        }>(context.actors.checkout.cut, {
          checkoutId: exampleCheckoutId('live'),
          trigger: 'close',
        });
      };

      await expect(unbornCut({ 'tau.json': remoteManifest })).resolves.toMatchObject({ nothingToSave: true });
      /* Work the remote does not hold is still work: the cut is an ordinary one. */
      await expect(unbornCut({ 'tau.json': editedManifest })).resolves.not.toHaveProperty('nothingToSave');
      await expect(unbornCut({ 'tau.json': remoteManifest, 'notes.md': 'mine\n' })).resolves.not.toHaveProperty(
        'nothingToSave',
      );
      /* W13d: never fetched — a fresh device opened offline — the opener's own manifest is setup too… */
      await expect(unbornCut({ 'tau.json': editedManifest }, false)).resolves.toMatchObject({
        nothingToSave: true,
      });
      /* …but not an invalid declaration, nor any other file. */
      await expect(unbornCut({ 'tau.json': '{"id":"project-2"}\n' }, false)).resolves.not.toHaveProperty(
        'nothingToSave',
      );
      await expect(unbornCut({ 'tau.json': remoteManifest, 'notes.md': 'mine\n' }, false)).resolves.not.toHaveProperty(
        'nothingToSave',
      );
      /* No remote, no pull to merge a root into: an unborn line's first cut is an ordinary one. */
      await expect(unbornCut({ 'tau.json': remoteManifest }, false, false)).resolves.not.toHaveProperty(
        'nothingToSave',
      );
    }, 30_000);

    it('preserves dirty and leased files, and rejects protected target paths before writing', async () => {
      const context = await synchronized();
      await context.filesystem.writeFile('main.ts', 'unsaved\n');
      /* Held, not failed (D12): the scheduler mints a dirty checkout first. */
      await expect(run(context.actors.sync.fastForward, { remote: 'tau', branch: 'main' })).resolves.toMatchObject({
        status: 'held',
        hold: 'dirty',
        revisionId: context.remote,
      });
      expect(await context.filesystem.readFile('main.ts', 'utf8')).toBe('unsaved\n');
      expect(await context.port.readRef('main')).toBe(context.base);

      await context.filesystem.writeFile('main.ts', 'base\n');
      await run(context.actors.turn.writeLease, {
        key: {
          runId: exampleRunId('run-1'),
          turnId: exampleTurnId('turn-1'),
          chatId: exampleChatId('chat-1'),
          attempt: 0,
        },
        checkoutId: exampleCheckoutId('live'),
        headRevisionId: undefined,
      });
      /* And a leased one waits for its lease (rule 9). */
      await expect(run(context.actors.sync.fastForward, { remote: 'tau', branch: 'main' })).resolves.toMatchObject({
        status: 'held',
        hold: 'leased',
        revisionId: context.remote,
      });
      expect(await context.filesystem.readFile('main.ts', 'utf8')).toBe('base\n');
      await run(context.actors.turn.retireLease, {
        key: {
          runId: exampleRunId('run-1'),
          turnId: exampleTurnId('turn-1'),
          chatId: exampleChatId('chat-1'),
          attempt: 0,
        },
        checkoutId: exampleCheckoutId('live'),
        outcome: 'finalized',
      });

      const protectedTree = new ImmutableRevisionTree([
        ...context.remoteTree.entries().map((entry) => [entry.path, entry.content, entry.mode] as const),
        ['.tau/chats/victim/chat.json', 'remote record'],
      ]);
      const protectedReceipt = await context.port.writeRevision({
        parents: [context.remote],
        tree: protectedTree,
        provenance: { source: 'user', ...recordedBy('mallory'), createdAt: Date.UTC(2026, 8, 13, 2) },
        summary: { generated: 'Protected-path injection' },
      });
      const protectedHead = revisionId(protectedReceipt.commitId);
      await context.port.updateRef({
        name: 'refs/remotes/tau/main',
        expectedHead: context.remote,
        head: protectedHead,
      });
      await context.filesystem.writeFile('.tau/chats/victim/chat.json', 'local record');
      await expect(run(context.actors.sync.fastForward, { remote: 'tau', branch: 'main' })).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      });
      expect(await context.filesystem.readFile('.tau/chats/victim/chat.json', 'utf8')).toBe('local record');
      expect(await context.filesystem.readFile('main.ts', 'utf8')).toBe('base\n');
      expect(await context.port.readRef('main')).toBe(context.base);
    }, 30_000);

    it('rolls the checkout back when application fails or the ref CAS loses', async () => {
      const context = await synchronized();
      let failWrite = true;
      const wrapped = Object.assign(Object.create(context.filesystem) as RevisionFileSystem, primitiveBatch, {
        writeFile: async (path: string, content: Parameters<RevisionFileSystem['writeFile']>[1]) => {
          if (path.includes('.main.ts.') && path.endsWith('.tmp') && failWrite) {
            failWrite = false;
            throw new Error('injected write failure');
          }
          return context.filesystem.writeFile(path, content);
        },
      });
      const failingActors = createRevisionActors({
        identity: testIdentity,
        port: context.port,
        projectId: exampleProjectId('project-1'),
        filesystem: () => wrapped,
      });
      await expect(run(failingActors.sync.fastForward, { remote: 'tau', branch: 'main' })).rejects.toThrow(
        /injected write failure/u,
      );
      expect(await context.filesystem.readFile('main.ts', 'utf8')).toBe('base\n');
      expect(await context.port.readRef('main')).toBe(context.base);

      const refusingPort: RevisionPort = {
        ...context.port,
        updateRef: async (input) =>
          input.name === 'refs/heads/main' || input.name === 'main'
            ? {
                status: 'conflicted',
                name: input.name,
                expectedHead: input.expectedHead,
                actualHead: context.base,
                proposedHead: input.head,
              }
            : context.port.updateRef(input),
      };
      const refusingActors = createRevisionActors({
        identity: testIdentity,
        port: refusingPort,
        projectId: exampleProjectId('project-1'),
        filesystem: () => context.filesystem,
      });
      await expect(run(refusingActors.sync.fastForward, { remote: 'tau', branch: 'main' })).rejects.toMatchObject({
        code: 'CHECKOUT_CONFLICT',
      });
      expect(await context.filesystem.readFile('main.ts', 'utf8')).toBe('base\n');
      expect(await context.port.readRef('main')).toBe(context.base);
    }, 30_000);

    it('keeps the source branch when a rename destination CAS loses', async () => {
      const context = await synchronized();
      await context.port.updateRef({ name: 'rename-source', expectedHead: undefined, head: context.remote });
      const racingPort: RevisionPort = {
        ...context.port,
        updateRef: async (input) => {
          if (input.name === 'rename-target') {
            await context.port.updateRef({ name: 'rename-target', expectedHead: undefined, head: context.base });
            return {
              status: 'conflicted',
              name: input.name,
              expectedHead: input.expectedHead,
              actualHead: context.base,
              proposedHead: input.head,
            };
          }
          return context.port.updateRef(input);
        },
      };
      const racingActors = createRevisionActors({
        identity: testIdentity,
        port: racingPort,
        projectId: exampleProjectId('project-1'),
        filesystem: () => context.filesystem,
      });

      await expect(
        run(racingActors.branch.rename, {
          projectId: exampleProjectId('project-1'),
          branch: 'rename-source',
          name: 'rename-target',
        }),
      ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
      expect(await context.port.readRef('rename-source')).toBe(context.remote);
      expect(await context.port.readRef('rename-target')).toBe(context.base);
    }, 30_000);

    /* D91: a rename moves one ref. A linked checkout is named by its branch and
     * the remote keeps the old name, so either would be left on a branch that no
     * longer exists — refused before anything is written. */
    it('should refuse to rename a branch a linked checkout holds, and write nothing', async () => {
      const context = await synchronized();
      const linked = await context.port.addCheckout?.({ branch: revisionBranchName('side'), from: context.base });

      await expect(
        run(context.actors.branch.rename, {
          projectId: exampleProjectId('project-1'),
          branch: 'side',
          name: 'side-renamed',
        }),
      ).rejects.toMatchObject({ code: 'BRANCH_RENAME_LINKED' });
      expect(await context.port.readRef('side')).toBe(context.base);
      expect(await context.port.readRef('side-renamed')).toBeUndefined();
      const checkouts = await context.port.listCheckouts?.();
      expect(checkouts?.find((checkout) => checkout.id === linked?.id)?.branch).toBe('side');
    }, 30_000);

    it('should refuse to rename a branch its remote holds, and write nothing', async () => {
      const context = await synchronized();
      await context.port.setRemote({ name: 'tau', url: 'https://api.tau.new/v1/git/project-1.git' });

      await expect(
        run(context.actors.branch.rename, { projectId: exampleProjectId('project-1'), branch: 'main', name: 'trunk' }),
      ).rejects.toMatchObject({ code: 'BRANCH_RENAME_PUSHED' });
      expect(await context.port.readRef('main')).toBe(context.base);
      expect(await context.port.readRef('trunk')).toBeUndefined();
      const live = await context.port.readHead();
      expect(live?.branch).toBe('main');
    }, 30_000);

    it('should rename a branch only this device holds', async () => {
      const context = await synchronized();
      await context.port.setRemote({ name: 'tau', url: 'https://api.tau.new/v1/git/project-1.git' });
      await context.port.updateRef({ name: 'solo', expectedHead: undefined, head: context.base });

      await expect(
        run(context.actors.branch.rename, {
          projectId: exampleProjectId('project-1'),
          branch: 'solo',
          name: 'solo-renamed',
        }),
      ).resolves.toStrictEqual({ branch: 'solo-renamed' });
      expect(await context.port.readRef('solo')).toBeUndefined();
      expect(await context.port.readRef('solo-renamed')).toBe(context.base);
    }, 30_000);

    it('aborts a stopped apply and drains the in-flight port operation before settling', async () => {
      const context = await synchronized();
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const heldPort: RevisionPort = {
        ...context.port,
        readTree: async (id) => {
          if (id === context.remote) {
            entered.resolve();
            await release.promise;
          }
          return context.port.readTree(id);
        },
      };
      const heldActors = createRevisionActors({
        identity: testIdentity,
        port: heldPort,
        projectId: exampleProjectId('project-1'),
        filesystem: () => context.filesystem,
      });
      const running = createActor(heldActors.sync.fastForward, {
        input: { remote: 'tau', branch: 'main' },
      });
      running.start();
      await entered.promise;
      running.stop();

      const draining = heldActors.settled();
      expect(await Promise.race([draining.then(() => 'settled'), Promise.resolve('pending')])).toBe('pending');
      release.resolve();
      await draining;

      expect(await context.filesystem.readFile('main.ts', 'utf8')).toBe('base\n');
      expect(await context.port.readRef('main')).toBe(context.base);
    }, 30_000);

    it('preserves a write that lands during replacement and rejects the stale fast-forward', async () => {
      const context = await synchronized();
      let injected = false;
      const wrapped = Object.assign(Object.create(context.filesystem) as RevisionFileSystem, {
        rename: async (from: string, to: string) => {
          if (from === 'main.ts' && to.includes('.main.ts.') && !injected) {
            injected = true;
            await context.filesystem.writeFile('main.ts', 'user edit after validation\n');
          }
          return context.filesystem.rename(from, to);
        },
      });
      const actors = createRevisionActors({
        identity: testIdentity,
        port: context.port,
        projectId: exampleProjectId('project-1'),
        filesystem: () => wrapped,
      });

      await expect(run(actors.sync.fastForward, { remote: 'tau', branch: 'main' })).rejects.toMatchObject({
        code: 'CHECKOUT_CONFLICT',
      });
      expect(injected).toBe(true);
      expect(await context.filesystem.readFile('main.ts', 'utf8')).toBe('user edit after validation\n');
      expect(await context.port.readRef('main')).toBe(context.base);
    }, 30_000);

    it('revalidates the current branch before applying a fetched fast-forward', async () => {
      const context = await synchronized();
      const localTree = new ImmutableRevisionTree(
        context.baseTree
          .entries()
          .map((entry) => [entry.path, entry.path === 'main.ts' ? 'new local revision\n' : entry.content, entry.mode]),
      );
      const local = await context.port.writeRevision({
        parents: [context.base],
        tree: localTree,
        provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 8, 13, 3) },
        summary: { generated: 'New local revision' },
      });
      await context.filesystem.writeFile('main.ts', 'new local revision\n');
      await context.port.updateRef({ name: 'main', expectedHead: context.base, head: revisionId(local.commitId) });

      await expect(run(context.actors.sync.fastForward, { remote: 'tau', branch: 'main' })).rejects.toMatchObject({
        code: 'CHECKOUT_CONFLICT',
      });
      expect(await context.port.readRef('main')).toBe(local.commitId);
      expect(await context.filesystem.readFile('main.ts', 'utf8')).toBe('new local revision\n');
    }, 30_000);

    /**
     * Two lines from one base: `local` is this device's head and its files,
     * `remote` is what the fetch left in `refs/remotes/tau/main`.
     *
     * @param lines - The base files, and what each side changed.
     * @param extra - Host options, such as the parameters codec.
     * @returns The fixture and the three revisions.
     */
    const divergedLines = async (
      lines: Readonly<{
        base: Readonly<Record<string, string>>;
        local: Readonly<Record<string, string>>;
        remote: Readonly<Record<string, string>>;
      }>,
      extra: FixtureOptions = {},
    ) => {
      const context = await fixture(lines.base, (filesystem) => filesystem, {
        actorSet: actorSet.name,
        deviceId: () => exampleHostDeviceId('device-a'),
        ...extra,
      });
      const { port, filesystem } = context;
      await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      const capture = async () => captureRevisionTree(filesystem, { exclude: (path) => !classify(path).versioned });
      const record = async (parents: readonly RevisionId[], tree: ImmutableRevisionTree, summary: string) => {
        const written = await port.writeRevision({
          parents,
          tree,
          provenance: { source: 'user', ...recordedBy(summary), createdAt: Date.UTC(2026, 8, 25) },
          summary: { generated: summary },
        });
        return revisionId(written.commitId);
      };
      const baseTree = await capture();
      const base = await record([], baseTree, 'Base');
      await port.updateRef({ name: 'main', expectedHead: undefined, head: base });
      await port.setHead(revisionBranchName('main'));
      for (const [path, content] of Object.entries(lines.local)) {
        // oxlint-disable-next-line no-await-in-loop -- a handful of fixture files, in order.
        await filesystem.writeFile(path, content);
      }
      const local = await record([base], await capture(), 'Local');
      await port.updateRef({ name: 'main', expectedHead: base, head: local });
      const remoteTree = new ImmutableRevisionTree([
        ...baseTree
          .entries()
          .filter((entry) => !(entry.path in lines.remote))
          .map((entry) => [entry.path, entry.content, entry.mode] as const),
        ...Object.entries(lines.remote),
      ]);
      const remote = await record([base], remoteTree, 'Remote');
      await port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: remote });
      return { ...context, base, local, remote };
    };

    it('auto-merges a diverged clean checkout that changed other files, and lands the merge revision (D12)', async () => {
      const context = await divergedLines({
        base: { 'main.ts': 'base\n' },
        local: { 'local.ts': 'mine\n' },
        remote: { 'main.ts': 'theirs\n' },
      });

      const outcome = await run<SyncMergeActorOutput>(context.actors.sync.merge, { remote: 'tau', branch: 'main' });

      const head = await context.port.readRef('main');
      expect(outcome).toEqual({
        status: 'merged',
        moved: { checkoutId: exampleCheckoutId('live'), revisionId: head, treeId: expect.any(String) as string },
      });
      const landed = await context.port.readRevision(revisionId(head ?? ''));
      expect(landed?.parents).toEqual([context.local, context.remote]);
      expect(await context.filesystem.readFile('main.ts', 'utf8')).toBe('theirs\n');
      expect(await context.filesystem.readFile('local.ts', 'utf8')).toBe('mine\n');
    }, 30_000);

    it('applies nothing to a checkout a turn holds, and says it is held rather than failed (rule 9)', async () => {
      const context = await divergedLines({
        base: { 'main.ts': 'base\n' },
        local: { 'local.ts': 'mine\n' },
        remote: { 'main.ts': 'theirs\n' },
      });
      await run(context.actors.turn.writeLease, {
        key: {
          runId: exampleRunId('run-1'),
          turnId: exampleTurnId('turn-1'),
          chatId: exampleChatId('chat-1'),
          attempt: 0,
        },
        checkoutId: exampleCheckoutId('live'),
        headRevisionId: undefined,
      });
      const held = {
        status: 'held',
        hold: 'leased',
        checkoutId: exampleCheckoutId('live'),
        revisionId: context.remote,
      };

      /* Clean: nothing is re-based under the turn. */
      await expect(run(context.actors.sync.merge, { remote: 'tau', branch: 'main' })).resolves.toEqual(held);
      expect(await context.port.readRef('main')).toBe(context.local);
      expect(await context.filesystem.readFile('main.ts', 'utf8')).toBe('base\n');

      /* The turn's own writes make the checkout dirty; it is still read as leased, never minted. */
      await context.filesystem.writeFile('local.ts', 'the agent is writing\n');
      await expect(run(context.actors.sync.merge, { remote: 'tau', branch: 'main' })).resolves.toEqual(held);
      expect(await context.port.readRef('main')).toBe(context.local);

      /* The same guard refuses a person's *Merge into* in the agent sentence. */
      await context.port.updateRef({ name: 'side', expectedHead: undefined, head: context.remote });
      await expect(
        run(context.actors.branch.merge, { projectId: exampleProjectId('project-1'), branch: 'side', into: 'main' }),
      ).rejects.toThrow('An agent is working in this project’s files.');
    }, 30_000);

    it('holds a dirty checkout for its merge cut instead of refusing the merge (D12)', async () => {
      const context = await divergedLines({
        base: { 'main.ts': 'base\n' },
        local: { 'local.ts': 'mine\n' },
        remote: { 'main.ts': 'theirs\n' },
      });
      await context.filesystem.writeFile('local.ts', 'unsaved\n');

      await expect(run(context.actors.sync.merge, { remote: 'tau', branch: 'main' })).resolves.toMatchObject({
        status: 'held',
        hold: 'dirty',
        revisionId: context.remote,
      });
      expect(await context.port.readRef('main')).toBe(context.local);
      expect(await context.filesystem.readFile('local.ts', 'utf8')).toBe('unsaved\n');
    }, 30_000);

    it('merges disjoint `.tau/parameters` keys through the codec the host injects, at every merge (D12)', async () => {
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      const parameters: ParameterRecordCodec = {
        read: (bytes) => JSON.parse(decoder.decode(bytes)) as unknown,
        serialize: (record) => encoder.encode(`${JSON.stringify(record)}\n`),
      };
      const lines = {
        base: { '.tau/parameters/x.json': '{"a":1,"b":1}\n' },
        local: { '.tau/parameters/x.json': '{"a":2,"b":1}\n' },
        remote: { '.tau/parameters/x.json': '{"a":1,"b":2}\n' },
      };

      const withCodec = await divergedLines(lines, { parameters });
      await expect(run(withCodec.actors.sync.merge, { remote: 'tau', branch: 'main' })).resolves.toMatchObject({
        status: 'merged',
      });
      expect(JSON.parse(await withCodec.filesystem.readFile('.tau/parameters/x.json', 'utf8'))).toEqual({
        a: 2,
        b: 2,
      });

      /* Without one, the record is never merged unvalidated. */
      const withoutCodec = await divergedLines(lines);
      await expect(run(withoutCodec.actors.sync.merge, { remote: 'tau', branch: 'main' })).resolves.toMatchObject({
        status: 'conflicted',
        paths: ['.tau/parameters/x.json'],
      });
    }, 30_000);

    /*
     * D87: another checkout's branch that diverged from its remote head was left
     * where it was — no merge, no conflict line, and every push refused its
     * lease for ever. Policy rule 9 integrates every checkout on every fetch.
     *
     * @param change - What `feature`'s own revision does to the base tree.
     * @returns The fixture, `feature`'s own revision, and actors whose fetch
     *   brings the remote's `feature` (which changed `main.ts`).
     */
    const linkedDivergence = async (change: Readonly<Record<string, string>>) => {
      const context = await synchronized();
      const own = await context.port.writeRevision({
        parents: [revisionId(context.base)],
        tree: new ImmutableRevisionTree([
          ...context.baseTree
            .entries()
            .filter((entry) => !(entry.path in change))
            .map((entry) => [entry.path, entry.content, entry.mode] as const),
          ...Object.entries(change),
        ]),
        provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 8, 13, 4) },
        summary: { generated: 'Work on feature' },
      });
      await context.port.updateRef({ name: 'feature', expectedHead: undefined, head: revisionId(own.commitId) });
      const feature = await context.port.addCheckout?.({ branch: revisionBranchName('feature') });
      expect(feature).toMatchObject({ kind: 'linked', branch: 'feature' });
      await context.port.updateRef({ name: 'refs/remotes/tau/feature', expectedHead: undefined, head: context.base });
      const wrappedPort: RevisionPort = {
        ...context.port,
        listRemoteRefs: async () => [
          { name: 'refs/heads/main', head: context.base },
          { name: 'refs/heads/feature', head: context.remote },
        ],
        fetch: async () => {
          const tracked = await context.port.readRef('refs/remotes/tau/feature');
          await context.port.updateRef({
            name: 'refs/remotes/tau/feature',
            expectedHead: tracked === undefined ? undefined : revisionId(tracked),
            head: context.remote,
          });
          return { refs: [{ name: 'refs/remotes/tau/feature', head: context.remote }] };
        },
      };
      const actors = createRevisionActors({
        identity: testIdentity,
        port: wrappedPort,
        projectId: exampleProjectId('project-1'),
        filesystem: async (checkout) => context.actorFilesystem(checkout),
      });
      return { ...context, own: own.commitId, featureId: feature?.id ?? '', actors };
    };
    const fetchMain = async (actors: RevisionActors) =>
      run<SyncFetchActorOutput>(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 });

    it('should merge another checkout’s diverged clean branch on fetch, re-head it and owe a push (D87)', async () => {
      const context = await linkedDivergence({ 'feature.ts': 'mine\n' });

      const fetched = await fetchMain(context.actors);

      const head = await context.port.readRef('feature');
      expect(head).not.toBe(context.own);
      const landed = await context.port.readRevision(revisionId(head ?? ''));
      expect(landed?.parents).toEqual([context.own, context.remote]);
      expect(fetched.advanced).toContainEqual({
        branch: 'feature',
        checkoutId: context.featureId,
        revisionId: head,
        treeId: expect.any(String) as string,
      });
      expect(fetched.merged).toEqual(['feature']);
      expect(fetched.conflicts).toBeUndefined();
      expect(fetched.branches).toContainEqual({ name: 'feature', head, onRemote: true });
    }, 30_000);

    it('should report a branch only this device has as not on the remote (D93)', async () => {
      const context = await linkedDivergence({ 'feature.ts': 'mine\n' });
      await context.port.updateRef({
        name: 'refs/heads/local-only',
        expectedHead: undefined,
        head: revisionId(context.own),
      });

      const fetched = await fetchMain(context.actors);

      expect(fetched.branches).toContainEqual({ name: 'local-only', head: context.own, onRemote: false });
    }, 30_000);

    it('should record an overlapping linked divergence on its conflict line and announce it once (D87)', async () => {
      const context = await linkedDivergence({ 'main.ts': 'mine\n' });

      const first = await fetchMain(context.actors);

      expect(await context.port.readRef('feature')).toBe(context.own);
      expect(first.merged).toBeUndefined();
      expect(first.conflicts).toEqual([
        { branch: expect.stringMatching(/^conflicts\/feature\//u) as string, into: 'feature', paths: ['main.ts'] },
      ]);
      const line = first.conflicts?.[0]?.branch ?? '';
      const recorded = await context.port.readRevision(revisionId((await context.port.readRef(line)) ?? ''));
      expect(recorded?.parents.slice(0, 2)).toEqual([context.remote, context.own]);

      /* The same divergence, pulled again, is the conflict already waiting: not news. */
      const second = await fetchMain(context.actors);
      expect(second.conflicts).toBeUndefined();
      expect(await context.port.readRef(line)).toBe(recorded?.id);
    }, 30_000);

    it('should leave a leased linked branch where it is (D87, rule 9)', async () => {
      const context = await linkedDivergence({ 'feature.ts': 'mine\n' });
      await run(context.actors.turn.writeLease, {
        key: {
          runId: exampleRunId('run-1'),
          turnId: exampleTurnId('turn-1'),
          chatId: exampleChatId('chat-1'),
          attempt: 0,
        },
        checkoutId: context.featureId,
        headRevisionId: undefined,
      });

      const fetched = await fetchMain(context.actors);

      expect(await context.port.readRef('feature')).toBe(context.own);
      expect(fetched).not.toHaveProperty('merged');
      expect(fetched).not.toHaveProperty('conflicts');
      expect(fetched.advanced).toBeUndefined();
    }, 30_000);
  });
}

describe('checkout fence cancellation', () => {
  it('keeps a later waiter behind the active owner when the middle waiter stops', async () => {
    const { actors } = await fixture();
    const { fence } = actors.checkout;
    const owner = (onGranted: () => void) =>
      createActor(
        createMachine({
          invoke: { src: fence, input: { checkoutId: exampleCheckoutId('live') } },
          on: {
            fenceGranted: (_, enq) => {
              enq(onGranted);
              return {};
            },
          },
        }),
      );
    const firstGranted = Promise.withResolvers<void>();
    let thirdGranted = false;
    const first = owner(firstGranted.resolve);
    const second = owner(() => undefined);
    const third = owner(() => {
      thirdGranted = true;
    });
    first.start();
    await firstGranted.promise;
    second.start();
    second.stop();
    third.start();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(thirdGranted).toBe(false);
    first.stop();
    await expect.poll(() => thirdGranted).toBe(true);
    third.stop();
    await actors.settled();
  });
});

for (const actorSet of actorSets) {
  describe.runIf(actorSet.enabled)(`the checkout's compare-and-swap — ${actorSet.name}`, () => {
    /* W0.10, W5 F7: after a live switch to a branch made from `main`, the two
     * heads are equal, so an expected-old swap of `main` used to succeed and
     * land the switched checkout's save on the branch it left. */
    it('should refuse a compare-and-swap on a branch the checkout left', async () => {
      const { port, actors } = await fixture({ 'main.ts': 'base\n' }, (filesystem) => filesystem, {
        actorSet: actorSet.name,
      });
      await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      const commit = async (content: string, parents: readonly string[]) => {
        const receipt = await port.writeRevision({
          parents: parents.map((parent) => revisionId(parent)),
          tree: new ImmutableRevisionTree([['main.ts', content]]),
          provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 8, 25) },
          summary: { generated: content },
        });
        return revisionId(receipt.commitId);
      };
      const base = await commit('base\n', []);
      await port.updateRef({ name: 'main', expectedHead: undefined, head: base });
      await port.updateRef({ name: 'feature', expectedHead: undefined, head: base });
      await port.setHead(revisionBranchName('feature'));
      const next = await commit('next\n', [base]);

      await expect(
        run(actors.checkout.casHead, {
          checkoutId: exampleCheckoutId('live'),
          branch: 'main',
          expectedHead: base,
          head: next,
        }),
      ).resolves.toMatchObject({ status: 'conflicted' });
      expect(await port.readRef('main')).toBe(base);
      await actors.settled();
    }, 30_000);
  });
}

describe('independent sync record failures', () => {
  it('pushes history and a second chat when the first chat cannot be prepared', async () => {
    const context = await fixture({
      'main.ts': 'base\n',
      '.tau/chats/chat-one/chat.json': '{"name":"one"}',
      '.tau/chats/chat-one/events.jsonl': 'one\n',
      '.tau/chats/chat-two/chat.json': '{"name":"two"}',
      '.tau/chats/chat-two/events.jsonl': 'two\n',
    });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const tree = await captureRevisionTree(context.filesystem, { exclude: (path) => !classify(path).versioned });
    const mainReceipt = await context.port.writeRevision({
      parents: [],
      tree,
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 8, 13) },
      summary: { generated: 'Main' },
    });
    const main = revisionId(mainReceipt.commitId);
    await context.port.updateRef({ name: 'main', expectedHead: undefined, head: main });
    await context.port.setHead(revisionBranchName('main'));
    const pushes: string[][] = [];
    const isolatedPort: RevisionPort = {
      ...context.port,
      writeRevision: async (input) => {
        if (input.summary.generated === 'Chat chat-one') {
          throw new Error('chat-one preparation failed');
        }
        return context.port.writeRevision(input);
      },
      push: async (input) => {
        pushes.push(input.refs.map((ref) => ref.name));
        return {
          refs: await Promise.all(
            input.refs.map(
              async (ref) =>
                ({
                  name: ref.name,
                  status: 'updated',
                  head: await context.port.readRef(ref.name),
                }) as const,
            ),
          ),
        };
      },
    };
    const actors = createRevisionActors({
      identity: testIdentity,
      port: isolatedPort,
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
      deviceId: () => exampleHostDeviceId('device-one'),
    });

    const result = await run<{
      refs: ReadonlyArray<{ name: string; status: string; reason?: string }>;
    }>(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} });
    expect(pushes).toContainEqual(['refs/heads/main']);
    expect(pushes).toContainEqual(['refs/tau/chats/chat-two']);
    expect(pushes).not.toContainEqual(['refs/tau/chats/chat-one']);
    expect(result.refs).toContainEqual(
      expect.objectContaining({
        name: 'refs/tau/chats/chat-one',
        status: 'rejected',
        reason: 'chat-one preparation failed',
      }),
    );
    expect(result.refs).toContainEqual(expect.objectContaining({ name: 'refs/tau/chats/chat-two', status: 'updated' }));
  }, 30_000);

  /** A project on `main` holding two chats, and actors over a port whose `push` the row answers. */
  const twoChatProject = async (
    answer: (input: Parameters<RevisionPort['push']>[0]) => Promise<Awaited<ReturnType<RevisionPort['push']>>>,
    wrap: (port: RevisionPort) => Partial<RevisionPort> = () => ({}),
    chatIds: readonly string[] = ['chat-one', 'chat-two'],
  ) => {
    const context = await fixture({
      'main.ts': 'base\n',
      ...Object.fromEntries(
        chatIds.flatMap((id) => [
          [`.tau/chats/${id}/chat.json`, `{"name":"${id}"}`],
          [`.tau/chats/${id}/events.jsonl`, `${id}\n`],
        ]),
      ),
    });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const tree = await captureRevisionTree(context.filesystem, { exclude: (path) => !classify(path).versioned });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree,
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 8, 13) },
      summary: { generated: 'Main' },
    });
    await context.port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(receipt.commitId) });
    await context.port.setHead(revisionBranchName('main'));
    const pushes: Array<Readonly<{ refs: readonly string[]; atomic: boolean }>> = [];
    const port: RevisionPort = {
      ...context.port,
      push: async (input) => {
        pushes.push({ refs: input.refs.map((ref) => ref.name), atomic: input.atomic === true });
        return answer(input);
      },
      ...wrap(context.port),
    };
    const actors = createRevisionActors({
      identity: testIdentity,
      port,
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
      deviceId: () => exampleHostDeviceId('device-one'),
    });
    return { ...context, pushes, actors };
  };

  /* W13c: N chats were N pushes, each its own advertisement; the record set is one non-atomic push now. */
  it('offers every record ref in one non-atomic push beside the atomic history push', async () => {
    const { pushes, actors, port } = await twoChatProject(async (input) => ({
      refs: await Promise.all(
        input.refs.map(
          async (ref) => ({ name: ref.name, status: 'updated', head: await port.readRef(ref.name) }) as const,
        ),
      ),
    }));

    const result = await run<{
      refs: ReadonlyArray<{ name: string; status: string }>;
    }>(actors.sync.push, {
      remote: 'tau',
      branch: 'main',
      leases: {},
    });
    expect(pushes).toEqual([
      { refs: ['refs/heads/main'], atomic: true },
      { refs: ['refs/tau/chats/chat-one', 'refs/tau/chats/chat-two'], atomic: false },
    ]);
    expect(result.refs.map((entry) => [entry.name, entry.status])).toEqual([
      ['refs/heads/main', 'updated'],
      ['refs/tau/chats/chat-one', 'updated'],
      ['refs/tau/chats/chat-two', 'updated'],
    ]);
  }, 30_000);

  /* The Tau Hosted Remote's `pre-receive` refuses a push whole: one refused chat must fail only itself. */
  it('re-offers each record alone when the record push was refused whole', async () => {
    const refusal = 'Tau: refused refs/tau/chats/chat-one — it rewrites events/x.jsonl';
    const { pushes, actors, port } = await twoChatProject(
      async (input) => ({
        refs: await Promise.all(
          input.refs.map(async (ref) =>
            input.refs.length > 1 && ref.name.startsWith('refs/tau/')
              ? ({ name: ref.name, status: 'rejected', head: undefined, reason: 'pre-receive hook declined' } as const)
              : ref.name === 'refs/tau/chats/chat-one'
                ? ({ name: ref.name, status: 'rejected', head: undefined, reason: refusal } as const)
                : ({ name: ref.name, status: 'updated', head: await port.readRef(ref.name) } as const),
          ),
        ),
      }),
      () => ({ listRemoteRefs: async () => [] }),
    );

    const result = await run<{
      refs: ReadonlyArray<{ name: string; status: string; reason?: string }>;
    }>(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} });
    expect(pushes.map((push) => push.refs)).toEqual([
      ['refs/heads/main'],
      ['refs/tau/chats/chat-one', 'refs/tau/chats/chat-two'],
      ['refs/tau/chats/chat-one'],
      ['refs/tau/chats/chat-two'],
    ]);
    expect(result.refs).toContainEqual(
      expect.objectContaining({ name: 'refs/tau/chats/chat-one', status: 'rejected', reason: refusal }),
    );
    expect(result.refs).toContainEqual(expect.objectContaining({ name: 'refs/tau/chats/chat-two', status: 'updated' }));
  }, 30_000);

  /* W13d: a 429 is the whole push's; offering each record alone would spend N more requests on the same limit. */
  it('stops at a rate-limited record push instead of offering each record alone', async () => {
    const limited = new RevisionPortError('REMOTE_UNAVAILABLE', 'Too many requests; retry shortly.', {
      retryAfterMilliseconds: 20_000,
    });
    const { pushes, actors, port } = await twoChatProject(async (input) => {
      if (input.refs.length > 1) {
        throw limited;
      }
      return {
        refs: await Promise.all(
          input.refs.map(
            async (ref) => ({ name: ref.name, status: 'updated', head: await port.readRef(ref.name) }) as const,
          ),
        ),
      };
    });

    await expect(run(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} })).rejects.toBe(limited);
    expect(pushes.map((push) => push.refs)).toEqual([
      ['refs/heads/main'],
      ['refs/tau/chats/chat-one', 'refs/tau/chats/chat-two'],
    ]);
  }, 30_000);

  /*
   * W13c chat-ref C (b): a replay that finds nothing new offered the unchanged
   * local chain again, and the remote refused it on every sync. The remote
   * already holds every byte, so this device takes its head and pushes nothing.
   */
  it('pushes nothing after a replay that has nothing new, and follows the fetched head', async () => {
    const chatRef = 'refs/tau/chats/chat-one';
    const tracking = 'refs/remotes/tau/tau/chats/chat-one';
    const remote: { head?: RevisionId } = {};
    const { pushes, actors, port, filesystem } = await twoChatProject(
      async (input) => ({
        refs: await Promise.all(
          input.refs.map(async (ref) =>
            ref.name === chatRef
              ? ({
                  name: ref.name,
                  status: 'rejected',
                  head: undefined,
                  reason: 'Tau: refused — it does not fast-forward',
                } as const)
              : ({ name: ref.name, status: 'updated', head: await port.readRef(ref.name) } as const),
          ),
        ),
      }),
      (inner) => ({
        listRemoteRefs: async () => [{ name: chatRef, head: remote.head! }],
        fetch: async () => {
          await inner.updateRef({ name: tracking, expectedHead: undefined, head: remote.head! });
          return { refs: [{ name: tracking, head: remote.head! }] };
        },
      }),
      ['chat-one'],
    );
    /* The same bytes on a chain the remote holds and this device never wrote,
     * under the record device this host names its segment by (EQ10(a)). */
    await ownRecordDevice(filesystem, recorderDevice);
    const own = await writeChatRef({
      port,
      filesystem,
      deviceId: exampleRecordDeviceId(recorderDevice),
      chatId: exampleChatId('chat-one'),
      syncChats: true,
      ...recordedBy('ada'),
      now: 1,
    });
    const remoteReceipt = await port.writeRevision({
      parents: [],
      tree: (await port.readTree(own.head!))!,
      largeObjects: false,
      provenance: { source: 'user', ...recordedBy('grace'), createdAt: 2 },
      summary: { generated: 'Chat chat-one' },
    });
    remote.head = revisionId(remoteReceipt.commitId);
    const remoteHead = remote.head;

    const result = await run<{
      refs: ReadonlyArray<{ name: string; status: string; head?: string }>;
    }>(actors.sync.push, {
      remote: 'tau',
      branch: 'main',
      leases: { [chatRef]: remoteHead },
    });
    expect(pushes.filter((push) => push.refs.includes(chatRef))).toHaveLength(1);
    expect(result.refs).toContainEqual({ name: chatRef, status: 'upToDate', head: remoteHead });
    expect(await port.readRef(chatRef)).toBe(remoteHead);
  }, 30_000);

  /* Lane E2's two-client row 3 found this on the wire: every refusal class
   * rendered *Sync now*, because a whole-push throw was flattened here into
   * per-ref `rejected` outcomes, and the scheduler read those as a ref refusal.
   * The throw is the scheduler's to classify (its R5 path). */
  it('lets a whole-push refusal reach the scheduler with its code, instead of flattening it per ref', async () => {
    const context = await fixture({ 'main.ts': 'base\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const tree = await captureRevisionTree(context.filesystem, { exclude: (path) => !classify(path).versioned });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree,
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 8, 13) },
      summary: { generated: 'Main' },
    });
    await context.port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(receipt.commitId) });
    await context.port.setHead(revisionBranchName('main'));
    const refusing: RevisionPort = {
      ...context.port,
      push: async () => {
        throw new RevisionPortError('REMOTE_NOT_ENTITLED', 'Syncing files to the cloud is a paid plan feature.');
      },
    };
    const actors = createRevisionActors({
      identity: testIdentity,
      port: refusing,
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
      deviceId: () => exampleHostDeviceId('device-one'),
    });

    await expect(run(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} })).rejects.toMatchObject({
      code: 'REMOTE_NOT_ENTITLED',
      message: 'Syncing files to the cloud is a paid plan feature.',
    });
  }, 30_000);

  it('keeps a server’s per-ref refusal per ref, so records still push beside it', async () => {
    const context = await fixture({ 'main.ts': 'base\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const tree = await captureRevisionTree(context.filesystem, { exclude: (path) => !classify(path).versioned });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree,
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 8, 13) },
      summary: { generated: 'Main' },
    });
    await context.port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(receipt.commitId) });
    await context.port.setHead(revisionBranchName('main'));
    const refusing: RevisionPort = {
      ...context.port,
      push: async () => {
        throw new RevisionPortError('REMOTE_REJECTED', 'Tau: refused refs/heads/main — it does not fast-forward 1a2b');
      },
    };
    const actors = createRevisionActors({
      identity: testIdentity,
      port: refusing,
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
      deviceId: () => exampleHostDeviceId('device-one'),
    });

    const result = await run<{
      refs: ReadonlyArray<{ name: string; status: string; reason?: string }>;
    }>(actors.sync.push, { remote: 'tau', branch: 'main', leases: {} });
    expect(result.refs).toContainEqual(
      expect.objectContaining({
        name: 'refs/heads/main',
        status: 'rejected',
        reason: 'Tau: refused refs/heads/main — it does not fast-forward 1a2b',
      }),
    );
  }, 30_000);

  it('drains a delayed valid projection before reporting a sibling record failure', async () => {
    const delayed = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const context = await fixture({ 'tau.json': '{"syncChats":true}\n' });
    const projecting = Object.assign(Object.create(context.filesystem) as RevisionFileSystem, {
      writeFile: async (path: string, content: Parameters<RevisionFileSystem['writeFile']>[1]) => {
        if (path.endsWith('/broken/chat.json')) {
          throw new Error('broken chat cannot be written');
        }
        if (path.endsWith('/valid/events/device-a.jsonl')) {
          started.resolve();
          await delayed.promise;
        }
        return context.filesystem.writeFile(path, content);
      },
    });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const record = async (id: string, tree: ImmutableRevisionTree) => {
      const receipt = await context.port.writeRevision({
        parents: [],
        tree,
        provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
        summary: { generated: `Chat ${id}` },
      });
      return { name: `refs/remotes/tau/tau/chats/${id}`, head: revisionId(receipt.commitId) };
    };
    const references = await Promise.all([
      record('broken', new ImmutableRevisionTree([['chat.json', '{"name":"Broken"}']])),
      record('valid', new ImmutableRevisionTree([['events/device-a.jsonl', '{"sequence":0}\n']])),
    ]);
    const remote: RevisionPort = {
      ...context.port,
      listRemoteRefs: async () =>
        references.map((ref) => ({ name: ref.name.replace('refs/remotes/tau/', 'refs/'), head: ref.head })),
      fetch: async () => ({ refs: references }),
    };
    const actors = createRevisionActors({
      identity: testIdentity,
      port: remote,
      projectId: exampleProjectId('project-1'),
      filesystem: () => projecting,
      deviceId: () => exampleHostDeviceId('device-b'),
    });

    let settled = false;
    const fetching = (async () => {
      const fetched = await run<SyncFetchActorOutput>(actors.sync.fetch, {
        remote: 'tau',
        branch: 'main',
        deadlineMilliseconds: 10_000,
      });
      expect(fetched.recordProjection).toBeDefined();
      const result = await run<SyncProjectRecordsActorOutput>(actors.sync.projectRecords, fetched.recordProjection);
      settled = true;
      return result;
    })();
    await started.promise;
    await Promise.resolve();
    expect(settled).toBe(false);
    delayed.resolve();
    const result = await fetching;
    expect(result.records).toEqual([
      expect.objectContaining({ name: 'refs/tau/chats/broken', status: 'rejected' }),
      expect.objectContaining({ name: 'refs/tau/chats/valid', status: 'updated' }),
    ]);
    expect(await context.filesystem.readFile('.tau/chats/valid/events/device-a.jsonl', 'utf8')).toBe(
      '{"sequence":0}\n',
    );
  }, 30_000);

  /* RV-W7 #11: two hosts sharing a record device (a copied `.git`) would each owe the other's refusal forever. */
  it('moves a log the remote refuses as a rewrite to a new record device, and offers it there', async () => {
    const { pushes, actors, port, filesystem } = await twoChatProject(
      async (input) => ({
        refs: await Promise.all(
          input.refs.map(async (ref) =>
            ref.name === refused
              ? ({
                  name: ref.name,
                  status: 'rejected',
                  head: undefined,
                  reason: `Tau: refused ${ref.name} — it does not fast-forward 1234; fetch and merge first.`,
                } as const)
              : ({ name: ref.name, status: 'updated', head: await port.readRef(ref.name) } as const),
          ),
        ),
      }),
      () => ({}),
      [],
    );
    /* This host's log for its unattributed form, written before the push. */
    const log = createOpsLog({ port, recordsFileSystem: async () => filesystem, now: () => 1, identity: testIdentity });
    await log.append(undefined, { v: 1, ref: 'refs/heads/main', to: 'r1', kind: 'save', actor: 'tau-host', at: 1 });
    const refused = opsRefName(await log.deviceFor(undefined));

    const result = await run<{
      refs: ReadonlyArray<{ name: string; status: string }>;
    }>(actors.sync.push, {
      remote: 'tau',
      branch: 'main',
      leases: {},
    });

    const stored = JSON.parse(await filesystem.readFile('.git/ops-devices.json', 'utf8')) as {
      devices: Record<string, string>;
      retired: string[];
    };
    const successor = opsRefName(stored.devices['host'] ?? '');
    expect(successor).not.toBe(refused);
    expect(stored.retired).toEqual([refused.slice('refs/tau/ops/'.length)]);
    expect(pushes.at(-1)).toEqual({ refs: [successor], atomic: false });
    expect(result.refs).toContainEqual(expect.objectContaining({ name: successor, status: 'updated' }));
    expect(result.refs.map((entry) => entry.name)).not.toContain(refused);
  }, 30_000);

  it('bounds optional chat projection to 16 refs while preserving every per-ref outcome', async () => {
    const context = await fixture({});
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['events/device-a.jsonl', '{"sequence":0}\n']]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Chat records' },
    });
    const references = Array.from({ length: 20 }, (_, index) => ({
      name: `refs/remotes/tau/tau/chats/chat-${String(index)}`,
      head: revisionId(receipt.commitId),
    }));
    const release = Promise.withResolvers<void>();
    let active = 0;
    let peak = 0;
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        readTree: async (head) => {
          active++;
          peak = Math.max(peak, active);
          try {
            await release.promise;
            return await context.port.readTree(head);
          } finally {
            active--;
          }
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
      deviceId: () => exampleHostDeviceId('device-b'),
    });
    const pending = run<SyncProjectRecordsActorOutput>(actors.sync.projectRecords, {
      remote: 'tau',
      fetchRefs: [],
      refs: references,
      syncChats: true,
      syncLargeExports: false,
    });
    try {
      await vi.waitFor(() => {
        expect(active).toBe(16);
      });
      expect(peak).toBe(16);
    } finally {
      release.resolve();
    }
    const result = await pending;
    expect(peak).toBeLessThanOrEqual(16);
    expect(result.chats).toBe('ready');
    expect(result.records).toHaveLength(20);
    expect(result.records.every((record) => record.status === 'updated')).toBe(true);
    expect(await context.filesystem.readFile('.tau/chats/chat-19/events/device-a.jsonl', 'utf8')).toBe(
      '{"sequence":0}\n',
    );
  }, 30_000);

  /* SP2h review: a projection stopped once a chat's files were written still announces it; the next pull finds the
   * chat current and would announce nothing, leaving the page's chat list without it. */
  it('announces a chat whose files were written before its projection stopped', async () => {
    const context = await fixture({ 'tau.json': '{"syncChats":true}\n' });
    const writing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const projecting = Object.assign(Object.create(context.filesystem) as RevisionFileSystem, {
      writeFile: async (path: string, content: Parameters<RevisionFileSystem['writeFile']>[1]) => {
        await context.filesystem.writeFile(path, content);
        if (path.endsWith('/talk/events/device-a.jsonl')) {
          writing.resolve();
          await release.promise;
        }
      },
    });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['events/device-a.jsonl', '{"sequence":0}\n']]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Chat talk' },
    });
    const fetchedRef = { name: 'refs/remotes/tau/tau/chats/talk', head: revisionId(receipt.commitId) };
    await context.port.updateRef({ name: fetchedRef.name, expectedHead: undefined, head: fetchedRef.head });
    const projected: string[][] = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: context.port,
      projectId: exampleProjectId('project-1'),
      filesystem: () => projecting,
      deviceId: () => exampleHostDeviceId('device-b'),
      onChatsProjected: (chatIds) => projected.push([...chatIds]),
    });

    const stopped = createActor(actors.sync.projectRecords, {
      input: { remote: 'tau', fetchRefs: [], refs: [fetchedRef], syncChats: true, syncLargeExports: false },
    });
    stopped.start();
    await writing.promise;
    stopped.stop();
    release.resolve();

    await vi.waitFor(() => {
      expect(projected).toEqual([['talk']]);
    });
    expect(await context.filesystem.readFile('.tau/chats/talk/events/device-a.jsonl', 'utf8')).toBe('{"sequence":0}\n');
  }, 30_000);

  /* RV-W7 #5: a record conflict still wrote the other device's log, and the page has to hear of it. */
  it('announces a chat whose record conflicted, because its segments were still written', async () => {
    const context = await fixture({ '.tau/chats/talk/chat.json': '{"name":"Local name"}' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([
        ['chat.json', '{"name":"Remote name"}'],
        ['events/device-a.jsonl', '{"sequence":0}\n'],
      ]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Chat talk' },
    });
    const fetchedRef = { name: 'refs/remotes/tau/tau/chats/talk', head: revisionId(receipt.commitId) };
    await context.port.updateRef({ name: fetchedRef.name, expectedHead: undefined, head: fetchedRef.head });
    const projected: string[][] = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => [{ name: 'refs/tau/chats/talk', head: fetchedRef.head }],
        fetch: async () => ({ refs: [fetchedRef] }),
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
      deviceId: () => exampleHostDeviceId('device-b'),
      onChatsProjected: (chatIds) => projected.push([...chatIds]),
    });

    const fetched = await run<SyncFetchActorOutput>(actors.sync.fetch, {
      remote: 'tau',
      branch: 'main',
      deadlineMilliseconds: 10_000,
    });
    const result = await run<SyncProjectRecordsActorOutput>(actors.sync.projectRecords, fetched.recordProjection);

    expect(result.records).toContainEqual(expect.objectContaining({ name: 'refs/tau/chats/talk', status: 'rejected' }));
    expect(await context.filesystem.readFile('.tau/chats/talk/events/device-a.jsonl', 'utf8')).toBe('{"sequence":0}\n');
    expect(projected).toEqual([['talk']]);
  }, 30_000);

  /* RV-W7 #1: operation logs are pushed, never pulled. */
  it('never asks the remote for another device’s operation log', async () => {
    const context = await fixture({ 'main.ts': 'base\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', 'base\n']]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Main' },
    });
    const head = revisionId(receipt.commitId);
    const requested: Array<readonly string[] | undefined> = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => [
          { name: 'refs/heads/main', head },
          { name: 'refs/tau/ops/0f0e0d0c-0b0a-4908-8706-050403020100', head },
        ],
        fetch: async (input) => {
          requested.push(input.refs);
          return { refs: [] };
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
    });

    await run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 });

    expect(requested).toEqual([['refs/heads/main']]);
  }, 30_000);

  it.each([
    { name: 'default preference', localManifest: '{}\n', remotePreference: false },
    { name: 'local export sync', localManifest: '{"syncLargeExports":true}\n', remotePreference: false },
    { name: 'fetched export sync preference', localManifest: undefined, remotePreference: true },
  ])(
    'should exclude candidate refs from ordinary fetch with $name',
    async ({ localManifest, remotePreference }) => {
      const context = await fixture(localManifest === undefined ? {} : { 'tau.json': localManifest });
      await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      const receipt = await context.port.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree(remotePreference ? [['tau.json', '{"syncLargeExports":true}\n']] : []),
        provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
        summary: { generated: 'Main' },
      });
      const head = revisionId(receipt.commitId);
      const candidate = 'refs/tau/artifacts/geospec-candidates';
      const evidence = 'refs/tau/evidence/exports';
      const unrelated = 'refs/tau/artifacts/other';
      const requested: Array<readonly string[] | undefined> = [];
      const actors = createRevisionActors({
        identity: testIdentity,
        port: {
          ...context.port,
          listRemoteRefs: async () => [
            { name: 'refs/heads/main', head },
            { name: candidate, head },
            { name: `${candidate}/device-a`, head },
            { name: 'refs/remotes/tau/tau/artifacts/geospec-candidates', head },
            { name: `refs/remotes/tau/tau/artifacts/geospec-candidates/device-b`, head },
            { name: unrelated, head },
            { name: evidence, head },
          ],
          fetch: async (input) => {
            requested.push(input.refs);
            if (input.refs?.includes('refs/heads/main')) {
              await context.port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head });
            }
            return { refs: [] };
          },
        },
        projectId: exampleProjectId('project-1'),
        filesystem: () => context.filesystem,
      });

      const fetched = await run<SyncFetchActorOutput>(actors.sync.fetch, {
        remote: 'tau',
        branch: 'main',
        deadlineMilliseconds: 10_000,
      });
      await run(actors.sync.projectRecords, fetched.recordProjection);

      expect(requested).toEqual(
        remotePreference
          ? [['refs/heads/main', unrelated], [evidence]]
          : [['refs/heads/main', unrelated], ...(localManifest === '{"syncLargeExports":true}\n' ? [[evidence]] : [])],
      );
    },
    30_000,
  );

  /* W13d: this device's own push, echoed back by the stream, brings nothing new. */
  it('hydrates matching tracking tips once per session, retries failure, and then skips unchanged echoes', async () => {
    const context = await fixture({ 'main.ts': 'base\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', 'base\n']]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Main' },
    });
    const head = revisionId(receipt.commitId);
    await context.port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head });
    await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
    let advertisedHead = head;
    let failNext = true;
    const requested: Array<readonly string[] | undefined> = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => [{ name: 'refs/heads/main', head: advertisedHead }],
        fetch: async (input) => {
          requested.push(input.refs);
          if (failNext) {
            failNext = false;
            throw new RevisionPortError('INVALID_TRANSPORT', 'LFS transfer failed.');
          }
          return { refs: [] };
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
    });

    await expect(
      run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 }),
    ).rejects.toThrow('LFS transfer failed');
    await run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 });
    expect(requested).toEqual([['refs/heads/main'], ['refs/heads/main']]);
    await run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 });
    expect(requested).toHaveLength(2);

    /* The same name and tips on a changed destination are not that proof. */
    await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-2.git' });
    await run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 });
    expect(requested).toHaveLength(3);

    /* A failed new transfer invalidates even the former successful proof. */
    advertisedHead = revisionId('0'.repeat(39) + '1');
    failNext = true;
    await expect(
      run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 }),
    ).rejects.toThrow('LFS transfer failed');
    advertisedHead = head;
    await run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 });
    expect(requested).toHaveLength(5);
    await run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 });
    expect(requested).toHaveLength(5);
  }, 30_000);

  /* R5: a fresh device learns the export preference from the manifest alone, not the whole tree. */
  it('reads only the fetched manifest to learn a fresh device’s export preference', async () => {
    const context = await fixture({});
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([
        ['tau.json', '{"syncLargeExports":true}\n'],
        ['main.ts', 'base\n'],
        ['parts/a.step', 'solid a\n'],
      ]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Main' },
    });
    const head = revisionId(receipt.commitId);
    await context.port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head });
    const reads: Array<readonly string[] | undefined> = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        readTree: async (id, options) => {
          reads.push(options?.paths);
          return context.port.readTree(id, options);
        },
        listRemoteRefs: async () => [
          { name: 'refs/heads/main', head },
          { name: 'refs/tau/evidence/exports', head },
        ],
        fetch: async () => ({ refs: [] }),
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
    });

    const fetched = await run<SyncFetchActorOutput>(actors.sync.fetch, {
      remote: 'tau',
      branch: 'main',
      deadlineMilliseconds: 10_000,
    });

    expect(fetched.recordProjection?.syncLargeExports).toBe(true);
    expect(reads).toStrictEqual([['tau.json']]);
  }, 30_000);

  /* R4: the connect-time fetch takes what the opening pull would, and that pull then fetches nothing. */
  it('fetches only the authored refs on connect, and the opening pull does not fetch them again', async () => {
    const context = await fixture({ 'main.ts': 'base\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', 'base\n']]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Main' },
    });
    const head = revisionId(receipt.commitId);
    await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
    const advertised = [
      { name: 'refs/heads/main', head },
      { name: 'refs/heads/feature', head },
      { name: 'refs/tags/v1', head },
      { name: 'refs/tau/ops/device-b', head },
      { name: 'refs/tau/chats/c1', head },
      { name: 'refs/tau/evidence/exports', head },
      { name: 'refs/tau/artifacts/geospec-candidates/device-b', head },
    ];
    const authored = ['refs/heads/main', 'refs/heads/feature', 'refs/tags/v1'];
    let listings = 0;
    const requested: Array<readonly string[] | undefined> = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => {
          listings += 1;
          return advertised;
        },
        fetch: async (input) => {
          requested.push(input.refs);
          await Promise.all(
            (input.refs ?? []).map(async (name) =>
              context.port.updateRef({
                name: remoteTrackingRef('tau', name),
                expectedHead: await context.port.readRef(remoteTrackingRef('tau', name)),
                head,
              }),
            ),
          );
          return { refs: [] };
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
    });

    await run(actors.remote.initialSync, { remote: 'tau', branch: 'main' });
    expect(requested).toEqual([authored]);

    const fetched = await run<SyncFetchActorOutput>(actors.sync.fetch, {
      remote: 'tau',
      branch: 'main',
      deadlineMilliseconds: 10_000,
    });
    /* The opening pull still reads the remote once, for its leases, and fetches nothing. */
    expect(listings).toBe(2);
    expect(requested).toEqual([authored]);
    /* The chat still arrives: the record projection asks for it by name. */
    expect(fetched.recordProjection?.fetchRefs).toEqual(['refs/tau/chats/c1']);
    await run(actors.sync.projectRecords, fetched.recordProjection);
    expect(requested).toEqual([authored, ['refs/tau/chats/c1']]);
    /* Another device's operation log never comes down. */
    expect(requested.flat()).not.toContain('refs/tau/ops/device-b');
  }, 30_000);

  /* SP2h: chats project while the apply writes only when the manifest it writes agrees with the one on disk. */
  it.each([
    { remoteManifest: '{"syncChats":true}\n', beside: true },
    { remoteManifest: '{"syncChats":false}\n', beside: false },
  ])(
    'lets records run beside a fast-forward when its manifest agrees: $remoteManifest',
    async ({ remoteManifest, beside }) => {
      const context = await fixture({ 'tau.json': '{"syncChats":true}\n' });
      await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      const receipt = await context.port.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree([
          ['tau.json', remoteManifest],
          ['main.ts', 'base\n'],
        ]),
        provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
        summary: { generated: 'Main' },
      });
      const head = revisionId(receipt.commitId);
      await context.port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head });
      const actors = createRevisionActors({
        identity: testIdentity,
        port: {
          ...context.port,
          listRemoteRefs: async () => [
            { name: 'refs/heads/main', head },
            { name: 'refs/tau/chats/c1', head },
          ],
          fetch: async () => ({ refs: [] }),
        },
        projectId: exampleProjectId('project-1'),
        filesystem: () => context.filesystem,
      });

      const fetched = await run<SyncFetchActorOutput>(actors.sync.fetch, {
        remote: 'tau',
        branch: 'main',
        deadlineMilliseconds: 10_000,
      });

      expect(fetched.integration).toBe('fastForward');
      expect(fetched.recordProjection?.besideApply).toBe(beside ? true : undefined);
    },
    30_000,
  );

  /* SP2h: beside the apply, the checkout's `tau.json` may be mid-write; the fetch's reading of the applied one decides. */
  it('projects records beside the apply on the fetch’s chat preference, not the checkout’s', async () => {
    const context = await fixture({ 'tau.json': '{"syncChats":true}\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const requested: Array<readonly string[] | undefined> = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        fetch: async (input) => {
          requested.push(input.refs);
          return { refs: [] };
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
      deviceId: () => exampleHostDeviceId('device-b'),
    });

    const result = await run<SyncProjectRecordsActorOutput>(actors.sync.projectRecords, {
      remote: 'tau',
      fetchRefs: ['refs/tau/chats/c1'],
      refs: [{ name: 'refs/remotes/tau/tau/chats/c1', head: revisionId('a'.repeat(40)) }],
      syncChats: false,
      syncLargeExports: false,
      besideApply: true,
    });

    expect(requested).toEqual([]);
    expect(result).toEqual({ records: [], chats: 'disabled' });
  }, 30_000);

  /* R6: `validate`'s listing is the connect-time fetch's advertisement, for the same destination only. */
  it('hands validate’s listing to the connect-time fetch, and lists again for a changed destination', async () => {
    const context = await fixture({ 'main.ts': 'base\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', 'base\n']]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Main' },
    });
    const head = revisionId(receipt.commitId);
    await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
    const listings: Array<readonly RemoteRef[]> = [];
    const handed: Array<readonly RemoteRef[] | undefined> = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => {
          const listed = Object.freeze([{ name: 'refs/heads/main', head }]);
          listings.push(listed);
          return listed;
        },
        fetch: async (input) => {
          handed.push(input.advertised);
          return { refs: [] };
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
    });

    await run(actors.remote.validate, { remote: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
    await run(actors.remote.initialSync, { remote: 'tau', branch: 'main' });
    expect(listings).toHaveLength(1);
    expect(handed).toHaveLength(1);
    expect(handed[0]).toBe(listings[0]);

    /* Taken once: a second connect-time fetch lists for itself. */
    await run(actors.remote.initialSync, { remote: 'tau', branch: 'main' });
    expect(listings).toHaveLength(2);
    expect(handed[1]).toBe(listings[1]);

    /* A destination re-pointed after `validate` read it is not the one it listed. */
    await run(actors.remote.validate, { remote: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
    await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-2.git' });
    await run(actors.remote.initialSync, { remote: 'tau', branch: 'main' });
    expect(listings).toHaveLength(4);
    expect(handed[2]).toBe(listings[3]);

    /* The pull hands its own listing to its fetch too. */
    await run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 });
    expect(handed.at(-1)).toBe(listings.at(-1));
  }, 30_000);

  /*
   * Leftover state: an earlier open that never finished left some of the remote's files on this device, and a cut
   * minted them as a root revision before any fetch could name what the open brings. That line shares no history with
   * the remote's, so offering it at connect was refused `[rejected] (non-fast-forward)` and the open failed before the
   * pull that integrates it ever ran. Connect offers only a head that contains the remote's.
   */
  describe('a connect over a branch that does not contain the remote’s', () => {
    const remoteTree = new ImmutableRevisionTree([
      ['main.scad', 'cube(1);\n'],
      ['part.scad', 'sphere(1);\n'],
    ]);
    const connectOver = async (local: Readonly<Record<string, string>>, relation: 'unrelated' | 'behind') => {
      const context = await fixture(local);
      await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      await context.port.setHead(revisionBranchName('main'));
      const remoteReceipt = await context.port.writeRevision({
        parents: [],
        tree: remoteTree,
        provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 10, 1) },
        summary: { generated: 'Remote' },
      });
      const remote = revisionId(remoteReceipt.commitId);
      let minted = 0;
      const write = async (
        parents: readonly RevisionId[],
        tree: ImmutableRevisionTree,
        who: string,
      ): Promise<RevisionId> => {
        minted += 1;
        const receipt = await context.port.writeRevision({
          parents,
          tree,
          provenance: { source: 'user', ...recordedBy(who), createdAt: Date.UTC(2026, 10, 1 + minted) },
          summary: { generated: who },
        });
        return revisionId(receipt.commitId);
      };
      /* Unrelated: a root minted over the leftover files. Behind: the remote's head, which the remote then moved past. */
      const head =
        relation === 'unrelated'
          ? await write([], new ImmutableRevisionTree(Object.entries(local)), 'device-a')
          : remote;
      const tip =
        relation === 'unrelated'
          ? remote
          : await write(
              [remote],
              new ImmutableRevisionTree([
                ...remoteTree.entries().map(({ path, content }) => [path, content] as const),
                ['more.scad', 'cylinder(1);\n'],
              ]),
              'grace',
            );
      await context.port.updateRef({ name: 'main', expectedHead: undefined, head });
      await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
      await context.port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: tip });
      const pushed: RevisionPushInput[] = [];
      const actors = createRevisionActors({
        identity: testIdentity,
        port: {
          ...context.port,
          listRemoteRefs: async () => [{ name: 'refs/heads/main', head: tip }],
          fetch: async () => ({ refs: [] }),
          push: async (input) => {
            pushed.push(input);
            return {
              refs: input.refs.map((ref) => ({
                name: ref.name,
                status: 'rejected',
                head: undefined,
                reason: '[rejected] (non-fast-forward)',
              })),
            };
          },
        },
        projectId: exampleProjectId('project-1'),
        filesystem: () => context.filesystem,
      });
      return { ...context, actors, pushed, head, tip };
    };

    it('gives way to the remote where the leftover line holds only the remote’s own files', async () => {
      const context = await connectOver({ 'main.scad': 'cube(1);\n' }, 'unrelated');

      await expect(run(context.actors.remote.initialSync, { remote: 'tau', branch: 'main' })).resolves.toStrictEqual(
        {},
      );
      expect(context.pushed).toHaveLength(0);
      /* The branch is unborn again, and the leftover line is kept on a host-local ref. */
      expect(await context.port.readRef('main')).toBeUndefined();
      expect(await context.port.readRef(`refs/tau/superseded/${context.head}`)).toBe(context.head);

      /* The opening pull then writes the remote's tree, as on a fresh device. */
      await expect(run(context.actors.sync.fastForward, { remote: 'tau', branch: 'main' })).resolves.toMatchObject({
        checkoutId: exampleCheckoutId('live'),
        revisionId: context.tip,
      });
      expect(await context.port.readRef('main')).toBe(context.tip);
      expect(await context.filesystem.readFile('part.scad', 'utf8')).toBe('sphere(1);\n');
    }, 30_000);

    it('keeps a leftover line with work of its own for the pull to merge, and pushes nothing', async () => {
      const context = await connectOver({ 'main.scad': 'cube(2);\n' }, 'unrelated');

      await expect(run(context.actors.remote.initialSync, { remote: 'tau', branch: 'main' })).resolves.toStrictEqual(
        {},
      );
      expect(context.pushed).toHaveLength(0);
      expect(await context.port.readRef('main')).toBe(context.head);
      expect(await context.port.listRefs('refs/tau/superseded')).toEqual([]);
    }, 30_000);

    it('pushes nothing for a branch the remote has moved past', async () => {
      const context = await connectOver({ 'main.scad': 'cube(1);\n', 'part.scad': 'sphere(1);\n' }, 'behind');

      await expect(run(context.actors.remote.initialSync, { remote: 'tau', branch: 'main' })).resolves.toStrictEqual(
        {},
      );
      expect(context.pushed).toHaveLength(0);
      expect(await context.port.readRef('main')).toBe(context.head);
    }, 30_000);
  });

  /* D11, S9: a connect whose branch the remote already holds at this head pushes nothing, so it costs one `info/refs`. */
  it('pushes nothing at connect when the remote already advertises the branch at this head', async () => {
    const context = await fixture({ 'main.ts': 'base\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', 'base\n']]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Main' },
    });
    const head = revisionId(receipt.commitId);
    await context.port.updateRef({ name: 'main', expectedHead: undefined, head });
    await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
    let remoteHead: RevisionId | undefined = head;
    const pushed: RevisionPushInput[] = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => (remoteHead === undefined ? [] : [{ name: 'refs/heads/main', head: remoteHead }]),
        fetch: async () => ({ refs: [] }),
        push: async (input) => {
          pushed.push(input);
          return { refs: input.refs.map((ref) => ({ name: ref.name, status: 'updated', head })) };
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
    });

    await run(actors.remote.initialSync, { remote: 'tau', branch: 'main' });
    expect(pushed).toHaveLength(0);

    remoteHead = undefined;
    await run(actors.remote.initialSync, { remote: 'tau', branch: 'main' });
    expect(pushed.map((input) => input.refs.map((ref) => ref.name))).toEqual([['refs/heads/main']]);
  }, 30_000);

  /* R6 review: only a validation that finished as the current, unstopped one leaves its listing behind. */
  it('keeps no listing from a stopped or overtaken validation', async () => {
    const context = await fixture({ 'main.ts': 'base\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', 'base\n']]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Main' },
    });
    const head = revisionId(receipt.commitId);
    await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
    const listings: Array<readonly RemoteRef[]> = [];
    const held: Array<PromiseWithResolvers<void>> = [];
    let hold = false;
    const handed: Array<readonly RemoteRef[] | undefined> = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => {
          const listed = Object.freeze([{ name: 'refs/heads/main', head }]);
          listings.push(listed);
          if (hold) {
            const gate = Promise.withResolvers<void>();
            held.push(gate);
            await gate.promise;
          }
          return listed;
        },
        fetch: async (input) => {
          handed.push(input.advertised);
          return { refs: [] };
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
    });
    const input = { remote: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' };
    const waitForListing = async (count: number): Promise<void> => {
      await vi.waitFor(() => {
        expect(listings).toHaveLength(count);
      });
    };

    /* Stopped: its listing lands after the stop and is not kept. */
    hold = true;
    const stopped = createActor(actors.remote.validate, { input });
    stopped.start();
    await waitForListing(1);
    stopped.stop();
    held[0]!.resolve();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    hold = false;
    await run(actors.remote.initialSync, { remote: 'tau', branch: 'main' });
    expect(listings).toHaveLength(2);
    expect(handed.at(-1)).toBe(listings[1]);

    /* Overtaken: the newer validation's listing is the one kept. */
    hold = true;
    const older = createActor(actors.remote.validate, { input });
    older.start();
    await waitForListing(3);
    hold = false;
    await run(actors.remote.validate, input);
    held[1]!.resolve();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    await run(actors.remote.initialSync, { remote: 'tau', branch: 'main' });
    expect(listings).toHaveLength(4);
    expect(handed.at(-1)).toBe(listings[3]);
    older.stop();
  }, 30_000);

  it('forgets the connect-time proof when the connect-time fetch fails', async () => {
    const context = await fixture({ 'main.ts': 'base\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', 'base\n']]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Main' },
    });
    const head = revisionId(receipt.commitId);
    await context.port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head });
    await context.port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });
    let failNext = true;
    const requested: Array<readonly string[] | undefined> = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => [{ name: 'refs/heads/main', head }],
        fetch: async (input) => {
          requested.push(input.refs);
          if (failNext) {
            failNext = false;
            throw new RevisionPortError('INVALID_TRANSPORT', 'LFS transfer failed.');
          }
          return { refs: [] };
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
    });

    await expect(run(actors.remote.initialSync, { remote: 'tau', branch: 'main' })).rejects.toThrow(
      'LFS transfer failed',
    );
    /* The tracking ref already names the tip, but nothing this session proved it hydrated. */
    await run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 });
    expect(requested).toEqual([['refs/heads/main'], ['refs/heads/main']]);
  }, 30_000);

  /* R4 review: the connect no longer writes the evidence tracking ref, so a reconnect's opening pull must still
   * read a record this device already holds as applied, and never move its changed exports aside. */
  it.each([
    { name: 'its own ref names the remote record', local: 'same' },
    { name: 'its own ref recorded on top of the remote record', local: 'ahead' },
  ] as const)(
    'keeps differing local exports on a reconnect when $name',
    async ({ local }) => {
      const context = await fixture({
        'tau.json': '{"syncLargeExports":true}\n',
        'exports/shared.step': 'edited since it was recorded\n',
      });
      await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      const recorded = await context.port.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree([['exports/shared.step', 'recorded output\n']]),
        provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
        summary: { generated: 'Exports' },
      });
      const remoteHead = revisionId(recorded.commitId);
      const ahead =
        local === 'same'
          ? undefined
          : await context.port.writeRevision({
              parents: [remoteHead],
              tree: new ImmutableRevisionTree([['exports/shared.step', 'recorded again\n']]),
              provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 2 },
              summary: { generated: 'Exports again' },
            });
      const localHead = ahead === undefined ? remoteHead : revisionId(ahead.commitId);
      await context.port.updateRef({ name: 'refs/tau/evidence/exports', expectedHead: undefined, head: localHead });
      const actors = createRevisionActors({
        identity: testIdentity,
        port: {
          ...context.port,
          listRemoteRefs: async () => [{ name: 'refs/tau/evidence/exports', head: remoteHead }],
          fetch: async () => ({ refs: [{ name: 'refs/remotes/tau/tau/evidence/exports', head: remoteHead }] }),
        },
        projectId: exampleProjectId('project-1'),
        filesystem: () => context.filesystem,
      });

      const fetched = await run<SyncFetchActorOutput>(actors.sync.fetch, {
        remote: 'tau',
        branch: 'main',
        deadlineMilliseconds: 10_000,
      });
      expect(fetched.recordProjection?.priorEvidenceHead).toBe(remoteHead);
      const projected = await run<SyncProjectRecordsActorOutput>(actors.sync.projectRecords, fetched.recordProjection);

      expect(projected.records).toEqual([{ name: 'refs/tau/evidence/exports', status: 'upToDate', head: remoteHead }]);
      expect(await context.filesystem.readFile('exports/shared.step', 'utf8')).toBe('edited since it was recorded\n');
      expect(await context.filesystem.exists('.tau/artifacts/sync-conflicts')).toBe(false);
    },
    30_000,
  );

  /* SP2h review: a projection stopped after its fetch moved the tracking ref, as a failed apply beside it stops it,
   * leaves the exports owed: the next pull restores them rather than reading the moved tracking ref as applied. */
  it('restores the exports on the next pull after a projection stopped once its fetch had landed', async () => {
    const context = await fixture({ 'tau.json': '{"syncLargeExports":true}\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const recorded = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['exports/part.step', 'recorded output\n']]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Exports' },
    });
    const remoteHead = revisionId(recorded.commitId);
    const tracking = 'refs/remotes/tau/tau/evidence/exports';
    const landed = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let gate: Promise<void> | undefined = release.promise;
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => [{ name: 'refs/tau/evidence/exports', head: remoteHead }],
        fetch: async () => {
          await context.port.updateRef({
            name: tracking,
            expectedHead: await context.port.readRef(tracking),
            head: remoteHead,
          });
          landed.resolve();
          if (gate !== undefined) {
            await gate;
          }
          return { refs: [{ name: tracking, head: remoteHead }] };
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
    });
    const fetchOnce = async () =>
      run<SyncFetchActorOutput>(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 });

    const first = await fetchOnce();
    const stopped = createActor(actors.sync.projectRecords, { input: first.recordProjection! });
    stopped.start();
    await landed.promise;
    stopped.stop();
    gate = undefined;
    release.resolve();
    expect(await context.filesystem.exists('exports/part.step')).toBe(false);

    const retry = await fetchOnce();
    expect(retry.recordProjection?.priorEvidenceHead).not.toBe(remoteHead);
    await run(actors.sync.projectRecords, retry.recordProjection);
    expect(await context.filesystem.readFile('exports/part.step', 'utf8')).toBe('recorded output\n');

    /* Once restored, a later pull of the same record leaves the exports alone (C21). */
    const after = await fetchOnce();
    expect(after.recordProjection?.priorEvidenceHead).toBe(remoteHead);
  }, 30_000);

  /* SP2h re-review: a device that restored exports on an older build has only its tracking ref to say so. Its first
   * pull on this build takes that as applied, once, and leaves an export it edited since alone (C21, R11). */
  it('leaves an edited export alone on the first pull after an upgrade from tracking-ref trust', async () => {
    const context = await fixture({
      'tau.json': '{"syncLargeExports":true}\n',
      'exports/shared.step': 'edited since it was restored\n',
    });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const recorded = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['exports/shared.step', 'recorded output\n']]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Exports' },
    });
    const remoteHead = revisionId(recorded.commitId);
    const tracking = 'refs/remotes/tau/tau/evidence/exports';
    /* What the older build left: the tracking ref it restored from, and no evidence ref of this device's own. */
    await context.port.updateRef({ name: tracking, expectedHead: undefined, head: remoteHead });
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => [{ name: 'refs/tau/evidence/exports', head: remoteHead }],
        fetch: async () => ({ refs: [{ name: tracking, head: remoteHead }] }),
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
    });

    const fetched = await run<SyncFetchActorOutput>(actors.sync.fetch, {
      remote: 'tau',
      branch: 'main',
      deadlineMilliseconds: 10_000,
    });
    expect(fetched.recordProjection?.priorEvidenceHead).toBe(remoteHead);
    const projected = await run<SyncProjectRecordsActorOutput>(actors.sync.projectRecords, fetched.recordProjection);

    expect(projected.records).toEqual([{ name: 'refs/tau/evidence/exports', status: 'upToDate', head: remoteHead }]);
    expect(await context.filesystem.readFile('exports/shared.step', 'utf8')).toBe('edited since it was restored\n');
    expect(await context.filesystem.exists('.tau/artifacts/sync-conflicts')).toBe(false);
  }, 30_000);

  /* SP2h final review: each remote's applied record is its own, so two remotes seeded at once both keep theirs. */
  it('keeps both remotes’ applied evidence when two pulls seed it at once', async () => {
    const context = await fixture({ 'tau.json': '{"syncLargeExports":true}\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const write = async (createdAt: number) => {
      const written = await context.port.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree([['exports/shared.step', `output ${createdAt}\n`]]),
        provenance: { source: 'user', ...recordedBy('device-a'), createdAt },
        summary: { generated: 'Exports' },
      });
      return revisionId(written.commitId);
    };
    const heads = { tau: await write(1), mirror: await write(2) };
    const remotes = ['tau', 'mirror'] as const;
    const moved = await write(3);
    const trackingOf = (remote: string): string => `refs/remotes/${remote}/tau/evidence/exports`;
    for (const remote of remotes) {
      // oxlint-disable-next-line no-await-in-loop -- one ref after another.
      await context.port.updateRef({ name: trackingOf(remote), expectedHead: undefined, head: heads[remote] });
    }
    /* Neither pull writes its applied evidence until both are about to: each has read it first, the interleaving that
     * loses an entry from a shared record. */
    const held: Array<() => void> = [];
    const racing = new Proxy(context.filesystem, {
      get: (target, key, receiver): unknown => {
        const value: unknown = Reflect.get(target, key, receiver);
        if (typeof value !== 'function') {
          return value;
        }
        if (key !== 'writeFile') {
          return value.bind(target) as unknown;
        }
        return async (path: string, ...rest: unknown[]): Promise<unknown> => {
          if (path.includes('tau-applied-evidence') && held.length < 2) {
            await new Promise<void>((resolve) => {
              held.push(resolve);
              if (held.length === 2) {
                for (const release of held) {
                  release();
                }
              }
            });
          }
          return Reflect.apply(value, target, [path, ...rest]) as unknown;
        };
      },
    });
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        listRemoteRefs: async () => [{ name: 'refs/tau/evidence/exports', head: moved }],
        fetch: async ({ remote }: { remote: string }) => ({ refs: [{ name: trackingOf(remote), head: moved }] }),
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => racing,
    });
    const fetchFrom = async (remote: string) =>
      run<SyncFetchActorOutput>(actors.sync.fetch, { remote, branch: 'main', deadlineMilliseconds: 10_000 });

    const seeded = await Promise.all([fetchFrom('tau'), fetchFrom('mirror')]);
    expect(seeded.map((fetched) => fetched.recordProjection?.priorEvidenceHead)).toEqual([heads.tau, heads.mirror]);

    /* Both tracking refs have moved since: a remote whose entry was lost would be seeded again from the moved head. */
    for (const remote of remotes) {
      // oxlint-disable-next-line no-await-in-loop -- one ref after another.
      await context.port.updateRef({ name: trackingOf(remote), expectedHead: heads[remote], head: moved });
    }
    const again = await Promise.all([fetchFrom('tau'), fetchFrom('mirror')]);
    expect(again.map((fetched) => fetched.recordProjection?.priorEvidenceHead)).toEqual([heads.tau, heads.mirror]);

    /* A corrupt record is absent for its own remote alone: that remote is seeded again, the other keeps its entry. */
    await context.filesystem.writeFile('.git/tau-applied-evidence-tau.json', '{"head":');
    const afterCorruption = await Promise.all([fetchFrom('tau'), fetchFrom('mirror')]);
    expect(afterCorruption.map((fetched) => fetched.recordProjection?.priorEvidenceHead)).toEqual([
      moved,
      heads.mirror,
    ]);
  }, 30_000);

  it('retains a differing local export before adopting and re-offering the fetched value', async () => {
    const context = await fixture({
      'tau.json': '{"syncLargeExports":true}\n',
      'exports/shared.step': 'old local output\n',
      'exports/local.step': 'local only\n',
    });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await context.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([
        ['exports/shared.step', 'new remote output\n'],
        ['exports/remote.step', 'remote only\n'],
      ]),
      provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
      summary: { generated: 'Remote exports' },
    });
    const head = revisionId(receipt.commitId);
    const fetchedRef = { name: 'refs/remotes/tau/tau/evidence/exports', head };
    let offered: ImmutableRevisionTree | undefined;
    let offeredParents: readonly string[] | undefined;
    const remote: RevisionPort = {
      ...context.port,
      listRemoteRefs: async () => [{ name: 'refs/tau/evidence/exports', head }],
      fetch: async () => ({ refs: [fetchedRef] }),
      push: async (input) => ({
        refs: await Promise.all(
          input.refs.map(async (ref) => {
            const localHead = await context.port.readRef(ref.name);
            offered = localHead === undefined ? undefined : await context.port.readTree(localHead);
            const revision = localHead === undefined ? undefined : await context.port.readRevision(localHead);
            offeredParents = revision?.parents;
            return { name: ref.name, status: 'updated', head: localHead };
          }),
        ),
      }),
    };
    const actors = createRevisionActors({
      identity: testIdentity,
      port: remote,
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
    });

    const fetched = await run<SyncFetchActorOutput>(actors.sync.fetch, {
      remote: 'tau',
      branch: 'main',
      deadlineMilliseconds: 10_000,
    });
    await run(actors.sync.projectRecords, fetched.recordProjection);
    expect(await context.filesystem.readFile('exports/shared.step', 'utf8')).toBe('new remote output\n');
    expect(await context.filesystem.readFile('exports/local.step', 'utf8')).toBe('local only\n');
    expect(await context.filesystem.readFile('exports/remote.step', 'utf8')).toBe('remote only\n');
    const conflicts = await context.filesystem.readdir('.tau/artifacts/sync-conflicts');
    expect(conflicts).toHaveLength(1);
    expect(await context.filesystem.readFile(`.tau/artifacts/sync-conflicts/${conflicts[0]}`, 'utf8')).toBe(
      'old local output\n',
    );

    await run(actors.sync.push, { remote: 'tau', branch: 'main', leases: { 'refs/tau/evidence/exports': head } });
    expect(new TextDecoder().decode(offered?.get('exports/shared.step'))).toBe('new remote output\n');
    expect(new TextDecoder().decode(offered?.get('exports/local.step'))).toBe('local only\n');
    expect(new TextDecoder().decode(offered?.get('exports/remote.step'))).toBe('remote only\n');
    expect(offered?.entries().some((entry) => entry.path.startsWith('.tau/artifacts/sync-conflicts/'))).toBe(true);
    expect(offeredParents).toContain(head);
  }, 30_000);
});

/* D9, D10: a real merge writes its paths over the files the fence holds, so a fill that landed meanwhile stays landed. */
it('keeps a placeholder a fill wrote during a real merge, writing only the merged paths', async () => {
  const { port, filesystem } = await fixture({ 'a.txt': 'base\n' });
  await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  await port.setHead(revisionBranchName('main'));
  /* Opening writes no attributes file (A4); this project carries both, as one a save has recorded. */
  await filesystem.writeFile(generatedGitattributesPath, generatedGitattributesContent(undefined));
  const generated = await Promise.all(
    [generatedGitattributesPath, generatedIgnorePath].map(
      async (path) => [path, new TextDecoder().decode(await filesystem.readFile(path))] as const,
    ),
  );
  const part = 'solid part\n'.repeat(8);
  const write = async (content: Readonly<Record<string, string>>, parents: readonly string[]): Promise<string> => {
    const written = await port.writeRevision({
      parents: parents.map((parent) => revisionId(parent)),
      tree: new ImmutableRevisionTree([...generated, ...Object.entries(content)]),
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 8, 13) },
      summary: { generated: 'Revision' },
    });
    return written.commitId;
  };
  const base = await write({ 'a.txt': 'base\n', 'models/part.step': part }, []);
  const theirs = await write({ 'a.txt': 'theirs\n', 'models/part.step': part }, [base]);
  const ours = await write({ 'a.txt': 'base\n', 'models/part.step': part, 'c.txt': 'ours\n' }, [base]);
  await port.updateRef({ name: 'feature', expectedHead: undefined, head: revisionId(theirs) });
  await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(ours) });
  /* The checkout on `main`, the part still its placeholder. */
  await filesystem.writeFile('c.txt', 'ours\n');
  await filesystem.mkdir('models', { recursive: true });
  const { pointer: partPointer, bytes: partPointerBytes } = lfsPointerFor(new TextEncoder().encode(part));
  await filesystem.writeFile('models/part.step', partPointerBytes);
  /* The fill the merge's capture starts never delivers: the object is not on the device and no remote serves it,
   * so the only writer of the part is the hook below, and nothing races it. */
  await filesystem.unlink(`.git/${lfsObjectPath(partPointer.oid)}`);
  /* The fill lands the part after the merge captured the checkout and before its write. */
  const onApplyingTree = vi.fn(
    (..._parameters: unknown[]) =>
      (): void =>
        undefined,
  );
  const actors = createRevisionActors({
    identity: testIdentity,
    port: {
      ...port,
      diff: async (input) => {
        await filesystem.writeFile('models/part.step', part);
        return port.diff(input);
      },
    },
    projectId: exampleProjectId('project-1'),
    filesystem: async () => filesystem,
    onApplyingTree,
  });

  const outcome = await run<{ status: string }>(actors.branch.merge, {
    projectId: exampleProjectId('project-1'),
    branch: 'feature',
    into: 'main',
  });

  expect(outcome.status).toBe('merged');
  expect(await filesystem.readFile('models/part.step', 'utf8')).toBe(part);
  expect(await filesystem.readFile('a.txt', 'utf8')).toBe('theirs\n');
  const treeWrites = onApplyingTree.mock.calls.filter(
    (call) => (call[2] as { purpose?: string } | undefined)?.purpose === 'tree',
  );
  expect(treeWrites.map(([, paths]) => paths)).toStrictEqual([['a.txt']]);
}, 30_000);

for (const actorSet of actorSets) {
  describe.runIf(actorSet.enabled)(`merging two lines — ${actorSet.name}`, () => {
    /** A project on `main` with a `feature` branch that moved on from the same base. */
    const twoLines = async (
      /* `theirs: undefined` is a delete on the feature side — the other half of a
       modify-delete, which a resolution has to be able to answer (review R7). */
      sides: Readonly<{ ours: string; theirs: string | undefined; extra?: Readonly<Record<string, string>> }>,
    ): Promise<
      Fixture & {
        readonly base: string;
        readonly ours: string;
        readonly theirs: string;
        readonly write: (
          content: Readonly<Record<string, string>>,
          parents: readonly string[],
          summary: string,
        ) => Promise<string>;
      }
    > => {
      const context = await fixture({ 'a.txt': 'base\n' }, (filesystem) => filesystem, {
        actorSet: actorSet.name,
        deviceId: () => exampleHostDeviceId('device-a'),
      });
      const { port, filesystem } = context;
      await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      await port.setHead(revisionBranchName('main'));
      await ownRecordDevice(filesystem, recorderDevice);
      /* The store generates its own ignore file, and it is versioned like any
       other authored path — so every hand-written tree here carries it, or the
       live checkout reads as dirty against its own head. Opening writes no
       attributes file (A4): this project carries one, as a save records it. */
      await filesystem.writeFile(generatedGitattributesPath, generatedGitattributesContent(undefined));
      const generated = await Promise.all(
        [generatedGitattributesPath, generatedIgnorePath].map(
          async (path) => [path, new TextDecoder().decode(await filesystem.readFile(path))] as const,
        ),
      );
      const write = async (
        content: Readonly<Record<string, string>>,
        parents: readonly string[],
        summary: string,
      ): Promise<string> => {
        const receipt = await port.writeRevision({
          parents: parents.map((parent) => revisionId(parent)),
          tree: new ImmutableRevisionTree([...generated, ...Object.entries(content)]),
          provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 8, 13) },
          summary: { generated: summary },
        });
        return receipt.commitId;
      };

      const base = await write({ 'a.txt': 'base\n' }, [], 'Base');
      await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(base) });
      await port.updateRef({ name: 'feature', expectedHead: undefined, head: revisionId(base) });
      const theirs = await write(
        { ...(sides.theirs === undefined ? {} : { 'a.txt': sides.theirs }), ...sides.extra },
        [base],
        'Theirs',
      );
      await port.updateRef({ name: 'feature', expectedHead: revisionId(base), head: revisionId(theirs) });
      const ours = await write({ 'a.txt': sides.ours }, [base], 'Ours');
      await port.updateRef({ name: 'main', expectedHead: revisionId(base), head: revisionId(ours) });
      /* The live tree is on `main` and clean, which is the state the verb needs. */
      await filesystem.writeFile('a.txt', sides.ours);
      return { ...context, base, ours, theirs, write };
    };

    /** This device's conflict line for `main` (D14), named by its record device (R1). */
    const line = `conflicts/main/${recorderDevice}`;

    const listed = async (context: Fixture): Promise<readonly ConflictRecord[]> => {
      const { conflicts } = await run<{
        conflicts: readonly ConflictRecord[];
      }>(context.actors.checkouts.listCheckouts, {
        projectId: exampleProjectId('project-1'),
      });
      return conflicts;
    };

    it('records a conflicted revision on main’s conflict line and leaves both branches untouched (D14)', async () => {
      const { port, actors, filesystem, ours, theirs } = await twoLines({
        ours: 'mine\n',
        theirs: 'theirs\n',
        extra: { 'settled.txt': 'only one side wrote this\n' },
      });
      const before = await captureMainAndLiveTrees(port, filesystem);

      const outcome = await run<{
        status: string;
        paths?: readonly string[];
      }>(actors.branch.merge, {
        projectId: exampleProjectId('project-1'),
        branch: 'feature',
        into: 'main',
      });

      expect(outcome).toStrictEqual({ status: 'conflicted', paths: ['a.txt'] });
      /* AC14 first clause: `main` and the live checkout are byte-identical. */
      expect(before.head).toBe(ours);
      expect(before.tree).toBeDefined();
      expect(await captureMainAndLiveTrees(port, filesystem)).toStrictEqual(before);
      /* The source branch no longer moves, and no checkout is made for the line. */
      expect(await port.readRef('feature')).toBe(theirs);
      const checkouts = await port.listCheckouts?.();
      expect(checkouts?.map((checkout) => checkout.branch)).not.toContain(line);

      const head = await port.readRef(line);
      const conflicted = await port.readRevision(revisionId(head ?? ''));
      expect(conflicted?.receipt.conflicted).toBe(true);
      expect(conflicted?.parents).toStrictEqual([theirs, ours]);
      const terms = await readConflictTerms(port, head ?? '');
      expect(terms?.conflicts.map((conflict) => conflict.path)).toStrictEqual(['a.txt']);
      expect(terms?.labels).toStrictEqual({ ours: 'main', theirs: 'feature' });
      expect(await materializeConflict(port, { revisionId: revisionId(head ?? ''), path: 'a.txt' })).toBe(
        '<<<<<<< main\nmine\n=======\ntheirs\n>>>>>>> feature\n',
      );
    }, 30_000);

    it('records a sync conflict on the conflict line and loads it from there (D14)', async () => {
      const { port, actors, theirs } = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
      await port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: revisionId(theirs) });

      const outcome = await run<{
        status: string;
        branch?: string;
        paths?: readonly string[];
      }>(actors.sync.merge, {
        projectId: exampleProjectId('project-1'),
        remote: 'tau',
        branch: 'main',
      });
      expect(outcome).toStrictEqual({ status: 'conflicted', branch: line, into: 'main', paths: ['a.txt'] });

      const conflict = await port.readRef(line);
      await expect(
        run<{ paths: ReadonlyArray<{ path: string }> }>(actors.resolution.loadConflict, {
          projectId: exampleProjectId('project-1'),
          revisionId: conflict,
        }),
      ).resolves.toMatchObject({ paths: [{ path: 'a.txt' }] });
    }, 30_000);

    it('lands a sync decision on main, so the next sync merge has nothing left to compose (E2E-D defect B)', async () => {
      const context = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
      const { port, actors, filesystem, theirs } = context;
      await port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: revisionId(theirs) });
      const sync = async (): Promise<SyncMergeActorOutput> =>
        run<SyncMergeActorOutput>(actors.sync.merge, {
          projectId: exampleProjectId('project-1'),
          remote: 'tau',
          branch: 'main',
        });

      await expect(sync()).resolves.toMatchObject({ status: 'conflicted', branch: line, into: 'main' });
      const revision = (await port.readRef(line)) ?? '';
      await run(actors.resolution.applyResolution, {
        projectId: exampleProjectId('project-1'),
        revisionId: revision,
        path: 'a.txt',
        side: 'theirs',
      });
      const finished = await run<{ revisionId: string }>(actors.resolution.finishMerge, {
        projectId: exampleProjectId('project-1'),
        revisionId: revision,
      });

      /* The decision is on main itself, not on a branch with its own checkout. */
      expect(await port.readRef('main')).toBe(finished.revisionId);
      expect(await filesystem.readFile('a.txt', 'utf8')).toBe('theirs\n');
      const checkouts = await port.listCheckouts?.();
      expect(checkouts?.map((checkout) => checkout.branch)).not.toContain(line);
      /* The re-pull that follows composes nothing and refuses nothing. */
      await expect(sync()).resolves.toMatchObject({ status: 'merged' });
      expect(await port.readRef('main')).toBe(finished.revisionId);
      expect(await listed(context)).toStrictEqual([]);
    }, 30_000);

    it('parents a second conflict on the line’s tip, re-records nothing, and lists both (D14)', async () => {
      const context = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
      const { port, actors, filesystem, ours, theirs } = context;
      const merge = async (): Promise<unknown> =>
        run(actors.branch.merge, { projectId: exampleProjectId('project-1'), branch: 'feature', into: 'main' });

      await merge();
      const first = (await port.readRef(line)) ?? '';
      /* A re-pull of the same divergence reaches the same conflict. */
      await merge();
      expect(await port.readRef(line)).toBe(first);

      /* This device keeps working on `main`; the next divergence is a second conflict. */
      const later = await context.write({ 'a.txt': 'mine, later\n' }, [ours], 'Later');
      await port.updateRef({ name: 'main', expectedHead: revisionId(ours), head: revisionId(later) });
      await filesystem.writeFile('a.txt', 'mine, later\n');
      await merge();
      const second = (await port.readRef(line)) ?? '';
      const record = await port.readRevision(revisionId(second));
      expect(record?.parents).toStrictEqual([theirs, later, first]);

      const both = await listed(context);
      expect(both.map((conflict) => conflict.revisionId)).toStrictEqual([second, first]);
      expect(await listed(context)).toContainEqual({ revisionId: first, line, into: 'main', foreign: false });
    }, 30_000);

    it('refuses a branch named conflicts, at creation and at rename (D14)', async () => {
      const { actors } = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });

      await expect(
        run(actors.checkouts.addCheckout, { projectId: exampleProjectId('project-1'), branch: 'conflicts', from: '' }),
      ).rejects.toMatchObject({
        code: 'BRANCH_NAME_RESERVED',
        message: expect.stringContaining('conflicts') as unknown as string,
      });
      await expect(
        run(actors.branch.rename, {
          projectId: exampleProjectId('project-1'),
          branch: 'feature',
          name: 'conflicts/mine',
        }),
      ).rejects.toMatchObject({ code: 'BRANCH_NAME_RESERVED' });
    }, 30_000);

    it('refuses a name git would refuse for a branch, at creation, at rename and at a switch (ID3)', async () => {
      const { port, actors } = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
      const before = await port.listRefs();

      await expect(
        run(actors.checkouts.addCheckout, { projectId: exampleProjectId('project-1'), branch: 'my branch', from: '' }),
      ).rejects.toMatchObject({ code: 'BRANCH_NAME_INVALID' });
      await expect(
        run(actors.branch.rename, {
          projectId: exampleProjectId('project-1'),
          branch: 'feature',
          name: 'feature..two',
        }),
      ).rejects.toMatchObject({ code: 'BRANCH_NAME_INVALID' });
      await expect(
        run(actors.branch.applySwitch, {
          projectId: exampleProjectId('project-1'),
          branch: 'feature~1',
          checkoutId: undefined,
        }),
      ).rejects.toMatchObject({ code: 'BRANCH_NAME_INVALID' });
      /* Nothing was made, renamed or moved. */
      expect(await port.listRefs()).toStrictEqual(before);
    }, 30_000);

    it.each([
      ['-wip', '-wip'],
      ['HEAD', 'HEAD'],
      ['@', '@'],
      ['a 257-character name', 'a'.repeat(257)],
    ])(
      'refuses proposing %s, which `git branch` would not make, at creation and at rename (ID3)',
      async (_, name) => {
        const { port, actors, ours } = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
        const before = await port.listRefs();

        await expect(
          run(actors.checkouts.addCheckout, { projectId: exampleProjectId('project-1'), branch: name, from: ours }),
        ).rejects.toMatchObject({ code: 'BRANCH_NAME_INVALID' });
        await expect(
          run(actors.branch.rename, { projectId: exampleProjectId('project-1'), branch: 'feature', name }),
        ).rejects.toMatchObject({ code: 'BRANCH_NAME_INVALID' });
        expect(await port.listRefs()).toStrictEqual(before);
      },
      30_000,
    );

    /* Opening a branch that exists proposes no name: one git made opens as a checkout on that branch, never detached. */
    it.each([
      ['-wip', '-wip'],
      ['HEAD', 'HEAD'],
      ['@', '@'],
      ['a 300-character name', `long/${'a'.repeat(147)}/${'b'.repeat(147)}`],
    ])(
      'opens %s, a branch git made but `git branch` would not, as a checkout on it (ID3)',
      async (_, name) => {
        const { port, actors, base } = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
        const branch = revisionBranchName(name);
        await port.updateRef({ name: `refs/heads/${branch}`, expectedHead: undefined, head: revisionId(base) });

        const added = await run<{ checkout: { id: string; branch?: string } }>(actors.checkouts.addCheckout, {
          projectId: exampleProjectId('project-1'),
          branch,
          from: '',
        });

        expect(added.checkout.branch).toBe(branch);
        const listed = await port.listCheckouts!();
        expect(listed.find((checkout) => checkout.id === added.checkout.id)).toMatchObject({ kind: 'linked', branch });
        expect(await port.readRef(`refs/heads/${branch}`)).toBe(base);
      },
      30_000,
    );

    /* Git's ref format admits both, and git (`update-ref`), isomorphic-git (`writeRef`) and earlier builds make them:
     * a reader that refused one read HEAD on it as detached, dropped it from every listing and gave its turns to main. */
    it('reads a branch git made but `git branch` would not, and one longer than 256 characters (ID3)', async () => {
      const { port, actors, base } = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
      const wip = revisionBranchName('-wip');
      const long = revisionBranchName(`long/${'a'.repeat(147)}/${'b'.repeat(147)}`);
      expect(long).toHaveLength(300);
      await port.updateRef({ name: wip, expectedHead: undefined, head: revisionId(base) });
      await port.updateRef({ name: long, expectedHead: undefined, head: revisionId(base) });
      const { objectFormat } = await port.describe();

      const heads = await port.listRefs('refs/heads');
      expect(heads.map((reference) => reference.name)).toEqual(
        expect.arrayContaining([`refs/heads/${wip}`, `refs/heads/${long}`]),
      );
      expect(await actors.turns.branchOf(checkoutIdOfBranch(objectFormat, wip))).toStrictEqual({
        branch: wip,
        unborn: false,
      });
      expect(await actors.turns.branchOf(checkoutIdOfBranch(objectFormat, long))).toStrictEqual({
        branch: long,
        unborn: false,
      });

      /* A linked checkout on the long one is listed with its branch, and a turn placed there is that branch's. */
      const linked = await port.addCheckout!({ branch: long });
      const checkouts = await port.listCheckouts!();
      expect(checkouts.find((checkout) => checkout.id === linked.id)?.branch).toBe(long);
      const listed = await run<{ checkouts: ReadonlyArray<{ id: string; branch?: string }> }>(
        actors.checkouts.listCheckouts,
        { projectId: exampleProjectId('project-1') },
      );
      expect(listed.checkouts.find((checkout) => checkout.id === linked.id)?.branch).toBe(long);
      const onLong = await run<{ branch: string }>(actors.turn.prepare, {
        key: {
          turnId: exampleTurnId('turn-long'),
          chatId: exampleChatId('chat-1'),
          runId: exampleRunId('run-long'),
          attempt: 0,
        },
        checkoutId: linked.id,
      });
      expect(onLong.branch).toBe(long);

      /* HEAD on either is that branch, never detached, and a turn on the live checkout is the branch's, not main's. */
      await port.setHead(long);
      const onLongHead = await port.readHead();
      expect(onLongHead?.branch).toBe(long);
      await port.setHead(wip);
      const onWipHead = await port.readHead();
      expect(onWipHead?.branch).toBe(wip);
      const onWip = await run<{ branch: string }>(actors.turn.prepare, {
        key: {
          turnId: exampleTurnId('turn-wip'),
          chatId: exampleChatId('chat-1'),
          runId: exampleRunId('run-wip'),
          attempt: 0,
        },
        checkoutId: undefined,
      });
      expect(onWip.branch).toBe(wip);
    }, 30_000);

    it('records a merge revision and rewrites the target when the two lines settle', async () => {
      const { port, actors, filesystem, ours, theirs } = await twoLines({
        ours: 'base\n',
        theirs: 'theirs\n',
        extra: { 'b.txt': 'theirs only\n' },
      });

      const outcome = await run<{ status: string; revisionId?: string }>(actors.branch.merge, {
        projectId: exampleProjectId('project-1'),
        branch: 'feature',
        into: 'main',
      });

      expect(outcome.status).toBe('merged');
      /* `ours` did not change `a.txt`, so the merge is a real composition of two
       lines rather than a fast-forward: `main` gains a revision of its own. */
      const head = await port.readRef('main');
      expect(head).toBe(outcome.revisionId);
      const record = await port.readRevision(revisionId(head ?? ''));
      expect(record?.parents).toStrictEqual([ours, theirs]);
      expect(record?.provenance.source).toBe('merge');
      expect(new TextDecoder().decode(await filesystem.readFile('a.txt'))).toBe('theirs\n');
      expect(new TextDecoder().decode(await filesystem.readFile('b.txt'))).toBe('theirs only\n');
    }, 30_000);

    /* I11, rule 10: the Merged toast's Undo writes the files from before the merge, only over the merge itself. */
    it('undoes a merge by writing the head it moved from, and refuses once the branch has moved past it', async () => {
      const { port, actors, filesystem, ours, theirs, write } = await twoLines({
        ours: 'base\n',
        theirs: 'theirs\n',
        extra: { 'b.txt': 'theirs only\n' },
      });
      const merged = await run<{
        status: string;
        revisionId: string;
        before?: string;
      }>(actors.branch.merge, {
        projectId: exampleProjectId('project-1'),
        branch: 'feature',
        into: 'main',
      });
      expect(merged.before).toBe(ours);

      const plan = await run<{ planId: string; revisionId: string }>(actors.restore.computePlan, {
        checkoutId: exampleCheckoutId('live'),
        target: ours,
        expectHead: merged.revisionId,
      });
      expect(plan.revisionId).toBe(ours);
      await run(actors.restore.applyPlan, { checkoutId: exampleCheckoutId('live'), planId: plan.planId });
      expect(new TextDecoder().decode(await filesystem.readFile('a.txt'))).toBe('base\n');
      await expect(filesystem.readFile('b.txt')).rejects.toThrow();
      /* The merged branch is untouched, and no ref went backwards: the mint that follows is a new entry. */
      await expect(port.readRef('feature')).resolves.toBe(theirs);
      await expect(port.readRef('main')).resolves.toBe(merged.revisionId);

      /* The lost race: something newer than the merge is on main, so nothing is planned or written over it. */
      const stale = await run<{ planId: string }>(actors.restore.computePlan, {
        checkoutId: exampleCheckoutId('live'),
        target: ours,
        expectHead: merged.revisionId,
      });
      const later = await write({ 'a.txt': 'later\n' }, [merged.revisionId], 'Later');
      await port.updateRef({ name: 'main', expectedHead: revisionId(merged.revisionId), head: revisionId(later) });
      await expect(
        run(actors.restore.computePlan, {
          checkoutId: exampleCheckoutId('live'),
          target: ours,
          expectHead: merged.revisionId,
        }),
      ).rejects.toMatchObject({ code: 'UNDO_MERGE_MOVED' });
      await expect(
        run(actors.restore.applyPlan, { checkoutId: exampleCheckoutId('live'), planId: stale.planId }),
      ).rejects.toMatchObject({
        code: 'UNDO_MERGE_MOVED',
      });
    }, 30_000);

    /**
     * The Merged toast's Undo as the page runs it: the restore pipeline writes the files from before the merge, and
     * the restore cut records them as a new entry on `main` that names what it restored (I11).
     */
    const undoMerge = async (context: Fixture, merged: string, before: string): Promise<string> => {
      const { actors } = context;
      const plan = await run<{ planId: string }>(actors.restore.computePlan, {
        checkoutId: exampleCheckoutId('live'),
        target: before,
        expectHead: merged,
      });
      await run(actors.restore.applyPlan, { checkoutId: exampleCheckoutId('live'), planId: plan.planId });
      return restoreCut(context, merged, before);
    };

    /** The restore cut alone: the live files, recorded on `main` over `head` as a restore of `restoredFrom`. */
    const restoreCut = async ({ actors, port }: Fixture, head: string, restoredFrom: string): Promise<string> => {
      const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
        checkoutId: exampleCheckoutId('live'),
        trigger: 'restore',
      });
      const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
        checkoutId: exampleCheckoutId('live'),
        cutId: cut.cutId,
        treeId: cut.treeId,
        parents: [head],
        trigger: 'restore',
        leaseIds: [],
        restoredFrom,
      });
      await port.updateRef({ name: 'main', expectedHead: revisionId(head), head: revisionId(written.revisionId) });
      return written.revisionId;
    };

    const mergeInto = async (context: Fixture, branch: string, into: string) =>
      run<{ status: string; revisionId: string; before?: string }>(context.actors.branch.merge, {
        projectId: exampleProjectId('project-1'),
        branch,
        into,
      });

    /* M1: after an undone merge the base still says "merged"; a merge built on it refuses rather than mislead. */
    it('refuses to merge the same branch again after its merge was undone, until a restore brings it back', async () => {
      const context = await twoLines({ ours: 'base\n', theirs: 'theirs\n', extra: { 'b.txt': 'theirs only\n' } });
      const { port, filesystem, ours } = context;
      const merged = await mergeInto(context, 'feature', 'main');
      const undone = await undoMerge(context, merged.revisionId, ours);

      await expect(mergeInto(context, 'feature', 'main')).rejects.toMatchObject({
        code: 'MERGE_UNDONE',
        restoreId: undone,
        restoredFrom: ours,
      });
      expect(await port.readRef('main')).toBe(undone);
      expect(await filesystem.exists('b.txt')).toBe(false);

      /* The way out the copy names: Restore of the merge entry. The newest restore holds the base again. */
      const plan = await run<{ planId: string }>(context.actors.restore.computePlan, {
        checkoutId: exampleCheckoutId('live'),
        target: merged.revisionId,
      });
      await run(context.actors.restore.applyPlan, { checkoutId: exampleCheckoutId('live'), planId: plan.planId });
      const redone = await restoreCut(context, undone, merged.revisionId);
      expect(await filesystem.readFile('b.txt', 'utf8')).toBe('theirs only\n');
      await expect(mergeInto(context, 'feature', 'main')).resolves.toStrictEqual({
        status: 'upToDate',
        revisionId: redone,
      });
    }, 30_000);

    it('refuses to merge a branch that gained an entry after its merge was undone, moving nothing', async () => {
      const context = await twoLines({ ours: 'base\n', theirs: 'theirs\n', extra: { 'b.txt': 'theirs only\n' } });
      const { port, filesystem, ours, theirs, write } = context;
      const merged = await mergeInto(context, 'feature', 'main');
      const undone = await undoMerge(context, merged.revisionId, ours);
      const more = await write(
        { 'a.txt': 'theirs\n', 'b.txt': 'theirs only\n', 'c.txt': 'new work\n' },
        [theirs],
        'More',
      );
      await port.updateRef({ name: 'feature', expectedHead: revisionId(theirs), head: revisionId(more) });

      await expect(mergeInto(context, 'feature', 'main')).rejects.toMatchObject({ code: 'MERGE_UNDONE' });
      expect(await port.readRef('main')).toBe(undone);
      expect(await port.readRef('feature')).toBe(more);
      expect(await filesystem.exists('c.txt')).toBe(false);
      expect(await filesystem.readFile('a.txt', 'utf8')).toBe('base\n');
    }, 30_000);

    it('refuses to merge an undone update back, never fast-forwarding over the other line’s own entries', async () => {
      /* `main` plays the branch updated from the trunk; `feature` plays the trunk it was updated from. */
      const context = await twoLines({ ours: 'base\n', theirs: 'theirs\n', extra: { 'b.txt': 'theirs only\n' } });
      const { port, ours, theirs } = context;
      const merged = await mergeInto(context, 'feature', 'main');
      const undone = await undoMerge(context, merged.revisionId, ours);

      await expect(mergeInto(context, 'main', 'feature')).rejects.toMatchObject({
        code: 'MERGE_UNDONE',
        restoreId: undone,
      });
      expect(await port.readRef('feature')).toBe(theirs);
      expect(await port.readRef('main')).toBe(undone);
    }, 30_000);

    it('still merges after an ordinary restore inside one line', async () => {
      const context = await twoLines({ ours: 'base\n', theirs: 'theirs\n', extra: { 'b.txt': 'theirs only\n' } });
      const { port, filesystem, ours, write } = context;
      const later = await write({ 'a.txt': 'base\n', 'd.txt': 'later\n' }, [ours], 'Later');
      await port.updateRef({ name: 'main', expectedHead: revisionId(ours), head: revisionId(later) });
      await filesystem.writeFile('d.txt', 'later\n');
      const plan = await run<{ planId: string }>(context.actors.restore.computePlan, {
        checkoutId: exampleCheckoutId('live'),
        target: ours,
      });
      await run(context.actors.restore.applyPlan, { checkoutId: exampleCheckoutId('live'), planId: plan.planId });
      await restoreCut(context, later, ours);

      await expect(mergeInto(context, 'feature', 'main')).resolves.toMatchObject({ status: 'merged' });
      expect(await filesystem.readFile('b.txt', 'utf8')).toBe('theirs only\n');
      expect(await filesystem.exists('d.txt')).toBe(false);
    }, 30_000);

    it('restores the target checkout when publishing the merge loses its lease', async () => {
      const context = await twoLines({ ours: 'base\n', theirs: 'theirs\n', extra: { 'b.txt': 'theirs only\n' } });
      const refusingPort: RevisionPort = {
        ...context.port,
        updateRef: async (input) =>
          input.name === 'main'
            ? {
                status: 'conflicted',
                name: input.name,
                expectedHead: input.expectedHead,
                actualHead: revisionId(context.ours),
                proposedHead: input.head,
              }
            : context.port.updateRef(input),
      };
      const actors = createRevisionActors({
        identity: testIdentity,
        port: refusingPort,
        projectId: exampleProjectId('project-1'),
        filesystem: () => context.filesystem,
      });

      await expect(
        run(actors.branch.merge, { projectId: exampleProjectId('project-1'), branch: 'feature', into: 'main' }),
      ).rejects.toThrow(/moved while the merge was running/u);
      expect(await context.port.readRef('main')).toBe(context.ours);
      expect(await context.filesystem.readFile('a.txt', 'utf8')).toBe('base\n');
      expect(await context.filesystem.exists('b.txt')).toBe(false);
    }, 30_000);

    it('refuses to overwrite work no revision holds', async () => {
      const { actors, filesystem } = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
      await filesystem.writeFile('a.txt', 'unsaved\n');

      await expect(
        run(actors.branch.merge, { projectId: exampleProjectId('project-1'), branch: 'feature', into: 'main' }),
      ).rejects.toThrow(/not in a revision yet/u);
    }, 30_000);

    it('fast-forwards a target that has not moved, without recording a merge', async () => {
      const { port, actors, filesystem, base, ours, theirs } = await twoLines({ ours: 'base\n', theirs: 'theirs\n' });
      /* Put `main` back at the base: nothing of its own to compose. */
      await port.updateRef({ name: 'main', expectedHead: revisionId(ours), head: revisionId(base) });
      await filesystem.writeFile('a.txt', 'base\n');

      const outcome = await run<{ status: string; revisionId?: string }>(actors.branch.merge, {
        projectId: exampleProjectId('project-1'),
        branch: 'feature',
        into: 'main',
      });

      /* `before` is the head the Merged toast's Undo returns `main` to (I11); `checkoutId` is the checkout it moved. */
      expect(outcome).toStrictEqual({
        status: 'merged',
        revisionId: theirs,
        before: base,
        checkoutId: exampleCheckoutId('live'),
      });
      expect(await port.readRef('main')).toBe(theirs);
      expect(new TextDecoder().decode(await filesystem.readFile('a.txt'))).toBe('theirs\n');
    }, 30_000);

    it('fast-forwards a line the files are not on as that line’s tree, never mixed with the checkout’s (W4 review 4)', async () => {
      const { port, actors, filesystem, base, theirs } = await twoLines({
        ours: 'mine\n',
        theirs: 'base\n',
        extra: { 'b.txt': 'theirs only\n' },
      });
      /* `other` has not moved from the base and has no checkout: the live one, on `main`, is the target. */
      await port.updateRef({ name: 'other', expectedHead: undefined, head: revisionId(base) });

      const outcome = await run<{ status: string; revisionId?: string }>(actors.branch.merge, {
        projectId: exampleProjectId('project-1'),
        branch: 'feature',
        into: 'other',
      });

      expect(outcome).toMatchObject({ status: 'merged', revisionId: theirs });
      expect(await port.readRef('other')).toBe(theirs);
      expect(await filesystem.readFile('a.txt', 'utf8')).toBe('base\n');
      expect(await filesystem.readFile('b.txt', 'utf8')).toBe('theirs only\n');
    }, 30_000);

    /* M1: nothing to bring is its own settlement, so the page never says *Merged* over a merge that moved nothing. */
    it('says a line already merged is already in, moving nothing, rather than failing', async () => {
      const { port, actors, base, ours, theirs } = await twoLines({ ours: 'base\n', theirs: 'theirs\n' });
      await port.updateRef({ name: 'feature', expectedHead: revisionId(theirs), head: revisionId(base) });

      const outcome = await run<{ status: string }>(actors.branch.merge, {
        projectId: exampleProjectId('project-1'),
        branch: 'feature',
        into: 'main',
      });

      expect(outcome).toStrictEqual({ status: 'upToDate', revisionId: ours });
      expect(await port.readRef('main')).toBe(ours);
    }, 30_000);

    /* The composition `finishMerge` performs is the subtlest code in the lane and
     the machine suite proves none of it — fake actors prove the choreography.
     These run the real effect over a real port (review R7). */
    const keep = async (
      context: Fixture,
      choice: Readonly<{ revisionId: string; path: string; side: string; content?: string }>,
    ): Promise<void> =>
      run(context.actors.resolution.applyResolution, { projectId: exampleProjectId('project-1'), ...choice });

    describe('resolving what the merge could not', () => {
      /** Merge `feature` into `main` and answer with the conflicted revision. */
      const conflicted = async (context: Fixture): Promise<string> => {
        const outcome = await run<{ status: string }>(context.actors.branch.merge, {
          projectId: exampleProjectId('project-1'),
          branch: 'feature',
          into: 'main',
        });
        expect(outcome.status).toBe('conflicted');
        return (await context.port.readRef(line)) ?? '';
      };

      it('lands the decision on main as a merge with the conflicted revision among its parents (D14)', async () => {
        const context = await twoLines({
          ours: 'mine\n',
          theirs: 'theirs\n',
          extra: { 'settled.txt': 'theirs only\n' },
        });
        const revision = await conflicted(context);
        expect(await listed(context)).toHaveLength(1);

        await keep(context, { revisionId: revision, path: 'a.txt', side: 'mine' });
        const finished = await run<{ revisionId: string; branch?: string }>(context.actors.resolution.finishMerge, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });

        expect(finished.branch).toBe(line);
        expect(await context.port.readRef('main')).toBe(finished.revisionId);
        const landed = await context.port.readRevision(revisionId(finished.revisionId));
        expect(landed?.parents).toStrictEqual([context.ours, revision]);
        expect(landed?.summary.generated).toBe('Resolved 1 file on main');
        const resolvedTree = await context.port.readTree(revisionId(finished.revisionId));
        expect(new TextDecoder().decode(resolvedTree?.get('a.txt'))).toBe('mine\n');
        /* Everything that settled rides through untouched, and no marker byte
         reaches the tree (A22). */
        expect(new TextDecoder().decode(resolvedTree?.get('settled.txt'))).toBe('theirs only\n');
        expect(new TextDecoder().decode(resolvedTree?.get('a.txt'))).not.toContain('<<<<<<<');
        /* The live files carry it, the line never moved, and ancestry hides it. */
        expect(await context.filesystem.readFile('settled.txt', 'utf8')).toBe('theirs only\n');
        expect(await context.port.readRef(line)).toBe(revision);
        expect(await listed(context)).toStrictEqual([]);
      }, 30_000);

      it('should name no file count when a later merge left nothing to choose (R13)', async () => {
        const context = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
        const revision = await conflicted(context);
        /* The main line took the other side after the conflict was recorded, so no file still differs. */
        const later = await context.write({ 'a.txt': 'theirs\n' }, [context.ours], 'Took theirs');
        await context.port.updateRef({ name: 'main', expectedHead: revisionId(context.ours), head: revisionId(later) });
        await context.filesystem.writeFile('a.txt', 'theirs\n');

        const finished = await run<{ revisionId: string }>(context.actors.resolution.finishMerge, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });

        const landed = await context.port.readRevision(revisionId(finished.revisionId));
        expect(landed?.summary.generated).toBe('Finished the merge into main');
        expect(landed?.parents).toStrictEqual([later, revision]);
      }, 30_000);

      /* RV-W7 #7: a decision made here is a merge, and Undo never reaches past it. */
      it('refuses to undo past the decision this host just landed, by name', async () => {
        const context = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
        const revision = await conflicted(context);
        await keep(context, { revisionId: revision, path: 'a.txt', side: 'mine' });
        await run(context.actors.resolution.finishMerge, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });

        await expect(
          run(context.actors.restore.computePlan, { checkoutId: exampleCheckoutId('live'), undo: true }),
        ).rejects.toMatchObject({ code: 'UNDO_PAST_MERGE' });
      }, 30_000);

      it('refuses an edited choice whose sides moved since, and a decision whose line is gone (RV-W6 F9, F11)', async () => {
        const context = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
        const revision = await conflicted(context);
        await run(context.actors.resolution.applyResolution, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
          path: 'a.txt',
          side: 'editor',
          content: 'blended\n',
        });
        /* The file on main moved after the person edited against it. */
        const later = await context.write({ 'a.txt': 'mine, later\n' }, [context.ours], 'Later');
        await context.port.updateRef({ name: 'main', expectedHead: revisionId(context.ours), head: revisionId(later) });
        await context.filesystem.writeFile('a.txt', 'mine, later\n');
        await expect(
          run(context.actors.resolution.finishMerge, {
            projectId: exampleProjectId('project-1'),
            revisionId: revision,
          }),
        ).rejects.toThrow(/a\.txt changed since you edited it/u);
        expect(await context.port.readRef('main')).toBe(later);

        /* The line it decides is gone: nowhere to land, and Remove is the way out. */
        await context.port.updateRef({ name: 'main', expectedHead: revisionId(later) });
        await expect(
          run(context.actors.resolution.finishMerge, {
            projectId: exampleProjectId('project-1'),
            revisionId: revision,
          }),
        ).rejects.toThrow(/nowhere to land\. Remove it from Branches/u);
      }, 30_000);

      it('counts a decision landed on the remote’s main as decided while this main has diverged (RV-W6 F6)', async () => {
        const context = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
        const revision = await conflicted(context);
        expect(await listed(context)).toHaveLength(1);

        /* Another device decided it and pushed; this device's own main moved on elsewhere. */
        const decided = await context.write({ 'a.txt': 'decided\n' }, [context.ours, revision], 'Decided elsewhere');
        await context.port.updateRef({
          name: 'refs/remotes/tau/main',
          expectedHead: undefined,
          head: revisionId(decided),
        });
        const local = await context.write({ 'a.txt': 'mine\n', 'b.txt': 'later\n' }, [context.ours], 'Later here');
        await context.port.updateRef({ name: 'main', expectedHead: revisionId(context.ours), head: revisionId(local) });

        expect(await listed(context)).toStrictEqual([]);
      }, 30_000);

      it('a branch-merge conflict decided on a second device keeps the feature’s hunks (RV-W6 F1)', async () => {
        const context = await twoLines({
          ours: 'mine\n',
          theirs: 'theirs\n',
          extra: { 'settled.txt': 'theirs only\n' },
        });
        const revision = await conflicted(context);
        /* Another device over the same store: the line is foreign to it, and its `main` is the recorder's. */
        await ownRecordDevice(context.filesystem, '00000000-0000-4000-8000-00000000000b');
        const second = createRevisionActors({
          identity: testIdentity,
          port: context.port,
          projectId: exampleProjectId('project-1'),
          deviceId: () => exampleHostDeviceId('device-b'),
          filesystem: async () => context.filesystem,
        });
        const loaded = await run<{ paths: ReadonlyArray<{ path: string }> }>(second.resolution.loadConflict, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });
        expect(loaded.paths.map((entry) => entry.path)).toStrictEqual(['a.txt']);

        await run(second.resolution.applyResolution, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
          path: 'a.txt',
          side: 'mine',
        });
        const finished = await run<{ revisionId: string }>(second.resolution.finishMerge, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });
        const landedTree = await context.port.readTree(revisionId(finished.revisionId));
        expect(new TextDecoder().decode(landedTree?.get('a.txt'))).toBe('mine\n');
        expect(new TextDecoder().decode(landedTree?.get('settled.txt'))).toBe('theirs only\n');
      }, 30_000);

      it('keeps the other side’s clean hunks under Keep mine (RV-W5b2 R2-4)', async () => {
        const context = await twoLines({
          ours: 'one\nTWO mine\nthree\nfour\nfive\n',
          theirs: 'one\nTWO theirs\nthree\nfour\nFIVE\n',
        });
        /* The base the two sides changed, rather than twoLines' one-line file. */
        const base = await context.write({ 'a.txt': 'one\ntwo\nthree\nfour\nfive\n' }, [], 'Five lines');
        const ours = await context.write({ 'a.txt': 'one\nTWO mine\nthree\nfour\nfive\n' }, [base], 'Ours');
        const theirs = await context.write({ 'a.txt': 'one\nTWO theirs\nthree\nfour\nFIVE\n' }, [base], 'Theirs');
        await context.port.updateRef({ name: 'main', expectedHead: revisionId(context.ours), head: revisionId(ours) });
        await context.port.updateRef({
          name: 'feature',
          expectedHead: revisionId(context.theirs),
          head: revisionId(theirs),
        });
        const revision = await conflicted(context);

        await keep(context, { revisionId: revision, path: 'a.txt', side: 'mine' });
        const finished = await run<{ revisionId: string }>(context.actors.resolution.finishMerge, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });

        const resolvedTree = await context.port.readTree(revisionId(finished.revisionId));
        expect(new TextDecoder().decode(resolvedTree?.get('a.txt'))).toBe('one\nTWO mine\nthree\nfour\nFIVE\n');
      }, 30_000);

      it('carries work main gained after the conflict, and refuses over unsaved files (D14, I1)', async () => {
        const context = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
        const revision = await conflicted(context);
        /* This device kept working after the conflict was recorded. */
        const later = await context.write({ 'a.txt': 'mine\n', 'b.txt': 'later\n' }, [context.ours], 'Later');
        await context.port.updateRef({ name: 'main', expectedHead: revisionId(context.ours), head: revisionId(later) });
        await context.filesystem.writeFile('b.txt', 'later\n');
        await keep(context, { revisionId: revision, path: 'a.txt', side: 'theirs' });

        /* A file no revision holds is never overwritten. */
        await context.filesystem.writeFile('b.txt', 'typed, not saved\n');
        await expect(
          run(context.actors.resolution.finishMerge, {
            projectId: exampleProjectId('project-1'),
            revisionId: revision,
          }),
        ).rejects.toMatchObject({ message: expect.stringContaining('not in a revision yet') as unknown as string });
        expect(await context.port.readRef('main')).toBe(later);
        await context.filesystem.writeFile('b.txt', 'later\n');

        const finished = await run<{ revisionId: string }>(context.actors.resolution.finishMerge, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });
        const resolvedTree = await context.port.readTree(revisionId(finished.revisionId));
        expect(new TextDecoder().decode(resolvedTree?.get('a.txt'))).toBe('theirs\n');
        expect(new TextDecoder().decode(resolvedTree?.get('b.txt'))).toBe('later\n');
        const landed = await context.port.readRevision(revisionId(finished.revisionId));
        expect(landed?.parents).toStrictEqual([later, revision]);
      }, 30_000);

      it('takes the editor’s bytes when a person composed the two sides by hand', async () => {
        const context = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
        const revision = await conflicted(context);

        await keep(context, { revisionId: revision, path: 'a.txt', side: 'editor', content: 'mine and theirs\n' });
        const finished = await run<{ revisionId: string }>(context.actors.resolution.finishMerge, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });

        const resolvedTree = await context.port.readTree(revisionId(finished.revisionId));
        expect(new TextDecoder().decode(resolvedTree?.get('a.txt'))).toBe('mine and theirs\n');
      }, 30_000);

      it('deletes the file when the side a person kept had deleted it', async () => {
        const context = await twoLines({
          ours: 'mine\n',
          theirs: undefined,
          extra: { 'settled.txt': 'theirs only\n' },
        });
        const revision = await conflicted(context);

        /* A modify-delete: keeping the `feature` side means the path is gone, and
         the resolved tree must not carry it at all. */
        await keep(context, { revisionId: revision, path: 'a.txt', side: 'theirs' });
        const finished = await run<{ revisionId: string }>(context.actors.resolution.finishMerge, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });

        const resolvedTree = await context.port.readTree(revisionId(finished.revisionId));
        expect(resolvedTree?.has('a.txt')).toBe(false);
        expect(resolvedTree?.has('settled.txt')).toBe(true);
      }, 30_000);

      /* R4 through the effect that used to throw: the file `a` is conflicted and
       `a/b.txt` settles, so a scan of the settled set alone saw no collision and
       `finishMerge` composed a tree the model refuses — a `TypeError` on a
       failure edge that said nothing. It is a typed conflict now, so the person
       is asked the one question they can answer. */
      it('answers a file-versus-directory collision with a choice, not a TypeError', async () => {
        const context = await twoLines({
          ours: 'mine\n',
          theirs: undefined,
          extra: { 'a.txt/b.txt': 'a directory\n' },
        });
        const revision = await conflicted(context);

        const terms = await readConflictTerms(context.port, revision);
        expect(terms?.conflicts).toStrictEqual([
          expect.objectContaining({ type: 'file-directory', path: 'a.txt', directoryPath: 'a.txt/b.txt' }),
        ]);

        await keep(context, { revisionId: revision, path: 'a.txt', side: 'mine' });
        const finished = await run<{ revisionId: string }>(context.actors.resolution.finishMerge, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });

        const resolvedTree = await context.port.readTree(revisionId(finished.revisionId));
        expect(new TextDecoder().decode(resolvedTree?.get('a.txt'))).toBe('mine\n');
        expect(resolvedTree?.has('a.txt/b.txt')).toBe(false);
      }, 30_000);

      it('refuses a path that is not part of the conflict, and a finish with a side still missing', async () => {
        const context = await twoLines({ ours: 'mine\n', theirs: 'theirs\n' });
        const revision = await conflicted(context);

        await expect(keep(context, { revisionId: revision, path: 'settled.txt', side: 'mine' })).rejects.toMatchObject({
          code: 'UNSUPPORTED_OPERATION',
        });
        await expect(keep(context, { revisionId: revision, path: 'a.txt', side: 'editor' })).rejects.toMatchObject({
          code: 'UNSUPPORTED_OPERATION',
        });
        await expect(
          run(context.actors.resolution.finishMerge, {
            projectId: exampleProjectId('project-1'),
            revisionId: revision,
          }),
        ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
        /* Refused, and nothing moved: the line still holds the conflict and main is where it was. */
        expect(await context.port.readRef(line)).toBe(revision);
        expect(await context.port.readRef('main')).toBe(context.ours);
      }, 30_000);
    });

    describe('recording an editor’s overlapping edit (D14, RV-W5b2 R2-1)', () => {
      /** Another device's revision over `base` was applied to `main` while an editor held `base`. */
      const applied = async (theirs: string | undefined): Promise<Awaited<ReturnType<typeof twoLines>>> => {
        const context = await twoLines({ ours: 'base\n', theirs });
        await context.port.updateRef({
          name: 'main',
          expectedHead: revisionId(context.ours),
          head: revisionId(context.theirs),
        });
        await (theirs === undefined
          ? context.filesystem.unlink('a.txt')
          : context.filesystem.writeFile('a.txt', theirs));
        return context;
      };

      it('records it on the conflict line with the exact three terms, and writes nothing', async () => {
        const context = await applied('theirs\n');

        const outcome = await context.actors.recordEditorConflict({ path: 'a.txt', base: 'base\n', mine: 'mine\n' });

        expect(outcome).toMatchObject({ status: 'recorded', line, into: 'main' });
        const revision = outcome.status === 'recorded' ? outcome.revisionId : '';
        expect(await context.port.readRef(line)).toBe(revision);
        expect(await context.port.readRef('main')).toBe(context.theirs);
        expect(await context.filesystem.readFile('a.txt', 'utf8')).toBe('theirs\n');
        const opened = await run<{
          ours: string;
          theirs: string;
          text?: string;
        }>(context.actors.resolution.materialize, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
          path: 'a.txt',
        });
        expect({ ours: opened.ours, theirs: opened.theirs }).toStrictEqual({ ours: 'mine\n', theirs: 'theirs\n' });
        expect(opened.text).toContain('<<<<<<<');

        /* A reload is a fresh actor set over the same store: the decision is still there. */
        const reloaded = createRevisionActors({
          identity: testIdentity,
          port: context.port,
          projectId: exampleProjectId('project-1'),
          deviceId: () => exampleHostDeviceId('device-a'),
          filesystem: async () => context.filesystem,
        });
        const relisted = await run<{ conflicts: readonly ConflictRecord[] }>(reloaded.checkouts.listCheckouts, {
          projectId: exampleProjectId('project-1'),
        });
        expect(relisted.conflicts).toStrictEqual([{ revisionId: revision, line, into: 'main', foreign: false }]);

        await keep(context, { revisionId: revision, path: 'a.txt', side: 'mine' });
        const finished = await run<{ revisionId: string }>(context.actors.resolution.finishMerge, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });
        expect(await context.filesystem.readFile('a.txt', 'utf8')).toBe('mine\n');
        expect(await context.port.readRef('main')).toBe(finished.revisionId);
        expect(await listed(context)).toStrictEqual([]);
      }, 30_000);

      it('lists the decision at once and offers its line to the remote, through the project tree', async () => {
        const context = await applied('theirs\n');
        const tree = createProjectRevisionsActor({
          identity: testIdentity,
          port: context.port,
          projectId: exampleProjectId('project-1'),
          deviceId: () => exampleHostDeviceId('device-a'),
          filesystem: async () => context.filesystem,
        });
        tree.actor.start();
        try {
          await expect.poll(() => tree.actor.getSnapshot().context.registrySettled, { timeout: 10_000 }).toBe(true);
          /* Record what the wrapper sends the root; `send` is a prototype getter, so the instance shadows it. */
          const sent: Array<Readonly<{ type: string }>> = [];
          const original = tree.actor.send;
          Object.defineProperty(tree.actor, 'send', {
            value: (event: Parameters<typeof original>[0]) => {
              sent.push(event);
              original(event);
            },
          });

          const outcome = await tree.recordEditorConflict({ path: 'a.txt', base: 'base\n', mine: 'mine\n' });

          expect(outcome).toMatchObject({ status: 'recorded', line });
          /* The card needs no reload, and the line travels now rather than with the next save. */
          expect(sent.map((event) => event.type)).toStrictEqual(['mergeConflicted', 'syncNow']);
          await expect
            .poll(() => tree.actor.getSnapshot().context.conflicts.map((conflict) => conflict.line), {
              timeout: 10_000,
            })
            .toStrictEqual([line]);
        } finally {
          tree.actor.stop();
        }
      }, 30_000);

      it('keeps the edit a conflict when no revision holds what it was made from (RV-W6 F10)', async () => {
        const context = await twoLines({ ours: 'base\n', theirs: 'theirs\n' });
        /* A line whose every revision already holds the arrived text. */
        const only = await context.write({ 'a.txt': 'theirs\n' }, [], 'Only');
        await context.port.updateRef({ name: 'main', expectedHead: revisionId(context.ours), head: revisionId(only) });
        await context.filesystem.writeFile('a.txt', 'theirs\n');

        const outcome = await context.actors.recordEditorConflict({
          path: 'a.txt',
          base: 'never saved\n',
          mine: 'mine\n',
        });
        const revision = outcome.status === 'recorded' ? outcome.revisionId : '';
        const loaded = await run<{ paths: ReadonlyArray<{ path: string }> }>(context.actors.resolution.loadConflict, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });
        expect(loaded.paths.map((entry) => entry.path)).toStrictEqual(['a.txt']);
      }, 30_000);

      it('asks keep-or-let-go when the other side deleted the file (R2-3)', async () => {
        const context = await applied(undefined);

        const outcome = await context.actors.recordEditorConflict({ path: 'a.txt', base: 'base\n', mine: 'mine\n' });
        const revision = outcome.status === 'recorded' ? outcome.revisionId : '';
        const loaded = await run<{
          paths: ReadonlyArray<{ path: string; openable: boolean }>;
        }>(context.actors.resolution.loadConflict, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });
        expect(loaded.paths).toStrictEqual([{ path: 'a.txt', openable: false }]);

        await keep(context, { revisionId: revision, path: 'a.txt', side: 'theirs' });
        const finished = await run<{ revisionId: string }>(context.actors.resolution.finishMerge, {
          projectId: exampleProjectId('project-1'),
          revisionId: revision,
        });
        const landedTree = await context.port.readTree(revisionId(finished.revisionId));
        expect(landedTree?.has('a.txt')).toBe(false);
      }, 30_000);

      it('answers unchanged when the file is back on the bytes the edit was made from', async () => {
        const context = await twoLines({ ours: 'base\n', theirs: 'theirs\n' });

        await expect(
          context.actors.recordEditorConflict({ path: 'a.txt', base: 'base\n', mine: 'mine\n' }),
        ).resolves.toStrictEqual({ status: 'unchanged' });
        expect(await context.port.readRef(line)).toBeUndefined();
      }, 30_000);
    });
  });
}

describe('the durable queue’s writer', () => {
  const queuePath = '.git/sync-pending';

  it('serializes two overlapping writes, so a settle never tears the record (review 2 R5)', async () => {
    const writes: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' }, (real) =>
      Object.assign(Object.create(real) as RevisionFileSystem, {
        writeFile: async (path: string, content: Parameters<RevisionFileSystem['writeFile']>[1]) => {
          writes.push(path);
          if (writes.length === 1) {
            /* Hold the first write open: a keepalive answer landing while a push
             * settles is exactly this overlap, and an unserialized writer would
             * start the second write here. */
            await new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
          }
          return real.writeFile(path, content);
        },
      }),
    );
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });

    const first = run<void>(actors.sync.writePending, {
      projectId: exampleProjectId('project-1'),
      record: { version: 1, entries: [{ ref: 'refs/heads/main', reason: 'first', recordedAt: 1 }] },
    });
    await vi.waitFor(() => {
      expect(writes).toHaveLength(1);
    });
    const second = run<void>(actors.sync.writePending, {
      projectId: exampleProjectId('project-1'),
      record: { version: 1, entries: [{ ref: 'refs/tau/chats/c1', reason: 'second', recordedAt: 2 }] },
    });
    /* The second writer has not touched the filesystem at all yet. */
    await Promise.resolve();
    expect(writes).toHaveLength(1);

    releaseFirst?.();
    await Promise.all([first, second]);

    /* Last caller, last writer — and a parseable record, always. */
    const stored: unknown = JSON.parse(await filesystem.readFile(queuePath, 'utf8'));
    expect(stored).toEqual({
      version: 1,
      entries: [{ ref: 'refs/tau/chats/c1', reason: 'second', recordedAt: 2 }],
    });
  });
});

/**
 * Ruling P51 (W18 DEF-1): *Connect Tau Cloud* is the verb that registers the
 * project on it. The git server authorizes against a `project` row that, until
 * P51, only publishing ever wrote — after a push — so a never-published project
 * answered `404` on both advertisements and could not be connected at all.
 *
 * `authorize` is where it runs: before `validating` asks for an advertisement.
 */
describe('connecting a remote', () => {
  it('pauses the old destination rather than erasing its queue and tracking refs (C12)', async () => {
    const { actors, port, filesystem } = await fixture({ 'main.scad': 'cube(1);\n' });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.scad', 'cube(1);\n']]),
      provenance: { source: 'user', ...recordedBy('user-1'), createdAt: 1 },
      summary: { generated: 'Local work' },
    });
    const head = revisionId(receipt.commitId);
    await port.updateRef({ name: 'refs/remotes/origin/main', expectedHead: undefined, head });
    await port.setRemote({ name: 'origin', url: 'https://github.com/old/project.git' });
    await run<void>(actors.sync.writePending, {
      projectId: exampleProjectId('project-1'),
      record: { version: 1, entries: [{ ref: 'refs/heads/main', reason: 'offline', recordedAt: 1 }] },
    });

    await run(actors.remote.writeRemote, {
      projectId: exampleProjectId('project-1'),
      kind: 'git',
      url: 'https://github.com/new/project.git',
      provider: 'github',
      repositoryId: '22',
    });

    /* The lease a reconnect would compare against, and the work that never
     * reached any remote, both survive the replacement: policy Rule 9 pauses
     * the old destination's queue, and `SyncQueueEntry.remote` is what keeps
     * the entry from being offered to the new one. */
    expect(await port.readRef('refs/remotes/origin/main')).toBe(head);
    expect(JSON.parse(await filesystem.readFile('.git/sync-pending', 'utf8'))).toEqual({
      version: 1,
      entries: [{ ref: 'refs/heads/main', reason: 'offline', recordedAt: 1 }],
    });
    expect(await port.listRemotes()).toEqual([
      expect.objectContaining({ name: 'github-22', url: 'https://github.com/new/project.git', repositoryId: '22' }),
    ]);
  });

  /* R2: *Change backup* asks the new remote `validate`'s question before `writeRemote` replaces the old one. */
  it('probes a replacing remote under the name it would be recorded with, and records nothing (R2)', async () => {
    const { port, filesystem } = await fixture();
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await port.setRemote({ name: 'origin', url: 'https://github.com/old/project.git' });
    const before = await port.listRemotes();
    const asked: unknown[] = [];
    const registerRemoteProject = vi.fn(async (_id: string) => undefined);
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...port,
        listRemoteRefs: async (remote) => {
          asked.push(remote);
          /* Tau Cloud answers `404` until the project is registered (P51). */
          if (JSON.stringify(remote).includes('api.tau.new') && registerRemoteProject.mock.calls.length === 0) {
            throw new RevisionPortError('REMOTE_NOT_FOUND', 'No repository here yet.');
          }
          return [];
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: async () => filesystem,
      remoteUrl: (id) => `https://api.tau.new/v1/git/${id}.git`,
      registerRemoteProject,
    });

    await run(actors.remote.probe, {
      projectId: exampleProjectId('project-1'),
      kind: 'git',
      url: 'https://github.com/new/project.git',
      provider: 'github',
      repositoryId: '22',
    });
    await run(actors.remote.probe, {
      projectId: exampleProjectId('project-1'),
      kind: 'git',
      url: 'https://gitlab.example.com/o/r.git',
    });
    expect(registerRemoteProject).not.toHaveBeenCalled();
    /* Tau Cloud answers only for a registered project (P51). */
    await run(actors.remote.probe, { projectId: exampleProjectId('project-1'), kind: 'tau', url: undefined });

    expect(asked).toStrictEqual([
      { name: 'github-22', url: 'https://github.com/new/project.git' },
      { name: 'origin', url: 'https://gitlab.example.com/o/r.git' },
      { name: 'tau', url: `https://api.tau.new/v1/git/${exampleProjectId('project-1')}.git` },
      { name: 'tau', url: `https://api.tau.new/v1/git/${exampleProjectId('project-1')}.git` },
    ]);
    expect(registerRemoteProject).toHaveBeenCalledOnce();
    expect(registerRemoteProject).toHaveBeenCalledWith(exampleProjectId('project-1'));
    expect(await port.listRemotes()).toStrictEqual(before);
  });

  it('fails the probe with the new remote’s refusal and leaves the recorded remote alone (R2)', async () => {
    const { port, filesystem } = await fixture();
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await port.setRemote({ name: 'origin', url: 'https://github.com/old/project.git' });
    const before = await port.listRemotes();
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...port,
        listRemoteRefs: async () => {
          throw new RevisionPortError(
            'REMOTE_NOT_FOUND',
            'This remote has no repository at this address for your account.',
          );
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: async () => filesystem,
    });

    await expect(
      run(actors.remote.probe, {
        projectId: exampleProjectId('project-1'),
        kind: 'git',
        url: 'https://github.com/gone/project.git',
      }),
    ).rejects.toThrow('This remote has no repository at this address for your account.');
    expect(await port.listRemotes()).toStrictEqual(before);
  });

  /* P51, D11: the registering PUT is conditional on the remote's `404`, so a reconnect sends none. */
  it('registers the project on Tau Cloud only when it answers 404, and only on Tau Cloud', async () => {
    const registered: string[] = [];
    const registerRemoteProject = vi.fn(async (id: string) => {
      registered.push(id);
    });
    const listed: string[] = [];
    const { port, filesystem } = await fixture();
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await port.setRemote({ name: 'tau', url: 'https://api.tau.new/v1/git/project-1.git' });
    await port.setRemote({ name: 'origin', url: 'https://github.com/owner/repository.git' });
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...port,
        listRemoteRefs: async (remote) => {
          listed.push(typeof remote === 'string' ? remote : remote.name);
          if (registered.length === 0) {
            throw new RevisionPortError('REMOTE_NOT_FOUND', 'No repository here yet.');
          }
          return [];
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: async () => filesystem,
      registerRemoteProject,
    });

    await expect(
      run(actors.remote.validate, { remote: 'origin', url: 'https://github.com/owner/repository.git' }),
    ).rejects.toThrow('No repository here yet.');
    expect(registered).toEqual([]);

    await run(actors.remote.authorize, { kind: 'tau', url: 'https://api.tau.new/v1/git/project-1.git' });
    expect(registered).toEqual([]);
    await run(actors.remote.validate, { remote: 'tau', url: 'https://api.tau.new/v1/git/project-1.git' });
    expect(registered).toEqual([exampleProjectId('project-1')]);
    expect(listed).toEqual(['origin', 'tau', 'tau']);

    /* Registered: a reconnect lists once and sends no PUT. */
    await run(actors.remote.validate, { remote: 'tau', url: 'https://api.tau.new/v1/git/project-1.git' });
    expect(registered).toEqual([exampleProjectId('project-1')]);
    expect(listed).toEqual(['origin', 'tau', 'tau', 'tau']);
  });

  it('connects without a host that can register, as every host did before P51', async () => {
    const { actors } = await fixture();
    await expect(
      run(actors.remote.authorize, { kind: 'tau', url: 'https://api.tau.new/v1/git/project-1.git' }),
    ).resolves.toBeUndefined();
  });

  it('fails the connection with the registration’s own refusal when Tau Cloud refuses it', async () => {
    const registerRemoteProject = vi.fn(async () => {
      throw new RevisionPortError('REMOTE_FORBIDDEN', 'Only the project owner can back this project up to the cloud.', {
        status: 403,
      });
    });
    const { port, filesystem } = await fixture();
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await port.setRemote({ name: 'tau', url: 'https://api.tau.new/v1/git/project-1.git' });
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...port,
        listRemoteRefs: async () => {
          throw new RevisionPortError('REMOTE_NOT_FOUND', 'No repository here yet.');
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: async () => filesystem,
      registerRemoteProject,
    });
    await expect(
      run(actors.remote.validate, { remote: 'tau', url: 'https://api.tau.new/v1/git/project-1.git' }),
    ).rejects.toMatchObject({
      code: 'REMOTE_FORBIDDEN',
      message: 'Only the project owner can back this project up to the cloud.',
    });
    expect(registerRemoteProject).toHaveBeenCalledOnce();
  });

  /* A `410` is a tombstoned project, which a registration cannot bring back. */
  it('does not register a project Tau Cloud answers 410 for', async () => {
    const registerRemoteProject = vi.fn(async () => undefined);
    const { port, filesystem } = await fixture();
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await port.setRemote({ name: 'tau', url: 'https://api.tau.new/v1/git/project-1.git' });
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...port,
        listRemoteRefs: async () => {
          throw new RevisionPortError('REMOTE_NOT_FOUND', 'This project was deleted.', { status: 410 });
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: async () => filesystem,
      registerRemoteProject,
    });
    await expect(
      run(actors.remote.validate, { remote: 'tau', url: 'https://api.tau.new/v1/git/project-1.git' }),
    ).rejects.toThrow('This project was deleted.');
    expect(registerRemoteProject).not.toHaveBeenCalled();
  });
});

/**
 * EQ6 / W10.6: the layout is data, so revisions read the classifier they are given.
 *
 * Four `classify` sites inside the actor closure and one in `portable-tree.ts`
 * imported Tau's own registry directly, which made the rule "what Tau's layout
 * says" rather than "what this project's policy says" — the same coupling D6
 * removed from the composed view in L1.
 */
describe('the path policy a project is given', () => {
  /* Everything under `drawings/` is this policy's derived output; nothing else
   * is. Tau's own rows say the opposite about all four of these paths, so a
   * capture that still read the registry cannot pass. */
  const testPolicy = {
    classify: (path: string) =>
      path.startsWith('drawings/') ? { ...unlistedPathClassification, versioned: false } : unlistedPathClassification,
  };

  it('excludes what that policy says and captures what Tau’s own rows would hide', async () => {
    const { port, actors, filesystem } = await fixture({ 'main.ts': 'export const size = 1;\n' }, (given) => given, {
      policy: testPolicy,
    });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    /* The ignore rules init derived from Tau's own registry, which a store under this policy
     * would not carry: a cut honours a checkout's ignore rules, so only the policy is left to decide. */
    await filesystem.writeFile('.gitignore', '');
    await filesystem.writeFile('.git/info/exclude', '');
    await filesystem.writeFile('drawings/plan.dxf', 'DXF\n');
    await filesystem.writeFile('node_modules/left/index.js', 'module.exports = 1;\n');
    await filesystem.writeFile('thumbnail.webp', 'not really an image\n');

    const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
    });
    const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: exampleCheckoutId('live'),
      cutId: cut.cutId,
      treeId: cut.treeId,
      parents: [],
      trigger: 'save',
      leaseIds: [],
    });
    const tree = await port.readTree(revisionId(written.revisionId));
    const paths = (tree?.entries() ?? []).map((entry) => entry.path).sort();

    /* This policy's own exclusion holds… */
    expect(paths).not.toContain('drawings/plan.dxf');
    /* …and Tau's, which this project never named, does not apply. */
    expect(paths).toContain('node_modules/left/index.js');
    expect(paths).toContain('thumbnail.webp');
  }, 30_000);
});

describe('the revision stream subscription (W5b; RV-W5b F3, F5, F9)', () => {
  type Stream = { handlers: RevisionStreamHandlers; stopped: boolean };
  const subscription = () => {
    const streams: Stream[] = [];
    const actors = createRevisionActors({
      identity: testIdentity,
      port: { init: vi.fn(async () => undefined) } as unknown as RevisionPort,
      projectId: exampleProjectId('p'),
      filesystem: () => {
        throw new Error('unused');
      },
      remoteMoves: (_input, handlers) => {
        const stream: Stream = { handlers, stopped: false };
        streams.push(stream);
        return () => {
          stream.stopped = true;
        };
      },
    });
    const actor = createActor(actors.sync.remoteMoves, { input: { projectId: exampleProjectId('p') } });
    actor.start();
    return { actors, actor, streams };
  };
  const refusal = new RevisionPortError('REMOTE_UNAUTHORIZED', 'This credential cannot read the stream.');

  it('ignores a late refusal from a stream it already stopped, so the live one stays owned (F3)', () => {
    const { actor, streams } = subscription();
    actor.send({ type: 'watch', remote: 'tau' });
    actor.send({ type: 'unwatch' });
    actor.send({ type: 'watch', remote: 'tau' });
    expect(streams).toHaveLength(2);

    streams[0]?.handlers.refused(refusal);
    actor.send({ type: 'unwatch' });

    expect(streams[1]?.stopped).toBe(true);
    actor.stop();
  });

  it('does not re-read a stream that refused this session until the remote is watched afresh (F5)', () => {
    const { actor, streams } = subscription();
    actor.send({ type: 'watch', remote: 'tau' });
    streams[0]?.handlers.refused(refusal);

    /* Every open re-sends `watch`: a refused stream must not become a request per pull. */
    actor.send({ type: 'watch', remote: 'tau' });
    expect(streams).toHaveLength(1);

    actor.send({ type: 'unwatch' });
    actor.send({ type: 'watch', remote: 'tau' });
    expect(streams).toHaveLength(2);
    actor.stop();
  });

  it('lets a stopped open pull go without waiting out the tail (F9)', async () => {
    const { actors, actor } = subscription();
    actor.send({ type: 'watch', remote: 'tau' });
    const fetch = createActor(actors.sync.fetch, {
      input: { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 },
    });
    fetch.subscribe({ error: () => undefined });
    fetch.start();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });

    fetch.stop();
    const stopped = performance.now();
    await actors.settled();

    expect(performance.now() - stopped).toBeLessThan(1000);
    actor.stop();
  });

  /* W13e: the echo of this device's own push costs no git request at all. */
  it('pulls on an entry only when a ref it moved is at a head this device does not hold', async () => {
    const context = await fixture({ 'main.ts': 'base\n' });
    await context.port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const commit = async (content: string): Promise<RevisionId> => {
      const receipt = await context.port.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree([['main.ts', content]]),
        provenance: { source: 'user', ...recordedBy('device-a'), createdAt: 1 },
        summary: { generated: 'Main' },
      });
      return revisionId(receipt.commitId);
    };
    const pushed = await commit('pushed\n');
    const theirs = await commit('theirs\n');
    /* What this device's push left: main's tracking ref, and a chat ref native
     * `git push` writes no tracking ref for. */
    await context.port.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: pushed });
    await context.port.updateRef({ name: 'refs/tau/chats/c1', expectedHead: undefined, head: pushed });
    const transport = { listRemoteRefs: 0, fetch: 0 };
    let reading = 0;
    let stream: RevisionStreamHandlers | undefined;
    const actors = createRevisionActors({
      identity: testIdentity,
      port: {
        ...context.port,
        readRef: async (name) => {
          reading += 1;
          try {
            return await context.port.readRef(name);
          } finally {
            reading -= 1;
          }
        },
        listRemoteRefs: async () => {
          transport.listRemoteRefs += 1;
          return [{ name: 'refs/heads/main', head: pushed }];
        },
        fetch: async () => {
          transport.fetch += 1;
          return { refs: [] };
        },
      },
      projectId: exampleProjectId('project-1'),
      filesystem: () => context.filesystem,
      remoteMoves: (_input, handlers) => {
        stream = handlers;
        return () => undefined;
      },
    });
    /* The host's pull on every move it is told of: the scheduler's `remoteMoved` → `sync.fetch`. */
    const pulls: Array<Promise<unknown>> = [];
    const host = createActor(
      createMachine({
        invoke: { id: 'moves', src: actors.sync.remoteMoves, input: { projectId: exampleProjectId('project-1') } },
        on: {
          remoteMoved: (_, enq) => {
            enq(() => {
              pulls.push(run(actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 10_000 }));
            });
            return {};
          },
        },
      }),
    );
    host.start();
    host.getSnapshot().children['moves']?.send({ type: 'watch', remote: 'tau' });
    stream?.watching?.();
    const deliver = async (moved: readonly string[], heads: ReadonlyArray<readonly [string, string]>) => {
      stream?.moved({ generation: 1, refs: moved, heads: new Map(heads) });
      await vi.waitFor(() => {
        expect(reading).toBe(0);
      });
      await Promise.all(pulls);
      return { pulls: pulls.length, ...transport };
    };

    /* The echo: main at the head its push tracked, the chat at the local head it pushed, and an
     * operation log, which is never pulled. */
    await expect(
      deliver(
        ['refs/heads/main', 'refs/tau/chats/c1', 'refs/tau/ops/device-b'],
        [
          ['refs/heads/main', pushed],
          ['refs/tau/chats/c1', pushed],
          ['refs/tau/ops/device-b', theirs],
        ],
      ),
    ).resolves.toEqual({ pulls: 0, listRemoteRefs: 0, fetch: 0 });
    /* Another device's head pulls. */
    await expect(deliver(['refs/heads/main'], [['refs/heads/main', theirs]])).resolves.toMatchObject({
      pulls: 1,
      listRemoteRefs: 1,
    });
    /* So does an entry without heads — an older server's, or a removal. */
    await expect(deliver(['refs/heads/main'], [])).resolves.toMatchObject({ pulls: 2, listRemoteRefs: 2 });
    host.stop();
  }, 30_000);
});

describe('the fact a released turn publishes', () => {
  const released = {
    turnId: exampleTurnId('turn-1'),
    chatId: exampleChatId('chat-1'),
    runId: exampleRunId('run-1'),
    checkoutId: exampleCheckoutId('checkout-1'),
  } as const;

  /* P4: the machine's `reason` is a diagnostic — "The checkout did not settle
   * the cut in time." names a thing a person has never heard of — so the
   * category travels beside it and the page chooses the words. */
  it('carries the refusal’s category beside its diagnostic', () => {
    expect(
      describeTurnRelease({
        ...released,
        outcome: 'failed',
        reason: 'The checkout could not record the turn.',
        code: 'BASE_CUT_FAILED',
      }),
    ).toMatchObject({ type: 'turn.failed', code: 'BASE_CUT_FAILED' });
  });

  /* E5: a failure nothing classified carries no code at all, and the page says
   * its own fallback rather than a sentence nobody can act on. */
  it('omits the category entirely when the failure carried none', () => {
    const failure = describeTurnRelease({ ...released, outcome: 'failed', reason: 'ENOENT: no such file' });

    expect(failure).toMatchObject({ reason: 'ENOENT: no such file' });
    expect(failure === undefined ? [] : Object.keys(failure)).not.toContain('code');
  });

  /* A release is not an unclassified failure: the turn was let go before it
   * recorded anything, and the page can say exactly that. */
  it('names a released turn with its own category', () => {
    expect(describeTurnRelease({ ...released, outcome: 'released' })).toMatchObject({
      reason: 'The turn ended before it recorded a revision.',
      code: 'TURN_RELEASED',
    });
  });

  it('stays silent for the outcomes that settle through their own fact', () => {
    expect(describeTurnRelease({ ...released, outcome: 'finalized' })).toBeUndefined();
    expect(describeTurnRelease({ ...released, outcome: 'conflicted' })).toBeUndefined();
  });
});

/*
 * The operator's "open the UI, model waits": a pull writes the checkout before
 * its large objects arrive, a missing object as its pointer, and fills each one
 * as it lands. The pointer is what the store records, so nothing is owed meanwhile.
 */
describe('opening before large objects arrive', () => {
  it('writes the checkout at once, holds a missing object as its pointer, and fills it as it lands', async () => {
    const reports: LargeObjectsReport[] = [];
    const part = 'solid part\n';
    const { pointer, bytes: pointerBytes } = lfsPointerFor(new TextEncoder().encode(part));
    let release: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { port: real, filesystem } = await fixture();
    await real.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await real.setHead(revisionBranchName('main'));
    const receipt = await real.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([
        [generatedGitattributesPath, generatedGitattributesContent(undefined)],
        ['main.scad', 'import("models/part.step");\n'],
        ['models/part.step', part],
      ]),
      provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 9, 29) },
      summary: { generated: 'Remote' },
    });
    const remote = revisionId(receipt.commitId);
    await real.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: remote });
    /* As a fetch leaves it: the pointer is recorded, the bytes are not here yet. */
    const objectFile = `.git/${lfsObjectPath(pointer.oid)}`;
    await filesystem.unlink(objectFile);
    /* The transfer lands when the test says so. */
    const port: RevisionPort = {
      ...real,
      readTree: async (id, options) => {
        if (options?.largeObjects === 'local') {
          return real.readTree(id, options);
        }
        await arrived;
        await filesystem.writeFile(objectFile, part);
        options?.onLargeObject?.(pointer.oid, new TextEncoder().encode(part));
        return real.readTree(id);
      },
      /* The fill asks for its placeholders' objects by oid (Tau #2013): the same transfer. */
      fetchLargeObjects: async (_pointers, options) => {
        await arrived;
        await filesystem.writeFile(objectFile, part);
        options?.onLargeObject?.(pointer.oid, new TextEncoder().encode(part));
        return new Map([[pointer.oid, new TextEncoder().encode(part)]]);
      },
    };
    const actors = createRevisionActors({
      identity: testIdentity,
      port,
      projectId: exampleProjectId('project-1'),
      filesystem: async () => filesystem,
      onLargeObjects: (report) => reports.push(report),
    });

    await expect(run(actors.sync.fastForward, { remote: 'tau', branch: 'main' })).resolves.toMatchObject({
      checkoutId: exampleCheckoutId('live'),
      revisionId: remote,
    });
    expect(await filesystem.readFile('main.scad', 'utf8')).toBe('import("models/part.step");\n');
    expect(await filesystem.readFile('models/part.step')).toStrictEqual(pointerBytes);
    await vi.waitFor(() => {
      expect(reports.at(-1)?.facet).toMatchObject({ phase: 'fetching', paths: ['models/part.step'], totalObjects: 1 });
    });
    /* A placeholder is not work: the checkout records exactly the head's tree. */
    const live = await captureRevisionTree(filesystem, { exclude: (path) => !classify(path).versioned });
    const recorded = await real.readRevision(remote);
    expect(revisionTreeId(cleanLargeObjects(live).tree, 'sha1')).toBe(recorded?.treeId);

    release();
    await vi.waitFor(() => {
      expect(reports.at(-1)?.facet).toBeUndefined();
    });
    expect(await filesystem.readFile('models/part.step', 'utf8')).toBe(part);
  }, 30_000);
  /* STO-25 E4f: the model waits on its render closure's large objects, so the open's fill asks for them first. */
  it('asks for the render closure’s large objects before any other when an open lands placeholders', async () => {
    const reports: LargeObjectsReport[] = [];
    const encoder = new TextEncoder();
    const entry = 'solid entry\n';
    const other = 'solid other\n';
    const entryPointer = lfsPointerFor(encoder.encode(entry)).pointer;
    const otherPointer = lfsPointerFor(encoder.encode(other)).pointer;
    const { port: real, filesystem } = await fixture();
    await real.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await real.setHead(revisionBranchName('main'));
    const receipt = await real.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([
        [generatedGitattributesPath, generatedGitattributesContent(undefined)],
        /* Before the entry in tree order: without the closure, the fill would ask for it first. */
        ['assets/a-other.step', other],
        ['models/part.step', entry],
        [
          'tau.json',
          serializeProjectManifest({
            $schema: projectManifestSchemaUrl,
            name: 'Bracket',
            description: '',
            tags: [],
            assets: { main: { entryPath: 'models/part.step', thumbnail: 'assets/a-other.step' } },
          }),
        ],
      ]),
      provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 11, 3) },
      summary: { generated: 'Remote' },
    });
    const remote = revisionId(receipt.commitId);
    await real.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: remote });
    await filesystem.unlink(`.git/${lfsObjectPath(entryPointer.oid)}`);
    await filesystem.unlink(`.git/${lfsObjectPath(otherPointer.oid)}`);
    const asked: string[][] = [];
    const port: RevisionPort = {
      ...real,
      /* Records what the transfer is told to ask for first, then lands nothing: the order is the fact here. */
      fetchLargeObjects: async (_pointers, options) => {
        asked.push([...(options?.firstLargeObjects?.() ?? [])]);
        return new Map();
      },
    };
    const actors = createRevisionActors({
      identity: testIdentity,
      port,
      projectId: exampleProjectId('project-1'),
      filesystem: async () => filesystem,
      onLargeObjects: (report) => reports.push(report),
    });

    await run(actors.sync.fastForward, { remote: 'tau', branch: 'main' });
    await vi.waitFor(() => {
      expect(asked.length).toBeGreaterThan(0);
    });
    /* The entry the kernel opens; the thumbnail is not read to render, so it keeps its place in the queue. */
    expect(asked[0]).toStrictEqual([entryPointer.oid]);
    await actors.settled();
  }, 30_000);
  /* Review of #2010: a flush reads the attributes a capture reads, so an ignored attributes file never decides a fill. */
  it('fills a placeholder an ignored attributes file would untrack, as the capture and the look read it', async () => {
    const reports: LargeObjectsReport[] = [];
    const part = 'solid part\n';
    const { pointer, bytes: pointerBytes } = lfsPointerFor(new TextEncoder().encode(part));
    const arrived = Promise.withResolvers<void>();
    const { port: real, filesystem } = await fixture();
    await real.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await real.setHead(revisionBranchName('main'));
    const receipt = await real.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([
        [generatedGitattributesPath, generatedGitattributesContent(undefined)],
        ['.gitignore', 'models/.gitattributes\n'],
        ['main.scad', 'import("models/part.step");\n'],
        ['models/part.step', part],
      ]),
      provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 10, 16) },
      summary: { generated: 'Remote' },
    });
    const remote = revisionId(receipt.commitId);
    await real.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: remote });
    const objectFile = `.git/${lfsObjectPath(pointer.oid)}`;
    await filesystem.unlink(objectFile);
    const deliver = async (onLargeObject?: (oid: string, content: Uint8Array<ArrayBuffer>) => void): Promise<void> => {
      await arrived.promise;
      await filesystem.writeFile(objectFile, part);
      onLargeObject?.(pointer.oid, new TextEncoder().encode(part));
    };
    const port: RevisionPort = {
      ...real,
      readTree: async (id, options) => {
        if (options?.largeObjects === 'local') {
          return real.readTree(id, options);
        }
        await deliver(options?.onLargeObject);
        return real.readTree(id);
      },
      fetchLargeObjects: async (_pointers, options) => {
        await deliver(options?.onLargeObject);
        return new Map([[pointer.oid, new TextEncoder().encode(part)]]);
      },
    };
    const actors = createRevisionActors({
      identity: testIdentity,
      port,
      projectId: exampleProjectId('project-1'),
      filesystem: async () => filesystem,
      onLargeObjects: (report) => reports.push(report),
    });

    await run(actors.sync.fastForward, { remote: 'tau', branch: 'main' });
    expect(await filesystem.readFile('models/part.step')).toStrictEqual(pointerBytes);
    /* A file the person keeps out of the project: Git reads no attributes from it, and neither does the fill. */
    await filesystem.writeFile('models/.gitattributes', '*.step -filter\n');
    arrived.resolve();
    await vi.waitFor(() => {
      expect(reports.at(-1)?.facet).toBeUndefined();
    });
    expect(await filesystem.readFile('models/part.step', 'utf8')).toBe(part);
  }, 30_000);
  /* W11.3: a checkout over the host's store clones each object in place of writing bytes it read. */
  it.runIf(gitToolchainOnPath)(
    'lands each object from the store when the checkout declares large-object sources',
    async () => {
      const reports: LargeObjectsReport[] = [];
      /* The report that ends the fill, not a poll: the fill spawns git, which can outlast a poll's one second. */
      const filled = Promise.withResolvers<void>();
      const part = new TextEncoder().encode('solid part\n'.repeat(4096));
      const { pointer, bytes: pointerBytes } = lfsPointerFor(part);
      const gate = Promise.withResolvers<void>();
      const harness = await nativeHarness(exampleProjectId('project-1'), 'tau-revision-effects-store-');
      roots.push(harness.root);
      const real = harness.port;
      await real.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      await real.setHead(revisionBranchName('main'));
      const receipt = await real.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree([
          [generatedGitattributesPath, generatedGitattributesContent(undefined)],
          ['main.scad', 'import("models/part.step");\n'],
          ['models/part.step', part],
        ]),
        provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 10, 8) },
        summary: { generated: 'Remote' },
      });
      const remote = revisionId(receipt.commitId);
      await real.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: remote });
      const store = join(harness.liveRoot, '.git', 'lfs', 'objects');
      const objectFile = join(harness.liveRoot, '.git', lfsObjectPath(pointer.oid));
      const held = await readFile(objectFile);
      await rm(objectFile);
      const reads: Array<string | undefined> = [];
      const port: RevisionPort = {
        ...real,
        readTree: async (id, options) => {
          if (options?.largeObjects === 'local') {
            return real.readTree(id, options);
          }
          reads.push(options?.largeObjects);
          await gate.promise;
          await writeFile(objectFile, held);
          return real.readTree(id, options);
        },
      };
      const filesystem = new NodeFsProvider(harness.liveRoot, { largeObjectStore: store });
      const batches = vi.spyOn(filesystem, 'applyBatch');
      const actors = createRevisionActors({
        identity: testIdentity,
        port,
        projectId: exampleProjectId('project-1'),
        filesystem: async () => filesystem,
        onLargeObjects: (report) => {
          reports.push(report);
          if (report.facet === undefined && reports.some(({ facet }) => facet !== undefined)) {
            filled.resolve();
          }
        },
      });

      await run(actors.sync.fastForward, { remote: 'tau', branch: 'main' });
      expect(await filesystem.readFile('models/part.step')).toStrictEqual(pointerBytes);
      gate.resolve();
      await filled.promise;

      expect(reads).toContain('stored');
      expect(await filesystem.readFile('models/part.step')).toStrictEqual(part);
      const sourced = batches.mock.calls
        .flatMap(([entries]) => entries)
        .filter((entry) => entry.op === 'write' && 'largeObject' in entry.data);
      expect(sourced).toHaveLength(1);
      expect(sourced[0]).toMatchObject({ data: { largeObject: pointer.oid, size: part.byteLength } });
    },
    60_000,
  );

  /* W11.3 review: an object gone from the store between the read and the clone is brought as bytes, never a failed fill. */
  it.runIf(gitToolchainOnPath)(
    'writes the bytes of an object the store lost before its clone, fetched by its oid',
    async () => {
      const reports: LargeObjectsReport[] = [];
      /* The report that ends the fill, not a poll: the fill spawns git, which can outlast a poll's one second. */
      const filled = Promise.withResolvers<void>();
      const part = new TextEncoder().encode('solid part\n'.repeat(4096));
      const { pointer } = lfsPointerFor(part);
      const harness = await nativeHarness(exampleProjectId('project-1'), 'tau-revision-effects-unstored-');
      roots.push(harness.root);
      const real = harness.port;
      await real.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      await real.setHead(revisionBranchName('main'));
      const receipt = await real.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree([
          [generatedGitattributesPath, generatedGitattributesContent(undefined)],
          ['main.scad', 'import("models/part.step");\n'],
          ['models/part.step', part],
        ]),
        provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 10, 8) },
        summary: { generated: 'Remote' },
      });
      const remote = revisionId(receipt.commitId);
      await real.updateRef({ name: 'refs/remotes/tau/main', expectedHead: undefined, head: remote });
      const store = join(harness.liveRoot, '.git', 'lfs', 'objects');
      const objectFile = join(harness.liveRoot, '.git', lfsObjectPath(pointer.oid));
      const held = await readFile(objectFile);
      await rm(objectFile);
      const fetched: string[][] = [];
      const port: RevisionPort = {
        ...real,
        readTree: async (id, options) => {
          if (options?.largeObjects !== 'stored') {
            return real.readTree(id, options);
          }
          /* The store holds it when the read answers, and loses it (a prune) before the clone. */
          await writeFile(objectFile, held);
          const tree = await real.readTree(id, options);
          await rm(objectFile);
          return tree;
        },
        fetchLargeObjects: async (pointers) => {
          fetched.push(pointers.map(({ oid }) => oid));
          return new Map([[pointer.oid, part]]);
        },
      };
      const filesystem = new NodeFsProvider(harness.liveRoot, { largeObjectStore: store });
      const batches = vi.spyOn(filesystem, 'applyBatch');
      const actors = createRevisionActors({
        identity: testIdentity,
        port,
        projectId: exampleProjectId('project-1'),
        filesystem: async () => filesystem,
        onLargeObjects: (report) => {
          reports.push(report);
          if (report.facet === undefined && reports.some(({ facet }) => facet !== undefined)) {
            filled.resolve();
          }
        },
      });

      await run(actors.sync.fastForward, { remote: 'tau', branch: 'main' });
      await filled.promise;

      expect(await filesystem.readFile('models/part.step')).toStrictEqual(part);
      expect(fetched).toStrictEqual([[pointer.oid]]);
      const writes = batches.mock.calls.flatMap(([entries]) => entries).filter((entry) => entry.op === 'write');
      expect(writes.some((entry) => 'largeObject' in entry.data)).toBe(true);
      expect(
        writes.some((entry) => entry.data instanceof Uint8Array && entry.data.byteLength === part.byteLength),
      ).toBe(true);
      expect(reports.some((report) => report.facet?.error !== undefined)).toBe(false);
    },
    60_000,
  );

  /* A project a reload left mid-download: its checkout holds the part's pointer, and the store lacks the bytes. */
  const leftMidDownload = async () => {
    const reports: LargeObjectsReport[] = [];
    const part = 'solid part\n';
    const { pointer, bytes: pointerBytes } = lfsPointerFor(new TextEncoder().encode(part));
    const gate = Promise.withResolvers<void>();
    const { port: real, filesystem } = await fixture();
    await real.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const receipt = await real.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([
        [generatedGitattributesPath, generatedGitattributesContent(undefined)],
        ['main.scad', 'import("models/part.step");\n'],
        ['models/part.step', part],
      ]),
      provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 9, 29) },
      summary: { generated: 'Remote' },
    });
    const head = revisionId(receipt.commitId);
    await real.updateRef({ name: 'refs/heads/main', expectedHead: undefined, head });
    await real.setHead(revisionBranchName('main'));
    const objectFile = `.git/${lfsObjectPath(pointer.oid)}`;
    await filesystem.unlink(objectFile);
    /* As the pull leaves the checkout: the head's attributes file, then its files. */
    await filesystem.writeFile(generatedGitattributesPath, generatedGitattributesContent(undefined));
    await filesystem.writeFile('main.scad', 'import("models/part.step");\n');
    await filesystem.mkdir('models', { recursive: true });
    await filesystem.writeFile('models/part.step', pointerBytes);
    const signals: AbortSignal[] = [];
    const port: RevisionPort = {
      ...real,
      readTree: async (id, options) => {
        if (options?.largeObjects === 'local' || id !== head) {
          return real.readTree(id, options);
        }
        if (options?.signal !== undefined) {
          signals.push(options.signal);
        }
        const aborted = new Promise<never>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        });
        await Promise.race([gate.promise, aborted]);
        await filesystem.writeFile(objectFile, part);
        options?.onLargeObject?.(pointer.oid, new TextEncoder().encode(part));
        return real.readTree(id);
      },
      /* The fill asks for its placeholders' objects by oid (Tau #2013): the same transfer. */
      fetchLargeObjects: async (_pointers, options) => {
        if (options?.signal !== undefined) {
          signals.push(options.signal);
        }
        const aborted = new Promise<never>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        });
        await Promise.race([gate.promise, aborted]);
        await filesystem.writeFile(objectFile, part);
        options?.onLargeObject?.(pointer.oid, new TextEncoder().encode(part));
        return new Map([[pointer.oid, new TextEncoder().encode(part)]]);
      },
    };
    const actors = createRevisionActors({
      identity: testIdentity,
      port,
      projectId: exampleProjectId('project-1'),
      filesystem: async () => filesystem,
      onLargeObjects: (report) => reports.push(report),
    });
    return {
      actors,
      real,
      filesystem,
      reports,
      part,
      pointerBytes,
      signals,
      land: () => {
        gate.resolve();
      },
    };
  };

  it('resumes as the root starts, with no capture or pull to prompt it', async () => {
    const project = await leftMidDownload();
    await vi.waitFor(() => {
      expect(project.reports.at(-1)?.facet).toMatchObject({ phase: 'fetching', paths: ['models/part.step'] });
    });
    project.land();
    await vi.waitFor(() => {
      expect(project.reports.at(-1)?.facet).toBeUndefined();
    });
    expect(await project.filesystem.readFile('models/part.step', 'utf8')).toBe(project.part);
  }, 30_000);

  /* D9: a placeholder reads as pending, never its pointer text; `materialize` makes it a file. */
  it('reads a placeholder as pending until its object is here, and materializes it on request', async () => {
    const project = await leftMidDownload();
    await vi.waitFor(() => {
      expect(project.reports.at(-1)?.facet).toMatchObject({ phase: 'fetching' });
    });
    expect(await project.actors.readContent(undefined, 'models/part.step')).toMatchObject({
      outcome: 'pending',
      reason: 'filling',
    });
    expect(await project.actors.readContent(undefined, 'main.scad')).toStrictEqual({
      outcome: 'bytes',
      data: new TextEncoder().encode('import("models/part.step");\n'),
    });
    const materializing = project.actors.materialize(undefined, ['models/part.step']);
    project.land();
    await materializing;
    expect(await project.filesystem.readFile('models/part.step', 'utf8')).toBe(project.part);
    expect(await project.actors.readContent(undefined, 'models/part.step')).toStrictEqual({
      outcome: 'bytes',
      data: new TextEncoder().encode(project.part),
    });
    await expect(project.actors.readContent(exampleCheckoutId('nowhere'), 'main.scad')).rejects.toMatchObject({
      code: 'CHECKOUT_CONFLICT',
    });
  }, 30_000);

  it('reads a placeholder from the store when its object is here but not yet written', async () => {
    const project = await leftMidDownload();
    await vi.waitFor(() => {
      expect(project.signals).toHaveLength(1);
    });
    const { pointer } = lfsPointerFor(new TextEncoder().encode(project.part));
    await project.filesystem.writeFile(`.git/${lfsObjectPath(pointer.oid)}`, project.part);
    expect(await project.actors.readContent(undefined, 'models/part.step')).toStrictEqual({
      outcome: 'bytes',
      data: new TextEncoder().encode(project.part),
    });
    /* Read, not written: the checkout still holds the pointer until the fill writes it. */
    expect(await project.filesystem.readFile('models/part.step')).toStrictEqual(project.pointerBytes);
    await project.actors.settled();
  }, 30_000);

  it('stops the fill when the project closes, and writes nothing after', async () => {
    const project = await leftMidDownload();
    await vi.waitFor(() => {
      expect(project.signals).toHaveLength(1);
    });
    await project.actors.settled();
    expect(project.signals[0]?.aborted).toBe(true);
    project.land();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(await project.filesystem.readFile('models/part.step')).toStrictEqual(project.pointerBytes);
  }, 30_000);

  it('begins the fill again after a branch switch replaces the placeholders', async () => {
    const project = await leftMidDownload();
    await vi.waitFor(() => {
      expect(project.reports.at(-1)?.facet).toMatchObject({ phase: 'fetching' });
    });
    const other = await project.real.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.scad', 'cube(1);\n']]),
      provenance: { source: 'user', ...recordedBy('grace'), createdAt: Date.UTC(2026, 9, 29) },
      summary: { generated: 'Other' },
    });
    await project.real.updateRef({
      name: 'refs/heads/other',
      expectedHead: undefined,
      head: revisionId(other.commitId),
    });
    await run(project.actors.branch.applySwitch, {
      projectId: exampleProjectId('project-1'),
      branch: 'other',
      checkoutId: undefined,
    });
    await vi.waitFor(() => {
      expect(project.reports.at(-1)?.facet).toBeUndefined();
    });
    expect(project.signals[0]?.aborted).toBe(true);
  }, 30_000);
});

/*
 * Rule 13 through the gate (I5): the cut predicts the tree the writer records,
 * so both keep an entry unchanged from the checkout's head as the head holds
 * it — here, a file committed as a blob before the attributes named it.
 */
for (const actorSet of actorSets) {
  describe.runIf(actorSet.enabled)(
    `a cut after the attributes start naming a committed blob — ${actorSet.name}`,
    () => {
      it('predicts the recorded tree, keeps the blob a blob and makes only new content a pointer', async () => {
        const layer = 'layered art\n'.repeat(200);
        const { port, actors, filesystem } = await fixture(
          { 'main.scad': 'cube(1);\n', 'art.layer': layer },
          undefined,
          {
            actorSet: actorSet.name,
          },
        );
        await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
        const cutOnce = async (parents: readonly string[]) => {
          const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
            checkoutId: exampleCheckoutId('live'),
            trigger: 'save',
          });
          const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
            checkoutId: exampleCheckoutId('live'),
            cutId: cut.cutId,
            treeId: cut.treeId,
            parents,
            trigger: 'save',
            leaseIds: [],
          });
          await port.updateRef({
            name: 'main',
            expectedHead: parents[0] === undefined ? undefined : revisionId(parents[0]),
            head: revisionId(written.revisionId),
          });
          return { cut, written };
        };
        const first = await cutOnce([]);
        const attributes = await filesystem.readFile(generatedGitattributesPath, 'utf8');
        await filesystem.writeFile(
          generatedGitattributesPath,
          `${attributes}*.layer filter=lfs diff=lfs merge=lfs -text\n`,
        );
        await filesystem.writeFile('new.layer', 'new art\n'.repeat(200));

        const second = await cutOnce([first.written.revisionId]);

        const recorded = await port.readRevision(revisionId(second.written.revisionId));
        expect(recorded?.treeId).toBe(second.cut.treeId);
        const listing = new Map(
          ((await port.listTree?.(revisionId(second.written.revisionId))) ?? []).map((entry) => [entry.path, entry]),
        );
        const before = new Map(
          ((await port.listTree?.(revisionId(first.written.revisionId))) ?? []).map((entry) => [entry.path, entry]),
        );
        expect(listing.get('art.layer')?.oid).toBe(before.get('art.layer')?.oid);
        expect(listing.get('new.layer')?.oid).toBe(
          blobOid(lfsPointerFor(new TextEncoder().encode('new art\n'.repeat(200))).bytes, 'sha1'),
        );
      }, 30_000);
    },
  );
}

/*
 * The checkout's own Git ignore rules decide what a cut leaves out, on both
 * legs alike (I5): its `.gitignore` files, nested, and the store's
 * `info/exclude`, read as Git reads them; a tracked path is never left out.
 */
describe("a cut honours the checkout's own Git ignore rules on both legs", () => {
  it.each([false, true])(
    "records the same tree on each leg, leaving out ignored untracked files and keeping tracked ones (the store's core.ignoreCase %s)",
    async (ignoreCase) => {
      const cutTwice = async (actorSet: ActorSet['name']): Promise<readonly [string, readonly string[]]> => {
        const { port, actors, filesystem, root } = await fixture({ 'main.scad': 'cube(1);\n' }, undefined, {
          actorSet,
        });
        await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
        /* The store's own setting, which both legs read: the native harness keeps its repository in `project/`. */
        execFileSync('git', ['config', 'core.ignoreCase', String(ignoreCase)], {
          cwd: actorSet === 'native-git' ? join(root, 'project') : root,
        });
        const cutOnce = async (parents: readonly string[]): Promise<string> => {
          const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
            checkoutId: exampleCheckoutId('live'),
            trigger: 'save',
          });
          const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
            checkoutId: exampleCheckoutId('live'),
            cutId: cut.cutId,
            treeId: cut.treeId,
            parents,
            trigger: 'save',
            leaseIds: [],
          });
          await port.updateRef({
            name: 'main',
            expectedHead: parents[0] === undefined ? undefined : revisionId(parents[0]),
            head: revisionId(written.revisionId),
          });
          return written.revisionId;
        };
        await filesystem.writeFile('notes.log', 'tracked before the rule\n');
        const first = await cutOnce([]);
        const ignore = await filesystem.readFile(generatedIgnorePath, 'utf8');
        await filesystem.writeFile(generatedIgnorePath, `${ignore}*.log\nbuild/\n*.secret\n!keep.secret\n`);
        await filesystem.writeFile('models/.gitignore', '/local.step\n');
        for (const [path, content] of [
          ['notes.log', 'tracked, and changed\n'],
          ['new.log', 'untracked\n'],
          ['build/out.stl', 'solid\n'],
          ['docs/build/page.html', '<p>\n'],
          ['a.secret', 'x\n'],
          ['keep.secret', 'kept\n'],
          ['models/local.step', 'solid local\n'],
          ['models/deep/local.step', 'solid deep\n'],
          ['Upper.LOG', 'ignored only where case folds\n'],
          /* Beside no `build/` of its own: on a case-insensitive disk (Windows, macOS) `Build/` would be `build/`. */
          ['models/Build/case.stl', 'solid\n'],
        ] as const) {
          // oxlint-disable-next-line no-await-in-loop -- parents first, one file at a time.
          await filesystem.writeFile(path, content);
        }
        const second = await cutOnce([first]);
        const record = await port.readRevision(revisionId(second));
        const tree = await port.readTree(revisionId(second));
        return [record!.treeId, (tree?.entries() ?? []).map(({ path }) => path).toSorted()];
      };

      const legs = await Promise.all(
        actorSets.filter(({ enabled }) => enabled).map(async ({ name }) => cutTwice(name)),
      );

      expect(new Set(legs.map(([treeId]) => treeId)).size).toBe(1);
      expect(legs[0]![1]).toStrictEqual([
        '.gitattributes',
        '.gitignore',
        ...(ignoreCase ? [] : ['Upper.LOG']),
        'keep.secret',
        'main.scad',
        'models/.gitignore',
        ...(ignoreCase ? [] : ['models/Build/case.stl']),
        'models/deep/local.step',
        'notes.log',
      ]);
    },
    60_000,
  );
});

/*
 * A4: opening a project writes nothing in the tracked tree (I4). A project an
 * older build created carries Tau's ignore block and no attributes file
 * (DEF-W22-1); the file arrives with the first revision that records
 * something, and the store's read flags Tau's own setup changes by which files
 * they changed, never by a declared kind.
 */
for (const actorSet of actorSets) {
  describe.runIf(actorSet.enabled)(`opening a project an older build created — ${actorSet.name}`, () => {
    const author = { name: 'Tau', email: 'noreply@tau.new' };
    const ignore = generatedIgnoreContent(undefined);

    /* Every file under the project root outside the store's own directory, with what a write would move. */
    const snapshot = async (directory: string): Promise<ReadonlyMap<string, string>> => {
      const listed = await readdir(directory, { recursive: true });
      const paths = listed.filter((path) => path !== '.git' && !path.startsWith('.git/'));
      return new Map(
        await Promise.all(
          paths.toSorted().map(async (path) => {
            const facts = await stat(join(directory, path));
            return [path, `${String(facts.mtimeMs)}:${String(facts.size)}`] as const;
          }),
        ),
      );
    };

    const olderProject = async (
      wrap: (filesystem: RevisionFileSystem) => RevisionFileSystem = (filesystem) => filesystem,
    ) => {
      const context = await fixture({ 'main.scad': 'cube(1);\n' }, wrap, { actorSet: actorSet.name });
      const { port, filesystem, root } = context;
      await port.init({ author, createSetupFiles: false });
      await filesystem.writeFile(generatedIgnorePath, ignore);
      const receipt = await port.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree([
          [generatedIgnorePath, ignore],
          ['main.scad', 'cube(1);\n'],
        ]),
        provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 9, 1) },
        summary: { generated: 'Saved by an older build' },
      });
      await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(receipt.commitId) });
      await port.setHead(revisionBranchName('main'));
      return {
        ...context,
        head: receipt.commitId,
        liveRoot: actorSet.name === 'native-git' ? join(root, 'project') : root,
      };
    };

    const treeIdOf = async (port: RevisionPort, head: string): Promise<string | undefined> => {
      const record = await port.readRevision(revisionId(head));
      return record?.treeId;
    };

    it('writes no file under the project root and leaves the checkout clean (I4)', async () => {
      const { actors, port, head, liveRoot } = await olderProject();
      const before = await snapshot(liveRoot);

      /* The actors' first question opens the store: `init` through `ensureStore`. */
      const opened = await run<{ treeId: string }>(actors.checkout.captureTree, {
        checkoutId: exampleCheckoutId('live'),
      });

      expect(await snapshot(liveRoot)).toStrictEqual(before);
      expect(before.has(generatedGitattributesPath)).toBe(false);
      expect(opened.treeId).toBe(await treeIdOf(port, head));
    }, 30_000);

    it('cuts nothing to record on a clean open, so two devices that open it add no entry to sync', async () => {
      const { actors, port, head } = await olderProject();

      const cut = await run<{ treeId: string }>(actors.checkout.cut, {
        checkoutId: exampleCheckoutId('live'),
        trigger: 'idle',
      });

      /* The checkout machine mints only a cut whose tree differs from its head (`treeUnchanged`). */
      expect(cut.treeId).toBe(await treeIdOf(port, head));
    }, 30_000);

    it('records the attributes file with the next real save and writes its live copy in the same mint', async () => {
      const { actors, port, filesystem, head } = await olderProject();
      await run(actors.checkout.captureTree, { checkoutId: exampleCheckoutId('live') });
      await filesystem.writeFile('main.scad', 'cube(2);\n');

      const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
      });
      const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
        checkoutId: exampleCheckoutId('live'),
        cutId: cut.cutId,
        treeId: cut.treeId,
        parents: [head],
        trigger: 'save',
        leaseIds: [],
      });
      await port.updateRef({ name: 'main', expectedHead: revisionId(head), head: revisionId(written.revisionId) });

      const changes = await port.diff({ from: revisionId(head), to: revisionId(written.revisionId) });
      expect(changes.map(({ path }) => path)).toStrictEqual([generatedGitattributesPath, 'main.scad']);
      const recorded = await port.readTree(revisionId(written.revisionId));
      expect(new TextDecoder().decode(recorded?.get(generatedGitattributesPath))).toBe(
        generatedGitattributesContent(undefined),
      );
      expect(await filesystem.readFile(generatedGitattributesPath, 'utf8')).toBe(
        generatedGitattributesContent(undefined),
      );
      const after = await run<{ treeId: string }>(actors.checkout.captureTree, {
        checkoutId: exampleCheckoutId('live'),
      });
      expect(after.treeId).toBe(await treeIdOf(port, written.revisionId));
      const [row] = await readRevisionLog(port, { branch: revisionBranchName('main'), limit: 1 });
      expect(row?.isSetup).toBeUndefined();
    }, 30_000);

    it('keeps the minted revision when the live copy of the attributes file cannot be written', async () => {
      const refusing = (filesystem: RevisionFileSystem): RevisionFileSystem =>
        new Proxy(filesystem, {
          get: (target, property, receiver) => {
            const value: unknown = Reflect.get(target, property, receiver);
            if (typeof value !== 'function') {
              return value;
            }
            const bound = (value as (...parameters: unknown[]) => unknown).bind(target);
            return property === 'writeFile'
              ? async (path: unknown, ...rest: unknown[]) => {
                  if (path === generatedGitattributesPath) {
                    throw new Error('The disk refused the write.');
                  }
                  return bound(path, ...rest);
                }
              : bound;
          },
        });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { actors, port, filesystem, head } = await olderProject(refusing);
      await run(actors.checkout.captureTree, { checkoutId: exampleCheckoutId('live') });
      await filesystem.writeFile('main.scad', 'cube(2);\n');

      const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
      });
      const written = await run<{ status: string; revisionId: string }>(actors.checkout.writeRevision, {
        checkoutId: exampleCheckoutId('live'),
        cutId: cut.cutId,
        treeId: cut.treeId,
        parents: [head],
        trigger: 'save',
        leaseIds: [],
      });

      expect(written.status).toBe('written');
      expect(await treeIdOf(port, written.revisionId)).toBe(cut.treeId);
      expect(await filesystem.exists(generatedGitattributesPath)).toBe(false);
      expect(warn).toHaveBeenCalledWith(
        '[revisions] the recorded attributes file could not be written to the checkout',
        expect.any(Error),
      );
      warn.mockRestore();
    }, 30_000);

    it("flags an automatic entry that changed only Tau's setup files, and no other (A4)", async () => {
      const { port, head } = await olderProject();
      let parent = head;
      const mint = async (
        trigger: 'idle' | 'save',
        files: Readonly<Record<string, string>>,
        summary: string,
      ): Promise<string> => {
        const tree = await port.readTree(revisionId(parent));
        const receipt = await port.writeRevision({
          parents: [revisionId(parent)],
          tree: new ImmutableRevisionTree([
            ...(tree?.entries() ?? [])
              .filter(({ path }) => files[path] === undefined)
              .map(({ path, content }) => [path, content] as const),
            ...Object.entries(files),
          ]),
          provenance: { source: 'user', ...recordedBy('ada'), capture: trigger, createdAt: Date.UTC(2026, 9, 2) },
          summary: { generated: summary },
        });
        await port.updateRef({ name: 'main', expectedHead: revisionId(parent), head: revisionId(receipt.commitId) });
        parent = receipt.commitId;
        return receipt.commitId;
      };
      /* The operator's two rows: an `idle` autosave that changed only `.gitignore`, twice. */
      const first = await mint('idle', { [generatedIgnorePath]: `${ignore}.tau/cache/\n` }, 'Saved changes (idle)');
      const second = await mint('idle', { [generatedIgnorePath]: `${ignore}.tau/cache/\n*.tmp\n` }, 'Saved (idle)');
      const model = await mint('idle', { 'main.scad': 'cube(3);\n' }, 'Saved changes (idle)');
      const asked = await mint('save', { [generatedIgnorePath]: ignore }, 'Saved changes (save)');

      const log = await readRevisionLog(port, { branch: revisionBranchName('main') });
      const rows = new Map(log.map((row) => [row.revisionId, row.isSetup] as const));

      expect(rows.get(revisionId(first))).toBe(true);
      expect(rows.get(revisionId(second))).toBe(true);
      expect(rows.get(revisionId(model))).toBeUndefined();
      expect(rows.get(revisionId(asked))).toBeUndefined();
      expect(rows.get(head)).toBeUndefined();
    }, 30_000);
  });
}

/*
 * A6: every project starts with the Start version, V1. A creation flow leaves
 * `.tau/start.json`; the first open, which creates the store, mints the entry
 * with both of Tau's setup files and removes the record.
 */
for (const actorSet of actorSets) {
  describe.runIf(actorSet.enabled)(`the Start version — ${actorSet.name}`, () => {
    type Head = Readonly<{ revisionId: string | undefined; treeId: string | undefined }>;
    const openHead = async (actors: RevisionActors): Promise<Head> =>
      run<Head>(actors.checkout.readHead, { checkoutId: exampleCheckoutId('live') });
    const record = (origin: Parameters<typeof serializeStartRecord>[0]): string =>
      new TextDecoder().decode(serializeStartRecord(origin));

    it('mints V1 · Start for a new project before any turn, and a clean first cut records nothing', async () => {
      const { port, actors, filesystem } = await fixture(
        { 'main.scad': 'cube(1);\n', [startRecordPath]: record('created') },
        undefined,
        { actorSet: actorSet.name },
      );

      const head = await openHead(actors);

      expect(head.revisionId).toBeDefined();
      const rows = await readRevisionLog(port, { branch: revisionBranchName('main') });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        start: 'created',
        capture: 'create',
        source: 'user',
        summary: 'Project created',
      });
      expect(rows[0]?.parent).toBeUndefined();
      const tree = await port.readTree(revisionId(head.revisionId ?? ''));
      expect(tree?.entries().map(({ path }) => path)).toStrictEqual(['.gitattributes', '.gitignore', 'main.scad']);
      expect(await filesystem.exists(startRecordPath)).toBe(false);
      expect(hasGeneratedBlock(await filesystem.readFile(generatedGitattributesPath, 'utf8'))).toBe(true);

      /* The first turn's base cut: the person changed nothing, so the cut is the head's tree and nothing is minted. */
      const cut = await run<{ treeId: string }>(actors.checkout.cut, {
        checkoutId: exampleCheckoutId('live'),
        trigger: 'turn',
      });
      expect(cut.treeId).toBe(head.treeId);
    }, 30_000);

    it('gives a folder whose own ignore file lacks Tau’s block both setup files, and stores its large file through LFS', async () => {
      const step = 'ISO-10303-21;\n'.repeat(100);
      const { port, actors, filesystem } = await fixture(
        {
          '.gitignore': '*.tmp\n',
          'part.step': step,
          'main.scad': 'import("part.step");\n',
          [startRecordPath]: record('folder'),
        },
        undefined,
        { actorSet: actorSet.name },
      );

      const head = await openHead(actors);

      const [row] = await readRevisionLog(port, { branch: revisionBranchName('main') });
      expect(row).toMatchObject({
        start: 'folder',
        capture: 'import',
        source: 'import',
        summary: 'Imported from a folder',
      });
      const ignore = await filesystem.readFile(generatedIgnorePath, 'utf8');
      expect(ignore.startsWith('*.tmp\n')).toBe(true);
      expect(hasGeneratedBlock(ignore)).toBe(true);
      expect(hasGeneratedBlock(await filesystem.readFile(generatedGitattributesPath, 'utf8'))).toBe(true);
      const listing = new Map(
        ((await port.listTree?.(revisionId(head.revisionId ?? ''))) ?? []).map((entry) => [entry.path, entry]),
      );
      expect(listing.get('part.step')?.oid).toBe(blobOid(lfsPointerFor(new TextEncoder().encode(step)).bytes, 'sha1'));
      /* The live tree reads clean against the Start version. */
      const cut = await run<{ treeId: string }>(actors.checkout.cut, {
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
      });
      expect(cut.treeId).toBe(head.treeId);
    }, 30_000);

    it('keeps the record for the next open when the line gains a head before Start lands', async () => {
      const { port, filesystem, actorFilesystem } = await fixture(
        { 'main.scad': 'cube(1);\n', [startRecordPath]: record('created') },
        undefined,
        { actorSet: actorSet.name },
      );
      const racingPort: RevisionPort = {
        ...port,
        updateRef: async (input) => ({
          status: 'conflicted',
          name: input.name,
          expectedHead: input.expectedHead,
          actualHead: input.head,
          proposedHead: input.head,
        }),
      };
      const racing = createRevisionActors({
        port: racingPort,
        identity: testIdentity,
        projectId: exampleProjectId('project-1'),
        filesystem: actorFilesystem,
      });

      /* The open warns and goes on; the record is what lets a later open mint V1 once the line is settled. */
      await openHead(racing);
      expect(await filesystem.exists(startRecordPath)).toBe(true);

      /* The racer's head lands: the next open, with the real port, mints no second Start and drops the record. */
      const racer = await port.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree([['main.scad', 'cube(2);\n']]),
        provenance: { source: 'user', ...recordedBy('ada'), createdAt: 1 },
        summary: { generated: 'Racing work' },
      });
      await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(racer.commitId) });
      const reopened = createRevisionActors({
        port,
        identity: testIdentity,
        projectId: exampleProjectId('project-1'),
        filesystem: actorFilesystem,
      });

      const head = await openHead(reopened);
      expect(head.revisionId).toBe(racer.commitId);
      const rows = await readRevisionLog(port, { branch: revisionBranchName('main') });
      expect(rows.map((row) => row.summary)).toStrictEqual(['Racing work']);
      expect(await filesystem.exists(startRecordPath)).toBe(false);
    }, 30_000);

    it('mints nothing where no creation flow asked, as an older build’s project opens', async () => {
      const { actors } = await fixture({ 'main.scad': 'cube(1);\n' }, undefined, { actorSet: actorSet.name });

      const head = await openHead(actors);
      expect(head.revisionId).toBeUndefined();
    }, 30_000);

    it('mints nothing on a project with a remote, whose history arrives with the pull, and drops the record', async () => {
      const { port, actors, filesystem } = await fixture(
        { 'main.scad': 'cube(1);\n', [startRecordPath]: record('created') },
        undefined,
        { actorSet: actorSet.name },
      );
      await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
      await port.setRemote({ name: 'tau', url: 'https://api.taucad.dev/v1/git/project-1.git' });

      const head = await openHead(actors);
      expect(head.revisionId).toBeUndefined();
      expect(await filesystem.exists(startRecordPath)).toBe(false);
    }, 30_000);
  });
}
