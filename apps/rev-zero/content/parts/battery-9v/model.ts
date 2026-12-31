import { draw, drawCircle, drawPolysides, drawRoundedRectangle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  length: mm(26.5),
  width: mm(17.5),
  body: mm(46.4),
  height: mm(48.5),
  apart: mm(12.7),
};

const tin = '#c9ccd1';

export default function main({ length, width, body, height, apart } = defaultParams) {
  const slab = (inset, from, to) =>
    drawRoundedRectangle(length - 2 * inset, width - 2 * inset, 2.5 - inset)
      .sketchOnPlane('XY', from)
      .extrude(to - from);
  // The plus snap is a stud with a neck, the minus snap a ring of six petals round it when two batteries meet.
  const stud = draw([0, body])
    .hLineTo(2.6)
    .vLine(0.9)
    .lineTo([2.9, body + 1.3])
    .vLineTo(height - 0.3)
    .line(-0.3, 0.3)
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const petals = drawPolysides(3.6, 6, -1)
    .cut(drawCircle(2.9))
    .sketchOnPlane('XY', body)
    .extrude(height - body);
  return [
    { shape: slab(0, 0.8, body - 0.8), name: 'Jacket', color: '#2f5d8a' },
    { shape: slab(0.8, 0, 0.8), name: 'Bottom', color: '#26262a' },
    { shape: slab(0.8, body - 0.8, body), name: 'Top', color: '#26262a' },
    { shape: stud.translate(-apart / 2, 0, 0), name: 'Plus', color: tin },
    { shape: petals.translate(apart / 2, 0, 0), name: 'Minus', color: tin },
  ];
}
