// @vitest-environment jsdom
import type { CreatedChat } from '@taucad/project-library/types/chat-storage.types';
import type { ChatId } from '@taucad/project-core/chat-id';
import { testChatId } from '#services/agent-ids.fixture.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { projectIdSchema } from '@taucad/types';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import type { Chat } from '@taucad/chat';
import type { ChatError } from '@taucad/types';
import type { RevisionStatusProjection } from '@taucad/revisions';
import * as revisionsPackage from '@taucad/revisions';
import type { ChatSidebarState } from '@taucad/chat-ui/types/chat-sidebar.types';
import * as questionTool from '@taucad/chat-ui/utils/question-tool';
import { createProjectListItemFixture } from '@taucad/project-library/runtime/project-library.fixture';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import { chatSessionMachine } from '#machines/chat-session.machine.js';
import type { ChatRunPhase, ChatSessionActorRef, ChatSessionMachineEvent } from '#machines/chat-session.machine.js';
import { projectSessionMachine } from '#machines/project-session.machine.js';
import type { ProjectSessionActorRef, ProjectSessionCloseReason } from '#machines/project-session.machine.js';
import type { SessionsActorRef, SessionsProjectStatus } from '#machines/sessions.machine.js';
import type { ChatSessionStore } from '#services/chat-session-store.js';
import type * as ProjectionLogic from '#machines/chat-projection.logic.js';

import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import { peekRevisionClient } from '@taucad/revisions-ui/services/revision-client-registry';
import { useSessions } from '#hooks/use-sessions.js';
import {
  chatStatusLabel,
  readProjectStatus,
  selectChatFacts,
  selectProjectFacts,
  selectProjectRow,
  selectListedChatStatus,
  selectSessionChatStatus,
  useChatSidebarStatus,
  useProjectSidebarRow,
  useSidebarCommands,
} from '#hooks/use-sidebar-status.js';
import type { ChatSidebarStatus, ProjectSidebarRow } from '#hooks/use-sidebar-status.js';
import { publishRecordIssue } from '#workbench-records/record-issues.js';
import { toSnapshotCallback } from '@taucad/ui-core/lib/xstate-test.utils';
import type { SnapshotListener } from '@taucad/ui-core/lib/xstate-test.utils';

const keyGearbox = routeKeyFixture('gearbox');
const keyQuadcopter = routeKeyFixture('quadcopter');
const keyDesk = routeKeyFixture('desk');

const keyBracket = routeKeyFixture('bracket');
const keyEnclosure = routeKeyFixture('enclosure');

/* The registry and the revision clients are the hooks' two inputs. A chat with a session reads its log (TD4): each
 * chat's run, calls in flight and open approvals are set on a stand-in log below, through the projection's own
 * selectors, so the row's derivation is what is under test. The chat machines stay real: they are the chats' roots, and
 * their `revision` region still carries the branch and dirty facets. */

type LogFacts = {
  lifecycle?: string;
  failure?: string;
  tools: { count: number; toolName?: string };
  approvals: number;
};

const logs = vi.hoisted(() => ({
  facts: new Map<string, LogFacts>(),
  listeners: new Map<string, Set<() => void>>(),
  /** The stand-in projection of each chat, which only the selectors below read. */
  projections: new Map<string, Record<string, unknown>>(),
}));

vi.mock('#machines/chat-projection.logic.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ProjectionLogic>();
  const standIn = (projection: Readonly<Record<string, unknown>>): LogFacts | undefined => {
    const chatId = (projection as { readonly standInLog?: string }).standInLog;
    return chatId === undefined ? undefined : logs.facts.get(chatId);
  };
  return {
    ...actual,
    selectCaughtUp: (projection: ProjectionLogic.ChatProjection) =>
      standIn(projection) === undefined ? actual.selectCaughtUp(projection) : true,
    selectCurrentRun: (projection: ProjectionLogic.ChatProjection) => {
      const facts = standIn(projection);
      if (facts === undefined) {
        return actual.selectCurrentRun(projection);
      }
      return facts.lifecycle === undefined ? undefined : { runId: 'run_1', lifecycle: facts.lifecycle };
    },
    selectToolsInFlight: (projection: ProjectionLogic.ChatProjection) =>
      standIn(projection)?.tools ?? actual.selectToolsInFlight(projection),
    selectOpenInterrupts: (projection: ProjectionLogic.ChatProjection) => {
      const facts = standIn(projection);
      return facts === undefined
        ? actual.selectOpenInterrupts(projection)
        : Object.fromEntries(Array.from({ length: facts.approvals }, (_, index) => [`interrupt_${String(index)}`, {}]));
    },
    selectRunFailure: (projection: ProjectionLogic.ChatProjection, runId: string) => {
      const facts = standIn(projection);
      return facts === undefined ? actual.selectRunFailure(projection, runId) : facts.failure;
    },
  };
});
vi.mock('#hooks/use-cloud-projects.js', () => ({ useTauCloudIntent: () => undefined }));
/* A5b: a person's open goes to focus, which opens with the request it kept (I4). */
const focusSend = vi.hoisted(() => vi.fn());
vi.mock('#hooks/use-sessions.js', () => ({
  useSessions: vi.fn(),
  useFocus: () => ({ focus: { send: focusSend }, bindings: {} }),
  useLiveRouteKeys: () => Object.keys(fakeRegistry.refs),
  useProjectLiveness: (projectId: string) => ({
    projectId,
    live: fakeRegistry.refs[projectId] !== undefined,
    status: undefined,
    closedReason: fakeRegistry.closed[projectId]?.reason,
    policyRefusal: undefined,
  }),
}));
vi.mock('@taucad/revisions-ui/services/revision-client-registry', () => ({ peekRevisionClient: vi.fn() }));
vi.mock('#hooks/chat-session-store-provider.js', () => ({ useChatSessionStore: vi.fn() }));
vi.mock('#hooks/use-chats.js', () => ({
  useChats: () => ({
    chats: sidebarChats,
    isLoading: false,
    error: undefined,
    updateChatName: vi.fn(),
    deleteChat: vi.fn(),
  }),
}));
vi.mock('#hooks/use-chat-records.js', () => ({
  useChatRecords: () => ({ chats: sidebarChats, isLoading: false, error: undefined }),
}));
vi.mock('#hooks/use-projects.js', () => ({
  useProjects: () => ({
    projects: [sidebarProject],
    isLoading: false,
    error: undefined,
    deleteProject: vi.fn(),
    duplicateProject: vi.fn(),
    updateName: vi.fn(),
  }),
}));
vi.mock('#hooks/use-project-manager.js', () => ({ useProjectManager: () => ({ createChat: vi.fn() }) }));
vi.mock('#hooks/use-app-ui-preferences.js', () => ({
  useAppUiPreferences: () => ({ isProjectExpanded: () => false, setProjectDisclosure: vi.fn() }),
}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
/* The project rows' hover card reads its thumbnail only while open; this suite never opens one. */
vi.mock('#hooks/use-project-thumbnail.js', () => ({
  useProjectThumbnail: () => ({ url: undefined, status: 'closed', error: undefined, refresh: vi.fn() }),
}));
vi.mock('react-router', () => ({
  Link: ({ children, to, ...properties }: { readonly children: ReactNode; readonly to: string }) => (
    <a href={to} {...properties} rel='noreferrer'>
      {children}
    </a>
  ),
  useLocation: () => ({ pathname: '/', search: '' }),
  useNavigate: () => vi.fn(),
  useNavigation: () => ({ location: undefined, state: 'idle' }),
  // No home route loader here: the project list's remembered count is unknown.
  useRouteLoaderData: () => undefined,
}));
vi.mock('#components/ui/sidebar.js', () => ({
  SidebarGroup: ({ children }: { readonly children: ReactNode }) => <section>{children}</section>,
  SidebarGroupLabel: ({ children }: { readonly children: ReactNode }) => <h2>{children}</h2>,
  SidebarMenu: ({ children }: { readonly children: ReactNode }) => <ul>{children}</ul>,
  SidebarMenuItem: ({ children, ...properties }: { readonly children: ReactNode }) => (
    <li {...properties}>{children}</li>
  ),
  SidebarMenuButton: ({ children, ...properties }: { readonly children: ReactNode }) => (
    <button type='button' {...properties}>
      {children}
    </button>
  ),
  SidebarMenuSub: ({ children, ...properties }: { readonly children: ReactNode }) => (
    <ul {...properties}>{children}</ul>
  ),
  SidebarMenuSubItem: ({ children, ...properties }: { readonly children: ReactNode }) => (
    <li {...properties}>{children}</li>
  ),
  useSidebar: () => ({ isMobile: false }),
}));
vi.mock('@taucad/ui/components/button', () => ({
  Button: ({ children, ...properties }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type='button' {...properties}>
      {children}
    </button>
  ),
}));
vi.mock('@taucad/ui/components/tooltip', () => ({
  TooltipProvider: ({ children }: { readonly children: ReactNode }): ReactNode => children,
  Tooltip: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
  TooltipTrigger: ({ children }: { readonly children: ReactNode }) => <span>{children}</span>,
  TooltipContent: ({ children }: { readonly children: ReactNode }) => <span>{children}</span>,
}));
vi.mock('@taucad/ui/components/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { readonly children: ReactNode }) => <span>{children}</span>,
  DropdownMenuContent: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({ children }: { readonly children: ReactNode }) => <button type='button'>{children}</button>,
}));
vi.mock('#components/nav/project-close-dialogs.js', () => ({ CloseProjectDialog: () => null }));

const idleWindowMilliseconds = 30 * 60 * 1000;
const registrySend = vi.fn();
const sessionSend = vi.fn();

const sidebarProject: ProjectListItem = createProjectListItemFixture({
  projectId: projectIdSchema.parse('proj_enclosure000000000000'),
  name: 'Enclosure',
  description: 'Enclosure',
  locator: { backend: 'indexeddb', storageRootKey: 'indexeddb:tau-', relativeDirectory: '/enclosure' },
  slugs: { workspaceSlug: 'home', projectSlug: keyEnclosure },
});
const sidebarChat: CreatedChat = {
  id: testChatId('sweep'),
  resourceId: sidebarProject.projectId,
  name: 'Wall thickness sweep',
  messages: [],
  createdAt: 0,
  updatedAt: 0,
};
const sidebarChats: readonly Chat[] = [sidebarChat];

const { ProjectChatList } = await import('#components/nav/project-chat-list.js');
const { ProjectNavigation } = await import('#components/nav/project-navigation.js');

type RevisionOverrides = Readonly<{ branch?: string; dirty?: boolean }> & {
  readonly sync?: Partial<RevisionStatusProjection['sync']>;
};

type RevisionClientStub = {
  status: () => RevisionStatusProjection | undefined;
  subscribe: (l: () => void) => () => void;
};

type FakeRegistry = {
  actor: SessionsActorRef;
  revisionClients: Map<string, RevisionClientStub>;
  refs: Record<string, ProjectSessionActorRef>;
  status: Record<string, SessionsProjectStatus>;
  closed: Record<string, { reason: ProjectSessionCloseReason; at: number }>;
  chatReferences: Record<string, Record<string, ChatSessionActorRef>>;
  /** What the session recorded about a region that did not come up (R4). */
  failures: Record<string, Record<string, string>>;
  /** The chats the store says are unread (PV-S8). */
  unread: Set<string>;
  registryListeners: Set<(snapshot?: unknown) => void>;
  sessionListeners: Set<(snapshot?: unknown) => void>;
};

/** The registry, the session and the revision clients, as thin as the hooks read them. */
const fakeRegistry: FakeRegistry = {
  actor: undefined as unknown as SessionsActorRef,
  revisionClients: new Map(),
  refs: {},
  status: {},
  closed: {},
  chatReferences: {},
  failures: {},
  unread: new Set(),
  registryListeners: new Set(),
  sessionListeners: new Set(),
};

const sessionRefFor = (projectId: string): ProjectSessionActorRef =>
  ({
    getSnapshot: () => ({
      context: {
        failures: fakeRegistry.failures[projectId] ?? {},
      },
    }),
    send: sessionSend,
    subscribe: (listener: SnapshotListener<unknown>) => {
      const callback = toSnapshotCallback(listener);
      fakeRegistry.sessionListeners.add(callback);
      return {
        unsubscribe: () => {
          fakeRegistry.sessionListeners.delete(callback);
        },
      };
    },
  }) as unknown as ProjectSessionActorRef;

/** The chats whose transient cause the store says has held (HA-I8). */
const reconnecting = new Set<string>();

/** The chats whose sidebar Stop is pending (TD4 rule 1). */
const stopping = new Set<string>();
const chatListeners = new Map<string, Set<() => void>>();

/** One subscription per call, as the store's topics keep it: the same listener bound twice is two subscriptions. */
const listen = (registry: Map<string, Set<() => void>>, chatId: string, listener: () => void): (() => void) => {
  const listeners = registry.get(chatId) ?? new Set();
  registry.set(chatId, listeners);
  const subscription = (): void => {
    listener();
  };
  listeners.add(subscription);
  return () => {
    listeners.delete(subscription);
  };
};

/** The working copy's chat root (project identity W8): the sidebar names a chat by its route key and its id. */
type CopyChat = Readonly<{ routeKey: string; chatId: string }>;

const rootOf = ({ routeKey, chatId }: CopyChat): ChatSessionActorRef | undefined =>
  fakeRegistry.chatReferences[routeKey]?.[chatId];

const persistenceStandIn = { subscribe: () => ({ unsubscribe: () => undefined }) };

/** The chat store's roots, as the sidebar reads them (PV-S5), and each session's page facts over its log. */
const fakeChats = {
  chatRootsOf: (projectId: string) => new Map(Object.entries(fakeRegistry.chatReferences[projectId] ?? {})),
  observedChatIdsOf: () => [],
  getProjection: () => undefined,
  get: (chat: CopyChat) => {
    const root = rootOf(chat);
    return root === undefined ? undefined : { stateActorRef: root, persistenceActorRef: persistenceStandIn };
  },
  getChatPageFacts: (chat: CopyChat) => {
    const { chatId } = chat;
    return rootOf(chat) === undefined
      ? undefined
      : {
          projection: logs.facts.has(chatId) ? logs.projections.get(chatId) : undefined,
          stopped: stopping.has(chatId),
          queued: false,
          awaiting: false,
          error: undefined,
        };
  },
  subscribeChat: (chatId: string, listener: () => void) => listen(chatListeners, chatId, listener),
  subscribeProjection: (chatId: string, listener: () => void) => listen(logs.listeners, chatId, listener),
  subscribeMembership: () => () => undefined,
  isUnread: (chat: string | CopyChat) => fakeRegistry.unread.has(typeof chat === 'string' ? chat : chat.chatId),
  isReconnecting: (chatId: string) => reconnecting.has(chatId),
  subscribeUnread: () => () => undefined,
} as unknown as ChatSessionStore;

const resetRegistry = (): void => {
  logs.facts.clear();
  logs.listeners.clear();
  logs.projections.clear();
  stopping.clear();
  chatListeners.clear();
  fakeRegistry.refs = {};
  fakeRegistry.status = {};
  fakeRegistry.closed = {};
  fakeRegistry.chatReferences = {};
  fakeRegistry.failures = {};
  fakeRegistry.unread.clear();
  fakeRegistry.registryListeners.clear();
  fakeRegistry.sessionListeners.clear();
  fakeRegistry.revisionClients.clear();
  fakeRegistry.actor = {
    getSnapshot: () => ({
      context: {
        refs: fakeRegistry.refs,
        status: fakeRegistry.status,
        closed: fakeRegistry.closed,
        refusals: {},
        idleWindowMilliseconds,
      },
    }),
    subscribe: (listener: SnapshotListener<unknown>) => {
      const callback = toSnapshotCallback(listener);
      fakeRegistry.registryListeners.add(callback);
      return {
        unsubscribe: () => {
          fakeRegistry.registryListeners.delete(callback);
        },
      };
    },
    send: registrySend,
  } as unknown as SessionsActorRef;
};

const liveProject = (projectId: string, status: Partial<SessionsProjectStatus> = {}): void => {
  fakeRegistry.refs[projectId] = sessionRefFor(projectId);
  fakeRegistry.chatReferences[projectId] ??= {};
  fakeRegistry.status[projectId] = {
    state: 'live',
    runs: 0,
    dirty: false,
    pushed: true,
    pending: 0,
    availability: 'settled',
    ...status,
  };
};

const closeProject = (projectId: string, reason: ProjectSessionCloseReason): void => {
  fakeRegistry.refs = Object.fromEntries(Object.entries(fakeRegistry.refs).filter(([id]) => id !== projectId));
  fakeRegistry.status = Object.fromEntries(Object.entries(fakeRegistry.status).filter(([id]) => id !== projectId));
  fakeRegistry.closed[projectId] = { reason, at: 1 };
};

const revisions = (projectId: string, overrides: RevisionOverrides = {}): void => {
  const projection = {
    projectId,
    line: { kind: 'branch', name: overrides.branch ?? 'main' },
    dirty: overrides.dirty ?? false,
    sync: {
      state: 'noRemote',
      pendingCount: 0,
      online: true,
      conflictRef: undefined,
      error: undefined,
      ...overrides.sync,
    },
  } as unknown as RevisionStatusProjection;
  fakeRegistry.revisionClients.set(projectId, { status: () => projection, subscribe: () => () => undefined });
};

/**
 * The events the architecture's table names that the chat's log carries: its run, its calls and its approvals. The
 * machine took them until turn reduction W6b removed its run copy; the table keeps their shapes as its own log rows.
 */
type LogEvent =
  | { readonly type: 'runLifecycle'; readonly phase: ChatRunPhase; readonly runId?: string; readonly reason?: string }
  | { readonly type: 'interruptRecorded'; readonly state: 'requested' | 'resolved'; readonly count?: number }
  | { readonly type: 'toolParts'; readonly inFlight: number; readonly approvals: number; readonly toolName?: string };

/** One row of the table: a log row, or an event the chat's machine takes. */
type TableEvent = LogEvent | ChatSessionMachineEvent;

const isLogEvent = (event: TableEvent): event is LogEvent =>
  event.type === 'runLifecycle' || event.type === 'toolParts' || event.type === 'interruptRecorded';

const endedPhases = new Set(['completed', 'failed', 'cancelled']);

/** Fold one row of the table into the chat's stand-in log. */
const foldLog = (chatId: string, event: LogEvent): void => {
  const facts = logs.facts.get(chatId) ?? { tools: { count: 0 }, approvals: 0 };
  switch (event.type) {
    case 'runLifecycle': {
      const ended = endedPhases.has(event.phase);
      logs.facts.set(chatId, {
        lifecycle: event.phase,
        failure: event.phase === 'failed' ? event.reason : undefined,
        tools: ended ? { count: 0 } : facts.tools,
        approvals: ended ? 0 : facts.approvals,
      });
      break;
    }
    case 'toolParts': {
      logs.facts.set(chatId, { ...facts, tools: { count: event.inFlight, toolName: event.toolName } });
      break;
    }
    case 'interruptRecorded': {
      /* As the machine counts one: an absent count is one more open approval when requested, none when resolved. */
      logs.facts.set(chatId, {
        ...facts,
        approvals: event.count ?? (event.state === 'requested' ? Math.max(facts.approvals, 1) : 0),
      });
      break;
    }
  }
  /* A new projection per fold, as the store's snapshots are. */
  logs.projections.set(chatId, { standInLog: chatId });
};

const chatIdsByRoot = new WeakMap<ChatSessionActorRef, string>();

/** One row of the table, for an open chat: the log's rows fold into its log, the rest reach its machine. */
const drive = (actor: ChatSessionActorRef, event: TableEvent): void => {
  const chatId = chatIdsByRoot.get(actor)!;
  if (isLogEvent(event)) {
    foldLog(chatId, event);
    for (const listener of new Set(logs.listeners.get(chatId))) {
      listener();
    }
    return;
  }
  actor.send(event);
};

/** One open chat: its live machine, and its log, driven by the events the architecture's table names. */
const driveChat = (projectId: string, chatId: ChatId, events: readonly TableEvent[]): ChatSessionActorRef => {
  const actor = createActor(chatSessionMachine, { input: { chatId, projectId } });
  actor.start();
  chatIdsByRoot.set(actor, chatId);
  for (const event of events) {
    drive(actor, event);
  }
  fakeRegistry.chatReferences[projectId] ??= {};
  fakeRegistry.chatReferences[projectId][chatId] = actor;
  return actor;
};

const notifyRegistry = (): void => {
  for (const listener of new Set(fakeRegistry.registryListeners)) {
    listener();
  }
};

const stopRun = vi.fn();
const acquireSession = vi.fn(() => ({}));
const releaseSession = vi.fn();

beforeEach(() => {
  resetRegistry();
  stopRun.mockReset();
  acquireSession.mockClear();
  releaseSession.mockClear();
  registrySend.mockReset();
  sessionSend.mockReset();
  /* `ProjectChatItem` acquires a chat session on mount (`useChatSession`), so
   * the store mock owes the verbs that acquisition and its read use. */
  /* The store's own Stop: a sidebar Stop is pending until its log answers (TD4 rule 1). */
  stopRun.mockImplementation((key: string | Readonly<{ chatId: string }>, origin: string) => {
    const chatId = typeof key === 'string' ? key : key.chatId;
    if (origin === 'close-chat') {
      stopping.add(chatId);
      for (const listener of new Set(chatListeners.get(chatId))) {
        listener();
      }
    }
  });
  vi.mocked(useChatSessionStore).mockReturnValue({
    stopRun,
    observe: () => () => undefined,
    acquire: acquireSession,
    release: releaseSession,
    get: fakeChats.get,
    getChatPageFacts: fakeChats.getChatPageFacts,
    subscribeChat: fakeChats.subscribeChat,
    subscribeMembership: fakeChats.subscribeMembership,
    chatRootsOf: fakeChats.chatRootsOf,
    observedChatIdsOf: fakeChats.observedChatIdsOf,
    getProjection: fakeChats.getProjection,
    subscribeProjection: fakeChats.subscribeProjection,
    isUnread: fakeChats.isUnread,
    isReconnecting: fakeChats.isReconnecting,
    subscribeUnread: fakeChats.subscribeUnread,
  } as unknown as ReturnType<typeof useChatSessionStore>);
  vi.mocked(useSessions).mockImplementation(() => fakeRegistry.actor);
  vi.mocked(peekRevisionClient).mockImplementation(
    (projectId: string) => fakeRegistry.revisionClients.get(projectId) as ReturnType<typeof peekRevisionClient>,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

const agentStateRows: ReadonlyArray<{
  readonly signal: string;
  readonly target: 'chat' | 'project';
  readonly events: readonly TableEvent[];
  readonly state?: string;
  readonly label: string | undefined;
  readonly mark: string;
  readonly sentence: string | undefined;
  readonly revision?: RevisionOverrides;
  readonly conflictedChats?: number;
  readonly attention?: number;
  /** The store's unread answer for the chat (PV-S8). */
  readonly unread?: boolean;
}> = [
  {
    signal: 'no session, no run',
    target: 'chat',
    events: [],
    state: 'idle',
    label: undefined,
    mark: 'none',
    sentence: undefined,
  },
  {
    signal: 'run.lifecycle: admitted',
    target: 'chat',
    events: [{ type: 'runLifecycle', phase: 'admitted' }],
    state: 'queued',
    label: 'Queued',
    mark: 'running',
    sentence: 'Queued',
  },
  {
    signal: 'run.lifecycle: running, no tool in flight',
    target: 'chat',
    events: [{ type: 'runLifecycle', phase: 'running' }],
    state: 'working',
    label: 'Working…',
    mark: 'running',
    sentence: 'Working…',
  },
  {
    signal: 'tool part in flight',
    target: 'chat',
    events: [
      { type: 'runLifecycle', phase: 'running' },
      { type: 'toolParts', inFlight: 1, approvals: 0, toolName: 'geospec_check' },
    ],
    state: 'tool',
    label: 'Running geospec_check',
    mark: 'running',
    sentence: 'Running geospec_check',
  },
  {
    signal: 'interrupt.recorded requested',
    target: 'chat',
    events: [
      { type: 'runLifecycle', phase: 'running' },
      { type: 'interruptRecorded', state: 'requested', count: 1 },
    ],
    state: 'approval',
    label: 'Needs your approval · 1',
    mark: 'attention',
    sentence: 'Needs your approval · 1',
  },
  {
    signal: 'model asked a question and stopped',
    target: 'chat',
    events: [{ type: 'runLifecycle', phase: 'paused' }],
    state: 'question',
    label: 'Waiting for you',
    mark: 'attention',
    sentence: 'Waiting for you',
  },
  {
    /* WB-08, I5: a native question waits as its `ask_questions` call in flight; it is a decision, never "Running". */
    signal: 'ask_questions call in flight',
    target: 'chat',
    events: [
      { type: 'runLifecycle', phase: 'running' },
      { type: 'toolParts', inFlight: 1, approvals: 0, toolName: 'ask_questions' },
    ],
    state: 'question',
    label: 'Waiting for you',
    mark: 'attention',
    sentence: 'Waiting for you',
  },
  {
    /* I6: an external agent's question arrives under its native name over ACP; it reads as the transcript reads it. */
    signal: 'AskUserQuestion call in flight',
    target: 'chat',
    events: [
      { type: 'runLifecycle', phase: 'running' },
      { type: 'toolParts', inFlight: 1, approvals: 0, toolName: 'AskUserQuestion' },
    ],
    state: 'question',
    label: 'Waiting for you',
    mark: 'attention',
    sentence: 'Waiting for you',
  },
  {
    /* PV-A7, V5 B1: Done at the terminal row; the revision card alone waits on the settlement row. */
    signal: 'run.lifecycle: completed, settlement row late',
    target: 'chat',
    events: [{ type: 'runLifecycle', phase: 'completed' }],
    state: 'done',
    label: 'Done',
    mark: 'none',
    sentence: undefined,
  },
  {
    signal: 'completed run, chat not focused',
    target: 'chat',
    events: [{ type: 'runLifecycle', phase: 'completed' }],
    unread: true,
    state: 'done',
    label: 'Done',
    mark: 'unread',
    sentence: 'Finished while you were away',
  },
  {
    signal: 'completed run, focused',
    target: 'chat',
    events: [{ type: 'runLifecycle', phase: 'completed' }],
    state: 'done',
    label: 'Done',
    mark: 'none',
    sentence: undefined,
  },
  {
    /* D9, PV-S8: after a reload the run is idle, and the store's unread answer
     * (a receipt behind the log, or a legacy mark) says a turn finished unseen. */
    signal: 'unread after a reload, chat not focused',
    target: 'chat',
    events: [],
    unread: true,
    state: 'idle',
    label: undefined,
    mark: 'unread',
    sentence: 'Finished while you were away',
  },
  {
    signal: 'run.lifecycle: failed',
    target: 'chat',
    events: [{ type: 'runLifecycle', phase: 'failed', reason: 'kernel crashed while meshing' }],
    state: 'failed',
    label: 'Failed · kernel crashed while meshing',
    mark: 'failed',
    sentence: 'Failed · kernel crashed while meshing',
  },
  {
    /* IS3: a coded refusal is named in the card's own words; the gateway's sentence never renders, not even sr-only. */
    signal: 'run.lifecycle: failed on a paused model route',
    target: 'chat',
    events: [
      {
        type: 'runLifecycle',
        phase: 'failed',
        reason: JSON.stringify({
          category: 'generic',
          title: 'Error',
          message: "This model route is paused by Tau's operators.",
          code: 'MODEL_ROUTE_PAUSED',
        }),
      },
    ],
    state: 'failed',
    label: 'Failed · This model is paused',
    mark: 'failed',
    sentence: 'Failed · This model is paused',
  },
  {
    signal: 'run.lifecycle: cancelled',
    target: 'chat',
    events: [{ type: 'runLifecycle', phase: 'cancelled' }],
    state: 'stopped',
    label: 'Stopped',
    mark: 'none',
    sentence: 'Stopped',
  },
  {
    signal: 'turn.finalized on a branch',
    target: 'chat',
    events: [{ type: 'turnFinalized', branch: 'arm-fillet' }],
    state: 'idle',
    label: undefined,
    mark: 'none',
    sentence: undefined,
  },
  {
    signal: 'checkout.machine dirty',
    target: 'chat',
    events: [
      { type: 'turnFinalized', branch: 'arm-fillet' },
      { type: 'dirtyChanged', dirty: true },
    ],
    state: 'idle',
    label: undefined,
    mark: 'none',
    sentence: undefined,
  },
  {
    signal: 'sync.machine queued',
    target: 'project',
    events: [],
    label: undefined,
    mark: 'none',
    sentence: undefined,
    revision: { sync: { state: 'queued', pendingCount: 1 } },
  },
  {
    signal: 'sync.machine conflicted',
    target: 'project',
    events: [],
    label: undefined,
    mark: 'attention',
    sentence: '1 needs you · Needs your decision',
    revision: { sync: { state: 'conflicted', pendingCount: 0 } },
    conflictedChats: 3,
    attention: 1,
  },
  {
    signal: 'sync.machine pending (ordinary project row)',
    target: 'project',
    events: [],
    label: undefined,
    mark: 'none',
    sentence: undefined,
    revision: { sync: { state: 'pending', pendingCount: 2 } },
  },
];

describe('use-sidebar-status — pin (a): every agent-state row renders from the chat’s log (V22, TD4)', () => {
  it.each(agentStateRows)(
    '$signal',
    ({ target, events, state, label, mark, sentence, revision, conflictedChats, attention, unread }) => {
      liveProject(sidebarProject.id);
      if (target === 'chat') {
        driveChat(sidebarProject.id, sidebarChat.id, events);
        if (unread === true) {
          fakeRegistry.unread.add(sidebarChat.id);
        }
        const status = selectSessionChatStatus(fakeChats, { routeKey: sidebarProject.id, chatId: sidebarChat.id })!;
        expect(status.state).toBe(state);
        expect(chatStatusLabel(status)).toBe(label);
        render(<ProjectChatList project={sidebarProject} isProjectActive={false} />);
      } else {
        for (let index = 0; index < (conflictedChats ?? 0); index += 1) {
          driveChat(sidebarProject.id, testChatId(`conflicted-${String(index)}`), [
            { type: 'syncState', state: 'conflicted' },
          ]);
        }
        revisions(sidebarProject.id, revision);
        const row = selectProjectRow(
          readProjectStatus(fakeRegistry.actor, fakeChats, sidebarProject.id),
          idleWindowMilliseconds,
        );
        expect(row.detail).toBe(label);
        if (attention !== undefined) {
          expect(row.attention).toBe(attention);
        }
        render(<ProjectNavigation />);
      }

      const accessibleName = target === 'chat' ? sidebarChat.name : sidebarProject.name;
      const link = screen.getByRole('link', { name: accessibleName });
      const descriptionId = link.getAttribute('aria-describedby');
      /* D1: the sentence is the link's description, or there is none. */
      expect(descriptionId === null ? undefined : document.querySelector(`#${descriptionId}`)?.textContent).toBe(
        sentence,
      );

      const renderedRow = link.closest<HTMLElement>(`[data-slot=${target}-trigger]`);
      /* D2: one mark per chat row, and none on a plain row. A project row draws no status at all: its facts
         reach assistive tech through the sentence above. */
      const marks = Array.from(
        renderedRow?.querySelectorAll<HTMLElement>('[data-glyph]') ?? [],
        (glyph) => glyph.dataset['glyph'],
      );
      expect(marks).toEqual(mark === 'none' || target === 'project' ? [] : [mark]);
      /* D4: branch, dirty and backup left the sidebar. */
      expect(renderedRow?.querySelector('[data-slot=branch-chip], [data-slot=dirty-pip]')).toBeNull();
      /* D15: the name dissolves; it never clips at an ellipsis. A project's name, like a chat's, dissolves only
         when it overflows the row (sidebar hierarchy blueprint R4). */
      expect(link.querySelector('.fade-label')?.textContent).toBe(accessibleName);
      expect(link.querySelector('.truncate')).toBeNull();
    },
  );

  it('should have no finishing state', () => {
    // @ts-expect-error -- PV-A7: "Finishing…" cannot be represented.
    const finishing: ChatSidebarState = 'finishing';
    expect(finishing).toBe('finishing');
    driveChat(keyBracket, testChatId('arm'), [
      { type: 'runLifecycle', phase: 'running' },
      { type: 'runLifecycle', phase: 'completed' },
    ]);
    const status = selectSessionChatStatus(fakeChats, { routeKey: keyBracket, chatId: testChatId('arm') })!;
    expect(status.state).toBe('done');
    expect(chatStatusLabel(status)).toBe('Done');
  });

  it('carries a failed run its reason', () => {
    driveChat(keyBracket, testChatId('arm'), [
      { type: 'runLifecycle', phase: 'failed', reason: 'kernel crashed while meshing' },
    ]);
    expect(
      chatStatusLabel(selectSessionChatStatus(fakeChats, { routeKey: keyBracket, chatId: testChatId('arm') })!),
    ).toBe('Failed · kernel crashed while meshing');
  });

  /* HA-I8: the row says "Reconnecting…" exactly while the store's transient cause fact holds, and its run state else. */
  it('should read Reconnecting… only while the store says a transient cause holds', () => {
    liveProject(sidebarProject.id);
    driveChat(sidebarProject.id, sidebarChat.id, [{ type: 'runLifecycle', phase: 'running' }]);
    const chatOf = (): ChatSidebarStatus | undefined =>
      readProjectStatus(fakeRegistry.actor, fakeChats, sidebarProject.id).chats.get(sidebarChat.id);
    expect(chatOf()?.state).toBe('working');
    reconnecting.add(sidebarChat.id);
    try {
      expect(chatOf()?.state).toBe('reconnecting');
      expect(selectChatFacts(chatOf()!)).toEqual({ mark: 'running', sentence: 'Reconnecting…' });
    } finally {
      reconnecting.delete(sidebarChat.id);
    }
    expect(chatOf()?.state).toBe('working');
  });

  /* D16: the count hangs off the disc; the disc keeps the slot's centre. */
  it('hangs the needs-you count off a centred disc', () => {
    liveProject(sidebarProject.id);
    driveChat(sidebarProject.id, sidebarChat.id, [
      { type: 'runLifecycle', phase: 'running' },
      { type: 'interruptRecorded', state: 'requested', count: 12 },
    ]);
    render(<ProjectChatList project={sidebarProject} isProjectActive={false} />);
    const slot = document.querySelector<HTMLElement>('[data-slot=chat-status]');
    expect(slot?.className).toContain('justify-center');
    expect(slot?.querySelector('.absolute')?.textContent).toBe('9+');
  });
});

describe('use-sidebar-status — pin (d): the project row rolls up its chats (A36, v2 D3, D11)', () => {
  const rowOf = (projectId: WorkingCopyId): ProjectSidebarRow =>
    selectProjectRow(readProjectStatus(fakeRegistry.actor, fakeChats, projectId), idleWindowMilliseconds);
  const collapsed = (projectId: WorkingCopyId) => selectProjectFacts(rowOf(projectId), false);
  const expanded = (projectId: WorkingCopyId) => selectProjectFacts(rowOf(projectId), true);

  it('rolls up a running chat while collapsed, and hands it to the chat once expanded', () => {
    liveProject(keyBracket);
    driveChat(keyBracket, testChatId('idle-chat'), []);
    driveChat(keyBracket, testChatId('busy-chat'), [{ type: 'runLifecycle', phase: 'running' }]);
    expect(rowOf(keyBracket).glyph).toBe('busy');
    expect(collapsed(keyBracket)).toEqual({ mark: 'running', sentence: '1 agent working' });
    expect(expanded(keyBracket)).toEqual({ mark: 'none', sentence: undefined });
  });

  /* A background project's settings record needs a person: its row says so,
   * because the focused project's header shows only its own records. */
  it('counts settings records in attention and names the most urgent in the sentence', () => {
    liveProject(keyBracket);
    driveChat(keyBracket, testChatId('idle-chat'), []);
    const settings = {
      kind: 'entries',
      path: '.tau/workbench/entries.json',
      message: undefined,
      bytes: null,
      writing: false,
      retryRead: async () => true,
      retrySave: async () => true,
    } as const;
    try {
      expect(collapsed(keyBracket)).toEqual({ mark: 'none', sentence: undefined });
      publishRecordIssue(keyBracket, 'entries', { ...settings, state: 'invalid' });
      publishRecordIssue(keyBracket, 'layout', {
        ...settings,
        kind: 'layout',
        path: '.tau/workbench/layout.json',
        state: 'unconfirmed',
      });
      expect(rowOf(keyBracket).attention).toBe(2);
      expect(collapsed(keyBracket)).toEqual({
        mark: 'attention',
        count: 2,
        sentence: '2 need you · Couldn’t confirm the save',
      });
      expect(expanded(keyBracket)).toEqual({
        mark: 'attention',
        count: 2,
        sentence: 'Couldn’t confirm the save',
      });
    } finally {
      publishRecordIssue(keyBracket, 'entries', undefined);
      publishRecordIssue(keyBracket, 'layout', undefined);
    }
    expect(collapsed(keyBracket)).toEqual({ mark: 'none', sentence: undefined });
  });

  /* R4: a live project whose kernel was refused says so on the row, with the
   * reason the refusal carried — the sentence is the only channel a screen
   * reader has, because every mark glyph is `aria-hidden`. */
  it('marks a live project failed when its runtime was refused, naming the reason', () => {
    liveProject(keyBracket);
    fakeRegistry.failures[keyBracket] = {
      runtime:
        'Electron main refused the tau:runtime:port request: registerElectronRuntimeMain: refusing to exceed 64 utility processes',
    };

    expect(rowOf(keyBracket).runtimeFailure).toContain('refusing to exceed 64 utility processes');
    expect(collapsed(keyBracket)).toEqual({
      mark: 'failed',
      sentence: 'Kernel refused · refusing to exceed 64 utility processes',
    });
    expect(expanded(keyBracket).mark).toBe('failed');
  });

  /* V2-4: a turn in flight keeps its spinner — it is still doing something,
   * kernel or no kernel — and the row says both things. */
  it('leaves a running chat its mark and still names the refusal', () => {
    liveProject(keyBracket);
    driveChat(keyBracket, testChatId('busy-chat'), [{ type: 'runLifecycle', phase: 'running' }]);
    fakeRegistry.failures[keyBracket] = {
      runtime: 'Electron main refused the tau:runtime:port request: refusing to exceed 64 utility processes',
    };

    expect(collapsed(keyBracket)).toEqual({
      mark: 'running',
      sentence: '1 agent working · Kernel refused · refusing to exceed 64 utility processes',
    });
  });

  /* V2-2: only the broker's refusal is called a refusal. Anything else that
   * stops a kernel is unavailable, and its message is said whole, because
   * nothing here knows which of its clauses is the subject. */
  it('calls a kernel that failed for any other reason unavailable, message intact', () => {
    liveProject(keyBracket);
    fakeRegistry.failures[keyBracket] = { runtime: 'Kernel boot failed: ENOENT: no such file or directory, open /x' };

    expect(collapsed(keyBracket)).toEqual({
      mark: 'failed',
      sentence: 'Kernel unavailable · Kernel boot failed: ENOENT: no such file or directory, open /x',
    });
  });

  it('names the same reason when the refusal beat the session to `live`', () => {
    liveProject(keyBracket, { state: 'failed' });
    fakeRegistry.failures[keyBracket] = {
      runtime: 'Electron main refused the tau:runtime:port request: refusing to exceed 64 utility processes',
    };

    expect(collapsed(keyBracket)).toEqual({
      mark: 'failed',
      sentence: 'Kernel refused · refusing to exceed 64 utility processes',
    });
  });

  it('lifts the amber count from the chats that need a person', () => {
    liveProject(keyBracket);
    driveChat(keyBracket, testChatId('one'), [
      { type: 'runLifecycle', phase: 'running' },
      { type: 'interruptRecorded', state: 'requested', count: 1 },
    ]);
    driveChat(keyBracket, testChatId('two'), [{ type: 'runLifecycle', phase: 'paused' }]);
    expect(rowOf(keyBracket).attention).toBe(2);
    expect(collapsed(keyBracket)).toEqual({ mark: 'attention', count: 2, sentence: '2 need you' });
  });

  it('ranks needs-you over failed over running over finished', () => {
    liveProject(keyBracket);
    driveChat(keyBracket, testChatId('done'), [{ type: 'runLifecycle', phase: 'completed' }]);
    fakeRegistry.unread.add('done');
    expect(collapsed(keyBracket).mark).toBe('unread');
    driveChat(keyBracket, testChatId('running'), [{ type: 'runLifecycle', phase: 'running' }]);
    expect(collapsed(keyBracket).mark).toBe('running');
    driveChat(keyBracket, testChatId('failed'), [{ type: 'runLifecycle', phase: 'failed', reason: 'kernel crashed' }]);
    fakeRegistry.unread.add('failed');
    expect(collapsed(keyBracket).mark).toBe('failed');
    driveChat(keyBracket, testChatId('asking'), [{ type: 'runLifecycle', phase: 'paused' }]);
    expect(collapsed(keyBracket).mark).toBe('attention');
  });

  /* D11: a failed chat is the chat's mark; the project fails only when its
   * session does, and that shows whether or not it is expanded. */
  it('never turns a failed chat into a failed session', () => {
    liveProject(keyBracket);
    driveChat(keyBracket, testChatId('arm'), [{ type: 'runLifecycle', phase: 'failed', reason: 'kernel crashed' }]);
    fakeRegistry.unread.add('arm');
    expect(rowOf(keyBracket).glyph).toBe('idle');
    expect(collapsed(keyBracket)).toEqual({ mark: 'failed', sentence: '1 chat failed' });
    expect(expanded(keyBracket)).toEqual({ mark: 'none', sentence: undefined });
    /* P57: looking at the chat quiets the rollup. */
    fakeRegistry.unread.delete('arm');
    expect(collapsed(keyBracket)).toEqual({ mark: 'none', sentence: undefined });

    liveProject(keyGearbox, { state: 'failed' });
    expect(rowOf(keyGearbox).glyph).toBe('failed');
    expect(expanded(keyGearbox)).toEqual({ mark: 'failed', sentence: 'Couldn’t open' });
  });

  /* Sidebar hierarchy blueprint Q14, amending D12: no row says whether its project is running or closed. */
  it('says nothing about whether a project is running or closed', () => {
    liveProject(keyBracket, { state: 'opening' });
    expect(collapsed(keyBracket)).toEqual({ mark: 'running', sentence: 'Opening…' });
    liveProject(keyBracket);
    expect(collapsed(keyBracket)).toEqual({ mark: 'none', sentence: undefined });
    closeProject(keyBracket, 'user');
    expect(collapsed(keyBracket)).toEqual({ mark: 'none', sentence: undefined });
  });

  it('keeps a policy close on the row model but does not speak it', () => {
    closeProject(keyEnclosure, 'idle');
    expect(rowOf(keyEnclosure).detail).toBe('Closed to save memory · 30 min idle');
    expect(collapsed(keyEnclosure).sentence).toBeUndefined();
    closeProject(keyGearbox, 'budget');
    expect(rowOf(keyGearbox).detail).toBe('Closed · memory budget · reopen any time');
    closeProject(keyQuadcopter, 'user');
    expect(rowOf(keyQuadcopter).detail).toBeUndefined();
    closeProject(keyBracket, 'memory');
    expect(rowOf(keyBracket).detail).toBe('Closed to save memory · reopen any time');
  });

  it('keeps backup state out of the sidebar (D4)', () => {
    liveProject(keyEnclosure);
    revisions(keyEnclosure, { branch: 'lid', dirty: true, sync: { state: 'failed', pendingCount: 2, error: 'quota' } });
    expect(rowOf(keyEnclosure).detail).toBeUndefined();
    expect(collapsed(keyEnclosure)).toEqual({ mark: 'none', sentence: undefined });
  });

  it('names the chat facts the row draws', () => {
    const facts = (events: readonly TableEvent[]) => {
      logs.facts.delete('probe');
      driveChat(keyBracket, testChatId('probe'), events);
      return selectChatFacts(
        selectSessionChatStatus(fakeChats, { routeKey: keyBracket, chatId: testChatId('probe') })!,
      );
    };
    expect(facts([{ type: 'runLifecycle', phase: 'paused' }])).toEqual({
      mark: 'attention',
      sentence: 'Waiting for you',
    });
    expect(facts([])).toEqual({ mark: 'none', sentence: undefined });
  });

  it('counts a chat whose agent is asking in the project row, as it counts an approval (WB-08, I5)', () => {
    liveProject(keyDesk);
    const asking = driveChat(keyDesk, testChatId('asking'), [
      { type: 'runLifecycle', phase: 'running' },
      { type: 'toolParts', inFlight: 1, approvals: 0, toolName: 'ask_questions' },
    ]);
    driveChat(keyDesk, testChatId('approving'), [
      { type: 'runLifecycle', phase: 'running' },
      { type: 'interruptRecorded', state: 'requested', count: 1 },
    ]);
    driveChat(keyDesk, testChatId('meshing'), [
      { type: 'runLifecycle', phase: 'running' },
      { type: 'toolParts', inFlight: 1, approvals: 0, toolName: 'geospec_check' },
    ]);
    const row = rowOf(keyDesk);
    expect(row.attention).toBe(2);
    expect(row.running).toBe(1);
    // The ask ends: the run works on, and the chat no longer needs the person.
    drive(asking, { type: 'toolParts', inFlight: 0, approvals: 0 });
    expect(rowOf(keyDesk).attention).toBe(1);
  });
});

describe('use-sidebar-status — pin (e): the render-count bound (V24 seam)', () => {
  it('repaints one row per changed chat, not the whole sidebar', () => {
    liveProject(keyBracket);
    const chatIds = [testChatId('one'), testChatId('two'), testChatId('three'), testChatId('four')];
    const actors = chatIds.map((chatId) => driveChat(keyBracket, chatId, [{ type: 'runLifecycle', phase: 'running' }]));
    const renders: string[] = [];

    function ChatRow({ chatId }: { readonly chatId: ChatId }): React.JSX.Element {
      renders.push(`chat:${chatId}`);
      const status = useChatSidebarStatus(keyBracket, chatId);
      return <li>{status === undefined ? '' : (chatStatusLabel(status) ?? '')}</li>;
    }

    function ProjectRow(): React.JSX.Element {
      renders.push('project');
      const row = useProjectSidebarRow(keyBracket);
      return <span>{row.glyph}</span>;
    }

    render(
      <ul>
        <ProjectRow />
        {chatIds.map((chatId) => (
          <ChatRow key={chatId} chatId={chatId} />
        ))}
      </ul>,
    );
    renders.length = 0;

    act(() => {
      for (const [index, actor] of actors.entries()) {
        drive(actor, { type: 'toolParts', inFlight: 1, approvals: 0, toolName: `tool_${String(index)}` });
      }
    });

    expect(renders.filter((entry) => entry.startsWith('chat:'))).toHaveLength(chatIds.length);
    expect(renders.length).toBeLessThanOrEqual(chatIds.length + 1);
  });

  it('wakes a chat row when its own log moves and leaves its siblings alone', () => {
    liveProject(keyBracket);
    const moved = driveChat(keyBracket, testChatId('one'), []);
    driveChat(keyBracket, testChatId('two'), []);
    const renders: string[] = [];

    function ChatRow({ chatId }: { readonly chatId: ChatId }): React.JSX.Element {
      renders.push(chatId);
      const status = useChatSidebarStatus(keyBracket, chatId);
      return <li>{status === undefined ? 'none' : status.state}</li>;
    }

    render(
      <ul>
        <ChatRow chatId={testChatId('one')} />
        <ChatRow chatId={testChatId('two')} />
      </ul>,
    );
    renders.length = 0;

    act(() => {
      drive(moved, { type: 'runLifecycle', phase: 'admitted' });
    });

    expect(renders).toEqual(['one']);
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['queued', 'idle']);
  });

  it('wakes every row when the registry opens or closes a project', () => {
    closeProject(keyBracket, 'budget');
    function ProjectRow(): React.JSX.Element {
      const row = useProjectSidebarRow(keyBracket);
      return <span>{row.detail ?? 'none'}</span>;
    }
    render(<ProjectRow />);
    expect(screen.getByText('Closed · memory budget · reopen any time')).toBeTruthy();

    act(() => {
      liveProject(keyBracket);
      notifyRegistry();
    });
    expect(screen.getByText('none')).toBeTruthy();
  });
});

describe('use-sidebar-status — pin (R1/P63): *Close* on a chat stops the run and keeps the row', () => {
  it('stops the run exactly once, leaves the chat machine alive, and the row reads Stopped', () => {
    liveProject(keyBracket);
    const actor = driveChat(keyBracket, testChatId('sweep'), [{ type: 'runLifecycle', phase: 'running' }]);

    function Row(): React.JSX.Element {
      const status = useChatSidebarStatus(keyBracket, testChatId('sweep'));
      const { closeChat } = useSidebarCommands();
      return (
        <button
          type='button'
          onClick={() => {
            closeChat(keyBracket, testChatId('sweep'));
          }}
        >
          {status === undefined ? 'gone' : (chatStatusLabel(status) ?? 'plain')}
        </button>
      );
    }
    render(<Row />);
    expect(screen.getByRole('button').textContent).toBe('Working…');

    act(() => {
      screen.getByRole('button').click();
    });

    /* The run's owner is asked once — the store's `stopRequest`, the same verb
     * the composer's *Stop* sends — and nothing stopped the chat's machine. */
    expect(stopRun).toHaveBeenCalledExactlyOnceWith({ routeKey: keyBracket, chatId: 'sweep' }, 'close-chat');
    expect(fakeRegistry.chatReferences[keyBracket]?.['sweep']).toBe(actor);
    expect(actor.getSnapshot().status).toBe('active');
    expect(screen.getByRole('button').textContent).toBe('Stopped');
  });
});

describe('use-sidebar-status — pin (P68): confirmed project closes finish through the registry', () => {
  it('sends the user close to the registry and confirms the captured live session', () => {
    liveProject(keyBracket, { runs: 2 });

    function Close(): React.JSX.Element {
      const { closeProject } = useSidebarCommands();
      return (
        <button
          type='button'
          onClick={() => {
            closeProject(keyBracket);
          }}
        >
          Stop and close
        </button>
      );
    }
    render(<Close />);
    act(() => {
      screen.getByRole('button').click();
    });

    expect(registrySend).toHaveBeenCalledExactlyOnceWith({ type: 'close', routeKey: keyBracket, reason: 'user' });
    expect(sessionSend).toHaveBeenCalledExactlyOnceWith({ type: 'confirmClose' });
  });
});

describe('use-sidebar-status — pin (P64): sync remains a project fact', () => {
  it('leaves the chat rows of a conflicted project saying what they are doing', () => {
    liveProject(keyEnclosure);
    driveChat(keyEnclosure, testChatId('one'), [
      { type: 'syncState', state: 'conflicted' },
      { type: 'runLifecycle', phase: 'running' },
    ]);
    expect(
      chatStatusLabel(selectSessionChatStatus(fakeChats, { routeKey: keyEnclosure, chatId: testChatId('one') })!),
    ).toBe('Working…');
  });
});

describe('use-sidebar-status — pin (R3/R4): the bind key carries what the row is bound to', () => {
  it('binds each live project session once and releases the replaced actor', () => {
    const first = createActor(projectSessionMachine, { input: { routeKey: keyEnclosure } });
    const replacement = createActor(projectSessionMachine, { input: { routeKey: keyEnclosure } });
    first.start();
    replacement.start();
    for (const actor of [first, replacement]) {
      for (const region of ['views', 'runtime', 'agentHost', 'compute'] as const) {
        actor.send({ type: 'childReady', region });
      }
    }
    liveProject(keyEnclosure);
    fakeRegistry.refs[keyEnclosure] = first;
    const firstSubscribe = vi.spyOn(first, 'subscribe');
    const replacementSubscribe = vi.spyOn(replacement, 'subscribe');
    function Row(): React.JSX.Element {
      const row = useProjectSidebarRow(keyEnclosure);
      return <span>{row.runtimeFailure ?? 'healthy'}</span>;
    }
    const view = render(<Row />);
    try {
      expect(firstSubscribe).toHaveBeenCalledOnce();
      act(() => {
        notifyRegistry();
      });
      expect(firstSubscribe).toHaveBeenCalledOnce();
      act(() => {
        first.send({ type: 'childFailed', region: 'runtime', reason: 'first runtime failed' });
      });
      expect(screen.getByText('first runtime failed')).toBeTruthy();
      act(() => {
        fakeRegistry.refs[keyEnclosure] = replacement;
        notifyRegistry();
      });
      expect(replacementSubscribe).toHaveBeenCalledOnce();
      expect(screen.getByText('healthy')).toBeTruthy();
      const replacementReads = vi.spyOn(replacement, 'getSnapshot');
      act(() => {
        first.send({ type: 'childFailed', region: 'runtime', reason: 'retired runtime failed' });
      });
      expect(replacementReads).not.toHaveBeenCalled();
      act(() => {
        replacement.send({ type: 'childFailed', region: 'runtime', reason: 'current runtime failed' });
      });
      expect(screen.getByText('current runtime failed')).toBeTruthy();
      view.unmount();
      replacementReads.mockClear();
      replacement.send({ type: 'childFailed', region: 'runtime', reason: 'unmounted runtime failed' });
      expect(replacementReads).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      first.stop();
      replacement.stop();
    }
  });

  it('repaints when only the inbound sync phase changes', () => {
    liveProject(keyEnclosure);
    revisions(keyEnclosure, { sync: { state: 'backedUp', pullPhase: 'fetching' } });
    function SyncRow(): React.JSX.Element {
      const row = useProjectSidebarRow(keyEnclosure);
      return <span>{row.sync?.pullPhase}</span>;
    }
    render(<SyncRow />);
    expect(screen.getByText('fetching')).toBeInTheDocument();
    act(() => {
      revisions(keyEnclosure, { sync: { state: 'backedUp', pullPhase: 'applying' } });
      notifyRegistry();
    });
    expect(screen.getByText('applying')).toBeInTheDocument();
  });

  it('rebinds a replaced revision client while its project session stays live', () => {
    liveProject(keyEnclosure);
    const client = () => {
      revisions(keyEnclosure);
      const initial = fakeRegistry.revisionClients.get(keyEnclosure)?.status();
      if (!initial) {
        throw new Error('Expected the revision fixture projection.');
      }
      let projection = initial;
      const listeners = new Set<() => void>();
      return {
        listeners,
        status: vi.fn(() => projection),
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        conflict: () => {
          projection = { ...projection, sync: { ...projection.sync, state: 'conflicted' } };
          for (const listener of listeners) {
            listener();
          }
        },
      };
    };
    const first = client();
    const replacement = client();
    fakeRegistry.revisionClients.set(keyEnclosure, first);
    function Row(): React.JSX.Element {
      const row = useProjectSidebarRow(keyEnclosure);
      return <span>{row.conflicted ? 'conflicted' : 'healthy'}</span>;
    }
    const view = render(<Row />);
    try {
      expect(first.listeners.size).toBe(1);
      expect(screen.getByText('healthy')).toBeTruthy();
      act(() => {
        fakeRegistry.revisionClients.set(keyEnclosure, replacement);
        notifyRegistry();
      });
      expect(first.listeners.size).toBe(0);
      expect(replacement.listeners.size).toBe(1);
      expect(screen.getByText('healthy')).toBeTruthy();
      replacement.status.mockClear();
      act(() => {
        first.conflict();
      });
      expect(replacement.status).not.toHaveBeenCalled();
      act(() => {
        replacement.conflict();
      });
      expect(screen.getByText('conflicted')).toBeTruthy();
      view.unmount();
      expect(replacement.listeners.size).toBe(0);
    } finally {
      view.unmount();
    }
  });

  it('subscribes to a revision client that appears after the first bind', () => {
    liveProject(keyEnclosure);
    function Row(): React.JSX.Element {
      const row = useProjectSidebarRow(keyEnclosure);
      return <span>{selectProjectFacts(row, false).sentence ?? 'quiet'}</span>;
    }
    render(<Row />);
    expect(screen.getByText('quiet')).toBeTruthy();

    act(() => {
      /* The client is created by the project's route subtree, after the
       * sidebar bound this row. A conflict is the one sync fact it keeps. */
      revisions(keyEnclosure, { sync: { state: 'conflicted', pendingCount: 0 } });
      notifyRegistry();
    });
    expect(screen.getByText('1 needs you · Needs your decision')).toBeTruthy();
  });

  it('leaves `opening` when the registry says the project is live, with no chat spawned (W19-b)', () => {
    liveProject(keyEnclosure, { state: 'opening' });
    function Row(): React.JSX.Element {
      const row = useProjectSidebarRow(keyEnclosure);
      return <span>{selectProjectFacts(row, false).sentence ?? 'quiet'}</span>;
    }
    render(<Row />);
    expect(screen.getByText('Opening…')).toBeTruthy();

    act(() => {
      /* `project-session` reached `live`; the registry's own record is the only
       * thing that moved — no chat was spawned and no revision client appeared,
       * which is exactly the fresh project the principal watched sit at
       * `opening` for 25 minutes. */
      liveProject(keyEnclosure);
      notifyRegistry();
    });
    expect(screen.getByText('quiet')).toBeTruthy();
  });

  it('re-subscribes when a chat id is bound to a freshly created root', () => {
    liveProject(keyBracket);
    driveChat(keyBracket, testChatId('sweep'), []);
    function Row(): React.JSX.Element {
      const status = useChatSidebarStatus(keyBracket, testChatId('sweep'));
      return <span>{status === undefined ? 'gone' : (status.branch ?? status.state)}</span>;
    }
    render(<Row />);
    expect(screen.getByText('idle')).toBeTruthy();

    /* A chat released and acquired again gets a fresh root under the same id;
     * the ids are identical across the swap, so only actor identity can catch it. The root's own region that the row
     * still reads is its `revision` region (the branch chip). */
    const replacement = driveChat(keyBracket, testChatId('sweep'), []);
    act(() => {
      notifyRegistry();
    });
    act(() => {
      replacement.send({ type: 'turnFinalized', branch: 'arm-fillet' });
    });
    expect(screen.getByText('arm-fillet')).toBeTruthy();
  });
});

describe('use-sidebar-status — pin (R13): closing is visible, never silent', () => {
  it('says what it is waiting for while a project closes', () => {
    liveProject(keyBracket, { state: 'closing', pending: 1 });
    revisions(keyBracket, { sync: { state: 'pending', pendingCount: 1 } });
    expect(
      selectProjectRow(readProjectStatus(fakeRegistry.actor, fakeChats, keyBracket), idleWindowMilliseconds).detail,
    ).toBe('Backing up 1 change, then closing…');

    revisions(keyBracket);
    expect(
      selectProjectRow(readProjectStatus(fakeRegistry.actor, fakeChats, keyBracket), idleWindowMilliseconds).detail,
    ).toBe('Closing…');
  });
});

/*
 * Pin (P66 / DEF-9) — the hooks the app ships, not the hooks jsdom renders.
 *
 * `nx test ui` runs vite in `mode === 'test'`, and `apps/ui/vite.config.ts`
 * leaves `createUiReactCompilerPlugin()` out of the plugin list in that mode, so
 * every other pin in this file renders uncompiled source. DEF-9 lives on the
 * other side of the compiler: it infers a memo's dependencies from what the
 * callback *reads*, so `useMemo(() => read(), [key, read])` loses `key` and the
 * row is computed once and frozen — live on the preview, green in jsdom.
 *
 * So this pin compiles the real module with the app's own transform
 * (`oxc-transform-react`, the one `vite:react-compiler` wraps) and renders that.
 */
const compiledHooks = await (async () => {
  const { transformSync } = await import('oxc-transform-react');
  const source = await readFile(new URL('use-sidebar-status.ts', pathToFileURL(import.meta.filename)), 'utf8');
  const compiled = transformSync('use-sidebar-status.ts', source, { lang: 'ts', reactCompiler: { target: '19' } });
  if (compiled.fatal || compiled.errors.length > 0) {
    throw new Error(`React Compiler refused the hook module: ${JSON.stringify(compiled.errors)}`);
  }
  if (!compiled.code.includes('react/compiler-runtime')) {
    throw new Error('The React Compiler did not compile the hook module.');
  }
  /* The mocks above are what these specifiers resolve to, so the compiled
   * module reads the same fake registry every other pin drives. */
  const modules: Record<string, unknown> = {
    react: await import('react'),
    'react/compiler-runtime': await import('react/compiler-runtime'),
    '@taucad/chat-ui/utils/question-tool': questionTool,
    '@taucad/chat-ui/utils/error.utils': await import('@taucad/chat-ui/utils/error.utils'),
    '#machines/sessions.machine.js': await import('#machines/sessions.machine.js'),
    '#machines/chat-session.machine.js': await import('#machines/chat-session.machine.js'),
    '#services/sessions-store.js': await import('#services/sessions-store.js'),
    '@taucad/revisions': revisionsPackage,
    '@taucad/revisions-ui/services/revision-client-registry':
      await import('@taucad/revisions-ui/services/revision-client-registry'),
    '#hooks/use-sessions.js': await import('#hooks/use-sessions.js'),
    '#hooks/chat-session-store-provider.js': await import('#hooks/chat-session-store-provider.js'),
    '@taucad/ui-core/lib/xstate.lib': await import('@taucad/ui-core/lib/xstate.lib'),
    '#machines/chat-projection.logic.js': await import('#machines/chat-projection.logic.js'),
    '#utils/run-auto-resume-plan.js': await import('#utils/run-auto-resume-plan.js'),
    '#workbench-records/record-issues.js': await import('#workbench-records/record-issues.js'),
  };
  const linked = compiled.code
    .replaceAll(
      /^import {([^}]*)} from "([^"]+)";$/gm,
      (_match, names: string, specifier: string) =>
        `const { ${names.replaceAll(' as ', ': ')} } = __modules[${JSON.stringify(specifier)}];`,
    )
    .replaceAll(/^export /gm, '');
  // oxlint-disable-next-line no-new-func -- running the app's own compiler output is the point of this pin.
  const factory = new Function('__modules', `${linked}\nreturn { useProjectSidebarRow, useChatSidebarStatus };`) as (
    dependencies: Record<string, unknown>,
  ) => {
    useProjectSidebarRow: typeof useProjectSidebarRow;
    useChatSidebarStatus: typeof useChatSidebarStatus;
  };
  return factory(modules);
})();

describe('use-sidebar-status — pin (P66): every row reads its value from the store, compiled (DEF-9)', () => {
  it('repaints the compiled project row and chat row when their own actors move', () => {
    liveProject(keyBracket, { state: 'opening' });
    const chat = driveChat(keyBracket, testChatId('sweep'), []);

    function ProjectRow(): React.JSX.Element {
      const row = compiledHooks.useProjectSidebarRow(keyBracket);
      return <span data-testid='project'>{row.glyph}</span>;
    }
    function ChatRow(): React.JSX.Element {
      const status = compiledHooks.useChatSidebarStatus(keyBracket, testChatId('sweep'));
      return <span data-testid='chat'>{status?.state ?? 'none'}</span>;
    }

    render(
      <>
        <ProjectRow />
        <ChatRow />
      </>,
    );
    expect(screen.getByTestId('project').textContent).toBe('opening');
    expect(screen.getByTestId('chat').textContent).toBe('idle');

    act(() => {
      liveProject(keyBracket, { runs: 1 });
      liveProject(keyGearbox);
      notifyRegistry();
      drive(chat, { type: 'runLifecycle', phase: 'admitted' });
    });

    expect(screen.getByTestId('project').textContent).toBe('busy');
    expect(screen.getByTestId('chat').textContent).toBe('queued');
  });
});

/*
 * A0.2 (row S39): the sidebar's `openProject` is one of the two other senders of `open`. Since A5b it asks focus
 * (`openRequested`), which re-sends the request it kept for the project (I4); that the reopened session carries it is
 * pinned over the route gate harness in `project-route.test.tsx`.
 */
describe('use-sidebar-status — pin (A0.2 S39): the sidebar open', () => {
  const reopened = routeKeyFixture('proj_sidebar_open_aaaaaaa');

  afterEach(() => {
    focusSend.mockReset();
  });

  function Open(): React.JSX.Element {
    const { openProject } = useSidebarCommands();
    return (
      <button
        type='button'
        onClick={() => {
          openProject(reopened);
        }}
      >
        Open
      </button>
    );
  }

  it('should ask focus to open the project, and send the registry nothing itself', () => {
    const registrySend = vi.fn();
    vi.mocked(useSessions).mockImplementation(() => ({ ...fakeRegistry.actor, send: registrySend }));
    render(<Open />);
    act(() => {
      screen.getByRole('button', { name: 'Open' }).click();
    });

    expect(focusSend.mock.calls).toEqual([[{ type: 'openRequested', routeKey: reopened }]]);
    expect(registrySend).not.toHaveBeenCalled();
  });
});

/* Branded ids ID2: a chat stored under an id the chat id kind refuses has no log and no machine, but its listed
 * record's saved refusal still marks its row. */
describe('use-sidebar-status — a chat whose stored id is refused', () => {
  const refusal: ChatError = {
    category: 'generic',
    title: 'Error',
    message: 'Refused by an earlier build.',
    requestId: 'gesture:legacy',
    details: { refusedAt: 'none', refusedGesture: 'send' },
  };

  function RefusedRow({ listedError }: { readonly listedError?: ChatError }): React.JSX.Element {
    const status = useChatSidebarStatus(keyBracket, undefined, listedError);
    return (
      <span data-testid='refused-row'>
        {status === undefined ? 'none' : `${status.state}:${String(status.failureReason)}`}
      </span>
    );
  }

  it('should mark the row failed from its listed record alone', () => {
    liveProject(keyBracket);
    render(<RefusedRow listedError={refusal} />);
    expect(screen.getByTestId('refused-row')).toHaveTextContent('failed:Refused by an earlier build.');
  });

  it('should draw a plain row when the record saved no error', () => {
    liveProject(keyBracket);
    render(<RefusedRow />);
    expect(screen.getByTestId('refused-row')).toHaveTextContent('none');
  });

  it('should read only a saved refusal of a turn gesture, as rule 3 does', () => {
    expect(selectListedChatStatus(refusal)).toMatchObject({ state: 'failed', unread: false, pendingApprovalCount: 0 });
    expect(selectListedChatStatus(undefined)).toBeUndefined();
    expect(
      selectListedChatStatus({ ...refusal, details: { refusedAt: 'none', refusedGesture: 'stop' } }),
    ).toBeUndefined();
    expect(selectListedChatStatus({ ...refusal, requestId: undefined, details: undefined })).toBeUndefined();
  });
});
