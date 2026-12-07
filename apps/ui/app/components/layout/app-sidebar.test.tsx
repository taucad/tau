import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppSidebar } from '#components/layout/app-sidebar.js';
import { SidebarProvider, SidebarTrigger } from '#components/ui/sidebar.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { featureFlagDefaults } from '#flags/flag.constants.js';
import type { FeatureFlags } from '#flags/flag.constants.js';
import { forgetClientFacts, writeClientFacts } from '#lib/client-facts.js';

/* The funded rendering, as the Cloud chunk carries it (adaptive app deployment mode W12). */
vi.mock('#cloud/nav-billing.js', async () => import('#cloud/nav-billing.funded.js'));

const mockState = vi.hoisted(() => ({
  flags: undefined as FeatureFlags | undefined,
  isMobile: false,
}));

vi.mock('#flags/use-feature.js', () => ({
  useFeatureFlags: () => mockState.flags,
}));

vi.mock('@taucad/ui/hooks/use-mobile', () => ({
  useIsMobile: () => mockState.isMobile,
}));

vi.mock('#components/nav/project-navigation.js', () => ({
  ProjectNavigation: () => <div>Projects</div>,
}));

vi.mock('#components/layout/command-palette.js', () => ({
  Commands: () => <button type='button'>Search</button>,
}));

vi.mock('#components/nav/project-navigation-command-items.js', () => ({
  ProjectNavigationCommandItems: () => undefined,
}));

vi.mock('#components/nav/nav-user.js', () => ({
  NavUser: () => <button type='button'>Account</button>,
}));

vi.mock('@taucad/ui-kit/icons/tau-wordmark', () => ({
  TauWordmark: ({ className }: { readonly className?: string }) => <svg aria-hidden className={className} />,
}));

function renderSidebar(): ReturnType<typeof render> {
  return render(
    <MemoryRouter>
      <KeyboardProvider>
        <TooltipProvider>
          <SidebarProvider>
            <SidebarTrigger />
            <AppSidebar />
          </SidebarProvider>
        </TooltipProvider>
      </KeyboardProvider>
    </MemoryRouter>,
  );
}

function getNavLink(name: string): HTMLElement | undefined {
  return screen.queryByRole('link', { name }) ?? undefined;
}

/** Opens the More menu and returns its entry named `name`, if listed. */
async function getMoreItem(name: string): Promise<HTMLElement | undefined> {
  await userEvent.click(screen.getByRole('button', { name: 'More' }));
  await screen.findByRole('menu');
  return screen.queryByRole('menuitem', { name }) ?? undefined;
}

describe('AppSidebar', () => {
  beforeEach(() => {
    mockState.flags = featureFlagDefaults;
    mockState.isMobile = false;
    localStorage.clear();
    forgetClientFacts();
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /* Rule 11, D3: one pinned group of plain rows, New first and lit as the current page on Home only. */
  it('should lead with New, Search, Projects and More in one group', () => {
    renderSidebar();
    const projects = getNavLink('Projects')!;
    const group = projects.closest('[data-slot=sidebar-group]')!;
    const names = [...group.querySelectorAll<HTMLElement>('a, button')].map(
      (control) => control.getAttribute('aria-label') ?? control.textContent.trim(),
    );

    expect(names).toEqual(['New project', 'Search', 'Projects', 'More']);
    expect(screen.getByRole('link', { name: 'New project' })).toHaveAttribute('href', '/');
  });

  /* OP13: the page's trigger draws the two-stroke glyph on a phone and the panel glyph on wide screens. */
  it('should give the sidebar trigger the two-stroke glyph below md and the panel glyph above', () => {
    renderSidebar();
    const trigger = screen.getByRole('button', { name: 'Toggle Sidebar' });

    expect(trigger.querySelector('[data-slot=sidebar-phone-icon]')).toHaveClass('md:hidden');
    expect(trigger.querySelector('[data-slot=sidebar-panel-icon]')).toHaveClass('max-md:hidden');
  });

  /* OP70, OP39, Rule 7: the phone sidebar's header and bottom bar. */
  it('should put the wordmark and Search in the phone header, with no Close, and the account and New project below', async () => {
    mockState.isMobile = true;
    renderSidebar();

    await userEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
    const sidebar = await screen.findByRole('dialog', { name: 'Sidebar' });
    const header = sidebar.querySelector<HTMLElement>('[data-slot=sidebar-header]')!;
    const headerControls = [...header.querySelectorAll<HTMLElement>('a, button')];

    expect(headerControls.map((control) => control.getAttribute('aria-label') ?? control.textContent)).toEqual([
      'Home',
      'Search',
    ]);
    expect(header.querySelector('button[aria-label*=Close]')).toBeNull();
    const bottomBar = sidebar.querySelector<HTMLElement>('[data-slot=sidebar-bottom-bar]')!;
    expect([...bottomBar.querySelectorAll<HTMLElement>('a, button')].map((control) => control.textContent)).toEqual([
      'Account',
      'New project',
    ]);
    // New and Search leave the list on a phone: Projects and More lead it.
    expect(within(sidebar).queryByRole('link', { name: 'New project', hidden: false })).toBe(
      bottomBar.querySelector('a'),
    );
  });

  it('should place Projects directly in the sidebar and secondary destinations under More', async () => {
    renderSidebar();

    expect(getNavLink('Projects')).toHaveAttribute('href', '/projects');
    for (const name of ['Community', 'Convert', 'Import', 'Usage']) {
      expect(getNavLink(name)).toBeUndefined();
    }

    await userEvent.click(screen.getByRole('button', { name: 'More' }));

    expect(await screen.findByRole('menuitem', { name: 'Community' })).toHaveAttribute('href', '/community');
    expect(screen.getByRole('menuitem', { name: 'Convert' })).toHaveAttribute('href', '/convert');
    expect(screen.getByRole('menuitem', { name: 'Import' })).toHaveAttribute('href', '/import');
    expect(screen.getByRole('menuitem', { name: 'Usage' })).toHaveAttribute('href', '/usage');
  });

  it('hides Machines by default and shows it only when enabled', async () => {
    const view = renderSidebar();
    expect(await getMoreItem('Machines')).toBeUndefined();
    view.unmount();
    mockState.flags = { ...featureFlagDefaults, machines: true };
    renderSidebar();
    expect(await getMoreItem('Machines')).toHaveAttribute('href', '/machines');
  });

  it('should hide Parts by default and show it when enabled', async () => {
    const view = renderSidebar();
    expect(await getMoreItem('Parts')).toBeUndefined();
    view.unmount();
    mockState.flags = { ...featureFlagDefaults, partsWarehouse: true };
    renderSidebar();
    expect(await getMoreItem('Parts')).toHaveAttribute('href', '/parts');
  });

  it('should hide the Plugins item when the Plugins Store flag is disabled', async () => {
    renderSidebar();

    expect(await getMoreItem('Plugins')).toBeUndefined();
  });

  it('should show the Plugins item when the Plugins Store flag is enabled', async () => {
    mockState.flags = { ...featureFlagDefaults, pluginsStore: true };

    renderSidebar();

    expect(await getMoreItem('Plugins')).toHaveAttribute('href', '/plugins');
  });

  it('uses an Allotment-owned browser pane without duplicate titlebar controls', () => {
    const { container } = renderSidebar();
    const sidebar = screen.getByRole('complementary', { name: 'Application sidebar' });
    const projectsButton = getNavLink('Projects')?.querySelector('[data-sidebar=menu-button]');

    expect(sidebar).toHaveAttribute('id', 'app-sidebar');
    expect(sidebar).toHaveClass('w-full', 'border-r');
    expect(projectsButton).toHaveClass('data-[active=true]:text-foreground');
    expect(projectsButton).not.toHaveClass('data-[active=true]:text-primary');
    expect(screen.getByRole('button', { name: 'Account' })).toBeInTheDocument();
    expect(container.querySelector('[data-slot=sidebar-header]')).toHaveClass('h-9');
    expect(container.querySelector('[data-slot=sidebar-header] [data-slot=sidebar-trigger]')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Home' })).not.toBeInTheDocument();
  });

  it('reserves only the top control row without duplicate identity or controls', () => {
    vi.stubEnv('TAU_TARGET', 'desktop');
    const { container } = renderSidebar();

    expect(container.querySelector('[data-slot=sidebar-header]')).toHaveClass('h-9', 'p-0');
    expect(screen.queryByRole('link', { name: 'Home' })).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot=sidebar-header] [data-slot=sidebar-trigger]')).not.toBeInTheDocument();
  });

  it('removes the hidden Allotment pane from interaction and the accessibility tree', () => {
    writeClientFacts({ sidebarOpen: false });
    const { container } = renderSidebar();
    const sidebar = container.querySelector('#app-sidebar');

    expect(sidebar).toHaveAttribute('aria-hidden', 'true');
    expect(sidebar).toHaveAttribute('inert');
  });

  it('should use compact spacing for desktop navigation', () => {
    vi.stubEnv('TAU_TARGET', 'desktop');
    const { container } = renderSidebar();
    expect(container.querySelector('[data-slot=sidebar-header]')).toHaveClass('h-9', 'p-0');
    expect(container.querySelector('[data-slot=sidebar-header]')).not.toHaveClass('h-18', 'pt-9');
    expect(screen.queryByRole('link', { name: 'Home' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Account' })).toBeInTheDocument();
  });
});
