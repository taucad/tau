import { fileURLToPath } from 'node:url';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';
import { tauRuntime } from '@taucad/runtime/vite';
// oxlint-disable-next-line eslint/no-restricted-imports -- Browser acceptance shares the application's native-module aliases.
import { uiResolveAlias } from '../../vite.config.js';

/**
 * The program lane of the table view against the real table worker, which Node has not: drags that run no kernel, and a
 * wrong program caught at release. `cad.machine.parameter-lane.test.ts` holds the rest with a stand-in for the worker.
 */
export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  define: { tauTelemetryHostCloudBuild: 'false' },
  plugins: [tauRuntime()],
  resolve: { alias: uiResolveAlias },
  server: {
    host: '127.0.0.1',
    fs: { allow: [fileURLToPath(new URL('../../../..', import.meta.url))] },
  },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['app/machines/parameter-lane.browser.test.ts'],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      // `PW_CHROMIUM` points at a preinstalled browser where the pinned one is absent.
      provider: playwright({
        launchOptions: {
          channel: 'chromium',
          ...(process.env['PW_CHROMIUM'] === undefined ? {} : { executablePath: process.env['PW_CHROMIUM'] }),
        },
      }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
