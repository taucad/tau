import { beforeEach, describe, expect, it } from 'vitest';
import { purgePendingPaymentActions } from '#lib/pending-payment-actions-purge.js';
import {
  forgetPendingPaymentAction,
  pendingPaymentActionLifetimeMilliseconds,
  pendingPaymentActions,
  rememberPendingPaymentAction,
} from '#lib/pending-payment-actions.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { paymentActionIdSchema } from '@taucad/billing/billing-ids';

const first = paymentActionIdSchema.parse('pa_1');
const second = paymentActionIdSchema.parse('pa_2');

/* Adaptive app deployment mode D14: a desktop's opened payments, per identity, for a day, cleared by the purge. */
describe('pending payment actions', () => {
  const alice = { environment: 'staging', ownerId: testUserId('alice') };
  const bob = { environment: 'staging', ownerId: testUserId('bob') };

  beforeEach(() => {
    localStorage.clear();
  });

  it('should keep an action per identity across a reload, and forget it once announced', () => {
    rememberPendingPaymentAction({ actionId: first, ...alice, openedAt: 1000 });
    rememberPendingPaymentAction({ actionId: second, ...bob, openedAt: 1000 });
    expect(pendingPaymentActions(alice, 2000)).toEqual([first]);
    forgetPendingPaymentAction(first);
    expect(pendingPaymentActions(alice, 2000)).toEqual([]);
    expect(pendingPaymentActions(bob, 2000)).toEqual([second]);
  });

  it('should expire an action after 24 hours', () => {
    rememberPendingPaymentAction({ actionId: first, ...alice, openedAt: 0 });
    expect(pendingPaymentActions(alice, pendingPaymentActionLifetimeMilliseconds - 1)).toEqual([first]);
    expect(pendingPaymentActions(alice, pendingPaymentActionLifetimeMilliseconds)).toEqual([]);
  });

  /* The Core purge repeats the store's key (gate G1): this row holds the two together. */
  it("should be cleared by the owner's purge, keeping only the new owner's", () => {
    rememberPendingPaymentAction({ actionId: first, ...alice, openedAt: 1 });
    rememberPendingPaymentAction({ actionId: second, ...bob, openedAt: 1 });
    purgePendingPaymentActions(bob);
    expect(pendingPaymentActions(alice, 2)).toEqual([]);
    expect(pendingPaymentActions(bob, 2)).toEqual([second]);
    purgePendingPaymentActions();
    expect(pendingPaymentActions(bob, 2)).toEqual([]);
  });

  it('should keep a row whose ids no kind has, and follow the others', () => {
    const rows = [
      { actionId: 'an action of an earlier build', ...alice, openedAt: 1 },
      { actionId: 'pa_1', environment: 'staging', ownerId: 'an owner of an earlier build', openedAt: 1 },
      { actionId: '', environment: 'staging', ownerId: '', openedAt: 1 },
    ];
    localStorage.setItem('tau-pending-payment-actions', JSON.stringify(rows));
    rememberPendingPaymentAction({ actionId: second, ...alice, openedAt: 1 });
    expect(pendingPaymentActions(alice, 2)).toEqual([second]);
    expect(JSON.parse(localStorage.getItem('tau-pending-payment-actions') ?? '')).toEqual([
      ...rows,
      { actionId: second, ...alice, openedAt: 1 },
    ]);
  });

  it('should read a corrupt store as empty', () => {
    localStorage.setItem('tau-pending-payment-actions', '{bad');
    expect(pendingPaymentActions(alice, 1)).toEqual([]);
  });
});
