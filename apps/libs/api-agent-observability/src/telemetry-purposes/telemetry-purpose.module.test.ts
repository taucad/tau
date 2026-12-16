import { describe, expect, it, vi } from 'vitest';
import { BillingModule } from '@taucad/api-billing';
import type { BillingService, TierAssurance } from '@taucad/api-billing';
import { TelemetryPurposeModule } from '#telemetry-purposes/telemetry-purpose.module.js';
import { tierAssuranceKey } from '#telemetry-purposes/tier-assurance.js';
import type { TierAssuranceSource } from '#telemetry-purposes/tier-assurance.js';

/** The module's tier-source binding: the cloud source takes the billing service, the self-hosted one nothing. */
type TierBinding = {
  provide: symbol;
  useExisting: new (billing?: Pick<BillingService, 'getTierAssurance'>) => TierAssuranceSource;
};

const tierBinding = (tauCloudEnabled: boolean): TierBinding | undefined =>
  (TelemetryPurposeModule.forRoot({ tauCloudEnabled }).providers ?? []).find(
    (provider): provider is TierBinding =>
      typeof provider === 'object' && 'provide' in provider && provider.provide === tierAssuranceKey,
  );

describe('TelemetryPurposeModule', () => {
  it('reads the billing projection only on Tau Cloud', () => {
    expect(TelemetryPurposeModule.forRoot({ tauCloudEnabled: true }).imports).toContain(BillingModule);
    expect(TelemetryPurposeModule.forRoot({ tauCloudEnabled: false }).imports).not.toContain(BillingModule);
  });

  it('establishes no tier on a self-hosted API, so reuse and training stay refused', async () => {
    const binding = tierBinding(false);
    expect(binding).toBeDefined();
    const selfHost: TierAssuranceSource = Reflect.construct(binding!.useExisting, []);

    await expect(selfHost.getTierAssurance('user-1')).resolves.toEqual({ tier: 'free', assured: false });
  });

  it('asks billing for a user id, and answers free unassured for a principal that is not one', async () => {
    const binding = tierBinding(true);
    expect(binding).toBeDefined();
    const paid: TierAssurance = { tier: 'pro', assured: true };
    const getTierAssurance = vi.fn<BillingService['getTierAssurance']>().mockResolvedValue(paid);
    const cloud: TierAssuranceSource = Reflect.construct(binding!.useExisting, [{ getTierAssurance }]);

    await expect(cloud.getTierAssurance('user-1')).resolves.toEqual(paid);
    expect(getTierAssurance).toHaveBeenCalledWith('user-1');
    await expect(
      Promise.all(['', 'a/b', 'host:device 1'].map(async (principal) => cloud.getTierAssurance(principal))),
    ).resolves.toEqual(Array.from({ length: 3 }, () => ({ tier: 'free', assured: false })));
    expect(getTierAssurance).toHaveBeenCalledTimes(1);
  });
});
