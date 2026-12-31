import { drawCircle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  inside: mm(24.99),
  cord: mm(3.53),
};

export default function main({ inside, cord } = defaultParams) {
  return drawCircle(cord / 2)
    .translate((inside + cord) / 2, 0)
    .sketchOnPlane('XZ')
    .revolve();
}
