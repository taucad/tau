import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import type { CDPSession } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';
import type { BrowserCommandContext } from 'vitest/node';

const emulationSessions = new WeakMap<BrowserCommandContext['page'], CDPSession>();

/** Real Chromium computed styles of the Parameters theme's selector-driven rules. */
export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  plugins: [tailwindcss()],
  server: {
    host: '127.0.0.1',
    fs: { allow: [fileURLToPath(new URL('../../../..', import.meta.url))] },
  },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['src/parameters/rjsf-theme.browser.test.tsx', 'src/parameters/parameter-marks.browser.test.tsx'],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: { channel: 'chromium' } }),
      commands: {
        /** A phone's coarse pointer, so `pointer-coarse:` and `(pointer: coarse)` apply. */
        async emulateCoarsePointer({ page, context }, coarse: boolean) {
          let session = emulationSessions.get(page);
          if (!session) {
            session = await context.newCDPSession(page);
            emulationSessions.set(page, session);
          }
          await session.send('Emulation.setTouchEmulationEnabled', { enabled: coarse, maxTouchPoints: 1 });
        },
      },
      instances: [{ browser: 'chromium' }],
    },
  },
});
