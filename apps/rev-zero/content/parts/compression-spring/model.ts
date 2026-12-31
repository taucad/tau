import { drawCircle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  wire: mm(1),
  outside: mm(10),
  length: mm(30),
  coils: 8,
  dead: 3,
};

export const facts = (p = defaultParams) => ({
  'The outside is at least four times the wire': p.outside >= 4 * p.wire,
  'The coils do not touch at the free length': p.length >= (p.coils + p.dead) * p.wire,
});

export default function main({ wire, outside, length } = defaultParams) {
  return drawCircle(outside / 2)
    .cut(drawCircle(outside / 2 - wire))
    .sketchOnPlane('XY')
    .extrude(length);
}
