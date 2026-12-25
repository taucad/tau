// oxlint-disable-next-line import/no-unassigned-import -- side-effect import polyfills IndexedDB for tests
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { act, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wireUsageSnapshotSchema } from '@taucad/billing';
import { BillingSessionProvider, useBillingSession } from '@taucad/billing/hooks/billing-session';
import { useCredits } from '@taucad/billing/hooks/use-credits';
import type { UsageSnapshotQuery } from '@taucad/billing/hooks/use-usage-snapshot';
import {
  canonicalUsageQueryKey,
  readBillingRevisionMinimum,
  readSavedUsage,
  recordBillingRevisionMinimum,
  useBillingRevisionMinimum,
  useSavedUsage,
  writeSavedUsage,
} from '#db/billing-snapshot-store.js';
import {
  awaitTransaction,
  openDatabase,
  profileId,
  profileStoreName,
  purgeSavedUsage,
  readAll,
  schemaVersion,
} from '#db/billing-snapshot-database.js';
import { FinancialSessionProvider, FinancialSessionScope } from '#providers/financial-session-provider.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import type { UserId } from '@taucad/types/user-id';
import { testBillingSubjectId } from '@taucad/billing/testing/billing-ids.fixture';

const timestamp = '2026-09-12T00:00:00.000Z';
const groupTotals = { accountDeltaCreditAtoms: '-12345', netUsedCreditAtoms: '12345', eventCount: '1' };

const receipt = (operationId: string) => ({
  schemaVersion: 1,
  environment: 'development',
  ownerId: testUserId('user-a'),
  subjectId: testBillingSubjectId('account-a'),
  operationId,
  baseTransactionId: `txn_${operationId}`,
  terminalRevision: '7',
  policyVersion: 'policy_1',
  activationId: 'activation_1',
  meterContractId: 'meter_1',
  category: 'llm',
  model: { id: 'openai-gpt-5.6-luna', displayName: 'Luna', providerId: 'openai' },
  activity: { kind: 'agent', projectHint: null, chatHint: null, parentAttemptKey: null },
  historyVersion: 1,
  admittedAt: timestamp,
  dispatchIntentAt: timestamp,
  usageOccurredAt: timestamp,
  evidenceOccurredAt: timestamp,
  timingStatus: 'dispatch_intent',
  kind: 'base',
  resolvedAt: timestamp,
  executionStatus: 'succeeded',
  customerState: 'settled',
  authorizedMaxCreditAtoms: '20000',
  chargedCreditAtoms: '12345',
  accountDeltaCreditAtoms: '-12345',
  meteringStatus: 'complete',
  meterItems: [],
  tokens: {
    status: 'complete',
    uncachedInput: '1000',
    cacheRead: '0',
    cacheWrite: '0',
    inputTotal: '1000',
    output: '50',
    reasoning: '10',
  },
});

const buildSnapshot = (
  overrides: Record<string, unknown> = {},
  rows = [receipt('op_1')],
): ReturnType<typeof wireUsageSnapshotSchema.parse> =>
  wireUsageSnapshotSchema.parse({
    schemaVersion: 1,
    environment: 'development',
    ownerId: testUserId('user-a'),
    subjectId: testBillingSubjectId('account-a'),
    snapshotRevision: '7',
    asOf: timestamp,
    query: {
      preset: 'last_30_days',
      fromDate: '2026-08-13',
      toDate: '2026-09-12',
      timeZone: 'UTC',
      models: [],
      activities: [],
      projects: [],
    },
    coverage: {
      historyStart: null,
      legacyBefore: null,
      complete: true,
      detailComplete: true,
      excludedUnknownTimeCount: '0',
    },
    availability: { state: 'available', reason: null },
    totals: groupTotals,
    rows: { items: rows, nextCursor: null, complete: true },
    ...overrides,
  });

const snapshotA = buildSnapshot();
const session = { environment: 'development', ownerId: testUserId('user-a') };
const usageQuery: UsageSnapshotQuery = { range: 'last_30_days', models: [], activities: [], projects: [] };
const queryKey = canonicalUsageQueryKey(usageQuery);

/** The record shape the store writes, read back without going through the store. */
const rawRecords = async (): Promise<Array<{ key: string; ownerId: string }>> =>
  new Promise((resolve) => {
    const open = indexedDB.open('tau-billing', 1);
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction('usageSnapshots', 'readonly').objectStore('usageSnapshots').getAll();
      request.addEventListener('success', () => {
        db.close();
        resolve(request.result as Array<{ key: string; ownerId: string }>);
      });
    };
  });

const writeRaw = async (key: string, value: Record<string, unknown>): Promise<void> =>
  new Promise((resolve) => {
    const open = indexedDB.open('tau-billing', 1);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction('usageSnapshots', 'readwrite');
      transaction.objectStore('usageSnapshots').put({ key, ...value });
      transaction.addEventListener('complete', () => {
        db.close();
        resolve();
      });
    };
  });

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  // An unscoped purge also lifts the module-level owner restriction left by a previous case.
  await purgeSavedUsage();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('billing snapshot store', () => {
  // ── Envelope-scoped persistence ──────────────────────────────────────────
  it('should save a snapshot and read it back for the same canonical query', async () => {
    await expect(writeSavedUsage(snapshotA, queryKey, 'a@example.test')).resolves.toBe('saved');

    await expect(readSavedUsage(queryKey, session)).resolves.toEqual({
      snapshot: snapshotA,
      label: 'a@example.test',
    });
  });

  it('should fall back to the subject when no display label was stored', async () => {
    await writeSavedUsage(snapshotA, queryKey);

    await expect(readSavedUsage(queryKey, session)).resolves.toMatchObject({ label: 'account-a' });
  });

  it('should key a different canonical query separately', async () => {
    await writeSavedUsage(snapshotA, queryKey);

    await expect(readSavedUsage(canonicalUsageQueryKey({ range: 'all_time' }), session)).resolves.toBeUndefined();
  });

  it('should normalize property order so an equivalent query hits the same record', () => {
    const left: UsageSnapshotQuery = { range: 'custom', startDate: '2026-08-13', endDate: '2026-09-12' };
    const right: UsageSnapshotQuery = { endDate: '2026-09-12', range: 'custom', startDate: '2026-08-13' };

    expect(canonicalUsageQueryKey(left)).toBe(canonicalUsageQueryKey(right));
  });

  // ── Cross-account and corrupt records ────────────────────────────────────
  it('should never return a record belonging to another owner', async () => {
    await writeSavedUsage(snapshotA, queryKey);

    await expect(
      readSavedUsage(queryKey, { environment: 'development', ownerId: testUserId('user-b') }),
    ).resolves.toBeUndefined();
  });

  it('should never return a record from another environment', async () => {
    await writeSavedUsage(snapshotA, queryKey);

    await expect(
      readSavedUsage(queryKey, { environment: 'staging', ownerId: testUserId('user-a') }),
    ).resolves.toBeUndefined();
  });

  it('should read the selected profile on a cold start with no resolved session', async () => {
    await writeSavedUsage(snapshotA, queryKey);

    await expect(readSavedUsage(queryKey)).resolves.toMatchObject({ snapshot: snapshotA });
  });

  it('should remove a record that no longer validates instead of rendering it', async () => {
    await writeSavedUsage(snapshotA, queryKey);
    const [stored] = await rawRecords();
    await writeRaw(stored?.key ?? '', {
      environment: 'development',
      ownerId: testUserId('user-a'),
      subjectId: testBillingSubjectId('account-a'),
      queryKey,
      savedAt: Date.now(),
      rowCount: 1,
      snapshot: { ...snapshotA, totals: { netUsedCreditAtoms: '12345' } },
    });

    await expect(readSavedUsage(queryKey, session)).resolves.toBeUndefined();
    await expect(rawRecords()).resolves.toHaveLength(0);
  });

  it('should refuse a saved revision older than a known receipt revision', async () => {
    await writeSavedUsage(snapshotA, queryKey);

    await expect(readSavedUsage(queryKey, session, '8')).resolves.toBeUndefined();
    await expect(readSavedUsage(queryKey, session, '7')).resolves.toMatchObject({ snapshot: snapshotA });
  });

  it('should persist an owned receipt minimum and apply it after a cold restart', async () => {
    await writeSavedUsage(snapshotA, queryKey);
    await recordBillingRevisionMinimum({
      environment: 'development',
      ownerId: testUserId('user-a'),
      subjectId: testBillingSubjectId('account-a'),
      revision: '8',
    });

    await expect(readBillingRevisionMinimum(session)).resolves.toEqual({
      environment: 'development',
      ownerId: testUserId('user-a'),
      subjectId: testBillingSubjectId('account-a'),
      revision: '8',
    });
    await expect(readSavedUsage(queryKey, session)).resolves.toBeUndefined();
    await expect(
      readBillingRevisionMinimum({ environment: 'development', ownerId: testUserId('user-b') }),
    ).resolves.toBeUndefined();
  });

  it('should give no fence for a stored profile whose owner is not a user id, and leave the profile in place', async () => {
    const db = await openDatabase();
    const profile = {
      id: profileId,
      schemaVersion,
      environment: 'development',
      ownerId: 'a/b',
      subjectId: 'account-a',
      minimumRevision: '8',
      selectedAt: '2026-10-01T00:00:00.000Z',
    };
    const transaction = db!.transaction(profileStoreName, 'readwrite');
    transaction.objectStore(profileStoreName).put(profile);
    await awaitTransaction(transaction);
    db!.close();

    await expect(readBillingRevisionMinimum()).resolves.toBeUndefined();
    const reopened = await openDatabase();
    await expect(readAll(reopened!)).resolves.toMatchObject({ profile });
    reopened!.close();
  });

  // ── Local ceiling ────────────────────────────────────────────────────────
  it('should evict the oldest query pages past the 1,000 row ceiling', async () => {
    let clock = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      clock += 1000;
      return clock;
    });
    const fullPage = buildSnapshot(
      {},
      Array.from({ length: 200 }, (_, index) => receipt(`op_${index}`)),
    );
    const keys = Array.from({ length: 6 }, (_, index) =>
      canonicalUsageQueryKey({ range: 'custom', cursor: `c${index}` }),
    );
    // The store's mutex runs these in submission order, so each save sees the
    // previous one's record when it evaluates the ceiling.
    await Promise.all(keys.map(async (key) => writeSavedUsage(fullPage, key)));

    await expect(readSavedUsage(keys[0] ?? '', session)).resolves.toBeUndefined();
    await expect(readSavedUsage(keys[5] ?? '', session)).resolves.toMatchObject({ snapshot: fullPage });
    await expect(rawRecords()).resolves.toHaveLength(5);
  });

  // ── Purge ────────────────────────────────────────────────────────────────
  it('should clear every snapshot and the profile on an unscoped purge', async () => {
    await writeSavedUsage(snapshotA, queryKey);

    await purgeSavedUsage();

    await expect(readSavedUsage(queryKey, session)).resolves.toBeUndefined();
    await expect(readSavedUsage(queryKey)).resolves.toBeUndefined();
    await expect(rawRecords()).resolves.toHaveLength(0);
  });

  it('should keep the newly bound owner and drop the previous one', async () => {
    const snapshotB = buildSnapshot({ ownerId: testUserId('user-b'), subjectId: testBillingSubjectId('account-b') }, [
      { ...receipt('op_b'), ownerId: testUserId('user-b'), subjectId: testBillingSubjectId('account-b') },
    ]);
    await writeSavedUsage(snapshotA, queryKey);
    await writeSavedUsage(snapshotB, queryKey);

    await purgeSavedUsage({ environment: 'development', ownerId: testUserId('user-b') });

    await expect(
      readSavedUsage(queryKey, { environment: 'development', ownerId: testUserId('user-a') }),
    ).resolves.toBeUndefined();
    await expect(
      readSavedUsage(queryKey, { environment: 'development', ownerId: testUserId('user-b') }),
    ).resolves.toMatchObject({
      snapshot: snapshotB,
    });
    await expect(rawRecords()).resolves.toHaveLength(1);
  });

  it('should remove records whose stored ids no kind has, and keep the bound owner', async () => {
    await writeSavedUsage(snapshotA, queryKey);
    await writeRaw('text', { environment: 'development', ownerId: 'an owner', subjectId: 'an account' });
    await writeRaw('empty', { environment: 'development', ownerId: '', subjectId: '' });
    await writeRaw('missing', { environment: 'development' });

    await purgeSavedUsage(session);

    const kept = await rawRecords();
    expect(kept.map((record) => record.ownerId)).toEqual([session.ownerId]);
    await expect(readSavedUsage(queryKey, session)).resolves.toMatchObject({ snapshot: snapshotA });
  });

  it('should refuse a save for an owner the last purge did not keep', async () => {
    // The other tab still renders user-a; its refetch after the purge broadcast must not write user-a back.
    await writeSavedUsage(snapshotA, queryKey);
    await purgeSavedUsage({ environment: 'development', ownerId: testUserId('user-b') });

    await expect(writeSavedUsage(snapshotA, queryKey)).resolves.toBe('stale');

    await expect(rawRecords()).resolves.toHaveLength(0);
    await expect(readSavedUsage(queryKey)).resolves.toBeUndefined();
  });

  it('should clear everything and refuse every save after a purge that keeps nobody, until a purge names an owner', async () => {
    await writeSavedUsage(snapshotA, queryKey);

    await purgeSavedUsage('nobody');

    await expect(rawRecords()).resolves.toHaveLength(0);
    await expect(writeSavedUsage(snapshotA, queryKey)).resolves.toBe('stale');
    await expect(rawRecords()).resolves.toHaveLength(0);

    await purgeSavedUsage({ environment: 'development', ownerId: testUserId('user-a') });

    await expect(writeSavedUsage(snapshotA, queryKey)).resolves.toBe('saved');
    await expect(rawRecords()).resolves.toHaveLength(1);
  });

  it('should discard a save that was already in flight when a purge started', async () => {
    const pending = writeSavedUsage(snapshotA, queryKey);
    const purged = purgeSavedUsage();

    await expect(pending).resolves.toBe('stale');
    await purged;
    await expect(readSavedUsage(queryKey, session)).resolves.toBeUndefined();
  });

  // ── Storage unavailable ──────────────────────────────────────────────────
  it('should report offline saving as unavailable when storage is disabled', async () => {
    vi.stubGlobal('indexedDB', undefined);

    await expect(writeSavedUsage(snapshotA, queryKey)).resolves.toBe('unavailable');
    await expect(readSavedUsage(queryKey, session)).resolves.toBeUndefined();
    await expect(purgeSavedUsage()).resolves.toBeUndefined();
  });

  // ── React view across a first sign-in ────────────────────────────────────
  it('should never fence a first owner with the saved minimum read while identity was unknown', async () => {
    await recordBillingRevisionMinimum({
      environment: 'development',
      ownerId: testUserId('user-b'),
      subjectId: testBillingSubjectId('account-b'),
      revision: '9',
    });
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requests.push(url);
        return new Response('{}', { status: 503 });
      }),
    );
    const renders: Array<{ readonly userId: string | undefined; readonly minimumOwner: string | undefined }> = [];
    const Probe = (): undefined => {
      const { userId } = useBillingSession();
      const minimum = useBillingRevisionMinimum();
      useCredits(minimum);
      renders.push({ userId, minimumOwner: minimum?.ownerId });
      return undefined;
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (userId: UserId | undefined): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>
        <FinancialSessionProvider>
          <FinancialSessionScope
            identity={
              userId === undefined
                ? undefined
                : { apiBaseUrl: 'https://api', environment: 'development', ownerId: userId }
            }
          >
            <BillingSessionProvider value={{ apiBaseUrl: 'https://api', environment: 'development', userId }}>
              <Probe />
            </BillingSessionProvider>
          </FinancialSessionScope>
        </FinancialSessionProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(undefined));
    await waitFor(() => {
      expect(renders.at(-1)?.minimumOwner).toBe('user-b');
    });

    rerender(tree(testUserId('user-a')));
    await waitFor(() => {
      expect(requests.length).toBeGreaterThan(0);
    });

    expect(renders.filter((row) => row.userId === 'user-a' && row.minimumOwner === 'user-b')).toEqual([]);
    expect(requests.filter((url) => url.includes('minRevision'))).toEqual([]);
  });

  it('should never show a first owner the saved usage read while identity was unknown', async () => {
    const snapshotB = buildSnapshot({ ownerId: testUserId('user-b'), subjectId: testBillingSubjectId('account-b') }, [
      { ...receipt('op_b'), ownerId: testUserId('user-b'), subjectId: testBillingSubjectId('account-b') },
    ]);
    await writeSavedUsage(snapshotB, queryKey, 'b@example.test');
    const renders: Array<{
      readonly userId: string | undefined;
      readonly savedOwner: string | undefined;
      readonly label: string | undefined;
    }> = [];
    const Probe = (): undefined => {
      const { userId } = useBillingSession();
      const saved = useSavedUsage(usageQuery);
      renders.push({ userId, savedOwner: saved?.snapshot.ownerId, label: saved?.label });
      return undefined;
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (userId: UserId | undefined): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>
        <FinancialSessionProvider>
          <FinancialSessionScope
            identity={
              userId === undefined
                ? undefined
                : { apiBaseUrl: 'https://api', environment: 'development', ownerId: userId }
            }
          >
            <BillingSessionProvider value={{ apiBaseUrl: 'https://api', environment: 'development', userId }}>
              <Probe />
            </BillingSessionProvider>
          </FinancialSessionScope>
        </FinancialSessionProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(undefined));
    await waitFor(() => {
      expect(renders.at(-1)).toMatchObject({ savedOwner: 'user-b', label: 'b@example.test' });
    });

    rerender(tree(testUserId('user-a')));
    await waitFor(() => {
      expect(renders.at(-1)?.userId).toBe('user-a');
    });
    // The store runs every read behind one lock, so this read settles only after the probe's own read for A.
    await act(async () => {
      await readSavedUsage(queryKey, { environment: 'development', ownerId: testUserId('user-a') });
    });

    expect(
      renders.filter(
        (row) => row.userId === 'user-a' && (row.savedOwner === 'user-b' || row.label === 'b@example.test'),
      ),
    ).toEqual([]);
  });
});
