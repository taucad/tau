import { describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import { groundBasis } from '#graphics/three/ground/ground-frame.js';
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
});
