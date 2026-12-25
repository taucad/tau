/**
 * What the page still owns of a chat's turns after W8 (TS-S5, TS-S6).
 *
 * The resident agent host places and settles every turn through the worker's
 * revision root; the page records the person's choice of checkout on the chat
 * record and rereads the chats a fetch projected. Placement and settlement themselves are proved in
 * `app/machines/file-manager.worker.revisions.test.ts` and
 * `packages/revisions/src/turn-placement.test.ts`.
 */

import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import { testChatId } from '#services/agent-ids.fixture.js';
import { createElement } from 'react';
import type { PropsWithChildren } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { ChangeEventBus, MountTable, ProviderRegistry, ResourceQueue, WorkspaceFileService } from '@taucad/filesystem';
import { MemoryProvider } from '@taucad/filesystem/backend';
import { createFileSystemBridgePort } from '@taucad/fs-bridge';
import {
  ChatWorkspaceAuthorityProvider,
  readRootedBridgeCapabilities,
  useChatWorkspaceAuthority,
  waitForRootedBridgeOpener,
} from '#providers/chat-workspace-authority-provider.js';
import type { FileManagerRef } from '#machines/file-manager.machine.types.js';
import type { WorkerRevisionCommand, WorkerRevisionEvent } from '@taucad/revisions-ui/types/revision-worker-protocol';
import { exampleId } from '@taucad/ids/testing';
import { revisionIdSchema } from '@taucad/project-core/revision-id';
import { projectIdSchema } from '@taucad/project-core/project-id';

const revisionRevConflicted = exampleId(revisionIdSchema, 'rev-conflicted');

const hookState = vi.hoisted(() => ({
  /* A project id as discovery parses one: the route's key is its migrated working-copy key. */
  projectId: 'proj_test00000000000000000',
  /* The route this provider serves; a test that serves a minted copy sets its own key. */
  routeKey: 'proj_test00000000000000000',
  invalidateProjectedChats: vi.fn(),
  refreshFromStorage: vi.fn(async () => undefined),
  patchChat: vi.fn(
    async (
      ..._call: readonly [workingCopyId: string, chatId: string, key: string, value: unknown]
    ): Promise<undefined> => undefined,
  ),
}));
const revisionRoot = vi.hoisted(() => ({
  commands: [] as WorkerRevisionCommand[],
  /** Listeners the provider registered for the root's events. */
  eventListeners: new Set<(event: WorkerRevisionEvent) => void>(),
}));

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ routeKey: hookState.routeKey }),
}));
vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({
    invalidateProjectedChats: hookState.invalidateProjectedChats,
    patchChat: hookState.patchChat,
  }),
}));
vi.mock('#hooks/chat-session-store-provider.js', () => ({
  useChatSessionStore: () => ({ refreshFromStorage: hookState.refreshFromStorage }),
}));
vi.mock('#hooks/use-revision-status.js', () => {
  /* One client for the whole file, as the real hook memoizes on project and worker. */
  const stableClient = {
    status: () => ({ checkoutId: 'checkout-durable', headRevisionId: 'rev-base' }),
    subscribeEvents: (listener: (event: WorkerRevisionEvent) => void) => {
      revisionRoot.eventListeners.add(listener);
      return () => revisionRoot.eventListeners.delete(listener);
    },
    send: (command: WorkerRevisionCommand) => revisionRoot.commands.push(command),
  };
  return { useRevisionClient: () => stableClient };
});

const wrapper =
  () =>
  ({ children }: PropsWithChildren): React.JSX.Element =>
    createElement(ChatWorkspaceAuthorityProvider, undefined, children);

beforeEach(() => {
  hookState.invalidateProjectedChats.mockClear();
  hookState.refreshFromStorage.mockClear();
  hookState.patchChat.mockClear();
  hookState.routeKey = hookState.projectId;
  revisionRoot.commands.length = 0;
});

describe('ChatWorkspaceAuthorityProvider', () => {
  it('should reread the chats a remote fetch projected', async () => {
    renderHook(() => useChatWorkspaceAuthority(), { wrapper: wrapper() });

    for (const listener of revisionRoot.eventListeners) {
      listener({
        type: 'chats.projected',
        projectId: exampleId(projectIdSchema, hookState.projectId),
        chatIds: [testChatId('chat_remote')],
      });
    }

    await waitFor(() => {
      expect(hookState.refreshFromStorage).toHaveBeenCalledWith('chat_remote');
    });
    expect(hookState.invalidateProjectedChats).toHaveBeenCalledWith(hookState.routeKey, ['chat_remote']);
  });

  /* Branded ids ID2 (OQ-B5): a fetch can write a chat another device stored under an id the chat id kind refuses. The
   * worker announces it with no id, since it has no live view to refresh, but it is still listed: the listing is reread. */
  it('should reread the listing for a fetch of chats stored under refused ids, refreshing only the chats it names', async () => {
    renderHook(() => useChatWorkspaceAuthority(), { wrapper: wrapper() });

    for (const listener of revisionRoot.eventListeners) {
      listener({ type: 'chats.projected', projectId: exampleId(projectIdSchema, hookState.projectId), chatIds: [] });
    }
    await waitFor(() => {
      expect(hookState.invalidateProjectedChats).toHaveBeenCalledWith(hookState.routeKey, []);
    });
    expect(hookState.refreshFromStorage).not.toHaveBeenCalled();

    for (const listener of revisionRoot.eventListeners) {
      listener({
        type: 'chats.projected',
        projectId: exampleId(projectIdSchema, hookState.projectId),
        chatIds: [testChatId('chat_remote')],
      });
    }
    await waitFor(() => {
      expect(hookState.refreshFromStorage).toHaveBeenCalledExactlyOnceWith('chat_remote');
    });
    expect(hookState.invalidateProjectedChats).toHaveBeenLastCalledWith(hookState.routeKey, ['chat_remote']);
  });

  it("should reread a minted copy's chat lists by its route key, not the project id the fetch names", async () => {
    /* A minted copy: its route key is not its project id, and its chat queries are filed under the key. */
    hookState.routeKey = 'wc_minted000000000000000';
    renderHook(() => useChatWorkspaceAuthority(), { wrapper: wrapper() });

    for (const listener of revisionRoot.eventListeners) {
      listener({
        type: 'chats.projected',
        projectId: exampleId(projectIdSchema, hookState.projectId),
        chatIds: [testChatId('chat_remote')],
      });
    }

    await waitFor(() => {
      expect(hookState.invalidateProjectedChats).toHaveBeenCalledWith('wc_minted000000000000000', ['chat_remote']);
    });
    expect(hookState.invalidateProjectedChats).not.toHaveBeenCalledWith(hookState.projectId, expect.anything());
  });

  it('does not relay a finalized daemon turn into the browser revision projection', () => {
    /* A seeded turn can settle before this provider mounts. Its row is not a page command. */
    renderHook(() => useChatWorkspaceAuthority(), { wrapper: wrapper() });

    expect(revisionRoot.commands).toEqual([]);
  });

  it('should write a chat’s checkout once when it is placed by id', async () => {
    const { result } = renderHook(() => useChatWorkspaceAuthority(), { wrapper: wrapper() });

    await act(async () => result.current.placeChat(testChatId('chat_1'), checkoutIdSchema.parse('checkout-branch')));

    expect(hookState.patchChat.mock.calls).toEqual([[hookState.projectId, 'chat_1', 'checkoutId', 'checkout-branch']]);
  });

  /* Lane x1 §1: the seeded chat's checkout lived only in the in-memory
     conflict map, so a reload dropped that chat onto the live checkout. The
     conflict's terms ride one turn; its placement is durable. */
  it('should persist the checkout a conflict chat is seeded onto', async () => {
    const { result } = renderHook(() => useChatWorkspaceAuthority(), { wrapper: wrapper() });

    act(() => {
      result.current.bindConflict(testChatId('chat_fix'), {
        revisionId: revisionRevConflicted,
        paths: ['src/bracket.ts'],
        checkoutId: checkoutIdSchema.parse('checkout-fillet'),
      });
    });

    await waitFor(() => {
      expect(hookState.patchChat.mock.calls).toEqual([
        [hookState.projectId, 'chat_fix', 'checkoutId', 'checkout-fillet'],
      ]);
    });
  });

  /* Lane x1 §1: the seeded chat's checkout lived only in the in-memory
     conflict map, so a reload dropped that chat onto the live checkout. The
     conflict's terms ride one turn; its placement is durable. */
  it('should persist the checkout a conflict chat is seeded onto', async () => {
    const { result } = renderHook(() => useChatWorkspaceAuthority(), { wrapper: wrapper() });

    act(() => {
      result.current.bindConflict(testChatId('chat_fix'), {
        revisionId: revisionRevConflicted,
        paths: ['src/bracket.ts'],
        checkoutId: checkoutIdSchema.parse('checkout-fillet'),
      });
    });

    await waitFor(() => {
      expect(hookState.patchChat.mock.calls).toEqual([
        [hookState.projectId, 'chat_fix', 'checkoutId', 'checkout-fillet'],
      ]);
    });
  });
});

describe('readRootedBridgeCapabilities', () => {
  it('should read the selected provider capabilities from the rooted bridge hello', async () => {
    const provider = new MemoryProvider();
    const mountTable = new MountTable();
    mountTable.mount('/projects/project_test', provider, {
      class: 'authored',
      backend: 'memory',
      storageRootKey: 'memory:provider-test',
    });
    const eventBus = new ChangeEventBus();
    const service = new WorkspaceFileService({
      providerRegistry: new ProviderRegistry(),
      resourceQueue: new ResourceQueue(),
      eventBus,
      mountTable,
    });
    const { watch: _watch, ...handlers } = service.createRootedFileSystem('/projects/project_test');
    try {
      await expect(
        readRootedBridgeCapabilities(() =>
          createFileSystemBridgePort(handlers as Parameters<typeof createFileSystemBridgePort>[0]),
        ),
      ).resolves.toMatchObject({ writable: true });
    } finally {
      service.dispose();
      provider.dispose();
      eventBus.dispose();
    }
  });
});

describe('waitForRootedBridgeOpener', () => {
  type FileManagerSnapshot = ReturnType<FileManagerRef['getSnapshot']>;

  /** A file-manager actor that never mints the opener, with the context a test dictates. */
  const openerlessFileManager = (error?: Error): FileManagerRef =>
    mock<FileManagerRef>({
      getSnapshot: () =>
        mock<FileManagerSnapshot>({
          context: mock<FileManagerSnapshot['context']>({ error, openFileSystemBridge: undefined }),
        }),
      subscribe: () => ({ unsubscribe: () => undefined }),
    });

  it('should reject the rooted bridge wait when the file manager fails', async () => {
    await expect(waitForRootedBridgeOpener(openerlessFileManager(new Error('worker crashed')))).rejects.toThrow(
      'worker crashed',
    );
  });

  it('should reject the rooted bridge wait when no opener arrives within the timeout', async () => {
    vi.useFakeTimers();
    try {
      const pending = expect(waitForRootedBridgeOpener(openerlessFileManager())).rejects.toThrow(
        'did not finish starting',
      );

      await vi.advanceTimersByTimeAsync(30_000);
      await pending;
    } finally {
      vi.useRealTimers();
    }
  });
});
