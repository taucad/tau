// @vitest-environment jsdom
/**
 * `turn.conflicted` and `turn.failed` reach a person (W5 review R5, A4).
 *
 * Both are published by every host in the same schema as `turn.finalized`, and
 * before this they were read by nothing: a turn that recorded no revision was
 * silent on browser and desktop alike. The pin is the notice.
 */

import { testChatId } from '#services/agent-ids.fixture.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import { revisionStatusHarness } from '#hooks/use-revision-status.test-harness.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import {
  clearTurnOutcome,
  isOrdinaryRelease,
  RevisionOutcomes,
  useTurnOutcomes,
} from '#routes/w.$workspace.$project/revision-outcomes.js';
import { revisionFailureCopy } from '@taucad/ui-core/lib/revision-failure-copy';
import type { WorkerRevisionEvent } from '@taucad/revisions-ui/types/revision-worker-protocol';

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

/* The route this page is mounted on; a minted copy's test points it at a `wc_` key. */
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
  const outcome = useTurnOutcomes('p').at(-1);
  return <span data-testid='latest'>{outcome === undefined ? 'none' : `${outcome.kind}:${outcome.turnId}`}</span>;
}

let projectedChats: ReadonlyArray<Readonly<{ id: string; name: string }>> = [];

/** Reads the same cached project inventory the sidebar reads. */
function CachedChatInventory(): React.JSX.Element {
  const { data = [] } = useQuery({
    queryKey: ['chats', 'p', { includeDeleted: false }],
    queryFn: async () => projectedChats,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return <span data-testid='chats'>{data.map((chat) => chat.name).join(',') || 'none'}</span>;
}

const renderTurnOutcomes = (): ReturnType<typeof render> =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RevisionOutcomes />
      <Latest />
    </QueryClientProvider>,
  );

beforeEach(() => {
  route.key = 'p';
  sessionsStore = undefined;
  chatLog.runs = {};
  chatLog.listeners.clear();
  revisionStatusHarness.reset();
  errors.length = 0;
  projectedChats = [];
  clearTurnOutcome('p');
});

afterEach(() => {
  listeners.clear();
});

describe('RevisionOutcomes', () => {
  it('says so when a turn ends without recording anything', () => {
    const { getByTestId } = renderTurnOutcomes();

    publish({
      type: 'turn.failed',
      turnId: 'turn-1',
      runId: 'run-1',
      chatId: 'chat-1',
      checkoutId: 'live',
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
        turnId: 'turn-stopped',
        runId: 'run-stopped',
        chatId: 'chat-1',
        checkoutId: 'live',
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
      expect(asked).toEqual(code === 'TURN_RELEASED' ? ['chat-1:run-stopped'] : []);
    },
  );

  it('still says a release this page cannot place, with no chat log to read', () => {
    const { getByTestId } = renderTurnOutcomes();

    publish({
      type: 'turn.failed',
      turnId: 'turn-stopped',
      runId: 'run-stopped',
      chatId: 'chat-1',
      checkoutId: 'live',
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
      turnId: 'turn-stopped',
      runId: 'run-stopped',
      chatId: 'chat-1',
      checkoutId: 'live',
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
      turnId: 'turn-4',
      runId: 'run-4',
      chatId: 'chat-1',
      checkoutId: 'live',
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

    publish({ type: 'turn.conflicted', turnId: 'turn-2', runId: 'run-2', chatId: 'chat-1', checkoutId: 'live' });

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
      turnId: 'turn-3',
      runId: 'run-3',
      chatId: 'chat-1',
      projectId: 'p',
      checkoutId: 'live',
      revisionId: 'rev-1',
      changedPaths: [],
      trigger: 'turn',
      runIds: ['run-3'],
    });

    expect(errors).toEqual([]);
    expect(getByTestId('latest')).toHaveTextContent('none');
  });

  it('should refresh a cached empty chat inventory after remote chats are projected', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await queryClient
      .query({
        queryKey: ['chats', 'p', { includeDeleted: false }],
        queryFn: async () => projectedChats,
        staleTime: Number.POSITIVE_INFINITY,
      })
      .catch(() => undefined);
    queryClient.setQueryData(['all-chats'], []);
    queryClient.setQueryData(['chat', 'remote-chat'], { id: 'remote-chat', name: 'Stale name' });
    queryClient.setQueryData(['chat', 'unrelated-chat'], { id: 'unrelated-chat' });
    queryClient.setQueryData(['chats', 'other-project', { includeDeleted: false }], []);
    const { getByTestId } = render(
      <QueryClientProvider client={queryClient}>
        <RevisionOutcomes />
        <CachedChatInventory />
      </QueryClientProvider>,
    );
    expect(getByTestId('chats')).toHaveTextContent('none');

    projectedChats = [{ id: 'remote-chat', name: 'Remote design' }];
    publish({ type: 'chats.projected', projectId: 'p', chatIds: [testChatId('remote-chat')] });

    await waitFor(() => {
      expect(getByTestId('chats')).toHaveTextContent('Remote design');
    });
    expect(queryClient.getQueryState(['all-chats'])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['chat', 'remote-chat'])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['chat', 'unrelated-chat'])?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(['chats', 'other-project', { includeDeleted: false }])?.isInvalidated).toBe(false);
  });

  it('should refresh a minted copy’s chats when the live projection names the copy’s project id, not its route key', () => {
    /* A minted copy's route key is not its project id: the worker's live event names the project, and the client
     * that delivers it is this route's own, so the page keys its refresh by its route. */
    const mintedRoute = routeKeyFixture('minted');
    route.key = mintedRoute;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['chats', mintedRoute, { includeDeleted: false }], []);
    queryClient.setQueryData(['all-chats'], []);
    queryClient.setQueryData(['chat', 'remote-chat'], { id: 'remote-chat' });
    render(
      <QueryClientProvider client={queryClient}>
        <RevisionOutcomes />
      </QueryClientProvider>,
    );

    publish({ type: 'chats.projected', projectId: 'proj_minted000000000000000', chatIds: [testChatId('remote-chat')] });

    expect(queryClient.getQueryState(['chats', mintedRoute, { includeDeleted: false }])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['all-chats'])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['chat', 'remote-chat'])?.isInvalidated).toBe(true);
  });
});
