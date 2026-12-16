import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactQuery from '@tanstack/react-query';
import { BillingSettings } from '#components/settings/billing-settings.js';
import { createSettingsCatalogue } from '@taucad/settings-ui/components/settings/settings-catalogue';
import { SettingsSectionsProvider } from '@taucad/settings-ui/components/settings/settings-item';
import { TooltipProvider } from '@taucad/ui/components/tooltip';

const createPortalAction = vi.hoisted(() => vi.fn());
const followPaymentRedirect = vi.hoisted(() => vi.fn());
const useCredits = vi.hoisted(() => vi.fn());
const useEntitlements = vi.hoisted(() => vi.fn());
const query = vi.hoisted(() => ({ fetching: 0, invalidateQueries: vi.fn() }));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactQuery>()),
  useIsFetching: () => query.fetching,
  useQueryClient: () => ({ invalidateQueries: query.invalidateQueries }),
}));
vi.mock('#lib/billing-payment-client.js', () => ({
  /* The web's own page: the desktop's Billing return path is covered by the client's own test. */
  billingReturnPath: () => `${globalThis.location.pathname}${globalThis.location.search}`,
  purchasesUnavailableMessage: 'You can’t buy credits yet. We’re still setting up payments.',
  createPaymentRequestId: () => 'request_1',
  createPortalAction,
  followPaymentRedirect,
}));
vi.mock('@taucad/billing/hooks/use-credits', () => ({ useCredits }));
vi.mock('@taucad/billing/hooks/use-entitlements', () => ({ useEntitlements }));
vi.mock('@taucad/billing/hooks/billing-session', () => ({
  useBillingSession: () => ({
    apiBaseUrl: 'https://api.tau.new',
    environment: 'development',
    userId: 'user-a',
  }),
}));
/** What the page handed each child last, so an offline row can check that the children are told too. */
const childProps = vi.hoisted(() => ({
  topup: undefined as Record<string, unknown> | undefined,
  reload: undefined as Record<string, unknown> | undefined,
  cancel: undefined as Record<string, unknown> | undefined,
}));
vi.mock('#components/billing/topup-modal.js', () => ({
  TopupModal: (props: Record<string, unknown>) => {
    childProps.topup = props;
    return <div>Top-up modal</div>;
  },
}));
vi.mock('#components/billing/auto-reload-settings.js', () => ({
  AutoReloadSettings: (props: Record<string, unknown>) => {
    childProps.reload = props;
    return <div>Automatic reload controls</div>;
  },
}));
vi.mock('#components/billing/plan-cards.js', () => ({
  PlanCards: () => <div>Plan cards</div>,
}));
vi.mock('#components/billing/cancel-plan-settings.js', () => ({
  CancelPlanSettings: (props: Record<string, unknown>) => {
    childProps.cancel = props;
    return <div>Cancel plan controls</div>;
  },
}));

const balance = {
  subjectId: 'account-a',
  availability: { state: 'available', reason: null },
  balance: {
    eligibleAvailableCreditAtoms: '120000',
    promoGrantCreditAtoms: '0',
    promoHeldCreditAtoms: '0',
    debtCreditAtoms: '0',
    netBalanceCreditAtoms: '150000',
    pendingIssuanceCreditAtoms: '0',
    planGrantCreditAtoms: '100000',
    purchasedCreditAtoms: '50000',
    planHeldCreditAtoms: '20000',
    purchasedHeldCreditAtoms: '10000',
  },
};
/** The end of the current paid period in fixtures: far enough ahead that it prints as a date alone. */
const renewsAt = new Date('2099-03-01T00:00:00Z');
const longDate = (instant: Date) =>
  instant.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
const entitlement = (tier: 'free' | 'pro' | 'enterprise') => ({
  isResolved: true,
  paymentCollectionAvailable: true,
  tier,
  lifecycle: tier === 'free' ? { kind: 'none' } : { kind: 'active', plan: tier, renewsAt },
  apiCadGatewayMonthlyLimit: 0,
  conversionApiMonthlyLimit: 0,
  geospecValidationMonthlyLimit: 0,
  canCreateGeoSpecEvidenceReports: false,
  geospecEvidenceRetentionDays: 0,
});
/** The Tau Cloud catalogue as the app offers it by default: automatic reload stays behind its feature flag. */
const deploymentSections = createSettingsCatalogue([]).map((section) => ({
  ...section,
  entries: section.entries.filter((entry) => entry.id !== 'automatic-reload'),
}));
const renderSettings = (accountNotice?: React.ReactNode) =>
  render(
    <MemoryRouter>
      <TooltipProvider>
        <SettingsSectionsProvider sections={deploymentSections}>
          <BillingSettings accountNotice={accountNotice} />
        </SettingsSectionsProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );

describe('BillingSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.fetching = 0;
    useCredits.mockReturnValue(balance);
    useEntitlements.mockReturnValue(entitlement('pro'));
  });

  it('shows the account notice the app supplies above the plan', () => {
    renderSettings(<p>Check your email address</p>);
    const notice = screen.getByText('Check your email address');
    expect(notice.compareDocumentPosition(screen.getByText(/^\$20\/month/u))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('renders the credits left from the C03 explanation without showing holds', () => {
    renderSettings();
    /* The ledger holds 1 purchased and 2 monthly credits for running work; the page shows what is left, not holds. */
    expect(screen.getByTestId('credit-balance')).toMatchTextContent(/^5 credits$/u);
    expect(screen.getByText('<1% left')).toBeInTheDocument();
    expect(screen.getByText('Purchased credits never expire.')).toBeInTheDocument();
    expect(screen.queryByText(/hold|held|reserved/iu)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Monthly credits' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Purchased credits' })).toBeInTheDocument();
    expect(screen.queryByText('Balance details')).not.toBeInTheDocument();
    expect(screen.queryByText('Total available')).not.toBeInTheDocument();
  });

  it('opens the first-party billing portal action', async () => {
    createPortalAction.mockResolvedValue({
      state: 'redirect_required',
      ownerId: 'user-a',
    });
    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: /manage subscription/i }));
    expect(createPortalAction).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: 'development',
        ownerId: 'user-a',
        subjectId: 'account-a',
      }),
      expect.objectContaining({ requestId: 'request_1' }),
    );
    expect(followPaymentRedirect).toHaveBeenCalled();
  });

  it('opens the website for the portal, automatic reload and cancellation in Tau Desktop, keeping Add credits', async () => {
    render(
      <MemoryRouter>
        <TooltipProvider>
          <SettingsSectionsProvider sections={createSettingsCatalogue([])}>
            <BillingSettings webBillingUrl='https://tau.test/?settings=billing' />
          </SettingsSectionsProvider>
        </TooltipProvider>
      </MemoryRouter>,
    );

    const manage = screen.getByRole('link', { name: /manage subscription/i });
    expect(manage).toHaveAttribute('href', 'https://tau.test/?settings=billing');
    expect(manage).toHaveAttribute('target', '_blank');
    for (const title of ['Automatic reload', 'Cancel plan']) {
      const row = screen.getByRole('group', { name: title });
      expect(row.querySelector('a')).toHaveAttribute('href', 'https://tau.test/?settings=billing');
    }
    await userEvent.click(manage);
    expect(createPortalAction).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /add credits/i })).toBeInTheDocument();
  });

  it('shows no stale balance when authority is unavailable but keeps Add credits and a retry', async () => {
    useCredits.mockReturnValue({
      availability: { state: 'unavailable' },
      balance: null,
    });
    renderSettings();
    expect(screen.queryByTestId('credit-balance')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Couldn’t load your balanceYour credits are safe. This is a display problem.',
    );
    expect(screen.getByRole('button', { name: 'Add credits' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(query.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['billing', 'credits'],
    });
  });

  it('keeps Add credits while the balance is loading', () => {
    useCredits.mockReturnValue(undefined);
    query.fetching = 1;
    renderSettings();
    const loading = screen.getByText('Loading balance…').closest('[role=status]');
    expect(loading).toHaveAttribute('aria-busy', 'true');
    // The skeleton has the shape of the balance it stands in for: a heading line and a caption line.
    expect(loading?.querySelectorAll('[data-slot=skeleton]')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Add credits' })).toBeEnabled();
  });

  it('names no plan until entitlements resolve', () => {
    useEntitlements.mockReturnValue({
      ...entitlement('free'),
      isResolved: false,
    });
    renderSettings();
    const loading = screen.getByText('Loading plan…').closest('[role=status]');
    expect(loading?.querySelectorAll('[data-slot=skeleton]')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /subscribe/i })).toBeNull();
    expect(screen.queryByText('Free')).toBeNull();
  });

  /** The plan as the server's lifecycle decides it: one test per row of the blueprint's rendering table. */
  describe('plan lifecycle', () => {
    const withLifecycle = (tier: 'free' | 'pro', lifecycle: Record<string, unknown>) => {
      useEntitlements.mockReturnValue({
        ...entitlement(tier),
        lifecycle,
        asOf: new Date(),
      });
      renderSettings();
    };
    const hour = 60 * 60 * 1000;
    const pastPeriodEnd = new Date('2026-12-07T22:29:23Z');

    it('offers the plan grid and nothing to resume with no subscription', () => {
      withLifecycle('free', { kind: 'none' });
      expect(screen.getByText('Plan cards')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Resume|Manage subscription/u })).toBeNull();
      expect(screen.queryByText('Cancel plan controls')).toBeNull();
    });

    it('shows the renewal date, Manage and Cancel plan while active', () => {
      withLifecycle('pro', { kind: 'active', plan: 'pro', renewsAt });
      expect(screen.getByText(`$20/month · Renews ${longDate(renewsAt)}`)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Manage subscription' })).toBeEnabled();
      expect(screen.getByText('Cancel plan controls')).toBeInTheDocument();
      expect(childProps.cancel).toMatchObject({ paidThrough: renewsAt });
      expect(screen.queryByText('Plan cards')).toBeNull();
    });

    it('offers Resume only for a cancelled subscription that is still running', () => {
      withLifecycle('pro', {
        kind: 'ending',
        plan: 'pro',
        endsAt: renewsAt,
        resumable: true,
      });
      const date = longDate(renewsAt);
      expect(screen.getByText(`$20/month · Ends ${date}`)).toBeInTheDocument();
      expect(screen.getByText('Canceled')).toBeInTheDocument();
      expect(
        screen.getByText(`Your Pro plan ends on ${date}. You can resume it any time before then.`),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Resume plan' })).toBeEnabled();
      expect(screen.queryByText(/Renews/u)).toBeNull();
      expect(screen.queryByText('Cancel plan controls')).toBeNull();
    });

    it('shows the end of paid time with no Resume once Stripe has ended the subscription', () => {
      withLifecycle('pro', {
        kind: 'ending',
        plan: 'pro',
        endsAt: renewsAt,
        resumable: false,
      });
      expect(screen.getByText(`$20/month · Ends ${longDate(renewsAt)}`)).toBeInTheDocument();
      expect(screen.queryByText('Canceled')).toBeNull();
      expect(screen.queryByRole('button', { name: /Resume|Manage subscription/u })).toBeNull();
    });

    it('keeps Pro with a neutral Renewing label and no past date while the renewal is collected', () => {
      withLifecycle('pro', {
        kind: 'rollover',
        plan: 'pro',
        periodEndedAt: pastPeriodEnd,
        expected: 'renewal',
      });
      expect(screen.getByText('$20/month · Renewing')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText(new RegExp(longDate(pastPeriodEnd), 'u'))).toBeNull();
      expect(screen.getByText('Cancel plan controls')).toBeInTheDocument();
      expect(childProps.cancel).toMatchObject({ paidThrough: undefined });
    });

    it('shows Ending with no actions while a scheduled end is confirmed', () => {
      withLifecycle('pro', {
        kind: 'rollover',
        plan: 'pro',
        periodEndedAt: pastPeriodEnd,
        expected: 'end',
      });
      expect(screen.getByText('$20/month · Ending')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Resume|Manage subscription/u })).toBeNull();
      expect(screen.queryByText('Cancel plan controls')).toBeNull();
    });

    it('names the real grace deadline, with its time when it is near, and offers the portal', async () => {
      createPortalAction.mockResolvedValue({
        state: 'redirect_required',
        ownerId: 'user-a',
      });
      const graceEndsAt = new Date(Date.now() + 5 * hour);
      withLifecycle('pro', {
        kind: 'grace',
        plan: 'pro',
        periodEndedAt: pastPeriodEnd,
        graceEndsAt,
      });
      const alert = screen.getByRole('alert');
      expect(alert).toMatchTextContent(
        /^We couldn’t charge your card\. Update your payment method by .+ to keep Pro\./u,
      );
      expect(alert).toHaveTextContent(
        graceEndsAt.toLocaleTimeString(undefined, {
          hour: 'numeric',
          minute: '2-digit',
        }),
      );
      expect(alert).not.toMatchTextContent(/7 days/u);
      expect(screen.getByText('Payment failed')).toHaveAttribute('data-tone', 'warning');
      expect(screen.getByText('$20/month · Payment due')).toBeInTheDocument();
      expect(screen.queryByText('Cancel plan controls')).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Update payment method' }));
      expect(createPortalAction).toHaveBeenCalledOnce();
    });

    it('says an overdue renewal plainly on Free with the portal, and offers no Upgrade', () => {
      withLifecycle('free', {
        kind: 'unsettled',
        plan: 'pro',
        since: pastPeriodEnd,
        cause: 'renewal_overdue',
      });
      expect(
        screen.getByText(
          'We couldn’t renew your Pro plan. Update your payment method to restore it. Your credits aren’t affected.',
        ),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Update payment method' })).toBeEnabled();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText('Plan cards')).toBeNull();
      expect(screen.queryByText('Canceled')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Resume plan' })).toBeNull();
    });

    it('shows nothing to act on for an unconfirmed end', () => {
      withLifecycle('free', {
        kind: 'unsettled',
        plan: 'pro',
        since: pastPeriodEnd,
        cause: 'end_unconfirmed',
      });
      expect(screen.getByText('Tau Free')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', {
          name: /Resume|Update payment method|Manage subscription/u,
        }),
      ).toBeNull();
      expect(screen.queryByText('Plan cards')).toBeNull();
    });

    it('notes an ended plan with Upgrade, and no Resume or Canceled badge (audit F1 and F3)', () => {
      withLifecycle('free', {
        kind: 'lapsed',
        plan: 'pro',
        endedAt: pastPeriodEnd,
      });
      expect(
        screen.getByText(new RegExp(`^Your Pro plan ended on ${longDate(pastPeriodEnd)}`, 'u')),
      ).toBeInTheDocument();
      expect(screen.getByText('Plan cards')).toBeInTheDocument();
      expect(screen.queryByText('Canceled')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Resume plan' })).toBeNull();
      expect(screen.queryByText(/resume/iu)).toBeNull();
    });

    it('renders from the tier alone when the lifecycle is missing', () => {
      useEntitlements.mockReturnValue({
        ...entitlement('pro'),
        lifecycle: undefined,
      });
      renderSettings();
      expect(screen.getByText('$20/month')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Manage subscription' })).toBeEnabled();
      expect(screen.queryByText('Cancel plan controls')).toBeNull();
    });
  });

  it('renders lifecycle controls in authenticated billing settings', () => {
    renderSettings();
    expect(screen.queryByText('Automatic reload controls')).not.toBeInTheDocument();
    expect(screen.queryByText('API CAD Gateway')).not.toBeInTheDocument();
    expect(screen.getByText(/^\$20\/month/u)).toBeInTheDocument();
    expect(screen.getByText('Cancel plan controls')).toBeInTheDocument();
  });

  it('shows the saved card through the shared payment method component', () => {
    useEntitlements.mockReturnValue({
      ...entitlement('pro'),
      paymentMethod: { brand: 'visa', last4: '8252' },
    });
    renderSettings();
    expect(screen.getByText('Payment method')).toBeInTheDocument();
    expect(screen.getByText('Visa •••• 8252')).toBeInTheDocument();
  });

  it('gives every way the subscription page can fail one message with what to do', async () => {
    createPortalAction.mockRejectedValue(new Error('offline'));
    renderSettings();
    await userEvent.click(screen.getByRole('button', { name: 'Manage subscription' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t open the subscription page. Try again.');
  });

  it('tells an Enterprise customer how to change the plan in one line with the address', () => {
    useEntitlements.mockReturnValue(entitlement('enterprise'));
    renderSettings();
    expect(screen.getByRole('link', { name: 'enterprise@tau.new' })).toHaveAttribute(
      'href',
      'mailto:enterprise@tau.new',
    );
    expect(screen.queryByRole('link', { name: 'Contact your Tau team' })).toBeNull();
  });

  describe('offline', () => {
    const offlineCopy = 'You’re offline. These settings need a connection. Go online to change them.';
    const purchaseCopy = 'You’re offline. Go online to buy credits.';
    const renderOffline = (copy: string | undefined) => (
      <MemoryRouter>
        <TooltipProvider>
          <SettingsSectionsProvider sections={createSettingsCatalogue([])}>
            <BillingSettings offlineCopy={copy} purchaseOfflineCopy={copy === undefined ? undefined : purchaseCopy} />
          </SettingsSectionsProvider>
        </TooltipProvider>
      </MemoryRouter>
    );

    it('keeps the known plan and balance offline, disables what sends a request, and says why once', async () => {
      const view = render(renderOffline(undefined));
      expect(screen.getByRole('button', { name: /manage subscription/i })).toBeEnabled();

      view.rerender(renderOffline(offlineCopy));
      expect(screen.getAllByText(offlineCopy)).toHaveLength(1);
      // Said in a status region, so going offline with Billing open is announced.
      expect(screen.getByText(offlineCopy).parentElement).toHaveAttribute('role', 'status');
      const manage = screen.getByRole('button', { name: /manage subscription/i });
      expect(manage).toBeDisabled();
      expect(manage).toHaveAccessibleDescription(offlineCopy);
      await userEvent.click(manage);
      expect(createPortalAction).not.toHaveBeenCalled();
      // What the page already knows stays on it.
      expect(screen.getByTestId('credit-balance')).toMatchTextContent(/^5 credits$/u);
      // Opening Add credits sends nothing; the dialog itself disables paying offline.
      expect(screen.getByRole('button', { name: 'Add credits' })).toBeEnabled();
      // The purchase dialog says what it cannot do in its own words.
      expect(childProps.topup).toMatchObject({ offlineCopy: purchaseCopy });
      expect(childProps.reload?.['offlineDescribedBy']).toEqual(expect.any(String));
      expect(childProps.cancel?.['offlineDescribedBy']).toBe(childProps.reload?.['offlineDescribedBy']);

      view.rerender(renderOffline(undefined));
      expect(screen.getByRole('button', { name: /manage subscription/i })).toBeEnabled();
      expect(screen.queryByText(offlineCopy)).toBeNull();
      expect(childProps.topup?.['offlineCopy']).toBeUndefined();
    });

    it('disables the balance retry offline, which would send a read', () => {
      useCredits.mockReturnValue(undefined);
      render(renderOffline(offlineCopy));
      expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();
    });
  });
});
