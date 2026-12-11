import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  BoxGeometry,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  RenderTarget,
  Scene,
} from 'three';
import type { Texture } from 'three';
import { ViewportTextureNode } from 'three/webgpu';
import type { WebGPURenderer } from 'three/webgpu';
import { viewportOpaqueMipTexture } from 'three/tsl';
import { expect, it, vi } from 'vitest';
import { createTransmissionLayering, screenRect } from '#graphics/three/transmission-layering.js';

const lens = new MeshPhysicalMaterial({ transmission: 1 });
const geometry = new BoxGeometry(1, 1, 1);

/** A camera looking down -Z from z = 10: every unit cube at the origin overlaps, one at x = 4 does not. */
const setup = (maxRefreshes?: number) => {
  const target = new RenderTarget(64, 64);
  const copied: Array<{ texture: Texture; generateMipmaps: boolean }> = [];
  const renderer = {
    info: { calls: 1 },
    getRenderTarget: () => target,
    getCanvasTarget: () => null,
    copyFramebufferToTexture: vi.fn((texture: Texture) => {
      copied.push({ texture, generateMipmaps: texture.generateMipmaps });
    }),
  };
  const layering = createTransmissionLayering(renderer as unknown as WebGPURenderer, maxRefreshes);
  const camera = new PerspectiveCamera(30, 1, 0.1, 100);
  camera.position.z = 10;
  camera.updateMatrixWorld();
  const scene = new Scene();
  const mesh = (x: number, z = 0, material = lens) => {
    const object = new Mesh(geometry, material);
    object.position.set(x, 0, z);
    object.updateMatrixWorld();
    return object;
  };
  const draw = (object: Mesh, backSide = false) => {
    layering.beforeDraw(object, scene, camera, object.material as MeshPhysicalMaterial, backSide);
  };
  return { renderer, layering, target, copied, scene, mesh, draw };
};

it('should leave the first transmissive draw of a render to Three and refresh before an overlapping one', () => {
  const { renderer, layering, target, copied, mesh, draw } = setup();
  draw(mesh(0, -2));
  expect(renderer.copyFramebufferToTexture).not.toHaveBeenCalled();
  draw(mesh(0.3, 0));
  expect(copied).toHaveLength(1);
  const shared = viewportOpaqueMipTexture();
  if (!(shared instanceof ViewportTextureNode)) {
    throw new TypeError('Unexpected viewport texture implementation');
  }
  // The very copy every transmissive material of this target samples, with its mip chain rebuilt.
  expect(copied[0]!.texture).toBe(shared.getTextureForReference(target));
  expect(copied[0]!.generateMipmaps).toBe(true);
  expect(copied[0]!.texture.generateMipmaps).toBe(false);
  expect(layering.stats).toEqual({ draws: 2, refreshes: 1, needed: 1, capped: 0 });
});

it('should not copy for side-by-side lenses, opaque draws, back-side passes or overrides', () => {
  const { renderer, layering, scene, mesh, draw } = setup();
  draw(mesh(-4));
  draw(mesh(4));
  draw(mesh(-4, 1, new MeshStandardMaterial() as unknown as MeshPhysicalMaterial));
  draw(mesh(-4, 1), true);
  // oxlint-disable-next-line tau-lint/no-scene-override-material -- Asserts that override passes (shadow, pick) are skipped.
  scene.overrideMaterial = new MeshStandardMaterial();
  draw(mesh(-4, 1));
  expect(renderer.copyFramebufferToTexture).not.toHaveBeenCalled();
  expect(layering.stats).toEqual({ draws: 2, refreshes: 0, needed: 0, capped: 0 });
});

it('should copy once per overlapping layer, forget what a copy captured, and restart each render', () => {
  const { renderer, layering, mesh, draw } = setup();
  // Two columns of three lenses, sorted back to front as Three sorts its transparent list.
  for (const z of [-2, -1, 0]) {
    draw(mesh(-4, z));
    draw(mesh(4, z));
  }
  expect(layering.stats).toEqual({ draws: 6, refreshes: 2, needed: 2, capped: 0 });
  renderer.info.calls += 1;
  draw(mesh(0));
  expect(layering.stats).toEqual({ draws: 1, refreshes: 0, needed: 0, capped: 0 });
});

it('should spend the refresh budget on the frontmost layers once a view settles', () => {
  const { renderer, layering, mesh, draw } = setup(1);
  /** Draws four stacked lenses back to front and returns the depth of each lens a copy preceded. */
  const frame = (): number[] => {
    renderer.info.calls += 1;
    const copiedBefore: number[] = [];
    for (const z of [-3, -2, -1, 0]) {
      const copies = renderer.copyFramebufferToTexture.mock.calls.length;
      draw(mesh(0, z));
      if (renderer.copyFramebufferToTexture.mock.calls.length > copies) {
        copiedBefore.push(z);
      }
    }
    return copiedBefore;
  };
  // The first frame cannot know its demand: it spends the budget on the second layer.
  expect(frame()).toEqual([-2]);
  expect(layering.stats).toEqual({ draws: 4, refreshes: 1, needed: 3, capped: 2 });
  // Settled, it leaves out the two rearmost refreshes and copies before the front lens alone.
  expect(frame()).toEqual([0]);
  expect(layering.stats).toEqual({ draws: 4, refreshes: 1, needed: 3, capped: 2 });
});

it('should treat an object crossing the camera plane as covering the screen', () => {
  const camera = new PerspectiveCamera(30, 1, 0.1, 100);
  camera.position.z = 0.2;
  camera.updateMatrixWorld();
  const object = new Mesh(geometry, lens);
  object.updateMatrixWorld();
  const rect = new Float32Array(4);
  screenRect(object, camera, rect);
  expect([...rect]).toEqual([-1, -1, 1, 1]);
  camera.position.z = 10;
  camera.updateMatrixWorld();
  screenRect(object, camera, rect);
  expect(rect[0]).toBeGreaterThan(-1);
  expect(rect[0]).toBeLessThan(0);
  expect(rect[2]).toBeCloseTo(-rect[0]!, 5);
});

it('should pin the upstream draw order and copy contract it relies on', () => {
  const require = createRequire(import.meta.url);
  const renderer = readFileSync(require.resolve('three/src/renderers/common/Renderer.js'), 'utf8');
  // One render id per render call, from the monotonic call counter.
  expect(renderer).toContain('nodeFrame.renderId = this.info.calls;');
  // The render-object function receives the double-sided back pass id; transmissive draws are transparent.
  expect(renderer).toContain("this._renderObjects( doublePassList, camera, scene, lightsNode, 'backSide' );");
  const list = readFileSync(require.resolve('three/src/renderers/common/RenderList.js'), 'utf8');
  expect(list).toContain('material.transmission > 0');
  // Three's own copy (ViewportTextureNode and the shared front-side sample) is pinned by transmission-retirement.test.ts.
});
