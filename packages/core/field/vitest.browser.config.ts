import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

// Headless Chromium: WebGL2 through ANGLE on SwiftShader, and WebGPU through Dawn on SwiftShader, so the WebGL2
// sampler is compared with the WebGPU sampler in one page. Neither is a real GPU driver.
export default defineConfig({
  server: { host: '127.0.0.1' },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['src/**/*.browser.test.ts'],
    testTimeout: 120_000,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright({
        launchOptions: {
          channel: 'chromium',
          args: ['--enable-unsafe-webgpu'],
        },
      }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
