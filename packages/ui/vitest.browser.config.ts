import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import type { CDPSession, Page } from 'playwright';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

const emulationSessions = new WeakMap<Page, CDPSession>();

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [tailwindcss()],
  server: { host: '127.0.0.1', fs: { allow: [fileURLToPath(new URL('../..', import.meta.url))] } },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['src/**/*.browser.test.tsx'],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright({
        launchOptions: { channel: 'chromium' },
        /* `clipboard.browser.test.tsx` reads back what a press copied. */
        contextOptions: { permissions: ['clipboard-read', 'clipboard-write'] },
      }),
      commands: {
        /** A phone's coarse pointer, so `pointer-coarse:` and `@media (pointer: coarse)` styles apply. */
        async emulateCoarsePointer({ page, context }, coarse: boolean) {
          let session = emulationSessions.get(page);
          if (!session) {
            session = await context.newCDPSession(page);
            emulationSessions.set(page, session);
          }
          await session.send('Emulation.setTouchEmulationEnabled', { enabled: coarse, maxTouchPoints: 1 });
        },
        /** `forced-colors: active`, so Windows High Contrast styles apply. */
        async emulateForcedColors({ page }, active: boolean) {
          await page.emulateMedia({ forcedColors: active ? 'active' : 'none' });
        },
        /** `prefers-contrast: more`, so increased-contrast styles apply. */
        async emulateMoreContrast({ page }, more: boolean) {
          await page.emulateMedia({ contrast: more ? 'more' : 'no-preference' });
        },
      },
      instances: [{ browser: 'chromium' }],
    },
  },
});
