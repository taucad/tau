import { detectEdges } from '@taucad/geometry-core';
import { describe, expect, it } from 'vitest';

import { chipBody, chipBodyNames } from '#chip-bodies.js';
import type { ChipMesh } from '#chip-mesh.js';
import { loadKicadPack } from '#kicad-pack.js';

/** The outer size each KiCad name states, in tenths of a millimetre (`1608Metric`). */
const metricSize = (name: string): [number, number] => {
  const code = /_(\d{2})(\d{2})Metric$/u.exec(name)!;
  return [Number(code[1]) / 10, Number(code[2]) / 10];
};
const extent = (meshes: readonly ChipMesh[], axis: number): [number, number] => {
  const values = meshes.flatMap(({ positions }) => positions.filter((_, index) => index % 3 === axis));
  return [Math.min(...values), Math.max(...values)];
};
const point = (values: readonly number[], vertex: number) => values.slice(vertex * 3, vertex * 3 + 3);

describe.each(chipBodyNames)('chip body %s', (name) => {
  const parts = chipBody(name)!;
  const meshes = parts.map(({ mesh }) => mesh);
  const metal = parts.filter(({ color }) => color.endsWith('pins')).map(({ mesh }) => mesh);

  it('should be the size its name states, centred, standing on z = 0', () => {
    for (const [axis, size] of metricSize(name).entries()) {
      const [min, max] = extent(meshes, axis);
      // KiCad sizes an 0805 capacitor 1.25 mm wide and resistor 1.2 mm, where the name rounds both to 1.2.
      expect(Math.abs(max - min - size)).toBeLessThanOrEqual(0.051);
      expect(min + max).toBeCloseTo(0, 6);
    }
    expect(extent(meshes, 2)[0]).toBeCloseTo(0, 6);
  });

  it('should rest a flat contact under each metal end', () => {
    expect(metal).toHaveLength(2);
    for (const { positions } of metal) {
      const feet = positions.filter((_, index) => index % 3 === 0 && Math.abs(positions[index + 2]!) < 1e-6);
      expect(Math.max(...feet) - Math.min(...feet)).toBeGreaterThan(0.04);
    }
  });

  it('should wind every triangle the way its normals point', () => {
    for (const { positions, normals, indices } of meshes) {
      for (let start = 0; start < indices.length; start += 3) {
        const corners = [indices[start]!, indices[start + 1]!, indices[start + 2]!];
        const [a, b, c] = corners.map((vertex) => point(positions, vertex)) as [number[], number[], number[]];
        const [u, v] = [b.map((value, axis) => value - a[axis]!), c.map((value, axis) => value - a[axis]!)];
        const face = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
        const facing = corners
          .map((vertex) => point(normals, vertex).reduce((sum, value, axis) => sum + value * face[axis]!, 0))
          .reduce((sum, value) => sum + value, 0);
        expect(facing).toBeGreaterThan(0);
      }
    }
  });
});

describe('chip bodies', () => {
  it('should all be entries of the pack', async () => {
    const pack = await loadKicadPack();
    expect(chipBodyNames.filter((name) => !pack.entry(name))).toEqual([]);
  });

  it('should round a dipped end into its faces, so none of it is a sharp edge', () => {
    const [, end] = chipBody('Capacitor_SMD/C_0603_1608Metric')!;
    const edges = detectEdges(new Float32Array(end!.mesh.positions), new Uint32Array(end!.mesh.indices), 30);
    expect(edges.positions).toHaveLength(0);
  });
});
