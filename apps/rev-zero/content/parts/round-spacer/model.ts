import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  bore: mm(3.3),
  outside: mm(5.5),
  length: mm(10),
};

const edge = 0.1;

export default function main({ bore, outside, length } = defaultParams) {
  const [inner, outer] = [bore / 2, outside / 2];
  return draw([inner + edge, 0])
    .lineTo([outer - edge, 0])
    .lineTo([outer, edge])
    .lineTo([outer, length - edge])
    .lineTo([outer - edge, length])
    .lineTo([inner + edge, length])
    .lineTo([inner, length - edge])
    .lineTo([inner, edge])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
}
