import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { entitlementsFromTier } from '@taucad/billing';
import { cloudSurfaces } from '#cloud/cloud-entries.js';
import type { CloudSurfacesModule } from '#cloud/cloud-entries.js';
import { CloudAccountClosure } from '#cloud/settings-billing.funded.js';
import { DataControlsSettings } from '#components/settings/data-controls-settings.js';
import { DeploymentSettingsProvider } from '#components/settings/deployment-settings-provider.js';
import { purchaseNeedsConnectionCopy, settingNeedsConnectionCopy } from '#lib/offline-copy.js';
import { FinancialSessionProvider } from '@taucad/billing-ui/providers/financial-session-provider';

/*
 * Data controls with the real Close account flow: a funded, confirmed deployment whose Cloud chunk is loaded, so the
 * row that reaches the server through `prepareAccountClosure` and `deleteUser` is on the page. Only the server calls
 * and the Add credits dialog are stand-ins.
 */
const deployment = vi.hoisted(() => {
  const mode: Record<string, string> = { state: 'funded', basis: 'confirmed', environment: 'staging' };
  return { mode };
});
vi.mock('#cloud/use-deployment-mode.js', () => ({
  useDeploymentMode: () => deployment.mode,
  useRetryDeploymentMode: () => vi.fn(),
}));
const lifecycle = vi.hoisted(() => {
  class PaymentPending extends Error {
    public action: unknown;
  }
  return { prepare: vi.fn(), current: vi.fn(), getClosure: vi.fn(), PaymentPending };
});
vi.mock('@taucad/billing-ui/lib/billing-lifecycle-client', () => ({
  AccountClosurePaymentPending: lifecycle.PaymentPending,
  prepareAccountClosure: lifecycle.prepare,
  getCurrentAccountClosure: lifecycle.current,
  getAccountClosure: lifecycle.getClosure,
}));
vi.mock('@taucad/billing/hooks/use-entitlements', () => ({
  useEntitlements: () => entitlementsFromTier('free'),
}));
vi.mock('react-router', () => ({
  useSearchParams: (): [URLSearchParams, () => void] => [new URLSearchParams(), vi.fn()],
  useParams: (): Record<string, string> => ({}),
}));
vi.mock('@better-auth-ui/react', () => ({
  useSession: () => ({ data: { user: { id: 'user-a' } }, isPending: false }),
}));
vi.mock('#lib/auth-client.js', () => ({ authClient: {} }));
vi.mock('#hooks/use-privacy-preferences.js', () => ({
  usePrivacyPreferences: () => ({
    preferences: { allowsAiTraining: false, allowsUsageMetrics: true },
    isLoading: false,
    error: undefined,
    updatePreferences: vi.fn(),
    isUpdating: false,
  }),
}));
vi.mock('#hooks/use-telemetry-purposes.js', () => ({
  useTelemetryPurposes: () => ({ canDecide: false, decide: vi.fn(), isDeciding: false }),
}));
vi.mock('#components/cookie-preferences.js', () => ({ CookiePreferencesDialog: (): undefined => undefined }));
vi.mock('@taucad/billing-ui/components/billing/use-billing-binding', () => ({
  useBillingBinding: () => ({ apiBaseUrl: 'https://api.tau.test', environment: 'staging', ownerId: 'user-a' }),
}));
/** The Add credits dialog has its own tests; here it only has to stay open, and mounted once, across the network. */
const topup = vi.hoisted(() => ({ mounts: 0, offlineCopy: undefined as string | undefined }));
vi.mock('@taucad/billing-ui/components/billing/topup-modal', async () => {
  const { useEffect } = await import('react');
  return {
    TopupModal: ({
      isOpen,
      offlineCopy,
    }: {
      readonly isOpen: boolean;
      readonly offlineCopy?: string;
    }): ReactElement | undefined => {
      topup.offlineCopy = offlineCopy;
      useEffect(() => {
        topup.mounts += 1;
      }, []);
      return isOpen ? <div role='dialog' aria-label='Add credits' /> : undefined;
    },
  };
});

const loaded = {
  status: 'loaded',
  module: { CloudAccountClosure } as unknown as CloudSurfacesModule,
} as const;

const offlineCopy = settingNeedsConnectionCopy.join('. ');

function Providers({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <FinancialSessionProvider>
        <DeploymentSettingsProvider>{children}</DeploymentSettingsProvider>
      </FinancialSessionProvider>
    </QueryClientProvider>
  );
}

const setOnline = (onLine: boolean): void => {
  vi.stubGlobal('navigator', { ...globalThis.navigator, onLine });
  act(() => {
    globalThis.dispatchEvent(new Event(onLine ? 'online' : 'offline'));
  });
};

let spies: Array<MockInstance<() => unknown>>;
beforeEach(() => {
  vi.clearAllMocks();
  topup.mounts = 0;
  deployment.mode = { state: 'funded', basis: 'confirmed', environment: 'staging' };
  lifecycle.current.mockResolvedValue(undefined);
  spies = [
    vi.spyOn(cloudSurfaces, 'load').mockImplementation(() => undefined),
    vi.spyOn(cloudSurfaces, 'state').mockReturnValue(loaded),
  ];
});
afterEach(() => {
  for (const spy of spies) {
    spy.mockRestore();
  }
  vi.unstubAllGlobals();
});

describe('DataControlsSettings offline, with account closure on the page', () => {
  it('disables Close account and says it needs a connection, in place, keeping the other rows usable', async () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    render(<DataControlsSettings />, { wrapper: Providers });

    const row = screen.getByRole('group', { name: 'Close account' });
    expect(within(row).getByText(offlineCopy)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Close account' })).toBeDisabled();
    // The disabled control says why in its own description, as Improve Tau's row does.
    expect(within(row).getByRole('button', { name: 'Close account' })).toHaveAccessibleDescription(offlineCopy);
    // The rest of Data controls keeps working on this device.
    expect(screen.getByRole('switch', { name: 'Share usage and diagnostics' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Manage' })).toBeEnabled();

    setOnline(true);
    expect(within(row).getByRole('button', { name: 'Close account' })).toBeEnabled();
    expect(within(row).queryByText(offlineCopy)).not.toBeInTheDocument();
    // Online again the row reads the closure status; the test waits for that read to land.
    await waitFor(() => {
      expect(lifecycle.current).toHaveBeenCalledOnce();
    });
    expect(await screen.findByRole('group', { name: 'Close account' })).toBeInTheDocument();
  });

  it('keeps a known closure state on the row offline, with the step that needs the server disabled', async () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
    lifecycle.current.mockResolvedValue({ state: 'ready_for_auth_deletion', closureId: 'closure-a' });
    render(<DataControlsSettings />, { wrapper: Providers });
    await screen.findByRole('group', { name: 'Your plan is canceled' });

    setOnline(false);
    const row = screen.getByRole('group', { name: 'Your plan is canceled' });
    expect(within(row).getByRole('button', { name: 'Delete account' })).toBeDisabled();
    expect(within(row).getByRole('button', { name: 'Delete account' })).toHaveAccessibleDescription(offlineCopy);
    expect(within(row).getByText(offlineCopy)).toBeInTheDocument();
  });

  it('lands a closure request already sent when the page goes offline before it returns', async () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
    let settle: (value: unknown) => void = () => undefined;
    lifecycle.prepare.mockReturnValue(
      new Promise((resolve) => {
        settle = resolve;
      }),
    );
    render(<DataControlsSettings />, { wrapper: Providers });
    await userEvent.click(screen.getByRole('button', { name: 'Close account' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('checkbox'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close account' }));

    setOnline(false);
    await act(async () => {
      settle({ state: 'cancellation_pending', closureId: 'closure-a' });
    });
    // Unmounting the flow offline would drop this result (and mint a new request id for the next attempt).
    expect(await screen.findByRole('group', { name: 'Closing your account' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled();
    setOnline(true);
    // Online again the row reads the closure status once more (mount, then reconnect); wait for it to land.
    await waitFor(() => {
      expect(lifecycle.current).toHaveBeenCalledTimes(2);
    });
    // This server stand-in answers that no closure is open, and the row shows that answer once it lands.
    expect(await screen.findByRole('group', { name: 'Close account' })).toBeInTheDocument();
    expect(lifecycle.prepare).toHaveBeenCalledOnce();
  });

  it('keeps an open Add credits dialog open when the page goes offline', async () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
    lifecycle.prepare.mockRejectedValue(
      Object.assign(new lifecycle.PaymentPending(), { action: { state: 'redirect_required' } }),
    );
    render(<DataControlsSettings />, { wrapper: Providers });
    await userEvent.click(screen.getByRole('button', { name: 'Close account' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('checkbox'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close account' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Go to purchase' }));
    expect(screen.getByRole('dialog', { name: 'Add credits' })).toBeInTheDocument();

    expect(topup.offlineCopy).toBeUndefined();
    setOnline(false);
    expect(screen.getByRole('dialog', { name: 'Add credits' })).toBeInTheDocument();
    expect(topup.mounts).toBe(1);
    // The dialog is told the page is offline, so it disables paying and says why.
    expect(topup.offlineCopy).toBe(purchaseNeedsConnectionCopy.join('. '));
  });

  it('renders no Close account row or offline notice offline while the funded basis is unconfirmed', () => {
    deployment.mode = { state: 'funded', basis: 'remembered', environment: 'staging' };
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    render(<DataControlsSettings />, { wrapper: Providers });
    // Neither the flow nor an offline stand-in for it: Improve Tau's own offline line is the only one on the page.
    expect(screen.queryByText('Close account')).not.toBeInTheDocument();
    expect(screen.queryAllByText(offlineCopy)).toHaveLength(1);
    expect(screen.getByRole('group', { name: 'Improve Tau for everyone' })).toHaveAccessibleDescription(offlineCopy);
    expect(lifecycle.current).not.toHaveBeenCalled();
  });

  it('renders no Close account row or offline notice offline on an unfunded server', () => {
    deployment.mode = { state: 'unfunded', basis: 'confirmed' };
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    render(<DataControlsSettings />, { wrapper: Providers });
    // Neither the flow nor an offline stand-in for it: Improve Tau's own offline line is the only one on the page.
    expect(screen.queryByText('Close account')).not.toBeInTheDocument();
    expect(screen.queryAllByText(offlineCopy)).toHaveLength(1);
    expect(screen.getByRole('group', { name: 'Improve Tau for everyone' })).toHaveAccessibleDescription(offlineCopy);
  });
});
