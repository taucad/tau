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
  dka: mm(5.54),
  r: mm(0.1),
  length: mm(12),
};

export default function main({ d, pitch, dk, k, s, t, dka, r, length } = defaultParams) {
  const tip = 0.6134 * pitch;
  // The fillet turns from the cone to the shank by 45 degrees, half of it on either side of its middle.
  const turn = Math.PI / 8;
  const run = r * Math.tan(turn);
  const socket = drawPolysides(s / Math.sqrt(3), 6)
    .sketchOnPlane('XY', -t)
    .extrude(t);
  return draw([0, 0])
    .lineTo([dka / 2, 0])
    .lineTo([dka / 2, (dka - dk) / 2])
    .lineTo([d / 2 + run * Math.SQRT1_2, run * Math.SQRT1_2 - k])
    .threePointsArcTo([d / 2, -k - run], [d / 2 + r - r * Math.cos(turn), r * Math.sin(turn) - k - run])
    .lineTo([d / 2, tip - length])
    .lineTo([d / 2 - tip, -length])
    .lineTo([0, -length])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .cut(socket);
}
