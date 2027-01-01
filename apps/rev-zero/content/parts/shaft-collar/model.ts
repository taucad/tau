import { draw, makeBaseBox, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(8),
  outside: mm(16),
  width: mm(8),
  s: mm(4),
  at: mm(0),
  head: mm(0),
};

export default function main({ d, outside, width, s, at, head } = defaultParams) {
  const [bore, r, h] = [d / 2, outside / 2, width / 2];
  const [edge, mouth] = [at ? 0.5 : Math.min(0.5, width / 12), 0.2];
  const ring = draw([bore, h - mouth])
    .lineTo([bore + mouth, h])
    .lineTo([r - edge, h])
    .lineTo([r, h - edge])
    .lineTo([r, edge - h])
    .lineTo([r - edge, -h])
    .lineTo([bore + mouth, -h])
    .lineTo([bore, mouth - h])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  if (!at) return ring.cut(makeCylinder(s / 2, outside, [0, 0, 0], [1, 0, 0]));

  // One slit, and across it a screw: its thread below, a clear hole and the seat of its head above.
  const across = (radius, from, to) => makeCylinder(radius, to - from, [at, from, 0], [0, 1, 0]);
  const floor = Math.sqrt(r * r - at * at) / 2;
  const slit = makeBaseBox(outside, outside / 20, 2 * width).translate(r, 0, -width);
  return ring.cutAll([slit, across(s / 2, -r, 0), across(0.55 * s, 0, floor), across(head / 2, floor, r)]);
}
