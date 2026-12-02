import { act, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { entitlementsFromTier } from '@taucad/billing';
import { cloudSurfaces } from '#cloud/cloud-entries.js';
import type { CloudSurfacesModule } from '#cloud/cloud-entries.js';
import { CloudAccountClosure } from '#cloud/settings-billing.funded.js';
import { DataControlsSettings } from '#components/settings/data-controls-settings.js';
import { DeploymentSettingsProvider } from '#components/settings/deployment-settings-provider.js';
import { settingNeedsConnectionCopy } from '#lib/offline-copy.js';

/*
 * Data controls with the real Close account facade: a funded, confirmed deployment whose Cloud chunk is loaded, so the
 * row that reaches the server through `prepareAccountClosure` and `deleteUser` is on the page.
 */
vi.mock('#cloud/use-deployment-mode.js', () => ({
  useDeploymentMode: () => ({ state: 'funded', basis: 'confirmed', environment: 'staging' }),
  useRetryDeploymentMode: () => vi.fn(),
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
// The closure flow has its own lifecycle tests; here it only has to be on the page or not.
vi.mock('@taucad/billing-ui/components/billing/use-billing-binding', () => ({
  useBillingBinding: () => ({ apiBaseUrl: 'https://api.tau.test' }),
}));
vi.mock('@taucad/billing-ui/components/billing/account-closure-settings', () => ({
  AccountClosureSettings: (): ReactElement => <div>Closure flow</div>,
}));
vi.mock('@taucad/billing-ui/components/billing/topup-modal', () => ({ TopupModal: (): undefined => undefined }));

const loaded = {
  status: 'loaded',
  module: { CloudAccountClosure } as unknown as CloudSurfacesModule,
} as const;

let spies: Array<MockInstance<() => unknown>>;
beforeEach(() => {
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
  it('disables Close account and says it needs a connection, in place, keeping the other rows usable', () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    render(<DataControlsSettings />, { wrapper: DeploymentSettingsProvider });

    const row = screen.getByRole('group', { name: 'Close account' });
    expect(row).toHaveAccessibleDescription(settingNeedsConnectionCopy.join('. '));
    expect(within(row).getByRole('button', { name: 'Close account' })).toBeDisabled();
    expect(screen.queryByText('Closure flow')).not.toBeInTheDocument();
    // The rest of Data controls keeps working on this device.
    expect(screen.getByRole('switch', { name: 'Share usage and diagnostics' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Manage' })).toBeEnabled();

    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
    act(() => {
      globalThis.dispatchEvent(new Event('online'));
    });
    expect(screen.getByText('Closure flow')).toBeInTheDocument();
  });
});
