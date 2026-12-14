import { describe, expect, it } from 'vitest';

import { motionUnitStatusOf } from '#app/sources/motion-source.js';

describe('motionUnitStatusOf', () => {
  it("should report the server's build and the kernel's mechanism issue for the shown source only", () => {
    const entry = {
      building: true,
      issues: [
        { message: 'Unrelated.', code: 'RESOURCE_LIMIT', severity: 'warning' },
        {
          message: 'Coupling names joint "gone".',
          code: 'INVALID_REFERENCE',
          severity: 'warning',
          details: { mechanism: { path: '/couplings/0' } },
        },
      ],
    } as const;
    const status = { 'main.ts': entry };

    expect(motionUnitStatusOf(status, 'main.ts')).toEqual({
      isUpdating: true,
      mechanismIssue: { message: 'Coupling names joint "gone".' },
    });
    expect(motionUnitStatusOf(status, 'other.ts')).toEqual({ isUpdating: false, mechanismIssue: undefined });
    expect(motionUnitStatusOf(undefined, 'main.ts')).toEqual({ isUpdating: false, mechanismIssue: undefined });
    expect(motionUnitStatusOf({ 'main.ts': { building: false, issues: [] } }, 'main.ts')).toEqual({
      isUpdating: false,
      mechanismIssue: undefined,
    });
  });
});
