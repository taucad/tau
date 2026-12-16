import { describe, expect, it } from 'vitest';
import type { TierSubscription } from '#subscription-tier.js';
import { subscriptionTierAssuranceOf, subscriptionTierOf } from '#subscription-tier.js';

const now = Date.UTC(2026, 9, 29);
const later = new Date(now + 86_400_000);
const earlier = new Date(now - 86_400_000);
const longAgo = new Date(now - 10 * 86_400_000);

const sub = (overrides: Partial<TierSubscription> = {}): TierSubscription => ({
  id: 'sub-1',
  plan: 'pro',
  slotState: 'current',
  paidThrough: later,
  cancelAtPeriodEnd: false,
  failedRenewalInvoiceId: null,
  graceEndsAt: null,
  ...overrides,
});

describe('subscriptionTierOf', () => {
  it('names the deciding subscription only while it is paid', () => {
    const paid = sub();
    expect(subscriptionTierOf([paid], now)).toEqual({ tier: 'pro', row: paid });

    const lapsed = sub({
      slotState: 'ended',
      cancelAtPeriodEnd: true,
      paidThrough: earlier,
    });
    expect(subscriptionTierOf([lapsed], now)).toEqual({
      tier: 'free',
      row: undefined,
    });
  });

  it('keeps the plan while a running renewal is settled', () => {
    expect(subscriptionTierOf([sub({ paidThrough: earlier })], now).tier).toBe('pro');
  });
});

describe('subscriptionTierAssuranceOf', () => {
  it('assures a paid tier', () => {
    expect(subscriptionTierAssuranceOf([sub()], now)).toEqual({
      tier: 'pro',
      assured: true,
    });
    expect(subscriptionTierAssuranceOf([sub({ plan: 'enterprise' })], now)).toEqual({
      tier: 'enterprise',
      assured: true,
    });
  });

  it('assures free for an account with no subscription at all', () => {
    expect(subscriptionTierAssuranceOf([], now)).toEqual({
      tier: 'free',
      assured: true,
    });
  });

  it('assures free for an ended subscription on a plan it recognises', () => {
    const lapsed = sub({ slotState: 'ended', paidThrough: earlier });

    expect(subscriptionTierAssuranceOf([lapsed], now)).toEqual({
      tier: 'free',
      assured: true,
    });
  });

  it('withholds assurance when a running window ran out with no confirmed outcome', () => {
    expect(subscriptionTierAssuranceOf([sub({ paidThrough: longAgo })], now)).toEqual({
      tier: 'free',
      assured: false,
    });
  });

  it('withholds assurance when the deciding plan name is unrecognised', () => {
    /* Access is Free either way. What differs is that nobody established the account is free, which the reuse and
     * training purposes refuse on. */
    expect(subscriptionTierAssuranceOf([sub({ plan: 'team-2027' })], now)).toEqual({ tier: 'free', assured: false });
    expect(subscriptionTierAssuranceOf([sub({ plan: 'team-2027', paidThrough: earlier })], now)).toEqual({
      tier: 'free',
      assured: false,
    });
  });

  it('forgets an unrecognised plan once it has ended', () => {
    const ended = sub({
      plan: 'team-2027',
      slotState: 'ended',
      paidThrough: earlier,
    });

    expect(subscriptionTierAssuranceOf([ended], now)).toEqual({
      tier: 'free',
      assured: true,
    });
  });

  it('assures the tier a renewal grace keeps alive', () => {
    const grace = sub({
      paidThrough: earlier,
      failedRenewalInvoiceId: 'in_1',
      graceEndsAt: later,
    });

    expect(subscriptionTierAssuranceOf([grace], now)).toEqual({
      tier: 'pro',
      assured: true,
    });
  });
});
