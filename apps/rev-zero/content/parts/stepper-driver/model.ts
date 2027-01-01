import { makeBaseBox, makeCompound, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  long: mm(20.32),
  wide: mm(15.24),
  thick: mm(1.57),
};

export default function main({ long, wide, thick } = defaultParams) {
  // Two rows of eight holes, taken out in one cut.
  const holes = [6.35, -6.35].flatMap((y) =>
    Array.from({ length: 8 }, (_, i) => makeCylinder(0.51, thick, [2.54 * (i - 3.5), y, 0])),
  );
  const board = makeBaseBox(long, wide, thick).cut(makeCompound(holes));
  const block = (x, y, length, depth, high) => makeBaseBox(length, depth, high).translate(x, y, thick);
  return [
    { shape: board, name: 'Board', color: '#1c5a3c' },
    { shape: block(1.15, 1.77, 5, 5, 0.9), name: 'Driver', color: '#222222' },
    { shape: block(-7.35, -1.23, 3, 3, 0.8), name: 'Current limit', color: '#b8b8b8' },
    { shape: makeCylinder(1.1, 0.4, [-7.35, -1.23, thick + 0.8]), name: 'Current screw', color: '#d8d3c4' },
    { shape: block(8.2, -2.5, 1.8, 3.4, 1.8), name: 'Capacitor', color: '#9a7b52' },
  ];
}
