import type { Node } from 'three/webgpu';
import {
  cameraProjectionMatrix,
  cameraWorldMatrix,
  normalViewGeometry,
  positionView,
  select,
  vec3,
  vec4,
  viewportSize,
} from 'three/tsl';

/** A surface at the fragment, in view space: its point and its unit normal, of either sign. */
export type FragmentSurface = Readonly<{ view: Node<'vec3'>; normalView: Node<'vec3'> }>;

/**
 * Analytic world-position differentials on the current triangle, per device pixel.
 * The outline geometry supplies a constant geometric normal at all three vertices.
 * Fragment derivatives can cross primitives on Apple GPUs; neither coverage nor
 * its padded clipping mask may depend on those neighboring values.
 * @internal
 * @param surface - The surface the fragment shows, when it is not on the drawn triangle.
 * @returns World-space pixel differentials along viewport X and Y.
 */
export const triangleWorldDerivatives = (surface?: FragmentSurface): { dx: Node<'vec3'>; dy: Node<'vec3'> } => {
  const view = surface?.view ?? positionView;
  const orthographic = cameraProjectionMatrix.mul(vec4(0, 0, 0, 1)).w.equal(1);
  const ray = select<'vec3'>(orthographic, vec3(0, 0, -1), view).toVar();
  const normal = surface?.normalView ?? normalViewGeometry;
  const denominator = normal.dot(ray).toVar();
  // A projected nondegenerate triangle has a nonzero denominator. A zero-area
  // primitive contributes no coverage; keep its arithmetic finite as well.
  const inverse = select(denominator.equal(0), 0, denominator.reciprocal()).toVar();
  const scale = select(orthographic, 1, view.z.negate()).mul(2);
  const dx = vec3(1, 0, 0)
    .sub(ray.mul(normal.x.mul(inverse)))
    .mul(scale.div(cameraProjectionMatrix.mul(vec4(1, 0, 0, 0)).x.mul(viewportSize.x)));
  const dy = vec3(0, 1, 0)
    .sub(ray.mul(normal.y.mul(inverse)))
    .mul(scale.div(cameraProjectionMatrix.mul(vec4(0, 1, 0, 0)).y.mul(viewportSize.y)));
  // Materialize before the face loops: these depend on the fragment, not the
  // section plane. Returning expressions repeats the matrix products per face.
  return { dx: cameraWorldMatrix.mul(vec4(dx, 0)).xyz.toVar(), dy: cameraWorldMatrix.mul(vec4(dy, 0)).xyz.toVar() };
};
