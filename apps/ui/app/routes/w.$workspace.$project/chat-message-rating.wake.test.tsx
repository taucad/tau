// @vitest-environment jsdom
/**
 * Probe F5's row (chat reconnect charter W7, D10, I11): the rating control is woken by the log. A recorded turn is read
 * through the store's host-read ingress in the probe's three pages, so its terminal row is folded on a page that is not
 * the log's last; the control is drawn through the real chat selector over the real store, and it appears when the last
 * page arrives, although that page changes neither the chat's status nor the turn the control is under.
 * Page 1 ends at `endCursor = terminal`, not the probe's constant end, because the store shows the transcript only when
 * caught up: the turn must be on screen before its run ends for the control to be under it.
 */
import { testChatId } from '#services/agent-ids.fixture.js';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Chat as ChatEntity } from '@taucad/chat';
import { chatSessionMachine } from '#machines/chat-session.machine.js';
import type { ActiveChatSessionContextValue } from '#hooks/active-chat-provider.js';
import type * as ActiveChatProviderModule from '#hooks/active-chat-provider.js';
import { chatTurnAdmission } from '#chat-clients/_internal/chat-host-binding.js';
import { publishLogPage } from '#machines/chat-projection.fixture.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import { ChatSessionStore } from '#services/chat-session-store.js';
import { ChatSessionStoreProvider } from '#hooks/chat-session-store-provider.js';
import { ChatMessageRating } from '#routes/w.$workspace.$project/chat-message-rating.js';
import recordedLog from '#utils/__fixtures__/in-project-ping-pong-turn.jsonl?raw';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

// eslint-disable-next-line @typescript-eslint/naming-convention -- Mirror the environment module's fixed exported names.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'http://test.local' } }));
vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));

/* The route's provider binds the open session; this row binds the session it acquired itself. */
const active = vi.hoisted(() => ({ value: undefined as ActiveChatSessionContextValue | undefined }));
vi.mock('#hooks/active-chat-provider.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ActiveChatProviderModule>()),
  useActiveChatSession: (): ActiveChatSessionContextValue => {
    if (active.value === undefined) {
      throw new Error('No session is bound.');
    }
    return active.value;
  },
}));
vi.mock('#hooks/use-privacy-preferences.js', () => ({
  usePrivacyPreferences: () => ({ preferences: { allowsAiTraining: true, allowsUsageMetrics: true } }),
}));
vi.mock('#hooks/use-project.js', () => ({ useProject: () => ({ routeKey: 'project_rating' }) }));
vi.mock('#hooks/use-telemetry-purposes.js', () => ({
  useTelemetryPurposes: () => ({
    isAllowed: (purpose: string) => purpose === 'feedback',
    stateOf: () => ({ refusal: undefined }),
    canDecide: true,
    decide: vi.fn(),
    isDeciding: false,
  }),
}));

afterEach(() => {
  active.value = undefined;
  vi.restoreAllMocks();
});

const projectId = routeKeyFixture('project_rating');
const chatId = testChatId('chat_rating');

const recordedRows = recordedLog
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as Record<string, unknown>);

const notFound = (path: string): Error => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });

/** An empty disk, in memory: the chat has no own segment, so its rows reach it only through the host's answers. */
const emptyDisk = () => {
  const bytes = new Map<string, Uint8Array<ArrayBuffer>>();
  return {
    readFile: async (path: string): Promise<Uint8Array<ArrayBuffer>> => {
      const data = bytes.get(path);
      if (data === undefined) {
        throw notFound(path);
      }
      return data;
    },
    writeFile: async (path: string, data: Uint8Array<ArrayBuffer>): Promise<void> => {
      bytes.set(path, data);
    },
    exists: async (path: string): Promise<boolean> => bytes.has(path),
    readdir: async (path: string): Promise<string[]> => {
      throw notFound(path);
    },
    unlink: async (path: string): Promise<void> => {
      bytes.delete(path);
    },
    rmdir: async (): Promise<void> => undefined,
  };
};

const chatRecord: ChatEntity = {
  id: chatId,
  resourceId: storedProjectIdSchema.parse(projectId),
  name: '',
  messages: [],
  createdAt: 0,
  updatedAt: 0,
};

const createStore = (): ChatSessionStore => {
  const store = new ChatSessionStore({
    projectSessions: projectSessionsStandIn(),
    chatSession: chatSessionMachine.provide({ actors: { admitTurn: chatTurnAdmission } }),
  });
  store.setDependencies({
    getChat: vi.fn(async () => chatRecord),
    chatRecordsOf: () => ({
      patchChat: vi.fn(async () => undefined),
      touchChatRecency: vi.fn(async () => undefined),
      consumeChatStartupRequest: vi.fn(async () => undefined),
      commitCancelledDraftRestore: vi.fn(async () => undefined),
    }),
    client: emptyDisk(),
  });
  return store;
};

describe('ChatMessageRating wake (probe F5)', () => {
  it('should render the control when the last page arrives after the page that folded the run end', () => {
    const store = createStore();
    const session = store.acquire(chatId, projectId);
    active.value = {
      activeChatId: chatId,
      activeChatKey: session.key,
      persistenceActorRef: session.persistenceActorRef,
      draftActorRef: session.draftActorRef,
      composerRecordRef: session.composerRecordRef,
    };
    try {
      const terminal = recordedRows.findIndex((row) => row['type'] === 'run.lifecycle' && row['state'] === 'completed');
      const runId = recordedRows[terminal]?.['runId'];
      /* Probe F5's three pages. The first is the log's end when it is read, so the turn is shown while its run runs. */
      const page = (cursor: number, slice: readonly unknown[], endCursor: number): void => {
        act(() => {
          publishLogPage(store, chatId, slice, { cursor, endCursor });
        });
        expect(store.getProjection(chatId)?.ledger.position.cursor).toBe(cursor + slice.length);
      };
      page(0, recordedRows.slice(0, terminal), terminal);
      const group = store.getMessagePresentation(chatId).groups.at(0);
      expect(group?.messageIds.length).toBeGreaterThan(1);
      render(
        <ChatSessionStoreProvider store={store}>
          <ChatMessageRating messageId={group?.messageIds.at(-1) ?? ''} />
        </ChatSessionStoreProvider>,
      );
      expect(screen.queryByRole('button', { name: 'Good reply' })).toBeNull();

      /* The run's end is folded on a page that is not the log's last: the status settles, the log is not read yet. */
      page(terminal, recordedRows.slice(terminal, terminal + 1), recordedRows.length);
      expect(store.getProjection(chatId)?.ledger.runs[String(runId)]?.lifecycle).toBe('completed');
      expect(screen.queryByRole('button', { name: 'Good reply' })).toBeNull();

      /* The last page changes neither the status nor the turn the control is under; the log, read to its end, does. */
      page(terminal + 1, recordedRows.slice(terminal + 1), recordedRows.length);
      expect(screen.getByRole('button', { name: 'Good reply' }).getAttribute('aria-pressed')).toBe('false');
      expect(screen.getByRole('button', { name: 'Bad reply' }).getAttribute('aria-pressed')).toBe('false');
    } finally {
      store.release(chatId);
    }
  });
});
