import { draw, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(5),
  da: mm(5.75),
  s: mm(8),
  m: mm(5),
  dc: mm(11.8),
  dw: mm(9.8),
  c: mm(1),
};

export default function main({ d, da, s, m, dc, dw, c } = defaultParams) {
  const slope = 1 / Math.sqrt(3);
  const rise = Math.tan(Math.PI / 9);
  const wide = 0.6 * s;
  const sink = ((da - d) / 2) * slope;
  const inner = 0.45 * s;
  const flange = draw([0, 0])
    .lineTo([dc / 2, 0])
    .lineTo([dc / 2, c - ((dc - dw) / 2) * rise])
    .lineTo([inner, c + (dw / 2 - inner) * rise])
    .lineTo([0, c + (dw / 2 - inner) * rise])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const top = draw([0, 0])
    .lineTo([wide, 0])
    .lineTo([wide, m - (wide - 0.475 * s) * slope])
    .lineTo([0.475 * s, m])
    .lineTo([0, m])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .intersect(
      drawPolysides(s / Math.sqrt(3), 6)
        .sketchOnPlane('XY')
        .extrude(m),
    );
  const bore = draw([0, 0])
    .lineTo([da / 2, 0])
    .lineTo([d / 2, sink])
    .lineTo([d / 2, m - sink])
    .lineTo([da / 2, m])
    .lineTo([0, m])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  return flange.fuse(top).cut(bore);
}
