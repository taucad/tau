import { Global, Injectable, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { DatabaseModule } from '@taucad/api-database';
import { BillingModule, BillingService } from '@taucad/api-billing';
import { HostsModule } from '@taucad/api-hosts';
import type { TierAssurance } from '@taucad/api-billing';
import { TelemetryPurposeController } from '#telemetry-purposes/telemetry-purpose.controller.js';
import { TelemetryPurposeService } from '#telemetry-purposes/telemetry-purpose.service.js';
import { tierAssuranceKey } from '#telemetry-purposes/tier-assurance.js';
import type { TierAssuranceSource } from '#telemetry-purposes/tier-assurance.js';
import { userIdSchema } from '@taucad/types/user-id';

@Injectable()
class CloudTierAssurance implements TierAssuranceSource {
  public constructor(private readonly billing: BillingService) {}

  public async getTierAssurance(userId: string): Promise<TierAssurance> {
    /* Purpose authority also asks for principals read from stored evidence rows. One that is not a user id can have no
     * billing owner binding (its user id references `user.id`), so it answers as an account that never subscribed,
     * exactly as the binding lookup did before it was parsed. */
    const owner = userIdSchema.safeParse(userId);
    return owner.success ? this.billing.getTierAssurance(owner.data) : { tier: 'free', assured: true };
  }
}

/**
 * A self-hosted API has no billing ledger, so no tier is established. The
 * answer is `free` but unassured, which refuses reuse and training exactly as
 * an unrecognised plan does, and leaves every other purpose to the account.
 */
@Injectable()
class SelfHostTierAssurance implements TierAssuranceSource {
  public async getTierAssurance(): Promise<TierAssurance> {
    return { tier: 'free', assured: false };
  }
}

/**
 * Selects the tier source before Nest creates the container, as commercial
 * entitlements do. Global so a consumer such as evidence ingress shares this
 * one instance instead of mounting the purposes controller a second time.
 */
@Global()
@Module({})
export class TelemetryPurposeModule {
  public static forRoot(options: { readonly tauCloudEnabled: boolean }): DynamicModule {
    const implementation = options.tauCloudEnabled ? CloudTierAssurance : SelfHostTierAssurance;
    return {
      global: true,
      module: TelemetryPurposeModule,
      imports: options.tauCloudEnabled ? [DatabaseModule, HostsModule, BillingModule] : [DatabaseModule, HostsModule],
      controllers: [TelemetryPurposeController],
      providers: [implementation, { provide: tierAssuranceKey, useExisting: implementation }, TelemetryPurposeService],
      // The tier source is shared with privacy preferences, which default a paid plan's training consent off.
      exports: [TelemetryPurposeService, tierAssuranceKey],
    };
  }
}
