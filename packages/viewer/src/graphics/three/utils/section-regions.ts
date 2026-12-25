import type { Box3 } from 'three';
import type { SectionHalfSpace } from '#graphics/section-cuts.js';

/** The smallest and largest signed distance of `box` from `halfSpace`'s plane. */
export const boxDistanceRange = (box: Box3, halfSpace: SectionHalfSpace): readonly [number, number] => {
  const [nx, ny, nz] = halfSpace.normal;
  const centre = (nx * (box.min.x + box.max.x) + ny * (box.min.y + box.max.y) + nz * (box.min.z + box.max.z)) / 2;
  const radius =
    (Math.abs(nx) * (box.max.x - box.min.x) +
      Math.abs(ny) * (box.max.y - box.min.y) +
      Math.abs(nz) * (box.max.z - box.min.z)) /
    2;
  return [centre - radius - halfSpace.constant, centre + radius - halfSpace.constant];
};

/**
 * Whether a closed solid inside `box` can show a cap of the region removed where every half-space holds a point:
 * only when the box meets the region and is not wholly inside it. A solid wholly kept or wholly removed counts zero
 * at every pixel. Conservative for two half-spaces.
 */
export const boxCrossesSectionRegion = (box: Box3, region: readonly SectionHalfSpace[]): boolean => {
  let isInside = true;
  for (const halfSpace of region) {
    const [low, high] = boxDistanceRange(box, halfSpace);
    if (high <= 0) {
      return false;
    }
    if (low <= 0) {
      isInside = false;
    }
  }
  return !isInside;
};
