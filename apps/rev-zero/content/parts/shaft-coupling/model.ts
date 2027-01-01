import { draw, makeCompound, makeCylinder } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  style: oneOf('rigid', ['rigid', 'beam', 'jaw']),
  outside: mm(14),
  length: mm(25),
  screw: mm(4),
  bore_a: mm(5),
  bore_b: mm(8),
};

const polar = (r, angle) => [r * Math.cos(angle), r * Math.sin(angle)];
const [edge, mouth] = [0.5, 0.3];

export default function main({ style, outside, length, screw, bore_a, bore_b } = defaultParams) {
  const [r, end] = [outside / 2, length / 2];
  // Two set screws near an end, at a right angle.
  const screws = (z) =>
    [
      [1, 0, 0],
      [0, 1, 0],
    ].map((way) => makeCylinder(screw / 2, r + 1, [0, 0, z], way));

  if (style !== 'jaw') {
    const [a, b] = [bore_a / 2, bore_b / 2];
    return draw([a + mouth, -end])
      .lineTo([r - edge, -end])
      .lineTo([r, edge - end])
      .lineTo([r, end - edge])
      .lineTo([r - edge, end])
      .lineTo([b + mouth, end])
      .lineTo([b, end - mouth])
      .lineTo([b, 0])
      .lineTo([a, 0])
      .lineTo([a, mouth - end])
      .close()
      .sketchOnPlane('XZ')
      .revolve()
      .cutAll([...screws(-length / 3), ...screws(length / 3)]);
  }

  // Two hubs with three jaws each, and between the six jaws a spider with six arms.
  const [gap, inner, arm] = [0.28 * length, 0.27 * outside, 0.06 * outside];
  const beside = (radius, sixth, side) => polar(radius, (sixth * Math.PI) / 3 + side * Math.asin(arm / radius));
  const jaw = (sixth) =>
    draw(beside(inner, sixth, 1))
      .lineTo(beside(r, sixth, 1))
      .threePointsArcTo(beside(r, sixth + 1, -1), polar(r, ((sixth + 0.5) * Math.PI) / 3))
      .lineTo(beside(inner, sixth + 1, -1))
      .threePointsArcTo(beside(inner, sixth, 1), polar(inner, ((sixth + 0.5) * Math.PI) / 3))
      .close()
      .sketchOnPlane('XY', -gap / 2)
      .extrude(gap - 0.5);
  const jaws = makeCompound([0, 2, 4].map(jaw));
  const hub = (bore) => {
    const b = bore / 2;
    return draw([b + mouth, -end])
      .lineTo([r - edge, -end])
      .lineTo([r, edge - end])
      .lineTo([r, -gap / 2])
      .lineTo([b, -gap / 2])
      .lineTo([b, mouth - end])
      .close()
      .sketchOnPlane('XZ')
      .revolve()
      .fuse(jaws)
      .cutAll(screws(-length / 3));
  };
  const reach = r - 0.5;
  const star = draw(beside(inner, 0, 1));
  for (let i = 1; i <= 6; i++) {
    star
      .threePointsArcTo(beside(inner, i, -1), polar(inner, ((i - 0.5) * Math.PI) / 3))
      .lineTo(beside(reach, i, -1))
      .threePointsArcTo(beside(reach, i, 1), polar(reach, (i * Math.PI) / 3))
      .lineTo(beside(inner, i, 1));
  }
  const spider = star
    .close()
    .sketchOnPlane('XY', 0.5 - gap / 2)
    .extrude(gap - 1)
    .cut(makeCylinder(0.15 * outside, gap, [0, 0, -gap / 2]));
  return [
    { shape: hub(bore_a), name: 'Lower hub' },
    { shape: hub(bore_b).rotate(180, [0, 0, 0], [1, 0, 0]), name: 'Upper hub' },
    { shape: spider, name: 'Spider', color: '#b3392f' },
  ];
}
