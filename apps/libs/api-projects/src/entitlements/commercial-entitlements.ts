import type { BillingTier, Entitlements } from '@taucad/billing';
import type { UserId } from '@taucad/types/user-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import type { DatabaseType } from '@taucad/api-database';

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
  /**
   * The same facts about a project's owner in at most one statement on `database`, which may be a handle
   * `DatabaseService.together` gave. A project that does not exist has the facts of an account without a plan.
   */
  getProjectOwnerEntitlements(database: DatabaseType, projectId: ProjectId): Promise<CommercialEntitlements>;
};
