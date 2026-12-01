import { expectTypeOf, test } from 'vitest';
import type { OrthographicCamera, PerspectiveCamera } from 'three';
import { createThreeCameraRig } from '#camera.js';

test('camera types', () => {
  expectTypeOf(createThreeCameraRig).returns.toHaveProperty('activeCamera');
  expectTypeOf(createThreeCameraRig).returns.toHaveProperty('setClipPlanes');
  expectTypeOf(createThreeCameraRig).returns.toHaveProperty('dispose');
  expectTypeOf(createThreeCameraRig).returns.toHaveProperty('perspectiveCamera').toEqualTypeOf<PerspectiveCamera>();
  expectTypeOf(createThreeCameraRig).returns.toHaveProperty('orthographicCamera').toEqualTypeOf<OrthographicCamera>();
});
