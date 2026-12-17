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
 * The hardware bench kit of the BRep WGSL field rendering blueprint (W20, Gate GH), on the viewer-resize harness
 * (Chromium launch and TAU_E2E_WEBGPU_PROFILE: `hardware` for the operator's session, `software` for the dry run on
 * SwiftShader). BREP_GH_CLASS names the device class (HC1 to HC5); BREP_GH_ONLY and BREP_GH_FIXTURES narrow a run.
 * The `bench:brep-gh` targets run it; no CI lane does.
 */
const software = process.env['TAU_E2E_WEBGPU_PROFILE'] === 'software';
// BREP_GH_CHROMIUM: a Chromium other than the one Playwright pins (a container whose installed build differs, or a
// Chrome with the operator's GPU flags). BREP_GH_HEADED=1 opens a window: some drivers give headless Chromium no GPU.
const chromium = process.env['BREP_GH_CHROMIUM'];
const browser = viewer.test?.browser;

export default mergeConfig(
  {
    ...viewer,
    test: {
      ...viewer.test,
      include: [],
      browser: {
        ...browser,
        headless: process.env['BREP_GH_HEADED'] !== '1',
        provider: chromium
          ? playwright({
              launchOptions: {
                executablePath: chromium,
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
            })
          : browser?.provider,
      },
    },
  },
  {
    cacheDir: '../../node_modules/.cache/viewer-brep-gh-browser',
    test: {
      include: ['src/bench/brep-gh/brep-gh-bench.browser.test.ts'],
      provide: {
        brepGhClass: process.env['BREP_GH_CLASS'] ?? 'unspecified',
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
