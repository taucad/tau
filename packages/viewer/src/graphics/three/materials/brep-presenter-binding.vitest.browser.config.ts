import { mergeConfig } from 'vitest/config';
// oxlint-disable-next-line eslint/no-restricted-imports -- Config composition before aliases are installed; not product code.
import viewer from '../viewer-resize.vitest.browser.config.js';

/*
 * The BRep table presenter's binding test (W40, first step) on its own, with the viewer-resize harness unchanged
 * (Chromium launch, TAU_E2E_WEBGPU_PROFILE, 60 s default test timeout). Run it under the software profile:
 * `TAU_E2E_WEBGPU_PROFILE=software vitest run --config <this file>` from the project root. With
 * BREP_BINDING_EVIDENCE=1 the rows also write their counts and the generated WGSL to
 * out/test-results/vitest-browser/brep-presenter-binding/binding.json.
 */
export default mergeConfig(
  { ...viewer, test: { ...viewer.test, include: [] } },
  {
    cacheDir: '../../node_modules/.cache/viewer-brep-binding-browser',
    test: {
      include: ['src/graphics/three/materials/brep-presenter-binding.browser.test.ts'],
      provide: { brepBindingEvidence: process.env['BREP_BINDING_EVIDENCE'] === '1' },
      testTimeout: 120_000,
      browser: {
        screenshotDirectory: '../../out/test-results/vitest-browser/brep-presenter-binding',
      },
    },
  },
);
