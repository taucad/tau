import { describe, expect, it } from 'vitest';
import { Matrix4, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import {
  createFieldTraceKey,
  fieldTraceRectangle,
  isSameFieldTraceKey,
  writeFieldTraceKey,
} from '#graphics/three/materials/field-frame.js';

const boxCorners = (min: readonly number[], max: readonly number[]): Vector3[] =>
  [min[2]!, max[2]!].flatMap((z) =>
    [min[1]!, max[1]!].flatMap((y) => [min[0]!, max[0]!].map((x) => new Vector3(x, y, z))),
  );

const viewProjectionOf = (camera: PerspectiveCamera | OrthographicCamera): Matrix4 => {
  camera.updateMatrixWorld(true);
  return new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
};

describe('fieldTraceRectangle', () => {
  it('should cover the projected box, grown by one pixel, top row first', () => {
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.set(0, 0, 5);
    const rectangle = fieldTraceRectangle(boxCorners([-0.5, 0, -0.5], [0, 0.5, 0.5]), viewProjectionOf(camera), {
      width: 100,
      height: 100,
    });
    // X from -0.5 to 0 is pixels 25 to 50; y from 0 to 0.5 (up) is rows 25 to 50 from the top.
    expect(rectangle).toEqual({ x: 24, y: 24, width: 27, height: 27 });
  });

  it('should take the whole target when a corner lies behind the eye', () => {
    const camera = new PerspectiveCamera(60, 1, 0.1, 10);
    camera.position.set(0, 0, 0);
    const rectangle = fieldTraceRectangle(boxCorners([-1, -1, -1], [1, 1, 1]), viewProjectionOf(camera), {
      width: 64,
      height: 48,
    });
    expect(rectangle).toEqual({ x: 0, y: 0, width: 64, height: 48 });
  });

  it('should be empty for a box off screen', () => {
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.set(0, 0, 5);
    const rectangle = fieldTraceRectangle(boxCorners([5, 5, -1], [6, 6, 1]), viewProjectionOf(camera), {
      width: 64,
      height: 64,
    });
    expect(rectangle.width * rectangle.height).toBe(0);
  });
});

describe('the field trace key', () => {
  const state = (revision: number) => {
    const camera = new PerspectiveCamera(45, 1.5, 0.1, 10);
    camera.position.set(1, 2, 3);
    camera.updateMatrixWorld(true);
    return {
      camera,
      width: 300,
      height: 200,
      scale: 1,
      revision,
      rectangle: { x: 1, y: 2, width: 30, height: 40 },
    };
  };

  it('should equal the key of the same state, and differ for another revision', () => {
    const a = writeFieldTraceKey(createFieldTraceKey(), state(4));
    expect(isSameFieldTraceKey(a, writeFieldTraceKey(createFieldTraceKey(), state(4)))).toBe(true);
    expect(isSameFieldTraceKey(a, writeFieldTraceKey(createFieldTraceKey(), state(5)))).toBe(false);
  });

  it('should equal no key before the first trace', () => {
    const empty = createFieldTraceKey();
    expect(isSameFieldTraceKey(empty, createFieldTraceKey())).toBe(false);
  });
});
