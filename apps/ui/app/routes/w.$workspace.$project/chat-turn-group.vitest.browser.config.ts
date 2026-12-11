import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';
import { tauRuntime } from '@taucad/runtime/vite';
// oxlint-disable-next-line eslint/no-restricted-imports -- Browser acceptance shares the application's native-module aliases.
import { uiResolveAlias } from '../../../vite.config.js';

/**
 * Real-browser run of the transcript's turn rhythm with the shipped styles: the space between every two neighbouring
 * messages on a phone under a coarse pointer and on desktop, with review screenshots. Mirrors
 * `chat-activity-feed.vitest.browser.config.ts`.
 */
export default defineConfig({
  root: fileURLToPath(new URL('../../..', import.meta.url)),
  define: { tauTelemetryHostCloudBuild: 'false' },
  plugins: [tailwindcss(), tauRuntime()],
  resolve: { alias: uiResolveAlias },
  server: {
    host: '127.0.0.1',
    fs: { allow: [fileURLToPath(new URL('../../../../..', import.meta.url))] },
  },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['app/routes/w.$workspace.$project/chat-turn-group.browser.test.tsx'],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      screenshotDirectory: fileURLToPath(
        new URL('../../../../../out/research/chat-turn-rhythm/browser/failures', import.meta.url),
      ),
      headless: true,
      viewport: { width: 1440, height: 900 },
      // Review screenshots at twice the CSS pixels; `PW_CHROMIUM` points at a preinstalled browser where the pinned one is absent.
      provider: playwright({
        launchOptions: {
          channel: 'chromium',
          ...(process.env['PW_CHROMIUM'] === undefined ? {} : { executablePath: process.env['PW_CHROMIUM'] }),
        },
        contextOptions: { deviceScaleFactor: 2 },
      }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
