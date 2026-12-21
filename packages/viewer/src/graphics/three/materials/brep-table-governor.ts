/**
 * The BRep table presenter's frame governor (BRep WGSL blueprint, "Beside the field presenter", Guards row): the field
 * presenter's governor state machine (`governFieldFrame`, reused as the blueprint's shared-asset table asks), with rungs
 * of its own. A table runs no project code, so there is no consent gate and no quarantine by content: a rung lowers the
 * presenter's render resolution and names the technique freeform (kind 7) faces are drawn with. The host applies a
 * rung's scale to the scene pass; no rung changes a shader, a pipeline or what an analytic face's root is.
 *
 * D22 rules Newton at rest and evaluated grids while interacting, provisionally until the hardware gate GH (H3). The
 * presenter carries the evaluated-grid program only (W41), so every rung names `grid` and
 * {@link brepTableFreeformAtRest} is `grid`. When GH rules Newton at rest, that constant and the first rung change to
 * `newton` and the presenter draws the same draws and patches with its Newton set; nothing else here moves.
 */

import { governFieldFrame, initialFieldGovernor } from '#graphics/three/materials/field-guards.js';
import type { FieldGovernor } from '#graphics/three/materials/field-guards.js';

/**
 * One rung of the table governor.
 *
 * @public
 */
export type BrepTableRung = Readonly<{
  /** The render resolution per side, as a share of the canvas's. */
  resolutionScale: number;
  /**
   * How freeform faces are drawn: `grid` (evaluated grids, the only freeform program today) or `newton` (bounded Newton
   * in per-patch proxies, D22's technique at rest once GH confirms it; not built).
   */
  freeform: 'newton' | 'grid';
}>;

/**
 * The freeform technique at rest until the hardware gate GH rules on H3: evaluated grids (the presenter's one freeform
 * program). D22 recommends Newton there; switching is this constant and the first rung.
 *
 * @public
 */
export const brepTableFreeformAtRest: BrepTableRung['freeform'] = 'grid';

/**
 * The rungs, from rest down. As many as the field governor's, so its state machine steps them unchanged.
 *
 * @public
 */
export const brepTableRungs: readonly BrepTableRung[] = [
  { resolutionScale: 1, freeform: brepTableFreeformAtRest },
  { resolutionScale: 0.75, freeform: 'grid' },
  { resolutionScale: 0.5, freeform: 'grid' },
];

/**
 * The governor's state: the field governor's, whose `rung` indexes {@link brepTableRungs}.
 *
 * @public
 */
export type BrepTableGovernor = FieldGovernor;

/**
 * A governor at rest.
 *
 * @public
 */
export const initialBrepTableGovernor: BrepTableGovernor = initialFieldGovernor;

/**
 * The governor after one measured frame of the table's passes. Pure.
 *
 * @param state - The governor before the frame.
 * @param frameMilliseconds - The GPU time of the passes that drew the table in the frame.
 * @returns The governor after it.
 * @public
 */
export function governBrepTableFrame(state: BrepTableGovernor, frameMilliseconds: number): BrepTableGovernor {
  return governFieldFrame(state, frameMilliseconds);
}

/**
 * The rung a governor holds.
 *
 * @param state - The governor.
 * @returns Its rung.
 * @public
 */
export function brepTableRungOf(state: BrepTableGovernor): BrepTableRung {
  return brepTableRungs[Math.min(state.rung, brepTableRungs.length - 1)]!;
}
