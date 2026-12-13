import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactQuery from '@tanstack/react-query';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import { NavCreditsMeter } from '#cloud/nav-billing.funded.js';
import { NavCreditsMeter as SelfHostNavCreditsMeter } from '#cloud/nav-billing.unfunded.js';

const useCredits = vi.hoisted(() => vi.fn());
const useEntitlements = vi.hoisted(() => vi.fn());
const query = vi.hoisted(() => ({ fetching: 0 }));
const openSettings = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactQuery>()),
  useIsFetching: () => query.fetching,
}));
vi.mock('@taucad/billing/hooks/use-credits', () => ({ useCredits }));
vi.mock('@taucad/billing/hooks/use-entitlements', () => ({ useEntitlements }));
vi.mock('#hooks/use-settings-dialog.js', () => ({
  useSettingsDialog: () => ({ open: openSettings }),
}));

const credits = (value: number): string => (BigInt(value) * 10_000n).toString();
const balanceOf = (overrides: Record<string, string>) => ({
  availability: { state: 'available', reason: null },
  balance: {
    promoGrantCreditAtoms: '0',
    planGrantCreditAtoms: '0',
    purchasedCreditAtoms: '0',
    debtCreditAtoms: '0',
    promoHeldCreditAtoms: '0',
    planHeldCreditAtoms: '0',
    purchasedHeldCreditAtoms: '0',
    ...overrides,
  },
});

/** The meter's Add credits action is a menu item, so it needs an open menu around it. */
const renderInMenu = (node: ReactNode): void => {
  render(
    <TooltipProvider>
      <DropdownMenu open>
        <DropdownMenuTrigger>Account</DropdownMenuTrigger>
        <DropdownMenuContent>{node}</DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>,
  );
};

describe('NavCreditsMeter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.fetching = 0;
    useEntitlements.mockReturnValue({ tier: 'pro', isResolved: true });
  });

  it('should show monthly credits left without counting purchased credits', () => {
    useCredits.mockReturnValue(
      balanceOf({
        planGrantCreditAtoms: credits(1240),
        purchasedCreditAtoms: credits(5000),
      }),
    );
    renderInMenu(<NavCreditsMeter />);
    expect(screen.getByText('62% left')).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: 'Monthly credits' });
    expect(bar).toHaveAttribute('aria-valuenow', '62');
    expect(bar).toHaveAttribute('aria-valuetext', '62% of monthly credits left');
  });

  it('should preserve exact whole percentages without floating-point rounding loss', () => {
    useCredits.mockReturnValue(balanceOf({ planGrantCreditAtoms: credits(580) }));
    renderInMenu(<NavCreditsMeter />);
    expect(screen.getByText('29% left')).toBeInTheDocument();
  });

  it('should hide the purchased balance row when no purchased credits remain', () => {
    useCredits.mockReturnValue(balanceOf({ planGrantCreditAtoms: credits(1240) }));
    renderInMenu(<NavCreditsMeter />);
    expect(screen.getByText('62% left')).toBeInTheDocument();
    expect(screen.queryByText('Purchased credits')).not.toBeInTheDocument();
  });

  it('should keep a fractional monthly balance distinct from zero and never show purchased holds', () => {
    useCredits.mockReturnValue(
      balanceOf({
        planGrantCreditAtoms: '1',
        purchasedCreditAtoms: credits(500),
        purchasedHeldCreditAtoms: credits(20),
      }),
    );
    renderInMenu(<NavCreditsMeter />);
    expect(screen.getByText('<1% left')).toBeInTheDocument();
    expect(screen.getByText('500')).toBeInTheDocument();
    expect(screen.queryByText(/hold/iu)).not.toBeInTheDocument();
  });

  it('should not offer Add credits while monthly credits are healthy', () => {
    useCredits.mockReturnValue(balanceOf({ planGrantCreditAtoms: credits(1240) }));
    renderInMenu(<NavCreditsMeter />);
    expect(screen.queryByRole('menuitem', { name: 'Add credits' })).not.toBeInTheDocument();
  });

  it('should open Billing on the credit balance from Add credits when monthly credits are low', async () => {
    useCredits.mockReturnValue(balanceOf({ planGrantCreditAtoms: credits(120) }));
    renderInMenu(<NavCreditsMeter />);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Add credits' }));
    expect(openSettings).toHaveBeenCalledWith('billing', 'credit-balance');
  });

  it('should offer Add credits when monthly credits are gone', () => {
    useCredits.mockReturnValue(balanceOf({ planGrantCreditAtoms: credits(40), debtCreditAtoms: credits(3) }));
    renderInMenu(<NavCreditsMeter />);
    expect(screen.getByText('0% left')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Add credits' })).toBeInTheDocument();
  });

  it('should keep the info button a small button in the phone Account sheet, its tooltip shut until tapped', async () => {
    // Vaul reads the media query when a drawer opens; jsdom has none.
    vi.stubGlobal(
      'matchMedia',
      (media: string): MediaQueryList =>
        ({
          matches: false,
          media,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    try {
      useCredits.mockReturnValue(balanceOf({ planGrantCreditAtoms: credits(1300) }));
      const user = userEvent.setup();
      render(
        <ResponsiveSurfaceProvider isMobile container={undefined}>
          <TooltipProvider>
            <DropdownMenu isResponsive>
              <DropdownMenuTrigger>Account</DropdownMenuTrigger>
              <DropdownMenuContent drawerTitle='Account'>
                <NavCreditsMeter />
                <DropdownMenuItem>Files</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </TooltipProvider>
        </ResponsiveSurfaceProvider>,
      );

      await user.click(screen.getByRole('button', { name: 'Account' }));
      const files = await screen.findByRole('button', { name: 'Files' });
      await waitFor(() => {
        expect(files).toHaveFocus();
      });
      const info = screen.getByRole('button', { name: 'About monthly credits' });
      // Not a full-width drawer row, which drew a grey block over the meter's label.
      expect(info).not.toHaveAttribute('data-drawer-row');
      expect(info).not.toHaveFocus();
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

      // A click, not a pointer sequence: vaul's drag release reads a transform jsdom does not compute.
      fireEvent.click(info);
      expect(await screen.findByRole('tooltip')).toHaveTextContent('Used before purchased credits.');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should show purchased credits without a monthly meter for a free account', () => {
    useEntitlements.mockReturnValue({ tier: 'free', isResolved: true });
    useCredits.mockReturnValue(balanceOf({ purchasedCreditAtoms: credits(500) }));
    renderInMenu(<NavCreditsMeter />);
    expect(screen.getByText('500')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('should say the balance is unavailable for a paid account when the read failed', () => {
    useCredits.mockReturnValue(undefined);
    renderInMenu(<NavCreditsMeter />);
    expect(screen.getByText('Couldn’t load')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('should hold a busy bar while the first balance read is in flight', () => {
    useCredits.mockReturnValue(undefined);
    query.fetching = 1;
    renderInMenu(<NavCreditsMeter />);
    expect(screen.getByRole('progressbar', { name: 'Monthly credits' })).toHaveAttribute('aria-busy', 'true');
  });

  it('should render nothing until the plan is known', () => {
    useEntitlements.mockReturnValue({ tier: 'free', isResolved: false });
    useCredits.mockReturnValue(balanceOf({ planGrantCreditAtoms: credits(10) }));
    const { container } = render(<NavCreditsMeter />);
    expect(container).toBeEmptyDOMElement();
  });

  it('should show a purchased balance whole while work holds all of it, and the monthly allowance in a tooltip', async () => {
    useCredits.mockReturnValue(
      balanceOf({
        planGrantCreditAtoms: '236726',
        purchasedCreditAtoms: credits(20),
        purchasedHeldCreditAtoms: credits(20),
      }),
    );
    renderInMenu(<NavCreditsMeter />);
    expect(screen.getByText('Purchased credits')).toBeInTheDocument();
    expect(screen.getByText('20')).toBeInTheDocument();
    expect(screen.queryByText(/hold/iu)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', { name: 'About monthly credits' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('24 credits left this month');
    expect(screen.getByRole('tooltip')).toHaveTextContent('2,000 credits a month');
  });

  it('should not invent a percentage for Enterprise', () => {
    useEntitlements.mockReturnValue({ tier: 'enterprise', isResolved: true });
    useCredits.mockReturnValue(balanceOf({ planGrantCreditAtoms: credits(6000) }));
    renderInMenu(<NavCreditsMeter />);
    expect(screen.getByText('Set by your contract')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('should emit nothing in the self-hosted build', () => {
    const { container } = render(<SelfHostNavCreditsMeter />);
    expect(container).toBeEmptyDOMElement();
  });
});
