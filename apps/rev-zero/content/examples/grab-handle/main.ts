// A grab handle: a round bar swept along a bent path, blended into its two feet.
import { draw, drawCircle, makeCylinder } from 'replicad';
import { mm, solve } from '@taucad/params';

const thick = 7;

export const defaultParams = {
  // Distance between the screws
  length: mm(160, [90, 300], { step: 1 }),
  // Height of the bar over the surface, to its middle
  reach: mm(45, [30, 80]),
  // Thickness of the bar
  bar: mm(14, [8, 22], { step: 0.5 }),
  // Radius of the bends
  bend: mm(20, [12, 28], { step: 1 }),
  // Width of the feet
  foot: mm(34, [28, 50], { step: 1 }),
  // Blend between the bar and the feet
  blend: mm(3, [0.5, 5], { step: 0.5 }),
};

export const facts = (p = defaultParams) => ({
  // A thicker bar stands higher, so that the hand still fits.
  'Room for the hand': solve(p.reach, p.reach - p.bar / 2, mm(38, [25, 70])),
  'Whole length': p.length + p.foot,
  'The blend stays on the foot': p.blend <= (p.foot - p.bar) / 4 - 0.3,
  'The bends end above the feet': p.bend <= p.reach - thick - p.blend - 1,
});

export default function main(p = defaultParams) {
  const half = p.length / 2;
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
