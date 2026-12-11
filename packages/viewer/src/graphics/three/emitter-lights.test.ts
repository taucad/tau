import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  Color,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  PointLight,
  SpotLight,
  Vector3,
} from 'three';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import { attachEmitterLights, deriveEmitterLights } from '#graphics/three/emitter-lights.js';
import { gltfSurfacePresentationTag } from '#graphics/three/utils/gltf-surface-batches.js';

const { gain, maxLights } = viewerRenderProfile.emission.lights;
const source = ([r, g, b]: readonly [number, number, number], strength = 1): MeshStandardMaterial =>
  new MeshStandardMaterial({ emissive: new Color(r, g, b), emissiveIntensity: strength });

describe('deriveEmitterLights', () => {
  it('should make a closed body a point light of L·A/4 at its centroid, coloured by its hue', () => {
    const root = new Group();
    const bulb = new Mesh(new BoxGeometry(2, 2, 2), source([1, 0.5, 0], 2));
    bulb.position.set(1, 2, 3);
    root.add(bulb);
    const [light, ...rest] = deriveEmitterLights(root);
    expect(rest).toHaveLength(0);
    expect(light!.kind).toBe('point');
    expect(light!.position.distanceTo(new Vector3(1, 2, 3))).toBeLessThan(1e-9);
    // Peak radiance 2, area 24.
    expect(light!.intensity).toBeCloseTo((2 * 24 * gain) / 4);
    expect(light!.color.toArray()).toEqual([1, 0.5, 0]);
    expect(light!.parent).toBe(root);
  });

  it('should make a flat patch a spot light of L·A facing its normal, in world units', () => {
    const root = new Group();
    root.scale.setScalar(10);
    const lens = new Mesh(new PlaneGeometry(1, 1), source([0, 1, 0]));
    root.add(lens);
    const [light] = deriveEmitterLights(root);
    expect(light!.kind).toBe('spot');
    expect(light!.direction.toArray()).toEqual([0, 0, 1]);
    expect(light!.intensity).toBeCloseTo(100 * gain);
  });

  it('should skip dim tints, hidden parts and batched presentation copies, and keep the strongest few', () => {
    const root = new Group();
    root.add(new Mesh(new BoxGeometry(), source([0.2, 0.2, 0.2])));
    const hidden = new Mesh(new BoxGeometry(), source([1, 1, 1]));
    hidden.visible = false;
    root.add(hidden);
    const batches = new Group();
    batches.userData[gltfSurfacePresentationTag] = true;
    batches.add(new Mesh(new BoxGeometry(), source([1, 1, 1])));
    root.add(batches);
    expect(deriveEmitterLights(root)).toHaveLength(0);
    for (let index = 0; index <= maxLights; index++) {
      root.add(new Mesh(new BoxGeometry(), source([1, 1, 1], index + 1)));
    }
    const lights = deriveEmitterLights(root);
    expect(lights).toHaveLength(maxLights);
    expect(lights.map(({ intensity }) => intensity)).toEqual(
      lights.map(({ intensity }) => intensity).toSorted((left, right) => right - left),
    );
  });

  it('should count only the triangles drawn with the source in a material array', () => {
    const root = new Group();
    const box = new BoxGeometry(2, 2, 2);
    // A box has one group per face; the source paints face 0 alone.
    const materials = box.groups.map((_group, index) => (index === 0 ? source([1, 1, 1]) : new MeshStandardMaterial()));
    root.add(new Mesh(box, materials));
    const [light] = deriveEmitterLights(root);
    expect(light!.kind).toBe('spot');
    expect(light!.intensity).toBeCloseTo(4 * gain);
  });
});

describe('attachEmitterLights', () => {
  it('should parent each light to the part that owns its source, and remove it again', () => {
    const root = new Group();
    const part = new Group();
    part.position.set(5, 0, 0);
    root.add(part);
    part.add(new Mesh(new BoxGeometry(), source([1, 1, 1])));
    const lens = new Mesh(new PlaneGeometry(), source([1, 0, 0]));
    lens.position.set(0, 1, 0);
    root.add(lens);
    const detach = attachEmitterLights(root);
    const point = part.children.find((child) => child instanceof PointLight);
    expect(point!.position.length()).toBeLessThan(1e-9);
    const spot = root.children.find((child) => child instanceof SpotLight);
    expect(spot!.position.distanceTo(new Vector3(0, 1, 0))).toBeLessThan(1e-9);
    expect(spot?.target.parent).toBe(root);
    expect(spot?.castShadow).toBe(false);
    detach();
    expect(part.children).toHaveLength(1);
    expect(root.children).toHaveLength(2);
  });
});
