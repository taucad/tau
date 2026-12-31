import { CompoundSketch, draw, drawCircle, drawRectangle } from 'replicad';
import type { Drawing, Point2D, Sketch } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  length: mm(500),
  columns: 1,
  rows: 1,
  cell: mm(20),
  slot: mm(6),
  depth: mm(5.5),
  bore: mm(5.5),
  lip: mm(1.5),
  pocket: mm(12.2),
  web: mm(0.8),
  skin: mm(2),
  wall: mm(0.8),
  corner: mm(1.5),
  hollow: mm(0),
};

const polygon = ([first, ...rest]: Point2D[]) => rest.reduce((pen, point) => pen.lineTo(point), draw(first)).close();
const mirrored = (points: Point2D[], turn: (point: Point2D) => Point2D) => points.map(turn).toReversed();

export default function main({
  length,
  columns,
  rows,
  cell,
  slot,
  depth,
  bore,
  lip,
  pocket,
  web,
  skin,
  wall,
  corner,
  hollow,
} = defaultParams) {
  const half = cell / 2;
  const hub = half - depth;
  const wide = pocket / 2;

  // Half a slot from its opening to its floor: how far from its middle, and how deep.
  const flank: Point2D[] = [
    [slot / 2, 0],
    [slot / 2, lip],
    [wide, lip],
    [wide, half - wide - web],
    [hub - web, depth],
  ];
  const slotPoints: Point2D[] = [...flank.map(([x, y]): Point2D => [-x, y]), ...flank.toReversed()];

  // The outside is one line round the four sides, each with a slot in every cell and a round corner at its end.
  const X = columns * half;
  const Y = rows * half;
  const sides: Array<[number, number, (along: number, deep: number) => Point2D]> = [
    [columns, X, (a, d) => [a, d - Y]],
    [rows, Y, (a, d) => [X - d, a]],
    [columns, X, (a, d) => [-a, Y - d]],
    [rows, Y, (a, d) => [d - X, -a]],
  ];
  const pen = draw([-X + half - slot / 2, -Y]);
  for (const [cells, end, place] of sides) {
    for (let i = 0; i < cells; i++) {
      for (const [a, d] of slotPoints) {
        const point = place(a - end + half + i * cell, d);
        if (point.join() !== pen.penPosition.join()) pen.lineTo(point);
      }
    }
    pen.lineTo(place(end, 0)).customCorner(corner);
  }

  const holes: Drawing[] = [];
  for (let x = half - X; x < X; x += cell) {
    for (let y = half - Y; y < Y; y += cell) holes.push(drawCircle(bore / 2).translate(x, y));
  }
  const inset = (half - wide) / 2;
  if (hollow > 0) {
    for (const [x, y] of [
      [1, 1],
      [-1, 1],
      [-1, -1],
      [1, -1],
    ]) {
      holes.push(drawRectangle(hollow, hollow).translate(x * (X - inset), y * (Y - inset)));
    }
  }
  // Where cells meet there is no slot but one closed hollow: between two cells, or a cross in the middle of four.
  if (rows > columns) {
    const right: Point2D[] = [
      [half - skin, half],
      [half - skin, half - wide - wall],
      [wide, half - wide - wall],
      [hub - wall, depth],
    ];
    const up = [...right.slice(1), ...mirrored(right.slice(1), ([x, y]) => [-x, y])];
    holes.push(polygon([...up, ...mirrored(up, ([x, y]) => [x, -y])]));
  } else if (rows > 1) {
    const arm: Point2D[] = [
      [half - wide - wall, cell - skin],
      [half - wide - wall, half + wide],
      [depth, half + hub - wall],
    ];
    const quarter: Point2D[] = [...arm, [depth, depth], ...mirrored(arm, ([x, y]) => [y, x])];
    const above = [...quarter.toReversed(), ...quarter.map(([x, y]): Point2D => [-x, y])];
    holes.push(polygon([...above, ...above.map(([x, y]): Point2D => [-x, -y])]));
  }
  const sketches = [pen.close(), ...holes].map((drawing) => drawing.sketchOnPlane('XY') as Sketch);
  return new CompoundSketch(sketches).extrude(length);
}
