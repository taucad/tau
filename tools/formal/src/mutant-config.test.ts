import type { ViteUserConfig } from 'vitest/config';
import { describe, expect, it } from 'vitest';
import { mutantConfig } from '#mutant-config.js';

const options = {
  root: '/repo/packages/host',
  cacheDir: '/repo/node_modules/.cache/formal/mutant-M1-x/vite',
  test: 'src/log/log.test.ts',
  alias: {
    find: /^#log\/log\.js$/,
    replacement: '/repo/node_modules/.cache/formal/mutant-M1-x/log.ts',
  },
};

const env = { command: 'serve', mode: 'test' } as const;

/** A package config as the CI test lane runs it: worker flags, fake timers, a retry, CI reporters, type tests. */
const packageConfig = {
  resolve: { alias: { '@fixtures': '/repo/fixtures' } },
  test: {
    environment: 'node',
    execArgv: ['--expose-gc'],
    pool: 'forks',
    include: ['src/**/*.test.ts'],
    fakeTimers: { fakeNodeBuiltins: true },
    testTimeout: 20_000,
    retry: 1,
    reporters: ['verbose', 'github-actions'],
    typecheck: { enabled: true, include: ['**/*.test-d.ts'] },
  },
} satisfies ViteUserConfig;

describe('mutantConfig', () => {
  it('should keep the package settings a test observes and run only the mutant’s test through its alias', async () => {
    const config = await mutantConfig(packageConfig, options)(env);

    expect(config.root).toBe(options.root);
    expect(config.cacheDir).toBe(options.cacheDir);
    expect(config.resolve?.alias).toEqual([options.alias, { find: '@fixtures', replacement: '/repo/fixtures' }]);
    expect(config.test).toMatchObject({
      environment: 'node',
      execArgv: ['--expose-gc'],
      pool: 'forks',
      fakeTimers: { fakeNodeBuiltins: true },
      testTimeout: 20_000,
      include: [options.test],
    });
  });

  it('should turn off retries, CI reporters and type tests, which would change a verdict', async () => {
    const config = await mutantConfig(packageConfig, options)(env);

    expect(config.test).toMatchObject({
      retry: 0,
      reporters: ['default'],
      typecheck: { enabled: false, include: ['**/*.test-d.ts'] },
    });
  });

  it('should merge a package config given as a function of the config env', async () => {
    const config = await mutantConfig(async () => packageConfig, options)(env);

    expect(config.test).toMatchObject({
      execArgv: ['--expose-gc'],
      retry: 0,
      include: [options.test],
    });
  });
});
