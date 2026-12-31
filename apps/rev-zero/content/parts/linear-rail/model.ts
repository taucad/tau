import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  W: mm(12),
  H: mm(8),
  pitch: mm(25),
  hole: mm(3.5),
  D: mm(6),
  depth: mm(4.5),
  first: mm(5),
  length: mm(300),
};

export default function main({ W, H, pitch, hole, D, depth, first, length } = defaultParams) {
  const groove = W / 8;
  const middle = 0.6 * H;
  const section = draw([-W / 2, 0])
    .hLine(W)
    .vLineTo(middle - groove)
    .threePointsArcTo([W / 2, middle + groove], [W / 2 - groove, middle])
    .vLineTo(H)
    .customCorner(0.3, 'chamfer')
    .hLine(-W)
    .customCorner(0.3, 'chamfer')
    .vLineTo(middle + groove)
    .threePointsArcTo([-W / 2, middle - groove], [groove - W / 2, middle])
    .close();
  // As many holes as fit, the same distance from both ends.
  const count = Math.floor((length - 2 * first) / pitch + 1e-6) + 1;
  const start = (length - (count - 1) * pitch) / 2;
  const drill = draw([0, 0])
    .hLine(hole / 2)
    .vLineTo(H - depth)
    .hLineTo(D / 2)
    .vLineTo(H)
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const drills = Array.from({ length: count }, (_, at) => drill.clone().translate(start + at * pitch, 0, 0));
  return section.sketchOnPlane('YZ').extrude(length).cutAll(drills);
}
