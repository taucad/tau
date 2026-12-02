import { describe, expect, it } from 'vitest';
import { lifecycleRow, logRow, publishLogPage, publishLogRows } from '#machines/chat-projection.fixture.js';
import { selectRatableRun } from '#services/chat-rating.js';
import { ChatSessionStore } from '#services/chat-session-store.js';

const chatId = 'chat_rated';

/** A run that answered the turn `turn-1` from `sequence`, open or ended (the traces of `chat-session-rating.test.ts`). */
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

/** A store that has read `events` to the log's end, in one answer. */
const readStore = (events: ReadonlyArray<Record<string, unknown>>): ChatSessionStore => {
  const store = new ChatSessionStore();
  publishLogRows(store, chatId, events);
  expect(store.getProjection(chatId)?.ledger.position.cursor).toBe(events.length);
  return store;
};

describe('selectRatableRun', () => {
  it('should select the ended run that answered a turn, and no run for another turn', () => {
    const projection = readStore(rows(true)).getProjection(chatId);

    expect(selectRatableRun(projection, 'turn-1')).toBe('run_1');
    expect(selectRatableRun(projection, 'turn-other')).toBeUndefined();
  });

  it('should select nothing before the chat has a projection', () => {
    expect(selectRatableRun(undefined, 'turn-1')).toBeUndefined();
  });

  it('should select nothing for a run that is still open', () => {
    expect(selectRatableRun(readStore(rows(false)).getProjection(chatId), 'turn-1')).toBeUndefined();
  });

  it('should select nothing for a paused run, whose attempt ended but whose reply resumes', () => {
    const projection = readStore([...rows(false), lifecycleRow(3, 'paused')]).getProjection(chatId);

    expect(projection?.ledger.runs['run_1']?.appendState).toBe('terminal');
    expect(selectRatableRun(projection, 'turn-1')).toBeUndefined();
  });

  it('should select the newest run of a regenerated turn, never the ended run it replaced', () => {
    const open = readStore([...rows(true), ...rows(false, 'run_2', 4)]).getProjection(chatId);
    const ended = readStore([...rows(true), ...rows(true, 'run_2', 4)]).getProjection(chatId);

    expect(selectRatableRun(open, 'turn-1')).toBeUndefined();
    expect(selectRatableRun(ended, 'turn-1')).toBe('run_2');
  });

  it('should select the run only once the log is read past the page that folded its end (probe F5)', () => {
    const store = new ChatSessionStore();
    const log = [...rows(true), logRow(4, { type: 'turn.finalized', turnId: 'turn-1' })];

    publishLogPage(store, chatId, log.slice(0, 3), { cursor: 0, endCursor: 3 });
    expect(selectRatableRun(store.getProjection(chatId), 'turn-1')).toBeUndefined();

    publishLogPage(store, chatId, log.slice(3, 4), { cursor: 3, endCursor: log.length });
    expect(store.getProjection(chatId)?.ledger.runs['run_1']?.lifecycle).toBe('completed');
    expect(selectRatableRun(store.getProjection(chatId), 'turn-1')).toBeUndefined();

    publishLogPage(store, chatId, log.slice(4), { cursor: 4, endCursor: log.length });
    expect(selectRatableRun(store.getProjection(chatId), 'turn-1')).toBe('run_1');
  });
});
