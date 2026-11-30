import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('../../..', import.meta.url)),
  define: { tauTelemetryHostCloudBuild: 'false' },
  plugins: [tailwindcss()],
  cacheDir: '../../node_modules/.cache/viewer-resize-browser',
  resolve: { dedupe: ['react', 'react-dom', 'three'] },
  optimizeDeps: {
    include: [
      '@testing-library/react',
      '@react-three/fiber',
      'xstate',
      'react',
      'react-dom',
      'react-dom/client',
      'dockview-react',
      'allotment',
      'three',
      'three/webgpu',
    ],
  },
  server: {
    host: '127.0.0.1',
    fs: {
      allow: [fileURLToPath(new URL('../../../../..', import.meta.url))],
    },
  },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    provide: { webGpuProfile: process.env['TAU_E2E_WEBGPU_PROFILE'] === 'software' ? 'software' : 'hardware' },
    include: ['app/components/geometry/viewer-resize.browser.test.tsx'],
    testTimeout: 60_000,
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright({
        launchOptions: {
          channel: 'chromium',
          args:
            process.env['TAU_E2E_WEBGPU_PROFILE'] === 'software'
              ? [
                  '--enable-unsafe-webgpu',
                  '--use-webgpu-adapter=swiftshader',
                  '--use-angle=swiftshader',
                  '--enable-features=Vulkan',
                  '--use-vulkan=swiftshader',
                ]
              : ['--enable-unsafe-webgpu'],
        },
      }),
      instances: [{ browser: 'chromium' }],
      screenshotDirectory: '../../out/test-results/vitest-browser/viewer-resize',
      commands: {
        async recordViewerResize(_context, backend: string, evidence: string) {
          if (backend !== 'webgl' && backend !== 'webgpu') {
            throw new Error('Unknown backend');
          }
          const directory = new URL('../../../../../out/test-results/vitest-browser/viewer-resize/', import.meta.url);
          await mkdir(directory, { recursive: true });
          await writeFile(new URL(`${backend}.json`, directory), evidence);
        },
      },
    },
  },
});
