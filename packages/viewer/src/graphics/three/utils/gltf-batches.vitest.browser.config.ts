import { fileURLToPath } from 'node:url';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

const webGpuProfile = process.env['TAU_E2E_WEBGPU_PROFILE'] ?? 'hardware';
if (webGpuProfile !== 'hardware' && webGpuProfile !== 'software') {
  throw new TypeError(`Unsupported TAU_E2E_WEBGPU_PROFILE: ${webGpuProfile}`);
}

/**
 * Native pixel, draw and buffer-lifetime qualification against the installed Three package, and the measurement
 * worker loaded through the bundler's `new Worker(new URL(…))` resolution.
 */
export default defineConfig({
  root: fileURLToPath(new URL('../../../../', import.meta.url)),
  cacheDir: '../../node_modules/.cache/gltf-batches-browser',
  resolve: { dedupe: ['three'] },
  optimizeDeps: {
    include: ['three', 'three/addons', 'three/webgpu', 'three/tsl', 'three-mesh-bvh'],
  },
  test: {
    provide: {
      webGpuProfile,
      pickingBenchmark: process.env['TAU_PICK_BENCHMARK'] ?? '',
      pickingFixture: fileURLToPath(
        new URL('../../../../../../out/render-calibration/fixtures/planetary-preview.glb', import.meta.url),
      ),
    },
    include: [
      'src/graphics/three/viewport-depth.browser.test.ts',
      'src/graphics/three/react/model-emphasis-overlay.browser.test.ts',
      'src/graphics/three/utils/gltf-surface-batches.browser.test.ts',
      'src/graphics/three/utils/gltf-edge-batches.browser.test.ts',
      'src/graphics/three/materials/section-clip.browser.test.ts',
      'src/graphics/three/materials/gltf-edge-end-bleed.browser.test.ts',
      'src/graphics/three/materials/gltf-surface-depth-bias.browser.test.ts',
      'src/graphics/three/react/comment-pin-meshes.browser.test.ts',
      'src/graphics/three/utils/measurement-features-worker-client.browser.test.ts',
      'src/graphics/three/utils/bvh-worker-client.browser.test.ts',
      'src/graphics/three/utils/model-gpu-pick.browser.test.ts',
      'src/graphics/three/electrical-board-pick.browser.test.ts',
      'src/graphics/three/utils/model-gpu-pick-region.browser.test.ts',
      'src/graphics/three/utils/model-gpu-pick-benchmark.browser.test.ts',
      'src/graphics/three/utils/section-stencil-caps.browser.test.ts',
      'src/graphics/three/materials/gltf-vertex-surface.browser.test.ts',
    ],
    fileParallelism: false,
    reporters: testReporters('verbose'),
    retry: testRetry(),
    testTimeout: 120_000,
    browser: {
      locators: { exact: false },
      enabled: true,
      // Foreground picking measurements opt in with Vitest's --browser.headless=false.
      headless: true,
      screenshotDirectory: '../../out/test-results/gltf-batches-browser',
      provider: playwright({
        launchOptions: {
          channel: 'chromium',
          args:
            webGpuProfile === 'software'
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
    },
  },
});
