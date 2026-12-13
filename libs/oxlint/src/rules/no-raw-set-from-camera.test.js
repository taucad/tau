import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noRawSetFromCameraRule } from './no-raw-set-from-camera.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

describe('no-raw-set-from-camera', () => {
  it('reports raw setFromCamera calls and accepts the helper', () => {
    ruleTester.run('no-raw-set-from-camera', noRawSetFromCameraRule, {
      valid: [
        {
          name: 'the helper',
          code: 'setRaycasterFromCamera(raycaster, pointer, camera);',
        },
        {
          name: 'the helper module itself',
          code: 'raycaster.setFromCamera(coords, camera);',
          filename: '/repo/packages/viewer/src/graphics/three/utils/raycaster-from-camera.ts',
        },
        {
          name: 'a test comparing against three',
          code: 'raycaster.setFromCamera(coords, camera);',
          filename: '/repo/packages/viewer/src/graphics/three/utils/raycaster-from-camera.test.ts',
        },
        {
          name: 'a property read, not a call',
          code: 'const method = raycaster.setFromCamera;',
        },
        { name: 'another method', code: 'raycaster.set(origin, direction);' },
      ],
      invalid: [
        {
          name: 'a raycaster member call',
          code: 'scratch.raycaster.setFromCamera(scratch.ndc, camera);',
          filename: '/repo/packages/viewer/src/graphics/three/controls/camera-wheel-router.ts',
          errors: [{ messageId: 'violation' }],
        },
        {
          name: 'a local raycaster',
          code: 'raycaster.setFromCamera(pointer, camera);',
          errors: [{ messageId: 'violation' }],
        },
        {
          name: 'optional chaining',
          code: 'raycaster?.setFromCamera(pointer, camera);',
          errors: [{ messageId: 'violation' }],
        },
      ],
    });
  });
});
