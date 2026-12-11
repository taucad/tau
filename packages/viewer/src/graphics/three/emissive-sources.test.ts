import { describe, expect, it } from 'vitest';
import { BoxGeometry, Color, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial } from 'three';
import { hasVisibleEmissiveSource, isEmissiveSource } from '#graphics/three/emissive-sources.js';

describe('isEmissiveSource', () => {
  it('should count a saturated lamp by its peak channel, times its emissive strength', () => {
    expect(isEmissiveSource(new MeshStandardMaterial({ emissive: new Color(1, 0, 0) }))).toBe(true);
    expect(
      isEmissiveSource(
        new MeshStandardMaterial({
          emissive: new Color(0.3, 0, 0),
          emissiveIntensity: 2,
        }),
      ),
    ).toBe(true);
  });

  it('should not count a dim tint, a black emissive or a material without emission', () => {
    expect(isEmissiveSource(new MeshStandardMaterial({ emissive: new Color(0.2, 0.2, 0.2) }))).toBe(false);
    expect(isEmissiveSource(new MeshStandardMaterial())).toBe(false);
    expect(isEmissiveSource(new MeshBasicMaterial({ color: 0xff_ff_ff }))).toBe(false);
  });
});

describe('hasVisibleEmissiveSource', () => {
  const lamp = (): Mesh => new Mesh(new BoxGeometry(), new MeshStandardMaterial({ emissive: new Color(1, 1, 1) }));

  it('should find a visible light source, including in a material array', () => {
    const root = new Group();
    root.add(new Mesh(new BoxGeometry(), [new MeshStandardMaterial(), lamp().material as MeshStandardMaterial]));
    expect(hasVisibleEmissiveSource(root)).toBe(true);
  });

  it('should ignore hidden light sources and models without one', () => {
    const root = new Group();
    root.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    expect(hasVisibleEmissiveSource(root)).toBe(false);
    const hidden = lamp();
    hidden.visible = false;
    root.add(hidden);
    expect(hasVisibleEmissiveSource(root)).toBe(false);
  });
});
