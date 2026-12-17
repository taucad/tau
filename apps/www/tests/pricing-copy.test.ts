import { test } from 'vitest';
import assert from 'node:assert/strict';

test('should advertise cloud backup as included on every plan and never as coming soon', async () => {
  const { pricingFaq } = await import('#www/content.js');
  const { tauPlanCatalog } = await import('@taucad/billing/plan-catalog');
  const copy = JSON.stringify({ pricingFaq });
  const sizes = { free: '1 GB', pro: '100 GB', enterprise: 'Custom' } as const;
  for (const plan of tauPlanCatalog) {
    const backup = plan.features.filter((feature) => /sync|backup/iu.test(feature.label));
    assert.equal(backup.length, 1, `${plan.name} lists cloud backup once`);
    for (const feature of backup) {
      assert.equal(feature.isComingSoon, false, `${plan.name} cloud backup is available now`);
      assert.ok(feature.label.includes(sizes[plan.id]), `${plan.name} names its ${sizes[plan.id]} allowance`);
    }
    // The FAQ quotes the same allowances as the cards.
    assert.ok(
      copy.includes(plan.id === 'enterprise' ? 'a custom amount on Enterprise' : `${sizes[plan.id]} on ${plan.name}`),
    );
  }
  assert.doesNotMatch(copy, /sync[^"]*coming soon|coming soon[^"]*sync/iu);
});
