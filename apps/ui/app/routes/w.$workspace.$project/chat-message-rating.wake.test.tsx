// @vitest-environment jsdom
/**
 * Probe F5's row (chat reconnect charter W7, D10, I11): the rating control is woken by the log. A recorded turn is read
 * through the real attachment in the probe's three pages, so its terminal row is folded on a page that is not the log's
 * last; the control is drawn through the real chat selector over the real store, and it appears when the last page
 * arrives, although that page changes neither the chat's status nor the turn the control is under.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Chat as ChatEntity } from '@taucad/chat';
import { chatSessionMachine } from '#machines/chat-session.machine.js';
import type { ActiveChatSessionContextValue } from '#hooks/active-chat-provider.js';
import type * as ActiveChatProviderModule from '#hooks/active-chat-provider.js';
import { chatTurnAdmission } from '#chat-clients/_internal/chat-host-binding.js';
import { writerOwnedCatchUp } from '#machines/chat-projection.fixture.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import type { AgentHostClient } from '#services/agent-host-client.js';
import { ChatSessionStore } from '#services/chat-session-store.js';
import { ChatSessionStoreProvider } from '#hooks/chat-session-store-provider.js';
import { ChatMessageRating } from '#routes/w.$workspace.$project/chat-message-rating.js';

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
vi.mock('#hooks/use-project.js', () => ({ useProject: () => ({ projectId: 'project_rating' }) }));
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

const projectId = 'project_rating';
const chatId = 'chat_rating';

const recordedRows = readFileSync(
  path.join(import.meta.dirname, '../../../../../packages/agent-host/specs/ChatLog/recorded/in-project-ping-pong-turn.jsonl'),
  'utf8',
)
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
  resourceId: projectId,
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

type Answer = NonNullable<Parameters<AgentHostClient['subscribe']>[3]>;

describe('ChatMessageRating wake (probe F5)', () => {
  it('should render the control when the last page arrives after the page that folded the run end', async () => {
    const hold: { onAnswer?: Answer } = {};
    const host = async (): Promise<AgentHostClient> =>
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the host surface the attachment calls
      ({
        hostCommand: vi.fn(),
        catchUp: writerOwnedCatchUp,
        read: vi.fn(),
        subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
          hold.onAnswer = parameters[3];
          return vi.fn();
        },
        close: vi.fn(async () => undefined),
      }) as unknown as AgentHostClient;
    const store = createStore();
    const unpublish = store.publishProjectHostConnector(projectId, host);
    const unobserve = store.observe(chatId, projectId);
    const session = store.acquire(chatId, projectId);
    active.value = {
      activeChatId: chatId,
      persistenceActorRef: session.persistenceActorRef,
      draftActorRef: session.draftActorRef,
      composerRecordRef: session.composerRecordRef,
    };
    try {
      await vi.waitFor(
        () => {
          expect(hold.onAnswer).toBeDefined();
        },
        { timeout: 2000 },
      );
      const terminal = recordedRows.findIndex((row) => row['type'] === 'run.lifecycle' && row['state'] === 'completed');
      const runId = recordedRows[terminal]?.['runId'];
      /* Probe F5's three pages. The first is the log's end when it is read, so the turn is shown while its run runs. */
      const page = async (cursor: number, slice: readonly unknown[], endCursor: number): Promise<void> => {
        await act(async () => {
          hold.onAnswer?.({
            status: 'batch',
            sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
            chatId,
            cursor,
            nextCursor: cursor + slice.length,
            endCursor,
            events: [...slice],
          } as never);
          await vi.waitFor(() => {
            expect(store.getProjection(chatId)?.ledger.position.cursor).toBe(cursor + slice.length);
          });
        });
      };
      await page(0, recordedRows.slice(0, terminal), terminal);
      const group = store.getMessagePresentation(chatId).groups.at(0);
      expect(group?.messageIds.length).toBeGreaterThan(1);
      render(
        <ChatSessionStoreProvider store={store}>
          <ChatMessageRating messageId={group?.messageIds.at(-1) ?? ''} />
        </ChatSessionStoreProvider>,
      );
      expect(screen.queryByRole('button', { name: 'Good reply' })).toBeNull();

      /* The run's end is folded on a page that is not the log's last: the status settles, the log is not read yet. */
      await page(terminal, recordedRows.slice(terminal, terminal + 1), recordedRows.length);
      expect(store.getProjection(chatId)?.ledger.runs[String(runId)]?.lifecycle).toBe('completed');
      expect(screen.queryByRole('button', { name: 'Good reply' })).toBeNull();

      /* The last page changes neither the status nor the turn the control is under; the log, read to its end, does. */
      await page(terminal + 1, recordedRows.slice(terminal + 1), recordedRows.length);
      expect(screen.getByRole('button', { name: 'Good reply' }).getAttribute('aria-pressed')).toBe('false');
      expect(screen.getByRole('button', { name: 'Bad reply' }).getAttribute('aria-pressed')).toBe('false');
    } finally {
      store.release(chatId);
      unobserve();
      unpublish();
    }
  });
});
