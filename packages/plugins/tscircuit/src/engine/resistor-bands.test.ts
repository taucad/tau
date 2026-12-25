import { Document } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import { paintColorBands, resistorBandColors } from '#engine/resistor-bands.js';

describe('resistorBandColors', () => {
  it.each([
    [1000, ['brown', 'black', 'red', 'gold']],
    [4700, ['yellow', 'violet', 'red', 'gold']],
    [330, ['orange', 'orange', 'brown', 'gold']],
    [10, ['brown', 'black', 'black', 'gold']],
    [220_000, ['red', 'red', 'yellow', 'gold']],
    [1_000_000, ['brown', 'black', 'green', 'gold']],
    [4.7, ['yellow', 'violet', 'gold', 'gold']],
    [0.47, ['yellow', 'violet', 'silver', 'gold']],
    // Rounded to two significant digits, carrying into the multiplier.
    [99.6, ['brown', 'black', 'brown', 'gold']],
  ] as const)('codes %s Ω', (ohms, expected) => {
    expect(resistorBandColors(ohms)).toEqual(expected);
  });

  it.each([0, -10, Number.NaN, 0.01, 1e12])('cannot code %s Ω', (ohms) => {
    expect(resistorBandColors(ohms)).toBeUndefined();
  });
});

describe('paintColorBands', () => {
  // A 6 mm body of revolution along a diagonal of the XZ plane, as a rotated part would be, from a profile of
  // (along, radius) rings, tessellated with full-length side triangles like an OCCT body.
  const straight = [
    [-3, 1.2],
    [3, 1.2],
  ] as const;
  const dogBone = [
    [-3, 1.25],
    [-1.6, 1.25],
    [-1.3, 1],
    [1.3, 1],
    [1.6, 1.25],
    [3, 1.25],
  ] as const;
  const axis = [Math.SQRT1_2, 0, Math.SQRT1_2];
  const across = [-Math.SQRT1_2, 0, Math.SQRT1_2];
  const cylinder = (document: Document, profile: ReadonlyArray<readonly [number, number]> = straight) => {
    const sides = 16;
    const positions: number[] = [];
    const normals: number[] = [];
    for (let side = 0; side < sides; side++) {
      const angle = (side / sides) * 2 * Math.PI;
      const radial = [0, 1, 2].map((index) => Math.cos(angle) * across[index]! + (index === 1 ? Math.sin(angle) : 0));
      for (const [along, radius] of profile) {
        positions.push(...radial.map((value, index) => value * radius + along * axis[index]!));
        normals.push(...radial);
      }
    }
    const rings = profile.length;
    const indices: number[] = [];
    for (let side = 0; side < sides; side++) {
      for (let ring = 0; ring + 1 < rings; ring++) {
        const here = side * rings + ring;
        const next = ((side + 1) % sides) * rings + ring;
        indices.push(here, here + 1, next + 1, here, next + 1, next);
      }
    }
    const accessor = (type: 'VEC3' | 'SCALAR', array: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>) =>
      document.createAccessor().setType(type).setArray(array);
    return document
      .createPrimitive()
      .setAttribute('POSITION', accessor('VEC3', new Float32Array(positions)))
      .setAttribute('NORMAL', accessor('VEC3', new Float32Array(normals)))
      .setIndices(accessor('SCALAR', new Uint16Array(indices)))
      .setMaterial(document.createMaterial('body'));
  };
  const alongOf = (primitive: ReturnType<typeof cylinder>) => {
    const position = primitive.getAttribute('POSITION')!;
    const values: number[] = [];
    for (let index = 0; index < position.getCount(); index++) {
      const [x = 0, , z = 0] = position.getElement(index, []);
      values.push((x + z) * Math.SQRT1_2);
    }
    return { min: Math.min(...values), max: Math.max(...values) };
  };

  it('cuts one band primitive per colour at its place along the body', () => {
    const document = new Document();
    document.createBuffer();
    const body = cylinder(document);
    const bands = paintColorBands(body, ['brown', 'black', 'red', 'gold'], {
      document,
      materialOf: (color) => document.createMaterial(color),
    });
    expect(bands.map((band) => band.getMaterial()?.getName())).toEqual(['brown', 'black', 'red', 'gold']);
    // A straight body is painted along all but 8 % at each end, from one end: bands at 5–17 %, 25–37 %, 45–57 %
    // and 78–90 % of that section.
    const section = (fraction: number) => (0.48 + fraction * 5.04) / 6;
    const expected = [
      [0.05, 0.17],
      [0.25, 0.37],
      [0.45, 0.57],
      [0.78, 0.9],
    ].map(([low = 0, high = 0]) => [section(low), section(high)]);
    const ranges = bands.map((band) => alongOf(band));
    // The code reads from whichever end the first band is nearer.
    const first = ranges[0]!;
    const flip = (first.min + first.max) / 2 > 0;
    for (const [index, { min, max }] of ranges.entries()) {
      const [low, high] = flip ? [(3 - max) / 6, (3 - min) / 6] : [(min + 3) / 6, (max + 3) / 6];
      expect(low).toBeCloseTo(expected[index]![0]!, 4);
      expect(high).toBeCloseTo(expected[index]![1]!, 4);
    }
    // The body keeps both ends and loses the band slices; it is no longer indexed.
    expect(body.getIndices()).toBeNull();
    const ends = alongOf(body);
    expect(ends.min).toBeCloseTo(-3, 4);
    expect(ends.max).toBeCloseTo(3, 4);
    // Normals stay unit length and radial.
    const normal = bands[0]!.getAttribute('NORMAL')!;
    for (let index = 0; index < normal.getCount(); index++) {
      const [x = 0, y = 0, z = 0] = normal.getElement(index, []);
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 5);
      expect((x + z) * Math.SQRT1_2).toBeCloseTo(0, 5);
    }
  });

  it('paints a dog-bone body between its end caps, clear of the shoulders', () => {
    const document = new Document();
    document.createBuffer();
    const bands = paintColorBands(cylinder(document, dogBone), ['yellow', 'violet', 'red', 'gold'], {
      document,
      materialOf: (color) => document.createMaterial(color),
    });
    expect(bands).toHaveLength(4);
    for (const band of bands) {
      // Every band vertex sits on the 1 mm film (a cut lands on a 16-gon facet, so within cos(π/16) of it), none on
      // a 1.25 mm cap or the shoulder between.
      const position = band.getAttribute('POSITION')!;
      for (let index = 0; index < position.getCount(); index++) {
        const [x = 0, y = 0, z = 0] = position.getElement(index, []);
        const along = (x + z) * Math.SQRT1_2;
        const radius = Math.hypot(x - along * axis[0]!, y, z - along * axis[2]!);
        expect(radius).toBeGreaterThan(Math.cos(Math.PI / 16) - 1e-6);
        expect(radius).toBeLessThan(1 + 1e-6);
      }
    }
  });
});
