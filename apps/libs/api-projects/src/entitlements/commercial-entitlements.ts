import type { BillingTier, Entitlements } from '@taucad/billing';
import type { UserId } from '@taucad/types/user-id';

export const commercialEntitlementsKey = Symbol('commercialEntitlements');

export type CommercialEntitlements = Pick<
  Entitlements,
  'canCreatePrivateShares' | 'canSyncFiles' | 'canUseProKernels'
> & {
  readonly tier?: BillingTier;
  readonly storageLimitBytes?: number;
};

export type CommercialEntitlementsService = {
  getEntitlements(userId: UserId): Promise<CommercialEntitlements>;
};
