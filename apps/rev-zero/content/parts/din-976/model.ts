import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(8),
  pitch: mm(1.25),
  length: mm(100),
};

// Both ends are broken to the depth of the thread.
export default function main({ d, pitch, length } = defaultParams) {
  const [r, edge] = [d / 2, pitch * 0.6134];
  return draw([0, 0])
    .lineTo([r - edge, 0])
    .lineTo([r, edge])
    .lineTo([r, length - edge])
    .lineTo([r - edge, length])
    .lineTo([0, length])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
}
