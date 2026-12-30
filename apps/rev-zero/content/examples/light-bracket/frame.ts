// The frame: a wall plate, a shelf plate and a curved brace, cut from one block and rounded.
import { draw, makeCylinder } from 'replicad';

export const defaultParams = {
  // How deep the brace is where it is slimmest (mm)
  belly: 26, // [14:1:32]
  // Rounding of the outer edges (mm)
  rounding: 1.5, // [0.5:0.25:2.5]
};

export default function main(p = defaultParams) {
  const [reach, drop, thick, broad] = [120, 100, 8, 24];
  const outer = draw([0, 0])
    .hLineTo(reach)
    .vLineTo(-thick)
    .threePointsArcTo([thick, -drop], [p.belly + 26, -p.belly - 20])
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .extrude(broad)
    .translate([0, broad / 2, 0])
    .fillet(p.rounding, (e) => e.inPlane('XZ', broad / 2))
    .fillet(p.rounding, (e) => e.inPlane('XZ', -broad / 2));
  // The window that the lattice fills.
  const window = draw([thick, -thick])
    .hLineTo(72)
    .threePointsArcTo([thick, -66], [32, -32])
    .close()
    .sketchOnPlane('XZ')
    .extrude(broad + 2)
    .translate([0, broad / 2 + 1, 0]);
  let frame = outer.cut(window);
  frame = frame
    .cut(makeCylinder(2.75, 40, [-1, 0, -80], [1, 0, 0]))
    .cut(makeCylinder(5.5, 40, [thick - 3, 0, -80], [1, 0, 0]));
  frame = frame
    .cut(makeCylinder(2.75, 30, [100, 0, -25], [0, 0, 1]))
    .cut(makeCylinder(5.5, 40, [100, 0, -49.5], [0, 0, 1]));
  return { shape: frame, name: 'Frame' };
}
