import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  width: mm(40),
  depth: mm(40),
  height: mm(20),
  fins: 10,
  fin: mm(1.2),
  base: mm(4),
};

export const facts = (p = defaultParams) => ({
  'There is air between the fins': p.fins * p.fin < p.width,
  'The fins stand above the base': p.base < p.height,
});

export default function main({ width, depth, height, fins, fin, base } = defaultParams) {
  const gap = (width - fins * fin) / (fins - 1);
  // The tips of the fins are rounded a little, as a die leaves them.
  const r = Math.min(fin, height - base) / 4;
  const pen = draw([-width / 2, 0]).hLine(width);
  for (let i = 0; i < fins; i++) {
    pen.vLineTo(height).customCorner(r).hLine(-fin).customCorner(r);
    if (i < fins - 1) pen.vLineTo(base).hLine(-gap);
  }
  return pen
    .close()
    .sketchOnPlane('XZ', depth / 2)
    .extrude(-depth);
}
