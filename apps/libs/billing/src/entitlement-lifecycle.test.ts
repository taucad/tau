import { describe, expect, it } from 'vitest';
import type { EntitlementLifecycle } from '#entitlement-lifecycle.js';
import {
  entitlementLifecycleKinds,
  parseEntitlementLifecycle,
  serializeEntitlementLifecycle,
} from '#entitlement-lifecycle.js';

const at = (iso: string): Date => new Date(iso);

const everyKind: readonly EntitlementLifecycle[] = [
  { kind: 'none' },
  { kind: 'active', plan: 'pro', renewsAt: at('2027-01-06T03:29:12.000Z') },
  {
    kind: 'ending',
    plan: 'pro',
    endsAt: at('2027-01-06T03:29:12.000Z'),
    resumable: true,
  },
  {
    kind: 'rollover',
    plan: 'enterprise',
    periodEndedAt: at('2026-12-06T03:29:12.000Z'),
    expected: 'renewal',
  },
  {
    kind: 'grace',
    plan: 'pro',
    periodEndedAt: at('2026-12-06T03:29:12.000Z'),
    graceEndsAt: at('2026-12-13T03:29:12.000Z'),
  },
  {
    kind: 'unsettled',
    plan: undefined,
    since: at('2026-12-13T03:29:12.000Z'),
    cause: 'unverified',
  },
  { kind: 'lapsed', plan: 'pro', endedAt: at('2026-12-07T22:29:23.000Z') },
];

describe('entitlement lifecycle wire', () => {
  it('covers every kind', () => {
    expect(new Set(everyKind.map((lifecycle) => lifecycle.kind))).toEqual(new Set(entitlementLifecycleKinds));
  });

  it('round-trips every kind through JSON', () => {
    for (const lifecycle of everyKind) {
      // oxlint-disable-next-line prefer-structured-clone -- structuredClone preserves Date, defeating the JSON-fidelity assertion
      const wire: unknown = JSON.parse(JSON.stringify(serializeEntitlementLifecycle(lifecycle)));
      expect(parseEntitlementLifecycle(wire)).toStrictEqual(lifecycle);
    }
  });

  it('reads an absent, malformed or unknown lifecycle as undefined', () => {
    expect(parseEntitlementLifecycle(undefined)).toBeUndefined();
    expect(parseEntitlementLifecycle({ kind: 'active', plan: 'pro' })).toBeUndefined();
    expect(parseEntitlementLifecycle({ kind: 'suspended' })).toBeUndefined();
  });
});
