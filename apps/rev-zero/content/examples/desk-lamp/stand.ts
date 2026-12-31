// A turned foot and a bent tube that carries the shade.
import { draw, drawCircle, makeCylinder } from 'replicad';

export const defaultParams = {
  // Width of the foot (mm)
  foot: 130, // [100:1:180]
  // Thickness of the tube (mm)
  tube: 9, // [6:0.5:14]
};

export default function main(p = defaultParams) {
  // The shade hangs from here in the assembly.
  const height = 260;
  const bend = 40;
  const base = draw([0, 0])
    .hLineTo(p.foot / 2)
    .vLineTo(6)
    .threePointsArcTo([p.tube, 24], [p.foot / 4, 13])
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .fillet(2, (e) => e.inPlane('XY', 6));
  const arm = draw([0, 10])
    .vLineTo(height - bend)
    .tangentArc(bend, bend)
    .hLineTo(103)
    .done()
    .sketchOnPlane('XZ')
    .sweepSketch((plane, origin) => drawCircle(p.tube / 2).sketchOnPlane(plane, origin));
  const knuckle = makeCylinder(9, 20, [110, 10, height], [0, -1, 0]).fillet(2);
  return [
    { shape: base.fuse(arm), name: 'Foot and arm' },
    { shape: knuckle, name: 'Knuckle' },
  ];
}
