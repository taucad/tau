// @vitest-environment jsdom
/**
 * `useRevisions` reads the host-attested graph and nothing else (S10, I3).
 *
 * The number, "Current", dirty and the line are all answers the
 * revision root already gave — the first-parent ordinal on the selected branch,
 * the checkout's head, the checkout machine's own state — so this suite scripts
 * that root and asserts what the hook makes of its answers.
 */

import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { RevisionGraphRow, RevisionLogRequest, RevisionRow } from '@taucad/revisions';
import type { TurnFinalizedEvent } from '@taucad/revisions/revision-effects';
import {
  useRevisionCards,
  useRevisionChanges,
  useRevisionChangesSince,
  useRevisionFileComparison,
  useRevisionGraph,
  useRevisions,
  useTurnRevision,
} from '#hooks/use-revisions.js';
import { revisionPageSize } from '@taucad/revisions-ui/hooks/use-revisions';
import type { RevisionCard } from '@taucad/revisions-ui/hooks/use-revisions';
import { revisionStatusHarness } from '#hooks/use-revision-status.test-harness.js';
import { setRevisionSessionUser } from '@taucad/revisions-ui/lib/revision-actor';
import { resetPushRecords } from '#lib/revision-pushes.js';
import { revisionId } from '@taucad/revisions/algorithms';
import { testCheckoutId, testProjectId } from '#services/revision-ids.fixture.js';
import { testChatId, testRunId, testTurnId } from '#services/agent-ids.fixture.js';
import { revisionBranchName } from '@taucad/revisions';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

/* The route key 'p', and the cloud project its copy holds: push records are read by the latter. */
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ routeKey: 'p', cloudProjectId: 'proj_PushRecordsProject000' }),
}));
vi.mock('#hooks/use-revision-status.js', async () => {
  const harness = await import('#hooks/use-revision-status.test-harness.js');
  return harness.revisionStatusMock();
});

let settlements: TurnFinalizedEvent[] = [];
vi.mock('#hooks/chat-session-store-provider.js', () => {
  const store = {
    observedChatIdsOf: () => (settlements.length === 0 ? [] : ['chat-1']),
    subscribeMembership: () => () => undefined,
    subscribeProjection: () => () => undefined,
    getProjection: () => ({
      ledger: {
        position: { cursor: settlements.length },
        runs: Object.fromEntries(
          settlements.map((event) => [
            event.runId,
            {
              settlements: [{ attempt: 1, row: { leaderEpoch: 'test', sequence: 1 }, event }],
            },
          ]),
        ),
      },
    }),
  };
  return { useChatSessionStore: () => store };
});

const row = (over: Partial<RevisionRow> & Pick<RevisionRow, 'revisionId'>): RevisionRow => ({
  revisionNumber: undefined,
  who: {
    kind: 'recorded',
    identity: { kind: 'agent', id: 'agent', runId: testRunId('run-1'), onBehalfOf: { kind: 'user', id: 'usr_other' } },
  },
  source: 'agent',
  createdAt: 1_788_220_800_000,
  summary: 'Agent change',
  conflicted: false,
  turnId: undefined,
  tags: [],
  ...over,
});

const wrapper = ({ children }: { readonly children: ReactNode }): React.JSX.Element => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

beforeEach(() => {
  revisionStatusHarness.reset();
  settlements = [];
  setRevisionSessionUser(undefined);
  resetPushRecords();
});

describe('useRevisions', () => {
  it('reads the branch, its history and the head the projection reports', async () => {
    revisionStatusHarness.rows = [
      row({ revisionId: revisionId('rev-2'), revisionNumber: 2, turnId: testTurnId('u2') }),
      row({ revisionId: revisionId('rev-1'), revisionNumber: 1, turnId: testTurnId('u1') }),
    ];
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-2'),
    };

    const { result } = renderHook(() => useRevisions(), { wrapper });

    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(2);
    });
    expect(result.current.line).toEqual({ kind: 'branch', name: 'main' });
    expect(result.current.headRevisionId).toBe('rev-2');
    expect(result.current.revisions.map((revision) => revision.n)).toEqual([2, 1]);
    expect(result.current.byTurnId.get('u1')?.revisionId).toBe('rev-1');
  });

  it('settles an empty branch instead of treating its disabled history query as loading', async () => {
    const { result } = renderHook(() => useRevisions(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.revisions).toEqual([]);
  });

  /*
   * T7: the transition the restore blackout lived in.
   *
   * A restore is a revision on the line (D1), so the head moves *forward* and
   * the history grows by one row. Every row stays on screen while the log is
   * re-read — no empty pane, no loading state, no remount — and the answer is
   * the log read at the new head, never one cached at an earlier head (D3).
   */
  it('keeps every row through a restore and adds the restore row, never serving a log read at an older head (T7)', async () => {
    const five = [5, 4, 3, 2, 1].map((n) =>
      row({ revisionId: revisionId(`rev-${n}`), revisionNumber: n, turnId: testTurnId(`u${n}`) }),
    );
    revisionStatusHarness.rows = five;
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-5'),
    };
    const { result, rerender } = renderHook(() => useRevisions(), { wrapper });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(5);
    });

    const restored = row({
      revisionId: revisionId('rev-6'),
      revisionNumber: 6,
      summary: 'Restored Rev 2',
      source: 'restore',
    });
    revisionStatusHarness.rows = [restored, ...five];
    revisionStatusHarness.status = { ...revisionStatusHarness.status, headRevisionId: revisionId('rev-6') };
    rerender();

    /* The same line, and the rows it had, on the very next render. */
    expect(result.current.line).toEqual({ kind: 'branch', name: 'main' });
    expect(result.current.revisions).toHaveLength(5);
    expect(result.current.isLoading).toBe(false);
    await waitFor(() => {
      expect(result.current.revisions.map((revision) => revision.n)).toEqual([6, 5, 4, 3, 2, 1]);
    });
    expect(result.current.revisions[0]?.summary).toBe('Restored Rev 2');
    expect(result.current.byTurnId.get('u2')?.revisionId).toBe('rev-2');
  });

  it('re-reads a log cached at another head instead of serving it (D3)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['revision-log', 'p', 'main'], {
      head: 'rev-1',
      rows: [row({ revisionId: revisionId('rev-1'), revisionNumber: 1 })],
    });
    revisionStatusHarness.rows = [
      row({ revisionId: revisionId('rev-2'), revisionNumber: 2 }),
      row({ revisionId: revisionId('rev-1'), revisionNumber: 1 }),
    ];
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-2'),
    };
    const cachedWrapper = ({ children }: { readonly children: ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useRevisions(), { wrapper: cachedWrapper });

    await waitFor(() => {
      expect(result.current.revisions.map((revision) => revision.revisionId)).toEqual(['rev-2', 'rev-1']);
    });
  });

  it('takes dirty from the checkout machine rather than recomputing it', async () => {
    revisionStatusHarness.rows = [row({ revisionId: revisionId('rev-1'), revisionNumber: 1 })];
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-1'),
      dirty: true,
    };

    const { result } = renderHook(() => useRevisions(), { wrapper });

    await waitFor(() => {
      expect(result.current.isDirty).toBe(true);
    });
  });

  it('derives each branch revision number and divergence from graph history', async () => {
    const base = row({ revisionId: revisionId('base'), revisionNumber: 1 });
    revisionStatusHarness.rows = [row({ revisionId: revisionId('main-2'), revisionNumber: 2 }), base];
    revisionStatusHarness.rowsByBranch.set('feature', [
      row({ revisionId: revisionId('feature-2'), revisionNumber: 2 }),
      base,
    ]);
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('main-2'),
      branches: [
        {
          name: revisionBranchName('main'),
          head: 'main-2',
          checkoutId: testCheckoutId('live'),
          checkoutRoot: '/projects/p',
          leaseChatIds: [],
        },
        {
          name: revisionBranchName('feature'),
          head: 'feature-2',
          checkoutId: testCheckoutId('co-2'),
          checkoutRoot: '/checkouts/co-2',
          leaseChatIds: [],
        },
      ],
    };

    const { result } = renderHook(() => useRevisions(), { wrapper });

    await waitFor(() => {
      expect(result.current.branchFacts?.get('feature')).toEqual({ revisionNumber: 2, ahead: 1, behind: 1 });
    });
    expect(result.current.branchFacts?.get('main')).toEqual({ revisionNumber: 2, ahead: 0, behind: 0 });
    /* B4: the other branch costs its head's row and one count, never a walk of its history. */
    expect(revisionStatusHarness.logRequests).toEqual(['main']);
    expect(revisionStatusHarness.rowRequests).toEqual(['feature-2']);
  });

  it('opens History on its page while another branch is still being counted (B4)', async () => {
    const base = row({ revisionId: revisionId('base'), revisionNumber: 1 });
    revisionStatusHarness.rows = [row({ revisionId: revisionId('main-2'), revisionNumber: 2 }), base];
    revisionStatusHarness.rowsByBranch.set('feature', [
      row({ revisionId: revisionId('feature-2'), revisionNumber: 2 }),
      base,
    ]);
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('main-2'),
      branches: [
        {
          name: revisionBranchName('main'),
          head: 'main-2',
          checkoutId: testCheckoutId('live'),
          checkoutRoot: '/projects/p',
          leaseChatIds: [],
        },
        {
          name: revisionBranchName('feature'),
          head: 'feature-2',
          checkoutId: testCheckoutId('co-2'),
          checkoutRoot: '/checkouts/co-2',
          leaseChatIds: [],
        },
      ],
    };
    const { useRevisionClient } = await import('#hooks/use-revision-status.js');
    const client = (useRevisionClient as () => { divergence: (head: string, base: string) => Promise<unknown> })();
    /* A count over a long line that has not answered yet. */
    const divergence = vi.spyOn(client, 'divergence').mockReturnValue(
      new Promise(() => {
        /* Never answers. */
      }),
    );
    onTestFinished(() => {
      divergence.mockRestore();
    });

    const { result } = renderHook(() => useRevisions(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.revisions.map((card) => card.revisionId)).toEqual(['main-2', 'base']);
    expect(divergence).toHaveBeenCalledWith('feature-2', 'main-2');
    /* No count shown rather than a wrong one. */
    expect(result.current.branchFacts?.get('feature')).toMatchObject({ ahead: 0, behind: 0 });
  });

  it('carries a card for a turn a remote host settled, which this graph does not hold', async () => {
    settlements.push({
      type: 'turn.finalized',
      turnId: testTurnId('u9'),
      runId: testRunId('run-9'),
      chatId: testChatId('chat-1'),
      projectId: testProjectId('p'),
      checkoutId: testCheckoutId('live'),
      revisionId: revisionId('rev-remote'),
      branch: 'main',
      changedPaths: ['main.scad'],
      trigger: 'turn',
      runIds: [testRunId('run-9')],
    });
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-remote'),
    };

    const { result } = renderHook(() => useRevisions(), { wrapper });

    await waitFor(() => {
      expect(result.current.byTurnId.get('u9')?.revisionId).toBe('rev-remote');
    });
    /* No row names it on this branch, so it carries no number rather than
     * inventing a position. */
    expect(result.current.byTurnId.get('u9')?.n).toBeUndefined();
  });

  it('prefers the graph row over a settlement for the same turn, because the row has its number', async () => {
    settlements.push({
      type: 'turn.finalized',
      turnId: testTurnId('u1'),
      runId: testRunId('run-1'),
      chatId: testChatId('chat-1'),
      projectId: testProjectId('p'),
      checkoutId: testCheckoutId('live'),
      revisionId: revisionId('rev-1'),
      changedPaths: ['main.scad'],
      trigger: 'turn',
      runIds: [testRunId('run-1')],
    });
    revisionStatusHarness.rows = [
      row({ revisionId: revisionId('rev-1'), revisionNumber: 1, turnId: testTurnId('u1') }),
    ];
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-1'),
    };

    const { result } = renderHook(() => useRevisions(), { wrapper });

    await waitFor(() => {
      expect(result.current.byTurnId.get('u1')?.n).toBe(1);
    });
  });

  it("attaches a turn's own save, not the base mint that opened it with the same turn id", async () => {
    /* `basing` mints the pre-turn tree under *this* turn's id (turn.machine
       D17), so a turn that started dirty holds two rows. The newer one is the
       turn's own save; the older one is only what the tree looked like before
       it ran — on a new project, the scaffold. */
    revisionStatusHarness.rows = [
      row({
        revisionId: revisionId('rev-2'),
        revisionNumber: 2,
        turnId: testTurnId('u1'),
        createdAt: 1_788_220_900_000,
      }),
      row({
        revisionId: revisionId('rev-1'),
        revisionNumber: 1,
        turnId: testTurnId('u1'),
        createdAt: 1_788_220_800_000,
      }),
    ];
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-2'),
    };

    const { result } = renderHook(() => useRevisions(), { wrapper });

    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(2);
    });
    expect(result.current.byTurnId.get('u1')?.revisionId).toBe('rev-2');
  });

  it('keeps the row the settlement names when the base mint shares its turn id', async () => {
    settlements.push({
      type: 'turn.finalized',
      turnId: testTurnId('u1'),
      runId: testRunId('run-1'),
      chatId: testChatId('chat-1'),
      projectId: testProjectId('p'),
      checkoutId: testCheckoutId('live'),
      revisionId: revisionId('rev-2'),
      changedPaths: ['main.scad'],
      trigger: 'turn',
      runIds: [testRunId('run-1')],
    });
    revisionStatusHarness.rows = [
      row({
        revisionId: revisionId('rev-2'),
        revisionNumber: 2,
        turnId: testTurnId('u1'),
        createdAt: 1_788_220_900_000,
      }),
      row({
        revisionId: revisionId('rev-1'),
        revisionNumber: 1,
        turnId: testTurnId('u1'),
        createdAt: 1_788_220_800_000,
      }),
    ];
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-2'),
    };

    const { result } = renderHook(() => useRevisions(), { wrapper });

    await waitFor(() => {
      expect(result.current.byTurnId.get('u1')?.n).toBe(2);
    });
    expect(result.current.byTurnId.get('u1')?.revisionId).toBe('rev-2');
  });

  it("keeps a settled turn's branch metadata when another branch is selected", async () => {
    settlements.push({
      type: 'turn.finalized',
      turnId: testTurnId('u3'),
      runId: testRunId('run-3'),
      chatId: testChatId('chat-1'),
      projectId: testProjectId('p'),
      checkoutId: testCheckoutId('candidate-1'),
      revisionId: revisionId('rev-3'),
      branch: 'isolated-run',
      changedPaths: ['main.scad'],
      trigger: 'turn',
      runIds: [testRunId('run-3')],
    });
    const candidate = row({
      revisionId: revisionId('rev-3'),
      revisionNumber: 3,
      turnId: testTurnId('u3'),
      createdAt: 1_788_307_200_000,
      summary: 'Make the lid walls 2.4 mm',
    });
    revisionStatusHarness.rowsByBranch.set('isolated-run', [candidate]);
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      branches: [
        {
          name: revisionBranchName('main'),
          head: 'rev-2',
          checkoutId: testCheckoutId('live'),
          checkoutRoot: '/projects/p',
          leaseChatIds: [],
        },
        {
          name: revisionBranchName('isolated-run'),
          head: 'rev-3',
          checkoutId: testCheckoutId('candidate-1'),
          checkoutRoot: '/checkouts/candidate-1',
          leaseChatIds: [testChatId('chat-1')],
        },
      ],
    };

    const { result } = renderHook(() => useTurnRevision(testTurnId('u3')), { wrapper });

    await waitFor(() => {
      expect(result.current).toMatchObject({
        revisionId: 'rev-3',
        n: 3,
        createdAt: 1_788_307_200_000,
        /* Q9: the entry is titled by the request the generator recorded. */
        summary: 'Make the lid walls 2.4 mm',
      });
    });
  });

  it('refreshes a settled branch whose cached facet head predates the settlement', async () => {
    settlements.push({
      type: 'turn.finalized',
      turnId: testTurnId('u3'),
      runId: testRunId('run-3'),
      chatId: testChatId('chat-1'),
      projectId: testProjectId('p'),
      checkoutId: testCheckoutId('candidate-1'),
      revisionId: revisionId('rev-3'),
      branch: 'isolated-run',
      changedPaths: ['main.scad'],
      trigger: 'turn',
      runIds: [testRunId('run-3')],
    });
    revisionStatusHarness.rowsByBranch.set('isolated-run', [
      row({ revisionId: revisionId('rev-3'), revisionNumber: 3, turnId: testTurnId('u3') }),
    ]);
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      branches: [
        {
          name: revisionBranchName('main'),
          head: 'rev-2',
          checkoutId: testCheckoutId('live'),
          checkoutRoot: '/projects/p',
          leaseChatIds: [],
        },
        {
          name: revisionBranchName('isolated-run'),
          head: 'rev-1',
          checkoutId: testCheckoutId('candidate-1'),
          checkoutRoot: '/checkouts/candidate-1',
          leaseChatIds: [testChatId('chat-1')],
        },
      ],
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['revision-log', 'p', 'isolated-run', 'rev-1'], []);
    const cachedWrapper = ({ children }: { readonly children: ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useTurnRevision(testTurnId('u3')), { wrapper: cachedWrapper });

    await waitFor(() => {
      expect(result.current?.n).toBe(3);
    });
  });

  it('reads nothing at all until the root has answered with a line, and says the line is unknown (D3)', () => {
    revisionStatusHarness.status = { ...revisionStatusHarness.status, line: { kind: 'unknown' } };
    const { result } = renderHook(() => useRevisions(), { wrapper });

    expect(result.current.revisions).toEqual([]);
    expect(result.current.line).toEqual({ kind: 'unknown' });
    /* I6 (RV-W0 M2): an unknown line is History on its way, never an empty History. */
    expect(result.current.isLoading).toBe(true);
    expect(revisionStatusHarness.logRequests).toEqual([]);
  });

  it('names an unborn line without reading a history it does not have yet (D3)', () => {
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'unborn', name: revisionBranchName('main') },
    };
    const { result } = renderHook(() => useRevisions(), { wrapper });

    expect(result.current.line).toEqual({ kind: 'unborn', name: 'main' });
    expect(result.current.isLoading).toBe(false);
    expect(revisionStatusHarness.logRequests).toEqual([]);
  });

  it('takes dirty from the checkout on an unborn line too, so the first edit reads Not saved yet', () => {
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'unborn', name: revisionBranchName('main') },
      dirty: true,
    };
    const { result } = renderHook(() => useRevisions(), { wrapper });

    expect(result.current.line).toEqual({ kind: 'unborn', name: 'main' });
    expect(result.current.isDirty).toBe(true);
  });

  /* A5, fixture B4: a turn's base cut reads as the person's autosave; the result is titled by the request (Q9). */
  it('titles a turn base cut Autosave, by the person, and carries turnCut to its card', async () => {
    setRevisionSessionUser({ id: testUserId('user-1'), name: 'Ada' });
    const turn = { turnId: testTurnId('u1'), capture: 'turn' } as const;
    revisionStatusHarness.rows = [
      row({
        ...turn,
        summary: 'Agent change',
        revisionId: revisionId('rev-2'),
        revisionNumber: 2,
        source: 'agent',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'agent' } },
        turnCut: 'result',
      }),
      /* `readRevisionLog` reads every base cut as `source: 'user'`, whatever an earlier build recorded. */
      row({
        ...turn,
        summary: 'Autosave',
        revisionId: revisionId('rev-1'),
        revisionNumber: 1,
        source: 'user',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'user-1' } },
        turnCut: 'base',
      }),
    ];
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-2'),
    };

    const { result } = renderHook(() => useRevisions(), { wrapper });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(2);
    });

    /* A2: a single-person project shows no who line; the base cut is still the person's own. */
    expect(
      result.current.revisions.map(({ summary, actor, isYours, turnCut }) => ({ summary, actor, isYours, turnCut })),
    ).toStrictEqual([
      { summary: 'Agent change', actor: 'Agent', isYours: undefined, turnCut: 'result' },
      { summary: 'Autosave', actor: '', isYours: true, turnCut: 'base' },
    ]);
    /* The turn's own save is its result, never the person's base. */
    expect(result.current.byTurnId.get('u1')?.revisionId).toBe('rev-2');
  });
});

describe('useRevisions after a mint (E6)', () => {
  const history = [
    row({ revisionId: revisionId('rev-2'), revisionNumber: 2, parent: revisionId('rev-1') }),
    row({ revisionId: revisionId('rev-1'), revisionNumber: 1 }),
  ];
  const mounted = async () => {
    revisionStatusHarness.rows = history;
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-2'),
      branches: [
        {
          name: revisionBranchName('main'),
          head: 'rev-2',
          checkoutId: testCheckoutId('live'),
          checkoutRoot: '/projects/p',
          leaseChatIds: [],
        },
      ],
    };
    const { useRevisionClient } = await import('#hooks/use-revision-status.js');
    const client = (
      useRevisionClient as () => { log: (request?: RevisionLogRequest) => Promise<readonly RevisionRow[]> }
    )();
    /* One cache across renders, as the app has: an append lands in the cache it was read from. */
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const stableWrapper = ({ children }: { readonly children: ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const rendered = renderHook(() => useRevisions(), { wrapper: stableWrapper });
    await waitFor(() => {
      expect(rendered.result.current.revisions).toHaveLength(2);
    });
    /* The harness's client is one object for the suite, so the spy is cleared and restored per row. */
    const log = vi.spyOn(client, 'log');
    log.mockClear();
    onTestFinished(() => {
      log.mockRestore();
    });
    return { ...rendered, log };
  };

  it('appends the minted row from a one-row read instead of re-reading the history', async () => {
    const { result, rerender, log } = await mounted();

    revisionStatusHarness.rows = [
      row({ revisionId: revisionId('rev-3'), revisionNumber: 3, parent: revisionId('rev-2') }),
      ...history,
    ];
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      headRevisionId: revisionId('rev-3'),
      branches: [
        {
          name: revisionBranchName('main'),
          head: 'rev-3',
          checkoutId: testCheckoutId('live'),
          checkoutRoot: '/projects/p',
          leaseChatIds: [],
        },
      ],
    };
    rerender();

    await waitFor(() => {
      expect(result.current.revisions.map((card) => card.n)).toEqual([3, 2, 1]);
    });
    expect(log.mock.calls.map(([request]) => request)).toEqual([{ branch: 'main', limit: 1 }]);
    expect(result.current.branchFacts?.get('main')).toEqual({ revisionNumber: 3, ahead: 0, behind: 0 });
  });

  it('keeps one page when a mint lands on a full page: the oldest row moves behind Show more (B4)', async () => {
    const line = (top: number) =>
      Array.from({ length: top }, (_, index) => {
        const n = top - index;
        return row({
          revisionId: revisionId(`rev-${String(n)}`),
          revisionNumber: n,
          ...(n === 1 ? {} : { parent: revisionId(`rev-${String(n - 1)}`) }),
        });
      });
    const { result, rerender } = await mounted();
    /* A head that is not one mint on top of the log re-reads one page. */
    revisionStatusHarness.rows = line(revisionPageSize + 1);
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      headRevisionId: revisionId(`rev-${String(revisionPageSize + 1)}`),
    };
    rerender();
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(revisionPageSize);
    });

    revisionStatusHarness.rows = line(revisionPageSize + 2);
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      headRevisionId: revisionId(`rev-${String(revisionPageSize + 2)}`),
    };
    rerender();

    await waitFor(() => {
      expect(result.current.revisions[0]?.n).toBe(revisionPageSize + 2);
    });
    expect(result.current.revisions).toHaveLength(revisionPageSize);
    expect(result.current.revisions.at(-1)?.n).toBe(3);
    expect(result.current.hasOlder).toBe(true);
  });

  /*
   * A head this store does not hold yet: the root named a host's revision
   * before its objects arrived. When they land the head does not move, so
   * only the report of their arrival can bring its row in (W10-L D1).
   */
  it('reads a head the store did not hold again once the root reports anything new', async () => {
    const { result, rerender } = await mounted();

    revisionStatusHarness.status = { ...revisionStatusHarness.status, headRevisionId: revisionId('rev-3') };
    rerender();
    await waitFor(() => {
      expect(result.current.headRevisionId).toBe('rev-3');
    });
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });
    expect(result.current.revisions.map((card) => card.n)).toEqual([2, 1]);

    /* The fetch lands: same head, a new report. */
    revisionStatusHarness.rows = [
      row({ revisionId: revisionId('rev-3'), revisionNumber: 3, parent: revisionId('rev-2') }),
      ...history,
    ];
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      branches: [
        {
          name: revisionBranchName('main'),
          head: 'rev-3',
          checkoutId: testCheckoutId('live'),
          checkoutRoot: '/projects/p',
          leaseChatIds: [],
        },
      ],
    };
    rerender();

    await waitFor(() => {
      expect(result.current.revisions.map((card) => card.n)).toEqual([3, 2, 1]);
    });
  });

  it('re-reads the whole history when the new head is a merge, whose other side lands further down', async () => {
    const { result, rerender, log } = await mounted();

    const side = row({ revisionId: revisionId('side-1'), revisionNumber: undefined, parent: revisionId('rev-1') });
    const merge = row({
      revisionId: revisionId('merge-3'),
      revisionNumber: 3,
      parent: revisionId('rev-2'),
      otherParents: [revisionId('side-1')],
    });
    revisionStatusHarness.rows = [merge, history[0]!, side, history[1]!];
    revisionStatusHarness.status = { ...revisionStatusHarness.status, headRevisionId: revisionId('merge-3') };
    rerender();

    await waitFor(() => {
      expect(result.current.revisions.map((card) => card.revisionId)).toEqual(['merge-3', 'rev-2', 'side-1', 'rev-1']);
    });
    expect(log.mock.calls.map(([request]) => request)).toEqual([
      { branch: 'main', limit: 1 },
      { branch: 'main', limit: revisionPageSize },
    ]);
  });
});

describe('useRevisions over a long history (B4)', () => {
  /* 500 revisions on one line, newest first; every tenth one a turn. */
  const long = Array.from({ length: 500 }, (_, index) => {
    const n = 500 - index;
    return row({
      revisionId: revisionId(`rev-${String(n)}`),
      revisionNumber: n,
      turnId: n % 10 === 0 ? testTurnId(`u${String(n)}`) : undefined,
      ...(n === 1 ? {} : { parent: revisionId(`rev-${String(n - 1)}`) }),
    });
  });
  const onLongLine = (): void => {
    revisionStatusHarness.rows = long;
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-500'),
      branches: [
        {
          name: revisionBranchName('main'),
          head: 'rev-500',
          checkoutId: testCheckoutId('live'),
          checkoutRoot: '/projects/p',
          leaseChatIds: [],
        },
      ],
    };
  };

  it('reads one page first, then the next page under it on Show more, and says when nothing older is left', async () => {
    onLongLine();
    const { useRevisionClient } = await import('#hooks/use-revision-status.js');
    const client = (
      useRevisionClient as () => { log: (request?: RevisionLogRequest) => Promise<readonly RevisionRow[]> }
    )();
    const log = vi.spyOn(client, 'log');
    onTestFinished(() => {
      log.mockRestore();
    });
    /* One cache across renders, as the app has: a page lands in the cache it was read from. */
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useRevisions(), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    });

    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(50);
    });
    expect(log.mock.calls.map(([request]) => request)).toEqual([{ branch: 'main', limit: 50 }]);
    expect(result.current.revisions.at(-1)?.n).toBe(451);
    expect(result.current.hasOlder).toBe(true);

    await act(async () => {
      await result.current.loadOlder();
    });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(100);
    });
    expect(result.current.revisions.at(-1)?.n).toBe(401);
    expect(log.mock.calls.at(-1)?.[0]).toEqual({ branch: 'main', limit: 100 });

    for (let page = 3; page <= 10; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each page is read under the one before it.
      await act(async () => {
        await result.current.loadOlder();
      });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await waitFor(() => {
        expect(result.current.revisions).toHaveLength(page * 50);
      });
    }
    expect(result.current.revisions.at(-1)?.n).toBe(1);
    expect(result.current.hasOlder).toBe(false);
  });

  it('keeps the Rev N card of a turn recorded 450 revisions ago after a reload, read by the id its settlement names', async () => {
    onLongLine();
    /* After a reload the chat's durable log replays its `turn.finalized` records; the page holds Rev 500…451. */
    settlements.push({
      type: 'turn.finalized',
      turnId: testTurnId('u50'),
      runId: testRunId('run-50'),
      chatId: testChatId('chat-1'),
      projectId: testProjectId('p'),
      checkoutId: testCheckoutId('live'),
      revisionId: revisionId('rev-50'),
      branch: 'main',
      changedPaths: ['main.scad'],
      trigger: 'turn',
      runIds: [testRunId('run-50')],
    });

    const { result } = renderHook(() => useTurnRevision(testTurnId('u50')), { wrapper });

    await waitFor(() => {
      expect(result.current).toMatchObject({ revisionId: 'rev-50', n: 50 });
    });
    expect(revisionStatusHarness.rowRequests).toEqual(['rev-50']);
    expect(revisionStatusHarness.logRequests).toEqual(['main']);
  });

  it('reads a card by id only for a revision the page does not hold', async () => {
    onLongLine();
    const { result } = renderHook(() => useRevisionCards(['rev-7']), { wrapper });

    await waitFor(() => {
      expect(result.current.get('rev-7')).toMatchObject({ n: 7, parent: revisionId('rev-6') });
    });
    expect(revisionStatusHarness.rowRequests).toEqual(['rev-7']);
  });
});

describe('useRevisionChangesSince', () => {
  /* Live comparison needs a selected checkout, and includes unsaved changes before a head exists. */
  it('should compare the selected checkout even before its head is known', async () => {
    const card: RevisionCard = {
      revisionId: revisionId('rev-1'),
      n: 1,
      createdAt: 0,
      summary: '',
      actor: '',
      turnId: undefined,
      conflicted: false,
      capture: 'save',
    };
    revisionStatusHarness.diff = [{ path: 'main.scad', kind: 'modified' }];
    const { result, rerender } = renderHook(() => useRevisionChangesSince(card), { wrapper });
    expect(result.current.isLoaded).toBe(false);
    await waitFor(() => {
      expect(result.current.isLoaded).toBe(true);
    });
    expect(revisionStatusHarness.diffRequests).toStrictEqual(['rev-1..checkout']);

    revisionStatusHarness.status = { ...revisionStatusHarness.status, headRevisionId: revisionId('rev-3') };
    rerender();

    await waitFor(() => {
      expect(result.current.isLoaded).toBe(true);
    });
    expect(result.current.changes).toStrictEqual([{ path: 'main.scad', kind: 'modified' }]);
    expect(revisionStatusHarness.diffRequests).toStrictEqual(['rev-1..checkout', 'rev-1..checkout']);
  });
});

describe('useRevisionChanges', () => {
  it('asks the graph which paths a revision changed', async () => {
    revisionStatusHarness.diff = [
      { path: 'main.scad', kind: 'modified' },
      { path: 'part.scad', kind: 'added' },
    ];
    const card: RevisionCard = {
      revisionId: revisionId('rev-1'),
      n: 1,
      createdAt: 0,
      summary: '',
      actor: '',
      turnId: testTurnId('u1'),
      conflicted: false,
      capture: 'turn',
    };

    const { result } = renderHook(() => useRevisionChanges(card), { wrapper });

    await waitFor(() => {
      expect(result.current).toHaveLength(2);
    });
    expect(result.current[1]).toEqual({ path: 'part.scad', kind: 'added' });
  });

  it('should compare unsaved paths and refresh an open comparison on its checkout changes', async () => {
    revisionStatusHarness.status = { ...revisionStatusHarness.status, headRevisionId: revisionId('rev-1') };
    revisionStatusHarness.diff = [{ path: 'new.ts', kind: 'added' }];
    revisionStatusHarness.comparison = {
      original: 'one',
      modified: 'first',
      kind: 'text',
      change: 'modified',
      notices: [],
    };
    const card: RevisionCard = {
      revisionId: revisionId('rev-1'),
      n: 1,
      createdAt: 0,
      summary: '',
      actor: '',
      turnId: undefined,
      conflicted: false,
      capture: 'save',
    };
    const { result } = renderHook(
      () => ({
        paths: useRevisionChangesSince(card),
        file: useRevisionFileComparison(revisionId('rev-1'), 'main.ts', 'checkout'),
      }),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current.file.modified).toBe('first');
    });
    expect(revisionStatusHarness.diffRequests).toContain('rev-1..checkout');
    revisionStatusHarness.diff = [{ path: 'later.ts', kind: 'added' }];
    revisionStatusHarness.comparison = { ...revisionStatusHarness.comparison, modified: 'second' };
    act(() => {
      for (const listener of revisionStatusHarness.events) {
        listener({ type: 'checkout.changed', checkoutId: testCheckoutId('other'), paths: ['main.ts'] });
      }
    });
    expect(result.current.file.modified).toBe('first');
    act(() => {
      for (const listener of revisionStatusHarness.events) {
        listener({ type: 'checkout.changed', checkoutId: testCheckoutId('live'), paths: ['main.ts'] });
      }
    });
    await waitFor(() => {
      expect(result.current.paths.changes).toEqual([{ path: 'later.ts', kind: 'added' }]);
      expect(result.current.file.modified).toBe('second');
    });
  });

  it('should discard an initial live read that overlaps a checkout write', async () => {
    revisionStatusHarness.status = { ...revisionStatusHarness.status, headRevisionId: revisionId('rev-1') };
    const initial = { original: 'one', modified: 'first', kind: 'text', change: 'modified', notices: [] } as const;
    const pending = Promise.withResolvers<typeof initial>();
    let reads = 0;
    revisionStatusHarness.comparisonRead = async () =>
      ++reads === 1 ? pending.promise : { ...initial, modified: 'second' };
    const { result } = renderHook(() => useRevisionFileComparison(revisionId('rev-1'), 'main.ts', 'checkout'), {
      wrapper,
    });
    await waitFor(() => {
      expect(reads).toBe(1);
    });
    act(() => {
      for (const listener of revisionStatusHarness.events) {
        listener({ type: 'checkout.changed', checkoutId: testCheckoutId('live'), paths: ['main.ts'] });
      }
    });
    pending.resolve(initial);
    await waitFor(() => {
      expect(result.current.modified).toBe('second');
    });
  });

  it('should re-read when the selected checkout changes without moving the head', async () => {
    revisionStatusHarness.status = { ...revisionStatusHarness.status, headRevisionId: revisionId('rev-1') };
    revisionStatusHarness.comparison = {
      original: 'one',
      modified: 'live',
      kind: 'text',
      change: 'modified',
      notices: [],
    };
    const { result, rerender } = renderHook(
      () => useRevisionFileComparison(revisionId('rev-1'), 'main.ts', 'checkout'),
      {
        wrapper,
      },
    );
    await waitFor(() => {
      expect(result.current.modified).toBe('live');
    });
    revisionStatusHarness.status = { ...revisionStatusHarness.status, checkoutId: testCheckoutId('linked') };
    revisionStatusHarness.comparison = { ...revisionStatusHarness.comparison, modified: 'linked' };
    rerender();
    await waitFor(() => {
      expect(result.current.modified).toBe('linked');
    });
  });

  it('re-reads the working side every time it is opened, not only after a save (review R7)', async () => {
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      dirty: true,
      headRevisionId: revisionId('rev-1'),
    };
    revisionStatusHarness.comparison = {
      original: 'one',
      modified: 'first edit',
      kind: 'text',
      change: 'modified',
      notices: [],
    };

    const first = renderHook(() => useRevisionFileComparison(revisionId('rev-1'), 'main.scad', 'checkout'), {
      wrapper,
    });
    await waitFor(() => {
      expect(first.result.current.modified).toBe('first edit');
      expect(first.result.current.comparison?.change).toBe('modified');
    });
    first.unmount();

    /* A second edit inside the same dirty window: the head has not moved, which
     * is exactly the case a cached answer could not see. */
    revisionStatusHarness.comparison = {
      original: 'one',
      modified: 'second edit',
      kind: 'text',
      change: 'modified',
      notices: [],
    };

    const second = renderHook(() => useRevisionFileComparison(revisionId('rev-1'), 'main.scad', 'checkout'), {
      wrapper,
    });

    await waitFor(() => {
      expect(second.result.current.modified).toBe('second edit');
      expect(second.result.current.comparison?.change).toBe('modified');
    });
  });

  it('serves a remote settlement from the paths its host attested, without asking a graph that lacks it', async () => {
    revisionStatusHarness.diff = [{ path: 'never-read.scad', kind: 'modified' }];
    const card: RevisionCard = {
      revisionId: revisionId('rev-remote'),
      n: undefined,
      createdAt: 0,
      summary: '',
      actor: '',
      turnId: testTurnId('u9'),
      conflicted: false,
      capture: 'turn',
      changedPaths: ['main.scad'],
    };

    const { result } = renderHook(() => useRevisionChanges(card), { wrapper });

    expect(result.current).toEqual([{ path: 'main.scad', kind: 'modified' }]);
  });

  /*
   * Rule 20's log cost, C51: the view is one object until the graph moves.
   *
   * `useQueries` without `combine` hands back a fresh array on every render, so
   * the memo below it never hit and the whole view — `revisions`, `byTurnId`,
   * `selectedIds`, `branchFacts` — was rebuilt per render per consumer,
   * including one per chat turn.
   */
  it('returns the same view across renders while the store has not moved', async () => {
    revisionStatusHarness.rows = [
      row({ revisionId: revisionId('rev-1'), revisionNumber: 1, turnId: testTurnId('u1') }),
    ];
    revisionStatusHarness.status = { ...revisionStatusHarness.status, headRevisionId: revisionId('rev-1') };
    /* The app's one root client (apps/ui AGENTS): a fresh client per render is a store that moved. */
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { result, rerender } = renderHook(() => useRevisions(), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(1);
    });

    const first = result.current;
    rerender();
    rerender();

    expect(result.current).toBe(first);
  });

  /*
   * Rule 20's log cost: a marker flips to *Saved* on the settlement, without re-walking the graph.
   *
   * The host attests the turn it just recorded, and that card is enough for the
   * marker. Asking the graph again would cost a `log` per settled turn — which
   * is what the budget forbids — so the pin counts the walks rather than the
   * render: the revision-log answer remembers the head it was read at, and a
   * settlement on the branch already loaded moves neither.
   */
  it('flips a turn to its revision on the settlement alone, with no graph re-walk (rule 20’s log cost)', async () => {
    revisionStatusHarness.rows = [row({ revisionId: revisionId('rev-1'), revisionNumber: 1 })];
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-1'),
    };

    const { result, rerender } = renderHook(() => useRevisions(), { wrapper });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(1);
    });
    const walksBefore = revisionStatusHarness.logRequests.length;

    settlements = [
      {
        type: 'turn.finalized',
        turnId: testTurnId('u7'),
        runId: testRunId('run-7'),
        chatId: testChatId('chat-1'),
        projectId: testProjectId('p'),
        checkoutId: testCheckoutId('live'),
        revisionId: revisionId('rev-1'),
        branch: 'main',
        changedPaths: ['main.scad'],
        trigger: 'turn',
        runIds: [testRunId('run-7')],
      },
    ];
    rerender();

    await waitFor(() => {
      expect(result.current.byTurnId.get('u7')?.revisionId).toBe('rev-1');
    });
    expect(revisionStatusHarness.logRequests).toHaveLength(walksBefore);
  });

  /* C37/C45: no surface renders the generator's placeholder or a raw actor id. */
  it('formats the title and the actor a person reads', async () => {
    revisionStatusHarness.rows = [
      row({ revisionId: revisionId('rev-1'), revisionNumber: 1, turnId: testTurnId('u1'), summary: 'Agent change' }),
      row({
        revisionId: revisionId('rev-2'),
        revisionNumber: 2,
        source: 'user',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'anon:2722de98', anonymous: true } },
        summary: 'Saved changes (save)',
        capture: 'save',
      }),
      row({
        revisionId: revisionId('rev-3'),
        revisionNumber: 3,
        source: 'user',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'anon:2722de98', anonymous: true } },
        summary: 'Tapered wall',
        capture: 'save',
      }),
    ];

    const { result } = renderHook(() => useRevisions(), { wrapper });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(3);
    });

    const summaries = result.current.revisions.map((revision) => revision.summary);
    expect(summaries).toEqual(['Agent change', 'Saved changes', 'Tapered wall']);
    expect(summaries.some((summary) => /\(save\)|msg_|Agent turn /u.test(summary))).toBe(false);
    /* A hand-written title is never rewritten. */
    expect(result.current.revisions[2]?.summary).toBe('Tapered wall');
    /* Q3: an anonymous entry reads Anonymous; its hash is behind the debug setting. */
    expect(result.current.revisions[1]?.actor).toBe('Anonymous');
    /* An agent turn's actor id is a model id; the person reads who did it. */
    expect(result.current.revisions[0]?.actor).toBe('Agent');
  });

  /*
   * Fixtures L1–L4 (blueprint A2): the ids an older host recorded when it had
   * no account — the project id, `tau-host`, an OS login name and an
   * environment address. Each shows no name, and none is ever printed. An
   * older build's trailer no longer parses (B1), so such an entry reads as a
   * commit Tau did not record; one that names the id is still no one's (B2:
   * no id is matched against a known fallback).
   */
  it('reads the fallback ids an older host recorded as no name, never as the id', async () => {
    setRevisionSessionUser({ id: testUserId('user-1'), name: 'Ada' });
    const fallback = (id: string): RevisionRow['who'] => ({ kind: 'recorded', identity: { kind: 'user', id } });
    revisionStatusHarness.rows = [
      row({ revisionId: revisionId('rev-5'), revisionNumber: 5, source: 'import', who: { kind: 'unrecorded' } }),
      row({ revisionId: revisionId('rev-4'), revisionNumber: 4, source: 'user', who: fallback('p'), capture: 'idle' }),
      row({
        revisionId: revisionId('rev-3'),
        revisionNumber: 3,
        source: 'user',
        who: fallback('tau-host'),
        capture: 'save',
      }),
      row({
        revisionId: revisionId('rev-2'),
        revisionNumber: 2,
        source: 'user',
        who: fallback('richard'),
        capture: 'idle',
      }),
      row({
        revisionId: revisionId('rev-1'),
        revisionNumber: 1,
        source: 'user',
        who: fallback('maker@example.com'),
        capture: 'save',
      }),
    ];

    const { result } = renderHook(() => useRevisions(), { wrapper });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(5);
    });

    /* Without the push record (A3) none can be told from another account's id: no name, and none is yours. */
    expect(result.current.revisions.map((revision) => revision.isYours)).toEqual(Array.from({ length: 5 }));
    expect(result.current.revisions.map((revision) => revision.actor)).toEqual(['', '', '', '', '']);
  });

  /* Q2: a single-person project shows no who line on any row, the person's own or not. */
  it('gives no row of a single-person project a who line except the agent and an anonymous entry', async () => {
    setRevisionSessionUser({ id: testUserId('user-1'), name: 'Ada' });
    revisionStatusHarness.rows = [
      row({
        revisionId: revisionId('rev-3'),
        revisionNumber: 3,
        source: 'user',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'user-1' } },
        capture: 'save',
      }),
      row({
        revisionId: revisionId('rev-2'),
        revisionNumber: 2,
        source: 'user',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'user-2' } },
        capture: 'save',
      }),
      row({ revisionId: revisionId('rev-1'), revisionNumber: 1, source: 'import', who: { kind: 'unrecorded' } }),
    ];

    const { result } = renderHook(() => useRevisions(), { wrapper });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(3);
    });

    expect(result.current.revisions.map((revision) => revision.actor)).toEqual(['', '', '']);
  });

  /* F4: the session is a store the hook subscribes to, not a value it read once. */
  it('renames a revision to the person who signs in mid-session, without the rows changing', async () => {
    revisionStatusHarness.rows = [
      row({
        revisionId: revisionId('rev-1'),
        revisionNumber: 1,
        source: 'user',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'user-1' } },
        capture: 'save',
      }),
    ];

    const { result } = renderHook(() => useRevisions(), { wrapper });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(1);
    });
    expect(result.current.revisions[0]?.isYours).toBeUndefined();

    act(() => {
      setRevisionSessionUser({ id: testUserId('user-1'), name: 'Ada' });
    });

    /* Q2: yours, and on a single-person project said by no who line at all. */
    expect(result.current.revisions[0]?.isYours).toBe(true);
    expect(result.current.revisions[0]?.actor).toBe('');
  });

  /* A9: the Restored row is named by what it restored, never by its trigger. */
  it('carries restoredFrom on the row a restore minted and on no other', async () => {
    revisionStatusHarness.rows = [
      row({
        revisionId: revisionId('rev-3'),
        revisionNumber: 3,
        source: 'restore',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'user-1' } },
        capture: 'restore',
        restoredFrom: revisionId('rev-1'),
      }),
      row({
        revisionId: revisionId('rev-2'),
        revisionNumber: 2,
        source: 'user',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'user-1' } },
        capture: 'restore',
      }),
    ];

    const { result } = renderHook(() => useRevisions(), { wrapper });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(2);
    });

    expect(result.current.revisions[0]?.restoredFrom).toBe('rev-1');
    expect(result.current.revisions[1]?.restoredFrom).toBeUndefined();
  });

  /* W1 Details: the Parent row reads the first parent the graph named. */
  it('carries the first parent onto each card, and none onto a first revision', async () => {
    revisionStatusHarness.rows = [
      row({ revisionId: revisionId('rev-2'), revisionNumber: 2, parent: revisionId('rev-1') }),
      row({ revisionId: revisionId('rev-1'), revisionNumber: 1 }),
    ];

    const { result } = renderHook(() => useRevisions(), { wrapper });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(2);
    });

    expect(result.current.revisions.map((card) => card.parent)).toStrictEqual(['rev-1', undefined]);
  });
});

/* Blueprint A3, client half: the push records name who backed each row up (I2 step 2). */
describe('useRevisions with Tau Cloud push records (A3)', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const tauCloud = (): void => {
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-3'),
      remote: { ...revisionStatusHarness.status.remote, kind: 'tau', phase: 'connected' },
      sync: { ...revisionStatusHarness.status.sync, state: 'backedUp' },
    };
  };
  const page = {
    format: 1,
    pushes: [
      {
        generation: 1,
        pushedAt: '2026-11-10T00:00:00.000Z',
        pusher: { kind: 'account', accountId: testUserId('user-bea'), name: 'Bea' },
        viaDevice: false,
        tips: [{ ref: 'refs/heads/main', tip: 'rev-2' }],
      },
      {
        generation: 2,
        pushedAt: '2026-11-10T00:01:00.000Z',
        pusher: { kind: 'account', accountId: testUserId('user-bea'), name: 'Bea' },
        viaDevice: false,
        tips: [
          { ref: 'refs/heads/main', tip: 'rev-3' },
          { ref: 'refs/tau/chats/chat-1', tip: 'rev-c' },
        ],
      },
    ],
    members: [
      { accountId: testUserId('user-1'), name: 'Ada', role: 'owner' },
      { accountId: testUserId('user-bea'), name: 'Bea', role: 'editor' },
      { accountId: testUserId('user-maya'), name: 'Maya', role: 'editor' },
    ],
  };

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify(page), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    setRevisionSessionUser({ id: testUserId('user-1'), name: 'Ada' });
    revisionStatusHarness.rows = [
      row({
        revisionId: revisionId('rev-3'),
        revisionNumber: 3,
        source: 'user',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'user-maya' } },
        parent: revisionId('rev-2'),
      }),
      row({
        revisionId: revisionId('rev-2'),
        revisionNumber: 2,
        source: 'user',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'root' } },
        parent: revisionId('rev-1'),
      }),
      /* Made on this device by the signed-in person: version 2 records the account, never a fallback id (B1). */
      row({
        revisionId: revisionId('rev-1'),
        revisionNumber: 1,
        source: 'user',
        who: { kind: 'recorded', identity: { kind: 'user', id: 'user-1' } },
      }),
    ];
  });

  it('names the account that pushed each row, and recorded as beside one recorded as another member', async () => {
    tauCloud();

    const { result } = renderHook(() => useRevisions(), { wrapper });

    await waitFor(() => {
      /* `root` names no member and reads as the pusher alone; the entry recorded as you, pushed by Bea, says both. */
      expect(result.current.revisions.map((card) => card.actor)).toEqual([
        'Bea · recorded as Maya',
        'Bea',
        'Bea · recorded as You',
      ]);
    });
    expect(result.current.revisions.some((card) => card.isYours === true)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/v1\/projects\/proj_PushRecordsProject000\/git\/pushes\?after=0$/u);
  });

  it('reads no push record for a project with no Tau Cloud backup', async () => {
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
      headRevisionId: revisionId('rev-3'),
    };

    const { result } = renderHook(() => useRevisions(), { wrapper });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(3);
    });

    expect(fetchMock).not.toHaveBeenCalled();
    /* An entry made here by the signed-in account is still theirs, from step 3. */
    expect(result.current.revisions[2]?.isYours).toBe(true);
  });

  it('resolves nothing from a 404, and falls to this device without a word', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 404 }));
    tauCloud();

    const { result } = renderHook(() => useRevisions(), { wrapper });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(result.current.revisions).toHaveLength(3);
    });

    expect(result.current.revisions.map((card) => card.actor)).toEqual(['', '', '']);
    expect(result.current.revisions[2]?.isYours).toBe(true);
  });
});

describe('useRevisionGraph pages (D2)', () => {
  /* A chain of `count` entries on `line`, newest first; the oldest has no parent. */
  const chain = (line: string, count: number, newest: number): RevisionGraphRow[] =>
    Array.from({ length: count }, (_, index) => ({
      ...row({
        revisionId: revisionId(`${line}-${String(count - index)}`),
        createdAt: newest - index,
        ...(index === count - 1 ? {} : { parent: revisionId(`${line}-${String(count - index - 1)}`) }),
      }),
      line,
      branch: line,
    }));
  const onTwoRoots = (side: number, main: number): void => {
    /* `side` is newer than every entry on `main` and has a root of its own. */
    const sideRows = chain('side', side, 2_000_000);
    const mainRows = chain('main', main, 1_000_000);
    revisionStatusHarness.graph = {
      branches: [
        { name: 'main', head: mainRows[0]!.revisionId },
        { name: 'side', head: sideRows[0]!.revisionId },
      ],
      rows: [...sideRows, ...mainRows],
    };
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      branches: revisionStatusHarness.graph.branches.map((branch) => ({
        ...branch,
        name: revisionBranchName(branch.name),
        checkoutId: testCheckoutId(branch.name),
        checkoutRoot: `/checkouts/${branch.name}`,
        leaseChatIds: [],
      })),
    };
  };

  it('should say older entries remain when the page ends on one branch’s root and another branch goes on', async () => {
    onTwoRoots(50, 3);

    const { result } = renderHook(() => useRevisionGraph(), { wrapper });

    await waitFor(() => {
      expect(result.current?.revisions).toHaveLength(50);
    });
    expect(result.current?.revisions.at(-1)?.revisionId).toBe('side-1');
    expect(result.current?.hasOlder).toBe(true);
  });

  it('should say nothing older remains when the graph holds exactly one page', async () => {
    onTwoRoots(47, 3);

    const { result } = renderHook(() => useRevisionGraph(), { wrapper });

    await waitFor(() => {
      expect(result.current?.revisions).toHaveLength(50);
    });
    expect(result.current?.hasOlder).toBe(false);
  });
});
