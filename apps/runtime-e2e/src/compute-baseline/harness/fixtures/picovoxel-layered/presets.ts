/* oxlint-disable typescript-eslint/ban-ts-comment -- a model file the PicoVoxel kernel bundles, not a module of this project */
// @ts-nocheck -- `picovoxel` resolves inside the kernel's bundler; runtime-e2e has no dependency on it, and the kernel's own tests type this API
/**
 * Rib presets of the layered qualification fixture. `main` builds `ribPreset`; `heavyRibPreset` is never called, so
 * an edit to it is dead code that the bundle drops.
 */
import type { Vec3 } from 'picovoxel';

type Rib = readonly [start: Vec3, end: Vec3, radius: number];

export const ribPreset: readonly Rib[] = [
  [[-25, -8, 4], [25, -8, 4], 2],
  [[-25, 8, 4], [25, 8, 4], 2],
];

export const heavyRibPreset: readonly Rib[] = [
  [[-25, -8, 4], [25, -8, 4], 3],
  [[-25, 8, 4], [25, 8, 4], 3],
];
