// The case: a rounded shell with four posts for the board and a slot for the cable.
import { drawRoundedRectangle, makeBox, makeCylinder } from 'replicad';

export const defaultParams = {
  // Rounding of the upright corners
  rounding: 6, // [4:0.5:10]
  // Rounding along the bottom
  softness: 2.5, // [0.5:0.25:3.5]
  // Wall thickness
  wall: 2, // [1.6:0.1:2.4]
};

export default function main(p = defaultParams) {
  const [width, depth, height] = [54, 38, 20];
  let shell = drawRoundedRectangle(width, depth, p.rounding)
    .sketchOnPlane('XY')
    .extrude(height)
    .fillet(p.softness, (e) => e.inPlane('XY', 0))
    .shell(p.wall, (f) => f.inPlane('XY', height));
  for (const x of [-1, 1]) {
    for (const y of [-1, 1]) {
      shell = shell.fuse(makeCylinder(2, 7 - 1, [x * 17.5, y * 9.5, 1], [0, 0, 1]));
      shell = shell.fuse(makeCylinder(3, height - 1, [x * 22.2, y * 14.2, 1], [0, 0, 1]));
      shell = shell.cut(makeCylinder(1.2, 12, [x * 22.2, y * 14.2, height - 10], [0, 0, 1]));
    }
  }
  const slot = makeBox([width / 2 - 6, -5, 9], [width / 2 + 2, 5, 14]).fillet(1.5, (e) => e.inDirection('X'));
  return { shape: shell.cut(slot), name: 'Case' };
}
