import { draw, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(8),
  k: mm(5.5),
  s: mm(13),
  length: mm(70),
};

export default function main({ d, k, s, length } = defaultParams) {
  // One turned outline, whose cone takes off the corners, cut to the hexagon once.
  const wide = 0.6 * s;
  const hexagon = drawPolysides(s / Math.sqrt(3), 6)
    .sketchOnPlane('XY', -length)
    .extrude(length + k);
  return draw([0, k])
    .lineTo([0.475 * s, k])
    .lineTo([wide, k - (wide - 0.475 * s) / Math.sqrt(3)])
    .lineTo([wide, 0])
    .lineTo([d / 2, 0])
    .lineTo([d / 2, d - length])
    .lineTo([0, -length])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .intersect(hexagon);
}
