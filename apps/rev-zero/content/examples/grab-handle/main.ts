// A grab handle: a round bar swept along a bent path, blended into its two feet.
import { draw, drawCircle, makeCylinder } from 'replicad';

export const defaultParams = {
  // Distance between the screws (mm)
  length: 160, // [90:1:300]
  // Room for the hand (mm)
  reach: 45, // [30:1:80]
  // Thickness of the bar (mm)
  bar: 14, // [8:0.5:22]
  // Radius of the bends (mm)
  bend: 20, // [12:1:28]
  // Width of the feet (mm)
  foot: 34, // [28:1:50]
  // Blend between the bar and the feet (mm)
  blend: 3, // [0.5:0.5:5]
};

export default function main(p = defaultParams) {
  const half = p.length / 2;
  const thick = 7;
  // The bends, the blends and the feet all need their own room.
  const blend = Math.min(p.blend, (p.foot - p.bar) / 4 - 0.3);
  const bend = Math.min(p.bend, p.reach - thick - blend - 1);
  const path = draw([-half, thick - 1])
    .vLineTo(p.reach - bend)
    .tangentArc(bend, bend)
    .hLineTo(half - bend)
    .tangentArc(bend, -bend)
    .vLineTo(thick - 1)
    .done()
    .sketchOnPlane('XZ');
  const bar = path.sweepSketch((plane, origin) => drawCircle(p.bar / 2).sketchOnPlane(plane, origin));
  let handle = bar;
  for (const x of [-half, half]) {
    handle = handle.fuse(makeCylinder(p.foot / 2, thick, [x, 0, 0], [0, 0, 1]));
  }
  handle = handle.fillet(blend, (e) => e.inPlane('XY', thick).ofCurveType('CIRCLE'));
  for (const x of [-half, half]) {
    handle = handle.cut(makeCylinder(2.6, 24, [x, 0, -1], [0, 0, 1]));
  }
  return { shape: handle, name: 'Handle', color: '#2f3b45', material: 'nylon-6' };
}
