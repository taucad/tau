import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';
import { tauRuntime } from '@taucad/runtime/vite';

/**
 * Real-browser run of the Print pane for the reviewed-styling screenshots
 * (desktop and 320 px, light and dark). Mirrors `app/workers/agent-host.vitest.browser.config.ts`.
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
    include: [
      'app/routes/w.$workspace.$project/chat-print.browser.test.tsx',
      'app/components/select-alignment.browser.test.tsx',
      'app/components/open-trigger-context.browser.test.tsx',
      'app/components/publish/share-pane-scroll.browser.test.tsx',
      'app/components/machines/machines.browser.test.tsx',
      'app/components/settings/general-settings.browser.test.tsx',
    ],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      screenshotDirectory: fileURLToPath(
        new URL('../../../../../out/research/global-machines/implementation/browser/failures', import.meta.url),
      ),
      headless: true,
      provider: playwright({ launchOptions: { channel: 'chromium' } }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
