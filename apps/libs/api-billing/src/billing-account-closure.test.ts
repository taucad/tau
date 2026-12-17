/**
 * The account closure as its owner reads it: the stored credit account is the subject, and a stored value that does
 * not parse as the subject kind is answered as it is, never failing the read (OQ-B6).
 */
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { billingAccountClosure } from '@taucad/api-database/schema';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { testBillingSubjectId } from '@taucad/billing/testing/billing-ids.fixture';
import { projectAccountClosure } from '#billing-account-closure.service.js';

const at = new Date('2026-12-01T00:00:00.000Z');
const row = (accountId: string): typeof billingAccountClosure.$inferSelect => ({
  id: 'closure-1',
  accountId,
  bindingId: 'binding-1',
  environment: 'development',
  requestId: 'request-1',
  requestHash: 'hash',
  state: 'closing',
  generation: 0n,
  leaseUntil: null,
  nextAttemptAt: at,
  attemptCount: 0,
  requestedAt: at,
  bindingRevokedAt: at,
  obligationsFrozenAt: at,
  authDeletedAt: null,
  closedAt: null,
  attentionCode: null,
  updatedAt: at,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('projectAccountClosure', () => {
  it('answers the stored credit account as the subject kind', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    expect(projectAccountClosure(row('acct-a'), testUserId('user-a'))).toMatchObject({
      closureId: 'closure-1',
      ownerId: testUserId('user-a'),
      subjectId: testBillingSubjectId('acct-a'),
      state: 'closing',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('answers a stored credit account that is not a subject id as it is, with a warning naming the closure only', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    expect(projectAccountClosure(row('acct a/b'), testUserId('user-a'))).toMatchObject({
      closureId: 'closure-1',
      subjectId: 'acct a/b',
    });
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain('closure-1');
    expect(String(warn.mock.calls[0]?.[0])).not.toContain('acct a/b');
  });
});
