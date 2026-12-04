import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: { host: '127.0.0.1' },
  /* The host's provider adapters load these lazily inside the worker. Left to discovery, Vite optimizes them mid-run and
   * reloads the page, which kills the tester iframe of whichever file is starting (Vitest 5 then reports it as never
   * ready). Pre-bundling them up front keeps the run on one dependency graph. */
  optimizeDeps: {
    include: [
      '@earendil-works/pi-ai/api/anthropic-messages.lazy',
      '@earendil-works/pi-ai/api/openai-completions.lazy',
      '@earendil-works/pi-ai/api/openai-responses.lazy',
      '@earendil-works/pi-ai/utils/hash',
      '@earendil-works/pi-telemetry',
    ],
  },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['src/**/*.browser.test.ts', 'src/harness/session.output-limit.test.ts'],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: { channel: 'chromium' } }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
