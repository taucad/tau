import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';
import { tauRuntime } from '@taucad/runtime/vite';

/**
 * Real-browser computed-style characterization of the workspace frame's hand-overs (S1 of
 * `docs/research/app-styling-performance.md`): each frame part gives way to the same content states, in the same way,
 * whichever element its `:has()` sits on (I7).
 */
export default defineConfig({
  root: fileURLToPath(new URL('../../..', import.meta.url)),
  define: { tauTelemetryHostCloudBuild: 'false' },
  plugins: [tailwindcss(), tauRuntime()],
  server: {
    host: '127.0.0.1',
    fs: { allow: [fileURLToPath(new URL('../../../../..', import.meta.url))] },
  },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['app/routes/w.$workspace.$project/workspace-frame.browser.test.tsx'],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: { channel: 'chromium' } }),
      instances: [{ browser: 'chromium' }],
      // A mismatch's screenshot would land in the tree; the snapshot diff says what changed.
      screenshotFailures: false,
    },
  },
});
