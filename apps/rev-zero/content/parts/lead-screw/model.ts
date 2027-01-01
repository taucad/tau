import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(8),
  length: mm(300),
};

const CHAMFER = 0.5;

export default function main({ d, length } = defaultParams) {
  return draw([0, 0])
    .hLine(d / 2 - CHAMFER)
    .line(CHAMFER, CHAMFER)
    .vLine(length - 2 * CHAMFER)
    .line(-CHAMFER, CHAMFER)
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
}
