import { describe, expect, it } from 'vitest';
import { machinesOffMessage } from '#constants/machines-feature.constants.js';

describe('machinesOffMessage', () => {
  it('points the desktop app to its Experimental setting', () => {
    expect(machinesOffMessage(true)).toBe('Machines are off. Turn them on in Settings → Experimental.');
  });

  it('names the desktop app elsewhere, which has no Machines setting', () => {
    expect(machinesOffMessage(false)).toBe('Machines are available in the Tau desktop app.');
  });
});
