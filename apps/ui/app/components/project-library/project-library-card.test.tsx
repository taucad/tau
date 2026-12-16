import { projectIdSchema } from '@taucad/types';
import { act, render, screen } from '@testing-library/react';
import type { RenderResult } from '@testing-library/react';
import { createContext, useContext, useState } from 'react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProjectLibraryCard } from '#components/project-library/project-library.js';
import type { ProjectActions } from '#components/project-library/project-library.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { createProjectListItemFixture } from '@taucad/project-library/runtime/project-library.fixture';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';

const routerContent = createContext<React.ReactNode>(null);

function RouterContent(): React.ReactNode {
  return useContext(routerContent);
}

function TestRouter({
  children,
  initialEntries = ['/projects'],
}: React.PropsWithChildren<{ readonly initialEntries?: string[] }>): React.JSX.Element {
  const [router] = useState(() => createMemoryRouter([{ path: '*', Component: RouterContent }], { initialEntries }));
  return (
    <routerContent.Provider value={children}>
      <RouterProvider router={router} />
    </routerContent.Provider>
  );
}

const mockProject: ProjectListItem = createProjectListItemFixture({
  projectId: projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa'),
  name: 'Library Preview Demo',
  description: 'Test project',
  assets: { main: { entryPath: 'main.scad' } },
  locator: { backend: 'indexeddb', storageRootKey: 'indexeddb:tau-', relativeDirectory: 'library' },
  slugs: { workspaceSlug: 'home', projectSlug: 'library' },
});

const mockActions: ProjectActions = {
  handleDelete: vi.fn(),
  handlePermanentlyDelete: vi.fn(),
  handleDuplicate: vi.fn(async () => undefined),
  handleRename: vi.fn(async () => undefined),
  handleRestore: vi.fn(),
};

vi.mock('#hooks/chat-session-store-provider.js', () => ({
  useChatSessionStore: () => ({ getProjectClosePlan: vi.fn() }),
}));
vi.mock('#hooks/use-sidebar-status.js', () => ({
  useProjectSidebarRow: () => undefined,
  useSidebarCommands: () => ({ closeProject: vi.fn() }),
}));

vi.mock('#hooks/use-file-manager.js', () => {
  // Stable like the provider's memoized value: thumbnails are observed per record client and watch.
  const missing = Object.assign(new Error('not found'), { code: 'ENOENT' });
  const fileManager = {
    client: { readFile: vi.fn().mockRejectedValue(missing) },
    recordFiles: { readFile: vi.fn().mockRejectedValue(missing) },
    watchRecordFile: () => ({
      ready: Promise.resolve(),
      closed: new Promise<never>(() => {
        // Never closes.
      }),
      dispose: () => undefined,
    }),
    contentService: undefined,
  };
  return { useFileManager: () => fileManager };
});

function LocationProbe(): React.JSX.Element {
  const location = useLocation();
  return <output data-testid='location'>{location.pathname}</output>;
}

function renderCard(
  properties: {
    readonly project?: ProjectListItem;
  } = {},
): RenderResult {
  const { project = mockProject } = properties;
  return render(
    <TestRouter initialEntries={['/projects']}>
      <TooltipProvider>
        <ProjectLibraryCard project={project} actions={mockActions} />
      </TooltipProvider>
      <LocationProbe />
    </TestRouter>,
  );
}

describe('ProjectLibraryCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should show opening activity until local navigation settles and ignore repeated opens', async () => {
    const ready = Promise.withResolvers<void>();
    const loader = vi.fn(async () => ready.promise);
    const router = createMemoryRouter(
      [
        {
          path: '/projects',
          element: (
            <TooltipProvider>
              <ProjectLibraryCard project={mockProject} actions={mockActions} />
            </TooltipProvider>
          ),
        },
        { path: '/w/home/library', loader, element: <h1>Opened project</h1> },
      ],
      { initialEntries: ['/projects'] },
    );
    render(<RouterProvider router={router} />);
    try {
      await userEvent.click(screen.getByRole('link', { name: 'Open Library Preview Demo' }));
      const opening = screen.getByRole('link', { name: 'Opening… Library Preview Demo', busy: true });
      // The visible label stays Open while it opens (no layout shift); only the arrow becomes the spinner.
      expect(screen.queryByText('Opening…')).not.toBeInTheDocument();
      expect(screen.getByText('Open')).toBeVisible();
      await userEvent.click(opening);
      expect(loader).toHaveBeenCalledOnce();
      await act(async () => {
        ready.resolve();
        await ready.promise;
      });
      expect(await screen.findByRole('heading', { name: 'Opened project' })).toBeVisible();
    } finally {
      ready.resolve();
      router.dispose();
    }
  });

  it('should focus and select the inline name from Rename, save with Enter, and cancel with Escape', async () => {
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Library Preview Demo' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = await screen.findByRole('textbox', { name: 'Project name' });
    expect(input).toHaveFocus();
    expect(input).toHaveValue(mockProject.name);
    expect(input).toHaveProperty('selectionStart', 0);
    expect(input).toHaveProperty('selectionEnd', mockProject.name.length);
    await userEvent.keyboard('Renamed project{Enter}');
    expect(mockActions.handleRename).toHaveBeenCalledExactlyOnceWith(mockProject.id, 'Renamed project');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/projects');

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Library Preview Demo' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    await userEvent.keyboard('Discarded{Escape}');
    expect(mockActions.handleRename).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: mockProject.name })).toBeVisible();
  });

  it('should render the static thumbnail, the Open link and no live preview', async () => {
    renderCard();

    expect(await screen.findByLabelText('No saved preview')).toBeInTheDocument();
    expect(screen.getAllByRole('link')).toHaveLength(1);
    const cardLink = screen.getByRole('link', { name: 'Open Library Preview Demo' });
    expect(cardLink).toHaveAttribute('href', '/w/home/library');
    expect(cardLink.parentElement).toHaveClass('hover:border-foreground/30');
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.queryByText('Test project')).not.toBeInTheDocument();
    expect(screen.queryByText('Mechanical')).not.toBeInTheDocument();
  });

  /* OP8, OP57: no Preview and no selection control on a grid card; its ⋯ takes the card surface (36px, filled under a
     coarse pointer) and names its menu; the title stays plain text. */
  it('should draw no Preview or selection control and give its ⋯ the card surface', () => {
    renderCard();

    expect(screen.queryByRole('button', { name: 'Preview model' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    const actions = screen.getByRole('button', { name: 'Actions for Library Preview Demo' });
    expect(actions).toHaveAttribute('aria-haspopup', 'menu');
    expect(actions).toHaveAttribute('aria-expanded', 'false');
    expect(actions).toHaveClass('max-md:size-(--control-size)', 'max-md:shape-round', 'pointer-coarse:bg-muted');
    // 36px reaching 4px at phone width, 32px reaching 6px on a touch tablet: 44px either way (Rule 1).
    expect(actions.parentElement).toHaveClass('*:touch-reach-1', 'md:pointer-coarse:*:touch-reach-1.5');
    expect(screen.getByRole('button', { name: mockProject.name })).not.toHaveClass('pointer-coarse:bg-muted');
    // The 28px title of a touch tablet reaches 8px, inside a clip box grown to hold it without moving anything.
    const title = screen.getByRole('button', { name: mockProject.name });
    expect(title.closest('[class*="md:pointer-coarse:touch-reach-y-2"]')).not.toBeNull();
    expect(title.closest('[class*="md:pointer-coarse:py-2"]')).toHaveClass(
      'overflow-hidden',
      'md:pointer-coarse:-my-1',
    );
    expect(screen.getByRole('link', { name: 'Open Library Preview Demo' }).parentElement).not.toHaveClass(
      'ring-3',
      'ring-primary',
    );
  });

  /* C15 (P-g): the "no saved preview" icon says the read settled as absent, so it never stands in while it is pending. */
  it('C15: keeps the media box plain while the thumbnail read is pending, then names the absence', async () => {
    renderCard();

    expect(screen.queryByLabelText('No saved preview')).not.toBeInTheDocument();
    expect(await screen.findByLabelText('No saved preview')).toBeInTheDocument();
  });

  it('shows the Home and project slugs in the location row', () => {
    renderCard();

    const location = screen.getByLabelText('Location: Home in this browser');
    expect(location).toHaveTextContent('home/library');
    expect(location).toHaveClass('w-fit', 'max-w-full');
    expect(location.querySelector('span')).not.toHaveClass('font-mono');
    expect(location.querySelector('svg')).toHaveClass('size-3');
  });

  it('shows the workspace and project slugs for connected folders', () => {
    renderCard({
      project: {
        ...mockProject,
        locator: {
          backend: 'webaccess',
          storageRootKey: `webaccess:${testWorkspaceId('workshop')}`,
          relativeDirectory: 'library',
          workspaceId: testWorkspaceId('workshop'),
        },
        slugs: { workspaceSlug: 'workshop', projectSlug: 'library' },
        workspaceName: 'Workshop',
      },
    });

    const location = screen.getByLabelText('Location: Workshop on your disk');
    expect(location).toHaveTextContent('workshop/library');
    expect(location.querySelector('span')).not.toHaveClass('font-mono');
    expect(location.querySelector('svg')).toHaveClass('size-3');
  });

  it('should keep editing and action controls independent from card navigation', async () => {
    renderCard();

    await userEvent.click(screen.getByRole('button', { name: 'Library Preview Demo' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/projects');

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Library Preview Demo' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/projects');
  });
});
