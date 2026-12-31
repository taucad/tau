import { draw, drawCircle, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  da: mm(3.45),
  s: mm(5.5),
  m: mm(1.55),
  h: mm(3.9),
};

export default function main({ d, da, s, m, h } = defaultParams) {
  const slope = 1 / Math.sqrt(3);
  const wide = 0.6 * s;
  const drop = (wide - 0.475 * s) * slope;
  // The collar and its wall are generic: the standard gives only the height of the thread and the height over all.
  const collar = 0.45 * s;
  const wall = 0.04 * s;
  const nut = draw([d / 2, ((da - d) / 2) * slope])
    .lineTo([da / 2, 0])
    .lineTo([0.475 * s, 0])
    .lineTo([wide, drop])
    .lineTo([wide, m - drop])
    .lineTo([0.475 * s, m])
    .lineTo([collar, m])
    .lineTo([collar, h - wall])
    .lineTo([collar - wall, h])
    .lineTo([collar - 2 * wall, h])
    .lineTo([collar - 2 * wall, h - wall])
    .lineTo([collar - wall, h - wall])
    .lineTo([collar - wall, m])
    .lineTo([d / 2, m])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .intersect(
      drawPolysides(s / Math.sqrt(3), 6)
        .sketchOnPlane('XY')
        .extrude(h),
    );
  const insert = drawCircle(collar - wall)
    .cut(drawCircle(d / 2))
    .sketchOnPlane('XY', m)
    .extrude(h - wall - m);
  return [
    { shape: nut, name: 'Nut' },
    { shape: insert, name: 'Insert', color: '#e8e4d8' },
  ];
}
