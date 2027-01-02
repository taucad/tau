import { mergeConfig } from 'vitest/config';
// oxlint-disable-next-line eslint/no-restricted-imports -- Config composition before aliases are installed; not product code.
import viewer from '../viewer-resize.vitest.browser.config.js';

/*
 * The field presenter, harness, grazing and trace rows and the field render bench on their own, with the viewer-resize
 * harness unchanged (Chromium launch, TAU_E2E_WEBGPU_PROFILE, 60 s default test timeout). The `verify-browser` target runs it under the software
 * profile (SwiftShader WebGPU), and the `ci:browser` lane runs that target on a pull request that touches this project
 * and in the merge queue when it is affected, so a regression in the field trace no longer merges on green (stage 1
 * acceptance review, bug B2). viewer-resize.vitest.browser.config.ts leaves these files out.
 */
export default mergeConfig(
  { ...viewer, test: { ...viewer.test, include: [] } },
  {
    cacheDir: '../../node_modules/.cache/viewer-field-browser',
    // Named up front: a dependency found mid-run reloads the page under the tests.
    optimizeDeps: { include: ['react/jsx-dev-runtime', 'three/addons/utils/BufferGeometryUtils.js'] },
    test: {
      include: [
        'src/graphics/three/materials/field-presenter.browser.test.ts',
        'src/graphics/three/materials/field-harness.browser.test.ts',
        'src/graphics/three/materials/field-grazing.browser.test.ts',
        'src/graphics/three/materials/field-trace.browser.test.ts',
        'src/graphics/three/materials/field-cone.browser.test.ts',
        'src/graphics/three/materials/field-ground.browser.test.ts',
        'src/graphics/three/materials/field-unfilterable.browser.test.ts',
        'src/graphics/three/materials/field-small-target.browser.test.ts',
        // Fields against glTF meshes of the same shape, through the viewer's own section components.
        'src/graphics/three/react/section-field-parity.browser.test.tsx',
        // The viewer's shadow component over a field: its own march, and never a stale one.
        'src/graphics/three/react/ground-shadow-field.browser.test.tsx',
        'src/graphics/three/field-bench.browser.test.ts',
        // The BRep table presenter's acceptance rows (BRep WGSL blueprint, W40: A1, A2, A3 on the analytic tables).
        'src/graphics/three/materials/brep-table-presenter.browser.test.ts',
        // The table view against the mesh view in the production viewer (W42: A3 on hover, A4, A5).
        'src/graphics/three/react/brep-table-interaction.browser.test.tsx',
        // Its joints against the mesh view's (W42).
        'src/graphics/three/react/brep-table-mechanism.browser.test.tsx',
        // Its sections (A3, A6), and a table in place of another in one renderer: a CI shard of their own.
        'src/graphics/three/react/brep-table-section.browser.test.tsx',
        'src/graphics/three/react/brep-table-replacement.browser.test.tsx',
      ],
      provide: {
        brepPresenterEvidence: process.env['BREP_PRESENTER_EVIDENCE'] === '1',
      },
      browser: {
        screenshotDirectory: '../../out/test-results/vitest-browser/viewer-field',
      },
    },
  },
);
