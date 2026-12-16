import { z } from 'zod';

/**
 * A plan a subscription can grant.
 * @public
 */
export type PaidPlan = 'pro' | 'enterprise';

/**
 * Where an account stands in its subscription's life, at the instant the server computed it. Exactly one state
 * holds; a Free state carries no renewal date, cancel flag or grace deadline, so a lapsed plan cannot be shown as
 * a running one (billing entitlement lifecycle blueprint).
 *
 * - `none`: never subscribed, or a plan ended more than 30 days ago.
 * - `active`: paid and renewing at `renewsAt`.
 * - `ending`: paid until `endsAt`, then ending. `resumable` is true only while the subscription is still running.
 * - `rollover`: the paid period ended and the renewal (or the scheduled end) is being settled; the plan continues.
 * - `grace`: the renewal payment failed; the plan continues until `graceEndsAt`.
 * - `unsettled`: the window ran out without a confirmed outcome; access is Free and the tier is not assured.
 * - `lapsed`: the plan ended at `endedAt`, within the last 30 days.
 * @public
 */
export type EntitlementLifecycle =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'active';
      readonly plan: PaidPlan;
      readonly renewsAt: Date;
    }
  | {
      readonly kind: 'ending';
      readonly plan: PaidPlan;
      readonly endsAt: Date;
      readonly resumable: boolean;
    }
  | {
      readonly kind: 'rollover';
      readonly plan: PaidPlan;
      readonly periodEndedAt: Date;
      readonly expected: 'renewal' | 'end';
    }
  | {
      readonly kind: 'grace';
      readonly plan: PaidPlan;
      readonly periodEndedAt: Date;
      readonly graceEndsAt: Date;
    }
  | {
      readonly kind: 'unsettled';
      readonly plan: PaidPlan | undefined;
      readonly since: Date;
      readonly cause: 'renewal_overdue' | 'end_unconfirmed' | 'unverified';
    }
  | {
      readonly kind: 'lapsed';
      readonly plan: PaidPlan;
      readonly endedAt: Date;
    };

/**
 * The lifecycle kinds, in no particular order.
 * @public
 */
export const entitlementLifecycleKinds = [
  'none',
  'active',
  'ending',
  'rollover',
  'grace',
  'unsettled',
  'lapsed',
] as const satisfies ReadonlyArray<EntitlementLifecycle['kind']>;

const plan = z.enum(['pro', 'enterprise']);
const instant = z.iso.datetime();

/**
 * Wire form of {@link EntitlementLifecycle}: instants as ISO strings.
 * @public
 */
export const wireEntitlementLifecycleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('active'), plan, renewsAt: instant }),
  z.object({
    kind: z.literal('ending'),
    plan,
    endsAt: instant,
    resumable: z.boolean(),
  }),
  z.object({
    kind: z.literal('rollover'),
    plan,
    periodEndedAt: instant,
    expected: z.enum(['renewal', 'end']),
  }),
  z.object({
    kind: z.literal('grace'),
    plan,
    periodEndedAt: instant,
    graceEndsAt: instant,
  }),
  z.object({
    kind: z.literal('unsettled'),
    plan: plan.nullable(),
    since: instant,
    cause: z.enum(['renewal_overdue', 'end_unconfirmed', 'unverified']),
  }),
  z.object({ kind: z.literal('lapsed'), plan, endedAt: instant }),
]);

/**
 * JSON-safe projection of {@link EntitlementLifecycle}.
 * @public
 */
export type WireEntitlementLifecycle = z.infer<typeof wireEntitlementLifecycleSchema>;

/**
 * Converts a lifecycle into its wire form.
 *
 * @param lifecycle - The runtime lifecycle.
 * @returns The wire lifecycle.
 * @public
 */
export const serializeEntitlementLifecycle = (lifecycle: EntitlementLifecycle): WireEntitlementLifecycle => {
  switch (lifecycle.kind) {
    case 'none': {
      return { kind: 'none' };
    }
    case 'active': {
      return {
        kind: 'active',
        plan: lifecycle.plan,
        renewsAt: lifecycle.renewsAt.toISOString(),
      };
    }
    case 'ending': {
      return {
        kind: 'ending',
        plan: lifecycle.plan,
        endsAt: lifecycle.endsAt.toISOString(),
        resumable: lifecycle.resumable,
      };
    }
    case 'rollover': {
      return {
        kind: 'rollover',
        plan: lifecycle.plan,
        periodEndedAt: lifecycle.periodEndedAt.toISOString(),
        expected: lifecycle.expected,
      };
    }
    case 'grace': {
      return {
        kind: 'grace',
        plan: lifecycle.plan,
        periodEndedAt: lifecycle.periodEndedAt.toISOString(),
        graceEndsAt: lifecycle.graceEndsAt.toISOString(),
      };
    }
    case 'unsettled': {
      return {
        kind: 'unsettled',
        plan: lifecycle.plan ?? null,
        since: lifecycle.since.toISOString(),
        cause: lifecycle.cause,
      };
    }
    case 'lapsed': {
      return {
        kind: 'lapsed',
        plan: lifecycle.plan,
        endedAt: lifecycle.endedAt.toISOString(),
      };
    }
  }
};

/**
 * Reads a wire lifecycle leniently: an absent value (a server from before the lifecycle) or a kind this build does
 * not know (a later server) gives `undefined`, and the caller renders from the tier alone.
 *
 * @param wire - The untrusted wire value.
 * @returns The runtime lifecycle, or `undefined`.
 * @public
 */
export const parseEntitlementLifecycle = (wire: unknown): EntitlementLifecycle | undefined => {
  const parsed = wireEntitlementLifecycleSchema.safeParse(wire);
  if (!parsed.success) {
    return undefined;
  }
  const value = parsed.data;
  switch (value.kind) {
    case 'none': {
      return { kind: 'none' };
    }
    case 'active': {
      return {
        kind: 'active',
        plan: value.plan,
        renewsAt: new Date(value.renewsAt),
      };
    }
    case 'ending': {
      return {
        kind: 'ending',
        plan: value.plan,
        endsAt: new Date(value.endsAt),
        resumable: value.resumable,
      };
    }
    case 'rollover': {
      return {
        kind: 'rollover',
        plan: value.plan,
        periodEndedAt: new Date(value.periodEndedAt),
        expected: value.expected,
      };
    }
    case 'grace': {
      return {
        kind: 'grace',
        plan: value.plan,
        periodEndedAt: new Date(value.periodEndedAt),
        graceEndsAt: new Date(value.graceEndsAt),
      };
    }
    case 'unsettled': {
      return {
        kind: 'unsettled',
        plan: value.plan ?? undefined,
        since: new Date(value.since),
        cause: value.cause,
      };
    }
    case 'lapsed': {
      return {
        kind: 'lapsed',
        plan: value.plan,
        endedAt: new Date(value.endedAt),
      };
    }
  }
};
