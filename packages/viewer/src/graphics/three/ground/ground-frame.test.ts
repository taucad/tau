import { describe, expect, it } from 'vitest';
import golden from '#graphics/three/ground/ground-golden.fixture.json' with { type: 'json' };
import {
  groundBasis,
  groundConeDegrees,
  groundElevationFade,
  groundSamples,
  resolveGroundFrame,
} from '#graphics/three/ground/ground-frame.js';

type GoldenCase = (typeof golden.cases)[keyof typeof golden.cases];

/** The golden cases' parts stand on the floor, centred on the origin, with the footprint and height recorded. */
const boundsOf = (entry: GoldenCase, across: number) => {
  const along = Math.sqrt((2 * entry.F) ** 2 - across ** 2);
  return {
    min: [-across / 2, -along / 2, 0] as const,
    max: [across / 2, along / 2, entry.sizeZ] as const,
  };
};

describe('resolveGroundFrame', () => {
  it.each([
    ['cutterDesktop', 'full'],
    ['cutterMobile', 'coarse'],
    ['vaseDesktop', 'full'],
  ] as const)('should match the golden %s frame', (name, tier) => {
    const entry = golden.cases[name];
    const frame = resolveGroundFrame({
      bounds: boundsOf(entry, entry.F),
      basis: groundBasis('z'),
      originLevel: 0,
      tier,
    });

    expect(frame).toBeDefined();
    expect(frame!.samples).toBe(entry.n);
    expect(frame!.coneDegrees).toBeCloseTo(entry.coneDeg, 4);
    expect(frame!.areaSide).toBeCloseTo(entry.side, 3);
    expect(frame!.blurStep).toBeCloseTo(entry.blurStep, 6);
    expect(frame!.floor).toBe(0);
    expect(frame!.areaFade).toBe(1);
    expect(frame!.contactFade).toBe(1);
  });

  it('should match the golden shears and layers', () => {
    for (const entry of Object.values(golden.cases)) {
      const samples = groundSamples(entry.n, entry.coneDeg);
      for (const [index, [across, along]] of entry.shear.entries()) {
        expect(samples[index * 3]).toBeCloseTo(across!, 5);
        expect(samples[index * 3 + 1]).toBeCloseTo(along!, 5);
        expect(samples[index * 3 + 2]).toBeCloseTo(entry.layer[index]!, 5);
      }
    }
  });

  it('should keep the floor at the origin for a part floating near it, and drop to a part far above it', () => {
    const basis = groundBasis('z');
    const near = resolveGroundFrame({
      bounds: { min: [-1, -1, 0.5], max: [1, 1, 2.5] },
      basis,
      originLevel: 0,
      tier: 'full',
    });
    const far = resolveGroundFrame({
      bounds: { min: [-1, -1, 50], max: [1, 1, 52] },
      basis,
      originLevel: 0,
      tier: 'full',
    });

    expect(near!.floor).toBe(0);
    expect(near!.lift).toBe(0.5);
    expect(near!.areaFade).toBeLessThan(1);
    expect(far!.floor).toBe(50);
    expect(far!.lift).toBe(0);
  });

  it('should put the floor across the up axis the world uses', () => {
    const frame = resolveGroundFrame({
      bounds: { min: [-1, 0, -3], max: [1, 4, 3] },
      basis: groundBasis('y'),
      originLevel: 0,
      tier: 'full',
    });

    expect(frame!.floor).toBe(0);
    expect(frame!.height).toBe(4);
    expect(frame!.halfExtents).toEqual([3, 1]);
  });

  it('should refuse empty bounds', () => {
    expect(
      resolveGroundFrame({
        bounds: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
        basis: groundBasis('z'),
        originLevel: 0,
        tier: 'full',
      }),
    ).toBeUndefined();
  });

  it('should never narrow the cone below its floor for a tall thin part', () => {
    expect(groundConeDegrees(1, 300)).toBe(12);
    expect(groundConeDegrees(100, 1)).toBe(32);
  });

  it('should fade the floor out as the camera crosses it', () => {
    expect(groundElevationFade(1)).toBe(1);
    expect(groundElevationFade(-0.5)).toBe(0);
    expect(groundElevationFade(0)).toBeCloseTo(0.5, 6);
  });
});
