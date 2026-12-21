import type { Material } from 'three';
import type { MeshStandardNodeMaterial, Node } from 'three/webgpu';
import {
  abs,
  cameraFar,
  cameraNear,
  cameraProjectionMatrix,
  cross,
  dFdx,
  dFdy,
  dot,
  float,
  int,
  length,
  log2,
  max,
  positionView,
  select,
  uniform,
  vec2,
  vec3,
  viewportSize,
  viewZToLogarithmicDepth,
  viewZToOrthographicDepth,
} from 'three/tsl';

const perspectiveProjection = uniform(false).onRenderUpdate(
  ({ camera }) => camera?.projectionMatrix.elements[15] === 0,
);

/**
 * Select depth from the current projection, not the camera that first compiled the material.
 * Three r184 specializes its default log depth by camera kind without including that kind
 * in the render-object shader cache key. A shared node keeps camera preparation/reuse valid.
 * @param viewZ - Negative view-space depth of the fragment or a reprojected cap crossing.
 * @returns Depth in the node WebGL2 viewport's logarithmic/perspective or linear/orthographic convention.
 */
export const logarithmicGeometryDepth = (viewZ: Node<'float'>): Node<'float'> =>
  select(
    perspectiveProjection,
    viewZToLogarithmicDepth(viewZ, cameraNear, cameraFar),
    viewZToOrthographicDepth(viewZ, cameraNear, cameraFar),
  );

const geometryDepth = logarithmicGeometryDepth(positionView.z);

/**
 * Whether a depth node is the shared default of {@link installLogarithmicGeometryDepth}, which puts a fragment at
 * `positionView` itself rather than at an authored depth.
 * @param depth - A material's depth node.
 * @returns True for the default geometric depth only.
 */
export const isLogarithmicGeometryDepth = (depth: unknown): boolean => depth === geometryDepth;

/**
 * How fast {@link logarithmicGeometryDepth} changes per device pixel across the plane of the fragment's triangle.
 *
 * Screen derivatives of the depth itself are only as good as the neighbouring lanes of the fragment's 2x2 quad. Along
 * a triangle's edges those lanes lie outside it, and their extrapolated values are noisy, so two parallel layers a few
 * micrometres apart got different slopes, and so different pushes, and the farther layer showed through the nearer in
 * dots along its triangle edges. Any affine extrapolation of the view position still lies on the triangle's plane, so
 * the cross product of its derivatives gives that plane's normal exactly, whatever their size. The slope then follows
 * from the plane and the pixel's ray alone, in closed form:
 *
 * - perspective: `w` moves by `w |(n.x Δx, n.y Δy)| / |n · r|` per pixel, `r = p / w`, and the depth
 *   `log2(w / near) / log2(far / near)` by that over `w ln 2 log2(far / near)`, so `w` cancels;
 * - orthographic: `w` moves by `|(n.x Δx, n.y Δy)| / |n.z|` and the depth by that over `far - near`.
 *
 * `Δ` is the view-space size of a device pixel at unit depth (perspective) or in view units (orthographic). A
 * surface seen edge-on has an unbounded slope, which the caller's clamp bounds.
 * @param viewPosition - The fragment's view-space position, as interpolated from its triangle.
 * @param fallback - The slope to use where the quad's derivatives do not span a plane, such as a screen derivative.
 * @returns The depth slope in the convention of {@link logarithmicGeometryDepth}.
 */
export const logarithmicGeometryDepthPlaneSlope = (
  viewPosition: Node<'vec3'>,
  fallback: Node<'float'>,
): Node<'float'> => {
  const across = dFdx(viewPosition);
  const up = dFdy(viewPosition);
  const normal = cross(across, up);
  const span = length(across).mul(length(up));
  // A projection column's scale: view units per normalised device unit, across the viewport's device pixels.
  const scale = vec2(
    abs(cameraProjectionMatrix.element(int(0)).element(int(0)) as Node<'float'>),
    abs(cameraProjectionMatrix.element(int(1)).element(int(1)) as Node<'float'>),
  );
  const pixel = vec2(2).div(scale.mul(viewportSize));
  const perspectiveRay: Node<'vec3'> = viewPosition.div(viewPosition.z.negate());
  const orthographicRay: Node<'vec3'> = vec3(0, 0, -1);
  const ray: Node<'vec3'> = select(perspectiveProjection, perspectiveRay, orthographicRay);
  const facing = max(abs(dot(normal, ray)), float(1e-30));
  const near = max(cameraNear, 1e-6);
  const depthPerView = select(
    perspectiveProjection,
    float(1).div(log2(cameraFar.div(near)).mul(Math.LN2)),
    float(1).div(cameraFar.sub(cameraNear)),
  );
  const slope = length(normal.xy.mul(pixel)).div(facing).mul(depthPerView);
  return select(length(normal).greaterThan(span.mul(1e-6)), slope, fallback);
};
const logarithmicDepthOverrides = new WeakMap<Material, Node<'float'>>();

/**
 * Give a material its own depth on the logarithmic path only. Other paths keep rasterizer depth,
 * and with it the material's polygon offset, which fragment depth would discard.
 * @param material - A material whose fragments do not lie at `positionView`, or that needs a bias.
 * @param depth - Depth in the logarithmic/orthographic convention of {@link logarithmicGeometryDepth}.
 */
export function setLogarithmicDepthOverride(material: Material, depth: Node<'float'>): void {
  logarithmicDepthOverrides.set(material, depth);
}

/** Install the camera-independent default only; preserve authored depth and depth-copy materials. */
export function installLogarithmicGeometryDepth(material: Material): void {
  const target = material as Material & { depthNode?: MeshStandardNodeMaterial['depthNode'] };
  if (material.depthTest && !target.depthNode) {
    target.depthNode = logarithmicDepthOverrides.get(material) ?? geometryDepth;
    material.needsUpdate = true;
  }
}
