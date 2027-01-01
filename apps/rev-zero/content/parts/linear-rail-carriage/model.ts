import { draw, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  WR: mm(12),
  HR: mm(8),
  H: mm(13),
  H1: mm(3),
  W: mm(27),
  B: mm(20),
  M: mm(3),
  deep: mm(3.5),
  L: mm(34.7),
  L1: mm(21.7),
  C: mm(15),
};

const GAP = 0.2;

export default function main({ WR, HR, H, H1, W, B, M, deep, L, L1, C } = defaultParams) {
  const top = H - HR;
  const under = H1 - HR;
  const inner = WR / 2 + GAP;
  // One saddle over the rail, for the block and, a little smaller, for its end caps.
  const saddle = (back, from, length) =>
    draw([-inner, under])
      .vLineTo(GAP)
      .hLineTo(inner)
      .vLineTo(under)
      .hLineTo(W / 2 - back)
      .vLineTo(top - back)
      .customCorner(0.5, 'chamfer')
      .hLineTo(back - W / 2)
      .customCorner(0.5, 'chamfer')
      .vLineTo(under)
      .close()
      .sketchOnPlane('YZ', from)
      .extrude(length);
  const threads = [-C / 2, C / 2].flatMap((x) =>
    [-B / 2, B / 2].map((y) => makeCylinder(M / 2, deep, [x, y, top - deep])),
  );
  return [
    { shape: saddle(0, -L1 / 2, L1).cutAll(threads), name: 'Block' },
    { shape: saddle(0.3, -L / 2, (L - L1) / 2), name: 'End cap at -X', color: '#2f7d4f' },
    { shape: saddle(0.3, L1 / 2, (L - L1) / 2), name: 'End cap at +X', color: '#2f7d4f' },
  ];
}
