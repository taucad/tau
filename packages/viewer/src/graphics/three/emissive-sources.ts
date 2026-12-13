import { Color, Mesh } from 'three';
import type { Material, Object3D } from 'three';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';

const { sourceThreshold } = viewerRenderProfile.emission;

/**
 * Whether a material is a light source: the peak channel of its emissive colour times its emissive strength reaches
 * `viewerRenderProfile.emission.sourceThreshold`. glTF's `KHR_materials_emissive_strength` arrives as
 * `emissiveIntensity`.
 *
 * @param material - A scene material.
 * @returns Whether the material emits enough light to glow.
 * @public
 */
export const isEmissiveSource = (material: Material): boolean => {
  if (!('emissive' in material) || !(material.emissive instanceof Color)) {
    return false;
  }
  const intensity =
    'emissiveIntensity' in material && typeof material.emissiveIntensity === 'number' ? material.emissiveIntensity : 1;
  const { r, g, b } = material.emissive;
  return Math.max(r, g, b) * intensity >= sourceThreshold;
};

/**
 * Whether any visible mesh under `root` has a light-source material, so the post-processing graph adds the emissive
 * target and its bloom only for models that need them.
 *
 * @param root - The scene or subtree to search.
 * @returns Whether a visible mesh draws a light source.
 * @public
 */
export const hasVisibleEmissiveSource = (root: Object3D): boolean => {
  let found = false;
  root.traverseVisible((object) => {
    if (found || !(object instanceof Mesh)) {
      return;
    }
    const materials: readonly Material[] = Array.isArray(object.material) ? object.material : [object.material];
    found = materials.some((material) => isEmissiveSource(material));
  });
  return found;
};
