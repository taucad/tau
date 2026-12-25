/**
 * The seam between a host that drags a parameter and the BRep table view that draws the drag (BRep WGSL blueprint, work
 * package W43). It holds the step on show and hands it to the mounted view in the same call, with no React render. No
 * React and no Three here, so a state machine can own one.
 */

import type { ArtifactOutput, FaceTable, OutputValues, ParametricArtifact } from '@taucad/brep-table-core';

/**
 * The program-lane answer of `planPreview` (`@taucad/scalar-core`), as it is.
 *
 * @public
 */
export type BrepTablePreviewPlan = Extract<OutputValues, Readonly<{ lane: 'program' }>>;

/**
 * One step of a drag.
 *
 * @public
 */
export type BrepTablePreviewStep = Readonly<{
  /** The bytes the plan was made from: the artifact's `content`, the same array. */
  content: Uint8Array<ArrayBuffer>;
  /** The values. A plan starts from the artifact's base, so a step may be skipped. */
  plan: BrepTablePreviewPlan;
  /**
   * The words the plan's values are for, where they are not the artifact's own outputs: an estimate combined from the
   * tables of several builds (`combineAnchors`). `content` is then the newest of them, with a program or without one.
   * Pass the same array while the words are the same.
   */
  outputs?: readonly ArtifactOutput[];
}>;

/**
 * What became of a step.
 * - `drawn`: its words are written, and a frame is requested.
 * - `waiting`: no view shows the step's content. It is drawn if that content comes on screen while it is the last step.
 * - `refused`: the view cannot draw it, and the picture is as it was, or the table's own words where the step
 *   brought other `outputs` than the one before it. The step needs the kernel lane.
 *
 * @public
 */
export type BrepTablePreviewOutcome = 'drawn' | 'waiting' | 'refused';

/**
 * Where a host puts the steps of a drag.
 *
 * @public
 */
export type BrepTablePreviewSource = Readonly<{
  /** Draw a step. */
  show: (step: BrepTablePreviewStep) => BrepTablePreviewOutcome;
  /** End the preview: the committed words come back exactly. Does nothing when nothing is previewed. */
  clear: () => void;
  /**
   * For the view. The view gets the current step at once, then every later one, and `undefined` for a clear.
   *
   * @param draw - Draws a step.
   * @returns Disconnects the view.
   */
  connect: (draw: (step: BrepTablePreviewStep | undefined) => BrepTablePreviewOutcome) => () => void;
}>;

/**
 * What the table view read when an artifact came on screen, so a host does not read and validate the bytes again. Read
 * only: a preview writes neither the table nor the content.
 *
 * @public
 */
export type BrepTablePresented = Readonly<{
  content: Uint8Array<ArrayBuffer>;
  /** The committed table. */
  table: FaceTable;
  /** The artifact, when the content is a parametric one (`TPA0`) of any capability. */
  artifact?: ParametricArtifact;
}>;

/**
 * Creates a preview source. Keep one for the life of a viewer; one view connects to it.
 *
 * @returns The source.
 * @public
 *
 * @example <caption>One step of a drag</caption>
 * ```typescript
 * import type { TracedArtifact } from '@taucad/brep-table-core';
 * import { planPreview } from '@taucad/scalar-core';
 * import { createBrepTablePreviewSource } from '@taucad/viewer/graphics/three/materials/brep-table-preview-source';
 *
 * declare const presented: { content: Uint8Array<ArrayBuffer>; artifact: TracedArtifact };
 *
 * const preview = createBrepTablePreviewSource();
 * const plan = planPreview(presented.artifact, { '/width': 45 });
 * const isDrawn = plan.lane === 'program' && preview.show({ content: presented.content, plan }) === 'drawn';
 * ```
 */
export const createBrepTablePreviewSource = (): BrepTablePreviewSource => {
  let current: BrepTablePreviewStep | undefined;
  let view: ((step: BrepTablePreviewStep | undefined) => BrepTablePreviewOutcome) | undefined;
  return {
    show(step) {
      current = step;
      return view?.(step) ?? 'waiting';
    },
    clear() {
      current = undefined;
      view?.(undefined);
    },
    connect(draw) {
      view = draw;
      draw(current);
      return () => {
        if (view === draw) {
          view = undefined;
        }
      };
    },
  };
};
