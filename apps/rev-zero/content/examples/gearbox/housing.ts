// The housing: walls that follow the two wheels at an even distance, blended into a mounting plate.
import { draw, drawCircle, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

export const defaultParams = {
  // Wall thickness
  wall: mm(4, [2.5, 6], { step: 0.5 }),
  // Height of the walls
  height: mm(20, [17, 30], { step: 1 }),
  // Blend between the walls and the plate
  blend: mm(3, [0.5, 4], { step: 0.5 }),
  // Bevel along the top
  bevel: mm(0.8, [0.3, 1.2], { step: 0.1 }),
  // Diameter of the two shafts
  shaft: mm(5.8, [4, 8], { step: 0.1 }),
};

const distance = 33.4225;

// Around both wheels, `room` outside their pitch circles.
const outline = (room: number) => {
  const [big, small] = [22.3 + room, 11.2 + room];
  const lean = Math.asin((big - small) / distance);
  const [c, s] = [Math.cos(lean), Math.sin(lean)];
  const at = (x: number, r: number, side: number): [number, number] => [x + r * s, side * r * c];
  return draw(at(-distance / 2, big, -1))
    .lineTo(at(distance / 2, small, -1))
    .threePointsArcTo(at(distance / 2, small, 1), [distance / 2 + small, 0])
    .lineTo(at(-distance / 2, big, 1))
    .threePointsArcTo(at(-distance / 2, big, -1), [-distance / 2 - big, 0])
    .close();
};

export default function main(p = defaultParams) {
  const plate = outline(p.wall + 14)
    .sketchOnPlane('XY')
    .extrude(5);
  let housing = plate
    .fuse(
      outline(3 + p.wall)
        .sketchOnPlane('XY')
        .extrude(p.height),
    )
    .fillet(p.blend, (e) =>
      e
        .inPlane('XY', 5)
        .not((f) => f.inPlane('XY', 0))
        .withinDistance(28 + p.wall + 6, [-distance / 2, 0, 5]),
    );
  housing = housing
    .cut(outline(3).sketchOnPlane('XY', 5).extrude(p.height))
    .chamfer(p.bevel, (e) => e.inPlane('XY', p.height));
  for (const x of [-distance / 2, distance / 2]) {
    housing = housing
      .fuse(makeCylinder(6, 1.8, [x, 0, 5], [0, 0, 1]))
      .fuse(makeCylinder(p.shaft / 2, 15, [x, 0, 1], [0, 0, 1]));
  }
  const holes: Array<[number, number]> = [
    [-distance / 2 - 22.3 - p.wall - 8.5, 0],
    [distance / 2 + 11.2 + p.wall + 8.5, 0],
  ];
  for (const [x, y] of holes) {
    housing = housing.cut(drawCircle(2.4).translate(x, y).sketchOnPlane('XY', -1).extrude(9));
  }
  return { shape: housing, name: 'Housing' };
}
