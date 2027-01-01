import { draw, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(4),
  pitch: mm(0.7),
  s: mm(7),
  h: mm(8),
  m: mm(3.2),
  dk: mm(6.5),
  dw: mm(5.9),
  t: mm(5.26),
};

// All that is turned is one profile: the hole and its cone, the seat, the corners taken off, the dome. The hexagon then cuts it.
export default function main({ d, pitch, s, h, m, dk, dw, t } = defaultParams) {
  const core = d / 2 - 0.54125 * pitch;
  const wide = s * 0.6;
  const slope = 1 / Math.sqrt(3);
  const turned = draw([d / 2, 0])
    .lineTo([dw / 2, 0])
    .lineTo([wide, (wide - dw / 2) * slope])
    .lineTo([wide, m - (wide - dk / 2) * slope])
    .lineTo([dk / 2, m])
    .lineTo([dk / 2, h - dk / 2])
    .threePointsArcTo([0, h], [(dk / 2) * Math.SQRT1_2, h - (dk / 2) * (1 - Math.SQRT1_2)])
    .lineTo([0, t])
    .lineTo([core, t])
    .lineTo([core, (d / 2 - core) * slope])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  return drawPolysides(s * slope, 6)
    .sketchOnPlane('XY')
    .extrude(h)
    .intersect(turned);
}
