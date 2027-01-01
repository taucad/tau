import { draw, drawCircle, drawRectangle, makeBaseBox, makeCompound, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  gearbox: mm(9),
  encoder: false,
  // One of its pieces alone, by the name that the datasheet has for it. With nothing said it is the whole part.
  piece: '',
};

export default function main({ gearbox, encoder, piece } = defaultParams) {
  const rod = (r, from, to, y = 0, z = 0) => makeCylinder(r, to - from, [from, y, z], [1, 0, 0]);
  const back = -gearbox - 15;

  // Three plates, held apart by two posts. The front one has the two threads.
  const plate = (from, to) => makeBaseBox(to - from, 12, 10).translate((from + to) / 2, 0, -5);
  const plates = makeCompound([plate(-0.8, 0), plate(3.2 - gearbox, 4.2 - gearbox), plate(-gearbox, 1 - gearbox)]);
  const posts = makeCompound([rod(1, -gearbox, -0.8, 4.5, 3.5), rod(1, -gearbox, -0.8, -4.5, -3.5)]);
  const box = plates.fuse(posts).cutAll([rod(0.8, -1, 1, 4.5), rod(0.8, -1, 1, -4.5)]);

  const can = drawCircle(6).intersect(drawRectangle(12, 10)).sketchOnPlane('YZ', back).extrude(15);
  const shaft = draw([0, 0])
    .lineTo([2, 0])
    .lineTo([2, 0.7])
    .lineTo([1.5, 0.7])
    .lineTo([1.5, 9.7])
    .lineTo([1.2, 10])
    .lineTo([0, 10])
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .rotate(90, [0, 0, 0], [0, 1, 0])
    .cut(makeBaseBox(20, 4, 2).translate(10.7, 0, 1));
  const parts = [
    { shape: box, name: 'Gearbox', color: '#c9a94f' },
    { shape: encoder ? can : can.fuse(rod(2.5, back - 1.2, back)), name: 'Motor', color: '#c4c7ca' },
    { shape: shaft, name: 'Shaft', color: '#dcdee0' },
  ];
  if (encoder) {
    const cover = makeBaseBox(8, 13.6, 10)
      .translate(back - 4, 0, -5)
      .fuse(makeBaseBox(5.1, 9.6, 3).translate(back - 4, 0, 5));
    parts.push({ shape: cover, name: 'Encoder', color: '#1f2022' });
  }
  return parts.filter((one) => !piece || (piece === 'Rotor') === (one.name === 'Shaft'));
}
