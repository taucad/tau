import { draw, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  da: mm(3.45),
  s: mm(5.5),
  m: mm(1.8),
};

export default function main({ d, da, s, m } = defaultParams) {
  // One turned outline, with both countersinks and the cones that take off the corners, cut to the hexagon once.
  const slope = 1 / Math.sqrt(3);
  const sink = ((da - d) / 2) * slope;
  const wide = 0.6 * s;
  const drop = (wide - 0.475 * s) * slope;
  return draw([d / 2, sink])
    .lineTo([da / 2, 0])
    .lineTo([0.475 * s, 0])
    .lineTo([wide, drop])
    .lineTo([wide, m - drop])
    .lineTo([0.475 * s, m])
    .lineTo([da / 2, m])
    .lineTo([d / 2, m - sink])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .intersect(
      drawPolysides(s / Math.sqrt(3), 6)
        .sketchOnPlane('XY')
        .extrude(m),
    );
}
