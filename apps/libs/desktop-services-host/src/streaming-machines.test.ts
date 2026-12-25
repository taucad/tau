import { describe, expect, it } from 'vitest';
import { isStreamingMachines } from '#streaming-machines.js';

const machine = { hostId: 'host-1', machineId: 'workshop-printer', name: 'Workshop printer' };

describe('isStreamingMachines', () => {
  it('should accept the machines a services host reports, none included', () => {
    expect(isStreamingMachines([])).toBe(true);
    expect(isStreamingMachines([machine, { ...machine, machineId: 'mill' }])).toBe(true);
  });

  it.each([
    ['no list', undefined],
    ['an entry that is no machine', [machine, 'mill']],
    ['an empty host id', [{ ...machine, hostId: '' }]],
    ['an empty machine id', [{ ...machine, machineId: '' }]],
    ['a missing name', [{ hostId: 'host-1', machineId: 'mill' }]],
  ])('should refuse %s, so it never reads as no machine', (_case, value) => {
    expect(isStreamingMachines(value)).toBe(false);
  });
});
