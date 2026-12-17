// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { isValidElement } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { NavUser } from '#components/nav/nav-user.js';
import * as Cookies from 'es-cookie';
import { metaConfig } from '#constants/meta.constants.js';
import type * as UseFeatureModule from '#flags/use-feature.js';

/* The funded rendering, as the Cloud chunk carries it (adaptive app deployment mode W12). */
vi.mock('#cloud/nav-billing.js', async () => import('#cloud/nav-billing.funded.js'));

const clientEnvironment = globalThis.window.ENV;
const useNetworkConnectivityMock = vi.hoisted(() => vi.fn(() => true));
const useEntitlementsMock = vi.hoisted(() => vi.fn(() => ({ tier: 'free', isResolved: true })));

vi.mock('@taucad/billing/hooks/use-entitlements', () => ({
  useEntitlements: useEntitlementsMock,
}));

vi.mock('#components/auth/user/user-button.js', () => ({
  UserButton: ({
    links,
    size,
    side,
  }: {
    readonly links?: Array<{ readonly href: string; readonly label: ReactNode } | ReactElement>;
    readonly size?: string;
    readonly side?: string;
  }) => (
    <div data-testid='user-button' data-size={size} data-side={side}>
      {links?.map((link) =>
        isValidElement(link) ? (
          link
        ) : (
          <a key={link.href} href={link.href}>
            {link.label}
          </a>
        ),
      )}
    </div>
  ),
}));

const onboardingFlag = vi.hoisted(() => ({ isEnabled: false }));
vi.mock('#flags/use-feature.js', async (importOriginal) => {
  const actual = await importOriginal<typeof UseFeatureModule>();
  return {
    ...actual,
    useFeatureState: (flag: Parameters<typeof actual.useFeatureState>[0]) =>
      flag === 'onboarding' ? (onboardingFlag.isEnabled ? 'on' : 'off') : actual.useFeatureState(flag),
  };
});

/* Help's tour item opens the most recently active project for a replay. */
vi.mock('#hooks/use-projects.js', () => ({
  useProjects: () => ({
    projects: [{ id: 'p1', lastActivityAt: 1, slugs: { workspaceSlug: 'acme', projectSlug: 'bracket' } }],
  }),
}));

vi.mock('#hooks/use-network-connectivity.js', () => ({
  useNetworkConnectivity: useNetworkConnectivityMock,
}));

vi.mock('@taucad/ui/components/dropdown-menu', () => ({
  DropdownMenu: ({
    children,
    isResponsive,
  }: {
    readonly children?: React.ReactNode;
    readonly isResponsive?: boolean;
  }) => (
    <div data-testid='dropdown-menu' data-responsive={isResponsive ? 'true' : undefined}>
      {children}
    </div>
  ),
  DropdownMenuContent: ({
    children,
    drawerTitle,
  }: {
    readonly children?: React.ReactNode;
    readonly drawerTitle?: string;
  }) => <div data-drawer-title={drawerTitle}>{children}</div>,
  DropdownMenuItem: ({ children }: { readonly children?: React.ReactNode }) => <div role='menuitem'>{children}</div>,
  DropdownMenuLabel: ({ children }: { readonly children?: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuSub: ({ children }: { readonly children?: React.ReactNode }) => <div data-testid='sub'>{children}</div>,
  DropdownMenuSubTrigger: ({ children }: { readonly children?: React.ReactNode }) => (
    <button type='button' aria-haspopup='true'>
      {children}
    </button>
  ),
  DropdownMenuSubContent: ({ children }: { readonly children?: React.ReactNode }) => (
    <div data-testid='sub-content'>{children}</div>
  ),
  DropdownMenuTrigger: ({ children }: { readonly children?: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@taucad/ui/components/tooltip', () => ({
  Tooltip: ({ children }: { readonly children?: React.ReactNode }) => <div>{children}</div>,
  TooltipTrigger: ({ children }: { readonly children?: React.ReactNode }) => <span>{children}</span>,
  TooltipContent: ({ children }: { readonly children?: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock('@taucad/ui-kit/icons/svg-icon', () => ({ SvgIcon: () => <span aria-hidden /> }));

vi.mock('@taucad/billing-ui/components/tier-badge', () => ({
  ProBadge: () => <span>Pro</span>,
}));

describe('NavUser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    onboardingFlag.isEnabled = false;
    useNetworkConnectivityMock.mockReturnValue(true);
    useEntitlementsMock.mockReturnValue({ tier: 'free', isResolved: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    globalThis.window.ENV = clientEnvironment;
  });

  it('renders without a browser address on the server', () => {
    vi.stubGlobal('location', undefined);
    expect(() =>
      renderToString(
        <MemoryRouter>
          <NavUser />
        </MemoryRouter>,
      ),
    ).not.toThrow();
  });

  it('shows product navigation, upgrade, and settings to free users', () => {
    render(<NavUser />, { wrapper: MemoryRouter });

    expect(screen.getByText('Upgrade to Pro')).toBeDefined();
    expect(screen.queryByText('Billing')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Files' })).toHaveAttribute('href', '/files');
    expect(within(screen.getByTestId('user-button')).queryByRole('link', { name: 'Documentation' })).toBeNull();
    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(screen.getByTestId('user-button')).toHaveAttribute('data-size', 'sm');
    expect(screen.getByTestId('user-button')).toHaveAttribute('data-side', 'top');
  });

  it('shows billing instead of upgrade to paid users', () => {
    useEntitlementsMock.mockReturnValue({ tier: 'pro', isResolved: true });

    render(<NavUser />, { wrapper: MemoryRouter });

    expect(screen.getByText('Billing')).toBeInTheDocument();
    expect(screen.queryByText('Upgrade to Pro')).not.toBeInTheDocument();
    expect(screen.getByText('Settings')).toBeInTheDocument();
  });

  it('never offers an upgrade before the plan is known', () => {
    useEntitlementsMock.mockReturnValue({ tier: 'free', isResolved: false });

    render(<NavUser />, { wrapper: MemoryRouter });

    expect(screen.getByText('Billing')).toBeInTheDocument();
    expect(screen.queryByText('Upgrade to Pro')).not.toBeInTheDocument();
  });

  it('moves product help into its own menu with the current version', () => {
    render(<NavUser />, { wrapper: MemoryRouter });

    expect(screen.getByRole('button', { name: 'Help' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Documentation' })).toHaveAttribute('href', 'https://docs.tau.new');
    // A local build runs no website, so the legal pages open on the public site rather than 404.
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', 'https://tau.new/legal/privacy');
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', 'https://tau.new/legal/terms');
    expect(screen.getByRole('link', { name: 'Open-source notices' })).toHaveAttribute(
      'href',
      'https://tau.new/legal/open-source',
    );
    expect(screen.getByRole('menuitem', { name: 'Cookie preferences' })).toBeInTheDocument();
    expect(screen.getByText('Report a bug')).toBeInTheDocument();
    expect(screen.getByText('GitHub')).toBeInTheDocument();
    expect(screen.getByText('Community Discord')).toBeInTheDocument();
    expect(screen.getByText(`Tau v${metaConfig.version}`)).toBeInTheDocument();
    expect(screen.queryByText('About Tau')).not.toBeInTheDocument();
  });

  /* A row that opens another site ends in an arrow up and to the right; a row that stays in Tau does not. */
  it('marks the Help rows that leave Tau', () => {
    onboardingFlag.isEnabled = true;
    render(<NavUser />, { wrapper: MemoryRouter });

    const mark = (name: string): Element | undefined =>
      screen.getByRole('link', { name }).querySelector('[data-slot=external-mark]') ?? undefined;
    for (const name of ['Documentation', 'Community Discord', 'GitHub', 'Report a bug', 'Privacy', 'Terms']) {
      expect(mark(name)).toBeDefined();
    }
    expect(mark('Set up Tau')).toBeUndefined();
    expect(mark('How Tau works')).toBeUndefined();
    expect(
      screen.getByRole('menuitem', { name: 'Cookie preferences' }).querySelector('[data-slot=external-mark]'),
    ).toBeNull();
  });

  /* Help opens setup, and its explainer at step 4. */
  it('should offer Set up Tau and How Tau works in Help with onboarding on', () => {
    onboardingFlag.isEnabled = true;
    render(<NavUser />, { wrapper: MemoryRouter });

    expect(screen.getByRole('link', { name: 'Set up Tau' })).toHaveAttribute('href', '/welcome?entry=help');
    expect(screen.getByRole('link', { name: 'How Tau works' })).toHaveAttribute('href', '/welcome?entry=help&step=how');
    expect(screen.getByRole('menuitem', { name: 'Take the tour' })).toBeInTheDocument();
  });

  it('should leave the setup entries out of Help with onboarding off', () => {
    render(<NavUser />, { wrapper: MemoryRouter });

    expect(screen.queryByRole('link', { name: 'Set up Tau' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'How Tau works' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Take the tour' })).not.toBeInTheDocument();
  });

  /* On a phone the Help menu opens in a drawer. */
  it('should open Help in a drawer titled Help on a phone', () => {
    render(<NavUser />, { wrapper: MemoryRouter });

    const help = screen.getByRole('button', { name: 'Help' }).closest('[data-testid=dropdown-menu]');
    expect(help).toHaveAttribute('data-responsive', 'true');
    expect(help?.querySelector('[data-drawer-title]')).toHaveAttribute('data-drawer-title', 'Help');
  });

  /* Rule 7 (OP39): the phone sidebar's bottom bar holds the account circle, and Help is one row that pushes its page. */
  it('should render the account as the chrome circle with Help as a page of its menu on a phone', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    render(<NavUser />, { wrapper: MemoryRouter });

    const account = screen.getByTestId('user-button');
    expect(account).toHaveAttribute('data-size', 'chrome');
    expect(screen.getByRole('button', { name: 'Help' })).toHaveAttribute('aria-haspopup', 'true');
    const page = within(within(account).getByTestId('sub-content'));
    expect(page.getByRole('link', { name: 'Documentation' })).toHaveAttribute('href', 'https://docs.tau.new');
    expect(page.getByRole('link', { name: 'Privacy' })).toBeInTheDocument();
    expect(page.getByText(`Tau v${metaConfig.version}`)).toBeInTheDocument();
  });

  it('should link the legal pages to the web deployment the desktop shell is bound to', () => {
    vi.stubEnv('TAU_TARGET', 'desktop');
    globalThis.window.ENV = {
      ...clientEnvironment,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- `window.ENV`'s keys are the deployment's own environment variable names.
      TAU_FRONTEND_URL: 'https://taucad.dev',
    };

    render(<NavUser />, { wrapper: MemoryRouter });

    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', 'https://taucad.dev/legal/privacy');
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', 'https://taucad.dev/legal/terms');
    expect(screen.getByRole('link', { name: 'Open-source notices' })).toHaveAttribute(
      'href',
      'https://taucad.dev/legal/open-source',
    );
  });

  it('shows connectivity in the footer row and user menu only while offline', () => {
    useNetworkConnectivityMock.mockReturnValue(false);

    render(<NavUser />, { wrapper: MemoryRouter });

    expect(screen.getByRole('status', { name: 'Offline' })).toBeInTheDocument();
    /* The footer tooltip and the user menu say the same sentence. */
    expect(screen.getAllByText('You’re offline. Some features need a connection.')).toHaveLength(2);
  });
});

describe('Website preference navigation', () => {
  beforeEach(() => {
    globalThis.window.ENV = {
      ...clientEnvironment,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- `window.ENV`'s keys are the deployment's own environment variable names.
      TAU_FRONTEND_URL: 'https://tau.new',
    };
  });
  afterEach(() => {
    globalThis.window.ENV = clientEnvironment;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Cookies.remove('tau-entry', { path: '/' });
  });
  it('should select the website and navigate to the bare URL', () => {
    const assign = vi.fn();
    // The test document is plain http, where a Secure cookie would not stick; only the origin matters here.
    vi.stubGlobal('location', { protocol: 'http:', origin: 'https://tau.new', assign });
    render(<NavUser />, { wrapper: MemoryRouter });
    const link = screen.getByRole('link', { name: 'Tau homepage' });
    expect(link.querySelector('[data-slot=external-mark]')).toBeNull();
    fireEvent.click(link);
    expect(Cookies.get('tau-entry')).toBe('website');
    expect(assign).toHaveBeenCalledWith('/');
  });
  it('should keep the explicit website link usable when cookies are blocked', () => {
    const assign = vi.fn();
    // The test document is plain http, where a Secure cookie would not stick; only the origin matters here.
    vi.stubGlobal('location', { protocol: 'http:', origin: 'https://tau.new', assign });
    vi.spyOn(document, 'cookie', 'set').mockImplementation(() => undefined);
    render(<NavUser />, { wrapper: MemoryRouter });
    const link = screen.getByRole('link', { name: 'Tau homepage' });
    expect(link).toHaveAttribute('href', '/?website=1');
    fireEvent.click(link);
    expect(assign).not.toHaveBeenCalled();
  });
  it('should open the public website from a build that runs none', () => {
    globalThis.window.ENV = clientEnvironment;
    render(<NavUser />, { wrapper: MemoryRouter });
    const link = screen.getByRole('link', { name: 'Tau homepage' });
    expect(link).toHaveAttribute('href', 'https://tau.new/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.querySelector('[data-slot=external-mark]')).not.toBeNull();
  });
  it('should omit the web-only switch in desktop', () => {
    vi.stubEnv('TAU_TARGET', 'desktop');
    render(<NavUser />, { wrapper: MemoryRouter });
    expect(screen.queryByRole('link', { name: 'Tau homepage' })).not.toBeInTheDocument();
  });
});
