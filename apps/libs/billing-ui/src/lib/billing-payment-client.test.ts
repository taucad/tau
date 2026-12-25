import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BillingPaymentConflict,
  followPaymentRedirect,
  getUnresolvedPaymentActions,
  prepareTopup,
} from '#lib/billing-payment-client.js';
import type { WirePaymentAction } from '@taucad/billing';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { testBillingSubjectId } from '@taucad/billing/testing/billing-ids.fixture';
import { paymentRequestIdSchema } from '@taucad/billing/billing-ids';

const requestOne = paymentRequestIdSchema.parse('request_1');

const recordBillingRevisionMinimum = vi.hoisted(() => vi.fn(async () => undefined));

/** The build target `opensPaymentsInBrowser` reads; the desktop case sets it. */
const buildTarget = vi.hoisted(() => ({ desktop: false }));
vi.mock('@taucad/ui-core/lib/build-target', () => ({
  get isDesktopTarget() {
    return buildTarget.desktop;
  },
}));
vi.mock('@taucad/utils/id', () => ({ randomUuid: () => 'request_1' }));
vi.mock('#db/billing-snapshot-store.js', () => ({ recordBillingRevisionMinimum }));
vi.mock('sonner', () => ({ toast: vi.fn() }));

const action = {
  version: 'payment-action-v1',
  actionId: 'topup_1',
  environment: 'development',
  ownerId: testUserId('user-a'),
  subjectId: testBillingSubjectId('account-a'),
  purpose: 'manual_topup',
  state: 'prepared',
  frozen: {
    offerId: 'offer_1',
    currency: 'usd',
    principalMinor: '2500',
    taxMinor: '0',
    grossMinor: '2500',
    maximumGrossMinor: '2500',
    creditAtoms: '25000000000',
    paymentMethod: null,
  },
  redirectUrl: null,
  attention: null,
  receipt: null,
  updatedAt: '2026-09-06T00:00:00.000Z',
};

describe('billing payment client', () => {
  beforeEach(() => {
    recordBillingRevisionMinimum.mockClear();
    vi.stubGlobal('fetch', vi.fn());
  });

  it('uses the purpose-only unresolved query', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify([action]), { status: 200 }));
    await getUnresolvedPaymentActions(
      {
        apiBaseUrl: 'https://api.tau.new',
        environment: 'development',
        ownerId: testUserId('user-a'),
      },
      'manual_topup',
    );
    expect(fetch).toHaveBeenCalledWith('https://api.tau.new/v1/billing/payment-actions?purpose=manual_topup', {
      credentials: 'include',
    });
  });

  it('posts the exact top-up quote request', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(action), { status: 200 }));
    await prepareTopup(
      {
        apiBaseUrl: 'https://api.tau.new',
        environment: 'development',
        ownerId: testUserId('user-a'),
      },
      {
        requestId: requestOne,
        amountMinor: '2500',
        method: 'saved_card',
        returnPath: '/work',
      },
    );
    const [url, init] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(url).toBe('https://api.tau.new/v1/billing/payment-actions/topup');
    expect(init?.method).toBe('POST');
    expect(init?.body).toEqual(expect.stringContaining('"amountMinor":"2500"'));
  });

  it('records a fulfilled purchase as the durable usage freshness minimum', async () => {
    const fulfilled = {
      ...action,
      state: 'fulfilled',
      receipt: {
        receiptId: 'journal-1',
        grantedCreditAtoms: '25000000000',
        revision: '9',
        chargedPaymentMethod: { brand: 'visa', last4: '4242' },
      },
    };
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(fulfilled), { status: 200 }));

    await prepareTopup(
      { apiBaseUrl: 'https://api.tau.new', environment: 'development', ownerId: testUserId('user-a') },
      {
        requestId: requestOne,
        amountMinor: '2500',
        method: 'saved_card',
        returnPath: '/',
      },
    );

    expect(recordBillingRevisionMinimum).toHaveBeenCalledWith({
      environment: 'development',
      ownerId: testUserId('user-a'),
      subjectId: testBillingSubjectId('account-a'),
      revision: '9',
    });
  });

  it('preserves an owned action on conflict', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ code: 'action_already_pending', action }), {
        status: 409,
      }),
    );
    await expect(
      prepareTopup(
        {
          apiBaseUrl: 'https://api.tau.new',
          environment: 'development',
          ownerId: testUserId('user-a'),
        },
        {
          requestId: requestOne,
          amountMinor: '2500',
          method: 'saved_card',
          returnPath: '/',
        },
      ),
    ).rejects.toMatchObject({ code: 'action_already_pending', action });
  });

  it('should surface an unknown 409 as a generic failure, never a cash-scope message', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: 'cash_scope_attention' }), {
        status: 409,
      }),
    );
    const refusal = await prepareTopup(
      {
        apiBaseUrl: 'https://api.tau.new',
        environment: 'development',
        ownerId: testUserId('user-a'),
      },
      {
        requestId: requestOne,
        amountMinor: '2500',
        method: 'checkout',
        returnPath: '/',
      },
    ).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal).not.toBeInstanceOf(BillingPaymentConflict);
    expect((refusal as Error).message).toBe('Billing payment request failed with 409');
  });

  it('rejects a response from another billing environment', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ ...action, environment: 'staging' }), {
        status: 200,
      }),
    );
    await expect(
      prepareTopup(
        {
          apiBaseUrl: 'https://api.tau.new',
          environment: 'development',
          ownerId: testUserId('user-a'),
        },
        {
          requestId: requestOne,
          amountMinor: '2500',
          method: 'saved_card',
          returnPath: '/',
        },
      ),
    ).rejects.toThrow('Payment action identity changed');
  });

  it.each([
    new Response(JSON.stringify(action), { status: 200 }),
    new Response(JSON.stringify({ code: 'action_already_pending', action }), { status: 409 }),
  ])('rejects delayed success and conflict after the financial generation changes', async (response) => {
    let resolveResponse: (value: Response) => void = () => undefined;
    vi.mocked(fetch).mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveResponse = resolve;
      }),
    );
    let current = true;
    const request = prepareTopup(
      {
        apiBaseUrl: 'https://api.tau.new',
        environment: 'development',
        ownerId: testUserId('user-a'),
        financialSession: { generation: 1, signal: new AbortController().signal, isCurrent: () => current },
      },
      {
        requestId: requestOne,
        amountMinor: '2500',
        method: 'saved_card',
        returnPath: '/',
      },
    );
    current = false;
    resolveResponse(response);
    await expect(request).rejects.toThrow('Financial session changed');
  });

  it('rejects an action owned by another authenticated owner', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify([{ ...action, ownerId: testUserId('user-b') }]), {
        status: 200,
      }),
    );
    await expect(
      getUnresolvedPaymentActions(
        {
          apiBaseUrl: 'https://api.tau.new',
          environment: 'development',
          ownerId: testUserId('user-a'),
        },
        'manual_topup',
      ),
    ).rejects.toThrow('Payment action identity changed');
  });

  it('accepts a first purchase whose financial account differs from its auth owner', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(action), { status: 200 }));
    await expect(
      prepareTopup(
        {
          apiBaseUrl: 'https://api.tau.new',
          environment: 'development',
          ownerId: testUserId('user-a'),
        },
        {
          requestId: requestOne,
          amountMinor: '2500',
          method: 'saved_card',
          returnPath: '/',
        },
      ),
    ).resolves.toMatchObject({ ownerId: testUserId('user-a'), subjectId: testBillingSubjectId('account-a') });
  });

  it('enforces a financial subject once C03 established it', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ ...action, subjectId: testBillingSubjectId('account-b') }), {
        status: 200,
      }),
    );
    await expect(
      prepareTopup(
        {
          apiBaseUrl: 'https://api.tau.new',
          environment: 'development',
          ownerId: testUserId('user-a'),
          subjectId: testBillingSubjectId('account-a'),
        },
        {
          requestId: requestOne,
          amountMinor: '2500',
          method: 'saved_card',
          returnPath: '/',
        },
      ),
    ).rejects.toThrow('Payment action identity changed');
  });

  it('rejects a session change while parsing an action body', async () => {
    let release!: (value: unknown) => void;
    const body = new Promise((resolve) => {
      release = resolve;
    });
    let isCurrent = true;
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => body } as Response);
    const pending = prepareTopup(
      {
        apiBaseUrl: 'https://api.tau.new',
        environment: 'development',
        ownerId: testUserId('user-a'),
        financialSession: { generation: 1, signal: new AbortController().signal, isCurrent: () => isCurrent },
      },
      {
        requestId: requestOne,
        amountMinor: '2500',
        method: 'saved_card',
        returnPath: '/',
      },
    );
    await Promise.resolve();
    isCurrent = false;
    release(action);
    await expect(pending).rejects.toThrow('Financial session changed');
  });
});

describe('followPaymentRedirect', () => {
  const open = {
    ...action,
    state: 'redirect_required',
    redirectUrl: 'https://checkout.stripe.com/c/pay/cs_test_1',
  } as unknown as WirePaymentAction;

  it('should navigate the page to Stripe on the web', () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { assign });
    try {
      expect(followPaymentRedirect(open)).toBe(true);
      expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_1');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should not navigate while the page reads offline, since the payment page could not load', () => {
    const assign = vi.fn();
    const openWindow = vi.fn();
    vi.stubGlobal('location', { assign });
    vi.stubGlobal('open', openWindow);
    vi.stubGlobal('navigator', { onLine: false });
    try {
      expect(followPaymentRedirect(open)).toBe(false);
      expect(assign).not.toHaveBeenCalled();
      expect(openWindow).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should open Stripe in the browser from the desktop app, whose window never leaves the app', () => {
    const assign = vi.fn();
    const openWindow = vi.fn();
    buildTarget.desktop = true;
    vi.stubGlobal('location', { assign });
    vi.stubGlobal('open', openWindow);
    try {
      expect(followPaymentRedirect(open)).toBe(true);
      expect(openWindow).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_1', '_blank', 'noopener');
      expect(assign).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      buildTarget.desktop = false;
    }
  });
});
