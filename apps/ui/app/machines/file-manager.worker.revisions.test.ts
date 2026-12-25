/**
 * The browser's revision root, composed exactly as the worker composes it
 * (blueprint S48, jsdom set 1–4 as far as the worker root reaches).
 *
 * These cases drive the real `projectRevisionsMachine` tree over a real
 * `isomorphic-git` port on a real `WorkspaceFileService` mount — the only
 * fake is the `MessagePort` pair, which jsdom supplies. What they hold:
 * one root per opened project, stopped when its last port closes with no
 * child left running; the `RevisionStatus` projection reaching the page once
 * per settled change; restore driven through the port's commands; and the
 * change seam raising one `changed` per content-change event whatever its
 * path count (F9).
 */

import { exampleId } from '@taucad/ids/testing';
import { hostDeviceIdSchema } from '@taucad/project-core/host-device-id';
import { placementRequestIdSchema } from '@taucad/project-core/placement-request-id';
import { testChatId, testRunId, testTurnId } from '#services/agent-ids.fixture.js';
import { testProjectId } from '#services/revision-ids.fixture.js';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  githubRepositoryIdSchema,
  createIsomorphicGitRevisionPort,
  lfsObjectPath,
  lfsPointerFor,
  revisionBranchName,
  RevisionPortError,
} from '@taucad/revisions';
import type { PublishDraft, Remote, RevisionPort, RevisionStatusProjection } from '@taucad/revisions';
import { ImmutableRevisionTree, revisionId } from '@taucad/revisions/algorithms';
import { autoVersionName } from '@taucad/revisions/publish-machine';
import type { RevisionTreeInput } from '@taucad/revisions/algorithms';
import { ChangeEventBus, MountTable, ProviderRegistry, ResourceQueue, WorkspaceFileService } from '@taucad/filesystem';
import type { RootedFileSystem } from '@taucad/filesystem';
import { MemoryProvider } from '@taucad/filesystem/backend';
import { projectManifestSchemaUrl, serializeProjectManifest } from '@taucad/types';
import {
  createCheckoutRoutes,
  createPendingObjectSource,
  createRemoteAttention,
  createWorkerRevisionRegistry,
  treeWriteLanded,
  versionedChangePaths,
} from '#machines/file-manager.worker.revisions.js';
import type {
  TreeWriteWatch,
  WorkerProjectRevisions,
  WorkerRevisionRegistryOptions,
} from '#machines/file-manager.worker.revisions.js';
import type {
  WorkerRevisionRequest,
  WorkerRevisionResponse,
} from '@taucad/revisions-ui/types/revision-worker-protocol';
import type { RevisionStatusFrame } from '@taucad/revisions-ui/lib/revision-status-frame';
import type { TurnPlacementAdapter } from '@taucad/revisions/turn-placement';
import type * as RevisionEffects from '@taucad/revisions/revision-effects';
import { createFileSystemBridgeProxy } from '@taucad/fs-bridge';
import type { FileSystemBridgeConnection } from '@taucad/fs-bridge';
import { createPortRevisionsClient } from '@taucad/agent-host-ui/workers/agent-host-revisions';
import { mayCreateChat } from '#runtime/project-runtime.helpers.js';
import type { ReportingConsent } from '@taucad/telemetry/client';
import { workingCopyIdSchema, migratedWorkingCopyId } from '@taucad/project-core/project-id';
import { IndexedDbStorageProvider } from '#db/indexeddb-storage.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { revisionIdSchema } from '@taucad/project-core/revision-id';
import { checkoutIdSchema } from '@taucad/project-core/checkout-id';

/* The options each root hands the shared revisions actor, so a test can raise what a fetch reports. */
const actorOptions = vi.hoisted(
  () => [] as Array<{ projectId: string; onChatsProjected?: (chatIds: readonly string[]) => void }>,
);
vi.mock('@taucad/revisions/revision-effects', async (importOriginal) => {
  const original = await importOriginal<typeof RevisionEffects>();
  return {
    ...original,
    createProjectRevisionsActor: ((options: (typeof actorOptions)[number]) => {
      actorOptions.push(options);
      return (original.createProjectRevisionsActor as (given: unknown) => unknown)(options);
    }) as typeof original.createProjectRevisionsActor,
  };
});

type Harness = {
  readonly service: WorkspaceFileService;
  readonly registry: ReturnType<typeof createWorkerRevisionRegistry>;
  /** A content change under the project's live route. */
  readonly announce: (projectId: string, paths: readonly string[]) => void;
  /** A content change under any checkout route, live or linked. */
  readonly announceAt: (root: string, paths: readonly string[]) => void;
  readonly open: (projectId: ProjectId) => Promise<Client>;
  readonly root: (projectId: string) => Promise<WorkerProjectRevisions>;
  readonly dispose: () => void;
};

type Client = {
  readonly port: MessagePort;
  readonly frames: WorkerRevisionResponse[];
  readonly send: (request: WorkerRevisionRequest) => void;
  readonly settle: () => Promise<void>;
};

const live: Harness[] = [];

afterEach(() => {
  for (const entry of live.splice(0)) {
    entry.dispose();
  }
});

/** Let every queued microtask and port message drain. */
const settle = async (turns = 12): Promise<void> => {
  for (let index = 0; index < turns; index += 1) {
    // oxlint-disable-next-line no-await-in-loop -- draining is sequential by definition.
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, 0);
    });
  }
};

/** A turn key for a first attempt: the agent host's own shape. */
const turnKey = (index: number) => ({
  chatId: testChatId(`chat-${index}`),
  turnId: testTurnId(`turn-${index}`),
  runId: testRunId(`run-${index}`),
  attempt: 1,
});

/** Place one attempt through the root's placement session, the way the agent host does (TS-S5). */
const place = async (
  session: TurnPlacementAdapter<FileSystemBridgeConnection>,
  key: ReturnType<typeof turnKey>,
): Promise<{ checkoutId: string; root: string }> => {
  const answer = await session.admit({ requestId: exampleId(placementRequestIdSchema, `admit:${key.runId}:1`), key });
  if (answer.status === 'refused') {
    throw new Error(answer.message);
  }
  return answer.placement;
};

/** Settle a placed attempt with a cut, then acknowledge it once the host would have its row (RM-R10). */
const finish = async (
  session: TurnPlacementAdapter<FileSystemBridgeConnection>,
  key: ReturnType<typeof turnKey>,
): Promise<void> => {
  await expect(
    session.complete({ requestId: exampleId(placementRequestIdSchema, `complete:${key.runId}:1`), key, cut: true }),
  ).resolves.toMatchObject({
    status: 'applied',
  });
  await expect(
    session.acknowledge({ requestId: exampleId(placementRequestIdSchema, `acknowledge:${key.runId}:1`), key }),
  ).resolves.toMatchObject({
    status: 'applied',
  });
};

/* A project Tau Cloud can name: a cloud call names a project id, never a bare route key (route-key cloud identity). */
const cloudAlpha = testProjectId('proj_AlphaCloudProject0000');

/* The projects most suites open; a root opens only for a project id (ID3). */
const alphaKey = testProjectId('alpha');
/* A migrated copy's route key is its project id. */
const alphaRoute = migratedWorkingCopyId(alphaKey);
const betaKey = testProjectId('beta');

const harness = (
  projectIds: readonly string[],
  wrapPort = (port: RevisionPort): RevisionPort => port,
  extra: Pick<
    WorkerRevisionRegistryOptions,
    | 'servePlacement'
    | 'clock'
    | 'observeStatus'
    | 'firstViewShown'
    | 'modelRendered'
    | 'safeMode'
    | 'createCandidatePort'
  > & {
    onCreatePort?: (telemetryConsent: () => ReportingConsent | undefined) => void;
    observeFileEvents?: boolean;
    wrapFileSystem?: (filesystem: RootedFileSystem) => RootedFileSystem;
  } = {},
): Harness => {
  const providers = projectIds.map(() => new MemoryProvider());
  const mountTable = new MountTable();
  const eventBus = new ChangeEventBus();
  const resourceQueue = new ResourceQueue();
  for (const [index, projectId] of projectIds.entries()) {
    mountTable.mount(`/projects/${projectId}`, providers[index]!, {
      class: 'authored',
      backend: 'memory',
      storageRootKey: `memory:w3d-${projectId}`,
    });
  }
  const service = new WorkspaceFileService({
    providerRegistry: new ProviderRegistry(),
    resourceQueue,
    eventBus,
    mountTable,
  });
  const checkoutRoutes = createCheckoutRoutes({ mountTable, fileService: service });
  const observers = new Map<string, (paths: readonly string[]) => void>();
  const registry = createWorkerRevisionRegistry({
    ...(extra.servePlacement === undefined ? {} : { servePlacement: extra.servePlacement }),
    ...(extra.clock === undefined ? {} : { clock: extra.clock }),
    ...(extra.observeStatus === undefined ? {} : { observeStatus: extra.observeStatus }),
    ...(extra.firstViewShown === undefined ? {} : { firstViewShown: extra.firstViewShown }),
    ...(extra.modelRendered === undefined ? {} : { modelRendered: extra.modelRendered }),
    ...(extra.safeMode === undefined ? {} : { safeMode: extra.safeMode }),
    ...(extra.createCandidatePort === undefined ? {} : { createCandidatePort: extra.createCandidatePort }),
    createPort: (copy, _credential, telemetryConsent) => {
      extra.onCreatePort?.(telemetryConsent);
      return wrapPort(
        createIsomorphicGitRevisionPort({
          filesystem: service.createRootedFileSystem(`/projects/${copy.key}`, undefined, { placeholders: 'raw' }),
          /* Exactly what `file-manager.worker.ts` gives the real port, so a branch
           * created here is created the way the browser creates one (P24). */
          checkouts: checkoutRoutes(copy),
        }),
      );
    },
    filesystem: (root) => {
      const filesystem = service.createRootedFileSystem(root, undefined, { placeholders: 'raw' });
      return extra.wrapFileSystem?.(filesystem) ?? filesystem;
    },
    observe: (root, onChanged) => {
      if (extra.observeFileEvents) {
        return eventBus.subscribe((event) => {
          const paths = versionedChangePaths(event, root);
          if (paths.length > 0) {
            onChanged(paths);
          }
        });
      }
      observers.set(root, onChanged);
      return () => observers.delete(root);
    },
  });
  const entry: Harness = {
    service,
    registry,
    root: async (projectId) => {
      const open = registry.roots().get(projectId);
      if (open === undefined) {
        throw new Error(`No root is open for ${projectId}`);
      }
      return open;
    },
    announce: (projectId, paths) => observers.get(`/projects/${projectId}`)?.(paths),
    announceAt: (root, paths) => observers.get(root)?.(paths),
    open: async (projectId) => {
      const channel = new MessageChannel();
      registry.connect(channel.port1, projectId);
      const frames: WorkerRevisionResponse[] = [];
      channel.port2.addEventListener('message', ({ data }: MessageEvent<WorkerRevisionResponse>) => {
        frames.push(data);
      });
      channel.port2.start();
      /* The page names who its revisions are by before anything else (B1): a capture with no person is refused. */
      channel.port2.postMessage({ command: 'setActor', actor: { kind: 'user', id: 'usr_page', name: 'Page Person' } });
      const client: Client = {
        port: channel.port2,
        frames,
        send: (request) => {
          channel.port2.postMessage(request);
        },
        settle: async () => settle(),
      };
      await settle();
      return client;
    },
    dispose: () => {
      service.dispose();
      eventBus.dispose();
      for (const provider of providers) {
        provider.dispose();
      }
    },
  };
  live.push(entry);
  return entry;
};

/*
 * Wait for a turn's own settlement, never a fixed count of event-loop turns.
 *
 * The turn's mint hashes through the real store, so how many turns it takes
 * is a property of the machine's load: under the full suite, `settle(20)` read
 * the head before the turn's revision existed (W2c a1b).
 */
const turnFinalized = async (client: Client, turnId: string): Promise<void> =>
  vi.waitFor(
    () => {
      expect(
        client.frames.some(
          (frame) => frame.type === 'event' && frame.event.type === 'turn.finalized' && frame.event.turnId === turnId,
        ),
      ).toBe(true);
    },
    { timeout: 10_000 },
  );

/**
 * The id a linked checkout of `branch` has in this harness's SHA-1 repository: both git ports derive it from the
 * branch (`@taucad/revisions` `checkout-id.ts`, XD4), so a chat synced from another device can name it first.
 */
const checkoutIdOfBranch = (branch: string): string =>
  createHash('sha1').update(`tau-checkout\0${branch}`).digest('hex').slice(0, 16);

/** Make a branch through the port and wait for the checkout the registry made for it. */
const branchOff = async (
  client: Client,
  root: WorkerProjectRevisions,
  name: string,
): Promise<Readonly<{ checkoutId: string; checkoutRoot: string }>> => {
  client.send({ command: 'createBranch', name, id: 900 });
  for (
    let attempt = 0;
    attempt < 40 && !client.frames.some((frame) => 'id' in frame && frame.id === 900);
    attempt += 1
  ) {
    // oxlint-disable-next-line no-await-in-loop -- polling the port's own answer.
    await client.settle();
  }
  const row = root.status().branches.find((branch) => branch.name === name);
  if (row?.checkoutId === undefined || row.checkoutRoot === undefined) {
    throw new Error(`${name} has no checkout`);
  }
  return { checkoutId: row.checkoutId, checkoutRoot: row.checkoutRoot };
};

describe('the file-manager worker revision root (north star S48 jsdom 1–4)', () => {
  it('should refuse release when the pending queue cannot be written and keep the root active', async () => {
    let refuseQueue = true;
    const fixture = harness(
      [alphaKey],
      (port) => ({
        ...port,
        listRemotes: async () => [{ name: 'tau', url: 'https://remote.test/project.git', kind: 'tau' }],
        listRemoteRefs: async () => [],
        push: async () => {
          throw new Error('Remote is unavailable.');
        },
      }),
      {
        /* The queue is a `.git` record: it is written through the private store, off the pipeline (I6). */
        wrapFileSystem: (filesystem) => ({
          ...filesystem,
          ...(filesystem.privateStore === undefined
            ? {}
            : {
                privateStore: {
                  ...filesystem.privateStore,
                  writeFile: async (path, data) => {
                    if (refuseQueue && path.startsWith('.git/sync-pending')) {
                      throw new Error('Pending queue storage is full.');
                    }
                    await filesystem.privateStore!.writeFile(path, data);
                  },
                },
              }),
        }),
      },
    );
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.ts', 'first');
    await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    try {
      await expect(root.release()).rejects.toThrow('Pending queue storage is full.');
      expect(root.inspect().status).toBe('active');
      const before = root.status().headRevisionId;
      await project.writeFile('main.ts', 'after refused close');
      fixture.announce(alphaKey, ['main.ts']);
      root.send({ command: 'saveRevision' });
      await vi.waitFor(() => {
        expect(root.status().headRevisionId).not.toBe(before);
      });
    } finally {
      refuseQueue = false;
      root.send({ command: 'syncNow' });
      await vi.waitFor(() => {
        expect(root.status().sync.state).toBe('queued');
      });
      await root.release();
      expect(root.inspect().status).toBe('stopped');
    }
  });

  it('does not notify revision readers for a Workbench record write', async () => {
    const fixture = harness([alphaKey], (port) => port, { observeFileEvents: true });
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.ts', 'first');
    await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const checkoutId = root.status().checkoutId!;
    const changes: string[][] = [];
    root.subscribeEvents((event) => {
      if (event.type === 'checkout.changed') {
        changes.push([...event.paths]);
      }
    });
    const generation = (): number => root.inspect().writeGenerations[checkoutId] ?? 0;
    const before = generation();

    await project.mkdir('.tau/workbench', { recursive: true });
    await project.writeFile('.tau/workbench/entries.json', '{}');
    await settle();
    expect(changes).toEqual([]);
    expect(generation()).toBe(before);

    await project.writeFile('main.ts', 'second');
    await settle();
    expect(changes).toEqual([['main.ts']]);
    expect(generation()).toBe(before + 1);
  });

  it('should tell the host each status a root publishes, from its first, under its own project', async () => {
    const observed: Array<Readonly<{ projectId: string; status: RevisionStatusProjection }>> = [];
    const fixture = harness([alphaKey], (port) => port, {
      observeStatus: (projectId, status) => {
        observed.push({ projectId, status });
      },
    });
    const client = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    await client.settle();

    expect(observed.length).toBeGreaterThan(0);
    expect(observed.every(({ projectId }) => projectId === alphaKey)).toBe(true);
    const published = client.frames.flatMap((frame) => (frame.type === 'status' ? [frame.status] : []));
    /* The projection as it stood when the root attached, then every status the page was sent. */
    expect(published.length).toBeGreaterThan(0);
    for (const status of published) {
      expect(observed.map((entry) => entry.status)).toContainEqual(status);
    }
    expect(observed.at(-1)?.status).toEqual(root.status());
  });

  it('should tell the host the open marks the page measured, under its own project (STO-25 E0)', async () => {
    const shown: Array<readonly [string, string, number]> = [];
    const fixture = harness([alphaKey], (port) => port, {
      firstViewShown: (projectId, durationMilliseconds) => {
        shown.push(['first_view', projectId, durationMilliseconds]);
      },
      modelRendered: (projectId, durationMilliseconds) => {
        shown.push(['model_rendered', projectId, durationMilliseconds]);
      },
    });
    const client = await fixture.open(alphaKey);
    await client.settle();
    expect(shown).toEqual([]);
    client.send({ command: 'firstViewShown', durationMilliseconds: 2400 });
    client.send({ command: 'modelRendered', durationMilliseconds: Number.NaN });
    client.send({ command: 'modelRendered', durationMilliseconds: 6100 });
    await client.settle();
    expect(shown).toEqual([
      ['first_view', alphaKey, 2400],
      ['model_rendered', alphaKey, 6100],
    ]);
  });

  it('should start one root per opened project and stop its actor when the last port closes', async () => {
    const fixture = harness([alphaKey, betaKey]);
    const alpha = await fixture.open(alphaKey);
    const beta = await fixture.open(betaKey);
    const alphaRoot = await fixture.root(alphaKey);
    const betaRoot = await fixture.root(betaKey);

    expect([...fixture.registry.openProjectIds()].sort()).toEqual([alphaKey, betaKey]);
    expect(alphaRoot.inspect().status).toBe('active');

    /* A second page on the same project holds the root open: the last port is
     * what stops it, not the first. */
    const second = await fixture.open(alphaKey);
    alpha.send({ command: 'close' });
    await settle();

    expect(alphaRoot.inspect().status).toBe('active');

    second.send({ command: 'close' });
    /* The release records a close cut through the real store first, so it is
     * waited on, not counted in event-loop turns (W2c a1b). */
    await vi.waitFor(
      () => {
        expect(alphaRoot.inspect()).toMatchObject({ status: 'stopped', children: [] });
      },
      { timeout: 10_000 },
    );

    /* The actor itself, not the registry's bookkeeping: a released root has
     * stopped and has no child left running. */
    expect(alphaRoot.inspect()).toMatchObject({ status: 'stopped', children: [] });
    expect(betaRoot.inspect().status).toBe('active');
    // Closing waits for the operation log's last append, so the registry lets go after the root stops.
    await vi.waitFor(
      () => {
        expect(fixture.registry.openProjectIds()).toEqual([betaKey]);
      },
      { timeout: 10_000 },
    );

    beta.send({ command: 'close' });
    await vi.waitFor(
      () => {
        expect(betaRoot.inspect()).toMatchObject({ status: 'stopped', children: [] });
      },
      { timeout: 10_000 },
    );
    await vi.waitFor(
      () => {
        expect(fixture.registry.openProjectIds()).toEqual([]);
      },
      { timeout: 10_000 },
    );
  }, 20_000);

  it('should give a port that connects while its project is closing a fresh root, not the one being released', async () => {
    /* The close's first read is held, so the second port lands mid-release every time. */
    let hold: Promise<void> | undefined;
    let held = 0;
    const fixture = harness([alphaKey], (port) => ({
      ...port,
      listCheckouts: async () => {
        if (hold !== undefined) {
          held += 1;
          await hold;
        }
        return port.listCheckouts!();
      },
    }));
    const first = await fixture.open(alphaKey);
    const released = await fixture.root(alphaKey);
    const gate = Promise.withResolvers<void>();
    hold = gate.promise;
    first.send({ command: 'close', id: 1 });
    await vi.waitFor(() => {
      expect(held).toBeGreaterThan(0);
    });

    const second = await fixture.open(alphaKey);
    hold = undefined;
    gate.resolve();
    await vi.waitFor(() => {
      expect(first.frames).toContainEqual({ type: 'result', id: 1, result: { kind: 'closed' } });
    });
    expect(released.inspect().status).toBe('stopped');

    /* Joining the released root left the page on a stopped tree the registry no longer holds. */
    await vi.waitFor(() => {
      expect(second.frames.some((frame) => frame.type === 'status')).toBe(true);
    });
    const reopened = await fixture.root(alphaKey);
    expect(reopened).not.toBe(released);
    expect(reopened.inspect().status).toBe('active');
  }, 20_000);

  it('should serve the projection to a port the moment it connects', async () => {
    const fixture = harness([alphaKey]);
    const alpha = await fixture.open(alphaKey);

    const statuses = alpha.frames.filter((frame) => frame.type === 'status');
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses[0]).toMatchObject({ type: 'status', status: { projectId: alphaKey, follow: 'chat' } });
  });

  it('should publish a projection frame only when the projection itself moves', async () => {
    const fixture = harness([alphaKey]);
    const alpha = await fixture.open(alphaKey);
    const before = alpha.frames.filter((frame) => frame.type === 'status').length;

    /* Two announcements of the same content change: the tree transitions, but
     * the projection's own fields do not, so the page is told once at most. */
    fixture.announce(alphaKey, ['main.scad']);
    await settle();
    const afterFirst = alpha.frames.filter((frame) => frame.type === 'status').length;
    fixture.announce(alphaKey, ['main.scad']);
    await settle();
    const afterSecond = alpha.frames.filter((frame) => frame.type === 'status').length;

    /* Exactly one, not "at most one": the first announcement flips `dirty`, so
     * a projection that never moved at all would be the same bug in reverse. */
    expect(afterFirst - before).toBe(1);
    expect(afterSecond).toBe(afterFirst);
  });

  /*
   * Round 27: the page asks for pulls while another device's run awaits them, and hears what the placement's own pull
   * answers, so it reads the run by the rule the agent host's fence reads it by. A project with no remote cannot pull
   * its chats; before any session no refusal is evidenced.
   */
  it('should answer the page’s pull with whether the placement session can pull the chat', async () => {
    const fixture = harness([alphaKey]);
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);

    await expect(root.pullRemote(testChatId('chat-1'))).resolves.toBe(true);

    const session = await root.placementSession();
    const pull = vi.spyOn(session, 'pull');
    /* Round 28: only a remotes read that settled on none says so; one still running is no evidence. */
    await vi.waitFor(async () => {
      await expect(root.pullRemote(testChatId('chat-1'))).resolves.toBe(false);
    });
    /* Each pull is its own placement request, named by a minted placement request id. */
    expect(pull.mock.lastCall?.[0]).toMatchObject({ chatId: testChatId('chat-1') });
    expect(pull.mock.lastCall?.[0].requestId).toMatch(/^plr_[\dA-Za-z]{21}$/u);
    alpha.send({ command: 'pullRemote', chatId: testChatId('chat-1'), id: 7 });
    await vi.waitFor(() => {
      expect(alpha.frames).toContainEqual({ type: 'result', id: 7, result: { kind: 'pulled', pulls: false } });
    });
  });

  /*
   * Round 28: the page tells the worker which device it is only after the worker starts. A pull asked before that is
   * no evidence that this device cannot pull, so the page keeps waiting on the other device's run rather than running
   * past it.
   */
  it('should not answer a pull pulls: false before the page has said which device it is', async () => {
    const remote = { name: 'origin', url: 'https://git.example.test/alpha.git', kind: 'git', fetchOnly: true } as const;
    const fixture = harness([alphaKey], (port) => ({
      ...port,
      listRemotes: async () => [remote],
      fetch: async () => {
        throw new Error('offline');
      },
    }));
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    await vi.waitFor(() => {
      expect(root.status().remote).toMatchObject({ kind: 'git' });
    });

    await root.placementSession();
    alpha.send({ command: 'pullRemote', chatId: testChatId('chat-1'), id: 7 });
    await vi.waitFor(() => {
      expect(alpha.frames).toContainEqual({ type: 'result', id: 7, result: { kind: 'pulled', pulls: true } });
    });
  });

  it('should place two chats on one checkout with no branch created (AC9)', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();

    const first = await place(session, turnKey(1));
    const second = await place(session, turnKey(2));

    expect(first.checkoutId).toBe(second.checkoutId);
    expect(first.root).toBe(`/projects/${alphaKey}`);

    const branches = await project.readdir('.git/refs/heads');
    expect(branches).toEqual(['main']);

    const leases = await project.readdir('.tau/runs');
    expect([...leases].sort()).toEqual([`${testRunId('run-1')}.json`, `${testRunId('run-2')}.json`]);
  });

  it('should answer a session change once the root has taken it, and pull the remote again (audit R6)', async () => {
    const listRemoteReferences = vi.fn(async () => []);
    const fixture = harness([alphaKey], (port) => ({
      ...port,
      listRemotes: async () => [{ name: 'tau', url: 'https://remote.test/project.git', kind: 'tau' }],
      listRemoteRefs: listRemoteReferences,
    }));
    const alpha = await fixture.open(alphaKey);
    await vi.waitFor(() => {
      expect(listRemoteReferences).toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      expect(alpha.frames.findLast((frame) => frame.type === 'status')?.status.sync.state).not.toBe('opening');
    });
    const reads = listRemoteReferences.mock.calls.length;

    alpha.send({ command: 'sessionChanged', id: 5 });

    await vi.waitFor(() => {
      expect(alpha.frames).toContainEqual({ type: 'result', id: 5, result: { kind: 'sessionChanged' } });
    });
    await vi.waitFor(() => {
      expect(listRemoteReferences.mock.calls.length).toBeGreaterThan(reads);
    });
  });

  it('should push a version rename by itself, with no revision after it (B6, R9)', async () => {
    const offers: string[][] = [];
    const fixture = harness([alphaKey], (port) => ({
      ...port,
      listRemotes: async () => [{ name: 'tau', url: 'https://remote.test/project.git', kind: 'tau' }],
      listRemoteRefs: async () => [],
      fetch: async () => ({ refs: [] }),
      push: async (input) => {
        offers.push(input.refs.map((ref) => ref.name));
        const held = [...(await port.listRefs('refs/heads')), ...(await port.listRefs('refs/tags'))];
        return {
          refs: input.refs.map((ref) => ({
            name: ref.name,
            status: 'updated',
            head: held.find((entry) => entry.name === ref.name)?.head,
          })),
        };
      },
    }));
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.ts', 'first');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    root.send({ command: 'saveRevision' });
    await vi.waitFor(() => {
      expect(alpha.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId).toBeDefined();
    });
    const head = alpha.frames.findLast((frame) => frame.type === 'status')!.status.headRevisionId!;
    const made = await root.tag(head, { name: 'Ready for print' });
    await vi.waitFor(
      () => {
        expect(offers.some((names) => names.includes('refs/tags/v2'))).toBe(true);
      },
      { timeout: 15_000 },
    );

    /* The rename writes the same ref, and on its own is enough to offer it again. */
    const offered = offers.length;
    await root.tag(head, { name: 'Lid fit', number: made.number });
    await vi.waitFor(
      () => {
        expect(offers.slice(offered).some((names) => names.includes('refs/tags/v2'))).toBe(true);
      },
      { timeout: 15_000 },
    );
    await root.release();
  });

  /* W9 R5 (Principal ruling): safe mode, known when the worker is created, refuses every Tau Cloud leg before any
   * request, states it, and never retries; a plain Git remote still syncs. */
  it.each([
    ['tau', 'refused, stated and never retried', false],
    ['origin', 'synced as usual', true],
  ] as const)('should leave a %s remote %s in safe mode', async (remoteName, _outcome, reaches) => {
    const reached: string[] = [];
    const fixture = harness(
      [alphaKey],
      (port) => ({
        ...port,
        listRemotes: async () => [
          { name: remoteName, url: 'https://remote.test/project.git', kind: remoteName === 'tau' ? 'tau' : 'git' },
        ],
        listRemoteRefs: async () => {
          reached.push('listRemoteRefs');
          return [];
        },
        fetch: async () => {
          reached.push('fetch');
          return { refs: [] };
        },
        push: async (input) => {
          reached.push('push');
          const held = await port.listRefs('refs/heads');
          return {
            refs: input.refs.map((ref) => ({
              name: ref.name,
              status: 'updated',
              head: held.find((entry) => entry.name === ref.name)?.head,
            })),
          };
        },
      }),
      { safeMode: true },
    );
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.ts', 'first');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    root.send({ command: 'saveRevision' });
    const sync = () => alpha.frames.findLast((frame) => frame.type === 'status')?.status.sync;
    if (reaches) {
      await vi.waitFor(
        () => {
          expect(reached).toContain('push');
        },
        { timeout: 15_000 },
      );
      expect(sync()?.reason).not.toBe('safeMode');
    } else {
      await vi.waitFor(
        () => {
          expect(sync()?.reason).toBe('safeMode');
        },
        { timeout: 15_000 },
      );
      expect(sync()?.error).toBe('The cloud is off in safe mode.');
      await settle(40);
      expect(reached).toEqual([]);
    }
    await root.release();
  });

  it('should give a branch its own checkout, route and files (AC22)', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    /* A recorded revision first: a branch of an unborn line has no tree to
     * materialize, which is the port's own refusal, not this seam's. */
    const root = await fixture.root(alphaKey);
    alpha.send({ command: 'saveRevision', id: 1 });
    await vi.waitFor(
      () => {
        expect(alpha.frames.filter((frame) => frame.type === 'error' && frame.id === 1)).toEqual([]);
        expect(alpha.frames).toContainEqual({ type: 'result', id: 1, result: { kind: 'saved', outcome: 'recorded' } });
        expect(root.status().headRevisionId).toBeDefined();
      },
      { timeout: 10_000 },
    );

    alpha.send({ command: 'createBranch', name: 'bracket-fillet', id: 2 });
    await vi.waitFor(
      () => {
        expect(alpha.frames.filter((frame) => frame.type === 'error' && frame.id === 2)).toEqual([]);
        const answer = alpha.frames.find((frame) => frame.type === 'result' && frame.id === 2);
        if (answer?.type !== 'result' || answer.result.kind !== 'branch') {
          expect.fail('The branch request has not returned its checkout.');
        }
        expect(answer.result.branch).toBe('bracket-fillet');
        expect(typeof answer.result.checkoutId).toBe('string');
        expect(typeof answer.result.checkoutRoot).toBe('string');
      },
      { timeout: 10_000 },
    );

    const status = root.status();
    const created = status.branches.find((row) => row.name === revisionBranchName('bracket-fillet'));
    expect(created).toBeDefined();
    /* Under the working copy's key (OQ6), over the tree its registry records under the project's area. */
    expect(created?.checkoutRoot).toBe(`/checkouts/${alphaKey}/${created?.checkoutId ?? ''}`);
    expect(created?.checkoutTree).toMatch(
      new RegExp(`^\\.tau/checkouts/${alphaKey}/${created?.checkoutId ?? ''}-[\\da-f]+$`, 'u'),
    );

    /* The route is real on both sides of it: the checkout reads its own copy of
     * the tree, and the bytes are beside the project in the space discovery
     * never scans (D4). */
    const checkout = fixture.service.createRootedFileSystem(created?.checkoutRoot ?? '');
    expect(await checkout.readFile('main.scad', 'utf8')).toBe('cube(10);');
    expect(await project.exists(`${created?.checkoutTree ?? ''}/main.scad`)).toBe(true);
  });

  /* The composer's *New branch* is the only always-reachable way out of a fresh
   * project (W7 review R1), and a fresh project has no revision: the branch has
   * to start from the files as they stand, not be refused for lacking a base. */
  it('should give a branch its own checkout on a project that has no revision yet', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);

    alpha.send({ command: 'createBranch', name: 'isolated-run' });
    const root = await fixture.root(alphaKey);
    for (let attempt = 0; attempt < 40 && root.status().branches.length < 2; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polling the registry's own answer.
      await alpha.settle();
    }

    expect(alpha.frames.filter((frame) => frame.type === 'error')).toEqual([]);
    const created = root.status().branches.find((row) => row.name === revisionBranchName('isolated-run'));
    expect(created?.checkoutId).toBeDefined();
    const checkout = fixture.service.createRootedFileSystem(created?.checkoutRoot ?? '');
    expect(await checkout.readFile('main.scad', 'utf8')).toBe('cube(10);');
  });

  /* The same rule where the project *has* a head: P3 says a branch starts from
   * what the person sees, so the edits on screen are recorded first and the
   * branch carries them — not the head they were made on top of. */
  it('should carry unrecorded edits into a branch made from a checkout that has a head', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    alpha.send({ command: 'saveRevision' });
    await alpha.settle();
    const root = await fixture.root(alphaKey);
    const recorded = root.status().headRevisionId;

    await project.writeFile('main.scad', 'cube(20);');
    fixture.announce(alphaKey, ['main.scad']);
    await alpha.settle();

    alpha.send({ command: 'createBranch', name: 'isolated-run' });
    for (let attempt = 0; attempt < 40 && root.status().branches.length < 2; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polling the registry's own answer.
      await alpha.settle();
    }

    const created = root.status().branches.find((row) => row.name === revisionBranchName('isolated-run'));
    const checkout = fixture.service.createRootedFileSystem(created?.checkoutRoot ?? '');
    expect(await checkout.readFile('main.scad', 'utf8')).toBe('cube(20);');
    /* The live checkout moved too: the edits are in a revision on it now. */
    expect(root.status().headRevisionId).not.toBe(recorded);
  });

  /* B7 (W8 TS-S5): the branch child answers every `create` by its id, so no clock may refuse one that is still
   * working. The branch's ref write is held while the clock runs well past the deleted bound. */
  it('should answer a createBranch that outlasts the old bound, never refusing it on the clock', async () => {
    const gate = { held: undefined as PromiseWithResolvers<void> | undefined };
    const fixture = harness([alphaKey], (port) => ({
      ...port,
      updateRef: async (input) => {
        await gate.held?.promise;
        return port.updateRef(input);
      },
    }));
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      gate.held = Promise.withResolvers<void>();
      let outcome: unknown;
      const creating = (async (): Promise<void> => {
        try {
          outcome = await root.createBranch('isolated-run');
        } catch (error) {
          outcome = error;
        }
      })();
      await vi.advanceTimersByTimeAsync(180_000);
      expect(outcome).toBeUndefined();

      gate.held.resolve();
      gate.held = undefined;
      await creating;
      expect(outcome).toMatchObject({ branch: 'isolated-run', checkoutId: expect.any(String) as unknown });
    } finally {
      gate.held?.resolve();
      vi.useRealTimers();
    }
  });

  it('should answer a createBranch with the checkout it made once the branch exists', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);

    alpha.send({ command: 'createBranch', name: 'isolated-run', id: 91 });
    const root = await fixture.root(alphaKey);
    for (
      let attempt = 0;
      attempt < 40 && !alpha.frames.some((frame) => 'id' in frame && frame.id === 91);
      attempt += 1
    ) {
      // oxlint-disable-next-line no-await-in-loop -- polling the port's own answer.
      await alpha.settle();
    }

    const created = root.status().branches.find((row) => row.name === revisionBranchName('isolated-run'));
    expect(alpha.frames.find((frame) => 'id' in frame && frame.id === 91)).toEqual({
      type: 'result',
      id: 91,
      result: {
        kind: 'branch',
        branch: 'isolated-run',
        checkoutId: created?.checkoutId,
        checkoutRoot: created?.checkoutRoot,
      },
    });
  });

  it('should answer a refused createBranch with its code', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    alpha.send({ command: 'saveRevision', id: 90 });
    for (
      let attempt = 0;
      attempt < 40 && !alpha.frames.some((frame) => 'id' in frame && frame.id === 90);
      attempt += 1
    ) {
      // oxlint-disable-next-line no-await-in-loop -- polling the port's own answer.
      await alpha.settle();
    }
    expect(alpha.frames.find((frame) => 'id' in frame && frame.id === 90)).toEqual({
      type: 'result',
      id: 90,
      result: { kind: 'saved', outcome: 'recorded' },
    });
    expect(root.status().headRevisionId).toBeDefined();

    /* `main` already has a checkout, which the registry refuses before any port
     * call — the refusal a person sees most often. */
    alpha.send({ command: 'createBranch', name: 'main', id: 92 });
    for (
      let attempt = 0;
      attempt < 40 && !alpha.frames.some((frame) => 'id' in frame && frame.id === 92);
      attempt += 1
    ) {
      // oxlint-disable-next-line no-await-in-loop -- polling the port's own answer.
      await alpha.settle();
    }

    /* The commonest refusal there is; without its code the page falls back to
       "Tau could not finish that branch change" (review finding 3). */
    expect(alpha.frames.find((frame) => 'id' in frame && frame.id === 92)).toMatchObject({
      type: 'error',
      id: 92,
      code: 'CHECKOUT_CONFLICT',
      message: 'That branch already has a checkout.',
    });
  });

  /*
   * A second `create` while the first is in flight used to be dropped, and the
   * correlated wait had no bound (review finding 1). A busy verb is now refused
   * at once with `REVISIONS_BUSY`, under its own request id (RM-R11, RM-S5).
   */
  it('should refuse a createBranch that arrives while another runs, at once and by its own id', async () => {
    const fixture = harness([alphaKey]);
    await fixture.service.createRootedFileSystem(`/projects/${alphaKey}`).writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);

    alpha.send({ command: 'createBranch', name: 'main' });
    alpha.send({ command: 'createBranch', name: 'isolated-run', id: 93 });
    await settle(20);

    expect(alpha.frames.find((frame) => 'id' in frame && frame.id === 93)).toMatchObject({
      type: 'error',
      id: 93,
      code: 'REVISIONS_BUSY',
    });
  });

  it('should not attribute another verb’s refusal to a pending createBranch', async () => {
    /* The first verb's cut finds its checkout through `listCheckouts`; held
       there, it is still running when the second arrives, however fast the
       capture behind it is. */
    let hold: Promise<void> | undefined;
    let held = 0;
    const fixture = harness([alphaKey], (port) => ({
      ...port,
      listCheckouts: async () => {
        if (hold !== undefined) {
          held += 1;
          await hold;
        }
        return port.listCheckouts!();
      },
    }));
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    alpha.send({ command: 'saveRevision' });
    await alpha.settle();

    /* `main` is refused as a conflict; `isolated-run` arrives while that one runs.
       The answer id 94 hears is its own, never the branch the person already has. */
    const gate = Promise.withResolvers<void>();
    hold = gate.promise;
    alpha.send({ command: 'createBranch', name: 'main' });
    alpha.send({ command: 'createBranch', name: 'isolated-run', id: 94 });
    await settle(40);

    expect(held).toBeGreaterThan(0);
    expect(alpha.frames.find((frame) => 'id' in frame && frame.id === 94)).toMatchObject({
      type: 'error',
      code: 'REVISIONS_BUSY',
    });
    hold = undefined;
    gate.resolve();
  });

  /*
   * The operator's "open the UI, model waits": a checkout left holding a
   * large-object placeholder (a reload mid-download) is picked up again, its
   * progress rides the projection, and the viewer's *Try again* reaches the fill.
   */
  it.each([
    { word: 'retryLargeObjects', id: undefined },
    /* Audit R6: a session change retries a fill that failed under the last session. */
    { word: 'sessionChanged', id: 74 },
  ] as const)(
    'should publish a checkout’s large-object placeholders and retry their fill on $word',
    async ({ word, id }) => {
      const fixture = harness([alphaKey]);
      const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
      const part = 'solid part\n';
      await project.writeFile('main.scad', 'import("models/part.step");');
      await project.writeFile('models/part.step', part);
      const first = await fixture.open(alphaKey);
      const root = await fixture.root(alphaKey);
      const session = await root.placementSession();
      await place(session, turnKey(1));
      await project.writeFile('main.scad', 'import("models/part.step"); // v2');
      await finish(session, turnKey(1));
      await turnFinalized(first, 'turn-1');
      first.send({ command: 'close' });
      await vi.waitFor(
        () => {
          expect(fixture.registry.openProjectIds()).toEqual([]);
        },
        { timeout: 10_000 },
      );

      /* As a reload mid-download leaves it: the pointer on disk, the object not in the store. */
      const { pointer, bytes } = lfsPointerFor(new TextEncoder().encode(part));
      const objectFile = `.git/${lfsObjectPath(pointer.oid)}`;
      await project.writeFile('models/part.step', bytes);
      await project.unlink(objectFile);

      const second = await fixture.open(alphaKey);
      /* Slice (a): the worker's own wiring, so the authority reads a pending entry through the revisions. */
      fixture.service.setPendingObjectSource(createPendingObjectSource(fixture.registry.roots));
      /* The first capture of the session picks the placeholder up; with no remote, the transfer fails. */
      fixture.announce(alphaKey, ['main.scad']);
      await vi.waitFor(
        () => {
          const status = second.frames.findLast((frame) => frame.type === 'status');
          expect(status?.type === 'status' ? status.status.largeObjects : undefined).toMatchObject({
            phase: 'failed',
            paths: ['models/part.step'],
            totalObjects: 1,
            totalBytes: part.length,
          });
        },
        { timeout: 10_000 },
      );
      /* D10: every authored file is here, the large object is not. */
      expect(second.frames.findLast((frame) => frame.type === 'status')?.status.readiness).toBe('materialized');
      /* D9: the page reads it as pending, never as its pointer, and a materialize that cannot fetch says so. */
      second.send({ command: 'readContent', id: 71, path: 'models/part.step' });
      second.send({ command: 'materialize', id: 72, paths: ['models/part.step'] });
      await vi.waitFor(() => {
        expect(second.frames.filter((frame) => 'id' in frame && (frame.id === 71 || frame.id === 72))).toHaveLength(2);
      });
      expect(second.frames.find((frame) => 'id' in frame && frame.id === 71)).toMatchObject({
        type: 'result',
        result: { kind: 'content', content: { outcome: 'pending', size: part.length, reason: 'not-fetched' } },
      });
      expect(second.frames.find((frame) => 'id' in frame && frame.id === 72)).toMatchObject({
        type: 'error',
        code: 'PENDING',
      });
      /* W4 review 7: a comparison against the checkout reads through a placeholder too, never its pointer text. */
      const head = second.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId;
      await project.writeFile('models/copy.step', bytes);
      second.send({
        command: 'compare',
        id: 73,
        revisionId: revisionIdSchema.parse(head!),
        path: 'models/copy.step',
        against: 'checkout',
      });
      await vi.waitFor(() => {
        expect(second.frames.find((frame) => 'id' in frame && frame.id === 73)).toMatchObject({
          type: 'error',
          code: 'PENDING',
        });
      });
      /* Slice (a): the disk keeps the pointer, and the authority's read never answers it: with no way to fetch the object it refuses. */
      const raw = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`, undefined, { placeholders: 'raw' });
      expect(await raw.readFile('models/part.step')).toStrictEqual(bytes);
      await expect(project.readFile('models/part.step')).rejects.toMatchObject({ code: 'PENDING' });
      await project.unlink('models/copy.step');
      /* A placeholder is the object it stands for: a diff against the checkout neither fetches it nor lists it changed. */
      const reopened = await fixture.root(alphaKey);
      const pendingDiff = await reopened.diff(head!, undefined, { against: 'checkout' });
      expect(pendingDiff.map(({ path }) => path)).not.toContain('models/part.step');

      await project.writeFile(objectFile, part);
      /* Its object on the device and the pointer still on disk: the same file, still unchanged. */
      const landedDiff = await reopened.diff(head!, undefined, { against: 'checkout' });
      expect(landedDiff.map(({ path }) => path)).not.toContain('models/part.step');
      /* Once the object is on the device the authority reads through to it, before any fill has written the file. */
      expect(await project.readFile('models/part.step', 'utf8')).toBe(part);
      expect(await raw.readFile('models/part.step')).toStrictEqual(bytes);
      const framesBeforeFill = second.frames.length;
      second.send(id === undefined ? { command: word } : { command: word, id });
      await vi.waitFor(
        () => {
          const status = second.frames.findLast((frame) => frame.type === 'status');
          expect(status?.type === 'status' && status.status.largeObjects === undefined).toBe(true);
        },
        { timeout: 10_000 },
      );
      expect(await project.readFile('models/part.step', 'utf8')).toBe(part);
      expect(second.frames.findLast((frame) => frame.type === 'status')?.status.readiness).toBe('filled');
      /* The fill's flush wrote the file without holding the page's file tree. */
      expect(
        second.frames
          .slice(framesBeforeFill)
          .flatMap((frame) => (frame.type === 'status' ? [frame.status.applyingRoots] : []))
          .filter((roots) => roots !== undefined),
      ).toEqual([]);
    },
    30_000,
  );

  it('should restore a recorded revision through the port commands', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);

    /* One settled turn, so the checkout has a head to come back to. */
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');

    const head = alpha.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId;
    expect(head).toBeDefined();
    expect(await project.readFile('main.scad', 'utf8')).toBe('cube(20);');

    /* A restore to that head from a dirty tree mints the unsaved work first,
     * then the restore, both on `main` (D1): nothing is discarded, nothing
     * detaches, and the dirty bytes are one row back. */
    await project.writeFile('main.scad', 'cube(30);');
    const before = await root.log();
    alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
    /* Two cuts and a plan through a real store: the default 1 s bound flaked under load. */
    await vi.waitFor(
      async () => {
        const rows = await root.log();
        expect(rows).toHaveLength(before.length + 2);
      },
      { timeout: 10_000 },
    );

    expect(await project.readFile('main.scad', 'utf8')).toBe('cube(20);');
    const after = await root.log();
    expect(after).toHaveLength(before.length + 2);
    /* The head a turn minted carries only its generated title and no version,
     * so the restore names no entry: an earlier point, never a number (A9, M11). */
    const restored = before.find((row) => row.revisionId === head);
    expect(restored).toMatchObject({ summary: 'Agent change', tags: [] });
    expect(restored?.versions ?? []).toEqual([]);
    expect(restored?.start).toBeUndefined();
    expect(after[0]?.summary).toBe('Restored an earlier point');
    expect(after[1]?.summary).toBe('Saved changes (restore)');
    expect(after.slice(0, 2).map((row) => row.capture)).toEqual(['restore', 'restore']);
    expect(after[0]?.source).toBe('restore');
    expect(after[1]?.source).toBe('user');
    await settle(10);
    expect(root.status()).toMatchObject({
      line: { kind: 'branch', name: 'main' },
      headRevisionId: after[0]?.revisionId,
    });
  });

  /*
   * A restore writes the checkout through `applyTree`; while it does, the
   * projection names the root so the page's file tree holds its re-reads, and
   * the root leaves the projection once the apply settles.
   */
  it('should publish the checkout root as applying while a restore writes it, then clear it', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const head = alpha.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId;
    expect(head).toBeDefined();
    await settle(10);
    const statusesBefore = alpha.frames.filter((frame) => frame.type === 'status').length;
    expect(alpha.frames.findLast((frame) => frame.type === 'status')?.status.applyingRoots).toBeUndefined();

    await project.writeFile('main.scad', 'cube(30);');
    const before = await root.log();
    alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
    await vi.waitFor(
      async () => {
        expect(await root.log()).toHaveLength(before.length + 2);
      },
      { timeout: 10_000 },
    );
    await settle(10);

    const applying = alpha.frames
      .filter((frame) => frame.type === 'status')
      .slice(statusesBefore)
      .map((frame) => frame.status.applyingRoots);
    expect(applying).toContainEqual([`/projects/${alphaKey}`]);
    expect(applying.at(-1)).toBeUndefined();
    expect(root.status().applyingRoots).toBeUndefined();
    expect(await project.readFile('main.scad', 'utf8')).toBe('cube(20);');
    /* D10, I7: the restore's write is a new tree from its start, and re-enters from there to what it leaves. */
    const readiness = alpha.frames
      .filter((frame) => frame.type === 'status')
      .slice(statusesBefore)
      .map((frame) => frame.status.readiness);
    expect(readiness).toContain('treeReady');
    expect(readiness.slice(readiness.indexOf('treeReady'))).not.toContain('connected');
    expect(root.status().readiness).toBe('filled');
  });

  /*
   * D10: a tree write tells the checkout's index every entry before any lands,
   * and lands the entry closure first; once the index has it, the reading is
   * `entryReady` while the rest is still being written, then moves on (I7).
   * The index is cold: nothing lists the root first, so the write opens it.
   */
  it('should publish entryReady between treeReady and the end of a restore once its entry closure has landed', async () => {
    let gate: (() => Promise<void>) | undefined;
    const fixture = harness([alphaKey], (port) => port, {
      observeFileEvents: true,
      /* The write of the files outside the closure waits until the test has seen the reading. */
      wrapFileSystem: (filesystem) => ({
        ...filesystem,
        ...(filesystem.apply === undefined
          ? {}
          : {
              apply: async (changeset) => {
                const held = gate;
                if (
                  held !== undefined &&
                  changeset.entries.some((entry) => entry.op === 'write' && entry.path.startsWith('lib/'))
                ) {
                  gate = undefined;
                  await held();
                }
                return filesystem.apply!(changeset);
              },
            }),
      }),
    });
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile(
      'tau.json',
      serializeProjectManifest({
        $schema: projectManifestSchemaUrl,
        name: 'Alpha',
        description: '',
        tags: [],
        assets: { main: { entryPath: 'main.scad' } },
      }),
    );
    await project.writeFile('main.scad', 'cube(10);');
    await project.writeFile('lib/a.scad', 'a();');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const head = alpha.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId;
    await settle(10);
    const statusesBefore = alpha.frames.filter((frame) => frame.type === 'status').length;

    await project.writeFile('main.scad', 'cube(30);');
    await project.writeFile('lib/a.scad', 'b();');
    const before = await root.log();
    /*
     * At the entryReady frame the closure reads its restored bytes, and the rest has not landed yet: the disk (the
     * writer's raw view) still holds the old bytes, and a reader's view holds its read until the write lands them
     * (Rule 33), never answering the old ones (I7).
     */
    const atEntryReady: Record<string, string> = {};
    const disk = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`, undefined, { placeholders: 'raw' });
    let heldRead: Promise<string> | undefined;
    gate = async () => {
      await vi.waitFor(
        () => {
          expect(
            alpha.frames
              .slice(statusesBefore)
              .some((frame) => frame.type === 'status' && frame.status.readiness === 'entryReady'),
          ).toBe(true);
        },
        { timeout: 5000 },
      );
      atEntryReady['main.scad'] = await project.readFile('main.scad', 'utf8');
      atEntryReady['lib/a.scad'] = await disk.readFile('lib/a.scad', 'utf8');
      heldRead = project.readFile('lib/a.scad', 'utf8');
    };
    alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
    await vi.waitFor(
      async () => {
        expect(await root.log()).toHaveLength(before.length + 2);
      },
      { timeout: 10_000 },
    );
    await settle(10);

    const statuses = alpha.frames
      .filter((frame) => frame.type === 'status')
      .slice(statusesBefore)
      .map((frame) => frame.status);
    const readiness = statuses
      .map((status) => status.readiness)
      .filter((state, index, all) => index === 0 || all[index - 1] !== state);
    const from = readiness.indexOf('treeReady');
    expect(readiness.slice(from)).toEqual(['treeReady', 'entryReady', 'materialized', 'filled']);
    /* Reached while the write still held the tree, not at its end. */
    expect(statuses.find((status) => status.readiness === 'entryReady')?.applyingRoots).toEqual([
      `/projects/${alphaKey}`,
    ]);
    expect(atEntryReady).toEqual({ 'main.scad': 'cube(20);', 'lib/a.scad': 'b();' });
    await expect(heldRead).resolves.toBe('a();');
    expect(await project.readFile('main.scad', 'utf8')).toBe('cube(20);');
    expect(await project.readFile('lib/a.scad', 'utf8')).toBe('a();');
  });

  /*
   * STO-25: a file pane outside the entry closure opens on its own landing. At `entryReady` a path the write has yet
   * to land is never named landed, though its previous bytes are on disk; one the write leaves as it is, is; and once
   * the write lands a path, it is named, until the next tree (I7).
   */
  it('should name a watched path landed only once the tree write has landed it', async () => {
    let gate: (() => Promise<void>) | undefined;
    const fixture = harness([alphaKey], (port) => port, {
      observeFileEvents: true,
      wrapFileSystem: (filesystem) => ({
        ...filesystem,
        ...(filesystem.apply === undefined
          ? {}
          : {
              apply: async (changeset) => {
                const held = gate;
                if (
                  held !== undefined &&
                  changeset.entries.some((entry) => entry.op === 'write' && entry.path.startsWith('lib/'))
                ) {
                  gate = undefined;
                  await held();
                }
                return filesystem.apply!(changeset);
              },
            }),
      }),
    });
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile(
      'tau.json',
      serializeProjectManifest({
        $schema: projectManifestSchemaUrl,
        name: 'Alpha',
        description: '',
        tags: [],
        assets: { main: { entryPath: 'main.scad' } },
      }),
    );
    await project.writeFile('main.scad', 'cube(10);');
    await project.writeFile('lib/a.scad', 'a();');
    await project.writeFile('lib/keep.scad', 'keep();');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const head = alpha.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId;
    await settle(10);

    alpha.send({ command: 'watchLanding', watcher: 'pane-1', paths: ['lib/a.scad', 'lib/keep.scad'] });
    await settle(10);
    /* No tree write yet: nothing is known to have landed. */
    expect(alpha.frames.findLast((frame) => frame.type === 'status')?.status.landedPaths).toBeUndefined();
    const statusesBefore = alpha.frames.filter((frame) => frame.type === 'status').length;

    await project.writeFile('main.scad', 'cube(30);');
    await project.writeFile('lib/a.scad', 'b();');
    const before = await root.log();
    let atEntryReady: readonly string[] | undefined;
    gate = async () => {
      await vi.waitFor(
        () => {
          const frame = alpha.frames
            .slice(statusesBefore)
            .findLast((candidate) => candidate.type === 'status' && candidate.status.readiness === 'entryReady');
          expect(frame).toBeDefined();
          atEntryReady = frame?.type === 'status' ? (frame.status.landedPaths ?? []) : undefined;
        },
        { timeout: 5000 },
      );
    };
    alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
    await vi.waitFor(
      async () => {
        expect(await root.log()).toHaveLength(before.length + 2);
      },
      { timeout: 10_000 },
    );
    await settle(10);

    /* At entryReady `lib/a.scad` still held `b();`: never named; `lib/keep.scad` the write leaves as it is. */
    expect(atEntryReady).toEqual(['lib/keep.scad']);
    const named = alpha.frames
      .slice(statusesBefore)
      .flatMap((frame) => (frame.type === 'status' ? [frame.status.landedPaths ?? []] : []));
    expect(named.at(-1)).toEqual(['lib/a.scad', 'lib/keep.scad']);
    expect(await project.readFile('lib/a.scad', 'utf8')).toBe('a();');

    /* The watch ends with the pane. */
    alpha.send({ command: 'watchLanding', watcher: 'pane-1', paths: [] });
    await settle(10);
    expect(alpha.frames.findLast((frame) => frame.type === 'status')?.status.landedPaths).toBeUndefined();
  });

  /* STO-25, I7: a failed tree write's tree is not the tree, so nothing it landed stays named. */
  it('should stop naming what a failed tree write landed, and name none of its rollback', async () => {
    let failNext = false;
    const fixture = harness([alphaKey], (port) => port, {
      observeFileEvents: true,
      wrapFileSystem: (filesystem) => ({
        ...filesystem,
        ...(filesystem.apply === undefined
          ? {}
          : {
              apply: async (changeset) => {
                if (
                  failNext &&
                  changeset.entries.some((entry) => entry.op === 'write' && entry.path.startsWith('lib/'))
                ) {
                  failNext = false;
                  throw new Error('The disk went away.');
                }
                return filesystem.apply!(changeset);
              },
            }),
      }),
    });
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile(
      'tau.json',
      serializeProjectManifest({
        $schema: projectManifestSchemaUrl,
        name: 'Alpha',
        description: '',
        tags: [],
        assets: { main: { entryPath: 'main.scad' } },
      }),
    );
    await project.writeFile('main.scad', 'cube(10);');
    await project.writeFile('lib/a.scad', 'a();');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const head = alpha.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId;
    await project.writeFile('main.scad', 'cube(30);');
    await project.writeFile('lib/a.scad', 'b();');
    await settle(10);
    alpha.send({ command: 'watchLanding', watcher: 'pane-1', paths: ['main.scad', 'lib/a.scad'] });
    await settle(10);
    const statusesBefore = alpha.frames.filter((frame) => frame.type === 'status').length;

    failNext = true;
    alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
    await vi.waitFor(
      () => {
        expect(failNext).toBe(false);
        const statuses = alpha.frames.slice(statusesBefore).filter((frame) => frame.type === 'status');
        expect(statuses.at(-1)?.status.applyingRoots).toBeUndefined();
      },
      { timeout: 10_000 },
    );
    await settle(10);

    const frames = alpha.frames
      .slice(statusesBefore)
      .flatMap((frame) => (frame.type === 'status' ? [frame.status] : []))
      .map((status) => ({ landed: status.landedPaths ?? [], applying: status.applyingRoots !== undefined }));
    /* The failed write landed its closure first, then failed: what it landed is no longer named. */
    const closureLanded = frames.findIndex(({ landed }) => landed.includes('main.scad'));
    expect(closureLanded).toBeGreaterThan(-1);
    expect(frames[closureLanded]?.landed).toEqual(['main.scad']);
    expect(frames[closureLanded + 1]).toEqual({ landed: [], applying: true });
    /* Its rollback puts the prior tree back: not the tree being written, so none of its landings is named, during it
       or after the failed write's release (I7). */
    expect(frames.slice(closureLanded + 1).every(({ landed }) => landed.length === 0)).toBe(true);
    expect(await project.readFile('lib/a.scad', 'utf8')).toBe('b();');
    /* The failure is on the projection for the admission fold (E2c), as the reading's own source has it. */
    expect(
      alpha.frames
        .slice(statusesBefore)
        .some((frame) => frame.type === 'status' && frame.status.treeWriteFailed === true),
    ).toBe(true);
    expect(
      alpha.frames
        .slice(0, statusesBefore)
        .some((frame) => frame.type === 'status' && 'treeWriteFailed' in frame.status),
    ).toBe(false);

    /* The next tree write speaks for itself again. */
    alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
    await vi.waitFor(
      async () => {
        expect(await project.readFile('lib/a.scad', 'utf8')).toBe('a();');
        expect(alpha.frames.findLast((frame) => frame.type === 'status')?.status.landedPaths).toEqual([
          'lib/a.scad',
          'main.scad',
        ]);
      },
      { timeout: 10_000 },
    );
  });

  /*
   * STO-25: the model renders from the first view once the page's manifest is the `tau.json` the write landed. The
   * host names those bytes from the moment the closure lands until the next tree write, and never a failed write's
   * nor its rollback's (I7).
   */
  it('should name the tau.json a tree write landed with its closure, never a failed write’s', async () => {
    let failNext = false;
    let gate: (() => Promise<void>) | undefined;
    const fixture = harness([alphaKey], (port) => port, {
      observeFileEvents: true,
      wrapFileSystem: (filesystem) => ({
        ...filesystem,
        ...(filesystem.apply === undefined
          ? {}
          : {
              apply: async (changeset) => {
                if (changeset.entries.some((entry) => entry.op === 'write' && entry.path.startsWith('lib/'))) {
                  const held = gate;
                  gate = undefined;
                  await held?.();
                  if (failNext) {
                    failNext = false;
                    throw new Error('The disk went away.');
                  }
                }
                return filesystem.apply!(changeset);
              },
            }),
      }),
    });
    const manifestOf = (name: string): Uint8Array<ArrayBuffer> =>
      serializeProjectManifest({
        $schema: projectManifestSchemaUrl,
        name,
        description: '',
        tags: [],
        assets: { main: { entryPath: 'main.scad' } },
      });
    const landedManifest = manifestOf('Alpha');
    const digest = createHash('sha256').update(landedManifest).digest('hex');
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('tau.json', landedManifest);
    await project.writeFile('main.scad', 'cube(10);');
    await project.writeFile('lib/a.scad', 'a();');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const head = alpha.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId;
    /* The checkout holds another manifest now: the restore lands `Alpha`'s again with its closure. */
    await project.writeFile('tau.json', manifestOf('Placeholder'));
    await project.writeFile('lib/a.scad', 'b();');
    await settle(10);
    const latest = (): RevisionStatusFrame | undefined =>
      alpha.frames.findLast((frame) => frame.type === 'status')?.status;
    /* The turn's finish applied `Alpha`'s tau.json into the checkout's own tree: an apply names no manifest. */
    expect(alpha.frames.some((frame) => frame.type === 'status' && frame.status.entryManifest !== undefined)).toBe(
      false,
    );

    /* A failed write landed its closure, then failed: its manifest is never named once it has. */
    failNext = true;
    let atEntryReady: RevisionStatusFrame | undefined;
    gate = async () => {
      await vi.waitFor(
        () => {
          atEntryReady = latest();
          expect(atEntryReady?.readiness).toBe('entryReady');
          expect(atEntryReady?.entryManifest).toBeDefined();
        },
        { timeout: 5000 },
      );
    };
    alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
    await vi.waitFor(
      () => {
        expect(failNext).toBe(false);
        expect(latest()?.applyingRoots).toBeUndefined();
      },
      { timeout: 10_000 },
    );
    await settle(10);
    expect(atEntryReady?.entryManifest).toBe(digest);
    expect(latest()?.entryManifest).toBeUndefined();

    /* The retry names its own, and keeps naming it once the write has ended, until the next tree write. */
    gate = async () => {
      await vi.waitFor(
        () => {
          expect(latest()?.entryManifest).toBe(digest);
          expect(latest()?.applyingRoots).toBeDefined();
        },
        { timeout: 5000 },
      );
    };
    alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
    await vi.waitFor(
      async () => {
        expect(await project.readFile('lib/a.scad', 'utf8')).toBe('a();');
        expect(latest()?.applyingRoots).toBeUndefined();
      },
      { timeout: 10_000 },
    );
    await settle(10);
    expect(gate).toBeUndefined();
    expect(latest()?.entryManifest).toBe(digest);
  });

  /*
   * STO-25, I7: between a failed write's failure and its rollback, nothing it latched speaks. The capture that decides
   * the rollback is held here; inside that window the host must already have stopped naming the write's manifest and
   * reading its closure landed, though the write's release is still held.
   */
  it('should stop naming a failed write’s manifest at its failure, before its rollback begins', async () => {
    let failNext = false;
    let failed = false;
    let window: (() => Promise<void>) | undefined;
    /* The first read after the failure (the rollback's capture) waits on the window's check. */
    const holdOnce = async (): Promise<void> => {
      if (failed && window !== undefined) {
        const held = window;
        window = undefined;
        await held();
      }
    };
    const fixture = harness([alphaKey], (port) => port, {
      observeFileEvents: true,
      wrapFileSystem: (filesystem) => {
        const wrapped: Record<string, unknown> = { ...filesystem };
        for (const name of ['readdir', 'readdirEntries', 'readFile', 'stat', 'getFileMode']) {
          const original = (filesystem as unknown as Record<string, unknown>)[name];
          if (typeof original === 'function') {
            wrapped[name] = async (...args: unknown[]): Promise<unknown> => {
              await holdOnce();
              return (original as (...parameters: unknown[]) => Promise<unknown>).apply(filesystem, args);
            };
          }
        }
        wrapped['endExpectation'] = (options?: Readonly<{ failed?: boolean }>): void => {
          filesystem.endExpectation?.(options);
          failed ||= options?.failed === true;
        };
        if (filesystem.apply !== undefined) {
          wrapped['apply'] = async (changeset: Parameters<NonNullable<RootedFileSystem['apply']>>[0]) => {
            if (failNext && changeset.entries.some((entry) => entry.op === 'write' && entry.path.startsWith('lib/'))) {
              failNext = false;
              throw new Error('The disk went away.');
            }
            return filesystem.apply!(changeset);
          };
        }
        return wrapped as unknown as RootedFileSystem;
      },
    });
    const manifest = serializeProjectManifest({
      $schema: projectManifestSchemaUrl,
      name: 'Alpha',
      description: '',
      tags: [],
      assets: { main: { entryPath: 'main.scad' } },
    });
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('tau.json', manifest);
    await project.writeFile('main.scad', 'cube(10);');
    await project.writeFile('lib/a.scad', 'a();');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const head = alpha.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId;
    await project.writeFile('tau.json', '{}');
    await project.writeFile('lib/a.scad', 'b();');
    await settle(10);
    const latest = (): RevisionStatusFrame | undefined =>
      alpha.frames.findLast((frame) => frame.type === 'status')?.status;

    let inWindow: RevisionStatusFrame | undefined;
    window = async () => {
      /* Told at the failure itself, not by whatever publishes next. */
      await settle(10);
      inWindow = latest();
    };
    failNext = true;
    alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
    await vi.waitFor(
      () => {
        expect(window).toBeUndefined();
        expect(latest()?.applyingRoots).toBeUndefined();
      },
      { timeout: 10_000 },
    );
    /* The window was entered while the failed write still held the root: its release came after the rollback. */
    expect(inWindow?.applyingRoots).toBeDefined();
    expect(inWindow?.entryManifest).toBeUndefined();
    expect(inWindow?.readiness).toBe('treeReady');
    expect(latest()?.entryManifest).toBeUndefined();
  });

  /* D10, I7: an aborted restore's tree is never read as written, and its rollback, which writes the checkout whole again, is. */
  it('should reach materialized after an aborted restore rolls the checkout back', async () => {
    let failNext = false;
    const fixture = harness([alphaKey], (port) => port, {
      observeFileEvents: true,
      wrapFileSystem: (filesystem) => ({
        ...filesystem,
        ...(filesystem.apply === undefined
          ? {}
          : {
              apply: async (changeset) => {
                if (
                  failNext &&
                  changeset.entries.some((entry) => entry.op === 'write' && entry.path.startsWith('lib/'))
                ) {
                  failNext = false;
                  throw new Error('The disk went away.');
                }
                return filesystem.apply!(changeset);
              },
            }),
      }),
    });
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    await project.writeFile('lib/a.scad', 'a();');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const head = alpha.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId;
    await project.writeFile('main.scad', 'cube(30);');
    await project.writeFile('lib/a.scad', 'b();');
    await settle(10);
    const statusesBefore = alpha.frames.filter((frame) => frame.type === 'status').length;

    failNext = true;
    alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
    await vi.waitFor(
      () => {
        expect(failNext).toBe(false);
        const statuses = alpha.frames.slice(statusesBefore).filter((frame) => frame.type === 'status');
        expect(statuses.some((frame) => frame.status.applyingRoots !== undefined)).toBe(true);
        expect(statuses.at(-1)?.status.applyingRoots).toBeUndefined();
      },
      { timeout: 10_000 },
    );
    await settle(10);

    /* The rollback put the prior files back. */
    expect(await project.readFile('lib/a.scad', 'utf8')).toBe('b();');
    expect(await project.readFile('main.scad', 'utf8')).toBe('cube(30);');
    const last = alpha.frames.findLast((frame) => frame.type === 'status');
    expect(['materialized', 'filled']).toContain(last?.status.readiness);
  });

  /*
   * A restore's own writes would each raise a change, and each change re-enters
   * the checkout's comparison: held while the apply writes, they reach the
   * checkout as one change naming every path it wrote.
   */
  it("should raise one change for a restore's writes, naming every path, once the apply settles", async () => {
    const fixture = harness([alphaKey], (port) => port, { observeFileEvents: true });
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    const paths = ['a.scad', 'b.scad', 'main.scad'];
    for (const path of paths) {
      // oxlint-disable-next-line no-await-in-loop -- fixture files, written in order.
      await project.writeFile(path, 'cube(10);');
    }
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    for (const path of paths) {
      // oxlint-disable-next-line no-await-in-loop -- the turn's edits, in order.
      await project.writeFile(path, 'cube(20);');
    }
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const head = alpha.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId;
    expect(head).toBeDefined();
    await settle(10);
    for (const path of paths) {
      // oxlint-disable-next-line no-await-in-loop -- the person's edits after the turn, in order.
      await project.writeFile(path, 'cube(30);');
    }
    await settle(10);
    const changes: string[][] = [];
    root.subscribeEvents((event) => {
      if (event.type === 'checkout.changed') {
        changes.push([...event.paths]);
      }
    });
    const before = await root.log();

    alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
    await vi.waitFor(
      async () => {
        expect(await root.log()).toHaveLength(before.length + 2);
      },
      { timeout: 10_000 },
    );
    await settle(10);

    /* One change, carrying the apply's staged and backup siblings beside the paths it wrote. */
    const raised = changes.filter((change) => change.some((path) => paths.includes(path)));
    expect(raised).toHaveLength(1);
    expect(raised[0]!.filter((path) => !/\.tau-(?:staged|backup)\./u.test(path))).toEqual(paths);
    expect(await project.readFile('b.scad', 'utf8')).toBe('cube(20);');
  });

  /* The worker's own timing line: one `console.info` per apply, naming its spans and never a path. */
  it('should log one worker timing line when a restore finishes writing the checkout', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const head = alpha.frames.findLast((frame) => frame.type === 'status')?.status.headRevisionId;
    await settle(10);
    await project.writeFile('main.scad', 'cube(30);');
    const before = await root.log();
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(head!) });
      await vi.waitFor(
        async () => {
          expect(await root.log()).toHaveLength(before.length + 2);
        },
        { timeout: 10_000 },
      );
      await settle(10);

      const lines = info.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('[worker-timings]'));
      expect(lines).toEqual([
        expect.stringMatching(/^\[worker-timings\] apply of 1 paths took \d+\.\ds: .*apply\.hold \d+×/u),
      ]);
      expect(lines.join('\n')).not.toContain('main.scad');
    } finally {
      info.mockRestore();
    }
  });

  /*
   * D3: a save that loses its compare-and-swap is answered at once and out loud.
   *
   * Another writer moved `main` under this checkout. The cut's candidate loses
   * the race; the answer used to reach nothing above the package, so the page
   * waited out the whole bound and said nothing — and the next save rewound
   * the line. Now the request settles on the loss and the toast says so.
   */
  it('should answer a save that lost its compare-and-swap at once, with a toast (D3)', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    const answered = async (id: number): Promise<WorkerRevisionResponse | undefined> => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        // oxlint-disable-next-line no-await-in-loop -- polling the port's own answer.
        await settle(4);
        const answer = alpha.frames.find(
          (frame) => (frame.type === 'result' || frame.type === 'error') && frame.id === id,
        );
        if (answer !== undefined) {
          return answer;
        }
      }
      return undefined;
    };
    alpha.send({ command: 'saveRevision', id: 1, trigger: 'save' });
    await answered(1);
    await project.writeFile('main.scad', 'cube(20);');
    fixture.announce(alphaKey, ['main.scad']);
    alpha.send({ command: 'saveRevision', id: 2, trigger: 'save' });
    await answered(2);
    const root = await fixture.root(alphaKey);
    const [second, first] = await root.log();
    expect(first).toBeDefined();

    /* Another writer on the same store moves the line. */
    const other = createIsomorphicGitRevisionPort({
      filesystem: fixture.service.createRootedFileSystem(`/projects/${alphaKey}`, undefined, { placeholders: 'raw' }),
    });
    await other.updateRef({
      name: 'main',
      expectedHead: revisionId(second!.revisionId),
      head: revisionId(first!.revisionId),
    });
    await project.writeFile('main.scad', 'cube(30);');
    fixture.announce(alphaKey, ['main.scad']);
    alpha.send({ command: 'saveRevision', id: 3, trigger: 'save' });

    /* The cut lost its compare-and-swap: the answer says the bytes stayed unrecorded (A7e). */
    expect(await answered(3)).toEqual({ type: 'result', id: 3, result: { kind: 'saved', outcome: 'refused' } });
    expect(alpha.frames).toContainEqual({
      type: 'toast',
      toast: {
        type: 'error',
        subject: 'save',
        message: 'Something else changed this project first. Try again.',
        code: 'CAS_LOST',
      },
    });

    /* N6: a cut nobody asked for heals itself in the next idle window, so its loss is quiet. */
    await settle(10);
    const [head] = await root.log();
    /* Moved again, to a revision this checkout does not believe is the head. */
    const elsewhere = head!.revisionId === first!.revisionId ? second! : first!;
    await other.updateRef({
      name: 'main',
      expectedHead: revisionId(head!.revisionId),
      head: revisionId(elsewhere.revisionId),
    });
    await project.writeFile('main.scad', 'cube(40);');
    fixture.announce(alphaKey, ['main.scad']);
    const toastsBefore = alpha.frames.filter((frame) => frame.type === 'toast').length;
    alpha.send({ command: 'saveRevision', id: 4, trigger: 'hidden' });

    expect(await answered(4)).toMatchObject({ id: 4 });
    /* The hidden cut lost its race rather than minting, and nothing was said. */
    const [latest] = await root.log();
    expect(latest?.revisionId).toBe(elsewhere.revisionId);
    expect(alpha.frames.filter((frame) => frame.type === 'toast')).toHaveLength(toastsBefore);
  });

  /* W7: S38's second half — the comparison whose right-hand side is the working
   * copy rather than another revision. */
  it('should answer an editor conflict with the line it was recorded on (D14)', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    alpha.send({ command: 'setDeviceId', deviceId: hostDeviceIdSchema.parse('tab:one') });
    alpha.send({ command: 'saveRevision', id: 1, trigger: 'save' });
    await vi.waitFor(() => {
      expect(alpha.frames.some((frame) => 'id' in frame && frame.id === 1)).toBe(true);
    });
    await project.writeFile('main.scad', 'cube(30);');
    fixture.announce(alphaKey, ['main.scad']);
    alpha.send({ command: 'saveRevision', id: 2, trigger: 'save' });
    await vi.waitFor(() => {
      expect(alpha.frames.some((frame) => 'id' in frame && frame.id === 2)).toBe(true);
    });

    alpha.send({ command: 'recordEditorConflict', id: 3, path: 'main.scad', base: 'cube(10);', mine: 'cube(20);' });

    /* Named by this host's record device, never the tab's device id (R1, EQ10(a)). */
    const line: unknown = expect.stringMatching(/^conflicts\/main\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u);
    await vi.waitFor(
      () => {
        expect(alpha.frames.find((frame) => 'id' in frame && frame.id === 3)).toMatchObject({
          type: 'result',
          result: {
            kind: 'editorConflict',
            outcome: { status: 'recorded', line, into: 'main' },
          },
        });
      },
      { timeout: 10_000 },
    );
    /* Nothing reaches the files; the card is the one surface. */
    expect(await project.readFile('main.scad', 'utf8')).toBe('cube(30);');
    const root = await fixture.root(alphaKey);
    await vi.waitFor(() => {
      expect(root.status().conflicts.map((conflict) => conflict.branch)).toEqual([line]);
    });
  });

  /* S11: a one-file comparison reads that file's objects, never two whole trees. */
  it('should read only the compared path from the store when comparing revisions (S11)', async () => {
    const asked: Array<readonly string[] | undefined> = [];
    const fixture = harness([alphaKey], (port) => ({
      ...port,
      readTree: async (id, options) => {
        asked.push(options?.paths);
        return port.readTree(id, options);
      },
    }));
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    await project.writeFile('other.scad', 'sphere(1);');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const head = root.status().headRevisionId;
    expect(head).toBeDefined();
    /* The turn's own reads (a capture's mode basis for its new head) settle first; under load they ran late. */
    await expect
      .poll(async () => {
        const before = asked.length;
        await new Promise((resolve) => {
          setTimeout(resolve, 100);
        });
        return asked.length === before;
      })
      .toBe(true);
    asked.length = 0;
    expect(await root.compare(head!, 'main.scad')).toMatchObject({ original: 'cube(10);', modified: 'cube(20);' });
    expect(await root.compare(head!, 'main.scad', { against: 'checkout' })).toMatchObject({ change: 'unchanged' });
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((paths) => paths?.length === 1 && paths[0] === 'main.scad')).toBe(true);

    /* A read naming a value that is not a revision id is refused as the host refuses it (ID3), before the store. */
    asked.length = 0;
    const refused = { code: 'INVALID_REVISION_REQUEST' };
    await expect(root.compare('-not a revision', 'main.scad')).rejects.toMatchObject(refused);
    await expect(root.compare(head!, 'main.scad', { from: 'a b' })).rejects.toMatchObject(refused);
    await expect(root.diff('-not a revision')).rejects.toMatchObject(refused);
    await expect(root.diff(head!, '')).rejects.toMatchObject(refused);
    await expect(root.divergence(head!, 'a/b')).rejects.toMatchObject(refused);
    await expect(root.divergence('-x', head!)).rejects.toMatchObject(refused);
    await expect(root.tag('-not a revision', { name: 'v1' })).rejects.toMatchObject(refused);
    expect(asked).toEqual([]);
  });

  it('should compare a recorded revision against the files as they are now (S38)', async () => {
    let unavailableHead: string | undefined;
    const fixture = harness([alphaKey], (port) => ({
      ...port,
      readTree: async (id) => (id === unavailableHead ? undefined : port.readTree(id)),
    }));
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const head = root.status().headRevisionId;
    expect(head).toBeDefined();
    /* The older revision, named while the checkout's head is a newer one: the
     * comparison reads the revision it is given, never the head (W2c a1b). */
    const [, older] = await root.log();
    expect(await root.compare(older!.revisionId, 'main.scad', { against: 'checkout' })).toMatchObject({
      original: 'cube(10);',
      modified: 'cube(20);',
    });

    /* An edit that is not in any revision yet: the revision's own first parent
     * cannot answer "what have I changed since this". */
    await project.writeFile('main.scad', 'cube(30);');

    expect(await root.compare(head!, 'main.scad', { against: 'checkout' })).toMatchObject({
      original: 'cube(20);',
      modified: 'cube(30);',
    });
    /* A file the checkout no longer holds reads as an empty right-hand side,
     * which is exactly "deleted since this revision" — never a thrown read. */
    await project.unlink('main.scad');
    expect(await root.compare(head!, 'main.scad', { against: 'checkout' })).toMatchObject({
      original: 'cube(20);',
      modified: '',
    });
    const missing = await root.compare(head!, 'main.scad', { against: 'checkout' });
    expect(missing).toMatchObject({ change: 'deleted', kind: 'text' });
    await project.writeFile('main.scad', new Uint8Array());
    const empty = await root.compare(head!, 'main.scad', { against: 'checkout' });
    expect(empty).toMatchObject({ change: 'modified', modified: '' });
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('cube(20);')]);
    await project.writeFile('main.scad', bom);
    const comparison = await root.compare(head!, 'main.scad', { against: 'checkout' });
    expect(comparison.original).toBe(comparison.modified);
    expect(comparison).toMatchObject({ change: 'modified', kind: 'text', notices: ['encoding'] });
    const staged = '.main.scad.tau-staged.00000000-0000-0000-0000-000000000001.tmp';
    const backup = '.main.scad.tau-backup.00000000-0000-0000-0000-000000000001.tmp';
    await project.writeFile(staged, 'staging');
    await project.writeFile(backup, 'backup');
    await project.writeFile('new.scad', 'sphere(2);');
    const live = await root.diff(head!, undefined, { against: 'checkout' });
    expect(live.map(({ path }) => path)).not.toContain(staged);
    expect(live.map(({ path }) => path)).not.toContain(backup);
    expect(live).toContainEqual({ path: 'new.scad', kind: 'added' });
    expect(live).toContainEqual({ path: 'main.scad', kind: 'modified' });
    await project.writeFile('main.scad', 'cube(20);');
    expect(await root.diff(head!, undefined, { against: 'checkout' })).not.toContainEqual({
      path: 'main.scad',
      kind: 'modified',
    });
    await project.unlink('main.scad');
    await project.mkdir('main.scad');
    await project.writeFile('main.scad/child.scad', 'cube(1);');
    const directoryPaths = await root.diff(head!, undefined, { against: 'checkout' });
    expect(directoryPaths).toContainEqual({ path: 'main.scad', kind: 'deleted' });
    expect(directoryPaths).toContainEqual({ path: 'main.scad/child.scad', kind: 'added' });
    expect(await root.compare(head!, 'main.scad', { against: 'checkout' })).toMatchObject({
      change: 'deleted',
      original: 'cube(20);',
      modified: '',
    });
    unavailableHead = head;
    await expect(root.compare(older!.revisionId, 'main.scad', { against: 'checkout' })).rejects.toThrow(
      'checkout head',
    );
    await expect(root.diff(older!.revisionId, undefined, { against: 'checkout' })).rejects.toThrow('checkout head');
    unavailableHead = undefined;
    await expect(root.compare('unknown-revision', 'main.scad', { against: 'checkout' })).rejects.toThrow();
    await expect(root.compare('unknown-revision', 'main.scad')).rejects.toThrow();
    const failure = new Error('Device read failed');
    const rooted = vi.spyOn(fixture.service, 'createRootedFileSystem').mockReturnValue(project);
    const read = vi.spyOn(project, 'readFile').mockRejectedValue(failure);
    await expect(root.compare(head!, 'main.scad', { against: 'checkout' })).rejects.toBe(failure);
    read.mockRestore();
    rooted.mockRestore();
  });

  /*
   * W6-a2 R1, the browser leg: `visibilitychange: hidden` and `pagehide` fire on
   * every tab switch and every unload, including the middle of a turn. A cut
   * taken there would pass the I5 gate on the agent's own bytes, stamp them
   * `source: 'user'`, and leave the turn's settlement with an unchanged tree and
   * no revision at all (AC9).
   */
  it('should record nothing from a running turn when the tab goes hidden', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));

    /* The agent's write, then the person switching tab before it settles. */
    await project.writeFile('main.scad', 'cube(20);');
    alpha.send({ command: 'saveRevision', trigger: 'hidden' });
    await settle(20);

    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');

    /* The hidden save cut nothing: the log is the turn's result over its base cut, and the base cut is the
     * person's (blueprint A5), so the agent's write is never read as theirs. */
    const rows = await root.log();
    expect(rows.map((row) => [row.source, row.capture, row.turnId])).toEqual([
      ['agent', 'turn', 'turn-1'],
      ['user', 'turn', 'turn-1'],
    ]);
  });

  /*
   * C16 (contract §6), the worker leg. `saveRevision` used to be fire and
   * forget, so the page's `hidden` registrant had nothing to wait for and
   * `pagehide` could offer a pack before the cut existed. The frame the page
   * waits on has to arrive *after* the revision is in the log, not before.
   */
  /* B8 (W8 TS-S5): a `save` or `close` cut is answered by its request id; only `hidden` keeps a bound. A save whose
   * revision write outlasts the old 5 s bound is answered when it is recorded, not when a clock gives up on it. */
  it('should answer a close save only once its revision is recorded, however long the write takes', async () => {
    const gate = { held: undefined as PromiseWithResolvers<void> | undefined };
    const fixture = harness([alphaKey], (port) => ({
      ...port,
      writeRevision: async (input) => {
        await gate.held?.promise;
        return port.writeRevision(input);
      },
    }));
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    await settle(20);
    const root = await fixture.root(alphaKey);
    const beforeRows = await root.log();
    const before = beforeRows.length;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      gate.held = Promise.withResolvers<void>();
      await project.writeFile('main.scad', 'cube(20);');
      fixture.announce(alphaKey, ['main.scad']);
      alpha.send({ command: 'saveRevision', id: 78, trigger: 'close' });
      await vi.advanceTimersByTimeAsync(60_000);
      await settle(20);
      expect(alpha.frames.find((frame) => 'id' in frame && frame.id === 78)).toBeUndefined();

      gate.held.resolve();
      gate.held = undefined;
      let answer: WorkerRevisionResponse | undefined;
      for (let attempt = 0; attempt < 60 && answer === undefined; attempt += 1) {
        // oxlint-disable-next-line no-await-in-loop -- polling the port's own answer.
        await settle(4);
        answer = alpha.frames.find((frame) => 'id' in frame && frame.id === 78);
      }
      expect(answer).toEqual({ type: 'result', id: 78, result: { kind: 'saved', outcome: 'recorded' } });
      const after = await root.log();
      expect(after.length).toBeGreaterThan(before);
    } finally {
      gate.held?.resolve();
      vi.useRealTimers();
    }
  });

  it('should answer a saveRevision only once its cut has settled (C16)', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    await settle(20);
    const root = await fixture.root(alphaKey);
    const beforeRows = await root.log();
    const before = beforeRows.length;

    await project.writeFile('main.scad', 'cube(20);');
    fixture.announce(alphaKey, ['main.scad']);
    alpha.send({ command: 'saveRevision', id: 77, trigger: 'close' });

    let answer: WorkerRevisionResponse | undefined;
    let rowsWhenAnswered = before;
    for (let attempt = 0; attempt < 60 && answer === undefined; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polling the port's own answer.
      await settle(4);
      answer = alpha.frames.find((frame) => (frame.type === 'result' || frame.type === 'error') && frame.id === 77);
      if (answer !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- read the log at the instant the frame landed.
        const rowsAtAnswer = await root.log();
        rowsWhenAnswered = rowsAtAnswer.length;
      }
    }

    expect(answer).toEqual({ type: 'result', id: 77, result: { kind: 'saved', outcome: 'recorded' } });
    expect(rowsWhenAnswered).toBeGreaterThan(before);
  });

  /* A7e (22:19Z): a close over trees that are all unchanged says so, apart from one that recorded or was refused. */
  it('should answer a close cut over unchanged trees as nothing to record', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    await settle(20);
    alpha.send({ command: 'saveRevision', id: 79, trigger: 'close' });
    await vi.waitFor(() => {
      expect(alpha.frames.find((frame) => 'id' in frame && frame.id === 79)).toBeDefined();
    });
    alpha.send({ command: 'saveRevision', id: 80, trigger: 'close' });
    let answer: WorkerRevisionResponse | undefined;
    for (let attempt = 0; attempt < 60 && answer === undefined; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polling the port's own answer.
      await settle(4);
      answer = alpha.frames.find((frame) => 'id' in frame && frame.id === 80);
    }
    expect(answer).toEqual({ type: 'result', id: 80, result: { kind: 'saved', outcome: 'nothingToRecord' } });
  });

  /* A save whose compare-and-swap lost is settled, not left to the deadline: the next open mints the same bytes. */
  it('should answer a saveRevision whose cut lost its compare-and-swap without waiting out the deadline', async () => {
    let conflictNext = false;
    const fixture = harness([alphaKey], (port) => ({
      ...port,
      updateRef: async (input) => {
        if (!conflictNext) {
          return port.updateRef(input);
        }
        conflictNext = false;
        return {
          status: 'conflicted',
          name: input.name,
          expectedHead: input.expectedHead,
          actualHead: input.expectedHead,
          proposedHead: input.head,
        };
      },
    }));
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    await settle(20);

    await project.writeFile('main.scad', 'cube(20);');
    fixture.announce(alphaKey, ['main.scad']);
    conflictNext = true;
    alpha.send({ command: 'saveRevision', id: 78, trigger: 'save' });

    let answer: WorkerRevisionResponse | undefined;
    for (let attempt = 0; attempt < 60 && answer === undefined; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polling the port's own answer.
      await settle(4);
      answer = alpha.frames.find((frame) => (frame.type === 'result' || frame.type === 'error') && frame.id === 78);
    }

    expect(conflictNext).toBe(false);
    expect(answer).toEqual({ type: 'result', id: 78, result: { kind: 'saved', outcome: 'refused' } });
  });

  it('should mint one strictly increasing generation per content-change event (F9, F4)', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const checkoutId = root.status().checkoutId!;
    const generation = (): number => root.inspect().writeGenerations[checkoutId] ?? 0;
    const before = generation();

    /* Two paths, one event: the checkout takes `Math.max` of the counter across
     * a mint, so a seam that raised one `changed` per *path* would let a write
     * that landed during the mint disappear behind its own cut. */
    fixture.announce(alphaKey, ['main.scad', 'part.scad']);
    await settle();
    const afterFirst = generation();
    fixture.announce(alphaKey, ['main.scad']);
    await settle();

    expect(afterFirst).toBe(before + 1);
    expect(generation()).toBe(before + 2);
  });

  it('should raise a change against the checkout whose route it landed under (L2-F4)', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const liveId = root.status().checkoutId!;
    const linked = await branchOff(alpha, root, 'side');
    const generation = (checkoutId: string): number => root.inspect().writeGenerations[checkoutId] ?? 0;
    const liveBefore = generation(liveId);
    const linkedBefore = generation(linked.checkoutId);

    fixture.announceAt(linked.checkoutRoot, ['main.scad']);
    await settle();
    fixture.announce(alphaKey, ['main.scad']);
    await settle();

    expect(generation(linked.checkoutId)).toBe(linkedBefore + 1);
    expect(generation(liveId)).toBe(liveBefore + 1);
  });

  it('should record a dirty linked checkout when the page closes, not only the one it shows (close ruling)', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const linked = await branchOff(alpha, root, 'side');
    const before = await root.log({ branch: revisionBranchName('side') });
    const linkedFiles = fixture.service.createRootedFileSystem(linked.checkoutRoot);
    await linkedFiles.writeFile('main.scad', 'cube(30);');
    fixture.announceAt(linked.checkoutRoot, ['main.scad']);
    await settle();

    alpha.send({ command: 'saveRevision', id: 78, trigger: 'close' });
    for (
      let attempt = 0;
      attempt < 60 && !alpha.frames.some((frame) => 'id' in frame && frame.id === 78);
      attempt += 1
    ) {
      // oxlint-disable-next-line no-await-in-loop -- polling the port's own answer.
      await settle(4);
    }

    const after = await root.log({ branch: revisionBranchName('side') });
    expect(after).toHaveLength(before.length + 1);
    expect(after[0]).toMatchObject({ capture: 'close' });
  });

  it('should register the project on Tau Cloud when its advertisement answers 404 (P54, W18 DEF-1, D11)', async () => {
    const advertisements: number[] = [];
    const requests: Array<{
      method: string;
      url: string;
      credentials: string | undefined;
      body: BodyInit | undefined;
    }> = [];
    /* Tau Cloud answers its advertisement `404` until the project is registered. */
    const fixture = harness([cloudAlpha], (port) => ({
      ...port,
      listRemoteRefs: async () => {
        advertisements.push(requests.length);
        if (!requests.some((request) => request.method === 'PUT')) {
          throw new RevisionPortError('REMOTE_NOT_FOUND', 'No repository here yet.');
        }
        return [];
      },
    }));
    await fixture.service
      .createRootedFileSystem(`/projects/${cloudAlpha}`)
      .writeFile('tau.json', JSON.stringify({ name: 'Alpha project' }));
    const alpha = await fixture.open(cloudAlpha);
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        method: init?.method ?? 'GET',
        url: input instanceof Request ? input.url : input.toString(),
        credentials: init?.credentials,
        body: init?.body ?? undefined,
      });
      /* The registration answers; whatever the advertisement then does is the
       * remote's business, not this pin's. */
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;

    try {
      /* The origin reaches the worker the way the page sends it (I8). */
      alpha.send({ command: 'remoteCredential', apiBaseUrl: 'https://api.test' });
      alpha.send({ command: 'connectRemote', kind: 'tau' });
      await alpha.settle();

      /* Once, after the advertisement answered 404: a project Tau Cloud
       * already holds is never registered again (D11), and a retried
       * *Connect* is one request because the API's insert is
       * `onConflictDoNothing` (P51). */
      const puts = requests.filter((request) => request.method === 'PUT');
      expect(puts).toEqual([
        {
          method: 'PUT',
          url: `https://api.test/v1/projects/${cloudAlpha}`,
          credentials: 'include',
          body: JSON.stringify({ name: 'Alpha project' }),
        },
      ]);
      /* The first advertisement came before the PUT, and the next after it. */
      expect(advertisements.slice(0, 2)).toEqual([requests.indexOf(puts[0]!), requests.indexOf(puts[0]!) + 1]);
    } finally {
      globalThis.fetch = original;
    }
  });

  /*
   * Project identity W4 (I5, I7): two working copies of one project, open at once in one worker, are two roots keyed by
   * their working copies, each over its own directory; every cloud call either makes names the project.
   */
  it('should open two working copies of one project as two roots and name the project to the cloud (I5, I7)', async () => {
    const projectId = testProjectId('proj_W4WorkerProjectAAAAAA');
    const first = workingCopyIdSchema.parse('wc_W4WorkerFirstAAAAAAAA');
    const second = workingCopyIdSchema.parse('wc_W4WorkerSecondAAAAAAA');
    const requests: Array<{ method: string; url: string }> = [];
    const advertised: string[] = [];
    const fixture = harness([first, second], (port) => ({
      ...port,
      listRemoteRefs: async (remote) => {
        advertised.push(typeof remote === 'string' ? remote : remote.url);
        if (!requests.some((request) => request.method === 'PUT')) {
          throw new RevisionPortError('REMOTE_NOT_FOUND', 'No repository here yet.');
        }
        return [];
      },
    }));
    for (const key of [first, second]) {
      // oxlint-disable-next-line no-await-in-loop -- two directories, written in turn.
      await fixture.service.createRootedFileSystem(`/projects/${key}`).writeFile('main.scad', `// ${key}`);
    }
    const connect = async (workingCopyId: WorkingCopyId): Promise<Client> => {
      const channel = new MessageChannel();
      fixture.registry.connect(channel.port1, { workingCopyId, projectId });
      const frames: WorkerRevisionResponse[] = [];
      channel.port2.addEventListener('message', ({ data }: MessageEvent<WorkerRevisionResponse>) => {
        frames.push(data);
      });
      channel.port2.start();
      channel.port2.postMessage({ command: 'setActor', actor: { kind: 'user', id: 'usr_page', name: 'Page Person' } });
      await settle();
      return {
        port: channel.port2,
        frames,
        send: (request) => {
          channel.port2.postMessage(request);
        },
        settle: async () => settle(),
      };
    };
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ method: init?.method ?? 'GET', url: input instanceof Request ? input.url : input.toString() });
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;

    try {
      const one = await connect(first);
      const two = await connect(second);
      expect(fixture.registry.openProjectIds().toSorted()).toEqual([first, second].toSorted());
      const live = async (key: WorkingCopyId) => {
        const root = await fixture.root(key);
        return root.status();
      };
      await expect(live(first)).resolves.toMatchObject({ checkoutRoot: `/projects/${first}` });
      await expect(live(second)).resolves.toMatchObject({ checkoutRoot: `/projects/${second}` });

      two.send({ command: 'remoteCredential', apiBaseUrl: 'https://api.test' });
      two.send({ command: 'connectRemote', kind: 'tau' });
      await two.settle();

      /* I5: the copy's key never reaches the cloud; the project id names the repository and the registration. */
      expect(requests.filter((request) => request.method === 'PUT').map((request) => request.url)).toEqual([
        `https://api.test/v1/projects/${projectId}`,
      ]);
      /* Asked by the recorded remote's name, which is the project's repository. */
      expect([...new Set(advertised)]).toEqual(['tau']);
      await expect(live(second)).resolves.toMatchObject({
        remote: { url: `https://api.test/v1/git/${projectId}.git` },
      });
      expect(requests.some((request) => request.url.includes(first) || request.url.includes(second))).toBe(false);
      /* The other copy's root saw none of it. */
      await expect(live(first)).resolves.toMatchObject({ remote: { phase: 'none' } });
      expect(one.frames.filter((frame) => frame.type === 'error')).toEqual([]);
    } finally {
      globalThis.fetch = original;
    }
  });

  /* Project identity W4 (OQ19): the page's hold flag reaches the root, which holds the copy at its first open. */
  it('should hold a copy the page connects as a detected byte copy, and refuse its cloud connect (I13)', async () => {
    const projectId = testProjectId('proj_W4WorkerHeldAAAAAAAAA');
    const key = workingCopyIdSchema.parse('wc_W4WorkerHeldCopyAAAAA');
    const fixture = harness([key]);
    await fixture.service.createRootedFileSystem(`/projects/${key}`).writeFile('main.scad', 'cube(1);');
    const channel = new MessageChannel();
    const frames: WorkerRevisionResponse[] = [];
    channel.port2.addEventListener('message', ({ data }: MessageEvent<WorkerRevisionResponse>) => {
      frames.push(data);
    });
    channel.port2.start();
    fixture.registry.connect(channel.port1, { workingCopyId: key, projectId, cloudHeld: { devices: [] } });
    channel.port2.postMessage({ command: 'setActor', actor: { kind: 'user', id: 'usr_page', name: 'Page Person' } });
    channel.port2.postMessage({ command: 'remoteCredential', apiBaseUrl: 'https://api.test' });
    await settle();

    await vi.waitFor(async () => {
      await expect(fixture.service.exists(`/projects/${key}/.git/tau-cloud-hold.json`)).resolves.toBe(true);
    });
    const root = await fixture.root(key);
    const fetched = vi.fn();
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => {
      fetched();
      return new Response('{}', { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    try {
      channel.port2.postMessage({ command: 'connectRemote', kind: 'tau' });
      await settle();
      await vi.waitFor(() => {
        expect(root.status().remote).not.toMatchObject({ phase: 'connected' });
      });
      expect(fetched).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = original;
    }
  });

  /* Project identity W4 (I13): the GeoSpec candidate transport reaches the cloud too, so a held copy refuses it. */
  it('should refuse a GeoSpec candidate fetch of a copy held after it connected, before any request (I13)', async () => {
    const projectId = testProjectId('proj_W4WorkerCandidateAAAA');
    const key = workingCopyIdSchema.parse('wc_W4WorkerCandidateAAAA');
    const registered: string[] = [];
    const candidateCalls = vi.fn();
    const fixture: Harness = harness(
      [key],
      (port) => ({
        ...port,
        listRemoteRefs: async () => {
          if (registered.length === 0) {
            throw new RevisionPortError('REMOTE_NOT_FOUND', 'No repository here yet.');
          }
          return [];
        },
      }),
      {
        createCandidatePort: () => {
          const store = createIsomorphicGitRevisionPort({
            filesystem: fixture.service.createRootedFileSystem(`/projects/${key}`, undefined, { placeholders: 'raw' }),
          });
          return {
            ...store,
            listRemoteRefs: async () => {
              candidateCalls('listRemoteRefs');
              return [];
            },
            fetch: async () => {
              candidateCalls('fetch');
              return { refs: [] };
            },
          };
        },
      },
    );
    await fixture.service.createRootedFileSystem(`/projects/${key}`).writeFile('main.scad', 'cube(1);');
    const consent = vi
      .spyOn(IndexedDbStorageProvider.prototype, 'getProjectLibraryState')
      .mockResolvedValue({ syncGeoSpecCandidates: true } as Awaited<
        ReturnType<IndexedDbStorageProvider['getProjectLibraryState']>
      >);
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        registered.push(input instanceof Request ? input.url : input.toString());
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    try {
      const channel = new MessageChannel();
      fixture.registry.connect(channel.port1, { workingCopyId: key, projectId });
      channel.port2.start();
      channel.port2.postMessage({ command: 'setActor', actor: { kind: 'user', id: 'usr_page', name: 'Page Person' } });
      channel.port2.postMessage({ command: 'remoteCredential', apiBaseUrl: 'https://api.test' });
      channel.port2.postMessage({ command: 'connectRemote', kind: 'tau' });
      await settle();
      const root = await fixture.root(key);
      await vi.waitFor(() => {
        expect(root.status().remote).toMatchObject({ phase: 'connected' });
      });
      /* Another client on the folder found it a byte copy and recorded the hold. */
      await fixture.service
        .createRootedFileSystem(`/projects/${key}`)
        .writeFile('.git/tau-cloud-hold.json', JSON.stringify({ version: 1 }));

      await expect(root.fetchGeoSpecCandidates()).rejects.toMatchObject({ code: 'CLOUD_HELD' });
      expect(candidateCalls).not.toHaveBeenCalled();
      expect(consent).toHaveBeenCalled();
    } finally {
      globalThis.fetch = original;
      consent.mockRestore();
    }
  });

  /* Project identity W9: the status says a copy is held, and the person's Keep in sync over the port ends the hold. */
  it('should say a copy is held in its status and end the hold when the page asks to keep it in sync (OQ1)', async () => {
    const projectId = testProjectId('proj_W9WorkerKeepAAAAAAAAA');
    const key = workingCopyIdSchema.parse('wc_W9WorkerKeepCopyAAAAA');
    const fixture = harness([key]);
    await fixture.service.createRootedFileSystem(`/projects/${key}`).writeFile('main.scad', 'cube(1);');
    const channel = new MessageChannel();
    const frames: WorkerRevisionResponse[] = [];
    channel.port2.addEventListener('message', ({ data }: MessageEvent<WorkerRevisionResponse>) => {
      frames.push(data);
    });
    channel.port2.start();
    fixture.registry.connect(channel.port1, { workingCopyId: key, projectId, cloudHeld: { devices: [] } });
    channel.port2.postMessage({ command: 'setActor', actor: { kind: 'user', id: 'usr_page', name: 'Page Person' } });
    await settle();
    const root = await fixture.root(key);
    await vi.waitFor(() => {
      expect(root.status().held).toBe(true);
    });

    channel.port2.postMessage({ command: 'keepInSync', id: 901 });

    await vi.waitFor(() => {
      expect(frames).toContainEqual({ type: 'result', id: 901, result: { kind: 'chosen' } });
    });
    expect(root.status().held).toBeUndefined();
    await expect(fixture.service.exists(`/projects/${key}/.git/tau-cloud-hold.json`)).resolves.toBe(false);
  });

  /* W9: another client of the shared folder held the copy after its open here; the refused call says so in the status. */
  it('should say a copy is held once a cloud call is refused because another client held it since (W9)', async () => {
    const projectId = testProjectId('proj_W9WorkerLaterAAAAAAAA');
    const key = workingCopyIdSchema.parse('wc_W9WorkerLaterCopyAAAA');
    const fixture = harness([key]);
    await fixture.service.createRootedFileSystem(`/projects/${key}`).writeFile('main.scad', 'cube(1);');
    const channel = new MessageChannel();
    fixture.registry.connect(channel.port1, { workingCopyId: key, projectId });
    channel.port2.start();
    channel.port2.postMessage({ command: 'setActor', actor: { kind: 'user', id: 'usr_page', name: 'Page Person' } });
    channel.port2.postMessage({ command: 'remoteCredential', apiBaseUrl: 'https://api.test' });
    await settle();
    const root = await fixture.root(key);
    await vi.waitFor(() => {
      expect(root.status().checkoutId).toBeDefined();
    });
    expect(root.status().held).toBeUndefined();
    await fixture.service.writeFile(`/projects/${key}/.git/tau-cloud-hold.json`, JSON.stringify({ version: 1 }));

    channel.port2.postMessage({ command: 'connectRemote', kind: 'tau' });

    await vi.waitFor(() => {
      expect(root.status().held).toBe(true);
    });
  });

  /* W9: the page writes the identity the worker answers, so a retried separation converges on one project. */
  it('should answer the project an earlier separation named when the page separates the copy again (W9)', async () => {
    const projectId = testProjectId('proj_W9WorkerSplitAAAAAAAA');
    const key = workingCopyIdSchema.parse('wc_W9WorkerSplitCopyAAAA');
    const fixture = harness([key]);
    await fixture.service.createRootedFileSystem(`/projects/${key}`).writeFile('main.scad', 'cube(1);');
    const channel = new MessageChannel();
    const frames: WorkerRevisionResponse[] = [];
    channel.port2.addEventListener('message', ({ data }: MessageEvent<WorkerRevisionResponse>) => {
      frames.push(data);
    });
    channel.port2.start();
    fixture.registry.connect(channel.port1, { workingCopyId: key, projectId, cloudHeld: { devices: [] } });
    channel.port2.postMessage({ command: 'setActor', actor: { kind: 'user', id: 'usr_page', name: 'Page Person' } });
    await settle();
    const first = testProjectId('proj_W9WorkerFirstAAAAAAAA');

    channel.port2.postMessage({ command: 'separateCopy', projectId: first, id: 911 });
    await vi.waitFor(() => {
      expect(frames).toContainEqual({ type: 'result', id: 911, result: { kind: 'separated', projectId: first } });
    });
    channel.port2.postMessage({
      command: 'separateCopy',
      projectId: testProjectId('proj_W9WorkerRetryAAAAAAAA'),
      id: 912,
    });

    await vi.waitFor(() => {
      expect(frames).toContainEqual({ type: 'result', id: 912, result: { kind: 'separated', projectId: first } });
    });
  });

  /* W9 (OQ6): the page offers Reconnect only while a listing keeps linked-checkout records unavailable. */
  it('should carry the count of unavailable linked-checkout records in the status after a listing (W9)', async () => {
    const projectId = testProjectId('proj_W9WorkerTreesAAAAAAAA');
    const key = workingCopyIdSchema.parse('wc_W9WorkerTreesCopyAAAA');
    let unavailable = 2;
    const fixture = harness([key], (port) => ({ ...port, unavailableCheckouts: async () => unavailable }));
    await fixture.service.createRootedFileSystem(`/projects/${key}`).writeFile('main.scad', 'cube(1);');
    const channel = new MessageChannel();
    const frames: WorkerRevisionResponse[] = [];
    channel.port2.addEventListener('message', ({ data }: MessageEvent<WorkerRevisionResponse>) => {
      frames.push(data);
    });
    channel.port2.start();
    fixture.registry.connect(channel.port1, { workingCopyId: key, projectId });
    channel.port2.postMessage({ command: 'setActor', actor: { kind: 'user', id: 'usr_page', name: 'Page Person' } });
    await settle();
    const root = await fixture.root(key);
    await vi.waitFor(() => {
      expect(root.status().unavailableCheckouts).toBe(2);
    });

    unavailable = 0;
    channel.port2.postMessage({ command: 'reconnectCheckouts', id: 921 });

    await vi.waitFor(() => {
      expect(root.status().unavailableCheckouts).toBeUndefined();
    });
    /* W9 review: the answer says what the Reconnect came to, here none left unavailable. */
    await vi.waitFor(() => {
      expect(frames).toContainEqual({
        type: 'result',
        id: 921,
        result: { kind: 'reconnected', reconnected: 0, remaining: 0 },
      });
    });
  });

  /* Project identity W4 (I13): a compare reads trees that may fetch a large object from the cloud, so a held copy refuses it. */
  it('should refuse a compare of a copy held after it connected, before any tree is read (I13)', async () => {
    const projectId = testProjectId('proj_W4WorkerCompareAAAAAA');
    const key = workingCopyIdSchema.parse('wc_W4WorkerCompareAAAAAA');
    const registered: string[] = [];
    const treeReads = vi.fn();
    let store: RevisionPort | undefined;
    const fixture: Harness = harness([key], (port) => {
      store = port;
      return {
        ...port,
        listRemoteRefs: async () => {
          if (registered.length === 0) {
            throw new RevisionPortError('REMOTE_NOT_FOUND', 'No repository here yet.');
          }
          return [];
        },
        readTree: async (...args: Parameters<RevisionPort['readTree']>) => {
          treeReads(args[1]);
          return port.readTree(...args);
        },
      };
    });
    await fixture.service.createRootedFileSystem(`/projects/${key}`).writeFile('main.scad', 'cube(1);');
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        registered.push(input instanceof Request ? input.url : input.toString());
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    try {
      const channel = new MessageChannel();
      fixture.registry.connect(channel.port1, { workingCopyId: key, projectId });
      channel.port2.start();
      channel.port2.postMessage({ command: 'setActor', actor: { kind: 'user', id: 'usr_page', name: 'Page Person' } });
      channel.port2.postMessage({ command: 'remoteCredential', apiBaseUrl: 'https://api.test' });
      channel.port2.postMessage({ command: 'connectRemote', kind: 'tau' });
      await settle();
      const root = await fixture.root(key);
      await vi.waitFor(() => {
        expect(root.status().remote).toMatchObject({ phase: 'connected' });
      });
      const record = async (content: string, parents: readonly string[]) =>
        store!.writeRevision({
          tree: new ImmutableRevisionTree([['main.scad', new TextEncoder().encode(content)]]),
          parents: parents.map((parent) => revisionId(parent)),
          provenance: {
            source: 'user',
            actor: { kind: 'user', id: 'usr_page' },
            capture: 'save',
            via: 'browser',
            createdAt: 1,
          },
          summary: { generated: 'Saved' },
        });
      const base = await record('cube(2);', []);
      /* A revision with a parent: the compare reads both sides. */
      const recorded = await record('cube(3);', [base.commitId]);
      const head = recorded.commitId;
      /* Another client on the folder found it a byte copy and recorded the hold. */
      await fixture.service
        .createRootedFileSystem(`/projects/${key}`)
        .writeFile('.git/tau-cloud-hold.json', JSON.stringify({ version: 1 }));
      await settle();
      treeReads.mockClear();

      await expect(root.compare(head, 'main.scad')).rejects.toMatchObject({ code: 'CLOUD_HELD' });
      await expect(root.compare(head, 'main.scad', { against: 'checkout' })).rejects.toMatchObject({
        code: 'CLOUD_HELD',
      });
      expect(treeReads).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = original;
    }
  });

  /*
   * A cold Tau Cloud open reads the checkout before the page attaches its remote: no remote, no head, so complete. The
   * attach makes its tree unknown again, so nothing that waits on the entry closure (the chats, and the chat the focused
   * chat's ensure would make) opens on that completeness while the remote's tree is still to come (I7, SP2h).
   */
  it('should not carry a no-remote project’s completeness across a Tau Cloud remote attach (I7)', async () => {
    /* Tau Cloud holds a tree for the project, which this open has not fetched yet. */
    let advertised = [{ name: 'refs/heads/main', head: revisionId('a'.repeat(40)) }];
    let releaseFetch: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const fixture = harness([cloudAlpha], (port) => ({
      ...port,
      listRemoteRefs: async () => advertised,
      fetch: async () => {
        await held;
        return { refs: [] };
      },
    }));
    const alpha = await fixture.open(cloudAlpha);
    const statuses = (): RevisionStatusFrame[] =>
      alpha.frames.flatMap((frame) => (frame.type === 'status' ? [frame.status] : []));
    expect(statuses().at(-1)).toMatchObject({ remote: { phase: 'none' }, readiness: 'filled' });
    expect(statuses().at(-1)?.headRevisionId).toBeUndefined();
    const before = statuses().length;
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    ) as unknown as typeof globalThis.fetch;

    try {
      alpha.send({ command: 'remoteCredential', apiBaseUrl: 'https://api.test' });
      alpha.send({ command: 'connectRemote', kind: 'tau' });
      await vi.waitFor(() => {
        expect(statuses().at(-1)?.remote.kind).toBe('tau');
      });
      await alpha.settle();
      const attached = statuses().slice(before);
      for (const status of attached) {
        expect(status.readiness).not.toBe('filled');
        expect(mayCreateChat(status, true, true)).toBe(false);
      }
      expect(attached.at(-1)?.readiness).toBe('connected');

      /* The remote turns out to hold nothing: the open applies that, and the project is complete again. */
      advertised = [];
      releaseFetch?.();
      await vi.waitFor(() => {
        expect(statuses().at(-1)).toMatchObject({ remote: { kind: 'tau', phase: 'connected' }, readiness: 'filled' });
      });
    } finally {
      releaseFetch?.();
      globalThis.fetch = original;
    }
  });

  /* B4c: a GitHub linked import configures its GitHub remote; registering that project names it GitHub-linked. */
  it('should register a GitHub-linked project with the GitHub origin (B4c)', async () => {
    const bodies: Array<BodyInit | undefined> = [];
    let registered = false;
    const fixture = harness([cloudAlpha], (port) => ({
      ...port,
      listRemotes: async (): Promise<readonly Remote[]> => [
        ...(await port.listRemotes()),
        {
          name: 'github-3',
          url: 'https://github.com/octo/design.git',
          kind: 'git',
          provider: 'github',
          repositoryId: githubRepositoryIdSchema.parse('3'),
          fetchOnly: false,
        },
      ],
      listRemoteRefs: async () => {
        if (!registered) {
          throw new RevisionPortError('REMOTE_NOT_FOUND', 'No repository here yet.');
        }
        return [];
      },
    }));
    await fixture.service
      .createRootedFileSystem(`/projects/${cloudAlpha}`)
      .writeFile('tau.json', JSON.stringify({ name: 'Alpha project' }));
    const alpha = await fixture.open(cloudAlpha);
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        registered = true;
        bodies.push(init.body ?? undefined);
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;

    try {
      alpha.send({ command: 'remoteCredential', apiBaseUrl: 'https://api.test' });
      alpha.send({ command: 'connectRemote', kind: 'tau' });
      await alpha.settle();

      expect(bodies).toEqual([JSON.stringify({ name: 'Alpha project', origin: 'github' })]);
    } finally {
      globalThis.fetch = original;
    }
  });

  /* ID9d: the worker parses a connect's repository id. A value that is not a GitHub repository id never reaches the
   * port, and the remote refuses the GitHub connect exactly as it did when the port read the text. */
  it('should leave out a repository id that is not decimal, so the remote refuses the GitHub connect', async () => {
    const asked: Array<Parameters<RevisionPort['setRemote']>[0]> = [];
    const fixture = harness([alphaKey], (port) => ({
      ...port,
      setRemote: async (input) => {
        asked.push(input);
        await port.setRemote(input);
      },
    }));
    const alpha = await fixture.open(alphaKey);
    const statuses = (): RevisionStatusFrame[] =>
      alpha.frames.flatMap((frame) => (frame.type === 'status' ? [frame.status] : []));

    /* Text on the wire, as a page that never parsed it would post. */
    alpha.port.postMessage({
      command: 'connectRemote',
      kind: 'git',
      url: 'https://git.example.invalid/owner/repository.git',
      provider: 'github',
      repositoryId: 'ghe-abc',
    });

    await vi.waitFor(() => {
      expect(statuses().at(-1)?.remote).toMatchObject({ error: 'A GitHub remote requires a decimal repository id.' });
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).not.toHaveProperty('repositoryId');
  });

  /* W4c: History holds one page, so an older row, a turn's card and ahead/behind are asked of the port by id. */
  it('should answer one older revision by id and how far two heads have gone apart', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const [head, older] = await root.log();

    alpha.send({ command: 'log', id: 31, from: older!.revisionId, limit: 1 });
    alpha.send({ command: 'divergence', id: 32, head: head!.revisionId, base: older!.revisionId });
    await vi.waitFor(() => {
      expect(alpha.frames.filter((frame) => frame.type === 'result' && frame.id >= 31)).toHaveLength(2);
    });

    expect(alpha.frames.find((frame) => frame.type === 'result' && frame.id === 31)).toMatchObject({
      result: {
        kind: 'log',
        rows: [{ revisionId: older!.revisionId, revisionNumber: older!.revisionNumber, treeId: older!.treeId }],
      },
    });
    expect(alpha.frames.find((frame) => frame.type === 'result' && frame.id === 32)).toMatchObject({
      result: { kind: 'divergence', divergence: { ahead: 1, behind: 0 } },
    });
  });

  /* W1b: a History row's Publish names the revision it was opened on, not the head. */
  it('should name the revision a Publish was opened on, not the branch head', async () => {
    const fixture = harness([cloudAlpha]);
    const project = fixture.service.createRootedFileSystem(`/projects/${cloudAlpha}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(cloudAlpha);
    const root = await fixture.root(cloudAlpha);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const [, older] = await root.log();
    const original = globalThis.fetch;
    /* No cloud here: the push is refused, after the name is already on the revision. */
    globalThis.fetch = vi.fn(async () => new Response('', { status: 503 })) as unknown as typeof globalThis.fetch;

    try {
      alpha.send({
        command: 'publishProject',
        tag: 'v1',
        revisionId: older!.revisionId,
        apiBaseUrl: 'https://api.test',
      });
      alpha.send({
        command: 'confirmPublish',
        draft: { tag: 'v1', projectName: 'alpha', entryPath: 'main.scad', visibility: 'public' },
      });
      await vi.waitFor(
        async () => {
          const rows = await root.log();
          expect(rows.map((row) => row.tags)).toEqual([[], ['v1']]);
        },
        { timeout: 10_000 },
      );
    } finally {
      globalThis.fetch = original;
    }
  }, 20_000);

  /* ID3: a command answers nothing, so a revision id that is not one is dropped with a warning, never thrown unheard. */
  it('should drop a command naming a value that is not a revision id, with a warning', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    await project.writeFile('main.scad', 'cube(30);');
    const before = await root.log();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      alpha.port.postMessage({ command: 'restore', revisionId: '-x' });
      alpha.port.postMessage({ command: 'undoMerge', revisionId: 'a b', before: 'c' });
      alpha.port.postMessage({ command: 'finishResolution', revisionId: '' });
      alpha.port.postMessage({ command: 'publishProject', revisionId: '../head', apiBaseUrl: 'https://api.test' });
      await vi.waitFor(() => {
        expect(warn).toHaveBeenCalledTimes(4);
      });
      for (const [index, command] of ['restore', 'undoMerge', 'finishResolution', 'publishProject'].entries()) {
        expect(warn).toHaveBeenNthCalledWith(
          index + 1,
          `[revisions] the ${command} command names no revision id, so it is dropped`,
        );
      }
      await settle(10);
      expect(await root.log()).toEqual(before);
      expect(await project.readFile('main.scad', 'utf8')).toBe('cube(30);');
    } finally {
      warn.mockRestore();
    }
  });

  /* ID3: a checkout id or branch name that is not one is refused to the page, by a command's toast and a request's error. */
  it('should refuse a command or request naming a value that is not a checkout or branch', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    await vi.waitFor(() => {
      expect(root.status().checkoutId).toBeDefined();
    });
    const before = root.status();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      alpha.send({ command: 'switch', branch: 'my branch' });
      alpha.send({ command: 'mergeBranch', branch: 'a..b' });
      alpha.send({ command: 'renameBranch', branch: 'main~1', name: 'other' });
      alpha.port.postMessage({ command: 'discardBranch', branch: 'main', checkoutId: '../outside' });
      alpha.port.postMessage({ command: 'pinTo', checkoutId: 'a b' });
      await vi.waitFor(() => {
        expect(warn).toHaveBeenCalledTimes(5);
      });
      expect(warn.mock.calls.map((call) => String(call[0]))).toStrictEqual([
        '[revisions] the switch command names no branch, so it is refused',
        '[revisions] the mergeBranch command names no branch, so it is refused',
        '[revisions] the renameBranch command names no branch, so it is refused',
        '[revisions] the discardBranch command names no checkout id, so it is refused',
        '[revisions] the pinTo command names no checkout id, so it is refused',
      ]);
      /* No click silently does nothing: each is answered on the toast channel a refused branch verb answers on. */
      await vi.waitFor(() => {
        expect(alpha.frames.filter((frame) => frame.type === 'toast')).toHaveLength(5);
      });
      expect(
        alpha.frames.flatMap((frame) =>
          frame.type === 'toast' && frame.toast.type === 'error'
            ? [[frame.toast.subject, frame.toast.operation, frame.toast.branch, frame.toast.code]]
            : [],
        ),
      ).toStrictEqual([
        ['branch', 'switch', 'my branch', 'BRANCH_NAME_INVALID'],
        ['branch', 'merge', 'a..b', 'BRANCH_NAME_INVALID'],
        ['branch', 'rename', 'main~1', 'BRANCH_NAME_INVALID'],
        ['branch', 'discard', 'main', 'INVALID_REVISION_REQUEST'],
        ['branch', undefined, undefined, 'INVALID_REVISION_REQUEST'],
      ]);
      alpha.port.postMessage({ command: 'readContent', id: 81, checkoutId: '../outside', path: 'main.scad' });
      alpha.port.postMessage({ command: 'materialize', id: 82, checkoutId: 'a b', paths: ['main.scad'] });
      alpha.send({ command: 'log', id: 83, branch: 'my branch' });
      await vi.waitFor(() => {
        expect(alpha.frames.filter((frame) => 'id' in frame && [81, 82, 83].includes(frame.id))).toHaveLength(3);
      });
      for (const id of [81, 82, 83]) {
        expect(alpha.frames.find((frame) => 'id' in frame && frame.id === id)).toMatchObject({
          type: 'error',
          code: 'INVALID_REVISION_REQUEST',
        });
      }
      await settle(10);
      expect(root.status()).toMatchObject({ checkoutId: before.checkoutId, line: before.line });
    } finally {
      warn.mockRestore();
    }
  });

  /* An empty revision on Publish reads as none, as the host's `publishProject` reads it: the head is published. */
  it('should publish the head for a Publish naming an empty revision', async () => {
    const fixture = harness([cloudAlpha]);
    const project = fixture.service.createRootedFileSystem(`/projects/${cloudAlpha}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(cloudAlpha);
    const root = await fixture.root(cloudAlpha);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 503 }));

    try {
      alpha.port.postMessage({ command: 'publishProject', tag: 'v1', revisionId: '', apiBaseUrl: 'https://api.test' });
      alpha.send({
        command: 'confirmPublish',
        draft: { tag: 'v1', projectName: 'alpha', entryPath: 'main.scad', visibility: 'public' },
      });
      await vi.waitFor(
        async () => {
          const rows = await root.log();
          expect(rows.map((row) => row.tags)).toEqual([['v1'], []]);
        },
        { timeout: 10_000 },
      );
    } finally {
      fetchSpy.mockRestore();
    }
  }, 20_000);

  /* Stable cloud link P6: the Share pane publishes with no name, and the worker names it in this locale. */
  it('should name an auto-named publish nobody named, as the host does', async () => {
    const fixture = harness([cloudAlpha]);
    const project = fixture.service.createRootedFileSystem(`/projects/${cloudAlpha}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(cloudAlpha);
    const root = await fixture.root(cloudAlpha);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 503 }));

    try {
      alpha.send({ command: 'publishProject', apiBaseUrl: 'https://api.test' });
      alpha.send({
        command: 'confirmPublish',
        draft: { tag: '', isAutoNamed: true, projectName: 'alpha', entryPath: 'main.scad' },
      });
      await vi.waitFor(
        async () => {
          const [head] = await root.log();
          expect(head?.tags).toEqual([autoVersionName(new Date())]);
        },
        { timeout: 10_000 },
      );
    } finally {
      fetchSpy.mockRestore();
    }
  }, 20_000);

  it('should name an auto-named publish whose draft arrives with no name at all', async () => {
    const fixture = harness([cloudAlpha]);
    const project = fixture.service.createRootedFileSystem(`/projects/${cloudAlpha}`);
    await project.writeFile('main.scad', 'cube(10);');
    const alpha = await fixture.open(cloudAlpha);
    const root = await fixture.root(cloudAlpha);
    const session = await root.placementSession();
    await place(session, turnKey(1));
    await project.writeFile('main.scad', 'cube(20);');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 503 }));

    try {
      alpha.send({ command: 'publishProject', apiBaseUrl: 'https://api.test' });
      /* A page's draft is not validated on the way to the worker: one that lost its `tag` still arrives. */
      const { tag: _tag, ...untagged }: PublishDraft = {
        tag: '',
        isAutoNamed: true,
        projectName: 'alpha',
        entryPath: 'main.scad',
      };
      /* One narrowing cast, not a double one: the command's type requires the `tag` this draft lacks. */
      alpha.send({ command: 'confirmPublish', draft: untagged as PublishDraft });
      await vi.waitFor(
        async () => {
          const [head] = await root.log();
          expect(head?.tags).toEqual([autoVersionName(new Date())]);
        },
        { timeout: 10_000 },
      );
    } finally {
      fetchSpy.mockRestore();
    }
  }, 20_000);
});

/* Branded ids ID2 (OQ-B5): a fetch can write a chat another device stored under an id the chat id kind refuses. */
describe('the chats a fetch projected', () => {
  it('should announce every fetch that wrote chats, naming only the ids the chat id kind admits', async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.ts', 'first');
    await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const projected: Array<readonly ChatId[]> = [];
    root.subscribeEvents((event) => {
      if (event.type === 'chats.projected') {
        projected.push(event.chatIds);
      }
    });
    const options = actorOptions.findLast((entry) => entry.projectId === alphaKey);

    expect(options?.onChatsProjected).toBeTypeOf('function');
    options?.onChatsProjected?.(['chat/legacy']);
    options?.onChatsProjected?.(['chat/legacy', 'chat_remote']);

    /* A fetch of only refused ids is still announced, so the page rereads the listing that shows those chats. */
    expect(projected).toEqual([[], ['chat_remote']]);
  });
});

describe('the placement session (W8 TS-S5)', () => {
  type Served = { session: TurnPlacementAdapter<FileSystemBridgeConnection>; close: () => void };
  const placementHarness = (extra: { onCreatePort?: () => void } = {}) => {
    const served: Served[] = [];
    const fixture = harness([alphaKey], (port) => port, {
      ...extra,
      servePlacement: ({ session }) => {
        let closed = (): void => undefined;
        served.push({
          session,
          close: () => {
            closed();
          },
        });
        return {
          onClose: (handler) => {
            closed = handler;
          },
        };
      },
    });
    return { fixture, served };
  };
  const key = { chatId: testChatId('chat-1'), turnId: testTurnId('turn-1'), runId: testRunId('run-1'), attempt: 1 };

  it('should keep a project root open while a placement session is live with no page port', async () => {
    const { fixture, served } = placementHarness();
    const page = await fixture.open(alphaKey);
    fixture.registry.connectPlacement(new MessageChannel().port1, alphaRoute);
    await settle();
    const root = await fixture.root(alphaKey);

    page.send({ command: 'close' });
    await settle();

    expect(served).toHaveLength(1);
    expect(root.inspect().status).toBe('active');

    served[0]!.close();
    /* The release records a close cut and waits for the operation log's last append, so the registry lets go
     * after the root stops: waited on, not counted in event-loop turns (W2c a1b). */
    await vi.waitFor(() => {
      expect(root.inspect()).toMatchObject({ status: 'stopped', children: [] });
    });
    await vi.waitFor(() => {
      expect(fixture.registry.openProjectIds()).toEqual([]);
    });
  });

  it('should answer admit with the clock frozen', async () => {
    const { fixture, served } = placementHarness();
    await fixture.open(alphaKey);
    fixture.registry.connectPlacement(new MessageChannel().port1, alphaRoute);
    await settle();
    /* No timer fires from here on: an answer that only a bound could give never comes (B1). */
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });

    const answer = await served[0]!.session
      .admit({ requestId: exampleId(placementRequestIdSchema, 'admit:run-1:1'), key })
      .finally(() => {
        vi.useRealTimers();
      });

    expect(answer).toMatchObject({
      requestId: exampleId(placementRequestIdSchema, 'admit:run-1:1'),
      status: 'applied',
      placement: { mode: 'direct' },
    });
  });

  it('should revoke the tool port when complete is answered', async () => {
    const { fixture, served } = placementHarness();
    await fixture.open(alphaKey);
    fixture.registry.connectPlacement(new MessageChannel().port1, alphaRoute);
    await settle();
    const { session } = served[0]!;
    const admitted = await session.admit({ requestId: exampleId(placementRequestIdSchema, 'admit:run-1:1'), key });
    if (admitted.status === 'refused') {
      throw new Error(admitted.message);
    }
    const tools = createFileSystemBridgeProxy(admitted.placement.tools);
    await tools.writeFile('main.ts', 'export const size = 2;\n');

    const completed = await session.complete({
      requestId: exampleId(placementRequestIdSchema, 'complete:run-1:1'),
      key,
      cut: true,
    });

    expect(completed).toEqual({
      requestId: exampleId(placementRequestIdSchema, 'complete:run-1:1'),
      status: 'applied',
    });
    await expect(tools.writeFile('late.ts', 'export const late = true;\n')).rejects.toThrow(/no longer be changed/u);
  });

  it("should not start the root's opening pull before the page's credential frame when the placement session is brokered first", async () => {
    let ports = 0;
    const { fixture, served } = placementHarness({
      onCreatePort: () => {
        ports += 1;
      },
    });

    fixture.registry.connectPlacement(new MessageChannel().port1, alphaRoute);
    await settle();

    expect(ports).toBe(0);
    expect(fixture.registry.openProjectIds()).toEqual([]);

    await fixture.open(alphaKey);
    await settle();

    expect(ports).toBe(1);
    expect(served).toHaveLength(1);
  });
});

describe('the revisions reader port (W6.r1 finding 9)', () => {
  /** The resident agent host's revisions port, as the worker hands it to `connectReader`. */
  const reader = (fixture: Harness, projectId: WorkingCopyId) => {
    const channel = new MessageChannel();
    let closed = false;
    const frames: WorkerRevisionResponse[] = [];
    channel.port2.addEventListener('message', ({ data }: MessageEvent<WorkerRevisionResponse>) => {
      frames.push(data);
    });
    channel.port2.addEventListener('close', () => {
      closed = true;
    });
    channel.port2.start();
    fixture.registry.connectReader(channel.port1, projectId);
    return {
      frames,
      closed: () => closed,
      send: (request: WorkerRevisionRequest) => {
        channel.port2.postMessage(request);
      },
    };
  };

  it("should close the root and take the close cut when the page's port closes with a reader connected", async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const page = await fixture.open(alphaKey);
    await settle(20);
    const agent = reader(fixture, alphaRoute);
    await settle();
    const root = await fixture.root(alphaKey);
    const before = await root.log();
    await project.writeFile('main.scad', 'cube(20);');
    fixture.announce(alphaKey, ['main.scad']);

    page.send({ command: 'close', id: 9 });
    await settle(60);

    expect(page.frames).toContainEqual({ type: 'result', id: 9, result: { kind: 'closed' } });
    expect(root.inspect()).toMatchObject({ status: 'stopped', children: [] });
    expect(fixture.registry.openProjectIds()).toEqual([]);
    const after = await root.log();
    expect(after.length).toBeGreaterThan(before.length);
    expect(agent.closed()).toBe(true);
  });

  it('should refuse a reader for a project that is not open, and open no root for it', async () => {
    let ports = 0;
    const fixture = harness([alphaKey], (port) => port, {
      onCreatePort: () => {
        ports += 1;
      },
    });

    const agent = reader(fixture, alphaRoute);
    await settle();

    expect(agent.closed()).toBe(true);
    expect(ports).toBe(0);
    expect(fixture.registry.openProjectIds()).toEqual([]);
  });

  it("should keep the root open when a reader closes, and never take the page's credential from it", async () => {
    const fixture = harness([alphaKey]);
    const page = await fixture.open(alphaKey);
    const agent = reader(fixture, alphaRoute);
    await settle();
    const root = await fixture.root(alphaKey);

    agent.send({ command: 'remoteCredential', id: 3, apiBaseUrl: 'https://elsewhere.test' });
    agent.send({ command: 'close', id: 4 });
    await settle();

    expect(agent.frames.find((frame) => frame.type === 'error')).toMatchObject({ id: 3 });
    expect(agent.frames).toContainEqual({ type: 'result', id: 4, result: { kind: 'closed' } });
    expect(root.inspect().status).toBe('active');
    expect(page.frames.some((frame) => frame.type === 'status')).toBe(true);
  });

  /* D84: a chat asked to resolve a conflict runs on a checkout that holds only
   * one side; the agent's `revisions` tool must read the other side's text. */
  it("should read both sides of the branch's waiting conflict through the agent's revisions client", async () => {
    const fixture = harness([alphaKey]);
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('main.scad', 'cube(10);');
    const page = await fixture.open(alphaKey);
    page.send({ command: 'setDeviceId', deviceId: hostDeviceIdSchema.parse('tab:one') });
    page.send({ command: 'saveRevision', id: 1, trigger: 'save' });
    await vi.waitFor(() => {
      expect(page.frames.some((frame) => 'id' in frame && frame.id === 1)).toBe(true);
    });
    await project.writeFile('main.scad', 'cube(30);');
    fixture.announce(alphaKey, ['main.scad']);
    page.send({ command: 'saveRevision', id: 2, trigger: 'save' });
    await vi.waitFor(() => {
      expect(page.frames.some((frame) => 'id' in frame && frame.id === 2)).toBe(true);
    });
    page.send({ command: 'recordEditorConflict', id: 3, path: 'main.scad', base: 'cube(10);', mine: 'cube(20);' });
    const root = await fixture.root(alphaKey);
    await vi.waitFor(
      () => {
        expect(root.status().conflicts).toHaveLength(1);
      },
      { timeout: 10_000 },
    );
    const channel = new MessageChannel();
    fixture.registry.connectReader(channel.port1, alphaRoute);
    const client = createPortRevisionsClient(channel.port2);

    const conflict = await client.conflict(undefined);

    /* Ours is the editor's side, labelled by this host's record device. */
    const recorder: unknown = expect.any(String);
    expect(conflict).toEqual({
      revisionId: root.status().conflicts[0]?.revisionId,
      labels: { ours: recorder, theirs: 'main' },
      files: [{ path: 'main.scad', chooseOne: false, base: 'cube(10);', ours: 'cube(20);', theirs: 'cube(30);' }],
    });
    client.close();
  });
});

/*
 * RV-W5b2 N4: the wiring, not the gate alone. The registry's `focus` frame
 * reaches the project's attention and the real stream opens exactly once; a
 * project reopened on a new port streams again once the page re-sends focus
 * (the client does, per port).
 */
describe('the focus frame through the worker registry (RV-W5b2 N4)', () => {
  it('opens exactly one long poll for a focused project, and again after a reconnect re-sends focus', async () => {
    const fixture = harness([alphaKey]);
    const files = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await files.writeFile('tau.json', JSON.stringify({ name: 'Alpha project' }));
    /* A project already connected to Tau Cloud: its store names the `tau` remote. */
    const first = await fixture.open(alphaKey);
    first.send({ command: 'close', id: 1 });
    await first.settle();
    await createIsomorphicGitRevisionPort({ filesystem: files }).setRemote({
      name: 'tau',
      url: 'https://api.test/v1/git/alpha.git',
    });
    const polls = new Set<number>();
    let pollCount = 0;
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      if (!url.pathname.startsWith('/v1/streams/')) {
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.searchParams.get('longPollDuration') === '0') {
        return new Response(JSON.stringify({ nextSequence: 0, events: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      pollCount += 1;
      const id = pollCount;
      polls.add(id);
      /* A long poll the server holds until the reader lets go. */
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          polls.delete(id);
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    }) as unknown as typeof globalThis.fetch;

    try {
      const alpha = await fixture.open(alphaKey);
      alpha.send({ command: 'remoteCredential', apiBaseUrl: 'https://api.test' });
      await alpha.settle();
      expect(polls.size, 'an unfocused project holds no long poll').toBe(0);

      alpha.send({ command: 'focus', focused: true });
      /* The stream opens once the open pull's tail is read, a real-store fetch. */
      await vi.waitFor(
        () => {
          expect(polls.size).toBe(1);
        },
        { timeout: 15_000 },
      );
      alpha.send({ command: 'focus', focused: true });
      await alpha.settle();
      expect(pollCount, 'one stream, not one per frame').toBe(1);

      alpha.send({ command: 'close', id: 7 });
      await vi.waitFor(
        () => {
          expect(polls.size, 'closing the project closes its stream').toBe(0);
        },
        { timeout: 10_000 },
      );

      const reopened = await fixture.open(alphaKey);
      reopened.send({ command: 'remoteCredential', apiBaseUrl: 'https://api.test' });
      reopened.send({ command: 'focus', focused: true });
      await vi.waitFor(
        () => {
          expect(polls.size).toBe(1);
        },
        { timeout: 10_000 },
      );
      expect(pollCount).toBe(2);
    } finally {
      globalThis.fetch = original;
    }
  }, 40_000);
});

/*
 * RV-W5b F12: up to eight live projects on one HTTP/1.1 origin would each hold
 * a 25 s long poll, past the six sockets a browser gives a host. Only the
 * focused project streams; a project that gains focus pulls once its stream's
 * tail is read, and the one that loses it closes its stream.
 */
describe('the revision long poll follows focus (RV-W5b F12)', () => {
  it('holds exactly one stream across N live projects, and a focus change pulls the new project and closes the old stream', () => {
    const projects = ['prj_a', 'prj_b', 'prj_c'];
    const streams = new Map<string, { readonly tail: () => void }>();
    const pulls: string[] = [];
    const attention = new Map(projects.map((projectId) => [projectId, createRemoteAttention()]));
    for (const projectId of projects) {
      /* The scheduler watches once its open pull starts; the stream is the stand-in for the long poll. */
      attention.get(projectId)!.gate(
        (handlers) => {
          streams.set(projectId, { tail: () => handlers.watching?.() });
          return () => {
            streams.delete(projectId);
          };
        },
        {
          moved: () => {
            pulls.push(projectId);
          },
          refused: () => undefined,
        },
      );
    }
    expect([...streams.keys()], 'no project is focused yet').toEqual([]);

    /* The page binds every live project and says which one is focused. */
    for (const projectId of projects) {
      attention.get(projectId)!.setFocused(projectId === 'prj_a');
    }
    expect([...streams.keys()]).toEqual(['prj_a']);
    streams.get('prj_a')!.tail();
    expect(pulls, 'a focused project pulls once its tail is read').toEqual(['prj_a']);

    /* The person switches to prj_c. */
    attention.get('prj_a')!.setFocused(false);
    attention.get('prj_c')!.setFocused(true);
    expect([...streams.keys()], 'the old stream closed; the new one opened').toEqual(['prj_c']);
    expect(pulls, 'no pull before the new stream reads its tail').toEqual(['prj_a']);
    streams.get('prj_c')!.tail();
    expect(pulls).toEqual(['prj_a', 'prj_c']);
  });
});

/*
 * A new project, or a newly selected checkout, settles at `filled` when it holds
 * no large object: no facet, and no further capture, edit or reload needed.
 * Red today (Brain research/new-project-viewer-stuck-downloading-blueprint.md,
 * L1 and L2): readiness stays `materialized`, and the viewer shows "Downloading
 * model files" for a download that does not exist.
 */
describe('readiness settles without a large-object download', () => {
  const seed = async (fixture: Harness) => {
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('tau.json', '{"name":"x","assets":{"main":{"entryPath":"main.ts"}}}');
    await project.writeFile('main.ts', 'a');
    return project;
  };

  /* A checkout the fill has answered for, on a head: the root restarted over an existing revision. */
  const openOnHead = async (fixture: Harness, project: Awaited<ReturnType<typeof seed>>) => {
    const first = await fixture.open(alphaKey);
    const before = await fixture.root(alphaKey);
    const placement = await before.placementSession();
    await place(placement, turnKey(1));
    await project.writeFile('main.ts', 'b');
    await finish(placement, turnKey(1));
    await turnFinalized(first, 'turn-1');
    await settle(20);
    first.send({ command: 'close' });
    await settle(20);
    const alpha = await fixture.open(alphaKey);
    await settle(30);
    return { alpha, root: await fixture.root(alphaKey) };
  };

  it('reaches filled after the first revision of a new project is saved (S1)', async () => {
    const fixture = harness([alphaKey]);
    await seed(fixture);
    await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    await settle(20);
    fixture.announce(alphaKey, ['main.ts']);
    await settle(20);
    await root.saveRevision('save');
    await settle(40);
    expect(root.status().headRevisionId).toBeDefined();
    expect(root.status().largeObjects).toBeUndefined();
    expect(root.status().readiness).toBe('filled');
  }, 30_000);

  it('reaches filled when the first turn of a new project mints its base revision (S2)', async () => {
    const fixture = harness([alphaKey]);
    const project = await seed(fixture);
    const alpha = await fixture.open(alphaKey);
    const root = await fixture.root(alphaKey);
    const session = await root.placementSession();
    await settle(20);
    await place(session, turnKey(1));
    await settle(20);
    expect(root.status().headRevisionId).toBeDefined();
    expect(root.status().largeObjects).toBeUndefined();
    expect(root.status().readiness).toBe('filled');
    await project.writeFile('main.ts', 'b');
    await finish(session, turnKey(1));
    await turnFinalized(alpha, 'turn-1');
    await settle(40);
    expect(root.status().readiness).toBe('filled');
  }, 30_000);

  it('reaches filled on a linked checkout selected after it is created (S5)', async () => {
    const fixture = harness([alphaKey]);
    const project = await seed(fixture);
    const { alpha, root } = await openOnHead(fixture, project);
    expect(root.status().readiness).toBe('filled');
    const linked = await branchOff(alpha, root, 'side');
    alpha.send({ command: 'switch', branch: 'side' });
    await settle(30);
    expect(root.status().checkoutId).toBe(linked.checkoutId);
    expect(root.status().largeObjects).toBeUndefined();
    expect(root.status().readiness).toBe('filled');
  }, 30_000);

  /*
   * L2b: a chat placed on its own branch. Its intent names a branch this device has no checkout for, so the
   * placement opens one (`turn-placement.ts`, XD4 `materialize`), and the page follows the chat onto it.
   */
  it('reaches filled when a chat is placed on its own branch and followed (L2b)', async () => {
    const ports: RevisionPort[] = [];
    const fixture = harness([alphaKey], (port) => {
      ports.push(port);
      return port;
    });
    const project = await seed(fixture);
    const { alpha, root } = await openOnHead(fixture, project);
    expect(root.status().readiness).toBe('filled');
    const head = root.status().headRevisionId ?? '';
    /* A branch recorded without a checkout on this device: one a synced chat names, as another device made it. */
    await ports.at(-1)?.updateRef({ name: 'side', expectedHead: undefined, head: revisionId(head) });
    const session = await root.placementSession();
    const key = turnKey(2);
    const answer = await session.admit({
      requestId: exampleId(placementRequestIdSchema, `admit:${key.runId}:1`),
      key,
      checkoutId: checkoutIdOfBranch('side'),
    });
    if (answer.status === 'refused') {
      expect.fail(answer.message);
    }
    expect(answer.placement.checkoutId).toBe(checkoutIdOfBranch('side'));
    alpha.send({ command: 'followChat', chatId: testChatId(key.chatId) });
    await vi.waitFor(
      () => {
        expect(root.status().checkoutId).toBe(answer.placement.checkoutId);
        expect(root.status().largeObjects).toBeUndefined();
        expect(root.status().readiness).toBe('filled');
      },
      { timeout: 10_000 },
    );
  }, 30_000);

  it('reaches filled when the root starts on an existing revision (S3, control)', async () => {
    const fixture = harness([alphaKey]);
    const project = await seed(fixture);
    const { root } = await openOnHead(fixture, project);
    expect(root.status().readiness).toBe('filled');
  }, 30_000);
});

/*
 * INV (Brain research/new-project-viewer-stuck-downloading-blueprint.md, plan step 4): every write generation of the
 * selected checkout reaches `filled` within a bounded settle, whatever writer created it. One project is driven
 * through every writer in turn: open, save, turn placement, branch create, switch, restore, pull, merge and reload.
 * A writer that puts another revision's tree in the checkout must also be seen to open a new generation (readiness
 * drops below `filled`), so the row cannot pass on a write that never happened.
 */
describe('readiness liveness over every writer (INV)', () => {
  /** The bound one writer's generation has to reach `filled` in. */
  const settleBound = 10_000;

  it('reaches filled after every writer that creates a write generation', async () => {
    /* Listed only from the pull on: a project with a remote and no head waits on its first pull at `connected`. */
    const remote: { listed: boolean; head: string | undefined } = { listed: false, head: undefined };
    const ports: RevisionPort[] = [];
    const observed: RevisionStatusProjection[] = [];
    /* A fetch-only remote whose advertisement the row sets; its fetch lands the tip as the tracking ref. */
    const origin = {
      name: 'origin',
      url: 'https://remote.example.test/alpha.git',
      kind: 'git',
      fetchOnly: true,
    } as const;
    const fixture = harness(
      [alphaKey],
      (port) => {
        ports.push(port);
        return {
          ...port,
          listRemotes: async () => (remote.listed ? [origin] : []),
          listRemoteRefs: async () =>
            remote.head === undefined ? [] : [{ name: 'refs/heads/main', head: revisionId(remote.head) }],
          fetch: async () => {
            if (remote.head === undefined) {
              return { refs: [] };
            }
            const tracking = 'refs/remotes/origin/main';
            const head = revisionId(remote.head);
            await port.updateRef({ name: tracking, expectedHead: await port.readRef(tracking), head });
            return { refs: [{ name: tracking, head }] };
          },
        };
      },
      {
        observeStatus: (_projectId, status) => {
          observed.push(status);
        },
      },
    );
    const project = fixture.service.createRootedFileSystem(`/projects/${alphaKey}`);
    await project.writeFile('tau.json', '{"name":"x","assets":{"main":{"entryPath":"main.ts"}}}');
    await project.writeFile('main.ts', 'a');

    /*
     * Run one writer, then hold the liveness property for the selected checkout: `filled`, with no download, within
     * the bound. `newTree` writers must also have dropped readiness below `filled` since they began.
     */
    let alpha = await fixture.open(alphaKey);
    let root = await fixture.root(alphaKey);
    const writer = async (label: string, write: () => Promise<void>, newTree = false): Promise<void> => {
      const from = observed.length;
      await write();
      await vi.waitFor(
        () => {
          const status = root.status();
          expect(status.readiness, label).toBe('filled');
          expect(status.largeObjects, label).toBeUndefined();
        },
        { timeout: settleBound },
      );
      if (newTree) {
        expect(
          observed.slice(from).some((status) => status.readiness !== 'filled'),
          `${label} opened a new generation`,
        ).toBe(true);
      }
    };

    /* Open: a new project, before its first revision (L1). */
    await writer('open', async () => {
      await settle(20);
    });

    await writer('save', async () => {
      await project.writeFile('main.ts', 'b');
      fixture.announce(alphaKey, ['main.ts']);
      await root.saveRevision('save');
    });
    const saved = root.status().headRevisionId;
    expect(saved).toBeDefined();

    await writer('turn placement', async () => {
      const session = await root.placementSession();
      await place(session, turnKey(1));
      await project.writeFile('main.ts', 'c');
      await finish(session, turnKey(1));
      await turnFinalized(alpha, 'turn-1');
    });

    let side: Readonly<{ checkoutId: string; checkoutRoot: string }> | undefined;
    await writer('branch create', async () => {
      side = await branchOff(alpha, root, 'side');
    });

    await writer('switch', async () => {
      alpha.send({ command: 'switch', branch: 'side' });
      await vi.waitFor(() => {
        expect(root.status().checkoutId).toBe(side?.checkoutId);
      });
    });

    /* Work on the branch, so the merge back has a tree to write. */
    await writer('save on the branch', async () => {
      const files = fixture.service.createRootedFileSystem(side?.checkoutRoot ?? '');
      await files.writeFile('side.ts', 'side');
      fixture.announceAt(side?.checkoutRoot ?? '', ['side.ts']);
      await root.saveRevision('save');
    });

    await writer('switch back', async () => {
      alpha.send({ command: 'switch', branch: 'main' });
      await vi.waitFor(() => {
        expect(root.status().checkoutId).toBe('live');
      });
    });

    await writer(
      'merge',
      async () => {
        alpha.send({ command: 'mergeBranch', branch: 'side' });
        await vi.waitFor(
          async () => {
            expect(await project.exists('side.ts')).toBe(true);
            /* The merge has landed and its verb is done: a restore sent while it runs is not taken. */
            expect(root.status().branchVerb.busy).toBe(false);
          },
          { timeout: settleBound },
        );
      },
      true,
    );

    await writer(
      'restore',
      async () => {
        /*
         * A restore that lost its compare-and-swap to another mint says so and is asked again, as the person would:
         * before its files land (`CAS_LOST`), or after, when its own cut loses and the files stay unrecorded. A cut that
         * failed for any other reason shares the unrecorded code but is not a lost race, so it is not asked again.
         */
        const lost = (): number =>
          alpha.frames.filter(
            (frame) =>
              frame.type === 'toast' &&
              frame.toast.type === 'error' &&
              frame.toast.subject === 'restore' &&
              (frame.toast.code === 'CAS_LOST' ||
                (frame.toast.code === 'RESTORE_UNRECORDED' &&
                  frame.toast.message.includes('something else changed this project first'))),
          ).length;
        let asked = lost();
        alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(saved ?? '') });
        await vi.waitFor(
          async () => {
            if (lost() > asked) {
              asked = lost();
              alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(saved ?? '') });
            }
            expect(await project.readFile('main.ts', 'utf8')).toBe('b');
          },
          { timeout: settleBound },
        );
        /*
         * The files land before the restore's own cut (restore.machine: apply, then mint): the restore is done once
         * it has settled and main's head holds the restored file. The pull builds another device's revision on this
         * head, so a cut still in flight would move main under the pull, which then refuses or conflicts with the
         * stale tip. A cut that lost its race leaves the files unrecorded; asked again, the restore's first cut
         * records them, so main's head is the signal rather than `undoable`, which only the restore's own row sets.
         */
        await vi.waitFor(
          async () => {
            if (lost() > asked) {
              asked = lost();
              alpha.send({ command: 'restore', revisionId: revisionIdSchema.parse(saved ?? '') });
            }
            expect(root.status().restore.busy).toBe(false);
            const local = ports.at(-1);
            const head = await local?.readRef('main');
            const tree = head === undefined ? undefined : await local?.readTree(head);
            const restored = tree?.get('main.ts');
            expect(restored === undefined ? undefined : new TextDecoder().decode(restored)).toBe('b');
          },
          { timeout: settleBound },
        );
      },
      true,
    );

    await writer(
      'pull',
      async () => {
        remote.listed = true;
        alpha.send({ command: 'connectRemote', kind: 'git', url: origin.url, fetchOnly: true });
        await vi.waitFor(() => {
          expect(root.status().remote.phase).toBe('connected');
          expect(root.status().sync.pullPhase).toBe('idle');
        });
        await settle(20);
        /* Another device's revision on top of this one's main, as the remote advertises it. */
        const local = ports.at(-1);
        const head = (await local?.readRef('main')) ?? revisionId('');
        const tree = await local?.readTree(head);
        const pulled = await local?.writeRevision({
          tree: new ImmutableRevisionTree([
            ...(tree?.entries() ?? [])
              .filter((entry) => entry.path !== 'main.ts')
              .map((entry): RevisionTreeInput => [entry.path, entry.content, entry.mode]),
            ['main.ts', new TextEncoder().encode('pulled')],
          ]),
          parents: [head],
          provenance: {
            source: 'user',
            actor: { kind: 'user', id: 'usr_remote' },
            capture: 'save',
            via: 'browser',
            createdAt: 1,
          },
          summary: { generated: 'Remote' },
        });
        remote.head = pulled?.commitId;
        alpha.send({ command: 'syncNow' });
        await vi.waitFor(
          async () => {
            expect(await project.readFile('main.ts', 'utf8')).toBe('pulled');
          },
          { timeout: settleBound },
        );
      },
      true,
    );

    await writer('reload', async () => {
      alpha.send({ command: 'close' });
      await settle(20);
      alpha = await fixture.open(alphaKey);
      root = await fixture.root(alphaKey);
    });
  }, 120_000);
});

/*
 * Runtime observability PR-7 (AR-W6-02): the browser's sync producer sends under the one consent rule. The page says
 * its resolved consent on the port; only `granted` sends, and `unknown` (a signed-in preference still loading) holds.
 */
describe('the sync attempt reporter follows the page consent (runtime observability PR-7)', () => {
  type Seen = { readonly ingest: unknown[]; readonly requests: string[] };

  /** Open alpha on a Tau remote whose pull answers at once, with `consent` said (or not) before anything else. */
  const connectWith = async (
    consent: WorkerRevisionRequest | undefined,
  ): Promise<Readonly<{ alpha: Client; seen: Seen; restore: () => void }>> => {
    const fixture = harness([cloudAlpha], (port) => ({ ...port, listRemoteRefs: async () => [] }));
    await fixture.service
      .createRootedFileSystem(`/projects/${cloudAlpha}`)
      .writeFile('tau.json', JSON.stringify({ name: 'Alpha project' }));
    const alpha = await fixture.open(cloudAlpha);
    const seen: Seen = { ingest: [], requests: [] };
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      seen.requests.push(url);
      if (url === 'https://api.test/v1/telemetry/ingest') {
        seen.ingest.push(JSON.parse(typeof init?.body === 'string' ? init.body : 'null'));
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    if (consent !== undefined) {
      alpha.send(consent);
    }
    alpha.send({ command: 'remoteCredential', apiBaseUrl: 'https://api.test' });
    alpha.send({ command: 'connectRemote', kind: 'tau' });
    return {
      alpha,
      seen,
      restore: () => {
        globalThis.fetch = original;
      },
    };
  };

  it('should report a settled pull when the page consent is granted', async () => {
    const { seen, restore } = await connectWith({ command: 'telemetryConsent', consent: 'granted' });
    try {
      await vi.waitFor(() => {
        const entries = seen.ingest.flatMap(
          (body) => (body as { entries: ReadonlyArray<{ name: string; detail: unknown }> }).entries,
        );
        expect(entries.map(({ name, detail }) => ({ name, detail }))).toContainEqual({
          name: 'observability.syncAttempt',
          detail: { direction: 'pull', outcome: 'ok', placement: 'browser' },
        });
      });
    } finally {
      restore();
    }
  });

  it.each([
    ['denied', { command: 'telemetryConsent', consent: 'denied' } as const],
    ['unknown', { command: 'telemetryConsent', consent: 'unknown' } as const],
    ['never said', undefined],
  ])('should send no sync attempt while the page consent is %s, and send once it is granted', async (_label, said) => {
    const { alpha, seen, restore } = await connectWith(said);
    try {
      /* The pull ran: its usage read went out, and the attempt it settled had every turn to be reported. */
      await vi.waitFor(() => {
        expect(seen.requests).toContain(`https://api.test/v1/projects/${cloudAlpha}/usage`);
      });
      await settle(40);
      expect(seen.ingest).toEqual([]);

      /* The producer is alive: the same port's grant lets the next attempt through. */
      alpha.send({ command: 'telemetryConsent', consent: 'granted' });
      alpha.send({ command: 'syncNow' });
      await vi.waitFor(() => {
        expect(seen.ingest).not.toEqual([]);
      });
    } finally {
      restore();
    }
  });
});

/* PR-7 follow-up (AR-W6-02): the port's own load reporters read the same page consent the sync reporter does. */
describe("the port builder reads the page's consent for its load reporters", () => {
  it('should hand createPort the last consent the page said on the port, and nothing before it said any', async () => {
    let consentOf: (() => ReportingConsent | undefined) | undefined;
    const fixture = harness([alphaKey], (port) => port, {
      onCreatePort: (telemetryConsent) => {
        consentOf = telemetryConsent;
      },
    });
    const alpha = await fixture.open(alphaKey);
    await vi.waitFor(() => {
      expect(consentOf).toBeDefined();
    });
    expect(consentOf!()).toBeUndefined();
    alpha.send({ command: 'telemetryConsent', consent: 'granted' });
    await vi.waitFor(() => {
      expect(consentOf!()).toBe('granted');
    });
    alpha.send({ command: 'telemetryConsent', consent: 'denied' });
    await vi.waitFor(() => {
      expect(consentOf!()).toBe('denied');
    });
  });
});

/* STO-25, I7: only what the tree write itself proves names a path landed. */
describe('treeWriteLanded', () => {
  const write = (
    entriesLanded: ((paths: readonly string[]) => boolean | undefined) | undefined,
    observed: readonly string[] = [],
  ): TreeWriteWatch => ({
    closure: ['tau.json', 'main.ts'],
    landed: true,
    touched: new Set(['lib/a.ts', 'lib/gone.ts']),
    observed: new Set(observed),
    ...(entriesLanded === undefined
      ? {}
      : { view: { entriesLanded } as unknown as NonNullable<TreeWriteWatch['view']> }),
  });

  it('names a path the write touches once its own change was observed and the index has it landed', () => {
    expect(
      treeWriteLanded(
        write(() => true),
        'lib/a.ts',
      ),
    ).toBe(false);
    expect(
      treeWriteLanded(
        write(() => false, ['lib/a.ts']),
        'lib/a.ts',
      ),
    ).toBe(false);
    expect(
      treeWriteLanded(
        write(() => true, ['lib/a.ts']),
        'lib/a.ts',
      ),
    ).toBe(true);
  });
  it('never names a path the write removes before its removal was observed', () => {
    /* A removed path is no entry of the tree, so the index never has it arriving. */
    expect(
      treeWriteLanded(
        write(() => true),
        'lib/gone.ts',
      ),
    ).toBe(false);
  });
  it('names a path the write leaves as it is once the index has none of it arriving', () => {
    expect(
      treeWriteLanded(
        write(() => true),
        'README.md',
      ),
    ).toBe(true);
    /* A placeholder stays arriving until its object's bytes land. */
    expect(
      treeWriteLanded(
        write(() => false),
        'model.step',
      ),
    ).toBe(false);
  });
  it('names nothing while it is unknown', () => {
    expect(treeWriteLanded(write(undefined, ['lib/a.ts']), 'lib/a.ts')).toBe(false);
    expect(
      treeWriteLanded(
        write(() => undefined, ['lib/a.ts']),
        'lib/a.ts',
      ),
    ).toBe(false);
  });
});
