// @vitest-environment jsdom

// oxlint-disable-next-line import/no-unassigned-import -- registers DOM matchers for this test module
import '@testing-library/jest-dom/vitest';
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CloudBillingSettings } from '#cloud/settings-billing.funded.js';
import { purchaseNeedsConnectionCopy, settingsNeedConnectionCopy } from '#lib/offline-copy.js';

/** What the host handed Billing last: Billing's own rows cover what it does with it. */
const billing = vi.hoisted(() => ({ props: undefined as Record<string, unknown> | undefined, mounts: 0 }));
vi.mock('@taucad/billing-ui/components/settings/billing-settings', async () => {
  const { useEffect } = await import('react');
  return {
    BillingSettings: (props: Record<string, unknown>) => {
      billing.props = props;
      useEffect(() => {
        billing.mounts += 1;
      }, []);
      return <p>Billing</p>;
    },
  };
});
vi.mock('#components/auth/settings/account/email-deliverability-banner.js', () => ({
  EmailDeliverabilityBanner: (): undefined => undefined,
}));
vi.mock('#lib/auth-client.js', () => ({ authClient: {} }));

const setOnline = (onLine: boolean): void => {
  vi.stubGlobal('navigator', { ...globalThis.navigator, onLine });
  act(() => {
    globalThis.dispatchEvent(new Event(onLine ? 'online' : 'offline'));
  });
};

describe('CloudBillingSettings offline', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    billing.mounts = 0;
  });

  it('should keep Billing mounted offline and hand it the offline line, then take it back online', () => {
    setOnline(true);
    render(<CloudBillingSettings />);
    expect(billing.props?.['offlineCopy']).toBeUndefined();

    setOnline(false);
    // The section's line is the plural one; the purchase dialog's names what it cannot do.
    expect(billing.props?.['offlineCopy']).toBe(settingsNeedConnectionCopy.join('. '));
    expect(billing.props?.['purchaseOfflineCopy']).toBe(purchaseNeedsConnectionCopy.join('. '));
    expect(billing.mounts).toBe(1);

    setOnline(true);
    expect(billing.props?.['offlineCopy']).toBeUndefined();
    expect(billing.mounts).toBe(1);
  });
});
