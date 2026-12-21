import { afterEach, describe, expect, inject, it } from 'vitest';
import {
  BufferGeometry,
  Float32BufferAttribute,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Scene,
  Vector3,
} from 'three';
import type { ResolvedGraphicsBackend } from '#graphics/graphics-settings.js';
import type { RendererInstance } from '#graphics/three/renderer.js';
import { createRenderer } from '#graphics/three/renderer.js';
import { applyGltfSurfaceDepthBias } from '#graphics/three/materials/gltf-surface-depth-bias.js';
import {
  captureRendererOutput,
  disposeRendererOutput,
  installRendererOutput,
} from '@taucad/runtime-testing/browser/three-renderer-output';

/**
 * Two level layers of a circuit board stack, 22 µm apart (solder mask over laminate), 60 × 40 mm, each triangulated
 * as a fan of 300 slivers from opposite corners, as a constrained triangulation of a layer with many holes yields.
 * The nearer layer covers the farther exactly, so inside its outline the farther layer shows only where view depth
 * itself cannot tell them apart.
 */
const layerSeparation = 0.022;
const slivers = 300;
const width = 400;
const height = 300;
const pixelRatio = 2;
/** Relative camera dollies, each well under a pixel of motion at these distances. */
const dollies = [0, 2e-5, -2e-5, 5e-5, -5e-5, 1e-4, -1e-4, 2e-4];

type Point = readonly [number, number, number];

const fan = (z: number, corner: number): Float32Array => {
  const quad: Point[] = [
    [-30, -20, z],
    [30, -20, z],
    [30, 20, z],
    [-30, 20, z],
  ];
  const origin = quad[corner]!;
  const [first, second, third] = [1, 2, 3].map((step) => quad[(corner + step) % 4]!) as [Point, Point, Point];
  const lerp = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, z];
  const rim: Point[] = [];
  for (let index = 0; index <= slivers; index++) {
    rim.push(lerp(first, second, index / slivers));
  }
  for (let index = 1; index <= slivers; index++) {
    rim.push(lerp(second, third, index / slivers));
  }
  const triangles: number[] = [];
  for (let index = 0; index + 1 < rim.length; index++) {
    triangles.push(...origin, ...rim[index]!, ...rim[index + 1]!);
  }
  return new Float32Array(triangles);
};

type Layer = Readonly<{ z: number; corner: number; color: number; family?: ResolvedGraphicsBackend }>;

const layer = ({ z, corner, color, family }: Layer): Mesh => {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(fan(z, corner), 3));
  const material = new MeshBasicMaterial({ color });
  if (family) {
    applyGltfSurfaceDepthBias(material, family);
  }
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
};

/** The viewer's overview cameras over a board: 60° perspective, clip planes fitted to the board plus grid padding. */
type Overview = Readonly<{ distance: number; elevation: number; near: number; far: number }>;

const overviewCamera = ({ distance, elevation, near, far }: Overview): PerspectiveCamera => {
  const camera = new PerspectiveCamera(60, width / height, near, far);
  const angle = (elevation * Math.PI) / 180;
  camera.up.set(0, 0, 1);
  camera.position.copy(new Vector3(0, -Math.cos(angle), Math.sin(angle)).multiplyScalar(distance));
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return camera;
};

const isBackground = (pixels: Uint8ClampedArray, index: number): boolean =>
  pixels[index]! > 200 && pixels[index + 1]! > 200 && pixels[index + 2]! > 200;

/**
 * Pixels of the farther layer inside the board, two pixels or more from its outline. At the outline the farther
 * layer can rightly show by a fraction of a pixel, since the nearer one stands 22 µm above it with no wall between.
 */
const countFartherLayerInside = (pixels: Uint8ClampedArray, columns: number): number => {
  const rows = pixels.length / 4 / columns;
  let count = 0;
  for (let y = 2; y < rows - 2; y++) {
    for (let x = 2; x < columns - 2; x++) {
      const index = (y * columns + x) * 4;
      if (!(pixels[index + 1]! > pixels[index]! + 60 && pixels[index + 1]! > pixels[index + 2]! + 60)) {
        continue;
      }
      let inside = true;
      for (let dy = -2; dy <= 2 && inside; dy++) {
        for (let dx = -2; dx <= 2 && inside; dx++) {
          inside = !isBackground(pixels, ((y + dy) * columns + x + dx) * 4);
        }
      }
      count += inside ? 1 : 0;
    }
  }
  return count;
};

const countNearerLayer = (pixels: Uint8ClampedArray): number => {
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    count += pixels[index]! > pixels[index + 1]! + 60 && pixels[index]! > pixels[index + 2]! + 60 ? 1 : 0;
  }
  return count;
};

const renderers: RendererInstance[] = [];
afterEach(async () => {
  for (const renderer of renderers.splice(0)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- each renderer drains its owned output before teardown.
      await disposeRendererOutput(renderer);
    } finally {
      renderer.dispose();
    }
  }
});

const webGpuProfile = inject('webGpuProfile');

// Classic WebGL and node WebGL2 write logarithmic fragment depth and carry the bias in the shader; native WebGPU
// carries it in the rasterizer's polygon offset, whose slope is the triangle's own.
const paths = [
  { name: 'classic webgl', backend: 'webgl', nodePipeline: false, family: 'webgl' },
  { name: 'node webgl2', backend: 'webgl', nodePipeline: true, family: 'webgpu' },
  { name: 'native webgpu', backend: 'webgpu', nodePipeline: true, family: 'webgpu' },
] as const;

describe.each(paths)('GLTF surface depth bias on $name', ({ backend, nodePipeline, family }) => {
  it.each([
    { view: 'overview', distance: 62, elevation: 50, near: 45.49, far: 366.1 },
    { view: 'grazing overview', distance: 55, elevation: 7, near: 22.55, far: 341.5 },
    { view: 'far overview', distance: 400, elevation: 40, near: 381.04, far: 2267.5 },
  ])(
    'should show no more of a layer 22 µm under another than unbiased depth does ($view)',
    async ({ distance, elevation, near, far }) => {
      const renderer = await createRenderer('viewport', backend, {
        canvas: document.createElement('canvas'),
        nodePipeline,
      });
      renderers.push(renderer);
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height);
      renderer.setClearColor(0xff_ff_ff, 1);
      installRendererOutput(renderer, webGpuProfile);
      const biased = new Scene();
      biased.add(
        layer({ z: 0, corner: 0, color: 0x00_ff_00, family }),
        layer({ z: layerSeparation, corner: 2, color: 0xff_00_00, family }),
      );
      // The floor: the same layers at their geometric depth. At 400 mm, 22 µm is below a float ulp of view depth,
      // so some of the farther layer shows without any bias; the bias must add none.
      const unbiased = new Scene();
      unbiased.add(
        layer({ z: 0, corner: 0, color: 0x00_ff_00 }),
        layer({ z: layerSeparation, corner: 2, color: 0xff_00_00 }),
      );

      // Speckle moves with the camera: dolly it by fractions of a pixel's motion and count every frame.
      const count = async (scene: Scene): Promise<{ nearer: number; farther: number }> => {
        let nearer = 0;
        let farther = 0;
        for (const dolly of dollies) {
          renderer.render(scene, overviewCamera({ distance: distance * (1 + dolly), elevation, near, far }));
          // oxlint-disable-next-line no-await-in-loop -- one readback per frame, in order.
          const pixels = await captureRendererOutput(renderer);
          expect(pixels.length).toBe(renderer.domElement.width * renderer.domElement.height * 4);
          nearer = Math.max(nearer, countNearerLayer(pixels) / (pixels.length / 4));
          farther += countFartherLayerInside(pixels, renderer.domElement.width);
        }
        return { nearer, farther };
      };
      const floor = await count(unbiased);
      const result = await count(biased);

      // The board is in frame, so an empty frame cannot pass.
      expect(result.nearer).toBeGreaterThan(0.002);
      expect(result.farther).toBeLessThanOrEqual(floor.farther + 8);
    },
  );
});
