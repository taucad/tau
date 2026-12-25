import { describe, expect, it, vi } from 'vitest';
import type { ReadAnswer } from '@taucad/agent-host/wire';
import { ChatSessionStore } from '#services/chat-session-store.js';
import { selectRatableRun } from '#services/chat-rating.js';
import { lifecycleRow, logRow, writerOwnedCatchUp } from '#machines/chat-projection.fixture.js';
import type { AgentHostClient } from '#services/agent-host-client.js';
import { testChatId } from '#services/agent-ids.fixture.js';
import { turnIdSchema } from '@taucad/project-core/chat-history-id';
import { exampleId } from '@taucad/ids/testing';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const project1 = routeKeyFixture('project_1');
const turn1 = exampleId(turnIdSchema, 'turn-1');

const unusedHostCommand = async (): Promise<never> => {
  throw new Error('Unexpected host command.');
};

/** A run that answered the turn `turn-1` from `sequence`, open or ended. */
const rows = (ended: boolean, runId = 'run_1', sequence = 0): Array<Record<string, unknown>> => [
  lifecycleRow(sequence, 'admitted', runId),
  logRow(sequence + 1, {
    runId,
    type: 'turn.history-projection-committed',
    retainedMessageIds: [],
    message: { id: 'turn-1', role: 'user', content: 'hello' },
    context: { version: 1, systemPrompt: '', initialMessages: [], postCompactionMessages: [] },
  }),
  lifecycleRow(sequence + 2, 'running', runId),
  ...(ended ? [lifecycleRow(sequence + 3, 'completed', runId)] : []),
];

const observed = async (events: ReadonlyArray<Record<string, unknown>>) => {
  const store = new ChatSessionStore();
  const release = store.observe(testChatId('chat_rated'), project1);
  const batch: ReadAnswer = {
    status: 'batch',
    sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
    chatId: testChatId('chat_rated'),
    cursor: 0,
    nextCursor: events.length,
    endCursor: events.length,
    events: events as Extract<ReadAnswer, { status: 'batch' }>['events'],
  };
  const unpublish = store.publishProjectHostConnector(project1, async () => ({
    catchUp: writerOwnedCatchUp,
    read: async (): Promise<ReadAnswer> => batch,
    subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
      queueMicrotask(() => {
        parameters[3]?.(batch);
      });
      return () => undefined;
    },
    hostCommand: unusedHostCommand,
    close: async () => undefined,
  }));
  await vi.waitFor(() => {
    expect(store.getProjection(testChatId('chat_rated'))?.ledger.position.cursor).toBe(events.length);
  });
  return {
    store,
    close: () => {
      unpublish();
      release();
    },
  };
};

describe('ChatSessionStore ratings', () => {
  it('offers the ended run that answered a turn, and no run for another turn', async () => {
    const { store, close } = await observed(rows(true));
    try {
      expect(selectRatableRun(store.getProjection(testChatId('chat_rated')), turn1)).toBe('run_1');
      expect(
        selectRatableRun(store.getProjection(testChatId('chat_rated')), exampleId(turnIdSchema, 'turn-other')),
      ).toBeUndefined();
    } finally {
      close();
    }
  });

  it('offers no rating for a run that is still open', async () => {
    const { store, close } = await observed(rows(false));
    try {
      expect(selectRatableRun(store.getProjection(testChatId('chat_rated')), turn1)).toBeUndefined();
    } finally {
      close();
    }
  });

  it('offers no rating for a paused run, whose attempt ended but whose reply resumes', async () => {
    const paused = await observed([...rows(false), lifecycleRow(3, 'paused')]);
    try {
      expect(paused.store.getProjection(testChatId('chat_rated'))?.ledger.runs['run_1']?.appendState).toBe('terminal');
      expect(selectRatableRun(paused.store.getProjection(testChatId('chat_rated')), turn1)).toBeUndefined();
    } finally {
      paused.close();
    }
  });

  it('offers the newest run of a regenerated turn, never the ended run it replaced', async () => {
    const open = await observed([...rows(true), ...rows(false, 'run_2', 4)]);
    try {
      expect(selectRatableRun(open.store.getProjection(testChatId('chat_rated')), turn1)).toBeUndefined();
    } finally {
      open.close();
    }
    const ended = await observed([...rows(true), ...rows(true, 'run_2', 4)]);
    try {
      expect(selectRatableRun(ended.store.getProjection(testChatId('chat_rated')), turn1)).toBe('run_2');
    } finally {
      ended.close();
    }
  });
});
