// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadAnswer } from '@taucad/agent-host/wire';
import type { AgentHostClient } from '#services/agent-host-client.js';
import { ChatSessionStore } from '#services/chat-session-store.js';
import * as Projection from '#machines/chat-projection.logic.js';
import {
  lifecycleRow as fixtureLifecycleRow,
  logRow as fixtureLogRow,
  writerOwnedCatchUp,
} from '#machines/chat-projection.fixture.js';
import { testChatId, testRunId } from '#services/agent-ids.fixture.js';
import { pendingAgentHostApprovals, pendingApprovals } from '#components/chat/chat-approval-banner.js';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { exampleId } from '@taucad/ids/testing';
import { interruptIdSchema } from '@taucad/agent-host/wire';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const project = routeKeyFixture('project');

// eslint-disable-next-line @typescript-eslint/naming-convention -- mirror the environment module's fixed exported names.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'http://test.local' } }));
vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));

/** The options Claude Code's ACP adapter offers on every permission request. */
const claudeOptions = [
  { optionId: 'allow_always', name: 'Always Allow', kind: 'allow_always' },
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
];
/** Long enough for every presentation retry round (250, 500 and 1000 ms) to run. */
const retryWindow = { timeout: 3000 };
/** The one run every cycle answers in: a well-formed run id, so the page can stop it (OQ-B5). */
const runId = testRunId('run_1');
const lifecycleRow = (sequence: number, state: string): Record<string, unknown> =>
  fixtureLifecycleRow(sequence, state, runId);
const logRow = (sequence: number, fields: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  fixtureLogRow(sequence, { runId, ...fields });
const health = { historyIntact: true, newerHistory: false, quarantined: false };

type Reader = {
  cursor: number;
  readonly answer: NonNullable<Parameters<AgentHostClient['subscribe']>[3]>;
  readonly ended: (() => void) | undefined;
  alive: boolean;
};

/**
 * One owner log and the page's connections to it, as the desktop serves them: the observed attachment keeps one
 * long-poll reader per connection, and every command dials, answers and closes a connection of its own.
 */
const createHost = () => {
  const rows: Array<Record<string, unknown>> = [];
  const readers: Reader[] = [];
  let connects = 0;
  const batch = (cursor: number): Extract<ReadAnswer, { status: 'batch' }> => ({
    status: 'batch',
    sourceHealth: health,
    sourceGeneration: 'writer',
    chatId: testChatId('chat'),
    cursor,
    nextCursor: rows.length,
    endCursor: rows.length,
    events: rows.slice(cursor),
  });
  const deliver = (reader: Reader): void => {
    if (reader.alive && reader.cursor < rows.length) {
      const { cursor } = reader;
      reader.cursor = rows.length;
      reader.answer(batch(cursor));
    }
  };
  const append = (...next: Array<Record<string, unknown>>): void => {
    rows.push(...next);
    for (const reader of readers) {
      queueMicrotask(() => {
        deliver(reader);
      });
    }
  };
  const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (command) => {
    if (command.type === 'resolve-interrupt') {
      const { interruptId, optionId } = command.payload;
      queueMicrotask(() => {
        append(
          logRow(rows.length, {
            type: 'interrupt.recorded',
            interruptId,
            phase: 'resolved',
            reason: 'approved',
            payload: { outcome: 'approved', optionId },
          }),
        );
        append(lifecycleRow(rows.length, 'running'));
      });
    }
    if (command.type === 'cancel') {
      /* The host settles the open request as cancelled ahead of the run's own terminal row. */
      const open = rows.findLast((row) => row['type'] === 'interrupt.recorded' && row['phase'] === 'requested');
      queueMicrotask(() => {
        if (open !== undefined) {
          append(
            logRow(rows.length, {
              type: 'interrupt.recorded',
              interruptId: open['interruptId'],
              phase: 'resolved',
              reason: 'cancelled',
              payload: { outcome: 'cancelled' },
            }),
          );
        }
        append({ ...lifecycleRow(rows.length, 'cancelled'), detail: { code: 'USER_STOPPED', message: 'Stopped' } });
      });
    }
    return { commandId: command.commandId, generation: 0, status: 'applied', effect: 'durable', cursor: rows.length };
  });
  const connect = async () => {
    connects += 1;
    return {
      hostCommand,
      catchUp: writerOwnedCatchUp,
      read: async ({ cursor }: Readonly<{ cursor: number }>) => batch(cursor),
      subscribe: (...[{ cursor }, , ended, answer]: Parameters<AgentHostClient['subscribe']>) => {
        const reader: Reader = { cursor, answer: answer!, ended, alive: true };
        readers.push(reader);
        queueMicrotask(() => {
          if (reader.cursor >= rows.length) {
            reader.answer(batch(reader.cursor));
          } else {
            deliver(reader);
          }
        });
        return () => {
          reader.alive = false;
        };
      },
      subscribeLive: () => () => undefined,
      close: async () => undefined,
    };
  };
  /** The owner's port to this page dropped: every reader ends, as its channel's close ends it. */
  const drop = (): void => {
    for (const reader of readers.filter((candidate) => candidate.alive)) {
      reader.alive = false;
      reader.ended?.();
    }
  };
  return { rows, append, connect, drop, hostCommand, connects: () => connects };
};

const createStore = (): ChatSessionStore => {
  const store = new ChatSessionStore();
  const missing = async (): Promise<never> => {
    throw Object.assign(new Error('Missing record'), { code: 'ENOENT' });
  };
  store.setDependencies({
    getChat: async () => ({
      id: chatNameSchema.parse('chat'),
      resourceId: storedProjectIdSchema.parse(project),
      name: '',
      messages: [],
      createdAt: 0,
      updatedAt: 0,
    }),
    chatRecordsOf: () => ({
      patchChat: async () => undefined,
      touchChatRecency: async () => undefined,
      consumeChatStartupRequest: async () => undefined,
      commitCancelledDraftRestore: async () => undefined,
    }),
    client: {
      readFile: missing,
      readdir: async () => [],
      exists: async () => false,
      writeFile: async () => undefined,
      rmdir: async () => undefined,
      unlink: async () => undefined,
    },
  });
  return store;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ChatSessionStore approval cycles through the displayed fold (T3)', () => {
  it('should surface every approval card while the agent host reconnects as a request arrives', async () => {
    const diagnostic = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const host = createHost();
    const store = createStore();
    host.rows.push(
      {
        ...lifecycleRow(0, 'admitted'),
        admission: { kind: 'tau', turnId: 'u', message: { id: 'u', role: 'user', content: 'Write the files' } },
      },
      lifecycleRow(1, 'running'),
    );
    const session = store.acquire(testChatId('chat'), project);
    const unobserve = store.observe(testChatId('chat'), project);
    const unpublish = store.publishProjectHostConnector(project, host.connect);
    const cardIds = (): string[] =>
      pendingApprovals(session.messages, Projection.selectOpenApprovals(store.getProjection(testChatId('chat'))!)).map(
        (approval) => approval.interruptId,
      );
    try {
      await vi.waitFor(() => {
        expect(session.messages[0]?.id).toBe('u');
        expect(['submitted', 'streaming']).toContain(store.getChatStatus(testChatId('chat')));
      });
      const cycles = 8;
      /* One request, its pause, its answer and the resumed attempt's tool result. */
      const approvalCycle = async (cycle: number): Promise<void> => {
        host.append(
          logRow(host.rows.length, {
            type: 'message.appended',
            message: { id: `say-${cycle}`, role: 'assistant', content: [{ type: 'text', text: `Step ${cycle}` }] },
          }),
          logRow(host.rows.length + 1, {
            type: 'message.appended',
            message: {
              id: `input-${cycle}`,
              role: 'tool-input',
              toolCallId: `call-${cycle}`,
              toolName: 'Write',
              content: { file: `file-${cycle}.txt` },
            },
          }),
        );
        await vi.waitFor(() => {
          expect(session.messages.at(-1)?.parts).toContainEqual(
            expect.objectContaining({ type: 'text', text: `Step ${cycle}` }),
          );
        });
        const interruptId = exampleId(interruptIdSchema, `interrupt-${cycle}`);
        const request = [
          logRow(host.rows.length, {
            type: 'interrupt.recorded',
            interruptId,
            phase: 'requested',
            reason: 'approval',
            payload: {
              kind: 'approval',
              prompt: `Write file-${cycle}.txt?`,
              agentId: 'claude',
              context: {
                toolCall: { toolCallId: `toolu_${cycle}`, title: `Write file-${cycle}.txt` },
                options: claudeOptions,
              },
            },
          }),
          lifecycleRow(host.rows.length + 1, 'paused'),
        ];
        if (cycle === 7) {
          /* The seventh request lands while the concern reconnects: the attachment redials, and the transcript is a
           * fold of what it reads, so nothing about the dropped connection reaches it (T3). */
          host.drop();
          host.append(...request);
        } else {
          host.append(...request);
        }
        await vi.waitFor(() => {
          expect(store.getProjection(testChatId('chat'))?.ledger.runs[runId]?.lifecycle).toBe('paused');
          // The card the banner draws, and the transcript the person reads, both name the open request.
          expect(cardIds()).toEqual([interruptId]);
          expect(pendingAgentHostApprovals(session.messages).map((approval) => approval.interruptId)).toEqual([
            interruptId,
          ]);
        }, retryWindow);
        expect(store.get(testChatId('chat'))?.messages.length).toBeGreaterThan(0);
        expect(
          await store.respondToProjectedApproval(testChatId('chat'), interruptId, {
            approved: true,
            optionId: 'allow',
          }),
        ).toBe(true);
        // Not latched: every resume, the seventh's too, streams again.
        await vi.waitFor(() => {
          expect(store.getProjection(testChatId('chat'))?.ledger.runs[runId]?.lifecycle).toBe('running');
          expect(['submitted', 'streaming']).toContain(store.getChatStatus(testChatId('chat')));
        });
        host.append(
          logRow(host.rows.length, {
            type: 'message.appended',
            message: {
              id: `output-${cycle}`,
              role: 'tool-output',
              toolCallId: `call-${cycle}`,
              toolName: 'Write',
              content: 'written',
              isError: false,
            },
          }),
        );
      };
      // Each cycle answers the request the one before it left the run paused on, so they run in order.
      const cyclesFrom = async (cycle: number): Promise<void> => {
        await approvalCycle(cycle);
        if (cycle < cycles) {
          await cyclesFrom(cycle + 1);
        }
      };
      await cyclesFrom(1);
      host.append(lifecycleRow(host.rows.length, 'completed'));
      await vi.waitFor(() => {
        expect(store.getChatStatus(testChatId('chat'))).toBe('ready');
        expect(store.getProjection(testChatId('chat'))?.ledger.runs[runId]?.lifecycle).toBe('completed');
      });
      expect(cardIds()).toEqual([]);
      const resolutions = host.hostCommand.mock.calls.filter(([command]) => command.type === 'resolve-interrupt');
      expect(resolutions).toHaveLength(cycles);
      // Every command dialled a connection of its own, beside the attachment's first one and its one redial.
      expect(host.connects()).toBeGreaterThanOrEqual(2 + host.hostCommand.mock.calls.length);
      expect(
        diagnostic.mock.calls.filter(([label]) => typeof label === 'string' && label.includes('could not be')),
      ).toEqual([]);
    } finally {
      unpublish();
      unobserve();
      store.release(testChatId('chat'));
    }
  });

  it('should stop a run paused on an approval, offering Stop until the host settles it as cancelled', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const host = createHost();
    const store = createStore();
    host.rows.push(
      {
        ...lifecycleRow(0, 'admitted'),
        admission: { kind: 'tau', turnId: 'u', message: { id: 'u', role: 'user', content: 'Write the file' } },
      },
      lifecycleRow(1, 'running'),
    );
    const session = store.acquire(testChatId('chat'), project);
    const unobserve = store.observe(testChatId('chat'), project);
    const unpublish = store.publishProjectHostConnector(project, host.connect);
    /* What the composer offers Stop on (`useChatTextareaLogic`'s `canStop`) beside a streaming status. The open
     * approvals are the log's: the machine keeps no copy of them since turn reduction W6b. */
    const stopOffered = (): boolean => {
      const projection = store.getProjection(testChatId('chat'));
      return (
        (projection !== undefined && Object.keys(Projection.selectOpenInterrupts(projection)).length > 0) ||
        store.isStopping(testChatId('chat'))
      );
    };
    try {
      await vi.waitFor(() => {
        expect(['submitted', 'streaming']).toContain(store.getChatStatus(testChatId('chat')));
      });
      host.append(
        logRow(host.rows.length, {
          type: 'message.appended',
          message: { id: 'input-1', role: 'tool-input', toolCallId: 'call-1', toolName: 'Write', content: {} },
        }),
        logRow(host.rows.length + 1, {
          type: 'interrupt.recorded',
          interruptId: 'interrupt-1',
          phase: 'requested',
          reason: 'approval',
          payload: {
            kind: 'approval',
            prompt: 'Write main.geospec.ts?',
            agentId: 'claude',
            context: { toolCall: { toolCallId: 'toolu_1', title: 'Write main.geospec.ts' }, options: claudeOptions },
          },
        }),
        lifecycleRow(host.rows.length + 2, 'paused'),
      );
      await vi.waitFor(() => {
        expect(store.getProjection(testChatId('chat'))?.ledger.runs[runId]?.lifecycle).toBe('paused');
        // A paused run is not streaming: the status alone would offer Send.
        expect(store.getChatStatus(testChatId('chat'))).toBe('ready');
        expect(stopOffered()).toBe(true);
      });

      store.stopRun(testChatId('chat'), 'stop-button');
      expect(stopOffered()).toBe(true);
      await vi.waitFor(() => {
        expect(store.getProjection(testChatId('chat'))?.ledger.runs[runId]?.lifecycle).toBe('cancelled');
        expect(store.isStopping(testChatId('chat'))).toBe(false);
      });
      expect(stopOffered()).toBe(false);
      expect(Projection.selectOpenApprovals(store.getProjection(testChatId('chat'))!)).toEqual([]);
      expect(pendingAgentHostApprovals(session.messages)).toEqual([]);
      expect(store.getChatStatus(testChatId('chat'))).toBe('ready');
      const cancels = host.hostCommand.mock.calls.filter(([command]) => command.type === 'cancel');
      /* The person's own Stop asks to take the turn back; the host keeps a committed turn as USER_STOPPED either way. */
      expect(cancels.map(([command]) => command.payload)).toEqual([
        { chatId: testChatId('chat'), runId, withdraw: true },
      ]);
      // The cancel's facts are logged as JSON text, which the desktop log keeps whole.
      const logged = info.mock.calls.find(([label]) => label === '[ChatSessionStore] host cancel');
      expect(typeof logged?.[1]).toBe('string');
      expect(JSON.parse(logged![1] as string)).toEqual({
        chatId: testChatId('chat'),
        runId,
        withdraw: true,
        commandId: cancels[0]![0].commandId,
        origin: 'stop-button',
      });
    } finally {
      unpublish();
      unobserve();
      store.release(testChatId('chat'));
    }
  });
});
