import { drawRoundedRectangle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  a: mm(30),
  b: mm(30),
  t: mm(2),
  length: mm(1000),
};

export default function main({ a, b, t, length } = defaultParams) {
  // The corner is bent round an inner radius of one wall, so the outer radius is two.
  return drawRoundedRectangle(a, b, 2 * t)
    .cut(drawRoundedRectangle(a - 2 * t, b - 2 * t, t))
    .sketchOnPlane('XY')
    .extrude(length);
}
