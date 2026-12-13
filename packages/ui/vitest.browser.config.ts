import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import type { CDPSession, Page } from 'playwright';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

const emulationSessions = new WeakMap<Page, CDPSession>();
/** The suites that call `emulateCoarsePointer`. */
const coarsePointerSuites = [
  'src/components/drawer-horizontal-lock.browser.test.tsx',
  'src/components/kit-touch.browser.test.tsx',
  'src/components/mobile-primitives.browser.test.tsx',
  'src/components/segmented.browser.test.tsx',
  'src/components/touch-rows.browser.test.tsx',
  'src/components/touch-tablet.browser.test.tsx',
];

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
        /** `prefers-reduced-motion: reduce`, so reduced-motion styles apply. */
        async emulateReducedMotion({ page }, reduce: boolean) {
          await page.emulateMedia({ reducedMotion: reduce ? 'reduce' : 'no-preference' });
        },
        /** Presses the primary button down on an element's centre and holds it, so the element matches `:active`. */
        async pressPointerOn({ page, iframe }, selector: string) {
          const box = await iframe.locator(selector).boundingBox();
          if (!box) {
            throw new Error(`No box to press for ${selector}`);
          }
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.down();
        },
        /**
         * A one-finger touch drag through Chromium's input pipeline, so the browser's own pan and scroll run as on a
         * phone: it starts at a point in an element's box (fractions of its width and height) and moves by `dx`, `dy`.
         */
        async touchDrag(
          { page, context, iframe },
          selector: string,
          drag: { readonly x?: number; readonly y?: number; readonly dx: number; readonly dy: number },
        ) {
          const box = await iframe.locator(selector).first().boundingBox();
          if (!box) {
            throw new Error(`No box to drag on for ${selector}`);
          }
          const session = await context.newCDPSession(page);
          const x = box.x + box.width * (drag.x ?? 0.5);
          const y = box.y + box.height * (drag.y ?? 0.5);
          const steps = 12;
          await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          for (let step = 1; step <= steps; step += 1) {
            // oxlint-disable-next-line no-await-in-loop -- touch moves must reach the browser in order, one at a time
            await session.send('Input.dispatchTouchEvent', {
              type: 'touchMove',
              touchPoints: [{ x: x + (drag.dx * step) / steps, y: y + (drag.dy * step) / steps }],
            });
            /* A frame between moves, as a finger gives, so the browser reads a pan rather than one jump. */
            // oxlint-disable-next-line no-await-in-loop -- the frame gap between moves is the point
            await page.waitForTimeout(16);
          }
          await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await session.detach();
        },
        /** Releases the primary button `pressPointerOn` holds. */
        async releasePointer({ page }) {
          await page.mouse.up();
        },
        /** `prefers-contrast: more`, so increased-contrast styles apply. */
        async emulateMoreContrast({ page }, more: boolean) {
          await page.emulateMedia({ contrast: more ? 'more' : 'no-preference' });
        },
      },
      /* Turning Chromium's touch emulation back off leaves it reporting `hover: none` and no fine pointer for the rest
         of the page's life, so a suite that emulates a coarse pointer runs in its own browser, and every other suite
         keeps the fine pointer its `hover:` styles need. */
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
