// @vitest-environment jsdom
/**
 * Red pin for the workspace-filesystem north star, wave W0 — flipped in W5.
 *
 * The number a card shows is the **first-parent ordinal on the selected
 * branch**, answered by the graph at read time (I3, AC3). Chat membership is
 * not an input to it at all, which is what makes it stable when a chat is gone:
 * the hook asks the revision root, and nothing in that answer knows how many
 * chats this project has.
 */

import { testChatId, testRunId, testTurnId } from '#services/agent-ids.fixture.js';
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Chat } from '@taucad/chat';
import type { RevisionRow } from '@taucad/revisions';
import type { ComposerRecordClient } from '@taucad/chat-ui/db/composer-record-store';
import type { ChatSessionDeps } from '#services/chat-session-store.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
/* The pre-A2 mirror over the mocked project and file managers; production's store is the runtime's. */
import { MirroredChatSessionStoreProvider as ChatSessionStoreProvider } from '#hooks/chat-session-store.fixture.js';
import { useRevisions } from '#hooks/use-revisions.js';
import { revisionStatusHarness } from '#hooks/use-revision-status.test-harness.js';
import { revisionId } from '@taucad/revisions/algorithms';
import { revisionBranchName } from '@taucad/revisions';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const copyP = routeKeyFixture('p');

vi.mock('#hooks/use-project.js', () => ({ useProject: () => ({ routeKey: copyP }) }));
vi.mock('#hooks/use-revision-status.js', async () => {
  const harness = await import('#hooks/use-revision-status.test-harness.js');
  return harness.revisionStatusMock();
});

const chatsRef: { current: readonly Chat[] } = { current: [] };
const sessionDependencies = mock<ChatSessionDeps>({
  client: mock<ComposerRecordClient>({ readdir: vi.fn(async () => []) }),
});
vi.mock('#hooks/use-project-manager.js', () => ({ useProjectManager: () => sessionDependencies }));
vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => ({ recordFiles: sessionDependencies.client }),
}));

const chat = (id: string): Chat =>
  ({
    id: chatNameSchema.parse(id),
    resourceId: storedProjectIdSchema.parse(copyP),
    name: id,
    messages: [],
    createdAt: 0,
    updatedAt: 0,
  }) satisfies Partial<Chat> as Chat;

/**
 * Two turns on one branch, one per chat: `u1` is the branch's first revision
 * and `u2` descends from it, so the ordinals are 1 and 2.
 */
const row = (turnId: string, revision: string, parentOrdinal: number): RevisionRow => ({
  revisionNumber: parentOrdinal,
  revisionId: revisionId(revision),
  who: {
    kind: 'recorded',
    identity: { kind: 'agent', id: 'agent', runId: testRunId('run-1'), onBehalfOf: { kind: 'user', id: 'usr_other' } },
  },
  source: 'agent',
  createdAt: 1000 * parentOrdinal,
  summary: 'Agent change',
  conflicted: false,
  turnId: testTurnId(turnId),
  tags: [],
});

const wrapper = ({ children }: { readonly children: ReactNode }): React.JSX.Element => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ChatSessionStoreProvider>{children}</ChatSessionStoreProvider>
  </QueryClientProvider>
);

beforeEach(() => {
  revisionStatusHarness.reset();
  revisionStatusHarness.rows = [row('u2', 'rev-u2', 2), row('u1', 'rev-u1', 1)];
  revisionStatusHarness.status = {
    ...revisionStatusHarness.status,
    line: { kind: 'branch', name: revisionBranchName('main') },
    headRevisionId: revisionId('rev-u2'),
  };
  chatsRef.current = [chat('chat_first'), chat('chat_second')];
});

describe('revision numbering across chat deletion (north star W0)', () => {
  it('should read Rev N as the first-parent ordinal the graph answered', async () => {
    const { result } = renderHook(() => useRevisions(), { wrapper });

    await waitFor(() => {
      expect(result.current.byTurnId.get('u2')?.n).toBe(2);
    });
    expect(result.current.byTurnId.get('u1')?.n).toBe(1);
  });

  it('should keep a revision number stable when another chat is deleted', async () => {
    const { result, rerender } = renderHook(() => ({ ...useRevisions(), store: useChatSessionStore() }), { wrapper });
    const releases: Array<() => void> = [];
    onTestFinished(async () => {
      await act(async () => {
        for (const release of releases) {
          release();
        }
      });
    });
    await act(async () => {
      for (const entry of chatsRef.current) {
        releases.push(result.current.store.observe(testChatId(entry.id), copyP));
      }
    });
    await waitFor(() => {
      expect(result.current.store.observedChatIdsOf(copyP)).toStrictEqual(['chat_first', 'chat_second']);
      expect(result.current.byTurnId.get('u2')?.n).toBe(2);
    });
    const before = result.current.byTurnId.get('u2')?.n;

    await act(async () => {
      chatsRef.current = [chat('chat_second')];
      releases.shift()?.();
    });
    rerender();

    expect(result.current.store.observedChatIdsOf(copyP)).toStrictEqual(chatsRef.current.map((entry) => entry.id));
    expect(result.current.byTurnId.get('u2')?.n).toBe(before);
  });
});
