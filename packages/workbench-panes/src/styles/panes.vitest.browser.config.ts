import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

/** Real Chromium computed styles of the panes' selector-driven rules, under real Dockview layouts. */
export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  plugins: [tailwindcss()],
  resolve: {
    // The viewer's JST board drawing, shared without copying 800 kB into this package.
    alias: [
      {
        find: /^viewer-fixtures\//u,
        replacement: fileURLToPath(new URL('../../../viewer/src/graphics/svg/fixtures/', import.meta.url)),
      },
    ],
  },
  server: {
    host: '127.0.0.1',
    fs: { allow: [fileURLToPath(new URL('../../../..', import.meta.url))] },
  },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: [
      'src/motion/motion-pane.browser.test.tsx',
      'src/paneview/dockview-theme.browser.test.tsx',
      'src/paneview/paneview.browser.test.tsx',
      'src/model/board-inspect.browser.test.tsx',
      'src/shell/board-markers.browser.test.tsx',
    ],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: { channel: 'chromium' } }),
      commands: {
        // Drives the real mouse; `move` takes a point in the test page's CSS pixels.
        async boardMouse(
          { page, frame },
          action: 'move' | 'down' | 'up',
          options: { x?: number; y?: number; button?: 'left' | 'right' } = {},
        ) {
          if (action === 'move') {
            const testFrame = await frame();
            const frameElement = await testFrame.frameElement();
            const offset = await frameElement.boundingBox();
            const dimensions = await testFrame.evaluate(() => ({ width: innerWidth, height: innerHeight }));
            await page.mouse.move(
              (offset?.x ?? 0) + ((options.x ?? 0) * (offset?.width ?? dimensions.width)) / dimensions.width,
              (offset?.y ?? 0) + ((options.y ?? 0) * (offset?.height ?? dimensions.height)) / dimensions.height,
            );
          } else {
            await page.mouse[action]({ button: options.button ?? 'left' });
          }
        },
      },
      instances: [{ browser: 'chromium' }],
    },
  },
});
