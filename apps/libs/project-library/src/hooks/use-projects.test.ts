import { useSyncExternalStore } from 'react';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatStorage } from '#types/chat-storage.types.js';
import { mock } from 'vitest-mock-extended';
import type { Chat } from '@taucad/chat';
import type {
  ProjectCommands,
  ProjectCommandsServices,
  ProjectLibraryChatSessions,
} from '#runtime/project-library-commands.js';
import type { ProjectLibraryWorker } from '#types/project-library-io.types.js';
import type { ProjectsInputs } from '#hooks/use-projects.js';

/* Discovery yields well-formed project ids, and the listing parses them (W1). */
const oneId = examplePrefixedId(idPrefix.project, 'one');
/* Project ids, as the quiescence reads parse them into their copy's key (project identity W3). */
const closedId = examplePrefixedId(idPrefix.project, 'closed');
const liveId = examplePrefixedId(idPrefix.project, 'live');
const trashedId = examplePrefixedId(idPrefix.project, 'trashed');

/** A chat projection as far as the catch-up reads it: caught up once its ledger reaches the log's end. */
type Projection = Readonly<{ ledger: Readonly<{ position: Readonly<{ cursor: number }> }>; endCursor: number }>;
type ProjectClosePlan = Awaited<ReturnType<ProjectLibraryChatSessions<Projection>['getProjectClosePlan']>>;
const isCaughtUp = (projection: Projection): boolean => projection.ledger.position.cursor >= projection.endCursor;

const { projectManager, query, registry, useQuery, worker, chats } = vi.hoisted(() => {
  const listeners = new Set<
    (snapshot: { context: { refs: Readonly<Record<string, Record<string, unknown>>> } }) => void
  >();
  let references: Readonly<Record<string, Record<string, unknown>>> = {};
  const operations: string[] = [];
  const queryState: { isLoading: boolean; data: unknown } = { isLoading: false, data: undefined };
  const actor = {
    getSnapshot: () => ({ context: { refs: references } }),
    subscribe: (
      listener: (snapshot: { context: { refs: Readonly<Record<string, Record<string, unknown>>> } }) => void,
    ) => {
      listeners.add(listener);
      return { unsubscribe: () => listeners.delete(listener) };
    },
    send: (event: { readonly type: string; readonly projectId?: string }) => {
      if (event.type !== 'close' || event.projectId === undefined) {
        return;
      }
      operations.push(`close:${event.projectId}`);
      references = Object.fromEntries(Object.entries(references).filter(([id]) => id !== event.projectId));
      for (const listener of listeners) {
        listener(actor.getSnapshot());
      }
    },
  };
  return {
    projectManager: {
      getProjectListing: vi.fn(async (): Promise<unknown> => undefined),
      getChatsForResource: vi.fn(async (): Promise<Array<{ id: string }>> => []),
      deleteProject: vi.fn(async (projectId: string) => {
        operations.push(`trash:${projectId}`);
        return true;
      }),
      permanentlyDeleteProject: vi.fn(
        async (projectId: string): Promise<{ status: 'deleted' } | { status: 'cancelled'; cancellation: unknown }> => {
          operations.push(`delete:${projectId}`);
          return { status: 'deleted' };
        },
      ),
    },
    query: queryState,
    registry: {
      actor,
      live: (projectId: string) => {
        references = { ...references, [projectId]: {} };
      },
      reset: () => {
        references = {};
        listeners.clear();
        operations.length = 0;
      },
      operations,
    },
    useQuery: vi.fn((_options: Record<string, unknown>) => ({
      data: queryState.data,
      /* TanStack reports a *disabled* query as pending-but-not-loading, which is
       * the whole point of the readiness pin below. */
      isLoading: queryState.isLoading,
      error: undefined,
      refetch: vi.fn(),
    })),
    worker: { isLoading: false },
    chats: {
      observed: [] as string[],
      projection: undefined as { ledger: { position: { cursor: number } }; endCursor: number } | undefined,
      plan: { liveChatIds: [] as string[] },
      logs: new Map<string, string>(),
    },
  };
});

vi.mock('@tanstack/react-query', () => ({
  useQuery,
  useQueryClient: () => ({ invalidateQueries: vi.fn(), removeQueries: vi.fn() }),
}));

/* The quiescence check and the session close are the library's commands since A4a (row L7): the real ones, over the
 * registry and chat-store doubles below. */
/** The library's listing query, as `useProjectManager()` hands it down. */
const listingQuery = vi.hoisted(() => ({ queryKey: ['projects'], queryFn: async () => undefined }));

const commands = vi.hoisted(() => ({
  current: undefined as
    | Pick<ProjectCommands, 'verifyProjectQuiescent' | 'leaseQuiescentProject' | 'closeProjectSession'>
    | undefined,
}));

/* The headless half (W30): a log reading `running` holds a run that has not ended; the lease records its release. */
const leases = vi.hoisted(() => ({
  taken: [] as Array<Readonly<{ projectId: string; chatIds: readonly string[] }>>,
  releasedAfter: undefined as readonly string[] | undefined,
}));
vi.mock('@taucad/agent-host', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  unsettledLogRun: (bytes: Uint8Array<ArrayBuffer>) =>
    new TextDecoder().decode(bytes) === 'running' ? { runId: 'run_1', state: 'running' } : undefined,
}));
vi.mock('@taucad/agent-host/browser', () => ({
  leaseChatLogs: async (input: { projectId: string; chatIds: readonly string[] }) => {
    leases.taken.push(input);
    return {
      status: 'held',
      lost: () => false,
      release: () => {
        leases.releasedAfter = [...registry.operations];
      },
    };
  },
}));

const projectManagerDouble = await (async () => {
  const commandsModule = await import('#runtime/project-library-commands.js');
  const notCalled = async (): Promise<never> => {
    throw new Error('not called in this test');
  };
  const chatStore = mock<ProjectLibraryChatSessions<Projection>>({
    observedChatIdsOf: () => chats.observed,
    getProjection: () => (chats.projection === undefined ? undefined : mock<Projection>(chats.projection)),
    getProjectClosePlan: async () => mock<ProjectClosePlan>(chats.plan),
  });
  const chatSource = mock<ChatStorage>({
    getChatsForResource: async () => {
      const stored = await projectManager.getChatsForResource();
      return stored.map(({ id }) => mock<Chat>({ id, name: id }));
    },
    readChatLog: async (_workingCopyId, chatId) => new TextEncoder().encode(chats.logs.get(chatId) ?? ''),
  });
  const built = new commandsModule.ProjectCommands<ProjectLibraryWorker, Projection>({
    services: mock<ProjectCommandsServices<Projection>>({ isCaughtUp }),
    failedDeletes: () => new Set(),
    facade: notCalled,
    chatStore: () => undefined,
    readChats: async (operation) => operation(chatSource),
    readiedWorker: notCalled,
    whenDiscoveryReady: notCalled,
    whenReplaysDrained: notCalled,
    discover: notCalled,
    beginMutation: notCalled,
    replayForPerson: notCalled,
    invalidateProjectListing: notCalled,
    invalidateListing: () => undefined,
    refreshListingRows: notCalled,
    invalidateProject: () => undefined,
    forgetProject: () => undefined,
    noteLibraryChanged: () => undefined,
    sessions: () => registry.actor,
    chatSessions: () => chatStore,
  });
  commands.current = {
    verifyProjectQuiescent: built.verifyProjectQuiescent,
    leaseQuiescentProject: built.leaseQuiescentProject,
    closeProjectSession: built.closeProjectSession,
  };
  /* The project manager as `useProjectManager()` hands it down on each render: only the members these rows read. */
  return (): ProjectsInputs['projectManager'] =>
    ({
      ...commands.current,
      getProjectListing: projectManager.getProjectListing,
      getChatsForResource: projectManager.getChatsForResource,
      updateProject: vi.fn(),
      getProject: vi.fn(),
      deleteProject: projectManager.deleteProject,
      restoreProject: vi.fn(),
      permanentlyDeleteProject: projectManager.permanentlyDeleteProject,
      duplicateProject: vi.fn(),
      isLoading: worker.isLoading,
      projectListingQuery: listingQuery,
    }) as unknown as ProjectsInputs['projectManager'];
})();

/* The chat session store stops a project's live composer records; the view exceptions drop its rows. */
const chatSessions: ProjectsInputs['chatSessions'] = {
  removeProject: async (projectId: string) => {
    registry.operations.push(`remove-composers:${projectId}`);
  },
};
const viewExceptions: ProjectsInputs['viewExceptions'] = { dropProject: () => undefined };

const { useProjects: useProjectListing } = await import('#hooks/use-projects.js');

/** The hook as the app's binding calls it, over the doubles above. */
// oxlint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- the hook's inferred result
const useProjects = (options?: Parameters<typeof useProjectListing>[1]) =>
  useProjectListing({ projectManager: projectManagerDouble(), chatSessions, viewExceptions }, options);

const listingQueryOptions = (): Record<string, unknown> => {
  useQuery.mockClear();
  renderHook(() => useProjects());
  return useQuery.mock.calls[0]![0];
};

describe('useProjects readiness', () => {
  afterEach(() => {
    worker.isLoading = false;
    query.isLoading = false;
    registry.reset();
  });

  /*
   * The worker window is the one shape that used to render `No projects yet`
   * over a live project: the query is disabled until the object store is up,
   * and a disabled query is not `isLoading`, so every consumer read "no
   * projects" from a listing that had not run once (P67).
   */
  it('reports loading across the window where its own query is disabled', () => {
    worker.isLoading = true;
    useQuery.mockClear();
    const { result } = renderHook(() => useProjects());

    expect(useQuery.mock.calls[0]![0]['enabled']).toBe(false);
    expect(result.current.isLoading).toBe(true);
  });

  it('leaves loading to the query once the worker is up', () => {
    useQuery.mockClear();
    const { result } = renderHook(() => useProjects());

    expect(useQuery.mock.calls[0]![0]['enabled']).toBe(true);
    expect(result.current.isLoading).toBe(false);
  });

  it('reports loading while the worker is up and its query is loading', () => {
    query.isLoading = true;
    useQuery.mockClear();
    const { result } = renderHook(() => useProjects());

    expect(useQuery.mock.calls[0]![0]['enabled']).toBe(true);
    expect(result.current.isLoading).toBe(true);
  });
});

describe('useProjects reference stability (U2)', () => {
  afterEach(() => {
    query.data = undefined;
  });

  it('should return the same projects array across renders before the listing answers', () => {
    const { result, rerender } = renderHook(() => useProjects());
    const first = result.current.projects;

    rerender();

    expect(result.current.projects).toBe(first);
  });

  it('should return the same projects array across renders while the listing is unchanged', () => {
    query.data = {
      projects: [
        {
          projectId: oneId,
          manifest: { name: 'One' },
          library: { workingCopyId: oneId, projectId: oneId, lastActivityAt: 1 },
          locator: { backend: 'opfs' },
        },
      ],
      conflicts: [],
      recoveries: [],
      workspaceBindingRepairs: [],
    };
    const { result, rerender } = renderHook(() => useProjects());
    const first = result.current.projects;

    rerender();

    expect(first).toMatchObject([{ id: oneId, name: 'One' }]);
    expect(result.current.projects).toBe(first);
  });
});

describe('useProjects deletion', () => {
  afterEach(() => {
    registry.reset();
    chats.observed = [];
    chats.projection = undefined;
    chats.plan = { liveChatIds: [] };
    chats.logs.clear();
    leases.taken.length = 0;
    leases.releasedAfter = undefined;
    projectManager.getChatsForResource.mockResolvedValue([]);
    vi.clearAllMocks();
  });

  /* FW3, "cancel and say so": a cancelled delete removed nothing, so the project's view exceptions stay. */
  it('keeps the view exceptions of a project whose delete was cancelled, and returns the outcome', async () => {
    const drop = vi.spyOn(viewExceptions, 'dropProject');
    const cancelled = {
      status: 'cancelled',
      cancellation: { operationId: 'req_x', projectId: closedId, unavailable: [] },
    } as const;
    projectManager.permanentlyDeleteProject.mockResolvedValueOnce(cancelled);
    const { result } = renderHook(() => useProjects());

    const outcome = await act(async () => result.current.permanentlyDeleteProject(closedId));

    expect(outcome).toEqual(cancelled);
    expect(drop).not.toHaveBeenCalled();
  });

  /* #2303: a closed project's chats are read from their logs under a lease; it is never asked to be opened. */
  it('permanently deletes a closed project whose chat logs hold no unended run, under their lease', async () => {
    projectManager.getChatsForResource.mockResolvedValue([{ id: 'settled-chat' }]);
    const { result } = renderHook(() => useProjects());
    await act(async () => result.current.permanentlyDeleteProject(closedId));
    /* Verified once, then held through the delete. */
    expect(leases.taken).toEqual([
      { projectId: closedId, chatIds: ['settled-chat'] },
      { projectId: closedId, chatIds: ['settled-chat'] },
    ]);
    expect(registry.operations).toEqual([`remove-composers:${closedId}`, `delete:${closedId}`]);
    /* Released only once the delete is done. */
    expect(leases.releasedAfter).toEqual([`remove-composers:${closedId}`, `delete:${closedId}`]);
  });

  it('refuses permanent deletion of a closed project whose chat log holds a run that has not ended', async () => {
    projectManager.getChatsForResource.mockResolvedValue([{ id: 'running-chat' }]);
    chats.logs.set('running-chat', 'running');
    const { result } = renderHook(() => useProjects());
    await expect(result.current.permanentlyDeleteProject(closedId)).rejects.toThrow(
      /running-chat" has a run that has not ended/u,
    );
    expect(projectManager.permanentlyDeleteProject).not.toHaveBeenCalled();
  });

  it('refuses Trash while an observed run is continuing, before closing the session', async () => {
    registry.live(liveId);
    projectManager.getChatsForResource.mockResolvedValue([{ id: 'unseen-chat' }]);
    chats.observed = ['unseen-chat'];
    chats.projection = { ledger: { position: { cursor: 1 } }, endCursor: 1 };
    chats.plan = { liveChatIds: ['unseen-chat'] };
    const { result } = renderHook(() => useProjects());
    await expect(result.current.deleteProject(liveId)).rejects.toThrow(/running/u);
    expect(registry.operations).toEqual([]);
    expect(projectManager.deleteProject).not.toHaveBeenCalled();
  });

  it('closes a live project before trashing it so the live header drops with the row', async () => {
    registry.live(liveId);
    const { result } = renderHook(() => {
      const { deleteProject } = useProjects();
      const liveCount = useSyncExternalStore(
        (listener) => {
          const subscription = registry.actor.subscribe(listener);
          return () => subscription.unsubscribe();
        },
        () => Object.keys(registry.actor.getSnapshot().context.refs).length,
      );
      return { deleteProject, header: `Live now · ${String(liveCount)} project` };
    });
    expect(result.current.header).toBe('Live now · 1 project');

    await act(async () => result.current.deleteProject(liveId));

    expect(result.current.header).toBe('Live now · 0 project');
    expect(registry.actor.getSnapshot().context.refs).not.toHaveProperty(liveId);
    expect(registry.operations).toEqual([`close:${liveId}`, `trash:${liveId}`]);
    expect(projectManager.deleteProject).toHaveBeenCalledExactlyOnceWith(liveId);
  });

  it('closes a live project before permanently deleting it', async () => {
    registry.live(liveId);
    const { result } = renderHook(() => useProjects());

    await act(async () => result.current.permanentlyDeleteProject(liveId));

    expect(registry.actor.getSnapshot().context.refs).not.toHaveProperty(liveId);
    // Live composer records stop before their directory goes, so none is written back (D11).
    expect(registry.operations).toEqual([`close:${liveId}`, `remove-composers:${liveId}`, `delete:${liveId}`]);
    expect(projectManager.permanentlyDeleteProject).toHaveBeenCalledExactlyOnceWith(liveId);
  });

  it('deletes one copy by its folder and keeps what the other copy still holds (W0)', async () => {
    registry.live(liveId);
    const locator = { backend: 'opfs', storageRootKey: 'opfs:origin', relativeDirectory: 'copy' } as const;
    const { result } = renderHook(() => useProjects());

    await act(async () => result.current.deleteProjectCopy(liveId, locator));

    // The project lives on in the other copy, so its live composer records are not stopped.
    expect(registry.operations).toEqual([`close:${liveId}`, `delete:${liveId}`]);
    expect(projectManager.permanentlyDeleteProject).toHaveBeenCalledExactlyOnceWith(liveId, locator);
  });
});

describe('useProjects listing query', () => {
  it('does not poll: worker filesystem events and cross-tab broadcasts drive invalidation', () => {
    expect(listingQueryOptions()).not.toHaveProperty('refetchInterval');
  });

  it('keeps a short stale window so rapid navigations reuse the last scan', () => {
    expect(listingQueryOptions()['staleTime']).toBe(3000);
  });

  it('leaves window-focus refetching at its default so a backgrounded tab refreshes on return', () => {
    expect(listingQueryOptions()).not.toHaveProperty('refetchOnWindowFocus');
  });

  /* Two keys meant two whole-workspace discovery passes per navigation (W21 / D19). */
  it('reads one key whichever scope the caller asks for', () => {
    useQuery.mockClear();
    renderHook(() => useProjects());
    renderHook(() => useProjects({ scope: 'all' }));

    const keys = useQuery.mock.calls.map((call) => JSON.stringify(call[0]['queryKey']));
    expect(new Set(keys).size).toBe(1);
  });

  it('filters the shared listing to the scope it is asked for', () => {
    const entry = (id: string, deletedAt?: number) => ({
      projectId: id,
      manifest: { name: id },
      library: {
        workingCopyId: id,
        projectId: id,
        lastActivityAt: 1,
        ...(deletedAt === undefined ? {} : { deletedAt }),
      },
      locator: { backend: 'indexeddb' },
    });
    query.data = {
      projects: [entry(liveId), entry(trashedId, 5)],
      conflicts: [],
      recoveries: [],
      workspaceBindingRepairs: [],
    };

    const visible = renderHook(() => useProjects());
    const trash = renderHook(() => useProjects({ scope: 'trash' }));
    const all = renderHook(() => useProjects({ scope: 'all' }));

    expect(visible.result.current.projects.map(({ id }) => id)).toEqual([liveId]);
    /* #2305: the Trash is the trashed projects alone, never the live ones beside them. */
    expect(trash.result.current.projects.map(({ id }) => id)).toEqual([trashedId]);
    expect(all.result.current.projects.map(({ id }) => id)).toEqual([liveId, trashedId]);
    query.data = undefined;
  });

  /* D9: the hook queries with the library's listing query, so the library alone writes the listing. */
  it("queries the listing with the library's own key and function", () => {
    const options = listingQueryOptions();
    expect(options['queryKey']).toBe(listingQuery.queryKey);
    expect(options['queryFn']).toBe(listingQuery.queryFn);
  });
});
