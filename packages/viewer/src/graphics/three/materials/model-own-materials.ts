import type { Material, Mesh, MeshBasicMaterial, Object3D } from 'three';

/**
 * The materials a mesh draws its own surface with in the viewer's model passes, for a mesh whose geometry is not the
 * surface it shows: a field's proxy box draws the marched surface, so a pick or emphasis pass that drew the box with
 * the pass's material would pick and outline a box. The passes ask the mesh for its variant of their material.
 *
 * @public
 */
export type ModelOwnMaterials = Readonly<{
  /** The pick variant: writes the pick record `(id, world position)` and the depth of the surface it shows. */
  pick: () => Material;
  /**
   * The variant of an overlay material (emphasis coverage, visibility, wash and its depth prepass): the base's colour,
   * opacity, blending and depth state, on the surface the mesh shows. The base stays the owner of colour and opacity,
   * which the variant reads on each render.
   */
  basic: (base: MeshBasicMaterial) => Material;
  /**
   * A count that changes when what the mesh shows changes with its geometry and transform unchanged (uniform writes),
   * so a pass that caches its result draws again.
   */
  revision: () => number;
  /**
   * For a surface that shows many things in one draw: its pick variant writes the pick ID plus the ordinal of the one it
   * hit, below `count`. Meshes that answer the same `owner` share one run of ordinals; a hit names the owner and carries
   * its ordinal as `instanceId`. Without it a mesh is one pick ID.
   */
  pickRange?: () => Readonly<{ owner: Mesh; count: number }>;
}>;

const ownMaterials = new WeakMap<Object3D, ModelOwnMaterials>();

/**
 * Gives a mesh its own model-pass materials, or takes them away.
 *
 * @param object - The mesh.
 * @param materials - Its materials, or `undefined`.
 * @public
 */
export const setModelOwnMaterials = (object: Object3D, materials: ModelOwnMaterials | undefined): void => {
  if (materials === undefined) {
    ownMaterials.delete(object);
    return;
  }
  ownMaterials.set(object, materials);
};

/**
 * The mesh's own model-pass materials, when its geometry is not the surface it shows.
 *
 * @param object - The mesh.
 * @returns Its materials, or `undefined` for an ordinary mesh.
 * @public
 */
export const getModelOwnMaterials = (object: Object3D): ModelOwnMaterials | undefined => ownMaterials.get(object);
