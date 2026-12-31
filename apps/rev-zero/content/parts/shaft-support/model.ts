import { draw, drawCircle, drawRectangle, makeCylinder } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  form: oneOf('SK', ['SK', 'SHF']),
  d: mm(8),
  W: mm(42),
  L: mm(14),
  F: mm(32.8),
  G: mm(6),
  P: mm(18),
  B: mm(32),
  S: mm(5.5),
  h: mm(20),
};

const SLIT = 1;
const along = (drawing, from, length) => drawing.sketchOnPlane('YZ', from).extrude(length);

// Feet and tower are one outline, with a round where they meet.
const onFeet = ({ W, L, F, G, P, h }) =>
  along(
    draw([-W / 2, -h])
      .hLine(W)
      .vLine(G)
      .customCorner(0.5)
      .hLineTo(P / 2)
      .customCorner(2)
      .vLineTo(F - h)
      .customCorner(0.5)
      .hLine(-P)
      .customCorner(0.5)
      .vLineTo(G - h)
      .customCorner(2)
      .hLineTo(-W / 2)
      .customCorner(0.5)
      .close(),
    -L / 2,
    L,
  );

// The flange narrows from the boss, along its tangents, to straight ends.
const onFlange = ({ W, L, F, G, P, h }) => {
  const [r, x, y] = [P / 2, W / 2, W / 10];
  const turn = Math.atan2(y, x) + Math.acos(r / Math.hypot(x, y));
  const [tx, ty] = [r * Math.cos(turn), r * Math.sin(turn)];
  const flange = draw([x, -y])
    .lineTo([x, y])
    .lineTo([tx, ty])
    .lineTo([-tx, ty])
    .lineTo([-x, y])
    .lineTo([-x, -y])
    .lineTo([-tx, -ty])
    .lineTo([tx, -ty])
    .close();
  const boss = drawCircle(r).fuse(drawRectangle(0.7 * P, F - h).translate(0, (F - h) / 2));
  return along(boss, -L / 2, L).fuse(along(flange.fuse(drawCircle(r)), -L / 2, G));
};

export default function main(p = defaultParams) {
  const { form, d, L, F, P, B, S, h } = p;
  const top = F - h;
  const clamp = (d / 2 + top) / 2;
  // The clamp screw of an SHF crosses in front of its flange.
  const across = form === 'SK' ? 0 : p.G / 2;
  const open = drawCircle(d / 2).fuse(drawRectangle(SLIT, top + 1).translate(0, (top + 1) / 2));
  const holes = [-B / 2, B / 2].map((y) =>
    form === 'SK' ? makeCylinder(S / 2, F, [0, y, -h]) : makeCylinder(S / 2, L, [-L / 2, y, 0], [1, 0, 0]),
  );
  const head = form === 'SK' ? [makeCylinder(3.75, P, [0, P / 2 - 4, clamp], [0, 1, 0])] : [];
  const body = form === 'SK' ? onFeet(p) : onFlange(p);
  return body.cutAll([
    along(open, -L / 2, L),
    makeCylinder(2.15, P + 2, [across, -P / 2 - 1, clamp], [0, 1, 0]),
    ...head,
    ...holes,
  ]);
}
