import { describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Mesh, PerspectiveCamera } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import { groundBasis, resolveGroundFrame } from '#graphics/three/ground/ground-frame.js';
import { mergeGroundCasters, simplifyGroundCaster } from '#graphics/three/ground/ground-caster.js';
import type { FieldGroundCaster } from '#graphics/three/ground/ground-caster.js';
import { KeyLight } from '#graphics/three/ground/ground-self-shadow.js';

const { key } = viewerRenderProfile.lighting;

const cameraAt = (z: number): PerspectiveCamera => {
  const camera = new PerspectiveCamera();
  camera.position.set(10, 0, z);
  camera.updateMatrixWorld();
  return camera;
};

describe('KeyLight', () => {
  it('should hold one tile per light sample without a depth buffer and release them on dispose', () => {
    const keyLight = new KeyLight('coarse');
    const released = vi.fn();
    keyLight.target.addEventListener('dispose', released);
    const tiles = (keyLight.target.width * keyLight.target.height) / key.tile.coarse ** 2;

    expect(tiles).toBeGreaterThanOrEqual(key.samples);
    expect(keyLight.target.depthBuffer).toBe(false);
    keyLight.dispose();

    expect(released).toHaveBeenCalledOnce();
  });

  it('should replace the headlamp and part of the environment above the floor, and hand both back below it', () => {
    const keyLight = new KeyLight('coarse');
    keyLight.aim(groundBasis('z'));

    expect(keyLight.apply(cameraAt(10), 1)).toStrictEqual({ headlamp: 0, environment: key.environment });
    expect(keyLight.apply(cameraAt(-10), 1)).toStrictEqual({ headlamp: 1, environment: 1 });
    keyLight.dispose();
  });

  it.each(['x', 'y', 'z'] as const)('should stand above the floor at its elevation with %s up', (up) => {
    const keyLight = new KeyLight('coarse');
    keyLight.aim(groundBasis(up));

    expect(keyLight.light.position[up]).toBeCloseTo(Math.sin((key.elevationDegrees * Math.PI) / 180), 6);
    keyLight.dispose();
  });

  describe('bake', () => {
    const basis = groundBasis('z');
    const frame = resolveGroundFrame({
      bounds: { min: [-1, -1, 0], max: [1, 1, 2] },
      basis,
      originLevel: 0,
      tier: 'coarse',
      hasKey: true,
    })!;
    const createField = () => {
      const state = { revision: 0 };
      const drawKeyTile = vi.fn<FieldGroundCaster['drawKeyTile']>();
      const field: FieldGroundCaster = {
        revision: () => state.revision,
        trace: async () => undefined,
        bounds: () => ({ min: [-4, -1, 0], max: [1, 1, 3] }),
        drawKeyTile,
      };
      return { state, field, drawKeyTile };
    };
    /* eslint-disable @typescript-eslint/naming-convention -- three's own method names. */
    const renderer = {
      reversedDepthBuffer: false,
      autoClear: true,
      getRenderTarget: () => undefined,
      getMRT: () => undefined,
      getClearColor: (color: unknown) => color,
      getClearAlpha: () => 1,
      setRenderTarget: () => undefined,
      setMRT: () => undefined,
      setClearColor: () => undefined,
      clear: () => undefined,
      render: () => undefined,
    } as unknown as WebGPURenderer;
    /* eslint-enable @typescript-eslint/naming-convention -- three's own method names end here. */

    it('should have every field draw itself into every tile, over bounds that hold all of it', () => {
      const keyLight = new KeyLight('coarse');
      const { field, drawKeyTile } = createField();
      keyLight.bake(renderer, { surfaces: { meshes: mergeGroundCasters([]), fields: [field] }, frame, basis });

      expect(drawKeyTile).toHaveBeenCalledTimes(key.samples);
      const tile = drawKeyTile.mock.calls[0]![1];
      // Wider than the frame, which was measured from a coarse sample of the field.
      expect(tile.corner[0]).toBeLessThanOrEqual(-4);
      expect(tile.range).toBeGreaterThanOrEqual(3);
      keyLight.dispose();
    });

    it('should stop a bake whose field changes shape, and start over for the new one', () => {
      const keyLight = new KeyLight('coarse');
      const { state, field, drawKeyTile } = createField();
      const input = { surfaces: { meshes: mergeGroundCasters([]), fields: [field] }, frame, basis };
      keyLight.beginBake(input);
      keyLight.continueBake(renderer, 1);
      expect(drawKeyTile).toHaveBeenCalledOnce();
      expect(keyLight.isBaking).toBe(true);

      state.revision += 1;
      expect(keyLight.isBaking).toBe(false);
      keyLight.continueBake(renderer, 1);
      expect(drawKeyTile).toHaveBeenCalledOnce();

      keyLight.bake(renderer, input);
      expect(keyLight.isBaking).toBe(false);
      expect(drawKeyTile).toHaveBeenCalledTimes(1 + key.samples);
      keyLight.dispose();
    });

    it('should show the shadow only while a finished bake matches its fields', () => {
      const keyLight = new KeyLight('coarse');
      const { state, field } = createField();
      keyLight.showShadow(true);
      expect(keyLight.isShadowShown).toBe(false);

      keyLight.beginBake({ surfaces: { meshes: mergeGroundCasters([]), fields: [field] }, frame, basis });
      keyLight.continueBake(renderer, key.samples - 1);
      keyLight.showShadow(true);
      expect(keyLight.isShadowShown).toBe(false);

      keyLight.continueBake(renderer, 1);
      keyLight.showShadow(true);
      expect(keyLight.isShadowShown).toBe(true);

      state.revision += 1;
      keyLight.showShadow(true);
      expect(keyLight.isShadowShown).toBe(false);
      keyLight.dispose();
    });

    it('should take no caster that only resembles the drawn surface', () => {
      const surface = mergeGroundCasters([new Mesh(new BoxGeometry())]);
      const simplified = simplifyGroundCaster(surface, { up: basis.up, floor: 0, lockBand: 0 });
      type Meshes = Parameters<KeyLight['bake']>[1]['surfaces']['meshes'];
      const isAccepted = (meshes: Meshes): boolean => meshes.isDrawnSurface;

      expect(isAccepted(surface)).toBe(true);
      // @ts-expect-error -- a simplified caster shades the surface it stands in for falsely.
      isAccepted(simplified);
    });
  });
});
