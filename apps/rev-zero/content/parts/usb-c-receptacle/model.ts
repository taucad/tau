import { draw, drawRectangle, drawRoundedRectangle, makeBaseBox, makeCompound, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  length: mm(7.35),
  under: mm(0.15),
  tail: mm(0.38),
  pins: 16,
};

const both = (shape) => [shape, shape.clone().mirror('XZ')];
const box = (from, to, side, floor, [wide, high]) =>
  makeBaseBox(to - from, wide, high).translate((from + to) / 2, side, floor);

export default function main({ length, under, tail, pins } = defaultParams) {
  const middle = under + 1.58;
  const slot = (wide, high) => drawRoundedRectangle(wide, high, high / 2 - 0.001).translate(0, middle);
  const sunk = under < 0;

  // The shell is a strip of 0.3 bent round, with its feet; the insulator closes it behind and carries the tongue.
  const tube = slot(8.94, 3.16).cut(slot(8.34, 2.56)).sketchOnPlane('YZ').extrude(length);
  const foot = (at, wide, deep) =>
    draw([at - wide / 2, middle])
      .lineTo([at + wide / 2, middle])
      .lineTo([at + wide / 2, 0.2 - deep])
      .lineTo([at + wide / 2 - 0.2, -deep])
      .lineTo([at - wide / 2 + 0.2, -deep])
      .lineTo([at - wide / 2, 0.2 - deep])
      .close()
      .sketchOnPlane('XZ', -4.17)
      .extrude(-0.3);
  const wing = (at, wide) =>
    draw([4.4, 0])
      .lineTo([5.47, 0])
      .lineTo([5.47, -0.85])
      .lineTo([5.77, -0.85])
      .lineTo([5.77, 0.3])
      .lineTo([4.2, 0.3])
      .close()
      .sketchOnPlane('YZ', at - wide / 2)
      .extrude(wide);
  const feet = sunk
    ? [wing(2.1, 1.2), wing(6.1, 0.8)]
    : pins === 6
      ? [foot(2.6, 0.8, 1), foot(6.4, 0.8, 1)]
      : [foot(2.6, 0.8, 0.95), foot(6.78, 1.1, 0.95)];
  const footed = tube.fuse(makeCompound(feet.flatMap(both)));
  // The six contacts lie in the plane of the shell's underside, which is cut away over them.
  const shell = pins === 6 ? footed.cut(box(5.6, length, 0, 0, [6.4, 0.3])) : footed;

  const block = slot(8.34, 2.56)
    .sketchOnPlane('YZ', 4.6)
    .extrude(length - 4.6);
  const sole = pins === 6 ? [box(5.6, length, 0, 0.12, [6.4, 0.18])] : [];
  const root = slot(6.69, 1.2).sketchOnPlane('YZ', 3.6).extrude(1);
  const tongue = drawRectangle(3.45, 6.69)
    .fillet(0.5, (corner) => corner.inBox([-2, -4], [-1, 4]))
    .translate(1.875, 0)
    .sketchOnPlane('XY', middle - 0.35)
    .extrude(0.7);
  const pegs = pins === 16 && !sunk ? both(makeCylinder(0.25, 0.6 + under, [6.28, 2.89, -0.6])) : [];

  // Where the contacts leave, from the middle outwards, and how wide each is.
  const sides =
    pins === 6
      ? [
          [0.5, 0.5],
          [1.52, 0.56],
          [2.75, 0.6],
        ]
      : [0.25, 0.75, 1.25, 1.75, 2.275, 2.525, 3.075, 3.325].map((side) => [side, 0.2]);
  const contacts = sides.flatMap(([side, wide]) =>
    both(box(length - (sunk ? 0 : 1), length + tail, side, 0, [wide, 0.12])),
  );

  return [
    { shape: shell, name: 'Shell', color: '#c4c7cc' },
    { shape: makeCompound([block, root, tongue, ...sole, ...pegs]), name: 'Insulator', color: '#1b1b1d' },
    { shape: makeCompound(contacts), name: 'Contacts', color: '#d4af37' },
  ];
}
