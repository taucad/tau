import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  wide: mm(41.3),
  high: mm(51),
  foot: mm(35),
  t: mm(3),
  outer: mm(3),
  axis: mm(29.4),
  spacing: mm(31),
  hole: mm(3.2),
  play: mm(2),
  opening: mm(32),
  cut: mm(4),
};

// The holes of the foot: [x, y, width, length along X, length along Y], from the middle of one end to the middle of the other.
const both = (list) =>
  list.flatMap(([x, y, ...rest]) => [
    [x, y, ...rest],
    [x, -y, ...rest],
  ]);
const FEET = {
  35: {
    holes: [
      [10.5, 0, 3.2, 0, 0],
      ...both([
        [10.5, 9.75, 3.2, 0, 6.5],
        [20.25, 13, 3.2, 6.5, 0],
      ]),
    ],
    notch: [17, 3.2, 19, 18],
  },
  41.3: {
    holes: [
      [9.5, 0, 4.3, 0, 0],
      ...both([
        [9.5, 14.3, 4.3, 0, 3.2],
        [19, 14.3, 4.3, 0, 3.2],
        [26.9, 15.9, 4.3, 3.2, 0],
        [14.25, 6.35, 4.3, 3.1, 0],
      ]),
    ],
    notch: [19, 4.3, 22, 22.2],
  },
  65: { holes: both([[36.95, 20, 4.3, 41.7, 0]]) },
};

const slot = (x, y, wide, dx, dy) => {
  const [r, a, b] = [wide / 2, dx / 2, dy / 2];
  if (dy > dx)
    return draw([x + r, y - b])
      .lineTo([x + r, y + b])
      .threePointsArcTo([x - r, y + b], [x, y + b + r])
      .lineTo([x - r, y - b])
      .threePointsArcTo([x + r, y - b], [x, y - b - r])
      .close();
  if (dx > dy)
    return draw([x - a, y - r])
      .lineTo([x + a, y - r])
      .threePointsArcTo([x + a, y + r], [x + a + r, y])
      .lineTo([x - a, y + r])
      .threePointsArcTo([x - a, y - r], [x - a - r, y])
      .close();
  return draw([x + r, y])
    .threePointsArcTo([x - r, y], [x, y + r])
    .threePointsArcTo([x + r, y], [x, y - r])
    .close();
};
const corner = (x, y, dx, dy) =>
  draw([x, y])
    .lineTo([x + dx, y])
    .lineTo([x, y + dy])
    .close();

export default function main({ wide, high, foot, t, outer, axis, spacing, hole, play, opening, cut } = defaultParams) {
  const [bend, inner] = [outer * (1 - Math.SQRT1_2), outer - t];
  const pen = draw([outer, 0]).lineTo([foot, 0]).lineTo([foot, t]).lineTo([outer, t]);
  if (inner > 0) pen.threePointsArcTo([t, outer], [outer - inner * Math.SQRT1_2, outer - inner * Math.SQRT1_2]);
  const sheet = pen
    .lineTo([t, high])
    .lineTo([0, high])
    .lineTo([0, outer])
    .threePointsArcTo([outer, 0], [bend, bend])
    .close();
  const along = (drawing, width, y) => drawing.sketchOnPlane('XZ', -y).extrude(width);
  let body = along(sheet, wide, wide / 2);

  const { holes, notch } = FEET[wide];
  const half = spacing / 2;
  const plate = [
    ...[-half, half].flatMap((y) => [-half, half].map((z) => slot(y, axis + z, hole, 0, play))),
    slot(0, axis, opening, 0, play),
    ...[-1, 1].map((side) => corner((side * wide) / 2, high, -side * cut, -cut)),
  ];
  const floor = holes.map((one) => slot(...one));
  if (notch) {
    const [x, round, from, across] = notch;
    const [r, a] = [round / 2, across / 2];
    floor.push(
      draw([x, -r])
        .lineTo([from, -r])
        .lineTo([from, -a])
        .lineTo([foot + 1, -a])
        .lineTo([foot + 1, a])
        .lineTo([from, a])
        .lineTo([from, r])
        .lineTo([x, r])
        .threePointsArcTo([x, -r], [x - r, 0])
        .close(),
    );
  } else {
    floor.push(...[-1, 1].map((side) => corner(foot, (side * wide) / 2, -cut, -side * cut)));
    const gusset = draw([t, t]).lineTo([22.4, t]).lineTo([t, 30.4]).close();
    body = body.fuse(along(gusset, 2.5, wide / 2)).fuse(along(gusset, 2.5, 2.5 - wide / 2));
  }
  return body.cutAll([
    ...plate.map((one) => one.sketchOnPlane('YZ', -1).extrude(t + 2)),
    ...floor.map((one) => one.sketchOnPlane('XY', -1).extrude(t + 2)),
  ]);
}
