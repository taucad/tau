import { nativeDeploymentOf } from '@taucad/native-process-core/adopter';
import { describe, expect, it } from 'vitest';

import { plugin, omega, omegaNative } from '#index.js';

// A closure holding exactly the launch set, which the deployment maps to the options of an explicit `closure`.
const closureOptions = omegaNative.optionsFromClosure({
  package: '@taucad/omega',
  dependency: 'engine',
  root: '/store/closures/sha256/fixture',
  closureIntegrity: 'sha256-AAAA',
  files: omegaNative.launchSet([]).map((path) => ({ path, byteLength: 1, sha256: '0'.repeat(64), mode: 0o644 })),
});

describe('@taucad/omega', () => {
  it('binds the mechanical plugin alias to the package-named factory', () => {
    expect(omega).toBe(plugin);
  });

  it('exports the named plugin', async () => {
    const { plugin: importedPlugin } = await import('#index.js');
    expect(importedPlugin).toBe(plugin);
    const { capabilities } = plugin({ kernels: { default: { closure: closureOptions } } });
    expect(capabilities.kernels.map(({ id }) => id)).toEqual(['omega']);
    expect(capabilities.middleware.map(({ id }) => id)).toEqual([]);
    expect(capabilities.bundlers.map(({ id }) => id)).toEqual([]);
    expect(capabilities.transcoders.map(({ id }) => id)).toEqual([]);
    expect(capabilities.jobs.map(({ id }) => id)).toEqual([]);
    expect(capabilities.machines.map(({ id }) => id)).toEqual([]);
  });

  it('maps a closure holding its launch set to options its deployment accepts', () => {
    expect(omegaNative.package).toBe('@taucad/omega');
    expect(omegaNative.optionsSchema.safeParse(closureOptions).error).toBeUndefined();
  });

  it('carries its deployment on every kernel registration, so listing the plugin is the whole integration', () => {
    const { capabilities } = plugin();
    expect(capabilities.kernels.map((kernel) => nativeDeploymentOf(kernel))).toEqual([omegaNative]);
  });
});
