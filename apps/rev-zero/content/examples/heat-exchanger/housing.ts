// The machined housing: a tube between two flanges, with a port on each side.
// The sizes are the ones in shared/sizes.scad, which the core and the caps are made from.
import { drawCircle, drawRectangle, drawRoundedRectangle, makeCylinder } from 'replicad';

export const defaultParams = {
  // Take a quarter away to see the core
  cutaway: false,
  // Fillet between the tube, the flanges and the ports (mm)
  blend: 3, // [0.5:0.5:4]
};

const inside = 24 + 0.4;
const outside = inside + 4;
const [length, flange, thick, corner] = [80, 72, 8, 8];
const [bolt, spacing, port] = [5, 54, 12];

export default function main(p = defaultParams) {
  const plate = (z: number) => drawRoundedRectangle(flange, flange, corner).sketchOnPlane('XY', z).extrude(thick);
  let housing = makeCylinder(outside, length)
    .fuse(plate(0))
    .fuse(plate(length - thick));
  for (const [z, side] of [
    [22, 1],
    [length - 22, -1],
  ] as const) {
    housing = housing.fuse(makeCylinder(port / 2 + 4, flange / 2 + 6, [0, 0, z], [side, 0, 0]));
  }
  // Only where the walls meet each other, not where they end.
  housing = housing.fillet(p.blend, (e) =>
    e.either([
      (f) =>
        f
          .inPlane('XY', thick)
          .ofCurveType('CIRCLE')
          .withinDistance(outside + 0.1, [0, 0, thick]),
      (f) =>
        f
          .inPlane('XY', length - thick)
          .ofCurveType('CIRCLE')
          .withinDistance(outside + 0.1, [0, 0, length - thick]),
    ]),
  );
  housing = housing.cut(
    drawCircle(inside)
      .sketchOnPlane('XY', -1)
      .extrude(length + 2),
  );
  for (const [z, side] of [
    [22, 1],
    [length - 22, -1],
  ] as const) {
    housing = housing.cut(makeCylinder(port / 2, flange, [0, 0, z], [side, 0, 0]));
  }
  for (const x of [-spacing / 2, spacing / 2]) {
    for (const y of [-spacing / 2, spacing / 2]) {
      housing = housing.cut(makeCylinder((bolt + 0.5) / 2, length + 2, [x, y, -1]));
    }
  }
  if (p.cutaway) {
    housing = housing.cut(
      drawRectangle(flange, flange)
        .translate(-flange / 2, -flange / 2)
        .sketchOnPlane('XY', -1)
        .extrude(length + 2),
    );
  }
  return { shape: housing, name: 'Housing' };
}
