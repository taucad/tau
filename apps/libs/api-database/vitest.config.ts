import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

/*
 * The API test environment: `apps/libs/api-core/.env.test` fills the variables
 * `getEnvironment()` requires with test placeholders. Values already in the
 * environment (CI's service URLs) win, as they do for the `api` app.
 */
loadDotenv({ path: path.resolve(import.meta.dirname, '../api-core/.env.test') });

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/apps/libs/api-database',
  test: {
    globals: false,
    environment: 'node',
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.ts', 'src/**/*.spec.ts'],
    testTimeout: 120_000,
    typecheck: {
      enabled: true,
      include: ['**/*.test-d.ts'],
      tsconfig: './tsconfig.spec.json',
      ignoreSourceErrors: true,
    },
    /* Fakes `node:timers` and `node:timers/promises` too (Vitest 6's default): code under test here imports them. */
    fakeTimers: { fakeNodeBuiltins: true },
    reporters: testReporters('default'),
    retry: testRetry(),
    coverage: {
      provider: 'v8',
      reportsDirectory: '../../../out/reports/coverage/apps/libs/api-database',
      include: ['src/**/*'],
      exclude: ['src/**/*.{test,spec,test-d}.ts'],
    },
  },
});
