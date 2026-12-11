import { afterEach, expect, it } from 'vitest';
import {
  BoxGeometry,
  Color,
  DirectionalLight,
  Mesh,
  MeshPhysicalMaterial,
  PerspectiveCamera,
  RenderTarget,
  Scene,
} from 'three';
import { WebGLBackend, WebGPUBackend } from 'three/webgpu';
import type { WebGPURenderer } from 'three/webgpu';
import { createRenderer } from '#graphics/three/renderer.js';
import { transmissionLayerings } from '#graphics/three/transmission-layering.js';
import { retireTransmissionCopy } from '#graphics/three/transmission-retirement.js';

const size = 64;
const pixel = (pixels: ArrayLike<number>, x: number, y: number): number[] =>
  Array.from({ length: 4 }, (_, channel) => pixels[(y * size + x) * 4 + channel] ?? 0);

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    cleanup();
  }
});

it.each(['webgpu', 'webgl'] as const)(
  'should show a coloured lens through the lens in front of it on %s',
  async (backendName) => {
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    // The viewport's node pipeline, as the viewer creates it on both backends.
    const renderer = (await createRenderer('viewport', backendName, { canvas, nodePipeline: true })) as WebGPURenderer;
    expect(renderer.backend).toBeInstanceOf(backendName === 'webgpu' ? WebGPUBackend : WebGLBackend);
    const geometry = new BoxGeometry(1, 1, 0.2);
    const lens = (color: number) =>
      new MeshPhysicalMaterial({ color, transmission: 1, roughness: 0, metalness: 0, thickness: 0.2 });
    const red = lens(0xff_10_10);
    const green = lens(0x10_ff_10);
    // A red lens in front of a green one, offset so the green lens also shows beside it, over a white backdrop.
    const front = new Mesh(geometry, red);
    const back = new Mesh(geometry, green);
    back.position.set(0.5, 0, -0.6);
    const scene = new Scene();
    scene.background = new Color(0xff_ff_ff);
    scene.add(front, new DirectionalLight(0xff_ff_ff, 0.2));
    const camera = new PerspectiveCamera(45, 1, 0.01, 10);
    camera.position.z = 3;
    cleanups.push(() => {
      red.dispose();
      green.dispose();
      geometry.dispose();
      renderer.dispose();
      canvas.remove();
    });
    // One target per draw (three r184's WebGL backend samples a stale copy on a second render into a bare target).
    const draw = async (): Promise<Uint8Array<ArrayBuffer>> => {
      const target = new RenderTarget(size, size);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      const pixels = new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size));
      retireTransmissionCopy(target);
      target.dispose();
      return pixels;
    };
    const layering = transmissionLayerings.get(renderer);
    expect(layering).toBeDefined();
    // Where the lenses overlap: right of centre, inside the front lens and in front of the green one.
    const overlap = [40, 32] as const;

    const alone = await draw();
    expect(layering!.stats).toEqual({ draws: 1, refreshes: 0, needed: 0, capped: 0 });
    const [redAlone] = pixel(alone, ...overlap);
    expect(redAlone).toBeGreaterThan(150);

    scene.add(back);
    const stacked = await draw();
    // One extra copy, before the front lens: it now refracts the green lens, and red through green is dark.
    expect(layering!.stats).toEqual({ draws: 2, refreshes: 1, needed: 1, capped: 0 });
    const [redStacked, greenStacked] = pixel(stacked, ...overlap);
    expect(redStacked).toBeLessThan(redAlone! / 2);
    expect(greenStacked).toBeLessThan(redAlone! / 2);
    // Outside the overlap the frame is unchanged: the left edge of the front lens shows the backdrop as before.
    expect(pixel(stacked, 22, 32)).toEqual(pixel(alone, 22, 32));
  },
);
