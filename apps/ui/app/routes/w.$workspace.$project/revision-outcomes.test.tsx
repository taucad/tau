// @vitest-environment jsdom
/**
 * `turn.conflicted` and `turn.failed` reach a person (W5 review R5, A4).
 *
 * Both are published by every host in the same schema as `turn.finalized`, and
 * before this they were read by nothing: a turn that recorded no revision was
 * silent on browser and desktop alike. The pin is the notice.
 */

import { testChatId, testRunId, testTurnId } from '#services/agent-ids.fixture.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { revisionStatusHarness } from '#hooks/use-revision-status.test-harness.js';
import {
  clearTurnOutcome,
  isOrdinaryRelease,
  RevisionOutcomes,
  useTurnOutcomes,
} from '#routes/w.$workspace.$project/revision-outcomes.js';
import { revisionFailureCopy } from '@taucad/ui-core/lib/revision-failure-copy';
import type { WorkerRevisionEvent } from '@taucad/revisions-ui/types/revision-worker-protocol';
import { revisionId } from '@taucad/revisions/algorithms';
import { testCheckoutId, testProjectId } from '#services/revision-ids.fixture.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const copyP = routeKeyFixture('p');

const listeners = new Set<(event: WorkerRevisionEvent) => void>();
const publish = (event: WorkerRevisionEvent): void => {
  /* The port delivers outside React's own work loop, which is exactly how it
   * arrives in the product. */
  act(() => {
    for (const listener of listeners) {
      listener(event);
    }
  });
};

/* The route this page is mounted on. */
const route = vi.hoisted(() => ({ key: 'p' }));
vi.mock('#hooks/use-project.js', () => ({ useProject: () => ({ routeKey: route.key }) }));

type RunEntry = { lifecycle: string; failure?: { code: string }; changes?: Record<string, unknown> };
/** The chat logs this page folds, when a test gives it some. */
const chatLog: {
  runs: Record<string, RunEntry>;
  listeners: Set<() => void>;
  set: (runId: string, entry: RunEntry) => void;
} = {
  runs: {},
  listeners: new Set(),
  set(runId, entry) {
    chatLog.runs[runId] = entry;
    for (const listener of chatLog.listeners) {
      listener();
    }
  },
};
let sessionsStore: unknown;
vi.mock('#hooks/chat-session-store-provider.js', () => ({
  useOptionalChatSessionStore: () => sessionsStore,
}));
const withChatLog = (): void => {
  sessionsStore = {
    getProjection: () => ({ ledger: { runs: chatLog.runs } }),
    subscribeProjection: (_chatId: string, listener: () => void) => {
      chatLog.listeners.add(listener);
      return () => chatLog.listeners.delete(listener);
    },
  };
};

vi.mock('#hooks/use-revision-status.js', async () => {
  const harness = await import('#hooks/use-revision-status.test-harness.js');
  const base = harness.revisionStatusMock();
  return {
    ...base,
    useRevisionClient: () => ({
      ...(base['useRevisionClient'] as () => Record<string, unknown>)(),
      subscribeEvents: (listener: (event: WorkerRevisionEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
  };
});

const errors: Array<{ title: string; description?: string }> = [];
vi.mock('@taucad/ui/components/sonner', () => ({
  toast: {
    error: (title: string, options?: { description?: string }) => {
      errors.push({ title, ...(options?.description === undefined ? {} : { description: options.description }) });
    },
  },
}));

/** Reads the same store the pane's attention line reads. */
function Latest(): React.JSX.Element {
  const outcome = useTurnOutcomes(copyP).at(-1);
  return <span data-testid='latest'>{outcome === undefined ? 'none' : `${outcome.kind}:${outcome.turnId}`}</span>;
}

const renderTurnOutcomes = (): ReturnType<typeof render> =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RevisionOutcomes />
      <Latest />
    </QueryClientProvider>,
  );

beforeEach(() => {
  route.key = copyP;
  sessionsStore = undefined;
  chatLog.runs = {};
  chatLog.listeners.clear();
  revisionStatusHarness.reset();
  errors.length = 0;
  clearTurnOutcome(copyP);
});

afterEach(() => {
  listeners.clear();
});

describe('RevisionOutcomes', () => {
  it('says so when a turn ends without recording anything', () => {
    const { getByTestId } = renderTurnOutcomes();

    publish({
      type: 'turn.failed',
      turnId: testTurnId('turn-1'),
      runId: testRunId('run-1'),
      chatId: testChatId('chat-1'),
      checkoutId: testCheckoutId('live'),
      reason: 'The turn ended before it recorded anything.',
    });

    /* E5: nothing classified this one, so a person is told the one thing they
     * can do rather than a sentence a machine wrote for a log. */
    expect(errors).toEqual([
      {
        title: 'Nothing was saved for that request',
        description: revisionFailureCopy.turn.fallback,
      },
    ]);
    expect(getByTestId('latest')).toHaveTextContent('failed:turn-1');
  });

  /* Chat UX F2: the person's own Stop is an ordinary end, silent when the log shows it; anything else is said. */
  it.each([
    { code: 'TURN_RELEASED', stoppedByPerson: true, silent: true },
    { code: 'TURN_RELEASED', stoppedByPerson: false, silent: false },
    { code: 'BASE_CUT_FAILED', stoppedByPerson: true, silent: false },
  ])(
    'should treat $code as silent: $silent when the person stopped it: $stoppedByPerson',
    ({ code, stoppedByPerson, silent }) => {
      const event: WorkerRevisionEvent = {
        type: 'turn.failed',
        turnId: testTurnId('turn-stopped'),
        runId: testRunId('run-stopped'),
        chatId: testChatId('chat-1'),
        checkoutId: testCheckoutId('live'),
        reason: 'The turn ended before it recorded a revision.',
        code,
      };
      const asked: string[] = [];
      expect(
        isOrdinaryRelease(event, (chatId, runId) => {
          asked.push(`${chatId}:${runId}`);
          return stoppedByPerson;
        }),
      ).toBe(silent);
      expect(asked).toEqual(code === 'TURN_RELEASED' ? [`chat-1:${testRunId('run-stopped')}`] : []);
    },
  );

  it('still says a release this page cannot place, with no chat log to read', () => {
    const { getByTestId } = renderTurnOutcomes();

    publish({
      type: 'turn.failed',
      turnId: testTurnId('turn-stopped'),
      runId: testRunId('run-stopped'),
      chatId: testChatId('chat-1'),
      checkoutId: testCheckoutId('live'),
      reason: 'The turn ended before it recorded a revision.',
      code: 'TURN_RELEASED',
    });

    expect(errors).toHaveLength(1);
    expect(getByTestId('latest')).toHaveTextContent('failed:turn-stopped');
  });

  /* Round 3: a turn let go at the stop bound is released before its run's ending row reaches this page's log. */
  describe('a release that arrives before its run has ended here', () => {
    const released: WorkerRevisionEvent = {
      type: 'turn.failed',
      turnId: testTurnId('turn-stopped'),
      runId: testRunId('run-stopped'),
      chatId: testChatId('chat-1'),
      checkoutId: testCheckoutId('live'),
      reason: 'The turn ended before it recorded a revision.',
      code: 'TURN_RELEASED',
    };

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should stay silent once the log shows the person stopped it', async () => {
      withChatLog();
      chatLog.set('run-stopped', { lifecycle: 'running' });
      const { getByTestId } = renderTurnOutcomes();

      publish(released);
      expect(errors).toHaveLength(0);
      act(() => {
        chatLog.set('run-stopped', { lifecycle: 'cancelled', failure: { code: 'USER_STOPPED' } });
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(errors).toHaveLength(0);
      expect(getByTestId('latest')).toHaveTextContent('none');
    });

    it('should stay silent once the log shows Send now handed the turn over', async () => {
      withChatLog();
      chatLog.set('run-stopped', { lifecycle: 'running' });
      renderTurnOutcomes();

      publish(released);
      act(() => {
        chatLog.set('run-stopped', { lifecycle: 'cancelled', failure: { code: 'TURN_SUPERSEDED' } });
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(errors).toHaveLength(0);
    });

    it('should say so once the bound passes with no end in the log', async () => {
      vi.useFakeTimers();
      withChatLog();
      chatLog.set('run-stopped', { lifecycle: 'running' });
      renderTurnOutcomes();

      publish(released);
      expect(errors).toHaveLength(0);
      await act(async () => vi.advanceTimersByTimeAsync(5000));

      expect(errors).toHaveLength(1);
    });
  });

  /* P4, W4 §D: `turn.machine` authors `reason`, and two of its sentences name
   * a checkout — Rule 1's first banned word. The code is what crosses; the
   * table is what a person reads; the diagnostic goes to the console. */
  it('phrases the failure from its code and never prints the machine’s sentence', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderTurnOutcomes();

    publish({
      type: 'turn.failed',
      turnId: testTurnId('turn-4'),
      runId: testRunId('run-4'),
      chatId: testChatId('chat-1'),
      checkoutId: testCheckoutId('live'),
      reason: 'The checkout could not record its earlier edits before the turn.',
      code: 'BASE_CUT_FAILED',
    });

    expect(errors).toEqual([
      {
        title: 'Nothing was saved for that request',
        description: 'Couldn’t save this project’s earlier edits first. Send that again.',
      },
    ]);
    expect(`${errors[0]?.title ?? ''} ${errors[0]?.description ?? ''}`).not.toMatch(/checkout/iu);
    expect(logged).toHaveBeenCalledWith(
      '[revisions]',
      'turn',
      'BASE_CUT_FAILED',
      'The checkout could not record its earlier edits before the turn.',
    );
    logged.mockRestore();
  });

  it('says so when a turn conflicts, in document words', () => {
    const { getByTestId } = renderTurnOutcomes();

    publish({
      type: 'turn.conflicted',
      turnId: testTurnId('turn-2'),
      runId: testRunId('run-2'),
      chatId: testChatId('chat-1'),
      checkoutId: testCheckoutId('live'),
    });

    expect(errors).toHaveLength(1);
    expect(errors[0]?.title).toBe('Needs your decision');
    /* The copy table's words (M11, M4): the person's own branches, never Git's terms. */
    expect(errors[0]?.description).toBe('Both branches changed the same files.');
    expect(`${errors[0]?.title ?? ''} ${errors[0]?.description ?? ''}`).not.toMatch(/merge conflict|checkout|HEAD/iu);
    expect(getByTestId('latest')).toHaveTextContent('conflicted:turn-2');
  });

  it('stays quiet for the outcome that did record a revision', () => {
    const { getByTestId } = renderTurnOutcomes();

    publish({
      type: 'turn.finalized',
      turnId: testTurnId('turn-3'),
      runId: testRunId('run-3'),
      chatId: testChatId('chat-1'),
      projectId: testProjectId(copyP),
      checkoutId: testCheckoutId('live'),
      revisionId: revisionId('rev-1'),
      changedPaths: [],
      trigger: 'turn',
      runIds: [testRunId('run-3')],
    });

    expect(errors).toEqual([]);
    expect(getByTestId('latest')).toHaveTextContent('none');
  });

  /* The chat workspace authority provider rereads projected chats once per event (`invalidateProjectedChats`, proved in
   * `app/providers/chat-workspace-authority-provider.test.ts` and project-library's `project-library.test.ts`); a second
   * reader here would reread the listing twice. */
  it('should leave a chat projection to the chat workspace authority, invalidating nothing and noticing nothing', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['chats', copyP, { includeDeleted: false }], []);
    queryClient.setQueryData(['all-chats'], []);
    queryClient.setQueryData(['chat', 'remote-chat'], { id: 'remote-chat' });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const { getByTestId } = render(
      <QueryClientProvider client={queryClient}>
        <RevisionOutcomes />
        <Latest />
      </QueryClientProvider>,
    );

    publish({ type: 'chats.projected', projectId: testProjectId(copyP), chatIds: [testChatId('remote-chat')] });

    expect(invalidate).not.toHaveBeenCalled();
    expect(queryClient.getQueryState(['chats', copyP, { includeDeleted: false }])?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(['all-chats'])?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(['chat', 'remote-chat'])?.isInvalidated).toBe(false);
    expect(getByTestId('latest')).toHaveTextContent('none');
  });
});
