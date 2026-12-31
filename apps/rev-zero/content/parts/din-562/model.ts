import { draw, drawRectangle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(3),
  pitch: mm(0.5),
  s: mm(5.5),
  m: mm(1.8),
};

// The hole is the thread's core, and a cone of 120 degrees opens it to the thread's diameter on both sides.
export default function main({ d, pitch, s, m } = defaultParams) {
  const core = d / 2 - 0.54125 * pitch;
  const sunk = (d / 2 - core) / Math.sqrt(3);
  const hole = draw([0, 0])
    .lineTo([d / 2, 0])
    .lineTo([core, sunk])
    .lineTo([core, m - sunk])
    .lineTo([d / 2, m])
    .lineTo([0, m])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  return drawRectangle(s, s).sketchOnPlane('XY').extrude(m).cut(hole);
}
