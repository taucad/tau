import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import type { CDPSession } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';
import type { BrowserCommandContext } from 'vitest/node';
import { tauRuntime } from '@taucad/runtime/vite';
// oxlint-disable-next-line eslint/no-restricted-imports -- Browser acceptance shares the application's native-module aliases.
import { uiResolveAlias } from '../../vite.config.js';

const emulationSessions = new WeakMap<BrowserCommandContext['page'], CDPSession>();
/** The suites that call `subjectHasCoarsePointer`. */
const coarsePointerSuites = ['app/components/nav/sidebar-row.browser.test.tsx'];

/**
 * Real-browser computed-style characterization of the app's `:has()` sites (S1 of
 * `docs/research/app-styling-performance.md`): each test holds a site's look while its non-subject `:has()` rule
 * becomes a subject one, an owner's attribute or a small box's custom property (I7).
 */
export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  define: { tauTelemetryHostCloudBuild: 'false' },
  plugins: [tailwindcss(), tauRuntime()],
  resolve: { alias: uiResolveAlias },
  server: {
    host: '127.0.0.1',
    fs: { allow: [fileURLToPath(new URL('../../../..', import.meta.url))] },
  },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: [
      'app/components/nav/sidebar-row.browser.test.tsx',
      'app/components/settings/model-settings.browser.test.tsx',
      'app/components/settings/settings-header.browser.test.tsx',
      'app/components/ui/floating-panel.browser.test.tsx',
      'app/components/cookie-consent-banner.browser.test.tsx',
      'app/routes/w.$workspace.$project/viewer-wait-status.browser.test.tsx',
    ],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: { channel: 'chromium' } }),
      commands: {
        /** A phone's coarse pointer, so `pointer-coarse:` styles apply and `pointer-fine:` ones do not. */
        async subjectHasCoarsePointer({ page, context }, coarse: boolean) {
          let session = emulationSessions.get(page);
          if (!session) {
            session = await context.newCDPSession(page);
            emulationSessions.set(page, session);
          }
          await session.send('Emulation.setTouchEmulationEnabled', { enabled: coarse, maxTouchPoints: 1 });
        },
      },
      /* Turning Chromium's touch emulation back off leaves it with no fine pointer for the rest of the page's life, so
         the suite that emulates a coarse pointer runs in its own browser (as `packages/ui`'s browser suites do). */
      instances: [
        { browser: 'chromium', exclude: coarsePointerSuites },
        {
          browser: 'chromium',
          name: 'chromium-coarse',
          include: coarsePointerSuites,
          provider: playwright({ launchOptions: { channel: 'chromium' } }),
        },
      ],
    },
  },
});
