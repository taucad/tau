import { drawCircle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d1: mm(3.2),
  d2: mm(7),
  h: mm(0.5),
};

// A rule between sizes is said the app's way and is read before anything is built.
export const facts = (p = defaultParams) => ({
  'The hole is inside the washer': p.d1 < p.d2,
});

export default function main({ d1, d2, h } = defaultParams) {
  return drawCircle(d2 / 2)
    .cut(drawCircle(d1 / 2))
    .sketchOnPlane('XY')
    .extrude(h);
}
