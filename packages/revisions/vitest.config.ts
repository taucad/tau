import { testReporters, testRetry } from '@taucad/vitest-ci';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: [
      /*
       * The filesystem's trust test support (STO-25 E1b-3's wiring test): its own modules, so the table, seam and rule
       * a test binds are the ones the authority uses. Not a published surface.
       */
      {
        find: /^#filesystem-testing\/trust-rows\.js$/u,
        replacement: resolve(import.meta.dirname, '../filesystem/src/testing/trust-rows.ts'),
      },
      {
        find: /^#filesystem-testing\/canary\.js$/u,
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
