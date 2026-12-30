// A turned foot with a step that the sleeve sits on, and four posts for the board.
import { draw, makeCylinder } from 'replicad';

export const defaultParams = {
  // Rounding at the bottom (mm)
  rounding: 4, // [1:0.5:6]
  // Width of the foot (mm)
  width: 84, // [70:1:110]
};

export default function main(p = defaultParams) {
  let foot = draw([0, 0])
    .hLineTo(p.width / 2)
    .vLineTo(12)
    .hLineTo(21.5)
    .vLineTo(14)
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .fillet(p.rounding, (e) => e.inPlane('XY', 0))
    .chamfer(1.2, (e) => e.inPlane('XY', 12).not((f) => f.withinDistance(23, [0, 0, 12])));
  for (const x of [-12.5, 12.5]) {
    for (const y of [-7.5, 7.5]) {
      foot = foot.fuse(makeCylinder(1.8, 4.2, [x, y, 12], [0, 0, 1]));
    }
  }
  return { shape: foot, name: 'Foot' };
}
