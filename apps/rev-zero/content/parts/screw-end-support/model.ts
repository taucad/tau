import { draw, drawCircle, drawPolysides, drawRectangle, makeCylinder } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  form: oneOf('BK', ['BK', 'BF', 'KP', 'KFL']),
  d: mm(12),
  W: mm(60),
  H: mm(43),
  L: mm(25),
  h: mm(25),
  foot: mm(32.5),
  P: mm(46),
  hole: mm(5.5),
  D: mm(28),
  B: mm(20),
  E: mm(18),
  Z: mm(1.5),
  nut: mm(19),
};

const X = [1, 0, 0];
const across = (drawing, from, length) => drawing.sketchOnPlane('YZ', from).extrude(length);
// A profile of [along the screw, radius] pairs, turned about the screw.
const turned = ([first, ...rest]) =>
  rest
    .reduce((pen, to) => pen.lineTo(to), draw(first))
    .close()
    .sketchOnPlane('XZ')
    .revolve(X);
const both = (y) => [-y, y];

// BK and BF: a block with two shoulders. Its holes go along the screw in two rows, and down from the shoulders.
const TOWER = 34;
const DOWN = 6.6;
const HEAD = 10.8;
const block = ({ W, H, L, h, foot, P, hole, E, Z }, rows) => {
  const shoulder = foot - h;
  const top = H - h;
  const outline = draw([-W / 2, -h])
    .hLine(W)
    .vLineTo(shoulder)
    .hLineTo(TOWER / 2)
    .vLineTo(top)
    .customCorner(2, 'chamfer')
    .hLineTo(-TOWER / 2)
    .customCorner(2, 'chamfer')
    .vLineTo(shoulder)
    .hLineTo(-W / 2)
    .close();
  const holes = both(P / 2).flatMap((y) => [
    ...[0, -E].map((z) => makeCylinder(hole / 2, L, [-L / 2, y, z], X)),
    ...rows.flatMap((x) => [makeCylinder(DOWN / 2, foot, [x, y, -h]), makeCylinder(HEAD / 2, Z, [x, y, shoulder - Z])]),
  ]);
  return [across(outline, -L / 2, L), holes];
};

const fixed = (p) => {
  const { d, L, D, nut } = p;
  const [body, holes] = block(p, [-6.5, 6.5]);
  const [back, front, r] = [L / 2 - p.B, L / 2, d / 2];
  const neck = r + 4;
  const cover = drawRectangle(TOWER, TOWER)
    .chamfer(2)
    .cut(drawCircle(neck + 1));
  const screws = both(12.5).flatMap((y) => both(12.5).map((z) => makeCylinder(2.75, 3, [front + 2, y, z], X)));
  return [
    {
      shape: body.cutAll([
        ...holes,
        turned([
          [-front, 0],
          [-front, neck + 1],
          [back, neck + 1],
          [back, D / 2],
          [front, D / 2],
          [front, 0],
        ]),
      ]),
      name: 'Housing',
      color: '#2b2d30',
    },
    { shape: across(cover, front, 5).cutAll(screws), name: 'Cover', color: '#2b2d30' },
    {
      shape: turned([
        [back, r],
        [back, D / 2],
        [front, D / 2],
        [front, neck],
        [front + 5, neck],
        [front + 5, r],
      ]),
      name: 'Bearings',
      color: '#b9bec4',
    },
    {
      shape: across(drawPolysides(nut / Math.sqrt(3), 6).cut(drawCircle(r)), front + 5, 4),
      name: 'Collar',
      color: '#2b2d30',
    },
  ];
};

// The bearing of a BF is a part of its own. It stands 1.5 behind the face.
const sliding = (p) => {
  const [body, holes] = block(p, [0]);
  const [end, r] = [p.L / 2, p.D / 2];
  const back = end - 1.5 - p.B;
  return [
    {
      shape: body.cutAll([
        ...holes,
        turned([
          [-end, 0],
          [-end, r - 2],
          [back, r - 2],
          [back, r],
          [end, r],
          [end, 0],
        ]),
      ]),
      name: 'Housing',
      color: '#2b2d30',
    },
  ];
};

// KP and KFL hold the same insert bearing, whose inner ring stands out on one side.
const insert = ({ d, D, B }) => ({
  shape: turned([
    [-B / 2, d / 2],
    [-B / 2, D / 2],
    [B / 2, D / 2],
    [B / 2, 6],
    [7.7, 6],
    [8, 5.7],
    [8, d / 2],
  ]),
  name: 'Insert bearing',
  color: '#b9bec4',
});

const onFeet = (p) => {
  const { W, H, L, h, foot, P, hole, D } = p;
  const r = H - h;
  const outline = draw([-W / 2, -h])
    .hLine(W)
    .vLine(foot)
    .customCorner(1)
    .hLineTo(r)
    .customCorner(2)
    .vLineTo(0)
    .threePointsArcTo([-r, 0], [0, r])
    .vLineTo(foot - h)
    .customCorner(2)
    .hLineTo(-W / 2)
    .customCorner(1)
    .close();
  const holes = both(P / 2).map((y) => makeCylinder(hole / 2, foot, [0, y, -h]));
  return [{ shape: across(outline.cut(drawCircle(D / 2)), -L / 2, L).cutAll(holes), name: 'Housing' }, insert(p)];
};

const onFlange = (p) => {
  const { W, L, h, foot, P, hole, D } = p;
  const [c, end] = [P / 2, (W - P) / 2];
  // Where the straight sides touch the round of the middle and those of the ends.
  const cos = (h - end) / c;
  const sin = Math.sqrt(1 - cos * cos);
  const [my, mz, ey, ez] = [h * cos, h * sin, c + end * cos, end * sin];
  const outline = draw([my, -mz])
    .lineTo([ey, -ez])
    .threePointsArcTo([ey, ez], [W / 2, 0])
    .lineTo([my, mz])
    .threePointsArcTo([-my, mz], [0, h])
    .lineTo([-ey, ez])
    .threePointsArcTo([-ey, -ez], [-W / 2, 0])
    .lineTo([-my, -mz])
    .threePointsArcTo([my, -mz], [0, -h])
    .close();
  const bore = [
    makeCylinder(D / 2, L, [-4, 0, 0], X),
    ...both(c).map((y) => makeCylinder(hole / 2, foot, [-4, y, 0], X)),
  ];
  return [
    {
      shape: across(outline, -4, foot)
        .fuse(makeCylinder(h - 0.5, L, [-4, 0, 0], X))
        .cutAll(bore),
      name: 'Housing',
    },
    insert(p),
  ];
};

export default function main(p = defaultParams) {
  return { BK: fixed, BF: sliding, KP: onFeet, KFL: onFlange }[p.form](p);
}
