import { draw, makeBaseBox } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  s: mm(0.6),
  a: mm(0.5),
  length: mm(16),
};

export default function main({ d, s, a, length } = defaultParams) {
  const [outer, inner, lead] = [d / 2, d / 2 - s, d / 2 - s / 2];
  const tube = draw([inner, 0])
    .lineTo([lead, 0])
    .lineTo([outer, a])
    .lineTo([outer, length - a])
    .lineTo([lead, length])
    .lineTo([inner, length])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  return tube.cut(makeBaseBox(d, d / 10, length).translate(d / 2, 0, 0));
}
