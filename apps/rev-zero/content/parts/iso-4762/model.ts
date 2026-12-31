import { drawCircle, drawPolysides, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  dk: mm(5.5),
  k: mm(3),
  s: mm(2.5),
  t: mm(1.3),
  length: mm(12),
};

export default function main({ d, dk, k, s, t, length } = defaultParams) {
  const head = drawCircle(dk / 2)
    .sketchOnPlane('XY')
    .extrude(k);
  const socket = drawPolysides(s / Math.sqrt(3), 6)
    .sketchOnPlane('XY', k - t)
    .extrude(t);
  return head.cut(socket).fuse(makeCylinder(d / 2, length, [0, 0, -length]));
}
