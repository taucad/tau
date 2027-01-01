import { draw, drawRectangle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(8),
  pitch: mm(1.25),
  dk: mm(20),
  k: mm(4.5),
  f: mm(5),
  length: mm(100),
};

export default function main({ d, pitch, dk, k, f, length } = defaultParams) {
  const tip = 0.6134 * pitch;
  // The head is a cap of a sphere, so half way up it is this wide.
  const ball = (dk * dk) / (8 * k) + k / 2;
  const middle = Math.sqrt(ball ** 2 - (ball - k / 2) ** 2);
  const neck = drawRectangle(d, d).sketchOnPlane('XY', -f).extrude(f);
  return draw([0, k])
    .threePointsArcTo([dk / 2, 0], [middle, k / 2])
    .lineTo([d / 2, 0])
    .lineTo([d / 2, tip - length])
    .lineTo([d / 2 - tip, -length])
    .lineTo([0, -length])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .fuse(neck);
}
