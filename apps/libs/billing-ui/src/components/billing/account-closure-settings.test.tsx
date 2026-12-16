import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountClosureSettings } from '#components/billing/account-closure-settings.js';
import type { AccountClosureServices } from '#components/billing/account-closure-settings.js';
import { FinancialSessionProvider, FinancialSessionScope } from '#providers/financial-session-provider.js';
import type { PaymentActionBinding } from '#lib/billing-payment-client.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

type PendingAction = { state: string; purpose?: string; attention?: { action: string } };
const prepare = vi.hoisted(() => vi.fn());
const current = vi.hoisted(() => vi.fn());
const getClosure = vi.hoisted(() => vi.fn());
const deleteUser = vi.hoisted(() => vi.fn());
const PaymentPending = vi.hoisted(
  () =>
    class extends Error {
      public action: PendingAction | undefined;
    },
);
vi.mock('#lib/billing-lifecycle-client.js', () => ({
  AccountClosurePaymentPending: PaymentPending,
  prepareAccountClosure: prepare,
  getCurrentAccountClosure: current,
  getAccountClosure: getClosure,
}));
vi.mock('#lib/billing-payment-client.js', () => ({
  /* The web's own page: the desktop's Billing return path is covered by the client's own test. */
  billingReturnPath: () => `${globalThis.location.pathname}${globalThis.location.search}`,
  createPaymentRequestId: () => 'request-a',
}));
/** The host's auth calls, as the app supplies them from its Better Auth client. */
const services: AccountClosureServices = { deleteUser };
const binding = {
  apiBaseUrl: 'https://api.tau.new',
  environment: 'development',
  ownerId: testUserId('user-a'),
} as const;
/** What the host says in place of an action that needs the server while the page is offline. */
const offlineCopy = 'You’re offline. This setting needs a connection. Go online to change it.';
const renderClosure = (
  activeBinding = binding,
  onReviewPayment: () => void = vi.fn(),
  initialOfflineCopy: string | undefined = undefined,
) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let state = { binding: activeBinding as PaymentActionBinding, offline: initialOfflineCopy };
  const view = () => (
    <QueryClientProvider client={queryClient}>
      <FinancialSessionProvider>
        <FinancialSessionScope identity={state.binding}>
          <AccountClosureSettings
            binding={state.binding}
            services={services}
            onReviewPayment={onReviewPayment}
            offlineCopy={state.offline}
          />
        </FinancialSessionScope>
      </FinancialSessionProvider>
    </QueryClientProvider>
  );
  const rendered = render(view());
  return {
    ...rendered,
    rerenderBinding: (nextBinding: PaymentActionBinding) => {
      state = { ...state, binding: nextBinding };
      rendered.rerender(view());
    },
    /** The host's network reading changes: `undefined` is online. */
    setOffline: (copy: string | undefined) => {
      state = { ...state, offline: copy };
      rendered.rerender(view());
    },
  };
};
/** The Account page's closure row (OP97), online. */
const renderAccountRow = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <FinancialSessionProvider>
        <FinancialSessionScope identity={binding}>
          <AccountClosureSettings
            binding={binding}
            services={services}
            onReviewPayment={vi.fn()}
            presentation='account'
          />
        </FinancialSessionScope>
      </FinancialSessionProvider>
    </QueryClientProvider>,
  );
/** Makes the next prepare refuse closure for this pending payment. */
const refuseFor = (action: PendingAction): void => {
  prepare.mockRejectedValue(Object.assign(new PaymentPending(), { action }));
};
/** Opens the confirmation, confirms the checkbox and asks to prepare closure. */
const prepareClosure = async (): Promise<void> => {
  await userEvent.click(screen.getByRole('button', { name: 'Close account' }));
  const dialog = await screen.findByRole('alertdialog');
  await userEvent.click(within(dialog).getByRole('checkbox'));
  await userEvent.click(within(dialog).getByRole('button', { name: 'Close account' }));
};

describe('AccountClosureSettings', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    current.mockResolvedValue(undefined);
  });

  it('starts closure from the Account page as a Delete account row with the same confirmation (OP97)', async () => {
    renderAccountRow();
    const row = await screen.findByRole('button', { name: 'Delete account' });
    expect(screen.queryByRole('button', { name: 'Close account' })).not.toBeInTheDocument();
    await userEvent.click(row);
    const dialog = await screen.findByRole('alertdialog', { name: 'Close your account?' });
    const close = within(dialog).getByRole('button', { name: 'Close account' });
    expect(close).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('checkbox'));
    expect(close).toBeEnabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep account' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('shows a started closure on the Account page as the setting row does', async () => {
    current.mockResolvedValue({ state: 'cancellation_pending', closureId: 'closure-a' });
    renderAccountRow();
    expect(await screen.findByRole('button', { name: 'Check again' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Delete account' })).not.toBeInTheDocument();
  });
  it('frees its controls when the billing environment changes while a step is on its way', async () => {
    let failPrepare: (error: Error) => void = () => undefined;
    prepare.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        failPrepare = reject;
      }),
    );
    const { rerenderBinding } = renderClosure();
    await prepareClosure();
    // The same owner's environment changes: the session aborts the step and nothing remounts (cause b).
    rerenderBinding({ ...binding, environment: 'staging' });
    await act(async () => {
      failPrepare(new DOMException('aborted', 'AbortError'));
    });
    // The aborted step's busy state belonged to the old environment: every Close account control is usable again.
    for (const button of screen.getAllByRole('button', { name: 'Close account' })) {
      expect(button).toBeEnabled();
    }
  });

  it('requires confirmation, then purges as soon as prepare proves revocation', async () => {
    prepare.mockResolvedValue({ state: 'cancellation_pending', closureId: 'closure-a' });
    getClosure.mockResolvedValue({ state: 'cancellation_pending', closureId: 'closure-a' });
    renderClosure();
    await userEvent.click(screen.getByRole('button', { name: 'Close account' }));
    const dialog = await screen.findByRole('alertdialog');
    const button = within(dialog).getByRole('button', { name: 'Close account' });
    expect(button).toBeDisabled();
    const checkbox = within(dialog).getByRole('checkbox', { name: 'I understand I’ll lose my remaining credits.' });
    await userEvent.click(within(dialog).getByText('I understand I’ll lose my remaining credits.'));
    expect(checkbox).toBeChecked();
    expect(button).toBeEnabled();
    await userEvent.keyboard('[Space]');
    expect(checkbox).not.toBeChecked();
    expect(button).toBeDisabled();
    expect(prepare).not.toHaveBeenCalled();
    await userEvent.keyboard('[Space]');
    await userEvent.click(button);
    expect(deleteUser).not.toHaveBeenCalled();
    const refresh = await screen.findByRole('button', { name: 'Check again' });
    expect(refresh).toBeEnabled();
    await userEvent.click(refresh);
    expect(getClosure).toHaveBeenCalledOnce();
  });

  it('should open the Add credits dialog for a pending Checkout and drop the notice once it opens', async () => {
    refuseFor({ state: 'redirect_required' });
    const review = vi.fn();
    renderClosure(binding, review);
    await prepareClosure();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You have a credit purchase you haven’t finished. Finish or cancel it, then close your account.',
    );
    expect(screen.queryByRole('link', { name: 'Email help@tau.new' })).not.toBeInTheDocument();
    // The sentence names an action and the control reaches it; the notice has done its job once the dialog is open.
    await userEvent.click(screen.getByRole('button', { name: 'Go to purchase' }));
    expect(review).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('should offer the dialog for a prepared quote the owner can discard or finish', async () => {
    refuseFor({ state: 'prepared', purpose: 'manual_topup' });
    renderClosure();
    await prepareClosure();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You have a credit purchase you haven’t finished. Finish or cancel it, then close your account.',
    );
    expect(screen.getByRole('button', { name: 'Go to purchase' })).toBeEnabled();
  });

  it('should send a paused saved-card payment back to Checkout through the dialog', async () => {
    refuseFor({ state: 'attention_required', attention: { action: 'continue_hosted' } });
    renderClosure();
    await prepareClosure();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You have a payment to finish first. Finish it, then close your account.',
    );
    expect(screen.getByRole('button', { name: 'Go to purchase' })).toBeEnabled();
    expect(screen.queryByRole('link', { name: 'Email help@tau.new' })).not.toBeInTheDocument();
  });

  it('should tell the owner to wait for an automatic reload and offer nothing to click', async () => {
    refuseFor({ state: 'prepared', purpose: 'automatic_topup' });
    renderClosure();
    await prepareClosure();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Auto-reload is buying credits right now. Try again in a few minutes.',
    );
    expect(screen.queryByRole('button', { name: 'Go to purchase' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Email help@tau.new' })).not.toBeInTheDocument();
  });

  it('should point a held payment at support instead of asking for an action the customer cannot take', async () => {
    refuseFor({ state: 'attention_required' });
    renderClosure();
    await prepareClosure();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A payment needs to be sorted out before you can close your account. Email help@tau.new for help.',
    );
    expect(screen.getByRole('link', { name: 'Email help@tau.new' })).toHaveAttribute('href', 'mailto:help@tau.new');
    expect(screen.queryByRole('button', { name: 'Go to purchase' })).not.toBeInTheDocument();
  });

  it('should tell the customer to wait for a payment that is still being processed', async () => {
    refuseFor({ state: 'processing' });
    renderClosure();
    await prepareClosure();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A payment is still processing. Wait a minute, then try again.',
    );
    expect(screen.queryByRole('link', { name: 'Email help@tau.new' })).not.toBeInTheDocument();
  });

  it('should hold closure for received funds whose credits have not landed and offer support', async () => {
    refuseFor({ state: 'funds_received' });
    renderClosure();
    await prepareClosure();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We’re still adding credits from your last payment. Try again in a few minutes, or email help@tau.new if this doesn’t clear.',
    );
    expect(screen.getByRole('link', { name: 'Email help@tau.new' })).toBeInTheDocument();
    // Nothing the customer can finish here, so no control that pretends otherwise.
    expect(screen.queryByRole('button', { name: 'Go to purchase' })).not.toBeInTheDocument();
  });

  it('should ask for a plain retry when the refusal raced a payment that just finished', async () => {
    refuseFor({ state: 'fulfilled' });
    renderClosure();
    await prepareClosure();
    expect(await screen.findByRole('alert')).toHaveTextContent('That payment is done. Try again.');
    expect(screen.queryByRole('link', { name: 'Email help@tau.new' })).not.toBeInTheDocument();
  });

  it('should say when the closure status could not be checked and still offer to prepare', async () => {
    current.mockRejectedValue(new Error('offline'));
    renderClosure();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t check whether your account is closing. Reload the page to try again.',
    );
    expect(screen.getByRole('button', { name: 'Close account' })).toBeInTheDocument();
  });

  it('invokes Better Auth only for a deletion-ready closure', async () => {
    current.mockResolvedValue({ state: 'ready_for_auth_deletion', closureId: 'closure-a' });
    renderClosure();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete account' }));
    expect(deleteUser).toHaveBeenCalledOnce();
  });

  it('does not render a delayed closure after the financial owner changes', async () => {
    let resolveBody!: (value: { state: string; closureId: string } | undefined) => void;
    current
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveBody = resolve;
        }),
      )
      .mockResolvedValue(undefined);
    const rendered = renderClosure();
    rendered.rerenderBinding({ ...binding, ownerId: testUserId('user-b') });
    resolveBody({ state: 'ready_for_auth_deletion', closureId: 'closure-a' });
    expect(await screen.findByText('Cancel your plan now and permanently delete your account.')).toBeInTheDocument();
    expect(screen.queryByText(/your plan is canceled/i)).toBeNull();
  });

  it.each([
    {
      state: 'closing',
      title: 'Closing your account',
      description: 'We’re canceling your plan. This can take a minute.',
      action: 'Check again',
    },
    {
      state: 'cancellation_pending',
      title: 'Closing your account',
      description: 'We’re canceling your plan. This can take a minute.',
      action: 'Check again',
    },
    {
      state: 'ready_for_auth_deletion',
      title: 'Your plan is canceled',
      description: 'One step left. Deleting your account is permanent.',
      action: 'Delete account',
    },
    {
      state: 'attention',
      title: 'We couldn’t close your account',
      description: 'Something needs fixing on our side. Email us and we’ll finish it for you.',
      action: 'Check again',
    },
  ])('says where a $state closure stands in plain words, never the wire state', async (row) => {
    const { state, title, description, action } = row;
    current.mockResolvedValue({ state, closureId: 'closure-a' });
    renderClosure();
    expect(await screen.findByRole('group', { name: title })).toHaveAccessibleDescription(description);
    expect(screen.getByRole('button', { name: action })).toBeEnabled();
    expect(screen.queryByText(/closure status|ready for auth deletion|cancellation pending/iu)).toBeNull();
  });

  it('says a closed account is closed and offers nothing more to do', async () => {
    current.mockResolvedValue({ state: 'closed', closureId: 'closure-a' });
    renderClosure();
    const row = await screen.findByRole('group', { name: 'Your account is closed' });
    expect(within(row).queryByRole('button')).toBeNull();
  });

  it('puts the consequence first and each alternative on its own line with its icon on the first line', async () => {
    renderClosure();
    await userEvent.click(screen.getByRole('button', { name: 'Close account' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveAccessibleDescription(
      'Your plan ends now and you lose any credits you have left. This can’t be undone.',
    );
    const alternatives = within(dialog).getAllByRole('listitem');
    expect(alternatives.map((item) => item.textContent)).toStrictEqual([
      'To keep your plan until the end of the billing period, cancel the plan in Billing instead.',
      'If you bought credits in the last 14 days and want a refund, email help@tau.new before you close.',
    ]);
    for (const item of alternatives) {
      // The icon box is one line tall and centres the icon, so it sits on the first line's centre whatever the text wraps to.
      const iconBox = item.querySelector('[data-slot=first-line-icon]');
      expect(iconBox).toHaveClass('h-lh', 'items-center');
      expect(iconBox?.querySelector('svg')).not.toBeNull();
      expect(iconBox?.parentElement).toHaveClass('items-start');
    }
    expect(dialog).not.toMatchTextContent(/cancelled|forfeited|top-up/iu);
  });
  describe('offline', () => {
    it('should disable Close account and say so in place, not read the status, and read it once online', async () => {
      const { setOffline } = renderClosure(binding, vi.fn(), offlineCopy);
      const row = screen.getByRole('group', { name: 'Close account' });
      expect(within(row).getByRole('button', { name: 'Close account' })).toBeDisabled();
      // The disabled control says why, as Improve Tau's row does.
      expect(within(row).getByRole('button', { name: 'Close account' })).toHaveAccessibleDescription(offlineCopy);
      expect(within(row).getByText(offlineCopy)).toBeInTheDocument();
      // A read that cannot reach the server would only say "Reload the page".
      expect(current).not.toHaveBeenCalled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      setOffline(undefined);
      expect(within(row).getByRole('button', { name: 'Close account' })).toBeEnabled();
      expect(within(row).queryByText(offlineCopy)).not.toBeInTheDocument();
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledOnce();
      });
    });

    it('should keep a deletion-ready closure visible offline with Delete account disabled', async () => {
      current.mockResolvedValue({ state: 'ready_for_auth_deletion', closureId: 'closure-a' });
      const { setOffline } = renderClosure();
      await screen.findByRole('group', { name: 'Your plan is canceled' });
      setOffline(offlineCopy);
      const row = screen.getByRole('group', { name: 'Your plan is canceled' });
      expect(row).toHaveAccessibleDescription('One step left. Deleting your account is permanent.');
      const remove = within(row).getByRole('button', { name: 'Delete account' });
      expect(remove).toBeDisabled();
      expect(remove).toHaveAccessibleDescription(offlineCopy);
      expect(within(row).getByText(offlineCopy)).toBeInTheDocument();
      await userEvent.click(remove);
      expect(deleteUser).not.toHaveBeenCalled();
    });

    it('should keep a closure that needs attention and its support link offline, with Check again disabled', async () => {
      current.mockResolvedValue({
        state: 'attention',
        closureId: 'closure-a',
        attention: { action: 'contact_support' },
      });
      const { setOffline } = renderClosure();
      await screen.findByRole('group', { name: 'We couldn’t close your account' });
      setOffline(offlineCopy);
      const row = screen.getByRole('group', { name: 'We couldn’t close your account' });
      expect(within(row).getByRole('link', { name: 'Email help@tau.new' })).toBeInTheDocument();
      expect(within(row).getByRole('button', { name: 'Check again' })).toBeDisabled();
    });

    it('should keep a closing account visible offline with Check again disabled', async () => {
      current.mockResolvedValue({ state: 'closing', closureId: 'closure-a' });
      const { setOffline } = renderClosure();
      await screen.findByRole('group', { name: 'Closing your account' });
      setOffline(offlineCopy);
      const row = screen.getByRole('group', { name: 'Closing your account' });
      expect(within(row).getByRole('button', { name: 'Check again' })).toBeDisabled();
      expect(within(row).getByText(offlineCopy)).toBeInTheDocument();
    });

    it('should keep the open confirmation offline with its Close account disabled and say why', async () => {
      const { setOffline } = renderClosure();
      await userEvent.click(screen.getByRole('button', { name: 'Close account' }));
      const dialog = await screen.findByRole('alertdialog');
      await userEvent.click(within(dialog).getByRole('checkbox'));
      setOffline(offlineCopy);
      expect(screen.getByRole('alertdialog')).toBe(dialog);
      expect(within(dialog).getByRole('checkbox')).toBeChecked();
      expect(within(dialog).getByRole('button', { name: 'Close account' })).toBeDisabled();
      expect(within(dialog).getByRole('button', { name: 'Close account' })).toHaveAccessibleDescription(offlineCopy);
      expect(within(dialog).getByText(offlineCopy)).toBeInTheDocument();
      expect(prepare).not.toHaveBeenCalled();

      setOffline(undefined);
      expect(within(dialog).getByRole('button', { name: 'Close account' })).toBeEnabled();
    });

    it('should not cancel a prepare already in flight when the page goes offline', async () => {
      let settle: (value: unknown) => void = () => undefined;
      prepare.mockReturnValue(
        new Promise((resolve) => {
          settle = resolve;
        }),
      );
      const { setOffline } = renderClosure();
      await prepareClosure();
      setOffline(offlineCopy);
      await act(async () => {
        settle({ state: 'cancellation_pending', closureId: 'closure-a' });
      });
      // The result of the request already sent still lands, from the one request id this page minted.
      expect(await screen.findByRole('group', { name: 'Closing your account' })).toBeInTheDocument();
      expect(prepare).toHaveBeenCalledOnce();
      expect(prepare.mock.calls[0]?.[1]).toBe('request-a');
    });

    it('should ignore a reconnect read that a newer prepare result overtook (stale answer, MC-R18)', async () => {
      let settlePrepare: (value: unknown) => void = () => undefined;
      prepare.mockReturnValue(
        new Promise((resolve) => {
          settlePrepare = resolve;
        }),
      );
      const { setOffline } = renderClosure();
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledOnce();
      });
      await prepareClosure();
      let settleRead: (value: unknown) => void = () => undefined;
      current.mockReturnValue(
        new Promise((resolve) => {
          settleRead = resolve;
        }),
      );
      setOffline(offlineCopy);
      setOffline(undefined);
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledTimes(2);
      });
      await act(async () => {
        settlePrepare({ state: 'ready_for_auth_deletion', closureId: 'closure-a' });
      });
      expect(await screen.findByRole('group', { name: 'Your plan is canceled' })).toBeInTheDocument();
      // The read was asked before the prepare answered: its older view must not replace the newer result.
      await act(async () => {
        settleRead(undefined);
      });
      expect(screen.getByRole('group', { name: 'Your plan is canceled' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete account' })).toBeEnabled();
    });

    it('should ignore a reconnect read that a newer Check again result overtook (stale answer, MC-R18)', async () => {
      current.mockResolvedValue({ state: 'closing', closureId: 'closure-a' });
      let settleCheck: (value: unknown) => void = () => undefined;
      getClosure.mockReturnValue(
        new Promise((resolve) => {
          settleCheck = resolve;
        }),
      );
      const { setOffline } = renderClosure();
      await userEvent.click(await screen.findByRole('button', { name: 'Check again' }));
      let settleRead: (value: unknown) => void = () => undefined;
      current.mockReturnValue(
        new Promise((resolve) => {
          settleRead = resolve;
        }),
      );
      setOffline(offlineCopy);
      setOffline(undefined);
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledTimes(2);
      });
      await act(async () => {
        settleCheck({ state: 'ready_for_auth_deletion', closureId: 'closure-a' });
      });
      expect(await screen.findByRole('group', { name: 'Your plan is canceled' })).toBeInTheDocument();
      // The read was asked before Check again answered: its older view must not replace the newer result.
      await act(async () => {
        settleRead({ state: 'closing', closureId: 'closure-a' });
      });
      expect(screen.getByRole('group', { name: 'Your plan is canceled' })).toBeInTheDocument();
    });

    /** A status read the test answers itself, in the order it chooses. */
    const deferredRead = (): { settle: (value: unknown) => void; fail: (error: Error) => void } => {
      const controls = { settle: (_value: unknown) => undefined as void, fail: (_error: Error) => undefined as void };
      current.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          controls.settle = resolve;
          controls.fail = reject;
        }),
      );
      return controls;
    };

    it('should ignore read A when it answers after the newer read B (stale answer, MC-R18)', async () => {
      const readA = deferredRead();
      const readB = deferredRead();
      const { setOffline } = renderClosure();
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledOnce();
      });
      setOffline(offlineCopy);
      setOffline(undefined);
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledTimes(2);
      });
      await act(async () => {
        readB.settle(undefined);
      });
      // Read A was asked before the page went offline: its older view must not replace read B's.
      await act(async () => {
        readA.settle({ state: 'closing', closureId: 'closure-a' });
      });
      expect(screen.getByRole('group', { name: 'Close account' })).toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Closing your account' })).not.toBeInTheDocument();
    });

    it('should not say Reload when read A fails offline, and show read B once it answers', async () => {
      const readA = deferredRead();
      const readB = deferredRead();
      const { setOffline } = renderClosure();
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledOnce();
      });
      vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
      try {
        await act(async () => {
          readA.fail(new TypeError('Failed to fetch'));
        });
        setOffline(offlineCopy);
        // The reconnect read retries; offline a reload would load nothing new (operator ruling).
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      } finally {
        vi.unstubAllGlobals();
      }
      setOffline(undefined);
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledTimes(2);
      });
      await act(async () => {
        readB.settle({ state: 'ready_for_auth_deletion', closureId: 'closure-a' });
      });
      expect(screen.getByRole('group', { name: 'Your plan is canceled' })).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('should not announce a status failure again while the reconnect read is on its way', async () => {
      const readA = deferredRead();
      deferredRead();
      const { setOffline } = renderClosure();
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledOnce();
      });
      await act(async () => {
        readA.fail(new Error('server error'));
      });
      expect(screen.getByRole('alert')).toBeInTheDocument();
      setOffline(offlineCopy);
      setOffline(undefined);
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledTimes(2);
      });
      // The new read is asked: the earlier failure is not re-announced while it waits for an answer.
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('should clear a status failure once a later read succeeds', async () => {
      const readA = deferredRead();
      const readB = deferredRead();
      const { setOffline } = renderClosure();
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledOnce();
      });
      await act(async () => {
        readA.fail(new Error('server error'));
      });
      expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t check whether your account is closing.');
      setOffline(offlineCopy);
      // Offline "Reload the page" would load nothing new: the notice waits for the reconnect read (O4).
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      setOffline(undefined);
      await vi.waitFor(() => {
        expect(current).toHaveBeenCalledTimes(2);
      });
      await act(async () => {
        readB.settle({ state: 'closing', closureId: 'closure-a' });
      });
      expect(screen.getByRole('group', { name: 'Closing your account' })).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('should keep a purchase notice offline but disable Go to purchase, which would start a payment', async () => {
      refuseFor({ state: 'redirect_required' });
      const review = vi.fn();
      const { setOffline } = renderClosure(binding, review);
      await prepareClosure();
      await screen.findByRole('alert');
      setOffline(offlineCopy);
      expect(screen.getByRole('alert')).toHaveTextContent(
        'You have a credit purchase you haven’t finished. Finish or cancel it, then close your account.',
      );
      const goToPurchase = screen.getByRole('button', { name: 'Go to purchase' });
      expect(goToPurchase).toBeDisabled();
      expect(goToPurchase).toHaveAccessibleDescription(offlineCopy);
      await userEvent.click(goToPurchase);
      expect(review).not.toHaveBeenCalled();
    });
  });
});
