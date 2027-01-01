import { draw, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(8),
  body: mm(10.2),
  flange: mm(22),
  thick: mm(3.5),
  over: mm(10),
  below: mm(1.5),
  circle: mm(16),
  hole: mm(3.5),
};

// The bore is as wide as the screw outside, because the threads of both are left out.
export default function main({ d, body, flange, thick, over, below, circle, hole } = defaultParams) {
  const top = thick + over;
  const turned = draw([d / 2 + 0.5, -below])
    .hLineTo(body / 2)
    .vLineTo(0)
    .hLineTo(flange / 2)
    .customCorner(0.3, 'chamfer')
    .vLineTo(thick)
    .customCorner(0.3, 'chamfer')
    .hLineTo(body / 2)
    .vLineTo(top)
    .customCorner(0.3, 'chamfer')
    .hLineTo(d / 2 + 0.5)
    .line(-0.5, -0.5)
    .vLineTo(0.5 - below)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const holes = [0, 90, 180, 270].map((turn) => makeCylinder(hole / 2, thick, [circle / 2, 0, 0]).rotate(turn));
  return turned.cutAll(holes);
}
