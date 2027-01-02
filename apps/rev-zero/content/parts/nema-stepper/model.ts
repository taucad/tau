import { drawCircle, drawRectangle, draw, makeBaseBox, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  flange: mm(42.3),
  spacing: mm(31),
  hole: mm(3),
  depth: mm(4.5),
  pilot: mm(22),
  rise: mm(2),
  d: mm(5),
  flat_to: mm(4.5),
  flat_length: mm(15),
  front: mm(10),
  corner: mm(5),
  back: mm(5),
  length: mm(40),
  shaft: mm(24),
  flat: false,
  // One of its pieces alone, by the name that the datasheet has for it. With nothing said it is the whole part.
  piece: '',
};

// A square with its corners cut off.
const square = (side, cut) => {
  const [a, b] = [side / 2, side / 2 - cut];
  return draw([a, -b])
    .lineTo([a, b])
    .lineTo([b, a])
    .lineTo([-b, a])
    .lineTo([-a, b])
    .lineTo([-a, -b])
    .lineTo([-b, -a])
    .lineTo([b, -a])
    .close();
};

export default function main(p = defaultParams) {
  const { flange, spacing, hole, depth, pilot, rise, d, corner, back, length, shaft, piece } = p;
  const cap = Math.min(p.front, length / 4);
  const hollow = 0.43 * flange;
  const holes = [-1, 1].flatMap((x) =>
    [-1, 1].map((y) => makeCylinder(hole / 2, depth, [(x * spacing) / 2, (y * spacing) / 2, -depth])),
  );
  const front = square(flange, corner)
    .sketchOnPlane('XY', -cap)
    .extrude(cap)
    .fuse(makeCylinder(pilot / 2, rise))
    .cutAll(holes);
  const stack = square(flange - 0.4, back)
    .cut(drawCircle(hollow))
    .sketchOnPlane('XY', cap - length)
    .extrude(length - 2 * cap);
  const rear = square(flange, back)
    .sketchOnPlane('XY', -length)
    .extrude(cap)
    .cut(makeCylinder(hollow, cap, [0, 0, 2 - length]));

  const round = draw([0, rise])
    .lineTo([d / 2, rise])
    .lineTo([d / 2, shaft - 0.3])
    .lineTo([d / 2 - 0.3, shaft])
    .lineTo([0, shaft])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const long = Math.min(p.flat_length, shaft - rise - 1);
  const pin = p.flat ? round.cut(makeBaseBox(d, 2 * d, 2 * long).translate(p.flat_to, 0, shaft - long)) : round;
  const all = [
    { shape: front, name: 'Flange', color: '#b9bcc0' },
    { shape: stack, name: 'Stack', color: '#2b2b2d' },
    { shape: rear, name: 'Rear cap', color: '#b9bcc0' },
    { shape: pin, name: 'Shaft', color: '#d5d7da' },
  ];
  return all.filter((one) => !piece || (piece === 'Rotor') === (one.name === 'Shaft'));
}
