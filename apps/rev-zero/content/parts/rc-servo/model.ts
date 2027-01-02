import { drawCircle, drawRoundedRectangle, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  long: mm(40.6),
  wide: mm(19.8),
  middle: mm(-10),
  bottom: mm(-26.8),
  deck: mm(7.2),
  dome: mm(9.8),
  dome_d: mm(18),
  small_d: mm(12),
  small_at: mm(-12),
  boss: mm(11.2),
  boss_d: mm(13),
  top: mm(14.3),
  spline: mm(6),
  tabs: mm(53.4),
  tab: mm(2.5),
  hole: mm(4.5),
  across: mm(10),
  near: mm(14.2),
  far: mm(-34.2),
  // One of its pieces alone, by the name that the datasheet has for it. With nothing said it is the whole part.
  piece: '',
};

export default function main(p = defaultParams) {
  const { wide, middle, deck, dome, boss, tab, piece } = p;
  const slab = (drawing, from, to) => drawing.sketchOnPlane('XY', from).extrude(to - from);
  const rows = p.across ? [-p.across / 2, p.across / 2] : [0];
  const holes = [p.near, p.far].flatMap((x) => rows.map((y) => makeCylinder(p.hole / 2, tab, [x, y, 0])));
  const over = drawCircle(p.dome_d / 2).fuse(drawCircle(p.small_d / 2).translate(p.small_at, 0));
  let body = slab(drawRoundedRectangle(p.long, wide, 1).translate(middle, 0), p.bottom, deck)
    .fuse(slab(drawRoundedRectangle(p.tabs, wide, 1).translate(middle, 0), 0, tab))
    .fuse(slab(over, deck, dome));
  if (boss > dome) body = body.fuse(makeCylinder(p.boss_d / 2, boss - dome, [0, 0, dome]));
  const all = [
    { shape: body.cutAll(holes), name: 'Case', color: '#26282c' },
    { shape: makeCylinder(p.spline / 2, p.top - boss, [0, 0, boss]), name: 'Shaft', color: '#e6e6e2' },
  ];
  return all.filter((one) => !piece || (piece === 'Rotor') === (one.name === 'Shaft'));
}
