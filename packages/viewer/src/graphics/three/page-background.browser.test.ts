import { afterEach, describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  Color,
  DirectionalLight,
  Mesh,
  MeshPhysicalMaterial,
  PerspectiveCamera,
  RenderTarget,
  Scene,
  SRGBColorSpace,
} from 'three';
import { WebGLBackend, WebGPUBackend } from 'three/webgpu';
import { createRenderer } from '#graphics/three/renderer.js';
import { retireTransmissionCopy } from '#graphics/three/transmission-retirement.js';
import { resolvePageBackdrop, setPageBackground } from '#graphics/three/page-background.js';

const size = 64;
const centre = ((size / 2) * size + size / 2) * 4;

type Pixel = { red: number; green: number; blue: number; alpha: number };

const pixelAt = (pixels: ArrayLike<number>, offset: number): Pixel => ({
  red: pixels[offset] ?? 0,
  green: pixels[offset + 1] ?? 0,
  blue: pixels[offset + 2] ?? 0,
  alpha: pixels[offset + 3] ?? 0,
});

describe('page background', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      cleanup();
    }
  });

  it.each(['webgpu', 'webgl'] as const)(
    'should tint the page colour through a coloured lens once the scene draws it on %s',
    async (backendName) => {
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      const renderer = await createRenderer('showcase', backendName, canvas);
      expect(renderer.backend).toBeInstanceOf(backendName === 'webgpu' ? WebGPUBackend : WebGLBackend);
      renderer.setClearColor(0x00_00_00, 0);
      const geometry = new BoxGeometry(1, 1, 0.2);
      // A red lens: transmission tints by the base colour, as the LED lenses of a glTF pack do.
      const material = new MeshPhysicalMaterial({
        color: 0xff_20_20,
        transmission: 1,
        roughness: 0,
        metalness: 0,
        thickness: 0.2,
      });
      // Nothing opaque behind the lens: only the page, which the canvas does not draw.
      const scene = new Scene();
      scene.add(new Mesh(geometry, material), new DirectionalLight(0xff_ff_ff, 0.2));
      const camera = new PerspectiveCamera(45, 1, 0.01, 10);
      camera.position.z = 2;
      cleanups.push(() => {
        material.dispose();
        geometry.dispose();
        renderer.dispose();
        canvas.remove();
      });
      // One target per draw: on three r184's WebGL backend a second render into the same bare target samples a black
      // transmission copy whatever the background (measured 2026-12-09); the viewer's scene pass is unaffected.
      const draw = async (): Promise<{ lens: Pixel; empty: Pixel }> => {
        const target = new RenderTarget(size, size);
        renderer.setRenderTarget(target);
        renderer.clear();
        renderer.render(scene, camera);
        const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size);
        retireTransmissionCopy(target);
        target.dispose();
        return { lens: pixelAt(pixels, centre), empty: pixelAt(pixels, 0) };
      };

      // A transparent canvas: three's transmission has no light behind the lens, so it is black and part-transparent
      // and the page shows through it untinted (three.js #22009, #25016).
      const upstream = await draw();
      expect(upstream.lens.alpha).toBeLessThan(230);
      expect(upstream.lens.red).toBeLessThan(40);

      expect(setPageBackground(scene, new Color(0xff_ff_ff))).toBe(true);
      const tinted = await draw();
      console.log('TINT', backendName, JSON.stringify(tinted));
      // Opaque and red: the lens tints the white page as it tints an opaque board.
      expect(tinted.lens.alpha).toBeGreaterThanOrEqual(254);
      expect(tinted.lens.red).toBeGreaterThan(200);
      expect(tinted.lens.green).toBeLessThan(tinted.lens.red / 2);
      expect(tinted.lens.blue).toBeLessThan(tinted.lens.red / 2);
      // Elsewhere the frame is the page colour.
      expect(tinted.empty).toEqual({ red: 255, green: 255, blue: 255, alpha: 255 });

      // A dark page darkens what the lens passes.
      expect(setPageBackground(scene, new Color(0x17_17_17))).toBe(true);
      const dark = await draw();
      expect(dark.lens.alpha).toBeGreaterThanOrEqual(254);
      expect(dark.lens.red).toBeLessThan(tinted.lens.red / 4);

      expect(setPageBackground(scene, undefined)).toBe(true);
      expect(await draw()).toEqual(upstream);
    },
  );

  it('should resolve the colour the page paints behind the canvas through translucent and oklch layers', () => {
    const page = document.createElement('div');
    page.style.backgroundColor = 'oklch(0.205 0 0)';
    const panel = document.createElement('div');
    panel.style.backgroundColor = 'rgb(255 0 0 / 0.5)';
    const canvas = document.createElement('canvas');
    panel.append(canvas);
    page.append(panel);
    document.body.append(page);
    cleanups.push(() => {
      page.remove();
    });

    const srgb = resolvePageBackdrop(canvas).getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace);
    // Half red over #171717: (255 + 23) / 2 = 139 and 23 / 2 = 11.5, each within a rounding step.
    expect(Math.abs(srgb.r * 255 - 139)).toBeLessThanOrEqual(2);
    expect(Math.abs(srgb.g * 255 - 11.5)).toBeLessThanOrEqual(2);
    expect(Math.abs(srgb.b * 255 - 11.5)).toBeLessThanOrEqual(2);

    page.style.backgroundColor = '';
    panel.style.backgroundColor = '';
    // No ancestor paints: the browser shows white.
    expect(resolvePageBackdrop(canvas).getHex()).toBe(0xff_ff_ff);
  });
});
