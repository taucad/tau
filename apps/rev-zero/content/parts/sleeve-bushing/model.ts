import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(8),
  D: mm(12),
  Df: mm(12),
  e: mm(0),
  c: mm(0.3),
  length: mm(8),
};

export default function main({ d, D, Df, e, c, length } = defaultParams) {
  const [inner, outer, flange] = [d / 2, D / 2, Df / 2];
  const foot = draw([inner + c, 0])
    .lineTo([flange - c, 0])
    .lineTo([flange, c]);
  const side = e > 0 ? foot.lineTo([flange, e]).lineTo([outer, e]) : foot;
  return side
    .lineTo([outer, length - c])
    .lineTo([outer - c, length])
    .lineTo([inner + c, length])
    .lineTo([inner, length - c])
    .lineTo([inner, c])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
}
