import { addDemotions, applyDemotions } from '@taucad/brep-lift-core/check';
import { planPreview, scalarSlotValue } from '@taucad/scalar-core';
import { planEstimate } from '#machines/parameter-anchors.js';
import { checkArrivedBrepTable } from '@taucad/viewer/graphics/three/materials/brep-table-check';

/**
 * The arithmetic of the program lane: planning a step, and comparing an arrived table in the viewer's table worker. It
 * is its own module so that a page loads it with its first program, not with the project route. `cadMachine` loads it
 * and gives it to the lane. Browser only: the table worker's code stays out of the server build.
 */
export const parameterLaneEngine = {
  addDemotions,
  applyDemotions,
  checkArrivedBrepTable,
  planEstimate,
  planPreview,
  scalarSlotValue,
};

/** The lane's arithmetic. */
export type ParameterLaneEngine = typeof parameterLaneEngine;
