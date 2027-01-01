import { draw, drawCircle } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  D: mm(10),
  B: mm(4),
  Df: mm(11.5),
  Bf: mm(1),
  closure: oneOf('ZZ', ['open', 'ZZ']),
  // One of its pieces alone, by the name that the datasheet has for it. With nothing said it is the whole part.
  piece: '',
};

// Three rings and no loop: the balls and their cage are one ring between the races, which a shield covers. A race takes three tenths of the wall.
export default function main({ d, D, B, Df, Bf, closure, piece } = defaultParams) {
  const wall = (D - d) / 2;
  const [bore, inner, outer, outside, flange] = [d / 2, d / 2 + wall * 0.3, D / 2 - wall * 0.3, D / 2, Df / 2];
  const between = closure === 'open' ? B * 0.6 : B * 0.9;
  const turned = (profile) => profile.close().sketchOnPlane('XZ').revolve();
  const all = [
    {
      shape: turned(
        draw([outer, 0])
          .lineTo([flange, 0])
          .lineTo([flange, Bf])
          .lineTo([outside, Bf])
          .lineTo([outside, B])
          .lineTo([outer, B]),
      ),
      name: 'Outer ring',
    },
    {
      shape: turned(draw([bore, 0]).lineTo([inner, 0]).lineTo([inner, B]).lineTo([bore, B])),
      name: 'Inner ring',
    },
    {
      shape: drawCircle(outer)
        .cut(drawCircle(inner))
        .sketchOnPlane('XY', (B - between) / 2)
        .extrude(between),
      name: closure === 'open' ? 'Balls and cage' : 'Shields',
    },
  ];
  return all.filter((one) => !piece || (piece === 'Inner') === (one.name === 'Inner ring'));
}
