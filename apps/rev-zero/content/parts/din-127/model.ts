import { draw, drawRectangle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d1: mm(3.1),
  d2: mm(6.2),
  s: mm(0.8),
  r: mm(0.2),
};

// The section of the wire turned round Z and split once. The rounding of its two edges at the hole is the bevel that touches
// the round: the round itself would be nine tenths of all the triangles.
export default function main({ d1, d2, s, r } = defaultParams) {
  const [inside, outside, edge] = [d1 / 2, d2 / 2, r * (2 - Math.SQRT2)];
  const ring = draw([outside, 0])
    .lineTo([outside, s])
    .lineTo([inside + edge, s])
    .lineTo([inside, s - edge])
    .lineTo([inside, edge])
    .lineTo([inside + edge, 0])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  return ring.cut(
    drawRectangle(d2, s * 0.4)
      .translate(d2 / 2, 0)
      .sketchOnPlane('XY')
      .extrude(s),
  );
}
