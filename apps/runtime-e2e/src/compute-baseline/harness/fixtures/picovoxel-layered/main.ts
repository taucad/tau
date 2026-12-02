/* oxlint-disable typescript-eslint/ban-ts-comment -- a model file the PicoVoxel kernel bundles, not a module of this project */
// @ts-nocheck -- `picovoxel` resolves inside the kernel's bundler; runtime-e2e has no dependency on it, and the kernel's own tests type this API
/**
 * Qualification fixture (Tau-authored, no external rights): the light PicoVoxel stand-in for rover-wheel
 * (PicoVoxel compute-reuse blueprint § 6.1). Seven independent layers, each a part, and their union:
 *   Plate    — box minus five holes. Untainted.
 *   Ribs     — the preset's two beams, union, then `offset({ fastRenorm: false })`. The per-operation value beats the
 *              fast session's default, so the offset is untainted in both lanes.
 *   Dome     — sphere ∩ box, then `shell()` with the session default. Tainted in the fast lane.
 *   Boss     — box ∪ beam, `fillet()` (tainted), then a bore subtract: the taint reaches the descendant.
 *   Post     — beam minus a blind bore. Untainted.
 *   Infill   — one tape fill: a gyroid SDF expression compiled to a tape and filled over a box.
 *   Truss    — one lattice of four beams.
 *   Assembly — the union of all seven: tainted, because two of its operands are.
 * `presets.ts` exports a second rib preset that `main` never calls, so an edit to it is dead code: the bundle drops it
 * and the build key does not change.
 */
import type { Pico, Vec3 } from 'picovoxel';
import { BaseBox } from 'picovoxel/shapekernel';
import type { PicovoxelModel } from '@taucad/picovoxel';
import { ribPreset } from './presets';

export const defaultParams = { voxelSize: 0.5, holeRadius: 2, shellThickness: 1.5, rounding: 1.5 };

export default function main(pico: Pico, p = defaultParams): PicovoxelModel {
  const box = (min: Vec3, max: Vec3) => BaseBox.fromBounds({ min, max }).voxConstruct(pico);
  const beam = (start: Vec3, end: Vec3, radius: number) => pico.createVoxels({ shape: 'beam', start, end, radius });

  const holes = [-20, -10, 0, 10, 20].map((x) => beam([x, 0, -5], [x, 0, 10], p.holeRadius));
  const plate = box([-28, -12, 0], [28, 12, 4]).subtract(...holes);

  const [nearRib, farRib] = ribPreset.map(([start, end, radius]) => beam(start, end, radius));
  const ribs = nearRib!.union(farRib!).offset({ distance: 0.75, fastRenorm: false });

  const dome = pico
    .createVoxels({ shape: 'sphere', center: [0, 0, 4], radius: 10 })
    .intersect(box([-12, -12, 4], [12, 12, 16]));
  const domeShell = dome.shell({ offset: -p.shellThickness });

  const boss = box([-26, -10, 4], [-16, 10, 12]).union(beam([-21, 0, 12], [-21, 0, 18], 3));
  const bossBored = boss.fillet({ rounding: p.rounding }).subtract(beam([-21, 0, 0], [-21, 0, 20], 1.5));

  const post = beam([21, 0, 4], [21, 0, 16], 3).subtract(beam([21, 0, 10], [21, 0, 20], 1.5));

  const period = 4;
  const k = (2 * Math.PI) / period;
  const infill = pico.createVoxels({
    shape: 'implicit',
    boundsMin: [12, -10, 4],
    boundsMax: [17, 10, 9],
    sdf: [
      '-',
      [
        'abs',
        [
          '+',
          ['*', ['sin', ['*', 'x', k]], ['cos', ['*', 'y', k]]],
          ['*', ['sin', ['*', 'y', k]], ['cos', ['*', 'z', k]]],
          ['*', ['sin', ['*', 'z', k]], ['cos', ['*', 'x', k]]],
        ],
      ],
      0.4,
    ],
  });

  const lattice = pico.createLattice();
  for (const [start, end] of [
    [
      [-10, -10, 4],
      [-4, 0, 14],
    ],
    [
      [-10, 10, 4],
      [-4, 0, 14],
    ],
    [
      [4, 0, 14],
      [10, -10, 4],
    ],
    [
      [4, 0, 14],
      [10, 10, 4],
    ],
  ] as const) {
    lattice.addBeam({ start: [...start], end: [...end], radius: 1 });
  }
  const truss = lattice.toVoxels();

  return {
    shapes: [
      { name: 'Plate', shape: plate },
      { name: 'Ribs', shape: ribs },
      { name: 'Dome shell', shape: domeShell },
      { name: 'Boss', shape: bossBored },
      { name: 'Post', shape: post },
      { name: 'Infill', shape: infill },
      { name: 'Truss', shape: truss },
      { name: 'Assembly', shape: plate.union(ribs, domeShell, bossBored, post, infill, truss) },
    ],
  };
}
