import { draw, drawRectangle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(4),
  dk: mm(7.5),
  k: mm(2.2),
  m: mm(4.2),
  length: mm(40),
};

export default function main({ d, dk, k, m, length } = defaultParams) {
  const land = k - (dk - d) / 2;
  const arm = drawRectangle(m, 0.22 * m);
  const recess = arm
    .fuse(arm.rotate(90))
    .sketchOnPlane('XY', -0.7 * k)
    .extrude(0.7 * k);
  return draw([0, 0])
    .lineTo([dk / 2, 0])
    .lineTo([dk / 2, -land])
    .lineTo([d / 2, -k])
    .lineTo([d / 2, d - length])
    .lineTo([0, -length])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .cut(recess);
}
