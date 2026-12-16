import { useQuery } from '@tanstack/react-query';
import type { KernelId } from '@taucad/types/constants';
import { entitlementsFromTier, getKernelRequiredTier, parseEntitlements, tierMeets } from '@taucad/billing';
import type { BillingTier, Entitlements } from '@taucad/billing';
// oxlint-disable-next-line no-restricted-imports -- TSX cannot resolve through the canonical `#*.js` → `.ts` import map.
import { useBillingSession } from './billing-session.js';

const freeFallback = entitlementsFromTier('free');

/** Milliseconds in a day: a boundary further away is left to focus refetches. */
const boundaryHorizon = 24 * 60 * 60 * 1000;
/** Milliseconds between checks while a state waits on Stripe (a renewal being collected, or an unconfirmed one). */
const settlingPoll = 5 * 60 * 1000;
/** Milliseconds past the boundary, so the server has crossed it when the refetch lands. */
const boundaryMargin = 1000;

/**
 * When to ask again: just after the next lifecycle boundary if it falls within a day, and every few minutes while
 * the lifecycle is waiting on Stripe. The delay is measured on the server's clock (`nextTransitionAt − asOf`), so a
 * skewed device clock cannot move it.
 */
export const entitlementsRefetchDelay = (entitlements: Entitlements | undefined): number | false => {
  if (entitlements === undefined) {
    return false;
  }
  const { lifecycle, asOf, nextTransitionAt } = entitlements;
  const delays: number[] = [];
  if (asOf !== undefined && nextTransitionAt !== undefined) {
    const untilBoundary = nextTransitionAt.getTime() - asOf.getTime();
    if (untilBoundary < boundaryHorizon) {
      delays.push(Math.max(untilBoundary, 0) + boundaryMargin);
    }
  }
  if (lifecycle?.kind === 'rollover' || lifecycle?.kind === 'unsettled') {
    delays.push(settlingPoll);
  }
  return delays.length === 0 ? false : Math.min(...delays);
};

/**
 * The viewer's entitlements. Until the server answers, `isResolved` is false and the value is the Free
 * fallback, so callers that name a plan or offer a purchase render a neutral state instead. `isError` says the
 * request failed (a stated "can't check", adaptive app deployment mode I15).
 */
export const useEntitlements = (): Entitlements & { readonly isResolved: boolean; readonly isError: boolean } => {
  const { apiBaseUrl, userId } = useBillingSession();
  const { data, isError } = useQuery<Entitlements>({
    queryKey: ['billing', 'entitlements', apiBaseUrl, userId],
    enabled: userId !== undefined && apiBaseUrl !== undefined,
    // Short enough that a plan change made in another tab or in the Stripe portal shows on the next focus.
    staleTime: 60 * 1000,
    refetchInterval: (query) => entitlementsRefetchDelay(query.state.data),
    queryFn: async ({ signal }): Promise<Entitlements> => {
      const response = await fetch(`${apiBaseUrl}/v1/billing/entitlements`, { credentials: 'include', signal });
      if (!response.ok) {
        throw new Error(`Entitlements request failed with ${response.status}`);
      }
      return parseEntitlements(await response.json());
    },
  });
  return data === undefined
    ? { ...freeFallback, isResolved: false, isError }
    : { ...data, isResolved: true, isError: false };
};

export const useKernelTierRequirement = (
  kernelId: KernelId,
): { readonly requiredTier: BillingTier; readonly isUnlocked: boolean; readonly isPro: boolean } => {
  const entitlements = useEntitlements();
  const requiredTier = getKernelRequiredTier(kernelId);
  return { requiredTier, isUnlocked: tierMeets(entitlements.tier, requiredTier), isPro: requiredTier === 'pro' };
};
