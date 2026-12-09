import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { Color, Scene, Vector4 } from 'three';
import { setTransmissionBackdrop, transmissionBackdropKey } from '#graphics/three/transmission-backdrop.js';

describe('setTransmissionBackdrop', () => {
  it('should store an opaque linear backdrop on the scene and report only real changes', () => {
    const scene = new Scene();
    const white = new Color(0xff_ff_ff);
    expect(setTransmissionBackdrop(scene, white)).toBe(true);
    expect(scene.userData[transmissionBackdropKey]).toEqual(new Vector4(1, 1, 1, 1));
    expect(setTransmissionBackdrop(scene, white.clone())).toBe(false);
    expect(setTransmissionBackdrop(scene, new Color(0x17_17_17))).toBe(true);
    expect(setTransmissionBackdrop(scene, undefined)).toBe(true);
    expect(transmissionBackdropKey in scene.userData).toBe(false);
    expect(setTransmissionBackdrop(scene, undefined)).toBe(false);
  });

  it('should require the patched transmission sample in every three entry the viewer can load', () => {
    const require = createRequire(import.meta.url);
    const three = require.resolve('three/src/nodes/functions/PhysicalLightingModel.js');
    const root = three.slice(0, three.indexOf('/src/nodes/'));
    for (const file of [three, `${root}/build/three.webgpu.js`, `${root}/build/three.webgpu.nodes.js`]) {
      const source = readFileSync(file, 'utf8');
      // The key this module writes is the one the patched shader reads.
      expect(source, file).toContain(`scene?.userData.${transmissionBackdropKey}`);
      expect(source, file).toContain('return sample.add( transmissionBackdrop.mul( sample.a.oneMinus() ) );');
    }
  });
});
