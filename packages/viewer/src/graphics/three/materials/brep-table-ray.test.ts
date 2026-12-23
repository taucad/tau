import { Matrix3, Matrix4, OrthographicCamera, PerspectiveCamera, Vector3, Vector4 } from 'three';
import type { Camera } from 'three';
import { describe, expect, it } from 'vitest';
import { brepPixelRay, brepRenderViewport } from '#graphics/three/materials/brep-table-ray.js';

const placed = <Kind extends Camera>(camera: Kind): Kind => {
  camera.position.set(30, -50, 20);
  camera.up.set(0, 0, 1);
  camera.lookAt(1, 2, 3);
  camera.updateMatrixWorld(true);
  return camera;
};
const cameras = {
  perspective: (): PerspectiveCamera => placed(new PerspectiveCamera(30, 4 / 3, 0.5, 400)),
  orthographic: (): OrthographicCamera => placed(new OrthographicCamera(-40, 40, 30, -30, 0.5, 400)),
};
const [width, height] = [1024, 768];
const full = new Vector4(0, 0, width, height);

/** The vector of a framebuffer coordinate, from the matrix at the precision the GPU gets it. */
const vectorOf = (camera: Camera, viewport: Vector4, [x, y]: readonly [number, number]): Vector3 =>
  new Vector3(x, y, 1).applyMatrix3(
    new Matrix3().fromArray(Float32Array.from(brepPixelRay(camera, viewport, new Matrix3()).elements)),
  );

/** Where a point 70 units along a coordinate's ray is drawn, in framebuffer coordinates, by the camera's own matrices. */
const drawnAt = (camera: Camera, viewport: Vector4, pixel: readonly [number, number]): [number, number] => {
  const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
  const vector = vectorOf(camera, viewport, pixel);
  const along = 'isOrthographicCamera' in camera ? vector.addScaledVector(forward, 70) : vector.multiplyScalar(70);
  const clip = along.add(new Vector3().setFromMatrixPosition(camera.matrixWorld)).project(camera);
  return [viewport.x + ((clip.x + 1) / 2) * viewport.z, viewport.y + ((1 - clip.y) / 2) * viewport.w];
};

const pixels = [
  [0.5, 0.5],
  [700.5, 90.5],
  [1023.5, 767.5],
] as const;

describe.each(['perspective', 'orthographic'] as const)('brepPixelRay of a camera: %s', (projection) => {
  const expectOnRay = (camera: Camera, viewport: Vector4, pixel: readonly [number, number]): void => {
    const [x, y] = drawnAt(camera, viewport, pixel);
    expect(Math.hypot(x - pixel[0], y - pixel[1])).toBeLessThan(2e-4);
  };

  it.each(pixels)('should pass through the centre of pixel %d, %d', (x, y) => {
    expectOnRay(cameras[projection](), full, [x, y]);
  });

  it('should be the whole view’s ray in a tile of it, and in a crop to one pixel as the picker draws', () => {
    const camera = cameras[projection]();
    const [left, top] = [832, 64];
    const whole = vectorOf(camera, full, [left + 5.5, top + 9.5]);
    // Of the vectors' length: a hundredth of a pixel is 7e-6 of the perspective one.
    const near = (vector: Vector3): void => {
      expect(vector.distanceTo(whole)).toBeLessThan(5e-6 * whole.length());
    };
    const tiled = cameras[projection]();
    tiled.setViewOffset(width, height, left, top, 128, 128);
    near(vectorOf(tiled, new Vector4(0, 0, 128, 128), [5.5, 9.5]));

    const [px, py] = [left + 5, top + 9];
    const cropped = cameras[projection]();
    cropped.projectionMatrix.premultiply(
      // The crop of `model-gpu-pick.ts`, to one pixel.
      new Matrix4().makeScale(width, height, 1).setPosition(width - 2 * px - 1, 2 * py + 1 - height, 0),
    );
    near(vectorOf(cropped, new Vector4(0, 0, 1, 1), [0.5, 0.5]));
  });

  it('should count from the viewport’s corner', () => {
    const camera = cameras[projection]();
    const viewport = new Vector4(100, 40, 640, 480);
    expectOnRay(camera, viewport, [100.5, 40.5]);
    expectOnRay(camera, viewport, [500.5, 300.5]);
  });

  it('should be the same, bit for bit, however far the camera is from the origin', () => {
    const camera = cameras[projection]();
    const near = brepPixelRay(camera, full, new Matrix3()).toArray();
    camera.position.add(new Vector3(1e7, -2e7, 3e7));
    camera.updateMatrixWorld(true);
    expect(brepPixelRay(camera, full, new Matrix3()).toArray()).toEqual(near);
  });
});

describe('brepRenderViewport', () => {
  const renderer = (target: Vector4 | undefined, pixelRatio: number): Parameters<typeof brepRenderViewport>[0] => ({
    getRenderTarget: () => (target === undefined ? null : { viewport: target }),
    getViewport: (viewport) => viewport.set(10, 20, 333, 241),
    getPixelRatio: () => pixelRatio,
  });

  it.each([
    [1, [10, 20, 333, 241]],
    [1.5, [15, 30, 499, 361]],
    [2, [20, 40, 666, 482]],
  ])(
    'should be the canvas’s viewport in whole device pixels at %d device pixels a CSS pixel',
    (pixelRatio, expected) => {
      expect(brepRenderViewport(renderer(undefined, pixelRatio), new Vector4()).toArray()).toEqual(expected);
    },
  );

  it('should be the render target’s own, which no pixel ratio scales', () => {
    const target = new Vector4(0, 0, 640, 360);
    expect(brepRenderViewport(renderer(target, 2), new Vector4()).toArray()).toEqual([0, 0, 640, 360]);
  });
});
