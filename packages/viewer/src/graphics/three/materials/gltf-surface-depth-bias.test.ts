// @vitest-environment node
import type { MeshStandardNodeMaterial } from 'three/webgpu';
import { float } from 'three/tsl';
import { describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshMatcapMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  Plane,
} from 'three';
import type { Material, Vector3, Vector4, WebGLProgramParametersWithUniforms, WebGLRenderer } from 'three';
import {
  applyGltfSurfaceDepthBias,
  applyGltfSurfaceDepthBiasToScene,
  isGltfSurfaceDepthBiasRenderHook,
  getGltfSurfaceDepthBiasCohort,
  syncGltfSurfaceDepthBias,
  refreshGltfSurfaceDepthBias,
} from '#graphics/three/materials/gltf-surface-depth-bias.js';
import {
  applyModelMaterialAppearance,
  getOrCaptureModelMaterialAppearance,
} from '#graphics/three/materials/model-component-appearance.js';
import { installLogarithmicGeometryDepth } from '#graphics/three/logarithmic-depth.js';
import {
  createGltfSurfaceBatches,
  qualifyGltfSurfaceMaterial,
  sealGltfSurfaceMaterial,
} from '#graphics/three/utils/gltf-surface-batches.js';
import { createSectionClip, installSectionClip } from '#graphics/three/materials/section-clip.js';

type ShaderProbe = {
  vertexShader: string;
  fragmentShader: string;
  uniforms: Record<string, { value: unknown }>;
};

const compile = (
  material: MeshStandardMaterial,
  fragmentShader = '#include <logdepthbuf_fragment>',
  vertexShader = '#include <project_vertex>',
): ShaderProbe => {
  const shader = { vertexShader, fragmentShader, uniforms: {} };
  material.onBeforeCompile(shader as unknown as WebGLProgramParametersWithUniforms, {} as unknown as WebGLRenderer);
  return shader;
};

describe('GLTF surface depth bias', () => {
  it('keeps equivalent logarithmic surfaces in one batch after their first draw', () => {
    const root = new Group();
    const geometry = new BoxGeometry();
    const meshes = Array.from({ length: 3 }, () => {
      const material = new MeshStandardMaterial();
      qualifyGltfSurfaceMaterial(material);
      applyGltfSurfaceDepthBias(material, 'webgpu');
      sealGltfSurfaceMaterial(material);
      installLogarithmicGeometryDepth(material);
      syncGltfSurfaceDepthBias.call(material, { getPixelRatio: () => 2, logarithmicDepthBuffer: true });
      const mesh = new Mesh(geometry, material);
      root.add(mesh);
      return mesh;
    });
    const batches = createGltfSurfaceBatches(root, meshes);
    try {
      batches.sync();
      expect(batches.group.children).toHaveLength(1);
    } finally {
      batches.dispose();
      geometry.dispose();
      for (const mesh of meshes) {
        mesh.material.dispose();
      }
    }
  });

  it.each(['webgl', 'webgpu'] as const)(
    'should refresh final appearance without dirtying repeated states on %s',
    (backend) => {
      const material = new MeshStandardMaterial({ polygonOffset: true, polygonOffsetFactor: 7, polygonOffsetUnits: 9 });
      const snapshot = getOrCaptureModelMaterialAppearance(material);
      applyGltfSurfaceDepthBias(material, backend);
      const clip = createSectionClip(backend);
      installSectionClip(material, clip);
      const hook = material.onBeforeCompile;
      const key = material.customProgramCacheKey;
      const mask = (material as Material & { maskNode?: unknown }).maskNode;
      const opaqueVersion = material.version;
      applyModelMaterialAppearance(material, snapshot, 1);
      expect(material.version).toBe(opaqueVersion);
      applyModelMaterialAppearance(material, snapshot, 0.25);
      expect(material.polygonOffsetFactor).toBe(7);
      expect(material.polygonOffsetUnits).toBe(9);
      expect(material.customProgramCacheKey()).not.toContain('tau-gltf-surface-depth-bias');
      const dimVersion = material.version;
      applyModelMaterialAppearance(material, snapshot, 0.5);
      applyModelMaterialAppearance(material, snapshot, 0.5);
      expect(material.version).toBe(dimVersion);
      applyModelMaterialAppearance(material, snapshot, 1);
      expect(material.polygonOffsetFactor).toBe(backend === 'webgl' ? 0 : -1.5);
      expect(material.onBeforeCompile).toBe(hook);
      expect(material.customProgramCacheKey).toBe(key);
      expect((material as Material & { maskNode?: unknown }).maskNode).toBe(mask);
      if (backend === 'webgl') {
        expect(material.customProgramCacheKey()).toContain('|tau-section-clip-v1');
        expect(material.customProgramCacheKey().match(/tau-gltf-surface-depth-bias/g)).toHaveLength(1);
      }
    },
  );

  it('should remember an inactive backend without installing hooks and leave unconfigured materials untouched', () => {
    const material = new MeshStandardMaterial({ transparent: true, opacity: 0.25, depthWrite: false });
    const hook = material.onBeforeCompile;
    const key = material.customProgramCacheKey;
    const { version } = material;
    refreshGltfSurfaceDepthBias(material);
    applyGltfSurfaceDepthBias(material, 'webgl');
    applyGltfSurfaceDepthBias(material, 'webgpu');
    expect(material.onBeforeCompile).toBe(hook);
    expect(material.customProgramCacheKey).toBe(key);
    expect(material.version).toBe(version);
    material.opacity = 1;
    material.transparent = false;
    material.depthWrite = true;
    refreshGltfSurfaceDepthBias(material);
    expect(material.polygonOffsetFactor).toBe(-1.5);
    expect(material.customProgramCacheKey()).not.toContain('tau-gltf-surface-depth-bias');
  });
  it('pushes opaque WebGL triangles locally in logarithmic depth', () => {
    const material = new MeshStandardMaterial();

    applyGltfSurfaceDepthBias(material, 'webgl');
    const shader = compile(material);

    expect(material.polygonOffset).toBe(true);
    expect(material.polygonOffsetFactor).toBe(0);
    expect(material.polygonOffsetUnits).toBe(0);
    expect(shader.fragmentShader).toContain('tauSurfaceDepthSlope');
    expect(shader.fragmentShader).toContain('gl_FragDepth + tauSurfaceDepthOffset');
  });

  it('sizes the WebGL slope margin to half the drawn edge stroke at the renderer pixel ratio', () => {
    const material = new MeshStandardMaterial();
    applyGltfSurfaceDepthBias(material, 'webgl');
    const scale = compile(material).uniforms['tauSurfaceDepthSlopeScale']!;
    const render = material.onBeforeRender as (renderer: Pick<WebGLRenderer, 'getPixelRatio'>) => void;

    // Half of the 1 CSS px stroke in device pixels, plus the half pixel a fragment's centre can sit past it.
    for (const [pixelRatio, margin] of [
      [1, 1],
      [2, 1.5],
      [3, 2],
    ] as const) {
      render({ getPixelRatio: () => pixelRatio });
      expect(scale.value).toBe(margin);
    }
  });

  it('takes the WebGL slope from the triangle plane, keeping the screen derivative only where the quad is degenerate', () => {
    const material = new MeshStandardMaterial();
    applyGltfSurfaceDepthBias(material, 'webgl');
    const shader = compile(material);

    expect(shader.vertexShader).toContain('#include <project_vertex>\n  tauSurfaceView = mvPosition.xyz;');
    expect(shader.fragmentShader).toContain('cross(tauSurfaceAcross, tauSurfaceUp)');
    expect(shader.fragmentShader).toContain(': tauSurfaceDepthScreenSlope;');
    expect(shader.uniforms['tauSurfaceDepthPixel']).toBeDefined();
  });

  it('sizes the WebGL plane slope to the device pixel of the draw camera and viewport', () => {
    const material = new MeshStandardMaterial();
    applyGltfSurfaceDepthBias(material, 'webgl');
    const pixel = compile(material).uniforms['tauSurfaceDepthPixel']!.value as Vector3;
    const render = material.onBeforeRender as (
      renderer: Readonly<{ getPixelRatio: () => number; getCurrentViewport: (target: Vector4) => Vector4 }>,
      scene: unknown,
      camera: PerspectiveCamera | OrthographicCamera,
    ) => void;
    const renderer = { getPixelRatio: () => 2, getCurrentViewport: (target: Vector4) => target.set(0, 0, 800, 600) };

    const perspective = new PerspectiveCamera(60, 4 / 3, 1, 100);
    render(renderer, undefined, perspective);
    // A device pixel spans 2 tan(30°) / 600 view units at unit depth, both ways.
    expect(pixel.x).toBeCloseTo((2 * Math.tan(Math.PI / 6)) / 600, 12);
    expect(pixel.y).toBeCloseTo((2 * Math.tan(Math.PI / 6)) / 600, 12);

    const orthographic = new OrthographicCamera(-4, 4, 3, -3, 1, 101);
    render(renderer, undefined, orthographic);
    expect(pixel.x).toBeCloseTo(8 / 800, 12);
    expect(pixel.y).toBeCloseTo(6 / 600, 12);
    // The orthographic window depth moves by 1 / (far - near) per view unit.
    expect(pixel.z).toBeCloseTo(1 / 100, 12);
  });

  it('fails compilation when the vertex shader has no single projection chunk', () => {
    const material = new MeshStandardMaterial();
    applyGltfSurfaceDepthBias(material, 'webgl');
    expect(() => compile(material, '#include <logdepthbuf_fragment>', 'void main() {}')).toThrow(
      'GLTF surface depth bias requires exactly one <project_vertex> chunk',
    );
  });

  it.each([true, false])('sizes node surface separation to actual DPR and reversed depth %s', (reversedDepthBuffer) => {
    const material = new MeshStandardMaterial();
    applyGltfSurfaceDepthBias(material, 'webgpu');
    const cohort = getGltfSurfaceDepthBiasCohort(material, material.customProgramCacheKey());
    const { version } = material;
    for (const pixelRatio of [1, 1.5, 2, 3]) {
      syncGltfSurfaceDepthBias.call(material, { getPixelRatio: () => pixelRatio, reversedDepthBuffer });
      const sign = reversedDepthBuffer ? -1 : 1;
      expect(material.polygonOffsetFactor).toBe(sign * (0.5 * pixelRatio + 0.5));
      expect(material.polygonOffsetUnits).toBe(sign * 2);
      expect(getGltfSurfaceDepthBiasCohort(material, material.customProgramCacheKey())).toEqual(cohort);
      expect(material.version).toBe(version);
    }
    material.polygonOffsetFactor = 77;
    expect(getGltfSurfaceDepthBiasCohort(material, material.customProgramCacheKey())).toBeUndefined();
  });

  it('retains one logarithmic depth node per opaque material and restores authored depth when transparent', () => {
    const originalDepth = float(0.5);
    const material = Object.assign(new MeshStandardMaterial(), {
      depthNode: originalDepth as MeshStandardNodeMaterial['depthNode'],
    });
    applyGltfSurfaceDepthBias(material, 'webgpu');
    const renderer = { getPixelRatio: () => 2, logarithmicDepthBuffer: true };
    const cohort = getGltfSurfaceDepthBiasCohort(material, material.customProgramCacheKey());
    syncGltfSurfaceDepthBias.call(material, renderer);
    const depth = material.depthNode;
    const { version } = material;
    expect(depth).not.toBe(originalDepth);
    expect(material.polygonOffsetFactor).toBe(0);
    expect(material.polygonOffsetUnits).toBe(0);
    syncGltfSurfaceDepthBias.call(material, renderer);
    expect(material.depthNode).toBe(depth);
    expect(material.version).toBe(version);
    expect(getGltfSurfaceDepthBiasCohort(material, material.customProgramCacheKey())).toEqual(cohort);
    material.transparent = true;
    refreshGltfSurfaceDepthBias(material);
    expect(material.depthNode).toBe(originalDepth);
    material.transparent = false;
    refreshGltfSurfaceDepthBias(material);
    syncGltfSurfaceDepthBias.call(material, renderer);
    expect(material.depthNode).toBe(depth);
  });

  it('shares one render hook across biased materials so they stay batchable', () => {
    const first = new MeshStandardMaterial();
    const second = new MeshStandardMaterial();
    applyGltfSurfaceDepthBias(first, 'webgl');
    applyGltfSurfaceDepthBias(second, 'webgpu');

    expect(first.onBeforeRender).toBe(second.onBeforeRender);
    expect(isGltfSurfaceDepthBiasRenderHook(first.onBeforeRender)).toBe(true);
    expect(isGltfSurfaceDepthBiasRenderHook(new MeshStandardMaterial().onBeforeRender)).toBe(false);
  });

  it('also separates orthographic surfaces when the renderer writes fragment depth', () => {
    const material = new MeshStandardMaterial();
    applyGltfSurfaceDepthBias(material, 'webgl');

    // Three's log-depth chunk writes gl_FragCoord.z for orthographic cameras too,
    // so rasterizer polygon offset cannot provide their coplanar separation.
    expect(compile(material).fragmentShader).not.toContain('if (vIsPerspective == 1.0)');
  });

  it('uses reversed-depth signs for opaque WebGPU triangles', () => {
    const material = new MeshStandardMaterial();

    applyGltfSurfaceDepthBias(material, 'webgpu');

    expect(material.polygonOffset).toBe(true);
    expect(material.polygonOffsetFactor).toBe(-1.5);
    expect(material.polygonOffsetUnits).toBe(-2);
  });

  it('reconfigures an existing surface when the renderer backend changes', () => {
    const material = new MeshStandardMaterial();

    applyGltfSurfaceDepthBias(material, 'webgl');
    applyGltfSurfaceDepthBias(material, 'webgpu');

    expect(material.polygonOffsetFactor).toBe(-1.5);
    expect(material.polygonOffsetUnits).toBe(-2);
    expect(material.customProgramCacheKey()).not.toContain('tau-gltf-surface-depth-bias');
  });

  it('composes with existing shader hooks and preserves clipping planes', () => {
    const material = new MeshStandardMaterial();
    const clippingPlane = new Plane();
    const priorHook = vi.fn((shader: ShaderProbe) => {
      shader.fragmentShader = `prior\n${shader.fragmentShader}`;
    });
    material.clippingPlanes = [clippingPlane];
    material.onBeforeCompile = priorHook as unknown as Material['onBeforeCompile'];

    applyGltfSurfaceDepthBias(material, 'webgl');
    const shader = compile(material);

    expect(priorHook).toHaveBeenCalledOnce();
    expect(shader.fragmentShader).toContain('prior');
    expect(material.clippingPlanes).toEqual([clippingPlane]);
  });

  it.each(['void main() {}', '#include <logdepthbuf_fragment>\n#include <logdepthbuf_fragment>'])(
    'fails compilation when the expected log-depth chunk is absent or duplicated',
    (fragmentShader) => {
      const material = new MeshStandardMaterial();
      applyGltfSurfaceDepthBias(material, 'webgl');
      expect(() => compile(material, fragmentShader)).toThrow(
        'GLTF surface depth bias requires exactly one <logdepthbuf_fragment> chunk',
      );
    },
  );

  it('turns the bias off when component appearance becomes transparent, and back on when it is opaque again', () => {
    const material = new MeshStandardMaterial();

    applyGltfSurfaceDepthBias(material, 'webgl');
    material.transparent = true;
    material.depthWrite = false;
    material.opacity = 0.5;
    applyGltfSurfaceDepthBias(material, 'webgl');

    expect(material.polygonOffset).toBe(false);
    expect(compile(material).fragmentShader).not.toContain('tauSurfaceDepthOffset');
    expect(material.customProgramCacheKey()).not.toContain('tau-gltf-surface-depth-bias');

    material.transparent = false;
    material.depthWrite = true;
    material.opacity = 1;
    applyGltfSurfaceDepthBias(material, 'webgl');

    expect(material.polygonOffset).toBe(true);
    expect(compile(material).fragmentShader.match(/float tauSurfaceDepthOffset/g)).toHaveLength(1);
    expect(material.customProgramCacheKey()).toContain('tau-gltf-surface-depth-bias');
  });

  it('keeps a hook composed after it when the bias turns off', () => {
    const material = new MeshStandardMaterial();
    applyGltfSurfaceDepthBias(material, 'webgl');
    const biasHook = material.onBeforeCompile;
    const laterHook = vi.fn();
    material.onBeforeCompile = (shader, renderer): void => {
      biasHook.call(material, shader, renderer);
      laterHook();
    };
    material.transparent = true;
    material.opacity = 0.5;

    applyGltfSurfaceDepthBias(material, 'webgl');
    compile(material);

    expect(laterHook).toHaveBeenCalledOnce();
  });

  it('never biases an overlay, so nothing drawn over a surface can tie its depth', () => {
    // Only opaque depth writers are separated. An overlay that copied the surface's bias would
    // pass the depth test on an exact `LEQUAL` tie, and a derivative-based `gl_FragDepth` is not
    // reproducible between two draws of the same geometry — it speckles.
    for (const overlay of [
      new MeshBasicMaterial({ transparent: true, opacity: 0.3, depthWrite: false }),
      new MeshBasicMaterial({ depthWrite: false }),
    ]) {
      const priorHook = overlay.onBeforeCompile;
      applyGltfSurfaceDepthBias(overlay, 'webgl');
      applyGltfSurfaceDepthBias(overlay, 'webgpu');
      expect(overlay.polygonOffset).toBe(false);
      expect(overlay.onBeforeCompile).toBe(priorHook);
    }
  });

  it('configures loaded and matcap surface materials without changing clipping', () => {
    const scene = new Group();
    const clippingPlanes = [new Plane(), new Plane()];
    const loadedMaterial = new MeshStandardMaterial({ clippingPlanes });
    const matcapMaterial = new MeshMatcapMaterial({ clippingPlanes });
    const transparentMaterial = new MeshStandardMaterial({ opacity: 0.5, transparent: true, depthWrite: false });
    scene.add(
      new Mesh(new BoxGeometry(), [loadedMaterial, matcapMaterial]),
      new Mesh(new BoxGeometry(), transparentMaterial),
    );

    applyGltfSurfaceDepthBiasToScene(scene, 'webgl');

    expect(loadedMaterial.polygonOffset).toBe(true);
    expect(matcapMaterial.polygonOffset).toBe(true);
    expect(transparentMaterial.polygonOffset).toBe(false);
    expect(loadedMaterial.clippingPlanes).toEqual(clippingPlanes);
    expect(matcapMaterial.clippingPlanes).toEqual(clippingPlanes);
  });
});
