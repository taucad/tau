import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectCreationLocationState } from '#hooks/use-project-creation-location.js';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';

const mockCreateProject = vi.fn();
const mockPresentLocationError = vi.fn(() => false);
const mockRefresh = vi.fn(async () => undefined);
let locationState: ProjectCreationLocationState;

vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({ createProject: mockCreateProject }),
}));
vi.mock('#hooks/use-kernel.js', () => ({
  useKernel: () => ({ kernel: 'openscad', newProjectKernel: 'openscad', setKernel: vi.fn() }),
}));
let enterOptions: { readonly enabled?: boolean | (() => boolean) } | undefined;
vi.mock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: (_combo: unknown, _callback: unknown, options?: typeof enterOptions) => {
    enterOptions = options;
    return { formattedKeyCombination: '↵' };
  },
}));
vi.mock('#hooks/use-project-creation-location.js', () => ({
  useProjectCreationLocation: () => locationState,
}));
vi.mock('#hooks/use-project-creation-location-error.js', () => ({
  useProjectCreationLocationError: () => mockPresentLocationError,
}));
vi.mock('#components/filesystem/workspace-selector.js', () => ({
  WorkspaceSelector: ({ state }: { readonly state: ProjectCreationLocationState }) => (
    <div data-testid='location-picker'>{state.phase === 'ready' ? state.value.kind : 'loading'}</div>
  ),
}));
vi.mock('@taucad/ui-kit/icons/svg-icon', () => ({ SvgIcon: () => null }));

const { default: ProjectsNew } = await import('#routes/projects_.new/route.js');
const { defaultWideFrameHint, phoneOpeningSnapPoint, readPhoneFrameHint, readWideFrameHint } =
  await import('#lib/frame-hint.js');

beforeEach(() => {
  /* The frame hint lives in the document's storage: each row starts with none. */
  localStorage.clear();
});

const homeOnlyState = (): ProjectCreationLocationState => ({
  phase: 'ready',
  hasWebAccessCapability: false,
  shouldShowPicker: false,
  value: { kind: 'home' },
  options: [{ location: { kind: 'home' }, status: 'ready', label: 'Home', detail: 'in this browser' }],
  canCreate: true,
});

const workspaceState = (): ProjectCreationLocationState => ({
  phase: 'ready',
  hasWebAccessCapability: true,
  shouldShowPicker: true,
  value: { kind: 'workspace', workspaceId: testWorkspaceId('workshop') },
  selectedOption: {
    location: { kind: 'workspace', workspaceId: testWorkspaceId('workshop') },
    status: 'connected',
    label: 'Workshop',
    detail: 'on your disk',
  },
  options: [],
  canCreate: true,
  select: vi.fn(),
  connectWorkspace: vi.fn(async () => undefined),
  selectedWorkspaceRecovery: undefined,
  refresh: mockRefresh,
});

const renderRoute = (): void => {
  render(
    <MemoryRouter>
      <ProjectsNew />
    </MemoryRouter>,
  );
};

describe('/projects/new creation location', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    locationState = homeOnlyState();
    mockCreateProject.mockResolvedValue({ slugs: { workspaceSlug: 'home', projectSlug: 'bracket' } });
  });

  it('adopts name and description typed before hydration into the creation request', async () => {
    const content = (
      <MemoryRouter>
        <ProjectsNew />
      </MemoryRouter>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(content);
    document.body.append(container);
    const name = container.querySelector<HTMLInputElement>('#project-name');
    const description = container.querySelector<HTMLInputElement>('#project-description');
    if (!name || !description) {
      throw new Error('Server form fields are missing');
    }
    name.value = 'Early bracket';
    description.value = 'Early description';
    name.focus();
    name.setSelectionRange(3, 6);
    const onRecoverableError = vi.fn();
    const root = hydrateRoot(container, content, { onRecoverableError });
    try {
      await waitFor(() => {
        expect(within(container).getByRole('button', { name: /Create Project/ })).toBeEnabled();
      });
      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(container.querySelector('#project-name')).toBe(name);
      expect(name).toHaveValue('Early bracket');
      expect(description).toHaveValue('Early description');
      expect(name).toHaveFocus();
      expect([name.selectionStart, name.selectionEnd]).toEqual([3, 6]);
      const create = within(container).getByRole('button', { name: /Create Project/ });
      expect(create).toBeEnabled();
      await userEvent.click(create);
      expect(mockCreateProject.mock.calls[0]?.[0]?.project).toMatchObject({
        name: 'Early bracket',
        description: 'Early description',
      });
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('renders static Home and creates there when folder access is unavailable', async () => {
    renderRoute();

    expect(screen.getByText('Home in this browser')).toBeInTheDocument();
    expect(screen.queryByTestId('location-picker')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Project Name *'), 'Bracket');
    await userEvent.click(screen.getByRole('button', { name: /Create Project/ }));

    expect(mockCreateProject.mock.calls[0]?.[0]?.location).toEqual({ kind: 'home' });
  });

  it('leaves Enter to the Description for a newline and creates on Enter from any other field', async () => {
    renderRoute();

    const isEnterEnabled = (): boolean =>
      typeof enterOptions?.enabled === 'function' ? enterOptions.enabled() : (enterOptions?.enabled ?? true);
    await userEvent.click(screen.getByLabelText('Description (optional)'));
    expect(isEnterEnabled()).toBe(false);
    await userEvent.click(screen.getByLabelText('Project Name *'));
    expect(isEnterEnabled()).toBe(true);
  });

  it('opens the new project in the desktop Workbench and on the phone chat, never the phone Editor (WB-10, T8)', async () => {
    renderRoute();

    await userEvent.type(screen.getByLabelText('Project Name *'), 'Bracket');
    await userEvent.click(screen.getByRole('button', { name: /Create Project/ }));

    expect(mockCreateProject.mock.calls[0]?.[0]?.editorState).toEqual({
      panelState: {
        desktopLayout: { workbenchOpen: true, compactAuxiliary: 'workbench' },
        mobileActiveTab: 'chat',
      },
    });
  });

  /* QA: the workspace frame drew the remembered-or-default lanes (the chat lane and its composer box at a compact
   * width) while the new project opens on the Workbench lane, so a draft typed in the frame's chat lane vanished with
   * the lane at the hand-over. The frame draws the lanes the project opens with. */
  it('hands the workspace frame the lanes the new project opens with', async () => {
    renderRoute();

    await userEvent.type(screen.getByLabelText('Project Name *'), 'Bracket');
    await userEvent.click(screen.getByRole('button', { name: /Create Project/ }));

    await waitFor(() => {
      expect(readWideFrameHint('home/bracket')).toEqual({
        ...defaultWideFrameHint,
        workbenchOpen: true,
        compactAuxiliary: 'workbench',
      });
    });
  });

  /* Staging QA 2026-11-27: with no phone hint the phone frame draws the default (the model, the sheet closed), so the
   * chat sheet and its composer appeared only when the live workspace did, 4 to 5 s after Create. The new project
   * opens on Chat, so the frame draws the chat sheet from its first paint. */
  it('hands the phone frame the chat sheet the new project opens on', async () => {
    renderRoute();

    await userEvent.type(screen.getByLabelText('Project Name *'), 'Bracket');
    await userEvent.click(screen.getByRole('button', { name: /Create Project/ }));

    await waitFor(() => {
      expect(readPhoneFrameHint('home/bracket')).toEqual({ tab: 'chat', snap: phoneOpeningSnapPoint('chat') });
    });
  });

  it('uses the same controlled workspace selection and refreshes it after a typed failure', async () => {
    const error = new Error('disconnected');
    locationState = workspaceState();
    mockCreateProject.mockRejectedValue(error);
    mockPresentLocationError.mockReturnValue(true);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderRoute();

    expect(screen.getByTestId('location-picker')).toHaveTextContent('workspace');
    await userEvent.type(screen.getByLabelText('Project Name *'), 'Bracket');
    await userEvent.click(screen.getByRole('button', { name: /Create Project/ }));

    expect(mockCreateProject.mock.calls[0]?.[0]?.location).toEqual({
      kind: 'workspace',
      workspaceId: testWorkspaceId('workshop'),
    });
    expect(mockPresentLocationError).toHaveBeenCalledWith(error);
    expect(mockRefresh).toHaveBeenCalledOnce();
  });
});

describe('/projects/new kernel list', () => {
  beforeEach(() => {
    locationState = homeOnlyState();
  });

  it('keeps kernel ids free for the icon sprite so every kernel icon resolves', async () => {
    const { availableKernelConfigurations } = await import('#constants/available-kernel-configurations.js');
    renderRoute();

    // `<SvgIcon id='replicad'>` renders `<use href='#replicad'>`; a page element with that id shadows the sprite symbol.
    for (const option of availableKernelConfigurations()) {
      expect(document.querySelector(`[id="${option.id}"]`)).toBeNull();
    }
  });
});
