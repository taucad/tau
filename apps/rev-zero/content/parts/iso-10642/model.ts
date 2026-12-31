import { draw, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  pitch: mm(0.5),
  dk: mm(6.72),
  k: mm(1.86),
  s: mm(2),
  t: mm(1.1),
  length: mm(12),
};

export default function main({ d, pitch, dk, k, s, t, length } = defaultParams) {
  const tip = 0.6134 * pitch;
  const socket = drawPolysides(s / Math.sqrt(3), 6)
    .sketchOnPlane('XY', -t)
    .extrude(t);
  return draw([0, 0])
    .lineTo([dk / 2, 0])
    .lineTo([d / 2, -k])
    .lineTo([d / 2, tip - length])
    .lineTo([d / 2 - tip, -length])
    .lineTo([0, -length])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .cut(socket);
}
