import { draw, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  pitch: mm(0.5),
  dp: mm(2),
  s: mm(1.5),
  t: mm(2),
  ts: mm(1.2),
  ls: mm(3),
  length: mm(6),
};

export default function main({ d, pitch, dp, s, t, ts, ls, length } = defaultParams) {
  const depth = length <= ls ? ts : t;
  const edge = 0.6134 * pitch;
  const point = (d - dp) / 2;
  const socket = drawPolysides(s / Math.sqrt(3), 6)
    .sketchOnPlane('XY', -depth)
    .extrude(depth);
  return draw([0, 0])
    .lineTo([d / 2 - edge, 0])
    .lineTo([d / 2, -edge])
    .lineTo([d / 2, point - length])
    .lineTo([dp / 2, -length])
    .lineTo([0, -length])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .cut(socket);
}
