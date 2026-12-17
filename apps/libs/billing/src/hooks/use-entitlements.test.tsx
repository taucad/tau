// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { entitlementsFromTier, serializeEntitlements } from '@taucad/billing';
// oxlint-disable-next-line no-restricted-imports -- test wrapper targets the adjacent TSX provider.
import { BillingSessionProvider } from './billing-session.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { entitlementsRefetchDelay, useEntitlements, useKernelTierRequirement } from '#hooks/use-entitlements.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

const billingQueryClient = new QueryClient();
const queryWrapper = ({ children }: { readonly children: ReactNode }) => (
  <QueryClientProvider client={billingQueryClient}>{children}</QueryClientProvider>
);

const wrapper = ({ children }: { readonly children: ReactNode }): React.JSX.Element => (
  <QueryClientProvider client={billingQueryClient}>
    <BillingSessionProvider value={{ apiBaseUrl: 'https://api.example', userId: testUserId('user') }}>
      {children}
    </BillingSessionProvider>
  </QueryClientProvider>
);

describe('useEntitlements', () => {
  beforeEach(() => {
    billingQueryClient.clear();
    billingQueryClient.setDefaultOptions({ queries: { retry: false } });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('returns free entitlements without fetching outside a provider', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useEntitlements(), { wrapper: queryWrapper });
    expect(result.current).toEqual({ ...entitlementsFromTier('free'), isResolved: false, isError: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches and parses signed-in entitlements', async () => {
    const expected = { ...entitlementsFromTier('pro'), paymentCollectionAvailable: true };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => serializeEntitlements(expected) }));
    const { result } = renderHook(() => useEntitlements(), { wrapper });
    await waitFor(() => {
      expect(result.current).toEqual({ ...expected, isResolved: true, isError: false });
    });
    expect(fetch).toHaveBeenCalledWith('https://api.example/v1/billing/entitlements', {
      credentials: 'include',
      signal: expect.any(AbortSignal) as AbortSignal,
    });
  });

  it('keeps an unresolved free fallback when the request fails', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useEntitlements(), { wrapper });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    expect(result.current).toEqual({ ...entitlementsFromTier('free'), isResolved: false, isError: false });
  });
});

describe('entitlementsRefetchDelay', () => {
  const asOf = new Date('2026-12-16T12:00:00.000Z');
  const at = (ms: number) => new Date(asOf.getTime() + ms);
  const pro = entitlementsFromTier('pro');
  const hour = 60 * 60 * 1000;

  it('does not refetch an answer with no lifecycle', () => {
    expect(entitlementsRefetchDelay(undefined)).toBe(false);
    expect(entitlementsRefetchDelay(pro)).toBe(false);
  });

  it('refetches just after a boundary within a day, measured on the server clock', () => {
    const answer = {
      ...pro,
      lifecycle: { kind: 'active', plan: 'pro', renewsAt: at(3 * hour) },
      asOf,
      nextTransitionAt: at(3 * hour),
    } as const;
    expect(entitlementsRefetchDelay(answer)).toBe(3 * hour + 1000);
  });

  it('leaves a boundary more than a day away to focus refetches', () => {
    const answer = {
      ...pro,
      lifecycle: { kind: 'active', plan: 'pro', renewsAt: at(30 * hour) },
      asOf,
      nextTransitionAt: at(30 * hour),
    } as const;
    expect(entitlementsRefetchDelay(answer)).toBe(false);
  });

  it('polls every five minutes while a renewal is being collected', () => {
    const answer = {
      ...pro,
      lifecycle: {
        kind: 'rollover',
        plan: 'pro',
        periodEndedAt: at(-hour),
        expected: 'renewal',
      },
      asOf,
      nextTransitionAt: at(6 * 24 * hour),
    } as const;
    expect(entitlementsRefetchDelay(answer)).toBe(5 * 60 * 1000);
  });

  it('refetches a boundary that has already passed at once', () => {
    const answer = {
      ...pro,
      lifecycle: { kind: 'active', plan: 'pro', renewsAt: at(-1) },
      asOf,
      nextTransitionAt: at(-1),
    } as const;
    expect(entitlementsRefetchDelay(answer)).toBe(1000);
  });
});

describe('useEntitlements boundary refetch', () => {
  beforeEach(() => {
    billingQueryClient.clear();
    billingQueryClient.setDefaultOptions({ queries: { retry: false } });
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks again once the next boundary passes', async () => {
    const asOf = new Date('2026-12-16T12:00:00.000Z');
    const boundary = new Date(asOf.getTime() + 10_000);
    const answer = {
      ...entitlementsFromTier('pro'),
      lifecycle: { kind: 'active', plan: 'pro', renewsAt: boundary },
      asOf,
      nextTransitionAt: boundary,
    } as const;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => serializeEntitlements(answer),
    });
    vi.stubGlobal('fetch', fetchMock);
    renderHook(() => useEntitlements(), { wrapper });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    await vi.advanceTimersByTimeAsync(11_500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('useKernelTierRequirement', () => {
  it('projects the required tier and unlock state', () => {
    const { result } = renderHook(() => useKernelTierRequirement('zoo'), { wrapper: queryWrapper });
    expect(result.current).toEqual({ requiredTier: 'pro', isUnlocked: false, isPro: true });
  });
});
