import type { BufferGeometry, Material, MeshStandardMaterial, WebGLProgramParametersWithUniforms } from 'three';
import type { Node } from 'three/webgpu';
import { attribute } from 'three/tsl';

/**
 * The geometry attribute a meshed field writes beside `COLOR_0`: per-vertex `(roughness, metallic)`, two floats. The
 * glTF name is `_TAU_ROUGHNESS_METALLIC`; Three's `GLTFLoader` keeps a custom attribute under its lowercased name.
 *
 * @public
 */
export const gltfRoughnessMetallicAttribute = '_tau_roughness_metallic';

const shaderCacheKey = 'tau-gltf-vertex-roughness-metallic-v1';
const varyingName = 'vTauRoughnessMetallic';

/** The classic material's node twins, which the node renderer copies over when it converts the material. */
type SurfaceNodes = { roughnessNode?: Node<'float'>; metalnessNode?: Node<'float'> };

const decorated = new WeakSet<Material>();

const insertAfterExactlyOnce = (source: string, chunk: string, addition: string): string => {
  const first = source.indexOf(chunk);
  if (first === -1 || first !== source.lastIndexOf(chunk)) {
    throw new Error(`The glTF vertex surface needs exactly one ${chunk} chunk`);
  }
  const end = first + chunk.length;
  return `${source.slice(0, end)}\n${addition}${source.slice(end)}`;
};

const isStandardMaterial = (material: Material): material is MeshStandardMaterial =>
  (material as Partial<MeshStandardMaterial>).isMeshStandardMaterial === true;

/**
 * Shades a glTF surface with its per-vertex roughness and metallic when its geometry carries
 * {@link gltfRoughnessMetallicAttribute}: the interpolated values replace the material's factors (and maps) on both
 * renderers. A geometry without the attribute, or a material that is not a standard one, is left as it is and keeps
 * its factors.
 *
 * Call it on the surface's own material, before the material is qualified for batching: the hook and nodes it adds keep
 * the surface out of a batch, which would not carry the attribute.
 *
 * @param material - The surface's own material.
 * @param geometry - The surface's geometry.
 * @returns Whether the material now reads the attribute.
 * @public
 */
export function applyGltfVertexRoughnessMetallic(material: Material, geometry: BufferGeometry): boolean {
  const values = geometry.getAttribute(gltfRoughnessMetallicAttribute) as
    | ReturnType<BufferGeometry['getAttribute']>
    | undefined;
  if (values?.itemSize !== 2 || !isStandardMaterial(material)) {
    return false;
  }
  if (decorated.has(material)) {
    return true;
  }
  decorated.add(material);

  // The node renderer converts a classic material by copying its properties onto a node material: these become its
  // roughness and metalness, in place of the factor times the map.
  const read = attribute<'vec2'>(gltfRoughnessMetallicAttribute, 'vec2');
  const nodes = material as MeshStandardMaterial & SurfaceNodes;
  nodes.roughnessNode = read.x;
  nodes.metalnessNode = read.y;

  // The classic renderer: one varying, written after the map chunks so it replaces factor and map alike.
  const previousHook = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey;
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms, renderer): void => {
    previousHook.call(material, shader, renderer);
    shader.vertexShader = insertAfterExactlyOnce(
      `attribute vec2 ${gltfRoughnessMetallicAttribute};\nvarying vec2 ${varyingName};\n${shader.vertexShader}`,
      '#include <begin_vertex>',
      `${varyingName} = ${gltfRoughnessMetallicAttribute};`,
    );
    shader.fragmentShader = insertAfterExactlyOnce(
      insertAfterExactlyOnce(
        `varying vec2 ${varyingName};\n${shader.fragmentShader}`,
        '#include <roughnessmap_fragment>',
        `roughnessFactor = ${varyingName}.x;`,
      ),
      '#include <metalnessmap_fragment>',
      `metalnessFactor = ${varyingName}.y;`,
    );
  };
  material.customProgramCacheKey = (): string => `${previousKey.call(material)}|${shaderCacheKey}`;
  material.needsUpdate = true;
  return true;
}
