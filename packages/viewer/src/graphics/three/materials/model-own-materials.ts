import type { Material, Mesh, MeshBasicMaterial, Object3D, Side, Vector4 } from 'three';
import type { Node } from 'three/webgpu';

/**
 * The surface a mesh shows, as the outline of its cut reads it, where its geometry is not that surface.
 *
 * @public
 */
export type SectionOutlineSurface = Readonly<{
  name: string;
  side: Side;
  /** The drawn geometry's vertex. */
  position: Node<'vec3'>;
  /** Where the surface is shown, the cut included. */
  mask: Node<'bool'>;
  world: Node<'vec3'>;
  view: Node<'vec3'>;
  /** Its unit normal in view space, of either sign. */
  normalView: Node<'vec3'>;
  /** Whether its inside is seen. */
  isInside: Node<'bool'>;
  /** Its depth, when that is not the geometry's. */
  depth?: Node<'float'>;
}>;

/** A count of a surface's crossings: of the pixel's ray or one of the two beside it, on one side of a cap. */
export type SectionCountPass = `${'count' | 'recount' | 'third'}-${'past' | 'before'}`;

/**
 * How a mesh whose geometry is not the surface it shows takes part in the section caps.
 *
 * @public
 */
export type SectionOwnMaterials = Readonly<{
  /**
   * A material that draws a fragment for an odd number of the surface's crossings of the pixel's ray, of those past the
   * face of a cap or of those between it and the eye. What it does with the fragment is the caps pass's. It reads the
   * region between the two from the `userData` of the object it draws, under {@link sectionRegionKey}. A `recount` and
   * a `third` ask rays beside the pixel's, for where the first, or both, slipped through a joint.
   */
  count: (pass: SectionCountPass) => Material;
  outline: SectionOutlineSurface;
}>;

/** The `userData` key of the two half-spaces that hold every point between the eye and the face of a cap. */
export const sectionRegionKey = 'tauSectionRegion';

/** What {@link sectionRegionKey} holds: a region of one half-space repeats it. */
export type SectionRegion = readonly [Vector4, Vector4];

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
  /** How the section caps count and outline it. */
  section?: SectionOwnMaterials;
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
