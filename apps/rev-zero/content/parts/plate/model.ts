import { drawRectangle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  width: mm(200),
  depth: mm(200),
  thickness: mm(3),
};

export default function main({ width, depth, thickness } = defaultParams) {
  return drawRectangle(width, depth).sketchOnPlane('XY').extrude(thickness);
}
