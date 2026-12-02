import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';
import { tauRuntime } from '@taucad/runtime/vite';

/** Real Dockview header and viewer bar acceptance at the ruled viewer widths. */
export default defineConfig({
  root: fileURLToPath(new URL('../../..', import.meta.url)),
  define: { tauTelemetryHostCloudBuild: 'false' },
  plugins: [tailwindcss(), tauRuntime()],
  optimizeDeps: {
    include: [
      'class-variance-authority',
      'cmdk',
      'dockview-react',
      'lucide-react',
      'radix-ui',
      'react-virtuoso',
      'vaul',
    ],
  },
  server: {
    host: '127.0.0.1',
    port: 5197,
    fs: { allow: [fileURLToPath(new URL('../../../../..', import.meta.url))] },
  },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: [
      'app/routes/w.$workspace.$project/chat-viewer.browser.test.tsx',
      'app/routes/w.$workspace.$project/chat-viewer-controls.browser.test.tsx',
    ],
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      screenshotDirectory: '../../out/tscircuit-closeout/browser-failures',
      provider: playwright({ launchOptions: { channel: 'chromium' } }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
