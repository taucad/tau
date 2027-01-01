import { draw, makeBaseBox, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  outside: mm(35.8),
  over: mm(35.8),
  length: mm(50),
  boss: mm(13),
  rise: mm(4.5),
  rear: mm(10.2),
  back: mm(3),
  d: mm(3.175),
  out: mm(13),
  total: mm(67),
  hole: mm(3),
  circle: mm(25),
  turn: 3,
  depth: mm(5),
  tabs: mm(27.4),
  tab_wide: mm(3.8),
  tab_thick: mm(0.5),
  tab_long: mm(6),
  // One of its pieces alone, by the name that the datasheet has for it. With nothing said it is the whole part.
  piece: '',
};

export default function main(p = defaultParams) {
  const { outside, over, length, rise, back, d, out, circle, piece } = p;
  const [r, end] = [outside / 2, out - p.total];
  const pen = draw([0, rise])
    .lineTo([p.boss / 2, rise])
    .lineTo([p.boss / 2, 0])
    .lineTo([r - 0.5, 0])
    .lineTo([r, -0.5])
    .lineTo([r, 0.5 - length])
    .lineTo([r - 0.5, -length])
    .lineTo([p.rear / 2, -length])
    .lineTo([p.rear / 2, -length - back]);
  // The shaft shows behind the rear bearing where the whole is longer than its parts.
  if (end < -length - back - 0.05)
    pen
      .lineTo([d / 2, -length - back])
      .lineTo([d / 2, end])
      .lineTo([0, end]);
  else pen.lineTo([0, -length - back]);
  let can = pen.close().sketchOnPlane('XZ').revolve();
  if (over < outside) can = can.intersect(makeBaseBox(2 * outside, over, 4 * length).translate(0, 0, -2 * length));
  if (p.hole) {
    can = can.cutAll(
      [90, 270].map((degrees) => {
        const angle = ((degrees + p.turn) * Math.PI) / 180;
        return makeCylinder(p.hole / 2, p.depth, [
          (Math.cos(angle) * circle) / 2,
          (Math.sin(angle) * circle) / 2,
          -p.depth,
        ]);
      }),
    );
  }
  const shaft = draw([0, rise])
    .lineTo([d / 2, rise])
    .lineTo([d / 2, out - 0.2])
    .lineTo([d / 2 - 0.2, out])
    .lineTo([0, out])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const terminal = (x) => ({
    shape: makeBaseBox(p.tab_thick, p.tab_wide, p.tab_long).translate(x, 0, -length - p.tab_long),
    name: 'Terminal',
    color: '#c9a94f',
  });
  const all = [
    { shape: can, name: 'Can', color: '#bfc2c5' },
    { shape: shaft, name: 'Shaft', color: '#dcdee0' },
    ...(p.tabs ? [-p.tabs / 2, p.tabs / 2].map(terminal) : []),
  ];
  return all.filter((one) => !piece || (piece === 'Rotor') === (one.name === 'Shaft'));
}
