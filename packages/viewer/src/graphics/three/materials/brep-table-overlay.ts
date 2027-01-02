/**
 * What is drawn over a table's committed words, one layer at a time (BRep WGSL blueprint, W42 and W43): the joints' pose,
 * the artifact's program, or an estimate between builds. `brep-table-layers.ts` decides which; this writes them.
 */

import type { ArtifactOutput } from '@taucad/brep-table-core';
import { committedLayers, nextBrepTableLayers, poseLayer } from '#graphics/three/materials/brep-table-layers.js';
import type { BrepTableLayerEvent } from '#graphics/three/materials/brep-table-layers.js';
import { createBrepTablePreview } from '#graphics/three/materials/brep-table-preview.js';
import type { BrepTableMoved, BrepTablePreview } from '#graphics/three/materials/brep-table-preview.js';
import type {
  BrepTablePreviewOutcome,
  BrepTablePreviewPlan,
  BrepTablePreviewStep,
} from '#graphics/three/materials/brep-table-preview-source.js';
import type { BrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';

/** The layer of the artifact's own program; each estimate's words get a later one. */
const programLayer = poseLayer + 1;

/**
 * The layers over one table on a presenter.
 *
 * @public
 */
export type BrepTableOverlay = Readonly<{
  /**
   * Poses the joints.
   *
   * @param plan - The pose's values, or `undefined` at the committed pose.
   */
  pose: (plan: BrepTablePreviewPlan | undefined) => void;
  /** Draws a step of a parameter drag, over the pose. */
  step: (step: Pick<BrepTablePreviewStep, 'outputs' | 'plan'>) => BrepTablePreviewOutcome;
  /**
   * Ends the drag.
   *
   * @returns Whether anything was on screen for it.
   */
  end: () => boolean;
  /** Ends the drag and the pose: the committed words are back. */
  clear: () => void;
}>;

/**
 * Creates the layers over the table a presenter shows.
 *
 * @param presenter - The presenter; drop the overlay when it shows another pack.
 * @param options - The words of a pose and of the artifact's program, and what to call after either was written.
 * @returns The overlay, with nothing over the table.
 * @public
 */
export const createBrepTableOverlay = (
  presenter: BrepTablePresenter,
  {
    poseOutputs,
    programOutputs,
    onPosed,
    onStepped,
  }: Readonly<{
    poseOutputs: readonly ArtifactOutput[];
    /** The outputs of a traced artifact. */
    programOutputs?: readonly ArtifactOutput[];
    onPosed: (moved: BrepTableMoved) => void;
    onStepped: (moved: BrepTableMoved) => void;
  }>,
): BrepTableOverlay => {
  let layers = committedLayers;
  let posePlan: BrepTablePreviewPlan | undefined;
  let estimate: Readonly<{ outputs: readonly ArtifactOutput[]; layer: number }> | undefined;
  let lastLayer = programLayer;
  const writers = new Map<number, BrepTablePreview>();
  // Made ahead of the first step, which has no time to.
  if (programOutputs !== undefined) {
    writers.set(programLayer, createBrepTablePreview(presenter, programOutputs, { onMoved: onStepped }));
  }

  const poseWriter = (): BrepTablePreview => {
    const made = writers.get(poseLayer) ?? createBrepTablePreview(presenter, poseOutputs, { onMoved: onPosed });
    writers.set(poseLayer, made);
    return made;
  };
  /** Takes an event up to the step it may draw: a write can bring the next event, so the layers change first. */
  const take = (event: BrepTableLayerEvent): void => {
    const change = nextBrepTableLayers(layers, event);
    layers = change.layers;
    if (change.clear !== undefined) {
      writers.get(change.clear)?.clear();
    }
    if (change.draw === poseLayer && posePlan !== undefined) {
      poseWriter().draw(posePlan);
    }
  };
  const end = (): boolean => {
    const isStepShown = layers.shown > poseLayer;
    take({ type: 'ended' });
    return isStepShown;
  };
  const pose = (plan: BrepTablePreviewPlan | undefined): void => {
    posePlan = plan;
    take({ type: plan === undefined ? 'rest' : 'pose' });
  };

  return {
    pose,
    step({ outputs, plan }) {
      if (outputs === undefined && programOutputs === undefined) {
        end();
        return 'waiting';
      }
      const previous = estimate;
      if (outputs !== estimate?.outputs) {
        lastLayer += 1;
        estimate = outputs === undefined ? undefined : { outputs, layer: lastLayer };
      }
      const layer = estimate?.layer ?? programLayer;
      take({ type: 'step', step: layer });
      if (previous !== undefined && previous !== estimate) {
        writers.delete(previous.layer);
      }
      let writer = writers.get(layer);
      if (writer === undefined) {
        // After the layer before it is gone: its words start from the committed ones.
        writer = createBrepTablePreview(presenter, outputs!, { onMoved: onStepped, isEstimate: true });
        writers.set(layer, writer);
      }
      const outcome = writer.draw(plan);
      if (outcome === 'refused') {
        take({ type: 'refused' });
      }
      return outcome;
    },
    end,
    clear() {
      end();
      pose(undefined);
    },
  };
};
