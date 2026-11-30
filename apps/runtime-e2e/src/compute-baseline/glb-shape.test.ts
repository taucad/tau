import { describe, expect, it } from 'vitest';
import type { GlbShape } from '#compute-baseline/harness/glb-shape.mts';
import { shapeDepartures } from '#compute-baseline/harness/glb-shape.mts';

const tolerance = { bounds: 1e-6, measure: 1e-6 };
const reference: GlbShape = {
  topology: [
    { id: 'gear', kind: 'solid', faces: 42, edges: 120 },
    { id: 'shaft', kind: 'solid', faces: 6, edges: 12 },
  ],
  geometry: { bounds: [-1, -2, -3, 1, 2, 3], area: 50, volume: 12 },
};
const withGeometry = (geometry: Partial<GlbShape['geometry']>): GlbShape => ({
  ...reference,
  geometry: { ...reference.geometry, ...geometry },
});

describe('shapeDepartures', () => {
  it('should accept the same shape and geometry inside the tolerance', () => {
    expect(shapeDepartures(reference, reference, tolerance)).toEqual([]);
    // Last-bit differences across CPU architectures measured at most 1.9e-15 (spur-gearbox, arm64 against x64).
    expect(
      shapeDepartures(withGeometry({ area: 50 * (1 + 1e-9), volume: 12 * (1 - 1e-9) }), reference, tolerance),
    ).toEqual([]);
  });

  it('should report any topology change', () => {
    const extraFace: GlbShape = {
      ...reference,
      topology: [{ id: 'gear', kind: 'solid', faces: 43, edges: 120 }, reference.topology[1]!],
    };
    const lostComponent: GlbShape = { ...reference, topology: [reference.topology[0]!] };
    expect(shapeDepartures(extraFace, reference, tolerance)).toHaveLength(1);
    expect(shapeDepartures(lostComponent, reference, tolerance)).toHaveLength(1);
  });

  it('should report geometry outside the tolerance', () => {
    expect(shapeDepartures(withGeometry({ volume: 12 * (1 + 1e-5) }), reference, tolerance)).toEqual([
      expect.stringMatching(/^volume /u),
    ]);
    expect(shapeDepartures(withGeometry({ bounds: [-1, -2, -3, 1.001, 2, 3] }), reference, tolerance)).toEqual([
      expect.stringMatching(/^bounds\[3\] /u),
    ]);
  });
});
