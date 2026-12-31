import { drawCircle } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(8),
  D: mm(22),
  B: mm(7),
  closure: oneOf('open', ['open', 'ZZ', '2RS']),
};

// Three rings and no loop: the balls and their cage are one ring between the races, which a shield or a seal covers.
export default function main({ d, D, B, closure } = defaultParams) {
  const ring = (outer, inner, height) =>
    drawCircle(outer / 2)
      .cut(drawCircle(inner / 2))
      .sketchOnPlane('XY', -height / 2)
      .extrude(height);
  const gap = (D - d) / 2;
  const between = closure === 'open' ? B * 0.6 : B * 0.9;
  return [
    { shape: ring(D, D - gap * 0.6, B), name: 'Outer ring' },
    { shape: ring(d + gap * 0.6, d, B), name: 'Inner ring' },
    { shape: ring(D - gap * 0.6, d + gap * 0.6, between), name: closure === 'open' ? 'Balls and cage' : 'Closure' },
  ];
}
