import { render, screen, waitFor, within } from '@testing-library/react';
import type * as ReactRouter from 'react-router';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceSelector } from '#components/filesystem/workspace-selector.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type { ProjectCreationLocationState } from '#hooks/use-project-creation-location.js';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';

const nativeNavigation = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactRouter>()),
  useNavigate: () => nativeNavigation.navigate,
}));

const homeOnly: ProjectCreationLocationState = {
  phase: 'ready',
  hasWebAccessCapability: false,
  shouldShowPicker: false,
  value: { kind: 'home' },
  options: [{ location: { kind: 'home' }, status: 'ready', label: 'Home', detail: 'in this browser' }],
  canCreate: true,
};

type CapableReadyState = Extract<ProjectCreationLocationState, { phase: 'ready'; hasWebAccessCapability: true }>;

const readyState = (overrides: Partial<CapableReadyState> = {}): CapableReadyState => ({
  phase: 'ready',
  hasWebAccessCapability: true,
  shouldShowPicker: true,
  value: { kind: 'home' },
  selectedOption: { location: { kind: 'home' }, status: 'ready', label: 'Home', detail: 'in this browser' },
  options: [
    { location: { kind: 'home' }, status: 'ready', label: 'Home', detail: 'in this browser' },
    {
      location: { kind: 'workspace', workspaceId: testWorkspaceId('workshop') },
      status: 'connected',
      label: 'A very long workshop folder name',
      detail: 'on your disk',
    },
  ],
  canCreate: true,
  select: vi.fn(),
  connectWorkspace: vi.fn(async () => undefined),
  selectedWorkspaceRecovery: undefined,
  refresh: vi.fn(async () => undefined),
  ...overrides,
});

const renderPicker = (
  state: CapableReadyState,
  properties: Partial<React.ComponentProps<typeof WorkspaceSelector>> = {},
): void => {
  render(
    <TooltipProvider>
      <WorkspaceSelector state={state} variant='toolbar' {...properties} />
    </TooltipProvider>,
  );
};

const renderPickerWithResult = (state: CapableReadyState): ReturnType<typeof render> =>
  render(
    <TooltipProvider>
      <WorkspaceSelector state={state} variant='toolbar' />
    </TooltipProvider>,
  );

beforeAll(() => {
  globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('WorkspaceSelector', () => {
  /* The chip remembers what it showed (R8) in localStorage behind the preference store's in-memory cache. Clear
   * both, the cache as another tab's `clear()` would, so no test reads another's location in any order. */
  beforeEach(() => {
    globalThis.localStorage.clear();
    globalThis.dispatchEvent(new StorageEvent('storage', { key: null }));
  });

  it('mounts no interactive location UI without capability', () => {
    const { container } = render(<WorkspaceSelector state={homeOnly} variant='toolbar' />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText('Create in')).not.toBeInTheDocument();
  });

  const loadingState: ProjectCreationLocationState = {
    phase: 'loading',
    hasWebAccessCapability: true,
    shouldShowPicker: true,
    options: [],
    canCreate: false,
  };

  /* R8: while the locations load the chip already reads the remembered location, with its own glyph and
   * finish, so arriving data changes neither its text nor its width. It is inert until then. */
  it.each(['toolbar', 'field'] as const)(
    'draws the remembered %s chip, inert, while capable state loads',
    (variant) => {
      globalThis.localStorage.clear();
      const { container, unmount } = render(<WorkspaceSelector state={loadingState} variant={variant} />);
      expect(screen.queryByText('Loading locations…')).not.toBeInTheDocument();
      const pending = container.querySelector('button')!;
      expect(pending).toHaveTextContent('Home');
      expect(pending.closest('[inert]')).not.toBeNull();
      const pendingMarkup = pending.outerHTML;
      unmount();

      render(
        <TooltipProvider>
          <WorkspaceSelector state={readyState()} variant={variant} />
        </TooltipProvider>,
      );
      const ready = screen.getByRole('button', { name: 'Create in Home' });
      /* The same element, apart from the popover wiring the ready chip gains. */
      const settled = ready.cloneNode(true) as HTMLElement;
      const pendingButton = document.createElement('div');
      pendingButton.innerHTML = pendingMarkup;
      delete (pendingButton.firstElementChild as HTMLElement).dataset['slot'];
      for (const attribute of [
        'aria-haspopup',
        'aria-expanded',
        'aria-controls',
        'data-state',
        'data-slot',
        'data-tooltip-trigger',
      ]) {
        settled.removeAttribute(attribute);
      }
      expect(settled.outerHTML).toBe(pendingButton.innerHTML);
    },
  );

  it('remembers the shown location and draws it on the next load', async () => {
    globalThis.localStorage.clear();
    const workshop = readyState({
      value: { kind: 'workspace', workspaceId: testWorkspaceId('workshop') },
      selectedOption: {
        location: { kind: 'workspace', workspaceId: testWorkspaceId('workshop') },
        status: 'connected',
        label: 'Workshop',
        detail: 'on your disk',
      },
    });
    const { unmount } = renderPickerWithResult(workshop);
    expect(screen.getByRole('button', { name: 'Create in Workshop' })).toBeInTheDocument();
    unmount();

    const { container } = render(<WorkspaceSelector state={loadingState} variant='toolbar' />);
    await waitFor(() => {
      expect(container.querySelector('button')).toHaveTextContent('Workshop');
    });
    globalThis.localStorage.clear();
  });

  it('settles when two selectors show different locations', () => {
    globalThis.localStorage.clear();
    /* A connect lands in one composer's state before another's; each chip remembers what it shows once. */
    const workshop = readyState({
      value: { kind: 'workspace', workspaceId: testWorkspaceId('workshop') },
      selectedOption: {
        location: { kind: 'workspace', workspaceId: testWorkspaceId('workshop') },
        status: 'connected',
        label: 'Workshop',
        detail: 'on your disk',
      },
    });
    render(
      <TooltipProvider>
        <WorkspaceSelector state={readyState()} variant='toolbar' />
        <WorkspaceSelector state={workshop} variant='toolbar' />
      </TooltipProvider>,
    );
    expect(screen.getByRole('button', { name: 'Create in Home' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create in Workshop' })).toBeInTheDocument();
    globalThis.localStorage.clear();
  });

  it('matches the composer’s ghost pill and explains the storage choice', async () => {
    const user = userEvent.setup();
    renderPicker(readyState());

    const trigger = screen.getByRole('button', { name: 'Create in Home' });
    expect(trigger).toHaveClass('h-7', 'rounded-full');
    expect(trigger).not.toHaveClass('border');
    expect(trigger).not.toHaveClass('bg-background');
    /* Glyph first at the bar's 16 px, its label the first to leave when the bar needs room (D6). */
    expect(trigger.querySelector('svg')).toHaveClass('size-4');
    expect(trigger.querySelector('span')).toHaveClass('group-data-[hide-kernel]/bar:hidden');
    expect(trigger).toHaveTextContent('Home');
    expect(trigger).not.toHaveTextContent('in this browser');
    expect(trigger.querySelector('[title]')).toBeNull();

    await user.hover(trigger);
    const tooltipCopy = await screen.findAllByText(
      'Home uses browser storage, which can be cleared. Select to change location.',
    );
    expect(tooltipCopy[0]).toBeVisible();
  });

  it('explains Home as a folder on your computer in the desktop app', async () => {
    vi.stubEnv('TAU_TARGET', 'desktop');
    try {
      const user = userEvent.setup();
      renderPicker(readyState());
      await user.hover(screen.getByRole('button', { name: 'Create in Home' }));

      const tooltipCopy = await screen.findAllByText(
        'Home keeps projects in a folder on your computer. Select to change location.',
      );
      expect(tooltipCopy[0]).toBeVisible();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('explains direct disk storage without repeating the trigger label', async () => {
    const user = userEvent.setup();
    const base = readyState();
    const selectedOption = base.options[1]!;
    renderPicker(
      readyState({
        value: selectedOption.location,
        selectedOption,
      }),
    );

    const trigger = screen.getByRole('button', {
      name: 'Create in A very long workshop folder name',
    });
    expect(trigger).not.toHaveTextContent('on your disk');
    await user.hover(trigger);
    const tooltipCopy = await screen.findAllByText(
      'Projects are saved directly to this folder on your disk. Select to change location.',
    );
    expect(tooltipCopy[0]).toBeVisible();
  });

  it('draws the field as a field trigger: copy beside the icon, the chevron at the right edge (Rule 4)', () => {
    render(<WorkspaceSelector state={readyState()} variant='field' />);

    const trigger = screen.getByRole('button', { name: 'Create in Home' });
    expect(trigger).toHaveAttribute('data-slot', 'field-trigger');
    expect(trigger).toHaveClass('border', 'bg-(--field-fill)', 'shadow-xs', 'rounded-field');
    expect(screen.getByText('Home').parentElement).toHaveClass('min-w-0', 'flex-1');
    expect(trigger).not.toHaveTextContent('in this browser');
    expect(trigger.lastElementChild).toHaveClass('lucide-chevron-down');
  });

  it('uses compact single-line options without search for a short list', async () => {
    const user = userEvent.setup();
    renderPicker(readyState());

    await user.click(screen.getByRole('button', { name: 'Create in Home' }));

    expect(screen.queryByPlaceholderText('Search locations…')).not.toBeInTheDocument();
    expect(screen.getByText('Create in')).toBeVisible();
    // The locations, apart from the actions after them in groups of their own.
    const options = within(screen.getByRole('group', { name: 'Create in' })).getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent('Home');
    expect(options[0]).toHaveTextContent('in this browser');
    expect(options[1]).toHaveTextContent('A very long workshop folder name');
    expect(options[1]).toHaveTextContent('on your disk');
    expect(options[0]).not.toHaveTextContent('·');
    expect(options[1]).not.toHaveTextContent('·');
    expect(screen.getByText('in this browser')).toHaveClass('text-xs');
    expect(screen.getByText('on your disk')).toHaveClass('text-xs');
    expect(options[0]!.querySelector('[title]')).toBeNull();
    expect(options[1]!.querySelector('[title]')).toBeNull();
    expect(options[0]!.querySelector('[aria-label="Selected location"]')).toBeInTheDocument();
    expect(options[1]!.querySelector('[aria-label="Selected location"]')).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Connect a folder…' })).toBeVisible();
    expect(screen.getByRole('option', { name: 'Manage locations…' })).toBeVisible();
  });

  /* OP91: the shared 'auto' threshold, search only above 8 searchable entries (it was its own `>= 5`). */
  it.each([
    [8, false],
    [9, true],
  ] as const)('handles %s locations with search enabled=%s', async (optionCount, enabled) => {
    const user = userEvent.setup();
    const base = readyState();
    const options: CapableReadyState['options'] = [
      base.options[0]!,
      ...Array.from({ length: optionCount - 1 }, (_, index): CapableReadyState['options'][number] => ({
        location: { kind: 'workspace', workspaceId: testWorkspaceId(`w${index + 1}`) },
        status: 'connected',
        label: `Workspace ${index + 1}`,
        detail: 'on your disk',
      })),
    ];
    renderPicker(readyState({ options }));

    await user.click(screen.getByRole('button', { name: 'Create in Home' }));

    if (enabled) {
      expect(screen.getByPlaceholderText('Search locations…')).toBeVisible();
    } else {
      expect(screen.queryByPlaceholderText('Search locations…')).not.toBeInTheDocument();
    }
  });

  it('closes and completes a connected selection', async () => {
    const user = userEvent.setup();
    const state = readyState();
    const onSelectionComplete = vi.fn();
    renderPicker(state, { onSelectionComplete });

    await user.click(screen.getByRole('button', { name: 'Create in Home' }));
    await user.click(screen.getByRole('option', { name: /A very long workshop folder name/u }));

    expect(state.select).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: testWorkspaceId('workshop') });
    expect(onSelectionComplete).toHaveBeenCalledOnce();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('keeps an unavailable selection open for its exact recovery action', async () => {
    const user = userEvent.setup();
    const onSelectionComplete = vi.fn();
    const permissionOption: CapableReadyState['options'][number] = {
      location: { kind: 'workspace', workspaceId: testWorkspaceId('permission') },
      status: 'permission',
      label: 'Permission folder',
      detail: 'on your disk',
    };
    const state = readyState({ options: [...readyState().options, permissionOption] });
    renderPicker(state, { onSelectionComplete });

    await user.click(screen.getByRole('button', { name: 'Create in Home' }));
    await user.click(screen.getByRole('option', { name: /Permission folder/u }));

    expect(state.select).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: testWorkspaceId('permission') });
    expect(onSelectionComplete).not.toHaveBeenCalled();
    expect(screen.getByText('Create in')).toBeVisible();
  });

  it('runs only the selected unavailable location recovery from its action', async () => {
    const user = userEvent.setup();
    const run = vi.fn(async () => undefined);
    const onSelectionComplete = vi.fn();
    const selected: CapableReadyState['selectedOption'] = {
      location: { kind: 'workspace', workspaceId: testWorkspaceId('workshop') },
      status: 'permission',
      label: 'Workshop',
      detail: 'on your disk',
    };
    render(
      <WorkspaceSelector
        state={readyState({
          value: selected.location,
          selectedOption: selected,
          options: [readyState().options[0]!, selected],
          canCreate: false,
          selectedWorkspaceRecovery: { kind: 'grant', run },
        })}
        variant='field'
        onSelectionComplete={onSelectionComplete}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Create in Workshop' }));
    await user.click(screen.getByRole('option', { name: 'Grant access' }));

    await waitFor(() => {
      expect(run).toHaveBeenCalledOnce();
    });
    expect(screen.queryByRole('button', { name: 'Reconnect folder' })).not.toBeInTheDocument();
    expect(onSelectionComplete).toHaveBeenCalledOnce();
  });

  it('preserves action callbacks and safe location management', async () => {
    const user = userEvent.setup();
    const state = readyState();
    const onSelectionComplete = vi.fn();
    const open = vi.spyOn(globalThis.window, 'open').mockReturnValue(null);
    renderPicker(state, { onSelectionComplete });

    const trigger = screen.getByRole('button', { name: 'Create in Home' });
    await user.click(trigger);
    await user.click(screen.getByRole('option', { name: 'Connect a folder…' }));
    await waitFor(() => {
      expect(state.connectWorkspace).toHaveBeenCalledOnce();
    });
    expect(onSelectionComplete).toHaveBeenCalledOnce();

    await user.click(trigger);
    await user.click(screen.getByRole('option', { name: 'Manage locations…' }));
    expect(open).toHaveBeenCalledWith('/files', '_blank', 'noopener,noreferrer');
    expect(onSelectionComplete).toHaveBeenCalledTimes(2);
  });

  it('restores focus after desktop cancellation', async () => {
    const user = userEvent.setup();
    const onRequestFocus = vi.fn();
    render(
      <TooltipProvider>
        <WorkspaceSelector state={readyState()} variant='toolbar' onRequestFocus={onRequestFocus} />
      </TooltipProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Create in Home' }));
    await user.keyboard('{Escape}');
    expect(onRequestFocus).toHaveBeenCalledOnce();
  });
});

it('opens Manage locations inside the desktop window', async () => {
  vi.stubEnv('TAU_TARGET', 'desktop');
  const user = userEvent.setup();
  try {
    renderPicker(readyState());
    await user.click(screen.getByRole('button', { name: 'Create in Home' }));
    await user.click(screen.getByRole('option', { name: 'Manage locations…' }));
    expect(nativeNavigation.navigate).toHaveBeenCalledWith('/files');
  } finally {
    vi.unstubAllEnvs();
  }
});
