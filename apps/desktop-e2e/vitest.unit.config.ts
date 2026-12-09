import { resolve } from 'node:path';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

/**
 * Pure desktop harness checks that must never boot the API or Electron.
 *
 * `git-faults.test.ts` launches chromium, which is neither: the fault helper it
 * proves answers with `route.fulfill` before a request leaves the browser, so
 * the check needs no server at all — and needs `desktopE2EApiUrl` *not* to be
 * listening.
 */
export default defineConfig({
  root: import.meta.dirname,
  resolve: {
    alias: [
      {
        find: /^#support\/(.*)\.js$/u,
        replacement: `${resolve(import.meta.dirname, 'src/support')}/$1.ts`,
      },
    ],
  },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    environment: 'node',
    include: [
      'src/support/desktop-app.test.ts',
      'src/support/filesystem-projection-fixture.test.ts',
      'src/support/config.test.ts',
      'src/support/rendered-circle.test.ts',
      'src/support/gateway-fixture.test.ts',
      'src/support/tau-account.test.ts',
      'src/support/acp-evidence.test.ts',
      'src/support/acp-install.test.ts',
      'src/support/two-client/git-faults.test.ts',
      'scripts/qualification-cdp-ready.test.mts',
      'scripts/qualification-sandbox-records.test.mts',
    ],
  },
});
