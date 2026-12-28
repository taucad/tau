import { describe, expect, it, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { exampleId } from '@taucad/ids/testing';
import type { BillingSubjectId } from '@taucad/billing/billing-ids';
import { billingSubjectIdSchema } from '@taucad/billing/billing-ids';
import { cashBlockingFinancialCaseKinds } from '#billing-cash-reconciliation.service.js';
import {
  deliverRecoveryNotices,
  recordOpenCases,
  recoveryNoticeEmailOrigin,
  runHourlyOperationsJobs,
} from '#cli/billing-command.operations.js';
import type {
  HourlyOperationsJobs,
  OperationsGaugeMetrics,
  OperationsGaugeSource,
} from '#cli/billing-command.operations.js';

const gaugeSource = (
  unpriced: Awaited<ReturnType<OperationsGaugeSource['unpricedOperations']>>,
  openCases: Awaited<ReturnType<OperationsGaugeSource['openCases']>> = [],
  attention: Awaited<ReturnType<OperationsGaugeSource['stripeSourceAttention']>> = [],
): OperationsGaugeSource => ({
  openCases: async () => openCases,
  unpricedOperations: async () => unpriced,
  stripeSourceAttention: async () => attention,
  accountSubscriptions: async () => [],
});

/** Every Stripe source type the reconciler claims, and every outcome a parked source can carry. */
const reportedSourceTypes = [
  'payment_intent',
  'checkout.session',
  'invoice',
  'subscription',
  'charge',
  'refund',
  'dispute',
];
const attentionOutcomes = ['waiting', 'attention', 'error'];

/** Every kind the hourly pass reports with a zero: the cash, purchase and journal kinds plus tax and supplier review. */
const reportedKinds = [...cashBlockingFinancialCaseKinds, 'tax_registration_review', 'supplier_invoice_total_mismatch'];

const hourlyJobs = (overrides: Partial<HourlyOperationsJobs> = {}) => {
  const events: string[] = [];
  const failures: unknown[] = [];
  const jobs: HourlyOperationsJobs = {
    async runJob(event, run) {
      events.push(event);
      await run().catch((error: unknown) => {
        failures.push(error);
      });
    },
    cashScans: {
      createScan: vi.fn(async () => 'scan-1'),
      isComplete: vi.fn(async () => true),
      runScan: vi.fn<HourlyOperationsJobs['cashScans']['runScan']>(async () => ({ status: 'complete' })),
    },
    purchaseScans: {
      runScan: vi.fn<HourlyOperationsJobs['purchaseScans']['runScan']>(async () => ({
        status: 'complete',
        obligations: 0,
        grants: 0,
        subscriptions: 0,
      })),
    },
    recordOpenCases: vi.fn(async () => undefined),
    environment: 'staging',
    now: Date.parse('2026-10-08T12:30:00Z'),
    ...overrides,
  };
  return { jobs, events, failures };
};

describe('billing operations worker', () => {
  describe('recordOpenCases', () => {
    it('should record unpriced operations per provider, SKU and reason, including absorbed ones', async () => {
      const metrics = mockDeep<OperationsGaugeMetrics>();

      await recordOpenCases({
        source: gaugeSource([
          { provider: 'anthropic', sku: 'model:sonnet', reason: 'absorbed', operations: 3 },
          { provider: 'openai', sku: 'model:luna', reason: 'dimension_mismatch', operations: 1 },
        ]),
        metrics,
        environment: 'staging',
      });

      expect(metrics.billingSupplierUnpricedOperations.record.mock.calls).toEqual([
        [
          3,
          {
            'deployment.environment': 'staging',
            'gen_ai.provider.name': 'anthropic',
            'tau.billing.sku': 'model:sonnet',
            'tau.billing.unpriced.reason': 'absorbed',
          },
        ],
        [
          1,
          {
            'deployment.environment': 'staging',
            'gen_ai.provider.name': 'openai',
            'tau.billing.sku': 'model:luna',
            'tau.billing.unpriced.reason': 'dimension_mismatch',
          },
        ],
      ]);
    });

    it('should name an operation admitted without a provider as unattributed', async () => {
      const metrics = mockDeep<OperationsGaugeMetrics>();

      await recordOpenCases({
        source: gaugeSource([{ provider: null, sku: 'model:sonnet', reason: 'missing_rate', operations: 4 }]),
        metrics,
        environment: 'prod-eu',
      });

      expect(metrics.billingSupplierUnpricedOperations.record).toHaveBeenCalledExactlyOnceWith(4, {
        'deployment.environment': 'prod-eu',
        'gen_ai.provider.name': 'unattributed',
        'tau.billing.sku': 'model:sonnet',
        'tau.billing.unpriced.reason': 'missing_rate',
      });
    });

    it('should record open cases per kind and attribution and page unattributed ones on stderr', async () => {
      const metrics = mockDeep<OperationsGaugeMetrics>();
      const alerts = vi.spyOn(console, 'error').mockImplementation(() => {
        // Test-local stderr sink.
      });

      try {
        await recordOpenCases({
          source: gaugeSource(
            [],
            [
              { kind: 'missing_local_payment', attributed: false, open: 1, oldestAgeSeconds: 90_000 },
              { kind: 'dispute_unresolved', attributed: true, open: 2, oldestAgeSeconds: 600 },
            ],
          ),
          metrics,
          environment: 'staging',
        });

        expect(metrics.billingOpenFinancialCases.record).toHaveBeenCalledWith(1, {
          kind: 'missing_local_payment',
          attributed: 'false',
        });
        expect(metrics.billingOpenFinancialCases.record).toHaveBeenCalledWith(2, {
          kind: 'dispute_unresolved',
          attributed: 'true',
        });
        expect(metrics.billingOpenFinancialCaseAge.record).toHaveBeenCalledWith(90_000, {
          kind: 'missing_local_payment',
          attributed: 'false',
        });
        expect(metrics.billingOpenFinancialCaseAge.record).toHaveBeenCalledWith(600, {
          kind: 'dispute_unresolved',
          attributed: 'true',
        });
        expect(alerts.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown)).toStrictEqual([
          { event: 'billing.alert', environment: 'staging', kind: 'unattributed_financial_case', open: 1 },
        ]);
      } finally {
        alerts.mockRestore();
      }
    });

    it('should record zero for every known kind and both attribution values when nothing is open', async () => {
      const metrics = mockDeep<OperationsGaugeMetrics>();
      const zeroes = reportedKinds.flatMap((kind) => [
        [0, { kind, attributed: 'true' }],
        [0, { kind, attributed: 'false' }],
      ]);

      await recordOpenCases({ source: gaugeSource([]), metrics, environment: 'staging' });

      for (const gauge of [metrics.billingOpenFinancialCases, metrics.billingOpenFinancialCaseAge]) {
        expect(gauge.record.mock.calls).toHaveLength(zeroes.length);
        expect(gauge.record.mock.calls).toEqual(expect.arrayContaining(zeroes));
      }
      expect(metrics.billingSupplierUnpricedOperations.record).not.toHaveBeenCalled();
    });
  });

  /* eslint-disable @typescript-eslint/naming-convention -- `source_type` is the gauge's Prometheus label name */
  describe('recordOpenCases Stripe source attention', () => {
    it('should record parked sources per source type and outcome with the oldest age, and alert on stderr', async () => {
      const metrics = mockDeep<OperationsGaugeMetrics>();
      const alerts = vi.spyOn(console, 'error').mockImplementation(() => {
        // Test-local stderr sink.
      });

      try {
        await recordOpenCases({
          source: gaugeSource(
            [],
            [],
            [
              { sourceType: 'subscription', outcome: 'waiting', sources: 2, oldestAgeSeconds: 270_000 },
              { sourceType: 'invoice', outcome: 'attention', sources: 1, oldestAgeSeconds: 60 },
            ],
          ),
          metrics,
          environment: 'staging',
        });

        expect(metrics.billingStripeSourceAttention.record).toHaveBeenCalledWith(2, {
          source_type: 'subscription',
          outcome: 'waiting',
        });
        expect(metrics.billingStripeSourceAttention.record).toHaveBeenCalledWith(1, {
          source_type: 'invoice',
          outcome: 'attention',
        });
        expect(metrics.billingStripeSourceAttentionAge.record).toHaveBeenCalledWith(270_000, {
          source_type: 'subscription',
          outcome: 'waiting',
        });
        expect(metrics.billingStripeSourceAttention.record).toHaveBeenCalledWith(0, {
          source_type: 'payment_intent',
          outcome: 'error',
        });
        expect(alerts.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown)).toStrictEqual([
          { event: 'billing.alert', environment: 'staging', kind: 'stripe_source_attention', sources: 3 },
        ]);
      } finally {
        alerts.mockRestore();
      }
    });

    it('should record zero for every claimed source type and parked outcome when nothing is parked', async () => {
      const metrics = mockDeep<OperationsGaugeMetrics>();
      const zeroes = reportedSourceTypes.flatMap((sourceType) =>
        attentionOutcomes.map((outcome) => [0, { source_type: sourceType, outcome }]),
      );

      await recordOpenCases({ source: gaugeSource([]), metrics, environment: 'staging' });

      for (const gauge of [metrics.billingStripeSourceAttention, metrics.billingStripeSourceAttentionAge]) {
        expect(gauge.record.mock.calls).toHaveLength(zeroes.length);
        expect(gauge.record.mock.calls).toEqual(expect.arrayContaining(zeroes));
      }
    });
  });
  /* eslint-enable @typescript-eslint/naming-convention -- End of the Prometheus label assertions */

  describe('entitlement lifecycle gauges', () => {
    const now = Date.parse('2026-12-16T12:00:00Z');
    const hour = 60 * 60 * 1000;
    const day = 24 * hour;
    const row = (account: number, overrides: Record<string, unknown>) => ({
      id: `sub-${account}`,
      account,
      plan: 'pro',
      slotState: 'current',
      paidThrough: new Date(now + day),
      cancelAtPeriodEnd: false,
      failedRenewalInvoiceId: null,
      graceEndsAt: null,
      ...overrides,
    });
    const kinds = ['none', 'active', 'ending', 'rollover', 'grace', 'unsettled', 'lapsed'];

    it('should count accounts by kind and age the oldest renewal in collection and unsettled account', async () => {
      const metrics = mockDeep<OperationsGaugeMetrics>();
      await recordOpenCases({
        source: {
          ...gaugeSource([]),
          accountSubscriptions: async () => [
            row(1, {}),
            row(2, { paidThrough: new Date(now - 5 * hour) }),
            row(3, { paidThrough: new Date(now - hour) }),
            row(4, { paidThrough: new Date(now - 8 * day) }),
            row(5, {
              slotState: 'ended',
              paidThrough: new Date(now - 2 * day),
            }),
          ],
        },
        metrics,
        environment: 'staging',
        now,
      });

      const counts = new Map(
        metrics.billingEntitlementLifecycle.record.mock.calls.map(([value, attributes]) => [
          String(attributes?.['kind']),
          value,
        ]),
      );
      expect(Object.fromEntries(counts)).toEqual({
        none: 0,
        active: 1,
        ending: 0,
        rollover: 2,
        grace: 0,
        unsettled: 1,
        lapsed: 1,
      });
      expect(metrics.billingEntitlementLifecycleAge.record).toHaveBeenCalledWith(5 * 60 * 60, { kind: 'rollover' });
      expect(metrics.billingEntitlementLifecycleAge.record).toHaveBeenCalledWith(day / 1000, { kind: 'unsettled' });
    });

    it('should report every kind and both ages as zero with no subscriptions', async () => {
      const metrics = mockDeep<OperationsGaugeMetrics>();
      await recordOpenCases({
        source: gaugeSource([]),
        metrics,
        environment: 'staging',
        now,
      });

      expect(metrics.billingEntitlementLifecycle.record.mock.calls).toEqual(kinds.map((kind) => [0, { kind }]));
      expect(metrics.billingEntitlementLifecycleAge.record.mock.calls).toEqual([
        [0, { kind: 'rollover' }],
        [0, { kind: 'unsettled' }],
      ]);
    });
  });

  describe('runHourlyOperationsJobs', () => {
    it('should run source reconciliation as the only hourly job, with no supplier sweep or repair', async () => {
      const { jobs, events, failures } = hourlyJobs();

      await runHourlyOperationsJobs(jobs);

      expect(events).toEqual(['billing.source_reconciliation']);
      expect(events).not.toContain('billing.supplier_sweep');
      expect(events).not.toContain('billing.rejected_supplier_repair');
      expect(failures).toEqual([]);
      expect(jobs.cashScans.createScan).toHaveBeenCalledExactlyOnceWith({
        environment: 'staging',
        currency: 'usd',
        windowStart: new Date('2026-10-07T00:00:00Z'),
        windowEnd: new Date('2026-10-08T00:00:00Z'),
        lookbackStart: new Date('2026-10-06T00:00:00Z'),
      });
      expect(jobs.recordOpenCases).toHaveBeenCalledOnce();
    });

    it('should still record the gauges and report the scan error when the purchase scan fails', async () => {
      const recordGauges = vi.fn(async () => undefined);
      const { jobs, failures } = hourlyJobs({
        purchaseScans: { runScan: vi.fn().mockRejectedValue(new Error('Controlled Stripe outage')) },
        recordOpenCases: recordGauges,
      });

      await runHourlyOperationsJobs(jobs);

      expect(recordGauges).toHaveBeenCalledOnce();
      expect(failures).toEqual([new Error('Controlled Stripe outage')]);
    });
  });

  describe('deliverRecoveryNotices', () => {
    const report = (
      abandoned: string[],
      undeliverable: Array<{
        readonly notice: string;
        readonly accountId: BillingSubjectId;
      }> = [],
    ) => ({
      processed: ['n-1'],
      pending: [],
      failed: ['n-2'],
      abandoned,
      undeliverable,
    });

    it('should raise a billing.alert naming each notice that used its last attempt', async () => {
      const alerts = vi.spyOn(console, 'error').mockImplementation(() => {
        // Test-local stderr sink.
      });
      const payments = { deliverRecoveryNotices: vi.fn(async () => report(['n-3'])) };

      try {
        await expect(deliverRecoveryNotices({ payments, environment: 'staging', limit: 100 })).resolves.toStrictEqual(
          report(['n-3']),
        );

        expect(payments.deliverRecoveryNotices).toHaveBeenCalledExactlyOnceWith({ environment: 'staging', limit: 100 });
        expect(alerts.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown)).toStrictEqual([
          {
            event: 'billing.alert',
            environment: 'staging',
            kind: 'recovery_notice_abandoned',
            notices: ['n-3'],
          },
        ]);
      } finally {
        alerts.mockRestore();
      }
    });

    // T9 (email bounce blueprint R10): a notice parked for an undeliverable owner names its account.
    it('should raise a billing.alert naming each account whose notice could not be delivered', async () => {
      const alerts = vi.spyOn(console, 'error').mockImplementation(() => {
        // Test-local stderr sink.
      });
      const parked = [
        { notice: 'n-4', accountId: exampleId(billingSubjectIdSchema, 'acct_a') },
        { notice: 'n-5', accountId: exampleId(billingSubjectIdSchema, 'acct_a') },
        { notice: 'n-6', accountId: exampleId(billingSubjectIdSchema, 'acct_b') },
      ];

      try {
        await deliverRecoveryNotices({
          payments: {
            deliverRecoveryNotices: vi.fn(async () => report([], parked)),
          },
          environment: 'staging',
          limit: 100,
        });

        expect(alerts.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown)).toStrictEqual([
          {
            event: 'billing.alert',
            environment: 'staging',
            kind: 'recovery_notice_undeliverable',
            notices: ['n-4', 'n-5', 'n-6'],
            accounts: ['acct_a', 'acct_b'],
          },
        ]);
      } finally {
        alerts.mockRestore();
      }
    });

    it('should stay quiet while every notice still has attempts left', async () => {
      const alerts = vi.spyOn(console, 'error').mockImplementation(() => {
        // Test-local stderr sink.
      });

      try {
        await deliverRecoveryNotices({
          payments: { deliverRecoveryNotices: vi.fn(async () => report([])) },
          environment: 'staging',
          limit: 100,
        });

        expect(alerts).not.toHaveBeenCalled();
      } finally {
        alerts.mockRestore();
      }
    });
  });
});

/* eslint-disable @typescript-eslint/naming-convention -- fixtures mirror process.env UPPER_SNAKE keys */
describe('recovery notice email origin', () => {
  it('should hand the worker the frontend origin only with both the origin and a Resend key', () => {
    expect(recoveryNoticeEmailOrigin({ TAU_FRONTEND_URL: 'https://tau.new', RESEND_API_KEY: 're_live_1' })).toBe(
      'https://tau.new',
    );
  });

  it('should build no transport without a Resend key, so pending notices are never marked delivered', () => {
    expect(recoveryNoticeEmailOrigin({ TAU_FRONTEND_URL: 'https://tau.new' })).toBeUndefined();
    expect(recoveryNoticeEmailOrigin({ TAU_FRONTEND_URL: 'https://tau.new', RESEND_API_KEY: '   ' })).toBeUndefined();
  });

  it('should build no transport without the frontend origin the notices link to', () => {
    expect(recoveryNoticeEmailOrigin({ RESEND_API_KEY: 're_live_1' })).toBeUndefined();
    expect(recoveryNoticeEmailOrigin({ TAU_FRONTEND_URL: '', RESEND_API_KEY: 're_live_1' })).toBeUndefined();
  });
});
/* eslint-enable @typescript-eslint/naming-convention -- end process.env fixture scope */
