import { draw } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  dk: mm(5.6),
  k: mm(2.4),
  rf: mm(5),
  recess: oneOf('H', ['H', 'Z']),
  mH: mm(3),
  pH: mm(1.8),
  mZ: mm(2.8),
  pZ: mm(1.75),
  r: mm(0.1),
  length: mm(10),
};

export default function main({ d, dk, k, rf, recess, mH, pH, mZ, pZ, r, length } = defaultParams) {
  const dome = (x: number) => k - rf + Math.sqrt(rf ** 2 - x ** 2);
  const [m, depth] = recess === 'H' ? [mH, pH] : [mZ, pZ];
  const bend = r * Math.SQRT1_2;
  const body = draw([0, k])
    .threePointsArcTo([dk / 2, dome(dk / 2)], [dk / 4, dome(dk / 4)])
    .lineTo([dk / 2, 0])
    .lineTo([d / 2 + r, 0])
    .threePointsArcTo([d / 2, -r], [d / 2 + r - bend, bend - r])
    .lineTo([d / 2, -length])
    .lineTo([0, -length])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  // A wing is m wide where it meets the dome, narrows to the bottom, and runs out above the head.
  const bottom = k - depth;
  const out = 0.2 * m + (0.3 * m * depth) / (dome(m / 2) - bottom);
  const wing = draw([-0.2 * m, bottom])
    .lineTo([0.2 * m, bottom])
    .lineTo([out, k])
    .lineTo([-out, k])
    .close()
    .sketchOnPlane('XZ', -m / 10)
    .extrude(m / 5);
  return body.cut(wing.fuse(wing.clone().rotate(90, [0, 0, 0], [0, 0, 1])));
}
