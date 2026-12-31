import { draw, drawRectangle } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  b: mm(4),
  h: mm(4),
  c: mm(0.16),
  length: mm(16),
  form: oneOf('A', ['A', 'B']),
};

export default function main({ b, h, c, length, form } = defaultParams) {
  const [x, y] = [length / 2 - b / 2, b / 2];
  const round = () =>
    draw([-x, -y]).lineTo([x, -y]).tangentArcTo([x, y]).lineTo([-x, y]).tangentArcTo([-x, -y]).close();
  return (form === 'A' ? round() : drawRectangle(length, b))
    .sketchOnPlane('XY')
    .extrude(h)
    .chamfer(c, (edge) => edge.either([(e) => e.inPlane('XY', 0), (e) => e.inPlane('XY', h)]));
}
