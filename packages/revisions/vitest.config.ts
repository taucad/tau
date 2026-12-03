import { testReporters, testRetry } from '@taucad/vitest-ci';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: [
      /*
       * The filesystem's trust test support (STO-25 E1b-3's wiring test): its own modules, so the table, seam and rule
       * a test binds are the ones the authority uses. Not a published surface. A bare name, not a `#` alias: a `#` path
       * would rewrite the `#` imports of every workspace package compiled from source (validate-tsgo-runtime-references),
       * as libs/tau-examples' `libcascade` does it.
       */
      {
        find: /^filesystem-testing\/trust-rows$/u,
        replacement: resolve(import.meta.dirname, '../filesystem/src/testing/trust-rows.ts'),
      },
      {
        find: /^filesystem-testing\/canary$/u,
        replacement: resolve(import.meta.dirname, '../filesystem/src/backend/canary.ts'),
      },
    ],
  },
  test: {
    environment: 'node',
    typecheck: {
      enabled: true,
      include: ['**/*.test-d.ts'],
      tsconfig: './tsconfig.spec.json',
      ignoreSourceErrors: true,
    },
    /* Testing policy § 17.2: a failing test prints its `expect.poll`, `vi.waitFor` and `vi.waitUntil` steps as a
     * timeline. Steps of passing tests are dropped. */
    experimental: { traceTimeline: true },
    /* Fakes `node:timers` and `node:timers/promises` too (Vitest 6's default): code under test here imports them. */
    fakeTimers: { fakeNodeBuiltins: true },
    reporters: testReporters('verbose'),
    retry: testRetry(),
    coverage: {
      provider: 'v8',
      reportsDirectory: '../../out/reports/coverage/packages/revisions',
      include: ['src/**/*'],
      exclude: ['src/**/*.{test,spec,test-d}.ts'],
    },
  },
});
