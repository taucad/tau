import { draw, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  dk: mm(5.5),
  k: mm(3),
  s: mm(2.5),
  t: mm(1.3),
  pitch: mm(0.5),
  v: mm(0.3),
  r: mm(0.1),
  dw: mm(5.07),
  length: mm(12),
};

export default function main({ d, dk, k, s, t, pitch, v, r, dw, length } = defaultParams) {
  const tip = 0.6134 * pitch;
  const edge = (dk - dw) / 2;
  const bend = r * Math.SQRT1_2;
  const socket = drawPolysides(s / Math.sqrt(3), 6)
    .sketchOnPlane('XY', k - t)
    .extrude(t);
  return draw([0, k])
    .lineTo([dk / 2 - v, k])
    .lineTo([dk / 2, k - v])
    .lineTo([dk / 2, edge])
    .lineTo([dw / 2, 0])
    .lineTo([d / 2 + r, 0])
    .threePointsArcTo([d / 2, -r], [d / 2 + r - bend, bend - r])
    .lineTo([d / 2, tip - length])
    .lineTo([d / 2 - tip, -length])
    .lineTo([0, -length])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .cut(socket);
}
