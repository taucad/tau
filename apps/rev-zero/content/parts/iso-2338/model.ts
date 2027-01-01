import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  c: mm(0.5),
  length: mm(16),
};

// Both ends lead in at 15 degrees over the length c.
export default function main({ d, c, length } = defaultParams) {
  const [r, end] = [d / 2, d / 2 - c * Math.tan(Math.PI / 12)];
  return draw([0, 0])
    .lineTo([end, 0])
    .lineTo([r, c])
    .lineTo([r, length - c])
    .lineTo([end, length])
    .lineTo([0, length])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
}
