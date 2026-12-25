import { Matrix4, Vector4 } from 'three';
import type { Camera, Matrix3 } from 'three';

/** What {@link brepRenderViewport} reads of a renderer. */
type ViewportSource = Readonly<{
  // oxlint-disable-next-line typescript/no-restricted-types -- Three's own answer when the canvas is drawn.
  getRenderTarget: () => Readonly<{ viewport: Vector4 }> | null;
  getViewport: (target: Vector4) => Vector4;
  getPixelRatio: () => number;
}>;

/**
 * The viewport of the current draw in device pixels, top row first, floored as the backend sets it: a canvas of 333 CSS
 * pixels at 1.5 device pixels each is drawn 499 wide, not 499.5 (Three's own `viewport` node keeps the half).
 *
 * @param renderer - The renderer that is drawing.
 * @param viewport - Filled with `x`, `y`, `width` and `height`.
 * @returns `viewport`.
 */
export const brepRenderViewport = (renderer: ViewportSource, viewport: Vector4): Vector4 => {
  const target = renderer.getRenderTarget();
  if (target === null) {
    renderer.getViewport(viewport).multiplyScalar(renderer.getPixelRatio());
  } else {
    viewport.copy(target.viewport);
  }
  return viewport.floor();
};

const unprojection = new Matrix4();
const across = new Vector4();
const down = new Vector4();
const start = new Vector4();

/**
 * The matrix that turns a pixel into its ray: `ray * (x, y, 1)`, for framebuffer coordinates `(x, y)` with the top row
 * first, is a world-space vector from the eye. For a perspective camera it points along the pixel's ray; for an
 * orthographic one it ends on that ray, in the eye's plane.
 *
 * It holds no position, so its `f32` values are as exact far from the world's origin as at it. The projection is taken
 * as it is, so a view offset, a crop and a zoom are in it.
 *
 * @param camera - The camera, with its world and projection matrices up to date.
 * @param viewport - The viewport in device pixels ({@link brepRenderViewport}).
 * @param ray - Filled with the matrix.
 * @returns `ray`.
 */
export const brepPixelRay = (camera: Camera, viewport: Vector4, ray: Matrix3): Matrix3 => {
  unprojection.copy(camera.projectionMatrix).invert();
  const { x, y, z: width, w: height } = viewport;
  // Between the clip planes for every depth convention; which depth it is does not matter to the ray.
  start.set(-1 - (2 * x) / width, 1 + (2 * y) / height, 0.5, 1).applyMatrix4(unprojection);
  across.set(2 / width, 0, 0, 0).applyMatrix4(unprojection);
  down.set(0, -2 / height, 0, 0).applyMatrix4(unprojection);
  const isOrthographic = (camera as Partial<{ isOrthographicCamera: boolean }>).isOrthographicCamera === true;
  // To unit depth (perspective), or onto the eye's plane (orthographic).
  const scale = isOrthographic ? 1 / start.w : 1 / Math.abs(start.z / start.w) / start.w;
  for (const column of [across, down, start]) {
    column.multiplyScalar(scale);
    if (isOrthographic) {
      column.z = 0;
    }
    column.w = 0;
    column.applyMatrix4(camera.matrixWorld);
  }
  return ray.set(across.x, down.x, start.x, across.y, down.y, start.y, across.z, down.z, start.z);
};
