/**
 * The second-device flow against a real wire (AC21, D28, S41) — both legs.
 *
 * The witness here is `git http-backend` behind a `node:http` server over a
 * `mktemp` bare repository: the same CGI the Tau API spawns (P16, D27). What is
 * proved is the *scheduler's* half — the machine, its effects, the durable queue
 * on disk and the open pull — against a server that really refuses a ref and
 * really advertises what it holds. The joint proof over the Tau API wire, with
 * two signed-in clients, is W18's.
 *
 * | # | Row | What it proves |
 * | --- | --- | --- |
 * | 1 | **red pin (c)** | a record ref the server refuses re-queues only itself; `main` is on the remote |
 * | 2 | **red pin (a)** | a `close` revision that could not be pushed is in `.git/sync-pending`, and a fresh actor retries it first |
 * | 3 | **red pin (d)** | device B's open pull brings device A's file into B's checkout with no reload, and B renders before the pull answers |
 * | 4 | **red pin (e)** | a device that is merely *ahead* of the remote drains its durable queue on the next open, online, and never reports a conflict (review 2 R1) |
 * | 6 | **W18-b red pin (c)** | a device that has never held the project materializes its tree *and* its `.tau/chats` projection from the remote, with no chat turn (W18 DEF-2) |
 * | 16 | **W5b (D12, D13)** | two open devices editing different files converge on a remote move: B merges and pushes, A fast-forwards, nobody presses anything |
 * | 17 | **W5b a1b (D13)** | a push that lands between opening and the stream's first read is not missed: the open pull reads the remote only once the stream knows its tail |
 * | 13 | **W6 (D14)** | two devices change one file: the device that meets the divergence records it on its conflict line and pushes that line; both list it; deciding on the other device lands a merge on `main` that fast-forwards the recorder and hides the line on both |
 * | 13c | **D14-P** | the remote answers the conflict line's push `503 GIT_PUSH_RACE_LOST` (another device's push committed first): the line is offered again after the backoff and reaches the remote (isomorphic-git leg) |
 * | 13b | **RV-W6 F2** | a line removed on the remote stays on the device that recorded it, still listed, and its next push offers it again |
 * | 19 | **D87** | another checkout's branch that diverged with overlapping changes records its conflict line on the pull and pushes it, and the live branch's next revision still reaches the remote (isomorphic-git leg) |
 * | 20 | **R4, R6** | a cold connect fetches only the authored refs, once, over `validate`'s one advertisement, and the opening pull fetches only the chats; another device's operation log never comes down |
 * | 15 | **FX1 N** | a hook's plan-quota refusal of `main` reaches the per-ref result as the hook's sentence, and the push settles as a terminal quota answer |
 *
 * Each row runs on both legs: `isomorphic-git` (the browser's port) and native
 * `git` (a disk host's), because A15 is that the two legs are one transport.
 */

import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import {
  NodeFsProvider,
  NodeFsAuthorityHost,
  serveNodeFsProvider,
  toNodeFsPort,
} from '@taucad/filesystem/backend/node';
import { NodeFsChannel, NodeFsProviderClient } from '@taucad/filesystem/backend';
import { captureRevisionTree, ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import type { ProjectManifest } from '@taucad/project-core';
import { projectManifestSchemaUrl, serializeProjectManifest } from '@taucad/project-core';
import { classify, tauPathPolicy } from '@taucad/filesystem/path-registry';
import { createActor } from 'xstate';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { chatRecordsPath, chatRefName, chatSegmentPath } from '#chat-ref.js';
import { checkoutIdOfBranch } from '#checkout-id.js';
import { createRevisionHttpClient } from '#http-client.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import { createNativeGitRevisionPort } from '#native-git-port.js';
import { createRevisionActors } from '#revision-effects.js';
import type { RevisionActors, RevisionFileSystem } from '#revision-effects.js';
import { selectSyncFacet, syncMachine } from '#sync.machine.js';
import type { SyncFetchActorOutput, SyncProjectRecordsActorOutput } from '#sync.machine.js';
import type { SyncQueueRecord } from '#sync.types.js';
import { startGitHttpBackend } from '#test/git-http-backend.js';
import type { ConflictRecord, RevisionPort, RevisionPushSession } from '#revision-port.js';
import type { RevisionStreamHandlers } from '#revision-stream.js';
import { gitToolchainOnPath } from '#test/native-git-harness.js';
import { generatedGitattributesPath, generatedIgnorePath } from '#workspace-config.js';
import { recordedBy, testIdentity, testPerson } from '#test/identity.js';
import { parseChatName } from '@taucad/project-core/stored-chat-id';
import { exampleChatId, exampleCheckoutId, exampleProjectId, exampleHostDeviceId } from '#test/example-ids.js';
import { revisionBranchName } from '#revision-authority.js';

/** Exercise the two owned effects when this fixture inspects optional records directly. */
const fetchRecords = async (actors: RevisionActors) => {
  const fetched = await run<SyncFetchActorOutput>(actors.sync.fetch, {
    remote: 'tau',
    branch: 'main',
    deadlineMilliseconds: 25_000,
  });
  return {
    ...fetched,
    ...(await run<SyncProjectRecordsActorOutput>(actors.sync.projectRecords, fetched.recordProjection)),
  };
};

const projectId = exampleProjectId('proj_123456789012345678901');
const author = { name: 'Tau', email: 'tau@example.com' };
const chatId = exampleChatId('c1');
const chatRef = `refs/tau/chats/${chatId}`;
const mainRef = 'refs/heads/main';
const syncQueuePath = '.git/sync-pending';

const temporaryRoots: string[] = [];
const authorityCleanups: Array<() => Promise<void>> = [];

afterAll(async () => {
  await Promise.all(authorityCleanups.map(async (close) => close()));
  await Promise.all(temporaryRoots.map(async (root) => rm(root, { recursive: true, force: true })));
});

const temporaryRoot = async (label: string): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), `tau-w13-${label}-`));
  temporaryRoots.push(root);
  return root;
};

type Leg = Readonly<{
  name: string;
  port: (root: string, filesystem: RevisionFileSystem, remoteUrl?: string) => RevisionPort;
}>;

const legs: readonly Leg[] = [
  {
    name: 'isomorphic-git',
    port: (_root, filesystem) =>
      createIsomorphicGitRevisionPort({
        filesystem,
        /* The browser leg reaches a remote only through a client (W11b §1.2). */
        http: createRevisionHttpClient({ authorization: () => 'Bearer session-token' }),
        checkouts: { projectId, root: () => filesystem },
      }),
  },
  {
    name: 'native git',
    port: (root, _filesystem, remoteUrl) =>
      createNativeGitRevisionPort({
        repositoryPath: root,
        ...(remoteUrl === undefined
          ? {}
          : { remoteCredential: () => ({ repositoryUrl: remoteUrl, authorization: 'Bearer session-token' }) }),
      }),
  },
];

type Device = Readonly<{
  root: string;
  filesystem: RevisionFileSystem;
  port: RevisionPort;
  actors: ReturnType<typeof createRevisionActors>;
  /** Start a scheduler over this device's effects, with a real clock. */
  scheduler: (
    options?: Readonly<{ online?: boolean; retryMilliseconds?: number }>,
  ) => ReturnType<typeof createActor<ReturnType<typeof syncMachine.provide>>>;
}>;

/**
 * The record device (R1, EQ10(a)) a device's person form names its segments
 * and conflict lines by, once it has minted one (B1: every host has a person).
 *
 * @param of - The device.
 * @returns Its person form's record device id.
 */
const recordDeviceOf = async (of: Device): Promise<string> => {
  const stored = JSON.parse(await of.filesystem.readFile('.git/ops-devices.json', 'utf8')) as {
    devices: Record<string, string>;
  };
  const device = stored.devices[testPerson.id];
  if (device === undefined) {
    throw new Error('This device has not minted a record device yet.');
  }
  return device;
};

/**
 * One device: a project directory, a port over it, and the sync effects.
 *
 * @param input - Which port this device speaks through, the label that names its
 *   temporary directory, where the fixture is, and the files to write first.
 * @returns The device the rows drive.
 */
const device = async (
  input: Readonly<{
    leg: Leg;
    label: string;
    remoteUrl?: string;
    files?: Readonly<Record<string, string>>;
    onChatsProjected?: (chatIds: readonly string[]) => void;
    checkedWrites?: boolean;
    wrapFilesystem?: (filesystem: RevisionFileSystem) => RevisionFileSystem;
    remoteMoves?: (input: Readonly<{ projectId: string }>, handlers: RevisionStreamHandlers) => () => void;
  }>,
): Promise<Device> => {
  const { leg, label, remoteUrl } = input;
  const files = input.files ?? {};
  const root = await temporaryRoot(label);
  let filesystem: RevisionFileSystem = new NodeFsProvider(root);
  if (input.checkedWrites) {
    const authorityRoot = await temporaryRoot(`${label}-authority`);
    const authority = new NodeFsAuthorityHost({
      authorityDirectory: () => authorityRoot,
      authorityIdentity: () => root,
    });
    const { port1, port2 } = new MessageChannel();
    const stop = serveNodeFsProvider(toNodeFsPort(port2), {
      policy: tauPathPolicy,
      allowRoot: (candidate) => candidate === root,
      authority,
    }).close;
    const channel = new NodeFsChannel(toNodeFsPort(port1));
    filesystem = new NodeFsProviderClient(channel, root);
    authorityCleanups.push(async () => {
      channel.close();
      await stop();
      port1.close();
      port2.close();
    });
  }
  for (const [path, content] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- a handful of fixture files, in order.
    await filesystem.writeFile(path, content);
  }
  const port = leg.port(root, filesystem, remoteUrl);
  await port.init({ author });
  if (remoteUrl !== undefined) {
    await port.setRemote({ name: 'tau', url: remoteUrl });
  }
  const actors = createRevisionActors({
    identity: testIdentity,
    port,
    projectId,
    filesystem: () => input.wrapFilesystem?.(filesystem) ?? filesystem,
    deviceId: () => exampleHostDeviceId(`device-${label}`),
    ...(input.onChatsProjected === undefined ? {} : { onChatsProjected: input.onChatsProjected }),
    ...(input.remoteMoves === undefined ? {} : { remoteMoves: input.remoteMoves }),
  });
  return {
    root,
    filesystem,
    port,
    actors,
    scheduler: (options = {}) =>
      createActor(syncMachine.provide({ actors: actors.sync }), {
        input: {
          projectId,
          debounceMilliseconds: 5,
          /* Long enough that a settled state stays settled while a row asserts it:
           * the backoff is a delay, not something this suite is measuring. */
          retryMilliseconds: options.retryMilliseconds ?? 30_000,
          pullRenderMilliseconds: 20,
          pullDeadlineMilliseconds: 25_000,
          ...(options.online === undefined ? {} : { online: options.online }),
        },
      }),
  };
};

const encoder = new TextEncoder();

/** Run one injected promise actor the way its machine would. */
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

/** The project tree one revision records; `.tau/**` is records and never in it. */
const projectTree = (files: Readonly<Record<string, string>>): ImmutableRevisionTree =>
  new ImmutableRevisionTree(Object.entries(files).map(([path, content]) => [path, encoder.encode(content)]));

/**
 * Record one revision on `main`, the way a `save` cut records one.
 *
 * @param input - The device recording it, the tree this revision holds, what the
 *   row calls it, the revision it continues when it continues one, and the
 *   branch it lands on when that is not `main`.
 * @returns The revision id the branch now names.
 */
const record = async (
  input: Readonly<{
    device: Device;
    files: Readonly<Record<string, string>>;
    summary: string;
    parent?: string;
    branch?: string;
  }>,
): Promise<string> => {
  const { device: device_, files, summary, parent, branch = mainRef } = input;
  const receipt = await device_.port.writeRevision({
    parents: parent === undefined ? [] : [revisionId(parent)],
    tree: projectTree(files),
    provenance: { source: 'user', ...recordedBy('actor-w13'), createdAt: Date.UTC(2026, 8, 13, 9, 0, 0) },
    summary: { generated: summary },
  });
  await device_.port.updateRef({
    name: branch,
    /* `undefined` is "this ref must be unborn" (`UpdateRevisionRefInput`), so a
     * revision that continues another has to name it as its expected old value
     * or the move is refused and the branch silently stays put. */
    expectedHead: parent === undefined ? undefined : revisionId(parent),
    head: revisionId(receipt.commitId),
  });
  return receipt.commitId;
};

/**
 * The store's own generated files: a checkout is clean only against a tree that
 * carries them, as every real revision does. Opening writes no attributes file
 * (A4), so a device holds only the ones it has.
 *
 * @param device_ - The device whose files hold them.
 * @returns Each generated path the device holds, and its text.
 */
const generatedFilesOf = async (device_: Device): Promise<Record<string, string>> => {
  const held = await Promise.all(
    [generatedGitattributesPath, generatedIgnorePath].map(async (path) =>
      (await device_.filesystem.exists(path))
        ? [[path, new TextDecoder().decode(await device_.filesystem.readFile(path))] as const]
        : [],
    ),
  );
  return Object.fromEntries(held.flat());
};

const queueOf = async (device_: Device): Promise<SyncQueueRecord> => {
  const stored = await readFile(join(device_.root, syncQueuePath), 'utf8');
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the record this lane writes.
  return JSON.parse(stored) as SyncQueueRecord;
};

describe.runIf(gitToolchainOnPath).each(legs)('W13 second-device flow over git http-backend — $name', (leg) => {
  it('row 1 (red pin c): a refused record ref re-queues only itself while main reaches the remote', async () => {
    const remoteRoot = await temporaryRoot('remote-refuse');
    const remote = await startGitHttpBackend({ root: remoteRoot, refusedRef: chatRef });
    try {
      const one = await device({
        leg,
        label: 'a-refuse',
        remoteUrl: remote.url,
        files: {
          'bracket.scad': 'cube([10, 20, 30]);\n',
          [`${chatRecordsPath(chatId)}/chat.json`]: '{"name":"Bracket"}\n',
          [`${chatRecordsPath(chatId)}/events.jsonl`]: '{"type":"turn.start"}\n',
        },
      });
      const head = await record({
        device: one,
        files: { 'bracket.scad': 'cube([10, 20, 30]);\n' },
        summary: 'First revision',
      });

      const scheduler = one.scheduler();
      scheduler.start();
      scheduler.send({
        type: 'revisionMinted',
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
        revisionId: revisionId(head),
        branch: 'main',
      });
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(scheduler.getSnapshot()).state).toBe('queued');
        },
        { timeout: 30_000 },
      );

      /* `main` is on the remote; the chat ref the server refused is the only
       * thing in the queue, and nothing about history moved because of it. */
      expect(await remote.git(['rev-parse', mainRef])).toBe(head);
      const queue = await queueOf(one);
      expect(queue.entries.map((entry) => entry.ref)).toEqual([chatRef]);
      expect(selectSyncFacet(scheduler.getSnapshot())).toMatchObject({
        state: 'queued',
        pendingCount: 1,
        reason: 'rejected',
      });
      /* N4 and Rule 1: what the Sync row shows is the *server's* sentence. Both
       * legs learn it from the sideband; git's own placeholder for it names a
       * hook, which is a word no surface may ever render (contract §4). */
      const shown = selectSyncFacet(scheduler.getSnapshot()).error ?? '';
      expect(shown).toContain('not allowed here');
      expect(shown).not.toMatch(/hook|pre-receive/iu);

      scheduler.stop();
    } finally {
      await remote.close();
    }
  }, 180_000);

  it('row 15 (FX1 N): a hook’s quota refusal keeps its sentence per ref and settles as quota', async () => {
    const saying = [
      'Tau: storage quota exceeded — this push needs 4080 bytes more than your plan includes.',
      'Tau: the largest files it adds are:',
      'Tau:   bracket.scad (20 bytes)',
    ];
    const remoteRoot = await temporaryRoot('remote-quota');
    const remote = await startGitHttpBackend({ root: remoteRoot, refusedRef: mainRef, refusedSaying: saying });
    try {
      const one = await device({
        leg,
        label: 'a-quota',
        remoteUrl: remote.url,
        files: { 'bracket.scad': 'cube([10, 20, 30]);\n' },
      });
      const head = await record({
        device: one,
        files: { 'bracket.scad': 'cube([10, 20, 30]);\n' },
        summary: 'First revision',
      });

      const scheduler = one.scheduler();
      scheduler.start();
      scheduler.send({
        type: 'revisionMinted',
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
        revisionId: revisionId(head),
        branch: 'main',
      });
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(scheduler.getSnapshot()).state).toBe('failed');
        },
        { timeout: 30_000 },
      );

      /* The per-ref result carried the hook's sentence into the queue, not git's placeholder. */
      const queue = await queueOf(one);
      const [entry] = queue.entries;
      expect(entry?.ref).toBe(mainRef);
      expect(entry?.reason).toContain('Tau: storage quota exceeded');
      const facet = selectSyncFacet(scheduler.getSnapshot());
      expect(facet).toMatchObject({ state: 'failed', reason: 'quota' });
      expect(facet.error).toContain('bracket.scad (20 bytes)');
      expect(facet.error).not.toMatch(/hook|pre-receive/iu);

      scheduler.stop();
    } finally {
      await remote.close();
    }
  }, 180_000);

  it('row 2 (red pin a): a close revision that could not be pushed is in the queue and retried first', async () => {
    const remoteRoot = await temporaryRoot('remote-offline');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    const one = await device({
      leg,
      label: 'a-offline',
      remoteUrl: remote.url,
      files: { 'bracket.scad': 'cube([1, 1, 1]);\n' },
    });
    const head = await record({
      device: one,
      files: { 'bracket.scad': 'cube([1, 1, 1]);\n' },
      summary: 'Close revision',
    });

    /* The remote is gone before the close flush, which is exactly the offline
     * close AC21 names: the revision exists and nothing can carry it. */
    await remote.close();

    const first = one.scheduler();
    first.start();
    first.send({
      type: 'revisionMinted',
      checkoutId: exampleCheckoutId('live'),
      trigger: 'close',
      revisionId: revisionId(head),
      branch: 'main',
    });
    await vi.waitFor(
      async () => {
        const queued = await queueOf(one);
        expect(queued.entries.map((entry) => entry.ref)).toEqual([mainRef]);
      },
      { timeout: 30_000 },
    );
    first.stop();

    /* A second life of the scheduler reads the record, not a snapshot (D29). */
    const second = one.scheduler({ online: false });
    second.start();
    /* Both facts in the one wait (W18-b): `context.pending` is filled in
       `reading`, one transition *before* the machine settles on `queued`, so
       reading the facet after this wait raced the transition and answered
       `checking` about one run in three — on either leg. */
    await vi.waitFor(
      () => {
        expect(second.getSnapshot().context.pending.map((entry) => entry.ref)).toEqual([mainRef]);
        expect(selectSyncFacet(second.getSnapshot())).toMatchObject({ state: 'queued', pendingCount: 1 });
      },
      { timeout: 30_000 },
    );
    second.stop();
  }, 180_000);

  it('row 3 (red pin d): device B’s open pull brings device A’s work in, with no reload', async () => {
    const remoteRoot = await temporaryRoot('remote-pull');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const one = await device({
        leg,
        label: 'a-pull',
        remoteUrl: remote.url,
        files: { 'bracket.scad': 'cube([2, 2, 2]);\n' },
      });
      const head = await record({ device: one, files: { 'bracket.scad': 'cube([2, 2, 2]);\n' }, summary: 'Device A' });
      await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }] });

      /* Device B is a *fresh* checkout of the same project: an empty tree, the
       * same remote, and nothing of A's on disk yet. */
      const two = await device({ leg, label: 'b-pull', remoteUrl: remote.url });
      expect(await two.filesystem.exists('bracket.scad')).toBe(false);

      const scheduler = two.scheduler();
      scheduler.start();
      /* The tree is not held behind the pull: B is rendering the (empty) local
       * checkout while the row says `Checking…`. */
      expect(selectSyncFacet(scheduler.getSnapshot()).state).toBe('checking');

      await vi.waitFor(
        () => {
          expect(selectSyncFacet(scheduler.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );

      /* A's file arrived through the fetch and the apply — no reload, no second
       * open, and B's branch is where A left it. */
      expect(await two.filesystem.readFile('bracket.scad', 'utf8')).toBe('cube([2, 2, 2]);\n');
      expect(await two.port.readRef(mainRef)).toBe(head);

      scheduler.stop();
    } finally {
      await remote.close();
    }
  }, 180_000);

  /*
   * A project opened from Tau Cloud is created with a placeholder `tau.json`
   * before the open pull. An unborn branch has recorded nothing, so the
   * manifest is not work to lose: the pull must replace it, not refuse it.
   */
  it.each([false, true])(
    'should materialize a cloud project over its placeholder (legacy=%s)',
    async (legacy) => {
      const remoteRoot = await temporaryRoot('cloud-open-manifest');
      const remote = await startGitHttpBackend({ root: remoteRoot });
      const schedulers: Array<ReturnType<Device['scheduler']>> = [];
      try {
        const one = await device({ leg, label: 'a-cloud-open', remoteUrl: remote.url });
        const manifest: ProjectManifest = {
          $schema: projectManifestSchemaUrl,
          name: 'Bracket',
          description: 'Cloud project',
          tags: [],
          assets: { main: { entryPath: 'bracket.scad' } },
        };
        const manifestBytes = serializeProjectManifest(manifest);
        const files = {
          'tau.json': legacy
            ? JSON.stringify({ ...manifest, $schema: 'https://tau.new/schemas/tau-schema-v1.json', id: projectId })
            : new TextDecoder().decode(manifestBytes),
          'bracket.scad': 'cube(7);\n',
        };
        const head = await record({ device: one, files, summary: 'Device A' });
        const first = one.scheduler();
        schedulers.push(first);
        first.start();
        first.send({
          type: 'revisionMinted',
          checkoutId: exampleCheckoutId('live'),
          trigger: 'save',
          revisionId: revisionId(head),
          branch: 'main',
        });
        await vi.waitFor(
          () => {
            expect(selectSyncFacet(first.getSnapshot()).state).toBe('backedUp');
          },
          { timeout: 30_000 },
        );
        first.stop();

        const two = await device({
          leg,
          label: 'b-cloud-open',
          checkedWrites: true,
          remoteUrl: remote.url,
          /* `cloudProjectStub`'s manifest, as `serializeProjectManifest` writes it. */
          files: {
            '.tau/project.json': JSON.stringify({ version: 1, projectId }),
            'tau.json': `${JSON.stringify(
              {
                $schema: projectManifestSchemaUrl,
                name: 'Bracket',
                description: '',
                tags: [],
                assets: { main: { entryPath: 'main.scad' } },
              },
              null,
              2,
            )}\n`,
          },
        });
        const second = two.scheduler();
        schedulers.push(second);
        second.start();
        await vi.waitFor(
          () => {
            expect(selectSyncFacet(second.getSnapshot()).state).toBe('backedUp');
          },
          { timeout: 30_000 },
        );

        expect(await two.port.readRef(mainRef)).toBe(head);
        expect(await two.filesystem.readFile('tau.json')).toEqual(manifestBytes);
        expect(JSON.parse(await two.filesystem.readFile('.tau/project.json', 'utf8'))).toEqual({
          version: 1,
          projectId,
        });
        // Conversion changes only the checkout; the fetched revision retains its original bytes.
        const historicalTree = await two.port.readTree(revisionId(head));
        expect(new TextDecoder().decode(historicalTree?.get('tau.json'))).toBe(files['tau.json']);
        expect(await two.filesystem.readFile('bracket.scad', 'utf8')).toBe(files['bracket.scad']);
        second.stop();
      } finally {
        for (const scheduler of schedulers) {
          scheduler.stop();
        }
        await remote.close();
      }
    },
    180_000,
  );

  /*
   * W18 DEF-2 red pin (c): the second device holds a project it has never seen.
   *
   * Device A backs a project up — history *and* its chat record ref — and
   * device B is then a machine that has only the project's id and the remote:
   * an empty directory, an unborn `main`, nothing on disk. Opening is the whole
   * gesture. No chat turn runs on either device; the only thing B does is start
   * its scheduler, which is what the project route does on mount.
   */
  it('row 6 (red pin c): a device that has never held the project materializes it from the remote', async () => {
    const remoteRoot = await temporaryRoot('remote-only');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const one = await device({
        leg,
        label: 'a-remote-only',
        remoteUrl: remote.url,
        files: {
          'bracket.scad': 'cube([7, 7, 7]);\n',
          'notes/readme.md': '# Bracket\n',
          [`${chatRecordsPath(chatId)}/chat.json`]: '{"name":"Bracket"}\n',
          [`${chatRecordsPath(chatId)}/events.jsonl`]: '{"type":"turn.start"}\n',
        },
      });
      const head = await record({
        device: one,
        files: { 'bracket.scad': 'cube([7, 7, 7]);\n', 'notes/readme.md': '# Bracket\n' },
        summary: 'Device A',
      });
      const namedVersion = await one.port.tag({
        name: 'Device A version',
        revisionId: revisionId(head),
        note: 'Device A named version',
        createdAt: 1_756_742_400_000,
      });
      const first = one.scheduler();
      first.start();
      first.send({
        type: 'revisionMinted',
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
        revisionId: revisionId(head),
        branch: 'main',
      });
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(first.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );
      first.stop();
      /* The remote now holds both sets: branch + named version, and the chat's own ref. */
      expect(await remote.git(['rev-parse', mainRef])).toBe(head);
      expect(await remote.git(['rev-parse', 'refs/tags/v2^{}'])).toBe(head);
      expect(await remote.git(['rev-parse', chatRef])).not.toBe('');

      const projectedChats: string[][] = [];
      const releaseRecords = Promise.withResolvers<void>();
      const two = await device({
        leg,
        label: 'b-remote-only',
        wrapFilesystem: (filesystem) =>
          Object.assign(Object.create(filesystem) as RevisionFileSystem, {
            writeFile: async (path: string, content: Parameters<RevisionFileSystem['writeFile']>[1]) => {
              if (path.startsWith(chatRecordsPath(chatId))) {
                await releaseRecords.promise;
              }
              return filesystem.writeFile(path, content);
            },
          }),
        remoteUrl: remote.url,
        onChatsProjected: (chatIds) => projectedChats.push([...chatIds]),
      });
      expect(await two.port.readRef(mainRef)).toBeUndefined();
      expect(await two.filesystem.exists('bracket.scad')).toBe(false);

      const second = two.scheduler();
      second.start();
      try {
        await vi.waitFor(
          () => {
            expect(selectSyncFacet(second.getSnapshot())).toMatchObject({
              hasAppliedRemote: true,
              pullPhase: 'records',
              chats: 'loading',
            });
          },
          { timeout: 30_000 },
        );
        expect(await two.filesystem.readFile('bracket.scad', 'utf8')).toBe('cube([7, 7, 7]);\n');
        expect(await two.filesystem.exists(`${chatRecordsPath(chatId)}/chat.json`)).toBe(false);
      } finally {
        releaseRecords.resolve();
      }
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(second.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );

      /* B's branch is A's, and every path the revision records is on B's disk
         with A's bytes — the live checkout, not only the graph. */
      expect(await two.port.readRef(mainRef)).toBe(head);
      expect(await two.port.listTags()).toEqual([namedVersion]);
      const recorded = await two.port.readTree(revisionId(head));
      expect(recorded?.entries().map(({ path }) => path)).toEqual(['bracket.scad', 'notes/readme.md']);
      for (const { path } of recorded?.entries() ?? []) {
        // oxlint-disable-next-line no-await-in-loop -- two files, compared in order.
        expect(await two.filesystem.readFile(path, 'utf8')).toBe(await one.filesystem.readFile(path, 'utf8'));
      }

      /* And the chats came with it: the fetch path writes the projection (A39,
         W17), so B has A's chat record and A's log segment under its own name. */
      expect(await two.filesystem.readFile(`${chatRecordsPath(chatId)}/chat.json`, 'utf8')).toBe(
        '{"name":"Bracket"}\n',
      );
      expect(
        await two.filesystem.readFile(
          `${chatRecordsPath(chatId)}/${chatSegmentPath(await recordDeviceOf(one))}`,
          'utf8',
        ),
      ).toBe('{"type":"turn.start"}\n');
      expect(projectedChats).toEqual([[chatId]]);

      second.stop();
    } finally {
      await remote.close();
    }
  }, 180_000);

  it('row 20 (R4, R6): a cold connect fetches the authored refs once, and the opening pull fetches only the chats', async () => {
    const remoteRoot = await temporaryRoot('remote-cold-connect');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const one = await device({
        leg,
        label: 'a-cold-connect',
        remoteUrl: remote.url,
        files: {
          'bracket.scad': 'cube([7, 7, 7]);\n',
          [`${chatRecordsPath(chatId)}/chat.json`]: '{"name":"Bracket"}\n',
          [`${chatRecordsPath(chatId)}/events.jsonl`]: '{"type":"turn.start"}\n',
        },
      });
      const head = await record({ device: one, files: { 'bracket.scad': 'cube([7, 7, 7]);\n' }, summary: 'Device A' });
      const first = one.scheduler();
      first.start();
      first.send({
        type: 'revisionMinted',
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
        revisionId: revisionId(head),
        branch: 'main',
      });
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(first.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );
      first.stop();
      /* Another device's operation log: pushed by it, never pulled by anyone. */
      const opsRef = 'refs/tau/ops/device-z';
      await remote.git(['update-ref', opsRef, head]);

      const two = await device({ leg, label: 'b-cold-connect', remoteUrl: remote.url });
      const before = remote.trail().length;
      await run(two.actors.remote.validate, { remote: 'tau', url: remote.url });
      await run(two.actors.remote.initialSync, { remote: 'tau', branch: 'main' });
      const connected = remote.trail().slice(before);
      expect(await two.port.readRef(`refs/remotes/tau/main`)).toBe(head);
      /* Neither the operation log nor the chat came with the connect. */
      expect(await two.port.readRef('refs/remotes/tau/tau/ops/device-z')).toBeUndefined();
      expect(await two.port.readRef('refs/remotes/tau/tau/chats/c1')).toBeUndefined();

      const second = two.scheduler();
      second.start();
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(second.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );
      second.stop();
      const opened = remote.trail().slice(before + connected.length);

      expect(await two.filesystem.readFile('bracket.scad', 'utf8')).toBe('cube([7, 7, 7]);\n');
      /* The chat arrived with the opening pull's record projection. */
      expect(await two.filesystem.readFile(`${chatRecordsPath(chatId)}/chat.json`, 'utf8')).toBe(
        '{"name":"Bracket"}\n',
      );
      expect(await two.port.readRef('refs/remotes/tau/tau/ops/device-z')).toBeUndefined();

      if (leg.name === 'isomorphic-git') {
        const count = (trail: readonly string[], suffix: string): number =>
          trail.filter((entry) => entry.endsWith(suffix)).length;
        /* Connect: one advertisement, `validate`'s, which the fetch reuses (R6), and one pack. */
        expect({
          infoRefs: count(connected, '/info/refs'),
          uploadPacks: count(connected, '/git-upload-pack'),
        }).toStrictEqual({ infoRefs: 1, uploadPacks: 1 });
        /* The opening pull: one listing for its leases, no authored fetch, and the chat by name. */
        expect({
          infoRefs: count(opened, '/info/refs'),
          uploadPacks: count(opened, '/git-upload-pack'),
        }).toStrictEqual({ infoRefs: 2, uploadPacks: 1 });
      }
    } finally {
      await remote.close();
    }
  }, 180_000);

  it('row 7: a successful chat projection notifies even when a sibling fails, and retry keeps both', async () => {
    const remoteRoot = await temporaryRoot('remote-partial-chat');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    const firstChatId = exampleChatId('chat-a');
    const secondChatId = exampleChatId('chat-b');
    try {
      const one = await device({
        leg,
        label: 'a-partial-chat',
        remoteUrl: remote.url,
        files: {
          'bracket.scad': 'cube([8, 8, 8]);\n',
          [`${chatRecordsPath(firstChatId)}/chat.json`]: '{"name":"First"}\n',
          [`${chatRecordsPath(firstChatId)}/events.jsonl`]: '{"type":"first"}\n',
          [`${chatRecordsPath(secondChatId)}/chat.json`]: '{"name":"Second"}\n',
          [`${chatRecordsPath(secondChatId)}/events.jsonl`]: '{"type":"second"}\n',
        },
      });
      const head = await record({
        device: one,
        files: { 'bracket.scad': 'cube([8, 8, 8]);\n' },
        summary: 'Two chats',
      });
      const source = one.scheduler();
      source.start();
      source.send({
        type: 'revisionMinted',
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
        revisionId: revisionId(head),
        branch: 'main',
      });
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(source.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );
      source.stop();

      const firstWritten = Promise.withResolvers<void>();
      let firstWrites = 0;
      let failSecond = true;
      const projectedChats: string[][] = [];
      const two = await device({
        leg,
        label: 'b-partial-chat',
        remoteUrl: remote.url,
        onChatsProjected: (chatIds) => projectedChats.push([...chatIds]),
        wrapFilesystem: (filesystem) =>
          Object.assign(Object.create(filesystem) as RevisionFileSystem, {
            writeFile: async (path: string, content: Parameters<RevisionFileSystem['writeFile']>[1]) => {
              if (path.startsWith(`${chatRecordsPath(secondChatId)}/`) && failSecond) {
                await firstWritten.promise;
                throw new Error('Second chat projection failed.');
              }
              await filesystem.writeFile(path, content);
              if (path.startsWith(`${chatRecordsPath(firstChatId)}/`)) {
                firstWrites += 1;
                if (firstWrites === 2) {
                  firstWritten.resolve();
                }
              }
            },
          }),
      });

      /*
       * R10: one record's failure is a *result*, not a rejected pull.
       *
       * A fetch that threw took the whole pull's history integration down with
       * it — the branch this device is on stayed behind because a chat could
       * not be written — so each projection got its own `try`/`catch` and
       * reports per ref. This row asserts that contract rather than the
       * rejection it used to (C21): the sibling that did land is on disk and
       * notified, the one that did not is named in `records`, and the retry
       * keeps both. The scheduler turns that entry into the durable projection
       * queue and renders its reason through `SyncFacet.error`.
       */
      const partial = await fetchRecords(two.actors);
      expect(partial.records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: chatRefName(firstChatId), status: 'updated' }),
          expect.objectContaining({
            name: chatRefName(secondChatId),
            status: 'rejected',
            reason: 'Second chat projection failed.',
          }),
        ]),
      );
      await vi.waitFor(() => {
        expect(projectedChats).toEqual([[firstChatId]]);
      });
      expect(await two.filesystem.readFile(`${chatRecordsPath(firstChatId)}/chat.json`, 'utf8')).toBe(
        '{"name":"First"}\n',
      );
      expect(await two.filesystem.exists(`${chatRecordsPath(secondChatId)}/chat.json`)).toBe(false);

      failSecond = false;
      await fetchRecords(two.actors);
      expect(projectedChats).toEqual([[firstChatId], [secondChatId]]);
      expect(await two.filesystem.readFile(`${chatRecordsPath(firstChatId)}/chat.json`, 'utf8')).toBe(
        '{"name":"First"}\n',
      );
      expect(await two.filesystem.readFile(`${chatRecordsPath(secondChatId)}/chat.json`, 'utf8')).toBe(
        '{"name":"Second"}\n',
      );
    } finally {
      await remote.close();
    }
  }, 180_000);

  /* A chat an earlier build named by a path segment a chat id refuses (before ID2c) is pushed, and projected on the
   * other device, like any chat: nothing an earlier build wrote is lost there (program rule). Only chat ids are
   * announced, since no page opens the other. */
  it('row 7b: a chat an earlier build named reaches the other device, and only chat ids are announced', async () => {
    const remoteRoot = await temporaryRoot('remote-legacy-chat');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    const legacyChat = parseChatName('chat+old')!;
    try {
      const one = await device({
        leg,
        label: 'a-legacy-chat',
        remoteUrl: remote.url,
        files: {
          'bracket.scad': 'cube([9, 9, 9]);\n',
          [`${chatRecordsPath(chatId)}/chat.json`]: '{"name":"Current"}\n',
          [`${chatRecordsPath(chatId)}/events.jsonl`]: '{"type":"current"}\n',
          [`${chatRecordsPath(legacyChat)}/chat.json`]: '{"name":"Older"}\n',
          [`${chatRecordsPath(legacyChat)}/events.jsonl`]: '{"type":"older"}\n',
        },
      });
      const head = await record({
        device: one,
        files: { 'bracket.scad': 'cube([9, 9, 9]);\n' },
        summary: 'Old chat',
      });
      const source = one.scheduler();
      source.start();
      source.send({
        type: 'revisionMinted',
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
        revisionId: revisionId(head),
        branch: 'main',
      });
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(source.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );
      source.stop();
      expect(await remote.git(['rev-parse', `refs/tau/chats/${legacyChat}`])).toMatch(/^[\da-f]{40}$/u);

      const projectedChats: string[][] = [];
      const two = await device({
        leg,
        label: 'b-legacy-chat',
        remoteUrl: remote.url,
        onChatsProjected: (chatIds) => projectedChats.push([...chatIds]),
      });
      const fetched = await fetchRecords(two.actors);

      expect(fetched.records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: chatRefName(chatId),
            status: 'updated',
          }),
          expect.objectContaining({
            name: `refs/tau/chats/${legacyChat}`,
            status: 'updated',
          }),
        ]),
      );
      expect(await two.filesystem.readFile(`${chatRecordsPath(legacyChat)}/chat.json`, 'utf8')).toBe(
        '{"name":"Older"}\n',
      );
      expect(projectedChats.flat()).toEqual([chatId]);
    } finally {
      await remote.close();
    }
  }, 180_000);

  it('row 8: a fresh device discovers remote branches and can switch to their exact tree', async () => {
    const remoteRoot = await temporaryRoot('remote-branches');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const one = await device({ leg, label: 'a-branches', remoteUrl: remote.url, files: { 'main.ts': 'main\n' } });
      const main = await record({ device: one, files: { 'main.ts': 'main\n' }, summary: 'Main' });
      const feature = await one.port.writeRevision({
        parents: [revisionId(main)],
        tree: projectTree({ 'main.ts': 'feature\n', 'feature.ts': 'export const feature = true;\n' }),
        provenance: { source: 'user', ...recordedBy('actor-w13'), createdAt: Date.UTC(2026, 8, 13, 10) },
        summary: { generated: 'Feature' },
      });
      await one.port.updateRef({
        name: 'refs/heads/feature',
        expectedHead: undefined,
        head: revisionId(feature.commitId),
      });
      await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }, { name: 'refs/heads/feature' }] });

      const two = await device({ leg, label: 'b-branches', remoteUrl: remote.url });
      const fetched = await run<{
        branches: ReadonlyArray<{ name: string; head: string }>;
      }>(two.actors.sync.fetch, {
        remote: 'tau',
        branch: 'main',
        deadlineMilliseconds: 25_000,
      });
      expect(fetched.branches).toEqual(
        expect.arrayContaining([
          { name: 'main', head: main, onRemote: true },
          { name: 'feature', head: feature.commitId, onRemote: true },
        ]),
      );
      await run(two.actors.branch.applySwitch, {
        projectId,
        branch: 'feature',
        checkoutId: undefined,
      });
      expect(await two.filesystem.readFile('main.ts', 'utf8')).toBe('feature\n');
      expect(await two.filesystem.readFile('feature.ts', 'utf8')).toBe('export const feature = true;\n');
    } finally {
      await remote.close();
    }
  }, 180_000);

  it('row 9: generated exports stay off by default and an opted-in fresh device restores them without overwrite', async () => {
    const remoteRoot = await temporaryRoot('remote-evidence');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    const manifest = JSON.stringify({ syncLargeExports: true });
    try {
      const one = await device({
        leg,
        label: 'a-evidence',
        remoteUrl: remote.url,
        files: { 'main.ts': 'source\n', 'tau.json': manifest, 'exports/model.step': 'remote export\n' },
      });
      const main = await record({
        device: one,
        files: { 'main.ts': 'source\n', 'tau.json': manifest },
        summary: 'Opt in exports',
      });
      const pushed = await run<{
        refs: ReadonlyArray<{ name: string; status: string; reason?: string }>;
      }>(one.actors.sync.push, { remote: 'tau', branch: 'main', leases: {} });
      expect(pushed.refs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: mainRef, status: 'updated' }),
          expect.objectContaining({ name: 'refs/tau/evidence/exports', status: 'updated' }),
        ]),
      );
      expect(await remote.git(['rev-parse', mainRef])).toBe(main);
      await expect(remote.git(['rev-parse', 'refs/tau/evidence/exports'])).resolves.toMatch(/^[\da-f]{40}$/u);

      const two = await device({ leg, label: 'b-evidence', remoteUrl: remote.url });
      await fetchRecords(two.actors);
      expect(await two.filesystem.readFile('exports/model.step', 'utf8')).toBe('remote export\n');

      await two.filesystem.writeFile('exports/model.step', 'local export\n');
      await fetchRecords(two.actors);
      expect(await two.filesystem.readFile('exports/model.step', 'utf8')).toBe('local export\n');

      const off = await device({
        leg,
        label: 'c-evidence-off',
        remoteUrl: remote.url,
        files: { 'tau.json': JSON.stringify({ syncLargeExports: false }) },
      });
      await fetchRecords(off.actors);
      expect(await off.filesystem.exists('exports/model.step')).toBe(false);
    } finally {
      await remote.close();
    }
  }, 180_000);

  /* F5: an attempt's history push and record-set push read the remote's advertisement once, not once each. */
  it.skipIf(leg.name === 'native git')(
    'row 9a: one push attempt reads one receive-pack advertisement for the history and the record set',
    async () => {
      const remote = await startGitHttpBackend({ root: await temporaryRoot('remote-one-advert') });
      const manifest = JSON.stringify({ syncLargeExports: true });
      try {
        const one = await device({
          leg,
          label: 'a-one-advert',
          remoteUrl: remote.url,
          files: { 'main.ts': 'source\n', 'tau.json': manifest, 'exports/model.step': 'export\n' },
        });
        await record({
          device: one,
          files: { 'main.ts': 'source\n', 'tau.json': manifest },
          summary: 'Advertise once',
        });
        const before = remote.trail().length;
        const pushed = await run<{
          refs: ReadonlyArray<{ name: string; status: string }>;
        }>(one.actors.sync.push, {
          remote: 'tau',
          branch: 'main',
          leases: {},
        });
        expect(pushed.refs).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: mainRef, status: 'updated' }),
            expect.objectContaining({ name: 'refs/tau/evidence/exports', status: 'updated' }),
          ]),
        );
        const attempt = remote.trail().slice(before);
        /* Two receive-packs (A39: the history set atomic, the record set not), one advertisement. */
        expect(attempt.filter((entry) => entry.endsWith('/git-receive-pack'))).toHaveLength(2);
        expect(attempt.filter((entry) => entry.endsWith('/info/refs'))).toHaveLength(1);
        await expect(remote.git(['rev-parse', 'refs/tau/evidence/exports'])).resolves.toMatch(/^[\da-f]{40}$/u);
      } finally {
        await remote.close();
      }
    },
    180_000,
  );

  it.skipIf(leg.name === 'native git')(
    'row 9b: a session forgets its advertisement after a refusal, so the next push reads a fresh one',
    async () => {
      const remote = await startGitHttpBackend({ root: await temporaryRoot('remote-forget-advert') });
      try {
        const one = await device({ leg, label: 'a-forget-advert', remoteUrl: remote.url, files: { 'a.ts': '1\n' } });
        const first = await record({ device: one, files: { 'a.ts': '1\n' }, summary: 'First' });
        const session: RevisionPushSession = {};
        const adverts = (): number => remote.trail().filter((entry) => entry.endsWith('/info/refs')).length;
        const before = adverts();

        const pushed = await one.port.push({ remote: 'tau', refs: [{ name: mainRef }], session });
        expect(pushed.refs[0]).toMatchObject({ status: 'updated', head: first });
        const second = await record({ device: one, files: { 'a.ts': '2\n' }, summary: 'Second', parent: first });
        /* The kept copy says the remote holds `first`, so a lease on anything else is refused here, unsent. */
        const refused = await one.port.push({
          remote: 'tau',
          refs: [{ name: mainRef, expected: revisionId('0'.repeat(40)) }],
          session,
        });
        expect(refused.refs[0]).toMatchObject({ status: 'rejected' });
        expect(adverts() - before).toBe(1);

        const retried = await one.port.push({
          remote: 'tau',
          refs: [{ name: mainRef, expected: revisionId(first) }],
          session,
        });
        expect(retried.refs[0]).toMatchObject({ status: 'updated', head: second });
        expect(adverts() - before).toBe(2);
      } finally {
        await remote.close();
      }
    },
    180_000,
  );

  /* Review F5b: a kept advertisement can be stale by the next push; the server's compare-and-set refusing it is a lost lease. */
  it.skipIf(leg.name === 'native git')(
    'row 9c: a ref another writer moved after the session read its advertisement is refused as leaseLost',
    async () => {
      const remote = await startGitHttpBackend({ root: await temporaryRoot('remote-stale-advert') });
      try {
        const one = await device({ leg, label: 'a-stale-advert', remoteUrl: remote.url, files: { 'a.ts': '1\n' } });
        const first = await record({ device: one, files: { 'a.ts': '1\n' }, summary: 'First' });
        const session: RevisionPushSession = {};
        const pushed = await one.port.push({ remote: 'tau', refs: [{ name: mainRef }], session });
        expect(pushed.refs[0]).toMatchObject({ status: 'updated', head: first });
        const second = await record({ device: one, files: { 'a.ts': '2\n' }, summary: 'Second', parent: first });
        /* A second writer moves the branch between this session's two pushes. */
        const tree = await remote.git(['rev-parse', `${first}^{tree}`]);
        const other = await remote.git([
          '-c',
          'user.name=Another writer',
          '-c',
          'user.email=another@example.test',
          'commit-tree',
          tree,
          '-p',
          first,
          '-m',
          'Another writer',
        ]);
        await remote.git(['update-ref', mainRef, other]);

        const stale = await one.port.push({ remote: 'tau', refs: [{ name: mainRef }], session });
        expect(stale.refs[0]).toMatchObject({ status: 'rejected', reason: 'leaseLost' });
        expect(second).not.toBe(other);
        await expect(remote.git(['rev-parse', mainRef])).resolves.toBe(other);
      } finally {
        await remote.close();
      }
    },
    180_000,
  );

  /* W6.2: the compare-and-set refusing a push planned from its own fresh advertisement is a lost lease too. */
  it('row 9e: a ref another writer moved between a fresh advertisement and the receive is refused as leaseLost', async () => {
    const remote = await startGitHttpBackend({
      root: await temporaryRoot('remote-fresh-moved'),
      /* Moves `main` after the advertisement, inside the receive, before its compare-and-set. */
      preReceive: [
        'if [ -f tau-move-main ]; then',
        '  env -u GIT_QUARANTINE_PATH git update-ref refs/heads/main "$(cat tau-move-main)"',
        '  rm tau-move-main',
        'fi',
      ],
    });
    try {
      const one = await device({ leg, label: 'a-fresh-moved', remoteUrl: remote.url, files: { 'a.ts': '1\n' } });
      const first = await record({ device: one, files: { 'a.ts': '1\n' }, summary: 'First' });
      const pushed = await one.port.push({ remote: 'tau', refs: [{ name: mainRef }] });
      expect(pushed.refs[0]).toMatchObject({ status: 'updated', head: first });
      await record({ device: one, files: { 'a.ts': '2\n' }, summary: 'Second', parent: first });
      const other = await remote.git([
        '-c',
        'user.name=Another writer',
        '-c',
        'user.email=another@example.test',
        'commit-tree',
        await remote.git(['rev-parse', `${first}^{tree}`]),
        '-p',
        first,
        '-m',
        'Another writer',
      ]);
      await writeFile(join(remote.repositoryPath, 'tau-move-main'), `${other}\n`);

      const moved = await one.port.push({ remote: 'tau', refs: [{ name: mainRef }] });
      expect(moved.refs[0]).toMatchObject({ status: 'rejected', reason: 'leaseLost' });
      await expect(remote.git(['rev-parse', mainRef])).resolves.toBe(other);
    } finally {
      await remote.close();
    }
  }, 180_000);

  /* W6.2: a ref whose lock another process holds is contention, not a moved ref: git's own words, never leaseLost. */
  it("row 9f: a ref locked by another process on the server is refused in git's words, not as leaseLost", async () => {
    const remote = await startGitHttpBackend({
      root: await temporaryRoot('remote-locked'),
      preReceive: ['if [ -f tau-lock-main ]; then', '  : > refs/heads/main.lock', '  rm tau-lock-main', 'fi'],
    });
    try {
      const one = await device({ leg, label: 'a-locked', remoteUrl: remote.url, files: { 'a.ts': '1\n' } });
      const first = await record({ device: one, files: { 'a.ts': '1\n' }, summary: 'First' });
      const session: RevisionPushSession = {};
      const pushed = await one.port.push({ remote: 'tau', refs: [{ name: mainRef }], session });
      expect(pushed.refs[0]).toMatchObject({ status: 'updated', head: first });
      await record({ device: one, files: { 'a.ts': '2\n' }, summary: 'Second', parent: first });
      await writeFile(join(remote.repositoryPath, 'tau-lock-main'), '');

      /* Over the kept advertisement, which once made any lock refusal a lost lease. */
      const locked = await one.port.push({ remote: 'tau', refs: [{ name: mainRef }], session });
      expect(locked.refs[0]).toMatchObject({ status: 'rejected' });
      expect(locked.refs[0]?.reason).not.toBe('leaseLost');
      /* Git's own status: 2.43 says `failed to update ref`, and the batched
       * receive-pack of 2.51 and later says `reference already exists` for a
       * held lock; the sideband's `Unable to create … File exists` tells it apart. */
      expect(locked.refs[0]?.reason).toMatch(/failed to update ref|reference already exists/u);
      await expect(remote.git(['rev-parse', mainRef])).resolves.toBe(first);
    } finally {
      await remote.close();
    }
  }, 180_000);

  /* W6.2 review: in an atomic push, a moved ref takes the other command with it; a held lock takes neither. */
  it('row 9e2: an atomic push whose one ref moved inside the receive refuses both as leaseLost, and a held lock as git said', async () => {
    const remote = await startGitHttpBackend({
      root: await temporaryRoot('remote-atomic-moved'),
      preReceive: [
        'if [ -f tau-move-main ]; then',
        '  env -u GIT_QUARANTINE_PATH git update-ref refs/heads/main "$(cat tau-move-main)"',
        '  rm tau-move-main',
        'fi',
        'if [ -f tau-lock-main ]; then',
        '  : > refs/heads/main.lock',
        '  rm tau-lock-main',
        'fi',
      ],
    });
    try {
      const one = await device({ leg, label: 'a-atomic-moved', remoteUrl: remote.url, files: { 'a.ts': '1\n' } });
      const first = await record({ device: one, files: { 'a.ts': '1\n' }, summary: 'First' });
      const featureRef = 'refs/heads/feature';
      await one.port.updateRef({ name: featureRef, expectedHead: undefined, head: revisionId(first) });
      const both = [{ name: mainRef }, { name: featureRef }];
      const pushed = await one.port.push({ remote: 'tau', refs: both, atomic: true });
      expect(pushed.refs.map((entry) => entry.status)).toEqual(['updated', 'updated']);
      const second = await record({ device: one, files: { 'a.ts': '2\n' }, summary: 'Second', parent: first });
      await one.port.updateRef({ name: featureRef, expectedHead: revisionId(first), head: revisionId(second) });
      const other = await remote.git([
        'commit-tree',
        await remote.git(['rev-parse', `${first}^{tree}`]),
        '-p',
        first,
        '-m',
        'Another writer',
      ]);
      await writeFile(join(remote.repositoryPath, 'tau-move-main'), `${other}\n`);

      const moved = await one.port.push({ remote: 'tau', refs: both, atomic: true });
      expect(moved.refs).toEqual([
        expect.objectContaining({ name: mainRef, status: 'rejected', reason: 'leaseLost' }),
        expect.objectContaining({ name: featureRef, status: 'rejected', reason: 'leaseLost' }),
      ]);
      await expect(remote.git(['rev-parse', featureRef])).resolves.toBe(first);

      /* Back where this device has it, then only a lock in the way. */
      await remote.git(['update-ref', mainRef, first]);
      await writeFile(join(remote.repositoryPath, 'tau-lock-main'), '');
      const locked = await one.port.push({ remote: 'tau', refs: both, atomic: true });
      expect(locked.refs.map((entry) => entry.status)).toEqual(['rejected', 'rejected']);
      for (const entry of locked.refs) {
        expect(entry.reason).not.toBe('leaseLost');
        expect(entry.reason).toMatch(/failed to update ref|atomic transaction failed/u);
      }
      await expect(remote.git(['rev-parse', mainRef])).resolves.toBe(first);
    } finally {
      await remote.close();
    }
  }, 180_000);

  /* W6.2 review: a ref the server cannot read is the server's fault, not a moved ref, so it is never retried as one. */
  it("row 9g: a ref broken on the server is refused in git's words, not as leaseLost", async () => {
    const remote = await startGitHttpBackend({
      root: await temporaryRoot('remote-broken'),
      /* Git then says `cannot lock ref '<ref>': unable to resolve reference '<ref>': reference broken`. */
      preReceive: ['if [ -f tau-break-main ]; then', '  echo garbage > refs/heads/main', '  rm tau-break-main', 'fi'],
    });
    try {
      const one = await device({ leg, label: 'a-broken', remoteUrl: remote.url, files: { 'a.ts': '1\n' } });
      const first = await record({ device: one, files: { 'a.ts': '1\n' }, summary: 'First' });
      const pushed = await one.port.push({ remote: 'tau', refs: [{ name: mainRef }] });
      expect(pushed.refs[0]).toMatchObject({ status: 'updated', head: first });
      await record({ device: one, files: { 'a.ts': '2\n' }, summary: 'Second', parent: first });
      await writeFile(join(remote.repositoryPath, 'tau-break-main'), '');

      const broken = await one.port.push({ remote: 'tau', refs: [{ name: mainRef }] });
      expect(broken.refs[0]).toMatchObject({ status: 'rejected' });
      expect(broken.refs[0]?.reason).not.toBe('leaseLost');
      expect(broken.refs[0]?.reason).toMatch(/failed to update ref/u);
    } finally {
      await remote.close();
    }
  }, 180_000);

  /* Review: a kept copy saying a ref is already there is read again, since nothing sent would find out. */
  it.skipIf(leg.name === 'native git')(
    'row 9d: a session reads the remote again before calling a ref another writer moved up to date',
    async () => {
      const remote = await startGitHttpBackend({ root: await temporaryRoot('remote-stale-up-to-date') });
      try {
        const one = await device({ leg, label: 'a-stale-up-to-date', remoteUrl: remote.url, files: { 'a.ts': '1\n' } });
        const first = await record({ device: one, files: { 'a.ts': '1\n' }, summary: 'First' });
        const session: RevisionPushSession = {};
        const adverts = (): number => remote.trail().filter((entry) => entry.endsWith('/info/refs')).length;
        const before = adverts();
        const pushed = await one.port.push({ remote: 'tau', refs: [{ name: mainRef }], session });
        expect(pushed.refs[0]).toMatchObject({ status: 'updated', head: first });
        /* A second writer moves the branch; this device still holds `first`, which the kept copy names. */
        const tree = await remote.git(['rev-parse', `${first}^{tree}`]);
        const other = await remote.git([
          '-c',
          'user.name=Another writer',
          '-c',
          'user.email=another@example.test',
          'commit-tree',
          tree,
          '-p',
          first,
          '-m',
          'Another writer',
        ]);
        await remote.git(['update-ref', mainRef, other]);

        const again = await one.port.push({ remote: 'tau', refs: [{ name: mainRef }], session });
        /* Not `upToDate`: the fresh read sees the remote ahead, and the remote is left as it is. */
        expect(again.refs[0]).toMatchObject({ status: 'rejected' });
        expect(adverts() - before).toBe(2);
        await expect(remote.git(['rev-parse', mainRef])).resolves.toBe(other);
      } finally {
        await remote.close();
      }
    },
    180_000,
  );

  it('row 4 (red pin e): a device whose work the remote never took drains its queue on the next open', async () => {
    const remoteRoot = await temporaryRoot('remote-drain');
    const first = await startGitHttpBackend({ root: remoteRoot });
    const one = await device({
      leg,
      label: 'a-drain',
      remoteUrl: first.url,
      files: { 'bracket.scad': 'cube([3, 3, 3]);\n' },
    });
    /* The remote holds this device's first revision, so the two lines are
     * related and this device is simply *ahead* — the state of every device
     * that has unacknowledged work (review 2 R1). */
    const shared = await record({ device: one, files: { 'bracket.scad': 'cube([3, 3, 3]);\n' }, summary: 'Shared' });
    await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }] });
    const ahead = await record({
      device: one,
      files: { 'bracket.scad': 'cube([4, 4, 4]);\n' },
      summary: 'Unacknowledged',
      parent: shared,
    });
    await first.close();

    const offline = one.scheduler();
    offline.start();
    offline.send({
      type: 'revisionMinted',
      checkoutId: exampleCheckoutId('live'),
      trigger: 'close',
      revisionId: revisionId(ahead),
      branch: 'main',
    });
    await vi.waitFor(
      async () => {
        const queued = await queueOf(one);
        expect(queued.entries.map((entry) => entry.ref)).toEqual([mainRef]);
      },
      { timeout: 30_000 },
    );
    offline.stop();

    /* Reconnect the same authority: a different port would change the approved
     * repository URL while leaving the native credential bound to the old one. */
    const second = await startGitHttpBackend({ root: remoteRoot, listenPort: Number(new URL(first.url).port) });
    try {
      await one.port.setRemote({ name: 'tau', url: second.url });

      /* The whole of D28's "retried on the next open", online: the open pulls,
       * finds nothing to integrate, and the queue is what it pushes first. */
      const reopened = one.scheduler();
      reopened.start();
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(reopened.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );

      expect(await second.git(['rev-parse', mainRef])).toBe(ahead);
      const drained = await queueOf(one);
      expect(drained.entries).toEqual([]);
      expect(selectSyncFacet(reopened.getSnapshot())).toMatchObject({ pendingCount: 0, conflictRef: undefined });
      reopened.stop();
    } finally {
      await second.close();
    }
  }, 180_000);

  /*
   * W5b (D12, D13): two open devices, each editing a different file, converge
   * with nobody pressing anything. The long poll's wake-up is the one thing
   * not on this wire (it is the API's, proven by `api-e2e`'s
   * `revision-stream.spec.ts` and `revision-stream.test.ts`), so it is sent as
   * the event the subscription raises.
   */
  it('row 16 (D12, D13): two devices editing different files converge on a remote move, without a person', async () => {
    const remoteRoot = await temporaryRoot('remote-converge');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const files = { 'a.scad': 'cube(1);\n', 'b.scad': 'sphere(1);\n' };
      const one = await device({ leg, label: 'a-converge', remoteUrl: remote.url, files });
      /* Each revision is the device's own files, as a save cut records them, so both checkouts are clean. */
      const save = async (device_: Device, summary: string, parent?: string): Promise<string> => {
        const tree = await captureRevisionTree(device_.filesystem, { exclude: (path) => !classify(path).versioned });
        const receipt = await device_.port.writeRevision({
          parents: parent === undefined ? [] : [revisionId(parent)],
          tree,
          provenance: { source: 'user', ...recordedBy(summary), createdAt: Date.UTC(2026, 8, 26) },
          summary: { generated: summary },
        });
        await device_.port.updateRef({
          name: mainRef,
          expectedHead: parent === undefined ? undefined : revisionId(parent),
          head: revisionId(receipt.commitId),
        });
        return receipt.commitId;
      };
      const base = await save(one, 'Base');
      await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }] });
      const two = await device({ leg, label: 'b-converge', remoteUrl: remote.url });
      const schedulers = [one.scheduler(), two.scheduler()] as const;
      for (const scheduler of schedulers) {
        scheduler.start();
      }
      const settled = async (): Promise<void> => {
        await vi.waitFor(
          () => {
            for (const scheduler of schedulers) {
              expect(scheduler.getSnapshot().matches('backedUp')).toBe(true);
            }
          },
          { timeout: 30_000 },
        );
      };
      await settled();
      expect(await two.filesystem.readFile('b.scad', 'utf8')).toBe('sphere(1);\n');

      /* A changes one file and backs it up; B, meanwhile, saved another. */
      await one.filesystem.writeFile('a.scad', 'cube(2);\n');
      const aHead = await save(one, 'A edits a', base);
      schedulers[0].send({
        type: 'revisionMinted',
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
        revisionId: revisionId(aHead),
        branch: 'main',
      });
      await vi.waitFor(
        async () => {
          expect(await remote.git(['rev-parse', mainRef])).toBe(aHead);
        },
        { timeout: 30_000 },
      );
      await settled();
      await two.filesystem.writeFile('b.scad', 'sphere(2);\n');
      await save(two, 'B edits b', base);

      /* A's push wakes B: B merges the two lines and pushes the merge; that wakes A. */
      schedulers[1].send({ type: 'remoteMoved', generation: 2, refs: [mainRef] });
      await vi.waitFor(
        async () => {
          expect(await two.port.readRef(mainRef)).not.toBe(aHead);
          expect(await remote.git(['rev-parse', mainRef])).toBe(await two.port.readRef(mainRef));
        },
        { timeout: 30_000 },
      );
      await settled();
      schedulers[0].send({ type: 'remoteMoved', generation: 3, refs: [mainRef] });
      await vi.waitFor(
        async () => {
          expect(await one.port.readRef(mainRef)).toBe(await two.port.readRef(mainRef));
        },
        { timeout: 30_000 },
      );
      await settled();

      for (const device_ of [one, two]) {
        // oxlint-disable-next-line no-await-in-loop -- two devices, compared in turn.
        expect(await device_.filesystem.readFile('a.scad', 'utf8')).toBe('cube(2);\n');
        // oxlint-disable-next-line no-await-in-loop -- two devices, compared in turn.
        expect(await device_.filesystem.readFile('b.scad', 'utf8')).toBe('sphere(2);\n');
      }
      for (const scheduler of schedulers) {
        scheduler.stop();
      }
    } finally {
      await remote.close();
    }
  }, 180_000);

  /**
   * D14's setup: A and B change one line of one file, A's reaches the remote
   * first, and B records the divergence on its own conflict line and pushes it.
   */
  const conflictOnB = async (
    remote: Awaited<ReturnType<typeof startGitHttpBackend>>,
    suffix: string,
    options: Readonly<{ legOfB?: Leg; retryMilliseconds?: number; beforeConflict?: () => void }> = {},
  ) => {
    const one = await device({ leg, label: `a-${suffix}`, remoteUrl: remote.url, files: { 'a.scad': 'cube(1);\n' } });
    const save = async (device_: Device, summary: string, parent?: string): Promise<string> => {
      const tree = await captureRevisionTree(device_.filesystem, { exclude: (path) => !classify(path).versioned });
      const receipt = await device_.port.writeRevision({
        parents: parent === undefined ? [] : [revisionId(parent)],
        tree,
        provenance: { source: 'user', ...recordedBy(summary), createdAt: Date.UTC(2026, 8, 26) },
        summary: { generated: summary },
      });
      await device_.port.updateRef({
        name: mainRef,
        expectedHead: parent === undefined ? undefined : revisionId(parent),
        head: revisionId(receipt.commitId),
      });
      return receipt.commitId;
    };
    const conflictsOf = async (device_: Device): Promise<readonly ConflictRecord[]> => {
      const { conflicts } = await run<{
        conflicts: readonly ConflictRecord[];
      }>(device_.actors.checkouts.listCheckouts, { projectId });
      return conflicts;
    };
    const base = await save(one, 'Base');
    await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }] });
    const two = await device({ leg: options.legOfB ?? leg, label: `b-${suffix}`, remoteUrl: remote.url });
    const schedulers = [
      one.scheduler(),
      two.scheduler(options.retryMilliseconds === undefined ? {} : { retryMilliseconds: options.retryMilliseconds }),
    ] as const;
    for (const scheduler of schedulers) {
      scheduler.start();
    }
    await vi.waitFor(
      () => {
        for (const scheduler of schedulers) {
          expect(scheduler.getSnapshot().matches('backedUp')).toBe(true);
        }
      },
      { timeout: 30_000 },
    );

    /* Both change the same line of the same file; A's reaches the remote first. */
    await one.filesystem.writeFile('a.scad', 'cube(2);\n');
    const aHead = await save(one, 'A edits a', base);
    schedulers[0].send({
      type: 'revisionMinted',
      checkoutId: exampleCheckoutId('live'),
      trigger: 'save',
      revisionId: revisionId(aHead),
      branch: 'main',
    });
    await vi.waitFor(
      async () => {
        expect(await remote.git(['rev-parse', mainRef])).toBe(aHead);
      },
      { timeout: 30_000 },
    );
    await two.filesystem.writeFile('a.scad', 'cube(3);\n');
    await save(two, 'B edits a', base);

    /* B meets the divergence, records it on its own line, and that line travels. */
    /* Named by B's record device (R1), which B mints when it records. */
    const lineOf = async (): Promise<string> => `conflicts/main/${await recordDeviceOf(two)}`;
    options.beforeConflict?.();
    schedulers[1].send({ type: 'remoteMoved', generation: 2, refs: [mainRef] });
    await vi.waitFor(
      async () => {
        expect(schedulers[1].getSnapshot().matches('conflicted')).toBe(true);
        const pending = await lineOf();
        expect(await remote.git(['rev-parse', `refs/heads/${pending}`])).toBe(await two.port.readRef(pending));
      },
      { timeout: 30_000 },
    );
    const line = await lineOf();
    const recorded = (await two.port.readRef(line)) ?? '';
    expect(await remote.git(['rev-parse', mainRef])).toBe(aHead);
    return { one, two, schedulers, conflictsOf, aHead, line, recorded };
  };

  /*
   * D14 (charter W6): a conflict travels. Two devices change one file; the one
   * that meets the divergence records it on its conflict line and pushes that
   * line, the other fetches it, and both list it. Deciding on the device that
   * did *not* record it lands a merge on `main` that fast-forwards the recorder,
   * and ancestry hides the line on both.
   */
  it('row 13 (D14): a conflict recorded on one device is listed and decided on the other', async () => {
    const remoteRoot = await temporaryRoot('remote-conflict');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const { one, two, schedulers, conflictsOf, aHead, line, recorded } = await conflictOnB(remote, 'conflict');

      /* A fetches it: both devices list the same decision about `main`. */
      schedulers[0].send({ type: 'remoteMoved', generation: 3, refs: [`refs/heads/${line}`] });
      await vi.waitFor(
        async () => {
          expect(await conflictsOf(one)).toStrictEqual([{ revisionId: recorded, line, into: 'main', foreign: true }]);
        },
        { timeout: 30_000 },
      );
      expect(await conflictsOf(two)).toStrictEqual([{ revisionId: recorded, line, into: 'main', foreign: false }]);

      /* A decides, keeping its own version: a merge on `main` with the conflict among its parents. */
      const loaded = await run<{ paths: ReadonlyArray<{ path: string }> }>(one.actors.resolution.loadConflict, {
        projectId,
        revisionId: recorded,
      });
      expect(loaded.paths.map((entry) => entry.path)).toStrictEqual(['a.scad']);
      await run(one.actors.resolution.applyResolution, {
        projectId,
        revisionId: recorded,
        path: 'a.scad',
        side: 'mine',
      });
      const decided = await run<{ revisionId: string; branch?: string }>(one.actors.resolution.finishMerge, {
        projectId,
        revisionId: recorded,
      });
      expect(decided.branch).toBe(line);
      const landed = await one.port.readRevision(revisionId(decided.revisionId));
      expect(landed?.parents).toStrictEqual([aHead, recorded]);
      schedulers[0].send({
        type: 'conflictResolved',
        ref: `refs/heads/${line}`,
        revisionId: revisionId(decided.revisionId),
      });
      await vi.waitFor(
        async () => {
          expect(await remote.git(['rev-parse', mainRef])).toBe(decided.revisionId);
        },
        { timeout: 30_000 },
      );

      /* B pulls the decision: `main` fast-forwards and the line is hidden on both. */
      schedulers[1].send({ type: 'remoteMoved', generation: 4, refs: [mainRef] });
      await vi.waitFor(
        async () => {
          expect(await two.port.readRef(mainRef)).toBe(decided.revisionId);
        },
        { timeout: 30_000 },
      );
      expect(await two.filesystem.readFile('a.scad', 'utf8')).toBe('cube(2);\n');
      expect(await conflictsOf(one)).toStrictEqual([]);
      expect(await conflictsOf(two)).toStrictEqual([]);
      for (const scheduler of schedulers) {
        scheduler.stop();
      }
    } finally {
      await remote.close();
    }
  }, 180_000);

  /*
   * D14-P: the Hosted Remote answers a push that overlaps another device's with
   * `503 GIT_PUSH_RACE_LOST` — retryable and self-clearing (rule 19). A device
   * meets the conflict because another device pushed, and that device's record
   * push usually follows at once, so the line's first offer is the one that
   * loses the race. It must be offered again, not dropped until the next pull.
   */
  it.runIf(leg.name === 'isomorphic-git')(
    'row 13c (D14-P): a conflict line the remote answered race-lost is offered again and travels',
    async () => {
      const remoteRoot = await temporaryRoot('remote-conflict-raced');
      const remote = await startGitHttpBackend({ root: remoteRoot });
      const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      let racing = false;
      const raced: string[] = [];
      const legOfB: Leg = {
        name: leg.name,
        port: (_root, filesystem) =>
          createIsomorphicGitRevisionPort({
            filesystem,
            http: createRevisionHttpClient({
              authorization: () => 'Bearer session-token',
              /* This row proves the scheduler's own retry of a race-lost line. The transport
               * would otherwise replay the push after the 503's Retry-After (DA6), which
               * `http-client.test.ts` proves; turned off here so the line meets the scheduler. */
              retry: false,
              fetch: async (input, init) => {
                const url = input instanceof Request ? input.url : String(input);
                if (racing && init?.method === 'POST' && url.endsWith('/git-receive-pack')) {
                  racing = false;
                  raced.push(url);
                  return Response.json(
                    { code: 'GIT_PUSH_RACE_LOST', message: 'Another push for this project committed first; retry.' },
                    { status: 503, headers: { 'retry-after': '5' } },
                  );
                }
                return fetch(input, init);
              },
            }),
            checkouts: { projectId, root: () => filesystem },
          }),
      };
      try {
        const { schedulers, line, recorded } = await conflictOnB(remote, 'raced', {
          legOfB,
          retryMilliseconds: 50,
          beforeConflict: () => {
            racing = true;
          },
        });
        expect(raced).toHaveLength(1);
        expect(await remote.git(['rev-parse', `refs/heads/${line}`])).toBe(recorded);
        expect(reported).toHaveBeenCalledWith(
          '[revisions] conflict line push',
          expect.objectContaining({ code: 'REMOTE_UNAVAILABLE' }),
        );
        for (const scheduler of schedulers) {
          scheduler.stop();
        }
      } finally {
        reported.mockRestore();
        await remote.close();
      }
    },
    180_000,
  );

  /*
   * D14 / RV-W6 F2: a line removed on the remote — another device's *Remove* —
   * is never taken from the device that recorded it. Its fetch keeps the line
   * and the decision, and its next push offers the line again.
   */
  /* XD4: a pull that deletes a branch the remote dropped records the removal, so a chat that names that branch's
   * checkout is refused for good (CHECKOUT_UNKNOWN) instead of waiting on a branch that will never come back. */
  it('XD4: records a branch a pull deletes because the remote dropped it as removed, until a pull makes it again', async () => {
    const remoteRoot = await temporaryRoot('remote-branch-dropped');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const one = await device({ leg, label: 'a-dropped', remoteUrl: remote.url, files: { 'a.scad': 'cube(1);\n' } });
      const base = await record({ device: one, files: { 'a.scad': 'cube(1);\n' }, summary: 'Base' });
      await one.port.updateRef({ name: 'feature', expectedHead: undefined, head: revisionId(base) });
      await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }, { name: 'refs/heads/feature' }] });
      const two = await device({ leg, label: 'b-dropped', remoteUrl: remote.url });
      await run(two.actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 25_000 });
      expect(await two.port.readRef('feature')).toBeDefined();

      await remote.git(['update-ref', '-d', 'refs/heads/feature']);
      await run(two.actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 25_000 });

      expect(await two.port.readRef('feature')).toBeUndefined();
      const { objectFormat } = await two.port.describe();
      /* Recorded with the deletion's operation, which a placement reads after (`branchOf`). */
      expect(await two.actors.turns.branchOf(checkoutIdOfBranch(objectFormat, revisionBranchName('feature')))).toBe(
        'removed',
      );
      const removed = JSON.parse(await two.filesystem.readFile('.git/tau-removed-checkouts.json', 'utf8')) as unknown;
      expect(removed).toContain(checkoutIdOfBranch(objectFormat, revisionBranchName('feature')));

      /* The remote makes it again: the next pull brings it back, and a chat naming its checkout places on it. */
      await remote.git(['update-ref', 'refs/heads/feature', String(base)]);
      await run(two.actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 25_000 });

      expect(await two.port.readRef('feature')).toBe(base);
      expect(
        await two.actors.turns.branchOf(checkoutIdOfBranch(objectFormat, revisionBranchName('feature'))),
      ).toStrictEqual({
        branch: 'feature',
        unborn: false,
      });
    } finally {
      await remote.close();
    }
  }, 180_000);

  it('row 13b (D14): a device keeps its own conflict line when the remote drops it, and offers it again', async () => {
    const remoteRoot = await temporaryRoot('remote-conflict-removed');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const { two, schedulers, conflictsOf, line, recorded } = await conflictOnB(remote, 'removed');
      await remote.git(['update-ref', '-d', `refs/heads/${line}`]);

      await run(two.actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 25_000 });
      expect(await two.port.readRef(line)).toBe(recorded);
      expect(await conflictsOf(two)).toStrictEqual([{ revisionId: recorded, line, into: 'main', foreign: false }]);

      schedulers[1].send({ type: 'remoteMoved', generation: 5, refs: [mainRef] });
      await vi.waitFor(
        async () => {
          expect(await remote.git(['rev-parse', `refs/heads/${line}`])).toBe(recorded);
        },
        { timeout: 30_000 },
      );
      for (const scheduler of schedulers) {
        scheduler.stop();
      }
    } finally {
      await remote.close();
    }
  }, 180_000);

  /*
   * W5b a1b (D13): the open pull and the stream's first read are two reads of
   * the remote. Whichever runs second defines what is missed, so the stream's
   * tail comes first: a push after it is an entry, and a push before it is in
   * the pull. The stream here is scripted — its tail read is the test's to
   * time — and the push is injected in the gap between the two steps.
   */
  it('row 17 (D13): a push between opening and the stream’s first read is not missed', async () => {
    const remoteRoot = await temporaryRoot('remote-open-gap');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const one = await device({ leg, label: 'a-open-gap', remoteUrl: remote.url, files: { 'a.scad': 'cube(1);\n' } });
      const base = await record({ device: one, files: { 'a.scad': 'cube(1);\n' }, summary: 'Base' });
      await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }] });

      let stream: RevisionStreamHandlers | undefined;
      const two = await device({
        leg,
        label: 'b-open-gap',
        remoteUrl: remote.url,
        remoteMoves: (_input, handlers) => {
          stream = handlers;
          return () => undefined;
        },
      });
      const scheduler = two.scheduler();
      scheduler.start();
      await vi.waitFor(() => {
        expect(stream).toBeDefined();
      });
      /* The gap: B's open pull has begun and the stream has not read its tail yet. However long A's push takes
       * (seconds on a loaded Windows runner, past the pull's wait for the tail), B ends on it. */
      await vi.waitFor(() => {
        expect(scheduler.getSnapshot().matches({ opening: 'fetching' })).toBe(true);
      });
      const pushed = await record({
        device: one,
        files: { 'a.scad': 'cube(2);\n' },
        summary: 'A pushes in the gap',
        parent: base,
      });
      await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }] });
      /* The tail now includes the push, so the stream will never announce it. */
      stream?.watching?.();

      await vi.waitFor(
        async () => {
          expect(await two.port.readRef(mainRef)).toBe(pushed);
          expect(scheduler.getSnapshot().matches('backedUp')).toBe(true);
        },
        { timeout: 30_000 },
      );
      scheduler.stop();
    } finally {
      await remote.close();
    }
  }, 180_000);

  it('row 17 (D13): a tail read after the open pull stopped waiting for it pulls again, so the push between is not missed', async () => {
    const remoteRoot = await temporaryRoot('remote-late-tail');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const one = await device({ leg, label: 'a-late-tail', remoteUrl: remote.url, files: { 'a.scad': 'cube(1);\n' } });
      const base = await record({ device: one, files: { 'a.scad': 'cube(1);\n' }, summary: 'Base' });
      await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }] });

      let stream: RevisionStreamHandlers | undefined;
      const two = await device({
        leg,
        label: 'b-late-tail',
        remoteUrl: remote.url,
        remoteMoves: (_input, handlers) => {
          stream = handlers;
          return () => undefined;
        },
      });
      const scheduler = two.scheduler();
      scheduler.start();
      /* The ordering a slow host or stream gives: the open pull stops waiting for the tail at its bound, reads the
       * remote and settles, and only then does A push and the stream's tail read, which includes the push, settle. */
      await vi.waitFor(
        async () => {
          expect(scheduler.getSnapshot().matches('backedUp')).toBe(true);
          expect(await two.port.readRef(mainRef)).toBe(base);
        },
        { timeout: 30_000 },
      );
      const pushed = await record({
        device: one,
        files: { 'a.scad': 'cube(2);\n' },
        summary: 'A pushes before the tail is read',
        parent: base,
      });
      await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }] });
      stream?.watching?.();

      await vi.waitFor(
        async () => {
          expect(await two.port.readRef(mainRef)).toBe(pushed);
          expect(scheduler.getSnapshot().matches('backedUp')).toBe(true);
        },
        { timeout: 30_000 },
      );
      scheduler.stop();
    } finally {
      await remote.close();
    }
  }, 180_000);

  it('row 10: a branch the remote has never had is pushed on open, not read as backed up (D38)', async () => {
    const remoteRoot = await temporaryRoot('remote-new-branch');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      /* An import writes its setup revision straight to the ref: nothing is minted or queued. */
      const one = await device({ leg, label: 'a-new-branch', remoteUrl: remote.url, files: { 'main.ts': 'setup\n' } });
      const setup = await record({ device: one, files: { 'main.ts': 'setup\n' }, summary: 'Setup' });

      const opened = one.scheduler();
      opened.start();
      await vi.waitFor(
        async () => {
          expect(selectSyncFacet(opened.getSnapshot()).state).toBe('backedUp');
          expect(await remote.git(['rev-parse', mainRef])).toBe(setup);
        },
        { timeout: 30_000 },
      );
      opened.stop();
    } finally {
      await remote.close();
    }
  }, 180_000);

  /*
   * W13c chat-ref C (a, b): the desktop two-client rows' shape. Device B only
   * *received* the chat, so it has nothing of its own to add: its first write
   * builds on the fetched head rather than minting a root chain of its own,
   * nothing about the chat is refused, and B's next revision reaches `main`.
   */
  it('row 14 (W13c C): a device that only received a chat never offers a root chain for it', async () => {
    const remoteRoot = await temporaryRoot('remote-received-chat');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const one = await device({
        leg,
        label: 'a-received-chat',
        remoteUrl: remote.url,
        files: {
          'bracket.scad': 'cube([3, 3, 3]);\n',
          [`${chatRecordsPath(chatId)}/chat.json`]: '{"name":"Bracket"}\n',
          [`${chatRecordsPath(chatId)}/events.jsonl`]: '{"type":"turn.start"}\n',
        },
      });
      const head = await record({ device: one, files: { 'bracket.scad': 'cube([3, 3, 3]);\n' }, summary: 'A' });
      const first = one.scheduler();
      first.start();
      first.send({
        type: 'revisionMinted',
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
        revisionId: revisionId(head),
        branch: 'main',
      });
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(first.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );
      first.stop();
      const chatHead = await remote.git(['rev-parse', chatRef]);

      const two = await device({ leg, label: 'b-received-chat', remoteUrl: remote.url });
      const second = two.scheduler();
      second.start();
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(second.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );
      const next = await record({
        device: two,
        files: { 'bracket.scad': 'cube([4, 4, 4]);\n' },
        summary: 'B',
        parent: head,
      });
      second.send({
        type: 'revisionMinted',
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
        revisionId: revisionId(next),
        branch: 'main',
      });
      await vi.waitFor(
        async () => {
          expect(await remote.git(['rev-parse', mainRef])).toBe(next);
          expect(selectSyncFacet(second.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );

      /* The chat is exactly A's: B neither rewound it nor queued a refusal of it. */
      expect(await remote.git(['rev-parse', chatRef])).toBe(chatHead);
      const queue = await queueOf(two);
      expect(queue.entries).toEqual([]);
      const local = await two.port.readRef(chatRef);
      expect(local === undefined || local === chatHead).toBe(true);
      second.stop();
    } finally {
      await remote.close();
    }
  }, 180_000);

  /*
   * D60: a branch open in another checkout, moved on by someone else, used to
   * stay behind; every push then offered it under a lease it could not
   * integrate and the Sync row retried for ever. Observed live 2026-09-25.
   */
  /* The native leg here is built without a checkouts directory; the rule is the effects layer's, shared by both. */
  it.skipIf(leg.name === 'native git')(
    'row 12: a pull moves another checkout’s clean branch onto its remote head (D60)',
    async () => {
      const remoteRoot = await temporaryRoot('remote-linked');
      const remote = await startGitHttpBackend({ root: remoteRoot });
      const featureRef = 'refs/heads/feature';
      try {
        const one = await device({ leg, label: 'a-linked', remoteUrl: remote.url, files: { 'part.scad': 'a\n' } });
        const generated = await generatedFilesOf(one);
        const shared = await record({ device: one, files: { ...generated, 'part.scad': 'a\n' }, summary: 'Shared' });
        await one.port.updateRef({ name: 'feature', expectedHead: undefined, head: revisionId(shared) });
        await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }, { name: featureRef }] });
        await one.port.addCheckout!({ branch: revisionBranchName('feature') });
        await run(one.actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 25_000 });

        /* A second device moves `feature` on. */
        const two = await device({ leg, label: 'b-linked', remoteUrl: remote.url });
        await run(two.actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 25_000 });
        const theirs = await two.port.writeRevision({
          parents: [revisionId(shared)],
          tree: projectTree({ ...generated, 'part.scad': 'b\n' }),
          provenance: { source: 'user', ...recordedBy('actor-w13'), createdAt: Date.UTC(2026, 8, 25) },
          summary: { generated: 'Feature, elsewhere' },
        });
        await two.port.updateRef({
          name: 'feature',
          expectedHead: revisionId(shared),
          head: revisionId(theirs.commitId),
        });
        await two.port.push({ remote: 'tau', atomic: true, refs: [{ name: featureRef }] });

        /* A pull while the linked files are unsaved leaves the branch, and
         * moves the tracking ref past it; saving must not strand it there. */
        /* This fixture serves every checkout from the one root. */
        const linkedPart = 'part.scad';
        await one.filesystem.writeFile(linkedPart, 'unsaved\n');
        const refused = await run<{ advanced?: unknown }>(one.actors.sync.fetch, {
          remote: 'tau',
          branch: 'main',
          deadlineMilliseconds: 25_000,
        });
        expect(refused.advanced).toBeUndefined();
        expect(await one.port.readRef('feature')).toBe(shared);
        await one.filesystem.writeFile(linkedPart, 'a\n');

        const fetched = await run<{
          leases: Readonly<Record<string, string>>;
          advanced?: ReadonlyArray<{ branch: string; revisionId: string }>;
        }>(one.actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 25_000 });
        expect(fetched.advanced).toContainEqual(
          expect.objectContaining({ branch: 'feature', revisionId: theirs.commitId }),
        );
        expect(await one.port.readRef('feature')).toBe(theirs.commitId);

        const pushed = await run<{
          refs: ReadonlyArray<{ name: string; status: string }>;
        }>(one.actors.sync.push, {
          remote: 'tau',
          branch: 'main',
          leases: fetched.leases,
        });
        expect(pushed.refs.find((entry) => entry.name === featureRef)?.status).not.toBe('rejected');
        expect(await remote.git(['rev-parse', featureRef])).toBe(theirs.commitId);
      } finally {
        await remote.close();
      }
    },
    180_000,
  );

  /* D87 (observed live 2026-10-12): a diverged linked branch was never integrated, and its lost lease
   * narrowed every retry to it alone, so the live branch's next revision never reached the remote either. */
  it.skipIf(leg.name === 'native git')(
    'row 19: another checkout’s overlapping divergence records its conflict line, and both back up (D87)',
    async () => {
      const remote = await startGitHttpBackend({ root: await temporaryRoot('remote-linked-conflict') });
      try {
        const one = await device({ leg, label: 'a-g2', remoteUrl: remote.url, files: { 'part.scad': 'a\n' } });
        const generated = await generatedFilesOf(one);
        const shared = await record({ device: one, files: { ...generated, 'part.scad': 'a\n' }, summary: 'Shared' });
        await one.port.updateRef({ name: 'feature', expectedHead: undefined, head: revisionId(shared) });
        await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }, { name: 'refs/heads/feature' }] });
        await one.port.addCheckout!({ branch: revisionBranchName('feature') });

        /* A second device changes the last line of `feature`… */
        const two = await device({ leg, label: 'b-g2', remoteUrl: remote.url });
        await run(two.actors.sync.fetch, { remote: 'tau', branch: 'main', deadlineMilliseconds: 25_000 });
        const theirs = await record({
          device: two,
          files: { ...generated, 'part.scad': 'theirs\n' },
          summary: 'Feature, elsewhere',
          parent: shared,
          branch: 'refs/heads/feature',
        });
        await two.port.push({ remote: 'tau', atomic: true, refs: [{ name: 'refs/heads/feature' }] });

        /* …and this device saves the same line on its linked checkout. This fixture serves every checkout from one root. */
        await one.filesystem.writeFile('part.scad', 'mine\n');
        const mineFiles = { ...generated, 'part.scad': 'mine\n' };
        const mine = await record({
          device: one,
          files: mineFiles,
          summary: 'Feature, here',
          parent: shared,
          branch: 'refs/heads/feature',
        });

        const scheduler = one.scheduler({ retryMilliseconds: 200 });
        scheduler.start();
        await vi.waitFor(
          () => {
            expect(selectSyncFacet(scheduler.getSnapshot()).state).toBe('queued');
          },
          { timeout: 30_000 },
        );
        /* The decision travels: this device's conflict line for `feature` is on the remote. */
        const line = `refs/heads/conflicts/feature/${await recordDeviceOf(one)}`;
        await vi.waitFor(
          async () => {
            expect(await remote.git(['rev-parse', line])).toBe(await one.port.readRef(line));
          },
          { timeout: 30_000 },
        );

        /* The live branch saves while `feature` waits on its decision: it still backs up. */
        const next = await record({ device: one, files: mineFiles, summary: 'Main, here', parent: shared });
        scheduler.send({
          type: 'revisionMinted',
          checkoutId: exampleCheckoutId('live'),
          trigger: 'save',
          revisionId: revisionId(next),
          branch: 'main',
        });
        await vi.waitFor(
          async () => {
            expect(await remote.git(['rev-parse', mainRef])).toBe(next);
          },
          { timeout: 30_000 },
        );
        expect(await remote.git(['rev-parse', 'refs/heads/feature'])).toBe(theirs);
        expect(await one.port.readRef('feature')).toBe(mine);
        scheduler.stop();
      } finally {
        await remote.close();
      }
    },
    180_000,
  );

  /*
   * D54: a lease is the head this device integrated, not the head it last saw.
   * A fetch records the remote's head before any merge runs, and a merge that
   * does not happen (open files mid-save) left that lease in place — so the
   * next push, forced under a lease that still matched, overwrote the remote's
   * own commit. Observed live against GitHub on 2026-09-25.
   */
  it('row 11: a push never overwrites a remote commit this device fetched but did not merge (D54)', async () => {
    const remoteRoot = await temporaryRoot('remote-unmerged');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    try {
      const one = await device({ leg, label: 'a-unmerged', remoteUrl: remote.url, files: { 'part.scad': 'a\n' } });
      const shared = await record({ device: one, files: { 'part.scad': 'a\n' }, summary: 'Shared' });
      await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }] });
      /* Someone else's commit on the remote, on top of the shared one. */
      const theirs = await remote.git([
        '-c',
        'user.name=Remote',
        '-c',
        'user.email=remote@example.com',
        'commit-tree',
        `${shared}^{tree}`,
        '-p',
        shared,
        '-m',
        'Remote edit',
      ]);
      await remote.git(['update-ref', mainRef, theirs, shared]);
      const mine = await record({ device: one, files: { 'part.scad': 'b\n' }, summary: 'Mine', parent: shared });

      const fetched = await run<{
        leases: Readonly<Record<string, string>>;
        integration: string;
      }>(one.actors.sync.fetch, {
        remote: 'tau',
        branch: 'main',
        deadlineMilliseconds: 25_000,
      });
      expect(fetched).toMatchObject({ integration: 'diverged', leases: { [mainRef]: theirs } });

      const pushed = await run<{
        refs: ReadonlyArray<{ name: string; status: string; reason?: string }>;
      }>(one.actors.sync.push, {
        remote: 'tau',
        branch: 'main',
        leases: fetched.leases,
      });
      expect(pushed.refs).toContainEqual(
        expect.objectContaining({ name: mainRef, status: 'rejected', reason: 'leaseLost' }),
      );
      expect(await remote.git(['rev-parse', mainRef])).toBe(theirs);
      expect(await one.port.readRef(mainRef)).toBe(mine);
    } finally {
      await remote.close();
    }
  }, 180_000);

  it("row 18: a fresh device backs up a project whose remote holds another device's empty chat", async () => {
    const remoteRoot = await temporaryRoot('remote-empty-chat');
    const remote = await startGitHttpBackend({ root: remoteRoot });
    /* The Tau API's `pre-receive` rule (`git.constants.ts`): a ref that does
     * not fast-forward is refused, which stock `http-backend` does not do. */
    const preReceive = join(remote.repositoryPath, 'hooks', 'pre-receive');
    await writeFile(
      preReceive,
      [
        '#!/bin/sh',
        'status=0',
        'while read old new ref; do',
        '  case "$old" in *[!0]*)',
        '    if ! git merge-base --is-ancestor "$old" "$new" 2>/dev/null; then',
        '      echo "Tau: refused $ref — it does not fast-forward $old; fetch and merge first." >&2',
        '      status=1',
        '    fi',
        '  ;; esac',
        'done',
        'exit "$status"',
        '',
      ].join('\n'),
    );
    await chmod(preReceive, 0o755);
    const emptyChatId = exampleChatId('00000000-0000-4000-8000-000000000000');
    const emptyChatRef = chatRefName(emptyChatId);
    try {
      const one = await device({
        leg,
        label: 'a-empty-chat',
        remoteUrl: remote.url,
        files: { 'bracket.scad': 'cube([6, 6, 6]);\n' },
      });
      const head = await record({ device: one, files: { 'bracket.scad': 'cube([6, 6, 6]);\n' }, summary: 'Device A' });
      /* What a desktop registration probe left on Tau Cloud before it stopped
       * creating chats: an orphan chat commit whose one segment is empty. */
      const empty = await one.port.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree([[chatSegmentPath('device-a-empty-chat'), new Uint8Array()]]),
        largeObjects: false,
        provenance: { source: 'user', ...recordedBy('tau-host'), createdAt: Date.UTC(2026, 8, 25, 11, 51, 43) },
        summary: { generated: `Chat ${emptyChatId}` },
      });
      await one.port.updateRef({ name: emptyChatRef, expectedHead: undefined, head: revisionId(empty.commitId) });
      await one.port.push({ remote: 'tau', atomic: true, refs: [{ name: mainRef }, { name: emptyChatRef }] });
      expect(await remote.git(['rev-parse', emptyChatRef])).toBe(empty.commitId);

      const two = await device({ leg, label: 'b-empty-chat', remoteUrl: remote.url });
      const second = two.scheduler();
      second.start();
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(second.getSnapshot()).state).toBe('backedUp');
        },
        { timeout: 30_000 },
      );
      const mine = await record({
        device: two,
        files: { 'bracket.scad': 'cube([9, 9, 9]);\n' },
        summary: 'Device B',
        parent: head,
      });
      second.send({
        type: 'revisionMinted',
        checkoutId: exampleCheckoutId('live'),
        trigger: 'save',
        revisionId: revisionId(mine),
        branch: 'main',
      });
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(second.getSnapshot())).toMatchObject({ state: 'backedUp', error: undefined });
          expect(selectSyncFacet(second.getSnapshot()).pendingCount).toBe(0);
        },
        { timeout: 30_000 },
      );
      expect(await remote.git(['rev-parse', mainRef])).toBe(mine);
      expect(await remote.git(['rev-parse', emptyChatRef])).toBe(empty.commitId);
      second.stop();
    } finally {
      await remote.close();
    }
  }, 180_000);
});

/*
 * The pull's own deadline, on the leg that speaks HTTP itself (P36).
 *
 * One row, not a leg pair: the native leg spawns `git`, whose transport has its
 * own timeouts, and the machine leaves `opening` on the deadline either way —
 * what is asserted here is the half that was missing, the *request* ending.
 */
describe.runIf(gitToolchainOnPath)('the open pull’s deadline over isomorphic-git', () => {
  it('row 5 (red pin g): a remote that never answers has its request aborted, and the queue takes over', async () => {
    const remoteRoot = await temporaryRoot('remote-hold');
    const remote = await startGitHttpBackend({ root: remoteRoot, hold: true });
    try {
      const one = await device({
        leg: legs[0]!,
        label: 'a-hold',
        remoteUrl: remote.url,
        files: { 'bracket.scad': 'cube([5, 5, 5]);\n' },
      });
      await record({ device: one, files: { 'bracket.scad': 'cube([5, 5, 5]);\n' }, summary: 'Held' });

      /* The signal the scheduler hands the port, at the value F16 gives it. */
      await expect(one.port.fetch({ remote: 'tau', signal: AbortSignal.timeout(150) })).rejects.toThrow(
        /abort|signal|time/iu,
      );

      /* And the machine's own exit: the pull is abandoned, what is owed is
       * recorded, and the project gets on with itself. */
      const scheduler = createActor(syncMachine.provide({ actors: one.actors.sync }), {
        input: {
          projectId,
          debounceMilliseconds: 5,
          retryMilliseconds: 30_000,
          pullRenderMilliseconds: 20,
          pullDeadlineMilliseconds: 150,
        },
      });
      scheduler.start();
      await vi.waitFor(
        () => {
          expect(selectSyncFacet(scheduler.getSnapshot()).state).toBe('queued');
        },
        { timeout: 30_000 },
      );
      expect(selectSyncFacet(scheduler.getSnapshot()).error).toContain('Backup is taking too long');
      scheduler.stop();
    } finally {
      await remote.close();
    }
  }, 180_000);
});
