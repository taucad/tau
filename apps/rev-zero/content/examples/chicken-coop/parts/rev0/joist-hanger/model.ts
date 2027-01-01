import { draw, makeBox, makeCylinder } from 'replicad';
import type { Shape3D } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  width: mm(47),
  height: mm(90),
  bearing: mm(50),
  sheet: mm(0.91),
  holes: 3,
  flange: mm(32),
};

export default function main({ width, height, bearing, sheet, holes, flange } = defaultParams) {
  const out = width / 2 + sheet;
  const seat = makeBox([-out, 0, -sheet], [out, bearing, 0]) as Shape3D;
  const outline = draw()
    .hLine(bearing)
    .vLine(height / 4)
    .lineTo([0.55 * bearing, height])
    .hLineTo(0)
    .close();
  const flat = draw()
    .hLine(flange)
    .vLine(height - 10)
    .line(-10, 10)
    .hLineTo(0)
    .close();
  // The holes stand in a zigzag.
  const hole = (i: number, middle: number, aside: number): [number, number] => [
    middle + (i % 2 ? aside : -aside),
    (height * (i + 0.7)) / (holes + 0.4),
  ];
  let right = outline.sketchOnPlane('YZ', out - sheet).extrude(sheet) as Shape3D;
  // XZ is seen from the front, so the flange is drawn there and goes back by its thickness.
  let face = flat.translate(out, 0).sketchOnPlane('XZ').extrude(-sheet) as Shape3D;
  for (let i = 0; i < holes; i++) {
    const [y, z] = hole(i, 0.3 * bearing, 0.1 * bearing);
    right = right.cut(makeCylinder(2, 2 * sheet, [out - 1.5 * sheet, y, z], [1, 0, 0])) as Shape3D;
    const [x, up] = hole(i, flange / 2, 0.2 * flange);
    face = face.cut(makeCylinder(2, 2 * sheet, [out + x, -sheet / 2, up], [0, 1, 0])) as Shape3D;
  }
  const half = right.fuse(face) as Shape3D;
  return seat.fuse(half.clone()).fuse(half.mirror('YZ')).simplify();
}
