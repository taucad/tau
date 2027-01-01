import { Sketcher, draw, makeBaseBox, makeCompound } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  long: mm(25.5),
  high: mm(3.1),
  beside: 14,
  behind: 10,
  pitch: mm(1.27),
  first: mm(1.5),
  lid: mm(17.6),
  across: mm(15.8),
  gap: mm(1.05),
  side: mm(1.1),
  aerial: mm(1.6),
};

// The same for every module: the width of the board, its thickness, and a pad with the half hole in its edge.
const [wide, thick, padWide, padDeep, holeRadius] = [18, 0.8, 0.9, 0.45, 0.275];

// The antenna: from its own left end, and from the end of the board.
const aerialPath = [
  [0, 0.36],
  [3.06, 0.36],
  [3.06, 3.05],
  [4.7, 3.05],
  [4.7, 0.36],
  [7.8, 0.36],
  [7.8, 3.05],
  [9.45, 3.05],
  [9.45, 0.36],
  [14.65, 0.36],
  [14.65, 6.1],
  [13.8, 6.1],
  [13.8, 1.2],
  [12.35, 1.2],
  [12.35, 6.1],
  [11.6, 6.1],
  [11.6, 1.2],
  [10.3, 1.2],
  [10.3, 3.9],
  [6.95, 3.9],
  [6.95, 1.2],
  [5.55, 1.2],
  [5.55, 3.9],
  [2.2, 3.9],
  [2.2, 1.2],
  [0.85, 1.2],
  [0.85, 5.4],
  [0, 5.4],
];

const plate = ([first, ...others], from, height) =>
  others
    .reduce((pen, point) => pen.lineTo(point), new Sketcher('XY', from).movePointerTo(first))
    .close()
    .extrude(height);

export default function main({
  long,
  high,
  beside,
  behind,
  pitch,
  first,
  lid,
  across,
  gap,
  side,
  aerial,
} = defaultParams) {
  const [end, edge] = [long / 2, wide / 2];
  const along = Array.from({ length: beside }, (_, at) => first - end + at * pitch);
  const over = Array.from({ length: behind }, (_, at) => (at - (behind - 1) / 2) * 1.27);

  // The board is one outline that leaves room for the pads, which fill it to the edge.
  const bite = [
    [-padWide / 2, 0],
    [-padWide / 2, padDeep],
    [padWide / 2, padDeep],
    [padWide / 2, 0],
  ];
  const outline = [
    [end, -edge],
    [end, edge],
    ...along.toReversed().flatMap((x) => bite.map(([to, deep]) => [x - to, edge - deep])),
    [-end, edge],
    ...over.toReversed().flatMap((y) => bite.map(([to, deep]) => [deep - end, y - to])),
    [-end, -edge],
    ...along.flatMap((x) => bite.map(([to, deep]) => [x + to, deep - edge])),
  ];
  const board = plate(outline, 0, thick);

  const pad = draw([-padWide / 2, 0])
    .lineTo([-holeRadius, 0])
    .threePointsArcTo([holeRadius, 0], [0, -holeRadius])
    .lineTo([padWide / 2, 0])
    .lineTo([padWide / 2, -padDeep])
    .lineTo([-padWide / 2, -padDeep])
    .close()
    .sketchOnPlane('XY')
    .extrude(thick);
  const pads = makeCompound([
    ...along.flatMap((x) => [pad.clone().translate(x, edge, 0), pad.clone().rotate(180).translate(x, -edge, 0)]),
    ...over.map((y) => pad.clone().rotate(90).translate(-end, y, 0)),
  ]);

  const cover = makeBaseBox(lid, across, high - thick)
    .translate(gap + lid / 2 - end, side + across / 2 - edge, thick)
    .fillet(0.3, (edges) => edges.not((one) => one.inPlane('XY', thick)));
  const antenna = plate(
    aerialPath.map(([right, down]) => [end - down, edge - aerial - right]),
    thick,
    0.035,
  );
  return [
    { shape: board, name: 'Board', color: '#1f2328' },
    { shape: pads, name: 'Pads', color: '#d4af37' },
    { shape: cover, name: 'Lid', color: '#c3c6cb' },
    { shape: antenna, name: 'Antenna', color: '#b87333' },
  ];
}
