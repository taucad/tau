import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(8),
  c: mm(0.5),
  length: mm(300),
};

export default function main({ d, c, length } = defaultParams) {
  const r = d / 2;
  return draw([0, 0])
    .lineTo([r - c, 0])
    .lineTo([r, c])
    .lineTo([r, length - c])
    .lineTo([r - c, length])
    .lineTo([0, length])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
}
