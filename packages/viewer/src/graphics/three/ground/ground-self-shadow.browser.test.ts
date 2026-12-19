import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AmbientLight,
  BoxGeometry,
  DirectionalLight,
  Group,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  RenderTarget,
  Scene,
  UnsignedByteType,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { createRenderer } from '#graphics/three/renderer.js';
import { groundBasis, resolveGroundFrame } from '#graphics/three/ground/ground-frame.js';
import { collectGroundCasters, mergeGroundCasters } from '#graphics/three/ground/ground-caster.js';
import {
  GroundSelfShadowBaker,
  GroundSelfShadowLight,
  registerGroundSelfShadow,
} from '#graphics/three/ground/ground-self-shadow.js';

/**
 * The overhead self-shadow on a real GPU, on both node backends, as the viewport configures them: a pillar standing on
 * a plate off its centre must darken the plate at its foot on every side, leave the plate far from it (its mirror image
 * across the plate included, which an atlas read upside down would shade) exactly as lit as without the term, and never
 * shade the pillar's own top.
 */

const setupTimeout = 120_000;
const size = 128;
/** The plate spans ±50 across and along; the camera sees exactly that from above. */
const half = 50;
/** The pillar stands off centre along +y. */
const pillarY = 20;

const createModel = (): Group => {
  const group = new Group();
  const material = new MeshStandardMaterial({ color: 0xff_ff_ff, roughness: 1, metalness: 0 });
  const plate = new Mesh(new BoxGeometry(2 * half, 2 * half, 2), material);
  plate.position.set(0, 0, 1);
  const pillar = new Mesh(new BoxGeometry(20, 20, 40), material);
  pillar.position.set(0, pillarY, 22);
  group.add(plate, pillar);
  group.updateMatrixWorld(true);
  return group;
};

/** Red per pixel, `[row][column]`, row 0 at `y = -half`: WebGPU reads rows from the top, WebGL 2 from the bottom. */
const readRed = async (renderer: WebGPURenderer, target: RenderTarget, rowZeroAtTop: boolean): Promise<number[][]> => {
  const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size);
  return Array.from({ length: size }, (_, row) => {
    const source = rowZeroAtTop ? size - 1 - row : row;
    return Array.from({ length: size }, (_, column) => pixels[(source * size + column) * 4]! / 255);
  });
};

/** The pixel over world `(x, y)`. */
const at = (image: number[][], x: number, y: number): number =>
  image[Math.round(((y + half) / (2 * half)) * (size - 1))]![Math.round(((x + half) / (2 * half)) * (size - 1))]!;

describe.each(['webgpu', 'webgl'] as const)('ground self-shadow on %s', (backend) => {
  let renderer: WebGPURenderer;
  const baker = new GroundSelfShadowBaker('full');
  const light = new GroundSelfShadowLight(baker);
  const target = new RenderTarget(size, size, { type: UnsignedByteType });

  beforeAll(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    renderer = (await createRenderer('viewport', backend, { canvas, nodePipeline: true })) as unknown as WebGPURenderer;
    registerGroundSelfShadow(renderer);
  }, setupTimeout);

  afterAll(() => {
    baker.dispose();
    target.dispose();
    renderer.dispose();
  });

  it('should darken the plate at the foot of the pillar and nowhere far from it', async () => {
    const model = createModel();
    const basis = groundBasis('z');
    const frame = resolveGroundFrame({
      bounds: { min: [-half, -half, 0], max: [half, half, 42] },
      basis,
      originLevel: 0,
      tier: 'full',
    })!;
    baker.bake(renderer, { caster: mergeGroundCasters(collectGroundCasters(model)), frame, basis });

    const scene = new Scene();
    const key = new DirectionalLight(0xff_ff_ff, 1);
    key.position.set(0, 0, 100);
    scene.add(model, new AmbientLight(0xff_ff_ff, 1), key, light);
    const camera = new OrthographicCamera(-half, half, half, -half, 1, 200);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const render = async (active: boolean): Promise<number[][]> => {
      light.setActive(active, 'light');
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      return readRed(renderer, target, backend === 'webgpu');
    };
    const lit = await render(false);
    const shadowed = await render(true);

    for (const [x, y] of [
      [13, pillarY],
      [-13, pillarY],
      [0, pillarY + 13],
      [0, pillarY - 13],
    ] as const) {
      expect(at(shadowed, x, y)).toBeLessThan(at(lit, x, y) * 0.93);
    }
    // Further from the foot, less of the sky is hidden.
    expect(at(shadowed, 25, pillarY)).toBeGreaterThan(at(shadowed, 13, pillarY));
    // Beyond the pillar's reach, at its mirror image and on its own top, the plate is exactly as lit.
    for (const [x, y] of [
      [45, -45],
      [-45, -45],
      [0, -pillarY],
      [0, pillarY],
    ] as const) {
      expect(Math.abs(at(shadowed, x, y) - at(lit, x, y))).toBeLessThanOrEqual(1 / 255);
    }
  });
});
