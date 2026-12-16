import { afterEach, describe, expect, it, vi } from 'vitest';
import { availableKernelConfigurations, routingKernelProfile } from '#constants/available-kernel-configurations.js';
import { picogkBrowserAssets } from '#runtime/picogk-browser-assets.js';
import { desktopBridge } from '@taucad/files-ui/filesystem/desktop-bridge';

vi.mock('#runtime/picogk-browser-assets.js', () => ({ picogkBrowserAssets: vi.fn() }));
vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({ desktopBridge: vi.fn() }));
afterEach(() => {
  vi.resetAllMocks();
});

describe('available kernel configurations', () => {
  it('should expose browser PicoGK only with a prepared bundle', () => {
    expect(availableKernelConfigurations().some(({ id }) => id === 'picogk')).toBe(false);
    vi.mocked(picogkBrowserAssets).mockReturnValue({ url: '/picogk/manifest.json', sha256: 'a'.repeat(64) });
    expect(availableKernelConfigurations().some(({ id }) => id === 'picogk')).toBe(true);
    expect(availableKernelConfigurations().some(({ id }) => id === 'build123d')).toBe(false);
  });

  it('should retain native host availability without browser preparation', () => {
    vi.mocked(desktopBridge, { partial: true }).mockReturnValue({ runtimeKernelIds: ['picogk', 'build123d'] });
    expect(availableKernelConfigurations().filter(({ id }) => ['picogk', 'build123d'].includes(id))).toHaveLength(2);
  });

  it('should offer WGSL in the browser and not on the desktop, whose runtime does not list it', () => {
    expect(availableKernelConfigurations().some(({ id }) => id === 'wgsl')).toBe(true);
    vi.mocked(desktopBridge, { partial: true }).mockReturnValue({ runtimeKernelIds: ['picogk'] });
    expect(availableKernelConfigurations().some(({ id }) => id === 'wgsl')).toBe(false);
  });

  it('should offer routing only kernels every entitlement fact allows', () => {
    vi.mocked(desktopBridge, { partial: true }).mockReturnValue({ runtimeKernelIds: ['build123d'] });
    const executable = availableKernelConfigurations().map(({ id }) => id);
    const closed = routingKernelProfile({ isPlanAllowed: () => true, isSupplierOpen: false }).available;
    expect(closed).toEqual(executable.filter((id) => id !== 'zoo'));
    expect(closed).toContain('build123d');
    expect(routingKernelProfile({ isPlanAllowed: () => true, isSupplierOpen: true }).available).toEqual(executable);
    /* An unresolved plan fails closed: the plan fact answers false for a gated kernel. */
    expect(routingKernelProfile({ isPlanAllowed: (id) => id !== 'zoo', isSupplierOpen: true }).available).not.toContain(
      'zoo',
    );
  });
});
