import { resolve } from 'node:path';

import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    tauBundlerReportPath: JSON.stringify(
      resolve(
        import.meta.dirname,
        '../../../out/reports/runtime-telemetry/bundler-core-parity/browser-compiler-rolldown.json',
      ),
    ),
  },
  optimizeDeps: {
    include: [
      '@gltf-transform/core',
      '@gltf-transform/extensions',
      '@gltf-transform/functions',
      'cdn-resolve',
      'culori',
      'deepmerge',
      'es-module-lexer',
      'esbuild-wasm',
      'replicad',
      'source-map-js',
      'uint8array-extras',
    ],
    noDiscovery: true,
  },
  server: {
    headers: {
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['src/bundler-engine.benchmark.test.ts'],
    testTimeout: 900_000,
    fileParallelism: false,
    // Artifact requirement: the benchmark writes its structured report through Vitest Browser Mode.
    api: { allowWrite: true },
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright({ actionTimeout: 120_000, launchOptions: { channel: 'chromium' } }),
      instances: [{ browser: 'chromium', name: 'rolldown-benchmark-isolated' }],
    },
  },
});
