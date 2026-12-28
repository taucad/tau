import { createHash } from 'node:crypto';
import { z } from 'zod';
import { financialEnvironmentSchema, financialIdentitySchema } from '@taucad/billing';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';
import { billingBudgetIdSchema, promotionProgramIdSchema } from '@taucad/billing/ledger-ids';
import type { MeterContractId } from '@taucad/billing/billing-ids';
import { billingOfferIdSchema, billingRateIdSchema, meterContractIdSchema } from '@taucad/billing/billing-ids';

const unsignedIntegerSchema = z.string().regex(/^(0|[1-9][0-9]{0,77})$/u);
const positiveIntegerSchema = z.string().regex(/^[1-9][0-9]{0,77}$/u);
const signed64Maximum = 9_223_372_036_854_775_807n;
const unsignedSigned64Schema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/u)
  .pipe(z.string().refine((value) => BigInt(value) <= signed64Maximum, 'value exceeds signed 64-bit storage'));
const positiveSigned64Schema = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/u)
  .pipe(z.string().refine((value) => BigInt(value) <= signed64Maximum, 'value exceeds signed 64-bit storage'));
const meterDimensionSchema = z.enum(['uncached_input', 'cache_read', 'cache_write', 'output']);
export const qualifiedMeterContracts = new Map<MeterContractId, ReadonlySet<string>>();

const rateSchema = z
  .object({
    rateId: billingRateIdSchema,
    meterContractId: meterContractIdSchema,
    dimension: meterDimensionSchema,
    tier: financialIdentitySchema.nullable(),
    unit: z.literal('token'),
    referenceNumeratorPicoUsd: unsignedIntegerSchema,
    denominatorUnits: positiveIntegerSchema,
    retailOverride: z
      .object({ numeratorCreditAtoms: unsignedIntegerSchema, denominatorUnits: positiveIntegerSchema })
      .strict()
      .nullable(),
  })
  .strict();

const routeSchema = z
  .object({
    routeId: financialIdentitySchema.pipe(modelRouteIdSchema),
    sku: financialIdentitySchema,
    meterContractId: meterContractIdSchema,
    rateIds: z.array(billingRateIdSchema).min(1),
    enabled: z.boolean(),
    /* Retired supplier budget pins. Stored documents are immutable and hashed as written, and a publisher
     * may still send them, so they parse and round-trip; nothing reads them. */
    spendBudgetId: billingBudgetIdSchema.nullable().optional(),
    riskBudgetId: billingBudgetIdSchema.nullable().optional(),
    markupBps: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();

const paidOfferSchema = z.discriminatedUnion('kind', [
  z
    .object({
      offerId: billingOfferIdSchema,
      kind: z.literal('pro_monthly'),
      currency: z.literal('usd'),
      principalMinor: positiveSigned64Schema,
      grantCreditAtoms: positiveSigned64Schema,
      ceilingCreditAtoms: positiveSigned64Schema,
    })
    .strict(),
  z
    .object({
      offerId: billingOfferIdSchema,
      kind: z.literal('top_up'),
      currency: z.literal('usd'),
      minimumPrincipalMinor: positiveSigned64Schema,
      maximumPrincipalMinor: positiveSigned64Schema,
      creditAtomsPerPrincipalMinor: positiveSigned64Schema,
    })
    .strict(),
]);

const promotionOfferSchema = z
  .object({
    promotionProgramId: promotionProgramIdSchema,
    eligibility: z.literal('verified_account'),
    period: z.literal('month'),
    grantCreditAtoms: positiveSigned64Schema,
    accountCeilingCreditAtoms: unsignedSigned64Schema,
    budgetId: billingBudgetIdSchema,
  })
  .strict();

const commercialPolicyObjectSchema = z
  .object({
    schemaVersion: z.literal(1),
    environment: financialEnvironmentSchema,
    policyVersion: financialIdentitySchema,
    markupBps: z.number().int().min(0).max(10_000),
    fleet: z
      .object({
        minimumSchemaVersion: z.literal(1),
        meterContractIds: z.array(meterContractIdSchema),
      })
      .strict(),
    rates: z.array(rateSchema),
    routes: z.array(routeSchema),
    offers: z.array(paidOfferSchema).length(2),
    // Historical immutable policies without this capability cannot authorize automatic collection.
    autoReload: z
      .object({
        enabled: z.boolean(),
        thresholdAtoms: positiveSigned64Schema,
        principalMinor: positiveSigned64Schema,
        monthlyGrossCapMinor: positiveSigned64Schema,
        minimumCadenceSeconds: z.number().int().min(3600).max(86_400),
        terminalFailureLimit: z.number().int().min(1).max(2),
      })
      .strict()
      .optional(),
    promotionalIssuance: z
      .object({
        enabled: z.boolean(),
        budgetCreditAtoms: unsignedSigned64Schema,
        offer: promotionOfferSchema.nullable(),
      })
      .strict(),
  })
  .strict();

type PolicyDocument = z.infer<typeof commercialPolicyObjectSchema>;

/* Every refinement here is a property of the document alone except route qualification, which asks
 * the *reading* replica's `qualifiedMeterContracts` whether it can dispatch the route. A reader that
 * ran it rejected the whole tariff because of one route it happens not to know; `qualifyRoutes` is
 * false for those readers so an unknown route degrades alone (see `parseCommercialPolicyDocument`). */
const refineCommercialPolicy = (policy: PolicyDocument, context: z.RefinementCtx, qualifyRoutes: boolean): void => {
  requireUnique(
    policy.rates.map(({ rateId }) => rateId),
    'duplicate rateId',
    context,
  );
  requireUnique(
    policy.routes.map(({ routeId }) => routeId),
    'duplicate routeId',
    context,
  );
  requireUnique(
    policy.routes.map(({ sku }) => sku),
    'duplicate sku',
    context,
  );
  requireUnique(
    policy.offers.map(({ offerId }) => offerId),
    'duplicate offerId',
    context,
  );
  requireUnique(
    policy.offers.map(({ kind }) => kind),
    'missing or duplicate paid offer kind',
    context,
  );
  requireUnique(policy.fleet.meterContractIds, 'duplicate fleet meter contract', context);
  for (const offer of policy.offers) {
    if (
      offer.kind === 'pro_monthly' &&
      positiveSigned64Schema.safeParse(offer.ceilingCreditAtoms).success &&
      positiveSigned64Schema.safeParse(offer.grantCreditAtoms).success &&
      BigInt(offer.ceilingCreditAtoms) < BigInt(offer.grantCreditAtoms)
    ) {
      context.addIssue({ code: 'custom', message: 'plan ceiling must cover its grant' });
    }
    if (
      offer.kind === 'top_up' &&
      positiveSigned64Schema.safeParse(offer.maximumPrincipalMinor).success &&
      positiveSigned64Schema.safeParse(offer.minimumPrincipalMinor).success &&
      BigInt(offer.maximumPrincipalMinor) < BigInt(offer.minimumPrincipalMinor)
    ) {
      context.addIssue({ code: 'custom', message: 'top-up maximum must cover its minimum' });
    }
    if (
      offer.kind === 'top_up' &&
      positiveSigned64Schema.safeParse(offer.maximumPrincipalMinor).success &&
      positiveSigned64Schema.safeParse(offer.creditAtomsPerPrincipalMinor).success &&
      BigInt(offer.maximumPrincipalMinor) * BigInt(offer.creditAtomsPerPrincipalMinor) > signed64Maximum
    ) {
      context.addIssue({ code: 'custom', message: 'top-up maximum credit grant exceeds signed 64-bit storage' });
    }
  }

  const reload = policy.autoReload;
  const topup = policy.offers.find((offer) => offer.kind === 'top_up');
  if (
    reload !== undefined &&
    topup?.kind === 'top_up' &&
    [
      reload.principalMinor,
      reload.monthlyGrossCapMinor,
      topup.minimumPrincipalMinor,
      topup.maximumPrincipalMinor,
    ].every((value) => positiveSigned64Schema.safeParse(value).success) &&
    (BigInt(reload.principalMinor) < BigInt(topup.minimumPrincipalMinor) ||
      BigInt(reload.principalMinor) > BigInt(topup.maximumPrincipalMinor) ||
      BigInt(reload.principalMinor) > BigInt(reload.monthlyGrossCapMinor))
  ) {
    context.addIssue({ code: 'custom', message: 'Automatic reload must fit the top-up offer and monthly gross cap' });
  }

  const rates = new Map(policy.rates.map((rate) => [rate.rateId, rate]));
  const compatibleContracts = new Set(policy.fleet.meterContractIds);
  for (const route of policy.routes) {
    requireUnique(route.rateIds, `duplicate rate on route ${route.routeId}`, context);
    const routeRates = route.rateIds.map((rateId) => rates.get(rateId));
    const coveredDimensions = routeRates
      .map((rate) => (rate === undefined ? undefined : `${rate.dimension}:${rate.tier ?? ''}`))
      .filter((value) => value !== undefined);
    const requiredDimensions = qualifyRoutes ? qualifiedMeterContracts.get(route.meterContractId) : undefined;
    const isConsistent =
      route.enabled &&
      compatibleContracts.has(route.meterContractId) &&
      routeRates.every((rate) => rate?.meterContractId === route.meterContractId) &&
      new Set(coveredDimensions).size === coveredDimensions.length;
    const isQualified =
      isConsistent &&
      (!qualifyRoutes ||
        (requiredDimensions !== undefined &&
          requiredDimensions.size === coveredDimensions.length &&
          coveredDimensions.every((dimension) => requiredDimensions.has(dimension))));
    if (route.enabled && !isQualified) {
      context.addIssue({ code: 'custom', message: `enabled route ${route.routeId} is not qualified` });
    }
    if (
      routeRates.some((rate) => {
        if (rate === undefined) {
          return false;
        }
        if (!canDeriveRetailRate(policy, route, rate)) {
          return false;
        }
        const retail = deriveRetailRate(policy, route, rate);
        return retail.numeratorCreditAtoms.length > 78 || retail.publicDenominatorUnits.length > 78;
      })
    ) {
      context.addIssue({ code: 'custom', message: `route ${route.routeId} retail rational exceeds 78 digits` });
    }
  }

  const promotion = policy.promotionalIssuance;
  if (
    (promotion.enabled && (promotion.offer === null || promotion.budgetCreditAtoms === '0')) ||
    (!promotion.enabled && (promotion.offer !== null || promotion.budgetCreditAtoms !== '0'))
  ) {
    context.addIssue({
      code: 'custom',
      message: 'promotion requires an enabled, funded offer or must be off/zero/null',
    });
  }
};

export const commercialPolicySchema = commercialPolicyObjectSchema.superRefine((policy, context) => {
  refineCommercialPolicy(policy, context, true);
});

const commercialPolicyDocumentSchema = commercialPolicyObjectSchema.superRefine((policy, context) => {
  refineCommercialPolicy(policy, context, false);
});

export type CommercialPolicy = z.infer<typeof commercialPolicySchema>;
export type FinancialEnvironment = z.infer<typeof financialEnvironmentSchema>;

export type ValidatedCommercialPolicy = {
  policy: CommercialPolicy;
  canonicalContent: string;
  contentHash: string;
};

const requireUnique = (values: readonly string[], message: string, context: z.RefinementCtx): void => {
  if (new Set(values).size !== values.length) {
    context.addIssue({ code: 'custom', message });
  }
};

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((child) => canonicalize(child));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, child]) => [key, canonicalize(child)]),
    );
  }
  return value;
};

const hashCommercialPolicy = (policy: CommercialPolicy): ValidatedCommercialPolicy => {
  const canonicalContent = JSON.stringify(canonicalize(policy));
  const contentHash = createHash('sha256').update(canonicalContent).digest('hex');
  return { policy, canonicalContent, contentHash };
};

const asPolicyInput = (input: unknown): unknown => (typeof input === 'string' ? (JSON.parse(input) as unknown) : input);

/** Full validation, including whether *this* replica can dispatch every enabled route. Publication only. */
export const validateCommercialPolicy = (input: unknown): ValidatedCommercialPolicy =>
  hashCommercialPolicy(commercialPolicySchema.parse(asPolicyInput(input)));

/**
 * Reader's parse: identical schema, canonical form and content hash, and every document-internal
 * refinement, but no route qualification against this replica's meter contracts. A replica that has
 * dropped a route from its catalogue still reads the tariff and degrades that one SKU.
 */
export const parseCommercialPolicyDocument = (input: unknown): ValidatedCommercialPolicy =>
  hashCommercialPolicy(commercialPolicyDocumentSchema.parse(asPolicyInput(input)));

const noticeDuration = 30 * 24 * 60 * 60 * 1000;
const picoUsdPerUsd = 1_000_000_000_000n;
const creditAtomsPerUsd = 1_000_000n;
const basisPoints = 10_000n;

type PolicyRate = CommercialPolicy['rates'][number];
export type EffectivePolicyRate = PolicyRate & { numeratorCreditAtoms: string; publicDenominatorUnits: string };

const canDeriveRetailRate = (
  policy: CommercialPolicy,
  route: CommercialPolicy['routes'][number],
  rate: PolicyRate,
): boolean => {
  const markup = route.markupBps ?? policy.markupBps;
  return (
    Number.isSafeInteger(markup) &&
    markup >= 0 &&
    markup <= 10_000 &&
    unsignedIntegerSchema.safeParse(rate.referenceNumeratorPicoUsd).success &&
    positiveIntegerSchema.safeParse(rate.denominatorUnits).success &&
    (rate.retailOverride === null ||
      (unsignedIntegerSchema.safeParse(rate.retailOverride.numeratorCreditAtoms).success &&
        positiveIntegerSchema.safeParse(rate.retailOverride.denominatorUnits).success))
  );
};

const deriveRetailRate = (
  policy: CommercialPolicy,
  route: CommercialPolicy['routes'][number],
  rate: PolicyRate,
): EffectivePolicyRate => {
  if (rate.retailOverride !== null) {
    return {
      ...rate,
      numeratorCreditAtoms: rate.retailOverride.numeratorCreditAtoms,
      publicDenominatorUnits: rate.retailOverride.denominatorUnits,
    };
  }
  const markupBps = BigInt(route.markupBps ?? policy.markupBps);
  return {
    ...rate,
    numeratorCreditAtoms: (
      BigInt(rate.referenceNumeratorPicoUsd) *
      creditAtomsPerUsd *
      (basisPoints + markupBps)
    ).toString(),
    publicDenominatorUnits: (BigInt(rate.denominatorUnits) * picoUsdPerUsd * basisPoints).toString(),
  };
};

export const resolvePolicyRoute = (
  policy: CommercialPolicy,
  sku: string,
): { route: CommercialPolicy['routes'][number]; rates: EffectivePolicyRate[] } | undefined => {
  const route = policy.routes.find((candidate) => candidate.enabled && candidate.sku === sku);
  if (route === undefined) {
    return undefined;
  }
  const rates = new Map(policy.rates.map((rate) => [rate.rateId, rate]));
  return {
    route,
    rates: route.rateIds.map((rateId) => {
      const rate = rates.get(rateId);
      if (rate === undefined) {
        throw new Error(`policy route references missing rate ${rateId}`);
      }
      return deriveRetailRate(policy, route, rate);
    }),
  };
};

export const validatePolicyActivationNotice = (input: {
  previous?: CommercialPolicy;
  next: CommercialPolicy;
  announcedAt: Date;
  effectiveAt: Date;
}): void => {
  if (input.effectiveAt < input.announcedAt) {
    throw new Error('policy effective time precedes announcement');
  }
  if (input.previous === undefined) {
    return;
  }

  /* The key is the customer-visible term alone. `meterContractId` is deliberately absent: it is a
   * code-owned versioning handle, and keying on it let an ordinary `model-meter-v1` -> `v2` rename
   * make every term of every route new at once and silently void the notice gate for the catalogue. */
  const activeTerms = (policy: CommercialPolicy) =>
    policy.routes.flatMap((route) => {
      const resolved = resolvePolicyRoute(policy, route.sku);
      const markupBps = route.markupBps ?? policy.markupBps;
      return resolved === undefined
        ? []
        : resolved.rates.map((rate) => ({
            sku: route.sku,
            term: `${rate.dimension}:${rate.tier ?? ''}:${rate.unit}`,
            rate,
            markupBps,
          }));
    });
  const previousRates = new Map(
    activeTerms(input.previous).map(({ sku, term, rate, markupBps }) => [`${sku}:${term}`, { rate, markupBps }]),
  );
  /* Q3 governs increases to terms customers already consume, and only the part Tau sets itself.
   * A third-party model price is passed through as the provider changes it (terms §3.2, operator
   * decision 2026-11-07): a rise that comes only from `referenceNumeratorPicoUsd`, at the same or a
   * lower markup and with no retail override on either side, activates immediately. A higher markup
   * or a retail override is Tau's own price and still needs 30 days' notice. A sku the previous
   * policy never published is judged against its parent sku — `model:X:long-context` against the
   * old `model:X`, which carried the premium rates the sibling now carries — so a tier split
   * activates immediately while re-pointing a route at `model:X:v2` at a higher markup still buys
   * no notice. */
  const hasIncrease = activeTerms(input.next).some(({ sku, term, rate, markupBps }) => {
    const parent = sku.lastIndexOf(':');
    const prior =
      previousRates.get(`${sku}:${term}`) ??
      (parent <= 0 ? undefined : previousRates.get(`${sku.slice(0, parent)}:${term}`));
    if (prior === undefined) {
      return false;
    }
    const retailIncreased =
      BigInt(rate.numeratorCreditAtoms) * BigInt(prior.rate.publicDenominatorUnits) >
      BigInt(prior.rate.numeratorCreditAtoms) * BigInt(rate.publicDenominatorUnits);
    const upstreamPassThrough =
      rate.retailOverride === null && prior.rate.retailOverride === null && markupBps <= prior.markupBps;
    return retailIncreased && !upstreamPassThrough;
  });
  if (hasIncrease && input.effectiveAt.getTime() - input.announcedAt.getTime() < noticeDuration) {
    throw new Error('retail rate increase requires 30 days notice');
  }
};

/** The read-time half: a document this replica's code cannot interpret at all is still fatal. */
export const assertPolicySchemaCompatibility = (policy: CommercialPolicy, schemaVersion: number): void => {
  if (schemaVersion < policy.fleet.minimumSchemaVersion) {
    throw new Error('policy schema is incompatible with this replica');
  }
};

/** The publish-time whole: the publisher's build must know every route the document enables. */
export const assertPolicyFleetCompatibility = (
  policy: CommercialPolicy,
  schemaVersion: number,
  meterContractIds: readonly MeterContractId[],
): void => {
  assertPolicySchemaCompatibility(policy, schemaVersion);
  const supported = new Set(meterContractIds);
  if (policy.routes.some((route) => route.enabled && !supported.has(route.meterContractId))) {
    throw new Error('policy meter contract is incompatible with this replica');
  }
};
