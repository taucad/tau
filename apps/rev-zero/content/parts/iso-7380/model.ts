import { draw, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  pitch: mm(0.5),
  dk: mm(5.7),
  dL: mm(2.6),
  k: mm(1.65),
  rf: mm(3.5),
  s: mm(2),
  t: mm(1.04),
  rt: mm(0.3),
  length: mm(10),
};

export default function main({ d, pitch, dk, dL, k, rf, s, t, rt, length } = defaultParams) {
  // The dome is of a ball about the axis: from the flat on top it comes down to a low rim at the edge of the head.
  const middle = k - Math.sqrt(rf ** 2 - (dL / 2) ** 2);
  const dome = (x: number) => middle + Math.sqrt(rf ** 2 - x ** 2);
  const between = (dk + dL) / 4;
  const tip = 0.6134 * pitch;
  const bend = rt * Math.SQRT1_2;
  const socket = drawPolysides(s / Math.sqrt(3), 6)
    .sketchOnPlane('XY', k - t)
    .extrude(t);
  return draw([0, k])
    .lineTo([dL / 2, k])
    .threePointsArcTo([dk / 2, dome(dk / 2)], [between, dome(between)])
    .lineTo([dk / 2, 0])
    .lineTo([d / 2 + rt, 0])
    .threePointsArcTo([d / 2, -rt], [d / 2 + rt - bend, bend - rt])
    .lineTo([d / 2, tip - length])
    .lineTo([d / 2 - tip, -length])
    .lineTo([0, -length])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .cut(socket);
}
