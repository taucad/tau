import { afterAll, describe, expect, it } from 'vitest';
import {
  DirectionalLight,
  Mesh,
  NoToneMapping,
  OrthographicCamera,
  RenderTarget,
  Scene,
  WebGLRenderTarget,
  WebGLRenderer,
} from 'three';
import type { BufferGeometry, Material } from 'three';
import { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { applyGltfVertexRoughnessMetallic } from '#graphics/three/materials/gltf-vertex-surface.js';
import { createRoughnessMetallicQuadGlb } from '#graphics/three/materials/gltf-vertex-surface.test-utils.js';

const size = 64;
const disposers: Array<() => void> = [];
afterAll(() => {
  for (const dispose of disposers.splice(0)) {
    dispose();
  }
});

/** The quad as Tau presents a glTF surface: its own material clone, read through the vertex attribute. */
const loadQuad = async (glb: ArrayBuffer): Promise<Mesh> => {
  const gltf = await new GLTFLoader().parseAsync(glb, '');
  const mesh = gltf.scene.getObjectByProperty('isMesh', true);
  if (!(mesh instanceof Mesh)) {
    throw new TypeError('The quad has no mesh');
  }
  const material = (mesh.material as Material).clone();
  mesh.material = material;
  applyGltfVertexRoughnessMetallic(material, mesh.geometry as BufferGeometry);
  return mesh;
};

type Draw = (mesh: Mesh) => Promise<Uint8Array<ArrayBuffer>>;

const createDraw = async (backend: 'webgl' | 'webgpu'): Promise<Readonly<{ draw: Draw; errors: string[] }>> => {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);
  // Grazing from +x: a rough dielectric is lit, a smooth metal reflects the light away from the camera.
  const light = new DirectionalLight(0xff_ff_ff, 3);
  light.position.set(1, 0, 1);
  const errors: string[] = [];
  if (backend === 'webgl') {
    const renderer = new WebGLRenderer({ canvas, antialias: false });
    renderer.toneMapping = NoToneMapping;
    const target = new WebGLRenderTarget(size, size);
    disposers.push(() => {
      target.dispose();
      renderer.dispose();
    });
    return {
      errors,
      async draw(mesh) {
        const scene = new Scene();
        scene.add(light, mesh);
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        renderer.setRenderTarget(null);
        const pixels = new Uint8Array(size * size * 4);
        renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
        const gl = renderer.getContext();
        const error = gl.getError();
        if (error !== gl.NO_ERROR) {
          errors.push(`WebGL error ${error}`);
        }
        return pixels;
      },
    };
  }
  const renderer = new WebGPURenderer({ canvas, antialias: false });
  await renderer.init();
  if (!(renderer.backend instanceof WebGPUBackend)) {
    throw new TypeError('Expected the native WebGPU backend');
  }
  // The spec tsconfig carries no WebGPU types: the device is read as an event target.
  const { device } = renderer.backend as unknown as { device: EventTarget };
  device.addEventListener('uncapturederror', (event: Event) => {
    errors.push(String((event as Event & { error: { message: string } }).error.message));
  });
  renderer.toneMapping = NoToneMapping;
  const target = new RenderTarget(size, size);
  disposers.push(() => {
    target.dispose();
    renderer.dispose();
  });
  return {
    errors,
    async draw(mesh) {
      const scene = new Scene();
      scene.add(light, mesh);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      return new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size));
    },
  };
};

const pixelAt = (pixels: Uint8Array<ArrayBuffer>, x: number): number[] => {
  const offset = (Math.floor(size / 2) * size + x) * 4;
  return [...pixels.subarray(offset, offset + 3)];
};

describe.each(['webgl', 'webgpu'] as const)('glTF per-vertex roughness and metallic on %s', (backend) => {
  it('should shade a smooth metal edge and a rough dielectric edge from the attribute, and keep the factors without it', async () => {
    const { draw, errors } = await createDraw(backend);
    // Left edge: smooth metal. Right edge: the material's own factors (rough dielectric).
    const varied = await draw(await loadQuad(createRoughnessMetallicQuadGlb({ left: [0.2, 1], right: [1, 0] })));
    const plain = await draw(await loadQuad(createRoughnessMetallicQuadGlb()));

    expect(errors).toEqual([]);
    const left = 2;
    const right = size - 3;
    // Without the attribute the quad is one rough dielectric: lit alike across.
    const plainLeft = pixelAt(plain, left);
    expect(plainLeft[0]).toBeGreaterThan(60);
    expect(Math.abs(plainLeft[0]! - pixelAt(plain, right)[0]!)).toBeLessThanOrEqual(3);
    // With it, the metal edge reflects the light away and goes dark; the dielectric edge matches the factors.
    expect(pixelAt(varied, left)[0]).toBeLessThan(plainLeft[0]! - 40);
    expect(Math.abs(pixelAt(varied, right)[0]! - pixelAt(plain, right)[0]!)).toBeLessThanOrEqual(6);
  });
});
