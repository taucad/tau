/**
 * What is drawn over the committed words of a table (BRep WGSL blueprint, W42 and W43): the pose of its joints, or a step
 * of a parameter drag. Both write the same instance transforms, and each brings back only its own words, so one goes
 * before the other comes, and a step comes before the pose: a program does not say where a joint went.
 *
 * Proved in `specs/lean/BrepTableLayers.lean`: after any events the words on screen are the committed ones with the words
 * of the shown layer over them, and nothing of an earlier one. `brep-table-layers.differential.test.ts` compares the two.
 */

/** The layers of a table: {@link noLayer}, {@link poseLayer}, or a number above it for each set of words steps write. */
export type BrepTableLayers = Readonly<{
  shown: number;
  /** Whether the shown layer was shown by the last step: a refusal of that step leaves nothing of it. */
  isNew: boolean;
  /** Whether the joints are away from the committed pose, on screen or behind a step. */
  isPosed: boolean;
}>;

/** Nothing is drawn over the committed words. */
export const noLayer = -1;
/** The joints' pose is. */
export const poseLayer = 0;

/** Nothing over the table, and no joint moved. */
export const committedLayers: BrepTableLayers = { shown: noLayer, isNew: false, isPosed: false };

/**
 * - `pose`: the joints are at a pose, a new one or the same.
 * - `rest`: they are back at the committed one.
 * - `step`: a parameter step writes the words of layer `step`.
 * - `refused`: that step was not drawn.
 * - `ended`: the parameter drag is over.
 * - `replaced`: another table's committed words are on screen.
 */
export type BrepTableLayerEvent =
  | Readonly<{ type: 'pose' | 'rest' | 'refused' | 'ended' | 'replaced' }>
  | Readonly<{ type: 'step'; step: number }>;

/** The layers after an event, and what to do on screen: first clear a layer, then draw one. */
export type BrepTableLayerChange = Readonly<{ layers: BrepTableLayers; clear?: number; draw?: number }>;

/**
 * Takes an event.
 *
 * @param layers - The layers before it.
 * @param event - The event.
 * @returns The layers after it, and the layers to clear and to draw.
 */
export const nextBrepTableLayers = (layers: BrepTableLayers, event: BrepTableLayerEvent): BrepTableLayerChange => {
  const { shown, isNew, isPosed } = layers;
  const isStepShown = shown > poseLayer;
  /** What is left when no step is shown. */
  const withoutStep: BrepTableLayerChange = isPosed
    ? { layers: { shown: poseLayer, isNew: false, isPosed }, draw: poseLayer }
    : { layers: committedLayers };
  switch (event.type) {
    case 'pose': {
      return isStepShown
        ? { layers: { ...layers, isPosed: true } }
        : { layers: { shown: poseLayer, isNew: false, isPosed: true }, draw: poseLayer };
    }
    case 'rest': {
      return isStepShown
        ? { layers: { ...layers, isPosed: false } }
        : { layers: committedLayers, ...(shown === poseLayer ? { clear: poseLayer } : {}) };
    }
    case 'step': {
      const isOther = shown !== event.step;
      return {
        layers: { shown: event.step, isNew: isOther, isPosed },
        ...(isOther && shown !== noLayer ? { clear: shown } : {}),
        draw: event.step,
      };
    }
    case 'refused': {
      return isStepShown && isNew ? withoutStep : { layers };
    }
    case 'ended': {
      return isStepShown ? { ...withoutStep, clear: shown } : { layers };
    }
    case 'replaced': {
      return withoutStep;
    }
  }
};
