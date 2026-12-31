import { draw, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  flange: mm(22),
  hub: mm(10),
  height: mm(12),
  plate: mm(2),
  hole: mm(3),
  circle: mm(16),
  screw: mm(3),
  at: mm(8),
  bore: mm(5),
};

export default function main({ flange, hub, height, plate, hole, circle, screw, at, bore } = defaultParams) {
  const [b, f, h, c] = [bore / 2, flange / 2, hub / 2, 0.3];
  const body = draw([b + c, 0])
    .lineTo([f - c, 0])
    .lineTo([f, c])
    .lineTo([f, plate - c])
    .lineTo([f - c, plate])
    .lineTo([h, plate])
    .lineTo([h, height - c])
    .lineTo([h - c, height])
    .lineTo([b + c, height])
    .lineTo([b, height - c])
    .lineTo([b, c])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const holes = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ].map(([x, y]) => makeCylinder(hole / 2, plate, [(x * circle) / 2, (y * circle) / 2, 0]));
  const across = Math.SQRT1_2 * hub;
  return body.cutAll([...holes, makeCylinder(screw / 2, 2 * hub, [-across, -across, at], [1, 1, 0])]);
}
