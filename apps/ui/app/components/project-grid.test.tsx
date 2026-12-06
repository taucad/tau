import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuiltinProjectCardModel } from '#constants/project-examples.js';
import { warehouseProjects } from '#constants/warehouse-parts.js';
import { loadBuiltinProjectFiles } from '#constants/project-examples.js';
import { CommunityProjectGrid } from '#components/project-grid.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';

const { createProjectMock, presentLocationErrorMock, toastMock } = vi.hoisted(() => ({
  createProjectMock: vi.fn(),
  presentLocationErrorMock: vi.fn(() => false),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('@taucad/ui/components/sonner', () => ({ toast: toastMock }));

vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({ createProject: createProjectMock }),
}));

vi.mock('#hooks/use-project-creation-location-error.js', () => ({
  useProjectCreationLocationError: () => presentLocationErrorMock,
}));

vi.mock('#hooks/use-project-file-url.js', () => ({
  useThumbnailSource: () => '/community-thumbnail.png',
}));

const mainFile = 'main.ts';
const files = {
  [mainFile]: { content: new TextEncoder().encode('export default {};') },
  'tau.json': { content: new TextEncoder().encode('{"name":"Community Demo"}') },
};

const project: BuiltinProjectCardModel = {
  locator: 'replicad.community-demo',
  kernel: 'replicad',
  id: 'community-project',
  name: 'Community Demo',
  description: 'Description retained for Remix payload only',
  tags: ['community'],
  thumbnail: '/thumbnail.png',
  assets: { main: { entryPath: mainFile } },
  fileAssets: [
    { path: mainFile, load: async () => files[mainFile].content },
    { path: 'tau.json', load: async () => files['tau.json'].content },
  ],
};

function LocationProbe(): React.JSX.Element {
  const location = useLocation();
  return <output data-testid='location'>{location.pathname}</output>;
}

const secondProject: BuiltinProjectCardModel = {
  ...project,
  locator: 'openscad.second-demo',
  kernel: 'openscad',
  id: 'second-project',
  name: 'Second Demo',
};

function renderGrid(properties: Partial<React.ComponentProps<typeof CommunityProjectGrid>> = {}): void {
  render(
    <MemoryRouter initialEntries={['/community']}>
      <TooltipProvider>
        <CommunityProjectGrid projects={[project]} {...properties} />
      </TooltipProvider>
      <LocationProbe />
    </MemoryRouter>,
  );
}

describe('CommunityProjectGrid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const path = url.endsWith('tau.json') ? 'tau.json' : mainFile;
        return new Response(files[path].content);
      }),
    );
    presentLocationErrorMock.mockReturnValue(false);
    createProjectMock.mockResolvedValue({
      id: 'remixed-project',
      slugs: { workspaceSlug: 'tau-workspace', projectSlug: 'remixed-project' },
    });
  });

  it('should remix a warehouse part with all editable assets into Home', async () => {
    const part = warehouseProjects[0];
    if (!part) {
      throw new Error('Expected a warehouse part');
    }
    const expectedFiles = await loadBuiltinProjectFiles({ project: part });
    renderGrid({ projects: [part] });
    expect(createProjectMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: `Remix ${part.name}` }));
    await waitFor(() => {
      expect(createProjectMock).toHaveBeenCalledExactlyOnceWith({
        project: {
          name: `${part.name} (fork)`,
          description: part.description,
          tags: [...part.tags],
          assets: part.assets,
        },
        files: expectedFiles,
        location: { kind: 'home' },
      });
    });
  });

  it('should render a list of cards named by an Open link, an h2 title and the kernel only', () => {
    renderGrid();

    expect(screen.getByRole('list')).toHaveClass('grid', 'grid-flow-dense');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    const cardLink = screen.getByRole('link', { name: 'Open Community Demo' });
    expect(cardLink).toHaveAttribute('href', '/s/builtin~replicad.community-demo');
    expect(cardLink.parentElement).toHaveClass('hover:border-foreground/30');
    expect(screen.getByRole('heading', { level: 2, name: 'Community Demo' })).toBeInTheDocument();
    expect(screen.getByText('Replicad')).toBeInTheDocument();
    expect(screen.queryByText('Tau Team')).not.toBeInTheDocument();
    expect(screen.queryByText('Featured')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remix Community Demo' })).toBeInTheDocument();
    expect(screen.queryByText('Description retained for Remix payload only')).not.toBeInTheDocument();
  });

  it('should span the featured card over two columns with a badge and its description', () => {
    renderGrid({ projects: [project, secondProject], featuredLocator: project.locator });

    const [featured, plain] = screen.getAllByRole('listitem');
    expect(featured).toHaveClass('col-span-2', 'lg:row-span-2');
    expect(plain).not.toHaveClass('col-span-2');
    expect(screen.getByText('Featured')).toBeInTheDocument();
    expect(screen.getByText('Description retained for Remix payload only')).toBeInTheDocument();
    expect(screen.getByText('OpenSCAD')).toBeInTheDocument();
  });

  it('should draw only the featured card with its thinner-edged featured thumbnail', () => {
    const withFeaturedThumbnail = { featuredThumbnail: '/thumbnail-featured.png' };
    renderGrid({
      projects: [
        { ...project, ...withFeaturedThumbnail },
        { ...secondProject, ...withFeaturedThumbnail },
      ],
      featuredLocator: project.locator,
    });

    const [featured, plain] = screen.getAllByRole('listitem');
    expect(featured?.querySelector('img')).toHaveAttribute('src', '/thumbnail-featured.png');
    expect(plain?.querySelector('img')).toHaveAttribute('src', '/thumbnail.png');
  });

  it('should cap the landing strip at its limit', () => {
    renderGrid({ projects: [project, secondProject], limit: 1 });

    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'Open Second Demo' })).not.toBeInTheDocument();
  });

  it('should draw no Preview control and take a corner concentric with its 12px-inset Remix (OP8)', () => {
    renderGrid();

    expect(screen.queryByRole('button', { name: 'Preview model' })).not.toBeInTheDocument();
    const card = screen.getByRole('link', { name: 'Open Community Demo' }).parentElement!;
    expect(card).toHaveClass('[--card-control-inset:0.75rem]');
    expect(card).not.toHaveClass('[--card-control-inset:1rem]');
  });

  it('should Remix straight into Home with no location dialog, fork suffix and toast', async () => {
    renderGrid();

    await userEvent.click(screen.getByRole('button', { name: 'Remix Community Demo' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    expect(createProjectMock).toHaveBeenCalledWith({
      project: {
        name: 'Community Demo (fork)',
        description: 'Description retained for Remix payload only',
        tags: ['community'],
        assets: project.assets,
      },
      files,
      location: { kind: 'home' },
    });
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/w/tau-workspace/remixed-project');
    });
    expect(toastMock.success).toHaveBeenCalledWith('Remixed to your projects', { description: 'Community Demo' });
  });

  it('should re-enable Remix and stay on the page after a creation-location failure', async () => {
    const error = new Error('disconnected');
    createProjectMock.mockRejectedValue(error);
    presentLocationErrorMock.mockReturnValue(true);
    renderGrid();

    await userEvent.click(screen.getByRole('button', { name: 'Remix Community Demo' }));

    await waitFor(() => {
      expect(presentLocationErrorMock).toHaveBeenCalledWith(error);
    });
    expect(screen.getByRole('button', { name: 'Remix Community Demo' })).toBeEnabled();
    expect(screen.getByTestId('location')).toHaveTextContent('/community');
  });

  it('should name the example when a remix fails for another reason', async () => {
    createProjectMock.mockRejectedValue(new Error('quota exceeded'));
    renderGrid();

    await userEvent.click(screen.getByRole('button', { name: 'Remix Community Demo' }));

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith('Could not remix Community Demo', { description: 'quota exceeded' });
    });
  });
});
