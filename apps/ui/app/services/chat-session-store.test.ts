// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- mock for AI SDK's Chat / DefaultChatTransport classes uses the SDK's own PascalCase names and `~`-prefixed subscriber method names verbatim so the mock surface matches the real one. */
import type { ChatId } from '@taucad/project-core/chat-id';
import { agentHostIdSchema, desktopAgentHostId, originAgentHostId } from '@taucad/project-core/agent-host-id';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { writeChatPlacement } from '@taucad/chat-ui/db/chat-placements';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { chatMessageQueuePath } from '@taucad/chat-ui/db/chat-message-queue-store';
import type { QueuedChatMessage } from '@taucad/chat-ui/db/chat-message-queue-store';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentLauncher } from '@taucad/agent-host/launcher';
import { createNodeChatStore } from '@taucad/agent-host/node';
import { createTauCloudGatewayModelTransport } from '@taucad/agent-host';
import { createAgentHostClient } from '#services/agent-host-client.js';
import type { AgentHostClient } from '#services/agent-host-client.js';
import type { AgentHostTransport } from '@taucad/chat-ui/services/agent-host-transport';
import { pathToFileURL } from 'node:url';
import { createActor, createAsyncLogic } from 'xstate';
import type { Chat as ChatEntity, ModelSupport, MyUIMessage } from '@taucad/chat';
import { errorCategory } from '@taucad/types/constants';
import type { ChatError } from '@taucad/types';
import { cardOf } from '@taucad/chat-ui/utils/chat-error-card';
import { parseAdmissionFailureForPersistence } from '@taucad/chat-ui/utils/error.utils';
import type * as AiSdk from 'ai';
import type { WatchEvent } from '@taucad/filesystem';
import type { CatchUpFrame, CommandAnswer, CommandId, HostCommand, RunId } from '@taucad/agent-host/wire';
import {
  chatSessionMachine,
  selectAutoResumePlan,
  selectChatGesture,
  selectChatTurn,
} from '#machines/chat-session.machine.js';
import { StepClock } from '@taucad/xstate-testing/clock';
import { resetAutoResumes } from '@taucad/chat-ui/utils/run-auto-resume';
import {
  chunksOf,
  selectRunElsewhere,
  selectRunElsewhereAwaitsPull,
  selectToolsInFlight,
} from '#machines/chat-projection.logic.js';
import type { ChatProjection } from '#machines/chat-projection.logic.js';
import { sha256Bytes } from '@taucad/utils/hash';
import { uint8ArrayToBase64 } from 'uint8array-extras';
import type { ChatRequest, ChatTurnGesture } from '#machines/chat-session.machine.js';
import type { ProjectSessionActorRef } from '#machines/project-session.machine.js';
import { projectSessionMachine } from '#machines/project-session.machine.js';
import { spyOnSend } from '@taucad/ui-core/lib/xstate-test.utils';
import { focusedProjectStandIn } from '#services/focused-project.fixture.js';
import type { FocusedProjectStandIn } from '#services/focused-project.fixture.js';
import {
  chatTurnAdmission,
  chatTurnAdmit,
  publishChatTurnAdmission,
  resetChatTurnServices,
} from '#chat-clients/_internal/chat-host-binding.js';
import type { ChatTurnAdmit } from '#chat-clients/_internal/chat-host-binding.js';
import { getRpcOutcome, recordRpcOutcome } from '@taucad/chat-ui/services/rpc-ledger';
import {
  compactRow,
  lifecycleRow,
  logRow,
  publishLogPage,
  publishLogRows,
  runningRows,
  writerOwnedCatchUp,
} from '#machines/chat-projection.fixture.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { LiveProjectSessions } from '#services/chat-session-store.js';
import {
  testChatId,
  testCommandId,
  testMessageId,
  testRunId,
  testStartupRequestId,
  testToolCallId,
  testTurnId,
} from '#services/agent-ids.fixture.js';
import { startCommandIdOf } from '@taucad/agent-host/wire';
import { chatStartupRequestIdSchema, chatIdSchema } from '@taucad/project-core/chat-id';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import type { ModelAttemptId } from '@taucad/project-core/model-attempt-id';
import { messageIdSchema } from '@taucad/project-core/chat-history-id';
import { exampleId } from '@taucad/ids/testing';

const projectQueue = routeKeyFixture('project_queue');

const queueProject = routeKeyFixture('queue_project');
const departingProject = routeKeyFixture('departing_project');
const projectExternalApproval = routeKeyFixture('project_external_approval');
const projectHandoff = routeKeyFixture('project_handoff');
const projectSeedWaitingAck = routeKeyFixture('project_seed_waiting_ack');
const projUnbound = routeKeyFixture('proj_unbound');
const projFacts = routeKeyFixture('proj_facts');
const projOther = routeKeyFixture('proj_other');
const projFactsEqual = routeKeyFixture('proj_facts_equal');
const projectHistory = routeKeyFixture('project_history');
const copyKept = routeKeyFixture('copy_kept');
const copySession = routeKeyFixture('copy_session');
const copyObserved = routeKeyFixture('copy_observed');
const copyRetired = routeKeyFixture('copy_retired');
const deletedProject = routeKeyFixture('deleted_project');
const projectMiddleCorrection = routeKeyFixture('project_middle_correction');
const project1 = routeKeyFixture('project_1');
const projActivity = routeKeyFixture('proj_activity');
const projectKey = routeKeyFixture('project');
const projectTest = routeKeyFixture('project_test');
const resource1 = routeKeyFixture('resource_1');
const copyOther = routeKeyFixture('copy_other');
const copyCreated = routeKeyFixture('copy_created');
const resourceOrphan = routeKeyFixture('resource_orphan');
const projectR5Read = routeKeyFixture('project_r5_read');
const projectE = routeKeyFixture('project_e');

const keyProjA = routeKeyFixture('proj_a');
const keyProjB = routeKeyFixture('proj_b');
const keyProjHistory = routeKeyFixture('proj_history');
const keyProjLive = routeKeyFixture('proj_live');
const keyProjPages = routeKeyFixture('proj_pages');
const keyProjPane = routeKeyFixture('proj_pane');
const keyProjReload = routeKeyFixture('proj_reload');
const keyProjectRetention = routeKeyFixture('project_retention');
const keyResourceDisposeAdmitting = routeKeyFixture('resource_dispose_admitting');
const keyResourceSendThenEdit = routeKeyFixture('resource_send_then_edit');
const keyResourceStoppedAdmitting = routeKeyFixture('resource_stopped_admitting');
const keyResourceTwoSends = routeKeyFixture('resource_two_sends');

/** The live project sessions every store in this file follows, as the runtime hands it the registry's (A7c). */
const liveSessions = projectSessionsStandIn();

const harness = vi.hoisted(() => ({
  envApi: 'http://test.local',
}));

vi.mock('ai', async (importOriginal) => ({
  // The composer record store validates drafts with the real `safeValidateUIMessages`.
  ...(await importOriginal<typeof AiSdk>()),
  // oxlint-disable-next-line typescript-eslint/no-extraneous-class -- mock requires a `new`able value
  DefaultChatTransport: class {},
  lastAssistantMessageIsCompleteWithApprovalResponses: vi.fn(() => false),
}));

vi.mock('#environment.config.js', () => ({
  ENV: { TAU_API_URL: harness.envApi },
}));

vi.mock('#machines/inspector.js', () => ({
  inspect: undefined,
}));

const { queuedSendOutcome } = await import('#lib/queued-send-outcome.js');
const { ChatSessionStore, outboxWaitLineMilliseconds, presentMessages, reconnectingCueMilliseconds, startupRunIdOf } =
  await import('#services/chat-session-store.js');
const { selectVisibleChatError } = await import('#routes/w.$workspace.$project/chat-error.js');
const { attachmentSendBlockReason, buildUserMessage } = await import('#utils/chat.utils.js');
type StoreType = InstanceType<typeof ChatSessionStore>;
type ChatSessionDeps = Parameters<StoreType['setDependencies']>[0];
type ChatRecordWrites = ReturnType<ChatSessionDeps['chatRecordsOf']>;

/**
 * Use vitest's generic `vi.fn<T>()` form so each mock carries the precise
 * callable signature declared by `ChatSessionDeps`. Without the generic,
 * `vi.fn()` defaults to a permissive `Constructable | Procedure` shape
 * that doesn't structurally match the typed closure fields.
 */
type StubDeps = {
  [K in Exclude<
    keyof ChatSessionDeps,
    | 'client'
    | 'watchRecordFile'
    | 'queueLock'
    | 'adoptLegacyChatPlacement'
    | 'isPlacementOnThisDevice'
    | 'isPlacementOnThisDeviceNow'
    | 'onPlacementReachabilityChanged'
    | 'pullRemote'
  >]: ReturnType<typeof vi.fn<ChatSessionDeps[K]>>;
} & {
  /* The writes `chatRecordsOf` hands every working copy, asserted directly; `chatRecordsOf` records which copy. */
  [K in keyof ChatRecordWrites]: ReturnType<typeof vi.fn<ChatRecordWrites[K]>>;
} & { client: MemoryClient; queueLock: NonNullable<ChatSessionDeps['queueLock']> };

/** The facts each `queue held` line logged, parsed from the JSON text the store writes. */
/** The ids of a transcript's user messages, in order. */
const userMessageIds = (messages: readonly MyUIMessage[]): string[] =>
  messages.filter((message) => message.role === 'user').map((message) => message.id);

const loggedHolds = (calls: ReadonlyArray<readonly unknown[]>): unknown[] =>
  calls
    .filter(([label]) => label === '[ChatSessionStore] queue held')
    .map(([, facts]) => JSON.parse(String(facts)) as unknown);

const notFound = (path: string): Error => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });

/**
 * The worker filesystem client, in memory. One instance stands for one
 * device's disk, so two stores over it are a reload.
 */
function createMemoryClient() {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const under = (path: string): string[] =>
    [...files.keys()].filter((entry) => entry.startsWith(`${path}/`)).map((entry) => entry.slice(path.length + 1));
  return {
    files,
    /** Paths whose reads reject with an I/O error rather than a not-found. */
    failingReads: new Set<string>(),
    json(path: string): unknown {
      const bytes = files.get(path);
      return bytes === undefined ? undefined : JSON.parse(new TextDecoder().decode(bytes));
    },
    namesUnder(path: string): string[] {
      return under(path).sort();
    },
    async readFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
      if (this.failingReads.has(path)) {
        throw Object.assign(new Error(`EIO: ${path}`), { code: 'EIO' });
      }
      const bytes = files.get(path);
      if (bytes === undefined) {
        throw notFound(path);
      }
      return bytes;
    },
    async writeFile(path: string, data: Uint8Array<ArrayBuffer>): Promise<void> {
      files.set(path, data);
    },
    async exists(path: string): Promise<boolean> {
      return files.has(path) || under(path).length > 0;
    },
    async readdir(path: string): Promise<string[]> {
      const names = under(path);
      if (names.length === 0) {
        throw notFound(path);
      }
      return names;
    },
    async unlink(path: string): Promise<void> {
      if (!files.delete(path)) {
        throw notFound(path);
      }
    },
    async rmdir(path: string): Promise<void> {
      for (const name of under(path)) {
        files.delete(`${path}/${name}`);
      }
    },
  };
}
type MemoryClient = ReturnType<typeof createMemoryClient>;

function createStubDeps(client: MemoryClient = createMemoryClient()): StubDeps {
  const mutex = new KeyedMutex<string>();
  const writes = {
    patchChat: vi.fn<ChatRecordWrites['patchChat']>().mockResolvedValue(undefined),
    touchChatRecency: vi.fn<ChatRecordWrites['touchChatRecency']>().mockResolvedValue(undefined),
    consumeChatStartupRequest: vi.fn<ChatRecordWrites['consumeChatStartupRequest']>().mockResolvedValue(undefined),
    commitCancelledDraftRestore: vi.fn<ChatRecordWrites['commitCancelledDraftRestore']>().mockResolvedValue(undefined),
  };
  return {
    getChat: vi.fn<ChatSessionDeps['getChat']>().mockResolvedValue(undefined),
    chatRecordsOf: vi.fn<ChatSessionDeps['chatRecordsOf']>(() => writes),
    ...writes,
    client,
    queueLock: mutex.run.bind(mutex),
  };
}

const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const pdfBytes = new TextEncoder().encode('%PDF-1.7\nbracket: hole 7.3 mm, plate 4.5 mm\n');
const pngHash = await sha256Bytes(pngBytes);
const pdfHash = await sha256Bytes(pdfBytes);
const pngUrl = `attachments/${pngHash}.png`;
const pdfUrl = `attachments/${pdfHash}.pdf`;
const dataUrlOf = (mediaType: string, bytes: Uint8Array<ArrayBuffer>): string =>
  `data:${mediaType};base64,${uint8ArrayToBase64(bytes)}`;
const composerPath = (projectId: string, chatId: string): string => `/.tau/composers/chats/${projectId}/${chatId}.json`;
const draftAttachmentsDirectory = (projectId: string, chatId: string): string =>
  `/.tau/composers/chats/${projectId}/${chatId}/attachments`;
const chatAttachmentsDirectory = (projectId: string, chatId: string): string =>
  `/projects/${projectId}/.tau/chats/${chatId}/attachments`;

/** A chat row owned by `projectId`, as `getChat` returns it. */
function chatRow(chatId: string, projectId: string, overrides: Partial<ChatEntity> = {}): ChatEntity {
  return {
    id: chatNameSchema.parse(chatId),
    ...(projectId === '' ? {} : { resourceId: storedProjectIdSchema.parse(projectId) }),
    name: '',
    messages: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

/**
 * One chat record that the store's own writes reach, as the real record does: a write's end, and a load's, re-read its
 * saved error (turn reduction TQ2 C), so a stub that drops writes would read the error away.
 *
 * @param deps - The stub dependencies.
 * @param initial - The record as the chat is loaded.
 * @param before - What a read waits for first, for a row that holds the load.
 */
function holdRecord(deps: StubDeps, initial: ChatEntity, before: () => Promise<void> = async () => undefined): void {
  let record = initial;
  deps.getChat.mockImplementation(async () => {
    await before();
    return record;
  });
  deps.patchChat.mockImplementation((async (_chatId: string, key: keyof ChatEntity, value: unknown) => {
    record = { ...record, [key]: value };
  }) as ChatRecordWrites['patchChat']);
}

/** Let promise chains and zero-delay timers run out. */
async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each round drains what the previous one scheduled
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

/** Every store here runs its chats on this logic, so a row can record the turns a chat ends (PV-S5: the store owns each chat's root). */
const chatSession = chatSessionMachine.provide({
  actors: { admitTurn: chatTurnAdmission },
});

function createStore(focus?: FocusedProjectStandIn): StoreType {
  const store = new ChatSessionStore({
    projectSessions: liveSessions,
    chatSession,
    ...(focus === undefined ? {} : { focusedProject: focus }),
  });
  store.setDependencies(createStubDeps());
  return store;
}

/** Project sessions a row started, stopped after it. */
const turnOwners: Array<{ stop: () => void }> = [];

/**
 * Register the project session that owns a chat's turns (C3).
 *
 * `store.requestTurn` reaches the chat's session actor and nothing else, so a
 * row that drives a verb — or a seeded first turn — has to give the chat the
 * owner the app gives it.
 *
 * @param _store - The store under test.
 * @param routeKey - The project whose session owns the chat.
 */
function startTurnOwner(_store: StoreType, routeKey: WorkingCopyId): void {
  const session = createActor(projectSessionMachine, { input: { routeKey } });
  session.start();
  turnOwners.push(session);
  liveSessions.set(routeKey, session);
}

/**
 * Publish what one chat's admission composes, as its route would.
 *
 * Deliberately separable from {@link startTurnOwner}: a loaded seed remains
 * durable and pending until the focused admission and connector both publish.
 *
 * @param chat - The working copy's chat this admission belongs to.
 * @param request - What the admission composes, or a throw to refuse the turn.
 */
function publishAdmission(
  chat: Readonly<{ routeKey: string; chatId: ChatId }>,
  request: (gesture: ChatTurnGesture) => Promise<ChatRequest> | ChatRequest,
): void {
  const { chatId } = chat;
  publishChatTurnAdmission(chat, async (gesture) => ({
    runId: testRunId(`run_${chatId}`),
    /* A start's turn is attempt 0; a continue's is its ledger run's attempt, 1 in these logs (TD1). */
    attempt: gesture.kind === 'continue' ? 1 : 0,
    leaseTurnId: undefined,
    request: await request(gesture),
  }));
}

describe('startupRunIdOf', () => {
  /* A reload re-sends the seed's start under the run its startup request names, so no request may mint a fresh run. */
  it('should derive the same run from the same startup request, under its body', () => {
    const id = chatStartupRequestIdSchema.parse('csr_0123456789ABCDEFGHijk');

    expect(startupRunIdOf({ id })).toBe('run_0123456789ABCDEFGHijk');
    expect(startupRunIdOf({ id })).toBe(startupRunIdOf({ id }));
    expect(startupRunIdOf({ id: testStartupRequestId('first') })).not.toBe(
      startupRunIdOf({ id: testStartupRequestId('second') }),
    );
  });
});

describe('ChatSessionStore — host command/watch cutover (PV-S10/S11)', () => {
  // An SDK watch requires a visible admitted input; lifecycle-only logs cannot
  // seed a new response safely from an earlier assistant.
  const runningUserRows = (runId: string, from = 0): Array<Record<string, unknown>> => {
    const message = {
      id: testMessageId(`user_${runId}`),
      role: 'user',
      content: 'Continue this turn',
    };
    return [
      {
        ...lifecycleRow(from, 'admitted', runId),
        admission: { kind: 'tau', turnId: message.id, message },
      },
      lifecycleRow(from + 1, 'running', runId),
    ];
  };
  it.each([
    'changed host',
    'same host',
    'failed save',
    'released save',
    'superseded save',
    'prepared save',
    'unconnected prepared save',
    'cancelled rebase',
  ] as const)('hands the chat observation over only after a current placement save: %s', async (scenario) => {
    const store = createStore();
    const chatId = testChatId('chat_placement');
    const projectId = routeKeyFixture('project_placement');
    const deps = createStubDeps();
    let row = chatRow(chatId, projectId, {
      activeExecution: { kind: 'tau', model: 'model-a', hostId: agentHostIdSchema.parse('host-a') },
    });
    deps.getChat.mockImplementation(async (id) => ({ ...row, id }));
    const pending = Promise.withResolvers<void>();
    deps.patchChat.mockImplementation(async (_id, key, value) => {
      if (key !== 'activeExecution') {
        return;
      }
      if (scenario === 'failed save') {
        throw new Error('Placement save failed');
      }
      row = { ...row, activeExecution: value as ChatEntity['activeExecution'] };
      if (scenario === 'released save' || (scenario === 'superseded save' && deps.patchChat.mock.calls.length === 1)) {
        await pending.promise;
      }
    });
    store.setDependencies(deps);
    const prepared = {
      id: testMessageId('saved_message'),
      requestId: testRunId('saved_request'),
      message: { id: testMessageId('saved_message'), role: 'user', parts: [{ type: 'text', text: 'saved' }] },
      command: {
        type: 'start',
        commandId: startCommandIdOf(testRunId('saved_request')),
        payload: {
          chatId,
          runId: testRunId('saved_request'),
          trigger: 'submit',
          message: { id: testMessageId('saved_message'), role: 'user', content: 'saved' },
        },
      },
    };
    await deps.client.writeFile(
      chatMessageQueuePath(projectId, chatId),
      new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          afterRunId: 'legacy_run',
          items: scenario.endsWith('prepared save') ? [prepared] : [],
        }),
      ),
    );
    const rebaseStarted = Promise.withResolvers<void>();
    const write = deps.client.writeFile.bind(deps.client);
    if (scenario === 'cancelled rebase') {
      vi.spyOn(deps.client, 'writeFile').mockImplementation(async (path, bytes) => {
        if (
          path === chatMessageQueuePath(projectId, chatId) &&
          new TextDecoder().decode(bytes).includes('rebasedPlacement')
        ) {
          rebaseStarted.resolve();
          await pending.promise;
        }
        await write(path, bytes);
      });
    }
    const unsubscribeA = vi.fn();
    const closeA = vi.fn(async () => undefined);
    const subscribeA = vi.fn((..._args: Parameters<AgentHostClient['subscribe']>) => unsubscribeA);
    const subscribeB = vi.fn((...args: Parameters<AgentHostClient['subscribe']>) => {
      queueMicrotask(() =>
        args[3]?.({
          status: 'batch',
          chatId: args[0].chatId,
          sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
          cursor: 0,
          nextCursor: 3,
          endCursor: 3,
          events: [lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running'), lifecycleRow(2, 'completed')],
        }),
      );
      return vi.fn();
    });
    const connect = vi.fn(async (id: string) => ({
      placement:
        scenario === 'unconnected prepared save' && row.activeExecution?.hostId === agentHostIdSchema.parse('host-a')
          ? undefined
          : { hostId: id === chatId ? row.activeExecution?.hostId : agentHostIdSchema.parse('host-a') },
      catchUp: writerOwnedCatchUp,
      read: vi.fn<AgentHostClient['read']>(),
      subscribe:
        id === chatId && row.activeExecution?.hostId === agentHostIdSchema.parse('host-b') ? subscribeB : subscribeA,
      hostCommand: vi.fn<AgentHostClient['hostCommand']>(),
      close: closeA,
    }));
    const unpublish = store.publishProjectHostConnector(projectId, connect);
    const unobserve = store.observe(chatId, projectId);
    const unobserveOther = store.observe(testChatId('chat_other'), projectId);
    const session = store.acquire(chatId, projectId);
    try {
      await vi.waitFor(() => {
        expect(subscribeA).toHaveBeenCalledTimes(2);
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      session.persistenceActorRef.send({
        type: 'setActiveExecution',
        execution: {
          kind: 'tau',
          model: 'model-b',
          hostId: agentHostIdSchema.parse(scenario === 'same host' ? 'host-a' : 'host-b'),
        },
      });
      await vi.waitFor(() => {
        expect(deps.patchChat).toHaveBeenCalled();
      });
      if (scenario === 'cancelled rebase') {
        await rebaseStarted.promise;
        session.persistenceActorRef.send({
          type: 'setActiveExecution',
          execution: { kind: 'tau', model: 'model-c', hostId: agentHostIdSchema.parse('host-a') },
        });
        await vi.waitFor(() => {
          expect(deps.patchChat).toHaveBeenCalledTimes(2);
        });
        pending.resolve();
      }
      if (scenario === 'released save') {
        // Disposing the session cancels its persistence effect; a late write
        // must not replace the observation belonging to a future session.
        store.release(chatId);
        pending.resolve();
      }
      if (scenario === 'superseded save') {
        // B is durable before the first save resolves. A second B choice
        // cancels that effect while the actual subscription still belongs to A.
        session.persistenceActorRef.send({
          type: 'setActiveExecution',
          execution: { kind: 'tau', model: 'model-c', hostId: agentHostIdSchema.parse('host-b') },
        });
        await vi.waitFor(() => {
          expect(deps.patchChat).toHaveBeenCalledTimes(2);
        });
        pending.resolve();
      }
      await vi.waitFor(() => {
        expect(
          session.persistenceActorRef.getSnapshot().matches({ activeExecutionPersistence: 'idle' }) ||
            scenario === 'released save',
        ).toBe(true);
      });
      await settle();
      if (scenario === 'changed host' || scenario === 'superseded save' || scenario.endsWith('prepared save')) {
        await vi.waitFor(() => {
          expect(subscribeB).toHaveBeenCalledOnce();
        });
        expect(unsubscribeA).toHaveBeenCalledOnce();
        expect(closeA).toHaveBeenCalledOnce();
        expect(store.getProjection(chatId)?.ledger.runs['run_1']?.lifecycle).toBe('completed');
      } else {
        expect(subscribeB).not.toHaveBeenCalled();
        expect(unsubscribeA).not.toHaveBeenCalled();
        expect(closeA).not.toHaveBeenCalled();
      }
      expect(subscribeA).toHaveBeenCalledTimes(2);
      const saved = deps.client.json(chatMessageQueuePath(projectId, chatId));
      if (scenario === 'changed host' || scenario === 'superseded save') {
        expect(saved).toHaveProperty('rebasedPlacement', 'host:host-b');
      }
      expect(saved).toHaveProperty('afterRunId', 'legacy_run');
      if (scenario === 'cancelled rebase') {
        expect(saved).toHaveProperty('rebasedPlacement', 'host:host-b');
        expect(row.activeExecution?.hostId).toBe('host-a');
      }
      if (scenario.endsWith('prepared save')) {
        expect(saved).toHaveProperty('items', [{ ...prepared, commandPlacement: 'unconfirmed' }]);
      }
    } finally {
      unpublish();
      unobserve();
      unobserveOther();
      if (scenario !== 'released save') {
        store.release(chatId);
      }
    }
  });

  it.each(['same host', 'changed host'] as const)(
    'decides a placement move only once a still-connecting attachment knows its placement (#2297): %s',
    async (scenario) => {
      const store = createStore();
      const chatId = testChatId('chat_connecting');
      const projectId = routeKeyFixture('project_connecting');
      const deps = createStubDeps();
      let row = chatRow(chatId, projectId, {
        activeExecution: { kind: 'tau', model: 'model-a', hostId: agentHostIdSchema.parse('host-a') },
      });
      deps.getChat.mockImplementation(async (id) => ({ ...row, id }));
      deps.patchChat.mockImplementation(async (_id, key, value) => {
        if (key === 'activeExecution') {
          row = { ...row, activeExecution: value as ChatEntity['activeExecution'] };
        }
      });
      store.setDependencies(deps);
      const firstConnect = Promise.withResolvers<void>();
      const unsubscribes: Array<ReturnType<typeof vi.fn>> = [];
      const connect = vi.fn(async (id: string) => {
        /* The first connect read where the chat ran before the change; it answers only after the change is saved. */
        const hostId = row.activeExecution?.hostId;
        if (id === chatId && connect.mock.calls.filter(([candidate]) => candidate === chatId).length === 1) {
          await firstConnect.promise;
        }
        const unsubscribe = vi.fn();
        unsubscribes.push(unsubscribe);
        return {
          placement: { hostId },
          catchUp: writerOwnedCatchUp,
          read: vi.fn<AgentHostClient['read']>(),
          subscribe: vi.fn((..._args: Parameters<AgentHostClient['subscribe']>) => unsubscribe),
          hostCommand: vi.fn<AgentHostClient['hostCommand']>(),
          close: vi.fn(async () => undefined),
        };
      });
      const unpublish = store.publishProjectHostConnector(projectId, connect);
      const unobserve = store.observe(chatId, projectId);
      const session = store.acquire(chatId, projectId);
      try {
        await vi.waitFor(() => {
          expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
        });
        session.persistenceActorRef.send({
          type: 'setActiveExecution',
          execution: {
            kind: 'tau',
            model: 'model-b',
            hostId: agentHostIdSchema.parse(scenario === 'same host' ? 'host-a' : 'host-b'),
          },
        });
        await vi.waitFor(() => {
          expect(deps.patchChat).toHaveBeenCalled();
        });
        await settle();
        /* The attachment has not answered: the move waits rather than restart a reader it cannot yet compare. */
        expect(connect.mock.calls.filter(([id]) => id === chatId)).toHaveLength(1);
        firstConnect.resolve();
        await vi.waitFor(() => {
          expect(session.persistenceActorRef.getSnapshot().matches({ activeExecutionPersistence: 'idle' })).toBe(true);
        });
        await settle();
        if (scenario === 'same host') {
          expect(connect.mock.calls.filter(([id]) => id === chatId)).toHaveLength(1);
          expect(unsubscribes[0]).not.toHaveBeenCalled();
        } else {
          await vi.waitFor(() => {
            expect(connect.mock.calls.filter(([id]) => id === chatId)).toHaveLength(2);
          });
        }
      } finally {
        firstConnect.resolve();
        unpublish();
        unobserve();
        store.release(chatId);
      }
    },
  );

  it('should show an external run streaming again when its approval resumes the same attempt, arming no SDK stream', async () => {
    const store = createStore();
    const chatId = testChatId('chat_external_approval');
    const runId = testRunId('run_external_approval');
    const session = store.acquire(chatId, projectExternalApproval);
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    const message = { id: testMessageId('user_approval'), role: 'user', content: 'Build a cube' };
    publishLogRows(store, chatId, [
      { ...lifecycleRow(0, 'admitted', runId), admission: { kind: 'external', turnId: message.id, message } },
      lifecycleRow(1, 'running', runId),
    ]);
    expect(store.getChatStatus(chatId)).toBe('streaming');
    expect(session.messages.map((shown) => shown.id)).toContain(message.id);
    publishLogRows(store, chatId, [lifecycleRow(2, 'paused', runId)], 2);
    expect(store.getChatStatus(chatId)).toBe('ready');
    publishLogRows(store, chatId, [lifecycleRow(3, 'running', runId)], 3);
    expect(store.getChatStatus(chatId)).toBe('streaming');
    publishLogRows(store, chatId, [lifecycleRow(4, 'completed', runId)], 4);
    expect(store.getChatStatus(chatId)).toBe('ready');
    await settle();
    store.release(chatId);
  });

  it('should keep a projected run streaming after live delivery drops, rereading without another durable row or command', async () => {
    const store = createStore();
    const chatId = testChatId('chat_live_drop');
    const projectId = routeKeyFixture('project_live_drop');
    const hostCommand = vi.fn<AgentHostClient['hostCommand']>();
    let endLive: (() => void) | undefined;
    let deliverLive: Parameters<AgentHostClient['subscribeLive']>[1] | undefined;
    const subscribe = vi.fn((...parameters: Parameters<AgentHostClient['subscribe']>) => {
      const [{ cursor }] = parameters;
      queueMicrotask(() =>
        parameters[3]?.({
          status: 'batch',
          sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
          sourceGeneration: 'writer-live-drop',
          chatId,
          cursor,
          nextCursor: 2,
          endCursor: 2,
          events: cursor === 0 ? runningUserRows(testRunId('run_live_drop')) : [],
        }),
      );
      return vi.fn();
    });
    const connect = vi.fn(async () => ({
      hostCommand,
      catchUp: writerOwnedCatchUp,
      read: vi.fn<AgentHostClient['read']>(async ({ cursor }) => ({
        status: 'batch',
        chatId,
        sourceGeneration: 'writer-live-drop',
        sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
        cursor,
        nextCursor: cursor,
        endCursor: 2,
        events: [],
      })),
      subscribe,
      subscribeLive: (
        _chatId: string,
        listener: Parameters<AgentHostClient['subscribeLive']>[1],
        onEnded?: () => void,
      ) => {
        deliverLive = listener;
        endLive = onEnded;
        return vi.fn();
      },
      close: vi.fn(async () => undefined),
    }));
    const session = store.acquire(chatId, projectId);
    const unobserve = store.observe(chatId, projectId);
    const unpublish = store.publishProjectHostConnector(projectId, connect);
    await vi.waitFor(() => {
      expect(store.getChatStatus(chatId)).toBe('streaming');
    });
    deliverLive?.(chatId, {
      sourceGeneration: 'writer-live-drop',
      type: 'text-delta',
      chatId,
      runId: testRunId('run_live_drop'),
      messageId: testMessageId('assistant-live'),
      contentIndex: 0,
      delta: 'Preview',
      offset: 0,
    });
    expect(chunksOf(store.getProjection(chatId)?.live?.chunks)).toContainEqual(
      expect.objectContaining({ delta: 'Preview' }),
    );
    endLive?.();
    expect(store.getProjection(chatId)?.live).toBeUndefined();
    await vi.waitFor(
      () => {
        expect(connect).toHaveBeenCalledTimes(2);
      },
      { timeout: 2000 },
    );
    await vi.waitFor(() => {
      expect(subscribe.mock.calls.map(([input]) => input.cursor)).toEqual([0, 2]);
    });
    expect(store.getProjection(chatId)?.ledger.runs[testRunId('run_live_drop')]?.lifecycle).toBe('running');
    expect(store.getChatStatus(chatId)).toBe('streaming');
    expect(session.messages.some((shown) => shown.role === 'user')).toBe(true);
    expect(hostCommand).not.toHaveBeenCalled();
    unpublish();
    unobserve();
    store.release(chatId);
  });

  it('should prepare the latest transcript when another projection supersedes an in-flight handoff', async () => {
    const store = createStore();
    const session = store.acquire(testChatId('chat_handoff'), projectHandoff);
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    publishLogRows(store, session.chatId, [
      lifecycleRow(0, 'admitted'),
      logRow(1, {
        type: 'message.appended',
        message: { id: testMessageId('old-message'), role: 'user', content: 'Original' },
      }),
      lifecycleRow(2, 'completed'),
    ]);
    const prepared = store.preparePresentation(session.chatId, new AbortController().signal);
    const alsoPrepared = store.preparePresentation(session.chatId, new AbortController().signal);
    // Both readers enter the existing materialization before the next projection supersedes it.
    await Promise.resolve();
    publishLogRows(
      store,
      session.chatId,
      [
        lifecycleRow(3, 'admitted', testRunId('run_2')),
        logRow(4, {
          runId: testRunId('run_2'),
          type: 'message.appended',
          message: { id: testMessageId('new-message'), role: 'user', content: 'Updated' },
        }),
        lifecycleRow(5, 'completed', testRunId('run_2')),
      ],
      3,
    );
    await Promise.all([prepared, alsoPrepared]);
    await vi.waitFor(() => {
      expect(session.messages.filter((message) => message.role === 'user').map((message) => message.id)).toEqual([
        'old-message',
        'new-message',
      ]);
    });
    store.release(session.chatId);
    expect(store.get(session.chatId)).toBeUndefined();
  });

  it('reacquires an already observed completed transcript without another host answer', async () => {
    const store = createStore();
    const deps = createStubDeps();
    let finishMetadata!: (chat: ChatEntity | undefined) => void;
    const heldMetadata = new Promise<ChatEntity | undefined>((resolve) => {
      finishMetadata = resolve;
    });
    deps.getChat.mockResolvedValueOnce(undefined).mockReturnValue(heldMetadata);
    store.setDependencies(deps);
    const chatId = testChatId('chat_retained_completed');
    const projectId = routeKeyFixture('project_retained_completed');
    const rows: unknown[] = readFileSync(
      new URL(
        '../../../../packages/agent-host/specs/ChatLog/recorded/in-project-ping-pong-turn.jsonl',
        pathToFileURL(import.meta.filename),
      ),
      'utf8',
    )
      .trim()
      .split('\n')
      .map((line: string) => JSON.parse(line) as unknown);
    const unobserve = store.observe(chatId, projectId);
    const first = store.acquire(chatId, projectId);
    publishLogRows(store, chatId, rows);
    await vi.waitFor(() => {
      expect(first.messages.some((message) => message.role === 'assistant')).toBe(true);
    });
    const expected = first.messages;
    store.release(chatId);
    expect(store.get(chatId)).toBeUndefined();
    const replacement = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(replacement.messages).toEqual(expected);
    });
    expect(replacement).not.toBe(first);
    finishMetadata(undefined);
    await heldMetadata;
    store.release(chatId);
    unobserve();
  });

  for (const resetCurrentWatch of [false, true]) {
    it(`retained display ${resetCurrentWatch ? 'retires on current foreign watch reset' : 'survives ordinary detach'} while a new scan is held`, async () => {
      const projectId = routeKeyFixture('project_display_foreign_reset');
      const chatId = testChatId('chat_display_foreign_reset');
      const directory = `/projects/${projectId}/.tau/chats/${chatId}/events`;
      const client = createMemoryClient();
      const rows = readFileSync(
        new URL(
          '../../../../packages/agent-host/specs/ChatLog/recorded/in-project-ping-pong-turn.jsonl',
          pathToFileURL(import.meta.filename),
        ),
        'utf8',
      );
      await client.writeFile(`${directory}/other-device.jsonl`, new TextEncoder().encode(rows));
      const scan = Promise.withResolvers<string[]>();
      let holdScan = false;
      const originalReadDirectory = client.readdir.bind(client);
      const readDirectory = vi.spyOn(client, 'readdir').mockImplementation(async (path) => {
        if (holdScan && path === directory) {
          return scan.promise;
        }
        return originalReadDirectory(path);
      });
      const callbacks: Array<(event: WatchEvent) => void> = [];
      const watch: NonNullable<ChatSessionDeps['watchRecordFile']> = (_path, listener) => {
        if (_path === directory) {
          callbacks.push(listener);
        }
        return {
          ready: Promise.resolve(),
          closed: new Promise<void>(() => {
            /* Owner-controlled watch. */
          }),
          dispose: vi.fn(),
        };
      };
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      store.setDependencies({ ...createStubDeps(client), watchRecordFile: watch });
      const capture = Promise.withResolvers<void>();
      let captures = 0;
      const catchUp = async function* (): AsyncIterable<CatchUpFrame> {
        captures += 1;
        if (captures > 1) {
          await capture.promise;
        }
        yield {
          type: 'validated',
          health: { historyIntact: true, newerHistory: false, quarantined: false },
          position: {
            cursor: 0,
            sourceGeneration: captures === 1 ? 'display-local-source' : 'display-replacement-source',
          },
          observedEndCursor: 0,
        };
      };
      const hostCommand = vi.fn<AgentHostClient['hostCommand']>();
      const subscribe = vi.fn<AgentHostClient['subscribe']>(() => () => undefined);
      const unpublish = store.publishProjectHostConnector(projectId, async () => ({
        catchUp,
        hostCommand,
        // Force the held-capture branch through a real source replacement observation.
        read: vi.fn<AgentHostClient['read']>(async () => ({ status: 'refused', chatId, reason: 'identity-mismatch' })),
        subscribe,
        close: async () => undefined,
      }));
      let unobserve = store.observe(chatId, projectId);
      try {
        const first = store.acquire(chatId, projectId);
        await vi.waitFor(() => {
          expect(first.messages.some((message) => message.role === 'assistant')).toBe(true);
          expect(store.historicalUsageReady(chatId, projectId)).toBe(true);
        });
        const expected = first.messages;
        unobserve();
        store.release(chatId);
        expect(store.get(chatId)).toBeUndefined();
        holdScan = true;
        readDirectory.mockClear();
        unobserve = store.observe(chatId, projectId);
        await vi.waitFor(() => {
          expect(callbacks).toHaveLength(2);
          expect(readDirectory).toHaveBeenCalledWith(directory);
          expect(captures).toBe(2);
        });
        if (resetCurrentWatch) {
          callbacks[1]!({ type: 'reset' });
          capture.resolve();
          await vi.waitFor(() => {
            expect(subscribe).toHaveBeenCalledTimes(2);
          });
        }
        const replacement = store.acquire(chatId, projectId);
        await vi.waitFor(() => {
          expect(replacement.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
        });
        if (resetCurrentWatch) {
          expect(replacement.messages).toEqual([]);
        } else {
          await vi.waitFor(() => {
            expect(replacement.messages).toEqual(expected);
          });
          callbacks[0]!({ type: 'reset' });
          expect(replacement.messages).toEqual(expected);
        }
        expect(store.historicalUsageReady(chatId, projectId)).toBe(false);
        expect(hostCommand).not.toHaveBeenCalled();
      } finally {
        holdScan = false;
        scan.resolve(await originalReadDirectory(directory));
        capture.resolve();
        unobserve();
        store.release(chatId);
        unpublish();
      }
    });
  }

  it('materializes a reopened completed chat from a foreign segment and refreshes changed bytes', async () => {
    const projectId = routeKeyFixture('project_remote_transcript');
    const chatId = testChatId('chat_remote_transcript');
    const path = `/projects/${projectId}/.tau/chats/${chatId}/events/other-device.jsonl`;
    const rows = readFileSync(
      new URL(
        '../../../../packages/agent-host/specs/ChatLog/recorded/in-project-ping-pong-turn.jsonl',
        pathToFileURL(import.meta.filename),
      ),
      'utf8',
    );
    const client = createMemoryClient();
    await client.writeFile(path, new TextEncoder().encode(rows));
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(createStubDeps(client));
    const hostCommand = vi.fn();
    const unpublish = store.publishProjectHostConnector(
      projectId,
      async () =>
        ({
          hostCommand,
          catchUp: writerOwnedCatchUp,
          read: vi.fn(),
          subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
            queueMicrotask(() =>
              parameters[3]?.({
                status: 'batch',
                sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
                chatId,
                cursor: 0,
                nextCursor: 0,
                endCursor: 0,
                events: [],
              }),
            );
            return vi.fn();
          },
          close: vi.fn(async () => undefined),
        }) as unknown as AgentHostClient,
    );
    const unobserve = store.observe(chatId, projectId);
    const session = store.acquire(chatId, projectId);

    await store.refreshRemoteSegments(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.messages.some((message) => message.role === 'assistant')).toBe(true);
    });

    await client.writeFile(
      path,
      new TextEncoder().encode(
        rows.replace('Browser host completed the workspace change.', 'Browser host verified the workspace change.'),
      ),
    );
    await store.refreshRemoteSegments(chatId, projectId);
    await vi.waitFor(() => {
      expect(JSON.stringify(session.messages)).toContain('Browser host verified the workspace change.');
    });
    expect(hostCommand).not.toHaveBeenCalled();
    store.release(chatId);
    unobserve();
    unpublish();
  });

  /* T2/T4: this device's log advances on its own authority, so its turn shows while other devices' scan is out; the
   * SDK materialization waited for that scan. */
  it('shows a turn logged during a foreign segment rescan at once, and still once the rescan finds nothing new', async () => {
    const projectId = routeKeyFixture('project_foreign_rescan');
    const chatId = testChatId('chat_foreign_rescan');
    const directory = `/projects/${projectId}/.tau/chats/${chatId}/events`;
    const rows: unknown[] = readFileSync(
      new URL(
        '../../../../packages/agent-host/specs/ChatLog/recorded/in-project-ping-pong-turn.jsonl',
        pathToFileURL(import.meta.filename),
      ),
      'utf8',
    )
      .trim()
      .split('\n')
      .map((line: string) => JSON.parse(line) as unknown);
    const client = createMemoryClient();
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(createStubDeps(client));
    const unobserve = store.observe(chatId, projectId);
    const session = store.acquire(chatId, projectId);
    try {
      await store.refreshRemoteSegments(chatId, projectId);
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
        expect(store.getProjection(chatId)?.remote).toBeDefined();
      });
      // The first scan found no foreign segments; a second one is still out when the local turn is logged.
      const scan = Promise.withResolvers<string[]>();
      const originalReadDirectory = client.readdir.bind(client);
      vi.spyOn(client, 'readdir').mockImplementation(async (path) =>
        path === directory ? scan.promise : originalReadDirectory(path),
      );
      const rescan = store.refreshRemoteSegments(chatId, projectId);
      publishLogRows(store, chatId, rows);
      await settle();
      expect(session.messages.some((message) => message.role === 'assistant')).toBe(true);

      // The rescan ends with the same (empty) foreign history, so the projection itself does not change.
      scan.resolve([]);
      await rescan;
      await vi.waitFor(() => {
        expect(session.messages.some((message) => message.role === 'assistant')).toBe(true);
      });
    } finally {
      store.release(chatId);
      unobserve();
    }
  });

  it('hydrates a new project seed using the acquired project id before global project discovery', async () => {
    const chatId = testChatId('chat_cold_project_seed');
    const projectId = routeKeyFixture('project_cold_seed');
    const seed: MyUIMessage = {
      id: testMessageId('msg_cold_seed'),
      role: 'user',
      parts: [{ type: 'text', text: 'Make a cube' }],
      metadata: { status: 'pending' },
    };
    const deps = createStubDeps();
    deps.getChat.mockImplementation(async (_chatId, knownProjectId) =>
      knownProjectId === projectId
        ? chatRow(chatId, projectId, {
            messages: [seed],
            startupRequest: {
              id: testStartupRequestId('req_cold_seed'),
              kind: 'regenerate-tail',
              messageId: testMessageId(seed.id),
              message: seed,
              source: 'homepage-initial-message',
              createdAt: 1,
            },
          })
        : undefined,
    );
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(deps);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.messages).toContainEqual(seed);
    });
    expect(deps.getChat).toHaveBeenCalledWith(chatId, projectId);
    store.release(chatId);
  });

  it('does not resend an observed seed before its reset projection refetches the foreign accepted user', async () => {
    const chatId = testChatId('chat_remote_seed');
    const projectId = routeKeyFixture('project_remote_seed');
    const path = `/projects/${projectId}/.tau/chats/${chatId}/events/other-device.jsonl`;
    const seed: MyUIMessage = {
      id: testMessageId('msg_remote_seed'),
      role: 'user',
      parts: [{ type: 'text', text: 'Make a cube' }],
      metadata: { status: 'pending' },
    };
    const client = createMemoryClient();
    await client.writeFile(
      path,
      new TextEncoder().encode(
        [
          lifecycleRow(0, 'admitted', testRunId('req_remote_seed')),
          logRow(1, {
            runId: testRunId('req_remote_seed'),
            type: 'message.appended',
            message: { id: testMessageId(seed.id), role: 'user', content: 'Make a cube' },
          }),
          lifecycleRow(2, 'completed', testRunId('req_remote_seed')),
        ]
          .map((row) => JSON.stringify(row))
          .join('\n'),
      ),
    );
    const deps = createStubDeps(client);
    deps.getChat.mockResolvedValue(
      chatRow(chatId, projectId, {
        messages: [seed],
        startupRequest: {
          id: testStartupRequestId('req_remote_seed'),
          kind: 'regenerate-tail',
          messageId: testMessageId(seed.id),
          message: seed,
          source: 'homepage-initial-message',
          createdAt: 1,
        },
      }),
    );
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(deps);
    const unobserve = store.observe(chatId, projectId);
    await store.refreshRemoteSegments(chatId, projectId);
    expect(
      Object.values(store.getProjection(chatId)?.remote?.views ?? {}).some((view) => view.user?.id === seed.id),
    ).toBe(true);

    const remoteReads = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let remoteReadCount = 0;
    const originalRead = client.readFile.bind(client);
    vi.spyOn(client, 'readFile').mockImplementation(async (file) => {
      if (file === path) {
        await remoteReads[remoteReadCount++]?.promise;
      }
      return originalRead(file);
    });
    const hostCommand = vi.fn<AgentHostClient['hostCommand']>();
    const unpublish = store.publishProjectHostConnector(projectId, async () =>
      mock<AgentHostClient>({ catchUp: writerOwnedCatchUp, hostCommand, close: vi.fn(async () => undefined) }),
    );
    publishAdmission({ routeKey: projectId, chatId }, (gesture) => {
      if (gesture.kind !== 'regenerate' || gesture.requestId === undefined) {
        throw new Error('Expected seeded regenerate.');
      }
      return {
        kind: 'regenerate',
        command: {
          type: 'start',
          commandId: startCommandIdOf(gesture.requestId),
          payload: {
            chatId,
            runId: gesture.requestId,
            message: { id: testMessageId(seed.id), role: 'user', content: 'Make a cube' },
            trigger: 'submit',
          },
        },
      };
    });
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.messages).toContainEqual(seed);
      expect(remoteReadCount).toBe(1);
    });
    const newerRefresh = store.refreshRemoteSegments(chatId, projectId);
    await vi.waitFor(() => {
      expect(remoteReadCount).toBe(2);
    });
    publishLogRows(store, chatId, []);
    await settle();
    expect(hostCommand).not.toHaveBeenCalled();
    remoteReads[0]?.resolve();
    await settle();
    expect(hostCommand).not.toHaveBeenCalled();
    expect(deps.consumeChatStartupRequest).not.toHaveBeenCalled();
    remoteReads[1]?.resolve();
    await newerRefresh;
    await vi.waitFor(() => {
      expect(deps.consumeChatStartupRequest).toHaveBeenCalledWith(chatId, testStartupRequestId('req_remote_seed'));
    });
    expect(hostCommand).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(session.messages.filter((message) => message.id === seed.id)).toHaveLength(1);
    });
    store.release(chatId);
    unobserve();
    unpublish();
  });

  it.each(['missing', 'zero-byte'] as const)(
    'keeps a seed through reload and starts it when the %s host log long-polls',
    async (localLogFile) => {
      const deps = createStubDeps();
      const seed: MyUIMessage = {
        id: testMessageId('msg_seed_waiting_ack'),
        role: 'user',
        parts: [{ type: 'text', text: 'Make a cube' }],
        metadata: { status: 'pending' },
      };
      deps.getChat.mockResolvedValue(
        chatRow('chat_seed_waiting_ack', projectSeedWaitingAck, {
          messages: [seed],
          startupRequest: {
            id: testStartupRequestId('req_seed_waiting_ack'),
            kind: 'regenerate-tail',
            messageId: testMessageId(seed.id),
            message: seed,
            source: 'homepage-initial-message',
            createdAt: 1,
          },
        }),
      );
      const first = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      first.setDependencies(deps);
      first.acquire(testChatId('chat_seed_waiting_ack'), projectSeedWaitingAck);
      await vi.waitFor(() => {
        expect(first.get(testChatId('chat_seed_waiting_ack'))?.messages).toContainEqual(seed);
      });
      expect(deps.consumeChatStartupRequest).not.toHaveBeenCalled();

      if (localLogFile === 'zero-byte') {
        await deps.client.writeFile(
          `/projects/${projectSeedWaitingAck}/.tau/chats/chat_seed_waiting_ack/events.jsonl`,
          new Uint8Array(),
        );
      }
      const reloaded = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      reloaded.setDependencies(deps);
      // A sidebar read before this session exists is not a fresh seed-admission read.
      publishLogRows(reloaded, testChatId('chat_seed_waiting_ack'), []);
      expect(reloaded.observedChatIdsOf(projectSeedWaitingAck)).toEqual([]);
      reloaded.acquire(testChatId('chat_seed_waiting_ack'), projectSeedWaitingAck);
      await vi.waitFor(() => {
        expect(reloaded.get(testChatId('chat_seed_waiting_ack'))?.messages).toContainEqual(seed);
      });
      expect(deps.consumeChatStartupRequest).not.toHaveBeenCalled();
      expect(
        reloaded.get(testChatId('chat_seed_waiting_ack'))?.stateActorRef.getSnapshot().matches({ run: 'admitting' }),
      ).toBe(false);

      const hostCommand = vi.fn(
        async (command: HostCommand): Promise<CommandAnswer> => ({
          commandId: command.commandId,
          generation: 0,
          status: 'applied',
          effect: 'durable',
          cursor: 1,
        }),
      );
      // The browser launcher parks an empty read; no batch is emitted until a writer wakes it.
      const subscribe = vi.fn<AgentHostClient['subscribe']>(() => vi.fn());
      const unpublishConnector = reloaded.publishProjectHostConnector(projectSeedWaitingAck, async () =>
        mock<AgentHostClient>({
          catchUp: writerOwnedCatchUp,
          hostCommand,
          subscribe,
          close: vi.fn(async () => undefined),
        }),
      );
      expect(hostCommand).not.toHaveBeenCalled();
      const unpublishAdmission = publishChatTurnAdmission(
        { routeKey: projectSeedWaitingAck, chatId: testChatId('chat_seed_waiting_ack') },
        async (gesture) => {
          if (gesture.kind !== 'regenerate' || gesture.requestId === undefined) {
            throw new Error('Expected the durable seeded regenerate gesture.');
          }
          const runId = gesture.requestId;
          return {
            runId,
            attempt: 0,
            leaseTurnId: undefined,
            request: {
              kind: 'regenerate',
              command: {
                type: 'start',
                commandId: startCommandIdOf(runId),
                payload: {
                  chatId: testChatId('chat_seed_waiting_ack'),
                  runId,
                  message: { id: testMessageId(seed.id), role: 'user', content: 'Make a cube' },
                  trigger: 'submit',
                },
              },
            },
          };
        },
      );
      await vi.waitFor(() => {
        /* A zero-byte own log with no record is not a chat the file vouches for (HA-I3a): the host read stays. */
        expect(subscribe).toHaveBeenCalledOnce();
      });
      expect(reloaded.observedChatIdsOf(projectSeedWaitingAck)).toEqual(['chat_seed_waiting_ack']);
      reloaded.startPendingSeed(testChatId('chat_seed_waiting_ack'));
      await vi.waitFor(() => {
        expect(hostCommand).toHaveBeenCalledOnce();
        expect(deps.consumeChatStartupRequest).toHaveBeenCalledWith(
          'chat_seed_waiting_ack',
          testStartupRequestId('req_seed_waiting_ack'),
        );
      });
      reloaded.startPendingSeed(testChatId('chat_seed_waiting_ack'));
      expect(hostCommand).toHaveBeenCalledOnce();
      unpublishAdmission();
      unpublishConnector();
      first.release(testChatId('chat_seed_waiting_ack'));
      reloaded.release(testChatId('chat_seed_waiting_ack'));
    },
  );

  it.each(['unreadable', 'owner-fenced', 'identity-mismatch', 'local-io-error'] as const)(
    'does not dispatch a seeded Start after %s before an authoritative host read',
    async (failure) => {
      const chatId = testChatId(`chat_seed_${failure}`);
      const projectId = routeKeyFixture(`project_seed_${failure}`);
      const seed: MyUIMessage = {
        id: testMessageId(`msg_seed_${failure}`),
        role: 'user',
        parts: [{ type: 'text', text: 'Make a cube' }],
        metadata: { status: 'pending' },
      };
      const deps = createStubDeps();
      holdRecord(
        deps,
        chatRow(chatId, projectId, {
          messages: [seed],
          startupRequest: {
            id: testStartupRequestId(`req_seed_${failure}`),
            kind: 'regenerate-tail',
            messageId: testMessageId(seed.id),
            message: seed,
            source: 'homepage-initial-message',
            createdAt: 1,
          },
        }),
      );
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      store.setDependencies(deps);
      const originalRead = deps.client.readFile.bind(deps.client);
      deps.client.readFile = async (path) => {
        if (!path.endsWith('/events.jsonl')) {
          return originalRead(path);
        }
        return new Promise<Uint8Array<ArrayBuffer>>((_resolve, reject) => {
          queueMicrotask(() => {
            if (failure !== 'local-io-error') {
              store.receiveHostReadAnswer(chatId, { status: 'refused', reason: failure });
            }
            reject(failure === 'local-io-error' ? Object.assign(new Error('EIO'), { code: 'EIO' }) : notFound(path));
          });
        });
      };
      const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (command) => ({
        commandId: command.commandId,
        generation: 0,
        status: 'applied',
        effect: 'durable',
        cursor: 1,
      }));
      const unpublishConnector = store.publishProjectHostConnector(projectId, async () =>
        mock<AgentHostClient>({
          catchUp: writerOwnedCatchUp,
          hostCommand,
          subscribe: vi.fn(() => vi.fn()),
          close: vi.fn(async () => undefined),
        }),
      );
      publishAdmission({ routeKey: projectId, chatId }, (gesture) => {
        if (gesture.kind !== 'regenerate' || gesture.requestId === undefined) {
          throw new Error('Expected the durable seeded regenerate gesture.');
        }
        return {
          kind: 'regenerate',
          command: {
            type: 'start',
            commandId: startCommandIdOf(gesture.requestId),
            payload: {
              chatId,
              runId: gesture.requestId,
              message: { id: testMessageId(seed.id), role: 'user', content: 'Make a cube' },
              trigger: 'submit',
            },
          },
        };
      });
      const session = store.acquire(chatId, projectId);
      await vi.waitFor(() => {
        expect(session.messages).toContainEqual(seed);
      });
      await settle();
      expect(hostCommand).not.toHaveBeenCalled();
      expect(deps.consumeChatStartupRequest).not.toHaveBeenCalled();
      if (failure === 'local-io-error') {
        expect(session.persistenceActorRef.getSnapshot().context.persistedError).toBeDefined();
      }
      if (failure === 'identity-mismatch') {
        publishLogRows(store, chatId, []);
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledOnce();
        });
      }
      store.release(chatId);
      unpublishConnector();
    },
  );

  /*
   * PL7 staging defects FP10, merge-queue jobs 136629890632 and 138839875362: a seed starts only after a fresh host
   * read, so when the chat's read meets an agent host this page can no longer load (past the worker bound) before the
   * seed's own command could, nothing ever sent the command, and the chat showed nothing at all.
   */
  it.each(['once the chat loaded', 'while the chat loads'] as const)(
    'should show the agent host load failure its host read met %s while a seed waits for that read',
    async (when) => {
      const chatId = testChatId('chat_seed_host_load');
      const projectId = routeKeyFixture('project_seed_host_load');
      const seed: MyUIMessage = {
        id: testMessageId('msg_seed_host_load'),
        role: 'user',
        parts: [{ type: 'text', text: 'Make a cube' }],
        metadata: { status: 'pending' },
      };
      const deps = createStubDeps();
      const loaded = Promise.withResolvers<void>();
      if (when === 'once the chat loaded') {
        loaded.resolve();
      }
      const row = chatRow(chatId, projectId, {
        messages: [seed],
        startupRequest: {
          id: testStartupRequestId('req_seed_host_load'),
          kind: 'regenerate-tail',
          messageId: testMessageId(seed.id),
          message: seed,
          source: 'homepage-initial-message',
          createdAt: 1,
        },
      });
      holdRecord(deps, row, async () => loaded.promise);
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      store.setDependencies(deps);
      const loadFailure = Object.assign(
        new Error('The agent-host worker failed to load: Failed to fetch dynamically imported module'),
        { code: 'WORKER_LOAD_FAILED' },
      );
      const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async () => {
        throw loadFailure;
      });
      const unpublishConnector = store.publishProjectHostConnector(projectId, async () =>
        mock<AgentHostClient>({
          // oxlint-disable-next-line require-yield -- the read fails before its first frame, as the worker never loads.
          async *catchUp() {
            throw loadFailure;
          },
          hostCommand,
          subscribe: vi.fn(() => vi.fn()),
          subscribeLive: vi.fn<AgentHostClient['subscribeLive']>((_chatId, _listener, onEnded) => {
            queueMicrotask(() => {
              onEnded?.(loadFailure);
            });
            return vi.fn();
          }),
          close: vi.fn(async () => undefined),
        }),
      );
      publishAdmission({ routeKey: projectId, chatId }, (gesture) => {
        if (gesture.kind !== 'regenerate' || gesture.requestId === undefined) {
          throw new Error('Expected the durable seeded regenerate gesture.');
        }
        return {
          kind: 'regenerate',
          command: {
            type: 'start',
            commandId: startCommandIdOf(gesture.requestId),
            payload: {
              chatId,
              runId: gesture.requestId,
              message: { id: testMessageId(seed.id), role: 'user', content: 'Make a cube' },
              trigger: 'submit',
            },
          },
        };
      });
      const session = store.acquire(chatId, projectId);
      if (when === 'while the chat loads') {
        // The read meets the failure while the chat loads, when the chat cannot hold an error yet.
        store.observe(chatId, projectId);
        await vi.waitFor(() => {
          expect(store.getAttachmentStatus(chatId)).toBe('lost');
        });
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(true);
        loaded.resolve();
      }

      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.persistedError).toMatchObject({
          code: 'WORKER_LOAD_FAILED',
        });
      });
      // The seed still waits for an authoritative read: the card's Reload starts it in a new page.
      expect(hostCommand).not.toHaveBeenCalled();
      expect(deps.consumeChatStartupRequest).not.toHaveBeenCalled();
      store.release(chatId);
      unpublishConnector();
    },
  );

  it('should not consume a seed from a previous session’s cached user before a fresh empty host read', async () => {
    const chatId = testChatId('chat_stale_seed_read');
    const projectId = routeKeyFixture('project_stale_seed_read');
    const seed: MyUIMessage = {
      id: testMessageId('msg_stale_seed_read'),
      role: 'user',
      parts: [{ type: 'text', text: 'New design' }],
      metadata: { status: 'pending' },
    };
    let stored = chatRow(chatId, projectId);
    const deps = createStubDeps();
    deps.getChat.mockImplementation(async () => stored);
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(deps);
    store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(deps.getChat).toHaveBeenCalledOnce();
    });
    publishLogRows(store, chatId, [
      lifecycleRow(0, 'admitted', testRunId('req_old_log')),
      logRow(1, {
        runId: testRunId('req_old_log'),
        type: 'message.appended',
        message: { id: testMessageId('msg_old_log'), role: 'user', content: 'Old design' },
      }),
      lifecycleRow(2, 'completed', testRunId('req_old_log')),
    ]);
    store.release(chatId);
    await vi.waitFor(() => {
      expect(store.get(chatId)).toBeUndefined();
    });

    stored = chatRow(chatId, projectId, {
      messages: [seed],
      startupRequest: {
        id: testStartupRequestId('req_stale_seed_read'),
        kind: 'regenerate-tail',
        messageId: testMessageId(seed.id),
        message: seed,
        source: 'fix-with-ai-new-chat',
        createdAt: 1,
      },
    });
    const releaseSidebar = store.observe(chatId, projectId);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.messages).toContainEqual(seed);
    });
    expect(deps.consumeChatStartupRequest).not.toHaveBeenCalled();
    store.receiveHostReadAnswer(chatId, { status: 'refused', reason: 'identity-mismatch' });
    publishLogRows(store, chatId, []);
    await settle();
    expect(session.messages).toContainEqual(seed);
    expect(deps.consumeChatStartupRequest).not.toHaveBeenCalled();
    store.release(chatId);
    await vi.waitFor(() => {
      expect(store.get(chatId)).toBeUndefined();
    });
    expect(store.observedChatIdsOf(projectId)).toEqual([chatId]);
    releaseSidebar();
    expect(store.observedChatIdsOf(projectId)).toEqual([]);
  });

  it('should keep the seeded user message while an empty caught-up host log precedes Start', async () => {
    const chatId = testChatId('chat_seed_before_start');
    const projectId = routeKeyFixture('project_seed_before_start');
    const seed: MyUIMessage = {
      id: testMessageId('msg_seed_before_start'),
      role: 'user',
      parts: [{ type: 'text', text: 'Make a cube' }],
      metadata: { status: 'pending' },
    };
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(
      chatRow(chatId, projectId, {
        messages: [seed],
        startupRequest: {
          id: testStartupRequestId('req_seed_before_start'),
          kind: 'regenerate-tail',
          messageId: testMessageId(seed.id),
          message: seed,
          source: 'homepage-initial-message',
          createdAt: 1,
        },
      }),
    );
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(deps);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.messages).toContainEqual(seed);
    });

    publishLogRows(store, chatId, []);
    await settle();

    expect(session.messages).toContainEqual(seed);
    expect(deps.consumeChatStartupRequest).not.toHaveBeenCalled();

    publishLogRows(store, chatId, [
      lifecycleRow(0, 'admitted', testRunId('req_seed_before_start')),
      logRow(1, {
        runId: testRunId('req_seed_before_start'),
        type: 'message.appended',
        message: { id: testMessageId(seed.id), role: 'user', content: 'Make a cube' },
      }),
      lifecycleRow(2, 'completed', testRunId('req_seed_before_start')),
    ]);
    await settle();
    expect(session.messages.filter((message) => message.id === seed.id)).toHaveLength(1);
    store.release(chatId);
    expect(store.observedChatIdsOf(projectId)).toEqual([]);
  });

  it('does not overwrite a displayed transcript from a chat-record refresh with no transcript bytes', async () => {
    const chatId = testChatId('chat_projected_refresh');
    const projectId = routeKeyFixture('project_projected_refresh');
    const client = createMemoryClient();
    const rows = readFileSync(
      new URL(
        '../../../../packages/agent-host/specs/ChatLog/recorded/in-project-ping-pong-turn.jsonl',
        pathToFileURL(import.meta.filename),
      ),
      'utf8',
    );
    const segmentPath = `/projects/${projectId}/.tau/chats/${chatId}/events/other-device.jsonl`;
    await client.writeFile(segmentPath, new TextEncoder().encode(rows));
    const deps = createStubDeps(client);
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId));
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(deps);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(deps.getChat).toHaveBeenCalledOnce();
    });
    await settle();
    await store.refreshRemoteSegments(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.messages.some((message) => message.role === 'assistant')).toBe(true);
    });
    await store.refreshFromStorage(chatId);
    expect(session.messages.some((message) => message.role === 'assistant')).toBe(true);
    await client.writeFile(
      segmentPath,
      new TextEncoder().encode(
        rows.replace('Browser host completed the workspace change.', 'Browser host verified the workspace change.'),
      ),
    );
    await store.refreshFromStorage(chatId);
    await vi.waitFor(() => {
      expect(JSON.stringify(session.messages)).toContain('Browser host verified the workspace change.');
    });
    store.release(chatId);
  });

  it('reads a refresh that arrived mid-run once the run settles', async () => {
    const chatId = testChatId('chat_projected_mid_run');
    const projectId = routeKeyFixture('project_projected_mid_run');
    const client = createMemoryClient();
    const rows = readFileSync(
      new URL(
        '../../../../packages/agent-host/specs/ChatLog/recorded/in-project-ping-pong-turn.jsonl',
        pathToFileURL(import.meta.filename),
      ),
      'utf8',
    );
    const segmentPath = `/projects/${projectId}/.tau/chats/${chatId}/events/other-device.jsonl`;
    await client.writeFile(segmentPath, new TextEncoder().encode(rows));
    const deps = createStubDeps(client);
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId));
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(deps);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(deps.getChat).toHaveBeenCalledOnce();
    });
    await settle();
    await store.refreshRemoteSegments(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.messages.some((message) => message.role === 'assistant')).toBe(true);
    });
    publishLogRows(store, chatId, runningRows('run_local_mid_run'));
    expect(store.getChatStatus(chatId)).toBe('streaming');
    await client.writeFile(
      segmentPath,
      new TextEncoder().encode(
        rows.replace('Browser host completed the workspace change.', 'Browser host verified the workspace change.'),
      ),
    );

    await store.refreshFromStorage(chatId);
    expect(JSON.stringify(session.messages)).not.toContain('Browser host verified the workspace change.');

    publishLogRows(store, chatId, [lifecycleRow(2, 'completed', 'run_local_mid_run')], 2);
    await vi.waitFor(() => {
      expect(JSON.stringify(session.messages)).toContain('Browser host verified the workspace change.');
    });
    store.release(chatId);
  });

  it('should not replay a refused seed while a durable manual Start waits for intent clearing and log catch-up', async () => {
    const chatId = testChatId('chat_seed_superseded');
    const projectId = routeKeyFixture('project_seed_superseded');
    const seed: MyUIMessage = {
      id: testMessageId('msg_seed_superseded'),
      role: 'user',
      parts: [{ type: 'text', text: 'First request' }],
      metadata: { status: 'pending' },
    };
    const manual: MyUIMessage = {
      id: testMessageId('msg_manual_after_seed'),
      role: 'user',
      parts: [{ type: 'text', text: 'New request' }],
      metadata: { status: 'pending' },
    };
    let stored = chatRow(chatId, projectId, {
      messages: [seed],
      startupRequest: {
        id: testStartupRequestId('req_seed_superseded'),
        kind: 'regenerate-tail',
        messageId: testMessageId(seed.id),
        message: seed,
        source: 'homepage-initial-message',
        createdAt: 1,
      },
    });
    const deps = createStubDeps();
    deps.getChat.mockImplementation(async () => stored);
    const consumeGate = Promise.withResolvers<void>();
    deps.consumeChatStartupRequest.mockImplementation(async (_chatId, requestId) => {
      await consumeGate.promise;
      if (stored.startupRequest?.id === requestId) {
        stored = { ...stored, startupRequest: undefined };
      }
      return stored;
    });
    const manualAnswer = Promise.withResolvers<CommandAnswer>();
    const hostCommand = vi.fn(
      async (command: HostCommand): Promise<CommandAnswer> =>
        command.commandId === startCommandIdOf(testRunId('req_seed_superseded'))
          ? {
              commandId: command.commandId,
              generation: 1,
              status: 'refused',
              effect: 'not-applied',
              code: 'REVISIONS_UNAVAILABLE',
              message: 'Try again.',
            }
          : manualAnswer.promise,
    );
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(deps);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.messages).toContainEqual(seed);
    });
    publishLogRows(store, chatId, []);
    const unpublishAdmission = publishChatTurnAdmission({ routeKey: projectId, chatId }, async (gesture) => {
      const seeded = gesture.kind === 'regenerate';
      const requestId = seeded ? testRunId('req_seed_superseded') : testRunId('req_manual_after_seed');
      const command: HostCommand = {
        type: 'start',
        commandId: startCommandIdOf(requestId),
        payload: {
          chatId,
          runId: requestId,
          message: {
            id: testMessageId(seeded ? seed.id : manual.id),
            role: 'user',
            content: seeded ? 'First request' : 'New request',
          },
          trigger: 'submit',
        },
      };
      return {
        runId: requestId,
        attempt: 0,
        leaseTurnId: testTurnId(seeded ? seed.id : manual.id),
        request: seeded
          ? { kind: 'regenerate', command }
          : { kind: 'send', message: manual, command, queueId: gesture.kind === 'send' ? gesture.queueId : undefined },
      };
    });
    const unpublishConnector = store.publishProjectHostConnector(projectId, async () =>
      mock<AgentHostClient>({
        catchUp: writerOwnedCatchUp,
        hostCommand,
        subscribe: (...args) => {
          queueMicrotask(() =>
            args[3]?.({
              status: 'batch',
              sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
              chatId,
              cursor: 0,
              nextCursor: 0,
              endCursor: 0,
              events: [],
            }),
          );
          return vi.fn();
        },
        close: vi.fn(async () => undefined),
      }),
    );
    await vi.waitFor(() => {
      expect(hostCommand).toHaveBeenCalledTimes(1);
      expect(session.stateActorRef.getSnapshot().matches({ run: 'refused' })).toBe(true);
    });
    expect(stored.startupRequest?.id).toBe(testStartupRequestId('req_seed_superseded'));
    expect(deps.consumeChatStartupRequest).not.toHaveBeenCalled();

    await store.requestTurn(chatId, { kind: 'send', message: manual, requestId: testRunId('req_manual_after_seed') });
    await vi.waitFor(() => {
      expect(hostCommand).toHaveBeenCalledTimes(2);
    });
    expect(stored.startupRequest?.id).toBe(testStartupRequestId('req_seed_superseded'));
    expect(deps.consumeChatStartupRequest).not.toHaveBeenCalled();
    manualAnswer.resolve({
      commandId: startCommandIdOf(testRunId('req_manual_after_seed')),
      generation: 1,
      status: 'applied',
      effect: 'durable',
      cursor: 0,
    });
    await vi.waitFor(() => {
      expect(deps.consumeChatStartupRequest).toHaveBeenCalledWith(chatId, testStartupRequestId('req_seed_superseded'));
    });
    expect(stored.startupRequest?.id).toBe(testStartupRequestId('req_seed_superseded'));
    const manualRows = [
      lifecycleRow(0, 'admitted', testRunId('req_manual_after_seed')),
      logRow(1, {
        runId: testRunId('req_manual_after_seed'),
        type: 'message.appended',
        message: { id: testMessageId(manual.id), role: 'user', content: 'New request' },
      }),
      lifecycleRow(2, 'completed', testRunId('req_manual_after_seed')),
    ];
    publishLogRows(store, chatId, manualRows);
    /* The transcript shows at its next announcement, at most one throttle window later (D-UI-10). */
    await vi.waitFor(() => {
      expect(session.messages.some((message) => message.id === seed.id)).toBe(false);
    });
    expect(session.messages.filter((message) => message.id === manual.id)).toHaveLength(1);

    // The durable manual Start has written the local log even though this reloaded reader has not caught up to it.
    await deps.client.writeFile(
      `/projects/${projectId}/.tau/chats/${chatId}/events.jsonl`,
      new TextEncoder().encode(manualRows.map((row) => JSON.stringify(row)).join('\n')),
    );
    const reloaded = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    reloaded.setDependencies(deps);
    const reloadedSession = reloaded.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(reloadedSession.messages).toContainEqual(seed);
    });
    const unpublishReloadConnector = reloaded.publishProjectHostConnector(projectId, async () =>
      mock<AgentHostClient>({
        catchUp: writerOwnedCatchUp,
        hostCommand,
        subscribe: () => vi.fn(),
        close: vi.fn(async () => undefined),
      }),
    );
    /* HA1: the reloaded page reads its own log from the file whole, never a page at a time, so the durable manual
     * turn supersedes the seed as soon as it is read, and the seed is never replayed. The bound covers the source's
     * first, on-demand module load. */
    await vi.waitFor(
      () => {
        expect(deps.consumeChatStartupRequest).toHaveBeenCalledTimes(2);
      },
      { timeout: 5000 },
    );
    expect(deps.consumeChatStartupRequest).toHaveBeenLastCalledWith(
      chatId,
      testStartupRequestId('req_seed_superseded'),
    );
    /* The transcript shows at its next announcement, at most one throttle window later (D-UI-10). */
    await vi.waitFor(() => {
      expect(reloadedSession.messages.some((message) => message.id === seed.id)).toBe(false);
    });
    expect(reloadedSession.messages.filter((message) => message.id === manual.id)).toHaveLength(1);
    expect(hostCommand).toHaveBeenCalledTimes(2);
    consumeGate.resolve();
    await vi.waitFor(() => {
      expect(stored.startupRequest).toBeUndefined();
    });
    unpublishReloadConnector();
    reloaded.release(chatId);
    store.release(chatId);
    unpublishConnector();
    unpublishAdmission();
  });

  it('should show one admitted Start as submitted from dispatch until its run folds, arming no SDK stream (T3)', async () => {
    const store = createStore();
    const chatId = testChatId('chat_live_command');
    const projectId = routeKeyFixture('project_live_command');
    const command: HostCommand = {
      type: 'start',
      commandId: startCommandIdOf(testRunId('req_live_command')),
      payload: {
        chatId,
        runId: testRunId('req_live_command'),
        message: { id: testMessageId('msg_live_command'), role: 'user', content: 'Make a cube' },
        trigger: 'submit',
      },
    };
    const reply = Promise.withResolvers<CommandAnswer>();
    const hostCommand = vi.fn(async () => reply.promise);
    const close = vi.fn(async () => undefined);
    const unpublish = store.publishProjectHostConnector(projectId, async () =>
      mock<AgentHostClient>({
        catchUp: writerOwnedCatchUp,
        hostCommand,
        close,
        subscribe: () => () => undefined,
        subscribeLive: () => () => undefined,
      }),
    );
    startTurnOwner(store, projectId);
    store.acquire(chatId, projectId);
    publishLogRows(store, chatId, []);
    publishAdmission({ routeKey: projectId, chatId }, () => ({
      kind: 'send',
      message: { id: testMessageId('msg_live_command'), role: 'user', parts: [{ type: 'text', text: 'Make a cube' }] },
      command,
    }));
    const requested = store.requestTurn(chatId, {
      kind: 'send',
      message: { id: testMessageId('msg_live_command'), role: 'user', parts: [{ type: 'text', text: 'Make a cube' }] },
    });
    await vi.waitFor(() => {
      expect(hostCommand).toHaveBeenCalledExactlyOnceWith(command);
    });
    expect(store.getChatStatus(chatId)).toBe('submitted');
    reply.resolve({ commandId: command.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 1 });
    await requested;
    await settle();
    /* Accepted, and its run not folded yet: still submitted, and the accepted message is shown. */
    expect(store.getChatStatus(chatId)).toBe('submitted');
    expect(store.get(chatId)?.messages.map((message) => message.id)).toEqual(['msg_live_command']);
    publishLogRows(store, chatId, runningRows(testRunId('req_live_command')));
    expect(store.getChatStatus(chatId)).toBe('streaming');
    publishLogRows(store, chatId, [lifecycleRow(2, 'completed', testRunId('req_live_command'))], 2);
    expect(store.getChatStatus(chatId)).toBe('ready');
    expect(close).toHaveBeenCalledTimes(1);
    unpublish();
  });

  it('should stop showing an accepted Start as submitted once its log read is refused for good (T3 review)', async () => {
    const store = createStore();
    const chatId = testChatId('chat_refused_command');
    const projectId = routeKeyFixture('project_refused_command');
    const command: HostCommand = {
      type: 'start',
      commandId: startCommandIdOf(testRunId('req_live_command')),
      payload: {
        chatId,
        runId: testRunId('req_live_command'),
        message: { id: testMessageId('msg_live_command'), role: 'user', content: 'Make a cube' },
        trigger: 'submit',
      },
    };
    const reply = Promise.withResolvers<CommandAnswer>();
    const hostCommand = vi.fn(async () => reply.promise);
    const close = vi.fn(async () => undefined);
    const unpublish = store.publishProjectHostConnector(projectId, async () =>
      mock<AgentHostClient>({
        catchUp: writerOwnedCatchUp,
        hostCommand,
        close,
        subscribe: () => () => undefined,
        subscribeLive: () => () => undefined,
      }),
    );
    startTurnOwner(store, projectId);
    store.acquire(chatId, projectId);
    publishLogRows(store, chatId, []);
    publishAdmission({ routeKey: projectId, chatId }, () => ({
      kind: 'send',
      message: { id: testMessageId('msg_live_command'), role: 'user', parts: [{ type: 'text', text: 'Make a cube' }] },
      command,
    }));
    const requested = store.requestTurn(chatId, {
      kind: 'send',
      message: { id: testMessageId('msg_live_command'), role: 'user', parts: [{ type: 'text', text: 'Make a cube' }] },
    });
    await vi.waitFor(() => {
      expect(hostCommand).toHaveBeenCalledExactlyOnceWith(command);
    });
    expect(store.getChatStatus(chatId)).toBe('submitted');
    reply.resolve({ commandId: command.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 1 });
    await requested;
    await settle();
    /* Accepted, and its run not folded yet: still submitted, and the accepted message is shown. */
    expect(store.getChatStatus(chatId)).toBe('submitted');
    expect(store.get(chatId)?.messages.map((message) => message.id)).toEqual(['msg_live_command']);
    /* Nothing will fold the run from an unreadable log: the composer is not left busy until a reload. */
    store.receiveHostReadAnswer(chatId, { status: 'refused', reason: 'unreadable' });
    expect(store.getChatStatus(chatId)).toBe('ready');
    /* The refusal let go of the Start for good: a later readable reattach that still lacks its run does not revive it. */
    store.receiveHostReadAnswer(chatId, {
      status: 'batch',
      sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
      cursor: 0,
      nextCursor: 0,
      endCursor: 0,
      events: [],
    });
    await settle();
    expect(store.getChatStatus(chatId)).toBe('ready');
    /* Nothing holds the session once its view goes. */
    store.release(chatId);
    await settle();
    expect(store.get(chatId)).toBeUndefined();
    unpublish();
  });

  it('should neither send nor hold a Start requested after its log read was refused for good (T4 review)', async () => {
    const store = createStore();
    const chatId = testChatId('chat_refused_before_command');
    const projectId = routeKeyFixture('project_refused_before_command');
    const command: HostCommand = {
      type: 'start',
      commandId: startCommandIdOf(testRunId('req_live_command')),
      payload: {
        chatId,
        runId: testRunId('req_live_command'),
        message: { id: testMessageId('msg_live_command'), role: 'user', content: 'Make a cube' },
        trigger: 'submit',
      },
    };
    const reply = Promise.withResolvers<CommandAnswer>();
    const hostCommand = vi.fn(async () => reply.promise);
    const close = vi.fn(async () => undefined);
    const unpublish = store.publishProjectHostConnector(projectId, async () =>
      mock<AgentHostClient>({
        catchUp: writerOwnedCatchUp,
        hostCommand,
        close,
        subscribe: () => () => undefined,
        subscribeLive: () => () => undefined,
      }),
    );
    startTurnOwner(store, projectId);
    store.acquire(chatId, projectId);
    store.receiveHostReadAnswer(chatId, { status: 'refused', reason: 'unreadable' });
    publishAdmission({ routeKey: projectId, chatId }, () => ({
      kind: 'send',
      message: { id: testMessageId('msg_live_command'), role: 'user', parts: [{ type: 'text', text: 'Make a cube' }] },
      command,
    }));
    const requested = store.requestTurn(chatId, {
      kind: 'send',
      message: { id: testMessageId('msg_live_command'), role: 'user', parts: [{ type: 'text', text: 'Make a cube' }] },
    });
    await settle();
    /* No run will fold from a log this page cannot read: nothing is sent, busy or held. */
    expect(hostCommand).not.toHaveBeenCalled();
    expect(store.getChatStatus(chatId)).toBe('ready');
    reply.resolve({ commandId: command.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 1 });
    store.release(chatId);
    await requested;
    await settle();
    expect(store.get(chatId)).toBeUndefined();
    unpublish();
  });

  it.each([
    { outcome: 'acknowledgement', successor: 'pending' },
    { outcome: 'failure', successor: 'pending' },
    { outcome: 'acknowledgement', successor: 'watching' },
    { outcome: 'failure', successor: 'watching' },
  ] as const)(
    'should preserve the $successor successor when a replaced dispatch returns a late $outcome',
    async ({ outcome, successor }) => {
      const store = createStore();
      const chatId = testChatId(`chat_dispatch_${outcome}_${successor}`);
      const projectId = routeKeyFixture(`dispatch_${successor}_${outcome}`);
      const firstReply = Promise.withResolvers<CommandAnswer>();
      const secondReply = Promise.withResolvers<CommandAnswer>();
      const command = (id: RunId): Extract<HostCommand, { type: 'start' }> => ({
        type: 'start',
        commandId: startCommandIdOf(id),
        payload: {
          chatId,
          runId: id,
          trigger: 'submit',
          message: { id: testMessageId(`user_${id}`), role: 'user', content: id },
        },
      });
      const firstCommand = command(testRunId('dispatch-first'));
      const secondCommand = command(testRunId('dispatch-second'));
      const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (request) => {
        if (request.type === 'cancel') {
          return { commandId: request.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 3 };
        }
        return request.commandId === firstCommand.commandId ? firstReply.promise : secondReply.promise;
      });
      const close = vi.fn(async () => undefined);
      const unpublish = store.publishProjectHostConnector(projectId, async () =>
        mock<AgentHostClient>({ catchUp: writerOwnedCatchUp, hostCommand, close }),
      );
      startTurnOwner(store, projectId);
      const session = store.acquire(chatId, projectId);
      /* The session's first read: a gesture waits for it (turn reduction TD1). */
      publishLogRows(store, chatId, []);
      const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async (gesture) => {
        const admitted =
          gesture.kind === 'regenerate' && gesture.requestId === firstCommand.payload.runId
            ? firstCommand
            : secondCommand;
        return {
          runId: admitted.payload.runId,
          attempt: 0,
          leaseTurnId: undefined,
          request: { kind: 'regenerate', command: admitted },
        };
      });
      const unsubscribeWatches: Array<ReturnType<typeof vi.fn>> = [];
      const subscribe = store.subscribeProjection.bind(store);
      const subscriptions = vi.spyOn(store, 'subscribeProjection').mockImplementation((id, listener) => {
        const unsubscribe = vi.fn(subscribe(id, listener));
        unsubscribeWatches.push(unsubscribe);
        return unsubscribe;
      });
      const acknowledgeSecond = (): void => {
        secondReply.resolve({
          commandId: secondCommand.commandId,
          generation: 1,
          status: 'applied',
          effect: 'durable',
          cursor: 2,
        });
      };
      try {
        await store.requestTurn(chatId, { kind: 'regenerate', requestId: firstCommand.payload.runId });
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledExactlyOnceWith(firstCommand);
        });
        await store.requestTurn(chatId, { kind: 'regenerate', requestId: secondCommand.payload.runId });
        // The host's terminal lifecycle, read from the log, frees the held regenerate before its command reply arrives.
        publishLogRows(store, chatId, [
          lifecycleRow(0, 'admitted', firstCommand.payload.runId),
          lifecycleRow(1, 'cancelled', firstCommand.payload.runId),
        ]);
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(2);
          expect(hostCommand).toHaveBeenLastCalledWith(secondCommand);
        });
        if (successor === 'watching') {
          acknowledgeSecond();
          await vi.waitFor(() => {
            expect(close).toHaveBeenCalledOnce();
          });
          expect(store.getChatStatus(chatId)).toBe('submitted');
        }
        if (outcome === 'acknowledgement') {
          firstReply.resolve({
            commandId: firstCommand.commandId,
            generation: 1,
            status: 'applied',
            effect: 'durable',
            cursor: 1,
          });
        } else {
          firstReply.reject(new Error('First command failed after its successor started'));
        }
        await vi.waitFor(() => {
          expect(close).toHaveBeenCalledTimes(successor === 'pending' ? 1 : 2);
        });
        await settle();
        expect(selectChatTurn(session.stateActorRef.getSnapshot())?.runId).toBe(secondCommand.payload.runId);
        expect(session.persistenceActorRef.getSnapshot().context.persistedError).toBeUndefined();
        if (successor === 'pending') {
          // Stop must wait for B's own ACK. Clearing commandInFlight from A would cancel B prematurely.
          publishLogRows(store, chatId, runningUserRows(secondCommand.payload.runId, 2), 2);
          store.stopRun(chatId, 'stop-button');
          await settle();
          expect(hostCommand).toHaveBeenCalledTimes(2);
          acknowledgeSecond();
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledTimes(3);
          });
          expect(hostCommand).toHaveBeenLastCalledWith(
            expect.objectContaining({
              type: 'cancel',
              payload: { chatId, runId: secondCommand.payload.runId, withdraw: true },
            }),
          );
          expect(unsubscribeWatches).toEqual([]);
        } else {
          /* B's run is still awaited: A's late answer neither ends it nor arms a stream. */
          expect(store.getChatStatus(chatId)).toBe('submitted');
          expect(unsubscribeWatches).toEqual([]);
          expect(hostCommand).toHaveBeenCalledTimes(2);
        }
      } finally {
        firstReply.resolve({
          commandId: firstCommand.commandId,
          generation: 1,
          status: 'applied',
          effect: 'durable',
          cursor: 1,
        });
        acknowledgeSecond();
        subscriptions.mockRestore();
        unadmit();
        unpublish();
        store.release(chatId);
      }
    },
  );

  for (const runningBeforeAck of [false, true]) {
    it(`should hold a resumed attempt submitted until its running row folds, then show it streaming (${runningBeforeAck ? 'already folded' : 'arrives later'})`, async () => {
      const store = createStore();
      const chatId = testChatId(`chat_retry_watch_${runningBeforeAck}`);
      const projectId = routeKeyFixture(`project_retry_watch_${runningBeforeAck}`);
      const runId = testRunId(`req_retry_watch_${runningBeforeAck}`);
      const command: HostCommand = {
        type: 'resume',
        commandId: testCommandId(`req_resume_watch_${runningBeforeAck}`),
        payload: { chatId, runId },
      };
      const reply = Promise.withResolvers<CommandAnswer>();
      const hostCommand = vi.fn(async () => reply.promise);
      const close = vi.fn(async () => undefined);
      const unpublish = store.publishProjectHostConnector(projectId, async () =>
        mock<AgentHostClient>({ catchUp: writerOwnedCatchUp, hostCommand, close }),
      );
      startTurnOwner(store, projectId);
      const session = store.acquire(chatId, projectId);
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      publishLogRows(store, chatId, [...runningUserRows(runId), lifecycleRow(2, 'failed', runId)]);
      expect(store.getProjection(chatId)?.ledger.runs[runId]?.lifecycle).toBe('failed');
      const unpublishAdmission = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => ({
        runId,
        attempt: 1,
        leaseTurnId: undefined,
        request: { kind: 'continue', command },
      }));
      const requested = store.requestTurn(chatId, { kind: 'continue' });
      await vi.waitFor(() => {
        expect(hostCommand).toHaveBeenCalledExactlyOnceWith(command);
      });
      const reopened = logRow(3, { runId, type: 'run.lifecycle', state: 'running', attempt: 2 });
      if (runningBeforeAck) {
        publishLogRows(store, chatId, [reopened], 3);
      }
      reply.resolve({ commandId: command.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 4 });
      await requested;
      await vi.waitFor(() => {
        expect(close).toHaveBeenCalledOnce();
      });
      if (!runningBeforeAck) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        /* Accepted, its run not reopened yet: still submitted, so the Resume gate stays shut. */
        expect(store.getChatStatus(chatId)).toBe('submitted');
        publishLogRows(store, chatId, [reopened], 3);
      }
      expect(store.getChatStatus(chatId)).toBe('streaming');
      expect(hostCommand).toHaveBeenCalledOnce();
      unpublishAdmission();
      unpublish();
      store.release(chatId);
    });
  }

  /* HA5 (I1): a refused command keeps its code, so its card words it with its action, not "Host … refused". */
  it('should persist a Resume refused HOST_NOT_PAIRED with its code, so its card offers Pair', async () => {
    const chatId = testChatId('chat_resume_unpaired');
    const projectId = routeKeyFixture('project_resume_unpaired');
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    const deps = createStubDeps();
    holdRecord(deps, chatRow(chatId, projectId));
    store.setDependencies(deps);
    const runId = testRunId('req_resume_unpaired');
    const command: HostCommand = {
      type: 'resume',
      commandId: testCommandId('req_resume_unpaired_cmd'),
      payload: { chatId, runId },
    };
    const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (sent) => ({
      commandId: sent.commandId,
      generation: 1,
      status: 'refused',
      effect: 'not-applied',
      code: 'HOST_NOT_PAIRED',
      message: 'Host refused: not paired.',
    }));
    const unpublish = store.publishProjectHostConnector(projectId, async () =>
      mock<AgentHostClient>({ catchUp: writerOwnedCatchUp, hostCommand, close: vi.fn(async () => undefined) }),
    );
    startTurnOwner(store, projectId);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    publishLogRows(store, chatId, [...runningUserRows(runId), lifecycleRow(2, 'failed', runId)]);
    const unpublishAdmission = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => ({
      runId,
      attempt: 1,
      leaseTurnId: undefined,
      request: { kind: 'continue', command },
    }));
    try {
      await store.requestTurn(chatId, { kind: 'continue' });
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.persistedError).toMatchObject({
          code: 'HOST_NOT_PAIRED',
          requestId: command.commandId,
        });
      });
      const { persistedError } = session.persistenceActorRef.getSnapshot().context;
      expect(cardOf(persistedError?.code, errorCategory.generic)).toMatchObject({ category: 'pair' });
      expect(persistedError?.title).not.toMatch(/host/iu);
    } finally {
      unpublishAdmission();
      unpublish();
      store.release(chatId);
    }
  });

  it('should cancel a resume the person stopped while the host answered, not mistake its last attempt for its end', async () => {
    const store = createStore();
    const chatId = testChatId('chat_resume_stopped');
    const projectId = routeKeyFixture('project_resume_stopped');
    const runId = testRunId('req_resume_stopped');
    const command: HostCommand = {
      type: 'resume',
      commandId: testCommandId('req_resume_stopped_cmd'),
      payload: { chatId, runId },
    };
    const reply = Promise.withResolvers<CommandAnswer>();
    const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (sent) =>
      sent.type === 'resume'
        ? reply.promise
        : { commandId: sent.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 5 },
    );
    const unpublish = store.publishProjectHostConnector(projectId, async () =>
      mock<AgentHostClient>({ catchUp: writerOwnedCatchUp, hostCommand, close: vi.fn(async () => undefined) }),
    );
    startTurnOwner(store, projectId);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    publishLogRows(store, chatId, [...runningUserRows(runId), lifecycleRow(2, 'failed', runId)]);
    const unpublishAdmission = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => ({
      runId,
      attempt: 1,
      leaseTurnId: undefined,
      request: { kind: 'continue', command },
    }));
    try {
      const requested = store.requestTurn(chatId, { kind: 'continue' });
      await vi.waitFor(() => {
        expect(hostCommand).toHaveBeenCalledExactlyOnceWith(command);
      });
      store.stopRun(chatId, 'stop-button');
      expect(store.isStopping(chatId)).toBe(true);
      /* Accepted before this page's log shows the new attempt: the failed one is all it has. */
      reply.resolve({ commandId: command.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 4 });
      await requested;
      await vi.waitFor(() => {
        expect(hostCommand).toHaveBeenCalledTimes(2);
      });
      expect(hostCommand.mock.calls[1]![0]).toMatchObject({ type: 'cancel', payload: { chatId, runId } });
    } finally {
      unpublishAdmission();
      unpublish();
      store.release(chatId);
    }
  });

  it('should end a resumed attempt whose running and failed rows fold in one read', async () => {
    const store = createStore();
    const chatId = testChatId('chat_retry_folded_end');
    const projectId = routeKeyFixture('project_retry_folded_end');
    const runId = testRunId('req_retry_folded_end');
    const command: HostCommand = {
      type: 'resume',
      commandId: testCommandId('req_resume_folded_end'),
      payload: { chatId, runId },
    };
    const hostCommand = vi.fn(
      async (): Promise<CommandAnswer> => ({
        commandId: command.commandId,
        generation: 1,
        status: 'applied',
        effect: 'durable',
        cursor: 3,
      }),
    );
    const unpublish = store.publishProjectHostConnector(projectId, async () =>
      mock<AgentHostClient>({ catchUp: writerOwnedCatchUp, hostCommand, close: vi.fn(async () => undefined) }),
    );
    startTurnOwner(store, projectId);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    const refused = { code: 'INVALID_REQUEST', message: 'Refused.', status: 400 };
    publishLogRows(store, chatId, [
      ...runningUserRows(runId),
      logRow(2, { runId, type: 'run.lifecycle', state: 'failed', attempt: 1, detail: refused }),
    ]);
    const unpublishAdmission = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => ({
      runId,
      attempt: 1,
      leaseTurnId: undefined,
      request: { kind: 'continue', command },
    }));
    await store.requestTurn(chatId, { kind: 'continue' });
    expect(hostCommand).toHaveBeenCalledOnce();
    expect(session.stateActorRef.getSnapshot().matches({ run: 'dispatched' })).toBe(true);

    /* A refusal ends the resumed attempt at once, so one read answer carries its reopening and its end. */
    publishLogRows(
      store,
      chatId,
      [
        logRow(3, { runId, type: 'run.lifecycle', state: 'running', attempt: 2 }),
        logRow(4, { runId, type: 'run.lifecycle', state: 'failed', attempt: 2, detail: refused }),
      ],
      3,
    );

    /* Attempt 2 ended above the turn's attempt 1: the turn is released (TD2 L1), and the failure is the log's. */
    await vi.waitFor(() => {
      expect(session.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);
    });
    unpublishAdmission();
    unpublish();
    store.release(chatId);
  });

  it('retires a hydrated legacy connection card after read-only catch-up, fresh output, and reload', async () => {
    const chatId = testChatId('chat_recovered_connection');
    const projectId = routeKeyFixture('project_recovered_connection');
    const legacyError = {
      category: errorCategory.generic,
      title: 'Something went wrong',
      message: 'Channel closed (local)',
    };
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { error: legacyError }));
    const rows = [
      ...runningRows(testRunId('run_recovered_connection')),
      logRow(2, {
        runId: testRunId('run_recovered_connection'),
        type: 'message.appended',
        message: { id: testMessageId('msg_recovered_reply'), role: 'assistant', content: 'Resumed output' },
      }),
      lifecycleRow(3, 'completed', testRunId('run_recovered_connection')),
    ];
    const hostCommand = vi.fn<AgentHostClient['hostCommand']>();
    const close = vi.fn(async () => undefined);
    const connect = async (): Promise<
      Pick<AgentHostClient, 'hostCommand' | 'read' | 'catchUp' | 'subscribe' | 'close'>
    > => ({
      hostCommand,
      close,
      catchUp: writerOwnedCatchUp,
      read: vi.fn<AgentHostClient['read']>(async () => ({
        status: 'batch',
        sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
        chatId,
        cursor: 0,
        nextCursor: rows.length,
        endCursor: rows.length,
        events: rows,
      })),
      subscribe: (...args) => {
        args[3]?.({
          status: 'batch',
          sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
          chatId,
          cursor: 0,
          nextCursor: rows.length,
          endCursor: rows.length,
          events: rows,
        });
        return () => undefined;
      },
    });

    const open = async () => {
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      store.setDependencies(deps);
      const session = store.acquire(chatId, projectId);
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.persistedError).toEqual(legacyError);
      });
      const visibleError = () =>
        selectVisibleChatError({
          persistedError: session.persistenceActorRef.getSnapshot().context.persistedError,
          projection: store.getProjection(chatId),
          attachmentStatus: store.getAttachmentStatus(chatId),
        });
      expect(visibleError()).toEqual(legacyError);
      const unobserve = store.observe(chatId, projectId);
      const unpublish = store.publishProjectHostConnector(projectId, connect);
      await vi.waitFor(() => {
        expect(store.getAttachmentStatus(chatId)).toBe('attached');
        expect(
          session.messages.some((message) =>
            message.parts.some((part) => part.type === 'text' && part.text === 'Resumed output'),
          ),
        ).toBe(true);
      });
      expect(visibleError()).toBeUndefined();
      store.release(chatId);
      unobserve();
      unpublish();
    };

    await open();
    await open();
    expect(hostCommand).not.toHaveBeenCalled();
  });

  it('keeps the chat root idle after an empty caught-up log retires a legacy error', async () => {
    const chatId = testChatId('chat_empty_recovery');
    const projectId = routeKeyFixture('project_empty_recovery');
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(
      chatRow(chatId, projectId, {
        error: { category: errorCategory.generic, title: 'Old fault', message: 'Old channel closed' },
      }),
    );
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(deps);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    const unobserve = store.observe(chatId, projectId);
    const hostCommand = vi.fn<AgentHostClient['hostCommand']>();
    const unpublish = store.publishProjectHostConnector(
      projectId,
      async () =>
        ({
          hostCommand,
          catchUp: writerOwnedCatchUp,
          read: vi.fn<AgentHostClient['read']>(async () => ({
            status: 'batch',
            sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
            chatId,
            cursor: 0,
            nextCursor: 0,
            endCursor: 0,
            events: [],
          })),
          subscribe: (...args: Parameters<AgentHostClient['subscribe']>) => {
            args[3]?.({
              status: 'batch',
              sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
              chatId,
              cursor: 0,
              nextCursor: 0,
              endCursor: 0,
              events: [],
            });
            return () => undefined;
          },
          close: vi.fn(async () => undefined),
        }) as unknown as AgentHostClient,
    );
    await vi.waitFor(() => {
      expect(store.getAttachmentStatus(chatId)).toBe('attached');
    });
    expect(session.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);
    expect(hostCommand).not.toHaveBeenCalled();
    unpublish();
    unobserve();
    store.release(chatId);
  });

  it('ignores a retired attachment callback after a newer run fails', async () => {
    const chatId = testChatId('chat_attachment_generation');
    const projectId = routeKeyFixture('project_attachment_generation');
    const store = createStore();
    const answers: Array<Parameters<AgentHostClient['subscribe']>[3]> = [];
    const hostCommand = vi.fn<AgentHostClient['hostCommand']>();
    const connect = async (): Promise<
      Pick<AgentHostClient, 'hostCommand' | 'read' | 'catchUp' | 'subscribe' | 'close'>
    > => ({
      hostCommand,
      close: vi.fn(async () => undefined),
      catchUp: writerOwnedCatchUp,
      read: vi.fn<AgentHostClient['read']>(async () => ({
        status: 'batch',
        sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
        chatId,
        cursor: 0,
        nextCursor: 0,
        endCursor: 0,
        events: [],
      })),
      subscribe: (...args) => {
        answers.push(args[3]);
        return () => undefined;
      },
    });
    const unpublishOld = store.publishProjectHostConnector(projectId, connect);
    const unobserve = store.observe(chatId, projectId);
    await vi.waitFor(() => {
      expect(answers).toHaveLength(1);
    });
    answers[0]?.({
      status: 'batch',
      sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
      chatId,
      cursor: 0,
      nextCursor: 2,
      endCursor: 2,
      events: runningRows(testRunId('run_prior')),
    });
    expect(store.getAttachmentStatus(chatId)).toBe('attached');

    const unpublishCurrent = store.publishProjectHostConnector(projectId, connect);
    await vi.waitFor(() => {
      expect(answers).toHaveLength(2);
    });
    answers[1]?.({
      status: 'batch',
      sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
      chatId,
      cursor: 2,
      nextCursor: 5,
      endCursor: 5,
      events: [
        lifecycleRow(2, 'admitted', testRunId('run_current')),
        lifecycleRow(3, 'running', testRunId('run_current')),
        logRow(4, {
          runId: testRunId('run_current'),
          type: 'run.lifecycle',
          state: 'failed',
          attempt: 1,
          detail: { message: 'Current failure' },
        }),
      ],
    });
    const visibleError = () =>
      selectVisibleChatError({
        persistedError: undefined,
        projection: store.getProjection(chatId),
        attachmentStatus: store.getAttachmentStatus(chatId),
      });
    expect(store.getAttachmentStatus(chatId)).toBe('attached');
    expect(store.getProjection(chatId)?.ledger.currentRunId).toBe(testRunId('run_current'));
    expect(store.getProjection(chatId)?.ledger.runs[testRunId('run_current')]?.lifecycle).toBe('failed');
    expect(store.getProjection(chatId)?.failure?.text).toContain('Current failure');
    expect(visibleError()?.message).toContain('Current failure');

    answers[0]?.({
      status: 'batch',
      sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
      chatId,
      cursor: 2,
      nextCursor: 3,
      endCursor: 3,
      events: [lifecycleRow(2, 'completed', testRunId('run_prior'))],
    });
    answers[0]?.({
      status: 'batch',
      sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
      chatId,
      cursor: 2,
      nextCursor: 3,
      endCursor: 3,
      events: [
        logRow(2, {
          runId: testRunId('run_prior'),
          type: 'run.lifecycle',
          state: 'failed',
          attempt: 1,
          detail: { message: 'Old failure' },
        }),
      ],
    });
    expect(visibleError()?.message).toContain('Current failure');
    expect(hostCommand).not.toHaveBeenCalled();
    unobserve();
    unpublishCurrent();
    unpublishOld();
  });
});

describe('ChatSessionStore — run accounting per project (R2)', () => {
  /**
   * A project session, reduced to what the store sends it.
   *
   * The real machine is driven in `project-session.machine.test.ts`; what this
   * pin is about is *which* session hears a run start and settle.
   */
  const fakeSession = (projectId: string) => {
    const heard: Array<{
      type: string;
      runs: string[];
      stoppableRuns: string[];
    }> = [];
    let runs: string[] = [];
    let stoppableRuns: string[] = [];
    return {
      projectId,
      heard,
      ref: {
        send: (event: { type: string; runs: string[]; stoppableRuns: string[] }) => {
          heard.push(event);
          if (event.type === 'projectedRunsChanged') {
            runs = event.runs;
            stoppableRuns = event.stoppableRuns;
          }
        },
        getSnapshot: () => ({ context: { runs, stoppableRuns } }),
      } as unknown as LiveProjectSessions[string],
    };
  };

  it('projects a run to the chat’s own project, not the focused one', async () => {
    const focus = focusedProjectStandIn();
    const store = createStore(focus);
    const projectA = fakeSession(keyProjA);
    const projectB = fakeSession(keyProjB);

    liveSessions.set(keyProjA, projectA.ref);
    focus.set(keyProjA);
    store.acquire(testChatId('chat-a'), keyProjA);
    const stopObserving = store.observe(testChatId('chat-a'), keyProjA);
    publishLogRows(store, testChatId('chat-a'), runningRows());
    expect(projectA.heard).toContainEqual({ type: 'projectedRunsChanged', runs: ['chat-a'], stoppableRuns: [] });

    /* The person navigates to B while A's run is still going. */
    liveSessions.set(keyProjB, projectB.ref);
    focus.set(keyProjB);
    publishLogRows(store, testChatId('chat-a'), [lifecycleRow(2, 'completed')], 2);

    expect(projectA.heard.at(-1)).toEqual({ type: 'projectedRunsChanged', runs: [], stoppableRuns: [] });
    expect(projectB.heard).toEqual([]);
    stopObserving();
    store.release(testChatId('chat-a'));
    liveSessions.set(keyProjA, undefined);
    liveSessions.set(keyProjB, undefined);
  });

  it('should bind the focused project to its live session each time focus arrives there, and only then (A7b)', () => {
    const focus = focusedProjectStandIn();
    createStore(focus);
    const projectA = fakeSession(keyProjA);
    liveSessions.set(keyProjA, projectA.ref);
    /* The session holds runs the store's projection no longer has: arriving there tells it again. */
    const drift = (): void => {
      projectA.ref.send({ type: 'projectedRunsChanged', runs: [testChatId('stale')], stoppableRuns: [] });
      projectA.heard.length = 0;
    };
    drift();

    focus.set(keyProjA);
    expect(projectA.heard).toEqual([{ type: 'projectedRunsChanged', runs: [], stoppableRuns: [] }]);

    drift();
    focus.set(keyProjA);
    focus.set(undefined);
    focus.set(keyProjB);
    expect(projectA.heard).toEqual([]);
    liveSessions.set(keyProjA, undefined);
  });

  it('binds a retained project chat to its known owner while another project is focused', () => {
    const focus = focusedProjectStandIn();
    const store = createStore(focus);
    const projectA = fakeSession(keyProjA);
    const projectB = fakeSession(keyProjB);
    liveSessions.set(keyProjA, projectA.ref);
    liveSessions.set(keyProjB, projectB.ref);
    focus.set(keyProjB);

    store.acquire(testChatId('chat-a'), keyProjA);
    store.acquire(testChatId('chat-a'), keyProjA);
    store.release(testChatId('chat-a'));

    expect([...store.chatRootsOf(keyProjA).keys()]).toEqual(['chat-a']);
    expect(store.chatRootsOf(keyProjB).size).toBe(0);
    store.release(testChatId('chat-a'));
    liveSessions.set(keyProjA, undefined);
    liveSessions.set(keyProjB, undefined);
  });

  it('binds a chat acquired during a focus switch to its caller’s project before its row loads', async () => {
    const focus = focusedProjectStandIn();
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession, focusedProject: focus });
    const deps = createStubDeps();
    let resolveLoadedChat!: (chat: ChatEntity) => void;
    const loadedChat = new Promise<ChatEntity>((resolve) => {
      resolveLoadedChat = resolve;
    });
    deps.getChat.mockImplementation(async () => loadedChat);
    store.setDependencies(deps);

    const projectA = fakeSession(keyProjA);
    const projectB = fakeSession(keyProjB);
    liveSessions.set(keyProjA, projectA.ref);
    liveSessions.set(keyProjB, projectB.ref);
    focus.set(keyProjB);

    /* React renders A's new chat before focus moves, so focus still says B.
     * The caller names A (PV-S4). */
    const session = store.acquire(testChatId('chat_a'), keyProjA);
    const stopObserving = store.observe(testChatId('chat_a'), keyProjA);
    expect(store.chatRootsOf(keyProjA).get(testChatId('chat_a'))).toBe(session.stateActorRef);
    expect(session.persistenceActorRef.getSnapshot().value).toMatchObject({ chatLoading: 'loading' });
    await vi.waitFor(() => {
      expect(deps.getChat).toHaveBeenCalledWith('chat_a', keyProjA);
    });
    focus.set(keyProjA);
    resolveLoadedChat({
      id: chatNameSchema.parse('chat_a'),
      resourceId: storedProjectIdSchema.parse(keyProjA),
      name: 'A chat',
      messages: [],
      createdAt: 0,
      updatedAt: 0,
    });

    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    publishLogRows(store, testChatId('chat_a'), runningRows());

    expect(projectB.heard).toEqual([]);
    expect(projectA.heard).toContainEqual({ type: 'projectedRunsChanged', runs: ['chat_a'], stoppableRuns: [] });
    stopObserving();
    store.release(testChatId('chat_a'));
    liveSessions.set(keyProjA, undefined);
    liveSessions.set(keyProjB, undefined);
  });

  it('takes a gesture made before any route effect registered its project, rather than parking it (PV-S5)', () => {
    const store = createStore();
    const session = store.acquire(testChatId('chat_unbound'), projUnbound);
    const gesture: ChatTurnGesture = { kind: 'regenerate' };

    void store.requestTurn(testChatId('chat_unbound'), gesture);

    expect(selectChatGesture(session.stateActorRef.getSnapshot())).toBe(gesture);
    store.release(testChatId('chat_unbound'));
  });

  it('keeps the agents pane’s chat machine across a project session re-registration (PV-S5)', () => {
    const store = createStore();
    liveSessions.set(keyProjPane, fakeSession(keyProjPane).ref);
    const session = store.acquire(testChatId('chat_pane'), keyProjPane);
    const machine = session.stateActorRef;
    expect(machine).toBeDefined();

    /* The project's route remounts: its binding unregisters and registers a new session. */
    liveSessions.set(keyProjPane, undefined);
    liveSessions.set(keyProjPane, fakeSession(keyProjPane).ref);

    /* The pane subscribed to `machine` when the chat joined; it must still be the chat's machine. */
    expect(session.stateActorRef).toBe(machine);
    expect(machine.getSnapshot().status).toBe('active');
    store.release(testChatId('chat_pane'));
    liveSessions.set(keyProjPane, undefined);
  });

  it('forwards its project’s revision facts to a chat, whether it joined before or after them (PV-S5)', () => {
    const store = createStore();
    const revisionOf = (chatId: ChatId) =>
      (
        store.get(chatId)!.stateActorRef.getSnapshot().value as {
          revision: Record<string, string>;
        }
      ).revision;

    store.acquire(testChatId('chat_facts_early'), projFacts);
    store.setRevisionFacts(projFacts, { dirty: true, sync: 'pending', branch: 'main' });
    store.acquire(testChatId('chat_facts_late'), projFacts);
    store.acquire(testChatId('chat_facts_other'), projOther);

    for (const chatId of [testChatId('chat_facts_early'), testChatId('chat_facts_late')]) {
      expect(revisionOf(chatId)).toMatchObject({ tree: 'dirty', sync: 'pending' });
    }
    expect(revisionOf(testChatId('chat_facts_other'))).not.toMatchObject({ tree: 'dirty' });
    for (const chatId of [
      testChatId('chat_facts_early'),
      testChatId('chat_facts_late'),
      testChatId('chat_facts_other'),
    ]) {
      store.release(chatId);
    }
  });

  it('tells a project’s chats its revision facts only when they change', () => {
    const store = createStore();
    const root = store.acquire(testChatId('chat_facts_equal'), projFactsEqual).stateActorRef;
    store.setRevisionFacts(projFactsEqual, { dirty: true, sync: 'pending', branch: 'main' });
    const announced = vi.fn();
    const subscription = root.on('statusChanged', announced);

    /* The route reports again with the same facts, as a new object. */
    store.setRevisionFacts(projFactsEqual, { dirty: true, sync: 'pending', branch: 'main' });
    expect(announced).not.toHaveBeenCalled();

    store.setRevisionFacts(projFactsEqual, { dirty: false, sync: 'pending', branch: 'main' });
    expect(announced).toHaveBeenCalled();
    expect((root.getSnapshot().value as { revision: Record<string, string> }).revision).toMatchObject({
      tree: 'clean',
      sync: 'pending',
    });
    subscription.unsubscribe();
    store.release(testChatId('chat_facts_equal'));
  });

  it('should ignore a delayed hydration after the session is released', async () => {
    const focus = focusedProjectStandIn();
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession, focusedProject: focus });
    const deps = createStubDeps();
    let resolveLoadedChat!: (chat: ChatEntity) => void;
    const loadedChat = new Promise<ChatEntity>((resolve) => {
      resolveLoadedChat = resolve;
    });
    deps.getChat.mockImplementation(async () => loadedChat);
    store.setDependencies(deps);
    const projectA = fakeSession(keyProjA);
    const projectB = fakeSession(keyProjB);
    liveSessions.set(keyProjA, projectA.ref);
    liveSessions.set(keyProjB, projectB.ref);
    focus.set(keyProjB);

    try {
      const root = store.acquire(testChatId('chat_delayed_release'), keyProjB).stateActorRef;
      await vi.waitFor(() => {
        expect(deps.getChat).toHaveBeenCalledWith('chat_delayed_release', keyProjB);
      });
      store.release(testChatId('chat_delayed_release'));
      resolveLoadedChat({
        id: chatNameSchema.parse('chat_delayed_release'),
        resourceId: storedProjectIdSchema.parse(keyProjB),
        name: 'Released chat',
        messages: [],
        createdAt: 0,
        updatedAt: 0,
      });
      await loadedChat;
      await Promise.resolve();
      await Promise.resolve();

      expect(store.get(testChatId('chat_delayed_release'))).toBeUndefined();
      expect(root.getSnapshot().status).toBe('stopped');
      expect(store.chatRootsOf(keyProjB).size).toBe(0);
      expect(projectA.heard).toEqual([]);
      expect(projectB.heard).toEqual([]);
    } finally {
      liveSessions.set(keyProjA, undefined);
      liveSessions.set(keyProjB, undefined);
    }
  });

  it('should not let a released hydration close a reacquired replacement', async () => {
    const focus = focusedProjectStandIn();
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession, focusedProject: focus });
    const deps = createStubDeps();
    let resolveFirstLoad!: (chat: ChatEntity) => void;
    const firstLoad = new Promise<ChatEntity>((resolve) => {
      resolveFirstLoad = resolve;
    });
    let resolveReplacementLoad!: (chat: ChatEntity) => void;
    const replacementLoad = new Promise<ChatEntity>((resolve) => {
      resolveReplacementLoad = resolve;
    });
    deps.getChat.mockImplementationOnce(async () => firstLoad).mockImplementationOnce(async () => replacementLoad);
    store.setDependencies(deps);
    const projectA = fakeSession(keyProjA);
    const projectB = fakeSession(keyProjB);
    liveSessions.set(keyProjA, projectA.ref);
    liveSessions.set(keyProjB, projectB.ref);
    focus.set(keyProjB);

    try {
      const released = store.acquire(testChatId('chat_reacquired'), keyProjB);
      await vi.waitFor(() => {
        expect(deps.getChat).toHaveBeenCalledTimes(1);
      });
      store.release(testChatId('chat_reacquired'));
      const replacement = store.acquire(testChatId('chat_reacquired'), keyProjB);
      await vi.waitFor(() => {
        expect(deps.getChat).toHaveBeenCalledTimes(2);
      });
      expect(replacement).not.toBe(released);

      resolveFirstLoad({
        id: chatNameSchema.parse('chat_reacquired'),
        resourceId: storedProjectIdSchema.parse(keyProjB),
        name: 'Reacquired chat',
        messages: [],
        createdAt: 0,
        updatedAt: 0,
      });
      await firstLoad;
      await Promise.resolve();
      await Promise.resolve();

      expect(store.get(testChatId('chat_reacquired'))).toBe(replacement);
      expect(released.stateActorRef.getSnapshot().status).toBe('stopped');
      expect(replacement.stateActorRef.getSnapshot().status).toBe('active');
      expect(store.chatRootsOf(keyProjB).get(testChatId('chat_reacquired'))).toBe(replacement.stateActorRef);
      expect(projectA.heard).toEqual([]);
    } finally {
      store.release(testChatId('chat_reacquired'));
      resolveReplacementLoad({
        id: chatNameSchema.parse('chat_reacquired'),
        resourceId: storedProjectIdSchema.parse(keyProjB),
        name: 'Replacement chat',
        messages: [],
        createdAt: 0,
        updatedAt: 0,
      });
      liveSessions.set(keyProjA, undefined);
      liveSessions.set(keyProjB, undefined);
    }
  });

  it('should reread an empty replacement generation before certifying its read authority', async () => {
    const chatId = testChatId('chat_empty_generation_handoff');
    const projectId = routeKeyFixture('project_empty_generation_handoff');
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-store-generation-'));
    const model = { id: 'fixture-model', providerKind: 'vertexai', contextWindow: 200_000, maxTokens: 4096 } as const;
    const createOwner = () =>
      createAgentLauncher({
        chats: createNodeChatStore({ workspaceRoot }),
        modelTransport: createTauCloudGatewayModelTransport({
          baseUrl: 'https://gateway.example',
          model,
          auth: () => 'fixture',
          fetch: async () => {
            throw new Error('Read-only generation handoff must not invoke a model.');
          },
        }),
        credential: () => ({ mode: 'session' }),
        systemPrompt: 'Read-only fixture',
        model,
        toolRegistry: { list: () => [], invoke: async () => ({ content: 'unused', isError: true }) },
      });
    const original = createOwner();
    const replacement = createOwner();
    const beginReplacement = Promise.withResolvers<void>();
    const validationHeld = Promise.withResolvers<void>();
    const releaseNextRead = Promise.withResolvers<void>();
    let reads = 0;
    let captures = 0;
    const transport: AgentHostTransport = {
      ready: Promise.resolve(),
      execute: async (command) => replacement.execute(command),
      async *catchUp(input) {
        captures += 1;
        const owner = captures === 1 ? original : replacement;
        for await (const frame of owner.catchUp(input)) {
          if (captures > 1 && frame.type === 'validated') {
            validationHeld.resolve();
            await releaseNextRead.promise;
          }
          yield frame;
        }
      },
      liveEvents: (id, signal) => replacement.liveEvents({ chatId: id, signal }),
      close: () => undefined,
      read: async (input) => {
        reads += 1;
        if (reads === 1) {
          await beginReplacement.promise;
        }
        return replacement.read(input);
      },
    };
    const client = createAgentHostClient(transport);
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId));
    store.setDependencies(deps);
    const unpublish = store.publishProjectHostConnector(projectId, async () => client);
    const unobserve = store.observe(chatId, projectId);
    try {
      await vi.waitFor(() => {
        expect(reads).toBe(1);
        expect(store.historicalUsageReady(chatId, projectId)).toBe(true);
      });
      beginReplacement.resolve();
      await validationHeld.promise;
      const requested = store.getProjection(chatId)?.ledger.position;
      // Old authority is gone before fresh empty capture validates and ordinary follow resumes.
      expect({
        cursor: requested?.cursor,
        sourceGeneration: requested?.sourceGeneration,
        sourceHealth: store.getProjection(chatId)?.sourceHealth,
        usageReady: store.historicalUsageReady(chatId, projectId),
        attached: store.getAttachmentStatus(chatId) === 'attached',
      }).toEqual({
        cursor: 0,
        sourceGeneration: undefined,
        sourceHealth: undefined,
        usageReady: false,
        attached: false,
      });
      releaseNextRead.resolve();
      await vi.waitFor(() => {
        expect(reads).toBe(2);
        expect(captures).toBe(2);
        expect(store.historicalUsageReady(chatId, projectId)).toBe(true);
        expect(store.getAttachmentStatus(chatId)).toBe('attached');
      });
    } finally {
      beginReplacement.resolve();
      releaseNextRead.resolve();
      unobserve();
      unpublish();
      await client.close();
      await original.close();
      await replacement.close();
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  for (const replacementEmpty of [false, true]) {
    it(`should retain mounted SDK messages until reset recapture validates ${replacementEmpty ? 'an empty' : 'a changed'} source`, async () => {
      const chatId = testChatId('chat_mounted_reset_capture');
      const projectId = routeKeyFixture('project_mounted_reset_capture');
      const runId = testRunId('run_mounted_reset_capture');
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockResolvedValue(chatRow(chatId, projectId));
      store.setDependencies(deps);
      const rows = (content: string) => [
        ...runningRows(runId),
        logRow(2, {
          runId,
          type: 'message.appended',
          message: { id: testMessageId('mounted-reply'), role: 'assistant', content },
        }),
        lifecycleRow(3, 'completed', runId),
      ];
      const reset = Promise.withResolvers<void>();
      const validation = Promise.withResolvers<void>();
      const caughtReplacement = Promise.withResolvers<void>();
      const catchUp = vi.fn<AgentHostTransport['catchUp']>(async function* (): AsyncIterable<CatchUpFrame> {
        const recovering = catchUp.mock.calls.length > 1;
        const sourceGeneration = recovering ? 'replacement' : 'original';
        const captured =
          recovering && replacementEmpty ? [] : rows(recovering ? 'New validated reply' : 'Previous reply');
        if (captured.length > 0) {
          yield {
            type: 'page',
            answer: {
              status: 'batch',
              chatId,
              sourceGeneration,
              cursor: 0,
              nextCursor: captured.length,
              endCursor: captured.length,
              facts: captured.map((row) => compactRow(row)),
            },
          };
        }
        if (recovering) {
          caughtReplacement.resolve();
          await validation.promise;
        }
        yield {
          type: 'validated',
          health: { historyIntact: true, newerHistory: false, quarantined: false },
          position: {
            cursor: captured.length,
            sourceGeneration,
            ...(captured.length === 0 ? {} : { last: { leaderEpoch: 'g1', sequence: 3 } }),
          },
          observedEndCursor: captured.length,
        };
      });
      const read = vi.fn<AgentHostTransport['read']>(async (input) => {
        if (read.mock.calls.length === 1) {
          await reset.promise;
          return { status: 'refused', chatId, reason: 'identity-mismatch' };
        }
        await new Promise<void>((resolve) => {
          if (input.signal?.aborted) {
            resolve();
          } else {
            input.signal?.addEventListener(
              'abort',
              () => {
                resolve();
              },
              { once: true },
            );
          }
        });
        throw new DOMException('Read stopped', 'AbortError');
      });
      const client = createAgentHostClient({
        ready: Promise.resolve(),
        read,
        catchUp,
        async *liveEvents(_id, signal) {
          await new Promise<void>((resolve) => {
            signal.addEventListener(
              'abort',
              () => {
                resolve();
              },
              { once: true },
            );
          });
          yield* [];
        },
        execute: async () => {
          throw new Error('Recovery must not send a command.');
        },
        close: () => undefined,
      });
      const unpublish = store.publishProjectHostConnector(projectId, async () => client);
      const session = store.acquire(chatId, projectId);
      try {
        await vi.waitFor(() => {
          expect(JSON.stringify(session.messages)).toContain('Previous reply');
          expect(read).toHaveBeenCalledOnce();
          expect(store.historicalUsageReady(chatId, projectId)).toBe(true);
        });
        const { messages } = session;
        // T2: the displayed transcript is the fold, so the retained message is the displayed one.
        const first = session.messages[0];
        reset.resolve();
        await vi.waitFor(() => {
          expect(store.getProjection(chatId)?.ledger.position.cursor).toBe(0);
          expect(store.historicalUsageReady(chatId, projectId)).toBe(false);
        });
        // Existing store/SDK boundary control: revoking authority must not overwrite mounted messages.
        expect(session.messages).toBe(messages);
        expect(session.messages[0]).toBe(first);
        expect(store.getAttachmentStatus(chatId)).not.toBe('attached');
        expect(await store.steerProjectedRun(chatId, 'must not target the retired run')).toBe(false);
        expect(await store.cancelProjectedRun(chatId)).toBe('absent');
        await vi.waitFor(() => {
          expect(catchUp).toHaveBeenCalledTimes(2);
        });
        await caughtReplacement.promise;
        expect(session.messages).toBe(messages);
        expect(store.getProjection(chatId)?.ledger.runs[runId]).toBeUndefined();
        expect(read).toHaveBeenCalledOnce();
        validation.resolve();
        await vi.waitFor(() => {
          expect(store.historicalUsageReady(chatId, projectId)).toBe(true);
          expect(store.getProjection(chatId)?.ledger.position.sourceGeneration).toBe('replacement');
          if (replacementEmpty) {
            expect(session.messages).toEqual([]);
          } else {
            expect(JSON.stringify(session.messages)).toContain('New validated reply');
            expect(JSON.stringify(session.messages)).not.toContain('Previous reply');
          }
        });
        expect(store.get(chatId)).toBe(session);
      } finally {
        reset.resolve();
        validation.resolve();
        store.release(chatId);
        unpublish();
        await client.close();
      }
    });
  }

  for (const nonempty of [false, true]) {
    it(`should withhold currentness and retain live ownership during a cursor-zero ${nonempty ? 'nonempty' : 'empty'} generation reset`, async () => {
      const chatId = testChatId('chat_zero_generation_reset');
      const projectId = routeKeyFixture('project_zero_generation_reset');
      const runId = testRunId('run_zero_generation_reset');
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockResolvedValue(chatRow(chatId, projectId));
      store.setDependencies(deps);
      const rows = nonempty
        ? [
            ...runningRows(runId),
            logRow(2, {
              runId,
              type: 'message.appended',
              message: { id: testMessageId('zero-reply'), role: 'assistant', content: 'New zero reply' },
            }),
            lifecycleRow(3, 'completed', runId),
          ]
        : [];
      const reset = Promise.withResolvers<void>();
      const validation = Promise.withResolvers<void>();
      let liveSignal: AbortSignal | undefined;
      const close = vi.fn();
      const catchUp = vi.fn<AgentHostTransport['catchUp']>(async function* (): AsyncIterable<CatchUpFrame> {
        const recovering = catchUp.mock.calls.length > 1;
        const sourceGeneration = recovering ? 'replacement-zero' : 'original-zero';
        const captured = recovering ? rows : [];
        if (captured.length > 0) {
          yield {
            type: 'page',
            answer: {
              status: 'batch',
              chatId,
              sourceGeneration,
              cursor: 0,
              nextCursor: captured.length,
              endCursor: captured.length,
              facts: captured.map((row) => compactRow(row)),
            },
          };
        }
        if (recovering) {
          await validation.promise;
        }
        yield {
          type: 'validated',
          health: { historyIntact: true, newerHistory: false, quarantined: false },
          position: {
            cursor: captured.length,
            sourceGeneration,
            ...(captured.length === 0 ? {} : { last: { leaderEpoch: 'g1', sequence: 3 } }),
          },
          observedEndCursor: captured.length,
        };
      });
      const read = vi.fn<AgentHostTransport['read']>(async (input) => {
        if (read.mock.calls.length === 1) {
          await reset.promise;
          return {
            status: 'batch',
            chatId,
            sourceGeneration: 'replacement-zero',
            sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
            cursor: 0,
            nextCursor: rows.length,
            endCursor: rows.length,
            events: rows,
          };
        }
        await new Promise<void>((resolve) => {
          if (input.signal?.aborted) {
            resolve();
          } else {
            input.signal?.addEventListener(
              'abort',
              () => {
                resolve();
              },
              { once: true },
            );
          }
        });
        throw new DOMException('Read stopped', 'AbortError');
      });
      const liveEvents = vi.fn<AgentHostTransport['liveEvents']>(async function* (_id, signal) {
        liveSignal = signal;
        await new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              resolve();
            },
            { once: true },
          );
        });
        yield* [];
      });
      const client = createAgentHostClient({
        ready: Promise.resolve(),
        read,
        catchUp,
        liveEvents,
        close,
        execute: async () => {
          throw new Error('Read reset cannot send commands.');
        },
      });
      const unpublish = store.publishProjectHostConnector(projectId, async () => client);
      const session = store.acquire(chatId, projectId);
      let unsubscribe: () => void = () => undefined;
      try {
        await vi.waitFor(() => {
          expect(read).toHaveBeenCalledOnce();
          expect(store.historicalUsageReady(chatId, projectId)).toBe(true);
          expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
        });
        const { messages } = session;
        const snapshots: Array<{ current: boolean; attached: boolean }> = [];
        unsubscribe = store.subscribeProjection(chatId, () => {
          snapshots.push({
            current: store.historicalUsageReady(chatId, projectId),
            attached: store.getAttachmentStatus(chatId) === 'attached',
          });
        });
        reset.resolve();
        await vi.waitFor(() => {
          expect(catchUp).toHaveBeenCalledTimes(2);
        });
        await settle();
        expect.soft(snapshots.length).toBeGreaterThan(0);
        expect.soft(snapshots.some((snapshot) => snapshot.current || snapshot.attached)).toBe(false);
        expect.soft(store.historicalUsageReady(chatId, projectId)).toBe(false);
        expect.soft(liveSignal?.aborted).toBe(false);
        expect.soft(close).not.toHaveBeenCalled();
        expect.soft(session.messages).toBe(messages);
        expect.soft(read).toHaveBeenCalledOnce();
        unsubscribe();
        validation.resolve();
        await vi.waitFor(() => {
          expect(store.historicalUsageReady(chatId, projectId)).toBe(true);
          expect(store.getProjection(chatId)?.ledger.position.sourceGeneration).toBe('replacement-zero');
          expect(store.getProjection(chatId)?.ledger.position.cursor).toBe(rows.length);
        });
        expect(liveEvents).toHaveBeenCalledOnce();
      } finally {
        unsubscribe();
        reset.resolve();
        validation.resolve();
        store.release(chatId);
        unpublish();
        await client.close();
      }
    });
  }

  it('materializes validated warm catch-up before and after delayed metadata hydration', async () => {
    const chatId = testChatId('chat_validated_warm_hydration');
    const projectId = routeKeyFixture('project_validated_warm_hydration');
    const runId = testRunId('run_validated_warm_hydration');
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    const deps = createStubDeps();
    const metadata = Promise.withResolvers<ChatEntity>();
    const validation = Promise.withResolvers<void>();
    deps.getChat.mockResolvedValueOnce(chatRow(chatId, projectId)).mockReturnValue(metadata.promise);
    store.setDependencies(deps);
    const rows = [
      ...runningRows(runId),
      logRow(2, {
        runId,
        type: 'message.appended',
        message: { id: testMessageId('msg_validated_warm'), role: 'assistant', content: 'Canonical warm reply' },
      }),
      lifecycleRow(3, 'completed', runId),
    ];
    let captures = 0;
    const catchUp = async function* (): AsyncIterable<CatchUpFrame> {
      captures += 1;
      const capture = captures;
      const sourceGeneration = capture === 1 ? 'warm-source' : 'fresh-warm-source';
      const capturedRows =
        capture === 1
          ? rows
          : [
              ...runningRows(runId),
              logRow(2, {
                runId,
                type: 'message.appended',
                message: {
                  id: testMessageId('msg_validated_warm'),
                  role: 'assistant',
                  content: 'Fresh validated warm reply',
                },
              }),
              lifecycleRow(3, 'completed', runId),
            ];
      yield {
        type: 'page',
        answer: {
          status: 'batch',
          chatId,
          sourceGeneration,
          cursor: 0,
          nextCursor: rows.length,
          endCursor: rows.length,
          facts: capturedRows.map((row) => compactRow(row)),
        },
      };
      if (capture === 2) {
        await validation.promise;
      }
      yield {
        type: 'validated',
        health: { historyIntact: true, newerHistory: false, quarantined: false },
        position: { cursor: rows.length, sourceGeneration, last: { leaderEpoch: 'g1', sequence: 3 } },
        observedEndCursor: rows.length,
      };
    };
    // The replaced source refuses the retained prefix; only its validated capture can establish authority.
    const read = vi.fn<AgentHostClient['read']>(async () => ({
      status: 'refused',
      chatId,
      reason: 'identity-mismatch',
    }));
    const subscribe = vi.fn<AgentHostClient['subscribe']>(() => () => undefined);
    const unpublish = store.publishProjectHostConnector(projectId, async () => ({
      hostCommand: vi.fn<AgentHostClient['hostCommand']>(),
      close: async () => undefined,
      catchUp,
      read,
      subscribe,
    }));
    try {
      const first = store.acquire(chatId, projectId);
      await vi.waitFor(() => {
        expect(first.messages.map((message) => message.id)).toEqual([runId]);
        expect(JSON.stringify(first.messages)).toContain('Canonical warm reply');
        expect(first.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      const expected = first.messages;
      store.release(chatId);
      expect(store.get(chatId)).toBeUndefined();
      const replacement = store.acquire(chatId, projectId);
      expect(replacement).not.toBe(first);
      await vi.waitFor(() => {
        expect(captures).toBe(2);
        /* The first load, its end's re-read of the saved error (TQ2 C), and the replacement's load. */
        expect(deps.getChat).toHaveBeenCalledTimes(3);
      });
      expect(replacement.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(true);
      metadata.resolve(chatRow(chatId, projectId));
      await vi.waitFor(() => {
        expect(replacement.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
        // The last validated projection remains displayable while fresh private pages are held.
        expect(replacement.messages).toEqual(expected);
      });
      // Displaying retained validated history must not certify current command or usage authority.
      expect(store.historicalUsageReady(chatId, projectId)).toBe(false);
      expect(read).toHaveBeenCalledExactlyOnceWith({
        chatId,
        cursor: rows.length,
        sourceGeneration: 'warm-source',
        last: { leaderEpoch: 'g1', sequence: 3 },
      });
      validation.resolve();
      await vi.waitFor(() => {
        expect(subscribe).toHaveBeenCalledTimes(2);
        expect(JSON.stringify(replacement.messages)).toContain('Fresh validated warm reply');
        expect(JSON.stringify(replacement.messages)).not.toContain('Canonical warm reply');
      });
      expect(replacement.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      expect(JSON.stringify(replacement.messages)).toContain('Fresh validated warm reply');
      expect(read).toHaveBeenCalledExactlyOnceWith({
        chatId,
        cursor: rows.length,
        sourceGeneration: 'warm-source',
        last: { leaderEpoch: 'g1', sequence: 3 },
      });
    } finally {
      validation.resolve();
      metadata.resolve(chatRow(chatId, projectId));
      store.release(chatId);
      unpublish();
    }
  });

  it('keeps an early projected run with its owner through hydration', async () => {
    const focus = focusedProjectStandIn();
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession, focusedProject: focus });
    const deps = createStubDeps();
    let resolveLoadedChat!: (chat: ChatEntity) => void;
    const loadedChat = new Promise<ChatEntity>((resolve) => {
      resolveLoadedChat = resolve;
    });
    deps.getChat.mockImplementation(async () => loadedChat);
    store.setDependencies(deps);

    const projectA = fakeSession(keyProjA);
    const projectB = fakeSession(keyProjB);
    liveSessions.set(keyProjA, projectA.ref);
    liveSessions.set(keyProjB, projectB.ref);
    focus.set(keyProjB);
    const stopObserving = store.observe(testChatId('chat_early_settlement'), keyProjA);

    try {
      const session = store.acquire(testChatId('chat_early_settlement'), keyProjA);
      await vi.waitFor(() => {
        expect(deps.getChat).toHaveBeenCalledWith('chat_early_settlement', keyProjA);
      });
      const runId = testRunId('req_early_settlement');
      publishLogRows(store, testChatId('chat_early_settlement'), runningRows(runId));
      expect(projectA.heard).toContainEqual({
        type: 'projectedRunsChanged',
        runs: ['chat_early_settlement'],
        stoppableRuns: [],
      });

      resolveLoadedChat({
        id: chatNameSchema.parse('chat_early_settlement'),
        resourceId: storedProjectIdSchema.parse(keyProjA),
        name: 'Early settlement chat',
        messages: [],
        createdAt: 0,
        updatedAt: 0,
      });
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      publishLogRows(store, testChatId('chat_early_settlement'), [lifecycleRow(2, 'completed', runId)], 2);

      const chatA = session.stateActorRef;
      /* The machine holds no run copy (TD1): the run's end is the log's, and no turn was taken here. */
      expect(chatA.getSnapshot().matches({ run: 'idle' })).toBe(true);
      expect(projectA.heard.at(-1)).toEqual({ type: 'projectedRunsChanged', runs: [], stoppableRuns: [] });
      expect(projectB.heard).toEqual([]);
    } finally {
      stopObserving();
      store.release(testChatId('chat_early_settlement'));
      liveSessions.set(keyProjA, undefined);
      liveSessions.set(keyProjB, undefined);
    }
  });
});

describe('ChatSessionStore — run phase from the log (PV-S7, G02)', () => {
  const countingProject = () => {
    const heard: Array<{
      type: string;
      runs: string[];
      stoppableRuns: string[];
    }> = [];
    let runs: string[] = [];
    let stoppableRuns: string[] = [];
    const ref = {
      send: (event: { type: string; runs: string[]; stoppableRuns: string[] }) => {
        heard.push(event);
        if (event.type === 'projectedRunsChanged') {
          runs = event.runs;
          stoppableRuns = event.stoppableRuns;
        }
      },
      getSnapshot: () => ({ context: { runs, stoppableRuns } }),
    } as unknown as ProjectSessionActorRef;
    return { heard, ref };
  };

  it('shows an idle chat none of the history its log replays, and counts no run (W0.2)', () => {
    const store = createStore();
    const project = countingProject();
    liveSessions.set(keyProjHistory, project.ref);
    const actor = store.acquire(testChatId('chat_history'), keyProjHistory).stateActorRef;

    publishLogRows(store, testChatId('chat_history'), [
      ...runningRows('run_old'),
      lifecycleRow(2, 'completed', 'run_old'),
    ]);

    expect(actor.getSnapshot().matches({ run: 'idle' })).toBe(true);
    expect(project.heard).toEqual([]);
    store.release(testChatId('chat_history'));
    liveSessions.set(keyProjHistory, undefined);
  });

  it('reports a replayed run only once the replay holds the log to its end', () => {
    const store = createStore();
    const project = countingProject();
    liveSessions.set(keyProjPages, project.ref);
    const actor = store.acquire(testChatId('chat_pages'), keyProjPages).stateActorRef;
    const stopObserving = store.observe(testChatId('chat_pages'), keyProjPages);

    /* The first page of a three-row log: the run it shows running may have ended in the next. */
    publishLogPage(store, testChatId('chat_pages'), runningRows(), { cursor: 0, endCursor: 3 });
    expect(actor.getSnapshot().matches({ run: 'idle' })).toBe(true);
    expect(project.heard).toEqual([]);

    publishLogRows(
      store,
      testChatId('chat_pages'),
      [
        logRow(2, {
          type: 'message.appended',
          message: { id: testMessageId('m2'), role: 'assistant', content: 'Hi.' },
        }),
      ],
      2,
    );
    /* The run is the log's to report (TD1): the machine keeps no copy of it, so it stays idle. */
    expect(actor.getSnapshot().matches({ run: 'idle' })).toBe(true);
    expect(project.heard).toEqual([{ type: 'projectedRunsChanged', runs: ['chat_pages'], stoppableRuns: [] }]);
    stopObserving();
    store.release(testChatId('chat_pages'));
    liveSessions.set(keyProjPages, undefined);
  });
});

describe('ChatSessionStore — historical host outcomes from the projection (PV-S13)', () => {
  it.each(['turn.failed', 'turn.conflicted'] as const)('retains a %s row without a page settlement replay', (type) => {
    const store = createStore();
    const chatId = testChatId(`chat_historical_${type}`);
    const runId = `run_historical_${type}`;
    const stopObserving = store.observe(chatId, projectHistory);
    publishLogRows(store, chatId, [
      ...runningRows(runId),
      lifecycleRow(2, type === 'turn.failed' ? 'failed' : 'completed', runId),
      logRow(3, {
        type,
        runId,
        turnId: testTurnId('turn_history'),
        chatId,
        ...(type === 'turn.failed' ? { reason: 'revision cut failed' } : {}),
      }),
    ]);

    expect(store.getProjection(chatId)?.ledger.runs[runId]?.settlements).toMatchObject([
      { event: { type, runId, turnId: testTurnId('turn_history'), chatId } },
    ]);
    expect(store.get(chatId)).toBeUndefined();
    stopObserving();
  });
});
describe('ChatSessionStore — persisted failure diagnosis (P59)', () => {
  /* A chat-wide record error remains available to the card while attachment
   * is unknown, but it never manufactures a host run for the sidebar. */
  it('leaves a hydrated refusal diagnostic out of the chat run machine', async () => {
    const focus = focusedProjectStandIn();
    const store = createStore(focus);
    const heard: Array<Record<string, unknown>> = [];
    const projectHeard: Array<{ type: string }> = [];
    const projectRef = {
      send: (event: { type: string }) => {
        projectHeard.push(event);
      },
      getSnapshot: () => ({ context: { runs: [] } }),
    } as unknown as LiveProjectSessions[string];

    focus.set(keyProjReload);
    liveSessions.set(keyProjReload, projectRef);
    const session = store.acquire(testChatId('chat_reloaded'), keyProjReload);
    spyOnSend(session.stateActorRef, (event) => {
      heard.push(event);
    });
    /* The chat's row lands: that is when its persisted failure is known (PV-S5). */
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });

    expect(heard).toEqual([]);
    expect(session.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);
    /* A refused command has no projected run for the project to count. */
    expect(projectHeard).toEqual([]);
    store.release(testChatId('chat_reloaded'));
    liveSessions.set(keyProjReload, undefined);
  });

  it('leaves a live run alone, replaying nothing over it', async () => {
    const focus = focusedProjectStandIn();
    const store = createStore(focus);
    const heard: Array<Record<string, unknown>> = [];
    const projectRef = {
      send: () => undefined,
      getSnapshot: () => ({ context: { runs: [] } }),
    } as unknown as LiveProjectSessions[string];

    focus.set(keyProjLive);
    liveSessions.set(keyProjLive, projectRef);
    const session = store.acquire(testChatId('chat_streaming'), keyProjLive);
    spyOnSend(session.stateActorRef, (event) => {
      heard.push(event);
    });
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    publishLogRows(store, testChatId('chat_streaming'), runningRows('run_streaming'));
    expect(store.getChatStatus(testChatId('chat_streaming'))).toBe('streaming');

    expect(heard.filter((event) => event['phase'] === 'failed')).toEqual([]);
    store.release(testChatId('chat_streaming'));
    liveSessions.set(keyProjLive, undefined);
  });
});

describe('ChatSessionStore', () => {
  beforeEach(() => {
    resetChatTurnServices();
  });

  afterEach(() => {
    for (const owner of turnOwners.splice(0)) {
      owner.stop();
    }
    resetChatTurnServices();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  describe('bounded inactive projection retention (D25)', () => {
    const completedRows = (text = 'Completed') => [
      ...runningRows(),
      logRow(2, {
        type: 'message.appended',
        message: { id: testMessageId('answer'), role: 'assistant', content: text },
      }),
      lifecycleRow(3, 'completed'),
    ];
    const retire = (store: StoreType, chatId: ChatId, options: { projectId?: WorkingCopyId; text?: string } = {}) => {
      const release = store.observe(chatId, options.projectId ?? keyProjectRetention);
      publishLogRows(store, chatId, completedRows(options.text));
      const projection = store.getProjection(chatId);
      expect(
        chunksOf(projection!.views['run_1']!.chunks).reduce(
          (length, chunk) => length + (chunk.type === 'text-delta' ? chunk.delta.length : 0),
          0,
        ),
      ).toBe((options.text ?? 'Completed').length);
      release();
      return projection;
    };

    it('evicts the oldest of five inactive projections and keeps a recently reopened projection warm', () => {
      const store = createStore();
      const projections = Array.from({ length: 5 }, (_, index) =>
        retire(store, testChatId(`retired_${String(index)}`)),
      );
      expect(store.getProjection(testChatId('retired_0'))).toBeUndefined();
      for (let index = 1; index < 5; index++) {
        expect(store.getProjection(testChatId(`retired_${String(index)}`))).toBe(projections[index]);
      }
      const release = store.observe(testChatId('retired_1'), keyProjectRetention);
      expect(store.getProjection(testChatId('retired_1'))).toBe(projections[1]);
      release();
      retire(store, testChatId('retired_5'));
      expect(store.getProjection(testChatId('retired_2'))).toBeUndefined();
      expect(store.getProjection(testChatId('retired_1'))).toBe(projections[1]);
    });

    it('bounds aggregate representation weight before reaching the entry limit', () => {
      const store = createStore();
      for (let index = 0; index < 3; index++) {
        retire(store, testChatId(`weighted_${String(index)}`), { text: 'x'.repeat(3 * 1024 * 1024) });
      }
      expect(store.getProjection(testChatId('weighted_0'))).toBeUndefined();
      expect(store.getProjection(testChatId('weighted_2'))).toBeDefined();
    });

    it('immediately evicts one oversized projection after its final observation releases', () => {
      const store = createStore();
      const release = store.observe(testChatId('oversized'), keyProjectRetention);
      publishLogRows(store, testChatId('oversized'), completedRows('x'.repeat(9 * 1024 * 1024)));
      expect(store.getProjection(testChatId('oversized'))).toBeDefined();
      release();
      expect(store.getProjection(testChatId('oversized'))).toBeUndefined();
    });

    it('preserves observed and mounted projections under pressure and retires after the final owner releases', () => {
      const store = createStore();
      const release = store.observe(testChatId('observed'), keyProjectRetention);
      publishLogRows(store, testChatId('observed'), completedRows());
      const observed = store.getProjection(testChatId('observed'));
      store.acquire(testChatId('mounted'), keyProjectRetention);
      publishLogRows(store, testChatId('mounted'), completedRows());
      const mounted = store.getProjection(testChatId('mounted'));
      for (let index = 0; index < 8; index++) {
        retire(store, testChatId(`pressure_${String(index)}`));
      }
      expect(store.getProjection(testChatId('observed'))).toBe(observed);
      expect(store.getProjection(testChatId('mounted'))).toBe(mounted);
      store.release(testChatId('mounted'));
      release();
      expect(store.getProjection(testChatId('mounted'))).toBe(mounted);
      expect(store.getProjection(testChatId('observed'))).toBe(observed);
      for (let index = 8; index < 12; index++) {
        retire(store, testChatId(`pressure_${String(index)}`));
      }
      expect(store.getProjection(testChatId('mounted'))).toBeUndefined();
      expect(store.getProjection(testChatId('observed'))).toBeUndefined();
    });

    it('keeps an admission-owned session and projection when its last view releases under pressure', async () => {
      const store = createStore();
      const session = store.acquire(testChatId('admitting_retention'), keyProjectRetention);
      publishLogRows(store, testChatId('admitting_retention'), []);
      startTurnOwner(store, keyProjectRetention);
      publishAdmission(
        { routeKey: keyProjectRetention, chatId: testChatId('admitting_retention') },
        async () => Promise.withResolvers<never>().promise,
      );
      void store.requestTurn(testChatId('admitting_retention'), { kind: 'regenerate' });
      await vi.waitFor(() => {
        expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
      });
      store.release(testChatId('admitting_retention'));
      for (let index = 0; index < 8; index++) {
        retire(store, testChatId(`admission_pressure_${String(index)}`));
      }
      expect(store.get(testChatId('admitting_retention'))).toBe(session);
      expect(store.getProjection(testChatId('admitting_retention'))).toBeDefined();
    });

    it('pins an in-flight background command through deletion without implicit cancellation', async () => {
      const store = createStore();
      const chatId = testChatId('background_retention');
      const projectId = keyProjectRetention;
      const message: MyUIMessage = {
        id: testMessageId('background_message'),
        role: 'user',
        parts: [{ type: 'text', text: 'Work' }],
      };
      const command: HostCommand = {
        type: 'start',
        commandId: testCommandId('background_command'),
        payload: {
          chatId,
          runId: testRunId('background_run'),
          message: { id: testMessageId(message.id), role: 'user', content: 'Work' },
          trigger: 'submit',
        },
      };
      const reply = Promise.withResolvers<CommandAnswer>();
      const hostCommand = vi.fn(async () => reply.promise);
      const unpublish = store.publishProjectHostConnector(projectId, async () =>
        mock<AgentHostClient>({
          catchUp: writerOwnedCatchUp,
          hostCommand,
          close: async () => undefined,
          subscribe: () => () => undefined,
          subscribeLive: () => () => undefined,
        }),
      );
      startTurnOwner(store, projectId);
      const session = store.acquire(chatId, projectId);
      publishLogRows(store, chatId, []);
      publishAdmission({ routeKey: projectId, chatId }, () => ({ kind: 'send', message, command }));
      const requested = store.requestTurn(chatId, { kind: 'send', message });
      await vi.waitFor(() => {
        expect(hostCommand).toHaveBeenCalledExactlyOnceWith(command);
      });
      store.release(chatId);
      await store.removeChat(projectId, chatId);
      for (let index = 0; index < 8; index++) {
        retire(store, testChatId(`background_pressure_${String(index)}`));
      }
      expect(store.get(chatId)).toBe(session);
      expect(store.getProjection(chatId)).toBeDefined();
      expect(hostCommand).toHaveBeenCalledOnce();
      reply.resolve({ commandId: command.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 0 });
      await requested;
      unpublish();
    });

    it('does not retain unowned incomplete or paused runs indefinitely', () => {
      const store = createStore();
      const releaseIncomplete = store.observe(testChatId('incomplete'), keyProjectRetention);
      publishLogPage(store, testChatId('incomplete'), runningRows(), { cursor: 0, endCursor: 3 });
      releaseIncomplete();
      expect(store.getProjection(testChatId('incomplete'))).toBeUndefined();
      const releasePaused = store.observe(testChatId('paused'), keyProjectRetention);
      publishLogRows(store, testChatId('paused'), [...runningRows(), lifecycleRow(2, 'paused')]);
      releasePaused();
      for (let index = 0; index < 5; index++) {
        retire(store, testChatId(`after_pause_${String(index)}`));
      }
      expect(store.getProjection(testChatId('paused'))).toBeUndefined();
    });

    it('requires fresh catchup after eviction and preserves projection topic subscribers', () => {
      const store = createStore();
      const notify = vi.fn();
      const unsubscribe = store.subscribeProjection(testChatId('evicted'), notify);
      retire(store, testChatId('evicted'));
      for (let index = 0; index < 4; index++) {
        retire(store, testChatId(`newer_${String(index)}`));
      }
      expect(store.getProjection(testChatId('evicted'))).toBeUndefined();
      notify.mockClear();
      const release = store.observe(testChatId('evicted'), keyProjectRetention);
      expect(store.getProjection(testChatId('evicted'))?.ledger.position.cursor).toBe(0);
      expect(store.historicalUsageReady(testChatId('evicted'), keyProjectRetention)).toBe(false);
      publishLogRows(store, testChatId('evicted'), completedRows('Fresh answer'));
      expect(notify).toHaveBeenCalled();
      expect(store.getProjection(testChatId('evicted'))?.ledger.position.cursor).toBe(4);
      release();
      unsubscribe();
    });

    it('removes a chat only from the working copy that deletes it (project identity W5, audit row 22)', async () => {
      const store = createStore();
      /* Two copies of one project hold the same chat ids: a delete in one never reaches the other's chat. */
      const release = store.observe(testChatId('shared_chat'), copyKept);
      publishLogRows(store, testChatId('shared_chat'), completedRows());
      await store.refreshRemoteSegments(testChatId('shared_chat'), copyKept);
      await store.removeChat('copy_deleting', testChatId('shared_chat'));
      publishLogRows(store, testChatId('shared_chat'), [logRow(4, { type: 'unrecognized.future-event' })], 4);
      expect(store.historicalUsageReady(testChatId('shared_chat'), copyKept)).toBe(true);
      release();
      const kept = retire(store, testChatId('retired_chat'), { projectId: copyKept });
      await store.removeChat('copy_deleting', testChatId('retired_chat'));
      expect(store.getProjection(testChatId('retired_chat'))).toBe(kept);
      await store.removeChat(copyKept, testChatId('retired_chat'));
      expect(store.getProjection(testChatId('retired_chat'))).toBeUndefined();
    });

    it('holds one session and one observation per working copy of a chat id (project identity W5, audit row 22)', async () => {
      const store = createStore();
      /* Two minted copies of one project hold the same chat ids, and both may be open in one tab at once. */
      const copyA = workingCopyIdSchema.parse('wc_copyalpha000000000000');
      const copyB = workingCopyIdSchema.parse('wc_copybravo000000000000');
      const inA = { routeKey: copyA, chatId: testChatId('shared_chat') };
      const inB = { routeKey: copyB, chatId: testChatId('shared_chat') };
      const releaseA = store.observe(testChatId('shared_chat'), copyA);
      const releaseB = store.observe(testChatId('shared_chat'), copyB);
      expect(store.observedChatIdsOf(copyA)).toEqual(['shared_chat']);
      expect(store.observedChatIdsOf(copyB)).toEqual(['shared_chat']);
      const answer = (text: string) =>
        ({ status: 'batch', cursor: 0, nextCursor: 4, endCursor: 4, events: completedRows(text) }) as const;
      store.receiveHostReadAnswer(inA, answer('In copy A'));
      store.receiveHostReadAnswer(inB, answer('In copy B'));
      const textOf = (copy: typeof inA) =>
        chunksOf(store.getProjection(copy)!.views['run_1']!.chunks)
          .map((chunk) => (chunk.type === 'text-delta' ? chunk.delta : ''))
          .join('');
      expect(textOf(inA)).toBe('In copy A');
      expect(textOf(inB)).toBe('In copy B');

      const sessionA = store.acquire(testChatId('shared_chat'), copyA);
      const sessionB = store.acquire(testChatId('shared_chat'), copyB);
      expect(sessionB).not.toBe(sessionA);
      expect(store.get(sessionA.key)).toBe(sessionA);
      expect(store.get(inB)).toBe(sessionB);
      /* A call that names only the chat addresses the copy the person opened last. */
      expect(store.get(testChatId('shared_chat'))).toBe(sessionB);

      store.release(sessionA.key);
      releaseA();
      expect(store.get(inA)).toBeUndefined();
      expect(store.get(inB)).toBe(sessionB);
      await store.removeChat(copyA, testChatId('shared_chat'));
      expect(store.get(inB)).toBe(sessionB);
      expect(textOf(inB)).toBe('In copy B');
      store.release(sessionB.key);
      releaseB();
    });

    it("keeps each working copy's turn admission and RPC ledger its own, and another copy's listeners when one copy releases the chat (project identity W8, audit row 22)", () => {
      const store = createStore();
      const copyA = workingCopyIdSchema.parse('wc_copyalpha000000000000');
      const copyB = workingCopyIdSchema.parse('wc_copybravo000000000000');
      const sessionA = store.acquire(testChatId('shared_chat'), copyA);
      const sessionB = store.acquire(testChatId('shared_chat'), copyB);
      const listener = vi.fn();
      const unsubscribe = store.subscribeChat(testChatId('shared_chat'), listener);
      const admitA = vi.fn<ChatTurnAdmit>();
      const admitB = vi.fn<ChatTurnAdmit>();
      publishChatTurnAdmission(sessionA.key, admitA);
      publishChatTurnAdmission(sessionB.key, admitB);
      recordRpcOutcome(sessionA.key, testToolCallId('call_shared'), { kind: 'success', output: 'copy A' });
      recordRpcOutcome(sessionB.key, testToolCallId('call_shared'), { kind: 'success', output: 'kept' });
      /* Each copy's chat is admitted, and its settled RPCs read, by its own key. */
      expect(chatTurnAdmit(sessionA.key)).toBe(admitA);
      expect(chatTurnAdmit(sessionB.key)).toBe(admitB);

      store.release(sessionA.key);
      expect(store.get(sessionA.key)).toBeUndefined();
      expect(chatTurnAdmit(sessionA.key)).toBeUndefined();
      expect(getRpcOutcome(sessionA.key, testToolCallId('call_shared'))).toBeUndefined();
      /* Copy B's chat is still open: its admission, its settled RPCs and its listeners are its own to lose. */
      expect(chatTurnAdmit(sessionB.key)).toBe(admitB);
      expect(getRpcOutcome(sessionB.key, testToolCallId('call_shared'))).toEqual({ kind: 'success', output: 'kept' });
      store.noteCreatedEmpty(copyB, testChatId('shared_chat'));
      expect(listener).toHaveBeenCalledOnce();

      store.release(sessionB.key);
      expect(chatTurnAdmit(sessionB.key)).toBeUndefined();
      expect(getRpcOutcome(sessionB.key, testToolCallId('call_shared'))).toBeUndefined();
      unsubscribe();
    });

    it('keeps the listeners of a working copy that only observes the chat when another copy releases it (project identity W5, audit row 22)', () => {
      const store = createStore();
      const copyA = workingCopyIdSchema.parse('wc_copyalpha000000000000');
      const copyB = workingCopyIdSchema.parse('wc_copybravo000000000000');
      const sessionA = store.acquire(testChatId('shared_chat'), copyA);
      const releaseB = store.observe(testChatId('shared_chat'), copyB);
      const listener = vi.fn();
      const unsubscribe = store.subscribeChat(testChatId('shared_chat'), listener);

      store.release(sessionA.key);
      /* Copy B's sidebar row still reads the chat; once B opens it, its change reaches the same listener. */
      const sessionB = store.acquire(testChatId('shared_chat'), copyB);
      listener.mockClear();
      store.noteCreatedEmpty(copyB, testChatId('shared_chat'));
      expect(listener).toHaveBeenCalledOnce();
      store.release(sessionB.key);
      releaseB();
      unsubscribe();
    });

    it('addresses a chat named without its copy to the copy whose session, else observation, else projection came last (project identity W5, audit row 22)', () => {
      const store = createStore();
      const textOf = (projection: ChatProjection | undefined) =>
        chunksOf(projection!.views['run_1']!.chunks)
          .map((chunk) => (chunk.type === 'text-delta' ? chunk.delta : ''))
          .join('');
      const answer = (text: string) =>
        ({ status: 'batch', cursor: 0, nextCursor: 4, endCursor: 4, events: completedRows(text) }) as const;
      /* A projection alone (copy C, retired last) yields to an observation (copy B), which yields to a session (copy A). */
      const sessionA = store.acquire(testChatId('shared_chat'), copySession);
      store.receiveHostReadAnswer(sessionA.key, answer('Session'));
      const releaseB = store.observe(testChatId('shared_chat'), copyObserved);
      store.receiveHostReadAnswer({ routeKey: copyObserved, chatId: testChatId('shared_chat') }, answer('Observed'));
      const releaseC = store.observe(testChatId('shared_chat'), copyRetired);
      store.receiveHostReadAnswer({ routeKey: copyRetired, chatId: testChatId('shared_chat') }, answer('Retired'));
      releaseC();
      expect(textOf(store.getProjection(testChatId('shared_chat')))).toBe('Session');
      store.release(sessionA.key);
      expect(textOf(store.getProjection(testChatId('shared_chat')))).toBe('Observed');
      releaseB();
      expect(textOf(store.getProjection(testChatId('shared_chat')))).toBe('Retired');
    });

    it('purges deleted inactive chats and projects without removing another project', async () => {
      const store = createStore();
      retire(store, testChatId('deleted_chat'));
      await store.removeChat(keyProjectRetention, testChatId('deleted_chat'));
      expect(store.getProjection(testChatId('deleted_chat'))).toBeUndefined();
      retire(store, testChatId('deleted_project_chat'), { projectId: deletedProject });
      const kept = retire(store, testChatId('kept_project_chat'), {
        projectId: exampleId(workingCopyIdSchema, 'kept_project'),
      });
      await store.removeProject(deletedProject);
      expect(store.getProjection(testChatId('deleted_project_chat'))).toBeUndefined();
      expect(store.getProjection(testChatId('kept_project_chat'))).toBe(kept);
    });

    it('keeps deletion ineligible through delayed answers but permits a fresh same-id actor after release', async () => {
      const store = createStore();
      const release = store.observe(testChatId('deleted_owned'), keyProjectRetention);
      publishLogRows(store, testChatId('deleted_owned'), completedRows());
      await store.refreshRemoteSegments(testChatId('deleted_owned'), keyProjectRetention);
      expect(store.historicalUsageReady(testChatId('deleted_owned'), keyProjectRetention)).toBe(true);
      await store.removeChat(keyProjectRetention, testChatId('deleted_owned'));
      publishLogRows(store, testChatId('deleted_owned'), [logRow(4, { type: 'unrecognized.future-event' })], 4);
      expect(store.historicalUsageReady(testChatId('deleted_owned'), keyProjectRetention)).toBe(false);
      await expect(store.getHistoricalUsage(testChatId('deleted_owned'))).rejects.toThrow(/superseded/iu);
      release();
      expect(store.getProjection(testChatId('deleted_owned'))).toBeUndefined();
      const releaseFresh = store.observe(testChatId('deleted_owned'), keyProjectRetention);
      publishLogRows(store, testChatId('deleted_owned'), completedRows('Newly created chat'));
      await store.refreshRemoteSegments(testChatId('deleted_owned'), keyProjectRetention);
      expect(store.historicalUsageReady(testChatId('deleted_owned'), keyProjectRetention)).toBe(true);
      await expect(store.getHistoricalUsage(testChatId('deleted_owned'))).resolves.toBeDefined();
      releaseFresh();
      expect(store.getProjection(testChatId('deleted_owned'))).toBeDefined();
    });

    it('refuses delayed validated attachment eligibility after deletion of an observed actor', async () => {
      const store = createStore();
      const chatId = testChatId('deleted_capture');
      const validation = Promise.withResolvers<void>();
      const pageSent = Promise.withResolvers<void>();
      const rows = completedRows();
      const catchUp = async function* (): AsyncIterable<CatchUpFrame> {
        yield {
          type: 'page',
          answer: {
            status: 'batch',
            chatId,
            sourceGeneration: 'deleted-capture-source',
            cursor: 0,
            nextCursor: rows.length,
            endCursor: rows.length,
            facts: rows.map((row) => compactRow(row)),
          },
        };
        pageSent.resolve();
        await validation.promise;
        yield {
          type: 'validated',
          health: { historyIntact: true, newerHistory: false, quarantined: false },
          position: {
            cursor: rows.length,
            sourceGeneration: 'deleted-capture-source',
            last: { leaderEpoch: 'g1', sequence: 3 },
          },
          observedEndCursor: rows.length,
        };
      };
      const subscribe = vi.fn<AgentHostClient['subscribe']>(() => () => undefined);
      const unpublish = store.publishProjectHostConnector(keyProjectRetention, async () => ({
        catchUp,
        subscribe,
        read: vi.fn<AgentHostClient['read']>(),
        hostCommand: vi.fn<AgentHostClient['hostCommand']>(),
        close: async () => undefined,
      }));
      const release = store.observe(chatId, keyProjectRetention);
      try {
        await pageSent.promise;
        await store.removeChat(keyProjectRetention, chatId);
        validation.resolve();
        await vi.waitFor(() => {
          expect(subscribe).toHaveBeenCalledOnce();
        });
        expect(store.getAttachmentStatus(chatId)).not.toBe('attached');
        expect(store.historicalUsageReady(chatId, keyProjectRetention)).toBe(false);
        await expect(store.getHistoricalUsage(chatId)).rejects.toThrow(/superseded/iu);
      } finally {
        validation.resolve();
        release();
        unpublish();
      }
      expect(store.getProjection(chatId)).toBeUndefined();
    });

    it('should answer usage from the fold as of its call, and a reacquired chat from its own log (T3)', async () => {
      const store = createStore();
      const release = store.observe(testChatId('usage_replaced'), keyProjectRetention);
      publishLogRows(store, testChatId('usage_replaced'), completedRows('Old answer'));
      const oldSummary = await store.getHistoricalUsage(testChatId('usage_replaced'));
      release();
      const releaseCurrent = store.observe(testChatId('usage_replaced'), keyProjectRetention);
      publishLogRows(store, testChatId('usage_replaced'), [logRow(4, { type: 'unrecognized.future-event' })], 4);
      const summary = await store.getHistoricalUsage(testChatId('usage_replaced'));
      expect(summary).toEqual(oldSummary);
      expect(await store.getHistoricalUsage(testChatId('usage_replaced'))).toBe(summary);
      releaseCurrent();
    });

    it('should refuse usage once its observed chat is deleted', async () => {
      const store = createStore();
      const release = store.observe(testChatId('usage_deleted'), keyProjectRetention);
      publishLogRows(store, testChatId('usage_deleted'), completedRows());
      await expect(store.getHistoricalUsage(testChatId('usage_deleted'))).resolves.toMatchObject({ parts: 0 });
      await store.removeChat(keyProjectRetention, testChatId('usage_deleted'));
      await expect(store.getHistoricalUsage(testChatId('usage_deleted'))).rejects.toThrow(/superseded/iu);
      release();
      expect(store.getProjection(testChatId('usage_deleted'))).toBeUndefined();
    });
  });

  it('refreshes the presented middle assistant after a durable envelope correction with unchanged transcript edges', async () => {
    const store = createStore();
    const chatId = testChatId('chat_middle_correction');
    const session = store.acquire(chatId, projectMiddleCorrection);
    try {
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      const rows = ['first', 'middle', 'last'].flatMap((name, index) => {
        const sequence = index * 4;
        const runId = `run_${name}`;
        return [
          lifecycleRow(sequence, 'admitted', runId),
          logRow(sequence + 1, {
            runId,
            type: 'message.appended',
            message: { id: testMessageId(`user_${name}`), role: 'user', content: `Question ${name}` },
          }),
          logRow(sequence + 2, {
            runId,
            type: 'message.appended',
            message: { id: testMessageId(`assistant_${name}`), role: 'assistant', content: `Answer ${name}` },
          }),
          lifecycleRow(sequence + 3, 'completed', runId),
        ];
      });
      publishLogRows(store, chatId, rows);
      await store.preparePresentation(chatId, new AbortController().signal);
      const original = session.messages;
      expect(original.map((message) => message.role)).toEqual([
        'user',
        'assistant',
        'user',
        'assistant',
        'user',
        'assistant',
      ]);
      const middleId = original[3]!.id;
      const before = store.getMessagePresentation(chatId);
      expect(before.messagesById.get(middleId)?.parts).toContainEqual(
        expect.objectContaining({ type: 'text', text: 'Answer middle' }),
      );

      publishLogRows(
        store,
        chatId,
        [
          logRow(12, {
            runId: 'run_middle',
            type: 'message.envelope-replaced',
            messageId: testMessageId('assistant_middle'),
            replacement: {
              id: testMessageId('assistant_middle'),
              role: 'assistant',
              content: 'Corrected durable answer',
            },
          }),
        ],
        12,
      );
      await store.preparePresentation(chatId, new AbortController().signal);
      /* The correction shows with the next transcript announcement (D-UI-10). */
      await vi.waitFor(() => {
        expect(session.messages).not.toBe(original);
      });

      expect(session.messages).toHaveLength(original.length);
      expect(session.messages[0]).toBe(original[0]);
      expect(session.messages.at(-1)).toBe(original.at(-1));
      expect(session.messages.find((message) => message.id === middleId)?.parts).toContainEqual(
        expect.objectContaining({ type: 'text', text: 'Corrected durable answer' }),
      );
      const after = store.getMessagePresentation(chatId);
      expect(after.messagesById.get(middleId)?.parts).toContainEqual(
        expect.objectContaining({ type: 'text', text: 'Corrected durable answer' }),
      );
      expect(after.order).toEqual(before.order);
      expect(after.groups).toEqual(before.groups);
    } finally {
      store.release(chatId);
    }
  });

  /* T2: the displayed transcript is the fold, which never mutates a message and shares each unchanged one, so these
   * rows moved from the SDK array to the store's pure index. The SDK array's per-token read bound is replaced by the
   * fold's counted cost acceptance; the part-identity rows moved to `chat-projection.transcript.test.ts`. */
  it('keeps structural and command selections stable across a long text-only stream', () => {
    let messages: MyUIMessage[] = Array.from(
      { length: 1000 },
      (_, index): MyUIMessage => ({
        id: `message-${String(index)}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        parts: [{ type: 'text', text: 'first' }],
      }),
    );
    const before = presentMessages(messages);
    let presented = before;
    const replaceTail = (parts: MyUIMessage['parts']): void => {
      const tail = messages.at(-1);
      if (tail === undefined) {
        throw new Error('Missing transcript tail');
      }
      messages = [...messages.slice(0, -1), { ...tail, parts }];
      presented = presentMessages(messages, presented);
    };
    replaceTail([{ type: 'text', text: 'next token' }]);
    expect(presented.order).toBe(before.order);
    expect(presented.groups).toBe(before.groups);
    expect(presented.agentInvocations).toBe(before.agentInvocations);

    const acp = (name: string): MyUIMessage['parts'][number] => ({
      type: 'data-acp-session',
      data: {
        type: 'acp-session',
        id: 'session-1',
        agentId: 'codex',
        commands: [{ name, description: '' }],
        configOptions: [],
      },
    });
    replaceTail([acp('help')]);
    expect(presented.agentInvocations).toBe('/help');
    replaceTail([acp('next')]);
    expect(presented.agentInvocations).toBe('/next');

    messages = [
      ...messages,
      { id: testMessageId('new-user'), role: 'user', parts: [{ type: 'text', text: 'next turn' }] },
    ];
    const appended = presentMessages(messages, presented);
    expect(appended.order.at(-1)).toBe('new-user');
    expect(appended.groups.at(-1)?.messageIds).toEqual(['new-user']);
  });

  it('derives funded operation IDs and tokens from a foreign accepted host log', async () => {
    const client = createMemoryClient();
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(createStubDeps(client));
    const unobserve = store.observe(testChatId('chat_usage'), project1);
    const rows = [
      ...runningRows(),
      logRow(2, {
        type: 'message.appended',
        message: {
          id: testMessageId('assistant-usage'),
          role: 'assistant',
          content: [{ type: 'text', text: 'Done' }],
          metadata: {
            model: 'test-model',
            usage: {
              input: 12,
              output: 7,
              cacheRead: 3,
              cacheWrite: 2,
              totalTokens: 24,
              cost: { input: 0.12, output: 0.07, cacheRead: 0.03, cacheWrite: 0.02, total: 0.24 },
            },
            tauInternal: {
              kind: 'billing-invocation',
              operationId: 'operation-1',
              attemptId: 'attempt-1',
              status: 'terminal',
            },
          },
        },
      }),
      lifecycleRow(3, 'completed'),
    ];
    client.files.set(
      `/projects/${project1}/.tau/chats/chat_usage/events/foreign.jsonl`,
      new TextEncoder().encode(`${rows.map((row) => JSON.stringify(row)).join('\n')}\n`),
    );
    expect(store.historicalUsageReady(testChatId('chat_usage'), project1)).toBe(false);
    publishLogRows(store, testChatId('chat_usage'), []);
    await store.refreshRemoteSegments(testChatId('chat_usage'), project1);
    expect(store.historicalUsageReady(testChatId('chat_usage'), project1)).toBe(true);
    expect(
      chunksOf(store.getProjection(testChatId('chat_usage'))?.remote?.views['run_1']?.chunks).map(
        (chunk) => chunk.type,
      ),
    ).toContain('data-usage');
    const first = await store.getHistoricalUsage(testChatId('chat_usage'));
    expect(first).toMatchObject({
      operationIds: ['operation-1'],
      inputTokens: 12,
      outputTokens: 7,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
      parts: 1,
    });
    const priorProjection = store.getProjection(testChatId('chat_usage'));
    publishLogRows(store, testChatId('chat_usage'), [logRow(0, { type: 'unrecognized.future-event' })]);
    expect(store.getProjection(testChatId('chat_usage'))).not.toBe(priorProjection);
    expect(await store.getHistoricalUsage(testChatId('chat_usage'))).toBe(first);
    unobserve();
  });

  it('routes accepted user activity through the current dependency set', async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    const deps = createStubDeps();
    store.setDependencies(deps);

    const unobserve = store.observe(testChatId('chat_activity'), projActivity);

    await store.touchChatRecency(testChatId('chat_activity'), 123);

    /* Through the writes of the working copy the chat is observed in (project identity W3, audit row 24). */
    expect(deps.chatRecordsOf).toHaveBeenCalledWith(projActivity);
    expect(deps.touchChatRecency).toHaveBeenCalledWith('chat_activity', 123);
    unobserve();
  });

  /* Recency is touched fire-and-forget on every taken gesture: a write that fails is reported, never left unhandled. */
  it('reports a recency touch that fails rather than rejecting its fire-and-forget callers', async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    const deps = createStubDeps();
    deps.touchChatRecency.mockRejectedValue(new Error('storage offline'));
    store.setDependencies(deps);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const unobserve = store.observe(testChatId('chat_activity'), projActivity);

    await expect(store.touchChatRecency(testChatId('chat_activity'), 123)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      '[ChatSessionStore] chat recency could not be recorded',
      'chat_activity',
      expect.objectContaining({ message: 'storage offline' }),
    );
    unobserve();
    warn.mockRestore();
  });

  it('touches no chat it does not hold open or observed: a chat is never looked up by its id alone', async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    const deps = createStubDeps();
    store.setDependencies(deps);

    await expect(store.touchChatRecency(testChatId('chat_elsewhere'), 123)).resolves.toBeUndefined();
    await expect(store.getChatHostSettings(testChatId('chat_elsewhere'))).resolves.toBeUndefined();

    expect(deps.chatRecordsOf).not.toHaveBeenCalled();
    expect(deps.touchChatRecency).not.toHaveBeenCalled();
    expect(deps.getChat).not.toHaveBeenCalled();
  });

  it('acknowledges foreign watches before reading and fences a held read across a burst and final release', async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    const client = createMemoryClient();
    const path = `/projects/${projectKey}/.tau/chats/chat_foreign/events/peer.jsonl`;
    const bytes = (text: string): Uint8Array<ArrayBuffer> => {
      const message = { id: testMessageId('user'), role: 'user', content: text };
      return new TextEncoder().encode(
        [
          {
            ...lifecycleRow(0, 'admitted'),
            admission: { kind: 'tau', turnId: message.id, message },
          },
          lifecycleRow(1, 'running'),
          lifecycleRow(2, 'completed'),
        ]
          .map((row) => JSON.stringify(row))
          .join('\n'),
      );
    };
    client.files.set(path, bytes('Old input'));
    const ready = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const held = Promise.withResolvers<Uint8Array<ArrayBuffer>>();
    const readFile = client.readFile.bind(client);
    let first = true;
    client.readFile = vi.fn(async (selected: string) => {
      if (first && selected === path) {
        first = false;
        return held.promise;
      }
      return readFile(selected);
    });
    let listener: ((event: WatchEvent) => void) | undefined;
    const dispose = vi.fn(() => {
      closed.resolve();
    });
    const watchRecordFile = vi.fn((_directory: string, callback: (event: WatchEvent) => void) => {
      listener = callback;
      return { ready: ready.promise, closed: closed.promise, dispose };
    });
    store.setDependencies({ ...createStubDeps(client), watchRecordFile });
    const published: string[] = [];
    const unsubscribe = store.subscribeProjection(testChatId('chat_foreign'), () => {
      const part = store.getProjection(testChatId('chat_foreign'))?.remote?.views['run_1']?.user?.parts[0];
      if (part?.type === 'text') {
        published.push(part.text);
      }
    });
    const release = store.observe(testChatId('chat_foreign'), projectKey);
    await settle();
    expect(client.readFile).not.toHaveBeenCalled();
    ready.resolve();
    await vi.waitFor(() => {
      expect(client.readFile).toHaveBeenCalledOnce();
    });
    client.files.set(path, bytes('Current input'));
    // Deliver separate microtasks while the first read remains held.
    const deliverChangeAfter = async (previous: Promise<void>): Promise<void> => {
      await previous;
      listener?.({
        type: 'change',
        path: '.tau/chats/chat_foreign/events/peer.jsonl',
      });
    };
    let burst = Promise.resolve();
    for (let index = 0; index < 100; index++) {
      burst = deliverChangeAfter(burst);
    }
    await burst;
    held.resolve(bytes('Old input'));
    await vi.waitFor(() => {
      expect(published).toEqual(['Current input']);
    });
    expect(client.readFile).toHaveBeenCalledTimes(2);
    release();
    expect(dispose).toHaveBeenCalledOnce();
    listener?.({ type: 'reset' });
    await settle();
    expect(client.readFile).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it.each([
    ['a summary of an ancestor', { type: 'change', path: '.tau/chats' }, 2],
    ['a summary of the project root', { type: 'change', path: '' }, 2],
    ['a deletion of an ancestor', { type: 'delete', path: '.tau' }, 2],
    ['a summary of a sibling chat', { type: 'change', path: '.tau/chats/chat_other' }, 1],
    ['a summary of a sibling whose name shares a prefix', { type: 'change', path: '.tau/chat' }, 1],
  ] satisfies Array<[string, WatchEvent, number]>)(
    'refolds a foreign segment directory on %s',
    async (_case, event, reads) => {
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const client = createMemoryClient();
      client.files.set(
        `/projects/${projectKey}/.tau/chats/chat_foreign/events/peer.jsonl`,
        new TextEncoder().encode(JSON.stringify(lifecycleRow(0, 'running'))),
      );
      const readFile = vi.spyOn(client, 'readFile');
      let listener: ((event: WatchEvent) => void) | undefined;
      store.setDependencies({
        ...createStubDeps(client),
        watchRecordFile: (_directory, callback) => {
          listener = callback;
          return {
            ready: Promise.resolve(),
            closed: new Promise<void>(() => {
              /* Owner-controlled watch. */
            }),
            dispose: vi.fn(),
          };
        },
      });
      const release = store.observe(testChatId('chat_foreign'), projectKey);
      try {
        await vi.waitFor(() => {
          expect(readFile).toHaveBeenCalledOnce();
        });
        listener?.(event);
        await settle();
        await vi.waitFor(() => {
          expect(readFile).toHaveBeenCalledTimes(reads);
        });
        await settle();
        expect(readFile).toHaveBeenCalledTimes(reads);
      } finally {
        release();
      }
    },
  );

  it('updates the active tool name from the log when counts stay unchanged (PV-S7)', () => {
    const store = createStore();
    store.acquire(testChatId('chat_tool_name'), project1);
    /* The machine keeps no tool copy (turn reduction TD1): the row reads the tools from the log, as the sidebar does. */
    const tools = () => selectToolsInFlight(store.getProjection(testChatId('chat_tool_name'))!);
    const toolRow = (sequence: number, message: Readonly<{ role: string; toolCallId: string; toolName: string }>) =>
      logRow(sequence, {
        type: 'message.appended',
        message: {
          id: `m${String(sequence)}`,
          content: {},
          ...message,
          ...(message.role === 'tool-output' ? { isError: false } : {}),
        },
      });

    publishLogRows(store, testChatId('chat_tool_name'), [
      ...runningRows(),
      toolRow(2, { role: 'tool-input', toolCallId: testToolCallId('tool_1'), toolName: 'search' }),
    ]);
    expect(tools()).toEqual({ count: 1, toolName: 'search' });

    publishLogRows(
      store,
      testChatId('chat_tool_name'),
      [
        toolRow(3, { role: 'tool-output', toolCallId: testToolCallId('tool_1'), toolName: 'search' }),
        toolRow(4, { role: 'tool-input', toolCallId: testToolCallId('tool_2'), toolName: 'edit_file' }),
      ],
      3,
    );
    expect(tools()).toEqual({ count: 1, toolName: 'edit_file' });
    store.release(testChatId('chat_tool_name'));
  });

  /* Rewritten for W7: the store's unread decision is written to the project's
   * unread record (D9) instead of `setChatUnreadState`, which is gone. Each row
   * keeps its original trigger and asserts the record on disk. */
  /* PV-S8: unread is derived. A chat is unread while its log's newest attention row (a run that completed or failed, or
   * an interrupt it opened) is not the row its read receipt names; the store writes a receipt only when the person
   * sees the chat. Nothing is written to say a chat is unread. */
  describe('unread lifecycle (PV-S8)', () => {
    const projectId = routeKeyFixture('proj_unread');
    const unreadPath = `/.tau/composers/chats/${projectId}/unread.json`;
    const storeInProject = (): { store: StoreType; deps: StubDeps } => {
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockImplementation(async (chatId) => chatRow(chatId, projectId));
      store.setDependencies(deps);
      return { store, deps };
    };
    const ended = (store: StoreType, chatId: ChatId, state: string): void => {
      publishLogRows(store, chatId, [...runningRows(), lifecycleRow(2, state)]);
    };
    const requested = logRow(2, {
      type: 'interrupt.recorded',
      interruptId: 'i1',
      phase: 'requested',
      reason: 'approval',
    });

    it('marks an unattended run that completed or failed, and never one the person cancelled', async () => {
      const { store, deps } = storeInProject();
      for (const chatId of [testChatId('chat_success'), testChatId('chat_error'), testChatId('chat_cancelled')]) {
        store.acquire(chatId, projectId);
      }

      ended(store, testChatId('chat_success'), 'completed');
      ended(store, testChatId('chat_error'), 'failed');
      ended(store, testChatId('chat_cancelled'), 'cancelled');

      expect(store.isUnread(testChatId('chat_success'))).toBe(true);
      expect(store.isUnread(testChatId('chat_error'))).toBe(true);
      expect(store.isUnread(testChatId('chat_cancelled'))).toBe(false);
      await settle();
      /* Unread is an answer, not a record: nothing is written until the person sees a chat. */
      expect(deps.client.json(unreadPath)).toBeUndefined();
    });

    it('marks an interrupt opened while the person is away', () => {
      const { store } = storeInProject();
      store.acquire(testChatId('chat_approval'), projectId);

      publishLogRows(store, testChatId('chat_approval'), [...runningRows(), requested]);

      expect(store.isUnread(testChatId('chat_approval'))).toBe(true);
    });

    /* L3 D1: an empty resume appends no row, and a store that marked unread on a request's end marked a chat nothing
     * ran in. No SDK request exists since T4; the replayed end alone is the case. */
    it('never marks unread for an empty resume', async () => {
      const { store } = storeInProject();
      store.acquire(testChatId('chat_opened'), projectId);
      store.focusChat(projectId, testChatId('chat_opened'));
      ended(store, testChatId('chat_opened'), 'completed');
      expect(store.isUnread(testChatId('chat_opened'))).toBe(false);
      store.focusChat(projectId, testChatId('chat_next'));
      store.blurChat(projectId, testChatId('chat_opened'));

      /* The resume replays the rows the projection already holds. */
      ended(store, testChatId('chat_opened'), 'completed');
      await settle();

      expect(store.isUnread(testChatId('chat_opened'))).toBe(false);
    });

    it('reads a chat the person is looking at through each new attention row, writing that row as its receipt', async () => {
      const { store, deps } = storeInProject();
      store.acquire(testChatId('chat_active'), projectId);
      store.focusChat(projectId, testChatId('chat_active'));

      publishLogRows(store, testChatId('chat_active'), [...runningRows(), requested]);
      publishLogRows(store, testChatId('chat_active'), [lifecycleRow(3, 'completed')], 3);

      expect(store.isUnread(testChatId('chat_active'))).toBe(false);
      await vi.waitFor(() => {
        expect(deps.client.json(unreadPath)).toEqual({
          version: 1,
          readThrough: { chat_active: { leaderEpoch: 'g1', sequence: 3 } },
        });
      });
    });

    it('reads a chat through its attention rows only in the working copy the person is looking at (project identity W5, audit row 22)', async () => {
      const { store, deps } = storeInProject();
      /* Two copies of one project hold the same chat id; the person looks at copy A's. */
      const copyB = routeKeyFixture('project_unread_other_copy');
      const inB = { routeKey: copyB, chatId: testChatId('chat_shared') };
      const sessionA = store.acquire(testChatId('chat_shared'), projectId);
      const sessionB = store.acquire(testChatId('chat_shared'), copyB);
      store.focusChat(projectId, testChatId('chat_shared'));

      publishLogRows(store, inB, [...runningRows(), requested]);
      publishLogRows(store, inB, [lifecycleRow(3, 'completed')], 3);

      expect(store.isUnread(inB)).toBe(true);
      await settle();
      expect(deps.client.json(`/.tau/composers/chats/${copyB}/unread.json`)).toBeUndefined();
      store.release(sessionB.key);
      store.release(sessionA.key);
    });

    it("keeps a copy's chat attended when the other copy's same chat id loses focus after it (project identity W5, audit row 22)", () => {
      const { store } = storeInProject();
      /* Focus moves from copy A's chat to copy B's chat of the same id; A's blur arrives after B's focus. */
      const copyB = routeKeyFixture('project_focus_other_copy');
      const inB = { routeKey: copyB, chatId: testChatId('chat_shared') };
      const sessionA = store.acquire(testChatId('chat_shared'), projectId);
      const sessionB = store.acquire(testChatId('chat_shared'), copyB);
      store.focusChat(projectId, testChatId('chat_shared'));
      store.focusChat(copyB, testChatId('chat_shared'));
      store.blurChat(projectId, testChatId('chat_shared'));

      publishLogRows(store, inB, [...runningRows(), lifecycleRow(2, 'completed')]);

      expect(store.isUnread(inB)).toBe(false);
      store.release(sessionB.key);
      store.release(sessionA.key);
    });

    /* R3: every sidebar row holds a view of its chat, so a view alone is not the person reading it. */
    it('should mark a chat that finishes while another chat is focused in an active document', () => {
      const { store } = storeInProject();
      store.acquire(testChatId('chat_listed'), projectId);
      store.acquire(testChatId('chat_focused'), projectId);
      store.focusChat(projectId, testChatId('chat_focused'));

      ended(store, testChatId('chat_listed'), 'completed');

      expect(store.isUnread(testChatId('chat_listed'))).toBe(true);
    });

    /* D-UI-06: a sidebar row observes its chat's log and never acquires it, so a chat the person is not in is answered
     * from its observation: its project's record, its log's newest attention row and its receipt. */
    it('answers unread for a chat the sidebar only observes', async () => {
      const { store, deps } = storeInProject();
      await deps.client.writeFile(
        unreadPath,
        new TextEncoder().encode(JSON.stringify({ version: 1, unread: { chat_marked: true } })),
      );
      // The focused chat's hook opens the project's record (`useFocusedChatReadState`).
      store.unreadRecordRef(projectId);
      const unobserveListed = store.observe(testChatId('chat_listed'), projectId);
      const unobserveMarked = store.observe(testChatId('chat_marked'), projectId);
      await vi.waitFor(() => {
        expect(store.hasUnreadMark(testChatId('chat_marked'))).toBe(true);
      });
      expect(store.isUnread(testChatId('chat_marked'))).toBe(true);

      ended(store, testChatId('chat_listed'), 'completed');

      expect(store.isUnread(testChatId('chat_listed'))).toBe(true);
      unobserveListed();
      unobserveMarked();
    });

    it('marks a run that ends while its focused view is hidden, and clears it when the person looks', async () => {
      vi.stubGlobal('document', { visibilityState: 'hidden', hasFocus: () => false });
      const { store, deps } = storeInProject();
      store.acquire(testChatId('chat_hidden'), projectId);
      store.focusChat(projectId, testChatId('chat_hidden'));

      ended(store, testChatId('chat_hidden'), 'completed');
      expect(store.isUnread(testChatId('chat_hidden'))).toBe(true);

      store.markViewed(testChatId('chat_hidden'));
      expect(store.isUnread(testChatId('chat_hidden'))).toBe(false);
      await vi.waitFor(() => {
        expect(deps.client.json(unreadPath)).toEqual({
          version: 1,
          readThrough: { chat_hidden: { leaderEpoch: 'g1', sequence: 2 } },
        });
      });
      /* A newer attention row is unread again: the receipt names the row the person saw. */
      publishLogRows(
        store,
        testChatId('chat_hidden'),
        [
          lifecycleRow(3, 'admitted', testRunId('run_2')),
          lifecycleRow(4, 'running', testRunId('run_2')),
          lifecycleRow(5, 'completed', testRunId('run_2')),
        ],
        3,
      );
      expect(store.isUnread(testChatId('chat_hidden'))).toBe(true);
    });
  });

  // ===========================================================================
  // acquire / release refcounting
  // ===========================================================================

  describe('acquire / release', () => {
    /*
     * T3-D2. Disposing a chat mid-admission stopped its actor, then deleted the
     * turn-service registries the abandoned admission's own release reads —
     * with `?.`, so the release was a silent no-op and the checkout's lease
     * stayed `admitted` forever. `drop` then refuses every later turn's release
     * and the chat cannot run again until reload. An actor that is admitting a
     * turn is a reference on the session, as the hold of a dispatched turn is.
     */
    it('should not dispose a chat whose turn owner is still admitting', async () => {
      const store = createStore();
      store.acquire(testChatId('chat_dispose_admitting'), keyResourceDisposeAdmitting);
      publishLogRows(store, testChatId('chat_dispose_admitting'), []);
      startTurnOwner(store, keyResourceDisposeAdmitting);
      publishChatTurnAdmission(
        { routeKey: keyResourceDisposeAdmitting, chatId: testChatId('chat_dispose_admitting') },
        async () =>
          new Promise<never>(() => {
            /* Never answers: the admission is in flight for the whole row. */
          }),
      );

      void store.requestTurn(testChatId('chat_dispose_admitting'), { kind: 'regenerate' });
      await vi.waitFor(() => {
        expect(
          store.get(testChatId('chat_dispose_admitting'))?.stateActorRef.getSnapshot().matches({ run: 'admitting' }),
        ).toBe(true);
      });

      store.release(testChatId('chat_dispose_admitting'));

      expect(store.list()).toContain('chat_dispose_admitting');
    });

    /*
     * T3-D11 said an actor stopped mid-admission never emits again, so the composer's editable lock never settled.
     * The project session no longer owns the chat (PV-S5): stopping it leaves the chat's root admitting, and the
     * admission's answer is what releases the composer. The store never stops a root that is admitting.
     */
    it('keeps a turn admitting when its project session stops, since the store owns the chat (PV-S5)', async () => {
      const store = createStore();
      store.acquire(testChatId('chat_stopped_admitting'), keyResourceStoppedAdmitting);
      publishLogRows(store, testChatId('chat_stopped_admitting'), []);
      startTurnOwner(store, keyResourceStoppedAdmitting);
      const owner = turnOwners.at(-1)!;
      const admission = Promise.withResolvers<ChatRequest>();
      publishAdmission(
        { routeKey: keyResourceStoppedAdmitting, chatId: testChatId('chat_stopped_admitting') },
        async () => admission.promise,
      );
      const root = store.get(testChatId('chat_stopped_admitting'))!.stateActorRef;

      const requested = store.requestTurn(testChatId('chat_stopped_admitting'), { kind: 'regenerate' });
      await vi.waitFor(() => {
        expect(root.getSnapshot().matches({ run: 'admitting' })).toBe(true);
      });

      // The idle policy stops the project session; the chat's root is the store's.
      owner.stop();
      expect(root.getSnapshot().status).toBe('active');

      admission.resolve({ kind: 'regenerate' });
      await expect(requested).resolves.toBeUndefined();
      expect(root.getSnapshot().matches({ run: 'admitting' })).toBe(false);
      store.release(testChatId('chat_stopped_admitting'));
    });

    it('creates a session lazily on first acquire', () => {
      const store = createStore();
      const session = store.acquire(testChatId('chat_a'), projectTest);

      expect(session.chatId).toBe('chat_a');
      expect(session.persistenceActorRef).toBeDefined();
      expect(session.draftActorRef).toBeDefined();
    });

    it('returns the same session on subsequent acquires for the same chatId', () => {
      const store = createStore();
      const first = store.acquire(testChatId('chat_a'), projectTest);
      const second = store.acquire(testChatId('chat_a'), projectTest);

      expect(second).toBe(first);
      expect(second.persistenceActorRef).toBe(first.persistenceActorRef);
      expect(second.draftActorRef).toBe(first.draftActorRef);
    });

    it('keeps the session live until the final release', () => {
      const store = createStore();
      store.acquire(testChatId('chat_a'), projectTest);
      store.acquire(testChatId('chat_a'), projectTest);

      store.release(testChatId('chat_a'));
      expect(store.get(testChatId('chat_a'))).toBeDefined();

      store.release(testChatId('chat_a'));
      expect(store.get(testChatId('chat_a'))).toBeUndefined();
    });

    it('disposes the persistence and draft actors on the final release', () => {
      const store = createStore();
      const session = store.acquire(testChatId('chat_a'), projectTest);
      const persistenceSnapshotBefore = session.persistenceActorRef.getSnapshot();
      const draftSnapshotBefore = session.draftActorRef.getSnapshot();

      expect(persistenceSnapshotBefore.status).toBe('active');
      expect(draftSnapshotBefore.status).toBe('active');

      store.release(testChatId('chat_a'));

      expect(session.persistenceActorRef.getSnapshot().status).toBe('stopped');
      expect(session.draftActorRef.getSnapshot().status).toBe('stopped');
    });

    it('does not throw when releasing an unknown chatId', () => {
      const store = createStore();
      expect(() => {
        store.release(testChatId('chat_missing'));
      }).not.toThrow();
    });

    it('does not throw when releasing more times than acquired', () => {
      const store = createStore();
      store.acquire(testChatId('chat_a'), projectTest);
      store.release(testChatId('chat_a'));

      expect(() => {
        store.release(testChatId('chat_a'));
      }).not.toThrow();
      expect(store.get(testChatId('chat_a'))).toBeUndefined();
    });

    it('creates a fresh session after a previous release (no zombie state)', () => {
      const store = createStore();
      const first = store.acquire(testChatId('chat_a'), projectTest);
      store.release(testChatId('chat_a'));

      const second = store.acquire(testChatId('chat_a'), projectTest);
      expect(second).not.toBe(first);
    });
  });

  // ===========================================================================
  // distinct sessions per chatId
  // ===========================================================================

  describe('per-chatId isolation', () => {
    it('creates an independent session for each chatId', () => {
      const store = createStore();
      const a = store.acquire(testChatId('chat_a'), projectTest);
      const b = store.acquire(testChatId('chat_b'), projectTest);

      expect(a.persistenceActorRef).not.toBe(b.persistenceActorRef);
      expect(a.draftActorRef).not.toBe(b.draftActorRef);
    });

    it('releasing one session does not affect the other', () => {
      const store = createStore();
      const a = store.acquire(testChatId('chat_a'), projectTest);
      const b = store.acquire(testChatId('chat_b'), projectTest);

      store.release(testChatId('chat_a'));

      expect(store.get(testChatId('chat_a'))).toBeUndefined();
      expect(store.get(testChatId('chat_b'))).toBe(b);
      expect(a.persistenceActorRef.getSnapshot().status).toBe('stopped');
      expect(b.persistenceActorRef.getSnapshot().status).toBe('active');
    });
  });

  // ===========================================================================
  // membership listeners
  // ===========================================================================

  describe('membership notifications', () => {
    it('notifies membership subscribers on first acquire only', async () => {
      const store = createStore();
      const listener = vi.fn();
      store.subscribeMembership(listener);

      store.acquire(testChatId('chat_a'), projectTest);
      // Membership notifications fan out on a microtask so an in-render
      // acquire never triggers a re-entrant React update.
      await Promise.resolve();
      expect(listener).toHaveBeenCalledTimes(1);

      store.acquire(testChatId('chat_a'), projectTest);
      await Promise.resolve();
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('notifies membership subscribers on final release only', async () => {
      const store = createStore();
      store.acquire(testChatId('chat_a'), projectTest);
      store.acquire(testChatId('chat_a'), projectTest);
      await Promise.resolve();

      const listener = vi.fn();
      store.subscribeMembership(listener);

      store.release(testChatId('chat_a'));
      await Promise.resolve();
      expect(listener).not.toHaveBeenCalled();

      store.release(testChatId('chat_a'));
      await Promise.resolve();
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('coalesces a burst of membership changes into one notification', async () => {
      const store = createStore();
      const listener = vi.fn();
      store.subscribeMembership(listener);

      store.acquire(testChatId('chat_a'), projectTest);
      store.acquire(testChatId('chat_b'), projectTest);
      store.acquire(testChatId('chat_c'), projectTest);
      expect(listener).not.toHaveBeenCalled();

      await Promise.resolve();
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('exposes a stable list reference until membership changes', () => {
      const store = createStore();
      store.acquire(testChatId('chat_a'), projectTest);
      const first = store.list();
      const second = store.list();
      expect(second).toBe(first);

      store.acquire(testChatId('chat_b'), projectTest);
      expect(store.list()).not.toBe(first);
      expect([...store.list()].sort()).toEqual(['chat_a', 'chat_b']);
    });

    it('stops invoking membership listeners after unsubscribe', async () => {
      const store = createStore();
      const listener = vi.fn();
      const unsubscribe = store.subscribeMembership(listener);
      unsubscribe();

      store.acquire(testChatId('chat_a'), projectTest);
      await Promise.resolve();
      expect(listener).not.toHaveBeenCalled();
    });
  });

  // ===========================================================================
  // subscribeChat fan-out
  // ===========================================================================

  describe('subscribeChat', () => {
    it('fires when the chat changes (its transcript settles)', () => {
      const store = createStore();
      store.acquire(testChatId('chat_a'), projectTest);
      const listener = vi.fn();
      store.subscribeChat(testChatId('chat_a'), listener);

      store.noteCreatedEmpty(projectTest, testChatId('chat_a'));
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('should fire when the chat status moves with its run phase', () => {
      const store = createStore();
      store.acquire(testChatId('chat_a'), projectTest);
      const listener = vi.fn();
      store.subscribeChat(testChatId('chat_a'), listener);
      expect(store.getChatStatus(testChatId('chat_a'))).toBe('ready');

      publishLogRows(store, testChatId('chat_a'), [lifecycleRow(0, 'admitted')]);
      expect(store.getChatStatus(testChatId('chat_a'))).toBe('submitted');
      const heard = listener.mock.calls.length;
      expect(heard).toBeGreaterThan(0);

      publishLogRows(store, testChatId('chat_a'), [lifecycleRow(1, 'running')], 1);
      expect(store.getChatStatus(testChatId('chat_a'))).toBe('streaming');
      expect(listener.mock.calls.length).toBeGreaterThan(heard);

      publishLogRows(store, testChatId('chat_a'), [lifecycleRow(2, 'completed')], 2);
      expect(store.getChatStatus(testChatId('chat_a'))).toBe('ready');
    });

    it('does not wake subscribers from a different chatId', () => {
      const store = createStore();
      store.acquire(testChatId('chat_a'), projectTest);
      store.acquire(testChatId('chat_b'), projectTest);

      const listenerA = vi.fn();
      const listenerB = vi.fn();
      store.subscribeChat(testChatId('chat_a'), listenerA);
      store.subscribeChat(testChatId('chat_b'), listenerB);

      store.noteCreatedEmpty(projectTest, testChatId('chat_a'));
      expect(listenerA).toHaveBeenCalledTimes(1);
      expect(listenerB).not.toHaveBeenCalled();
    });

    it('lets subscribers register before the session is acquired (subscribe-then-acquire ordering)', () => {
      const store = createStore();
      const listener = vi.fn();
      store.subscribeChat(testChatId('chat_a'), listener);

      store.acquire(testChatId('chat_a'), projectTest);
      store.noteCreatedEmpty(projectTest, testChatId('chat_a'));

      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('stops invoking listeners after unsubscribe', () => {
      const store = createStore();
      store.acquire(testChatId('chat_a'), projectTest);
      const listener = vi.fn();
      const unsubscribe = store.subscribeChat(testChatId('chat_a'), listener);
      unsubscribe();

      store.noteCreatedEmpty(projectTest, testChatId('chat_a'));
      expect(listener).not.toHaveBeenCalled();
    });
  });

  // ===========================================================================
  // concurrency invariants
  // ===========================================================================

  describe('concurrency invariants', () => {
    it('keeps every distinct session live and active under simultaneous acquires', () => {
      const store = createStore();
      const ids = [testChatId('chat_a'), testChatId('chat_b'), testChatId('chat_c'), testChatId('chat_d')];
      const sessions = ids.map((id) => store.acquire(id, projectTest));

      for (const session of sessions) {
        expect(session.persistenceActorRef.getSnapshot().status).toBe('active');
        expect(session.draftActorRef.getSnapshot().status).toBe('active');
      }
      expect([...store.list()].sort()).toEqual([...ids].sort());
    });

    it("releasing one chat does not stop another chat's actors or unsubscribe its listeners", () => {
      const store = createStore();
      const a = store.acquire(testChatId('chat_a'), projectTest);
      const b = store.acquire(testChatId('chat_b'), projectTest);

      const listenerA = vi.fn();
      const listenerB = vi.fn();
      store.subscribeChat(testChatId('chat_a'), listenerA);
      store.subscribeChat(testChatId('chat_b'), listenerB);

      store.release(testChatId('chat_a'));

      // Releasing A must not poison B's actors or its listener bucket.
      expect(b.persistenceActorRef.getSnapshot().status).toBe('active');
      expect(b.draftActorRef.getSnapshot().status).toBe('active');

      store.noteCreatedEmpty(projectTest, testChatId('chat_b'));
      expect(listenerB).toHaveBeenCalledTimes(1);
      expect(listenerA).not.toHaveBeenCalled();

      // And the released chat's actors are stopped.
      expect(a.persistenceActorRef.getSnapshot().status).toBe('stopped');
    });

    it('fans out a single chat event to every subscriber bound to that chatId', () => {
      const store = createStore();
      store.acquire(testChatId('chat_a'), projectTest);

      const listeners = [vi.fn(), vi.fn(), vi.fn()];
      for (const listener of listeners) {
        store.subscribeChat(testChatId('chat_a'), listener);
      }

      store.noteCreatedEmpty(projectTest, testChatId('chat_a'));
      for (const listener of listeners) {
        expect(listener).toHaveBeenCalledTimes(1);
      }
    });

    it('per-chat listener buckets are isolated across re-acquire cycles', () => {
      const store = createStore();
      // First lifecycle: subscribe + drop the subscription via release.
      store.acquire(testChatId('chat_a'), projectTest);
      const stale = vi.fn();
      const unsubscribeStale = store.subscribeChat(testChatId('chat_a'), stale);
      store.release(testChatId('chat_a'));
      unsubscribeStale();

      // Second lifecycle: a brand-new session + a new subscriber.
      store.acquire(testChatId('chat_a'), projectTest);
      const fresh = vi.fn();
      store.subscribeChat(testChatId('chat_a'), fresh);

      store.noteCreatedEmpty(projectTest, testChatId('chat_a'));

      expect(fresh).toHaveBeenCalledTimes(1);
      expect(stale).not.toHaveBeenCalled();
    });

    it('keeps replacement listener buckets when the retired session unsubscribes late', () => {
      const store = createStore();
      store.acquire(testChatId('chat_a'), projectTest);
      const stale = vi.fn();
      const staleProjection = vi.fn();
      const unsubscribeStale = store.subscribeChat(testChatId('chat_a'), stale);
      const unsubscribeStaleProjection = store.subscribeProjection(testChatId('chat_a'), staleProjection);
      store.release(testChatId('chat_a'));

      store.acquire(testChatId('chat_a'), projectTest);
      const fresh = vi.fn();
      const freshProjection = vi.fn();
      const unsubscribeFresh = store.subscribeChat(testChatId('chat_a'), fresh);
      const unsubscribeFreshProjection = store.subscribeProjection(testChatId('chat_a'), freshProjection);
      try {
        unsubscribeStale();
        unsubscribeStaleProjection();
        store.noteCreatedEmpty(projectTest, testChatId('chat_a'));
        expect(fresh).toHaveBeenCalledTimes(1);
        publishLogRows(store, testChatId('chat_a'), runningRows());
        expect(freshProjection).toHaveBeenCalledTimes(1);
        expect(stale).not.toHaveBeenCalled();
        expect(staleProjection).not.toHaveBeenCalled();
      } finally {
        unsubscribeFresh();
        unsubscribeFreshProjection();
        store.release(testChatId('chat_a'));
      }
    });
  });

  describe('projected empty-cancel draft restore', () => {
    const open = async (chatId: ChatId, projectId: WorkingCopyId) => {
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockResolvedValue(chatRow(chatId, projectId));
      store.setDependencies(deps);
      const session = store.acquire(chatId, projectId);
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (command) => ({
        commandId: command.commandId,
        generation: 1,
        status: 'applied',
        effect: 'durable',
        cursor: 3,
      }));
      const unpublish = store.publishProjectHostConnector(
        projectId,
        async () => ({ hostCommand, close: vi.fn(async () => undefined) }) as unknown as AgentHostClient,
      );
      return { store, deps, session, hostCommand, unpublish };
    };

    const queueAdmission = (
      chat: Readonly<{ routeKey: string; chatId: ChatId }>,
      hold?: { readonly started: () => void; readonly release: Promise<void> },
    ) => {
      const { chatId } = chat;
      return publishChatTurnAdmission(chat, async (gesture) => {
        if (gesture.kind !== 'send' || gesture.requestId === undefined) {
          throw new Error('Expected queued send');
        }
        hold?.started();
        await hold?.release;
        const command = gesture.command ?? {
          type: 'start',
          commandId: startCommandIdOf(gesture.requestId),
          payload: {
            chatId: chatIdSchema.parse(chatId),
            runId: gesture.requestId,
            trigger: 'submit',
            message: {
              id: testMessageId(gesture.message.id),
              role: 'user',
              content: gesture.message.parts
                .filter((part) => part.type === 'text')
                .map((part) => part.text)
                .join('\n'),
            },
          },
        };
        return {
          runId: gesture.requestId,
          attempt: 0,
          leaseTurnId: testTurnId(gesture.message.id),
          request: { kind: 'send', message: gesture.message, command, queueId: gesture.queueId },
        };
      });
    };
    const queuedGesture = (id: string): Extract<ChatTurnGesture, { kind: 'send' }> => ({
      kind: 'send',
      requestId: testRunId(`req_${id}`),
      message: { id, role: 'user', parts: [{ type: 'text', text: id }] },
    });

    it.each([
      { previous: 'host:host-a', current: 'host-a', sends: false },
      { previous: 'host:host-a', current: 'host-b', sends: true },
      { previous: 'browser', current: 'host-b', sends: true },
      { previous: 'host:host-a', current: undefined, sends: true },
      { previous: undefined, current: 'host-b', sends: false },
      { previous: undefined, current: 'host-b', rebase: 'host:host-b', sends: true },
      { previous: undefined, current: 'host-a', rebase: 'host:host-b', sends: false },
      { previous: 'host:host-a', current: 'host-b', preparedOn: 'host:host-a', sends: false },
      { previous: 'host:host-a', current: 'host-a', preparedOn: 'host:host-a', sends: true },
    ])(
      'scopes a missing acknowledged run to its accepting host: $previous → $current',
      async ({ previous, current, sends, rebase, preparedOn }) => {
        const chatId = testChatId('chat_queue_host');
        const projectId = routeKeyFixture('queue_host_project');
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        unpublish();
        await deps.client.writeFile(
          chatMessageQueuePath(projectId, chatId),
          new TextEncoder().encode(
            JSON.stringify({
              version: 1,
              items:
                preparedOn === undefined
                  ? []
                  : [
                      {
                        id: testMessageId('new_host_message'),
                        requestId: testRunId('req_new_host_message'),
                        commandPlacement: preparedOn,
                        message: {
                          id: testMessageId('new_host_message'),
                          role: 'user',
                          parts: [{ type: 'text', text: 'saved' }],
                        },
                        command: {
                          type: 'start',
                          commandId: startCommandIdOf(testRunId('req_new_host_message')),
                          payload: {
                            chatId,
                            runId: testRunId('req_new_host_message'),
                            trigger: 'submit',
                            message: { id: testMessageId('new_host_message'), role: 'user', content: 'saved' },
                          },
                        },
                      },
                    ],
              afterRunId: 'old_host_run',
              afterPlacement: previous,
              rebasedPlacement: rebase,
            }),
          ),
        );
        const unadmit = queueAdmission(session.key);
        const stopConnector = store.publishProjectHostConnector(projectId, async () => ({
          hostCommand,
          placement: { hostId: current === undefined ? undefined : agentHostIdSchema.parse(current) },
          catchUp: writerOwnedCatchUp,
          read: vi.fn<AgentHostClient['read']>(),
          subscribe: (...args: Parameters<AgentHostClient['subscribe']>) => {
            queueMicrotask(() =>
              args[3]?.({
                status: 'batch',
                chatId,
                cursor: 0,
                nextCursor: 0,
                endCursor: 0,
                events: [],
                sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
              }),
            );
            return vi.fn();
          },
          close: async () => undefined,
        }));
        const unobserve = store.observe(chatId, projectId);
        try {
          await vi.waitFor(() => {
            expect(store.getAttachmentStatus(chatId)).toBe('attached');
          });
          if (preparedOn === undefined) {
            await store.requestTurn(chatId, queuedGesture('new_host_message'));
          }
          await vi.waitFor(() => {
            if (sends) {
              expect(hostCommand).toHaveBeenCalledOnce();
              expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
            } else {
              expect(
                session.messageQueueRef.getSnapshot().matches(preparedOn === undefined ? 'waiting' : 'failed'),
              ).toBe(true);
            }
          });
          if (sends) {
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              afterPlacement: current === undefined ? 'browser' : `host:${current}`,
            });
          } else {
            expect(hostCommand).not.toHaveBeenCalled();
            if (preparedOn !== undefined) {
              expect(session.messageQueueRef.getSnapshot().context.error).toBe(
                "The latest turns are on another computer. They'll appear here when it's back online.",
              );
              expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
                items: [
                  {
                    commandPlacement: preparedOn,
                    command: { commandId: startCommandIdOf(testRunId('req_new_host_message')) },
                  },
                ],
              });
              /* R1 (HA-I4): the pinned entry is offered Remove and Send here instead, never replayed here. */
              expect(store.pinnedElsewhereOf(chatId)).toEqual({
                queueId: 'new_host_message',
                hostId: preparedOn.startsWith('host:') ? preparedOn.slice('host:'.length) : undefined,
              });
              hostCommand.mockImplementation(async (command) => ({
                commandId: command.commandId,
                generation: 1,
                status: 'applied',
                effect: 'durable',
                cursor: 0,
              }));
              /* AR3-9: Send here instead sends under a new command id; the old one may have reached the other computer. */
              await store.sendQueuedMessageHere(chatId, 'new_host_message', {
                kind: 'tau',
                model: 'openai-gpt-6-astra',
              });
              await vi.waitFor(() => {
                expect(hostCommand).toHaveBeenCalled();
              });
              const [[sent]] = hostCommand.mock.calls as unknown as [[{ commandId: string; type: string }]];
              expect(sent.type).toBe('start');
              expect(sent.commandId).not.toBe(startCommandIdOf(testRunId('req_new_host_message')));
              expect(store.pinnedElsewhereOf(chatId)).toBeUndefined();
            }
          }
        } finally {
          unadmit();
          stopConnector();
          unobserve();
          store.release(chatId);
        }
      },
    );

    it('should wake a persisted queue once when draft attachment cleanup fails', async () => {
      const chatId = testChatId('queue_cleanup_failure');
      const projectId = queueProject;
      const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
      const unadmit = queueAdmission(session.key);
      const failure = new Error('Draft cleanup failed');
      const release = vi.spyOn(store, 'releaseDraftAttachments').mockImplementation(async () => {
        expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
          items: [{ id: 'cleanup', requestId: testRunId('req_cleanup') }],
        });
        throw failure;
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        publishLogRows(store, chatId, []);
        await vi.waitFor(() => {
          expect(session.messageQueueRef.getSnapshot().matches('waiting')).toBe(true);
        });
        await expect(store.requestTurn(chatId, queuedGesture('cleanup'))).resolves.toBeUndefined();
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(1);
          expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
        });
        expect(hostCommand.mock.calls[0]?.[0]).toMatchObject({
          type: 'start',
          commandId: startCommandIdOf(testRunId('req_cleanup')),
          payload: { runId: testRunId('req_cleanup'), message: { id: 'cleanup' } },
        });
        expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({ items: [] });
        expect(warn).toHaveBeenCalledWith('[ChatSessionStore] draft attachments could not be released', failure);
        await settle();
        expect(hostCommand).toHaveBeenCalledTimes(1);
      } finally {
        release.mockRestore();
        warn.mockRestore();
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    it.each(['cancelled', 'failed'] as const)('should send a new message after observing %s', async (phase) => {
      const chatId = testChatId(`queue_after_${phase}`);
      const { store, hostCommand, unpublish } = await open(chatId, queueProject);
      const unadmit = queueAdmission({ routeKey: queueProject, chatId });
      try {
        publishLogRows(store, chatId, [...runningRows(testRunId('old')), lifecycleRow(2, phase, testRunId('old'))]);
        await store.requestTurn(chatId, queuedGesture('new'));
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(1);
        });
        expect(hostCommand.mock.calls[0]?.[0]).toMatchObject({
          type: 'start',
          commandId: startCommandIdOf(testRunId('req_new')),
          payload: { runId: testRunId('req_new'), message: { id: 'new' } },
        });
      } finally {
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    it.each(['cancelled', 'failed'] as const)(
      'should keep pre-terminal messages ahead of new messages after %s and reopen',
      async (phase) => {
        const chatId = testChatId(`queue_hold_${phase}`);
        const projectId = queueProject;
        const first = await open(chatId, projectId);
        const terminal = [...runningRows(testRunId('old')), lifecycleRow(2, phase, testRunId('old'))];
        publishLogRows(first.store, chatId, runningRows(testRunId('old')));
        await first.store.requestTurn(chatId, queuedGesture('before'));
        publishLogRows(first.store, chatId, terminal);
        await first.store.requestTurn(chatId, queuedGesture('after'));
        first.unpublish();
        first.store.release(chatId);
        const reopened = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
        reopened.setDependencies(first.deps);
        const session = reopened.acquire(chatId, projectId);
        const unadmit = queueAdmission(session.key);
        const disconnect = reopened.publishProjectHostConnector(projectId, async () =>
          mock<AgentHostClient>({
            hostCommand: first.hostCommand,
            catchUp: writerOwnedCatchUp,
            close: async () => undefined,
          }),
        );
        try {
          publishLogRows(reopened, chatId, terminal);
          reopened.refreshMessageQueue(chatId);
          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().matches('waiting')).toBe(true);
            expect(session.messageQueueRef.getSnapshot().context.items.map((item) => item.id)).toEqual([
              'before',
              'after',
            ]);
          });
          expect(first.hostCommand).not.toHaveBeenCalled();
          await reopened.editQueuedMessage(chatId, messageIdSchema.parse('before'), undefined);
          await vi.waitFor(() => {
            expect(first.hostCommand).toHaveBeenCalledTimes(1);
          });
          expect(first.hostCommand.mock.calls[0]?.[0]).toMatchObject({
            commandId: startCommandIdOf(testRunId('req_after')),
            payload: { runId: testRunId('req_after') },
          });
        } finally {
          disconnect();
          unadmit();
          reopened.release(chatId);
        }
      },
    );

    it.each(['running', 'cancelled', 'failed'] as const)(
      'should not authorize delivery through a different %s run',
      async (phase) => {
        const chatId = testChatId(`queue_changed_${phase}`);
        const projectId = queueProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const terminal = [...runningRows(testRunId('old')), lifecycleRow(2, 'cancelled', testRunId('old'))];
        publishLogRows(store, chatId, terminal);
        await store.requestTurn(chatId, queuedGesture('new'));
        expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
          items: [{ id: 'new', requestId: testRunId('req_new'), afterTerminalRunId: testRunId('old') }],
        });
        publishLogRows(store, chatId, [
          ...terminal,
          lifecycleRow(3, 'admitted', 'different'),
          lifecycleRow(4, phase, 'different'),
        ]);
        const unadmit = queueAdmission(session.key);
        try {
          store.refreshMessageQueue(chatId);
          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().matches('waiting')).toBe(true);
            expect(session.messageQueueRef.getSnapshot().context.items.map((item) => item.id)).toEqual(['new']);
          });
          expect(hostCommand).not.toHaveBeenCalled();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      },
    );

    it('should not authorize a pre-stop submission when terminal arrives during execution lookup', async () => {
      const chatId = testChatId('queue_lookup_terminal');
      const projectId = queueProject;
      const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
      const gate = Promise.withResolvers<ChatEntity | undefined>();
      const unadmit = queueAdmission(session.key);
      try {
        publishLogRows(store, chatId, runningRows(testRunId('old')));
        deps.getChat.mockReturnValueOnce(gate.promise);
        const pending = store.requestTurn(chatId, queuedGesture('before'));
        publishLogRows(store, chatId, [
          ...runningRows(testRunId('old')),
          lifecycleRow(2, 'cancelled', testRunId('old')),
        ]);
        gate.resolve(chatRow(chatId, projectId));
        await pending;
        await vi.waitFor(() => {
          expect(session.messageQueueRef.getSnapshot().matches('waiting')).toBe(true);
          expect(session.messageQueueRef.getSnapshot().context.items.map((item) => item.id)).toEqual(['before']);
        });
        expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
          items: [{ id: 'before', requestId: testRunId('req_before') }],
        });
        expect(session.messageQueueRef.getSnapshot().context.items[0]).not.toHaveProperty('afterTerminalRunId');
        expect(hostCommand).not.toHaveBeenCalled();
      } finally {
        gate.resolve(chatRow(chatId, projectId));
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    it('should retain the empty intent captured before asynchronous attachment preparation', async () => {
      const chatId = testChatId('queue_captured_before_stop');
      const { store, session, hostCommand, unpublish } = await open(chatId, queueProject);
      const unadmit = queueAdmission(session.key);
      try {
        publishLogRows(store, chatId, runningRows(testRunId('old')));
        const queueIntent = store.captureMessageQueueIntent(chatId);
        expect(queueIntent).toEqual({});
        publishLogRows(store, chatId, [
          ...runningRows(testRunId('old')),
          lifecycleRow(2, 'cancelled', testRunId('old')),
        ]);
        expect(store.captureMessageQueueIntent(chatId)).toEqual({ afterTerminalRunId: testRunId('old') });
        await store.requestTurn(chatId, { ...queuedGesture('before'), queueIntent });
        await vi.waitFor(() => {
          expect(session.messageQueueRef.getSnapshot().matches('waiting')).toBe(true);
          expect(session.messageQueueRef.getSnapshot().context.items.map((item) => item.id)).toEqual(['before']);
        });
        expect(session.messageQueueRef.getSnapshot().context.items[0]).not.toHaveProperty('afterTerminalRunId');
        expect(hostCommand).not.toHaveBeenCalled();
      } finally {
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    it.each(['running', 'paused'] as const)(
      'should not bypass a resumed %s run with matching terminal authorization',
      async (phase) => {
        const chatId = testChatId('queue_resumed_terminal');
        const { store, session, hostCommand, unpublish } = await open(chatId, queueProject);
        const terminal = [...runningRows(testRunId('old')), lifecycleRow(2, 'cancelled', testRunId('old'))];
        publishLogRows(store, chatId, terminal);
        await store.requestTurn(chatId, queuedGesture('after'));
        publishLogRows(store, chatId, [...terminal, { ...lifecycleRow(3, phase, testRunId('old')), attempt: 2 }]);
        const unadmit = queueAdmission(session.key);
        try {
          store.refreshMessageQueue(chatId);
          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().matches('waiting')).toBe(true);
            expect(session.messageQueueRef.getSnapshot().context.items).toMatchObject([
              { id: 'after', afterTerminalRunId: testRunId('old') },
            ]);
          });
          expect(hostCommand).not.toHaveBeenCalled();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      },
    );

    it.each(['incomplete', 'faulted'] as const)(
      'should not authorize a message from a %s terminal projection',
      async (state) => {
        const chatId = testChatId(`queue_unhealthy_${state}`);
        const { store, session, hostCommand, unpublish } = await open(chatId, queueProject);
        const terminal = [...runningRows(testRunId('old')), lifecycleRow(2, 'cancelled', testRunId('old'))];
        const unadmit = queueAdmission(session.key);
        try {
          if (state === 'incomplete') {
            publishLogPage(store, chatId, terminal, { cursor: 0, endCursor: 4 });
          } else {
            publishLogRows(store, chatId, terminal);
            store.receiveHostReadAnswer(chatId, { status: 'refused', reason: 'unreadable' });
          }
          await store.requestTurn(chatId, queuedGesture('unknown'));
          publishLogRows(store, chatId, terminal);
          store.refreshMessageQueue(chatId);
          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().matches('waiting')).toBe(true);
            expect(session.messageQueueRef.getSnapshot().context.items.map((item) => item.id)).toEqual(['unknown']);
          });
          expect(session.messageQueueRef.getSnapshot().context.items[0]).not.toHaveProperty('afterTerminalRunId');
          expect(hostCommand).not.toHaveBeenCalled();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      },
    );

    it('should wait for full completion and preserve FIFO through a fast acknowledgement and delayed projection', async () => {
      const chatId = testChatId('queue_fifo');
      const projectId = queueProject;
      const { store, session, hostCommand, unpublish } = await open(chatId, projectId);
      const unadmit = queueAdmission(session.key);
      try {
        publishLogRows(store, chatId, runningRows(testRunId('old')));
        await store.requestTurn(chatId, queuedGesture('one'));
        await store.requestTurn(chatId, queuedGesture('two'));
        await settle();
        expect(hostCommand).not.toHaveBeenCalled();
        /* Each later read answers from where the last ended: a whole-log answer from 0 is a reset, which leaves the
         * log unread until it is read again (turn reduction difference 8). */
        publishLogRows(store, chatId, [lifecycleRow(2, 'paused', testRunId('old'))], 2);
        await settle();
        expect(hostCommand).not.toHaveBeenCalled();
        publishLogRows(store, chatId, [lifecycleRow(3, 'completed', testRunId('old'))], 3);
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(1);
        });
        await settle();
        expect(hostCommand.mock.calls.map(([command]) => command.type)).toEqual(['start']);
        expect(session.messageQueueRef.getSnapshot().context.items.map((item) => item.id)).toEqual(['two']);
        publishLogRows(
          store,
          chatId,
          [lifecycleRow(4, 'admitted', testRunId('req_one')), lifecycleRow(5, 'running', testRunId('req_one'))],
          4,
        );
        await settle();
        expect(hostCommand).toHaveBeenCalledTimes(1);
        publishLogRows(store, chatId, [lifecycleRow(6, 'completed', testRunId('req_one'))], 6);
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(2);
        });
        expect(hostCommand.mock.calls.map(([command]) => command.commandId)).toEqual([
          startCommandIdOf(testRunId('req_one')),
          startCommandIdOf(testRunId('req_two')),
        ]);
      } finally {
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    it('should replay identical prepared bytes after close/reopen without another logical charge', async () => {
      const chatId = testChatId('queue_lost_ack');
      const projectId = routeKeyFixture('queue_lost_project');
      const { store, deps, session, hostCommand, unpublish } = await open(chatId, projectId);
      const unadmit = queueAdmission(session.key);
      const charged = new Set<string>();
      hostCommand.mockImplementation(async (command) => {
        charged.add(command.commandId);
        throw new Error('Acknowledgement lost after acceptance');
      });
      publishLogRows(store, chatId, []);
      await store.requestTurn(chatId, queuedGesture('lost'));
      await vi.waitFor(() => {
        expect(session.messageQueueRef.getSnapshot().matches('failed')).toBe(true);
      });
      const original = hostCommand.mock.calls[0]![0];
      expect(session.messageQueueRef.getSnapshot().context.items[0]?.command).toEqual(original);
      unpublish();
      store.release(chatId);
      const reopened = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      reopened.setDependencies(deps);
      const restored = reopened.acquire(chatId, projectId);
      const unadmitReopened = queueAdmission(session.key);
      const replay = vi.fn<AgentHostClient['hostCommand']>(async (command) => {
        charged.add(command.commandId);
        return { commandId: command.commandId, generation: 2, status: 'replayed', effect: 'durable', cursor: 1 };
      });
      const disconnect = reopened.publishProjectHostConnector(
        projectId,
        async () => ({ hostCommand: replay, close: async () => undefined }) as unknown as AgentHostClient,
      );
      try {
        publishLogRows(reopened, chatId, []);
        reopened.refreshMessageQueue(chatId);
        await vi.waitFor(() => {
          expect(replay).toHaveBeenCalledExactlyOnceWith(original);
        });
        await vi.waitFor(() => {
          expect(restored.messageQueueRef.getSnapshot().context.items).toEqual([]);
        });
        expect(charged.size).toBe(1);
      } finally {
        disconnect();
        unadmitReopened();
        unadmit();
        reopened.release(chatId);
      }
    });

    /* HA-I4: `CHAT_RUN_LIVE` is a `wait` code, so the command stays queued to be sent again by its id; it never
     * fails, and the gate holds it while the other run is live. */
    it('should never cancel an unrelated live run when retrying a prepared command', async () => {
      const chatId = testChatId('queue_refused');
      const projectId = routeKeyFixture('queue_refused_project');
      const { store, session, hostCommand, unpublish } = await open(chatId, projectId);
      const unadmit = queueAdmission(session.key);
      hostCommand.mockResolvedValue({
        commandId: startCommandIdOf(testRunId('req_wait')),
        generation: 1,
        status: 'refused',
        effect: 'not-applied',
        code: 'CHAT_RUN_LIVE',
        message: 'Another run is live.',
      });
      try {
        publishLogRows(store, chatId, []);
        await store.requestTurn(chatId, queuedGesture('wait'));
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(1);
        });
        publishLogRows(store, chatId, runningRows('other'));
        /* A retry, and the first re-send's 250 ms backoff: the other run's gate still holds it. */
        store.retryMessageQueue(chatId);
        await settle();
        await new Promise((resolve) => {
          setTimeout(resolve, 600);
        });
        expect(hostCommand).toHaveBeenCalledTimes(1);
        expect(hostCommand.mock.calls.every(([command]) => command.type === 'start')).toBe(true);
        expect(session.messageQueueRef.getSnapshot().matches('failed')).toBe(false);
        expect(session.messageQueueRef.getSnapshot().context.items[0]?.command?.commandId).toBe(
          startCommandIdOf(testRunId('req_wait')),
        );
      } finally {
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    /* HA-I4 (HA4): applied with nothing to do is the host's decision, so the item ends and is never sent again. */
    it('should end a prepared message the host applied with nothing to do', async () => {
      const chatId = testChatId('queue_no_decision');
      const { store, session, hostCommand, unpublish } = await open(chatId, queueProject);
      const unadmit = queueAdmission(session.key);
      hostCommand.mockRejectedValueOnce(new Error('Lost acknowledgement'));
      try {
        publishLogRows(store, chatId, []);
        await store.requestTurn(chatId, queuedGesture('undecided'));
        await vi.waitFor(() => {
          expect(session.messageQueueRef.getSnapshot().matches('failed')).toBe(true);
        });
        const original = hostCommand.mock.calls[0]![0];
        hostCommand.mockResolvedValue({
          commandId: original.commandId,
          generation: 1,
          status: 'applied',
          effect: 'not-applied',
          details: {},
        });
        store.retryMessageQueue(chatId);
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(2);
        });
        await settle();
        expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
        expect(session.messageQueueRef.getSnapshot().matches('failed')).toBe(false);
        expect(hostCommand).toHaveBeenCalledTimes(2);
      } finally {
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    /* Review N1: an applied not-applied answer naming the run live keeps a Stop pressed meanwhile for that run. */
    it('should keep a Stop for a run the host answers live with nothing to do', async () => {
      const chatId = testChatId('queue_no_decision_live');
      const { store, session, hostCommand, unpublish } = await open(chatId, queueProject);
      const unadmit = queueAdmission(session.key);
      const answer = Promise.withResolvers<Awaited<ReturnType<AgentHostClient['hostCommand']>>>();
      hostCommand.mockRejectedValueOnce(new Error('Lost acknowledgement'));
      try {
        publishLogRows(store, chatId, []);
        await store.requestTurn(chatId, queuedGesture(testRunId('live')));
        await vi.waitFor(() => {
          expect(session.messageQueueRef.getSnapshot().matches('failed')).toBe(true);
        });
        const original = hostCommand.mock.calls[0]![0] as Extract<HostCommand, { type: 'start' }>;
        hostCommand.mockImplementationOnce(async () => answer.promise);
        store.retryMessageQueue(chatId);
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(2);
        });
        /* A Stop pressed while the replay is out, aimed at its run, as `stopRun` aims one at a prepared send. The
         * store's internal session holds it; the test sets it directly. */
        (session as unknown as { stop: unknown }).stop = {
          origin: 'stop-button',
          withdrawing: undefined,
          target: original.payload.runId,
          sent: undefined,
          cancelId: undefined,
        };
        answer.resolve({
          commandId: original.commandId,
          generation: 1,
          status: 'applied',
          effect: 'not-applied',
          details: { state: 'running', runId: original.payload.runId },
        });
        await vi.waitFor(() => {
          expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
        });
        await settle();
        expect(store.isStopping(chatId)).toBe(true);
      } finally {
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    it.each(['chat', projectKey] as const)(
      'should not send a prepared message after %s deletion during connection',
      async (deleted) => {
        const chatId = testChatId('queue_delete_connect');
        const projectId = queueProject;
        const { store, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const unadmit = queueAdmission({ routeKey: projectId, chatId });
        const gate = Promise.withResolvers<void>();
        const disconnect = store.publishProjectHostConnector(projectId, async () => {
          await gate.promise;
          return { hostCommand, close: async () => undefined } as unknown as AgentHostClient;
        });
        try {
          publishLogRows(store, chatId, []);
          await store.requestTurn(chatId, queuedGesture('delete'));
          await vi.waitFor(() => {
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              items: [{ command: { commandId: startCommandIdOf(testRunId('req_delete')) } }],
            });
          });
          await (deleted === 'chat' ? store.removeChat(projectId, chatId) : store.removeProject(projectId));
          gate.resolve();
          await settle();
          expect(hostCommand).not.toHaveBeenCalled();
          expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toBeUndefined();
        } finally {
          gate.resolve();
          disconnect();
          unadmit();
          unpublish();
          store.release(chatId);
        }
      },
    );

    it('should not recreate a deleted queue after pending execution lookup', async () => {
      const chatId = testChatId('queue_delete_lookup');
      const projectId = queueProject;
      const { store, deps, unpublish } = await open(chatId, projectId);
      const gate = Promise.withResolvers<ChatEntity | undefined>();
      deps.getChat.mockReturnValueOnce(gate.promise);
      const pending = store.requestTurn(chatId, queuedGesture('delete'));
      await store.removeChat(projectId, chatId);
      gate.resolve(chatRow(chatId, projectId));
      await expect(pending).rejects.toThrow('no longer open');
      expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toBeUndefined();
      unpublish();
      store.release(chatId);
    });

    it('should dispose a deleted chat whose queued send is admitted after the deletion, once nothing views it', async () => {
      const chatId = testChatId('queue_delete_admitted');
      const projectId = queueProject;
      const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
      const admitting = Promise.withResolvers<void>();
      const admitted = Promise.withResolvers<void>();
      const unadmit = queueAdmission(
        { routeKey: projectId, chatId },
        { started: admitting.resolve, release: admitted.promise },
      );
      try {
        publishLogRows(store, chatId, []);
        const pending = store.requestTurn(chatId, queuedGesture('deleted'));
        await admitting.promise;
        /* The log now says it runs past what was read: neither the ledger (L1) nor the outbox (L2) can release a turn. */
        publishLogPage(store, chatId, [], { cursor: 0, endCursor: 3 });
        await store.removeChat(projectId, chatId);
        store.release(chatId);
        /* The admission answers after the deletion: its dispatch finds the queue stopped and sends nothing. */
        admitted.resolve();
        await pending.catch(() => undefined);
        await settle();
        expect(hostCommand).not.toHaveBeenCalled();
        expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toBeUndefined();
        expect(session.stateActorRef.getSnapshot().status).toBe('stopped');
        expect(store.get(chatId)).toBeUndefined();
        expect(store.getLivenessSnapshot().chats).not.toHaveProperty(chatId);
      } finally {
        admitted.resolve();
        unadmit();
        unpublish();
      }
    });

    it('should target Steer at the observed run and wait for its durable cancellation', async () => {
      const chatId = testChatId('queue_steer');
      const projectId = routeKeyFixture('queue_steer_project');
      const { store, hostCommand, unpublish } = await open(chatId, projectId);
      const unadmit = queueAdmission({ routeKey: projectId, chatId });
      try {
        publishLogRows(store, chatId, runningRows(testRunId('old')));
        await store.requestTurn(chatId, queuedGesture('later'));
        await store.requestTurn(chatId, queuedGesture('urgent'));
        await store.steerQueuedMessage(chatId, messageIdSchema.parse('urgent'));
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(1);
        });
        /* Send now hands the turn over, so the host never records the old run as the person's Stop. */
        expect(hostCommand.mock.calls[0]![0]).toMatchObject({
          type: 'cancel',
          payload: { runId: testRunId('old'), supersede: true },
        });
        expect(hostCommand.mock.calls[0]![0].payload).not.toHaveProperty('withdraw');
        await settle();
        expect(hostCommand).toHaveBeenCalledTimes(1);
        publishLogRows(store, chatId, [lifecycleRow(2, 'cancelled', testRunId('old'))], 2);
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(2);
        });
        expect(hostCommand.mock.calls[1]![0]).toMatchObject({
          type: 'start',
          commandId: startCommandIdOf(testRunId('req_urgent')),
        });
      } finally {
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    /* Branded ids ID2 (OQ-B5): a run an earlier version recorded holds a request id no command names. */
    it('should refuse Send now over a live run an earlier version recorded, and not once that run has ended', async () => {
      const chatId = testChatId('queue_steer_legacy');
      const projectId = routeKeyFixture('queue_steer_project');
      const { store, deps, hostCommand, unpublish } = await open(chatId, projectId);
      const legacyRunId = 'req_0123456789ABCDEFGHijk';
      try {
        publishLogRows(store, chatId, runningRows(legacyRunId));
        await store.requestTurn(chatId, queuedGesture('urgent'));
        const queued = (
          deps.client.json(chatMessageQueuePath(projectId, chatId)) as {
            items: Array<{ id: string; requestId: string }>;
          }
        ).items.find((entry) => entry.id === 'urgent');
        expect(queued?.requestId).toMatch(/^run_/u);
        await expect(store.steerQueuedMessage(chatId, messageIdSchema.parse('urgent'))).rejects.toThrow(
          'The current turn was recorded by an earlier version of Tau and cannot be stopped from here.',
        );
        /* Refused, the send stays queued as it was. */
        expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toEqual(
          expect.objectContaining({ items: [queued] }),
        );
        publishLogRows(store, chatId, [lifecycleRow(2, 'completed', legacyRunId)], 2);
        await expect(store.steerQueuedMessage(chatId, messageIdSchema.parse('urgent'))).resolves.toBeUndefined();
        /* With no run to stop, the steer names the send's own run, as Send now does with nothing running. */
        expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
          items: [{ id: 'urgent', steer: { type: 'cancel', payload: { chatId, runId: queued!.requestId } } }],
        });
        expect(hostCommand).not.toHaveBeenCalled();
      } finally {
        unpublish();
        store.release(chatId);
      }
    });

    it('should capture the live run a send interrupts, and only when it interrupts', async () => {
      const chatId = testChatId('queue_interrupt_intent');
      const { store, unpublish } = await open(chatId, queueProject);
      try {
        publishLogRows(store, chatId, []);
        expect(store.captureMessageQueueIntent(chatId, { interrupt: true })).toEqual({});
        publishLogRows(store, chatId, runningRows(testRunId('old')));
        expect(store.captureMessageQueueIntent(chatId)).toEqual({});
        expect(store.captureMessageQueueIntent(chatId, { interrupt: false })).toEqual({});
        expect(store.captureMessageQueueIntent(chatId, { interrupt: true })).toEqual({ steerRunId: testRunId('old') });
        publishLogRows(store, chatId, [
          ...runningRows(testRunId('old')),
          lifecycleRow(2, 'completed', testRunId('old')),
        ]);
        expect(store.captureMessageQueueIntent(chatId, { interrupt: true })).toEqual({});
      } finally {
        unpublish();
        store.release(chatId);
      }
    });

    it('should write an interrupting send with Send now’s steer and hand the turn straight to it', async () => {
      const chatId = testChatId('queue_interrupt');
      const projectId = routeKeyFixture('queue_interrupt_project');
      const { store, deps, hostCommand, unpublish } = await open(chatId, projectId);
      const unadmit = queueAdmission({ routeKey: projectId, chatId });
      try {
        publishLogRows(store, chatId, runningRows(testRunId('old')));
        await store.requestTurn(chatId, queuedGesture('later'));
        const queueIntent = store.captureMessageQueueIntent(chatId, { interrupt: true });
        await store.requestTurn(chatId, { ...queuedGesture('urgent'), queueIntent });
        /* One write: the entry is steering from the moment it is in the outbox. */
        expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
          items: [
            { id: 'later' },
            { id: 'urgent', steer: { type: 'cancel', payload: { chatId, runId: testRunId('old'), supersede: true } } },
          ],
        });
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(1);
        });
        expect(hostCommand.mock.calls[0]![0]).toMatchObject({
          type: 'cancel',
          payload: { runId: testRunId('old'), supersede: true },
        });
        publishLogRows(store, chatId, [lifecycleRow(2, 'cancelled', testRunId('old'))], 2);
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(2);
        });
        expect(hostCommand.mock.calls[1]![0]).toMatchObject({
          type: 'start',
          commandId: startCommandIdOf(testRunId('req_urgent')),
        });
      } finally {
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    it('should queue an interrupting send without a steer while another entry is already steering', async () => {
      const chatId = testChatId('queue_interrupt_behind_steer');
      const projectId = routeKeyFixture('queue_interrupt_project');
      const { store, deps, unpublish } = await open(chatId, projectId);
      const unadmit = queueAdmission({ routeKey: projectId, chatId });
      try {
        publishLogRows(store, chatId, runningRows(testRunId('old')));
        await store.requestTurn(chatId, { ...queuedGesture('first'), queueIntent: { steerRunId: testRunId('old') } });
        await store.requestTurn(chatId, { ...queuedGesture('second'), queueIntent: { steerRunId: testRunId('old') } });
        const { items } = deps.client.json(chatMessageQueuePath(projectId, chatId)) as {
          items: ReadonlyArray<Readonly<{ id: string; steer?: unknown }>>;
        };
        expect(items.map((item) => item.id)).toEqual(['first', 'second']);
        expect(items[0]).toHaveProperty('steer');
        expect(items[1]).not.toHaveProperty('steer');
      } finally {
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    it('should queue an interrupting send without a steer while another entry is being admitted', async () => {
      const chatId = testChatId('queue_interrupt_behind_admission');
      const projectId = routeKeyFixture('queue_interrupt_project');
      const { store, deps, unpublish } = await open(chatId, projectId);
      const admitting = Promise.withResolvers<void>();
      const admitted = Promise.withResolvers<void>();
      const unadmit = queueAdmission(
        { routeKey: projectId, chatId },
        { started: admitting.resolve, release: admitted.promise },
      );
      try {
        publishLogRows(store, chatId, [
          ...runningRows(testRunId('old')),
          lifecycleRow(2, 'completed', testRunId('old')),
        ]);
        const first = store.requestTurn(chatId, queuedGesture('first'));
        await admitting.promise;
        /* Captured while `old` ran; written while `first`, with no command yet, is being admitted. */
        await store.requestTurn(chatId, { ...queuedGesture('second'), queueIntent: { steerRunId: testRunId('old') } });
        const { items } = deps.client.json(chatMessageQueuePath(projectId, chatId)) as {
          items: ReadonlyArray<Readonly<{ id: string; steer?: unknown }>>;
        };
        expect(items.map((item) => item.id)).toEqual(['first', 'second']);
        expect(items[1]).not.toHaveProperty('steer');
        admitted.resolve();
        await first;
      } finally {
        admitted.resolve();
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    it.each([
      { code: 'RUN_NOT_LIVE', details: { state: 'completed' } },
      { code: 'CHAT_RUN_LIVE', details: { state: 'running', runId: testRunId('successor') } },
    ])(
      'should send an interrupting send as an ordinary send once its run has ended, when the steer is refused $code',
      async ({ code, details }) => {
        const chatId = testChatId(`queue_interrupt_refused_${code}`);
        const projectId = routeKeyFixture('queue_interrupt_project');
        const { store, session, hostCommand, unpublish } = await open(chatId, projectId);
        hostCommand.mockImplementationOnce(async (command) => ({
          commandId: command.commandId,
          generation: 1,
          status: 'refused',
          effect: 'not-applied',
          code,
          message: 'The run is not live.',
          details,
        }));
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, runningRows(testRunId('old')));
          await store.requestTurn(chatId, {
            ...queuedGesture('urgent'),
            queueIntent: { steerRunId: testRunId('old') },
          });
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledTimes(1);
          });
          await settle();
          /* Held, not failed, and never retargeted at another run. */
          expect(hostCommand).toHaveBeenCalledTimes(1);
          expect(session.messageQueueRef.getSnapshot().value).not.toBe('failed');
          publishLogRows(store, chatId, [lifecycleRow(2, 'completed', testRunId('old'))], 2);
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledTimes(2);
          });
          expect(hostCommand.mock.calls[1]![0]).toMatchObject({
            type: 'start',
            commandId: startCommandIdOf(testRunId('req_urgent')),
          });
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      },
    );

    it('should send Send now again without `supersede` to a host that cannot read it', async () => {
      const chatId = testChatId('queue_steer_older_host');
      const projectId = routeKeyFixture('queue_steer_project');
      const { store, hostCommand, unpublish } = await open(chatId, projectId);
      const unadmit = queueAdmission({ routeKey: projectId, chatId });
      hostCommand.mockImplementationOnce(async (command) => ({
        commandId: command.commandId,
        generation: 1,
        status: 'refused',
        effect: 'not-applied',
        code: 'COMMAND_UNREADABLE',
        message: 'Unrecognized key: "supersede"',
      }));
      try {
        publishLogRows(store, chatId, runningRows(testRunId('old')));
        await store.requestTurn(chatId, queuedGesture('urgent'));
        await store.steerQueuedMessage(chatId, messageIdSchema.parse('urgent'));
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledTimes(2);
        });
        const [first, second] = hostCommand.mock.calls.map(([command]) => command);
        expect(first).toMatchObject({ type: 'cancel', payload: { chatId, runId: testRunId('old'), supersede: true } });
        expect(second).toEqual({ ...first, payload: { chatId, runId: testRunId('old') } });
      } finally {
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    it('should serialize delivery across two tabs with stale follower history', async () => {
      const chatId = testChatId('queue_tabs');
      const projectId = routeKeyFixture('queue_tabs_project');
      const first = await open(chatId, projectId);
      const second = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      second.setDependencies(first.deps);
      second.acquire(chatId, projectId);
      const unadmit = queueAdmission({ routeKey: projectId, chatId });
      const disconnect = second.publishProjectHostConnector(projectId, async () =>
        mock<AgentHostClient>({
          hostCommand: first.hostCommand,
          catchUp: writerOwnedCatchUp,
          subscribe: () => () => undefined,
          close: async () => undefined,
        }),
      );
      /* Each later read answers from where the last ended; a whole-log answer from 0 would be a reset. */
      const ended = [lifecycleRow(2, 'completed', testRunId('old'))];
      try {
        publishLogRows(first.store, chatId, runningRows(testRunId('old')));
        publishLogRows(second, chatId, runningRows(testRunId('old')));
        await first.store.requestTurn(chatId, queuedGesture('one'));
        await second.requestTurn(chatId, queuedGesture('two'));
        publishLogRows(first.store, chatId, ended, 2);
        await vi.waitFor(() => {
          expect(first.hostCommand).toHaveBeenCalledTimes(1);
        });
        publishLogRows(second, chatId, ended, 2);
        second.refreshMessageQueue(chatId);
        await settle();
        expect(first.hostCommand).toHaveBeenCalledTimes(1);
        const finished = [
          lifecycleRow(3, 'admitted', testRunId('req_one')),
          lifecycleRow(4, 'completed', testRunId('req_one')),
        ];
        publishLogRows(first.store, chatId, finished, 3);
        publishLogRows(second, chatId, finished, 3);
        await vi.waitFor(() => {
          expect(first.hostCommand).toHaveBeenCalledTimes(2);
        });
        await settle();
        expect(first.hostCommand.mock.calls.map(([command]) => [command.type, command.commandId])).toEqual([
          ['start', startCommandIdOf(testRunId('req_one'))],
          ['start', startCommandIdOf(testRunId('req_two'))],
        ]);
      } finally {
        unadmit();
        disconnect();
        first.unpublish();
        first.store.release(chatId);
        second.release(chatId);
      }
    });

    it('should reconcile a lost acknowledgement from durable history without resending', async () => {
      const chatId = testChatId('queue_receipt');
      const projectId = routeKeyFixture('queue_receipt_project');
      const { store, session, hostCommand, unpublish } = await open(chatId, projectId);
      const unadmit = queueAdmission(session.key);
      hostCommand.mockRejectedValue(new Error('Lost receipt'));
      try {
        publishLogRows(store, chatId, []);
        await store.requestTurn(chatId, queuedGesture('receipt'));
        await vi.waitFor(() => {
          expect(session.messageQueueRef.getSnapshot().matches('failed')).toBe(true);
        });
        publishLogRows(store, chatId, [
          {
            ...lifecycleRow(0, 'admitted', testRunId('req_receipt')),
            commandId: startCommandIdOf(testRunId('req_receipt')),
          },
          lifecycleRow(1, 'completed', testRunId('req_receipt')),
        ]);
        await vi.waitFor(() => {
          expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
        });
        expect(hostCommand).toHaveBeenCalledTimes(1);
      } finally {
        unadmit();
        unpublish();
        store.release(chatId);
      }
    });

    describe('a send with nothing running (chat UX F1, F2)', () => {
      /* The queue write lands and the record's watcher wakes the outbox; the write's own promise returns only later. */
      const watchedWrite = ({
        store,
        client,
        path,
        chatId,
      }: {
        readonly store: StoreType;
        readonly client: MemoryClient;
        readonly path: string;
        readonly chatId: ChatId;
      }) => {
        const persisted = Promise.withResolvers<void>();
        const write = client.writeFile.bind(client);
        let isFirst = true;
        vi.spyOn(client, 'writeFile').mockImplementation(async (target, data) => {
          await write(target, data);
          if (isFirst && target === path) {
            isFirst = false;
            store.retryMessageQueue(chatId);
            await persisted.promise;
          }
        });
        return persisted;
      };
      const pending = <T>() => {
        let resolve!: (value: T) => void;
        const promise = new Promise<T>((_resolve) => {
          resolve = _resolve;
        });
        return { promise, resolve };
      };

      it('should show a send in the thread, not the queue, while the host has not answered', async () => {
        const chatId = testChatId('departing_send');
        const { store, session, hostCommand, unpublish } = await open(chatId, departingProject);
        const answer = pending<Awaited<ReturnType<AgentHostClient['hostCommand']>>>();
        hostCommand.mockImplementationOnce(async () => answer.promise);
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('first'));
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          expect(store.departingSendOf(chatId)).toBe('first');
          expect(session.messages.at(-1)?.id).toBe('first');
          expect(session.transcript).toBe('loaded');
          answer.resolve({
            commandId: startCommandIdOf(testRunId('req_first')),
            generation: 1,
            status: 'applied',
            effect: 'durable',
            cursor: 3,
          });
          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
          });
          /* Handed over: still the thread's request, once, until its run's own rows take over. */
          expect(store.departingSendOf(chatId)).toBe('first');
          expect(session.messages.filter((message) => message.id === 'first')).toHaveLength(1);
          publishLogRows(
            store,
            chatId,
            [lifecycleRow(3, 'admitted', testRunId('req_first')), lifecycleRow(4, 'completed', testRunId('req_first'))],
            3,
          );
          await vi.waitFor(() => {
            expect(store.departingSendOf(chatId)).toBeUndefined();
          });
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should show a handed-over send once, even when a later request reaches the thread before it ends', async () => {
        const chatId = testChatId('departing_once');
        const { store, session, unpublish } = await open(chatId, departingProject);
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('first'));
          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
          });
          expect(store.departingSendOf(chatId)).toBe('first');
          /* The log took the request, and a later one (a steer) arrived behind it before the run ended. */
          publishLogRows(
            store,
            chatId,
            [
              lifecycleRow(3, 'admitted', testRunId('req_first')),
              logRow(4, {
                runId: testRunId('req_first'),
                type: 'message.appended',
                message: { id: testMessageId('first'), role: 'user', content: [{ type: 'text', text: 'first' }] },
              }),
              lifecycleRow(5, 'running', testRunId('req_first')),
              lifecycleRow(6, 'admitted', testRunId('req_nudge')),
              logRow(7, {
                runId: testRunId('req_nudge'),
                type: 'message.appended',
                message: { id: testMessageId('nudge'), role: 'user', content: [{ type: 'text', text: 'nudge' }] },
              }),
            ],
            3,
          );
          await vi.waitFor(() => {
            expect(userMessageIds(session.messages)).toEqual(['first', 'nudge']);
          });
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should keep a send queued, and out of the thread, while a run is live', async () => {
        const chatId = testChatId('departing_behind_live');
        const { store, session, unpublish } = await open(chatId, departingProject);
        const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, runningRows(testRunId('live')));
          await store.requestTurn(chatId, queuedGesture('behind'));
          const queuedIds = (): string[] => session.messageQueueRef.getSnapshot().context.items.map(({ id }) => id);
          await vi.waitFor(() => {
            expect(queuedIds()).toEqual(['behind']);
          });
          expect(store.departingSendOf(chatId)).toBeUndefined();
          expect(session.messages.some((message) => message.id === 'behind')).toBe(false);
          // The wait names its gate once, so a queue held with nothing visibly running says why.
          await vi.waitFor(() => {
            expect(loggedHolds(info.mock.calls)).toContainEqual(
              expect.objectContaining({ chatId, reason: 'run-not-ended', runId: testRunId('live'), phase: 'running' }),
            );
          });
          expect(store.departingSendOf(chatId)).toBeUndefined();
        } finally {
          info.mockRestore();
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should put a send stopped during admission back in the composer, with nothing sent or left behind', async () => {
        const chatId = testChatId('departing_withdrawn');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const admission = pending<never>();
        const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => admission.promise);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('withdrawn'));
          await vi.waitFor(() => {
            expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
          });
          expect(session.messages.at(-1)?.id).toBe('withdrawn');
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('');

          store.stopRun(chatId, 'stop-button');

          expect(store.departingSendOf(chatId)).toBeUndefined();
          expect(session.messages.some((message) => message.id === 'withdrawn')).toBe(false);
          expect(session.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);
          /* Stop stays pressed until the removal is confirmed; only then is the message back in the composer. */
          expect(store.isStopping(chatId)).toBe(true);
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('');
          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
            expect(session.draftActorRef.getSnapshot().context.draftText).toBe('withdrawn');
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({ items: [] });
            expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
          });
          expect(session.messageQueueRef.getSnapshot().context.error).toBeUndefined();
          expect(hostCommand).not.toHaveBeenCalled();
          expect(session.persistenceActorRef.getSnapshot().context.persistedError).toBeUndefined();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      /* PERF-5: a `wait` refusal (RH-R17) was drawn as a failure whose own sentence says the message will be sent. */
      const writerLocked = (commandId: CommandId): Awaited<ReturnType<AgentHostClient['hostCommand']>> => ({
        commandId,
        generation: 1,
        status: 'refused',
        effect: 'not-applied',
        code: 'WRITER_LOCKED',
        message: 'This chat is still open for writing in a tab that is paused.',
      });

      it('should hold a send its host refuses with a wait, and send it again by its key until it is taken', async () => {
        const chatId = testChatId('departing_host_wait');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        hostCommand
          .mockResolvedValueOnce(writerLocked(testCommandId('req_waits')))
          .mockResolvedValueOnce(writerLocked(testCommandId('req_waits')));
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('waits'));
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalled();
          });
          /* HA-I4: the code's line waits for its bound (outboxWaitLineMilliseconds); the send is queued meanwhile. */
          expect(store.hostWaitOf(chatId)).toBeUndefined();
          /* Not failed: the send is in the thread, the chat reads as on its way, and nothing offers Try again. */
          expect(store.departingSendOf(chatId)).toBe('waits');
          expect(store.getChatStatus(chatId)).toBe('submitted');
          expect(session.persistenceActorRef.getSnapshot().context.persistedError).toBeUndefined();
          expect(session.messageQueueRef.getSnapshot().context.error).toBeUndefined();
          expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
            items: [{ id: 'waits', command: { commandId: startCommandIdOf(testRunId('req_waits')) } }],
          });
          /* Sent again after 250 ms, then 500 ms, with the same key, until the host takes it. */
          await vi.waitFor(
            () => {
              expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
            },
            { timeout: 3000 },
          );
          expect(hostCommand.mock.calls.map(([command]) => command.commandId)).toEqual([
            testCommandId('req_waits'),
            testCommandId('req_waits'),
            testCommandId('req_waits'),
          ]);
          expect(store.hostWaitOf(chatId)).toBeUndefined();
          expect(session.persistenceActorRef.getSnapshot().context.persistedError).toBeUndefined();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it("should show a waiting send's line only once it has waited its bound (HA-I4)", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const chatId = testChatId('departing_host_wait_line');
        const { store, hostCommand, unpublish } = await open(chatId, departingProject);
        hostCommand.mockImplementation(async (command) => writerLocked(command.commandId));
        const unadmit = queueAdmission({ routeKey: departingProject, chatId });
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('line'));
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalled();
          });
          await vi.advanceTimersByTimeAsync(outboxWaitLineMilliseconds / 2);
          expect(store.hostWaitOf(chatId)).toBeUndefined();
          /* Re-sent by its key meanwhile, never failed. */
          expect(new Set(hostCommand.mock.calls.map(([command]) => command.commandId)).size).toBe(1);

          await vi.advanceTimersByTimeAsync(outboxWaitLineMilliseconds / 2);

          /* Q3: past the still-closing bound, the chat says where it runs (HA5 code table). */
          expect(store.hostWaitOf(chatId)).toBe('This chat is running in Tau on this computer.');
        } finally {
          vi.useRealTimers();
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      /* HA-I4: an answer lost past the command's bound (U21) is a `wait`, not a failure: the command is sent again by
       * its key, and the host's answer ends it. */
      it('should keep a send whose answer was lost and send it again by its key until the host answers', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const chatId = testChatId('departing_host_lost');
        const { store, session, hostCommand, unpublish } = await open(chatId, departingProject);
        let reachable = false;
        hostCommand.mockImplementation(async (command) => {
          if (!reachable) {
            throw Object.assign(new Error('The host stopped answering.'), { code: 'PEER_UNRESPONSIVE' });
          }
          return { commandId: command.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 3 };
        });
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('lost'));
          /* Past the send's own 30 s bound: the answer is lost, and the outbox keeps the command. */
          await vi.advanceTimersByTimeAsync(31_000);
          expect(session.messageQueueRef.getSnapshot().matches('failed')).toBe(false);
          expect(session.persistenceActorRef.getSnapshot().context.persistedError).toBeUndefined();
          expect(session.messageQueueRef.getSnapshot().context.items.map(({ id }) => id)).toEqual(['lost']);

          reachable = true;
          await vi.advanceTimersByTimeAsync(31_000);

          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
          });
          expect(new Set(hostCommand.mock.calls.map(([command]) => command.commandId)).size).toBe(1);
        } finally {
          vi.useRealTimers();
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      /* The host applied the first send, but its answer was lost: the log's `applied[commandId]` ends the item on the
       * next pass, with no second send and so no second run. */
      it('should end a send the host applied but whose answer was lost, without sending it again', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const chatId = testChatId('departing_host_applied_lost');
        const { store, session, hostCommand, unpublish } = await open(chatId, departingProject);
        hostCommand.mockImplementation(async () => {
          throw Object.assign(new Error('The host stopped answering.'), { code: 'PEER_UNRESPONSIVE' });
        });
        const unadmit = queueAdmission(session.key);
        try {
          const settled = [...runningRows(testRunId('old')), lifecycleRow(2, 'completed', testRunId('old'))];
          publishLogRows(store, chatId, settled);
          await store.requestTurn(chatId, queuedGesture('applied'));
          await vi.advanceTimersByTimeAsync(31_000);
          const sent = hostCommand.mock.calls[0]![0];
          expect(sent.type).toBe('start');
          const runId = sent.type === 'start' ? sent.payload.runId : '';
          publishLogRows(store, chatId, [
            ...settled,
            logRow(3, { runId, type: 'run.lifecycle', state: 'admitted', attempt: 1, commandId: sent.commandId }),
          ]);
          store.refreshMessageQueue(chatId);
          /* A re-send already out runs to its bound; the next pass reads `applied` and ends the item. */
          await vi.advanceTimersByTimeAsync(31_000);
          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
          });
          const calls = hostCommand.mock.calls.length;
          await vi.advanceTimersByTimeAsync(31_000);
          expect(hostCommand).toHaveBeenCalledTimes(calls);
          /* One command id throughout: no second run was ever asked for. */
          expect(new Set(hostCommand.mock.calls.map(([command]) => command.commandId))).toEqual(
            new Set([sent.commandId]),
          );
        } finally {
          vi.useRealTimers();
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      /* STO-25 E2d fix 3: a move crashed after its queue write, another tab delivered the item and drained it, and the
       * re-bind's move appended it again while this tab's projection had not caught up (no `isApplied`). Unprepared,
       * so the acknowledgement does not see it: the advance ends it by its request id once the log applied it. */
      it('should end an unprepared send whose request the log already applied, with no second turn', async () => {
        const chatId = testChatId('early_reappended');
        const projectId = routeKeyFixture('early_project');
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, [
            logRow(0, {
              runId: testRunId('req_dup'),
              type: 'run.lifecycle',
              state: 'admitted',
              attempt: 1,
              commandId: startCommandIdOf(testRunId('req_dup')),
            }),
            lifecycleRow(1, 'running', testRunId('req_dup')),
            lifecycleRow(2, 'completed', testRunId('req_dup')),
          ]);
          await deps.client.writeFile(
            chatMessageQueuePath(projectId, chatId),
            new TextEncoder().encode(
              JSON.stringify({
                version: 1,
                items: [
                  {
                    id: testMessageId('dup'),
                    requestId: testRunId('req_dup'),
                    message: {
                      id: testMessageId('dup'),
                      role: 'user',
                      parts: [{ type: 'text', text: 'make it taller' }],
                    },
                  },
                ],
              }),
            ),
          );

          store.refreshMessageQueue(chatId);

          await vi.waitFor(() => {
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({ items: [] });
          });
          expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
          expect(hostCommand).not.toHaveBeenCalled();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      /* HA5 table: a transport wait code has no line of its own; "Reconnecting…" says it while the send re-sends. */
      it('should say "Reconnecting…", and show no line, over a send refused with a transport wait code', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const chatId = testChatId('departing_cue_transport');
        const { store, hostCommand, unpublish } = await open(chatId, departingProject);
        hostCommand.mockImplementation(async (command) => ({
          commandId: command.commandId,
          generation: 1,
          status: 'refused',
          effect: 'not-applied',
          code: 'PEER_GONE',
          message: 'The host went away.',
        }));
        const unadmit = queueAdmission({ routeKey: departingProject, chatId });
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('transport'));
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalled();
          });
          await vi.advanceTimersByTimeAsync(reconnectingCueMilliseconds + 100);
          expect(store.isReconnecting(chatId)).toBe(true);
          await vi.advanceTimersByTimeAsync(outboxWaitLineMilliseconds);
          expect(store.hostWaitOf(chatId)).toBeUndefined();
          expect(store.isReconnecting(chatId)).toBe(true);
        } finally {
          vi.useRealTimers();
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      /* HA5 (I1): a `never` code ends the send with its card, the update line here, and the strip says only that. */
      it('should end a send refused WIRE_VERSION_UNSUPPORTED with its card, not the host’s sentence', async () => {
        const chatId = testChatId('departing_wire_version');
        const { store, session, hostCommand, unpublish } = await open(chatId, departingProject);
        hostCommand.mockImplementation(async (command) => ({
          commandId: command.commandId,
          generation: 1,
          status: 'refused',
          effect: 'not-applied',
          code: 'WIRE_VERSION_UNSUPPORTED',
          message: 'The host speaks wire version 3.',
        }));
        const persisted: ChatError[] = [];
        spyOnSend(session.persistenceActorRef, (event) => {
          if (event.type === 'setPersistedError') {
            persisted.push(event.error);
          }
        });
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('wire'));
          await vi.waitFor(() => {
            expect(persisted).toEqual([expect.objectContaining({ code: 'WIRE_VERSION_UNSUPPORTED' })]);
          });
          expect(cardOf(persisted[0]?.code, errorCategory.generic)).toMatchObject({ category: 'updateHost' });
          expect(persisted[0]?.title).not.toMatch(/host/iu);
          /* NEW-1: the chat already holds a completed run, and the refusal still shows over it. */
          expect(
            selectVisibleChatError({
              persistedError: persisted[0],
              projection: store.getProjection(chatId),
              attachmentStatus: 'attached',
            })?.code,
          ).toBe('WIRE_VERSION_UNSUPPORTED');
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should say "Reconnecting…" over a send whose answer was lost, never over a coded wait or a pause', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const lost = await open(testChatId('departing_cue_lost'), departingProject);
        const coded = await open(testChatId('departing_cue_coded'), departingProject);
        lost.hostCommand.mockImplementation(async () => {
          throw Object.assign(new Error('The host stopped answering.'), { code: 'PEER_UNRESPONSIVE' });
        });
        coded.hostCommand.mockImplementation(async (command) => writerLocked(command.commandId));
        const unadmitLost = queueAdmission(lost.session.key);
        const unadmitCoded = queueAdmission(coded.session.key);
        try {
          const settled = [...runningRows(testRunId('old')), lifecycleRow(2, 'completed', testRunId('old'))];
          publishLogRows(lost.store, testChatId('departing_cue_lost'), settled);
          publishLogRows(coded.store, testChatId('departing_cue_coded'), settled);
          await lost.store.requestTurn(testChatId('departing_cue_lost'), queuedGesture('cue_lost'));
          await coded.store.requestTurn(testChatId('departing_cue_coded'), queuedGesture('cue_coded'));
          await vi.advanceTimersByTimeAsync(31_000 + reconnectingCueMilliseconds);
          expect(lost.store.isReconnecting(testChatId('departing_cue_lost'))).toBe(true);
          expect(coded.store.isReconnecting(testChatId('departing_cue_coded'))).toBe(false);
          /* A run that pauses on an approval meanwhile: no cue in a `paused` phase. */
          publishLogRows(lost.store, testChatId('departing_cue_lost'), [
            ...settled,
            ...runningRows('paused_run').map((row, index) => ({ ...row, sequence: 3 + index })),
            lifecycleRow(5, 'paused', 'paused_run'),
          ]);
          await vi.advanceTimersByTimeAsync(100);
          expect(lost.store.isReconnecting(testChatId('departing_cue_lost'))).toBe(false);
        } finally {
          vi.useRealTimers();
          unadmitLost();
          unadmitCoded();
          lost.unpublish();
          coded.unpublish();
          lost.store.release(testChatId('departing_cue_lost'));
          coded.store.release(testChatId('departing_cue_coded'));
        }
      });

      it('should take a send that waits for its host back to the composer on Stop, with no cancel sent', async () => {
        const chatId = testChatId('departing_host_wait_stopped');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        hostCommand.mockImplementation(async (command) => writerLocked(command.commandId));
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('stopped'));
          /* Sent again by its key: the send waits for its host between re-sends. */
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledTimes(2);
          });
          expect(session.stateActorRef.getSnapshot().matches({ run: 'dispatched' })).toBe(true);

          store.stopRun(chatId, 'stop-button');

          expect(store.departingSendOf(chatId)).toBeUndefined();
          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
            expect(session.draftActorRef.getSnapshot().context.draftText).toBe('stopped');
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({ items: [] });
          });
          expect(store.hostWaitOf(chatId)).toBeUndefined();
          expect(store.getChatStatus(chatId)).toBe('ready');
          expect(session.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);
          expect(hostCommand.mock.calls.every(([command]) => command.type === 'start')).toBe(true);
          expect(session.persistenceActorRef.getSnapshot().context.persistedError).toBeUndefined();
          /* The backoff that was running sends nothing more. */
          const sent = hostCommand.mock.calls.length;
          await new Promise((resolve) => {
            setTimeout(resolve, 600);
          });
          expect(hostCommand).toHaveBeenCalledTimes(sent);
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      /* Staging re-check 7: the composer replays a send queued during an open with a signal. The queue write lands, the
       * record's watcher wakes the outbox, and the outbox admits the send before the write's own promise returns; an
       * Escape or an edit then reached `requestTurn` after the write, which took the entry out of the record while the
       * outbox, under the delivery lock, sent it anyway. Past the write, the cancel takes the send back as Stop does. */
      it('should take back a send the outbox is admitting, keep the draft and report it cancelled', async () => {
        const chatId = testChatId('composer_cancel_admitting');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const admitting = Promise.withResolvers<void>();
        const admitted = Promise.withResolvers<void>();
        const unadmit = queueAdmission(session.key, { started: admitting.resolve, release: admitted.promise });
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          session.draftActorRef.send({ type: 'setDraftText', text: 'queued_during_open abc' });
          const persisted = watchedWrite({
            store,
            client: deps.client,
            path: chatMessageQueuePath(projectId, chatId),
            chatId,
          });
          const cancel = new AbortController();

          const requested = store.requestTurn(chatId, queuedGesture('queued_during_open'), { signal: cancel.signal });
          await admitting.promise;
          cancel.abort();
          persisted.resolve();
          /* Admission waits on the opening project (seconds on staging): the cancel settles first. */
          await vi.waitFor(() => {
            expect(queuedSendOutcome(cancel.signal)).toBeDefined();
          });
          admitted.resolve();
          await requested;

          await vi.waitFor(() => {
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({ items: [] });
            expect(store.isStopping(chatId)).toBe(false);
          });
          await settle();
          expect(hostCommand).not.toHaveBeenCalled();
          /* Taken back, not failed: no queue error and no failed turn (locally the old removal failed the delivery). */
          expect(session.messageQueueRef.getSnapshot().context.error).toBeUndefined();
          expect(session.stateActorRef.getSnapshot().matches({ run: 'refused' })).toBe(false);
          expect(queuedSendOutcome(cancel.signal)).toBe('cancelled');
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('queued_during_open abc');
          expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should report a send its host was already handed as sent, and leave it to Stop', async () => {
        const chatId = testChatId('composer_cancel_handed');
        const projectId = departingProject;
        const { store, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const handed = Promise.withResolvers<void>();
        const answered = Promise.withResolvers<void>();
        hostCommand.mockImplementationOnce(async (command) => {
          handed.resolve();
          await answered.promise;
          return { commandId: command.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 3 };
        });
        const unadmit = queueAdmission({ routeKey: projectId, chatId });
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          const persisted = watchedWrite({
            store,
            client: deps.client,
            path: chatMessageQueuePath(projectId, chatId),
            chatId,
          });
          const cancel = new AbortController();

          const requested = store.requestTurn(chatId, queuedGesture('already_handed'), { signal: cancel.signal });
          persisted.resolve();
          await handed.promise;
          cancel.abort();
          await requested;
          answered.resolve();

          expect(queuedSendOutcome(cancel.signal)).toBe('sent');
          expect(hostCommand).toHaveBeenCalledOnce();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });
      it('should take back an interrupting send cancelled before its steer reached the host', async () => {
        const chatId = testChatId('composer_cancel_steering');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        try {
          publishLogRows(store, chatId, runningRows(testRunId('old')));
          const persisted = watchedWrite({
            store,
            client: deps.client,
            path: chatMessageQueuePath(projectId, chatId),
            chatId,
          });
          const cancel = new AbortController();

          const requested = store.requestTurn(
            chatId,
            { ...queuedGesture('interrupting'), queueIntent: { steerRunId: testRunId('old') } },
            { signal: cancel.signal },
          );
          await vi.waitFor(() => {
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              items: [{ id: 'interrupting', steer: { type: 'cancel' } }],
            });
          });
          cancel.abort();
          persisted.resolve();
          await requested;

          expect(queuedSendOutcome(cancel.signal)).toBe('cancelled');
          expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({ items: [] });
          expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
          expect(hostCommand).not.toHaveBeenCalled();
        } finally {
          unpublish();
          store.release(chatId);
        }
      });

      it('should return a send its host refused without applying it to the composer, sent once (H-1)', async () => {
        const chatId = testChatId('departing_host_refusal');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        hostCommand.mockImplementationOnce(async (command) => ({
          commandId: command.commandId,
          generation: 1,
          status: 'refused',
          effect: 'not-applied',
          code: 'HOST_NOT_PAIRED',
          message: 'This host is not paired.',
        }));
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('refused_host'));
          await vi.waitFor(() => {
            expect(session.draftActorRef.getSnapshot().context.draftText).toBe('refused_host');
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({ items: [] });
          });
          /* The machine's refused state carries no reason: the stamped gesture refusal is the one carrier (turn reduction TF5). */
          expect(session.stateActorRef.getSnapshot().matches({ run: 'refused' })).toBe(true);
          expect(store.hostWaitOf(chatId)).toBeUndefined();
          expect(hostCommand).toHaveBeenCalledOnce();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should leave a refused send editable in the outbox when the composer holds new text (H-1)', async () => {
        const chatId = testChatId('departing_host_refusal_kept');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        hostCommand.mockImplementationOnce(async (command) => {
          session.draftActorRef.send({ type: 'setDraftText', text: 'a newer thought' });
          return {
            commandId: command.commandId,
            generation: 1,
            status: 'refused',
            effect: 'not-applied',
            code: 'EXTERNAL_AGENT_UNAVAILABLE',
            message: 'That agent is not available on this host.',
          };
        });
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('kept'));
          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().context.error).toContain('This message wasn’t sent');
          });
          const saved = deps.client.json(chatMessageQueuePath(projectId, chatId)) as {
            items: ReadonlyArray<Record<string, unknown>>;
          };
          expect(saved.items).toHaveLength(1);
          expect(saved.items[0]).not.toHaveProperty('command');
          expect(saved.items[0]).not.toHaveProperty('commandPlacement');
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('a newer thought');
          expect(hostCommand).toHaveBeenCalledOnce();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should return a refused send to the composer instead of holding it as undelivered', async () => {
        const chatId = testChatId('departing_refused');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => {
          throw new Error('You have no credits left.');
        });
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('refused'));
          await vi.waitFor(() => {
            expect(session.draftActorRef.getSnapshot().context.draftText).toBe('refused');
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({ items: [] });
          });
          expect(session.messageQueueRef.getSnapshot().context.error).toBeUndefined();
          expect(store.departingSendOf(chatId)).toBeUndefined();
          expect(hostCommand).not.toHaveBeenCalled();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should not send a cancel, or stay stopping, when Stop finds no live run', async () => {
        const chatId = testChatId('stop_without_run');
        const { store, hostCommand, unpublish } = await open(chatId, departingProject);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
          });
          expect(hostCommand).not.toHaveBeenCalled();
        } finally {
          unpublish();
          store.release(chatId);
        }
      });

      it.each(['refused', 'thrown'] as const)(
        'should offer Stop again when the cancel is %s (audit A-5)',
        async (outcome) => {
          const chatId = testChatId(`stop_${outcome}`);
          const { store, hostCommand, unpublish } = await open(chatId, departingProject);
          hostCommand.mockImplementation(async (command) => {
            if (outcome === 'thrown') {
              throw new Error('host closed');
            }
            return {
              commandId: command.commandId,
              generation: 1,
              status: 'refused',
              effect: 'not-applied',
              code: 'HOST_CLOSED',
              message: 'The host closed',
            };
          });
          try {
            publishLogRows(store, chatId, runningRows(testRunId('live')));
            store.stopRun(chatId, 'stop-button');
            await vi.waitFor(() => {
              expect(hostCommand).toHaveBeenCalledWith(expect.objectContaining({ type: 'cancel' }));
              expect(store.isStopping(chatId)).toBe(false);
            });
          } finally {
            unpublish();
            store.release(chatId);
          }
        },
      );

      /* HA5 (STOP-SILENT): a refused Stop is a refused gesture, so its card shows over the live run, not hidden. */
      it('should show a Stop the host refused with HOST_FAULT over the run it aimed at', async () => {
        const chatId = testChatId('stop_host_fault');
        const { store, session, hostCommand, unpublish } = await open(chatId, departingProject);
        hostCommand.mockImplementation(async (command) => ({
          commandId: command.commandId,
          generation: 1,
          status: 'refused',
          effect: 'not-applied',
          code: 'HOST_FAULT',
          message: 'The host hit a defect.',
        }));
        const persisted: ChatError[] = [];
        spyOnSend(session.persistenceActorRef, (event) => {
          if (event.type === 'setPersistedError') {
            persisted.push(event.error);
          }
        });
        try {
          publishLogRows(store, chatId, runningRows(testRunId('live')));
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(persisted).toEqual([expect.objectContaining({ code: 'HOST_FAULT' })]);
          });
          expect(persisted[0]?.details).toMatchObject({ runId: testRunId('live'), commandType: 'cancel' });
          expect(
            selectVisibleChatError({
              persistedError: persisted[0],
              projection: store.getProjection(chatId),
              attachmentStatus: 'attached',
            })?.code,
          ).toBe('HOST_FAULT');
        } finally {
          unpublish();
          store.release(chatId);
        }
      });

      it('should send a Stop pressed before the host attached once it attaches (audit A-5)', async () => {
        const chatId = testChatId('stop_owed');
        const projectId = departingProject;
        const { store, hostCommand, unpublish } = await open(chatId, projectId);
        unpublish();
        publishLogRows(store, chatId, runningRows(testRunId('live')));
        store.stopRun(chatId, 'stop-button');
        expect(store.isStopping(chatId)).toBe(true);
        expect(hostCommand).not.toHaveBeenCalled();
        const client = { hostCommand, close: vi.fn(async () => undefined) } as unknown as AgentHostClient;
        const reattach = store.publishProjectHostConnector(projectId, async () => client);
        try {
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledWith(
              expect.objectContaining({
                type: 'cancel',
                payload: { chatId, runId: testRunId('live'), withdraw: true },
              }),
            );
          });
        } finally {
          reattach();
          store.release(chatId);
        }
      });
      it('should hold work queued behind a send taken back with Stop until Send now', async () => {
        const chatId = testChatId('departing_withdrawn_behind');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const admission = pending<never>();
        const admit = vi.fn(async () => admission.promise);
        const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, admit);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('first'));
          await vi.waitFor(() => {
            expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
          });
          await store.requestTurn(chatId, queuedGesture('behind'));
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(session.draftActorRef.getSnapshot().context.draftText).toBe('first');
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              items: [{ id: 'behind', held: true }],
            });
          });
          await new Promise((resolve) => {
            setTimeout(resolve, 50);
          });
          /* Like work behind a stopped run, it waits for the person: no second admission, nothing sent. */
          expect(admit).toHaveBeenCalledOnce();
          expect(hostCommand).not.toHaveBeenCalled();
          expect(store.departingSendOf(chatId)).toBeUndefined();
          expect(session.messageQueueRef.getSnapshot().context.items.map(({ id }) => id)).toEqual(['behind']);
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      /* Superseded by turn reduction difference 6 (W6b): the sidebar Stop withdraws the gesture being admitted, so a
       * send stopped by closing its chat goes back to the composer as from the composer's Stop. It used to go out. */
      it('should take a send back to the composer when its chat is closed during admission', async () => {
        const chatId = testChatId('departing_closed');
        const { store, session, unpublish } = await open(chatId, departingProject);
        const admission = pending<never>();
        const unadmit = publishChatTurnAdmission(session.key, async () => admission.promise);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('closing'));
          await vi.waitFor(() => {
            expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
          });
          store.stopRun(chatId, 'close-chat');
          expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(false);
          await vi.waitFor(() => {
            expect(session.draftActorRef.getSnapshot().context.draftText).toBe('closing');
            expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
          });
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      /* Staging re-check 7: a refused send kept in the outbox (the composer held other text) named its reason in the
       * strip as the gateway's raw JSON, read aloud as a second alert. The chat's failure region already says why. */
      it("should say a kept refused send wasn't sent without the failure's raw text", async () => {
        /* A `chat_` id: the chat's record takes the stamped refusal only for a valid chat id. */
        const chatId = testChatId('chat_departing_refused_coded');
        const projectId = departingProject;
        const { store, session, deps, unpublish } = await open(chatId, projectId);
        const coded = JSON.stringify({
          category: 'auth',
          title: 'Authentication Error',
          message: 'Sign in to use Opus 5.5.',
          code: 'AUTH_REQUIRED',
        });
        let refuse: (error: Error) => void = () => undefined;
        const refusal = new Promise<never>((_resolve, reject) => {
          refuse = reject;
        });
        const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => refusal);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('refused_coded'));
          await vi.waitFor(() => {
            expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
          });
          session.draftActorRef.send({ type: 'setDraftText', text: 'refused_coded abc' });
          /* The turn host stamps the refusal as the gesture's, on the chat's record, before its admission fails (TF5,
           * TD4 rule 3). */
          const stamped = parseAdmissionFailureForPersistence(new Error(coded));
          holdRecord(deps, chatRow(chatId, projectId));
          session.persistenceActorRef.send({ type: 'setPersistedError', error: stamped });
          await vi.waitFor(() => {
            expect(session.persistenceActorRef.getSnapshot().matches({ errorPersistence: 'idle' })).toBe(true);
          });
          refuse(new Error(coded));
          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().context.error).toBeDefined();
          });
          /* The reason is the stamped gesture refusal's (TF5): the machine's refused state carries none. */
          expect(session.stateActorRef.getSnapshot().matches({ run: 'refused' })).toBe(true);
          expect(session.messageQueueRef.getSnapshot().context.error).toBe('This message wasn’t sent.');
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should keep a refused send in its place when others wait behind it', async () => {
        const chatId = testChatId('departing_refused_behind');
        const projectId = departingProject;
        const { store, session, deps, unpublish } = await open(chatId, projectId);
        let refuse: (error: Error) => void = () => undefined;
        const refusal = new Promise<never>((_resolve, reject) => {
          refuse = reject;
        });
        const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => refusal);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('refused'));
          await vi.waitFor(() => {
            expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
          });
          await store.requestTurn(chatId, queuedGesture('behind'));
          refuse(new Error('You have no credits left.'));
          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().context.error).toMatch(/wasn’t sent/u);
          });
          expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
            items: [{ id: 'refused' }, { id: 'behind' }],
          });
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('');
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should send a Stop once, however often the host attaches again', async () => {
        const chatId = testChatId('stop_once');
        const projectId = departingProject;
        const { store, hostCommand, unpublish } = await open(chatId, projectId);
        const answer = pending<Awaited<ReturnType<AgentHostClient['hostCommand']>>>();
        hostCommand.mockImplementationOnce(async () => answer.promise);
        publishLogRows(store, chatId, runningRows(testRunId('live')));
        store.stopRun(chatId, 'stop-button');
        await vi.waitFor(() => {
          expect(hostCommand).toHaveBeenCalledOnce();
        });
        unpublish();
        const client = mock<AgentHostClient>({ hostCommand, close: vi.fn(async () => undefined) });
        const reattach = store.publishProjectHostConnector(projectId, async () => client);
        try {
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
          expect(hostCommand).toHaveBeenCalledOnce();
          expect(store.isStopping(chatId)).toBe(true);
          answer.resolve({
            commandId: testCommandId('cancel'),
            generation: 1,
            status: 'applied',
            effect: 'durable',
            cursor: 3,
          });
        } finally {
          reattach();
          store.release(chatId);
        }
      });

      it('should send a Stop again without `withdraw` to a host that cannot read it', async () => {
        const chatId = testChatId('stop_older_host');
        const { store, hostCommand, unpublish } = await open(chatId, departingProject);
        hostCommand.mockImplementationOnce(async (command) => ({
          commandId: command.commandId,
          generation: 1,
          status: 'refused',
          effect: 'not-applied',
          code: 'COMMAND_UNREADABLE',
          message: 'Unrecognized key: "withdraw"',
        }));
        try {
          publishLogRows(store, chatId, runningRows(testRunId('live')));
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledTimes(2);
          });
          const [first, second] = hostCommand.mock.calls.map(([command]) => command);
          expect(first).toMatchObject({
            type: 'cancel',
            payload: { chatId, runId: testRunId('live'), withdraw: true },
          });
          expect(second).toEqual({ ...first, payload: { chatId, runId: testRunId('live') } });
          expect(store.isStopping(chatId)).toBe(true);
        } finally {
          unpublish();
          store.release(chatId);
        }
      });

      /* A stopped send is never lost, and never in two places. */
      it('should keep a send stopped during admission held in its place when the composer holds new text', async () => {
        const chatId = testChatId('departing_kept');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const admission = pending<never>();
        const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => admission.promise);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('kept'));
          await vi.waitFor(() => {
            expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
          });
          session.draftActorRef.send({ type: 'setDraftText', text: 'a newer thought' });

          store.stopRun(chatId, 'stop-button');

          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              items: [{ id: 'kept', held: true }],
            });
          });
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('a newer thought');
          expect(store.departingSendOf(chatId)).toBeUndefined();
          expect(session.messages.some((message) => message.id === 'kept')).toBe(false);
          expect(hostCommand).not.toHaveBeenCalled();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should take back a send that was steered in, like any other departing send', async () => {
        const chatId = testChatId('departing_steered');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const admission = pending<never>();
        const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => admission.promise);
        try {
          publishLogRows(store, chatId, runningRows(testRunId('old')));
          await store.requestTurn(chatId, queuedGesture('later'));
          await store.requestTurn(chatId, queuedGesture('urgent'));
          await store.steerQueuedMessage(chatId, messageIdSchema.parse('urgent'));
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          publishLogRows(store, chatId, [lifecycleRow(2, 'cancelled', testRunId('old'))], 2);
          await vi.waitFor(() => {
            expect(store.departingSendOf(chatId)).toBe('urgent');
            expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
          });

          store.stopRun(chatId, 'stop-button');

          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
            expect(session.draftActorRef.getSnapshot().context.draftText).toBe('urgent');
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              items: [{ id: 'later', held: true }],
            });
          });
          /* Only the steer's cancel went out: the taken-back send never started a run. */
          expect(hostCommand).toHaveBeenCalledOnce();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should park a steered send taken back into a busy composer, so only Send now takes it out', async () => {
        const chatId = testChatId('departing_steered_kept');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const admission = pending<never>();
        const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => admission.promise);
        try {
          publishLogRows(store, chatId, runningRows(testRunId('old')));
          await store.requestTurn(chatId, queuedGesture('urgent'));
          await store.steerQueuedMessage(chatId, messageIdSchema.parse('urgent'));
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          publishLogRows(store, chatId, [lifecycleRow(2, 'cancelled', testRunId('old'))], 2);
          await vi.waitFor(() => {
            expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
          });
          session.draftActorRef.send({ type: 'setDraftText', text: 'a newer thought' });

          store.stopRun(chatId, 'stop-button');

          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              items: [{ id: 'urgent', held: true }],
            });
          });
          /* Its steer was spent on the run it already ended: kept, it would read as Send now and go out on its own. */
          expect(
            (deps.client.json(chatMessageQueuePath(projectId, chatId)) as { items: Array<Record<string, unknown>> })
              .items[0],
          ).not.toHaveProperty('steer');
          store.refreshMessageQueue(chatId);
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
          expect(store.departingSendOf(chatId)).toBeUndefined();
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('a newer thought');
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should stop plainly, keeping the request in the thread, when the composer holds new text', async () => {
        const chatId = testChatId('stop_with_draft');
        const { store, session, hostCommand, unpublish } = await open(chatId, departingProject);
        try {
          publishLogRows(store, chatId, runningRows(testRunId('live')));
          session.draftActorRef.send({ type: 'setDraftText', text: 'a newer thought' });
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          expect(hostCommand.mock.calls[0]![0]).toMatchObject({
            type: 'cancel',
            payload: { chatId, runId: testRunId('live') },
          });
          expect(hostCommand.mock.calls[0]![0].payload).not.toHaveProperty('withdraw');
        } finally {
          unpublish();
          store.release(chatId);
        }
      });

      it('should let go of a Stop quietly when its run ended before the cancel arrived', async () => {
        const chatId = testChatId('stop_run_ended');
        const { store, session, hostCommand, unpublish } = await open(chatId, departingProject);
        hostCommand.mockImplementationOnce(async (command) => ({
          commandId: command.commandId,
          generation: 1,
          status: 'refused',
          effect: 'not-applied',
          code: 'RUN_NOT_LIVE',
          message: 'This run is not live.',
        }));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
          publishLogRows(store, chatId, runningRows(testRunId('live')));
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
            expect(store.isStopping(chatId)).toBe(false);
          });
          /* Nothing went wrong: no banner, no warning. */
          expect(warn.mock.calls.some(([label]) => label === '[ChatSessionStore] stop did not reach the host')).toBe(
            false,
          );
          expect(session.persistenceActorRef.getSnapshot().context.persistedError).toBeUndefined();
        } finally {
          warn.mockRestore();
          unpublish();
          store.release(chatId);
        }
      });

      it('should keep a send the host took back in the outbox, held, when the composer took new text first', async () => {
        const chatId = testChatId('withdrawn_into_draft');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('taken')),
            logRow(2, {
              runId: testRunId('taken'),
              type: 'message.appended',
              message: {
                id: testMessageId('msg_taken'),
                role: 'user',
                content: [{ type: 'text', text: 'Take me back' }],
              },
            }),
          ]);
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          expect(hostCommand.mock.calls[0]![0]).toMatchObject({ payload: { withdraw: true } });
          /* The person starts typing before the host's answer reaches the log. */
          session.draftActorRef.send({ type: 'setDraftText', text: 'a newer thought' });
          publishLogRows(
            store,
            chatId,
            [
              logRow(3, {
                runId: testRunId('taken'),
                type: 'run.lifecycle',
                state: 'cancelled',
                attempt: 1,
                detail: { code: 'TURN_WITHDRAWN', message: 'You took this request back.' },
              }),
            ],
            3,
          );
          await vi.waitFor(() => {
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              items: [{ held: true, message: { parts: [{ type: 'text', text: 'Take me back' }] } }],
            });
          });
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('a newer thought');
          expect(session.messages.some((message) => message.id === 'msg_taken')).toBe(false);
        } finally {
          unpublish();
          store.release(chatId);
        }
      });

      /* The host's take-back, for each way a return to the composer can fail. */
      const takenBackRows = (parts: ReadonlyArray<Record<string, unknown>>) => [
        ...runningRows(testRunId('taken')),
        logRow(2, {
          runId: testRunId('taken'),
          type: 'message.appended',
          message: { id: testMessageId('msg_taken'), role: 'user', content: parts },
        }),
      ];
      const takenBackEnd = logRow(3, {
        runId: testRunId('taken'),
        type: 'run.lifecycle',
        state: 'cancelled',
        attempt: 1,
        detail: { code: 'TURN_WITHDRAWN', message: 'You took this request back.' },
      });

      it('should ask the outbox again for a request the host took back while the composer holds new text', async () => {
        const chatId = testChatId('withdrawn_write_retried');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const write = deps.client.writeFile.bind(deps.client);
        let failures = 1;
        vi.spyOn(deps.client, 'writeFile').mockImplementation(async (path, bytes) => {
          if (
            failures > 0 &&
            path === chatMessageQueuePath(projectId, chatId) &&
            new TextDecoder().decode(bytes).includes('Take me back')
          ) {
            failures -= 1;
            throw new Error('EIO');
          }
          await write(path, bytes);
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
          publishLogRows(store, chatId, takenBackRows([{ type: 'text', text: 'Take me back' }]));
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          session.draftActorRef.send({ type: 'setDraftText', text: 'a newer thought' });
          publishLogRows(store, chatId, [takenBackEnd], 3);
          await vi.waitFor(() => {
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              items: [{ held: true, message: { parts: [{ type: 'text', text: 'Take me back' }] } }],
            });
          });
          expect(failures).toBe(0);
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('a newer thought');
          expect(session.persistenceActorRef.getSnapshot().context.persistedError).toBeUndefined();
        } finally {
          warn.mockRestore();
          unpublish();
          store.release(chatId);
        }
      });

      it('should keep a taken-back request parked when its attachment cannot be copied to the composer', async () => {
        const chatId = testChatId('withdrawn_copy_failed');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        /* The chat's copy of the image is missing, so the composer cannot take its own. */
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
          publishLogRows(
            store,
            chatId,
            takenBackRows([
              { type: 'text', text: 'Keep my image' },
              { type: 'file-ref', path: pngUrl, mimeType: 'image/png' },
            ]),
          );
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          publishLogRows(store, chatId, [takenBackEnd], 3);
          await vi.waitFor(() => {
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              items: [{ held: true, message: { parts: [{ type: 'text', text: 'Keep my image' }, { type: 'file' }] } }],
            });
            expect(store.unqueuedSendOf(chatId)).toBeUndefined();
          });
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('');
        } finally {
          warn.mockRestore();
          unpublish();
          store.release(chatId);
        }
      });

      it('should keep a taken-back request parked until the composer record holds it', async () => {
        const chatId = testChatId('withdrawn_draft_unsaved');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const write = deps.client.writeFile.bind(deps.client);
        vi.spyOn(deps.client, 'writeFile').mockImplementation(async (path, bytes) => {
          if (path === composerPath(projectId, chatId)) {
            throw new Error('EIO');
          }
          await write(path, bytes);
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
          publishLogRows(store, chatId, takenBackRows([{ type: 'text', text: 'Take me back' }]));
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          publishLogRows(store, chatId, [takenBackEnd], 3);
          await vi.waitFor(() => {
            expect(session.draftActorRef.getSnapshot().context.draftText).toBe('Take me back');
            expect(store.unqueuedSendOf(chatId)).toBeUndefined();
          });
          /* The composer shows it but could not save it: the outbox keeps its durable copy, held for Send now. */
          expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
            items: [{ held: true, message: { parts: [{ type: 'text', text: 'Take me back' }] } }],
          });
        } finally {
          warn.mockRestore();
          unpublish();
          store.release(chatId);
        }
      });

      it('should leave a parked send queued when another page sends it while it returns to the composer', async () => {
        const chatId = testChatId('withdrawn_sent_elsewhere');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        deps.client.files.set(`${chatAttachmentsDirectory(projectId, chatId)}/${pngHash}.png`, pngBytes);
        const copying = pending<undefined>();
        const write = deps.client.writeFile.bind(deps.client);
        vi.spyOn(deps.client, 'writeFile').mockImplementation(async (path, bytes) => {
          if (path.startsWith(draftAttachmentsDirectory(projectId, chatId))) {
            await copying.promise;
          }
          await write(path, bytes);
        });
        try {
          publishLogRows(
            store,
            chatId,
            takenBackRows([
              { type: 'text', text: 'Send me from there' },
              { type: 'file-ref', path: pngUrl, mimeType: 'image/png' },
            ]),
          );
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          publishLogRows(store, chatId, [takenBackEnd], 3);
          const parked = await vi.waitFor(() => {
            const [entry] = session.messageQueueRef.getSnapshot().context.items;
            expect(entry?.held).toBe(true);
            return entry!;
          });
          /* Send now, as another page would press it, while this page still copies the image. */
          await store.steerQueuedMessage(chatId, parked.id);
          copying.resolve(undefined);
          await vi.waitFor(() => {
            expect(deps.client.files.has(`${draftAttachmentsDirectory(projectId, chatId)}/${pngHash}.png`)).toBe(true);
          });
          await new Promise((resolve) => {
            setTimeout(resolve, 50);
          });
          /* It went out from there, so it does not come back here as well. */
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('');
          expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
            items: [{ id: parked.id, steer: { type: 'cancel' } }],
          });
        } finally {
          unpublish();
          store.release(chatId);
        }
      });

      it('should not send a Stop again without `withdraw` once that Stop has settled', async () => {
        const chatId = testChatId('stop_older_host_settled');
        const { store, hostCommand, unpublish } = await open(chatId, departingProject);
        const answer = pending<Awaited<ReturnType<AgentHostClient['hostCommand']>>>();
        hostCommand.mockImplementationOnce(async () => answer.promise);
        try {
          publishLogRows(store, chatId, runningRows(testRunId('live')));
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          /* The run ends, and the Stop with it, before the older host's refusal arrives. */
          publishLogRows(store, chatId, [lifecycleRow(2, 'cancelled', testRunId('live'))], 2);
          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
          });
          answer.resolve({
            commandId: hostCommand.mock.calls[0]![0].commandId,
            generation: 1,
            status: 'refused',
            effect: 'not-applied',
            code: 'COMMAND_UNREADABLE',
            message: 'Unrecognized key: "withdraw"',
          });
          await Promise.resolve();
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
          expect(hostCommand).toHaveBeenCalledOnce();
        } finally {
          unpublish();
          store.release(chatId);
        }
      });

      it('should stop calling a handed-over send departing once the log has its request', async () => {
        const chatId = testChatId('departing_logged');
        const { store, session, unpublish } = await open(chatId, departingProject);
        const unadmit = queueAdmission(session.key);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('first'));
          await vi.waitFor(() => {
            expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
          });
          expect(store.departingSendOf(chatId)).toBe('first');
          publishLogRows(
            store,
            chatId,
            [
              lifecycleRow(3, 'admitted', testRunId('req_first')),
              lifecycleRow(4, 'running', testRunId('req_first')),
              logRow(5, {
                runId: testRunId('req_first'),
                type: 'message.appended',
                message: { id: testMessageId('first'), role: 'user', content: [{ type: 'text', text: 'first' }] },
              }),
            ],
            3,
          );
          /* Still running, but its own rows describe it now: the cue reads the run, and the request can be edited. */
          await vi.waitFor(() => {
            expect(store.departingSendOf(chatId)).toBeUndefined();
          });
          expect(session.messages.filter((message) => message.id === 'first')).toHaveLength(1);
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should return a send the host took back even when its Stop was let go first', async () => {
        const chatId = testChatId('withdrawn_after_release');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        hostCommand.mockRejectedValueOnce(new Error('Channel closed'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('taken')),
            logRow(2, {
              runId: testRunId('taken'),
              type: 'message.appended',
              message: {
                id: testMessageId('msg_taken'),
                role: 'user',
                content: [{ type: 'text', text: 'Take me back' }],
              },
            }),
          ]);
          store.stopRun(chatId, 'stop-button');
          /* The answer was lost, so the Stop is offered again; the keyed cancel had still landed. */
          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
          });
          publishLogRows(
            store,
            chatId,
            [
              logRow(3, {
                runId: testRunId('taken'),
                type: 'run.lifecycle',
                state: 'cancelled',
                attempt: 1,
                detail: { code: 'TURN_WITHDRAWN', message: 'You took this request back.' },
              }),
            ],
            3,
          );
          await vi.waitFor(() => {
            expect(session.draftActorRef.getSnapshot().context.draftText).toBe('Take me back');
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({ items: [] });
          });
          expect(session.messages.some((message) => message.id === 'msg_taken')).toBe(false);
        } finally {
          warn.mockRestore();
          unpublish();
          store.release(chatId);
        }
      });

      it('should finish a take-back as it started when Stop is pressed again', async () => {
        const chatId = testChatId('departing_stopped_twice');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const admission = pending<never>();
        const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => admission.promise);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('twice'));
          await vi.waitFor(() => {
            expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
          });

          store.stopRun(chatId, 'stop-button');
          store.stopRun(chatId, 'stop-button');
          /* The send is neither departing nor queued while it goes back. */
          expect(store.isStopping(chatId)).toBe(true);
          expect(store.unqueuedSendOf(chatId)).toBe('twice');

          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
            expect(session.draftActorRef.getSnapshot().context.draftText).toBe('twice');
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({ items: [] });
          });
          expect(hostCommand).not.toHaveBeenCalled();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should keep a send taken back during admission held when the composer takes new text before it returns', async () => {
        const chatId = testChatId('departing_raced');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        const admission = pending<never>();
        const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => admission.promise);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('raced'));
          await vi.waitFor(() => {
            expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
          });

          store.stopRun(chatId, 'stop-button');
          /* The person types before the outbox has let go of the send. */
          session.draftActorRef.send({ type: 'setDraftText', text: 'a newer thought' });

          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              items: [{ id: 'raced', held: true }],
            });
          });
          expect(session.draftActorRef.getSnapshot().context.draftText).toBe('a newer thought');
          expect(store.unqueuedSendOf(chatId)).toBeUndefined();
          expect(hostCommand).not.toHaveBeenCalled();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should hold the sends queued behind a turn the host took back until Send now', async () => {
        const chatId = testChatId('withdrawn_followers');
        const projectId = departingProject;
        const { store, session, deps, hostCommand, unpublish } = await open(chatId, projectId);
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('taken')),
            logRow(2, {
              runId: testRunId('taken'),
              type: 'message.appended',
              message: {
                id: testMessageId('msg_taken'),
                role: 'user',
                content: [{ type: 'text', text: 'Take me back' }],
              },
            }),
          ]);
          await store.requestTurn(chatId, queuedGesture('later'));
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          publishLogRows(
            store,
            chatId,
            [
              logRow(3, {
                runId: testRunId('taken'),
                type: 'run.lifecycle',
                state: 'cancelled',
                attempt: 1,
                detail: { code: 'TURN_WITHDRAWN', message: 'You took this request back.' },
              }),
            ],
            3,
          );
          await vi.waitFor(() => {
            expect(session.draftActorRef.getSnapshot().context.draftText).toBe('Take me back');
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({
              items: [{ id: 'later', held: true }],
            });
          });
        } finally {
          unpublish();
          store.release(chatId);
        }
      });

      it('should let go of a Stop once its own run ended, even when a later run is already current', async () => {
        const chatId = testChatId('stop_aimed_run');
        const { store, hostCommand, unpublish } = await open(chatId, departingProject);
        const unadmit = queueAdmission({ routeKey: departingProject, chatId });
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('first'));
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          publishLogRows(
            store,
            chatId,
            [lifecycleRow(3, 'admitted', testRunId('req_first')), lifecycleRow(4, 'running', testRunId('req_first'))],
            3,
          );
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledTimes(2);
          });
          expect(store.isStopping(chatId)).toBe(true);
          /* One catch-up batch: the stopped run's end, then another page's run already under way. */
          publishLogRows(
            store,
            chatId,
            [
              lifecycleRow(5, 'cancelled', testRunId('req_first')),
              lifecycleRow(6, 'admitted', 'other'),
              lifecycleRow(7, 'running', 'other'),
            ],
            5,
          );
          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
          });
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should never let a late answer to an earlier cancel settle a later Stop of the same run', async () => {
        const chatId = testChatId('stop_stale_answer');
        const { store, hostCommand, unpublish } = await open(chatId, departingProject);
        const first = pending<Awaited<ReturnType<AgentHostClient['hostCommand']>>>();
        hostCommand.mockImplementationOnce(async () => first.promise);
        const second = pending<Awaited<ReturnType<AgentHostClient['hostCommand']>>>();
        hostCommand.mockImplementationOnce(async () => second.promise);
        try {
          publishLogRows(store, chatId, runningRows(testRunId('live')));
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          /* The run ends, then resumes under the same id, and the person stops it again. */
          publishLogRows(store, chatId, [lifecycleRow(2, 'cancelled', testRunId('live'))], 2);
          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
          });
          publishLogRows(
            store,
            chatId,
            [
              logRow(3, { runId: testRunId('live'), type: 'run.lifecycle', state: 'admitted', attempt: 2 }),
              logRow(4, { runId: testRunId('live'), type: 'run.lifecycle', state: 'running', attempt: 2 }),
            ],
            3,
          );
          await vi.waitFor(() => {
            expect(store.getProjection(chatId)?.ledger.runs[testRunId('live')]?.lifecycle).toBe('running');
          });
          store.stopRun(chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledTimes(2);
          });
          first.resolve({
            commandId: startCommandIdOf(testRunId('req_first')),
            generation: 1,
            status: 'refused',
            effect: 'not-applied',
            code: 'RUN_NOT_LIVE',
            message: 'This run is not live.',
          });
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
          expect(store.isStopping(chatId)).toBe(true);
        } finally {
          unpublish();
          store.release(chatId);
        }
      });

      it('should not call a send departing when the log ended its run while its acceptance was written', async () => {
        const chatId = testChatId('handoff_ended_during_ack');
        const projectId = departingProject;
        const { store, deps, unpublish } = await open(chatId, projectId);
        const unadmit = queueAdmission({ routeKey: projectId, chatId });
        const acknowledging = pending<undefined>();
        const written = pending<undefined>();
        const write = deps.client.writeFile.bind(deps.client);
        vi.spyOn(deps.client, 'writeFile').mockImplementation(async (path, bytes) => {
          if (
            path === chatMessageQueuePath(projectId, chatId) &&
            new TextDecoder().decode(bytes).includes(`"afterRunId":"${testRunId('req_first')}"`)
          ) {
            written.resolve(undefined);
            await acknowledging.promise;
          }
          await write(path, bytes);
        });
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('first'));
          await written.promise;
          publishLogRows(
            store,
            chatId,
            [
              lifecycleRow(3, 'admitted', testRunId('req_first')),
              lifecycleRow(4, 'running', testRunId('req_first')),
              logRow(5, {
                runId: testRunId('req_first'),
                type: 'message.appended',
                message: { id: testMessageId('first'), role: 'user', content: [{ type: 'text', text: 'first' }] },
              }),
              lifecycleRow(6, 'completed', testRunId('req_first')),
            ],
            3,
          );
          acknowledging.resolve(undefined);
          await vi.waitFor(() => {
            expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toMatchObject({ items: [] });
            expect(store.departingSendOf(chatId)).toBeUndefined();
          });
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
          expect(store.departingSendOf(chatId)).toBeUndefined();
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should still stop a run the host accepted when this page could not record the acceptance', async () => {
        const chatId = testChatId('stop_ack_failed');
        const { store, deps, hostCommand, unpublish } = await open(chatId, departingProject);
        const answer = pending<Awaited<ReturnType<AgentHostClient['hostCommand']>>>();
        hostCommand.mockImplementationOnce(async () => answer.promise);
        const unadmit = queueAdmission({ routeKey: departingProject, chatId });
        /* The acknowledgement's write, which hands the run over and lets go of the entry, fails once. */
        const write = deps.client.writeFile.bind(deps.client);
        let failures = 1;
        vi.spyOn(deps.client, 'writeFile').mockImplementation(async (path, bytes) => {
          if (
            failures > 0 &&
            path === chatMessageQueuePath(departingProject, chatId) &&
            new TextDecoder().decode(bytes).includes(`"afterRunId":"${testRunId('req_first')}"`)
          ) {
            failures -= 1;
            throw new Error('Disk full');
          }
          await write(path, bytes);
        });
        try {
          publishLogRows(store, chatId, [
            ...runningRows(testRunId('old')),
            lifecycleRow(2, 'completed', testRunId('old')),
          ]);
          await store.requestTurn(chatId, queuedGesture('first'));
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledOnce();
          });
          store.stopRun(chatId, 'stop-button');
          answer.resolve({
            commandId: startCommandIdOf(testRunId('req_first')),
            generation: 1,
            status: 'applied',
            effect: 'durable',
            cursor: 3,
          });
          publishLogRows(
            store,
            chatId,
            [lifecycleRow(3, 'admitted', testRunId('req_first')), lifecycleRow(4, 'running', testRunId('req_first'))],
            3,
          );
          await vi.waitFor(() => {
            expect(hostCommand).toHaveBeenCalledTimes(2);
          });
          expect(hostCommand.mock.calls[1]![0]).toMatchObject({
            type: 'cancel',
            payload: { runId: testRunId('req_first') },
          });
        } finally {
          unadmit();
          unpublish();
          store.release(chatId);
        }
      });

      it('should keep a replayed send in the thread from its acceptance until the log has it', async () => {
        const chatId = testChatId('replay_accepted_shown');
        const projectId = departingProject;
        const first = await open(chatId, projectId);
        const unadmit = queueAdmission({ routeKey: projectId, chatId });
        first.hostCommand.mockRejectedValueOnce(new Error('Acknowledgement lost'));
        publishLogRows(first.store, chatId, []);
        await first.store.requestTurn(chatId, queuedGesture('replayed'));
        await vi.waitFor(() => {
          expect(first.session.messageQueueRef.getSnapshot().matches('failed')).toBe(true);
        });
        first.unpublish();
        first.store.release(chatId);
        const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
        store.setDependencies(first.deps);
        const session = store.acquire(chatId, projectId);
        await vi.waitFor(() => {
          expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
        });
        const unadmitReopened = queueAdmission(session.key);
        const replay = vi.fn<AgentHostClient['hostCommand']>(async () => ({
          commandId: startCommandIdOf(testRunId('req_replayed')),
          generation: 2,
          status: 'applied',
          effect: 'durable',
          cursor: 1,
        }));
        const client = mock<AgentHostClient>({
          catchUp: writerOwnedCatchUp,
          hostCommand: replay,
          close: vi.fn(async () => undefined),
        });
        const disconnect = store.publishProjectHostConnector(projectId, async () => client);
        try {
          publishLogRows(store, chatId, []);
          store.refreshMessageQueue(chatId);
          /* Accepted, and out of the outbox, before the log has its rows: the thread still shows it. */
          await vi.waitFor(() => {
            expect(replay).toHaveBeenCalledOnce();
            expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
          });
          expect(session.messages.filter((message) => message.id === 'replayed')).toHaveLength(1);
        } finally {
          disconnect();
          unadmitReopened();
          unadmit();
          store.release(chatId);
        }
      });

      /* HA5 (I1): a replayed send that meets a `never` code ends with that code's card, not the host's sentence. */
      it('should end a replayed send refused WIRE_VERSION_UNSUPPORTED with its card', async () => {
        const chatId = testChatId('replay_wire_version');
        const projectId = departingProject;
        const first = await open(chatId, projectId);
        const unadmit = queueAdmission({ routeKey: projectId, chatId });
        first.hostCommand.mockRejectedValueOnce(new Error('Acknowledgement lost'));
        publishLogRows(first.store, chatId, []);
        await first.store.requestTurn(chatId, queuedGesture('replayed_wire'));
        await vi.waitFor(() => {
          expect(first.session.messageQueueRef.getSnapshot().matches('failed')).toBe(true);
        });
        first.unpublish();
        first.store.release(chatId);
        const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
        store.setDependencies(first.deps);
        const session = store.acquire(chatId, projectId);
        await vi.waitFor(() => {
          expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
        });
        const persisted: ChatError[] = [];
        spyOnSend(session.persistenceActorRef, (event) => {
          if (event.type === 'setPersistedError') {
            persisted.push(event.error);
          }
        });
        const unadmitReopened = queueAdmission(session.key);
        const replay = vi.fn<AgentHostClient['hostCommand']>(async (command) => ({
          commandId: command.commandId,
          generation: 2,
          status: 'refused',
          effect: 'not-applied',
          code: 'WIRE_VERSION_UNSUPPORTED',
          message: 'The host speaks wire version 3.',
        }));
        const client = mock<AgentHostClient>({
          catchUp: writerOwnedCatchUp,
          hostCommand: replay,
          close: vi.fn(async () => undefined),
        });
        const disconnect = store.publishProjectHostConnector(projectId, async () => client);
        try {
          publishLogRows(store, chatId, []);
          store.refreshMessageQueue(chatId);
          await vi.waitFor(() => {
            expect(persisted).toEqual([
              expect.objectContaining({
                code: 'WIRE_VERSION_UNSUPPORTED',
                requestId: startCommandIdOf(testRunId('req_replayed_wire')),
              }),
            ]);
            expect(session.messageQueueRef.getSnapshot().context.error).toBe('Your message wasn’t sent.');
          });
          expect(cardOf(persisted[0]?.code, errorCategory.generic)).toMatchObject({ category: 'updateHost' });
        } finally {
          disconnect();
          unadmitReopened();
          unadmit();
          store.release(chatId);
        }
      });

      it('should let go of a Stop waiting for a replayed send whose replay the host refused', async () => {
        const chatId = testChatId('stop_refused_replay');
        const projectId = departingProject;
        const first = await open(chatId, projectId);
        const unadmit = queueAdmission({ routeKey: projectId, chatId });
        first.hostCommand.mockRejectedValueOnce(new Error('Acknowledgement lost'));
        publishLogRows(first.store, chatId, []);
        await first.store.requestTurn(chatId, queuedGesture('replayed'));
        await vi.waitFor(() => {
          expect(first.session.messageQueueRef.getSnapshot().matches('failed')).toBe(true);
        });
        first.unpublish();
        first.store.release(chatId);
        const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
        store.setDependencies(first.deps);
        const session = store.acquire(chatId, projectId);
        await vi.waitFor(() => {
          expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
        });
        const unadmitReopened = queueAdmission(session.key);
        const answer = pending<Awaited<ReturnType<AgentHostClient['hostCommand']>>>();
        const replay = vi.fn<AgentHostClient['hostCommand']>(async () => answer.promise);
        const client = mock<AgentHostClient>({
          catchUp: writerOwnedCatchUp,
          hostCommand: replay,
          close: vi.fn(async () => undefined),
        });
        const disconnect = store.publishProjectHostConnector(projectId, async () => client);
        try {
          publishLogRows(store, chatId, []);
          store.refreshMessageQueue(chatId);
          await vi.waitFor(() => {
            expect(replay).toHaveBeenCalledOnce();
            expect(store.departingSendOf(chatId)).toBe('replayed');
          });
          store.stopRun(chatId, 'stop-button');
          expect(store.isStopping(chatId)).toBe(true);
          answer.resolve({
            commandId: startCommandIdOf(testRunId('req_replayed')),
            generation: 2,
            status: 'refused',
            effect: 'not-applied',
            code: 'RUN_ID_TAKEN',
            message: 'This run id is taken.',
          });
          await vi.waitFor(() => {
            expect(store.isStopping(chatId)).toBe(false);
          });
          /* The cancel waited for a run that never started, so none was sent. */
          expect(replay).toHaveBeenCalledOnce();
        } finally {
          disconnect();
          unadmitReopened();
          unadmit();
          store.release(chatId);
        }
      });
    });

    it('should retain a streaming follow-up without cancelling the active run', async () => {
      const { store, hostCommand, unpublish } = await open(testChatId('chat_queue'), projectQueue);
      try {
        publishLogRows(store, testChatId('chat_queue'), runningRows('run_streaming'));
        await store.requestTurn(testChatId('chat_queue'), {
          kind: 'send',
          message: {
            id: testMessageId('msg_followup'),
            role: 'user',
            parts: [{ type: 'text', text: 'There is no scope too large here' }],
          },
        });
        expect(hostCommand.mock.calls.filter(([command]) => command.type === 'cancel')).toEqual([]);
      } finally {
        unpublish();
        store.release(testChatId('chat_queue'));
      }
    });

    it('restores a cancelled user-only turn and its attachment only after the host confirms cancellation', async () => {
      const chatId = testChatId('chat_projected_empty_cancel');
      const projectId = routeKeyFixture('project_projected_empty_cancel');
      const runId = testRunId('run_projected_empty_cancel');
      const { store, deps, session, hostCommand, unpublish } = await open(chatId, projectId);
      deps.client.files.set(`${chatAttachmentsDirectory(projectId, chatId)}/${pngHash}.png`, pngBytes);
      publishLogRows(store, chatId, [
        ...runningRows(runId),
        logRow(2, {
          runId,
          type: 'message.appended',
          message: {
            id: testMessageId('msg_projected_cancel'),
            role: 'user',
            content: [
              { type: 'text', text: 'Keep my prompt' },
              { type: 'file-ref', path: pngUrl, mimeType: 'image/png' },
            ],
          },
        }),
      ]);
      expect(store.getProjection(chatId)?.views[runId]?.user?.id).toBe('msg_projected_cancel');

      const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      store.stopRun(chatId, 'stop-button');
      await vi.waitFor(() => {
        expect(hostCommand).toHaveBeenCalledTimes(1);
      });
      const cancel = hostCommand.mock.calls[0]?.[0];
      expect(cancel?.type).toBe('cancel');
      /* The person's own Stop asks to take the request back; only this line says which gesture sent it. */
      // As JSON text: the desktop log flattens an object argument to `[object Object]`.
      expect(info).toHaveBeenCalledWith(
        '[ChatSessionStore] host cancel',
        JSON.stringify({ chatId, runId, withdraw: true, commandId: cancel?.commandId, origin: 'stop-button' }),
      );
      info.mockRestore();
      expect(session.draftActorRef.getSnapshot().context.draftText).toBe('');

      publishLogRows(
        store,
        chatId,
        [
          logRow(3, {
            runId,
            type: 'run.lifecycle',
            state: 'cancelled',
            attempt: 1,
            detail: { code: 'TURN_WITHDRAWN', message: 'You took this request back.' },
          }),
        ],
        3,
      );
      expect(store.getProjection(chatId)?.ledger.runs[runId]?.lifecycle).toBe('cancelled');
      await vi.waitFor(() => {
        expect(session.draftActorRef.getSnapshot().context).toMatchObject({
          draftText: 'Keep my prompt',
          draftAttachments: [{ hash: pngHash, mediaType: 'image/png' }],
        });
        expect(deps.client.files.get(`${draftAttachmentsDirectory(projectId, chatId)}/${pngHash}.png`)).toEqual(
          pngBytes,
        );
      });
      expect(store.getProjection(chatId)?.views[runId]?.user?.id).toBe('msg_projected_cancel');
      /* The message is in one place: back in the composer, and out of the thread (chat UX F2). */
      await vi.waitFor(() => {
        expect(session.messages.some((message) => message.id === 'msg_projected_cancel')).toBe(false);
      });
      expect(deps.commitCancelledDraftRestore).not.toHaveBeenCalled();
      expect(deps.patchChat.mock.calls.some(([, key]) => key === 'messages')).toBe(false);
      store.release(chatId);
      unpublish();
    });

    it('keeps a cancelled turn with assistant output in the transcript instead of restoring its draft', async () => {
      const chatId = testChatId('chat_projected_partial_cancel');
      const projectId = routeKeyFixture('project_projected_partial_cancel');
      const runId = testRunId('run_projected_partial_cancel');
      const { store, deps, session, hostCommand, unpublish } = await open(chatId, projectId);
      publishLogRows(store, chatId, [
        ...runningRows(runId),
        logRow(2, {
          runId,
          type: 'message.appended',
          message: { id: testMessageId('msg_partial_user'), role: 'user', content: 'Keep working' },
        }),
        logRow(3, {
          runId,
          type: 'message.appended',
          message: { id: testMessageId('msg_partial_assistant'), role: 'assistant', content: 'Partial answer' },
        }),
      ]);

      store.stopRun(chatId, 'stop-shortcut');
      await vi.waitFor(() => {
        expect(hostCommand).toHaveBeenCalledTimes(1);
      });
      publishLogRows(store, chatId, [lifecycleRow(4, 'cancelled', runId)], 4);
      await vi.waitFor(() => {
        expect(session.messages.flatMap((message) => message.parts)).toEqual(
          expect.arrayContaining([expect.objectContaining({ type: 'text', text: 'Partial answer' })]),
        );
      });
      expect(session.draftActorRef.getSnapshot().context.draftText).toBe('');
      expect(deps.commitCancelledDraftRestore).not.toHaveBeenCalled();
      store.release(chatId);
      unpublish();
    });
  });

  describe('hydration on acquire', () => {
    it('calls deps.getChat on first acquire so hydration kicks off', async () => {
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      store.setDependencies(deps);

      const sampleChat: ChatEntity = {
        id: chatNameSchema.parse('chat_a'),
        resourceId: storedProjectIdSchema.parse(resource1),
        name: '',
        messages: [],
        createdAt: 0,
        updatedAt: 0,
      };
      deps.getChat.mockResolvedValue(sampleChat);

      store.acquire(testChatId('chat_a'), resource1);

      // Microtask flush so the persistence actor's loadChatActor invokes deps.getChat.
      await Promise.resolve();
      await Promise.resolve();

      expect(deps.getChat).toHaveBeenCalledWith('chat_a', resource1);
    });

    it('persists both concurrent submissions without displacing either into the composer', async () => {
      const store = createStore();
      const session = store.acquire(testChatId('chat_two_sends'), keyResourceTwoSends);
      startTurnOwner(store, keyResourceTwoSends);
      const admitted = Promise.withResolvers<void>();
      const second = buildUserMessage({ text: 'second message' });
      publishChatTurnAdmission(session.key, async (gesture) => {
        await admitted.promise;
        return {
          runId: testRunId('run_two_sends'),
          attempt: 0,
          leaseTurnId: undefined,
          request:
            gesture.kind === 'send'
              ? { kind: 'send', message: gesture.message }
              : { kind: 'edit', messageId: testMessageId('msg_edit'), content: 'edited' },
        };
      });

      const first = store.requestTurn(testChatId('chat_two_sends'), {
        kind: 'send',
        message: buildUserMessage({ text: 'first message' }),
      });
      await Promise.resolve();
      const displacing = store.requestTurn(testChatId('chat_two_sends'), { kind: 'send', message: second });
      admitted.resolve();
      await Promise.all([first, displacing]);

      await vi.waitFor(() => {
        expect(session.messageQueueRef.getSnapshot().context.items.map((item) => item.message.parts)).toEqual([
          [{ type: 'text', text: 'first message' }],
          second.parts,
        ]);
      });

      store.release(testChatId('chat_two_sends'));
    });

    /* The same ordering with an `edit` doing the displacing: the edit rewinds to
     * a message the transcript still holds, so the only text at risk is the
     * send's — and its own `requestTurn` resolves last, holding the clear. */
    it('keeps a queued send intact when a transcript edit is submitted', async () => {
      const store = createStore();
      const session = store.acquire(testChatId('chat_send_then_edit'), keyResourceSendThenEdit);
      startTurnOwner(store, keyResourceSendThenEdit);
      const admitted = Promise.withResolvers<void>();
      publishChatTurnAdmission(session.key, async (gesture) => {
        await admitted.promise;
        return {
          runId: testRunId('run_send_then_edit'),
          attempt: 0,
          leaseTurnId: undefined,
          request:
            gesture.kind === 'send'
              ? { kind: 'send', message: gesture.message }
              : { kind: 'edit', messageId: testMessageId('msg_edit'), content: 'edited' },
        };
      });

      const sent = store.requestTurn(testChatId('chat_send_then_edit'), {
        kind: 'send',
        message: buildUserMessage({ text: 'unsent message' }),
      });
      await Promise.resolve();
      const edited = store.requestTurn(testChatId('chat_send_then_edit'), {
        kind: 'edit',
        messageId: testMessageId('msg_edit'),
        text: 'edited',
      });
      admitted.resolve();
      await Promise.all([sent, edited]);

      await vi.waitFor(() => {
        expect(session.messageQueueRef.getSnapshot().context.items[0]?.message.parts).toEqual([
          { type: 'text', text: 'unsent message' },
        ]);
      });

      store.release(testChatId('chat_send_then_edit'));
    });

    it('never shows a record transcript, before or after an authoritative empty host answer (P26, T4)', async () => {
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      const previous: MyUIMessage = {
        id: testMessageId('obsolete-user'),
        role: 'user',
        parts: [{ type: 'text', text: 'Old source' }],
      };
      deps.getChat.mockResolvedValue(chatRow('chat_verified_empty', project1, { messages: [previous] }));
      store.setDependencies(deps);
      const session = store.acquire(testChatId('chat_verified_empty'), project1);
      await settle();
      expect(session.messages).toEqual([]);
      publishLogPage(store, testChatId('chat_verified_empty'), [], { cursor: 0, endCursor: 0 });
      await vi.waitFor(() => {
        expect(session.messages).toEqual([]);
      });
      store.release(testChatId('chat_verified_empty'));
    });

    it('reports a loading transcript, never an empty one, before the load settles for a chat with history (U7)', async () => {
      const chatId = testChatId('chat_deferred_transcript');
      const projectId = routeKeyFixture('project_deferred_transcript');
      const runId = testRunId('run_deferred_transcript');
      const emptyChatId = testChatId('chat_deferred_transcript_empty');
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies(deps);
      /* I21: A12 makes the session report `transcript: loading | loaded | empty`, and this reads it once it exists.
       * Until then the session reports only its chat-row load and its messages, and a session out of that load with
       * no messages is what the lane shows as the empty chat. */
      type TranscriptState = 'loading' | 'loaded' | 'empty';
      const reportedTranscript = (session: ReturnType<StoreType['acquire']>): TranscriptState => {
        const declared = (session as { readonly transcript?: TranscriptState }).transcript;
        if (declared !== undefined) {
          return declared;
        }
        if (session.persistenceActorRef.getSnapshot().context.isLoadingChat) {
          return 'loading';
        }
        return session.messages.length === 0 ? 'empty' : 'loaded';
      };
      const session = store.acquire(chatId, projectId);
      // Each report with the turns the session held when it made it.
      const reported: Array<{ readonly transcript: TranscriptState; readonly messages: number }> = [];
      const reports: TranscriptState[] = [];
      const record = (): void => {
        const transcript = reportedTranscript(session);
        reports.push(transcript);
        reported.push({ transcript, messages: session.messages.length });
      };
      record();
      const unsubscribeChat = store.subscribeChat(chatId, record);
      const unsubscribeProjection = store.subscribeProjection(chatId, record);
      const persistence = session.persistenceActorRef.subscribe(record);
      try {
        // The transcript is the host log's, and the row holds its answer back: the load has not settled.
        await settle();
        record();
        expect(reports[0]).toBe('loading');
        expect(reports).not.toContain('empty');

        publishLogRows(store, chatId, [
          ...runningRows(runId),
          logRow(2, {
            runId,
            type: 'message.appended',
            message: { id: testMessageId('deferred-reply'), role: 'assistant', content: 'The bracket is ready.' },
          }),
          lifecycleRow(3, 'completed', runId),
        ]);
        await vi.waitFor(() => {
          expect(reportedTranscript(session)).toBe('loaded');
        });
        expect(session.messages.length).toBeGreaterThan(0);
        // Nor between the host's answer and the turns appearing: never `empty` across the whole load.
        expect(reports).not.toContain('empty');
        // And `loaded` only with the turns it loaded: no report leaves `loading` for a blank lane (U19).
        expect(reported.filter((report) => report.transcript === 'loaded' && report.messages === 0)).toEqual([]);

        // A chat with no history still settles to `empty` once its log answers that it has none.
        const emptySession = store.acquire(emptyChatId, projectId);
        try {
          publishLogPage(store, emptyChatId, [], { cursor: 0, endCursor: 0 });
          await vi.waitFor(() => {
            expect(reportedTranscript(emptySession)).toBe('empty');
          });
        } finally {
          store.release(emptyChatId);
        }
      } finally {
        unsubscribeChat();
        unsubscribeProjection();
        persistence.unsubscribe();
        store.release(chatId);
      }
    });

    it('does not go back to loading once a retried read answers, and latches a refused read as settled (I21)', async () => {
      const projectId = routeKeyFixture('project_retried_read');
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies(deps);
      const retried = store.acquire(testChatId('chat_retried_read'), projectId);
      const refused = store.acquire(testChatId('chat_refused_read'), projectId);
      const reports: Array<ReturnType<StoreType['acquire']>['transcript']> = [];
      const record = (): void => {
        reports.push(retried.transcript);
      };
      const unsubscribeChat = store.subscribeChat(testChatId('chat_retried_read'), record);
      const unsubscribeProjection = store.subscribeProjection(testChatId('chat_retried_read'), record);
      try {
        await settle();
        // A read that is retried has not settled: the chat stays loading through it, never empty then loading.
        store.receiveHostReadAnswer(testChatId('chat_retried_read'), { status: 'refused', reason: 'owner-fenced' });
        record();
        expect(retried.transcript).toBe('loading');
        publishLogRows(store, testChatId('chat_retried_read'), [
          ...runningRows(testRunId('run_retried')),
          logRow(2, {
            runId: testRunId('run_retried'),
            type: 'message.appended',
            message: { id: testMessageId('retried-reply'), role: 'assistant', content: 'Back again.' },
          }),
          lifecycleRow(3, 'completed', testRunId('run_retried')),
        ]);
        await vi.waitFor(() => {
          expect(retried.transcript).toBe('loaded');
        });
        const left = reports.findIndex((report) => report !== 'loading');
        expect(reports.slice(left)).not.toContain('loading');
        expect(reports).not.toContain('empty');

        // Nothing answers a read the host refuses for good: that load has settled, and it stays settled.
        store.receiveHostReadAnswer(testChatId('chat_refused_read'), { status: 'refused', reason: 'unreadable' });
        expect(refused.transcript).toBe('empty');
      } finally {
        unsubscribeChat();
        unsubscribeProjection();
        store.release(testChatId('chat_retried_read'));
        store.release(testChatId('chat_refused_read'));
      }
    });

    it('shows a chat this tab created empty as empty at once, and its turns once the log has them (I21)', async () => {
      const projectId = routeKeyFixture('project_created_empty');
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies(deps);
      store.noteCreatedEmpty(projectId, testChatId('chat_created_empty'));
      const session = store.acquire(testChatId('chat_created_empty'), projectId);
      // A chat acquired without the note still waits for its log.
      const other = store.acquire(testChatId('chat_not_noted'), projectId);
      try {
        expect(session.transcript).toBe('empty');
        expect(other.transcript).toBe('loading');
        publishLogRows(store, testChatId('chat_created_empty'), [
          ...runningRows(testRunId('run_created')),
          logRow(2, {
            runId: testRunId('run_created'),
            type: 'message.appended',
            message: { id: testMessageId('created-reply'), role: 'assistant', content: 'Hello.' },
          }),
          lifecycleRow(3, 'completed', testRunId('run_created')),
        ]);
        await vi.waitFor(() => {
          expect(session.transcript).toBe('loaded');
        });
      } finally {
        store.release(testChatId('chat_created_empty'));
        store.release(testChatId('chat_not_noted'));
      }
    });

    /* R5 (docs/research/phone-open-chat-session-restart.md, C6): a session disposed before its log answered and created
     * again, as a hidden boundary's release did during a phone open, still starts `empty` rather than `loading`. */
    it('keeps a chat created empty settled as empty for a session created again before its log answers (I21)', () => {
      const projectId = routeKeyFixture('project_created_empty_again');
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies(deps);
      store.noteCreatedEmpty(projectId, testChatId('chat_created_empty'));
      expect(store.acquire(testChatId('chat_created_empty'), projectId).transcript).toBe('empty');
      store.release(testChatId('chat_created_empty'));

      const again = store.acquire(testChatId('chat_created_empty'), projectId);
      try {
        expect(again.transcript).toBe('empty');
      } finally {
        store.release(testChatId('chat_created_empty'));
      }
    });

    it('forgets a deleted chat created empty even when it has no projection (I21)', async () => {
      const projectId = routeKeyFixture('project_created_empty_deleted');
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies(deps);
      store.noteCreatedEmpty(projectId, testChatId('chat_created_empty'));
      // Deleted before it was ever opened, so no projection holds it.
      await store.removeChat(projectId, testChatId('chat_created_empty'));

      const reopened = store.acquire(testChatId('chat_created_empty'), projectId);
      try {
        expect(reopened.transcript).toBe('loading');
      } finally {
        store.release(testChatId('chat_created_empty'));
      }
    });

    it('shows a chat created empty as empty only in the working copy that created it (I21, project identity W5, audit row 22)', async () => {
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockImplementation(async (id) => chatRow(id, copyCreated));
      store.setDependencies(deps);
      store.noteCreatedEmpty(copyCreated, testChatId('chat_created_empty'));
      /* A delete in another copy leaves the creating copy's fact alone. */
      await store.removeChat(copyOther, testChatId('chat_created_empty'));
      const other = store.acquire(testChatId('chat_created_empty'), copyOther);
      const created = store.acquire(testChatId('chat_created_empty'), copyCreated);
      try {
        expect(other.transcript).toBe('loading');
        expect(created.transcript).toBe('empty');
      } finally {
        store.release(created.key);
        store.release(other.key);
      }
    });

    it('keeps a chat loading while the history from other devices is still read (I21)', async () => {
      const projectId = routeKeyFixture('project_foreign_pending');
      const client = createMemoryClient();
      const rows = readFileSync(
        new URL(
          '../../../../packages/agent-host/specs/ChatLog/recorded/in-project-ping-pong-turn.jsonl',
          pathToFileURL(import.meta.filename),
        ),
        'utf8',
      );
      const eventsOf = (chatId: string): string => `/projects/${projectId}/.tau/chats/${chatId}/events`;
      await client.writeFile(`${eventsOf('chat_foreign_pending')}/other-device.jsonl`, new TextEncoder().encode(rows));
      const scan = Promise.withResolvers<string[]>();
      const failedScan = Promise.withResolvers<string[]>();
      const readDirectory = client.readdir.bind(client);
      vi.spyOn(client, 'readdir').mockImplementation(async (path) => {
        if (path === eventsOf('chat_foreign_pending')) {
          return scan.promise;
        }
        if (path === eventsOf('chat_foreign_unreadable')) {
          return failedScan.promise;
        }
        return readDirectory(path);
      });
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps(client);
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies(deps);
      const session = store.acquire(testChatId('chat_foreign_pending'), projectId);
      const unreadable = store.acquire(testChatId('chat_foreign_unreadable'), projectId);
      const reports: Array<ReturnType<StoreType['acquire']>['transcript']> = [];
      const unsubscribe = store.subscribeChat(testChatId('chat_foreign_pending'), () => {
        reports.push(session.transcript);
      });
      try {
        await settle();
        // This device's own log answers empty first: the turns that ran elsewhere are still being read.
        publishLogPage(store, testChatId('chat_foreign_pending'), [], { cursor: 0, endCursor: 0 });
        publishLogPage(store, testChatId('chat_foreign_unreadable'), [], { cursor: 0, endCursor: 0 });
        await settle();
        expect(session.transcript).toBe('loading');

        scan.resolve(['other-device.jsonl']);
        await vi.waitFor(() => {
          expect(session.transcript).toBe('loaded');
        });
        expect(reports).not.toContain('empty');

        // A scan that fails has settled the load.
        expect(unreadable.transcript).toBe('loading');
        failedScan.reject(Object.assign(new Error('EIO'), { code: 'EIO' }));
        await vi.waitFor(() => {
          expect(unreadable.transcript).toBe('empty');
        });
      } finally {
        unsubscribe();
        store.release(testChatId('chat_foreign_pending'));
        store.release(testChatId('chat_foreign_unreadable'));
      }
    });

    it('settles against the scan of other devices whatever order it ends in (I21)', async () => {
      const projectId = routeKeyFixture('project_foreign_order');
      const client = createMemoryClient();
      const rows = readFileSync(
        new URL(
          '../../../../packages/agent-host/specs/ChatLog/recorded/in-project-ping-pong-turn.jsonl',
          pathToFileURL(import.meta.filename),
        ),
        'utf8',
      );
      const eventsOf = (chatId: string): string => `/projects/${projectId}/.tau/chats/${chatId}/events`;
      await client.writeFile(`${eventsOf('chat_refused_pending')}/other-device.jsonl`, new TextEncoder().encode(rows));
      const scan = Promise.withResolvers<string[]>();
      const readDirectory = client.readdir.bind(client);
      vi.spyOn(client, 'readdir').mockImplementation(async (path) => {
        if (path === eventsOf('chat_refused_pending')) {
          return scan.promise;
        }
        if (path === eventsOf('chat_scan_failed_first')) {
          throw Object.assign(new Error('EIO'), { code: 'EIO' });
        }
        return readDirectory(path);
      });
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps(client);
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies(deps);
      const failedFirst = store.acquire(testChatId('chat_scan_failed_first'), projectId);
      const refused = store.acquire(testChatId('chat_refused_pending'), projectId);
      const reports: Array<ReturnType<StoreType['acquire']>['transcript']> = [];
      const unsubscribe = store.subscribeChat(testChatId('chat_refused_pending'), () => {
        reports.push(refused.transcript);
      });
      try {
        await settle();
        // The scan failed before the local log answered: the load settles.
        publishLogPage(store, testChatId('chat_scan_failed_first'), [], { cursor: 0, endCursor: 0 });
        await vi.waitFor(() => {
          expect(failedFirst.transcript).toBe('empty');
        });

        // A refused local read does not show the chat empty while the turns that ran elsewhere are on their way.
        store.receiveHostReadAnswer(testChatId('chat_refused_pending'), { status: 'refused', reason: 'unreadable' });
        await settle();
        expect(refused.transcript).toBe('loading');
        scan.resolve(['other-device.jsonl']);
        await vi.waitFor(() => {
          expect(refused.transcript).toBe('loaded');
        });
        expect(reports).not.toContain('empty');
      } finally {
        unsubscribe();
        store.release(testChatId('chat_scan_failed_first'));
        store.release(testChatId('chat_refused_pending'));
      }
    });

    it('waits for the watched scan of other devices, and settles when that watch closes unread (I21)', async () => {
      const projectId = routeKeyFixture('project_foreign_watch');
      const client = createMemoryClient();
      const rows = readFileSync(
        new URL(
          '../../../../packages/agent-host/specs/ChatLog/recorded/in-project-ping-pong-turn.jsonl',
          pathToFileURL(import.meta.filename),
        ),
        'utf8',
      );
      const eventsOf = (chatId: string): string => `/projects/${projectId}/.tau/chats/${chatId}/events`;
      await client.writeFile(`${eventsOf('chat_watched')}/other-device.jsonl`, new TextEncoder().encode(rows));
      const scan = Promise.withResolvers<string[]>();
      const readDirectory = client.readdir.bind(client);
      vi.spyOn(client, 'readdir').mockImplementation(async (path) =>
        path === eventsOf('chat_watched') ? scan.promise : readDirectory(path),
      );
      const watch: NonNullable<ChatSessionDeps['watchRecordFile']> = (path) => ({
        ready: path === eventsOf('chat_watch_closed') ? Promise.reject(new Error('watch refused')) : Promise.resolve(),
        closed: new Promise<void>(() => {
          /* Owner-controlled watch. */
        }),
        dispose: vi.fn(),
      });
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps(client);
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies({ ...deps, watchRecordFile: watch });
      const watched = store.acquire(testChatId('chat_watched'), projectId);
      const closed = store.acquire(testChatId('chat_watch_closed'), projectId);
      const reports: Array<ReturnType<StoreType['acquire']>['transcript']> = [];
      const unsubscribe = store.subscribeChat(testChatId('chat_watched'), () => {
        reports.push(watched.transcript);
      });
      try {
        await settle();
        publishLogPage(store, testChatId('chat_watched'), [], { cursor: 0, endCursor: 0 });
        publishLogPage(store, testChatId('chat_watch_closed'), [], { cursor: 0, endCursor: 0 });
        await settle();
        expect(watched.transcript).toBe('loading');
        scan.resolve(['other-device.jsonl']);
        await vi.waitFor(() => {
          expect(watched.transcript).toBe('loaded');
        });
        expect(reports).not.toContain('empty');

        // A watch that closed before it read anything settles the load.
        expect(closed.transcript).toBe('empty');
      } finally {
        unsubscribe();
        store.release(testChatId('chat_watched'));
        store.release(testChatId('chat_watch_closed'));
      }
    });

    it('settles a chat whose read was refused before it was opened, or before it was opened again (I21)', async () => {
      const projectId = routeKeyFixture('project_refused_earlier');
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies(deps);
      const stopListed = store.observe(testChatId('chat_refused_listed'), projectId);
      const stopReopened = store.observe(testChatId('chat_refused_reopened'), projectId);
      try {
        await settle();
        // Refused while only listed in the sidebar, then opened.
        store.receiveHostReadAnswer(testChatId('chat_refused_listed'), { status: 'refused', reason: 'unreadable' });
        const listed = store.acquire(testChatId('chat_refused_listed'), projectId);
        await settle();
        expect(listed.transcript).toBe('empty');

        // Refused while open, then left and opened again while the sidebar still lists it.
        const first = store.acquire(testChatId('chat_refused_reopened'), projectId);
        await settle();
        store.receiveHostReadAnswer(testChatId('chat_refused_reopened'), { status: 'refused', reason: 'unreadable' });
        expect(first.transcript).toBe('empty');
        store.release(testChatId('chat_refused_reopened'));
        const reopened = store.acquire(testChatId('chat_refused_reopened'), projectId);
        await settle();
        expect(reopened.transcript).toBe('empty');
      } finally {
        store.release(testChatId('chat_refused_listed'));
        store.release(testChatId('chat_refused_reopened'));
        stopListed();
        stopReopened();
      }
    });

    it('settles a listed chat opened, or opened again, after its foreign watch closed (I21)', async () => {
      const projectId = routeKeyFixture('project_listed_watch_closed');
      const closings = new Map<string, PromiseWithResolvers<void>>();
      const watch: NonNullable<ChatSessionDeps['watchRecordFile']> = (path) => {
        const closing = Promise.withResolvers<void>();
        closings.set(path, closing);
        return { ready: Promise.resolve(), closed: closing.promise, dispose: vi.fn() };
      };
      const eventsOf = (chatId: string): string => `/projects/${projectId}/.tau/chats/${chatId}/events`;
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies({ ...deps, watchRecordFile: watch });
      const stopListed = store.observe(testChatId('chat_listed_closed'), projectId);
      const stopReopened = store.observe(testChatId('chat_reopened_closed'), projectId);
      try {
        // Only listed when its watch closed and its log answered: opening it finds nothing more to wait for.
        await settle();
        closings.get(eventsOf('chat_listed_closed'))?.resolve();
        await settle();
        publishLogPage(store, testChatId('chat_listed_closed'), [], { cursor: 0, endCursor: 0 });
        await settle();
        const listed = store.acquire(testChatId('chat_listed_closed'), projectId);
        await settle();
        expect(listed.transcript).toBe('empty');

        // Open when its watch closed, then left and opened again while the sidebar still lists it.
        const first = store.acquire(testChatId('chat_reopened_closed'), projectId);
        await settle();
        closings.get(eventsOf('chat_reopened_closed'))?.resolve();
        await settle();
        publishLogPage(store, testChatId('chat_reopened_closed'), [], { cursor: 0, endCursor: 0 });
        await vi.waitFor(() => {
          expect(first.transcript).toBe('empty');
        });
        store.release(testChatId('chat_reopened_closed'));
        await settle();
        const reopened = store.acquire(testChatId('chat_reopened_closed'), projectId);
        await settle();
        expect(reopened.transcript).toBe('empty');
      } finally {
        store.release(testChatId('chat_listed_closed'));
        store.release(testChatId('chat_reopened_closed'));
        stopListed();
        stopReopened();
      }
    });

    it('settles a chat whose foreign watch closed after it read (I21)', async () => {
      const projectId = routeKeyFixture('project_watch_closed_after_read');
      const closed = Promise.withResolvers<void>();
      const watch: NonNullable<ChatSessionDeps['watchRecordFile']> = () => ({
        ready: Promise.resolve(),
        closed: closed.promise,
        dispose: vi.fn(),
      });
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies({ ...deps, watchRecordFile: watch });
      const session = store.acquire(testChatId('chat_closed_after_read'), projectId);
      try {
        await settle();
        // The watch read once, then the connection dropped before the local log answered.
        closed.resolve();
        await settle();
        publishLogPage(store, testChatId('chat_closed_after_read'), [], { cursor: 0, endCursor: 0 });
        await vi.waitFor(() => {
          expect(session.transcript).toBe('empty');
        });
      } finally {
        store.release(testChatId('chat_closed_after_read'));
      }
    });

    it('does not settle from a log page that has not caught up when the foreign scan ends (I21, U10)', async () => {
      const projectId = routeKeyFixture('project_partial_page');
      const client = createMemoryClient();
      const events = `/projects/${projectId}/.tau/chats/chat_partial_page/events`;
      const scan = Promise.withResolvers<string[]>();
      const readDirectory = client.readdir.bind(client);
      vi.spyOn(client, 'readdir').mockImplementation(async (path) =>
        path === events ? scan.promise : readDirectory(path),
      );
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps(client);
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies(deps);
      const session = store.acquire(testChatId('chat_partial_page'), projectId);
      try {
        await settle();
        publishLogPage(store, testChatId('chat_partial_page'), [], { cursor: 0, endCursor: 0 });
        await settle();
        // The log grew: its first page is not its end.
        publishLogPage(
          store,
          testChatId('chat_partial_page'),
          [
            ...runningRows(testRunId('run_partial')),
            logRow(2, {
              runId: testRunId('run_partial'),
              type: 'message.appended',
              message: { id: testMessageId('partial-reply'), role: 'assistant', content: 'Part.' },
            }),
          ],
          { cursor: 0, endCursor: 50 },
        );
        await settle();
        scan.resolve([]);
        await settle();
        expect(session.transcript).toBe('loading');
      } finally {
        store.release(testChatId('chat_partial_page'));
      }
    });

    it('settles a refused read after a partial page once the foreign scan reads, since nothing will catch it up (I21)', async () => {
      const projectId = routeKeyFixture('project_refused_partial');
      const client = createMemoryClient();
      const events = `/projects/${projectId}/.tau/chats/chat_refused_partial/events`;
      const scan = Promise.withResolvers<string[]>();
      const readDirectory = client.readdir.bind(client);
      vi.spyOn(client, 'readdir').mockImplementation(async (path) =>
        path === events ? scan.promise : readDirectory(path),
      );
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps(client);
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies(deps);
      const session = store.acquire(testChatId('chat_refused_partial'), projectId);
      try {
        await settle();
        publishLogPage(store, testChatId('chat_refused_partial'), [...runningRows('run_refused_partial')], {
          cursor: 0,
          endCursor: 50,
        });
        await settle();
        store.receiveHostReadAnswer(testChatId('chat_refused_partial'), { status: 'refused', reason: 'unreadable' });
        await settle();
        expect(session.transcript).toBe('loading');
        scan.resolve([]);
        await vi.waitFor(() => {
          expect(session.transcript).toBe('empty');
        });
      } finally {
        store.release(testChatId('chat_refused_partial'));
      }
    });

    it('does not settle a partial page while a watched rescan has failed and may retry (I21)', async () => {
      const projectId = routeKeyFixture('project_rescan_failed');
      const client = createMemoryClient();
      const events = `/projects/${projectId}/.tau/chats/chat_rescan_failed/events`;
      let scans = 0;
      const readDirectory = client.readdir.bind(client);
      vi.spyOn(client, 'readdir').mockImplementation(async (path) => {
        if (path === events) {
          scans += 1;
          if (scans === 2) {
            throw Object.assign(new Error('EIO'), { code: 'EIO' });
          }
        }
        return readDirectory(path);
      });
      let notify: ((event: WatchEvent) => void) | undefined;
      const watch: NonNullable<ChatSessionDeps['watchRecordFile']> = (path, listener) => {
        if (path === events) {
          notify = listener;
        }
        return {
          ready: Promise.resolve(),
          closed: new Promise<void>(() => {
            /* Owner-controlled watch. */
          }),
          dispose: vi.fn(),
        };
      };
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps(client);
      deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
      store.setDependencies({ ...deps, watchRecordFile: watch });
      const session = store.acquire(testChatId('chat_rescan_failed'), projectId);
      try {
        await settle();
        notify?.({ type: 'change', path: `${events}/other-device.jsonl` });
        await settle();
        expect(scans).toBe(2);
        publishLogPage(
          store,
          testChatId('chat_rescan_failed'),
          [
            ...runningRows(testRunId('run_rescan_failed')),
            logRow(2, {
              runId: testRunId('run_rescan_failed'),
              type: 'message.appended',
              message: { id: testMessageId('rescan-reply'), role: 'assistant', content: 'Part.' },
            }),
          ],
          { cursor: 0, endCursor: 50 },
        );
        await settle();
        expect(session.transcript).toBe('loading');
      } finally {
        store.release(testChatId('chat_rescan_failed'));
      }
    });

    it('does not rewrite or replay a log-derived pending tail without a seed intent', async () => {
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      const deps = createStubDeps();
      store.setDependencies(deps);

      const pendingUserMessage: MyUIMessage = {
        id: testMessageId('msg_orphan_pending'),
        role: 'user',
        parts: [{ type: 'text', text: 'do not auto run' }],
        metadata: { createdAt: 1, status: 'pending' },
      };
      const logDerivedChat: ChatEntity = {
        id: chatNameSchema.parse('chat_orphan_pending'),
        resourceId: storedProjectIdSchema.parse(resourceOrphan),
        name: 'Log-derived pending',
        messages: [pendingUserMessage],
        createdAt: 0,
        updatedAt: 0,
      };
      deps.getChat.mockResolvedValue(logDerivedChat);

      const session = store.acquire(testChatId('chat_orphan_pending'), resourceOrphan);
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      await settle();

      expect(deps.consumeChatStartupRequest).not.toHaveBeenCalled();
      expect(deps.commitCancelledDraftRestore).not.toHaveBeenCalled();
      expect(session.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);
      /* The record holds no transcript (P26): only a startup request's row is shown before the log has it (T4). */
      expect(session.messages).toEqual([]);
      expect(session.draftActorRef.getSnapshot().context.draftText).toBe('');

      store.release(testChatId('chat_orphan_pending'));
    });
  });
});

// ===========================================================================
// Composer records (W7): per-device drafts, unread and attachments through the
// session store, on an in-memory filesystem that outlives each store.
// ===========================================================================
describe('ChatSessionStore — composer records (W7)', () => {
  const projectId = routeKeyFixture('proj_composer');
  const chatId = testChatId('chat_composer');
  const unreadPath = `/.tau/composers/chats/${projectId}/unread.json`;
  type SelectedModel = {
    readonly name: string;
    readonly support: ModelSupport;
  };
  const pdfModel: SelectedModel = {
    name: 'Claude Test',
    support: { modalities: { input: ['text', 'image', 'pdf'], output: ['text'] } },
  };
  const imageOnlyModel: SelectedModel = {
    name: 'GPT Image',
    support: { modalities: { input: ['text', 'image'], output: ['text'] } },
  };

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  const openStore = (client: MemoryClient, row: ChatEntity = chatRow(chatId, projectId)) => {
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    const deps = createStubDeps(client);
    deps.getChat.mockImplementation(async (id) => (id === row.id ? row : undefined));
    store.setDependencies(deps);
    return { store, deps };
  };

  const attachBoth = async (session: ReturnType<StoreType['acquire']>): Promise<void> => {
    session.draftActorRef.send({
      type: 'addDraftAttachment',
      dataUrl: dataUrlOf('image/png', pngBytes),
      preserveOriginal: true,
      model: pdfModel,
    });
    session.draftActorRef.send({
      type: 'addDraftAttachment',
      dataUrl: dataUrlOf('application/pdf', pdfBytes),
      filename: 'bracket-spec.pdf',
      model: pdfModel,
    });
    await vi.waitFor(() => {
      expect(session.draftActorRef.getSnapshot().context.draftAttachments).toHaveLength(2);
    });
  };

  it('restores the draft, both attachments, tool choice and mode through a fresh store', async () => {
    const client = createMemoryClient();
    const first = openStore(client);
    const session = first.store.acquire(chatId, projectId);
    await attachBoth(session);
    session.draftActorRef.send({ type: 'setDraftText', text: 'model the bracket per the spec' });
    session.draftActorRef.send({ type: 'setDraftToolChoice', toolChoice: 'none' });
    session.draftActorRef.send({ type: 'setDraftMode', mode: 'plan' });
    // Released inside the draft's debounce: the release itself must hand the text to the record.
    first.store.release(chatId);

    await vi.waitFor(() => {
      expect(client.json(composerPath(projectId, chatId))).toMatchObject({
        draft: { parts: [{ type: 'text', text: 'model the bracket per the spec' }, {}, {}] },
        toolChoice: 'none',
        mode: 'plan',
      });
    });
    expect(client.namesUnder(draftAttachmentsDirectory(projectId, chatId))).toEqual(
      [`${pngHash}.png`, `${pdfHash}.pdf`].sort(),
    );

    const second = openStore(client);
    const restored = second.store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(restored.draftActorRef.getSnapshot().context).toMatchObject({
        draftText: 'model the bracket per the spec',
        draftAttachments: [
          { hash: pngHash, mediaType: 'image/png' },
          { hash: pdfHash, mediaType: 'application/pdf', filename: 'bracket-spec.pdf' },
        ],
        draftToolChoice: 'none',
        draftMode: 'plan',
      });
    });
    second.store.release(chatId);
  });

  it('keeps a read receipt across a fresh store, and reads a legacy unread mark as a receipt that matches no row', async () => {
    vi.stubGlobal('document', { visibilityState: 'hidden', hasFocus: () => false });
    const client = createMemoryClient();
    const log = [...runningRows(), lifecycleRow(2, 'completed')];
    await client.writeFile(
      unreadPath,
      new TextEncoder().encode(JSON.stringify({ version: 1, unread: { [chatId]: true } })),
    );
    const first = openStore(client);
    first.store.acquire(chatId, projectId);
    /* Before this page reads the chat's log, the legacy mark answers (D9). */
    await vi.waitFor(() => {
      expect(first.store.isUnread(chatId)).toBe(true);
    });
    publishLogRows(first.store, chatId, log);
    expect(first.store.isUnread(chatId)).toBe(true);

    first.store.markViewed(chatId);
    expect(first.store.isUnread(chatId)).toBe(false);
    await vi.waitFor(() => {
      expect(client.json(unreadPath)).toEqual({
        version: 1,
        readThrough: { [chatId]: { leaderEpoch: 'g1', sequence: 2 } },
      });
    });
    first.store.release(chatId);

    const second = openStore(client);
    second.store.acquire(chatId, projectId);
    publishLogRows(second.store, chatId, log);
    await vi.waitFor(() => {
      expect(second.store.unreadRecordRef(projectId).getSnapshot().matches({ lifecycle: 'usable' })).toBe(true);
    });
    expect(second.store.isUnread(chatId)).toBe(false);
    second.store.release(chatId);
  });

  /* D9, PV-S8: a legacy mark on a log with no attention row is not unread once the log is read, yet the record keeps
   * it and a fresh page answers from it until that page reads the log; viewing the chat removes it. */
  it('keeps a legacy mark a caught-up log no longer reads as unread until the chat is viewed', async () => {
    vi.stubGlobal('document', { visibilityState: 'hidden', hasFocus: () => false });
    const client = createMemoryClient();
    await client.writeFile(
      unreadPath,
      new TextEncoder().encode(JSON.stringify({ version: 1, unread: { [chatId]: true } })),
    );
    const { store } = openStore(client);
    store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(store.hasUnreadMark(chatId)).toBe(true);
    });
    publishLogRows(store, chatId, []);
    expect(store.isUnread(chatId)).toBe(false);
    expect(store.hasUnreadMark(chatId)).toBe(true);

    store.markViewed(chatId);
    expect(store.hasUnreadMark(chatId)).toBe(false);
    await vi.waitFor(() => {
      expect(client.json(unreadPath)).toEqual({ version: 1 });
    });
    store.release(chatId);
  });

  it('should keep multiple queued messages and their promoted attachments across reopen', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    await attachBoth(session);
    const { draftAttachments } = session.draftActorRef.getSnapshot().context;
    await store.promoteDraftAttachments(chatId, draftAttachments);
    const first = buildUserMessage({ text: 'second message', attachments: draftAttachments });
    const second = buildUserMessage({ text: 'third message' });
    await store.requestTurn(chatId, { kind: 'send', message: first, attachments: draftAttachments });
    await store.requestTurn(chatId, { kind: 'send', message: second });
    store.release(chatId);
    const reopened = openStore(client).store;
    const restored = reopened.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(restored.messageQueueRef.getSnapshot().context.items.map((item) => item.message)).toEqual([first, second]);
    });
    expect(client.files.get(`${chatAttachmentsDirectory(projectId, chatId)}/${pngHash}.png`)).toEqual(pngBytes);
    expect(client.files.get(`${chatAttachmentsDirectory(projectId, chatId)}/${pdfHash}.pdf`)).toEqual(pdfBytes);
    reopened.release(chatId);
  });

  it.each([
    ['a trailing newline', 'model the bracket\n'],
    ['a trailing space', 'model the bracket '],
    ['leading whitespace', '\n model the bracket'],
  ])('clears a sent draft that ends up queued when its text has %s', async (_case, typed) => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    session.draftActorRef.send({ type: 'setDraftText', text: typed });

    /* The message carries the composed text, which `buildUserMessage` trims; the draft is what the editor holds. */
    await store.requestTurn(chatId, { kind: 'send', message: buildUserMessage({ text: typed }) });

    expect(session.draftActorRef.getSnapshot().context.draftText).toBe('');
    store.release(chatId);
  });

  /* Staging re-check 5: a queued send the composer replays during an open can wait seconds for the queue; Escape
   * cancels it until it is queued, and then nothing is queued and the draft stays. */
  it('queues nothing and keeps the draft for a send cancelled before it reached the queue', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    session.draftActorRef.send({ type: 'setDraftText', text: 'model the bracket' });
    const cancel = new AbortController();

    const requested = store.requestTurn(
      chatId,
      { kind: 'send', message: buildUserMessage({ text: 'model the bracket' }) },
      { signal: cancel.signal },
    );
    cancel.abort();
    await requested;

    expect(session.messageQueueRef.getSnapshot().context.items).toEqual([]);
    expect(session.draftActorRef.getSnapshot().context.draftText).toBe('model the bracket');
    store.release(chatId);
    const reopened = openStore(client).store;
    const restored = reopened.acquire(chatId, projectId);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(restored.messageQueueRef.getSnapshot().context.items).toEqual([]);
    reopened.release(chatId);
  });

  it('keeps text typed after a send was composed, though it differs only past the sent text', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    const message = buildUserMessage({ text: 'model the bracket' });
    session.draftActorRef.send({ type: 'setDraftText', text: 'model the bracket\nand a second one' });

    await store.requestTurn(chatId, { kind: 'send', message });

    expect(session.draftActorRef.getSnapshot().context.draftText).toBe('model the bracket\nand a second one');
    store.release(chatId);
  });

  /* PERF-8: a send writes the outbox, then the composer's cleared draft. A reload between the two restored the queued
   * prompt as a draft, and the next one typed was queued as "Prompt 4.Prompt 3.". */
  it('should not restore a queued send as the draft when a reload lands before the composer is cleared', async () => {
    const client = createMemoryClient();
    const first = openStore(client);
    const session = first.store.acquire(chatId, projectId);
    session.draftActorRef.send({ type: 'setDraftText', text: 'Prompt 3.' });
    await vi.waitFor(() => {
      expect(client.json(composerPath(projectId, chatId))).toMatchObject({
        draft: { parts: [{ type: 'text', text: 'Prompt 3.' }] },
      });
    });
    /* The page goes away before the composer's clear lands: that write never reaches the disk. */
    let reloading = true;
    const write = client.writeFile.bind(client);
    vi.spyOn(client, 'writeFile').mockImplementation(async (path, data) => {
      if (reloading && path === composerPath(projectId, chatId)) {
        return new Promise<void>(() => {
          /* The page went away: this write never lands. */
        });
      }
      await write(path, data);
    });
    const message = buildUserMessage({ text: 'Prompt 3.' });
    await first.store.requestTurn(chatId, { kind: 'send', message });
    expect(client.json(composerPath(projectId, chatId))).toMatchObject({
      draft: { parts: [{ type: 'text', text: 'Prompt 3.' }] },
    });
    reloading = false;

    const reopened = openStore(client).store;
    const restored = reopened.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(restored.messageQueueRef.getSnapshot().context.items.map((item) => item.message)).toEqual([message]);
      expect(client.json(composerPath(projectId, chatId))).not.toHaveProperty('draft');
    });
    expect(restored.draftActorRef.getSnapshot().context.draftText).toBe('');
    reopened.release(chatId);
  });

  it.each([
    { name: 'a draft that differs from every queued send', draft: 'Prompt 4.', held: false, kept: true },
    { name: 'a draft equal to a held send on its way to the composer', draft: 'Prompt 3.', held: true, kept: true },
    { name: 'a draft equal to a queued send', draft: 'Prompt 3.', held: false, kept: false },
    { name: 'a draft equal to a queued send but for a trailing space', draft: 'Prompt 3. ', held: false, kept: false },
  ])('should restore $name: kept $kept (PERF-8)', async ({ draft, held, kept }) => {
    const client = createMemoryClient();
    const queued = buildUserMessage({ text: 'Prompt 3.' });
    await client.writeFile(
      composerPath(projectId, chatId),
      /* The composer record holds the editor's raw text, which `buildUserMessage` would trim. */
      new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          draft: { id: '', role: 'user', parts: [{ type: 'text', text: draft }] },
        }),
      ),
    );
    await client.writeFile(
      chatMessageQueuePath(projectId, chatId),
      new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          items: [
            { id: queued.id, requestId: testRunId('req_queued'), message: queued, ...(held ? { held: true } : {}) },
          ],
        }),
      ),
    );
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.messageQueueRef.getSnapshot().context.items).toHaveLength(1);
      expect(session.composerRecordRef.getSnapshot().matches({ lifecycle: 'usable' })).toBe(true);
    });
    await settle();
    expect(session.draftActorRef.getSnapshot().context.draftText).toBe(kept ? draft : '');
    store.release(chatId);
  });

  it('promotes both blobs into the chat directory and clears the draft-stage copies', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    await attachBoth(session);
    const { draftAttachments } = session.draftActorRef.getSnapshot().context;

    await store.promoteDraftAttachments(chatId, draftAttachments);

    expect(client.files.get(`${chatAttachmentsDirectory(projectId, chatId)}/${pngHash}.png`)).toEqual(pngBytes);
    expect(client.files.get(`${chatAttachmentsDirectory(projectId, chatId)}/${pdfHash}.pdf`)).toEqual(pdfBytes);

    const message = buildUserMessage({ text: 'read the spec', attachments: draftAttachments });
    session.draftActorRef.send({ type: 'clearDraft' });
    await store.releaseDraftAttachments(chatId);
    expect(message).toMatchObject({
      role: 'user',
      parts: [
        {
          type: 'file',
          mediaType: 'image/png',
          url: pngUrl,
          providerMetadata: { common: { byteLength: pngBytes.byteLength } },
        },
        {
          type: 'file',
          mediaType: 'application/pdf',
          filename: 'bracket-spec.pdf',
          url: pdfUrl,
          providerMetadata: { common: { byteLength: pdfBytes.byteLength } },
        },
        { type: 'text', text: 'read the spec' },
      ],
    });
    expect(client.namesUnder(draftAttachmentsDirectory(projectId, chatId))).toEqual([]);
    await vi.waitFor(() => {
      expect(client.json(composerPath(projectId, chatId))).not.toHaveProperty('draft');
    });
    store.release(chatId);
  });

  it('leaves the draft intact and copies nothing it cannot finish when promotion fails', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    await attachBoth(session);
    const before = session.draftActorRef.getSnapshot().context.draftAttachments;
    client.files.delete(`${draftAttachmentsDirectory(projectId, chatId)}/${pdfHash}.pdf`);

    await expect(store.promoteDraftAttachments(chatId, before)).rejects.toThrow(/missing/u);

    expect(session.draftActorRef.getSnapshot().context.draftAttachments).toEqual(before);
    /* The image copied before the PDF failed stays: it is content-addressed, so another tab's send may name it
     * (PV-R12). An orphan lives until the chat is deleted. */
    expect(client.namesUnder(chatAttachmentsDirectory(projectId, chatId))).toEqual([`${pngHash}.png`]);
    store.release(chatId);
  });

  /*
   * PV-A9 (L4 D-108, I37). Blobs are content-addressed, so another tab's send can reference the very bytes a failing
   * promotion copied. The rollback that took them back deleted a blob a sent message names.
   */
  it('keeps a promoted blob when a concurrent send fails', async () => {
    const client = createMemoryClient();
    const tabA = openStore(client);
    const tabB = openStore(client);
    const sessionA = tabA.store.acquire(chatId, projectId);
    tabB.store.acquire(chatId, projectId);
    await attachBoth(sessionA);
    const before = sessionA.draftActorRef.getSnapshot().context.draftAttachments;
    const pdfDraft = `${draftAttachmentsDirectory(projectId, chatId)}/${pdfHash}.pdf`;
    const pdfRead = Promise.withResolvers<void>();
    const { readFile } = client;
    client.readFile = async function (path: string) {
      if (path === pdfDraft) {
        await pdfRead.promise;
        throw notFound(path);
      }
      return readFile.call(this, path);
    };
    const failing = tabA.store.promoteDraftAttachments(chatId, before);
    await vi.waitFor(() => {
      expect(client.namesUnder(chatAttachmentsDirectory(projectId, chatId))).toEqual([`${pngHash}.png`]);
    });

    // Tab B sends the same image: the chat already holds it, so B copies nothing and its message names it.
    await tabB.store.promoteDraftAttachments(chatId, before.slice(0, 1));
    pdfRead.resolve();

    await expect(failing).rejects.toThrow(/missing/u);
    expect(client.namesUnder(chatAttachmentsDirectory(projectId, chatId))).toEqual([`${pngHash}.png`]);
    tabA.store.release(chatId);
    tabB.store.release(chatId);
  });

  it('should keep a blob an earlier message holds when a later promotion fails (G10)', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    await attachBoth(session);
    const before = session.draftActorRef.getSnapshot().context.draftAttachments;
    await store.promoteDraftAttachments(chatId, before.slice(0, 1));
    client.files.delete(`${draftAttachmentsDirectory(projectId, chatId)}/${pdfHash}.pdf`);

    await expect(store.promoteDraftAttachments(chatId, before)).rejects.toThrow(/missing/u);

    expect(client.namesUnder(chatAttachmentsDirectory(projectId, chatId))).toEqual([`${pngHash}.png`]);
    store.release(chatId);
  });

  it('should let a chat whose row cannot be read still be deleted (F7)', async () => {
    const client = createMemoryClient();
    const { store, deps } = openStore(client);
    deps.getChat.mockRejectedValue(new Error('row unreadable'));
    store.acquire(chatId, projectId);
    await settle();

    await expect(store.removeChat(projectId, chatId)).resolves.toBeUndefined();
    store.release(chatId);
  });

  it('should flush a chat released before its row loaded into the project it was opened in (F8)', async () => {
    const client = createMemoryClient();
    const { store, deps } = openStore(client);
    deps.getChat.mockReturnValue(Promise.withResolvers<never>().promise);
    const session = store.acquire(chatId, projectId);
    session.draftActorRef.send({ type: 'setDraftMode', mode: 'plan' });

    store.release(chatId);

    await vi.waitFor(() => {
      expect(client.json(composerPath(projectId, chatId))).toEqual({ version: 1, mode: 'plan' });
    });
  });

  it('should leave no record behind when a chat is deleted straight after release (F9)', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.composerRecordRef.getSnapshot().matches({ lifecycle: 'usable' })).toBe(true);
    });
    session.draftActorRef.send({ type: 'setDraftText', text: 'typed then deleted' });

    store.release(chatId);
    await store.removeChat(projectId, chatId);
    // What the chat store does once the live composer has let go.
    client.files.delete(composerPath(projectId, chatId));
    await settle();

    expect(client.json(composerPath(projectId, chatId))).toBeUndefined();
  });

  it('should resolve flushComposerRecords only once the record write on the wire has landed (R9)', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.composerRecordRef.getSnapshot().matches({ lifecycle: 'usable' })).toBe(true);
    });
    const onWire = Promise.withResolvers<void>();
    const write = client.writeFile.bind(client);
    vi.spyOn(client, 'writeFile').mockImplementationOnce(async (path, data) => {
      await onWire.promise;
      await write(path, data);
    });
    session.draftActorRef.send({ type: 'setDraftText', text: 'typed before hiding' });

    const flushing = store.flushComposerRecords();
    const early = await Promise.race([flushing.then(() => 'flushed'), settle().then(() => 'pending')]);
    expect(early).toBe('pending');

    onWire.resolve();
    await flushing;

    expect(client.json(composerPath(projectId, chatId))).toMatchObject({
      draft: { parts: [{ type: 'text', text: 'typed before hiding' }] },
    });
    store.release(chatId);
  });

  /* LT09: `waitFor` rejects when its actor stops first. A gone draft has nothing left to flush, and the close must
   * still flush every other record rather than fail on it. */
  it('flushes the other records when one draft actor is gone before its save lands (PV-S5, LT09)', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.composerRecordRef.getSnapshot().matches({ lifecycle: 'usable' })).toBe(true);
    });
    session.draftActorRef.send({ type: 'setDraftText', text: 'typed before the draft went away' });
    session.draftActorRef.stop();

    await expect(store.flushComposerRecords()).resolves.toBeUndefined();
    store.release(chatId);
  });

  it('should write a record that is waiting out a retry when flushed (R9)', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.composerRecordRef.getSnapshot().matches({ lifecycle: 'usable' })).toBe(true);
    });
    vi.spyOn(client, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }));
    session.draftActorRef.send({ type: 'setDraftMode', mode: 'plan' });
    await vi.waitFor(() => {
      expect(session.composerRecordRef.getSnapshot().matches({ writes: 'retrying' })).toBe(true);
    });

    await store.flushComposerRecords();

    expect(client.json(composerPath(projectId, chatId))).toEqual({ version: 1, mode: 'plan' });
    store.release(chatId);
  });

  it('should report a failed unread write on the project unread record actor (G2)', async () => {
    vi.stubGlobal('document', { visibilityState: 'hidden', hasFocus: () => false });
    const client = createMemoryClient();
    const { store } = openStore(client);
    store.acquire(chatId, projectId);
    const failed = vi.fn();
    store.unreadRecordRef(projectId).on('writeFailed', failed);
    vi.spyOn(client, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));

    publishLogRows(store, chatId, [...runningRows(), lifecycleRow(2, 'completed')]);
    store.markViewed(chatId);

    await vi.waitFor(() => {
      expect(failed).toHaveBeenCalledOnce();
    });
    store.release(chatId);
  });

  it('still opens the chat when its record cannot be read', async () => {
    const client = createMemoryClient();
    client.failingReads.add(composerPath(projectId, chatId));
    const { store } = openStore(client, chatRow(chatId, projectId));
    const session = store.acquire(chatId, projectId);
    const unreadable = vi.fn();
    session.composerRecordRef.on('recordUnreadable', unreadable);

    await vi.waitFor(() => {
      expect(session.composerRecordRef.getSnapshot().matches({ lifecycle: 'usable' })).toBe(true);
    });
    expect(unreadable).toHaveBeenCalledOnce();
    expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);

    // A read failure is not an absence, but the composer stays usable and writes still go out.
    client.failingReads.clear();
    session.draftActorRef.send({ type: 'setDraftMode', mode: 'plan' });
    await vi.waitFor(() => {
      expect(client.json(composerPath(projectId, chatId))).toEqual({ version: 1, mode: 'plan' });
    });
    store.release(chatId);
  });

  it('disables send with the reason when the selected model cannot read a PDF in the draft', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    await attachBoth(session);
    const gate = (model: SelectedModel): string | undefined =>
      attachmentSendBlockReason(session.draftActorRef.getSnapshot().context.draftAttachments, model);

    expect(gate(pdfModel)).toBeUndefined();
    expect(gate(imageOnlyModel)).toBe("GPT Image can't read PDFs. Remove the PDF or pick another model.");

    session.draftActorRef.send({ type: 'removeDraftAttachment', index: 1 });
    expect(gate(imageOnlyModel)).toBeUndefined();
    store.release(chatId);
  });
});

/**
 * The unread record is the one source of unread (D9), and deletion reaches the
 * live composer (D11, W8).
 */
describe('ChatSessionStore — unread restore and live-record deletion (W8)', () => {
  const projectId = routeKeyFixture('proj_w8');
  const chatId = testChatId('chat_w8');
  const unreadPath = `/.tau/composers/chats/${projectId}/unread.json`;

  /** A store over one device's disk, with a live project session; the store owns the chat's machine (PV-S5). */
  const openStore = (client: MemoryClient) => {
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    const deps = createStubDeps(client);
    deps.getChat.mockImplementation(async (id) => chatRow(id, projectId));
    store.setDependencies(deps);
    const projectRef = {
      send: () => undefined,
      getSnapshot: () => ({ context: { runs: [] } }),
    } as unknown as LiveProjectSessions[string];
    liveSessions.set(projectId, projectRef);
    return { store };
  };

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('answers unread for a fresh store from the chat’s log and the receipt on disk', async () => {
    vi.stubGlobal('document', { visibilityState: 'hidden', hasFocus: () => false });
    const client = createMemoryClient();
    const first = openStore(client);
    first.store.acquire(chatId, projectId);
    publishLogRows(first.store, chatId, [...runningRows(), lifecycleRow(2, 'completed')]);
    expect(first.store.isUnread(chatId)).toBe(true);
    first.store.release(chatId);

    const second = openStore(client);
    second.store.acquire(chatId, projectId);
    const woke = vi.fn();
    second.store.subscribeUnread(woke);
    publishLogRows(second.store, chatId, [...runningRows(), lifecycleRow(2, 'completed')]);

    expect(second.store.isUnread(chatId)).toBe(true);
    expect(woke).toHaveBeenCalled();
    second.store.release(chatId);
  });

  it('stops the live record actor when its chat is deleted, so a later patch cannot write the record back', async () => {
    const client = createMemoryClient();
    const { store } = openStore(client);
    const session = store.acquire(chatId, projectId);
    const draft = (text: string): MyUIMessage => ({
      id: testMessageId('draft'),
      role: 'user',
      metadata: { createdAt: 1, status: 'pending' },
      parts: [{ type: 'text', text }],
    });
    session.composerRecordRef.send({ type: 'patch', fields: { draft: draft('before delete') } });
    await vi.waitFor(() => {
      expect(client.json(composerPath(projectId, chatId))).toMatchObject({ draft: { id: 'draft' } });
    });

    await store.removeChat(projectId, chatId);
    expect(client.json(composerPath(projectId, chatId))).toBeUndefined();

    session.composerRecordRef.send({ type: 'patch', fields: { draft: draft('after delete') } });
    session.draftActorRef.send({ type: 'setDraftText', text: 'typed after delete' });
    await settle();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 600);
    });
    expect(client.json(composerPath(projectId, chatId))).toBeUndefined();
    expect(session.composerRecordRef.getSnapshot().status).toBe('done');
    store.release(chatId);
  });

  it('does not recreate unread.json for a late unread decision after its project is deleted', async () => {
    vi.stubGlobal('document', { visibilityState: 'hidden', hasFocus: () => false });
    const client = createMemoryClient();
    const { store } = openStore(client);
    store.acquire(chatId, projectId);
    store.markViewed(chatId);
    await settle();

    await store.removeProject(projectId);
    publishLogRows(store, chatId, [...runningRows(), lifecycleRow(2, 'completed')]);
    await settle();

    expect(client.json(unreadPath)).toBeUndefined();
    expect(client.namesUnder(`/.tau/composers/chats/${projectId}`)).toEqual([]);
    store.release(chatId);
  });
});

/*
 * XD2: the chat owns intent and the device owns placement. `chat.json` syncs to
 * every device, so a placement that names a host only on this one — `origin`,
 * `desktop`, a loopback daemon — is this device's composer record, never the
 * chat's.
 */
describe('ChatSessionStore — this device places the chat (XD2)', () => {
  const projectId = routeKeyFixture('proj_handoff');
  const model = 'anthropic-claude-opus-4.8';

  const placementsPath = `/.tau/composers/chats/${projectId}/placements.json`;
  /* This tab reaches every device-relative placement unless a test says otherwise. */
  const openLoaded = async (deps: ChatSessionDeps, chatId: ChatId) => {
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies({ isPlacementOnThisDevice: async () => true, ...deps });
    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    return { store, session };
  };

  const placementOnDisk = (deps: StubDeps, chatId: string): unknown =>
    (deps.client.json(placementsPath) as { placements?: Record<string, unknown> } | undefined)?.placements?.[chatId];
  const seedPlacement = (deps: StubDeps, chatId: string, placement: string): void => {
    deps.client.files.set(
      placementsPath,
      new TextEncoder().encode(JSON.stringify({ version: 1, placements: { [chatId]: placement } })),
    );
  };

  it('should write a local placement row with no device-relative hostId and keep no placement for it', async () => {
    const chatId = testChatId('chat_local_row');
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const { store, session } = await openLoaded(deps, chatId);

    session.persistenceActorRef.send({
      type: 'setActiveExecution',
      execution: { kind: 'tau', model: 'openai-gpt-5.5', hostId: desktopAgentHostId },
    });

    await vi.waitFor(() => {
      expect(deps.patchChat).toHaveBeenCalledWith(
        chatId,
        'activeExecution',
        expect.objectContaining({ kind: 'tau', model: 'openai-gpt-5.5' }),
      );
    });
    await settle();
    expect(placementOnDisk(deps, chatId)).toBeUndefined();
    store.release(chatId);
  });

  it('should keep an explicit daemon choice in this device’s composer record instead of chat.json', async () => {
    const chatId = testChatId('chat_origin_pin');
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const { store, session } = await openLoaded(deps, chatId);

    session.persistenceActorRef.send({
      type: 'setActiveExecution',
      execution: { kind: 'tau', model, hostId: originAgentHostId },
    });

    await vi.waitFor(() => {
      expect(placementOnDisk(deps, chatId)).toBe('origin');
    });
    expect(deps.patchChat).toHaveBeenCalledWith(
      chatId,
      'activeExecution',
      expect.objectContaining({ kind: 'tau', model }),
    );
    expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({
      kind: 'tau',
      model,
      hostId: originAgentHostId,
    });

    session.persistenceActorRef.send({ type: 'setActiveExecution', execution: { kind: 'tau', model } });
    await vi.waitFor(() => {
      expect(placementOnDisk(deps, chatId)).toBeUndefined();
    });
    store.release(chatId);
  });

  it('should reopen a chat on the placement this device chose for it, for the composer and the read connector', async () => {
    const chatId = testChatId('chat_reopened_pin');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'origin');
    deps.getChat.mockResolvedValue(
      chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model }, activeKernel: 'replicad' }),
    );
    const { store, session } = await openLoaded(deps, chatId);

    expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({
      kind: 'tau',
      model,
      hostId: originAgentHostId,
    });
    await expect(store.getChatHostSettings(chatId)).resolves.toEqual({
      activeExecution: { kind: 'tau', model, hostId: originAgentHostId },
      activeKernel: 'replicad',
    });
    await expect(store.getChatExecution(chatId)).resolves.toEqual({ kind: 'tau', model, hostId: originAgentHostId });
    store.release(chatId);
  });

  /*
   * Project identity W3 (I3): this device's placement is the working copy's composer record, read by the route the
   * chat is observed under, never by the project its record names, which another copy shares.
   */
  it.each([
    ['names another project', 'proj_another'],
    ['holds only a log', ''],
  ])('should read the placement of a chat whose record %s from its route', async (_label, resourceId) => {
    const chatId = testChatId('chat_routed_pin');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'origin');
    deps.getChat.mockResolvedValue(chatRow(chatId, resourceId, { activeExecution: { kind: 'tau', model } }));
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies({ isPlacementOnThisDevice: async () => true, ...deps });
    const unobserve = store.observe(chatId, projectId);

    await expect(store.getChatHostSettings(chatId)).resolves.toMatchObject({
      activeExecution: { kind: 'tau', model, hostId: originAgentHostId },
    });
    expect(deps.getChat).toHaveBeenCalledWith(chatId, projectId);
    unobserve();
  });

  /* Another tab can change this chat's composer record; a choice made here is written, never skipped as unchanged. */
  it('should write a placement change even when this session last saw the same placement', async () => {
    const chatId = testChatId('chat_cross_tab');
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const { store, session } = await openLoaded(deps, chatId);
    /* Another tab pins the chat to the daemon that served it. */
    seedPlacement(deps, chatId, 'origin');

    session.persistenceActorRef.send({ type: 'setActiveExecution', execution: { kind: 'tau', model } });

    await vi.waitFor(() => {
      expect(placementOnDisk(deps, chatId)).toBeUndefined();
    });
    store.release(chatId);
  });

  /* The read connector asks for the chat's placement right after a choice; it never sees the one before it. */
  it('should answer the host settings with the open session’s placement before its record write lands', async () => {
    const chatId = testChatId('chat_unwritten_pin');
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const { store, session } = await openLoaded(deps, chatId);
    const held = Promise.withResolvers<void>();
    const writeFile = deps.client.writeFile.bind(deps.client);
    vi.spyOn(deps.client, 'writeFile').mockImplementation(async (path, data) => {
      if (path === placementsPath) {
        await held.promise;
      }
      return writeFile(path, data);
    });

    session.persistenceActorRef.send({
      type: 'setActiveExecution',
      execution: { kind: 'tau', model, hostId: originAgentHostId },
    });

    await expect(store.getChatHostSettings(chatId)).resolves.toMatchObject({
      activeExecution: { kind: 'tau', model, hostId: originAgentHostId },
    });
    expect(placementOnDisk(deps, chatId)).toBeUndefined();
    held.resolve();
    await vi.waitFor(() => {
      expect(placementOnDisk(deps, chatId)).toBe('origin');
    });
    store.release(chatId);
  });

  /* A pre-XD2 record's daemon is adopted once, on open, where it is reachable, and written out of the chat record. */
  it('should adopt a reachable legacy placement once on open, through the chat store’s adopting write', async () => {
    const chatId = testChatId('chat_legacy_pin');
    const deps = createStubDeps();
    let legacy: AgentHostId | undefined = originAgentHostId;
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const adoptLegacyChatPlacement = vi.fn<NonNullable<ChatSessionDeps['adoptLegacyChatPlacement']>>(
      async (_chatId, _projectId, accept) => {
        if (legacy === undefined || !(await accept(legacy))) {
          return undefined;
        }
        const adopted = legacy;
        legacy = undefined;
        return adopted;
      },
    );
    const withLegacy = {
      ...deps,
      adoptLegacyChatPlacement,
      isPlacementOnThisDevice: vi.fn(async (hostId: string) => hostId === 'origin'),
    };
    const { store, session } = await openLoaded(withLegacy, chatId);

    expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({
      kind: 'tau',
      model,
      hostId: originAgentHostId,
    });
    expect(placementOnDisk(deps, chatId)).toBe('origin');
    expect(deps.patchChat).not.toHaveBeenCalled();

    /* The person picks this device's local row: nothing adopts the old pin again on the next open. */
    session.persistenceActorRef.send({ type: 'setActiveExecution', execution: { kind: 'tau', model } });
    await vi.waitFor(() => {
      expect(placementOnDisk(deps, chatId)).toBeUndefined();
    });
    store.release(chatId);
    const reopened = await openLoaded(withLegacy, chatId);
    expect(reopened.session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({ kind: 'tau', model });
    reopened.store.release(chatId);
  });

  /* A device that already placed the chat never reads, or touches, the record's legacy host again. */
  it('should leave the chat record’s legacy host alone once this device placed the chat', async () => {
    const chatId = testChatId('chat_legacy_already_placed');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'origin');
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const adopt = vi.fn<NonNullable<ChatSessionDeps['adoptLegacyChatPlacement']>>(async () => originAgentHostId);
    const { store, session } = await openLoaded({ ...deps, adoptLegacyChatPlacement: adopt }, chatId);

    expect(adopt).not.toHaveBeenCalled();
    expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({
      kind: 'tau',
      model,
      hostId: originAgentHostId,
    });
    store.release(chatId);
  });

  /* A legacy host that is not the placement this device chose since is not this device's to drop. */
  it('should leave a legacy placement in the chat record that differs from this device’s own placement', async () => {
    const chatId = testChatId('chat_legacy_other');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'loopback:http://127.0.0.1:4100');
    let legacy: AgentHostId | undefined = originAgentHostId;
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const { store } = await openLoaded(
      {
        ...deps,
        adoptLegacyChatPlacement: async (_chatId, _projectId, accept) => {
          if (legacy === undefined || !(await accept(legacy))) {
            return undefined;
          }
          legacy = undefined;
          return originAgentHostId;
        },
      },
      chatId,
    );

    expect(legacy).toBe('origin');
    expect(placementOnDisk(deps, chatId)).toBe('loopback:http://127.0.0.1:4100');
    store.release(chatId);
  });

  it('should leave a legacy placement that names no host here unadopted and in the chat record', async () => {
    const chatId = testChatId('chat_legacy_elsewhere');
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const { store, session } = await openLoaded(
      {
        ...deps,
        adoptLegacyChatPlacement: async (_chatId, _projectId, accept) =>
          (await accept(originAgentHostId)) ? originAgentHostId : undefined,
        isPlacementOnThisDevice: async () => false,
      },
      chatId,
    );

    expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({ kind: 'tau', model });
    expect(deps.patchChat).not.toHaveBeenCalled();
    expect(placementOnDisk(deps, chatId)).toBeUndefined();
    store.release(chatId);
  });

  /* A placement chosen in a tab that was handed a loopback daemon reaches every tab on the device; one that was not
   * handed it runs the chat here and says so, and leaves the placement for the tab that can reach it. */
  it('should run locally and hold this device’s placement in a tab that cannot reach it', async () => {
    const chatId = testChatId('chat_other_tab_pin');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'loopback:http://127.0.0.1:4100');
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const { store, session } = await openLoaded({ ...deps, isPlacementOnThisDevice: async () => false }, chatId);

    const { context } = session.persistenceActorRef.getSnapshot();
    expect(context.activeExecution).toEqual({ kind: 'tau', model });
    expect(context.heldPlacement).toBe('loopback:http://127.0.0.1:4100');
    await expect(store.getChatHostSettings(chatId)).resolves.toMatchObject({ activeExecution: { kind: 'tau', model } });

    session.persistenceActorRef.send({
      type: 'setActiveExecution',
      execution: { kind: 'tau', model: 'openai-gpt-5.5' },
    });
    await vi.waitFor(() => {
      expect(deps.patchChat).toHaveBeenCalledWith(
        chatId,
        'activeExecution',
        expect.objectContaining({ kind: 'tau', model: 'openai-gpt-5.5' }),
      );
    });
    expect(placementOnDisk(deps, chatId)).toBe('loopback:http://127.0.0.1:4100');
    store.release(chatId);
  });

  it('should stop holding this device’s placement once the person picks an execution elsewhere', async () => {
    const chatId = testChatId('chat_held_then_acp');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'loopback:http://127.0.0.1:4100');
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const { store, session } = await openLoaded({ ...deps, isPlacementOnThisDevice: async () => false }, chatId);
    expect(session.persistenceActorRef.getSnapshot().context.heldPlacement).toBe('loopback:http://127.0.0.1:4100');

    session.persistenceActorRef.send({
      type: 'setActiveExecution',
      execution: { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' },
    });

    expect(session.persistenceActorRef.getSnapshot().context.heldPlacement).toBeUndefined();
    /* The choice replaces this device's placement for the chat: no tab reopens it on the held daemon. */
    await vi.waitFor(() => {
      expect(placementOnDisk(deps, chatId)).toBeUndefined();
    });
    store.release(chatId);
  });

  it('should apply a held placement once this tab can reach it', async () => {
    const chatId = testChatId('chat_held_then_reachable');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'loopback:http://127.0.0.1:4100');
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    let reachable = false;
    const listeners = new Set<() => void>();
    const { store, session } = await openLoaded(
      {
        ...deps,
        isPlacementOnThisDevice: async () => reachable,
        onPlacementReachabilityChanged: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      chatId,
    );
    expect(session.persistenceActorRef.getSnapshot().context.heldPlacement).toBe('loopback:http://127.0.0.1:4100');

    reachable = true;
    for (const listener of listeners) {
      listener();
    }

    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({
        kind: 'tau',
        model,
        hostId: agentHostIdSchema.parse('loopback:http://127.0.0.1:4100'),
      });
    });
    expect(session.persistenceActorRef.getSnapshot().context.heldPlacement).toBeUndefined();
    store.release(chatId);
    expect(listeners.size).toBe(0);
  });

  /*
   * Round 19: reach changes where the chat runs as the person's own pick does. When this tab comes to reach its held
   * daemon (`tau open --desktop` handing it over), or learns after the load that it cannot reach the placement it
   * applied, the chat's log observer moves to the host its turns now go to and its queued commands are marked
   * unconfirmed, so that host's run shows; nothing is persisted.
   */
  it.each([
    {
      name: 'reaches its held daemon',
      placement: 'loopback:http://127.0.0.1:4100',
      knownAtLoad: false,
      reachableAfter: true,
    },
    {
      name: 'cannot reach the placement it applied at load',
      placement: 'origin',
      knownAtLoad: undefined,
      reachableAfter: false,
    },
  ] as const)(
    'should move the chat’s observer and mark its queued commands when this tab $name',
    async ({ placement, knownAtLoad, reachableAfter }) => {
      const chatId = testChatId(`chat_observer_follows_${String(reachableAfter)}`);
      const deps = createStubDeps();
      seedPlacement(deps, chatId, placement);
      deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
      const prepared = {
        id: testMessageId('queued_message'),
        requestId: testRunId('queued_request'),
        message: { id: testMessageId('queued_message'), role: 'user', parts: [{ type: 'text', text: 'queued' }] },
        command: {
          type: 'start',
          commandId: startCommandIdOf(testRunId('queued_request')),
          payload: {
            chatId,
            runId: testRunId('queued_request'),
            trigger: 'submit',
            message: { id: testMessageId('queued_message'), role: 'user', content: 'queued' },
          },
        },
      };
      await deps.client.writeFile(
        chatMessageQueuePath(projectId, chatId),
        new TextEncoder().encode(JSON.stringify({ version: 1, items: [prepared] })),
      );
      let reachable: boolean = knownAtLoad ?? false;
      const probe = Promise.withResolvers<boolean>();
      const listeners = new Set<() => void>();
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      store.setDependencies({
        ...deps,
        isPlacementOnThisDevice: async () => (knownAtLoad === undefined ? probe.promise : reachable),
        ...(knownAtLoad === undefined ? { isPlacementOnThisDeviceNow: () => undefined } : {}),
        onPlacementReachabilityChanged: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      });
      const session = store.acquire(chatId, projectId);
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      const connected: Array<string | undefined> = [];
      const closed: Array<string | undefined> = [];
      /* As the project's connector does: the host this device runs the chat on now. */
      const unpublish = store.publishProjectHostConnector(projectId, async (id) => {
        const settings = await store.getChatHostSettings(id);
        const hostId = settings?.activeExecution?.hostId;
        connected.push(hostId);
        return {
          placement: { hostId },
          catchUp: writerOwnedCatchUp,
          read: vi.fn<AgentHostClient['read']>(),
          subscribe: vi.fn<AgentHostClient['subscribe']>(() => vi.fn()),
          hostCommand: vi.fn<AgentHostClient['hostCommand']>(),
          close: vi.fn(async () => {
            closed.push(hostId);
          }),
        };
      });
      const unobserve = store.observe(chatId, projectId);
      try {
        await vi.waitFor(() => {
          expect(connected.length).toBeGreaterThan(0);
        });
        const before = connected.at(-1);

        if (knownAtLoad === undefined) {
          probe.resolve(reachableAfter);
        } else {
          reachable = reachableAfter;
          for (const listener of listeners) {
            listener();
          }
        }

        const after = reachableAfter ? placement : undefined;
        await vi.waitFor(() => {
          expect(session.persistenceActorRef.getSnapshot().context.activeExecution?.hostId).toBe(after);
          expect(connected.at(-1)).toBe(after);
        });
        expect(before).not.toBe(after);
        await vi.waitFor(() => {
          expect(closed).toContain(before);
          expect(deps.client.json(chatMessageQueuePath(projectId, chatId))).toHaveProperty('items', [
            { ...prepared, commandPlacement: 'unconfirmed' },
          ]);
        });
        /* Reach is this tab's, not the chat's: neither the chat record nor the device's placement changes. */
        expect(deps.patchChat).not.toHaveBeenCalledWith(chatId, 'activeExecution', expect.anything());
        expect(placementOnDisk(deps, chatId)).toBe(placement);
      } finally {
        unpublish();
        unobserve();
        store.release(chatId);
      }
    },
  );

  /* A legacy host the chat store declines (the tab knows it cannot reach it) is never written as this device's. */
  it('should write no placement for a legacy host the chat store declines', async () => {
    const chatId = testChatId('chat_legacy_drop_refused');
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const { store, session } = await openLoaded(
      {
        ...deps,
        adoptLegacyChatPlacement: async () => undefined,
      },
      chatId,
    );

    expect(placementOnDisk(deps, chatId)).toBeUndefined();
    expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({ kind: 'tau', model });
    store.release(chatId);
  });

  /* A placement write that fails costs nothing: the chat record still names the legacy host, and the next open adopts
   * it again. */
  it('should run this session on an adopted host even when its placement cannot be written', async () => {
    const chatId = testChatId('chat_legacy_unwritable');
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    vi.spyOn(deps.client, 'writeFile').mockRejectedValue(new Error('quota'));
    const { store, session } = await openLoaded(
      {
        ...deps,
        adoptLegacyChatPlacement: async (_chatId, _projectId, accept) =>
          (await accept(originAgentHostId)) ? originAgentHostId : undefined,
      },
      chatId,
    );

    expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({
      kind: 'tau',
      model,
      hostId: originAgentHostId,
    });
    store.release(chatId);
  });

  it('should not rewrite an unchanged placement, and read the placements once for the project', async () => {
    const chatId = testChatId('chat_same_pin');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'origin');
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const { store, session } = await openLoaded(deps, chatId);
    const writes = vi.spyOn(deps.client, 'writeFile');

    session.persistenceActorRef.send({
      type: 'setActiveExecution',
      execution: { kind: 'tau', model: 'openai-gpt-5.5', hostId: originAgentHostId },
    });
    await vi.waitFor(() => {
      expect(deps.patchChat).toHaveBeenCalledWith(
        chatId,
        'activeExecution',
        expect.objectContaining({ kind: 'tau', model: 'openai-gpt-5.5' }),
      );
    });
    expect(writes.mock.calls.filter(([path]) => path === placementsPath)).toHaveLength(0);

    const reads = vi.spyOn(deps.client, 'readFile');
    await Promise.all([store.getChatHostSettings(chatId), store.getChatHostSettings(chatId)]);
    expect(reads.mock.calls.filter(([path]) => path === placementsPath).length).toBeLessThanOrEqual(1);
    store.release(chatId);
  });

  /*
   * Opening a chat never waits on the network, and never falls back to this tab while it does not know: a placement
   * whose reach is not known yet is applied, so admission waits for that host, and it is held only once the answer
   * says this tab cannot reach it.
   */
  it.each([
    [true, { kind: 'tau', model, hostId: originAgentHostId }, undefined],
    [false, { kind: 'tau', model }, 'origin'],
  ] as const)(
    'should apply a placement whose reach is unknown at load, and settle it when the probe answers %s',
    async (answer, settled, held) => {
      const chatId = testChatId(`chat_probe_${String(answer)}`);
      const deps = createStubDeps();
      seedPlacement(deps, chatId, 'origin');
      deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
      const probe = Promise.withResolvers<boolean>();
      const { store, session } = await openLoaded(
        {
          ...deps,
          isPlacementOnThisDevice: async () => probe.promise,
          isPlacementOnThisDeviceNow: () => undefined,
        },
        chatId,
      );
      expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({
        kind: 'tau',
        model,
        hostId: originAgentHostId,
      });
      expect(session.persistenceActorRef.getSnapshot().context.heldPlacement).toBeUndefined();

      probe.resolve(answer);

      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual(settled);
      });
      expect(session.persistenceActorRef.getSnapshot().context.heldPlacement).toBe(held);
      store.release(chatId);
    },
  );

  /* A pick made while discovery answers wins: the late answer adopts nothing over it. */
  it('should not adopt a legacy placement over a choice made while its reach was being asked', async () => {
    const chatId = testChatId('chat_legacy_pick_during_probe');
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const probe = Promise.withResolvers<boolean>();
    const { store, session } = await openLoaded(
      {
        ...deps,
        adoptLegacyChatPlacement: async (_chatId, _projectId, accept) =>
          (await accept(originAgentHostId)) ? originAgentHostId : undefined,
        isPlacementOnThisDevice: async () => probe.promise,
        isPlacementOnThisDeviceNow: () => undefined,
      },
      chatId,
    );
    const picked = { kind: 'tau', model: 'openai-gpt-5.5' } as const;
    session.persistenceActorRef.send({ type: 'setActiveExecution', execution: picked });
    await vi.waitFor(() => {
      expect(deps.patchChat).toHaveBeenCalledWith(chatId, 'activeExecution', picked);
    });

    probe.resolve(true);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });

    expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual(picked);
    expect(placementOnDisk(deps, chatId)).toBeUndefined();
    store.release(chatId);
  });

  /* Every placements write, the project manager's for a new chat included, is seen by the next read at once. */
  it('should read a placement another writer just kept, without waiting out the read reuse', async () => {
    const chatId = testChatId('chat_placement_written_elsewhere');
    const deps = createStubDeps();
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies({ isPlacementOnThisDevice: async () => true, ...deps });
    /* A listed chat is observed in its project: that names the working copy its records are read from (W3). */
    const unobserve = store.observe(chatId, projectId);
    await expect(store.getChatExecution(chatId)).resolves.toEqual({ kind: 'tau', model });

    await writeChatPlacement({ client: deps.client, routeKey: projectId, chatId, placement: originAgentHostId });

    await expect(store.getChatExecution(chatId)).resolves.toEqual({ kind: 'tau', model, hostId: originAgentHostId });
    unobserve();
  });

  /* One read path: a chat opened right after a listing read its project's placements reads them no second time. */
  it('should open a chat on the placements a read moments before already holds', async () => {
    const chatId = testChatId('chat_open_after_listing');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'origin');
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies({ isPlacementOnThisDevice: async () => true, ...deps });
    /* The listing observes the chat in its project, which names the working copy it reads (W3). */
    const unobserve = store.observe(chatId, projectId);
    await store.getChatHostSettings(chatId);
    const reads = vi.spyOn(deps.client, 'readFile');

    const session = store.acquire(chatId, projectId);
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });

    expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({
      kind: 'tau',
      model,
      hostId: originAgentHostId,
    });
    expect(reads.mock.calls.filter(([path]) => path === placementsPath)).toHaveLength(0);
    store.release(chatId);
    unobserve();
  });

  /* A reach change heard while the chat loads is not lost: the held placement is checked again once it is held. */
  it('should apply a placement whose host became reachable while the chat was loading', async () => {
    const chatId = testChatId('chat_reach_during_load');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'origin');
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const listeners = new Set<() => void>();
    let asks = 0;
    const { store, session } = await openLoaded(
      {
        ...deps,
        isPlacementOnThisDeviceNow: () => undefined,
        onPlacementReachabilityChanged: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        isPlacementOnThisDevice: async () => {
          asks += 1;
          if (asks === 1) {
            /* The daemon comes up right after the first answer, before the load has held the placement. */
            queueMicrotask(() => {
              for (const listener of listeners) {
                listener();
              }
            });
            return false;
          }
          return true;
        },
      },
      chatId,
    );

    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({
        kind: 'tau',
        model,
        hostId: originAgentHostId,
      });
    });
    expect(session.persistenceActorRef.getSnapshot().context.heldPlacement).toBeUndefined();
    store.release(chatId);
  });

  /* XD2: a legacy origin placement opened past the reuse interval of a failed probe is kept and asked about again. */
  it('should keep a legacy origin placement opened more than 30 s after a failed probe, and ask the origin again', async () => {
    const placementModule = await import('#lib/agent-host-placement.js');
    vi.useFakeTimers({ now: Date.parse('2026-10-23T10:00:00.000Z'), toFake: ['Date'] });
    vi.stubGlobal('location', { origin: 'http://127.0.0.1:7777' });
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValueOnce(new TypeError('network down'));
    fetch.mockResolvedValue(
      new Response(JSON.stringify({ v: 1, agent: true, label: 'Studio', workspaceRoot: '/work' }), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    placementModule.resetOriginAgentHostAnswer();
    try {
      await expect(placementModule.isPlacementOnThisDevice(originAgentHostId)).resolves.toBe(false);
      vi.setSystemTime(Date.parse('2026-10-23T10:01:00.000Z'));
      const chatId = testChatId('chat_legacy_after_failed_probe');
      const deps = createStubDeps();
      deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
      let legacy: AgentHostId | undefined = originAgentHostId;
      const { store, session } = await openLoaded(
        {
          ...deps,
          isPlacementOnThisDevice: placementModule.isPlacementOnThisDevice,
          isPlacementOnThisDeviceNow: placementModule.isPlacementOnThisDeviceNow,
          adoptLegacyChatPlacement: async (_chatId, _projectId, accept) => {
            if (legacy === undefined || !(await accept(legacy))) {
              return undefined;
            }
            const adopted = legacy;
            legacy = undefined;
            return adopted;
          },
        },
        chatId,
      );

      await vi.waitFor(() => {
        expect(placementOnDisk(deps, chatId)).toBe('origin');
      });
      expect(session.persistenceActorRef.getSnapshot().context.activeExecution).toEqual({
        kind: 'tau',
        model,
        hostId: originAgentHostId,
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      store.release(chatId);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      placementModule.resetOriginAgentHostAnswer();
    }
  });

  it('should not hold the load on finishing a half-done legacy adoption', async () => {
    const chatId = testChatId('chat_adoption_slow');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'origin');
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const adopting = Promise.withResolvers<undefined>();
    const { store, session } = await openLoaded(
      { ...deps, adoptLegacyChatPlacement: async () => adopting.promise },
      chatId,
    );

    expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    adopting.resolve(undefined);
    store.release(chatId);
  });

  it('should keep a paired device id in chat.json, where every device can reach it', async () => {
    const chatId = testChatId('chat_paired');
    const deps = createStubDeps();
    seedPlacement(deps, chatId, 'origin');
    deps.getChat.mockResolvedValue(chatRow(chatId, projectId, { activeExecution: { kind: 'tau', model } }));
    const { store, session } = await openLoaded(deps, chatId);

    const paired = { kind: 'tau', model, hostId: agentHostIdSchema.parse('dev_studio_mini') } as const;
    session.persistenceActorRef.send({ type: 'setActiveExecution', execution: paired });

    await vi.waitFor(() => {
      expect(deps.patchChat).toHaveBeenCalledWith(chatId, 'activeExecution', paired);
    });
    await vi.waitFor(() => {
      expect(placementOnDisk(deps, chatId)).toBeUndefined();
    });
    store.release(chatId);
  });
});

/* XD3: the page names another device's run as every agent host does, by the segment's device id. */
describe('ChatSessionStore — a run on another device (XD3)', () => {
  /* Round 17: the page measures a run from when its segment last changed on this device, as the agent host does. */
  it('should measure a foreign run from its segment’s modification time, as the agent host reads it', async () => {
    const projectId = routeKeyFixture('project_run_received');
    const chatId = testChatId('chat_run_received');
    const receivedAt = Date.now() - 20 * 60 * 1000;
    const client = Object.assign(createMemoryClient(), {
      stat: vi.fn(async (path: string) => ({ size: 0, mtimeMs: path.endsWith('.jsonl') ? receivedAt : 0 })),
    });
    const row = (sequence: number, state: string) =>
      `${JSON.stringify({ version: 1, leaderEpoch: 'desk', sequence, recordedAt: new Date(receivedAt).toISOString(), runId: testRunId('run-received'), type: 'run.lifecycle', state })}\n`;
    await client.writeFile(
      `/projects/${projectId}/.tau/chats/${chatId}/events/device-desktop.jsonl`,
      new TextEncoder().encode(row(0, 'admitted') + row(1, 'running')),
    );
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(createStubDeps(client));
    const unobserve = store.observe(chatId, projectId);
    store.acquire(chatId, projectId);

    await store.refreshRemoteSegments(chatId, projectId);

    await vi.waitFor(() => {
      expect(store.getProjection(chatId)?.remote?.unsettled).toEqual([
        expect.objectContaining({ runId: testRunId('run-received'), observedAt: receivedAt }),
      ]);
    });
    store.release(chatId);
    unobserve();
  });

  /*
   * Rounds 18 and 19: quiet is evidenced by pulls, as the agent host reads it. The page reads this device's record of
   * its pulls beside the segments, so a run quiet here for twenty minutes holds the chat until pulls found its segment
   * as it is for more than the bound, and the page asks its project for pulls meanwhile. The store asks on its own,
   * with no composer mounted (audit R5).
   */
  it('should hold a foreign run until pulls found it quiet past the bound, and ask the project for them', async () => {
    const projectId = routeKeyFixture('project_run_pulled');
    const chatId = testChatId('chat_run_pulled');
    const receivedAt = Date.now() - 20 * 60 * 1000;
    const client = Object.assign(createMemoryClient(), {
      stat: vi.fn(async (path: string) => ({ size: 0, mtimeMs: path.endsWith('.jsonl') ? receivedAt : 0 })),
    });
    const events = `/projects/${projectId}/.tau/chats/${chatId}/events`;
    const row = (sequence: number, state: string) =>
      `${JSON.stringify({ version: 1, leaderEpoch: 'desk', sequence, recordedAt: new Date(receivedAt).toISOString(), runId: testRunId('run-pulled'), type: 'run.lifecycle', state })}\n`;
    const segment = new TextEncoder().encode(row(0, 'admitted') + row(1, 'running'));
    await client.writeFile(`${events}/device-desktop.jsonl`, segment);
    const record = (quiet: number) =>
      new TextEncoder().encode(
        `${String(Date.now())}\ndevice-desktop.jsonl ${String(segment.byteLength)} ${String(quiet)}`,
      );
    await client.writeFile(`${events}/pulled-at`, record(60_000));
    const pulls: string[] = [];
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies({
      ...createStubDeps(client),
      pullRemote: async (id) => {
        pulls.push(id);
        return true;
      },
    });
    const unobserve = store.observe(chatId, projectId);
    store.acquire(chatId, projectId);

    await store.refreshRemoteSegments(chatId, projectId);
    await vi.waitFor(() => {
      expect(store.getProjection(chatId)?.remote?.unsettled).toEqual([
        expect.objectContaining({ runId: testRunId('run-pulled'), observedAt: receivedAt, pulledQuiet: 60_000 }),
      ]);
    });
    const projection = store.getProjection(chatId)!;
    expect(selectRunElsewhere(projection, Date.now())).toMatchObject({ runId: testRunId('run-pulled') });
    expect(selectRunElsewhereAwaitsPull(projection, Date.now())).toBe(true);
    await vi.waitFor(() => {
      expect(pulls).toEqual([projectId]);
    });

    /* Pulls found nothing newer for more than the bound: the run no longer holds. */
    await client.writeFile(`${events}/pulled-at`, record(20 * 60 * 1000));
    await store.refreshRemoteSegments(chatId, projectId);
    await vi.waitFor(() => {
      expect(selectRunElsewhere(store.getProjection(chatId)!, Date.now())).toBeUndefined();
    });
    store.release(chatId);
    unobserve();
  });

  /*
   * Round 27: where this device cannot pull the chat (chat sync off, no remote, no record identity), the pull the page
   * asks for is refused CHAT_NOT_SHARED. The pulls a quiet run awaits can then never come, so it no longer holds the
   * chat and the composer sends, as the host's fence carries its turn; a run quiet here for less than the ask interval
   * still holds it.
   */
  it.each([
    { quietFor: 20 * 60 * 1000, holds: false },
    { quietFor: 60 * 1000, holds: true },
  ])(
    'should pass a run quiet for $quietFor ms only past the ask interval where this device’s pulls are refused',
    async ({ quietFor, holds }) => {
      const projectId = routeKeyFixture('project_run_unpullable');
      const chatId = testChatId(`chat_run_unpullable_${String(quietFor)}`);
      const receivedAt = Date.now() - quietFor;
      const client = Object.assign(createMemoryClient(), {
        stat: vi.fn(async (path: string) => ({ size: 0, mtimeMs: path.endsWith('.jsonl') ? receivedAt : 0 })),
      });
      const row = (sequence: number, state: string) =>
        `${JSON.stringify({ version: 1, leaderEpoch: 'desk', sequence, recordedAt: new Date(receivedAt).toISOString(), runId: testRunId('run-unpullable'), type: 'run.lifecycle', state })}\n`;
      await client.writeFile(
        `/projects/${projectId}/.tau/chats/${chatId}/events/device-desktop.jsonl`,
        new TextEncoder().encode(row(0, 'admitted') + row(1, 'running')),
      );
      const asked: Array<readonly [string, string]> = [];
      const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
      store.setDependencies({
        ...createStubDeps(client),
        pullRemote: async (id, chat) => {
          asked.push([id, chat]);
          return false;
        },
      });
      const unobserve = store.observe(chatId, projectId);
      store.acquire(chatId, projectId);
      await store.refreshRemoteSegments(chatId, projectId);
      await vi.waitFor(() => {
        expect(store.getProjection(chatId)?.remote?.unsettled).toEqual([
          expect.objectContaining({ runId: testRunId('run-unpullable') }),
        ]);
      });

      /* A run that awaits pulls is asked for by the store on its own (audit R5); this asks once more either way. */
      await store.requestRemotePull(chatId);

      expect(asked).toContainEqual([projectId, chatId]);
      expect(asked.length).toBe(holds ? 1 : 2);
      const elsewhere = selectRunElsewhere(store.getProjection(chatId)!, Date.now());
      if (holds) {
        expect(elsewhere).toMatchObject({ runId: testRunId('run-unpullable') });
      } else {
        expect(elsewhere).toBeUndefined();
      }
      store.release(chatId);
      unobserve();
    },
  );

  it('should name the device a foreign run is on without the segment file’s extension', async () => {
    const projectId = routeKeyFixture('project_run_elsewhere');
    const chatId = testChatId('chat_run_elsewhere');
    const client = createMemoryClient();
    const recordedAt = new Date().toISOString();
    const row = (sequence: number, state: string) =>
      `${JSON.stringify({ version: 1, leaderEpoch: 'desk', sequence, recordedAt, runId: testRunId('run-desk'), type: 'run.lifecycle', state })}\n`;
    await client.writeFile(
      `/projects/${projectId}/.tau/chats/${chatId}/events/device-desktop.jsonl`,
      new TextEncoder().encode(row(0, 'admitted') + row(1, 'running')),
    );
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(createStubDeps(client));
    const unobserve = store.observe(chatId, projectId);
    store.acquire(chatId, projectId);

    await store.refreshRemoteSegments(chatId, projectId);

    await vi.waitFor(() => {
      expect(store.getProjection(chatId)?.remote?.unsettled).toEqual([
        expect.objectContaining({ deviceId: 'device-desktop', runId: testRunId('run-desk'), state: 'running' }),
      ]);
    });
    store.release(chatId);
    unobserve();
  });
});

/* Audit R5: a failure that passes by itself resumes on the store's clock, not a card's, so no view has to be mounted. */
describe('ChatSessionStore — the chat resumes on its own (audit R5)', () => {
  const failedRows = (runId: string, detail: Record<string, unknown>): Array<Record<string, unknown>> => [
    lifecycleRow(0, 'admitted', runId),
    lifecycleRow(1, 'running', runId),
    logRow(2, { runId, type: 'run.lifecycle', state: 'failed', attempt: 1, detail }),
  ];
  const rateLimitedRows = (runId: string): Array<Record<string, unknown>> =>
    failedRows(runId, {
      code: 'RATE_LIMITED',
      message: 'The model provider asked Tau to wait.',
      status: 429,
      details: { retryAfterSeconds: 3 },
    });

  /* The chat's machine with the gateway's attempt route answered by the row. */
  const lookups: string[] = [];
  let lookupAnswers: Array<'settled' | 'waiting'> = [];
  const chatSessionOnRoute = chatSessionMachine.provide({
    actors: {
      admitTurn: chatTurnAdmission,
      lookUpModelAttempt: createAsyncLogic<'settled' | 'waiting', { readonly attemptId: ModelAttemptId | '' }>({
        run: async ({ input }) => {
          lookups.push(input.attemptId);
          return lookupAnswers[lookups.length - 1] ?? 'waiting';
        },
      }),
    },
  });

  /* What reached the chat's admission: the resume lands there, and is refused so no host is needed. */
  const admitted: ChatTurnGesture[] = [];
  const admitNothing = (chat: Readonly<{ routeKey: string; chatId: ChatId }>): void => {
    publishAdmission(chat, (gesture) => {
      admitted.push(gesture);
      throw new Error('Refused by the row.');
    });
  };

  const openOnClock = async (chatId: ChatId) => {
    const clock = new StepClock();
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession: chatSessionOnRoute, clock });
    store.setDependencies(createStubDeps());
    const routeKey = routeKeyFixture(`r5-${chatId.slice('chat_'.length)}`);
    admitNothing({ routeKey, chatId });
    const session = store.acquire(chatId, routeKey);
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    return { clock, store, session };
  };

  const continues = (): ChatTurnGesture[] => admitted.filter((gesture) => gesture.kind === 'continue');

  beforeEach(() => {
    resetAutoResumes();
    resetChatTurnServices();
    admitted.length = 0;
    lookups.length = 0;
    lookupAnswers = [];
  });

  it('should resume a rate-limited run once its wait ends, with no failure card mounted', async () => {
    const { clock, store, session } = await openOnClock(testChatId('chat_r5_rate'));
    // The resume is still being admitted: its card stays up until the run reports.
    const admission = Promise.withResolvers<never>();
    publishAdmission(session.key, async (gesture) => {
      admitted.push(gesture);
      return admission.promise;
    });

    publishLogRows(store, session.chatId, rateLimitedRows(testRunId('run_r5_rate')));

    expect(selectAutoResumePlan(session.stateActorRef.getSnapshot())).toMatchObject({
      kind: 'rateLimit',
      runId: testRunId('run_r5_rate'),
      attempt: 1,
      delayMilliseconds: 3000,
    });
    clock.advance(2999);
    await Promise.resolve();
    expect(continues()).toEqual([]);
    clock.advance(1);
    await vi.waitFor(() => {
      expect(continues()).toEqual([{ kind: 'continue' }]);
    });

    clock.advance(60_000);
    await Promise.resolve();
    expect(continues()).toHaveLength(1);
    expect(session.stateActorRef.getSnapshot().matches({ autoResume: 'resuming' })).toBe(true);
    publishLogRows(store, session.chatId, [lifecycleRow(3, 'running', testRunId('run_r5_rate'))], 3);
    expect(session.stateActorRef.getSnapshot().matches({ autoResume: 'idle' })).toBe(true);
    admission.reject(new Error('Row over.'));
    await vi.waitFor(() => {
      expect(session.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(false);
    });
    store.release(session.chatId);
  });

  it('should end a refused resume spent, so the card offers Resume again and nothing loops', async () => {
    const { clock, store, session } = await openOnClock(testChatId('chat_r5_refused'));
    publishLogRows(store, session.chatId, rateLimitedRows('run_r5_refused'));

    clock.advance(3000);
    await vi.waitFor(() => {
      expect(continues()).toEqual([{ kind: 'continue' }]);
      expect(session.stateActorRef.getSnapshot().matches({ autoResume: 'idle' })).toBe(true);
    });
    expect(selectAutoResumePlan(session.stateActorRef.getSnapshot())).toBeUndefined();
    /* D21 (W6e): the raw key is cleared too, not only hidden by the selector. */
    // oxlint-disable-next-line typescript/consistent-type-assertions -- the raw key, whatever the per-state types say.
    expect(
      (session.stateActorRef.getSnapshot().context as { readonly autoResume?: unknown }).autoResume,
    ).toBeUndefined();

    clock.advance(60_000);
    await Promise.resolve();
    expect(continues()).toHaveLength(1);
    store.release(session.chatId);
  });

  it('should end a resume the host never takes, so the card does not wait on it for good', async () => {
    const { clock, store, session } = await openOnClock(testChatId('chat_r5_undispatched'));
    // Admitted, but no host connector is published, so the dispatch fails.
    publishAdmission(session.key, (gesture) => {
      admitted.push(gesture);
      const request: ChatRequest = { kind: 'continue' };
      return request;
    });
    publishLogRows(store, session.chatId, rateLimitedRows('run_r5_undispatched'));

    clock.advance(3000);
    await vi.waitFor(() => {
      expect(continues()).toEqual([{ kind: 'continue' }]);
      expect(session.stateActorRef.getSnapshot().matches({ autoResume: 'idle' })).toBe(true);
    });

    clock.advance(600_000);
    await Promise.resolve();
    expect(continues()).toHaveLength(1);
    expect(selectAutoResumePlan(session.stateActorRef.getSnapshot())).toBeUndefined();
    /* D21 (W6e): the raw key is cleared too, not only hidden by the selector. */
    // oxlint-disable-next-line typescript/consistent-type-assertions -- the raw key, whatever the per-state types say.
    expect(
      (session.stateActorRef.getSnapshot().context as { readonly autoResume?: unknown }).autoResume,
    ).toBeUndefined();
    store.release(session.chatId);
  });

  it('should end the wait when a gesture held over the resume is refused with it', async () => {
    const { clock, store, session } = await openOnClock(testChatId('chat_r5_held'));
    const runId = testRunId('run_r5_held');
    const command: HostCommand = {
      type: 'resume',
      commandId: startCommandIdOf(testRunId('req_r5_held')),
      payload: { chatId: chatIdSchema.parse(session.chatId), runId },
    };
    const reply = Promise.withResolvers<CommandAnswer>();
    const hostCommand = vi.fn(async () => reply.promise);
    const unpublish = store.publishProjectHostConnector(
      exampleId(workingCopyIdSchema, session.key.routeKey),
      async () =>
        mock<AgentHostClient>({ catchUp: writerOwnedCatchUp, hostCommand, close: vi.fn(async () => undefined) }),
    );
    // The store's resume is admitted; the person's gesture after it is refused.
    publishAdmission(session.key, (gesture) => {
      admitted.push(gesture);
      if (admitted.length > 1) {
        throw new Error('Refused by the row.');
      }
      return { kind: 'continue', command };
    });
    publishLogRows(store, session.chatId, rateLimitedRows(runId));

    clock.advance(3000);
    await vi.waitFor(() => {
      expect(hostCommand).toHaveBeenCalledOnce();
    });
    expect(session.stateActorRef.getSnapshot().matches({ run: 'dispatched' })).toBe(true);
    // The person resumes by hand while the store's resume is with the host; the gesture is held over it.
    void store.requestTurn(session.chatId, { kind: 'continue' });
    // The store's resume ends without reaching the run: the host refuses it, which releases its turn (TD3 row 3).
    reply.resolve({
      commandId: command.commandId,
      generation: 1,
      status: 'refused',
      effect: 'not-applied',
      code: 'INVALID_REQUEST',
      message: 'Refused.',
    });

    await vi.waitFor(() => {
      expect(admitted).toHaveLength(2);
      expect(session.stateActorRef.getSnapshot().matches({ run: 'refused' })).toBe(true);
      expect(session.stateActorRef.getSnapshot().matches({ autoResume: 'idle' })).toBe(true);
    });
    unpublish();
    store.release(session.chatId);
  });

  it('should end the wait when the resume is refused by its host answer at dispatch, the turn released to refused', async () => {
    const { clock, store, session } = await openOnClock(testChatId('chat_r5_answer'));
    const runId = testRunId('run_r5_answer');
    const command: HostCommand = {
      type: 'resume',
      commandId: startCommandIdOf(testRunId('req_r5_answer')),
      payload: { chatId: chatIdSchema.parse(session.chatId), runId },
    };
    const reply = Promise.withResolvers<CommandAnswer>();
    const hostCommand = vi.fn(async () => reply.promise);
    const unpublish = store.publishProjectHostConnector(
      exampleId(workingCopyIdSchema, session.key.routeKey),
      async () =>
        mock<AgentHostClient>({ catchUp: writerOwnedCatchUp, hostCommand, close: vi.fn(async () => undefined) }),
    );
    publishAdmission(session.key, (gesture) => {
      admitted.push(gesture);
      return { kind: 'continue', command };
    });
    publishLogRows(store, session.chatId, rateLimitedRows(runId));

    clock.advance(3000);
    await vi.waitFor(() => {
      expect(hostCommand).toHaveBeenCalledOnce();
    });
    expect(session.stateActorRef.getSnapshot().matches({ autoResume: 'resuming' })).toBe(true);
    // Refused for good: TD3 row 3 releases the turn in this step, and the resume's wait ends with it.
    reply.resolve({
      commandId: command.commandId,
      generation: 1,
      status: 'refused',
      effect: 'not-applied',
      code: 'INVALID_REQUEST',
      message: 'Refused.',
    });

    await vi.waitFor(() => {
      expect(session.stateActorRef.getSnapshot().matches({ run: 'refused' })).toBe(true);
      expect(session.stateActorRef.getSnapshot().matches({ autoResume: 'idle' })).toBe(true);
    });
    // Spent: nothing is resumed again on the clock, and the card offers Resume by hand.
    clock.advance(600_000);
    await Promise.resolve();
    expect(continues()).toHaveLength(1);
    expect(hostCommand).toHaveBeenCalledOnce();
    unpublish();
    store.release(session.chatId);
  });

  it('should wait anew when the resumed run fails again on its next attempt', async () => {
    const { clock, store, session } = await openOnClock(testChatId('chat_r5_again'));
    const admission = Promise.withResolvers<never>();
    publishAdmission(session.key, async (gesture) => {
      admitted.push(gesture);
      return admission.promise;
    });
    publishLogRows(store, session.chatId, rateLimitedRows(testRunId('run_r5_again')));
    clock.advance(3000);
    await vi.waitFor(() => {
      expect(continues()).toHaveLength(1);
    });
    admission.reject(new Error('Settled by the row.'));
    publishAdmission(session.key, (gesture) => {
      admitted.push(gesture);
      throw new Error('Refused by the row.');
    });

    publishLogRows(
      store,
      session.chatId,
      [
        logRow(3, { runId: testRunId('run_r5_again'), type: 'run.lifecycle', state: 'running', attempt: 2 }),
        logRow(4, {
          runId: testRunId('run_r5_again'),
          type: 'run.lifecycle',
          state: 'failed',
          attempt: 2,
          detail: { code: 'RATE_LIMITED', message: 'Wait again.', status: 429, details: { retryAfterSeconds: 4 } },
        }),
      ],
      3,
    );

    await vi.waitFor(() => {
      expect(selectAutoResumePlan(session.stateActorRef.getSnapshot())).toMatchObject({
        key: `rateLimit:${testRunId('run_r5_again')}:2`,
        delayMilliseconds: 4000,
      });
    });
    clock.advance(4000);
    await vi.waitFor(() => {
      expect(continues()).toHaveLength(2);
    });
    store.release(session.chatId);
  });

  it('should wait out a provider outage once', async () => {
    const { clock, store, session } = await openOnClock(testChatId('chat_r5_outage'));

    publishLogRows(
      store,
      session.chatId,
      failedRows('run_r5_outage', {
        code: 'PROVIDER_UNAVAILABLE',
        message: 'The model provider is temporarily unavailable.',
        status: 503,
      }),
    );
    expect(selectAutoResumePlan(session.stateActorRef.getSnapshot())).toMatchObject({ kind: 'providerUnavailable' });
    clock.advance(2000);

    await vi.waitFor(() => {
      expect(continues()).toEqual([{ kind: 'continue' }]);
    });
    store.release(session.chatId);
  });

  it('should ask the gateway about a pending model attempt until it settles, then resume once', async () => {
    lookupAnswers = ['waiting', 'settled'];
    const { clock, store, session } = await openOnClock(testChatId('chat_r5_pending'));

    publishLogRows(
      store,
      session.chatId,
      failedRows('run_r5_pending', {
        code: 'RUN_ABANDONED',
        message: 'The gateway has not finished model request req_r5:1:5; resume the turn once it has.',
        details: { attemptId: 'req_r5:1:5', code: 'MODEL_ATTEMPT_PENDING' },
      }),
    );
    await clock.advanceAsync(0);
    expect(lookups).toEqual(['req_r5:1:5']);
    expect(continues()).toEqual([]);

    await clock.advanceAsync(5000);

    await vi.waitFor(() => {
      expect(continues()).toEqual([{ kind: 'continue' }]);
    });
    expect(lookups).toHaveLength(2);
    store.release(session.chatId);
  });

  it('should offer the wait of a chat whose log was read before it opened', async () => {
    const clock = new StepClock();
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession: chatSessionOnRoute, clock });
    store.setDependencies(createStubDeps());
    admitNothing({ routeKey: projectR5Read, chatId: testChatId('chat_r5_read') });
    const releaseObservation = store.observe(testChatId('chat_r5_read'), projectR5Read);
    publishLogRows(store, testChatId('chat_r5_read'), rateLimitedRows('run_r5_read'));

    const session = store.acquire(testChatId('chat_r5_read'), projectR5Read);

    expect(selectAutoResumePlan(session.stateActorRef.getSnapshot())).toMatchObject({ kind: 'rateLimit' });
    store.release(session.chatId);
    releaseObservation();
  });

  it('should end the wait unspent when the chat cannot admit the resume, and wait again once it can', async () => {
    const { clock, store, session } = await openOnClock(testChatId('chat_r5_unadmitted'));
    publishLogRows(store, session.chatId, rateLimitedRows('run_r5_unadmitted'));

    resetChatTurnServices();
    clock.advance(3000);
    await Promise.resolve();

    expect(continues()).toEqual([]);
    expect(session.stateActorRef.getSnapshot().matches({ autoResume: 'idle' })).toBe(true);

    // Its route publishes the admission again: the same failed attempt is still the page's to resume.
    admitNothing(session.key);
    store.refreshMessageQueue(session.chatId);
    expect(selectAutoResumePlan(session.stateActorRef.getSnapshot())).toMatchObject({ kind: 'rateLimit', attempt: 1 });
    clock.advance(3000);
    await vi.waitFor(() => {
      expect(continues()).toEqual([{ kind: 'continue' }]);
    });
    store.release(session.chatId);
  });

  it('should end the wait when the chat’s last view closes, and offer it again when it reopens', async () => {
    const { clock, store, session } = await openOnClock(testChatId('chat_r5_closed'));
    store.acquire(session.chatId, exampleId(workingCopyIdSchema, session.key.routeKey));
    publishLogRows(store, session.chatId, rateLimitedRows('run_r5_closed'));

    store.release(session.chatId);
    expect(session.stateActorRef.getSnapshot().matches({ autoResume: 'counting' })).toBe(true);
    store.release(session.chatId);
    clock.advance(60_000);
    await Promise.resolve();
    expect(continues()).toEqual([]);

    // The closed chat's admission went with it; its route publishes a new one when it opens again.
    expect(store.get(session.chatId)).toBeUndefined();
    admitNothing(session.key);
    const reopened = store.acquire(session.chatId, exampleId(workingCopyIdSchema, session.key.routeKey));
    /* The projection was kept: the reopened view's read answers from where it ends, an answer the log is read by. */
    publishLogRows(store, session.chatId, [], rateLimitedRows('run_r5_closed').length);
    expect(selectAutoResumePlan(reopened.stateActorRef.getSnapshot())).toMatchObject({ kind: 'rateLimit', attempt: 1 });
    clock.advance(3000);
    await vi.waitFor(() => {
      expect(continues()).toEqual([{ kind: 'continue' }]);
    });
    store.release(session.chatId);
  });

  it('should stop waiting when the person resumes by hand', async () => {
    const { clock, store, session } = await openOnClock(testChatId('chat_r5_hand'));
    publishLogRows(store, session.chatId, rateLimitedRows('run_r5_hand'));

    void store.requestTurn(session.chatId, { kind: 'continue' });
    await vi.waitFor(() => {
      expect(continues()).toHaveLength(1);
    });
    clock.advance(60_000);
    await Promise.resolve();

    expect(continues()).toHaveLength(1);
    store.release(session.chatId);
  });
});

describe('ChatSessionStore — a run this page did not start ends here too (audit A-1)', () => {
  const openChat = async (chatId: ChatId) => {
    const store = createStore();
    const session = store.acquire(chatId, routeKeyFixture(`${chatId}_project`));
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    return { store, session };
  };

  /* Restated for turn reduction TD1 (W6b): the machine keeps no copy of a run, so another page's run never moves it; the
   * row reads the run from the log. These rows used to assert the copy left `observing` or `running`. */
  it('should stay idle while one read folds another page’s run’s running and its end', async () => {
    const { store, session } = await openChat(testChatId('chat_a1_folded'));
    publishLogRows(store, testChatId('chat_a1_folded'), [lifecycleRow(0, 'admitted')]);
    expect(session.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);
    expect(store.getProjection(testChatId('chat_a1_folded'))?.ledger.runs['run_1']?.lifecycle).toBe('admitted');

    publishLogRows(store, testChatId('chat_a1_folded'), [lifecycleRow(1, 'running'), lifecycleRow(2, 'completed')], 1);

    expect(session.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);
    expect(store.getProjection(testChatId('chat_a1_folded'))?.ledger.runs['run_1']?.lifecycle).toBe('completed');
    expect(store.getChatStatus(testChatId('chat_a1_folded'))).toBe('ready');
    store.release(testChatId('chat_a1_folded'));
  });

  it('should leave observing when an admitted run is cancelled before it runs', async () => {
    const { store, session } = await openChat(testChatId('chat_a1_cancelled'));
    publishLogRows(store, testChatId('chat_a1_cancelled'), [lifecycleRow(0, 'admitted')]);

    publishLogRows(store, testChatId('chat_a1_cancelled'), [lifecycleRow(1, 'cancelled')], 1);

    expect(session.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);
    expect(store.getProjection(testChatId('chat_a1_cancelled'))?.ledger.runs['run_1']?.lifecycle).toBe('cancelled');
    store.release(testChatId('chat_a1_cancelled'));
  });

  it('should stay idle when one read ends another page’s run and a whole later one', async () => {
    const { store, session } = await openChat(testChatId('chat_a1_later'));
    publishLogRows(store, testChatId('chat_a1_later'), [
      lifecycleRow(0, 'admitted', 'run_1'),
      lifecycleRow(1, 'running', 'run_1'),
    ]);
    expect(session.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);

    publishLogRows(
      store,
      testChatId('chat_a1_later'),
      [
        lifecycleRow(2, 'completed', 'run_1'),
        lifecycleRow(3, 'admitted', testRunId('run_2')),
        lifecycleRow(4, 'running', testRunId('run_2')),
        lifecycleRow(5, 'completed', testRunId('run_2')),
      ],
      2,
    );

    expect(session.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);
    const { runs } = store.getProjection(testChatId('chat_a1_later'))!.ledger;
    expect([runs['run_1']?.lifecycle, runs[testRunId('run_2')]?.lifecycle]).toEqual(['completed', 'completed']);
    expect(store.getChatStatus(testChatId('chat_a1_later'))).toBe('ready');
    store.release(testChatId('chat_a1_later'));
  });

  /* Restated for difference 8 (W6b): a gesture made before the first read is held for it, so the other tab's run the
   * read shows is asked to stop before anything is admitted, and the gesture is admitted once that run ends. */
  it('should admit a gesture held for the first read once the other tab’s run that read shows ends', async () => {
    const { store, session } = await openChat(testChatId('chat_a1_held'));
    const admitted = vi.fn();
    const unpublish = publishChatTurnAdmission(session.key, async (gesture, signal) => {
      admitted(gesture.kind);
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    });
    try {
      void store.requestTurn(testChatId('chat_a1_held'), { kind: 'regenerate' });
      await settle();
      expect(admitted).not.toHaveBeenCalled();
      expect(session.stateActorRef.getSnapshot().matches({ run: { holding: { log: 'unread' } } })).toBe(true);
      publishLogRows(store, testChatId('chat_a1_held'), [lifecycleRow(0, 'admitted', 'run_other')]);
      expect(session.stateActorRef.getSnapshot().matches({ run: { holding: { log: 'asked' } } })).toBe(true);
      expect(admitted).not.toHaveBeenCalled();

      publishLogRows(store, testChatId('chat_a1_held'), [lifecycleRow(1, 'cancelled', 'run_other')], 1);

      await vi.waitFor(() => {
        expect(admitted).toHaveBeenCalledOnce();
      });
    } finally {
      unpublish();
      store.release(testChatId('chat_a1_held'));
    }
  });
});

// STO-25 E2d: the input lane's outbox before the chat binds, reached only through the store.
describe('ChatSessionStore — early outbox (E2d)', () => {
  const early = (id: string): QueuedChatMessage => ({
    id: messageIdSchema.parse(id),
    requestId: testRunId(`req_${id}`),
    message: { id, role: 'user', parts: [{ type: 'text', text: id }] },
  });

  it("should queue a Send on a route with no chat in the project's pending record and move it once into the bound chat", async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    const deps = createStubDeps();
    store.setDependencies(deps);
    const refresh = vi.spyOn(store, 'refreshMessageQueue');

    await store.earlyOutbox(projectE, undefined).store.enqueue(early('msg_one'));
    expect(store.earlyOutbox(projectE, undefined).path).toBe(`/.tau/composers/chats/${projectE}/pending.json`);

    await expect(store.movePendingSends(projectE, testChatId('chat_e'))).resolves.toBe(true);
    await expect(store.movePendingSends(projectE, testChatId('chat_e'))).resolves.toBe(false);

    expect(deps.client.json(chatMessageQueuePath(projectE, chatIdSchema.parse('chat_e')))).toMatchObject({
      items: [{ id: 'msg_one', requestId: testRunId('req_msg_one') }],
    });
    expect(deps.client.json(`/.tau/composers/chats/${projectE}/pending.json`)).toMatchObject({ items: [] });
    expect(refresh).toHaveBeenCalledTimes(1);
    /* The route's own copy of the chat (audit row 22), never another copy's that holds the same id. */
    expect(refresh).toHaveBeenCalledWith({ routeKey: projectE, chatId: testChatId('chat_e') });
  });

  it("should queue a Send on a route that names a chat in that chat's own queue", async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    const deps = createStubDeps();
    store.setDependencies(deps);

    const record = await store.queueEarlySend(projectE, testChatId('chat_r'), 'make it taller');

    expect(record.items).toHaveLength(1);
    const [item] = record.items;
    expect(item?.message.parts).toEqual([{ type: 'text', text: 'make it taller' }]);
    expect(item?.requestId).not.toBe(item?.id);
    expect(deps.client.json(chatMessageQueuePath(projectE, chatIdSchema.parse('chat_r')))).toMatchObject({
      items: [{ id: item?.id }],
    });
  });

  it("should name the sending tab on a pending Send, and wait for no tab over this tab's own sends", async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions, chatSession });
    store.setDependencies(createStubDeps());

    const record = await store.queueEarlySend(projectE, undefined, 'make it taller');

    expect(record.items[0]?.tab).toEqual(expect.any(String));
    await expect(store.pendingSendTabs(projectE)).resolves.toEqual([]);
    await expect(store.movePendingSends(projectE, testChatId('chat_e'))).resolves.toBe(true);
  });
});
