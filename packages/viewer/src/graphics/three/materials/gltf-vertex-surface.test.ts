import { describe, expect, it } from 'vitest';
import { Mesh, ShaderLib } from 'three';
import type { Material, MeshStandardMaterial, WebGLProgramParametersWithUniforms, WebGLRenderer } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  applyGltfVertexRoughnessMetallic,
  gltfRoughnessMetallicAttribute,
} from '#graphics/three/materials/gltf-vertex-surface.js';
import { createRoughnessMetallicQuadGlb } from '#graphics/three/materials/gltf-vertex-surface.test-utils.js';

const loadQuad = async (glb: ArrayBuffer): Promise<Mesh> => {
  const gltf = await new GLTFLoader().parseAsync(glb, '');
  const mesh = gltf.scene.getObjectByProperty('isMesh', true);
  if (!(mesh instanceof Mesh)) {
    throw new TypeError('The quad has no mesh');
  }
  return mesh;
};

const compileClassic = (material: Material): WebGLProgramParametersWithUniforms => {
  const shader = {
    vertexShader: ShaderLib.physical.vertexShader,
    fragmentShader: ShaderLib.physical.fragmentShader,
    uniforms: {},
  } as unknown as WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, {} as WebGLRenderer);
  return shader;
};

describe('glTF per-vertex roughness and metallic', () => {
  it('should read the mesher attribute GLTFLoader keeps under its lowercased name into both renderers', async () => {
    const mesh = await loadQuad(createRoughnessMetallicQuadGlb({ left: [0.2, 1], right: [1, 0] }));
    const values = mesh.geometry.getAttribute(gltfRoughnessMetallicAttribute);
    expect(values.itemSize).toBe(2);
    expect([...values.array]).toEqual([0.2, 1, 1, 0, 1, 0, 0.2, 1].map((value) => Math.fround(value)));

    const material = (mesh.material as Material).clone() as MeshStandardMaterial & {
      roughnessNode?: unknown;
      metalnessNode?: unknown;
    };
    const keyBefore = material.customProgramCacheKey();
    expect(applyGltfVertexRoughnessMetallic(material, mesh.geometry)).toBe(true);
    // Applying twice composes nothing more.
    const hook = material.onBeforeCompile;
    expect(applyGltfVertexRoughnessMetallic(material, mesh.geometry)).toBe(true);
    expect(material.onBeforeCompile).toBe(hook);

    expect(material.roughnessNode).toBeDefined();
    expect(material.metalnessNode).toBeDefined();
    expect(material.customProgramCacheKey()).not.toBe(keyBefore);
    const shader = compileClassic(material);
    expect(shader.vertexShader).toContain(`attribute vec2 ${gltfRoughnessMetallicAttribute};`);
    expect(shader.vertexShader).toMatch(/#include <begin_vertex>\nvTauRoughnessMetallic = _tau_roughness_metallic;/u);
    expect(shader.fragmentShader).toMatch(
      /#include <roughnessmap_fragment>\nroughnessFactor = vTauRoughnessMetallic\.x;/u,
    );
    expect(shader.fragmentShader).toMatch(
      /#include <metalnessmap_fragment>\nmetalnessFactor = vTauRoughnessMetallic\.y;/u,
    );
  });

  it('should keep the material factors where the geometry has no such attribute', async () => {
    const mesh = await loadQuad(createRoughnessMetallicQuadGlb());
    const material = (mesh.material as Material).clone() as MeshStandardMaterial & { roughnessNode?: unknown };
    const hook = material.onBeforeCompile;
    expect(applyGltfVertexRoughnessMetallic(material, mesh.geometry)).toBe(false);
    expect(material.onBeforeCompile).toBe(hook);
    expect(material.roughnessNode ?? null).toBeNull();
    expect(material.roughness).toBe(1);
    expect(material.metalness).toBe(0);
  });
});
