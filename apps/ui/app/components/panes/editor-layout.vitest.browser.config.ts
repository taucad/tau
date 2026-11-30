import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

/** Layout acceptance uses the actual pane engines and browser rendering pipeline. */
export default defineConfig({
  root: fileURLToPath(new URL('../../..', import.meta.url)),
  define: { tauTelemetryHostCloudBuild: 'false' },
  plugins: [tailwindcss()],
  server: {
    host: '127.0.0.1',
    fs: { allow: [fileURLToPath(new URL('../../../../..', import.meta.url))] },
  },
  optimizeDeps: { entries: ['app/components/panes/editor-layout.browser.test.tsx'] },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['app/components/panes/editor-layout.browser.test.tsx'],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      screenshotDirectory: '../../out/test-results/editor-layout',
      provider: playwright({ launchOptions: { channel: 'chromium' } }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
