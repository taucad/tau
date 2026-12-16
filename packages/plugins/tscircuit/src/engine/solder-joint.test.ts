import { getManifoldModule } from '@tscircuit/manifold-2d';
import { describe, expect, it } from 'vitest';
import type { BoardMesh } from '#engine/alignment.js';
import { gridBands } from '#engine/board-relief.js';
import { solderJoint } from '#engine/solder-fillets.js';

/** A closed box's twelve triangles, its corners at `min` and `max` (board frame, mm). */
const box = (
  min: [number, number, number],
  max: [number, number, number],
): { positions: number[]; triangles: number[] } => {
  const positions: number[] = [];
  for (let corner = 0; corner < 8; corner++) {
    positions.push(corner & 1 ? max[0] : min[0], corner & 2 ? max[1] : min[1], corner & 4 ? max[2] : min[2]);
  }
  const faces = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  return { positions, triangles: faces.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]) };
};

const meshOf = (...boxes: Array<ReturnType<typeof box>>): BoardMesh => {
  const positions: number[] = [];
  const triangles: number[] = [];
  for (const part of boxes) {
    const base = positions.length / 3;
    positions.push(...part.positions);
    triangles.push(...part.triangles.map((vertex) => vertex + base));
  }
  return { positions: Float64Array.from(positions), triangles: Uint32Array.from(triangles) };
};

describe('gridBands', () => {
  it('meshes a region in compact cells and skirts its whole outline', async () => {
    const m = await getManifoldModule();
    const region = m.CrossSection.square([1.5, 0.9], true);
    const bands = gridBands(m, region, { spacing: 0.1 });
    let longest = 0;
    for (let index = 0; index < bands.indices.length; index += 3) {
      for (let corner = 0; corner < 3; corner++) {
        const [a, b] = [bands.indices[index + corner]!, bands.indices[index + ((corner + 1) % 3)]!];
        longest = Math.max(
          longest,
          Math.hypot(bands.xy[a * 2]! - bands.xy[b * 2]!, bands.xy[a * 2 + 1]! - bands.xy[b * 2 + 1]!),
        );
      }
    }
    expect(longest).toBeLessThanOrEqual(0.1 * Math.SQRT2 + 1e-6);
    let skirt = 0;
    for (let index = 0; index < bands.skirt.length; index += 2) {
      const [a, b] = [bands.skirt[index]!, bands.skirt[index + 1]!];
      skirt += Math.hypot(bands.xy[a * 2]! - bands.xy[b * 2]!, bands.xy[a * 2 + 1]! - bands.xy[b * 2 + 1]!);
    }
    expect(skirt).toBeCloseTo(4.8, 6);
    region.delete();
  });

  it('leaves no grid when the plateau covers the region', async () => {
    const m = await getManifoldModule();
    const region = m.CrossSection.square([1, 1], true);
    const plateau = m.CrossSection.square([2, 2], true);
    const bands = gridBands(m, region, { spacing: 0.05, plateau });
    expect(bands.plateau.every((flag) => flag === 1)).toBe(true);
    expect(bands.indices.length).toBeGreaterThan(0);
    region.delete();
    plateau.delete();
  });
});

describe('solderJoint', () => {
  it('fills a castellation-like notch between a the prongs of a termination instead of bridging it', async () => {
    const m = await getManifoldModule();
    // Two metal prongs standing on the pad's inner half, 0.4 mm apart: the gap between them is open to the toe.
    const copperTop = 0.835;
    const part = meshOf(
      box([-0.75, -0.45, copperTop], [-0.2, -0.2, copperTop + 0.5]),
      box([-0.75, 0.2, copperTop], [-0.2, 0.45, copperTop + 0.5]),
      box([-0.75, -0.2, copperTop + 0.3], [-0.6, 0.2, copperTop + 0.5]),
    );
    const region = m.CrossSection.square([1.5, 0.9], true);
    const joint = solderJoint(
      m,
      { region, pasteArea: 1.5 * 0.9 * 0.81, copperTop, outward: 1, boardHalf: 0.8, depth: 0.035 },
      part,
    )!;
    const { positions } = joint.relief;
    let notch = 0;
    for (let index = 0; index < positions.length; index += 3) {
      const [x, y] = [positions[index]!, positions[index + 1]!];
      if (x > -0.55 && x < -0.25 && Math.abs(y) < 0.1) {
        notch = Math.max(notch, positions[index + 2]!);
      }
    }
    // Solder wets the prongs' inner walls and stands in the gap, above the thin layer (at most 0.05 mm) that a
    // footprint bridging the gap would leave there.
    expect(notch).toBeGreaterThan(0.08);
    expect(joint.volume).toBeCloseTo(joint.target, 6);
    region.delete();
  });
});
