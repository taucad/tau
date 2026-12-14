import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTauPermissionMode } from '#components/chat/chat-permission-mode-control.js';
import { bypassConfirmation } from '#components/chat/permission-mode-copy.js';
import { testChatId } from '#services/agent-ids.fixture.js';
import type { DesktopPermissions, PermissionMode } from '@taucad/files-ui/filesystem/desktop-permissions';

/* The cmdk list scrolls the active option into view; jsdom has no layout. */
Element.prototype.scrollIntoView = vi.fn();

type State = {
  bridge: DesktopPermissions | undefined;
  execution: Record<string, unknown>;
  chatId: string | undefined;
};
const state = vi.hoisted(() => {
  const initial: State = {
    bridge: undefined,
    execution: { kind: 'tau', model: 'model-1', hostId: 'desktop' },
    chatId: 'chat-1',
  };
  return initial;
});

vi.mock('@taucad/files-ui/filesystem/desktop-permissions', () => ({ desktopPermissions: () => state.bridge }));
vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({ isDesktopTarget: true }));
vi.mock('#lib/agent-host-placement.js', () => ({
  agentPlacementOf: (execution: { hostId?: string }) => (execution.hostId === 'desktop' ? 'desktop' : 'cloud'),
  desktopWorkspaceRoot: async (projectId: string) => `/home/me/Tau/${projectId}`,
}));
vi.mock('#hooks/use-project.js', () => ({ useProject: () => ({ routeKey: 'project-1' }) }));
vi.mock('#hooks/active-chat-provider.js', () => ({
  useChatComposer: () => ({
    execution: { execution: state.execution },
    session: state.chatId === undefined ? undefined : { activeChatId: state.chatId },
  }),
}));
vi.mock('@taucad/ui/components/sonner', () => ({ toast: { error: vi.fn() } }));

let stored: PermissionMode = 'ask';
type ChatRef = Parameters<DesktopPermissions['setChatMode']>[0];
const setChatMode = vi.fn(async (_chat: ChatRef, mode: PermissionMode, _confirmed: boolean) => {
  stored = mode;
  return mode;
});

beforeEach(() => {
  stored = 'ask';
  setChatMode.mockClear();
  state.execution = { kind: 'tau', model: 'model-1', hostId: 'desktop' };
  state.chatId = 'chat-1';
  state.bridge = {
    chatMode: vi.fn(async () => stored),
    setChatMode,
    seedChat: vi.fn(),
    removeChat: vi.fn(),
    defaultMode: vi.fn(),
    setDefaultMode: vi.fn(),
  };
});

const focusEditor = vi.fn();

/** The + menu's Permission view as the hook hands it over: the current mode, then a button per mode. */
function PermissionHarness(): React.JSX.Element | undefined {
  const { permission, confirmation } = useTauPermissionMode(focusEditor);
  return (
    <>
      {permission ? (
        <div role='group' aria-label={`Permission: ${permission.current.name}`}>
          {permission.options.map((option) => (
            <button
              key={option.value}
              type='button'
              onClick={() => {
                permission.select(option.value);
              }}
            >
              {option.name}
            </button>
          ))}
        </div>
      ) : null}
      {confirmation}
    </>
  );
}

let client = new QueryClient();
const renderControl = () => {
  client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <PermissionHarness />
      </TooltipProvider>
    </QueryClientProvider>,
  );
};

describe('useTauPermissionMode (D19, RQ2, A19, OP5)', () => {
  it('names the chat’s mode, read from the host by project folder and chat', async () => {
    renderControl();
    expect(await screen.findByRole('group', { name: 'Permission: Ask' })).toBeInTheDocument();
    expect(state.bridge!.chatMode).toHaveBeenCalledWith({ projectRoot: '/home/me/Tau/project-1', chatId: 'chat-1' });
  });

  it('confirms every switch to Bypass in a focus-trapped dialog, Cancel focused, and Cancel keeps Ask', async () => {
    const user = userEvent.setup();
    renderControl();
    await screen.findByRole('group', { name: 'Permission: Ask' });
    await user.click(screen.getByRole('button', { name: 'Bypass' }));
    const dialog = await screen.findByRole('alertdialog', { name: bypassConfirmation.title });
    expect(dialog).toHaveAccessibleDescription(bypassConfirmation.body);
    expect(screen.getByRole('button', { name: bypassConfirmation.cancel })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: bypassConfirmation.cancel }));
    await waitFor(() => {
      expect(focusEditor).toHaveBeenCalled();
    });
    expect(setChatMode).not.toHaveBeenCalled();
    expect(screen.getByRole('group', { name: 'Permission: Ask' })).toBeInTheDocument();
  });

  it('applies a confirmed Bypass to this chat, announces it and hands focus to the editor', async () => {
    const user = userEvent.setup();
    renderControl();
    await screen.findByRole('group', { name: 'Permission: Ask' });
    await user.click(screen.getByRole('button', { name: 'Bypass' }));
    await user.click(await screen.findByRole('button', { name: bypassConfirmation.confirm }));
    expect(setChatMode).toHaveBeenCalledWith(
      { projectRoot: '/home/me/Tau/project-1', chatId: 'chat-1' },
      'bypass',
      true,
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Permissions for this chat: Bypass');
    expect(await screen.findByRole('group', { name: 'Permission: Bypass' })).toBeInTheDocument();
    await waitFor(() => {
      expect(focusEditor).toHaveBeenCalled();
    });
  });

  it('lowers to Ask without a confirmation', async () => {
    stored = 'bypass';
    const user = userEvent.setup();
    renderControl();
    await screen.findByRole('group', { name: 'Permission: Bypass' });
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(setChatMode).toHaveBeenCalledWith(expect.anything(), 'ask', false);
  });

  it('keeps Ask chosen while a Bypass still saves, and saves the two in order so Ask stands', async () => {
    let release: () => void = () => undefined;
    setChatMode.mockImplementationOnce(async (_chat, mode) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      stored = mode;
      return mode;
    });
    const user = userEvent.setup();
    renderControl();
    await screen.findByRole('group', { name: 'Permission: Ask' });
    await user.click(screen.getByRole('button', { name: 'Bypass' }));
    await user.click(await screen.findByRole('button', { name: bypassConfirmation.confirm }));
    await waitFor(() => {
      expect(setChatMode).toHaveBeenCalledTimes(1);
    });
    /* The query still reads Ask; the pending Bypass is what Ask is compared with. */
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    expect(setChatMode).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => {
      expect(setChatMode.mock.calls.map(([, mode]) => mode)).toEqual(['bypass', 'ask']);
    });
    expect(stored).toBe('ask');
  });

  it('keeps a later Ask after Bypass, Ask, Bypass, where an earlier save finishing must not clear the later Bypass', async () => {
    const holds: Array<() => void> = [];
    setChatMode.mockImplementation(async (_chat, mode) => {
      if (mode === 'bypass') {
        await new Promise<void>((resolve) => {
          holds.push(resolve);
        });
      }
      stored = mode;
      return mode;
    });
    try {
      const user = userEvent.setup();
      renderControl();
      await screen.findByRole('group', { name: 'Permission: Ask' });
      const confirmBypass = async (): Promise<void> => {
        await user.click(screen.getByRole('button', { name: 'Bypass' }));
        await user.click(await screen.findByRole('button', { name: bypassConfirmation.confirm }));
      };
      await confirmBypass();
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      await confirmBypass();
      /* The first Bypass and the Ask save; the second Bypass is still saving. */
      holds.shift()?.();
      await waitFor(() => {
        expect(setChatMode.mock.calls.map(([, mode]) => mode)).toEqual(['bypass', 'ask', 'bypass']);
      });
      /* Ask again, while that Bypass saves: it is compared with the Bypass, so it is kept. */
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      holds.shift()?.();
      await waitFor(() => {
        expect(setChatMode.mock.calls.map(([, mode]) => mode)).toEqual(['bypass', 'ask', 'bypass', 'ask']);
      });
      await waitFor(() => {
        expect(stored).toBe('ask');
      });
    } finally {
      setChatMode.mockImplementation(async (_chat, mode) => {
        stored = mode;
        return mode;
      });
    }
  });

  it('keeps a pending change to its own chat, so another chat’s Ask and Bypass are never skipped', async () => {
    const modes = new Map<string, PermissionMode>([
      ['chat-1', 'bypass'],
      ['chat-2', 'bypass'],
    ]);
    let release: () => void = () => undefined;
    const bridge: DesktopPermissions = {
      ...state.bridge!,
      chatMode: vi.fn(async ({ chatId }: ChatRef) => modes.get(chatId) ?? 'ask'),
    };
    state.bridge = bridge;
    const firstChat = testChatId('chat-1');
    setChatMode.mockImplementation(async ({ chatId }, mode) => {
      if (chatId === firstChat) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      modes.set(chatId, mode);
      return mode;
    });
    try {
      const user = userEvent.setup();
      const view = renderControl();
      await screen.findByRole('group', { name: 'Permission: Bypass' });
      /* Chat 1 saves Ask and stays pending. */
      await user.click(screen.getByRole('button', { name: 'Ask' }));

      state.chatId = 'chat-2';
      view.rerender(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <PermissionHarness />
          </TooltipProvider>
        </QueryClientProvider>,
      );
      await screen.findByRole('group', { name: 'Permission: Bypass' });
      /* Chat 2 is in Bypass: Ask saves for it after chat 1's change, not compared with chat 1's pending Ask. */
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      release();
      await waitFor(() => {
        expect(setChatMode.mock.calls.map(([chat, mode]) => `${chat.chatId}:${mode}`)).toEqual([
          'chat-1:ask',
          'chat-2:ask',
        ]);
      });
    } finally {
      setChatMode.mockImplementation(async (_chat, mode) => {
        stored = mode;
        return mode;
      });
    }
  });

  describe('when the composer moves to another chat', () => {
    const modes = new Map<string, PermissionMode>();
    let holds: Array<() => void> = [];
    const switchTo = (chatId: string, view: ReturnType<typeof renderControl>): void => {
      state.chatId = chatId;
      view.rerender(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <PermissionHarness />
          </TooltipProvider>
        </QueryClientProvider>,
      );
    };

    beforeEach(() => {
      modes.clear();
      modes.set('chat-1', 'ask');
      modes.set('chat-2', 'ask');
      holds = [];
      const bridge: DesktopPermissions = {
        ...state.bridge!,
        chatMode: vi.fn(async ({ chatId }: ChatRef) => modes.get(chatId) ?? 'ask'),
      };
      state.bridge = bridge;
      /* Every save waits until the test releases it. */
      setChatMode.mockImplementation(async ({ chatId }, mode) => {
        await new Promise<void>((resolve) => {
          holds.push(resolve);
        });
        modes.set(chatId, mode);
        return mode;
      });
    });

    afterEach(() => {
      setChatMode.mockImplementation(async (_chat, mode) => {
        stored = mode;
        return mode;
      });
    });

    it('saves a queued change for the chat it was asked for, and announces nothing in the other chat', async () => {
      const user = userEvent.setup();
      const view = renderControl();
      await screen.findByRole('group', { name: 'Permission: Ask' });
      await user.click(screen.getByRole('button', { name: 'Bypass' }));
      await user.click(await screen.findByRole('button', { name: bypassConfirmation.confirm }));
      await waitFor(() => {
        expect(holds).toHaveLength(1);
      });
      /* Ask for chat 1 queues behind its Bypass, which is still saving. */
      await user.click(screen.getByRole('button', { name: 'Ask' }));

      switchTo('chat-2', view);
      await screen.findByRole('group', { name: 'Permission: Ask' });
      holds.shift()?.();
      await waitFor(() => {
        expect(holds).toHaveLength(1);
      });
      holds.shift()?.();
      await waitFor(() => {
        expect(setChatMode.mock.calls.map(([chat, mode, confirmed]) => `${chat.chatId}:${mode}:${confirmed}`)).toEqual([
          'chat-1:bypass:true',
          'chat-1:ask:false',
        ]);
      });
      await waitFor(() => {
        expect(modes.get('chat-1')).toBe('ask');
      });
      expect(modes.get('chat-2')).toBe('ask');
      expect(screen.getByRole('status')).toHaveTextContent('');
    });

    it('dismisses a Bypass confirmation opened for another chat, so it can never apply there', async () => {
      const user = userEvent.setup();
      const view = renderControl();
      await screen.findByRole('group', { name: 'Permission: Ask' });
      await user.click(screen.getByRole('button', { name: 'Bypass' }));
      await screen.findByRole('alertdialog');

      switchTo('chat-2', view);
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).toBeNull();
      });
      switchTo('chat-1', view);
      await screen.findByRole('group', { name: 'Permission: Ask' });
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(setChatMode).not.toHaveBeenCalled();
    });
  });

  it('has no mode for an external agent, a cloud run, before the chat exists, or off desktop', async () => {
    const cases: Array<() => void> = [
      () => {
        state.execution = { kind: 'acp', agentId: 'codex', hostId: 'desktop' };
      },
      () => {
        state.execution = { kind: 'tau', model: 'model-1', hostId: 'cloud-1' };
      },
      () => {
        state.chatId = undefined;
      },
      () => {
        state.bridge = undefined;
      },
    ];
    for (const arrange of cases) {
      state.execution = { kind: 'tau', model: 'model-1', hostId: 'desktop' };
      state.chatId = 'chat-1';
      arrange();
      const { unmount } = renderControl();
      // oxlint-disable-next-line no-await-in-loop -- one case at a time.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
      expect(screen.queryByRole('group')).not.toBeInTheDocument();
      unmount();
    }
  });
});
