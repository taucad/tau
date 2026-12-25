/** The Tau agent's permission-mode reads, writes and new-chat seed against a fake desktop bridge (R12). */
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import type {
  DesktopPermissions,
  PermissionChat,
  PermissionMode,
} from '@taucad/files-ui/filesystem/desktop-permissions';
import { seedChatPermission, useChatPermissionMode } from '#hooks/use-permission-mode.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const bracket = routeKeyFixture('bracket');
const browserProject = routeKeyFixture('browser-project');

const bridge = vi.hoisted(() => ({ current: undefined as DesktopPermissions | undefined }));
vi.mock('@taucad/files-ui/filesystem/desktop-permissions', () => ({ desktopPermissions: () => bridge.current }));
const roots = vi.hoisted(() => ({ refused: new Set<string>() }));
vi.mock('#lib/agent-host-placement.js', () => ({
  desktopWorkspaceRoot: async (projectId: string) => {
    if (roots.refused.has(projectId)) {
      throw new Error('This project is not stored on this computer.');
    }
    return `/home/person/${projectId}`;
  },
}));
const toast = vi.hoisted(() => ({ warning: vi.fn() }));
vi.mock('@taucad/ui/components/sonner', () => ({ toast }));

const chatId = chatIdSchema.parse('chat-1');
let stored: Map<string, PermissionMode>;
let defaultMode: PermissionMode;

const createBridge = (): DesktopPermissions => ({
  chatMode: vi.fn(async (chat: PermissionChat) => stored.get(chat.chatId) ?? 'ask'),
  setChatMode: vi.fn(async (chat: PermissionChat, mode: PermissionMode) => {
    stored.set(chat.chatId, mode);
    return mode;
  }),
  seedChat: vi.fn(async (chat: PermissionChat) => {
    const mode = stored.get(chat.chatId) ?? defaultMode;
    stored.set(chat.chatId, mode);
    return mode;
  }),
  removeChat: vi.fn(async (): Promise<PermissionMode> => 'ask'),
  defaultMode: vi.fn(async () => defaultMode),
  setDefaultMode: vi.fn(async (mode: PermissionMode) => {
    defaultMode = mode;
    return mode;
  }),
});

beforeEach(() => {
  stored = new Map();
  defaultMode = 'bypass';
  roots.refused.clear();
  toast.warning.mockClear();
  bridge.current = createBridge();
});

const wrapperOf =
  (client: QueryClient) =>
  ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

describe('seedChatPermission (R12)', () => {
  it('should copy the default into the new chat and answer its mode', async () => {
    expect(await seedChatPermission(bracket, chatId)).toBe('bypass');
    expect(bridge.current?.seedChat).toHaveBeenCalledWith({ projectRoot: `/home/person/${bracket}`, chatId });
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('should retry a seed the host refused while the folder settled', async () => {
    const seedChat = vi
      .fn<DesktopPermissions['seedChat']>()
      .mockRejectedValueOnce(new Error('not trusted yet'))
      .mockResolvedValueOnce('bypass');
    bridge.current = { ...bridge.current!, seedChat };
    expect(await seedChatPermission(bracket, chatId)).toBe('bypass');
    expect(seedChat).toHaveBeenCalledTimes(2);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('should report a seed that still fails, rather than leave the chat in Ask in silence', async () => {
    const seedChat = vi.fn<DesktopPermissions['seedChat']>().mockRejectedValue(new Error('host down'));
    bridge.current = { ...bridge.current!, seedChat };
    expect(await seedChatPermission(bracket, chatId)).toBeUndefined();
    expect(seedChat).toHaveBeenCalledTimes(3);
    expect(toast.warning).toHaveBeenCalledWith(
      'Tau could not apply your default permissions to this chat',
      expect.any(Object),
    );
  });

  it('should skip a project not stored on this computer without a warning', async () => {
    roots.refused.add(browserProject);
    expect(await seedChatPermission(browserProject, chatId)).toBeUndefined();
    expect(bridge.current?.seedChat).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

describe('useChatPermissionMode (R12)', () => {
  it('should read a mounted chat again once its seed lands', async () => {
    const client = new QueryClient();
    const { result } = renderHook(() => useChatPermissionMode(bracket, chatId), { wrapper: wrapperOf(client) });
    await waitFor(() => {
      expect(result.current.mode).toBe('ask');
    });
    await act(async () => {
      await seedChatPermission(bracket, chatId);
    });
    await waitFor(() => {
      expect(result.current.mode).toBe('bypass');
    });
  });

  it('should say the mode is unavailable after its retries, never Ask, and recover on retry', async () => {
    let failures = 3;
    const chatMode = vi.fn<DesktopPermissions['chatMode']>(async () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error('This project’s folder is not trusted on this computer.');
      }
      return 'bypass';
    });
    bridge.current = { ...bridge.current!, chatMode };
    const client = new QueryClient();
    const { result } = renderHook(() => useChatPermissionMode(bracket, chatId), { wrapper: wrapperOf(client) });
    await waitFor(
      () => {
        expect(result.current.isUnavailable).toBe(true);
      },
      { timeout: 5000 },
    );
    expect(result.current.mode).toBeUndefined();
    act(() => {
      result.current.retry();
    });
    await waitFor(() => {
      expect(result.current.mode).toBe('bypass');
    });
    expect(result.current.isUnavailable).toBe(false);
  });

  it('should read the host again after a write fails, so the control shows what is stored', async () => {
    stored.set(chatId, 'ask');
    const setChatMode = vi.fn<DesktopPermissions['setChatMode']>().mockRejectedValue(new Error('disk full'));
    bridge.current = { ...bridge.current!, setChatMode };
    const client = new QueryClient();
    const { result } = renderHook(() => useChatPermissionMode(bracket, chatId), { wrapper: wrapperOf(client) });
    await waitFor(() => {
      expect(result.current.mode).toBe('ask');
    });
    const reads = vi.mocked(bridge.current.chatMode).mock.calls.length;
    await act(async () => {
      await expect(result.current.setMode('bypass', true)).rejects.toThrow('disk full');
    });
    await waitFor(() => {
      expect(vi.mocked(bridge.current!.chatMode).mock.calls.length).toBeGreaterThan(reads);
    });
    expect(result.current.mode).toBe('ask');
  });
});
