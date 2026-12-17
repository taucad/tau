import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as PaymentClient from '#lib/billing-payment-client.js';
import { CancelPlanSettings } from '#components/billing/cancel-plan-settings.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

/* The real shared redirect: only the request is a stand-in, so the row shows what a Billing caller does when its
 * answer arrives after the page went offline. */
const portal = vi.hoisted(() => ({ answer: (_action: unknown): void => undefined }));
vi.mock('#lib/billing-payment-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof PaymentClient>()),
  createPortalAction: async () =>
    new Promise((resolve) => {
      portal.answer = resolve;
    }),
}));

const binding = {
  apiBaseUrl: 'https://api.tau.new',
  environment: 'development',
  ownerId: testUserId('user-a'),
} as const;

describe('CancelPlanSettings when the page goes offline with a request in flight', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not leave for the payment page that answers after the page went offline', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...globalThis.location, assign });
    render(<CancelPlanSettings binding={binding} />);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel plan' }));

    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    await act(async () => {
      portal.answer({
        state: 'redirect_required',
        redirectUrl: 'https://billing.stripe.com/p/session_1',
        actionId: 'portal_1',
        ownerId: testUserId('user-a'),
        environment: 'development',
      });
    });

    // Navigating offline would land on the browser's error page and end the Settings session.
    expect(assign).not.toHaveBeenCalled();
  });
});
