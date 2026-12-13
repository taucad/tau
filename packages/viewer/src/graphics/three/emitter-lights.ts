import { Color, Matrix4, Mesh, PointLight, SpotLight, Triangle, Vector3 } from 'three';
import type { Material, Object3D } from 'three';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import { isEmissiveSource } from '#graphics/three/emissive-sources.js';
import { gltfSurfacePresentationTag } from '#graphics/three/utils/gltf-surface-batches.js';

const { gain, maxLights, patchDirectionality } = viewerRenderProfile.emission.lights;
/** A spot just short of a hemisphere: three clamps the cone below 90°. */
const patchConeAngle = (Math.PI / 2) * 0.98;

/**
 * One light derived from a light-source material.
 *
 * @public
 */
export type EmitterLightDescriptor = Readonly<{
  kind: 'point' | 'spot';
  /** Normalized emissive colour (peak channel 1). */
  color: Color;
  /** Candela-like intensity: `L·A/4` for a closed body, `L·A` for a patch, times the profile gain. */
  intensity: number;
  /** World-space, area-weighted centroid of the source. */
  position: Vector3;
  /** World-space mean normal of a patch; zero for a closed body. */
  direction: Vector3;
  /** The object the light is parented to, so a moved part carries its light. */
  parent: Object3D;
}>;

const emittedRadiance = (material: Material): Color | undefined => {
  if (!isEmissiveSource(material) || !('emissive' in material) || !(material.emissive instanceof Color)) {
    return undefined;
  }
  const strength =
    'emissiveIntensity' in material && typeof material.emissiveIntensity === 'number' ? material.emissiveIntensity : 1;
  return material.emissive.clone().multiplyScalar(strength);
};

/**
 * Derive one light per visible light-source material under `root`, strongest first, at most
 * `viewerRenderProfile.emission.lights.maxLights`. Batched surface presentations are skipped: their canonical meshes
 * carry the same materials.
 *
 * @param root - The presented model.
 * @returns The derived lights, in world space.
 * @public
 */
export function deriveEmitterLights(root: Object3D): EmitterLightDescriptor[] {
  const groups = new Map<Material, Mesh[]>();
  root.updateWorldMatrix(true, true);
  const visit = (object: Object3D): void => {
    if (!object.visible || object.userData[gltfSurfacePresentationTag] === true) {
      return;
    }
    if (object instanceof Mesh) {
      const materials: readonly Material[] = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (emittedRadiance(material)) {
          groups.set(material, [...(groups.get(material) ?? []), object as Mesh]);
        }
      }
    }
    for (const child of object.children) {
      visit(child);
    }
  };
  visit(root);

  const triangle = new Triangle();
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const normal = new Vector3();
  const lights: EmitterLightDescriptor[] = [];
  for (const [material, meshes] of groups) {
    let area = 0;
    const centroid = new Vector3();
    const normalSum = new Vector3();
    for (const mesh of meshes) {
      const position = mesh.geometry.getAttribute('position');
      const index = mesh.geometry.getIndex();
      const count = index ? index.count : position.count;
      // A material array draws only its own groups' triangles.
      const ranges =
        Array.isArray(mesh.material) && mesh.geometry.groups.length > 0
          ? mesh.geometry.groups.filter(
              ({ materialIndex }) => (mesh.material as Material[])[materialIndex ?? 0] === material,
            )
          : [{ start: 0, count }];
      for (const range of ranges) {
        const end = Math.min(count, range.start + range.count);
        for (let corner = range.start; corner + 2 < end; corner += 3) {
          a.fromBufferAttribute(position, index ? index.getX(corner) : corner).applyMatrix4(mesh.matrixWorld);
          b.fromBufferAttribute(position, index ? index.getX(corner + 1) : corner + 1).applyMatrix4(mesh.matrixWorld);
          c.fromBufferAttribute(position, index ? index.getX(corner + 2) : corner + 2).applyMatrix4(mesh.matrixWorld);
          triangle.set(a, b, c);
          const triangleArea = triangle.getArea();
          if (!(triangleArea > 0)) {
            continue;
          }
          triangle.getNormal(normal);
          area += triangleArea;
          centroid.addScaledVector(
            a
              .add(b)
              .add(c)
              .multiplyScalar(1 / 3),
            triangleArea,
          );
          normalSum.addScaledVector(normal, triangleArea);
        }
      }
    }
    if (!(area > 0)) {
      continue;
    }
    centroid.multiplyScalar(1 / area);
    const radiance = emittedRadiance(material)!;
    const peak = Math.max(radiance.r, radiance.g, radiance.b);
    const isPatch = normalSum.length() / area >= patchDirectionality;
    lights.push({
      kind: isPatch ? 'spot' : 'point',
      color: radiance.multiplyScalar(1 / peak),
      intensity: peak * area * (isPatch ? 1 : 0.25) * gain,
      position: centroid,
      direction: isPatch ? normalSum.normalize() : new Vector3(),
      parent: meshes[0]!.parent ?? root,
    });
  }
  return lights.toSorted((left, right) => right.intensity - left.intensity).slice(0, maxLights);
}

/**
 * Add the derived lights of `root` to the scene graph, each under the part that owns its source.
 *
 * @param root - The presented model.
 * @returns Removes the lights again.
 * @public
 */
export function attachEmitterLights(root: Object3D): () => void {
  const added: Object3D[] = [];
  const inverse = new Matrix4();
  for (const descriptor of deriveEmitterLights(root)) {
    inverse.copy(descriptor.parent.matrixWorld).invert();
    const local = descriptor.position.clone().applyMatrix4(inverse);
    if (descriptor.kind === 'point') {
      const light = new PointLight(descriptor.color, descriptor.intensity, 0, 2);
      light.position.copy(local);
      light.name = 'Tau emitter light';
      descriptor.parent.add(light);
      added.push(light);
    } else {
      const light = new SpotLight(descriptor.color, descriptor.intensity, 0, patchConeAngle, 1, 2);
      light.position.copy(local);
      light.target.position.copy(descriptor.position.clone().add(descriptor.direction).applyMatrix4(inverse));
      light.name = 'Tau emitter light';
      descriptor.parent.add(light, light.target);
      added.push(light, light.target);
    }
  }
  return () => {
    for (const object of added) {
      object.removeFromParent();
      if ('dispose' in object && typeof object.dispose === 'function') {
        (object as PointLight | SpotLight).dispose();
      }
    }
  };
}
