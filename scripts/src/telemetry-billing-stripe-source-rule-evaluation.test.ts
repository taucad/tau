/* eslint-disable @typescript-eslint/naming-convention -- keys are Prometheus label names */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/* The same offline oracle as `telemetry-runtime-rule-evaluation.test.ts`; it documents the PromQL subset it implements. */
const oracle = await import('./telemetry-promql-oracle.mts');
type Oracle = typeof oracle;
const { assertSupported, parseDuration, SeriesStore, simulateAlert } = oracle;
type AlertRule = Parameters<Oracle['simulateAlert']>[1];
type Transition = ReturnType<Oracle['simulateAlert']>[number];
type Series = ConstructorParameters<Oracle['SeriesStore']>[0][number];
type Sample = Series['samples'][number];

/**
 * `billing-stripe-source-attention`: a Stripe webhook source that stopped without settling (its 72 h retry bound ran
 * out, or its reconciliation needs a person) raises a warning, never a page, because no customer is refused anything.
 * The rule reads the hourly `tau.billing.stripe_source_attention` gauge, labelled `source_type` and `outcome`, and is
 * evaluated here against synthetic series, offline, as Tau Cloud renders it for one app.
 */
const grafanaRoot = path.resolve(import.meta.dirname, '../../infra/grafana');

type RuleJson = Readonly<{
  uid: string;
  title: string;
  condition: string;
  for: string;
  noDataState: AlertRule['noDataState'];
  execErrState: string;
  labels: Readonly<Record<string, string>>;
  annotations: Readonly<Record<string, string>>;
  data: ReadonlyArray<Readonly<{ refId: string; datasourceUid: string; model: Readonly<{ expr?: string }> }>>;
}>;

type GroupJson = Readonly<{
  title: string;
  // oxlint-disable-next-line tau-lint/no-bare-time-identifier -- Grafana's rule-group key, in seconds
  interval: number;
  rules: readonly RuleJson[];
}>;

const groups: readonly GroupJson[] = ['tau-critical.json', 'tau-warning.json'].map(
  (file) => JSON.parse(readFileSync(path.join(grafanaRoot, 'alerts', file), 'utf8')) as GroupJson,
);

const uid = 'billing-stripe-source-attention';
const gaugeName = 'tau_billing_stripe_source_attention';
const boundApp = 'tau-api';
const otherApp = 'tau-api-staging';

const located = (() => {
  for (const group of groups) {
    const rule = group.rules.find((candidate) => candidate.uid === uid);
    if (rule) {
      return { group, rule };
    }
  }
  throw new Error(`no alert rule ${uid}`);
})();

const condition = located.rule.data.find(({ refId }) => refId === located.rule.condition)!.model.expr!;

/** The rule as Tau Cloud renders it: one app in place of `app=~".*"`, evaluated as an instant query. */
const rule: AlertRule = {
  expr: condition.replaceAll('app=~".*"', `app="${boundApp}"`),
  forSeconds: parseDuration(located.rule.for),
  noDataState: located.rule.noDataState,
};

const minute = 60;
const hour = 3600;
const start = hour;
const end = start + 2 * hour;
const parked = start + 10 * minute;

/**
 * One `(source_type, outcome)` series of the gauge, exported every minute as the OTLP exporter sends the hourly
 * recorded value. The worker writes 0 for every claimed source type and parked outcome, so the series reads `value`
 * in `[from, to)` and 0 elsewhere.
 */
const gauge = (
  labels: Readonly<{ source_type: string; outcome: string; app?: string }>,
  { value, from = parked, to = Number.POSITIVE_INFINITY }: Readonly<{ value: number; from?: number; to?: number }>,
): Series => {
  const samples: Sample[] = [];
  for (let t = 0; t <= end; t += minute) {
    samples.push([t, t >= from && t < to ? value : 0]);
  }
  const { app = boundApp, ...attributes } = labels;
  return {
    labels: { __name__: gaugeName, app, instance: 'machine-1', service_name: 'tau-api', ...attributes },
    samples,
  };
};

const simulate = (series: readonly Series[]): Transition[] =>
  simulateAlert(new SeriesStore(series), rule, {
    from: start,
    to: end,
    evaluationInterval: located.group.interval,
  });

const instanceOf = (sourceType: string, outcome: string): string =>
  JSON.stringify([
    ['app', boundApp],
    ['outcome', outcome],
    ['source_type', sourceType],
  ]);

const changes = (transitions: readonly Transition[]): string[] =>
  transitions.map(({ at, instance, from, to }) => `${at - parked}s ${instance} ${from}→${to}`);

describe('billing-stripe-source-attention rule definition', () => {
  it('should warn at once on any parked source, grouped by app, source type and outcome', () => {
    expect({
      group: located.group.title,
      severity: located.rule.labels['severity'],
      for: located.rule.for,
      runbook: located.rule.annotations['runbook_url'],
      expr: condition,
    }).toEqual({
      group: 'tau-warning',
      severity: 'warning',
      for: '0s',
      runbook: 'docs/handbooks/cloud/operate/stripe-catalog-and-webhooks.md',
      expr: `max by (app, source_type, outcome) (${gaugeName}{app=~".*",service_name="tau-api"}) > 0`,
    });
  });

  it('should route like the other billing rules, stay OK on missing or failing data and name the first command', () => {
    expect(located.rule.labels).toEqual(
      expect.objectContaining({ severity: 'warning', service: 'tau-api', component: 'billing' }),
    );
    expect({ noDataState: located.rule.noDataState, execErrState: located.rule.execErrState }).toEqual({
      noDataState: 'OK',
      execErrState: 'OK',
    });
    expect(located.rule.data.map(({ datasourceUid }) => datasourceUid)).toEqual(['prometheus']);
    expect(located.rule.annotations['summary']).toContain('list-stripe-sources');
    expect(() => {
      assertSupported(condition);
    }).not.toThrow();
  });

  it('should keep its UID distinct from every other rule within the 20 characters hosted provisioning keeps', () => {
    const prefixes = groups.flatMap(({ rules }) => rules).map((candidate) => candidate.uid.slice(0, 20));

    expect(prefixes.filter((prefix) => prefix === uid.slice(0, 20))).toHaveLength(1);
  });
});

describe('billing-stripe-source-attention evaluated on synthetic series', () => {
  it('should alert with a warning at the first evaluation that sees a parked source, without Pending', () => {
    const transitions = simulate([gauge({ source_type: 'subscription', outcome: 'waiting' }, { value: 2 })]);

    expect(changes(transitions)).toEqual([`0s ${instanceOf('subscription', 'waiting')} Normal→Alerting`]);
  });

  it('should raise one instance per source type and outcome', () => {
    const transitions = simulate([
      gauge({ source_type: 'invoice', outcome: 'attention' }, { value: 1 }),
      gauge({ source_type: 'payment_intent', outcome: 'error' }, { value: 1 }),
    ]);

    expect(changes(transitions).toSorted()).toEqual(
      [
        `0s ${instanceOf('invoice', 'attention')} Normal→Alerting`,
        `0s ${instanceOf('payment_intent', 'error')} Normal→Alerting`,
      ].toSorted(),
    );
  });

  it('should stay Normal while every gauge reads zero', () => {
    const transitions = simulate([
      gauge({ source_type: 'subscription', outcome: 'waiting' }, { value: 0 }),
      gauge({ source_type: 'invoice', outcome: 'error' }, { value: 0 }),
    ]);

    expect(transitions).toEqual([]);
  });

  it("should ignore another environment's parked source", () => {
    expect(simulate([gauge({ source_type: 'invoice', outcome: 'waiting', app: otherApp }, { value: 3 })])).toEqual([]);
  });

  it('should resolve once the source is requeued or disposed of and the gauge reads zero again', () => {
    const transitions = simulate([
      gauge({ source_type: 'subscription', outcome: 'waiting' }, { value: 1, to: parked + hour }),
    ]);

    expect(changes(transitions)).toEqual([
      `0s ${instanceOf('subscription', 'waiting')} Normal→Alerting`,
      `3600s ${instanceOf('subscription', 'waiting')} Alerting→Normal`,
    ]);
  });
});
