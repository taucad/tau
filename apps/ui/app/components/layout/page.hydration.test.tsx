// @vitest-environment jsdom
import { act } from 'react';
import type { ReactNode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-router', async (importOriginal) => {
  /* The real module's contexts, with no data router provided: the shell's workspace frame state reads the committed
   * location (A15b2). */
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    Link: ({ children, to }: { readonly children: ReactNode; readonly to: string }) => <a href={to}>{children}</a>,
    Outlet: () => <div data-route-content>Hydrated route content</div>,
    useLocation: () => ({ key: 'default', pathname: '/' }),
    NavigationType: { Pop: 'POP', Push: 'PUSH', Replace: 'REPLACE' },
    useNavigationType: () => 'POP',
  };
});
vi.mock('#hooks/use-resolved-auth.js', () => ({ useResolvedAuth: () => 'authed' }));
vi.mock('#flags/use-feature.js', () => ({ useFeatureFlags: () => ({}) }));
vi.mock('#hooks/use-typed-matches.js', () => ({
  useTypedMatches: (selector: (handles: Record<string, unknown[]>) => unknown) =>
    selector({
      breadcrumb: [],
      title: [],
      actions: [],
      commandPalette: [],
      enablePageWrapper: [],
      enablePageHeader: [{ handle: { enablePageHeader: false } }],
      scroll: [],
      providers: [],
    }),
}));
vi.mock('#components/layout/app-sidebar.js', () => ({ AppSidebar: () => <aside>Hydrated sidebar</aside> }));
vi.mock('#components/layout/desktop-titlebar-controls.js', () => ({
  DesktopTitlebarControls: () => null,
  TitlebarNavigation: () => null,
}));
vi.mock('#components/ui/sidebar.js', () => ({
  SidebarProvider: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
  SidebarInset: ({ children }: { readonly children: ReactNode }) => <main>{children}</main>,
  SidebarTrigger: () => <button type='button'>Toggle Sidebar</button>,
  useSidebar: () => ({ isMobile: false, open: true }),
}));
vi.mock('@taucad/ui/components/breadcrumb', () => ({
  Breadcrumb: ({ children }: { readonly children: ReactNode }) => <nav>{children}</nav>,
  BreadcrumbItem: ({ children }: { readonly children: ReactNode }) => <span>{children}</span>,
  BreadcrumbLink: ({ children }: { readonly children: ReactNode }) => <span>{children}</span>,
  BreadcrumbList: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
  BreadcrumbSeparator: () => null,
}));
vi.mock('@taucad/ui/components/separator', () => ({ Separator: () => null }));
vi.mock('@taucad/ui-kit/utils/compose', () => ({
  Compose: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@taucad/ui-kit/icons/tau-wordmark', () => ({ TauWordmark: () => <svg /> }));
vi.mock('#components/settings/settings-dialog.js', () => ({ SettingsDialog: () => null }));

const { Page } = await import('#components/layout/page.js');

describe('Page hydration', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('hydrates the real Allotment shell without replacing route content', async () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(<Page />);
    const serverRouteContent = container.querySelector('[data-route-content]');
    const recoverableError = vi.fn();
    document.body.append(container);

    const root = hydrateRoot(container, <Page />, { onRecoverableError: recoverableError });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector('[data-route-content]')).toBe(serverRouteContent);
    expect(recoverableError).not.toHaveBeenCalled();

    root.unmount();
    container.remove();
  });

  it('keeps where the person scrolled the served page while it hydrated', async () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(<Page />);
    document.body.append(container);
    const scroller = container.querySelector<HTMLElement>('.overflow-y-auto')!;
    scroller.scrollTop = 180;

    const root = hydrateRoot(container, <Page />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(scroller.scrollTop).toBe(180);

    root.unmount();
    container.remove();
    sessionStorage.clear();
  });
});
