import { draw, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  pitch: mm(0.5),
  s: mm(5.5),
  k: mm(2),
  c: mm(0.275),
  dw: mm(4.84),
  r: mm(0.1),
  length: mm(12),
};

export default function main({ d, pitch, s, k, c, dw, r, length } = defaultParams) {
  // One turned outline, whose cone takes off the corners, cut to the hexagon once.
  const tip = 0.6134 * pitch;
  const bend = r * Math.SQRT1_2;
  const wide = 0.6 * s;
  const hexagon = drawPolysides(s / Math.sqrt(3), 6)
    .sketchOnPlane('XY', -length)
    .extrude(length + k);
  return draw([0, k])
    .lineTo([0.475 * s, k])
    .lineTo([wide, k - (wide - 0.475 * s) / Math.sqrt(3)])
    .lineTo([wide, c])
    .lineTo([dw / 2, c])
    .lineTo([dw / 2, 0])
    .lineTo([d / 2 + r, 0])
    .threePointsArcTo([d / 2, -r], [d / 2 + r - bend, bend - r])
    .lineTo([d / 2, tip - length])
    .lineTo([d / 2 - tip, -length])
    .lineTo([0, -length])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .intersect(hexagon);
}
