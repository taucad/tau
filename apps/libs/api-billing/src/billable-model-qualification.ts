import type { InputCountCapability } from '#billable-model-input-count.js';
import { HttpStatus } from '@nestjs/common';
import {
  billableModelInputBound,
  billableModelInputPrefix,
  billableModelOutputMaximum,
  billableModelRequestContainsImage,
  LlmGatewayError,
  modelList,
  safeParseBillableModelRequest,
  validateAnthropicHeaders,
} from '@taucad/api-llm-gateway';
import { qualifiedMeterContracts } from '#billing-policy.js';
import { createBillableModelEvidenceCollector } from '#billable-model-evidence.js';
import type {
  BillableInvocationIntent,
  BillableModelProviderAdapter,
  BillableModelQualificationResolver,
  BillableProviderWire,
  InputHoldBasis,
  PreviousSettledInput,
  QualifiedBillableInvocation,
} from '#billable-model-invocation.types.js';
import type { MeterQuantity, QualifiedAdmissionInput } from '#credit-ledger.types.js';
import { voiceSecondTier } from '#voice-meter.js';
import type { JointInputMaximum, SupplierValuation } from '@taucad/api-database/schema/billing.types';
import type { ModelRouteId } from '@taucad/project-core/model-route-id';
import type { Recorded } from '@taucad/billing/recorded-billing-id';
import type { MeterContractId, SupplierModelId } from '@taucad/billing/billing-ids';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';
import { recordedBillingId } from '@taucad/billing/recorded-billing-id';
import { meterContractIdSchema, supplierModelIdSchema } from '@taucad/billing/billing-ids';

type Rate = {
  dimension: MeterQuantity['dimension'];
  tier: MeterQuantity['tier'];
  numeratorPicoUsd: bigint;
};
type Route = {
  routeId: ModelRouteId;
  providerId: string;
  modelId: string;
  modelDisplayName: string;
  wire: BillableProviderWire;
  contextMaximum: bigint;
  outputMaximum: bigint;
  combinedMaximum?: bigint;
  allowsImage?: boolean;
  outputParameter: 'max_output_tokens' | 'max_completion_tokens' | 'max_tokens';
  /** The date this route's tariff was read off the supplier's published pricing, when later than the table's sweep. */
  pricingRevision?: string;
  validThrough?: string;
  rates?: readonly Rate[];
  temporaryUnavailableReason?: string;
};

const million = 1_000_000n;
const picoUsd = (usd: string): bigint => {
  const [whole = '0', fraction = ''] = usd.split('.');
  return BigInt(whole) * 1_000_000_000_000n + BigInt(`${fraction.padEnd(12, '0') || '0'}`);
};
// oxlint-disable-next-line max-params -- mirrors the supplier tariff dimensions in the static table.
const rates = (
  input: string,
  read: string,
  write: string | undefined,
  output: string,
  writeTier = 'default',
): readonly Rate[] => [
  { dimension: 'uncached_input', tier: null, numeratorPicoUsd: picoUsd(input) },
  { dimension: 'cache_read', tier: null, numeratorPicoUsd: picoUsd(read) },
  ...(write === undefined
    ? []
    : [
        {
          dimension: 'cache_write',
          tier: writeTier,
          numeratorPicoUsd: picoUsd(write),
        } as const,
      ]),
  { dimension: 'output', tier: null, numeratorPicoUsd: picoUsd(output) },
];
/* Anthropic bills a one-hour cache write at 2× base input and a five-minute write at 1.25×
 * (published pricing, read 2026-11-08). The transport marks a breakpoint with either lifetime,
 * so every Anthropic route prices both tiers and settles the split the supplier reports. */
const anthropicOneHourRevision = '2026-11-08';
// oxlint-disable-next-line max-params -- mirrors the supplier tariff dimensions in the static table.
const anthropicRates = (input: string, read: string, write: string, output: string): readonly Rate[] => [
  ...rates(input, read, write, output, '5m'),
  { dimension: 'cache_write', tier: '1h', numeratorPicoUsd: picoUsd(input) * 2n },
];
const catalogRowsById = new Map(
  Object.values(modelList)
    .flatMap((provider) => Object.values(provider))
    .map((row) => [row.id, row] as const),
);

/**
 * The upstream model one funded route bills against.
 *
 * Funding a route and pricing it are decisions this file owns and a reviewer
 * reads here; *which* upstream model a catalog row names is the catalog's own
 * fact, and repeating it here is how qualification silently drifted from the
 * catalog once already. A funded route with no catalog row is a fault at import,
 * not a route that quietly bills an invented model id.
 *
 * @param routeId - The catalog `/v1/models` row id the funded route serves.
 * @returns The route's provider id and the supplier's own model id.
 */
export const supplierIdentityForRoute = (
  routeId: ModelRouteId,
): { modelId: Recorded<SupplierModelId>; providerId: string } => {
  const row = catalogRowsById.get(routeId);
  if (!row) {
    throw new Error(`Funded route ${routeId} has no catalog row`);
  }
  return { modelId: recordedBillingId(supplierModelIdSchema, row.model), providerId: row.provider.id };
};

// oxlint-disable-next-line max-params -- keeps the audited static route table compact.
const route = (
  catalogRouteId: string,
  modelDisplayName: string,
  wire: BillableProviderWire,
  contextMaximum: number,
  outputMaximum: number,
  supplierRates?: readonly Rate[],
  extra?: Partial<
    Pick<
      Route,
      | 'allowsImage'
      | 'combinedMaximum'
      | 'outputParameter'
      | 'pricingRevision'
      | 'temporaryUnavailableReason'
      | 'validThrough'
    >
  >,
): Route => ({
  routeId: modelRouteIdSchema.parse(catalogRouteId),
  ...supplierIdentityForRoute(modelRouteIdSchema.parse(catalogRouteId)),
  modelDisplayName,
  wire,
  contextMaximum: BigInt(contextMaximum),
  outputMaximum: BigInt(outputMaximum),
  outputParameter:
    extra?.outputParameter ??
    (wire === 'anthropic' ? 'max_tokens' : wire === 'openai-responses' ? 'max_output_tokens' : 'max_completion_tokens'),
  ...(supplierRates === undefined ? {} : { rates: supplierRates }),
  ...extra,
});

/* Together's chat route is driven through pi-ai's `max_tokens` codec, the field every Together model has passed live on. */
const togetherOutputParameter = 'max_tokens';

const routes = [
  route(
    'anthropic-claude-fable-5.2',
    'Fable 5.2',
    'anthropic',
    1_000_000,
    128_000,
    anthropicRates('8', '.2', '10', '40'),
    { pricingRevision: '2026-11-10' },
  ),
  route(
    'anthropic-claude-fable-5.1',
    'Fable 5.1',
    'anthropic',
    1_000_000,
    128_000,
    anthropicRates('10', '.25', '12.5', '50'),
    { pricingRevision: anthropicOneHourRevision },
  ),
  route(
    'anthropic-claude-fable-5',
    'Fable 5',
    'anthropic',
    1_000_000,
    128_000,
    anthropicRates('10', '1', '12.5', '50'),
    { pricingRevision: anthropicOneHourRevision },
  ),
  route(
    'anthropic-claude-opus-5.6',
    'Opus 5.6',
    'anthropic',
    1_000_000,
    128_000,
    anthropicRates('4', '.2', '5', '20'),
    { pricingRevision: '2026-12-22' },
  ),
  route(
    'anthropic-claude-opus-5.5',
    'Opus 5.5',
    'anthropic',
    1_000_000,
    128_000,
    anthropicRates('4', '.2', '5', '20'),
    { pricingRevision: anthropicOneHourRevision },
  ),
  route('anthropic-claude-opus-5', 'Opus 5', 'anthropic', 1_000_000, 128_000, anthropicRates('5', '.5', '6.25', '25'), {
    pricingRevision: anthropicOneHourRevision,
  }),
  route(
    'anthropic-claude-opus-4.8',
    'Opus 4.8',
    'anthropic',
    1_000_000,
    128_000,
    anthropicRates('5', '.5', '6.25', '25'),
    { pricingRevision: anthropicOneHourRevision },
  ),
  route(
    'anthropic-claude-sonnet-5.6',
    'Sonnet 5.6',
    'anthropic',
    1_000_000,
    128_000,
    anthropicRates('2', '.1', '2.5', '10'),
    { pricingRevision: '2026-12-22' },
  ),
  route(
    'anthropic-claude-sonnet-5.5',
    'Sonnet 5.5',
    'anthropic',
    1_000_000,
    128_000,
    anthropicRates('2', '.1', '2.5', '10'),
    { pricingRevision: '2026-12-25' },
  ),
  route(
    'anthropic-claude-sonnet-5',
    'Sonnet 5',
    'anthropic',
    1_000_000,
    128_000,
    anthropicRates('2', '.2', '2.5', '10'),
    { pricingRevision: anthropicOneHourRevision },
  ),
  route(
    'anthropic-claude-sonnet-4.6',
    'Sonnet 4.6',
    'anthropic',
    1_000_000,
    64_000,
    anthropicRates('3', '.3', '3.75', '15'),
    { pricingRevision: anthropicOneHourRevision },
  ),
  route(
    'anthropic-claude-haiku-5.5',
    'Haiku 5.5',
    'anthropic',
    1_000_000,
    128_000,
    anthropicRates('.5', '.05', '.625', '2.5'),
    { pricingRevision: anthropicOneHourRevision },
  ),
  route(
    'openai-gpt-6.1-terra',
    'GPT-6.1 Terra',
    'openai-responses',
    1_050_000,
    128_000,
    rates('2', '.1', '2.5', '7.5', '30m'),
    { pricingRevision: '2026-10-29' },
  ),
  // https://developers.openai.com/api/docs/pricing (long-context tier; base tier in tieredValuations)
  route(
    'openai-gpt-6.3-astra',
    'GPT-6.3 Astra',
    'openai-responses',
    1_050_000,
    128_000,
    rates('16', '.8', '20', '60', '30m'),
    { pricingRevision: '2026-12-14' },
  ),
  route(
    'openai-gpt-6.2-astra',
    'GPT-6.2 Astra',
    'openai-responses',
    1_050_000,
    128_000,
    rates('16', '.8', '20', '60', '30m'),
    { pricingRevision: '2026-12-04' },
  ),
  route(
    'openai-gpt-6.2-sol',
    'GPT-6.2 Sol',
    'openai-responses',
    1_050_000,
    128_000,
    rates('4', '.2', '5', '15', '30m'),
    { pricingRevision: '2026-12-04' },
  ),
  route(
    'openai-gpt-6-luna',
    'GPT-6 Luna',
    'openai-responses',
    1_050_000,
    128_000,
    rates('.2', '.02', '.25', '.75', '30m'),
  ),
  // https://cloud.google.com/blog/products/ai-machine-learning/gemini-4-argon-available-on-google-cloud
  route(
    'google-gemini-4-argon',
    'Gemini 4 Argon',
    'openai-completions',
    1_048_576,
    65_536,
    // Google's standard price, as the catalog row shows, not the introductory rate that ran
    // through 2026-11-30 (operator decision 2026-11-26).
    rates('4', '.2', undefined, '20'),
    { pricingRevision: '2026-10-14' },
  ),
  // https://cloud.google.com/vertex-ai/generative-ai/pricing
  route(
    'google-gemini-4-carbon',
    'Gemini 4 Carbon',
    'openai-completions',
    1_048_576,
    65_536,
    // Google's standard price, as the catalog row shows, not the introductory rate that ran
    // through 2026-11-30 (operator decision 2026-11-26).
    rates('4', '.2', undefined, '20'),
    { pricingRevision: '2026-11-13' },
  ),
  // https://cloud.google.com/vertex-ai/generative-ai/pricing (cache writes billed from 2027-01-12; not metered yet)
  // https://aistudio.google.com/docs/pricing (Vertex global matches; implicit caching only)
  route(
    'google-gemini-4-neon',
    'Gemini 4 Neon',
    'openai-completions',
    1_048_576,
    65_536,
    rates('3', '.15', undefined, '15'),
    { pricingRevision: '2026-11-19' },
  ),
  route(
    'google-gemini-helium',
    'Gemini 4 Helium',
    'openai-completions',
    1_048_576,
    65_536,
    rates('1.5', '.075', undefined, '7.5'),
    { pricingRevision: '2026-12-27' },
  ),
  route(
    'google-gemini-4-hydrogen',
    'Gemini 4 Hydrogen',
    'openai-completions',
    1_048_576,
    65_536,
    rates('1.5', '.075', undefined, '7.5'),
    { pricingRevision: '2026-11-16' },
  ),
  route(
    'together-kimi-k3.1-pro',
    'Kimi K3.1 Pro',
    'openai-completions',
    1_048_576,
    200_000,
    rates('2', '.2', undefined, '10'),
    {
      outputParameter: togetherOutputParameter,
      pricingRevision: '2026-11-09',
    },
  ),
  route(
    'together-glm-5.3',
    'GLM 5.3',
    'openai-completions',
    1_048_575,
    131_072,
    rates('1.4', '.26', undefined, '4.4'),
    {
      outputParameter: togetherOutputParameter,
      pricingRevision: '2026-11-09',
      allowsImage: false,
    },
  ),
  route(
    'together-glm-5.3-flash',
    'GLM 5.3 Flash',
    'openai-completions',
    1_048_575,
    131_072,
    rates('.15', '.03', undefined, '.5'),
    {
      outputParameter: togetherOutputParameter,
      pricingRevision: '2026-11-09',
    },
  ),
  route(
    'together-minimax-m3.1-flash',
    'MiniMax M3.1 Flash',
    'openai-completions',
    1_048_576,
    131_072,
    rates('.15', '.015', undefined, '.6'),
    {
      outputParameter: togetherOutputParameter,
      pricingRevision: '2026-11-09',
    },
  ),
  route(
    'together-deepseek-v4-pro',
    'DeepSeek V4 Pro',
    'openai-completions',
    1_048_576,
    131_072,
    rates('1.32', '.13', undefined, '3.96'),
    {
      outputParameter: togetherOutputParameter,
      pricingRevision: '2026-11-09',
      allowsImage: false,
    },
  ),
  route(
    'morph-deepseek-v4.1-flash',
    'DeepSeek V4.1 Flash',
    'openai-completions',
    1_048_576,
    1_048_576,
    rates('.12', '.008', undefined, '.8'),
    {
      combinedMaximum: 1_048_576n,
      pricingRevision: '2026-11-09',
    },
  ),
  route('xai-grok-4.7', 'Grok 4.7', 'openai-responses', 500_000, 64_000, rates('4', '1', undefined, '12')),
  route('xai-grok-4.6', 'Grok 4.6', 'openai-responses', 500_000, 64_000, rates('4', '1', undefined, '12')),
] as const;

const tieredValuations = new Map<string, { minimum: bigint; baseRates: readonly Rate[] }>([
  ['openai-gpt-6.1-terra', { minimum: 272_001n, baseRates: rates('1', '.05', '1.25', '5', '30m') }],
  ['openai-gpt-6.3-astra', { minimum: 272_001n, baseRates: rates('8', '.4', '10', '40', '30m') }],
  ['openai-gpt-6.2-astra', { minimum: 272_001n, baseRates: rates('8', '.4', '10', '40', '30m') }],
  ['openai-gpt-6.2-sol', { minimum: 272_001n, baseRates: rates('2', '.1', '2.5', '10', '30m') }],
  ['openai-gpt-6-luna', { minimum: 272_001n, baseRates: rates('.1', '.01', '.125', '.5', '30m') }],
  ['anthropic-claude-haiku-5.5', { minimum: 100_001n, baseRates: anthropicRates('.1', '.01', '.125', '.5') }],
  ['xai-grok-4.7', { minimum: 200_000n, baseRates: rates('2', '.5', undefined, '6') }],
  ['xai-grok-4.6', { minimum: 200_000n, baseRates: rates('2', '.5', undefined, '6') }],
]);
const jointInputProviders = new Set(['anthropic', 'openai', 'morph', 'xai']);

/* A tiered route funds two meter contracts: its own id carries the base tariff every
 * request that provably cannot reach the threshold is held and charged at, and the
 * `:long-context` sibling carries the premium tariff. One contract per pinned tariff
 * keeps the pinned retail rate, the supplier pin and the terminal meter items in the
 * single-tariff shape the ledger settles. */
const longContextSuffix = ':long-context';
const contractRouteId = (routeId: string, longContext: boolean): string =>
  longContext ? `${routeId}${longContextSuffix}` : routeId;

/**
 * Every sku one route serves, base tier first.
 *
 * A route-level control — an operator pause, a settlement tier — covers the
 * whole route. Keying one on a single sku would leave the route's
 * other tier serving traffic, which is half a safety control.
 *
 * @param sku - Any sku the route publishes.
 * @returns The route's base sku and its long-context sibling.
 */
export const routeSkuFamily = (sku: string): readonly [string, string] => {
  const base = sku.endsWith(longContextSuffix) ? sku.slice(0, -longContextSuffix.length) : sku;
  return [base, `${base}${longContextSuffix}`];
};

/* When Tau last swept every route's tariff off the suppliers' published pricing.
 * A route added since pins its own reading date rather than claiming the sweep's. */
const pricingSweep = '2026-09-06';
const sourceRevision = (selected: Pick<Route, 'pricingRevision' | 'routeId'>): string =>
  `official-pricing:${selected.pricingRevision ?? pricingSweep}:${selected.routeId}`;
const valuationRates = (entries: readonly Rate[]) =>
  entries.map((entry) => ({
    dimension: entry.dimension,
    tier: entry.tier,
    numeratorPicoUsd: entry.numeratorPicoUsd.toString(),
    denominatorUnits: million.toString(),
  }));

/**
 * Pins the tariff a request's own input bound can reach.
 *
 * A base pin is a proof, not a preference: the bound has ruled the threshold out,
 * so the base schedule is the maximum tariff and the valuation may carry no
 * schedule above it, which is what the ledger's pinned-tariff check requires.
 *
 * @param selected - The qualified route.
 * @param routeRates - The route's premium tariff, which is also its only tariff when untiered.
 * @param maximumInput - The pinned input bound in tokens.
 * @returns The pinned tariff, whether it is the premium tier, and the supplier valuation settlement
 *   prices the reported usage at, which every route with rates carries.
 */
const pinTariff = (
  selected: Pick<Route, 'pricingRevision' | 'routeId'>,
  routeRates: readonly Rate[],
  maximumInput: bigint,
): { longContext: boolean; rates: readonly Rate[]; valuation: SupplierValuation } => {
  const tiered = tieredValuations.get(selected.routeId);
  const longContext = tiered !== undefined && maximumInput >= tiered.minimum;
  const rates = longContext ? routeRates : (tiered?.baseRates ?? routeRates);
  return {
    longContext,
    rates,
    valuation: {
      version: 'supplier-valuation-v1',
      sourceRevision: sourceRevision(selected),
      longContextMinimumInputTokens: longContext ? tiered.minimum.toString() : null,
      baseRates: valuationRates(longContext ? tiered.baseRates : rates),
      longContextRates: longContext ? valuationRates(routeRates) : null,
    },
  };
};

/** Every static cloud catalog route retained by the funded qualification boundary. */
export const billableModelRouteIds = routes.map((entry) => entry.routeId);

/* Clients speak the catalog `/v1/models` row id; provider model ids are never
 * accepted on the wire, so this table is keyed by route id alone. */
const routeById = new Map<string, Route>(routes.map((entry) => [entry.routeId, entry]));

/**
 * Refuse a premium tariff that no funded route can ever pin.
 *
 * A tiered key that matches no route is not inert. `routes` carries the premium
 * tariff and `tieredValuations` carries the base one, so a key that never
 * matches leaves the route pinning its premium rate on every request and never
 * registers the `:long-context` contract the ledger settles the premium against.
 *
 * @param tierRouteIds - The route ids the tiered valuation table is keyed by.
 */
export const assertTieredRoutesAreFunded = (tierRouteIds: Iterable<string>): void => {
  for (const routeId of tierRouteIds) {
    if (!routeById.has(routeId)) {
      throw new Error(`Tiered tariff ${routeId} has no funded route`);
    }
  }
};
assertTieredRoutesAreFunded(tieredValuations.keys());

export type BillableModelQualificationDependencies = {
  adapters: ReadonlyMap<string, BillableModelProviderAdapter>;
  /** Explicit route selection; production supplies none until count liability is qualified. */
  inputCounters?: ReadonlyMap<string, InputCountCapability | undefined>;
  /** Milliseconds. */
  executionTimeout: number;
};

type RouteMeter = {
  readonly routeId: string;
  readonly meterContractId: MeterContractId;
  readonly rates: readonly Rate[];
  readonly validThrough?: string;
};

const modelRouteMeters = routes.flatMap((entry): RouteMeter[] => {
  if (entry.rates === undefined) {
    return [];
  }
  const tiered = tieredValuations.get(entry.routeId);
  const meter = (routeId: string, rates: readonly Rate[]) => ({
    routeId,
    meterContractId: meterContractIdSchema.parse(`model-meter-v1:${routeId}`),
    rates,
    // A tariff that expires is a supplier promotion; the catalog keeps showing the standard price.
    ...(entry.validThrough === undefined ? {} : { validThrough: entry.validThrough }),
  });
  return tiered === undefined
    ? [meter(entry.routeId, entry.rates)]
    : [meter(entry.routeId, tiered.baseRates), meter(contractRouteId(entry.routeId, true), entry.rates)];
});

/* Spoken conversation is billed by the second and has no request to qualify, so it is no model route: it shares only
 * the tariff and the ledger with them. OpenAI's price is US$0.05 a minute of an open session, silence included
 * (https://developers.openai.com/api/docs/pricing). A million seconds is rounded down to a whole pico-dollar, which
 * leaves a full minute at exactly that price once the ledger rounds. */
const voiceRoute = {
  routeId: modelRouteIdSchema.parse('openai-gpt-live-1.2'),
  modelId: 'gpt-live-1.2',
  modelDisplayName: 'GPT-Live 1.2',
  providerId: 'openai',
  pricingRevision: '2026-12-26',
  rates: [
    { dimension: 'output', tier: voiceSecondTier, numeratorPicoUsd: (picoUsd('0.05') * million) / 60n },
  ] satisfies readonly Rate[],
};
const voiceMeter: RouteMeter = {
  routeId: voiceRoute.routeId,
  meterContractId: meterContractIdSchema.parse(`model-meter-v1:${voiceRoute.routeId}`),
  rates: voiceRoute.rates,
};

/**
 * Read-only projection of every meter the tariff prices, with its contract and supplier tariff: the funded model
 * routes and spoken conversation. The development policy generator reads it; it owns no behaviour of its own.
 */
export const billableModelRouteMeters = [...modelRouteMeters, voiceMeter];

/* A block is held at most 20 s before it begins (the time a conversation has to open) and ends 60 s later. Its hold
 * must outlive that, or the recovery sweep could take a block that is still being talked. */
const voiceHoldLifetime = 120_000;

/**
 * What the ledger needs to admit one block of spoken conversation.
 *
 * @param seconds - The most the block can last.
 * @returns The voice route's part of an admission.
 */
export const qualifiedVoiceBlock = (
  seconds: number,
): Pick<
  QualifiedAdmissionInput,
  'invocation' | 'maximumQuantities' | 'modelDisplayName' | 'modelId' | 'replica' | 'sku'
> & { readonly providerId: string } => ({
  modelId: recordedBillingId(supplierModelIdSchema, voiceRoute.modelId),
  modelDisplayName: voiceRoute.modelDisplayName,
  providerId: voiceRoute.providerId,
  sku: `model:${voiceRoute.routeId}`,
  maximumQuantities: voiceRoute.rates.map(({ dimension, tier }) => ({ dimension, tier, quantity: BigInt(seconds) })),
  replica: { schemaVersion: 1, meterContractIds: [...qualifiedMeterContracts.keys()] },
  invocation: {
    contractVersion: 'voice-second-v1',
    supplierRatesValidUntil: null,
    supplierRates: valuationRates(voiceRoute.rates),
    supplierValuation: {
      version: 'supplier-valuation-v1',
      sourceRevision: sourceRevision(voiceRoute),
      longContextMinimumInputTokens: null,
      baseRates: valuationRates(voiceRoute.rates),
      longContextRates: null,
    },
    executionTimeout: voiceHoldLifetime,
  },
});

/* The replica declares this process's whole fleet, matching the publisher and payment
 * paths. Declaring only the requested route rejects any policy that enables another. */

/** Registers the closed meter contracts exported by the qualification resolver. */
export const registerBillableModelMeterContracts = (): void => {
  for (const entry of billableModelRouteMeters) {
    qualifiedMeterContracts.set(
      entry.meterContractId,
      new Set(entry.rates.map((rateEntry) => `${rateEntry.dimension}:${rateEntry.tier ?? ''}`)),
    );
  }
};

const admittedAnthropicBeta = (value: string): string | undefined => {
  try {
    return validateAnthropicHeaders({ beta: value }).beta;
  } catch {
    return undefined;
  }
};

/** A client-fault refusal in the gateway's typed envelope. */
const invalidRequest = (message: string): LlmGatewayError =>
  new LlmGatewayError(HttpStatus.BAD_REQUEST, 'INVALID_REQUEST', message);

/**
 * Admit the provider headers the funded contract forwards.
 *
 * Exactly the Anthropic headers the gateway's own allowlist admits: one
 * version, and the beta features `validateAnthropicHeaders` normalizes; every
 * other header, on every wire, is refused.
 *
 * @param intent - The invocation whose price headers are being admitted.
 * @returns The lower-cased, normalized transport headers.
 */
const admitPriceHeaders = (
  intent: Pick<BillableInvocationIntent, 'priceHeaders' | 'providerWire'>,
): Record<string, string> => {
  const transportHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(intent.priceHeaders)) {
    const normalizedName = name.toLowerCase();
    let admitted: string | undefined;
    if (intent.providerWire === 'anthropic' && normalizedName === 'anthropic-version' && value === '2023-06-01') {
      admitted = value;
    } else if (intent.providerWire === 'anthropic' && normalizedName === 'anthropic-beta') {
      admitted = admittedAnthropicBeta(value);
    }
    if (admitted === undefined) {
      throw invalidRequest('Provider header is outside the funded request contract');
    }
    transportHeaders[normalizedName] = admitted;
  }
  return transportHeaders;
};

/** Resolves a provider request into code-owned financial maxima and supplier economics. */
export class CodeOwnedBillableModelQualificationResolver implements BillableModelQualificationResolver {
  public constructor(private readonly dependencies: BillableModelQualificationDependencies) {}

  public resolve(
    intent: Omit<BillableInvocationIntent, 'authUserId' | 'signal'>,
    previous?: PreviousSettledInput,
  ): QualifiedBillableInvocation {
    const transportHeaders = admitPriceHeaders(intent);
    const parsed = safeParseBillableModelRequest(intent.body, intent.providerWire);
    if (!parsed.success) {
      throw invalidRequest('Model request is outside the funded request contract');
    }
    const selected = routeById.get(parsed.data.model);
    if (!selected || selected.wire !== intent.providerWire) {
      throw new LlmGatewayError(HttpStatus.BAD_REQUEST, 'MODEL_NOT_IN_CATALOG', 'Model route is not qualified');
    }
    if (!selected.rates) {
      throw new LlmGatewayError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'PROVIDER_UNAVAILABLE',
        `Model route is temporarily unavailable: ${selected.temporaryUnavailableReason}`,
      );
    }
    if (selected.allowsImage === false && billableModelRequestContainsImage(parsed.data)) {
      throw invalidRequest('Images are not qualified for this model route');
    }
    const maximumOutput = billableModelOutputMaximum(parsed.data);
    /* Each message names the field the route expects, so a host and route that disagree on it
     * read as a Tau contract fault, not as a refusal of the person's request. */
    if (maximumOutput === undefined) {
      throw invalidRequest(
        `Model request must carry exactly one output-token maximum; route ${selected.routeId} expects ${selected.outputParameter}`,
      );
    }
    if (parsed.data[selected.outputParameter] === undefined) {
      throw invalidRequest(
        `Model request bounds output with a field route ${selected.routeId} does not accept; it expects ${selected.outputParameter}`,
      );
    }
    if (maximumOutput > selected.outputMaximum) {
      throw invalidRequest(
        `Model request ${selected.outputParameter} of ${maximumOutput} exceeds route ${selected.routeId}'s maximum of ${selected.outputMaximum}`,
      );
    }
    const contextBound = (selected.combinedMaximum ?? selected.contextMaximum) - maximumOutput;
    if (contextBound < 0n) {
      throw invalidRequest('Output maximum exceeds the provider context');
    }
    /* The request's own bound, falling closed onto the provider context whenever an
     * element carries no documented token bound. WP-15 step 6 (O-6): a conversation whose prefix is the previous
     * settled step's whole request is bounded from the input tokens that step settled with instead. */
    const requestBound = billableModelInputBound(parsed.data);
    const own = billableModelInputPrefix(
      parsed.data,
      previous !== undefined && previous.modelId === selected.modelId && previous.providerId === selected.providerId
        ? previous
        : undefined,
    );
    let maximumInput = contextBound;
    let holdBasis: InputHoldBasis = 'context';
    if (requestBound !== undefined && requestBound < maximumInput) {
      maximumInput = requestBound;
      holdBasis = 'bytes';
    }
    if (own?.bound !== undefined && own.bound < maximumInput) {
      maximumInput = own.bound;
      holdBasis = 'prefix';
    }
    const adapter = this.dependencies.adapters.get(selected.routeId);
    if (!adapter) {
      // Deployment fault, not a client one: the caller may retry once the provider is configured.
      throw new LlmGatewayError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'PROVIDER_UNAVAILABLE',
        'The model provider is unavailable.',
      );
    }
    const selectedCount = this.dependencies.inputCounters?.has(selected.routeId) ?? false;
    if (selectedCount && selected.providerId !== 'openai') {
      throw invalidRequest('Exact input counting is not qualified for this route');
    }
    const { rates } = selected;
    const qualify = (inputMaximum: bigint): QualifiedBillableInvocation => {
      /* The threshold is priced against the final input maximum: the prefix bound, a count, or the whole-context
       * fallback, which still pins the premium tariff. */
      const pinned = pinTariff(selected, rates, inputMaximum);
      const quantities = pinned.rates.map(
        (rateEntry): MeterQuantity => ({
          dimension: rateEntry.dimension,
          tier: rateEntry.tier,
          quantity: rateEntry.dimension === 'output' ? maximumOutput : inputMaximum,
        }),
      );
      const jointInputMaximum: JointInputMaximum | undefined = jointInputProviders.has(selected.providerId)
        ? { version: 'joint-input-v1', quantity: inputMaximum.toString() }
        : undefined;
      const contractId = contractRouteId(selected.routeId, pinned.longContext);
      const meterContractId = meterContractIdSchema.parse(`model-meter-v1:${contractId}`);
      return {
        ...(selectedCount
          ? {
              inputCount: {
                capability: this.dependencies.inputCounters?.get(selected.routeId),
              },
            }
          : {}),
        routeId: selected.routeId,
        surface: intent.surface,
        providerWire: selected.wire,
        modelId: recordedBillingId(supplierModelIdSchema, selected.modelId),
        modelDisplayName: selected.modelDisplayName,
        providerId: selected.providerId,
        sku: `model:${contractId}`,
        meterContractId,
        maximumQuantities: quantities,
        // Streamed SSE costs 110-200 bytes per output token; 256 keeps a legitimate full-length answer
        // under the authorized_exhausted ceiling (W9) while the provider's own max-output cap bounds tokens.
        maximumResponseBytes: Number(maximumOutput) * 256 + 1_048_576,
        replica: {
          schemaVersion: 1,
          meterContractIds: [...qualifiedMeterContracts.keys()],
        },
        invocation: {
          contractVersion:
            selected.validThrough === undefined ? 'model-route-v1' : `model-route-v1:through:${selected.validThrough}`,
          supplierRatesValidUntil: selected.validThrough ?? null,

          supplierRates: pinned.rates.map((rateEntry) => ({
            dimension: rateEntry.dimension,
            tier: rateEntry.tier,
            numeratorPicoUsd: rateEntry.numeratorPicoUsd.toString(),
            denominatorUnits: million.toString(),
          })),
          supplierValuation: pinned.valuation,
          ...(jointInputMaximum === undefined ? {} : { jointInputMaximum }),
          ...(own === undefined ? {} : { inputPrefix: own.prefix }),
          holdBasis,
          executionTimeout: this.dependencies.executionTimeout,
        },
        normalizedRequest: {
          // The catalog route id is translated back to the supplier's own model id here; nothing downstream re-translates.
          body: {
            ...parsed.data,
            model: selected.providerId === 'vertexai' ? `google/${selected.modelId}` : selected.modelId,
          },
          headers: transportHeaders,
        },
        adapter,
        withInputMaximum: (smaller) => {
          if (smaller > inputMaximum) {
            throw new RangeError('A qualification is held again only at a smaller input maximum');
          }
          return qualify(smaller);
        },
      };
    };
    return qualify(maximumInput);
  }
}

/** Adapter helper for transports that already own byte-exact execution. */
export const withBillableEvidenceCollector = (
  wire: BillableProviderWire,
  adapter: Omit<BillableModelProviderAdapter, 'createEvidenceCollector'>,
): BillableModelProviderAdapter => ({
  ...adapter,
  createEvidenceCollector: (qualification) =>
    createBillableModelEvidenceCollector(
      wire,
      new Set(qualification.invocation.supplierRates.map((rateEntry) => rateEntry.dimension)),
      qualification.providerId,
      {
        rates: qualification.invocation.supplierRates,
        countedInputTokens:
          qualification.invocation.inputCount === undefined
            ? undefined
            : BigInt(qualification.invocation.inputCount.inputTokens),
      },
    ),
});
