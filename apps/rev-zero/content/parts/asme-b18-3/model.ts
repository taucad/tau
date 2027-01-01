import { draw, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(6.35),
  pitch: mm(1.27),
  dk: mm(9.525),
  k: mm(6.35),
  s: mm(4.7625),
  t: mm(3.048),
  v: mm(0.635),
  u: mm(0.254),
  f: mm(7.0612),
  length: mm(25.4),
};

export default function main({ d, pitch, dk, k, s, t, v, u, f, length } = defaultParams) {
  const tip = 0.6134 * pitch;
  const r = (f - d) / 2;
  const bend = r * Math.SQRT1_2;
  const socket = drawPolysides(s / Math.sqrt(3), 6)
    .sketchOnPlane('XY', k - t)
    .extrude(t);
  return draw([0, k])
    .lineTo([dk / 2 - v, k])
    .lineTo([dk / 2, k - v])
    .lineTo([dk / 2, u])
    .lineTo([dk / 2 - u, 0])
    .lineTo([f / 2, 0])
    .threePointsArcTo([d / 2, -r], [f / 2 - bend, bend - r])
    .lineTo([d / 2, tip - length])
    .lineTo([d / 2 - tip, -length])
    .lineTo([0, -length])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .cut(socket);
}
