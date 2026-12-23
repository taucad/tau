/**
 * The surface of a material whose fragments are not on its geometry. A traced presenter (a field, a BRep table) draws a
 * proxy box and shades the point its ray hits, but three's `positionWorld` and `positionView` stay varyings of the box:
 * a light that reads them shades the box's walls onto the model. The presenter publishes its hit in its material's
 * context instead, where three's point and spot lights already look first, and Tau's lighting nodes read it from here.
 *
 * @module
 */

import { cameraViewMatrix, context, faceDirection, normalWorld, positionWorld } from 'three/tsl';
import type { ContextNode, Node, NodeBuilder } from 'three/webgpu';

/** The hit a traced presenter shades, as nodes of the fragment. */
type HitSurface = Readonly<{
  /** The hit in world space. */
  world: Node<'vec3'>;
  /** The hit in view space. */
  view: Node<'vec3'>;
  /** The unit surface normal at the hit in view space, as the surface faces (no flip for the proxy's back faces). */
  normalView: Node<'vec3'>;
}>;

/** `positionWorld` and `positionView` are the names three's own lighting nodes read before the varyings. */
type HitContext = Partial<{
  positionWorld: Node<'vec3'>;
  positionView: Node<'vec3'>;
  tauHitNormalWorld: Node<'vec3'>;
}>;

/**
 * The `contextNode` of a material that shades a traced hit, so that every light reads the hit.
 *
 * @param hit - The hit's position and normal.
 * @returns The context for `NodeMaterial.contextNode`.
 * @public
 */
export const hitSurfaceContext = ({ world, view, normalView }: HitSurface): ContextNode<unknown> => {
  const values: HitContext = {
    positionWorld: world,
    positionView: view,
    tauHitNormalWorld: normalView.transformDirection(cameraViewMatrix) as unknown as Node<'vec3'>,
  };
  return context(values as Parameters<typeof context>[0]) as unknown as ContextNode<unknown>;
};

/**
 * The world point and outward normal a lighting node shades: the traced hit when the material publishes one, the
 * geometry's otherwise.
 *
 * @param builder - The builder a lighting node is set up with.
 * @returns The surface point and unit normal in world space.
 * @public
 */
export const litSurface = (builder: NodeBuilder): Readonly<{ position: Node<'vec3'>; normal: Node<'vec3'> }> => {
  const hit = (builder as unknown as { context: HitContext }).context;
  return {
    position: hit.positionWorld ?? positionWorld,
    normal: hit.tauHitNormalWorld ?? (normalWorld.mul(faceDirection as Node<'float'>) as unknown as Node<'vec3'>),
  };
};
