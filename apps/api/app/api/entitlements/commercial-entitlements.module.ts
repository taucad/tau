import { Global, Injectable, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import type { DatabaseType } from '@taucad/api-database';
import { projectOwner } from '@taucad/api-database/owner-lock';
import { BillingModule, BillingService } from '@taucad/api-billing';
import type {
  CommercialEntitlements,
  CommercialEntitlementsService,
} from '@taucad/api-projects/entitlements/commercial-entitlements';
import { commercialEntitlementsKey } from '@taucad/api-projects/entitlements/commercial-entitlements';
import { storageLimitBytesByTier } from '@taucad/billing';
import type { UserId } from '@taucad/types/user-id';
import type { ProjectId } from '@taucad/project-core/project-id';

@Injectable()
class CloudCommercialEntitlementsService implements CommercialEntitlementsService {
  public constructor(private readonly billing: BillingService) {}

  public async getEntitlements(userId: UserId): Promise<CommercialEntitlements> {
    return this.billing.getEntitlements(userId);
  }

  public async getProjectOwnerEntitlements(
    database: DatabaseType,
    projectId: ProjectId,
  ): Promise<CommercialEntitlements> {
    return this.billing.getPlan(database, projectOwner(projectId));
  }
}

const selfHostEntitlements: CommercialEntitlements = {
  canUseProKernels: true,
  canCreatePrivateShares: true,
  canSyncFiles: true,
  storageLimitBytes: storageLimitBytesByTier.pro,
};

@Injectable()
class SelfHostCommercialEntitlementsService implements CommercialEntitlementsService {
  public async getEntitlements(): Promise<CommercialEntitlements> {
    return selfHostEntitlements;
  }

  public async getProjectOwnerEntitlements(): Promise<CommercialEntitlements> {
    return selfHostEntitlements;
  }
}

/** Selects commercial policy before Nest creates the application container. */
@Global()
@Module({})
export class CommercialEntitlementsModule {
  public static forRoot(options: { readonly tauCloudEnabled: boolean }): DynamicModule {
    const implementation = options.tauCloudEnabled
      ? CloudCommercialEntitlementsService
      : SelfHostCommercialEntitlementsService;
    return {
      global: true,
      module: CommercialEntitlementsModule,
      imports: options.tauCloudEnabled ? [BillingModule] : [],
      providers: [implementation, { provide: commercialEntitlementsKey, useExisting: implementation }],
      exports: [commercialEntitlementsKey],
    };
  }
}
