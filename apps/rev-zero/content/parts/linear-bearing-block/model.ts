import { draw, makeCompound, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  D: mm(15),
  h: mm(11),
  W: mm(34),
  L: mm(30),
  H: mm(22),
  G: mm(18),
  A: mm(6),
  B: mm(24),
  C: mm(18),
  e: mm(8),
  s2: mm(3.4),
  tap: mm(4),
  pitch: mm(0.7),
};

// The block alone: one outline along the shaft, the bore of the bearing, and four holes cut at once.
export default function main({ D, h, W, L, H, G, A, B, C, tap, pitch, e, s2 } = defaultParams) {
  const step = W / 34;
  const [side, slant, relief, deep] = [W / 2 - step, D / 2 + 1.2, D * 0.35, 0.8];
  const outline = draw([0, h - deep])
    .lineTo([relief - deep, h - deep])
    .lineTo([relief, h])
    .lineTo([W / 2 - 0.3, h])
    .lineTo([W / 2, h - 0.3])
    .lineTo([W / 2, h - A])
    .lineTo([side, h - A - step])
    .lineTo([side, h - G])
    .lineTo([slant, h - G])
    .lineTo([slant - H + G, h - H])
    .lineTo([0, h - H])
    .closeWithMirror();
  const core = tap / 2 - 0.54125 * pitch;
  const hole = draw([0, h])
    .lineTo([tap / 2, h])
    .lineTo([core, h - (tap / 2 - core) / Math.sqrt(3)])
    .lineTo([core, h - e])
    .lineTo([s2 / 2, h - e])
    .lineTo([s2 / 2, h - H])
    .lineTo([0, h - H])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const holes = [-1, 1].flatMap((x) => [-1, 1].map((y) => hole.clone().translate((x * C) / 2, (y * B) / 2, 0)));
  const shape = outline
    .sketchOnPlane('YZ', -L / 2)
    .extrude(L)
    .cut(makeCylinder(D / 2, L, [-L / 2, 0, 0], [1, 0, 0]))
    .cut(makeCompound(holes));
  return [{ shape, name: 'Block', color: '#c9ccd1' }];
}
