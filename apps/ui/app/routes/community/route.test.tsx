import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type * as ProjectExamplesModule from '#constants/project-examples.js';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { featuredCommunityLocator } from '#constants/community-locators.js';
import CadCommunity, { meta } from '#routes/community/route.js';

/* A gallery of 25 so the standard page size (20) leaves a second page: 21 Replicad
   examples led by the featured one, then 4 JSCAD examples. */
vi.mock('#constants/project-examples.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ProjectExamplesModule>();
  const template = actual.galleryProjects[0];
  if (!template) {
    throw new Error('Expected a curated Community project');
  }
  const galleryProjects = Array.from({ length: 25 }, (_, index) => {
    const kernel = index < 21 ? 'replicad' : 'jscad';
    const locator = index === 0 ? featuredCommunityLocator : `${kernel}.example-${index}`;
    return {
      ...template,
      locator,
      kernel,
      id: `example-${index}`,
      name: index === 0 ? 'Featured Quadcopter' : `Example ${index}`,
      description: index === 3 ? 'A worm gear drive' : 'A curated example',
      tags: [],
    };
  });
  return { ...actual, galleryProjects };
});

vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({ createProject: vi.fn() }),
}));

vi.mock('#hooks/use-project-creation-location-error.js', () => ({
  useProjectCreationLocationError: () => vi.fn(() => false),
}));

vi.mock('#hooks/use-cad-preview.js', () => ({
  CadPreviewProvider: ({ children }: { readonly children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('#components/cad-preview.js', () => ({
  CadPreviewViewer: () => <div data-testid='cad-preview-viewer' />,
}));

function LocationProbe(): React.JSX.Element {
  const location = useLocation();
  return <div data-testid='location'>{`${location.pathname}${location.search}`}</div>;
}

/** The community route under a data router, with the location probe beside it on every path. */
const communityRouter = (entry: string): ReturnType<typeof createMemoryRouter> =>
  createMemoryRouter(
    [
      {
        element: (
          <>
            <Outlet />
            <LocationProbe />
          </>
        ),
        children: [
          { path: '/community', element: <CadCommunity /> },
          { path: '*', element: null },
        ],
      },
    ],
    { initialEntries: [entry] },
  );

function renderCommunity(entry = '/community'): void {
  render(
    <KeyboardProvider>
      <TooltipProvider>
        <RouterProvider router={communityRouter(entry)} />
      </TooltipProvider>
    </KeyboardProvider>,
  );
}

/** Opens the Filter control unless it is open, and returns its Kernel group. */
const openKernelFilter = async (): Promise<HTMLElement> => {
  const filter = screen.getByRole('button', { name: 'Filter' });
  if (filter.getAttribute('aria-expanded') !== 'true') {
    fireEvent.click(filter);
  }
  const list = await screen.findByRole('listbox');
  return within(list).getByRole('group', { name: 'Kernel' });
};

/** Picks a kernel from the Filter control by the start of its label. */
const pickKernel = async (name: string): Promise<void> => {
  const kernels = await openKernelFilter();
  fireEvent.click(within(kernels).getByRole('option', { name: new RegExp(`^${name}`, 'u') }));
};

/** The kernel the Filter control checks. */
const checkedKernel = async (): Promise<string | undefined> => {
  const kernels = await openKernelFilter();
  return within(kernels)
    .getAllByRole('option')
    .find((option) => within(option).queryByLabelText('Selected') !== null)
    ?.textContent.trim();
};

const cardNames = (): string[] =>
  within(screen.getByRole('list'))
    .getAllByRole('heading', { level: 2 })
    .map((heading) => heading.textContent);

describe('Community route', () => {
  beforeEach(() => {
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('should keep a pre-hydration search and synchronize its URL filter', async () => {
    /* The server and the client each render their own router, as a served page does. */
    const content = (router: ReturnType<typeof createMemoryRouter>): React.JSX.Element => (
      <KeyboardProvider>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </KeyboardProvider>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(content(communityRouter('/community')));
    document.body.append(container);
    const input = within(container).getByRole<HTMLInputElement>('searchbox', { name: 'Search examples' });
    input.value = 'zz-early-no-match';
    input.focus();
    input.setSelectionRange(3, 7);
    const onRecoverableError = vi.fn();
    const root = hydrateRoot(container, content(communityRouter('/community')), { onRecoverableError });
    try {
      await waitFor(() => {
        expect(within(container).getByTestId('location')).toHaveTextContent('q=zz-early-no-match');
      });
      expect(input).toHaveValue('zz-early-no-match');
      expect(input).toHaveFocus();
      expect([input.selectionStart, input.selectionEnd]).toEqual([3, 7]);
      expect(within(container).queryByRole('listitem')).not.toBeInTheDocument();
      expect(onRecoverableError).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('should name the document and describe the gallery', () => {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- mirrors the environment variable's name.
    const root = { id: 'root', loaderData: { env: { TAU_FRONTEND_URL: 'https://tau.new' } } };
    const tags = meta({ matches: [root] } as unknown as Parameters<typeof meta>[0]);

    expect(tags).toContainEqual({ title: 'Community · Tau' });
    expect(tags).toContainEqual(expect.objectContaining({ name: 'description' }));
    expect(tags).toContainEqual({
      property: 'og:image',
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- Vitest's asymmetric matcher is typed `any`.
      content: expect.stringMatching(/^https:\/\/tau\.new\/share-cards\/community\.jpg\?v=/u),
    });
  });

  it('should lead the unfiltered first page with the featured card, a status and the kernel filter', async () => {
    renderCommunity();

    expect(screen.getByRole('heading', { level: 1, name: 'Community' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('25 examples');
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
    expect(screen.getAllByRole('listitem')[0]).toHaveClass('col-span-2', 'lg:row-span-2');
    expect(screen.getByText('Featured')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Featured Quadcopter' })).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search examples' })).toHaveAttribute(
      'placeholder',
      'Search examples…',
    );
    expect(screen.getByRole('link', { name: 'New project' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
    /* No segmented row: the kernels are a list behind the Filter control beside search. */
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();

    const kernels = await openKernelFilter();
    expect(
      within(kernels)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['All kernels25', 'Replicad21', 'JSCAD4']);
    expect(await checkedKernel()).toBe('All kernels25');
  });

  it('should page 20 then the rest and drop the featured span after the first page', async () => {
    renderCommunity();

    await userEvent.click(screen.getByRole('button', { name: 'Go to next page' }));

    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(cardNames()).toEqual(['Example 20', 'Example 21', 'Example 22', 'Example 23', 'Example 24']);
    expect(screen.queryByText('Featured')).not.toBeInTheDocument();
  });

  it('should write the kernel and query to the URL, show a match status and restart at page one', async () => {
    renderCommunity();
    await userEvent.click(screen.getByRole('button', { name: 'Go to next page' }));

    await pickKernel('Replicad');

    expect(screen.getByTestId('location')).toHaveTextContent('/community?kernel=replicad');
    expect(screen.getByRole('status')).toHaveTextContent('21 of 25 match');
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
    expect(screen.queryByText('Featured')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')[0]).not.toHaveClass('col-span-2');

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search examples' }), 'worm');

    expect(screen.getByTestId('location')).toHaveTextContent('/community?kernel=replicad&q=worm');
    expect(screen.getByRole('status')).toHaveTextContent('1 of 25 match');
    expect(cardNames()).toEqual(['Example 3']);

    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));

    expect(screen.getByTestId('location')).toMatchTextContent(/^\/community$/u);
    expect(screen.getByRole('status')).toHaveTextContent('25 examples');
  });

  it('should reproduce the view from a shared URL and ignore a kernel without examples', async () => {
    renderCommunity('/community?kernel=jscad&q=example');

    expect(await checkedKernel()).toMatch(/^JSCAD/u);
    expect(screen.getByRole('searchbox', { name: 'Search examples' })).toHaveValue('example');
    expect(screen.getByRole('status')).toHaveTextContent('4 of 25 match');
  });

  it('should read an unknown kernel as every kernel', async () => {
    renderCommunity('/community?kernel=zoo');

    expect(await checkedKernel()).toMatch(/^All kernels/u);
    expect(screen.getByRole('status')).toHaveTextContent('25 examples');
  });

  it('should show a no-match state whose action clears every filter', async () => {
    renderCommunity('/community?q=zzzz&kernel=jscad');

    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'No examples match “zzzz”' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

    expect(screen.getByTestId('location')).toMatchTextContent(/^\/community$/u);
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
  });

  it('should focus the search field on /', async () => {
    renderCommunity();

    await userEvent.keyboard('/');

    expect(screen.getByRole('searchbox', { name: 'Search examples' })).toHaveFocus();
  });

  describe('card anchors', () => {
    beforeEach(() => {
      Element.prototype.scrollIntoView = vi.fn();
    });

    it('should open the page holding #<locator>, scroll the card into view and focus its link', async () => {
      renderCommunity('/community#jscad.example-22');

      expect(screen.getAllByRole('listitem')).toHaveLength(5);
      const link = screen.getByRole('link', { name: 'Open Example 22' });
      await waitFor(() => {
        expect(link).toHaveFocus();
      });
      expect(screen.getAllByRole('listitem').find((item) => item.id === 'jscad.example-22')).toContainElement(link);
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    });

    it('should count the page after filters', async () => {
      renderCommunity('/community?kernel=jscad#jscad.example-22');

      expect(screen.getAllByRole('listitem')).toHaveLength(4);
      await waitFor(() => {
        expect(screen.getByRole('link', { name: 'Open Example 22' })).toHaveFocus();
      });
    });

    it('should stay on the first page for a locator the filters exclude', () => {
      renderCommunity('/community?kernel=jscad#replicad.example-5');

      expect(screen.getAllByRole('listitem')).toHaveLength(4);
      expect(screen.queryByRole('link', { name: 'Open Example 5' })).not.toBeInTheDocument();
    });
  });
});
