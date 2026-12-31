import { makeCompound, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  centres: mm(128),
  diameter: mm(12),
  height: mm(35),
};

// A round bar on two round posts, with a blind hole for an M4 screw in the foot of each.
export default function main({ centres, diameter, height } = defaultParams) {
  const length = centres + 60;
  const axis = height - diameter / 2;
  const bar = makeCylinder(diameter / 2, length, [-length / 2, 0, axis], [1, 0, 0]).chamfer(0.5);
  const both = (radius, tall) =>
    makeCompound([-centres / 2, centres / 2].map((x) => makeCylinder(radius, tall, [x, 0, 0])));
  return bar.fuse(both(diameter / 2 - 1, axis)).cut(both(2, 8));
}
