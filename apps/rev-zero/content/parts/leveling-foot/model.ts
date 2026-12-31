import { draw, drawCircle, drawPolysides } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(8),
  disc: mm(40),
  s: mm(15),
  under: mm(27.5),
  stud: mm(63),
};

export default function main({ d, disc, s, under, stud } = defaultParams) {
  const r = disc / 2;
  // The heights on the way up: pad, rim of the base, its shoulder, neck, hexagon.
  const [pad, rim, shoulder, neck] = [0.12, 0.3, 0.62, 0.74].map((part) => part * under);
  const top = under + stud;
  const bevel = d / 10;
  const base = draw([0, pad])
    .lineTo([r, pad])
    .lineTo([r, rim])
    .lineTo([s * 0.62, shoulder])
    .lineTo([0, shoulder])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const spindle = draw([0, shoulder])
    .lineTo([s * 0.42, shoulder])
    .lineTo([s * 0.42, neck])
    .lineTo([d / 2, neck])
    .lineTo([d / 2, top - bevel])
    .lineTo([d / 2 - bevel, top])
    .lineTo([0, top])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  // The corners of the hexagon are turned off at 30 degrees above and below.
  const [flat, corner] = [s * 0.475, s / Math.sqrt(3)];
  const fall = (corner - flat) / Math.sqrt(3);
  const turned = draw([0, neck])
    .lineTo([flat, neck])
    .lineTo([corner, neck + fall])
    .lineTo([corner, under - fall])
    .lineTo([flat, under])
    .lineTo([0, under])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const hexagon = drawPolysides(corner, 6)
    .rotate(30)
    .sketchOnPlane('XY', neck)
    .extrude(under - neck)
    .intersect(turned);
  return [
    {
      shape: drawCircle(r - 0.5)
        .sketchOnPlane('XY')
        .extrude(pad),
      name: 'Pad',
      color: '#2b2b2b',
    },
    { shape: base, name: 'Base', color: '#c4c7c9' },
    { shape: spindle.fuse(hexagon), name: 'Spindle', color: '#b0b4b8' },
  ];
}
