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
import { groundBasis, keyLightDirection, resolveGroundFrame } from '#graphics/three/ground/ground-frame.js';
import { collectGroundCasters, mergeGroundCasters } from '#graphics/three/ground/ground-caster.js';
import { KeyLight } from '#graphics/three/ground/ground-self-shadow.js';

/**
 * The key light and its shadow on a real GPU, on both node backends, as the viewport configures them: a pillar on a
 * plate must shade the plate on the side away from the key and nowhere else, whatever order the lights were made in.
 */

const setupTimeout = 120_000;
const size = 128;
/** The plate spans ±50 across and along; the camera sees exactly that from above. */
const half = 50;
const pillarHeight = 20;

const createModel = (): Group => {
  const group = new Group();
  const material = new MeshStandardMaterial({ color: 0x80_80_80, roughness: 1, metalness: 0 });
  const plate = new Mesh(new BoxGeometry(2 * half, 2 * half, 2), material);
  plate.position.set(0, 0, 1);
  const pillar = new Mesh(new BoxGeometry(16, 16, pillarHeight), material);
  pillar.position.set(0, 0, 2 + pillarHeight / 2);
  // As short beside the plate as a chip resistor is on a board: 0.35 mm on 100 mm.
  const chip = new Mesh(new BoxGeometry(4, 4, 0.35), material);
  chip.position.set(-30, 30, 2.175);
  group.add(plate, pillar, chip);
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

describe.each(['webgpu', 'webgl'] as const)('key light on %s', (backend) => {
  let renderer: WebGPURenderer;
  const target = new RenderTarget(size, size, { type: UnsignedByteType });

  beforeAll(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    renderer = (await createRenderer('viewport', backend, { canvas, nodePipeline: true })) as unknown as WebGPURenderer;
  }, setupTimeout);

  afterAll(() => {
    target.dispose();
    renderer.dispose();
  });

  // Three builds light nodes in the order the lights were made, not the order they joined the scene.
  it.each(['before', 'after'] as const)(
    'should shade only its own light, away from itself, when made %s the headlamp',
    async (order) => {
      const studio = (): [AmbientLight, DirectionalLight] => {
        const headlamp = new DirectionalLight(0xff_ff_ff, 0.5);
        headlamp.position.set(0, 0, 100);
        return [new AmbientLight(0xff_ff_ff, 0.5), headlamp];
      };
      const [earlyKey, lights, lateKey] =
        order === 'before' ? [new KeyLight('full'), studio(), undefined] : [undefined, studio(), new KeyLight('full')];
      const keyLight = (earlyKey ?? lateKey)!;
      const model = createModel();
      const basis = groundBasis('z');
      const frame = resolveGroundFrame({
        bounds: { min: [-half, -half, 0], max: [half, half, 2 + pillarHeight] },
        basis,
        originLevel: 0,
        tier: 'full',
        hasKey: true,
      })!;
      keyLight.aim(basis);
      keyLight.bake(renderer, { caster: mergeGroundCasters(collectGroundCasters(model)), frame, basis });
      const scene = new Scene();
      scene.add(model, ...lights, keyLight.light);
      const camera = new OrthographicCamera(-half, half, half, -half, 1, 200);
      camera.position.set(0, 0, 100);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();

      const render = async (level: number, isShadowed: boolean, view = camera): Promise<number[][]> => {
        keyLight.apply(view, level);
        keyLight.isShadowed = isShadowed;
        renderer.setRenderTarget(target);
        renderer.render(scene, view);
        renderer.setRenderTarget(null);
        return readRed(renderer, target, backend === 'webgpu');
      };
      const studioOnly = await render(0, true);
      const lit = await render(0.4, false);
      const shadowed = await render(0.4, true);

      const [across, along] = keyLightDirection;
      const length = Math.hypot(across, along);
      const awayFromKey = (distance: number): [number, number] => [
        (-across / length) * distance,
        (-along / length) * distance,
      ];
      expect(at(lit, 40, 40)).toBeGreaterThan(at(studioOnly, 40, 40) * 1.5);
      // In the umbra the key is gone and the rest of the light is untouched.
      const umbra = awayFromKey(14);
      expect(at(shadowed, ...umbra)).toBeLessThan(at(lit, ...umbra) * 0.7);
      expect(Math.abs(at(shadowed, ...umbra) - at(studioOnly, ...umbra))).toBeLessThanOrEqual(1 / 255);
      // The penumbra ramps: the shadow's end is neither lit nor dark.
      const end = awayFromKey(8.5 + pillarHeight * length);
      expect(at(shadowed, ...end)).toBeLessThan(at(lit, ...end) - 0.02);
      expect(at(shadowed, ...end)).toBeGreaterThan(at(studioOnly, ...end) + 0.02);
      // Towards the key, on the pillar's own top, and out of its reach, nothing changes.
      for (const [x, y] of [awayFromKey(-14), [0, 0], [40, 40], [-40, -40], [-30, 30]] as const) {
        expect(Math.abs(at(shadowed, x, y) - at(lit, x, y))).toBeLessThanOrEqual(1 / 255);
      }

      // Up close, the chip shades the plate right at its foot, away from the key and not towards it.
      const near = 4;
      const closeUp = new OrthographicCamera(-near, near, near, -near, 1, 200);
      closeUp.position.set(-30, 30, 100);
      closeUp.lookAt(-30, 30, 0);
      closeUp.updateMatrixWorld();
      const chipLit = await render(0.4, false, closeUp);
      const chipShadowed = await render(0.4, true, closeUp);
      const shade = (x: number): number => at(chipShadowed, (x * half) / near, 0) / at(chipLit, (x * half) / near, 0);
      expect(shade(2.1)).toBeLessThan(0.8);
      expect(shade(-2.4)).toBeGreaterThan(0.98);
      expect(shade(0)).toBeGreaterThan(0.98);
      expect(shade(3)).toBeGreaterThan(0.98);
      keyLight.dispose();
    },
  );
});
