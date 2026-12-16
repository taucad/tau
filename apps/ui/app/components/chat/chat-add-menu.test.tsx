// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { entitlementsFromTier } from '@taucad/billing';
import { Drawer, DrawerContent, DrawerTitle } from '@taucad/ui/components/drawer';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import { Hand, ShieldAlert } from 'lucide-react';
import type { KernelPreference } from '@taucad/types/constants';
import { availableKernelConfigurations } from '#constants/available-kernel-configurations.js';
import type { ProjectCreationLocationState } from '#hooks/use-project-creation-location.js';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';

/*
 * The composer's + menu, "Add context" (OP32), on its real combobox: the actions at the top level, then the kernel
 * (Auto-first, blueprint D8; featured kernels with the rest behind More kernels, OP63), Home's location and the
 * chat's permission mode (OP5, OP38) as views of their own, every row reachable from the keyboard. Its search is the
 * picker's `'auto'` default (R3-3, OP102).
 */

const composer = vi.hoisted(() => ({ preference: 'auto' as KernelPreference, setActivePreference: vi.fn() }));
vi.mock('#hooks/active-chat-provider.js', () => ({
  useChatComposer: () => ({
    kernel: { preference: composer.preference, setActivePreference: composer.setActivePreference },
  }),
}));
const flags = vi.hoisted(() => ({ zooCloudDispatch: false }));
vi.mock('#flags/use-feature.js', () => ({
  useFeature: (flag: string) => flag === 'zooCloudDispatch' && flags.zooCloudDispatch,
}));
vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({ desktopBridge: () => undefined }));
const toastInfo = vi.hoisted(() => vi.fn());
vi.mock('@taucad/ui/components/sonner', () => ({ toast: { info: toastInfo } }));
vi.mock('@taucad/billing/hooks/use-entitlements', () => ({ useEntitlements: () => entitlementsFromTier('pro') }));
vi.mock('#hooks/use-settings-dialog.js', () => ({
  useSettingsDialog: () => ({ isOpen: false, section: 'general', open: vi.fn(), close: vi.fn() }),
}));
vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('#hooks/use-cookie.js', () => ({ useCookie: (_name: string, initial: unknown) => [initial, vi.fn()] }));

const { ChatAddMenu } = await import('#components/chat/chat-add-menu.js');

const workshop = { kind: 'workspace', workspaceId: testWorkspaceId('workshop') } as const;
const location = (): ProjectCreationLocationState => ({
  phase: 'ready',
  hasWebAccessCapability: true,
  shouldShowPicker: true,
  value: { kind: 'home' },
  selectedOption: { location: { kind: 'home' }, status: 'ready', label: 'Home', detail: 'on your computer' },
  options: [
    { location: { kind: 'home' }, status: 'ready', label: 'Home', detail: 'on your computer' },
    { location: workshop, status: 'connected', label: 'Workshop', detail: 'on your disk' },
  ],
  canCreate: true,
  select: vi.fn(),
  connectWorkspace: vi.fn(async () => undefined),
  selectedWorkspaceRecovery: undefined,
  refresh: vi.fn(async () => undefined),
});

beforeAll(() => {
  globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  vi.clearAllMocks();
  composer.preference = 'auto';
  flags.zooCloudDispatch = false;
  vi.stubGlobal(
    'matchMedia',
    (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const handlers = {
  handleAtButtonClick: vi.fn(),
  handleFileSelect: vi.fn(),
  handleCameraSelect: vi.fn(),
  focusEditor: vi.fn(),
};

const permission = {
  current: { value: 'ask', name: 'Ask', icon: Hand },
  options: [
    { value: 'ask', name: 'Ask', description: 'Asks first.', icon: Hand },
    {
      value: 'bypass',
      name: 'Bypass approvals',
      description: 'Grants without asking.',
      icon: ShieldAlert,
      tone: 'text-warning',
    },
  ],
  select: vi.fn((value: string): 'applied' | 'confirming' => (value === 'bypass' ? 'confirming' : 'applied')),
};

const open = async (
  creationLocation?: ProjectCreationLocationState,
  { isMobile = false, withPermission = false }: { readonly isMobile?: boolean; readonly withPermission?: boolean } = {},
) => {
  const user = userEvent.setup();
  render(
    <ResponsiveSurfaceProvider isMobile={isMobile} container={undefined}>
      <TooltipProvider>
        <ChatAddMenu
          enableContextActions
          enableKernelSelector
          isAttachmentSupported
          {...(creationLocation === undefined ? {} : { creationLocation })}
          {...(withPermission ? { permission } : {})}
          {...handlers}
        />
      </TooltipProvider>
    </ResponsiveSurfaceProvider>,
  );
  /* Keyboard only: focus + and open it with Enter. */
  act(() => {
    screen.getByRole('button', { name: 'Add context' }).focus();
  });
  await user.keyboard('{Enter}');
  await screen.findByRole('dialog');
  return user;
};

const options = (): string[] =>
  within(screen.getByRole('listbox'))
    .getAllByRole('option')
    .map((option) => option.textContent);

const openView = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  await user.click(screen.getByRole('option', { name }));
  await waitFor(() => {
    expect(screen.getByRole('option', { name: /^Back to/u })).toBeInTheDocument();
  });
};

/** The kernels the web host features, and the rest (kernel-picker-layout, OP63). */
const featured = ['Replicad', 'OpenSCAD', 'PicoVoxel', 'tscircuit'];

describe('ChatAddMenu', () => {
  it('lists the actions, then the kernel and the location with what each is set to', async () => {
    await open(location());
    expect(options()).toEqual(['Attach image or PDF', 'Add context@', 'KernelAuto', 'LocationHome']);
  });

  it('offers no location where the composer creates nothing', async () => {
    await open();
    expect(options()).toEqual(['Attach image or PDF', 'Add context@', 'KernelAuto']);
  });

  it('attaches and adds context through the composer, which then owns focus', async () => {
    const user = await open();
    await user.click(screen.getByRole('option', { name: /Attach image or PDF/u }));
    expect(handlers.handleFileSelect).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(handlers.focusEditor).not.toHaveBeenCalled();
  });

  it('hands focus back to the composer on a dismissal after an action owned it', async () => {
    const user = await open();
    await user.click(screen.getByRole('option', { name: /Attach image or PDF/u }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Add context' }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(handlers.focusEditor).toHaveBeenCalledOnce();
    });
  });

  it('keeps the attach row, disabled with its reason, for a model that cannot read files (F14)', async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <ChatAddMenu enableContextActions={false} enableKernelSelector isAttachmentSupported={false} {...handlers} />
      </TooltipProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Add context' }));
    const attach = await screen.findByRole('option', { name: /Attach image or PDF/u });
    expect(attach).toHaveAttribute('aria-disabled', 'true');
    expect(attach).toHaveTextContent("This model can't read images or PDFs");
    expect(screen.queryByRole('option', { name: /Add context/u })).toBeNull();
  });

  it('is named "Add context" in its tooltip and its menu, never "Add", and is a round card control (OP32, I6, Rule 1)', async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <ChatAddMenu enableContextActions enableKernelSelector isAttachmentSupported {...handlers} />
      </TooltipProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
    const trigger = screen.getByRole('button', { name: 'Add context' });
    expect(trigger).toHaveClass('touch-target', 'shape-round', 'pointer-coarse:bg-muted');
    await user.hover(trigger);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toBe('Add context');
  });

  it('lists the featured kernels, Auto first, then More kernels, and routes a pick through the chat preference (OP63)', async () => {
    const user = await open();
    await openView(user, /^Kernel/u);
    expect(options()).toEqual([
      'Back',
      expect.stringMatching(/^Auto/u),
      ...featured.map((name): unknown => expect.stringMatching(new RegExp(`^${name}`, 'u'))),
      'More kernels',
    ]);
    await user.click(screen.getByRole('option', { name: /^Replicad/u }));
    expect(composer.setActivePreference).toHaveBeenCalledWith('replicad');
    /* The pick closes the menu and hands focus back to the composer, not to +. */
    await waitFor(() => {
      expect(handlers.focusEditor).toHaveBeenCalled();
    });
  });

  it('pushes the rest of the kernels under More kernels, in the same surface, and steps back (OP63, OP19)', async () => {
    const user = await open();
    await openView(user, /^Kernel/u);
    await user.click(screen.getByRole('option', { name: 'More kernels' }));
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Back to Kernel' })).toBeInTheDocument();
    });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    const rows = options().join('\n');
    for (const { name } of availableKernelConfigurations()) {
      expect(rows.includes(name)).toBe(!featured.includes(name));
    }
    await user.click(screen.getByRole('option', { name: 'Back to Kernel' }));
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'More kernels' })).toBeInTheDocument();
    });
  });

  it('searches every level from the top, and lists a kernel under the view it lives in (R3-3, OP94, OP102)', async () => {
    const user = await open();
    /* 3 actions and the kernels across both levels: above 8, so the popover has its inline field. */
    const search = screen.getByRole('combobox');
    await user.type(search, 'manifold');
    const group = screen.getByRole('option', { name: /^Manifold/u }).closest('[cmdk-group]');
    expect(group).toMatchTextContent(/^More kernels/u);
    await user.keyboard('{Enter}');
    expect(composer.setActivePreference).toHaveBeenCalledWith('manifold');
  });

  it('searches on the Kernel view, whose 14 kernels are above 8, and on More kernels, whose 9 are too (OP102, OP92 (2))', async () => {
    const user = await open();
    await openView(user, /^Kernel/u);
    expect(screen.getByRole('combobox')).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'More kernels' }));
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Back to Kernel' })).toBeInTheDocument();
    });
    expect(screen.getByRole('combobox')).toBeInTheDocument();
  });

  it('shows the permission mode behind the shield, opens its view and sets it (OP5, OP38)', async () => {
    const user = await open(undefined, { withPermission: true });
    const row = screen.getByRole('option', { name: /^Permission/u });
    expect(row).toHaveTextContent('PermissionAsk');
    expect(row.querySelector('svg')).toHaveClass('lucide-shield');
    await openView(user, /^Permission/u);
    expect(options()).toEqual(['Back', 'AskAsks first.', 'Bypass approvalsGrants without asking.']);
    await user.click(screen.getByRole('option', { name: /^Bypass/u }));
    expect(permission.select).toHaveBeenCalledWith('bypass');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    /* A confirmation took focus: the menu hands none to the editor. */
    expect(handlers.focusEditor).not.toHaveBeenCalled();
  });

  it('finds a permission mode from the top level by the name its row shows', async () => {
    const user = await open(undefined, { withPermission: true });
    /* A word of the displayed name that the value `bypass` lacks, so only the row's keywords can match it. */
    await user.type(screen.getByRole('combobox'), 'approvals');
    const group = screen.getByRole('group', { name: 'Permission' });
    expect(within(group).getByRole('option', { name: /^Bypass/u })).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(permission.select).toHaveBeenCalledWith('bypass');
  });

  it('opens on a phone as a sheet titled "Add context", with Camera first and the header magnifier (OP32, OP64, OP91)', async () => {
    await open(undefined, { isMobile: true });
    expect(screen.getByRole('heading', { name: 'Add context' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(options().slice(0, 3)).toEqual(['Camera', 'Attach image or PDF', 'Add context@']);
    /* Clicks, not pointer sequences, inside the sheet: vaul reads drag geometry jsdom does not lay out. */
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => {
      expect(screen.getByRole('combobox')).toHaveFocus();
    });
    fireEvent.click(screen.getByRole('option', { name: 'Camera' }));
    expect(handlers.handleCameraSelect).toHaveBeenCalledOnce();
  });

  it('offers no Camera from md up (OP64)', async () => {
    await open();
    expect(options()).not.toContain('Camera');
  });

  it('explains a kernel that cannot run here, keeps the menu open and chooses nothing', async () => {
    const user = await open();
    await openView(user, /^Kernel/u);
    await user.click(screen.getByRole('option', { name: 'More kernels' }));
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Back to Kernel' })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('option', { name: /^Zoo/u }));
    expect(composer.setActivePreference).not.toHaveBeenCalled();
    expect(toastInfo).toHaveBeenCalledWith(expect.stringMatching(/ is not available here$/u), {
      description: expect.stringContaining('not open yet') as string,
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('offers Zoo once its cloud engine opens', async () => {
    flags.zooCloudDispatch = true;
    const user = await open();
    await openView(user, /^Kernel/u);
    await user.click(screen.getByRole('option', { name: 'More kernels' }));
    expect(screen.getByRole('option', { name: /^Zoo/u }).textContent).not.toContain('Unavailable');
  });

  it('chooses where the project is saved, with the folder actions under it', async () => {
    const state = location();
    const user = await open(state);
    await openView(user, /^Location/u);
    expect(options()).toEqual([
      'Back',
      'Homeon your computer',
      'Workshopon your disk',
      'Connect a folder…',
      'Manage locations…',
    ]);
    await user.click(screen.getByRole('option', { name: /^Workshop/u }));
    expect(state.phase === 'ready' && state.shouldShowPicker ? state.select : undefined).toHaveBeenCalledWith(workshop);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(handlers.focusEditor).toHaveBeenCalled();
  });
});

describe('ChatAddMenu in the chat drawer on a phone (OP19)', () => {
  /* The chat pane is a docked drawer: + pushes "Add context" as a page inside it. A tap on iOS focuses no button. */
  const openPage = async (): Promise<HTMLElement> => {
    if (!screen.queryByRole('button', { name: 'Add context' })) {
      render(
        <ResponsiveSurfaceProvider isMobile container={undefined}>
          <TooltipProvider>
            <Drawer open>
              <DrawerContent placement='docked' aria-describedby={undefined}>
                <DrawerTitle>Chat</DrawerTitle>
                <ChatAddMenu enableContextActions enableKernelSelector isAttachmentSupported {...handlers} />
              </DrawerContent>
            </Drawer>
          </TooltipProvider>
        </ResponsiveSurfaceProvider>,
      );
    }
    const plus = screen.getByRole('button', { name: 'Add context' });
    act(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    fireEvent.click(plus);
    await screen.findByRole('region', { name: 'Add context' });
    expect(plus).not.toHaveFocus();
    return plus;
  };

  const expectFocusBackOnPlus = async (plus: HTMLElement): Promise<void> => {
    await waitFor(() => {
      expect(screen.queryByRole('region')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(plus).toHaveFocus();
    });
  };

  it('returns focus to + however its page closes: Back, Escape, a view then Back, and a choice', async () => {
    let plus = await openPage();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await expectFocusBackOnPlus(plus);

    plus = await openPage();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await expectFocusBackOnPlus(plus);

    plus = await openPage();
    fireEvent.click(screen.getByRole('option', { name: /^Kernel/u }));
    await screen.findByRole('region', { name: 'Kernel' });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Add context' }));
    await screen.findByRole('region', { name: 'Add context' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await expectFocusBackOnPlus(plus);

    plus = await openPage();
    fireEvent.click(screen.getByRole('option', { name: /^Kernel/u }));
    await screen.findByRole('region', { name: 'Kernel' });
    fireEvent.click(screen.getByRole('option', { name: /^Replicad/u }));
    expect(composer.setActivePreference).toHaveBeenCalledWith('replicad');
    await expectFocusBackOnPlus(plus);

    /* The editor under the page is not focused: + is (and a phone's keyboard stays down). */
    expect(handlers.focusEditor).not.toHaveBeenCalled();
  });

  it('leaves focus with the editor when its row types @ there', async () => {
    await openPage();
    const editor = document.createElement('div');
    editor.tabIndex = -1;
    editor.setAttribute('aria-label', 'Editor');
    screen.getByRole('button', { name: 'Add context' }).after(editor);
    /* The editor takes focus a frame later, as Tiptap's focus does. */
    handlers.handleAtButtonClick.mockImplementationOnce(() => {
      requestAnimationFrame(() => {
        editor.focus();
      });
    });
    fireEvent.click(screen.getByRole('option', { name: /^Add context/u }));
    expect(handlers.handleAtButtonClick).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(screen.queryByRole('region')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(editor).toHaveFocus();
    });
  });
});
