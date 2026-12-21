import { describe, expect, it, vi } from 'vitest';
import { Group, Mesh, PointLight, SpotLight, Vector3 } from 'three';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import {
  collectPoolLights,
  createGroundLightPool,
  findPoolLights,
  readPoolLights,
} from '#graphics/three/ground/ground-light-pool.js';
import { groundBasis, resolveGroundFrame } from '#graphics/three/ground/ground-frame.js';

const emitterLight = <T extends PointLight | SpotLight>(light: T): T => {
  light.name = 'Tau emitter light';
  return light;
};

describe('collectPoolLights', () => {
  it('should read the derived emitter lights in world space, with spot axes', () => {
    const root = new Group();
    root.position.set(10, 0, 0);
    const bulb = emitterLight(new PointLight(0xff_00_00, 5));
    bulb.position.set(0, 0, 2);
    const panel = emitterLight(new SpotLight(0xff_ff_ff, 3));
    panel.position.set(0, 0, 4);
    panel.target.position.set(0, 0, 3);
    const studio = new PointLight(0xff_ff_ff, 100);
    root.add(bulb, panel, panel.target, studio, new Mesh());
    root.updateMatrixWorld(true);

    const lights = collectPoolLights(root);

    expect(lights).toHaveLength(2);
    expect(lights[0]!.position.toArray()).toEqual([10, 0, 2]);
    expect(lights[0]!.radiantColor.toArray()).toEqual([5, 0, 0]);
    expect(lights[0]!.direction.lengthSq()).toBe(0);
    expect(lights[1]!.direction.toArray()).toEqual([0, 0, -1]);
  });

  it('should skip hidden lights and keep at most the profile maximum', () => {
    const root = new Group();
    const { maxLights } = viewerRenderProfile.emission.lights;
    for (let index = 0; index < maxLights + 2; index++) {
      root.add(emitterLight(new PointLight(0xff_ff_ff, 1)));
    }
    root.children[0]!.visible = false;

    expect(collectPoolLights(root)).toHaveLength(maxLights);
  });
});

describe('readPoolLights', () => {
  it('should follow found lights as the model moves, reusing its entries and walking nothing', () => {
    const root = new Group();
    const bulb = emitterLight(new PointLight(0xff_ff_ff, 2));
    bulb.position.set(0, 0, 1);
    root.add(bulb);
    root.updateMatrixWorld(true);
    const sources = findPoolLights(root);
    const walk = vi.spyOn(root, 'traverseVisible');
    const out = readPoolLights(sources);
    const [entry] = out;

    root.position.set(3, 0, 0);
    root.updateMatrixWorld(true);
    expect(readPoolLights(sources, out)).toBe(out);

    expect(out[0]).toBe(entry);
    expect(entry!.position.toArray()).toEqual([3, 0, 1]);
    expect(walk).not.toHaveBeenCalled();
  });
});

describe('createGroundLightPool', () => {
  it('should draw only once placed, lit and faded in', () => {
    const pool = createGroundLightPool();
    const basis = groundBasis('z');
    const frame = resolveGroundFrame({
      bounds: { min: [-1, -1, 0], max: [1, 1, 1] },
      basis,
      originLevel: 0,
      tier: 'full',
    });
    const light = { position: new Vector3(0, 0, 1), radiantColor: new Vector3(1, 1, 1), direction: new Vector3() };

    pool.setLights([light]);
    pool.setFade(1);
    expect(pool.mesh.visible).toBe(false);

    pool.update(frame!, basis);
    expect(pool.mesh.visible).toBe(true);
    expect(pool.mesh.geometry.boundingSphere!.radius).toBeCloseTo(
      Math.SQRT2 * viewerRenderProfile.presentations.lightsOn.floorPool.extent * frame!.diagonal,
      5,
    );

    pool.setFade(0);
    expect(pool.mesh.visible).toBe(false);
    pool.setScheme('dark');
    pool.setFade(1);
    pool.setLights([]);
    expect(pool.mesh.visible).toBe(false);
    pool.dispose();
  });
});
