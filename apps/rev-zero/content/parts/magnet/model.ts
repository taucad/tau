import { draw, drawRectangle } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  shape: oneOf('disc', ['disc', 'block', 'ring']),
  size: mm(10),
  width: mm(10),
  height: mm(3),
  hole: mm(4),
};

// The broken edge of a sintered magnet.
const edge = 0.2;

// A rule between sizes is said the app's way and is read before anything is built.
export const facts = (p = defaultParams) => ({
  'The hole leaves a wall of a millimetre': p.shape !== 'ring' || p.hole + 2 <= p.size,
});

export default function main({ shape, size, width, height, hole } = defaultParams) {
  if (shape === 'block') return drawRectangle(size, width).sketchOnPlane('XY').extrude(height).chamfer(edge);
  const outer = size / 2;
  const rim = draw([outer - edge, 0])
    .lineTo([outer, edge])
    .lineTo([outer, height - edge])
    .lineTo([outer - edge, height]);
  const inner = hole / 2;
  const half =
    shape === 'disc'
      ? rim.lineTo([0, height]).lineTo([0, 0])
      : rim
          .lineTo([inner + edge, height])
          .lineTo([inner, height - edge])
          .lineTo([inner, edge])
          .lineTo([inner + edge, 0]);
  return half.close().sketchOnPlane('XZ').revolve();
}
