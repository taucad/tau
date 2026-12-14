// SPIKE(wgsl-field): disposable Vitest Browser config for spikes S-02, S-03 and S-08 of
// docs/research/wgsl-kernel-gpu-render-output-blueprint.md. Not wired into any Nx target.
import { playwright } from '@vitest/browser-playwright';
// oxlint-disable-next-line eslint/no-restricted-imports -- Config composition before aliases are installed; not product code.
import viewer from './viewer-resize.vitest.browser.config.js';

/*
 * The viewer-resize harness (Chromium, TAU_E2E_WEBGPU_PROFILE) with only the field presenter spike suites.
 * TAU_SPIKE_CHROMIUM names a Chromium executable when the workspace's Playwright revision is not installed.
 * TAU_SPIKE_INCLUDE narrows the suites (comma separated substrings).
 */
const executablePath = process.env['TAU_SPIKE_CHROMIUM'];
const only = (process.env['TAU_SPIKE_INCLUDE'] ?? '').split(',').filter(Boolean);
const suites = [
  'src/graphics/three/field-presenter-compile.spike.browser.test.ts',
  'src/graphics/three/field-presenter.spike.browser.test.ts',
  'src/graphics/three/field-presenter-uniforms.spike.browser.test.ts',
  'src/graphics/three/field-presenter-pick-section.spike.browser.test.ts',
].filter((suite) => only.length === 0 || only.some((name) => suite.includes(name)));

const software = (process.env['TAU_E2E_WEBGPU_PROFILE'] ?? 'hardware') === 'software';
const provider = playwright({
  launchOptions: {
    ...(executablePath ? { executablePath } : { channel: 'chromium' }),
    args: software
      ? [
          '--enable-unsafe-webgpu',
          '--use-webgpu-adapter=swiftshader',
          '--use-angle=swiftshader',
          '--enable-features=Vulkan',
          '--use-vulkan=swiftshader',
        ]
      : ['--enable-unsafe-webgpu'],
  },
});

export default {
  ...viewer,
  optimizeDeps: {
    ...viewer.optimizeDeps,
    include: [
      ...(viewer.optimizeDeps?.include ?? []),
      'three/tsl',
      'three/addons/environments/RoomEnvironment.js',
      'three/addons/objects/MarchingCubes.js',
    ],
  },
  test: {
    ...viewer.test,
    include: suites,
    testTimeout: 600_000,
    hookTimeout: 600_000,
    retry: 0,
    browser: {
      ...viewer.test?.browser,
      provider,
      screenshotDirectory: '../../out/test-results/vitest-browser/field-presenter-spike',
    },
  },
};
