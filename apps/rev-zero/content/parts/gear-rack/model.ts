import { draw, makeBaseBox } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  module_mm: mm(1),
  length: mm(200),
  width: mm(10),
  height: mm(15),
};

export const facts = (p = defaultParams) => ({
  'A module of metal is left under the teeth': p.height >= 3.25 * p.module_mm,
});

const slope = (20 * Math.PI) / 180;

export default function main({ module_mm: m, length, width, height } = defaultParams) {
  const [pitch, root, round] = [Math.PI * m, height - 2.25 * m, 0.38 * m];
  const half = (z) => pitch / 4 - (z - height + m) * Math.tan(slope);
  const middle = half(root + round) + round / Math.cos(slope);
  const onRound = (degrees) => [
    middle + round * Math.cos((degrees * Math.PI) / 180),
    root + round + round * Math.sin((degrees * Math.PI) / 180),
  ];
  const [join, bend, foot] = [onRound(200), onRound(235), onRound(270)];

  const [tip, edge] = [
    [half(height), height],
    [half(root), root],
  ];

  const teeth = Math.ceil(length / pitch - 1e-9);
  const sides = Array.from({ length: teeth }, (_, i) =>
    [-1, 1].map((side) => ([x, z]) => [(i + 0.5) * pitch + side * x, z]),
  );
  const pen = draw([0, 0]).lineTo([0, root]);
  const bar = () =>
    pen
      .lineTo([length, 0])
      .close()
      .sketchOnPlane('XZ')
      .extrude(width)
      .translateY(width / 2);

  // A long rack has no radius at the root, because hundreds of them take too long to show. Its last corners end at the length.
  if (teeth > 60) {
    const corners = sides
      .flatMap(([left, right]) => [left(edge), left(tip), right(tip), right(edge)])
      .concat([[teeth * pitch, root]]);
    const over = corners.findIndex(([x]) => x >= length - 1e-9);
    for (const corner of corners.slice(0, over)) pen.lineTo(corner);
    const [[x0, z0], [x1, z1]] = [corners[over - 1], corners[over]];
    pen.lineTo([length, z0 + ((z1 - z0) * (length - x0)) / (x1 - x0)]);
    return bar();
  }
  for (const [left, right] of sides) {
    pen
      .lineTo(left(foot))
      .threePointsArcTo(left(join), left(bend))
      .lineTo(left(tip))
      .lineTo(right(tip))
      .lineTo(right(join))
      .threePointsArcTo(right(foot), right(bend));
  }
  const over = teeth * pitch - length;
  if (over < 1e-6) return bar();
  pen.lineTo([teeth * pitch, root]).lineTo([teeth * pitch, 0]);
  return bar().cut(makeBaseBox(2 * pitch, 2 * width, 2 * height).translate(length + pitch, 0, 0));
}
