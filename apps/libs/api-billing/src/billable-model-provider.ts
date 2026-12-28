import { withBillableEvidenceCollector } from '#billable-model-qualification.js';
import type { BillableModelProviderAdapter } from '#billable-model-invocation.types.js';
import type { InputCountCapability } from '#billable-model-input-count.js';
import type { BillingEnvironment } from '@taucad/api-database/schema/billing.types';
import {
  executeGatewayProviderRequest,
  gatewayModelRoutes,
  fundedGatewayProviderIds,
  isGatewayProviderConfigured,
  supplierFetch,
} from '@taucad/api-llm-gateway';
import { isOneOf } from '@taucad/utils/one-of';

const routeProvider = new Map(
  gatewayModelRoutes()
    .filter((route) => isOneOf(fundedGatewayProviderIds, route.providerId))
    .map((route) => [route.routeId, route.providerId]),
);

/* Pinned with the endpoint contract this counter was qualified against; it is recorded on every
 * counted operation's evidence, so it changes only when the supplier's counter contract does. */
const inputCountRevision = 'openai-input-tokens-v1:2026-09-12';

/**
 * Route-keyed exact input counters, empty unless an operator enables them.
 * Every OpenAI route is covered in every environment; the byte bound stays the ceiling the
 * count is compared against, so a counter can only shrink an operation's hold.
 */
export const createBillableModelInputCounters = (input: {
  enabled: boolean;
  environment: BillingEnvironment;
  apiKey: unknown;
}): ReadonlyMap<string, InputCountCapability> => {
  const { apiKey } = input;
  if (!input.enabled || typeof apiKey !== 'string' || apiKey.length === 0) {
    return new Map();
  }
  return new Map(
    [...routeProvider]
      .filter(([, provider]) => provider === 'openai')
      .map(([routeId]) => [
        routeId,
        {
          qualification: 'openai-input-tokens-v1',
          environment: input.environment,

          sourceRevision: inputCountRevision,
          url: 'https://api.openai.com/v1/responses/input_tokens',
          apiKey,
        } satisfies InputCountCapability,
      ]),
  );
};

/** Creates the route-keyed, single-attempt production transport adapters. */
export const createBillableModelProviderAdapters = (
  config: { get(key: string): unknown },
  fetchOnce: typeof fetch = supplierFetch,
): ReadonlyMap<string, BillableModelProviderAdapter> =>
  new Map(
    [...routeProvider].flatMap(([routeId, provider]) => {
      if (!isGatewayProviderConfigured(config, provider)) {
        return [];
      }
      const adapter = withBillableEvidenceCollector(
        provider === 'anthropic'
          ? 'anthropic'
          : provider === 'openai' || provider === 'xai'
            ? 'openai-responses'
            : 'openai-completions',
        {
          executeOnce: async ({ qualification, signal }) => {
            const request = qualification.normalizedRequest;
            return executeGatewayProviderRequest({
              config,
              providerId: provider,
              body: request.body,
              headers: request.headers,
              signal,
              fetch: fetchOnce,
            });
          },
        },
      );
      return [[routeId, adapter] as const];
    }),
  );
