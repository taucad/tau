import { OrthographicCamera } from 'three';
import type * as THREE from 'three';
import type { PerspectiveCamera } from 'three';

export type PixelsToWorldUnitsInput = {
  // Accepts a loosely-typed viewport to avoid version-specific type coupling.
  viewport: unknown;
  camera: THREE.Camera;
  size: { width: number; height: number };
  at: THREE.Vector3;
  pixels: number;
};

/**
 * Convert a CSS-pixel measure to world units at a world-space point: the length the measure spans on screen at that
 * point's distance, under the camera's zoom.
 *
 * @param input - The R3F viewport helper, the camera, the canvas size in CSS pixels, the point and the measure.
 * @returns The measure in world units.
 */
export function pixelsToWorldUnits({ viewport, camera, size, at, pixels }: PixelsToWorldUnitsInput): number {
  if (camera instanceof OrthographicCamera) {
    // R3F's viewport helper assumes a pixel-sized orthographic frustum. Tau's
    // camera rig owns an explicit render-unit span, independent of CSS size.
    return (pixels * (camera.top - camera.bottom)) / (camera.zoom * size.height);
  }
  const { getCurrentViewport } = viewport as { getCurrentViewport: (...args: unknown[]) => unknown };
  // R3F's perspective viewport is `2 tan(fov / 2) d` and leaves out the camera's zoom, which narrows the frustum.
  const vp = getCurrentViewport(camera, at) as { width: number; height: number };
  const { zoom } = camera as Partial<PerspectiveCamera>;
  return (pixels * vp.height) / ((zoom ?? 1) * size.height);
}
