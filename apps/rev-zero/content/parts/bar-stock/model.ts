import { drawCircle, drawRectangle } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  section: oneOf('round', ['round', 'square', 'flat']),
  size: mm(20),
  thickness: mm(0),
  length: mm(1000),
};

export default function main({ section, size, thickness, length } = defaultParams) {
  const outline =
    section === 'round' ? drawCircle(size / 2) : drawRectangle(size, section === 'flat' ? thickness : size);
  return outline.sketchOnPlane('XY').extrude(length);
}
