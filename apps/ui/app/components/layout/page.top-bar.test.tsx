// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import userEvent from '@testing-library/user-event';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router';
import type { RouteObject } from 'react-router';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import type { Handle } from '#types/matches.types.js';

/*
 * D11/W9: the phone top bar is read from the matched routes' handles, so this
 * renders the real `Page`, `useTypedMatches`, sidebar trigger and router. Only
 * the shell's unrelated owners (sidebar content, settings, palette, auth) are stubbed.
 */
const viewport = vi.hoisted(() => ({ isMobile: true }));

vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => viewport.isMobile }));
vi.mock('#hooks/use-cookie.js', async () => {
  const React = await import('react');
  return {
    useCookie: <Value,>(_name: string, defaultValue: Value) => React.useState(defaultValue),
  };
});
vi.mock('#hooks/use-resolved-auth.js', () => ({ useResolvedAuth: () => 'authed' }));
vi.mock('#flags/use-feature.js', () => ({ useFeatureFlags: () => ({}), useFeature: () => false }));
vi.mock('#hooks/use-settings-dialog.js', () => ({ useSettingsDialog: () => ({ open: vi.fn() }) }));
vi.mock('#components/layout/app-sidebar.js', () => ({ AppSidebar: () => <aside>Sidebar</aside> }));
vi.mock('#components/layout/desktop-titlebar-controls.js', () => ({
  DesktopTitlebarControls: () => null,
  TitlebarNavigation: () => null,
}));
vi.mock('#components/layout/command-palette.js', () => ({
  CommandPaletteProvider: ({ children }: { readonly children: ReactNode }): ReactNode => children,
  RouteCommandPaletteItems: () => null,
}));
vi.mock('#components/settings/settings-dialog.js', () => ({ SettingsDialog: () => null }));

const { Page } = await import('#components/layout/page.js');
const { PageHeader } = await import('#components/layout/page-header.js');
const { NewProjectLink } = await import('#components/project-library/new-project-link.js');
// The real route modules: `/projects` contributes the bar's New project, `/parts` its turned-off state.
const projectsRoute = await import('#routes/projects_/route.js');
const partsRoute = await import('#routes/parts/route.js');

const projectsHandle: Handle = {
  title: 'Projects',
  actions: () => <button type='button'>Import project</button>,
};
const newProjectHandle: Handle = {
  title: 'New project',
  actions: () => <button type='button'>Create from template</button>,
};

const routes: RouteObject[] = [
  {
    path: '/',
    Component: () => <Page />,
    children: [
      {
        path: 'projects',
        handle: projectsHandle,
        Component: () => (
          <>
            <h1>Projects page</h1>
            <Outlet />
          </>
        ),
        children: [{ path: 'new', handle: newProjectHandle, Component: () => <p>New project form</p> }],
      },
      {
        // `/projects` with its real handle; the content stands in for `ProjectLibrary`'s title row.
        path: 'library',
        handle: projectsRoute.handle,
        Component: () => (
          <>
            <PageHeader title='Projects' action={<NewProjectLink isDeferredToPhoneBar />} />
            <Outlet />
          </>
        ),
        children: [{ path: 'new', handle: { title: 'New project' } satisfies Handle, Component: () => null }],
      },
      { path: 'parts', handle: partsRoute.handle, Component: partsRoute.default },
      {
        path: 'community',
        handle: { title: 'Community' } satisfies Handle,
        Component: () => <PageHeader title='Community' count={20} />,
      },
      {
        path: 'trail',
        handle: {
          breadcrumb: () => [
            <a key='alpha' href='/alpha'>
              Alpha
            </a>,
            <a key='beta' href='/trail'>
              Beta
            </a>,
          ],
        } satisfies Handle,
        Component: () => <h1>Trail</h1>,
      },
    ],
  },
];

const app = (router: ReturnType<typeof createMemoryRouter>): React.JSX.Element => (
  <KeyboardProvider>
    <TooltipProvider>
      <RouterProvider router={router} />
    </TooltipProvider>
  </KeyboardProvider>
);

const renderAt = (path: string) => {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const view = render(app(router));
  const header = (): HTMLElement => {
    const element = view.container.querySelector('header');
    if (!element) {
      throw new Error('Page header missing');
    }
    return element;
  };
  return { ...view, router, header };
};

beforeEach(() => {
  viewport.isMobile = true;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Page phone top bar', () => {
  it('shows a back crumb on a nested route that returns to its parent', async () => {
    const user = userEvent.setup();
    const { router, header } = renderAt('/projects/new');

    /* Rule 6: Back is the start slot's one chrome circle, in place of the sidebar toggle. */
    const crumb = within(header()).getByRole('link', { name: 'Back to Projects' });
    expect(crumb).toHaveAttribute('href', '/projects');
    expect(crumb.closest('[data-slot=header-bar-start]')).not.toBeNull();
    expect(crumb).toHaveClass('max-md:size-(--chrome-size)', 'max-md:shape-round');
    expect(header().querySelector('[data-slot=page-phone-bar] [data-slot=sidebar-trigger]')).toBeNull();
    expect(within(header()).getByText('New project')).toHaveAttribute('data-slot', 'page-title');

    await user.click(crumb);

    expect(router.state.location.pathname).toBe('/projects');
    expect(within(header()).queryByRole('link', { name: /^Back to/u })).not.toBeInTheDocument();
    expect(within(header()).getByText('Projects')).toHaveAttribute('data-slot', 'page-title');
  });

  it('shows no crumb on a top-level route, only the trigger and the title', () => {
    const { header } = renderAt('/community');

    expect(within(header()).queryByRole('link', { name: /^Back to/u })).not.toBeInTheDocument();
    const title = within(header()).getByText('Community');
    expect(title).toHaveAttribute('data-slot', 'page-title');
    expect(title.closest('[data-slot=header-bar-title]')).not.toBeNull();
    // Rule 6: the bar sits on the page's own ground, with no hairline.
    expect(header()).toHaveClass('max-md:border-b-0', 'max-md:bg-transparent');
  });

  it('keeps the phone-only bar title out of the heading outline so the page owns its one h1', () => {
    const { header } = renderAt('/community');

    expect(within(header()).queryByRole('heading')).not.toBeInTheDocument();
    expect(within(header()).getByText('Community').closest('[data-slot=page-phone-bar]')).toHaveClass('md:hidden');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('shows the title once: the page h1 stays in the outline but hides visually below md', () => {
    const { header } = renderAt('/community');

    const heading = screen.getByRole('heading', { level: 1, name: 'Community' });
    expect(heading).toHaveClass('max-md:sr-only');
    const barTitle = within(header()).getByText('Community');
    expect(barTitle.closest('[data-slot=page-phone-bar]')).toHaveClass('md:hidden');
    // One title for assistive tech: the bar's copy is hidden from it, the h1 names the page.
    expect(barTitle).toHaveAttribute('aria-hidden', 'true');
    const exposedTitles = screen
      .getAllByText('Community')
      .filter((element) => element.closest('[aria-hidden="true"]') === null);
    expect(exposedTitles).toEqual([heading]);
  });

  it('hides the collection count on phones with the heading the bar repeats, never from md up', () => {
    renderAt('/community');

    // Only a phone-prefixed `sr-only` hides it: a count alone on its line names nothing, and the outline keeps it.
    const hidingClasses: string[] = [];
    for (
      let element: Element | undefined = screen.getByText('20');
      element;
      element = element.parentElement ?? undefined
    ) {
      hidingClasses.push(...[...element.classList].filter((token) => /(?:^|:)(?:hidden|sr-only)$/u.test(token)));
    }
    expect(hidingClasses).toEqual(['max-md:sr-only']);
  });

  it('renders one action, from the deepest route that declares one: in the header from md up, as the capsule below', () => {
    const { header, container } = renderAt('/projects/new');

    const headerAction = within(header()).getByRole('button', { name: 'Create from template' });
    expect(headerAction.closest('[data-slot=page-header-action]')?.parentElement).toHaveClass('max-md:hidden');
    const bar = container.querySelector<HTMLElement>('[data-slot=page-action-bar]');
    expect(bar).toHaveClass('md:hidden');
    expect(within(bar!).getByRole('button', { name: 'Create from template' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Import project' })).not.toBeInTheDocument();
  });

  it('moves New project to the bottom trailing capsule and hides the title-row copy below md', () => {
    const { header, container } = renderAt('/library');

    const links = screen.getAllByRole('link', { name: 'New project' });
    expect(links).toHaveLength(2);
    expect(within(header()).queryByRole('link', { name: 'New project' })).not.toBeInTheDocument();
    /* Rule 7: the primary capsule at the bottom trailing edge, 16px in and 16px above the safe area. */
    const bar = container.querySelector<HTMLElement>('[data-slot=page-action-bar]');
    expect(bar).toHaveClass('absolute', 'bottom-0', 'justify-end', 'px-4', 'md:hidden');
    const capsule = within(bar!).getByRole('link', { name: 'New project' });
    expect(capsule).toHaveAttribute('href', '/');
    expect(capsule).toHaveClass('primary-action', 'max-md:h-(--chrome-size)', 'max-md:shape-round');
    const titleRowLink = links.find((link) => !bar!.contains(link));
    expect(titleRowLink).toHaveAttribute('href', '/');
    expect(titleRowLink).toHaveClass('max-md:hidden');
    // The page scrolls its last row clear of the capsule.
    expect(container.querySelector('main > section')?.className).toContain('max-md:pb-[calc(var(--chrome-size)');
  });

  it("does not carry a parent page's action onto a nested titled page", () => {
    const { header, container } = renderAt('/library/new');

    expect(within(header()).getByRole('link', { name: 'Back to Projects' })).toBeInTheDocument();
    expect(within(header()).queryByRole('link', { name: 'New project' })).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot=page-action-bar]')).toBeNull();
  });

  it('keeps the turned-off Parts explanation visible while only its page heading hides', () => {
    renderAt('/parts');

    const heading = screen.getByRole('heading', { level: 1, name: 'Parts' });
    expect(heading).toHaveClass('max-md:sr-only');
    const explanation = screen.getByText('Parts is turned off');
    expect(explanation.closest('.sr-only, [class*="sr-only"]')).toBeNull();
  });

  it("draws the sidebar trigger as the start slot's 44px chrome circle", () => {
    const { header } = renderAt('/community');

    const trigger = header().querySelector('[data-slot=header-bar-start] [data-slot=sidebar-trigger]');
    expect(trigger).toHaveClass('max-md:size-(--chrome-size)', 'max-md:shape-round', 'max-md:border');
  });
});

describe('Page header on wide viewports', () => {
  beforeEach(() => {
    viewport.isMobile = false;
  });

  it('gives a titled route without breadcrumb or action no header and no offset from md up', () => {
    const { container, header } = renderAt('/community');

    expect(header()).toHaveClass('md:hidden');
    expect(header()).not.toHaveClass('border-b');
    expect(container.querySelector('main')).toHaveClass('md:[--header-height:0px]');
    const section = container.querySelector('main > section');
    expect(section).not.toHaveClass('mt-(--header-height)');
    expect(section).toHaveClass('max-md:mt-(--header-height)', 'md:sidebar-closed:pt-9');
  });

  it('keeps New project in the title row and out of the header', () => {
    const { header } = renderAt('/library');

    expect(header()).toHaveClass('md:hidden');
    expect(header()).not.toHaveClass('border-b');
    const titleRowLink = screen.getAllByRole('link', { name: 'New project' }).find((link) => !header().contains(link));
    expect(titleRowLink).toHaveAttribute('href', '/');
    expect(titleRowLink).not.toHaveClass('md:hidden');
  });

  it('keeps the page h1 visible in the desktop build, which has no phone bar', () => {
    const group = (): Element | undefined => screen.getByRole('heading', { level: 1, name: 'Community' });
    vi.stubEnv('TAU_TARGET', 'desktop');
    const { container } = renderAt('/community');
    expect(container.querySelector('[data-slot=page-title]')).not.toBeInTheDocument();
    expect(group()).not.toHaveClass('max-md:sr-only');
  });

  it('keeps the breadcrumb trail, last item below lg and all from lg', () => {
    const { header } = renderAt('/trail');

    expect(header()).toHaveClass('border-b', 'bg-sidebar');
    const trail = within(header()).getByRole('navigation', { name: 'breadcrumb' });
    const items = within(trail).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['Alpha', 'Beta']);
    for (const item of items) {
      expect(item).toHaveClass('hidden', 'last:block', 'lg:block');
    }
    expect(header().querySelector('[data-slot=page-title]')).not.toBeInTheDocument();
  });
});

describe('Page phone top bar in server markup', () => {
  // The server cannot know the viewport: `useIsMobile` is false there and on the first client frame.
  beforeEach(() => {
    viewport.isMobile = false;
  });

  it('paints the phone bar and the visually hidden page title before hydration', async () => {
    const html = renderToString(app(createMemoryRouter(routes, { initialEntries: ['/community'] })));
    const container = document.createElement('div');
    container.innerHTML = html;

    const header = container.querySelector('main > header');
    expect(header).toHaveClass('md:hidden', 'max-md:border-b-0');
    expect(header?.querySelector('[data-slot=page-title]')).toHaveTextContent('Community');
    // Rule 6: a 52px band, 44px circles and 8px below.
    expect(container.querySelector('main')).toHaveClass('[--header-height:calc(var(--spacing)*13)]');
    expect(container.querySelector('h1')).toHaveClass('max-md:sr-only');

    document.body.append(container);
    const recoverableError = vi.fn();
    const router = createMemoryRouter(routes, { initialEntries: ['/community'] });
    const root = hydrateRoot(container, app(router), { onRecoverableError: recoverableError });
    await act(async () => {
      await Promise.resolve();
    });

    expect(recoverableError).not.toHaveBeenCalled();
    expect(container.querySelector('main > header')).toBe(header);
    expect(container.querySelector('h1')).toHaveClass('max-md:sr-only');

    // The client then learns it is a phone: the bar's placement must not move.
    const layoutClasses = (): Array<string | undefined> =>
      ['main > header', 'main', 'main > section'].map((selector) => container.querySelector(selector)?.className);
    const hydratedClasses = layoutClasses();
    viewport.isMobile = true;
    await act(async () => {
      root.render(app(router));
      await Promise.resolve();
    });

    expect(layoutClasses()).toEqual(hydratedClasses);
    expect(container.querySelector('main > header')).toBe(header);
    expect(recoverableError).not.toHaveBeenCalled();
    root.unmount();
    container.remove();
  });
});
