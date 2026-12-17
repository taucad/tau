import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';
import { tauRuntime } from '@taucad/runtime/vite';
// oxlint-disable-next-line eslint/no-restricted-imports -- Browser acceptance shares the application's native-module aliases.
import { uiResolveAlias } from '../../../vite.config.js';

/**
 * Real-browser run of the chat's pinned disclosure lines with the shipped styles, with review screenshots. Mirrors
 * `chat-turn-group.vitest.browser.config.ts`.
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
    include: ['app/routes/w.$workspace.$project/chat-pinned-lines.browser.test.tsx'],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      screenshotDirectory: fileURLToPath(
        new URL('../../../../../out/research/chat-pinned-lines/failures', import.meta.url),
      ),
      headless: true,
      viewport: { width: 420, height: 720 },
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
