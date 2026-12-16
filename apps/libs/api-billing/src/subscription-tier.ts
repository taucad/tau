import type { BillingTier } from '@taucad/billing';
import type { LifecycleRow } from '#entitlement-lifecycle.js';
import { assuranceOf, lifecycleOf, tierOf } from '#entitlement-lifecycle.js';

/** The subscription fields that decide an owner's tier: exactly the lifecycle's. */
export type TierSubscription = LifecycleRow;

/**
 * The tier an account's subscriptions grant now, and the subscription that grants it. `row` is set only while a
 * paid plan is in force, so nothing about a lapsed subscription can reach a caller (temporal state audit F1).
 * `BillingService` and the storage accounting scheduler both project tiers through this, so a quota band uses the
 * plan a push is checked against.
 *
 * @param rows - The account's subscriptions in this environment, in any order.
 * @param now - Epoch milliseconds.
 * @returns The tier, and the deciding subscription while it is paid.
 */
export const subscriptionTierOf = <Row extends TierSubscription>(
  rows: readonly Row[],
  now: number,
): { readonly tier: BillingTier; readonly row: Row | undefined } => {
  const { lifecycle, row } = lifecycleOf(rows, now);
  const tier = tierOf(lifecycle);
  return { tier, row: tier === 'free' ? undefined : row };
};

/**
 * A tier together with whether it was established affirmatively (blueprint T04).
 *
 * `assured` is false only when something was in the way of an answer: a plan name this build does not recognise,
 * a renewal window that ran out with no confirmed outcome (lifecycle `unsettled`), or a build with no financial
 * environment. It is true for an account that simply has no subscription, which is a known free account. Callers
 * that need the entitlement established — the reuse and training purposes — refuse without it.
 */
export type TierAssurance = Readonly<{ tier: BillingTier; assured: boolean }>;

/**
 * The deciding subscription's tier, with its assurance.
 *
 * @param rows - The account's subscriptions in this environment, in any order.
 * @param now - Epoch milliseconds.
 * @returns The tier and whether it was established affirmatively.
 */
export const subscriptionTierAssuranceOf = <Row extends TierSubscription>(
  rows: readonly Row[],
  now: number,
): TierAssurance => {
  const { lifecycle } = lifecycleOf(rows, now);
  return { tier: tierOf(lifecycle), assured: assuranceOf(lifecycle) };
};
