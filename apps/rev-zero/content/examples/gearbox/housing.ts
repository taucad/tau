// The housing: walls that follow the two wheels at an even distance, blended into a mounting plate.
import { draw, drawCircle, makeCylinder } from 'replicad';

export const defaultParams = {
  // Wall thickness (mm)
  wall: 4, // [2.5:0.5:6]
  // Height of the walls (mm)
  height: 20, // [17:1:30]
  // Blend between the walls and the plate (mm)
  blend: 3, // [0.5:0.5:4]
  // Bevel along the top (mm)
  bevel: 0.8, // [0.3:0.1:1.2]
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
      .fuse(makeCylinder(2.9, 15, [x, 0, 1], [0, 0, 1]));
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
