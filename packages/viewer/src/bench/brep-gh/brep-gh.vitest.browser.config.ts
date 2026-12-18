import { playwright } from '@vitest/browser-playwright';
import { mergeConfig } from 'vitest/config';
// oxlint-disable-next-line eslint/no-restricted-imports -- Config composition before aliases are installed; not product code.
import viewer from '../../graphics/three/viewer-resize.vitest.browser.config.js';

declare module 'vitest' {
  /** The bench's run choices, from the environment (BREP_GH_CLASS, BREP_GH_ONLY, BREP_GH_FIXTURES). */
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Module augmentation needs an interface.
  export interface ProvidedContext {
    brepGhClass: string;
    brepGhOnly: string;
    brepGhFixtures: string;
  }
}

/*
 * The hardware bench kit of the BRep WGSL field rendering blueprint (W20, Gate GH), on the viewer-resize harness's
 * aliases and TAU_E2E_WEBGPU_PROFILE (`hardware` for the operator's session, `software` for the dry run on
 * SwiftShader). BREP_GH_CLASS names the device class (HC1 to HC4 on hardware, HC5 for the dry run; the bench refuses
 * to start without one); BREP_GH_ONLY and BREP_GH_FIXTURES narrow a run. The `bench:brep-gh` targets run it; no CI
 * lane does.
 */
const software = process.env['TAU_E2E_WEBGPU_PROFILE'] === 'software';
// BREP_GH_CHROMIUM: an operator-only override for another Chromium executable (a container whose installed build
// differs from Playwright's pin, or a Chrome with the machine's own GPU flags). It keeps the managed full-Chromium
// channel (new headless mode); Playwright launches the given executable in its place.
const chromium = process.env['BREP_GH_CHROMIUM'];

export default mergeConfig(
  {
    ...viewer,
    test: {
      ...viewer.test,
      include: [],
      browser: {
        ...viewer.test?.browser,
        locators: { exact: false },
        // BREP_GH_HEADED=1 opens a window: some drivers give headless Chromium no GPU.
        headless: process.env['BREP_GH_HEADED'] !== '1',
        provider: playwright({
          launchOptions: {
            channel: 'chromium',
            ...(chromium ? { executablePath: chromium } : {}),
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
        }),
        instances: [{ browser: 'chromium' }],
      },
    },
  },
  {
    cacheDir: '../../node_modules/.cache/viewer-brep-gh-browser',
    test: {
      // The checks (planted pixels, CPU intersections, the verdict's reading) run first and take a second.
      include: ['src/bench/brep-gh/brep-gh-checks.browser.test.ts', 'src/bench/brep-gh/brep-gh-bench.browser.test.ts'],
      provide: {
        brepGhClass: process.env['BREP_GH_CLASS'] ?? '',
        brepGhOnly: process.env['BREP_GH_ONLY'] ?? '',
        brepGhFixtures: process.env['BREP_GH_FIXTURES'] ?? '',
      },
      retry: 0,
      browser: {
        viewport: { width: 1280, height: 800 },
        screenshotDirectory: '../../out/test-results/vitest-browser/viewer-brep-gh',
      },
    },
  },
);
