import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  a: mm(30),
  b: mm(30),
  t: mm(3),
  r: mm(5),
  length: mm(1000),
};

export default function main({ a, b, t, r, length } = defaultParams) {
  // The toes are rounded with half of the root radius, as the standard's table has it. The outer corner is sharp.
  return draw([-a / 2, -b / 2])
    .hLine(a)
    .vLine(t)
    .customCorner(r / 2)
    .hLine(t - a)
    .customCorner(r)
    .vLine(b - t)
    .customCorner(r / 2)
    .hLine(-t)
    .close()
    .sketchOnPlane('XY')
    .extrude(length);
}
