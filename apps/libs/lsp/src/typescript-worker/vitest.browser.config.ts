import { fileURLToPath } from 'node:url';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('../../../../..', import.meta.url)),
  cacheDir: 'node_modules/.cache/typescript-worker-browser',
  server: { fs: { allow: [fileURLToPath(new URL('../../../../..', import.meta.url))] } },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['apps/libs/lsp/src/typescript-worker/typescript-worker.browser.test.ts'],
    testTimeout: 30_000,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      screenshotDirectory: fileURLToPath(new URL('../../../../../out/test-results/typescript-worker', import.meta.url)),
      provider: playwright({ launchOptions: { channel: 'chromium' } }),
      instances: [{ browser: 'chromium' }],
    },
  },
});

// Browser lane proof run; reverted before merge.
