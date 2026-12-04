import { afterEach, describe, expect, it, vi } from 'vitest';
import { machinesOffMessage } from '#components/machines/machines-off-message.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('machinesOffMessage', () => {
  it('points the desktop app to its Experimental setting', () => {
    vi.stubEnv('TAU_TARGET', 'desktop');
    expect(machinesOffMessage()).toBe('Machines are off. Turn them on in Settings → Experimental.');
  });

  it('names the desktop app on the web, which has no Machines setting', () => {
    expect(machinesOffMessage()).toBe('Machines are available in the Tau desktop app.');
  });
});
