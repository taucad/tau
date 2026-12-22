/**
 * The library's project commands (app state orchestration charter D9; plan § 4 A4a; inventory L7).
 *
 * Create, duplicate, delete, restore, adopt, repair and rename are `ProjectLibrary` commands since A4a. The rows here
 * are the ones no React tree can answer for: the quiescence check a delete runs and the session close before it ask
 * the registry and the chat store the library was built with, with nothing mounted (row L7). Each command's own
 * behaviour is pinned through the hook suites, which call it through `useProjectManager()`.
 */
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { mock } from 'vitest-mock-extended';
import type { Chat } from '@taucad/chat';
import type { ProjectManifest } from '@taucad/types';
import { ProjectLibrary } from '#runtime/project-library.js';
import type { ProjectLibraryServices } from '#runtime/project-library.js';
import { testRootFiles } from '#runtime/project-library.fixture.js';
import { ProjectCommands } from '#runtime/project-library-commands.js';
import type {
  ProjectCommandsHost,
  ProjectLibraryChatSessions,
  ProjectLibrarySessions,
  ProjectTemplates,
} from '#runtime/project-library-commands.js';
import type { ProjectLibraryRootFacade, ProjectLibraryWorker } from '#types/project-library-io.types.js';
import type { ChatStorage } from '#types/chat-storage.types.js';
import type { ProjectLibraryState } from '#types/project-library.types.js';
import { routeIdOf } from '#types/project-library.types.js';
import type { EditorState } from '@taucad/ui-core/types/editor.types';
import type * as CodeLoadingModule from '@taucad/ui-core/lib/code-loading';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { forgetWorkingCopies, rememberWorkingCopies } from '@taucad/files-ui/filesystem/working-copy-row';
import { keepWorkingCopyInSync } from '@taucad/files-ui/filesystem/held-copy-rows';
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';

/* Project ids, as the quiescence reads parse them into their copy's key (project identity W3). */
const p1 = examplePrefixedId(idPrefix.project, 'p1');
const p2 = examplePrefixedId(idPrefix.project, 'p2');

/** The chats each record client's store holds; a client with none holds no chats. */
const stores = vi.hoisted(() => new WeakMap<WeakKey, readonly unknown[]>());

/** The headless half (W30): each chat's own log, and the lease the commands take over it. */
const logs = vi.hoisted(() => new Map<string, string>());
const leases = vi.hoisted(() => ({
  ledElsewhere: undefined as string | undefined,
  taken: [] as Array<Readonly<{ projectId: string; chatIds: readonly string[] }>>,
  released: 0,
}));
/* The log's fold is `unsettledLogRun`'s own suite (`@taucad/agent-host`); here a log names its run's state. */
vi.mock('@taucad/agent-host', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  unsettledLogRun: (bytes: Uint8Array<ArrayBuffer>) =>
    new TextDecoder().decode(bytes) === 'running' ? { runId: 'run_1', state: 'running' } : undefined,
}));
vi.mock('@taucad/agent-host/browser', () => ({
  leaseChatLogs: async (input: { projectId: string; chatIds: readonly string[] }) => {
    if (leases.ledElsewhere !== undefined) {
      return { status: 'led-elsewhere', chatId: leases.ledElsewhere };
    }
    leases.taken.push(input);
    return {
      status: 'held',
      lost: () => false,
      release: () => {
        leases.released += 1;
      },
    };
  },
}));

/*
 * A separation's rows and route (W9): an in-memory store of rows and of old keys left to release, with the semantics
 * `handle-store.working-copies.test.ts` proves of the real store, and a step that may fail once to stand for a crash.
 */
type ModelRow = Record<string, unknown> & { workingCopyId: string; projectId: string; separating?: SeparatingModel };
type SeparatingModel = { projectId: string; workingCopyId?: string };
const separation = vi.hoisted(() => ({
  routeId: '' as string,
  rows: new Map<string, ModelRow>(),
  dropped: [] as Array<{ workingCopyId: string; projectId: string; reason: 'separated'; successor: string }>,
  minted: [] as string[],
  crashAt: undefined as string | undefined,
  /* W9: the workspace rows, and each copy's `.git` hold evidence by its directory. */
  workspaces: [] as Array<{ workspaceId: string; name: string; path?: string }>,
  holds: new Map<string, boolean>(),
  /* What another tab does just before a step, once. */
  meanwhile: new Map<string, () => void>(),
  crash(step: string): void {
    const other = separation.meanwhile.get(step);
    separation.meanwhile.delete(step);
    other?.();
    if (separation.crashAt === step) {
      separation.crashAt = undefined;
      throw new Error(`crashed at ${step}`);
    }
  },
}));

/* The held-copy commands' load (W9), held while a test holds it, so the library can stop while it is pending. */
const codeLoading = vi.hoisted(() => ({ held: undefined as Promise<void> | undefined, pending: 0 }));
vi.mock('@taucad/ui-core/lib/code-loading', async (importOriginal) => {
  const original = await importOriginal<typeof CodeLoadingModule>();
  return {
    ...original,
    loadCode: async <Module>(importer: () => Promise<Module>, options?: Parameters<typeof original.loadCode>[1]) => {
      const module = await original.loadCode(importer, options);
      const { held } = codeLoading;
      if (held !== undefined) {
        codeLoading.pending += 1;
        try {
          await held;
        } finally {
          codeLoading.pending -= 1;
        }
      }
      return module;
    },
  };
});

/* A create's storage: the Home backend, and an allocation that records the name it is asked for. */
const creation = vi.hoisted(() => ({
  storageResolved: vi.fn(),
  allocatedNames: [] as string[],
}));
vi.mock('@taucad/files-ui/filesystem/handle-store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  /* A separation's workspace rows, while a separation test runs. */
  getWorkspace: async (workspaceId: string) => {
    if (separation.routeId !== '') {
      return separation.workspaces.find((workspace) => workspace.workspaceId === workspaceId);
    }
    const original = await importOriginal<{ getWorkspace: (id: string) => Promise<unknown> }>();
    return original.getWorkspace(workspaceId);
  },
  getHomeStorageBackend: async () => {
    creation.storageResolved();
    return 'opfs';
  },
  getProjectFileSystemConfig: async (key: string) => separation.rows.get(key),
  listWorkspaces: async () => separation.workspaces,
  getAllProjectFileSystemConfigs: async () => [...separation.rows.values()],
  getHeldWorkingCopyKeys: async (keys: readonly string[]) => new Set(keys.filter((key) => separation.rows.has(key))),
  getUpgradeDroppedWorkingCopies: async () => [...separation.dropped],
  settleUpgradeDroppedWorkingCopies: async (keys: readonly string[]) => {
    separation.dropped = separation.dropped.filter((row) => !keys.includes(row.workingCopyId));
  },
}));
/* The held copy's row writes (W9), over the same model rows. */
vi.mock('@taucad/files-ui/filesystem/held-copy-rows', () => ({
  recordHeldChoices: async (keys: readonly string[], choice: string, observed?: Readonly<Record<string, number>>) => {
    separation.crash('choice');
    const recorded = keys.filter(
      (key) =>
        separation.rows.get(key)?.separating === undefined &&
        separation.rows.has(key) &&
        (observed === undefined || (separation.rows.get(key)?.['holdsEnded'] ?? 0) === (observed[key] ?? 0)),
    );
    for (const key of recorded) {
      separation.rows.set(key, {
        ...separation.rows.get(key)!,
        heldChoice: choice,
      });
    }
    return recorded;
  },
  keepWorkingCopyInSync: async (key: string) => {
    separation.crash('settle');
    const row = separation.rows.get(key);
    if (row !== undefined) {
      const { heldChoice: _choice, separating: mark, ...kept } = row;
      /* A mark still there is dropped as an undo to run (W10 review). */
      separation.rows.set(key, { ...kept, ...(mark === undefined ? {} : { rollingBack: mark }) } as ModelRow);
    }
    return separation.rows.get(key);
  },
  abandonWorkingCopySeparation: async (key: string, becomes: string) => {
    const row = separation.rows.get(key);
    if (row?.separating?.projectId !== becomes) {
      return undefined;
    }
    const { separating: _mark, ...kept } = row;
    separation.rows.set(key, kept as ModelRow);
    return kept;
  },
  markWorkingCopySeparating: async (key: string, becomes: string) => {
    separation.crash('mark');
    const row = separation.rows.get(key);
    if (row === undefined) {
      return undefined;
    }
    /* A row recording an undo is never marked (W10 review). */
    if (row['rollingBack'] !== undefined) {
      return row;
    }
    const successor =
      row.separating?.workingCopyId ?? (row.workingCopyId === row.projectId ? separation.minted.shift() : undefined);
    const next = {
      ...row,
      separating: { projectId: becomes, ...(successor === undefined ? {} : { workingCopyId: successor }) },
    };
    separation.rows.set(key, next);
    return next;
  },
  markWorkingCopyRollingBack: async (
    key: string,
    undone: SeparatingModel,
    { from, expected }: Readonly<{ from: string; expected: 'recorded' | 'fresh' }>,
  ) => {
    separation.crash('rolling back');
    const row = separation.rows.get(key);
    const recorded = row?.['rollingBack'] as SeparatingModel | undefined;
    const asExpected = recorded?.projectId === undone.projectId || (expected === 'fresh' && recorded === undefined);
    if (row === undefined || row.separating !== undefined || row.projectId !== from || !asExpected) {
      return undefined;
    }
    const next = { ...row, rollingBack: recorded ?? undone };
    separation.rows.set(key, next);
    return next;
  },
  settleWorkingCopyRollback: async (key: string, undone: string) => {
    const row = separation.rows.get(key);
    if ((row?.['rollingBack'] as SeparatingModel | undefined)?.projectId !== undone) {
      return undefined;
    }
    const { rollingBack: _undo, ...kept } = row!;
    separation.rows.set(key, kept as ModelRow);
    return kept;
  },
  separateWorkingCopy: async (key: string, mark: SeparatingModel) => {
    separation.crash('row');
    const row = separation.rows.get(key);
    if (row?.separating?.projectId !== mark.projectId) {
      const answer = row ?? (mark.workingCopyId === undefined ? undefined : separation.rows.get(mark.workingCopyId));
      /* Another tab may write the row after this answer was read. */
      separation.crash('row answered');
      return answer;
    }
    const { separating, cloudHeld: _held, rollingBack: _undo, ...kept } = row;
    const successor = separating.workingCopyId;
    const next = {
      ...kept,
      projectId: mark.projectId,
      cloudRemote: false,
      ...(successor === undefined ? {} : { workingCopyId: successor, origin: 'discovered' }),
    };
    if (successor !== undefined) {
      separation.rows.delete(key);
      separation.dropped.push({ workingCopyId: key, projectId: row.projectId, reason: 'separated', successor });
    }
    separation.rows.set(next.workingCopyId, next);
    return next;
  },
}));
vi.mock('#runtime/project-library-storage.js', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown> & { resolveRouteKeys: (key: string) => unknown }>();
  return {
    ...original,
    allocateProjectBasePath: async (_client: unknown, _root: unknown, name: string) => {
      creation.allocatedNames.push(name);
      throw new Error('stop after allocation');
    },
    resolveRouteKeys: async (routeKey: string) =>
      separation.routeId === '' ? original.resolveRouteKeys(routeKey) : { routeId: separation.routeId },
    readLocatorEvidence: async (_storage: unknown, _projectId: string, locator: { relativeDirectory: string }) => {
      const held = separation.holds.get(locator.relativeDirectory);
      return held === undefined ? undefined : { cloudRepository: !held, held };
    },
  };
});

/** A chat's projection, as the stand-in `isCaughtUp` below reads it. */
type Projection = Readonly<{ caughtUp: boolean }>;

function notCalled(): never {
  throw new Error('not called in this test');
}

/** The app's services: a worker double, and a chat store over each record client's chats and logs. */
const services: ProjectLibraryServices<ProjectLibraryWorker, ProjectLibraryRootFacade, Projection> = {
  startObjectStore: () => ({
    worker: { terminate: vi.fn() } as unknown as Worker,
    wrappedWorker: mock<ProjectLibraryWorker>(),
  }),
  reportFault: vi.fn(),
  reportWorkerFailed: vi.fn(),
  buildSkew: { isSuperseded: () => false, subscribe: () => () => undefined },
  createChatStore: ({ client }) =>
    mock<ChatStorage>({
      getChatsForResource: async () => [...((stores.get(client) ?? []) as Chat[])],
      readChatLog: async (_workingCopyId: string, chatId: string) => new TextEncoder().encode(logs.get(chatId) ?? ''),
    }),
  clearLegacyListing: () => undefined,
  projectTemplates: {
    createEntrylessProject: notCalled,
    createInitialProject: notCalled,
    getKernelOption: notCalled,
    getKernelDependencies: notCalled,
    getKernelProjectTemplate: notCalled,
  },
  buildUserMessage: notCalled,
  cloudIntent: { set: notCalled, clear: () => undefined },
  isCaughtUp: (projection) => projection.caughtUp,
};

/** A chat log, as the stand-in reader below reads it: `running` holds a run that has not ended. */
const logWithRun = (ended: boolean): string => (ended ? 'ended' : 'running');
/* A read owner that admits every read at once: no observation runs in these rows. */
vi.mock('#runtime/project-library-observations.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createMetadataReadOwner: (source: ChatStorage) => ({
    connect: () => () => undefined,
    hold: () => undefined,
    ready: () => undefined,
    fail: () => undefined,
    read: async <Value>(operation: (store: ChatStorage) => Promise<Value>) => operation(source),
    settle: async () => undefined,
  }),
}));

const chatOf = (id: string): Chat => ({
  id: chatNameSchema.parse(id),
  resourceId: storedProjectIdSchema.parse(p1),
  name: id,
  messages: [],
  createdAt: 0,
  updatedAt: 0,
});

/** A root file facade whose chat store holds `chats` for every project. */
const facadeWith = (chats: readonly Chat[]): ProjectLibraryRootFacade => {
  const fileManager = mock<ProjectLibraryRootFacade>();
  stores.set(fileManager.recordFiles, chats);
  return fileManager;
};

type LiveSessions = Readonly<Record<string, unknown>>;

/** A registry double: the live refs, and a `close` that drops one and tells every listener. */
const registryOf = (
  live: readonly string[],
): ProjectLibrarySessions & { readonly sent: Array<Readonly<{ type: string; projectId?: string }>> } => {
  let liveSessions: LiveSessions = Object.fromEntries(live.map((projectId) => [projectId, {}]));
  const listeners = new Set<(snapshot: { context: { refs: LiveSessions } }) => void>();
  const sent: Array<Readonly<{ type: string; projectId?: string }>> = [];
  return {
    sent,
    getSnapshot: () => ({ context: { refs: liveSessions } }),
    subscribe(listener) {
      listeners.add(listener);
      return {
        unsubscribe: () => {
          listeners.delete(listener);
        },
      };
    },
    send(event) {
      sent.push(event);
      liveSessions = Object.fromEntries(
        Object.entries(liveSessions).filter(([projectId]) => projectId !== event.routeKey),
      );
      for (const listener of listeners) {
        listener({ context: { refs: liveSessions } });
      }
    },
  };
};

/** A chat store double: which chats are observed, their projections, and the live runs a close would cut. */
const chatSessionsOf = ({
  observed = [],
  caughtUp = true,
  liveChatIds = [],
}: Readonly<{ observed?: readonly string[]; caughtUp?: boolean; liveChatIds?: readonly string[] }>) =>
  mock<ProjectLibraryChatSessions<Projection>>({
    observedChatIdsOf: () => observed.map((chatId) => chatIdSchema.parse(chatId)),
    getProjection: () => ({ caughtUp }),
    getProjectClosePlan: async () => ({ liveChatIds: liveChatIds.map((chatId) => chatIdSchema.parse(chatId)) }),
  });

type Library = ProjectLibrary<ProjectLibraryWorker, ProjectLibraryRootFacade, Projection>;
const libraries: Library[] = [];
const createLibrary = (
  sessions: ProjectLibrarySessions,
  chatSessions: ProjectLibraryChatSessions<Projection>,
  chats: readonly Chat[],
): Library => {
  const root = testRootFiles(facadeWith(chats));
  const library = new ProjectLibrary({
    services,
    queryClient: new QueryClient(),
    sessions: () => sessions,
    chatSessions: () => chatSessions,
    rootFiles: () => root,
  });
  libraries.push(library);
  return library;
};

afterEach(() => {
  for (const library of libraries.splice(0)) {
    library.stop();
  }
  logs.clear();
  codeLoading.held = undefined;
  leases.ledElsewhere = undefined;
  leases.taken.length = 0;
  leases.released = 0;
});

describe('ProjectLibrary project commands (A4a, row L7)', () => {
  /* #2303: a trashed project is never open, so its chats are verified from their logs, under a lease. */
  it('should verify a project with no live session headlessly, from its chat logs under a lease', async () => {
    logs.set('c1', logWithRun(true));
    const library = createLibrary(registryOf([]), chatSessionsOf({}), [chatOf('c1')]);
    await expect(library.commands.verifyProjectQuiescent(routeIdOf(p1))).resolves.toBeUndefined();
    expect(leases.taken).toEqual([{ projectId: p1, chatIds: ['c1'] }]);
    expect(leases.released).toBe(1);
  });

  it("should lease a minted copy's chat logs under its route key, as its chat writers lead them", async () => {
    /* A minted copy of p1: its key is not its project id, and its writers take each chat's lock under the key. */
    const minted = examplePrefixedId(idPrefix.workingCopy, 'leased');
    separation.routeId = minted;
    try {
      logs.set('c1', logWithRun(true));
      const library = createLibrary(registryOf([]), chatSessionsOf({}), [chatOf('c1')]);
      await expect(library.commands.verifyProjectQuiescent(routeIdOf(minted))).resolves.toBeUndefined();
      expect(leases.taken).toEqual([{ projectId: minted, chatIds: ['c1'] }]);
    } finally {
      separation.routeId = '';
    }
  });

  it('should refuse a project with no live session whose chat log holds a run that has not ended', async () => {
    logs.set('c1', logWithRun(false));
    const library = createLibrary(registryOf([]), chatSessionsOf({}), [chatOf('c1')]);
    await expect(library.commands.verifyProjectQuiescent(routeIdOf(p1))).rejects.toThrow(
      'The chat "c1" has a run that has not ended (running).',
    );
    /* A refusal holds nothing. */
    expect(leases.released).toBe(1);
  });

  it('should lease only the chats whose id names a log, and still read a chat stored under an id no host accepts', async () => {
    logs.set('c1', logWithRun(true));
    logs.set('my chat', logWithRun(false));
    const library = createLibrary(registryOf([]), chatSessionsOf({}), [chatOf('c1'), chatOf('my chat')]);
    await expect(library.commands.verifyProjectQuiescent(routeIdOf(p1))).rejects.toThrow(
      'The chat "my chat" has a run that has not ended (running).',
    );
    expect(leases.taken).toEqual([{ projectId: p1, chatIds: ['c1'] }]);
  });

  it('should refuse a project with no live session while another tab leads one of its chats', async () => {
    leases.ledElsewhere = 'c1';
    const library = createLibrary(registryOf([]), chatSessionsOf({}), [chatOf('c1')]);
    await expect(library.commands.verifyProjectQuiescent(routeIdOf(p1))).rejects.toThrow(
      'The chat "c1" is open in another tab or window.',
    );
  });

  it('should hold a closed project quiescent until the caller releases it, and refuse to lease a live one', async () => {
    logs.set('c1', logWithRun(true));
    const closed = createLibrary(registryOf([]), chatSessionsOf({}), [chatOf('c1')]);
    const lease = await closed.commands.leaseQuiescentProject(routeIdOf(p1));
    expect(leases.released).toBe(0);
    lease.release();
    expect(leases.released).toBe(1);
    const live = createLibrary(registryOf([p1]), chatSessionsOf({ observed: ['c1'] }), [chatOf('c1')]);
    await expect(live.commands.leaseQuiescentProject(routeIdOf(p1))).rejects.toThrow(
      'Close this project before deleting it.',
    );
  });

  it('should refuse a live project while a stored chat is unobserved or its projection has not caught up', async () => {
    const unobserved = createLibrary(registryOf([p1]), chatSessionsOf({ observed: [] }), [chatOf('c1')]);
    await expect(unobserved.commands.verifyProjectQuiescent(routeIdOf(p1))).rejects.toThrow(
      'Wait for every chat history to load before deleting this project.',
    );
    const behind = createLibrary(registryOf([p1]), chatSessionsOf({ observed: ['c1'], caughtUp: false }), [
      chatOf('c1'),
    ]);
    await expect(behind.commands.verifyProjectQuiescent(routeIdOf(p1))).rejects.toThrow(
      'Wait for every chat history to load before deleting this project.',
    );
  });

  it("should not wait on a live project's chat stored under an id no host accepts, which no session observes", async () => {
    const library = createLibrary(registryOf([p1]), chatSessionsOf({ observed: ['c1'] }), [
      chatOf('c1'),
      chatOf('my chat'),
    ]);
    await expect(library.commands.verifyProjectQuiescent(routeIdOf(p1))).resolves.toBeUndefined();
  });

  it('should refuse a project with running work, and admit one that is settled', async () => {
    const running = createLibrary(registryOf([p1]), chatSessionsOf({ observed: ['c1'], liveChatIds: ['c1'] }), [
      chatOf('c1'),
    ]);
    await expect(running.commands.verifyProjectQuiescent(routeIdOf(p1))).rejects.toThrow(
      'This project has running work. Stop it and wait for the chat log to settle before deleting.',
    );
    const settled = createLibrary(registryOf([p1]), chatSessionsOf({ observed: ['c1'] }), [chatOf('c1')]);
    await expect(settled.commands.verifyProjectQuiescent(routeIdOf(p1))).resolves.toBeUndefined();
  });

  it('should close a live project through the registry and resolve once the registry drops it', async () => {
    const registry = registryOf([p1, p2]);
    const library = createLibrary(registry, chatSessionsOf({}), []);
    await library.commands.closeProjectSession(routeIdOf(p1));
    expect(registry.sent).toEqual([{ type: 'close', routeKey: p1, reason: 'user' }]);
    expect(Object.keys(registry.getSnapshot().context.refs)).toEqual([p2]);
  });

  it('should send nothing to close a project with no live session', async () => {
    const registry = registryOf([p2]);
    const library = createLibrary(registry, chatSessionsOf({}), []);
    await library.commands.closeProjectSession(routeIdOf(p1));
    expect(registry.sent).toEqual([]);
  });

  it('should refuse a command that asks the registry when it was built without one', async () => {
    const bare = createLibrary(registryOf([]), chatSessionsOf({}), []);
    const root = testRootFiles(facadeWith([]));
    const unwired = new ProjectLibrary({ services, queryClient: new QueryClient(), rootFiles: () => root });
    libraries.push(unwired);
    await expect(unwired.commands.closeProjectSession(routeIdOf(p1))).rejects.toThrow(
      'built without the sessions registry',
    );
    await expect(bare.commands.closeProjectSession(routeIdOf(p1))).resolves.toBeUndefined();
  });
});

describe('ProjectCommands.createProject naming (C1)', () => {
  /* One macrotask: every settled promise has run its continuations. */
  const settle = async (): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

  type Host = ProjectCommandsHost<ProjectLibraryWorker, Projection>;

  /** A host whose worker, facade and templates the test supplies; nothing else is reached before allocation. */
  const hostWith = (readiedWorker: Host['readiedWorker'], projectTemplates: Partial<ProjectTemplates>): Host =>
    mock<Host>({
      services: { ...services, projectTemplates: { ...services.projectTemplates, ...projectTemplates } },
      readiedWorker,
      facade: async () => mock<ProjectLibraryRootFacade>(),
    });

  /** The manifest a template makes for a name. */
  const manifestNamed = (name: string): Omit<ProjectManifest, '$schema'> => ({
    name,
    description: '',
    tags: [],
    assets: {},
  });

  const createWith = () => {
    const worker = Promise.withResolvers<ProjectLibraryWorker>();
    const name = Promise.withResolvers<string>();
    const generate = vi.fn(async () => name.promise);
    const templates = {
      createInitialProject: vi.fn<ProjectTemplates['createInitialProject']>((options) => ({
        projectData: manifestNamed(options.projectName),
        files: {},
      })),
      getKernelOption: (): ReturnType<ProjectTemplates['getKernelOption']> => ({
        mainFile: 'main.scad',
        emptyCode: '',
        ecosystem: 'npm',
      }),
      getKernelDependencies: vi.fn<ProjectTemplates['getKernelDependencies']>(async () => ({})),
      getKernelProjectTemplate: vi.fn<ProjectTemplates['getKernelProjectTemplate']>(async () => undefined),
    };
    const commands = new ProjectCommands(hostWith(async () => worker.promise, templates));
    const created = commands.createProject(
      {
        kernel: 'openscad',
        initialMessage: { content: 'A wall bracket for a 32 mm pipe' },
        location: { kind: 'home' },
      },
      { generate },
    );
    return { worker, name, generate, templates, created };
  };

  afterEach(() => {
    creation.storageResolved.mockClear();
    creation.allocatedNames.length = 0;
  });

  it('should start naming before the worker is ready, and await it only at directory allocation', async () => {
    const { worker, name, generate, templates, created } = createWith();
    await settle();
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'A wall bracket for a 32 mm pipe', imageUrls: [] }),
    );
    expect(creation.storageResolved).not.toHaveBeenCalled();

    worker.resolve(mock<ProjectLibraryWorker>());
    await settle();
    /* The worker, the storage and the template reads all went ahead while the name is still pending. */
    expect(creation.storageResolved).toHaveBeenCalledTimes(1);
    expect(templates.getKernelDependencies).toHaveBeenCalledTimes(1);
    expect(templates.getKernelProjectTemplate).toHaveBeenCalledTimes(1);
    expect(creation.allocatedNames).toEqual([]);

    name.resolve('Pipe Wall Bracket');
    await expect(created).rejects.toThrow('stop after allocation');
    expect(creation.allocatedNames).toEqual(['Pipe Wall Bracket']);
  });

  it('should take a supplied name without asking for one', async () => {
    const generate = vi.fn(async () => 'unused');
    const worker = mock<ProjectLibraryWorker>();
    const host = hostWith(async () => worker, { createEntrylessProject: manifestNamed });
    const created = new ProjectCommands(host).createProject(
      {
        kernel: 'auto',
        projectName: 'Pipe Wall Bracket',
        initialMessage: { content: 'A wall bracket' },
        location: { kind: 'home' },
      },
      { generate },
    );

    await expect(created).rejects.toThrow('stop after allocation');
    expect(generate).not.toHaveBeenCalled();
    expect(creation.allocatedNames).toEqual(['Pipe Wall Bracket']);
  });
});

describe('ProjectCommands.makeSeparateProject (project identity W9, OQ1, OQ22)', () => {
  type Host = ProjectCommandsHost<ProjectLibraryWorker, Projection>;

  const minted = examplePrefixedId(idPrefix.workingCopy, 'minted');
  const fresh = examplePrefixedId(idPrefix.workingCopy, 'fresh');
  const migrated = examplePrefixedId(idPrefix.project, 'p1') as unknown as string;
  const identityOf = (projectId: string): string => `${JSON.stringify({ version: 1, projectId })}\n`;
  /* The copy's hold record, by the path the authority's scoped reads name it (the row's directory is `copy`). */
  const holdPath = '/copy/.git/tau-cloud-hold.json';

  /**
   * A copy at `routeId` holding `p1`, with every store the separation writes in memory: its identity file, its chats,
   * its library state and layout by key, what was released, and the copy's hold record as its revision client keeps it.
   */
  const separateWith = (routeId: string) => {
    separation.routeId = routeId;
    separation.rows = new Map([
      [
        routeId,
        {
          workingCopyId: routeId,
          projectId: p1,
          origin: routeId === migrated ? 'migrated' : 'discovered',
          backend: 'opfs',
          providerBasePath: 'copy',
          cloudHeld: { devices: [] },
        },
      ],
    ]);
    separation.dropped = [];
    separation.minted = [fresh];
    const files = new Map<string, string>([[`/projects/${routeId}/.tau/project.json`, identityOf(p1)]]);
    /* The copy's directory as the authority's scoped reads reach it: there or gone, and its `.git` hold record. */
    const disk = {
      gone: false,
      failure: undefined as Error | undefined,
      identityFailure: undefined as Error | undefined,
      syncFailure: undefined as Error | undefined,
    };
    const missing = (): Error => Object.assign(new Error('missing'), { code: 'ENOENT' });
    const fileManager = {
      scopedStorage: {
        readShallowDirectory: async () => {
          if (disk.failure !== undefined) {
            throw disk.failure;
          }
          if (disk.gone) {
            throw missing();
          }
          return [];
        },
        readFile: async (path: string) => {
          if (path === holdPath) {
            separation.crash('hold read');
          }
          const text = files.get(path);
          if (text === undefined) {
            throw missing();
          }
          return text;
        },
      },
      recordFiles: {
        readFile: async (path: string) => {
          if (disk.identityFailure !== undefined && path.endsWith('/.tau/project.json')) {
            throw disk.identityFailure;
          }
          const text = files.get(path);
          if (text === undefined) {
            throw Object.assign(new Error('missing'), { code: 'ENOENT' });
          }
          return new TextEncoder().encode(text);
        },
        writeFile: async (path: string, data: Uint8Array<ArrayBuffer>) => {
          separation.crash('identity');
          files.set(path, new TextDecoder().decode(data));
        },
      },
      workspace: {
        syncProjectRoots: async () => {
          if (disk.syncFailure !== undefined) {
            throw disk.syncFailure;
          }
        },
      },
    } as unknown as ProjectLibraryRootFacade;
    const chats = new Map([
      ['c1', chatOf('c1')],
      ['c2', chatOf('c2')],
    ]);
    const chatStore = mock<ChatStorage>({ getChatsForResource: async () => [...chats.values()] });
    chatStore.updateChat.mockImplementation(async (_key, chatId, update) => {
      separation.crash(`chat ${chatId}`);
      const next: Chat = { ...chats.get(chatId)!, ...(update as Partial<Chat>) };
      chats.set(chatId, next);
      return next;
    });
    const states = new Map<string, ProjectLibraryState>([
      [
        routeId,
        {
          workingCopyId:
            routeId === migrated
              ? migratedWorkingCopyId(projectIdSchema.parse(routeId))
              : workingCopyIdSchema.parse(routeId),
          projectId: projectIdSchema.parse(p1),
          lastActivityAt: 7,
        },
      ],
    ]);
    const layouts = new Map<string, EditorState>([
      [routeId, { workingCopyId: routeId, focusedChatId: 'c1' } as unknown as EditorState],
    ]);
    const worker = mock<ProjectLibraryWorker>({
      getProjectLibraryState: async (key) => states.get(key),
      /* As the IndexedDB provider does: a key that already has a row keeps it, and nothing is written. */
      createProjectLibraryState: async (state) => {
        separation.crash('state');
        const existing = states.get(state.workingCopyId);
        if (existing !== undefined) {
          return existing;
        }
        states.set(state.workingCopyId, state);
        return state;
      },
      setProjectLibraryProjectId: async (key, projectId) => {
        separation.crash('state');
        const existing = states.get(key);
        if (existing !== undefined) {
          states.set(key, { ...existing, projectId });
        }
        return existing === undefined ? undefined : states.get(key);
      },
      getEditorState: async (key) => layouts.get(key),
    });
    worker.updateEditorState.mockImplementation(async (layout) => {
      layouts.set(layout.workingCopyId, layout as EditorState);
      return layout as EditorState;
    });
    const released: string[] = [];
    const registry = registryOf([p1]);
    const host = mock<Host>({
      /* A copy per host: the mock wraps what it is given, and a shared object would be wrapped again by every test. */
      services: { ...services },
      whenDiscoveryReady: async () => undefined,
      facade: async () => fileManager,
      chatStore: () => chatStore,
      readiedWorker: async () => worker,
      sessions: () => registry,
      refreshListingRows: async () => undefined,
      releaseCopyState: async (key) => {
        separation.crash('release');
        states.delete(key);
        layouts.delete(key);
        released.push(key);
      },
    });
    /* The revision client's half: the hold record it keeps, which answers an earlier separation's project. */
    const hold = { separated: undefined as string | undefined };
    const holdRevisions = vi.fn(async (proposed: string) => {
      hold.separated ??= proposed;
      files.set(holdPath, `${JSON.stringify({ version: 1, separated: hold.separated })}\n`);
      separation.crash('hold');
      return projectIdSchema.parse(hold.separated);
    });
    /* The revision client's Keep in sync: the original's remote restored and the hold record deleted. */
    const releaseHold = vi.fn(async () => {
      files.delete(holdPath);
      hold.separated = undefined;
    });
    const commands = new ProjectCommands(host);
    return {
      commands,
      holdRevisions,
      releaseHold,
      hold,
      disk,
      files,
      chats,
      states,
      layouts,
      released,
      registry,
      worker,
    };
  };

  type Separation = ReturnType<typeof separateWith>;

  /** Where a finished separation leaves the copy: one row under its key, no mark, every store on the new project. */
  const expectConverged = (copy: Separation, key: string, from: string): void => {
    const becomes = copy.hold.separated!;
    expect([...separation.rows.values()]).toEqual([
      expect.objectContaining({ workingCopyId: key, projectId: becomes, cloudRemote: false }),
    ]);
    expect(separation.rows.get(key)?.separating).toBeUndefined();
    expect(separation.rows.get(key)?.['cloudHeld']).toBeUndefined();
    expect(copy.files.get(`/projects/${from}/.tau/project.json`)).toBe(identityOf(becomes));
    expect([...copy.chats.values()].map((chat) => chat.resourceId)).toEqual([becomes, becomes]);
    expect(copy.states.get(key)).toMatchObject({ workingCopyId: key, projectId: becomes, lastActivityAt: 7 });
    expect(separation.dropped).toEqual([]);
    if (key === from) {
      expect(copy.released).toEqual([]);
    } else {
      /* OQ22: nothing stays under the old key, which names the project the copy left. */
      expect(copy.states.has(from)).toBe(false);
      expect(copy.layouts.get(key)).toMatchObject({ workingCopyId: key, focusedChatId: 'c1' });
      expect(copy.released).toContain(from);
    }
  };

  afterEach(() => {
    separation.routeId = '';
    separation.rows = new Map();
    separation.dropped = [];
    separation.crashAt = undefined;
    separation.meanwhile.clear();
    separation.workspaces = [];
  });

  it('should hold the copy, then mark its row, write its identity, chats and row, and close its session', async () => {
    const copy = separateWith(minted);

    const keys = await copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions);

    expect(keys).toEqual({ workingCopyId: minted, projectId: copy.hold.separated });
    expect(keys.projectId.startsWith(`${idPrefix.project}_`)).toBe(true);
    expectConverged(copy, minted, minted);
    /* The key did not move: its device state stays where it is. */
    expect(copy.worker.updateEditorState).not.toHaveBeenCalled();
    expect(copy.registry.sent).toEqual([{ type: 'close', routeKey: p1, reason: 'user' }]);
  });

  /* W9 review: another tab chose Keep in sync after the identity was written and before the row's write; the mark is
   * gone, so what the separation wrote is undone and every store names the row's project again. */
  it.each([
    ['a minted row', minted, minted],
    ['a migrated row', migrated, fresh],
  ])(
    'should not report a separation done when %s was kept in sync meanwhile, and undo what it wrote',
    async (_name, routeId, next) => {
      const copy = separateWith(routeId);
      separation.meanwhile.set('row', () => {
        const { separating: _mark, ...kept } = separation.rows.get(routeId)!;
        separation.rows.set(routeId, kept as ModelRow);
      });

      await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
        'kept in sync',
      );

      expect([...separation.rows.values()]).toEqual([
        expect.objectContaining({ workingCopyId: routeId, projectId: p1 }),
      ]);
      expect(copy.registry.sent).toEqual([]);
      expect(copy.files.get(`/projects/${routeId}/.tau/project.json`)).toBe(identityOf(p1));
      expect([...copy.chats.values()].map((chat) => chat.resourceId)).toEqual([p1, p1]);
      expect(copy.states.get(routeId)).toMatchObject({ projectId: p1 });
      if (next === routeId) {
        expect(copy.released).toEqual([]);
      } else {
        /* The state written under the next key goes; the row never moved there. */
        expect(copy.states.has(next)).toBe(false);
        expect(copy.released).toEqual([next]);
      }
      /* Nothing is left for a start to finish or release. */
      await copy.commands.resumeSeparations();
      expect(separation.rows.get(routeId)).toMatchObject({ projectId: p1 });
      expect(copy.files.get(`/projects/${routeId}/.tau/project.json`)).toBe(identityOf(p1));
    },
  );

  /* W10 review: another tab marked the row again after this separation's row write found its mark gone. The copy is
   * that separation's: nothing is undone, and its next key's state is never released. */
  it.each([
    ['a minted row', minted],
    ['a migrated row', migrated],
  ])('should undo nothing of %s once another separation marked it again', async (_name, routeId) => {
    const copy = separateWith(routeId);
    separation.meanwhile.set('row', () => {
      const { separating: mark, ...kept } = separation.rows.get(routeId)!;
      separation.rows.set(routeId, kept as ModelRow);
      separation.meanwhile.set('row answered', () => {
        separation.rows.set(routeId, { ...separation.rows.get(routeId)!, separating: mark });
      });
    });

    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow('kept in sync');

    const becomes = copy.hold.separated!;
    expect(copy.files.get(`/projects/${routeId}/.tau/project.json`)).toBe(identityOf(becomes));
    expect([...copy.chats.values()].map((chat) => chat.resourceId)).toEqual([becomes, becomes]);
    expect(copy.released).toEqual([]);
    expect(separation.rows.get(routeId)?.['rollingBack']).toBeUndefined();
    /* That separation finishes at the next start, onto the project it marked. */
    await copy.commands.resumeSeparations();
    expectConverged(copy, routeId === migrated ? fresh : minted, routeId);
  });

  /* W10 review: an undo a failed write cut short stays recorded on the row, and the next start finishes it as an undo. */
  it.each([
    ['a minted row', minted, minted],
    ['a migrated row', migrated, fresh],
  ])('should finish an undo of %s a failed chat write cut short at the next start', async (_name, routeId, next) => {
    const copy = separateWith(routeId);
    separation.meanwhile.set('row', () => {
      const { separating: _mark, ...kept } = separation.rows.get(routeId)!;
      separation.rows.set(routeId, kept as ModelRow);
      separation.crashAt = 'chat c2';
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow('kept in sync');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    expect(copy.chats.get('c2')?.resourceId).toBe(copy.hold.separated);

    await copy.commands.resumeSeparations();

    expect([...separation.rows.values()]).toEqual([expect.objectContaining({ workingCopyId: routeId, projectId: p1 })]);
    expect(separation.rows.get(routeId)?.['rollingBack']).toBeUndefined();
    expect(separation.rows.get(routeId)?.separating).toBeUndefined();
    expect(copy.files.get(`/projects/${routeId}/.tau/project.json`)).toBe(identityOf(p1));
    expect([...copy.chats.values()].map((chat) => chat.resourceId)).toEqual([p1, p1]);
    expect(copy.states.get(routeId)).toMatchObject({ projectId: p1 });
    expect(copy.released).toEqual(next === routeId ? [] : [next]);
    expect(copy.states.has(next) && next !== routeId).toBe(false);
  });

  /* W10 review: Keep in sync dropped the mark of a separation that had written the new identity, and the separating tab
   * closed before its own undo recorded anything. The drop recorded the undo, so the next start runs it. */
  it.each([
    ['a minted row', minted, minted],
    ['a migrated row', migrated, fresh],
  ])(
    'should undo at the next start what %s wrote when Keep in sync dropped its mark and its tab closed',
    async (_name, routeId, next) => {
      const copy = separateWith(routeId);
      separation.meanwhile.set('row', () => {
        void keepWorkingCopyInSync(
          routeId === migrated
            ? migratedWorkingCopyId(projectIdSchema.parse(routeId))
            : workingCopyIdSchema.parse(routeId),
        );
        separation.crashAt = 'row answered';
      });

      await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
        'crashed at row answered',
      );
      const becomes = copy.hold.separated!;
      expect(copy.files.get(`/projects/${routeId}/.tau/project.json`)).toBe(identityOf(becomes));
      expect(separation.rows.get(routeId)?.['rollingBack']).toEqual(expect.objectContaining({ projectId: becomes }));

      await copy.commands.resumeSeparations();

      expect([...separation.rows.values()]).toEqual([
        expect.objectContaining({ workingCopyId: routeId, projectId: p1 }),
      ]);
      expect(separation.rows.get(routeId)?.['rollingBack']).toBeUndefined();
      expect(copy.files.get(`/projects/${routeId}/.tau/project.json`)).toBe(identityOf(p1));
      expect([...copy.chats.values()].map((chat) => chat.resourceId)).toEqual([p1, p1]);
      expect(copy.states.get(routeId)).toMatchObject({ projectId: p1 });
      expect(copy.released).toEqual(next === routeId ? [] : [next]);
    },
  );

  /* W10 review: a Keep in sync that drops a mark whose separation wrote nothing records an undo that changes nothing. */
  it('should converge at the next start after Keep in sync drops a mark whose separation wrote nothing', async () => {
    const copy = separateWith(minted);
    /* Another tab marks the row after Keep in sync's check under the lock, and writes nothing before the drop. */
    separation.meanwhile.set('settle', () => {
      separation.rows.set(minted, { ...separation.rows.get(minted)!, separating: { projectId: p2 } });
    });

    await copy.commands.keepInSync(routeIdOf(p1), copy.releaseHold);
    expect(separation.rows.get(minted)?.['rollingBack']).toEqual({ projectId: p2 });
    await copy.commands.resumeSeparations();

    expect(separation.rows.get(minted)).toMatchObject({ workingCopyId: minted, projectId: p1 });
    expect(separation.rows.get(minted)?.['rollingBack']).toBeUndefined();
    expect(separation.rows.get(minted)?.separating).toBeUndefined();
    expect(copy.files.get(`/projects/${minted}/.tau/project.json`)).toBe(identityOf(p1));
    expect([...copy.chats.values()].map((chat) => chat.resourceId)).toEqual([p1, p1]);
    expect(copy.states.get(minted)).toMatchObject({ projectId: p1 });
    expect(copy.released).toEqual([]);
  });

  /* W10 review: an undo still recorded runs before a new separation of the copy, never beside it. */
  it('should run an undo still recorded before separating the copy again', async () => {
    const copy = separateWith(minted);
    /* What a separation into p2 wrote before its mark was dropped and its tab closed. */
    copy.files.set(`/projects/${minted}/.tau/project.json`, identityOf(p2));
    for (const chat of copy.chats.values()) {
      copy.chats.set(chat.id, { ...chat, resourceId: storedProjectIdSchema.parse(p2) });
    }
    separation.rows.set(minted, { ...separation.rows.get(minted)!, rollingBack: { projectId: p2 } });

    const keys = await copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions);

    expect(keys.projectId).not.toBe(p2);
    expect(separation.rows.get(minted)?.['rollingBack']).toBeUndefined();
    expectConverged(copy, minted, minted);
  });

  it('should refuse to mark a copy whose undo was recorded after it was read, holding it still', async () => {
    const copy = separateWith(minted);
    separation.meanwhile.set('mark', () => {
      separation.rows.set(minted, { ...separation.rows.get(minted)!, rollingBack: { projectId: p2 } });
    });

    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
      'still being undone',
    );

    expect(separation.rows.get(minted)?.separating).toBeUndefined();
    expect(copy.files.get(`/projects/${minted}/.tau/project.json`)).toBe(identityOf(p1));
    expect([...copy.chats.values()].map((chat) => chat.resourceId)).toEqual([p1, p1]);
  });

  /* W10 review: a start resumes an undo from its read of the rows; one finished since is not run again, and another
   * recorded since is never overwritten. */
  it('should neither run again nor overwrite an undo that changed since the start read the rows', async () => {
    const copy = separateWith(minted);
    const p3 = examplePrefixedId(idPrefix.project, 'p3');
    separation.rows.set(minted, { ...separation.rows.get(minted)!, rollingBack: { projectId: p2 } });
    /* Another tab finished the undo of p2, and a later separation into p3 was dropped since, with its identity written. */
    separation.meanwhile.set('rolling back', () => {
      separation.rows.set(minted, { ...separation.rows.get(minted)!, rollingBack: { projectId: p3 } });
      copy.files.set(`/projects/${minted}/.tau/project.json`, identityOf(p3));
    });

    await copy.commands.resumeSeparations();

    expect(separation.rows.get(minted)?.['rollingBack']).toEqual({ projectId: p3 });
    expect(copy.files.get(`/projects/${minted}/.tau/project.json`)).toBe(identityOf(p3));
    /* The next start runs the undo the row records now. */
    await copy.commands.resumeSeparations();
    expect(separation.rows.get(minted)?.['rollingBack']).toBeUndefined();
    expect(copy.files.get(`/projects/${minted}/.tau/project.json`)).toBe(identityOf(p1));
  });

  /* A library stopped while the held-copy commands load resumes nothing: the row keeps what the next start finishes. */
  it('should resume nothing for a library stopped while the commands loaded', async () => {
    const copy = separateWith(minted);
    separation.rows.set(minted, { ...separation.rows.get(minted)!, rollingBack: { projectId: p2 } });
    const libraryLifetime = new AbortController();
    const commandsLoad = Promise.withResolvers<void>();
    codeLoading.held = commandsLoad.promise;

    const resumed = copy.commands.resumeSeparations({ signal: libraryLifetime.signal });
    await vi.waitFor(() => {
      expect(codeLoading.pending).toBe(1);
    });
    libraryLifetime.abort();
    codeLoading.held = undefined;
    commandsLoad.resolve();

    await expect(resumed).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));

    expect(separation.rows.get(minted)?.['rollingBack']).toEqual({ projectId: p2 });
    await copy.commands.resumeSeparations();
    expect(separation.rows.get(minted)?.['rollingBack']).toBeUndefined();
  });

  /* W10 review: an identity record the undo cannot parse names nothing it wrote: the undo goes on and its record goes. A
   * record it cannot read is kept for a later start. */
  it('should finish an undo over an identity it cannot parse, and keep one whose identity cannot be read', async () => {
    const copy = separateWith(minted);
    const identityPath = `/projects/${minted}/.tau/project.json`;
    copy.files.set(identityPath, '{ not json');
    copy.chats.set('c1', { ...copy.chats.get('c1')!, resourceId: storedProjectIdSchema.parse(p2) });
    separation.rows.set(minted, { ...separation.rows.get(minted)!, rollingBack: { projectId: p2 } });
    copy.disk.identityFailure = Object.assign(new Error('I/O error'), { code: 'EIO' });

    await expect(copy.commands.resumeSeparations()).rejects.toThrow('I/O error');
    expect(separation.rows.get(minted)?.['rollingBack']).toEqual({ projectId: p2 });

    copy.disk.identityFailure = undefined;
    await copy.commands.resumeSeparations();

    expect(separation.rows.get(minted)?.['rollingBack']).toBeUndefined();
    expect(copy.files.get(identityPath)).toBe('{ not json');
    expect([...copy.chats.values()].map((chat) => chat.resourceId)).toEqual([p1, p1]);
  });

  /* W9 review: the mark is read again just before the identity's write, after the hold record's check. */
  it('should write no identity when Keep in sync dropped the mark after the hold record was read', async () => {
    const copy = separateWith(minted);
    separation.meanwhile.set('hold read', () => {
      const { separating: _mark, ...kept } = separation.rows.get(minted)!;
      separation.rows.set(minted, kept as ModelRow);
    });

    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
      'no longer being separated',
    );

    expect(copy.files.get(`/projects/${minted}/.tau/project.json`)).toBe(identityOf(p1));
    expect([...copy.chats.values()].map((chat) => chat.resourceId)).toEqual([p1, p1]);
    expect(copy.states.get(minted)).toMatchObject({ projectId: p1 });
    expect(separation.rows.get(minted)).toMatchObject({ projectId: p1 });
  });

  it('should move a migrated copy to a minted key with its library state and layout, and release the old key (I15)', async () => {
    const copy = separateWith(migrated);

    const keys = await copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions);

    expect(keys.workingCopyId).toBe(fresh);
    expectConverged(copy, fresh, migrated);
  });

  /* A crash after each step: a retry of the person's choice, or the library's next start, finishes it on one project. */
  describe.each([
    ['hold', 'retry'],
    ['mark', 'retry'],
    ['identity', 'resume'],
    ['chat c2', 'resume'],
    ['state', 'resume'],
    ['row', 'resume'],
    ['release', 'resume'],
  ] as const)('after a crash at %s', (step, finish) => {
    /* Only a migrated row's key moves, so only its separation has a release to crash in. */
    it.each(
      [
        ['a minted row', minted, minted],
        ['a migrated row', migrated, fresh],
      ].filter(([, routeId]) => step !== 'release' || routeId === migrated),
    )(`should converge on one project for %s (${finish})`, async (_name, routeId, key) => {
      const copy = separateWith(routeId);
      separation.crashAt = step;

      if (step === 'release') {
        /* The row moved before the old key's release: the handoff completes, and the record waits for the start. */
        vi.spyOn(console, 'warn').mockImplementationOnce(() => undefined);
        await copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions);
      } else {
        await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
          `crashed at ${step}`,
        );
      }
      /* Before the mark, the copy is still held and its choice offered again: the retry proposes a new id. */
      await (finish === 'retry'
        ? copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)
        : copy.commands.resumeSeparations());

      expectConverged(copy, key, routeId);
    });
  });

  it('should propose the marked project when the person chooses again after a crash past the mark', async () => {
    const copy = separateWith(migrated);
    separation.crashAt = 'identity';
    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
      'crashed at identity',
    );
    const marked = separation.rows.get(migrated)!.separating!.projectId;
    /* The revision client lost its record (another client deleted it): the row's mark still names the project. */
    copy.hold.separated = undefined;

    await copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions);

    expect(copy.holdRevisions).toHaveBeenLastCalledWith(marked);
    expectConverged(copy, fresh, migrated);
  });

  it('should refuse a copy with no row before holding it', async () => {
    const copy = separateWith(minted);
    separation.rows.clear();

    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
      `Project locator not found: ${p1}`,
    );
    expect(copy.holdRevisions).not.toHaveBeenCalled();
    expect(copy.registry.sent).toEqual([]);
  });

  /* W9 review: an identity that is there but cannot be read is never taken for none, which a write would replace. */
  it('should write no identity when the directory’s identity cannot be read, and keep the mark for the next start', async () => {
    const copy = separateWith(minted);
    const identityPath = `/projects/${minted}/.tau/project.json`;
    /* The directory may name another project now: a read that fails says nothing about it. */
    copy.files.set(identityPath, identityOf(p2));
    copy.disk.identityFailure = Object.assign(new Error('I/O error'), { code: 'EIO' });

    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow('I/O error');

    expect(copy.files.get(identityPath)).toBe(identityOf(p2));
    expect(separation.rows.get(minted)?.separating?.projectId).toBe(copy.hold.separated);
  });

  /* W9 review: the separation is committed before the root pass, so a pass that fails never withholds the new key. */
  it('should hand the copy over under its new key though the root pass after the move fails', async () => {
    const copy = separateWith(migrated);
    copy.disk.syncFailure = new Error('Workspace root synchronization provider changed');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const keys = await copy.commands.makeSeparateProject(routeIdOf(migrated), copy.holdRevisions);

    expect(keys).toEqual({ workingCopyId: fresh, projectId: copy.hold.separated });
    expectConverged(copy, fresh, migrated);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('next root pass'), copy.disk.syncFailure);
    warn.mockRestore();
  });

  /* W9 review: the row moved, so the old key's cleanup is a record for the next start, never a failed choice. */
  it('should hand the copy over under its new key though the old key’s release fails, keeping its record', async () => {
    const copy = separateWith(migrated);
    separation.crashAt = 'release';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const keys = await copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions);

    expect(keys.workingCopyId).toBe(fresh);
    expect(copy.registry.sent).toEqual([{ type: 'close', routeKey: p1, reason: 'user' }]);
    expect(separation.dropped).toEqual([expect.objectContaining({ workingCopyId: migrated, reason: 'separated' })]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();

    await copy.commands.resumeSeparations();
    expectConverged(copy, fresh, migrated);
  });

  /* W9 review: Keep in sync keeps the mark of a separation whose identity was already written, so a start finishes it. */
  it('should keep the separation mark on Keep in sync once the directory names the new project', async () => {
    const copy = separateWith(minted);
    separation.crashAt = 'chat c2';
    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
      'crashed at chat c2',
    );
    separation.crashAt = undefined;
    /* The revision client refuses a Keep in sync over a directory that names another project now. */
    copy.releaseHold.mockRejectedValueOnce(Object.assign(new Error('changed'), { code: 'PROJECT_CHANGED' }));

    await expect(copy.commands.keepInSync(routeIdOf(p1), copy.releaseHold)).rejects.toThrow('changed');

    expect(separation.rows.get(minted)?.separating?.projectId).toBe(copy.hold.separated);
    await copy.commands.resumeSeparations();
    expectConverged(copy, minted, minted);
  });

  /* W9 review H1: a separation cut short after its mark, then Keep in sync, then a restart. */
  describe('after Keep in sync on a copy whose separation was cut short', () => {
    it.each([
      ['a minted row', minted],
      ['a migrated row', migrated],
    ])('should never name the new project in %s, keeping its key, project and state', async (_name, routeId) => {
      const copy = separateWith(routeId);
      separation.crashAt = 'identity';
      await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
        'crashed at identity',
      );

      await copy.commands.keepInSync(routeIdOf(p1), copy.releaseHold);
      await copy.commands.resumeSeparations();

      expect(copy.releaseHold).toHaveBeenCalledOnce();
      expect([...separation.rows.values()]).toEqual([
        expect.objectContaining({ workingCopyId: routeId, projectId: p1 }),
      ]);
      expect(separation.rows.get(routeId)?.separating).toBeUndefined();
      expect(copy.files.get(`/projects/${routeId}/.tau/project.json`)).toBe(identityOf(p1));
      expect([...copy.chats.values()].map((chat) => chat.resourceId)).toEqual([p1, p1]);
      expect(copy.states.get(routeId)).toMatchObject({ projectId: p1 });
      expect(copy.released).toEqual([]);
      expect(separation.dropped).toEqual([]);
    });

    it('should give the separation up at the next start when the hold was released without clearing the mark', async () => {
      const copy = separateWith(migrated);
      separation.crashAt = 'identity';
      await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
        'crashed at identity',
      );
      /* Another client (or a crash between the two halves) released the hold; the row still carries its mark. */
      await copy.releaseHold();

      await copy.commands.resumeSeparations();

      expect(separation.rows.get(migrated)).toMatchObject({
        workingCopyId: migrated,
        projectId: p1,
      });
      expect(separation.rows.get(migrated)?.separating).toBeUndefined();
      expect(copy.files.get(`/projects/${migrated}/.tau/project.json`)).toBe(identityOf(p1));
      expect(copy.released).toEqual([]);
    });

    it('should refuse to finish a separation the person kept in sync meanwhile, when asked to separate again', async () => {
      const copy = separateWith(minted);
      separation.crashAt = 'identity';
      await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
        'crashed at identity',
      );
      await copy.releaseHold();
      /* A revisions half that answers without writing a record (another client kept the copy in sync between). */
      const answered = vi.fn(async (proposed: string) => projectIdSchema.parse(proposed));

      await expect(copy.commands.makeSeparateProject(routeIdOf(p1), answered)).rejects.toThrow(
        'no longer being separated',
      );
      expect(copy.files.get(`/projects/${minted}/.tau/project.json`)).toBe(identityOf(p1));
      expect(separation.rows.get(minted)?.separating).toBeUndefined();
    });
  });

  /* W9 review N1: the row's mark goes before the hold is released, so a crash in between finishes no separation. */
  it('should drop the separation mark before releasing the hold, so a release cut short finishes no separation', async () => {
    const copy = separateWith(migrated);
    separation.crashAt = 'identity';
    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
      'crashed at identity',
    );
    const releaseCutShort = vi.fn(async () => {
      throw new Error('crashed at release');
    });

    await expect(copy.commands.keepInSync(routeIdOf(p1), releaseCutShort)).rejects.toThrow('crashed at release');
    expect(separation.rows.get(migrated)?.separating).toBeUndefined();
    /* The hold record still names the separation; the library's next start finishes nothing. */
    await copy.commands.resumeSeparations();

    expect(copy.files.get(`/projects/${migrated}/.tau/project.json`)).toBe(identityOf(p1));
    expect(separation.rows.get(migrated)).toMatchObject({ workingCopyId: migrated, projectId: p1 });
    expect(copy.released).toEqual([]);
  });

  /* W9 review N6: once the hold is released the choice is made; the row's last step failing is not the choice failing. */
  it('should answer Keep in sync done when only the row step after the release fails, and log it', async () => {
    const copy = separateWith(minted);
    separation.rows.set(minted, { ...separation.rows.get(minted)!, heldChoice: 'keep' });
    separation.crashAt = 'settle';
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(copy.commands.keepInSync(routeIdOf(p1), copy.releaseHold)).resolves.toBeUndefined();

    expect(copy.releaseHold).toHaveBeenCalledOnce();
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('kept in sync'), expect.any(Error));
    warned.mockRestore();
  });

  /* W9 review N5: a marked row whose workspace was removed is gone, not unknown. */
  it('should give up a separation whose workspace no longer exists, as one whose directory is gone', async () => {
    const copy = separateWith(minted);
    separation.crashAt = 'identity';
    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
      'crashed at identity',
    );
    const { providerBasePath: _base, backend: _backend, ...rest } = separation.rows.get(minted)!;
    separation.rows.set(minted, { ...rest, backend: 'webaccess', workspaceId: 'removed', providerBasePath: 'copy' });

    await copy.commands.resumeSeparations();

    expect(separation.rows.get(minted)?.separating).toBeUndefined();
    expect(copy.files.get(`/projects/${minted}/.tau/project.json`)).toBe(identityOf(p1));
  });

  /* W9 review N5: a marked row whose folder is not connected yet is unknown, and is left for the next start. */
  it('should leave a separation whose folder is not connected yet for the next start', async () => {
    const copy = separateWith(minted);
    separation.crashAt = 'identity';
    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
      'crashed at identity',
    );
    const { providerBasePath: _base, backend: _backend, ...rest } = separation.rows.get(minted)!;
    separation.rows.set(minted, { ...rest, backend: 'webaccess', workspaceId: 'picked', providerBasePath: 'copy' });
    separation.workspaces = [{ workspaceId: 'picked', name: 'Picked' }];
    const refused = Object.assign(new Error('The folder is not connected.'), { name: 'NotAllowedError' });
    copy.disk.failure = refused;

    await expect(copy.commands.resumeSeparations()).rejects.toBe(refused);

    expect(separation.rows.get(minted)?.separating).toBeDefined();
  });

  /* W9 review: the hold record is read as the revisions read it; one they cannot parse names nothing to write. */
  it.each([
    ['another version', (becomes: string) => JSON.stringify({ version: 2, separated: becomes })],
    ['not JSON', () => '{ "version": 1, "separated": '],
  ])(
    'should write no identity over a hold record the revisions cannot read (%s), and keep the mark',
    async (_name, record) => {
      const copy = separateWith(minted);
      separation.crashAt = 'identity';
      await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
        'crashed at identity',
      );
      separation.crashAt = undefined;
      copy.files.set(holdPath, record(copy.hold.separated!));

      await expect(copy.commands.resumeSeparations()).rejects.toThrow('hold record cannot be read');

      expect(copy.files.get(`/projects/${minted}/.tau/project.json`)).toBe(identityOf(p1));
      expect([...copy.chats.values()].map((chat) => chat.resourceId)).toEqual([p1, p1]);
      expect(separation.rows.get(minted)?.separating?.projectId).toBe(copy.hold.separated);
    },
  );

  /* W9 review N7: a memory row is never held, so it is never separated and a mark on one is never finished. */
  it('should refuse to separate a memory row, and give up a mark on one without writing its identity', async () => {
    const copy = separateWith(minted);
    const { providerBasePath: _base, backend: _backend, ...rest } = separation.rows.get(minted)!;
    separation.rows.set(minted, {
      ...rest,
      backend: 'memory',
      storageRootKey: 'memory:copy',
      providerBasePath: 'copy',
    });

    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow();
    expect(copy.holdRevisions).not.toHaveBeenCalled();

    /* A mark on one, however it came (an older build), with a record naming the separation. */
    separation.rows.set(minted, { ...separation.rows.get(minted)!, separating: { projectId: p2 } });
    await copy.commands.resumeSeparations();

    expect(separation.rows.get(minted)?.separating).toBeUndefined();
    expect(copy.files.get(`/projects/${minted}/.tau/project.json`)).toBe(identityOf(p1));
  });

  /* W9 review M3: a marked row whose directory is gone, and one row's failure among others. */
  it('should write nothing into a directory that is gone, and clear the mark so the planned drop applies', async () => {
    const copy = separateWith(minted);
    separation.crashAt = 'identity';
    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
      'crashed at identity',
    );
    copy.disk.gone = true;
    copy.files.delete(`/projects/${minted}/.tau/project.json`);

    await copy.commands.resumeSeparations();

    expect(copy.files.has(`/projects/${minted}/.tau/project.json`)).toBe(false);
    expect(separation.rows.get(minted)).toMatchObject({
      workingCopyId: minted,
      projectId: p1,
    });
    expect(separation.rows.get(minted)?.separating).toBeUndefined();
    expect(copy.chats.get('c1')?.resourceId).toBe(p1);
  });

  it('should finish every other separation and release when one row fails, then report the failure', async () => {
    const copy = separateWith(minted);
    separation.crashAt = 'identity';
    await expect(copy.commands.makeSeparateProject(routeIdOf(p1), copy.holdRevisions)).rejects.toThrow(
      'crashed at identity',
    );
    const failure = Object.assign(new Error('the folder could not be read'), {
      code: 'EIO',
    });
    copy.disk.failure = failure;
    /* A migrated row an earlier separation moved: its old key still owes a release. */
    const old = examplePrefixedId(idPrefix.project, 'p2') as unknown as string;
    separation.dropped = [
      {
        workingCopyId: old,
        projectId: p2,
        reason: 'separated',
        successor: fresh,
      },
    ];

    await expect(copy.commands.resumeSeparations()).rejects.toBe(failure);

    expect(copy.released).toEqual([old]);
    expect(separation.dropped).toEqual([]);
    /* The failed row is left as it was, for the next start. */
    expect(separation.rows.get(minted)?.separating).toBeDefined();
  });

  it('should finish nothing and release nothing when no separation is under way', async () => {
    const copy = separateWith(minted);

    await copy.commands.resumeSeparations();

    expect(copy.files.get(`/projects/${minted}/.tau/project.json`)).toBe(identityOf(p1));
    expect(copy.released).toEqual([]);
  });
});

/*
 * W9, OQ1 option B: a whole copied folder is asked once. The line reads the folder's held copies and the choice
 * recorded for this copy; the choice is recorded on every held copy of the folder and on no other row.
 */
describe('ProjectCommands held copies of a copied folder (project identity W9, OQ1)', () => {
  type Host = ProjectCommandsHost<ProjectLibraryWorker, Projection>;
  const keyOf = (letter: string): WorkingCopyId =>
    workingCopyIdSchema.parse(examplePrefixedId(idPrefix.workingCopy, letter));
  const a = keyOf('ca');
  const b = keyOf('cb');
  const c = keyOf('cc');
  const outside = keyOf('co');
  const unheld = keyOf('cu');
  /** A copy in the connected folder `workspaceId`, its directory named for its project. */
  const copyRow = (
    workingCopyId: string,
    placed: Readonly<{ directory: string; workspaceId: string }>,
    extra: Record<string, unknown> = {},
  ): ModelRow => ({
    workingCopyId,
    projectId: examplePrefixedId(idPrefix.project, placed.directory),
    origin: 'discovered',
    backend: 'webaccess',
    workspaceId: placed.workspaceId,
    providerBasePath: placed.directory,
    ...extra,
  });

  /** Three held copies in the copied folder `w-copy`, a held copy in another folder, and a copy there not held. */
  const copiedFolder = () => {
    separation.routeId = a;
    separation.workspaces = [
      { workspaceId: 'w-copy', name: 'Projects (copy)' },
      { workspaceId: 'w-other', name: 'Projects' },
    ];
    separation.rows = new Map(
      [
        copyRow(a, { directory: 'pa', workspaceId: 'w-copy' }, { recordDevices: { current: ['d1'], retired: ['d0'] } }),
        copyRow(b, { directory: 'pb', workspaceId: 'w-copy' }, { cloudHeld: { devices: ['d0'] } }),
        copyRow(c, { directory: 'pc', workspaceId: 'w-copy' }, { recordDevices: { current: ['d2'], retired: ['d0'] } }),
        copyRow(
          unheld,
          { directory: 'pu', workspaceId: 'w-copy' },
          { recordDevices: { current: ['d3'], retired: [] } },
        ),
        copyRow(outside, { directory: 'po', workspaceId: 'w-other' }, { cloudHeld: { devices: ['d0'] } }),
      ].map((row) => [row.workingCopyId, row]),
    );
    separation.holds = new Map([
      ['pa', true],
      ['pc', true],
      ['pu', false],
    ]);
    const host = mock<Host>({
      /* A copy per host, as above. */
      services: { ...services },
      whenDiscoveryReady: async () => undefined,
      /* No copy's identity names a separation yet: each directory still holds its own project. */
      facade: async () =>
        ({
          scopedStorage: {},
          recordFiles: {
            readFile: async () => {
              throw Object.assign(new Error('missing'), { code: 'ENOENT' });
            },
          },
        }) as unknown as ProjectLibraryRootFacade,
    });
    return new ProjectCommands(host);
  };

  it('should offer one choice for the three held copies of a copied folder, and record it on each', async () => {
    const commands = copiedFolder();

    const offered = await commands.heldCopyChoice(a);
    expect(offered).toEqual({
      folder: { name: 'Projects (copy)', copies: [a, b, c], projects: 3, observed: { [a]: 0, [b]: 0, [c]: 0 } },
    });
    await expect(
      commands.recordHeldChoice(offered.folder!.copies, 'separate', offered.folder!.observed),
    ).resolves.toEqual([a, b, c]);

    for (const key of [a, b, c]) {
      expect(separation.rows.get(key)?.['heldChoice']).toBe('separate');
    }
    /* A copy outside the folder and a copy in it that is not held are unaffected. */
    expect(separation.rows.get(outside)?.['heldChoice']).toBeUndefined();
    expect(separation.rows.get(unheld)?.['heldChoice']).toBeUndefined();
    await expect(commands.heldCopyChoice(a)).resolves.toMatchObject({
      choice: 'separate',
    });
  });

  /* W9 review: b's Keep in sync finished after the offer was read; the choice made for its hold is not recorded on it. */
  it('should not record the folder choice on a copy whose hold ended after it was offered', async () => {
    const commands = copiedFolder();
    separation.rows.set(b, { ...separation.rows.get(b)!, holdsEnded: 1 });
    const offered = await commands.heldCopyChoice(a);
    expect(offered.folder?.observed).toEqual({ [a]: 0, [b]: 1, [c]: 0 });
    separation.rows.set(b, { ...separation.rows.get(b)!, holdsEnded: 2 });

    await expect(
      commands.recordHeldChoice(offered.folder!.copies, 'separate', offered.folder!.observed),
    ).resolves.toEqual([a, c]);

    expect(separation.rows.get(b)?.['heldChoice']).toBeUndefined();
  });

  it('should offer no folder choice for a copy that is the only held copy of its folder', async () => {
    const commands = copiedFolder();
    separation.routeId = outside;

    await expect(commands.heldCopyChoice(outside)).resolves.toEqual({});
  });

  it('should count one project for copies of one original (W9 review M2)', async () => {
    const commands = copiedFolder();
    for (const key of [b, c]) {
      separation.rows.set(key, {
        ...separation.rows.get(key)!,
        projectId: separation.rows.get(a)!.projectId,
      });
    }

    await expect(commands.heldCopyChoice(a)).resolves.toMatchObject({
      folder: { copies: [a, b, c], projects: 1 },
    });
  });

  it('should answer no choice for a row a separation is under way on (W9 review M1)', async () => {
    const commands = copiedFolder();
    await commands.recordHeldChoice([a], 'keep');
    separation.rows.set(a, {
      ...separation.rows.get(a)!,
      separating: { projectId: p2 },
    });

    const offered = await commands.heldCopyChoice(a);

    expect(offered.choice).toBeUndefined();
  });

  it('should drop the row’s mark, release the hold, then drop every recorded choice on Keep in sync (W9 review N1)', async () => {
    const commands = copiedFolder();
    await commands.recordHeldChoice([a, b], 'keep');
    separation.rows.set(a, {
      ...separation.rows.get(a)!,
      separating: { projectId: p2 },
    });
    const releaseHold = vi.fn(async () => {
      expect(separation.rows.get(a)?.separating).toBeUndefined();
      expect(separation.rows.get(a)?.['heldChoice']).toBe('keep');
    });

    await commands.keepInSync(a, releaseHold);

    expect(releaseHold).toHaveBeenCalledOnce();
    expect(separation.rows.get(a)?.['heldChoice']).toBeUndefined();
    expect(separation.rows.get(a)?.separating).toBeUndefined();
    expect(separation.rows.get(b)?.['heldChoice']).toBe('keep');
  });

  it('should leave the row as it is when the hold could not be released', async () => {
    const commands = copiedFolder();
    await commands.recordHeldChoice([a], 'keep');

    await expect(
      commands.keepInSync(a, async () => {
        throw new Error('CLOUD_UNNAMED');
      }),
    ).rejects.toThrow('CLOUD_UNNAMED');
    expect(separation.rows.get(a)?.['heldChoice']).toBe('keep');
  });
});

/* W7 review (data loss): with no locator the delete targets the copy the route binds, never another copy in its place. */
describe('ProjectCommands.permanentlyDeleteProject, by its route', () => {
  type Host = ProjectCommandsHost<ProjectLibraryWorker, Projection>;
  const routed = workingCopyIdSchema.parse(examplePrefixedId(idPrefix.workingCopy, 'routed'));

  afterEach(() => {
    separation.rows = new Map();
    forgetWorkingCopies([routed]);
  });

  const commandsOver = (relativeDirectory: string) => {
    separation.routeId = '';
    const row = {
      workingCopyId: routed,
      projectId: p1,
      origin: 'discovered',
      backend: 'opfs',
      providerBasePath: 'mine',
    } as const;
    separation.rows = new Map([[routed, row]]);
    /* The row as the store's own read remembers it, so the route's keys resolve. */
    rememberWorkingCopies([row as WorkingCopyRow]);
    const worker = mock<ProjectLibraryWorker>();
    const abandon = vi.fn();
    const host = mock<Host>({
      services: { ...services },
      whenDiscoveryReady: async () => undefined,
      readiedWorker: async () => worker,
      facade: async () => mock<ProjectLibraryRootFacade>(),
      beginMutation: async () => mock<Awaited<ReturnType<Host['beginMutation']>>>({ abandon }),
      /* The pass finds one copy of the project, at `relativeDirectory`. */
      discover: async () => ({
        roots: [{ status: 'complete', root: { backend: 'opfs' } }],
        entries: [
          {
            status: 'valid',
            projectId: projectIdSchema.parse(p1),
            manifest: {
              $schema: 'https://tau.new/schemas/tau-v1.json',
              name: 'Copy',
              description: '',
              tags: [],
              assets: {},
            },
            locator: { backend: 'opfs', storageRootKey: 'opfs:origin', relativeDirectory },
          },
        ],
      }),
    });
    return { commands: new ProjectCommands(host), worker, abandon };
  };

  it('should refuse, asking for a refresh, when the copy the route binds is not found and another copy is', async () => {
    const { commands, worker, abandon } = commandsOver('another-copy');

    await expect(commands.permanentlyDeleteProject(routed)).rejects.toThrow('refresh the library and try again');

    expect(worker.beginPermanentDeleteProject).not.toHaveBeenCalled();
    expect(abandon).toHaveBeenCalledOnce();
  });
});
