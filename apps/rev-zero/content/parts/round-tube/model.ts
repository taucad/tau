import { drawCircle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(20),
  wall: mm(2),
  length: mm(1000),
};

export default function main({ d, wall, length } = defaultParams) {
  return drawCircle(d / 2)
    .cut(drawCircle(d / 2 - wall))
    .sketchOnPlane('XY')
    .extrude(length);
}
